//! The app a call works in (rule 16): the installed app an `app` argument names, by its bundle id or else by the name the system shows
//! for it, and whether it runs. Read from the system alone; nothing here reads anything inside an app.

#![allow(unsafe_code)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use objc2::msg_send;
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyClass, AnyObject};
use objc2_app_kit::{NSRunningApplication, NSWorkspace};
use objc2_foundation::{NSFileManager, NSString, NSURL};

use super::super::chats::Link;
use super::super::ops::URL_BROWSERS;
use super::super::queue::Stop;
use super::super::sensitive::OWN_APP;

/// Where macOS keeps apps, and the person their own. An app elsewhere is named by its bundle id.
const FOLDERS: [&str; 5] =
    ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities", "/System/Library/CoreServices/Applications"];
/// How long an app gets to start.
const START_WAIT: Duration = Duration::from_secs(10);

/// The bundle ids of the installed apps whose name, as the system shows it, is `name` ignoring case, each once.
pub fn named(name: &str, home: Option<&str>) -> Vec<String> {
    let wanted = name.to_lowercase();
    let mut folders: Vec<PathBuf> = FOLDERS.iter().map(PathBuf::from).collect();
    folders.extend(home.map(|home| Path::new(home).join("Applications")));
    let mut found: Vec<String> = Vec::new();
    autoreleasepool(|_| {
        let files = NSFileManager::defaultManager();
        for app in folders.iter().filter_map(|folder| fs::read_dir(folder).ok()).flatten().filter_map(Result::ok).map(|entry| entry.path()) {
            let Some(path) = app.to_str().filter(|_| app.extension().is_some_and(|extension| extension == "app")) else { continue };
            let path = NSString::from_str(path);
            let shown = files.displayNameAtPath(&path).to_string();
            let shown = shown.strip_suffix(".app").unwrap_or(&shown);
            if shown.to_lowercase() != wanted {
                continue;
            }
            if let Some(id) = super::picker::bundle_id(&NSURL::fileURLWithPath(&path)).filter(|id| !found.contains(id)) {
                found.push(id);
            }
        }
    });
    found
}

/// The bundle id the policy knows the app by: Sylo's own for this app whatever id this build has, so it is protected like any other.
pub fn known_as(id: String) -> String {
    let own = autoreleasepool(|_| {
        let bundles = AnyClass::get(c"NSBundle")?;
        // SAFETY: +[NSBundle mainBundle] gives the app's bundle or nil; -bundleIdentifier gives a string or nil.
        let own: Option<Retained<NSString>> = unsafe {
            let bundle: Option<Retained<AnyObject>> = msg_send![bundles, mainBundle];
            match bundle {
                Some(bundle) => msg_send![&bundle, bundleIdentifier],
                None => None,
            }
        };
        own.map(|own| own.to_string())
    });
    if own.is_some_and(|own| own.eq_ignore_ascii_case(&id)) { String::from(OWN_APP) } else { id }
}

/// The process of the running app with that bundle id: never this app's own, whatever its id.
pub fn pid(id: &str) -> Option<i32> {
    let own = i32::try_from(std::process::id()).ok()?;
    autoreleasepool(|_| {
        let running = NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(id));
        running.iter().filter(|app| !app.isTerminated()).find_map(|app| {
            // SAFETY: -processIdentifier takes nothing and gives a pid_t, -1 for an app without a process.
            let pid: i32 = unsafe { msg_send![&*app, processIdentifier] };
            another(pid, own)
        })
    })
}

// A process id that names a process, and not this app's own: Sylo never reads its own windows, its Ask among them.
fn another(pid: i32, own: i32) -> Option<i32> {
    (pid > 0 && pid != own).then_some(pid)
}

/// The command that starts an app hidden and behind everything, as setup does before the system is asked about it. Only a bundle id
/// goes on its command line.
fn start_command(id: &str) -> Option<Command> {
    open_command(id, &["-g", "-j", "-b"])
}

// `open` with the flags given, then the bundle id: nothing else goes on the line.
fn open_command(id: &str, flags: &[&str]) -> Option<Command> {
    let plain = (1..=255).contains(&id.len()) && !id.starts_with(['-', '.']) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || b".-_".contains(&byte));
    plain.then(|| {
        let mut command = Command::new("/usr/bin/open");
        command.args(flags).arg(id).env_clear().env("PATH", "/usr/bin:/bin").current_dir("/");
        command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        command
    })
}

/// Opens the app in the front, as the person would from the Dock, and says whether it runs within its time.
pub fn open(id: &str, wait: &dyn Fn(&mut Child) -> Result<ExitStatus, Stop>, stopped: &dyn Fn() -> bool) -> bool {
    let Some(mut child) = open_command(id, &["-b"]).and_then(|mut command| command.spawn().ok()) else {
        return false;
    };
    if !wait(&mut child).is_ok_and(|status| status.success()) {
        return false;
    }
    let until = Instant::now() + START_WAIT;
    while pid(id).is_none() {
        if stopped() || Instant::now() >= until {
            return false;
        }
        thread::sleep(Duration::from_millis(100));
    }
    true
}

/// The browser a URL opens in (rule 16): the system's default browser when it is Safari or Chrome, and Safari otherwise.
pub fn url_browser() -> &'static str {
    let default = autoreleasepool(|_| {
        let url = NSURL::URLWithString(&NSString::from_str("https://example.com"))?;
        let app = NSWorkspace::sharedWorkspace().URLForApplicationToOpenURL(&url)?;
        super::picker::bundle_id(&app)
    });
    browser_for(default.as_deref())
}

fn browser_for(default: Option<&str>) -> &'static str {
    URL_BROWSERS.iter().copied().find(|browser| default.is_some_and(|default| default.eq_ignore_ascii_case(browser))).unwrap_or(URL_BROWSERS[0])
}

// `open -b <browser> <url>`: only Safari or Chrome, and only an https address, which the arguments' check let through whole.
fn url_command(browser: &str, url: &str) -> Option<Command> {
    let plain = url.starts_with("https://") && !url.chars().any(|c| c.is_whitespace() || c.is_control());
    let mut command = open_command(browser, &["-b"]).filter(|_| plain && URL_BROWSERS.contains(&browser))?;
    command.arg(url);
    Some(command)
}

/// Opens an https address in Safari or Chrome, in the front, and says whether the system took it within the call's time.
pub fn open_url(browser: &str, url: &str, wait: &dyn Fn(&mut Child) -> Result<ExitStatus, Stop>) -> bool {
    let Some(mut child) = url_command(browser, url).and_then(|mut command| command.spawn().ok()) else {
        return false;
    };
    wait(&mut child).is_ok_and(|status| status.success())
}

/// Opens a link to a chat in the app it is for, in the front, through the system itself, so nothing of it is on a command line any process
/// could read; and says whether that app runs within its time. Nothing opens when the system would open the link in another app.
pub fn open_link(link: &Link, stopped: &dyn Fn() -> bool) -> bool {
    let opened = autoreleasepool(|_| {
        let Some(url) = NSURL::URLWithString(&NSString::from_str(link.url())) else { return false };
        let workspace = NSWorkspace::sharedWorkspace();
        let handler = workspace.URLForApplicationToOpenURL(&url).and_then(|app| super::picker::bundle_id(&app));
        handler.is_some_and(|handler| handler.eq_ignore_ascii_case(link.app())) && workspace.openURL(&url)
    });
    if !opened {
        return false;
    }
    let until = Instant::now() + START_WAIT;
    while pid(link.app()).is_none() {
        if stopped() || Instant::now() >= until {
            return false;
        }
        thread::sleep(Duration::from_millis(100));
    }
    true
}

/// Starts the app hidden, and says whether it runs within its time. `wait` and `stopped` are the call's own: a call that was stopped
/// waits for nothing.
pub fn start(id: &str, wait: &dyn Fn(&mut Child) -> Result<ExitStatus, Stop>, stopped: &dyn Fn() -> bool) -> bool {
    let Some(mut child) = start_command(id).and_then(|mut command| command.spawn().ok()) else {
        return false;
    };
    if !wait(&mut child).is_ok_and(|status| status.success()) {
        return false;
    }
    let until = Instant::now() + START_WAIT;
    while pid(id).is_none() {
        if stopped() || Instant::now() >= until {
            return false;
        }
        thread::sleep(Duration::from_millis(100));
    }
    true
}

#[cfg(test)]
mod tests {
    use super::{another, browser_for, known_as, named, pid, start_command, url_command};

    #[test]
    fn an_app_by_the_name_the_system_shows_whatever_its_case() {
        // Every Mac has these two, and only one app by each name.
        assert_eq!(named("Calculator", None), ["com.apple.calculator"]);
        assert_eq!(named("cALCULATOR", None), ["com.apple.calculator"]);
        assert_eq!(named("Activity Monitor", None), ["com.apple.ActivityMonitor"], "an app in Utilities");
        for none in ["", "Calculator.app", "/Applications/Calculator.app", "No Such App 4f1c", "com.apple.calculator"] {
            assert!(named(none, None).is_empty(), "{none}");
        }
    }

    #[test]
    fn this_app_is_never_the_app_a_call_works_in() {
        // A test has no bundle, as a bare build hasn't: an id is known as itself, and no process of this one's is ever given.
        assert_eq!(known_as(String::from("com.apple.Notes")), "com.apple.Notes");
        assert_eq!(pid("com.example.not-running-4f1c"), None);
        assert_eq!((another(500, 501), another(501, 501), another(-1, 501), another(0, 501)), (Some(500), None, None, None));
    }

    #[test]
    fn a_url_opens_only_in_safari_or_chrome_and_only_over_https() {
        assert_eq!(browser_for(Some("com.google.Chrome")), "com.google.Chrome");
        assert_eq!(browser_for(Some("COM.APPLE.SAFARI")), "com.apple.Safari");
        assert_eq!(browser_for(Some("org.mozilla.firefox")), "com.apple.Safari", "another default browser opens nothing");
        assert_eq!(browser_for(None), "com.apple.Safari");
        let command = url_command("com.apple.Safari", "https://example.com/a?b=c").expect("a command");
        assert_eq!(command.get_args().collect::<Vec<_>>(), ["-b", "com.apple.Safari", "https://example.com/a?b=c"]);
        for (browser, url) in [
            ("org.mozilla.firefox", "https://example.com"),
            ("com.apple.Safari", "http://example.com"),
            ("com.apple.Safari", "file:///etc/passwd"),
            ("com.apple.Safari", "https://example.com/a b"),
            ("com.apple.Safari", "-a Terminal"),
        ] {
            assert!(url_command(browser, url).is_none(), "{browser} {url}");
        }
    }

    #[test]
    fn only_a_bundle_id_goes_on_the_command_line() {
        let command = start_command("com.apple.Notes").expect("a command");
        assert_eq!(command.get_program(), "/usr/bin/open");
        assert_eq!(command.get_args().collect::<Vec<_>>(), ["-g", "-j", "-b", "com.apple.Notes"]);
        for refused in ["", "-a", ".hidden", "com.apple.Notes --args x", "com.apple.Notes\n", "/Applications/Notes.app", "Notes;id"] {
            assert!(start_command(refused).is_none(), "{refused:?}");
        }
    }
}
