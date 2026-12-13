//! A PC's host and its own connection to your Sylo, as `macos::open` and `macos::connect` are a Mac's: the host's folder, the `Native` it reaches the
//! system through (`Windows`), and the `driver::System` its connection runs on, the socket of `socket` beside the PC's lock, name, randomness and power.
//! Where the person's Sylo lives on this PC, that socket goes to the runtime's door, with the door its file gives (`local`) and only to the runtime the
//! home's agent started (`runtime`).
//! What tells the driver that the system moved: the session's lock and unlock, through a window that is never shown (`WM_WTSSESSION_CHANGE`); sleep and
//! wake, through the power callback the home's agent hears too (`home::sleep`); and a change of the PC's addresses (`network`).
//!
//! The link is kept in the host's folder, its secret sealed for this user in a file beside it (`secret`) and never in the link's own file,
//! unless the seal can't be made: then the link is kept with its secret in the file, and every start tries the seal again.
//!
//! The host links, says how it stands and runs the ops of its hands (`exec::Exec::on`), none while Sylo itself runs elevated (`Windows::no_hands`).
//! While a call runs the PC is kept from sleeping idle and take-over's hooks are in place (`monitor`), whose stop chord pauses the host. Its home
//! folder is the user folder of the account Sylo runs as (`files::home`), read once as it opens: the files ops reach it, and a link makes `Sylo` in it.

#![allow(unsafe_code)]

use std::path::PathBuf;
use std::sync::mpsc;
use std::sync::{Arc, OnceLock};

use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Security::Cryptography::{BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Power::{ES_CONTINUOUS, ES_SYSTEM_REQUIRED, SetThreadExecutionState};
use windows::Win32::System::RemoteDesktop::{NOTIFY_FOR_THIS_SESSION, WTSRegisterSessionNotification};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, HWND_MESSAGE, MSG, RegisterClassExW, WINDOW_EX_STYLE, WM_WTSSESSION_CHANGE, WNDCLASSEXW,
    WS_OVERLAPPED,
};
use windows::core::{PCWSTR, w};

use super::super::commands::Hands;
use super::super::driver::{Driver, Event, System};
use super::super::edge;
use super::super::exec::Host;
use super::super::local::{self, Door};
use super::super::log;
use super::super::wire::Platform;
use super::Windows;
use super::monitor::Monitor;
use super::network;
use super::runtime::{self, Started};
use super::socket::{Runtime, Sockets};
use crate::home::Places;
use crate::home::keeper::LOCAL_FILE;
use crate::home::sleep::Power;

/// The host's own folder, in the app's local data folder.
const FOLDER: &str = "hands";
/// The label of a PC whose name the system doesn't give, as a Mac's is "Mac".
const UNNAMED: &str = "PC";
/// The class of the window the session's changes reach.
const CLASS: PCWSTR = w!("SyloHandsSession");

/// The host, with its folder made this person's alone; `None` when the app's local data folder can't be found or made so.
pub fn open(handle: &AppHandle) -> Option<Hands> {
    // The local data folder, never the roaming one: the link and the computer's id name this PC, and a profile that roams would carry them to another.
    let dir = handle.path().app_local_data_dir().ok()?.join(FOLDER);
    crate::home::private::folder(&dir).ok()?;
    if super::system::host_refusal().is_some() {
        log::event("hands.host_elevated", &[]);
    }
    let home = super::files::home();
    let native = Arc::new(Windows::in_app(handle.clone(), home.clone(), &dir));
    Some(Hands::open_on(Platform::Windows, native, &dir, home))
}

/// What the host's own connection reaches the PC through: the socket to this build's edge or to the runtime's door, and the PC's lock, name, randomness
/// and power, and take-over's hooks, which are there while a call runs.
struct Wired {
    sockets: Sockets,
    monitor: Monitor,
    /// Where the home is, found again for every attempt at the runtime's door, as a Mac finds it: the person may choose its folder after the host linked.
    home: Box<dyn Fn() -> Option<Places> + Send + Sync>,
    /// Where the program a home's runtime runs is (`runtime::folder`): the process `runtime.pid` names must run one from there.
    program: fn(&Places) -> PathBuf,
}

impl System for Wired {
    fn network(&self) -> Option<Arc<dyn crate::home::keeper::net::Network>> {
        Some(Arc::new(crate::home::keeper::net::System))
    }

    fn open(&self, attempt: u64, token: &str, events: &Driver) {
        self.sockets.open(attempt, token, events);
    }

    fn door(&self) -> Option<Door> {
        local::read(&(self.home)()?.root().join(LOCAL_FILE))
    }

    // The runtime's process is opened here and held until the attempt's request has gone, so its number can't pass to another process meanwhile.
    fn open_local(&self, attempt: u64, door: &Door, events: &Driver) {
        let started = (self.home)().and_then(|places| Started::of(&places, &(self.program)(&places)));
        let runtime = started.map(|started| Box::new(started) as Box<dyn Runtime>);
        if runtime.is_none() {
            log::event("hands.local", &[("runtime", 0)]);
        }
        self.sockets.open_local(attempt, door, runtime, events);
    }

    fn send(&self, attempt: u64, text: &str) {
        self.sockets.send(attempt, text);
    }

    fn send_binary(&self, attempt: u64, bytes: &[u8]) {
        self.sockets.send_binary(attempt, bytes);
    }

    fn close(&self, attempt: u64, code: u16) {
        self.sockets.close(attempt, code);
    }

    // The secure desktop counts as locked too: the lock screen and an elevation prompt are both one, and nothing reaches past either.
    fn locked(&self) -> bool {
        super::system::locked()
    }

    // The name the person typed for this PC, the one the extension's native host says and the sheet compares (`name`).
    fn name(&self) -> String {
        super::name::computer().unwrap_or_else(|| String::from(UNNAMED))
    }

    fn random(&self, bytes: &mut [u8]) -> bool {
        // SAFETY: fills exactly `bytes`, which outlives the call; a null algorithm handle with the flag asks for the system's preferred generator.
        unsafe { BCryptGenRandom(None, bytes, BCRYPT_USE_SYSTEM_PREFERRED_RNG).is_ok() }
    }

    // A thread's execution state is its own, and the driver calls this from its one thread alone: `ES_CONTINUOUS` holds it until that thread says otherwise.
    fn working(&self, working: bool) {
        let state = if working { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS };
        // SAFETY: plain flags for this thread.
        let _ = unsafe { SetThreadExecutionState(state) };
        self.monitor.working(working);
    }

    // Windows puts no running app to rest in the background as App Nap does: there is nothing to hold off.
    fn linked(&self, _linked: bool) {}
}

/// Gives the host its own connection to your Sylo, when this build (its identifier `identifier`) was made for an edge: its socket, and the PC's lock,
/// sleep, wake and network. A build made for none links to nothing, and the page's `hands_token` and `hands_unlink` say so.
pub fn connect(identifier: &str, hands: &Arc<Hands>) {
    let Some(edge) = edge::of_this_build(identifier) else {
        return;
    };
    // The stop chord pauses the host as the person's own Pause does; a host that has gone pauses nothing.
    let pausing = Arc::downgrade(hands);
    let monitor = Monitor::new(Arc::new(move || {
        if let Some(hands) = pausing.upgrade() {
            Host::pause(&*hands);
        }
    }));
    // The runtime's door is reached only from a build that links hands at all, as on a Mac: the same switch as the edge's.
    let identifier = String::from(identifier);
    let home = Box::new(move || Places::of(&identifier));
    let wired = Arc::new(Wired { sockets: Sockets::to(String::from(edge.url())), monitor, home, program: runtime::folder });
    let Some(driver) = hands.connect(&edge, wired) else {
        return;
    };
    if !watch_session(driver.clone()) {
        log::event("hands.session_unwatched", &[]);
    }
    if !network::watch(driver.clone()) {
        log::event("hands.network_unwatched", &[]);
    }
    let sleeps = driver;
    if !crate::home::sleep::watch(move |power| sleeps.send(event_of(power))) {
        log::event("hands.power_unwatched", &[]);
    }
}

/// What the driver hears of the PC's power: about to sleep, or awake again.
const fn event_of(power: Power) -> Event {
    match power {
        Power::WillSleep => Event::Sleep,
        Power::Awake => Event::Wake,
    }
}

/// Whether a window message says the session moved: locked or unlocked, or the console or a remote session came or went (another person on it, say).
/// The host then reads how it stands again, as it does at every tick anyway.
const fn moves_the_session(message: u32) -> bool {
    message == WM_WTSSESSION_CHANGE
}

/// Where the session's window tells what it hears: the one driver of the app's one host.
static SESSION: OnceLock<Driver> = OnceLock::new();

unsafe extern "system" fn session_said(window: HWND, message: u32, detail: WPARAM, more: LPARAM) -> LRESULT {
    if moves_the_session(message)
        && let Some(driver) = SESSION.get()
    {
        driver.send(Event::Status);
    }
    // SAFETY: what the system just called this window with, passed on unchanged.
    unsafe { DefWindowProcW(window, message, detail, more) }
}

/// A window that only takes messages (`HWND_MESSAGE`), never shown, registered for the session's changes, on the thread that goes on to serve it.
fn session_window() -> windows::core::Result<HWND> {
    // SAFETY: no name asks for this program's own module, which stays loaded.
    let module = unsafe { GetModuleHandleW(PCWSTR::null()) }?;
    let class = WNDCLASSEXW {
        cbSize: size_of::<WNDCLASSEXW>() as u32,
        lpfnWndProc: Some(session_said),
        hInstance: HINSTANCE(module.0),
        lpszClassName: CLASS,
        ..Default::default()
    };
    // SAFETY: a class of the size it says, whose name is a constant and whose procedure lives as long as the process.
    if unsafe { RegisterClassExW(&raw const class) } == 0 {
        return Err(windows::core::Error::from_thread());
    }
    // SAFETY: the class just registered, in this module, under the message-only parent, with no menu or creation data.
    let window = unsafe {
        CreateWindowExW(WINDOW_EX_STYLE(0), CLASS, w!("Sylo"), WS_OVERLAPPED, 0, 0, 0, 0, Some(HWND_MESSAGE), None, Some(HINSTANCE(module.0)), None)
    }?;
    // SAFETY: the window just made, on this thread, which serves it for the process's life; it is never unregistered, as it goes with the process.
    unsafe { WTSRegisterSessionNotification(window, NOTIFY_FOR_THIS_SESSION) }?;
    Ok(window)
}

/// Starts the thread that holds the session's window and serves it for good, telling `driver` of each change. False when it couldn't be made, then and
/// at any later call: the window is tried once a process.
fn watch_session(driver: Driver) -> bool {
    static WATCHING: OnceLock<bool> = OnceLock::new();
    *WATCHING.get_or_init(|| SESSION.set(driver).is_ok() && start_watching())
}

fn start_watching() -> bool {
    let (made, making) = mpsc::channel();
    let started = std::thread::Builder::new().name(String::from("sylo-hands-session")).spawn(move || {
        let made_one = session_window().is_ok();
        let _ = made.send(made_one);
        if !made_one {
            return;
        }
        let mut message = MSG::default();
        // SAFETY: a place for each message, on the thread that made the window, which is all this thread's messages are for.
        while unsafe { GetMessageW(&raw mut message, None, 0, 0) }.0 > 0 {
            // SAFETY: the message GetMessageW just gave.
            unsafe { DispatchMessageW(&raw const message) };
        }
    });
    started.is_ok() && making.recv().unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use windows::Win32::UI::WindowsAndMessaging::{WM_CLOSE, WM_POWERBROADCAST, WM_SETTINGCHANGE, WM_WTSSESSION_CHANGE};

    use super::{LOCAL_FILE, Power, Wired, event_of, moves_the_session};
    use crate::hands::connection::Failure;
    use crate::hands::driver::{Event, System, label_of};
    use crate::hands::windows::monitor::Monitor;
    use crate::hands::windows::runtime;
    use crate::hands::windows::socket::Sockets;

    // Its hooks are never placed here: a test holds the PC awake, and hears nobody's keys.
    fn wired() -> Wired {
        Wired {
            sockets: Sockets::to(String::from("ws://127.0.0.1:9/connect")),
            monitor: Monitor::unhooked(),
            home: Box::new(|| None),
            program: runtime::folder,
        }
    }

    #[test]
    fn a_change_of_the_session_is_told_and_no_other_message() {
        assert!(moves_the_session(WM_WTSSESSION_CHANGE));
        for other in [WM_CLOSE, WM_POWERBROADCAST, WM_SETTINGCHANGE, 0] {
            assert!(!moves_the_session(other), "{other}");
        }
    }

    #[test]
    fn sleep_and_wake_are_the_drivers_own() {
        assert!(matches!(event_of(Power::WillSleep), Event::Sleep));
        assert!(matches!(event_of(Power::Awake), Event::Wake));
    }

    // The PC says a name the person's other devices can show, and draws random bytes from the system: two draws never match.
    #[test]
    fn the_pc_has_a_label_and_the_systems_random_bytes() {
        let wired = wired();
        assert!(label_of(&wired).is_some_and(|label| !label.as_str().is_empty()));
        let (mut one, mut two) = ([0_u8; 32], [0_u8; 32]);
        assert!(wired.random(&mut one) && wired.random(&mut two));
        assert_ne!(one, two);
        // Held and let go again on this thread, as the driver's one thread does; nothing else is changed by it.
        wired.working(true);
        wired.working(false);
    }

    /// The folder of this test's own program, as this process stands in for the runtime.
    fn this_programs_folder(_: &crate::home::Places) -> std::path::PathBuf {
        std::env::current_exe().expect("this program").parent().expect("its folder").to_path_buf()
    }

    /// A PC's host whose home is under `dir`, its folder made, with no runtime yet.
    fn hosting_under(dir: &crate::hands::testing::TempDir) -> (Wired, crate::home::Places) {
        let places = crate::home::Places::under(dir.path());
        crate::home::private::folder(places.root()).expect("the home's folder");
        let found = places.clone();
        let wired = Wired {
            sockets: Sockets::to(String::from("ws://127.0.0.1:9/connect")),
            monitor: Monitor::unhooked(),
            home: Box::new(move || Some(found.clone())),
            program: this_programs_folder,
        };
        (wired, places)
    }

    /// Writes `text` to `path` as the home's agent does: the person's own private file, renamed into place.
    fn written(path: &std::path::Path, text: &str) {
        let _ = std::fs::remove_file(path.with_extension("new"));
        crate::home::private::write_whole(&path.with_extension("new"), path, text.as_bytes()).expect("written");
    }

    // Where the head names this PC as the home, the driver asks for the door before each attempt and opens the socket only with one. This process stands
    // in for the runtime the agent started: it listens at the door's port, and its number is the one in `runtime.pid`.
    #[test]
    fn a_pc_hosting_its_sylo_reaches_the_runtime_it_started_by_its_door_and_nothing_else() {
        use std::net::TcpListener;

        use crate::hands::b64u;
        use crate::hands::windows::socket::tests::Peer;

        let dir = crate::hands::testing::TempDir::new("link-door");
        let (wired, places) = hosting_under(&dir);
        assert!(wired.door().is_none(), "no door while the runtime doesn't listen");
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port on this machine");
        let port = listener.local_addr().expect("its address").port();
        let secret = b64u::encode(&[7; 32]);
        written(&places.root().join(LOCAL_FILE), &format!(r#"{{"port":{port},"secret":"{secret}"}}"#));
        let door = wired.door().expect("the door its file gives");
        assert_eq!(door.url(), format!("ws://127.0.0.1:{port}/host"));
        // As the supervisor writes it: a plain file in the home's private folder, whose DACL it takes.
        std::fs::write(places.started(), format!("{}\n", std::process::id())).expect("written");

        let (driver, events) = crate::hands::driver::Driver::for_tests();
        wired.open_local(1, &door, &driver);
        let mut peer = Peer::accept(&listener);
        assert!(peer.head.starts_with("GET /host HTTP/1.1\r\n"), "{}", peer.head);
        assert_eq!(peer.header("sylo-local"), Some(secret.as_str()));
        assert_eq!(peer.header("sec-websocket-protocol"), Some("sylo, sylo.host"));
        assert_eq!(peer.header("origin"), None);
        assert!(!peer.head.contains("sylo.bearer."), "no token goes to the runtime");
        peer.upgrade(Some("sylo.host"));
        assert!(matches!(events.recv_timeout(std::time::Duration::from_secs(20)), Ok(Event::Opened { attempt: 1 })));
        wired.close(1, 1000);
    }

    // The runtime's number is read as the door is, and checked: nothing goes to the port when the file is missing, names a process that has ended,
    // names one made after the file was last written (a number another process took since), or lets others in.
    #[test]
    fn a_pc_sends_nothing_to_the_door_unless_the_runtime_written_down_is_the_one_running() {
        use std::net::TcpListener;
        use std::time::{Duration, SystemTime};

        use crate::hands::b64u;
        use crate::hands::windows::socket::tests::nobody_connects;

        let dir = crate::hands::testing::TempDir::new("link-no-runtime");
        let (wired, places) = hosting_under(&dir);
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port on this machine");
        let port = listener.local_addr().expect("its address").port();
        written(&places.root().join(LOCAL_FILE), &format!(r#"{{"port":{port},"secret":"{}"}}"#, b64u::encode(&[7; 32])));
        let door = wired.door().expect("a door");
        let (driver, events) = crate::hands::driver::Driver::for_tests();
        let refused = |attempt: u64, why: &str| {
            wired.open_local(attempt, &door, &driver);
            let told = events.recv_timeout(Duration::from_secs(20));
            assert!(matches!(told, Ok(Event::Failed { attempt: failed, failure: Failure::Unreachable }) if failed == attempt), "{why}");
            nobody_connects(&listener);
        };
        let write_down = |text: &str| std::fs::write(places.started(), text).expect("written as the supervisor writes it");
        refused(1, "no runtime.pid");
        write_down("4294967292\n");
        refused(2, "a process that has ended");
        write_down(&format!("{}\n", std::process::id()));
        std::fs::File::options()
            .write(true)
            .open(places.started())
            .and_then(|file| file.set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(86_400)))
            .expect("its time set back");
        refused(3, "a number written down before the process was made");
        write_down(&format!("{}\n", std::process::id()));
        crate::home::private::tests::opened_up(&places.started());
        refused(4, "a file others may write");
        // A process that doesn't run the runtime's program where the build looks for it (`runtime::folder`): this test's own.
        std::fs::remove_file(places.started()).expect("removed");
        write_down(&format!("{}\n", std::process::id()));
        let found = places.clone();
        let as_built = Wired {
            sockets: Sockets::to(String::from("ws://127.0.0.1:9/connect")),
            monitor: Monitor::unhooked(),
            home: Box::new(move || Some(found.clone())),
            program: runtime::folder,
        };
        as_built.open_local(5, &door, &driver);
        assert!(matches!(events.recv_timeout(Duration::from_secs(20)), Ok(Event::Failed { attempt: 5, failure: Failure::Unreachable })));
        nobody_connects(&listener);
        // The door itself is read as a Mac reads it: a door file others may read is no door.
        crate::home::private::tests::opened_up(&places.root().join(LOCAL_FILE));
        assert!(wired.door().is_none());
    }

    // The connection, the hands and the extension's native host say one name for this PC, the one typed in Settings: the sheet that asks about
    // this computer's Chrome sets the extension's beside the host's, and must find them the same.
    #[test]
    fn the_connection_the_hands_and_the_native_host_say_the_one_name_typed_for_this_pc() {
        use crate::hands::commands::Native;

        let name = crate::hands::windows::name::computer().expect("a name");
        assert_eq!(wired().name(), name);
        assert_eq!(crate::hands::windows::Windows::new().computer(), Some(name.clone()));
        assert_eq!(crate::hands::native_host::computer_name(), Some(name.clone()));
        assert!(label_of(&wired()).is_some_and(|label| name.starts_with(label.as_str())), "the label is the name, or its first 40 characters");
        // On a PC whose name is short and all capitals the old read gives the same text, so the code is read too.
        let code = |source: &'static str| source.split("#[cfg(test)]").next().expect("the code");
        for (file, source) in [("link.rs", include_str!("link.rs")), ("mod.rs", include_str!("mod.rs")), ("native_host.rs", include_str!("../native_host.rs"))]
        {
            assert!(!code(source).contains("COMPUTERNAME"), "{file} reads the name for itself");
        }
    }

    // A PC linked by a build that kept the secret in the link's file comes up linked on this one, which seals the secret and takes it out of the file.
    #[test]
    fn a_host_that_opens_on_a_link_holding_its_secret_comes_up_linked_and_seals_it() {
        use std::sync::Arc;

        use crate::hands::commands::Hands;
        use crate::hands::kept::{self, LINK_FILE};
        use crate::hands::sealed::SECRET_FILE;
        use crate::hands::sealed::tests::linked;
        use crate::hands::windows::Windows;
        use crate::hands::wire::Platform;

        let dir = crate::hands::testing::TempDir::new("link-sealed");
        let folder = dir.path().join(super::FOLDER);
        crate::home::private::folder(&folder).expect("the host's folder");
        let edge = crate::hands::edge::parse("ws://127.0.0.1:9/connect").expect("an edge on this machine");
        let (link, ()) = linked(1);
        let secret = String::from(link.identity().expect("an identity").secret());
        kept::write(&folder.join(LINK_FILE), edge.env(), &link).expect("kept with its secret, as the build before kept it");
        let opened = || {
            let native = Arc::new(Windows { link_secret: Some(super::super::secret::store(&folder, "im.example.app")), ..Windows::new() });
            let hands = Arc::new(Hands::open_on(Platform::Windows, native, &folder, None));
            assert!(!hands.is_linked(), "the link is read as the host connects");
            hands.connect(&edge, Arc::new(wired())).expect("a connection");
            hands
        };
        let held = |name: &str| std::fs::read(folder.join(name)).expect("the file");
        assert!(opened().is_linked());
        let file: serde_json::Value = serde_json::from_slice(&held(LINK_FILE)).expect("JSON");
        assert_eq!((&file["version"], &file["link"]["secretIn"]), (&serde_json::json!(2), &serde_json::json!("dpapi")));
        for name in [LINK_FILE, SECRET_FILE] {
            assert!(!held(name).windows(secret.len()).any(|window| window == secret.as_bytes()), "{name} holds the secret as it was");
        }
        let record = crate::home::private::look(&folder.join(SECRET_FILE)).expect("the record");
        assert!(record.file && record.own && record.private, "{record:?}");
        // Started again, it is linked from the sealed secret and writes neither file again.
        let before = (held(LINK_FILE), held(SECRET_FILE));
        assert!(opened().is_linked());
        assert_eq!((held(LINK_FILE), held(SECRET_FILE)), before);
        // A record that no longer opens is no link, and nothing puts the secret back in a file.
        let mut record = held(SECRET_FILE);
        let last = record.len() - 3;
        record[last] ^= 1;
        let _ = std::fs::remove_file(folder.join("link-secret.new"));
        crate::home::private::write_whole(&folder.join("link-secret.new"), &folder.join(SECRET_FILE), &record).expect("written");
        assert!(!opened().is_linked());
        assert_eq!(held(LINK_FILE), before.0);
    }

    // Run by hand, each on its own, with the person at this PC: `cargo test --lib hands::windows::link::tests::by_hand -- --ignored --nocapture`.

    fn waits_for(events: &std::sync::mpsc::Receiver<Event>, what: &str, wanted: impl Fn(&Event) -> bool) {
        let until = std::time::Instant::now() + std::time::Duration::from_secs(90);
        while std::time::Instant::now() < until {
            if events.recv_timeout(std::time::Duration::from_secs(1)).is_ok_and(|event| wanted(&event)) {
                return;
            }
        }
        panic!("no {what} came within a minute and a half");
    }

    #[test]
    #[ignore = "needs a person to lock this PC (Windows+L) and sign in again"]
    fn by_hand_a_lock_and_an_unlock_are_told() {
        let (driver, events) = crate::hands::driver::Driver::for_tests();
        assert!(super::watch_session(driver), "the session's window was made");
        println!("Lock this PC (Windows+L), then sign in again.");
        waits_for(&events, "change of the session", |event| matches!(event, Event::Status));
    }

    #[test]
    #[ignore = "needs a person to turn Wi-Fi or the network off and on again"]
    fn by_hand_a_network_change_is_told_once_it_settles() {
        let (driver, events) = crate::hands::driver::Driver::for_tests();
        assert!(super::network::watch(driver), "the system took the registration");
        println!("Turn Wi-Fi (or the network) off, then on again.");
        waits_for(&events, "network change", |event| matches!(event, Event::Network));
    }

    /// The whole of a PC's connection against a real edge on this machine, as `macos/socket.rs`'s `live_against_a_local_edge` runs a Mac's: the
    /// driver, the connection's state machine and WinHTTP's socket, through hello, welcome and host_hello. Start a local edge that takes a dev token and
    /// the capability `windows_host`, then run, with the token in the environment and never on the command line:
    ///
    /// `SYLO_LIVE_EDGE_URL=ws://127.0.0.1:8787/connect SYLO_LIVE_DEV_TOKEN=... cargo test --lib by_hand_live_against_a_local_edge -- --ignored`
    #[test]
    #[ignore = "needs a local edge that takes Windows hosts, and a dev token"]
    fn by_hand_live_against_a_local_edge() {
        use std::sync::Arc;
        use std::time::{SystemTime, UNIX_EPOCH};

        use crate::hands::connection::State;
        use crate::hands::driver::{self, Up};
        use crate::hands::link::{EdgeToken, Identity};
        use crate::hands::wire::{HostCall, Platform};

        /// The host on its own: a PC's, running no call.
        struct Lone;

        impl Up for Lone {
            fn call(self: Arc<Self>, _: HostCall, _: u64) {}
            fn cancel(&self, _: &str) {}
            fn pause(&self) {}
            fn paused(&self) -> bool {
                false
            }
            fn ops(&self) -> Vec<&'static str> {
                Vec::new()
            }
            fn now(&self) -> u64 {
                SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX))
            }
            fn forget(&self, _: &str) {}
            fn moved(&self) {}
            fn platform(&self) -> Platform {
                Platform::Windows
            }
        }

        let (Ok(url), Ok(token)) = (std::env::var("SYLO_LIVE_EDGE_URL"), std::env::var("SYLO_LIVE_DEV_TOKEN")) else {
            panic!("set SYLO_LIVE_EDGE_URL and SYLO_LIVE_DEV_TOKEN");
        };
        let edge = crate::hands::edge::parse(&url).filter(|edge| edge.env() == "local").expect("an edge on this machine");
        let wired =
            Arc::new(Wired { sockets: Sockets::to(String::from(edge.url())), monitor: Monitor::unhooked(), home: Box::new(|| None), program: runtime::folder });
        let mut random = [0_u8; 56];
        assert!(wired.random(&mut random));
        let (seed, random) = random.split_at(8);
        let identity = Identity::from_random(random.try_into().expect("48 bytes")).expect("an identity");
        let lone = Arc::new(Lone);
        let system: Arc<dyn System> = wired;
        let running = driver::start(&lone, system, u64::from_le_bytes(seed.try_into().expect("8 bytes"))).expect("a driver");
        let driver = running.driver().clone();
        driver.send(Event::Linked { identity, token: Some(EdgeToken::unchecked(&token, lone.now() + 600_000)) });
        let until = std::time::Instant::now() + std::time::Duration::from_secs(60);
        while driver.shown().state != State::Online {
            assert!(std::time::Instant::now() < until, "the edge didn't take its host_hello");
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        std::thread::sleep(std::time::Duration::from_secs(3));
        assert_eq!(driver.shown().state, State::Online, "a host your Sylo refused would be closed by now");
        driver.send(Event::Unlinked);
    }
}
