//! The Sylo extension's native messaging host: the app's own program, started by Chrome with the extension's origin as its one argument
//! (`chrome-extension://<id>/`), which answers the extension's four questions (client protocol rule 825). It needs no account and no app
//! running, and opens no window and no connection; it keeps no file but the ids' folder (`machine`) and the codes' (`join`, where it also keeps
//! the time of the app's last wake).
//!
//! Messages are Chrome's: a length in four bytes in the machine's byte order, then that many bytes of JSON. Each request has exactly the
//! members shown, and the answer to anything else, or to what there is nothing to give for, is `{"v":1,"error":"unavailable"}`:
//!
//! - `{"v":1,"type":"machine","account":"<the account, base64url>"}`: "which computer is this for my account?", answered
//!   `{"v":1,"machine":"<id>"}` with the id `machine` keeps. It only reads: the app makes an account's id when it links.
//! - `{"v":1,"type":"computer"}`: "what is this computer called?", answered `{"v":1,"name":"<name>"}` with the name the Mac has in System
//!   Settings, read from the system each time, when it fits a label (1 to 64 characters, none a control or a line break).
//! - `{"v":1,"type":"join","code":"<10 symbols>"}`, and from extension 0.1.5 `{"v":1,"type":"join","code":"<10 symbols>","env":"<environment>"}`:
//!   "here is a pairing's code for the app", with the code as a link writes it and the environment the extension pairs with (`staging`, `local`).
//!   The browser names one host for every Sylo app on the computer, and each channel's app (`CHANNELS`) keeps its own `join` folder, so the host
//!   looks for a running app in its own channel's folder and then in the others'. When one is running whose build connects to the environment the
//!   extension says (or to none that it says, or the extension says none), the code is put in its `join` folder for it to take, once, and the
//!   answer is `{"v":1,"app":"running"}`; when no app is running, nothing is written and the answer is `{"v":1,"app":"closed"}`; when apps run but
//!   none connects to the extension's environment, nothing is written and the answer is `{"v":1,"app":"elsewhere"}`. The code is never logged and never
//!   answered back.
//! - `{"v":1,"type":"wake"}`: "a sign-in is waiting on the Vault, wake the app", with nothing else in it. When the app is running the answer is
//!   `{"v":1,"app":"running"}` and nothing is opened, but a marker is left in the codes' folder (`join::WAKE`) that the app takes with its next ask,
//!   and so connects to your Sylo at once if it is not connected. When it is not, the host opens the app's own bundle, by the bundle id this build was made
//!   with and never one from the message, hidden in the background as a login launch does (`open -g -j -b <id> --args --login`: the window
//!   closed, the menu bar item only), and answers `{"v":1,"app":"opened"}`. It opens at most once in 30 seconds: a wake within 30 seconds of
//!   the last open opens nothing and is answered `opened` too, as the app is then still starting. On a PC the host is the app's own program and
//!   starts itself again with `--login`, as the person, hidden in the notification area (`windows::open_at_login_hidden`), and a PC whose app
//!   never ran (no host folder) is `unavailable`. Where nothing can open the app (Linux), or the open fails, the answer is `unavailable`. A running app of
//!   any channel counts as running for a wake. No account, site, request or secret is in it, and nothing is logged.

use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::path::PathBuf;

use serde_json::{Value, json};

use super::join::{self, Joins, Submitted};
use super::login;
use super::machine::{self, Machines};

/// The longest request read: one fixed question is far shorter, and a larger length is not from the extension.
const MAX_REQUEST: usize = 1024;

/// Whether the program was started by Chrome for a native messaging host: its one argument is an extension's origin. (On Windows Chrome adds
/// a second, the parent window; no other argument is taken for it.)
pub fn called(args: impl IntoIterator<Item = OsString>) -> bool {
    let mut args = args.into_iter().skip(1);
    args.next().and_then(|origin| origin.into_string().ok()).is_some_and(|origin| is_origin(&origin))
}

fn is_origin(text: &str) -> bool {
    text.strip_prefix("chrome-extension://")
        .and_then(|rest| rest.strip_suffix('/'))
        .is_some_and(|id| id.len() == 32 && id.bytes().all(|byte| (b'a'..=b'p').contains(&byte)))
}

/// The longest name of a computer the host gives, in characters: a label's longest.
const MAX_NAME: usize = 64;

/// What the host reads from the system.
pub trait System {
    /// The computer's name as the system gives it; `None` where it gives none.
    fn computer(&self) -> Option<String>;
    /// The time, in milliseconds since 1970.
    fn now(&self) -> u64;
    /// Fills `bytes` with the system's random bytes; false when it has none.
    fn random(&self, bytes: &mut [u8]) -> bool;
    /// Opens the app `bundle_id` hidden, in the background, as a launch at login does; false where nothing can or the open failed.
    fn open_app(&self, bundle_id: &str) -> bool;
}

/// The identifiers of the channels' apps (`im.sylo.desktop`, `im.sylo.desktop.staging`, as each `tauri.<channel>.json` names them): the browser's one
/// host manifest names the program of whichever app wrote it first, so the host serves every channel's running app from whichever program it was started
/// as. The check `the_channels_are_the_apps_identifiers` reads the configurations.
const CHANNELS: [&str; 2] = ["im.sylo.desktop", "im.sylo.desktop.staging"];

/// The longest a wake leaves between two opens of the app, in milliseconds.
const WAKE_EVERY_MS: u64 = 30_000;
/// The file that keeps the time of the last open, in the codes' folder: its modification time. It is no code's name (`join`'s are 16 digits).
const WOKE: &str = "woke";

/// The time of the app's last open by a wake, kept as a file's modification time in a folder of the host's own.
pub struct Wakes {
    dir: PathBuf,
}

impl Wakes {
    pub const fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    // Whether the app was opened within the last `WAKE_EVERY_MS` of `now_ms` (a clock that went back counts the same).
    fn recent(&self, now_ms: u64) -> bool {
        let Ok(meta) = std::fs::symlink_metadata(self.dir.join(WOKE)) else {
            return false;
        };
        let opened = meta.is_file().then(|| meta.modified().ok()).flatten().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok());
        opened.is_some_and(|opened| u64::try_from(opened.as_millis()).is_ok_and(|opened| opened.abs_diff(now_ms) < WAKE_EVERY_MS))
    }

    // Keeps `now_ms` as the time of the open, making the folder (mode 0700) and the file (mode 0600) when they are not there.
    fn keep(&self, now_ms: u64) -> io::Result<()> {
        // A PC's host folder gets its access list from the app, handed down to what is made inside: one made here, before the app ever ran,
        // would carry the default list of the person's local data. So with no host folder nothing is made, and the wake is refused.
        if cfg!(target_os = "windows") && !self.dir.parent().is_some_and(std::path::Path::is_dir) {
            return Err(io::Error::new(io::ErrorKind::NotFound, "no host folder"));
        }
        let mut folder = std::fs::DirBuilder::new();
        folder.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut folder, 0o700);
        folder.create(&self.dir)?;
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(false);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options.open(self.dir.join(WOKE))?.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_millis(now_ms))
    }

    // Forgets the open: it did not happen.
    fn forget(&self) {
        let _ = std::fs::remove_file(self.dir.join(WOKE));
    }
}

/// Everything one conversation reads and writes: the ids, the codes, the time of the last wake, the system, and the app's own bundle id.
pub struct Host<'a> {
    pub machines: &'a Machines,
    pub joins: &'a Joins,
    /// The other channels' codes folders: an app running there is as much the one to ask as this program's own.
    pub others: &'a [Joins],
    pub wakes: &'a Wakes,
    pub system: &'a dyn System,
    /// The bundle id of the app this build was made as: the only app a wake opens.
    pub app: &'a str,
}

/// This computer: the Mac's name on macOS, none elsewhere, and the program's own clock and random bytes.
struct Real;

impl System for Real {
    fn computer(&self) -> Option<String> {
        computer_name()
    }

    fn now(&self) -> u64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(0))
    }

    fn random(&self, bytes: &mut [u8]) -> bool {
        system_random(bytes)
    }

    fn open_app(&self, bundle_id: &str) -> bool {
        open_hidden(bundle_id)
    }
}

// Launch Services opens the bundle by its id, hidden and in the background, with the argument a login launch carries; its streams are none,
// as the host's own are Chrome's pipe.
#[cfg(target_os = "macos")]
fn open_hidden(bundle_id: &str) -> bool {
    use std::process::{Command, Stdio};
    login::is_bundle_id(bundle_id)
        && Command::new("/usr/bin/open")
            .args(["-g", "-j", "-b", bundle_id, "--args", login::AT_LOGIN])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
}

// A PC: the host is the app's own program, started again as a launch at login starts it. Nothing of the message reaches the start.
#[cfg(target_os = "windows")]
fn open_hidden(bundle_id: &str) -> bool {
    login::is_bundle_id(bundle_id) && super::windows::open_at_login_hidden()
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
const fn open_hidden(_bundle_id: &str) -> bool {
    false
}

#[cfg(not(target_os = "windows"))]
fn system_random(bytes: &mut [u8]) -> bool {
    std::fs::File::open("/dev/urandom").and_then(|mut file| file.read_exact(bytes)).is_ok()
}

// The system's own generator, with no handle: BCrypt's default provider fills the buffer or says it could not.
#[cfg(target_os = "windows")]
#[allow(unsafe_code, reason = "the system's random numbers are a C call")]
fn system_random(bytes: &mut [u8]) -> bool {
    use windows::Win32::Security::Cryptography::{BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom};
    // SAFETY: fills exactly `bytes`, which outlives the call; a null algorithm handle with the flag asks for the system's preferred generator.
    unsafe { BCryptGenRandom(None, bytes, BCRYPT_USE_SYSTEM_PREFERRED_RNG).is_ok() }
}

#[cfg(target_os = "macos")]
fn computer_name() -> Option<String> {
    super::macos::name::computer()
}

// Linux names its computer in the kernel's hostname.
#[cfg(target_os = "linux")]
fn computer_name() -> Option<String> {
    std::fs::read_to_string("/proc/sys/kernel/hostname").ok().map(|name| String::from(name.trim()))
}

// The name the app's own host says for this PC, read where it reads it: the sheet that sets the two side by side must find them the same.
#[cfg(target_os = "windows")]
pub(super) fn computer_name() -> Option<String> {
    super::windows::name::computer()
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
const fn computer_name() -> Option<String> {
    None
}

/// Serves requests from `input` until it ends, each answered on `output` with `host`. Only a failure of the pipes is an error.
pub fn serve(input: &mut impl Read, output: &mut impl Write, host: &Host<'_>) -> io::Result<()> {
    loop {
        let mut length = [0_u8; 4];
        match input.read_exact(&mut length) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(()),
            Err(error) => return Err(error),
        }
        let length = u32::from_ne_bytes(length) as usize;
        if length > MAX_REQUEST {
            // Not read: the pipe is left as it is and Chrome closes it.
            return say(output, &unavailable());
        }
        let mut body = vec![0_u8; length];
        input.read_exact(&mut body)?;
        say(output, &answer(&body, host))?;
    }
}

/// The answer to one request.
pub fn answer(body: &[u8], host: &Host<'_>) -> Value {
    let Ok(Value::Object(request)) = serde_json::from_slice::<Value>(body) else {
        return unavailable();
    };
    if request.get("v") != Some(&json!(1)) {
        return unavailable();
    }
    let string = |name: &str| request.get(name).and_then(Value::as_str);
    match (string("type"), request.len()) {
        (Some("machine"), 3) => {
            string("account").and_then(|account| host.machines.existing(account)).map_or_else(unavailable, |id| json!({"v": 1, "machine": id}))
        }
        (Some("computer"), 2) => host.system.computer().as_deref().and_then(label).map_or_else(unavailable, |name| json!({"v": 1, "name": name})),
        (Some("join"), 3) => string("code").map_or_else(unavailable, |code| join(host, code, None)),
        (Some("join"), 4) => match (string("code"), string("env").filter(|env| join::is_env(env))) {
            (Some(code), Some(env)) => join(host, code, Some(env)),
            _ => unavailable(),
        },
        (Some("wake"), 2) => wake(host),
        _ => unavailable(),
    }
}

/// The running apps, this program's own channel's first.
fn running<'a>(host: &'a Host<'_>, now: u64) -> impl Iterator<Item = &'a Joins> {
    std::iter::once(host.joins).chain(host.others).filter(move |joins| joins.running(now))
}

/// A code for the app: put in the folder of the first running app that connects to `env`, or told to be none of this computer's (`elsewhere`) when
/// apps run and none does, or `closed` when none runs.
fn join(host: &Host<'_>, code: &str, env: Option<&str>) -> Value {
    let now = host.system.now();
    let mut any = false;
    for joins in running(host, now) {
        any = true;
        if joins.fits(env) {
            return match joins.submit(code, now, |bytes| host.system.random(bytes)) {
                Submitted::Running => json!({"v": 1, "app": "running"}),
                Submitted::Closed => json!({"v": 1, "app": "closed"}),
                Submitted::Refused => unavailable(),
            };
        }
    }
    // A code that is no code is refused whatever runs.
    if !join::is_code(code) {
        return unavailable();
    }
    json!({"v": 1, "app": if any { "elsewhere" } else { "closed" }})
}

/// A wake: `running` when an app is, else the app is opened hidden (once in `WAKE_EVERY_MS`) and the answer is `opened`. The time is kept
/// before the open and forgotten if it fails, so two wakes never open twice within the window.
fn wake(host: &Host<'_>) -> Value {
    let now = host.system.now();
    if let Some(joins) = running(host, now).next() {
        // A running app may have let go of its connection (its window hidden, a network that changed): it is told, with its next ask, to connect now.
        // (Running is the page's heartbeat, not its connection to your Sylo.) The answer is the same either way.
        let _ = joins.wake(now);
        return json!({"v": 1, "app": "running"});
    }
    if host.wakes.recent(now) {
        return json!({"v": 1, "app": "opened"});
    }
    if !login::is_bundle_id(host.app) || host.wakes.keep(now).is_err() {
        return unavailable();
    }
    if host.system.open_app(host.app) {
        json!({"v": 1, "app": "opened"})
    } else {
        host.wakes.forget();
        unavailable()
    }
}

/// A computer's name as a label: trimmed, 1 to 64 characters, with no control character (U+0000 to U+001F, U+007F to U+009F) and no line or
/// paragraph separator (U+2028, U+2029), which a label of the app's other screens could not hold. A name that does not fit gives none.
fn label(name: &str) -> Option<String> {
    if name.chars().any(|char| char.is_control() || matches!(char, '\u{2028}' | '\u{2029}')) {
        return None;
    }
    let name = name.trim();
    (1..=MAX_NAME).contains(&name.chars().count()).then(|| String::from(name))
}

fn unavailable() -> Value {
    json!({"v": 1, "error": "unavailable"})
}

fn say(output: &mut impl Write, message: &Value) -> io::Result<()> {
    let bytes = serde_json::to_vec(message).map_err(io::Error::other)?;
    let length = u32::try_from(bytes.len()).map_err(io::Error::other)?;
    output.write_all(&length.to_ne_bytes())?;
    output.write_all(&bytes)?;
    output.flush()
}

/// The app's host folder for the app `identifier` (its channel's: `im.sylo.desktop`, `im.sylo.desktop.staging`) whose data is under `home`:
/// the same one that app's host uses, since the identifier names both. On a Mac that is Application Support; `home` is the data folder's base
/// elsewhere (see `data_base`), where Tauri keeps an app's data under the identifier.
fn hands_folder(home: &std::path::Path, identifier: &str) -> PathBuf {
    if cfg!(target_os = "macos") {
        home.join("Library").join("Application Support").join(identifier).join("hands")
    } else {
        home.join(identifier).join("hands")
    }
}

/// The folder the ids are kept in, in that folder.
pub fn folder(home: &std::path::Path, identifier: &str) -> PathBuf {
    hands_folder(home, identifier).join(machine::DIR)
}

/// The folder the codes wait in, in that folder: the app's own host makes and reads the same one.
pub fn join_folder(home: &std::path::Path, identifier: &str) -> PathBuf {
    hands_folder(home, identifier).join(join::DIR)
}

/// What the app's host folder hangs from on this system, found from the environment as Tauri finds its `app_data_dir`: the home folder on a Mac,
/// `$XDG_DATA_HOME` (else `~/.local/share`) on Linux; on Windows `%LOCALAPPDATA%`, as Tauri's `app_local_data_dir`, where a PC's host keeps its folder
/// (`windows::link`), never the roaming one. None when that is not an absolute path.
fn data_base() -> Option<PathBuf> {
    let absolute = |name: &str| std::env::var_os(name).map(PathBuf::from).filter(|path| path.is_absolute());
    if cfg!(target_os = "windows") {
        absolute("LOCALAPPDATA")
    } else if cfg!(target_os = "linux") {
        absolute("XDG_DATA_HOME").or_else(|| absolute("HOME").map(|home| home.join(".local").join("share")))
    } else {
        absolute("HOME")
    }
}

/// Runs the host on the program's own standard input and output, for the app `identifier` (the one this build was made with); the program's exit
/// status.
pub fn run(identifier: &str) -> i32 {
    let Some(home) = data_base() else {
        return 1;
    };
    // A name that isn't one could point at any folder: the host answers nothing, as with no ids.
    if !crate::local_data::is_identifier(identifier) {
        return 1;
    }
    let machines = Machines::new(folder(&home, identifier));
    let joins = Joins::new(join_folder(&home, identifier));
    let others: Vec<Joins> = CHANNELS.into_iter().filter(|channel| *channel != identifier).map(|channel| Joins::new(join_folder(&home, channel))).collect();
    let wakes = Wakes::new(join_folder(&home, identifier));
    let host = Host { machines: &machines, joins: &joins, others: &others, wakes: &wakes, system: &Real, app: identifier };
    match serve(&mut io::stdin().lock(), &mut io::stdout().lock(), &host) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};
    use std::ffi::OsString;
    use std::io::Cursor;

    use serde_json::{Value, json};

    use super::{Host, Joins, Machines, System, Wakes, called, serve};
    use crate::hands::b64u;
    use crate::hands::testing::TempDir;

    const CODE: &str = "K7MPQ9WX4J";
    const NOW: u64 = 1_800_000_000_000;

    fn account(byte: u8) -> String {
        b64u::encode(&[byte; 32])
    }

    // The system a test stands in for: a name, a clock, and random bytes that differ at each call.
    struct Stub {
        name: Option<String>,
        now: Cell<u64>,
        calls: Cell<u8>,
        // The apps asked to open, and whether the system can open one.
        opened: RefCell<Vec<String>>,
        opens: Cell<bool>,
    }

    impl Stub {
        fn named(name: &str) -> Self {
            Self { name: Some(String::from(name)), now: Cell::new(NOW), calls: Cell::new(0), opened: RefCell::new(Vec::new()), opens: Cell::new(true) }
        }
    }

    impl System for Stub {
        fn computer(&self) -> Option<String> {
            self.name.clone()
        }

        fn now(&self) -> u64 {
            self.now.get()
        }

        fn random(&self, bytes: &mut [u8]) -> bool {
            self.calls.set(self.calls.get() + 1);
            for (at, byte) in bytes.iter_mut().enumerate() {
                *byte = self.calls.get().wrapping_mul(29).wrapping_add(at as u8);
            }
            true
        }

        fn open_app(&self, bundle_id: &str) -> bool {
            self.opened.borrow_mut().push(String::from(bundle_id));
            self.opens.get()
        }
    }

    const APP: &str = "im.sylo.desktop.staging";

    fn framed(messages: &[Value]) -> Vec<u8> {
        let mut bytes = Vec::new();
        for message in messages {
            let body = serde_json::to_vec(message).expect("json");
            bytes.extend_from_slice(&u32::try_from(body.len()).expect("short").to_ne_bytes());
            bytes.extend_from_slice(&body);
        }
        bytes
    }

    fn unframed(mut bytes: &[u8]) -> Vec<Value> {
        let mut messages = Vec::new();
        while !bytes.is_empty() {
            let length = u32::from_ne_bytes(bytes[..4].try_into().expect("a length")) as usize;
            messages.push(serde_json::from_slice(&bytes[4..4 + length]).expect("json"));
            bytes = &bytes[4 + length..];
        }
        messages
    }

    fn ask(host: &Host<'_>, requests: &[Value]) -> Vec<Value> {
        let mut out = Vec::new();
        serve(&mut Cursor::new(framed(requests)), &mut out, host).expect("served");
        unframed(&out)
    }

    // The ids and the codes of one test, in folders of its own.
    struct Rig {
        dir: TempDir,
        machines: Machines,
        joins: Joins,
        // The other channel's app, in a folder of its own.
        others: Vec<Joins>,
        wakes: Wakes,
        system: Stub,
    }

    impl Rig {
        fn new(name: &str) -> Self {
            let dir = TempDir::new("native-host");
            Self {
                machines: Machines::new(dir.path().join("machine")),
                joins: Joins::new(dir.path().join("join")),
                others: vec![Joins::new(dir.path().join("other-join"))],
                wakes: Wakes::new(dir.path().join("join")),
                system: Stub::named(name),
                dir,
            }
        }

        fn ask(&self, requests: &[Value]) -> Vec<Value> {
            ask(&Host { machines: &self.machines, joins: &self.joins, others: &self.others, wakes: &self.wakes, system: &self.system, app: APP }, requests)
        }

        fn one(&self, request: &Value) -> Value {
            self.ask(std::slice::from_ref(request)).remove(0)
        }

        fn waiting(&self) -> usize {
            std::fs::read_dir(self.dir.path().join("join"))
                .map_or(0, |entries| entries.filter_map(Result::ok).filter(|entry| entry.file_name().len() == 16).count())
        }
    }

    fn unavailable() -> Value {
        json!({"v": 1, "error": "unavailable"})
    }

    // The app makes an account's id; the browser's host reads it.
    fn made(machines: &Machines, byte: u8) -> String {
        machines
            .id_for(&account(byte), |bytes| {
                for (at, out) in bytes.iter_mut().enumerate() {
                    *out = byte.wrapping_mul(17).wrapping_add(at as u8);
                }
                true
            })
            .expect("an id")
    }

    // The program's folder for the ids is the one its own app's host makes, which the identifier names: each channel's own.
    #[test]
    fn the_folder_is_the_apps_own_for_each_channel() {
        // On a Mac `home` is the home folder; elsewhere it is the folder Tauri keeps an app's data folder under.
        let home = std::path::Path::new(if cfg!(windows) { r"C:\Users\ana\AppData\Local" } else { "/Users/ana" });
        let config: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).expect("the app's config");
        let production = config["identifier"].as_str().expect("an identifier");
        let under = |identifier: &str| {
            if cfg!(target_os = "macos") {
                home.join("Library/Application Support").join(identifier).join("hands")
            } else {
                home.join(identifier).join("hands")
            }
        };
        assert!(super::folder(home, production).starts_with(under(production)));
        let staging = super::folder(home, "im.sylo.desktop.staging");
        assert!(staging.starts_with(under("im.sylo.desktop.staging")));
        assert_ne!(staging, super::folder(home, production), "the staging app doesn't read production's ids");
        // The codes wait beside the ids, in the same host folder: the one the app's own host uses.
        assert_eq!(staging.parent(), super::join_folder(home, "im.sylo.desktop.staging").parent());
        assert!(super::join_folder(home, "im.sylo.desktop.staging").ends_with(std::path::Path::new("hands").join("join")));
        assert_ne!(super::join_folder(home, "im.sylo.desktop.staging"), super::join_folder(home, production));
    }

    // Linux and Windows name the computer, so the extension can tell this Chrome's computer from one that only says so.
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    #[test]
    fn this_computer_has_a_name_a_label_can_hold() {
        let name = super::computer_name().expect("a name");
        assert!(super::label(&name).is_some(), "{name:?}");
    }

    // The system's random numbers fill a buffer, and not with zeros twice.
    #[test]
    fn the_system_gives_random_bytes() {
        let (mut a, mut b) = ([0_u8; 32], [0_u8; 32]);
        assert!(super::system_random(&mut a) && super::system_random(&mut b));
        assert_ne!(a, b);
        assert_ne!(a, [0_u8; 32]);
    }

    #[test]
    fn started_by_chrome_for_an_extension_alone() {
        let args = |rest: &[&str]| called(std::iter::once(OsString::from("sylo-desktop")).chain(rest.iter().map(OsString::from)));
        let origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/";
        assert!(args(&[origin]));
        assert!(args(&[origin, "--parent-window=0"]));
        assert!(!args(&[]));
        assert!(!args(&["--login"]));
        for bad in [
            "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
            "chrome-extension://abcdefghijklmnopabcdefghijklmnoq/",
            "chrome-extension://short/",
            "https://abcdefghijklmnopabcdefghijklmnop/",
            "chrome-extension://abcdefghijklmnopabcdefghijklmnop/x/",
        ] {
            assert!(!args(&[bad]), "{bad}");
        }
    }

    #[test]
    fn answers_the_account_with_the_machine_the_app_made() {
        let rig = Rig::new("Beast");
        let (one, two) = (made(&rig.machines, 1), made(&rig.machines, 2));
        let request = json!({"v": 1, "type": "machine", "account": account(1)});
        let answers = rig.ask(&[request.clone(), request, json!({"v": 1, "type": "machine", "account": account(2)})]);
        assert_eq!(answers[0], json!({"v": 1, "machine": one}));
        assert_eq!(answers[1], answers[0], "the same account gets the same id");
        assert_eq!(answers[2], json!({"v": 1, "machine": two}));
        assert_ne!(one, two, "another account's is unrelated");
    }

    #[test]
    fn makes_no_id_for_an_account_the_app_has_none_for() {
        let rig = Rig::new("Beast");
        let answers = rig.ask(&[json!({"v": 1, "type": "machine", "account": account(3)})]);
        assert_eq!(answers, [unavailable()]);
        assert!(!rig.dir.path().join("machine").exists(), "a question makes nothing");
    }

    #[test]
    fn anything_but_the_questions_is_unavailable() {
        let rig = Rig::new("Beast");
        for request in [
            json!({"v": 1, "type": "machine"}),
            json!({"v": 1, "type": "machine", "account": "nope"}),
            json!({"v": 1, "type": "machine", "account": 5}),
            json!({"v": 2, "type": "machine", "account": account(1)}),
            json!({"v": 1, "type": "hello", "account": account(1)}),
            json!({"v": 1, "type": "machine", "account": account(1), "extra": true}),
            json!({"type": "machine", "account": account(1)}),
            json!({"v": "1", "type": "computer"}),
            json!({"v": 1, "type": 7}),
            json!([1, 2]),
            json!("machine"),
        ] {
            assert_eq!(rig.ask(std::slice::from_ref(&request)), [unavailable()], "{request}");
        }
        assert!(!rig.dir.path().join("machine").exists(), "nothing is kept for a question that isn't one");
        assert!(!rig.dir.path().join("join").exists());
    }

    #[test]
    fn the_computer_answers_its_name_from_the_system_each_time() {
        let rig = Rig::new("  Ana\u{2019}s MacBook Air ");
        let request = json!({"v": 1, "type": "computer"});
        assert_eq!(rig.one(&request), json!({"v": 1, "name": "Ana\u{2019}s MacBook Air"}), "trimmed");
        // Needs no account, no app and no folder of its own.
        assert!(!rig.dir.path().join("machine").exists());
        assert!(!rig.dir.path().join("join").exists());
        let mut other = Rig::new("Beast");
        assert_eq!(other.one(&request), json!({"v": 1, "name": "Beast"}));
        other.system.name = Some(String::from("Studio"));
        assert_eq!(other.one(&request), json!({"v": 1, "name": "Studio"}), "read again, not kept");
        other.system.name = None;
        assert_eq!(other.one(&request), unavailable(), "a system with none");
    }

    #[test]
    fn a_name_that_does_not_fit_a_label_is_unavailable() {
        let request = json!({"v": 1, "type": "computer"});
        let long = "x".repeat(65);
        let longest = "é".repeat(64);
        for (name, fits) in [
            ("Beast", true),
            ("B", true),
            (longest.as_str(), true),
            ("\u{1F4BB} Beast", true),
            ("", false),
            ("   ", false),
            (long.as_str(), false),
            ("Be\u{0}ast", false),
            ("Be\u{1F}ast", false),
            ("Be\u{7F}ast", false),
            ("Be\u{85}ast", false),
            ("Be\u{9F}ast", false),
            ("Be\u{2028}ast", false),
            ("Be\u{2029}ast", false),
            ("Be\nast", false),
            ("Beast\n", false),
            ("Be\tast", false),
        ] {
            let rig = Rig::new(name);
            let answer = rig.one(&request);
            if fits {
                assert_eq!(answer, json!({"v": 1, "name": name}), "{name:?}");
            } else {
                assert_eq!(answer, unavailable(), "{name:?}");
            }
        }
    }

    #[test]
    fn the_computer_takes_exactly_two_members() {
        let rig = Rig::new("Beast");
        for request in [
            json!({"v": 1, "type": "computer", "extra": 1}),
            json!({"v": 2, "type": "computer"}),
            json!({"v": 1}),
            json!({"type": "computer"}),
            json!({"v": 1, "type": "Computer"}),
        ] {
            assert_eq!(rig.one(&request), unavailable(), "{request}");
        }
    }

    fn join(code: &str) -> Value {
        json!({"v": 1, "type": "join", "code": code})
    }

    #[test]
    fn a_join_waits_for_a_running_app_and_for_none_that_is_closed() {
        let rig = Rig::new("Beast");
        // Closed: nothing is written, not even the folder.
        assert_eq!(rig.one(&join(CODE)), json!({"v": 1, "app": "closed"}));
        assert!(!rig.dir.path().join("join").exists());
        // The app touches its heartbeat: running, and the code waits.
        assert!(rig.joins.beat(NOW, ""));
        assert_eq!(rig.one(&join(CODE)), json!({"v": 1, "app": "running"}));
        assert_eq!(rig.waiting(), 1);
        // The app takes it once.
        assert_eq!(rig.joins.take(NOW + 1_000).as_deref(), Some(CODE));
        assert_eq!(rig.joins.take(NOW + 1_000), None);
        // The heartbeat goes stale: closed again, and nothing more is written.
        rig.system.now.set(NOW + 11_000);
        assert_eq!(rig.one(&join(CODE)), json!({"v": 1, "app": "closed"}));
        assert_eq!(rig.waiting(), 0);
    }

    #[test]
    fn a_join_is_written_for_the_app_to_read_with_the_time_it_was_asked() {
        let rig = Rig::new("Beast");
        assert!(rig.joins.beat(NOW, ""));
        rig.system.now.set(NOW + 2_000);
        assert_eq!(rig.one(&join(CODE)), json!({"v": 1, "app": "running"}));
        // Not yet 90 seconds old from when it was asked.
        assert_eq!(rig.joins.take(NOW + 2_000 + 89_999).as_deref(), Some(CODE));
    }

    #[test]
    fn only_a_code_written_as_a_link_writes_it_is_a_join() {
        let rig = Rig::new("Beast");
        assert!(rig.joins.beat(NOW, ""));
        let long = format!("{CODE}2");
        for code in ["K7MPQ9WX4K", "K7MPQ-9WX4J", "k7mpq9wx4j", long.as_str(), "K7MPQ9WX4", "", " K7MPQ9WX4J", "K7MPQ9WX4J\n", "K7MPQ 9WX4J"] {
            assert_eq!(rig.one(&join(code)), unavailable(), "{code:?}");
            assert_eq!(rig.waiting(), 0, "{code:?} wrote nothing");
        }
        for request in [
            json!({"v": 1, "type": "join"}),
            json!({"v": 1, "type": "join", "code": 5}),
            json!({"v": 1, "type": "join", "code": null}),
            json!({"v": 1, "type": "join", "code": ["K7MPQ9WX4J"]}),
            json!({"v": 2, "type": "join", "code": CODE}),
            json!({"v": 1, "type": "join", "code": CODE, "label": "x"}),
            json!({"type": "join", "code": CODE, "label": "x"}),
        ] {
            assert_eq!(rig.one(&request), unavailable(), "{request}");
        }
        assert_eq!(rig.waiting(), 0);
        assert_eq!(rig.one(&join(CODE)), json!({"v": 1, "app": "running"}));
    }

    #[test]
    fn no_answer_carries_the_code() {
        let rig = Rig::new("Beast");
        let mut answers = vec![rig.one(&join(CODE))];
        assert!(rig.joins.beat(NOW, ""));
        answers.push(rig.one(&join(CODE)));
        answers.push(rig.one(&join("K7MPQ9WX4K")));
        for _ in 0..5 {
            answers.push(rig.one(&join(CODE)));
        }
        assert!(answers.iter().any(|answer| answer["error"] == json!("unavailable")), "the cap refused");
        for answer in answers {
            assert!(!answer.to_string().contains("K7MPQ"), "{answer}");
        }
    }

    #[test]
    fn four_joins_wait_at_most() {
        let rig = Rig::new("Beast");
        assert!(rig.joins.beat(NOW, ""));
        let answers: Vec<Value> = (0..5).map(|_| rig.one(&join(CODE))).collect();
        for answer in &answers[..4] {
            assert_eq!(answer, &json!({"v": 1, "app": "running"}));
        }
        assert_eq!(answers[4], unavailable(), "a fifth");
        assert_eq!(rig.waiting(), 4);
    }

    fn join_for(code: &str, env: &str) -> Value {
        json!({"v": 1, "type": "join", "code": code, "env": env})
    }

    fn waiting_in(dir: &std::path::Path) -> usize {
        std::fs::read_dir(dir).map_or(0, |entries| entries.filter_map(Result::ok).filter(|entry| entry.file_name().len() == 16).count())
    }

    // The browser names one host for every Sylo app on the computer: when the program it starts is of one channel and the app that runs is another's,
    // the code still reaches the app that runs.
    #[test]
    fn a_join_reaches_the_app_that_runs_in_another_channel() {
        let rig = Rig::new("Beast");
        assert!(rig.others[0].beat(NOW, "staging"));
        assert_eq!(rig.one(&join(CODE)), json!({"v": 1, "app": "running"}));
        assert_eq!(waiting_in(&rig.dir.path().join("other-join")), 1);
        assert_eq!(rig.waiting(), 0, "nothing waits for the app that does not run");
        assert_eq!(rig.others[0].take(NOW).as_deref(), Some(CODE));
        // This program's own app is asked first when both run.
        assert!(rig.joins.beat(NOW, "staging"));
        assert_eq!(rig.one(&join(CODE)), json!({"v": 1, "app": "running"}));
        assert_eq!(rig.waiting(), 1);
        assert_eq!(waiting_in(&rig.dir.path().join("other-join")), 0);
    }

    // An extension says the environment it pairs with: the app that runs for another is told apart from none that runs.
    #[test]
    fn a_join_says_when_the_app_that_runs_is_for_another_environment() {
        let rig = Rig::new("Beast");
        assert_eq!(rig.one(&join_for(CODE, "staging")), json!({"v": 1, "app": "closed"}), "no app runs");
        assert!(rig.joins.beat(NOW, "local"));
        assert_eq!(rig.one(&join_for(CODE, "staging")), json!({"v": 1, "app": "elsewhere"}));
        assert_eq!(rig.waiting(), 0, "nothing is written for an app that can't use the code");
        // The extension's own environment reaches it; so does an extension that names none, as every extension did before.
        assert_eq!(rig.one(&join_for(CODE, "local")), json!({"v": 1, "app": "running"}));
        assert_eq!(rig.one(&join(CODE)), json!({"v": 1, "app": "running"}));
        assert_eq!(rig.waiting(), 2);
        // An app running for the other environment in the other channel is the one that gets it.
        assert!(rig.others[0].beat(NOW, "staging"));
        assert_eq!(rig.one(&join_for(CODE, "staging")), json!({"v": 1, "app": "running"}));
        assert_eq!(waiting_in(&rig.dir.path().join("other-join")), 1);
        assert_eq!(rig.waiting(), 2);
    }

    // An app that names no environment (an older build, or one that connects to none) is taken for one that fits.
    #[test]
    fn an_app_that_names_no_environment_fits_any() {
        let rig = Rig::new("Beast");
        assert!(rig.joins.beat(NOW, ""));
        assert_eq!(rig.one(&join_for(CODE, "staging")), json!({"v": 1, "app": "running"}));
    }

    #[test]
    fn a_join_names_an_environment_as_a_word_or_not_at_all() {
        let rig = Rig::new("Beast");
        assert!(rig.joins.beat(NOW, "staging"));
        for env in ["", "Staging", "stag ing", "stag1", "../staging", "abcdefghijklmnopq", "staging\n"] {
            assert_eq!(rig.one(&join_for(CODE, env)), unavailable(), "{env:?}");
        }
        for request in [
            json!({"v": 1, "type": "join", "code": CODE, "env": 3}),
            json!({"v": 1, "type": "join", "code": CODE, "env": null}),
            json!({"v": 1, "type": "join", "env": "staging", "label": "x"}),
        ] {
            assert_eq!(rig.one(&request), unavailable(), "{request}");
        }
        assert_eq!(rig.waiting(), 0);
        assert_eq!(rig.one(&join_for("K7MPQ9WX4K", "staging")), unavailable(), "not a code");
    }

    // A wake finds the app that runs in either channel, and opens nothing then.
    #[test]
    fn a_wake_finds_the_app_that_runs_in_another_channel() {
        let rig = Rig::new("Beast");
        assert!(rig.others[0].beat(NOW, "staging"));
        assert_eq!(rig.one(&wake()), json!({"v": 1, "app": "running"}));
        assert!(rig.system.opened.borrow().is_empty());
        assert!(rig.others[0].take_wake(NOW), "the app that runs is the one told");
        assert!(!rig.joins.take_wake(NOW));
    }

    // Every channel's app has a folder the host looks in, and the list is what the configurations say.
    #[test]
    fn the_channels_are_the_apps_identifiers() {
        let mut identifiers = Vec::new();
        for file in [include_str!("../../tauri.production.json"), include_str!("../../tauri.staging.json")] {
            let config: Value = serde_json::from_str(file).expect("a channel's configuration");
            identifiers.push(String::from(config["identifier"].as_str().expect("an identifier")));
        }
        let mut listed: Vec<String> = super::CHANNELS.iter().map(|channel| String::from(*channel)).collect();
        listed.sort();
        identifiers.sort();
        assert_eq!(listed, identifiers);
    }

    fn wake() -> Value {
        json!({"v": 1, "type": "wake"})
    }

    // The app is running: it is said so and nothing is opened.
    #[test]
    fn a_wake_of_a_running_app_opens_nothing() {
        let rig = Rig::new("Beast");
        assert!(rig.joins.beat(NOW, ""));
        assert_eq!(rig.one(&wake()), json!({"v": 1, "app": "running"}));
        assert!(rig.system.opened.borrow().is_empty());
        assert!(!rig.dir.path().join("join").join("woke").exists(), "nothing is kept for it");
        // ...but the app is told, with its next ask, to connect now if it is not (it may be hidden and let go of its connection)
        assert!(rig.joins.take_wake(NOW), "a marker waits for the running app");
        assert!(!rig.joins.take_wake(NOW), "taken once");
    }

    // A wake of an app that is not running opens it and leaves no marker for a later one: a launch connects by itself.
    #[test]
    fn a_wake_of_a_closed_app_leaves_no_marker() {
        let rig = Rig::new("Beast");
        assert_eq!(rig.one(&wake()), json!({"v": 1, "app": "opened"}));
        assert!(!rig.joins.take_wake(NOW));
        assert!(!rig.dir.path().join("join").join("wake").exists());
    }

    // The app is closed: its own bundle is opened, once, whatever follows within 30 seconds.
    #[test]
    fn a_wake_of_a_closed_app_opens_it_once_in_thirty_seconds() {
        let rig = Rig::new("Beast");
        assert_eq!(rig.one(&wake()), json!({"v": 1, "app": "opened"}));
        assert_eq!(*rig.system.opened.borrow(), [APP], "the app's own bundle id");
        rig.system.now.set(NOW + 29_000);
        assert_eq!(rig.one(&wake()), json!({"v": 1, "app": "opened"}), "still starting");
        assert_eq!(rig.system.opened.borrow().len(), 1, "no second open within 30 seconds");
        // After 30 seconds, still closed: opened again, once.
        rig.system.now.set(NOW + 30_000);
        assert_eq!(rig.one(&wake()), json!({"v": 1, "app": "opened"}));
        assert_eq!(rig.system.opened.borrow().len(), 2);
        // The app is up now: running, and no open.
        assert!(rig.joins.beat(NOW + 30_000, ""));
        assert_eq!(rig.one(&wake()), json!({"v": 1, "app": "running"}));
        assert_eq!(rig.system.opened.borrow().len(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn the_time_of_the_last_open_is_a_private_file_in_the_hosts_folder() {
        use std::os::unix::fs::PermissionsExt;
        let rig = Rig::new("Beast");
        assert_eq!(rig.one(&wake()), json!({"v": 1, "app": "opened"}));
        let folder = rig.dir.path().join("join");
        assert_eq!(std::fs::metadata(&folder).expect("folder").permissions().mode() & 0o777, 0o700);
        assert_eq!(std::fs::metadata(folder.join("woke")).expect("file").permissions().mode() & 0o777, 0o600);
        assert_eq!(rig.waiting(), 0, "it is no code");
        assert_eq!(rig.joins.take(NOW), None);
    }

    // A PC's wake before the app ever ran: there is no host folder, the host makes none, and nothing is started.
    #[cfg(windows)]
    #[test]
    fn on_a_pc_a_wake_with_no_host_folder_is_unavailable_and_makes_none() {
        let mut rig = Rig::new("Beast");
        let hands = rig.dir.path().join("hands");
        rig.joins = Joins::new(hands.join("join"));
        rig.wakes = Wakes::new(hands.join("join"));
        assert_eq!(rig.one(&wake()), unavailable());
        assert!(rig.system.opened.borrow().is_empty(), "nothing is started");
        assert!(!hands.exists(), "and no folder is made");
        // Once the app made its folder, the wake keeps its time inside it and opens.
        std::fs::create_dir(&hands).expect("the app's folder");
        assert_eq!(rig.one(&wake()), json!({"v": 1, "app": "opened"}));
        assert!(hands.join("join").join("woke").is_file());
        assert_eq!(*rig.system.opened.borrow(), [APP]);
    }

    // What starts the app on a PC is fixed in the program: the wake hands the start nothing of the request, and builds no path or argument here.
    #[test]
    fn a_pcs_wake_starts_the_apps_own_program_and_nothing_the_message_names() {
        let code = include_str!("native_host.rs").split("#[cfg(test)]\nmod tests").next().unwrap_or_default();
        let open = concat!(
            "#[cfg(target_os = \"windows\")]\n",
            "fn open_hidden(bundle_id: &str) -> bool {\n",
            "    login::is_bundle_id(bundle_id) && super::windows::open_at_login_hidden()\n",
            "}\n"
        );
        assert!(code.contains(open), "a PC's open is the one fixed start");
        assert_eq!(code.matches("open_at_login_hidden").count(), 2, "named in the open and in the module's words, and called nowhere else");
        assert!(code.contains("if host.system.open_app(host.app) {"), "the wake gives the open the build's own identifier alone");
        for other in ["Command::new(\"cmd", "current_exe", "CreateProcess", "ShellExecute"] {
            assert!(!code.contains(other), "{other}");
        }
    }

    // Chrome talks to the host over pipes: three requests in and three answers out, each whole, with nothing between them.
    #[test]
    fn a_conversation_over_pipes_is_framed_as_over_any_stream() {
        use std::io::{Read, Write};
        let rig = Rig::new("Beast");
        let (mut requests_out, mut requests_in) = std::io::pipe().expect("a pipe");
        let (mut answers_out, mut answers_in) = std::io::pipe().expect("a pipe");
        let requests = [json!({"v": 1, "type": "computer"}), wake(), json!({"v": 1, "type": "nothing"})];
        requests_in.write_all(&framed(&requests)).expect("written");
        drop(requests_in);
        let host = Host { machines: &rig.machines, joins: &rig.joins, others: &rig.others, wakes: &rig.wakes, system: &rig.system, app: APP };
        serve(&mut requests_out, &mut answers_in, &host).expect("served");
        drop(answers_in);
        let mut bytes = Vec::new();
        answers_out.read_to_end(&mut bytes).expect("read");
        assert_eq!(unframed(&bytes), [json!({"v": 1, "name": "Beast"}), json!({"v": 1, "app": "opened"}), unavailable()]);
    }

    // No opener, or one that fails: unavailable, and nothing is kept that would hold back the next wake.
    #[test]
    fn a_wake_that_cannot_open_the_app_is_unavailable() {
        let rig = Rig::new("Beast");
        rig.system.opens.set(false);
        assert_eq!(rig.one(&wake()), unavailable());
        assert!(!rig.dir.path().join("join").join("woke").exists());
        rig.system.opens.set(true);
        assert_eq!(rig.one(&wake()), json!({"v": 1, "app": "opened"}), "the next wake tries again");
        assert_eq!(rig.system.opened.borrow().len(), 2);
    }

    // Exactly two members, and version 1: nothing else is a wake and nothing else opens the app, whatever it names.
    #[test]
    fn a_wake_takes_exactly_two_members() {
        let rig = Rig::new("Beast");
        for request in [
            json!({"v": 1, "type": "wake", "extra": 1}),
            json!({"v": 1, "type": "wake", "app": "com.apple.Terminal"}),
            json!({"v": 1, "type": "wake", "bundle": "im.sylo.desktop"}),
            json!({"v": 2, "type": "wake"}),
            json!({"v": "1", "type": "wake"}),
            json!({"type": "wake"}),
            json!({"v": 1}),
            json!({"v": 1, "type": "Wake"}),
        ] {
            assert_eq!(rig.one(&request), unavailable(), "{request}");
        }
        assert!(rig.system.opened.borrow().is_empty());
        assert!(!rig.dir.path().join("join").exists());
    }

    // A build whose identifier is not a bundle id opens nothing.
    #[test]
    fn a_wake_opens_only_a_bundle_id() {
        let rig = Rig::new("Beast");
        for app in ["", "-g", "a b", "im.sylo/desktop"] {
            let host = Host { machines: &rig.machines, joins: &rig.joins, others: &[], wakes: &rig.wakes, system: &rig.system, app };
            assert_eq!(ask(&host, &[wake()]), [unavailable()], "{app:?}");
        }
        assert!(rig.system.opened.borrow().is_empty());
    }

    #[test]
    fn an_oversized_or_unreadable_request_ends_the_conversation() {
        let rig = Rig::new("Beast");
        let host = Host { machines: &rig.machines, joins: &rig.joins, others: &[], wakes: &rig.wakes, system: &rig.system, app: APP };
        let mut out = Vec::new();
        let huge = u32::try_from(2048).expect("short").to_ne_bytes().to_vec();
        serve(&mut Cursor::new(huge), &mut out, &host).expect("ends");
        assert_eq!(unframed(&out), [unavailable()]);
        // Cut short in the middle of a message: an error of the pipe, not an answer.
        let mut cut = framed(&[json!({"v": 1, "type": "machine", "account": account(1)})]);
        cut.truncate(10);
        assert!(serve(&mut Cursor::new(cut), &mut Vec::new(), &host).is_err());
        // Nothing to read at all ends quietly.
        assert!(serve(&mut Cursor::new(Vec::new()), &mut Vec::new(), &host).is_ok());
    }
}
