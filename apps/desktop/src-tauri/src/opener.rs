//! Opens an address in the person's own browser, for the three places the app hands one over: the page's own links (the `link_open` command, which
//! waits for the system's opener and says how it went), a window its page opens anyway (`on_new_window`, the window itself never leaves the app),
//! and the download page a `.deb` build points to when a newer build exists (`updates`). The Chrome Web Store page the person opens to add the browser
//! extension opens in Google Chrome on a Mac or a PC that has it, because the extension is added to Chrome; the default browser is the fallback.

use std::process::Command;

use tauri::Url;

#[cfg(target_os = "windows")]
use std::path::{Path, PathBuf};

#[cfg(target_os = "linux")]
use std::{
    env,
    ffi::{OsStr, OsString},
    os::unix::ffi::{OsStrExt, OsStringExt},
    path::Path,
};

/// Whether `url` may be handed to the system at all: https, and no credentials in it.
fn may_open(url: &Url) -> bool {
    url.scheme() == "https" && url.username().is_empty() && url.password().is_none()
}

/// The addresses opened in Google Chrome when the computer has it: the Chrome Web Store, where the extension is added to the browser the person's Sylo
/// works through. (Other browsers can install from it too, but this extension is added to Chrome.)
fn wants_chrome(url: &Url) -> bool {
    url.host_str() == Some("chromewebstore.google.com")
}

/// `open` told to use Google Chrome by bundle id, for an address `may_open` allowed. It exits at once with a failure when no Chrome is installed.
fn chrome_command(url: &Url) -> Command {
    let mut command = Command::new("/usr/bin/open");
    command.args(["-b", "com.google.Chrome"]).arg(url.as_str());
    command.stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    command
}

/// Opens an https address in the system's browser, through no shell: `open` on macOS, `xdg-open` on Linux, and on Windows the URL handler
/// behind `start`. Anything else, the app's own pages among them, opens nowhere. False when nothing was handed to the system: the address isn't
/// one that may open, or the opener couldn't start (no `xdg-open` on a minimal system). On a Mac the Chrome Web Store goes to Chrome when it is
/// installed, on a thread of its own, since `open` is waited for to learn whether Chrome took the address; the call returns at once. On Windows
/// it goes to the Chrome App Paths names (`chrome_on_windows`).
pub fn open_in_browser(url: &Url) -> bool {
    if !may_open(url) {
        return false;
    }
    if cfg!(target_os = "macos") && wants_chrome(url) {
        let address = url.clone();
        let started = std::thread::Builder::new().name(String::from("sylo-open-chrome")).spawn(move || {
            // Without Chrome, `open -b` fails at once and the default browser (which says to switch) gets the address.
            if !chrome_command(&address).status().is_ok_and(|status| status.success()) {
                open_in_default(&address);
            }
        });
        if started.is_ok() {
            return true;
        }
    }
    if chrome_on_windows(url) {
        return true;
    }
    open_in_default(url)
}

/// Hands an address `may_open` allowed to the system's default browser, without waiting for the browser.
fn open_in_default(url: &Url) -> bool {
    // The browser outlives the call; the opener exits once it has handed the address over, and a thread waits for it so it leaves no zombie.
    let Ok(mut opener) = default_command(url).spawn() else {
        return false;
    };
    std::thread::spawn(move || opener.wait());
    true
}

/// The system's own opener for `url`, which the caller has checked: through no shell, the address as one argument that follows the program's own
/// (an address always starts with its scheme, so none is taken for an option).
fn default_command(url: &Url) -> Command {
    let mut command = if cfg!(target_os = "macos") {
        Command::new("/usr/bin/open")
    } else if cfg!(target_os = "windows") {
        let mut command = Command::new("rundll32.exe");
        command.arg("url.dll,FileProtocolHandler");
        command
    } else {
        Command::new("xdg-open")
    };
    #[cfg(target_os = "linux")]
    leave_appimage(&mut command);
    command.arg(url.as_str());
    command.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    command
}

/// Whether the page's own link may be handed to the system: a web address (http or https, with no credentials in it), a mail address, a phone
/// number or a text to one (`sms:`, which the Text card hands over). Never a file, a script, a page of the app or another app's scheme, whatever the page says.
fn may_open_link(url: &Url) -> bool {
    match url.scheme() {
        "https" | "http" => url.host_str().is_some_and(|host| !host.is_empty()) && url.username().is_empty() && url.password().is_none(),
        "mailto" | "tel" | "sms" => !url.path().is_empty(),
        _ => false,
    }
}

/// Why a link did not open.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum LinkFailure {
    /// The address isn't one that may open (`may_open_link`), or isn't an address.
    Refused,
    /// It may, and the system's opener couldn't start or said it opened nothing (no browser, no mail app).
    Unopened,
}

/// Waits for `command` and tells whether it ended well.
fn finished(mut command: Command) -> Result<(), LinkFailure> {
    match command.status() {
        Ok(status) if status.success() => Ok(()),
        _ => Err(LinkFailure::Unopened),
    }
}

/// Opens one of the page's links in the system: its default browser (or the app of its scheme), and waits for the system's opener, which exits
/// once it has handed the address over, so "opened" means the system took it and `Unopened` is a real answer when it didn't. On a Mac `open`
/// exits 0 only when an app took the address; on Windows the store's page is opened once Chrome started (`chrome_on_windows`). Blocks the thread
/// it runs on; the command runs it off the main one.
pub fn open_link(text: &str) -> Result<(), LinkFailure> {
    let Ok(url) = Url::parse(text.trim()) else {
        return Err(LinkFailure::Refused);
    };
    if !may_open_link(&url) {
        return Err(LinkFailure::Refused);
    }
    if cfg!(target_os = "macos") && may_open(&url) && wants_chrome(&url) && finished(chrome_command(&url)).is_ok() {
        return Ok(());
    }
    if chrome_on_windows(&url) {
        return Ok(());
    }
    finished(default_command(&url))
}

/// A window the page opened anyway (a script's `window.open`, a link that bypassed the page's own opener): its address goes to the system on a
/// thread of its own, and the window itself is never made. False for a blank one, or an address that may not open: nothing could be done for it.
pub fn open_new_window(url: &Url) -> bool {
    if !may_open_link(url) {
        return false;
    }
    let address = url.as_str().to_owned();
    std::thread::Builder::new().name(String::from("sylo-open-link")).spawn(move || open_link(&address)).is_ok()
}

/// Windows: the Chrome Web Store started in the Chrome that App Paths names, the person's own install first, then the machine's. False when there is
/// none or it didn't start, and the caller's default browser (which says to switch) gets the address. Chrome isn't waited for: with none running,
/// the program started is the browser itself and runs on, and a handle dropped on Windows leaves nothing behind.
#[cfg(target_os = "windows")]
fn chrome_on_windows(url: &Url) -> bool {
    chrome_for(url, app_paths::chrome).is_some_and(|program| chrome_at(&program, url).spawn().is_ok())
}

/// The Chrome App Paths names when its program is there: the one the store's page is started in, so "Chrome is here" means that button opens it.
#[cfg(target_os = "windows")]
pub(crate) fn chrome_program() -> Option<PathBuf> {
    app_paths::chrome()
}

/// Elsewhere nothing: a Mac's Chrome is `chrome_command`'s.
#[cfg(not(target_os = "windows"))]
const fn chrome_on_windows(_: &Url) -> bool {
    false
}

/// The Chrome `url` goes to: the one `find` gives, asked only for an address that may open and wants Chrome.
#[cfg(target_os = "windows")]
fn chrome_for(url: &Url, find: impl FnOnce() -> Option<PathBuf>) -> Option<PathBuf> {
    (may_open(url) && wants_chrome(url)).then(find).flatten()
}

/// Chrome at `program`, with an address `may_open` allowed as its one argument, through no shell. An address starts with its scheme, so Chrome
/// takes none for a switch.
#[cfg(target_os = "windows")]
fn chrome_at(program: &Path, url: &Url) -> Command {
    let mut command = Command::new(program);
    command.arg(url.as_str());
    command.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    command
}

/// The program an App Paths value names: its text up to its end, trimmed, without the quotes a setup may put around a path, when that is an
/// absolute path to a `chrome.exe`. Anything else names no Chrome.
#[cfg(target_os = "windows")]
fn chrome_named(value: &[u16]) -> Option<PathBuf> {
    let end = value.iter().position(|unit| *unit == 0).unwrap_or(value.len());
    let text = String::from_utf16(&value[..end]).ok()?;
    let text = text.trim();
    let text = text.strip_prefix('"').and_then(|text| text.strip_suffix('"')).unwrap_or(text).trim();
    let program = PathBuf::from(text);
    let named = program.file_name().and_then(|name| name.to_str()).is_some_and(|name| name.eq_ignore_ascii_case("chrome.exe"));
    (program.is_absolute() && named).then_some(program)
}

/// The first of `values` (App Paths' default values, in the order they're looked at, `None` where there is none) that names a Chrome that `is_there`.
#[cfg(target_os = "windows")]
fn first_chrome(values: impl IntoIterator<Item = Option<Vec<u16>>>, is_there: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    values.into_iter().flatten().filter_map(|value| chrome_named(&value)).find(|program| is_there(program))
}

/// Where Windows says Chrome is: the default value of the `chrome.exe` key of App Paths, which Chrome's setup writes so that the system can
/// start it by name, under the person's own hive (an install for them alone) and then the machine's.
#[cfg(target_os = "windows")]
#[allow(unsafe_code, reason = "the registry is a C interface; each call below has its SAFETY comment")]
mod app_paths {
    use std::path::{Path, PathBuf};

    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW};
    use windows::core::PCWSTR;

    /// The key, under either hive.
    const KEY: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe";

    /// The Chrome App Paths names, when its program is there: a key an install since removed left behind names nothing.
    pub(super) fn chrome() -> Option<PathBuf> {
        super::first_chrome([HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE].into_iter().map(|hive| default_value(hive, KEY)), Path::is_file)
    }

    /// The default value of `key` under `hive`, as wide text read through the registry's own API (an expandable one expanded), so a path of any
    /// characters comes back as it was written. `None` when the key or its value isn't there, or isn't text.
    pub(super) fn default_value(hive: HKEY, key: &str) -> Option<Vec<u16>> {
        let key: Vec<u16> = key.encode_utf16().chain([0]).collect();
        let mut bytes = 0_u32;
        // SAFETY: a key name that ends in 0 and lives through the call; asking for the size takes no buffer, and the default value is no name (null).
        let found = unsafe { RegGetValueW(hive, PCWSTR(key.as_ptr()), PCWSTR::null(), RRF_RT_REG_SZ, None, None, Some(&mut bytes)) };
        if found != ERROR_SUCCESS || bytes < 2 {
            return None;
        }
        let mut wide = vec![0_u16; (bytes as usize).div_ceil(2)];
        let mut size = u32::try_from(wide.len() * 2).ok()?;
        // SAFETY: the buffer holds `size` bytes, and the call writes no more than that and tells how many it wrote; the key is as above.
        let read = unsafe { RegGetValueW(hive, PCWSTR(key.as_ptr()), PCWSTR::null(), RRF_RT_REG_SZ, None, Some(wide.as_mut_ptr().cast()), Some(&mut size)) };
        if read != ERROR_SUCCESS {
            return None;
        }
        wide.truncate(size as usize / 2);
        Some(wide)
    }
}

/// What the AppImage's launch (the runtime and AppRun's hooks) put in the environment for the app itself: the identity of the image, the
/// GStreamer settings of its plugin hook and the theme its GTK hook forces (`GTK_THEME` is Adwaita's, whatever the person had chosen, and a
/// browser that reads it would wear it; the hook's `GDK_BACKEND=x11` line is commented out in the pinned Tauri, so that variable is the person's and stays).
/// Nothing outside the image has a use for them.
#[cfg(target_os = "linux")]
fn is_appimage_own(name: &OsStr) -> bool {
    let name = name.as_bytes();
    matches!(name, b"APPDIR" | b"APPIMAGE" | b"ARGV0" | b"OWD" | b"GTK_THEME" | b"APPIMAGE_GTK_THEME") || name.starts_with(b"GST_")
}

/// What an AppImage run (`APPIMAGE` set, and `APPDIR`, the folder the image is mounted at, an absolute path below the root) puts in `vars` that
/// only the image's own programs can use, and what each becomes in the environment of a program of the person's system: `None` to unset it, or
/// for a list of paths (`LD_LIBRARY_PATH`, `PATH`, `XDG_DATA_DIRS`, `GIO_EXTRA_MODULES`, and `LD_PRELOAD`, which also separates by spaces)
/// `Some(value)` with only its entries under `APPDIR` taken out, so the person's own entries stay. No list of the variables AppRun's hooks set
/// is kept here: any list with an entry under `APPDIR` loses it, and each variable the image made for itself (`is_appimage_own`) goes whole. A
/// variable that names nothing under `APPDIR` isn't listed, and outside an AppImage run nothing is.
#[cfg(target_os = "linux")]
fn appimage_env_changes(vars: impl IntoIterator<Item = (OsString, OsString)>) -> Vec<(OsString, Option<OsString>)> {
    let vars: Vec<(OsString, OsString)> = vars.into_iter().collect();
    let value_of = |wanted: &str| vars.iter().find(|(name, _)| name == wanted).map(|(_, value)| value);
    let (Some(_), Some(appdir)) = (value_of("APPIMAGE"), value_of("APPDIR")) else {
        return Vec::new();
    };
    // The root would hold every absolute path, and a relative folder none that the environment means.
    let appdir = Path::new(appdir);
    if !appdir.is_absolute() || appdir.parent().is_none() {
        return Vec::new();
    }
    let mut changes = Vec::new();
    for (name, value) in &vars {
        if is_appimage_own(name) {
            changes.push((name.clone(), None));
            continue;
        }
        let separators: &[u8] = if name.as_bytes() == b"LD_PRELOAD" { b": " } else { b":" };
        let entries: Vec<&[u8]> = value.as_bytes().split(|byte| separators.contains(byte)).collect();
        let under = |entry: &&[u8]| !entry.is_empty() && Path::new(OsStr::from_bytes(entry)).starts_with(appdir);
        if !entries.iter().any(under) {
            continue;
        }
        let kept: Vec<&[u8]> = entries.into_iter().filter(|entry| !under(entry) && !entry.is_empty()).collect();
        // Nothing but the image's own entries left: the variable wasn't the person's at all.
        let rest = (!kept.is_empty()).then(|| OsString::from_vec(kept.join(&separators[0])));
        changes.push((name.clone(), rest));
    }
    changes.sort();
    changes
}

/// Makes `command`, which starts a program of the person's system, leave the AppImage's environment behind (`appimage_env_changes`): the image's
/// libraries, its GStreamer and GTK settings and its place on `PATH` are for its own programs, and a browser or an opener of the host that loads
/// them can fail or misbehave. Only an AppImage run changes anything.
#[cfg(target_os = "linux")]
pub(crate) fn leave_appimage(command: &mut Command) {
    for (name, value) in appimage_env_changes(env::vars_os()) {
        match value {
            Some(value) => command.env(name, value),
            None => command.env_remove(name),
        };
    }
}

#[cfg(test)]
mod tests {
    use tauri::Url;

    use super::{LinkFailure, chrome_command, may_open, may_open_link, open_link, wants_chrome};

    #[test]
    fn only_https_addresses_without_credentials_open() {
        let opens = |text: &str| may_open(&Url::parse(text).expect("a test address parses"));
        assert!(opens("https://link.example/download/linux/deb"));
        for other in [
            "http://link.example/",
            "file:///etc/passwd",
            "tauri://localhost/",
            "javascript:alert(1)",
            "https://user@link.example/",
            "https://user:pass@link.example/",
        ] {
            assert!(!opens(other), "{other}");
        }
    }

    #[test]
    fn a_page_link_may_be_a_web_address_a_mail_address_a_phone_number_or_a_text() {
        let opens = |text: &str| may_open_link(&Url::parse(text).expect("a test address parses"));
        for address in [
            "https://slack.com/oauth/v2/authorize?client_id=1",
            "http://link.example/a",
            // a page on this computer or its network: any host, port and a query that holds another address
            "http://localhost:4890/?scene=a&api=http://localhost:5010&dev=0",
            "http://127.0.0.1:3000/",
            "http://192.168.1.20:8080/a/b?x=1#frag",
            "http://[::1]:5173/",
            "mailto:hello@sylo.im",
            "mailto:a@b.example?subject=Hi",
            "tel:+15551234567",
            "sms:+15551234567&body=Running%20late",
            "sms:+15551234567?body=Running%20late",
        ] {
            assert!(opens(address), "{address}");
        }
        for other in [
            "file:///etc/passwd",
            "tauri://localhost/",
            "javascript:alert(1)",
            "data:text/html,hello",
            "about:blank",
            "ssh://host/",
            "x-apple.systempreferences:com.apple.preference.security",
            "https://user@link.example/",
            "https://user:pass@link.example/",
            "http://user:pass@link.example/",
            "mailto:",
            "tel:",
            "sms:",
            "smsto://x",
        ] {
            assert!(!opens(other), "{other}");
        }
    }

    #[test]
    fn an_address_that_may_not_open_is_refused_before_anything_starts() {
        for text in ["", "not an address", "file:///etc/passwd", "javascript:alert(1)", "https://user:pass@link.example/", "-a Calculator"] {
            assert_eq!(open_link(text), Err(LinkFailure::Refused), "{text:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_opener_is_waited_for_and_its_failure_is_an_answer() {
        use std::process::Command;

        use super::finished;
        assert_eq!(finished(Command::new("/usr/bin/true")), Ok(()));
        assert_eq!(finished(Command::new("/usr/bin/false")), Err(LinkFailure::Unopened));
        assert_eq!(finished(Command::new("/nonexistent/opener")), Err(LinkFailure::Unopened), "an opener that can't start");
    }

    #[test]
    fn the_extensions_store_page_alone_is_opened_in_chrome() {
        let wants = |text: &str| wants_chrome(&Url::parse(text).expect("a test address parses"));
        assert!(wants("https://chromewebstore.google.com/detail/ibjjkpklpgadghnpbgffdbbhclipigfl"));
        for other in [
            "https://link.example/download",
            "https://chromewebstore.google.com.example/detail/x",
            "https://example.com/?u=chromewebstore.google.com",
            "https://google.com/",
        ] {
            assert!(!wants(other), "{other}");
        }
        let command = chrome_command(&Url::parse("https://chromewebstore.google.com/detail/x").expect("parses"));
        let args: Vec<_> = command.get_args().map(|arg| arg.to_string_lossy().into_owned()).collect();
        assert_eq!(command.get_program(), "/usr/bin/open");
        assert_eq!(args, ["-b", "com.google.Chrome", "https://chromewebstore.google.com/detail/x"], "by bundle id, through no shell");
    }

    #[cfg(target_os = "windows")]
    mod on_windows {
        use std::path::{Path, PathBuf};

        use tauri::Url;
        use windows::Win32::System::Registry::HKEY_CURRENT_USER;

        use super::super::{app_paths, chrome_at, chrome_for, chrome_named, chrome_on_windows, first_chrome};

        const STORE: &str = "https://chromewebstore.google.com/detail/ibjjkpklpgadghnpbgffdbbhclipigfl";
        const PROGRAM: &str = r"C:\Program Files\Google\Chrome\Application\chrome.exe";

        fn wide(text: &str) -> Vec<u16> {
            text.encode_utf16().collect()
        }

        fn named(text: &str) -> Option<PathBuf> {
            chrome_named(&wide(text))
        }

        #[test]
        fn an_app_paths_value_names_chrome_plain_or_quoted() {
            let program = Some(PathBuf::from(PROGRAM));
            assert_eq!(named(PROGRAM), program);
            assert_eq!(named(&format!("\"{PROGRAM}\"")), program, "quoted");
            assert_eq!(named(&format!("  \"{PROGRAM}\" \t")), program, "with spaces around");
            assert_eq!(chrome_named(&[wide(PROGRAM), vec![0], wide("left over")].concat()), program, "up to its end");
            let own = r"C:\Users\Zoë\AppData\Local\Google\Chrome\Application\CHROME.EXE";
            assert_eq!(named(own), Some(PathBuf::from(own)), "an install for the person alone, in any case");
            for nothing in
                ["", "   ", "\"\"", "\"", "chrome.exe", r"Google\Chrome\Application\chrome.exe", r"C:\Program Files\Microsoft\Edge\msedge.exe", r"C:\Chrome\"]
            {
                assert_eq!(named(nothing), None, "{nothing:?}");
            }
            assert_eq!(named(&format!("\"{PROGRAM}\" --profile-directory=Default")), None, "a command line is no path");
            let odd: Vec<u16> = wide(r"C:\x").into_iter().chain([0xD800]).chain(wide(r"\chrome.exe")).collect();
            assert_eq!(chrome_named(&odd), None, "not text");
        }

        #[test]
        fn the_persons_own_chrome_first_then_the_machines_and_only_one_that_is_there() {
            let own = r"C:\Users\x\AppData\Local\Google\Chrome\Application\chrome.exe";
            let there = |_: &Path| true;
            assert_eq!(first_chrome([Some(wide(own)), Some(wide(PROGRAM))], there), Some(PathBuf::from(own)));
            assert_eq!(first_chrome([None, Some(wide(PROGRAM))], there), Some(PathBuf::from(PROGRAM)), "no value of the person's");
            assert_eq!(first_chrome([Some(Vec::new()), Some(wide(PROGRAM))], there), Some(PathBuf::from(PROGRAM)), "an empty one");
            let gone = |program: &Path| program != Path::new(own);
            assert_eq!(first_chrome([Some(wide(own)), Some(wide(PROGRAM))], gone), Some(PathBuf::from(PROGRAM)), "a removed install's key");
            assert_eq!(first_chrome([None, None], there), None);
            assert_eq!(first_chrome([Some(wide(own))], |_: &Path| false), None);
        }

        #[test]
        fn the_store_goes_to_chrome_when_there_is_one_and_nothing_else_does() {
            let url = |text: &str| Url::parse(text).expect("a test address parses");
            assert_eq!(chrome_for(&url(STORE), || Some(PathBuf::from(PROGRAM))), Some(PathBuf::from(PROGRAM)));
            assert_eq!(chrome_for(&url(STORE), || None), None, "the default browser, then");
            for other in ["https://link.example/download", "https://chromewebstore.google.com.example/detail/x", "http://chromewebstore.google.com/detail/x"] {
                assert_eq!(chrome_for(&url(other), || panic!("Chrome isn't looked for: {other}")), None, "{other}");
            }
            let command = chrome_at(Path::new(PROGRAM), &url(STORE));
            let args: Vec<_> = command.get_args().map(|arg| arg.to_string_lossy().into_owned()).collect();
            assert_eq!(command.get_program(), PROGRAM);
            assert_eq!(args, [STORE], "the address as its one argument, through no shell");
        }

        /// Reads only: the key a machine without Chrome lacks, and one no machine has.
        #[test]
        fn the_registry_names_a_chrome_that_is_there_or_none() {
            assert_eq!(app_paths::default_value(HKEY_CURRENT_USER, r"SOFTWARE\example.invalid\no such key"), None);
            if let Some(program) = app_paths::chrome() {
                let name = program.file_name().and_then(|name| name.to_str()).unwrap_or_default();
                assert!(program.is_file() && name.eq_ignore_ascii_case("chrome.exe"), "{}", program.display());
            }
        }

        #[test]
        #[ignore = "starts Chrome on the desktop and loads the store: run by hand on a PC with Chrome and another default browser"]
        fn the_store_page_opens_in_this_pcs_chrome() {
            assert!(chrome_on_windows(&Url::parse(STORE).expect("parses")), "Chrome found and started");
        }
    }

    #[cfg(target_os = "linux")]
    mod appimage {
        use std::ffi::OsString;

        use super::super::appimage_env_changes;

        const APPDIR: &str = "/tmp/.mount_SyloXY1234";
        const IMAGE: (&str, &str) = ("APPIMAGE", "/home/p/Sylo.AppImage");

        type Change = (String, Option<String>);

        fn changes(vars: &[(&str, &str)]) -> Vec<Change> {
            let vars = vars.iter().map(|(name, value)| (OsString::from(name), OsString::from(value)));
            appimage_env_changes(vars).into_iter().map(|(name, value)| (name.into_string().unwrap(), value.map(|value| value.into_string().unwrap()))).collect()
        }

        /// `changes` of an AppImage run (`APPIMAGE` and `APPDIR` set) with these variables besides.
        fn in_image(vars: &[(&str, &str)]) -> Vec<Change> {
            let mut all = vec![IMAGE, ("APPDIR", APPDIR)];
            all.extend_from_slice(vars);
            changes(&all).into_iter().filter(|(name, _)| name != "APPDIR" && name != "APPIMAGE").collect()
        }

        fn unset(name: &str) -> Change {
            (name.to_owned(), None)
        }

        fn set(name: &str, value: &str) -> Change {
            (name.to_owned(), Some(value.to_owned()))
        }

        #[test]
        fn the_images_own_variables_and_every_gstreamer_variable_go() {
            let got = changes(&[
                IMAGE,
                ("APPDIR", APPDIR),
                ("ARGV0", "./Sylo.AppImage"),
                ("OWD", "/home/p"),
                ("GTK_THEME", "Adwaita:light"),
                ("APPIMAGE_GTK_THEME", "Adwaita:light"),
                ("GST_PLUGIN_SYSTEM_PATH_1_0", "/tmp/.mount_SyloXY1234/usr/lib/gstreamer-1.0"),
                ("GST_REGISTRY_REUSE_PLUGIN_SCANNER", "no"),
                ("GST_DEBUG", "3"),
                ("HOME", "/home/p"),
                // The pinned GTK hook has this line commented out, so it is the person's.
                ("GDK_BACKEND", "wayland"),
            ]);
            assert_eq!(
                got,
                [
                    unset("APPDIR"),
                    unset("APPIMAGE"),
                    unset("APPIMAGE_GTK_THEME"),
                    unset("ARGV0"),
                    unset("GST_DEBUG"),
                    unset("GST_PLUGIN_SYSTEM_PATH_1_0"),
                    unset("GST_REGISTRY_REUSE_PLUGIN_SCANNER"),
                    unset("GTK_THEME"),
                    unset("OWD"),
                ]
            );
        }

        #[test]
        fn a_list_loses_only_its_entries_under_the_image() {
            let got = in_image(&[
                ("LD_LIBRARY_PATH", "/tmp/.mount_SyloXY1234/usr/lib:/tmp/.mount_SyloXY1234/usr/lib/x86_64-linux-gnu:/opt/p/lib"),
                ("PATH", "/tmp/.mount_SyloXY1234/usr/bin:/usr/local/bin:/usr/bin:/tmp/.mount_SyloXY1234/usr/sbin:/bin"),
                ("XDG_DATA_DIRS", "/tmp/.mount_SyloXY1234/usr/share:/usr/share:/usr/local/share:"),
                ("LD_PRELOAD", "/tmp/.mount_SyloXY1234/usr/lib/libx.so /opt/p/liby.so:/tmp/.mount_SyloXY1234/usr/lib/libz.so"),
            ]);
            assert_eq!(
                got,
                [
                    set("LD_LIBRARY_PATH", "/opt/p/lib"),
                    set("LD_PRELOAD", "/opt/p/liby.so"),
                    set("PATH", "/usr/local/bin:/usr/bin:/bin"),
                    set("XDG_DATA_DIRS", "/usr/share:/usr/local/share"),
                ]
            );
        }

        #[test]
        fn a_variable_of_only_the_images_entries_is_unset() {
            let got = in_image(&[
                ("LD_LIBRARY_PATH", "/tmp/.mount_SyloXY1234/usr/lib"),
                // The GTK hook writes `$APPDIR//usr/...`, with two slashes.
                ("GSETTINGS_SCHEMA_DIR", "/tmp/.mount_SyloXY1234//usr/share/glib-2.0/schemas"),
                ("GDK_PIXBUF_MODULE_FILE", "/tmp/.mount_SyloXY1234/usr/lib/gdk-pixbuf-2.0/2.10.0/loaders.cache"),
                ("GTK_PATH", "/tmp/.mount_SyloXY1234/usr/lib/gtk-3.0:/tmp/.mount_SyloXY1234/usr/lib/gtk-3.0/modules"),
                ("PYTHONHOME", APPDIR),
            ]);
            assert_eq!(
                got,
                [unset("GDK_PIXBUF_MODULE_FILE"), unset("GSETTINGS_SCHEMA_DIR"), unset("GTK_PATH"), unset("LD_LIBRARY_PATH"), unset("PYTHONHOME"),]
            );
        }

        #[test]
        fn what_names_nothing_under_the_image_is_left_alone() {
            let got = in_image(&[
                ("HOME", "/home/p"),
                ("PATH", "/usr/local/bin:/usr/bin"),
                ("LD_LIBRARY_PATH", "/opt/p/lib"),
                ("XDG_DATA_DIRS", ""),
                // A neighbour that has the image's folder name as a prefix isn't under it, nor is a path that only contains it.
                ("DATA_A", "/tmp/.mount_SyloXY12345/usr"),
                ("DATA_B", "/home/p/tmp/.mount_SyloXY1234/usr"),
                ("DATA_C", "/tmp/.mount_SyloXY123"),
            ]);
            assert_eq!(got, Vec::new());
        }

        #[test]
        fn outside_an_image_run_nothing_changes() {
            let leaks = [("GST_PLUGIN_PATH_1_0", "/tmp/.mount_SyloXY1234/usr/lib/gstreamer-1.0"), ("LD_LIBRARY_PATH", "/tmp/.mount_SyloXY1234/usr/lib")];
            // No APPIMAGE, or no APPDIR: not a run of the image.
            assert_eq!(changes(&leaks), Vec::new());
            let mut no_dir = vec![IMAGE];
            no_dir.extend_from_slice(&leaks);
            assert_eq!(changes(&no_dir), Vec::new());
            // An APPDIR that is the root or not absolute would match what it must not.
            for dir in ["/", "", "mount", "./mount"] {
                let mut odd = vec![IMAGE, ("APPDIR", dir), ("PATH", "/usr/bin:mount/bin")];
                odd.extend_from_slice(&leaks);
                assert_eq!(changes(&odd), Vec::new(), "{dir:?}");
            }
        }
    }
}
