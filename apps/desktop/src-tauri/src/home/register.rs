//! Registering the agent with the system, so launchd runs `sylo-desktop --home` at every login and starts it again when it ends without a
//! clean exit (a crash, a kill), whether the window is open or not.
//!
//! - **A Developer ID build** registers the property list the bundle carries, `Contents/Library/LaunchAgents/<identifier>.home.plist`
//!   (`macos/im.sylo.desktop.home.plist`, stamped and checked by `tools/ci/rust.sh desktop bundle`), with `SMAppService.agent`: the app's own
//!   executable as `BundleProgram`, so the agent has the app's signature, Keychain group and designated requirement, and the person sees it
//!   in System Settings → General → Login Items under Sylo. When the system wants their approval first, Login Items opens for it.
//! - **Any other build** (ad hoc, Apple Development), for which `SMAppService` is unreliable as it is for the login item (`hands::login`),
//!   writes the same agent to `~/Library/LaunchAgents/<identifier>.home.plist` naming the executable it runs from, and loads it now with
//!   `launchctl bootstrap gui/<uid>`; unregistering boots it out and removes the file.
//!
//! Each channel's app has its own agent, named after its bundle id (`im.sylo.desktop.home`, `im.sylo.desktop.staging.home`). The system and
//! launchctl are behind traits (`hands::login::LoginService`, `Launchd`), so the tests run with fakes and register nothing.

#![allow(unsafe_code)]

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2_foundation::{NSError, NSString};

use super::ARG;
use crate::hands::login::{self, LoginService, ServiceStatus, is_bundle_id};

/// What the agent's label, and its file's name, add to the app's bundle id.
const LABEL_SUFFIX: &str = ".home";
const LAUNCHCTL: &str = "/bin/launchctl";

/// The agent's label for the app `identifier`; `None` for an id that isn't a bundle id.
pub fn label(identifier: &str) -> Option<String> {
    is_bundle_id(identifier).then(|| format!("{identifier}{LABEL_SUFFIX}"))
}

/// The agent's property list's name, in the bundle's `Contents/Library/LaunchAgents` and in `~/Library/LaunchAgents`.
pub fn plist_name(identifier: &str) -> Option<String> {
    label(identifier).map(|label| format!("{label}.plist"))
}

/// Where a build that isn't Developer ID keeps its agent, in the home folder `home`.
pub fn agent_path(home: &Path, identifier: &str) -> Option<PathBuf> {
    plist_name(identifier).map(|name| home.join("Library").join("LaunchAgents").join(name))
}

/// Text as it may stand in a property list's string: `&`, `<`, `>` and quotes escaped; `None` for a control character, which no path holds.
fn escaped(text: &str) -> Option<String> {
    if text.chars().any(char::is_control) {
        return None;
    }
    Some(text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;"))
}

/// The LaunchAgent a build that isn't Developer ID writes for the app `identifier` running from `exe`: the same keys the bundle's carries,
/// with the executable's path in place of `BundleProgram`, which only `SMAppService` reads.
pub fn agent_text(identifier: &str, exe: &Path) -> Option<String> {
    let label = label(identifier)?;
    let exe = exe.is_absolute().then(|| exe.to_str()).flatten().and_then(escaped)?;
    Some(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>{label}</string>
	<key>ProgramArguments</key>
	<array>
		<string>{exe}</string>
		<string>{ARG}</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<dict>
		<key>SuccessfulExit</key>
		<false/>
	</dict>
	<key>ProcessType</key>
	<string>Standard</string>
	<key>LimitLoadToSessionType</key>
	<string>Aqua</string>
</dict>
</plist>
"#
    ))
}

/// launchd, as `launchctl` reaches it for the person's own session; a fake in the tests.
pub trait Launchd {
    /// Loads the agent at `plist` into the session and starts it.
    fn bootstrap(&self, plist: &Path) -> bool;
    /// Stops the agent `label` and removes it from the session.
    fn bootout(&self, label: &str) -> bool;
    /// Whether the agent `label` is loaded in the session.
    fn loaded(&self, label: &str) -> bool;
}

/// How this build registers its agent.
pub enum Way<'a> {
    /// `SMAppService.agent` with the bundle's property list.
    Service(&'a dyn LoginService),
    /// A LaunchAgent file at `path` with `text`, loaded as `label`.
    Agent { path: &'a Path, text: &'a str, label: &'a str, launchd: &'a dyn Launchd },
}

/// What registering came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Registered {
    /// launchd runs the agent now and at every login.
    On,
    /// Registered, waiting for the person's approval in Login Items, which was opened for it: nothing runs until they approve.
    NeedsApproval,
    /// The system refused it.
    Failed,
}

impl Way<'_> {
    /// Whether the agent is registered and allowed to run.
    pub fn is_on(&self) -> bool {
        match self {
            Self::Service(service) => service.status() == ServiceStatus::Enabled,
            Self::Agent { path, label, launchd, .. } => login::is_on(path) && launchd.loaded(label),
        }
    }

    /// Registers the agent: once registered, launchd starts it at once and at every login. Registering it again changes nothing.
    pub fn register(&self) -> Registered {
        match self {
            Self::Service(service) => {
                if service.status() != ServiceStatus::Enabled {
                    service.register();
                }
                match service.status() {
                    ServiceStatus::Enabled => Registered::On,
                    ServiceStatus::RequiresApproval => {
                        service.open_settings();
                        Registered::NeedsApproval
                    }
                    ServiceStatus::NotRegistered | ServiceStatus::NotFound => Registered::Failed,
                }
            }
            Self::Agent { path, text, label, launchd } => {
                if login::write(path, text).is_err() {
                    return Registered::Failed;
                }
                if launchd.loaded(label) || launchd.bootstrap(path) {
                    Registered::On
                } else {
                    // Not left to start at the next login either: what wasn't registered now isn't registered later.
                    let _ = login::remove(path);
                    Registered::Failed
                }
            }
        }
    }

    /// Unregisters the agent: launchd stops it and no longer starts it. True once nothing of it is left registered.
    pub fn unregister(&self) -> bool {
        match self {
            Self::Service(service) => matches!(service.status(), ServiceStatus::NotRegistered | ServiceStatus::NotFound) || service.unregister(),
            Self::Agent { path, label, launchd, .. } => {
                if launchd.loaded(label) {
                    launchd.bootout(label);
                }
                login::remove(path).is_ok() && !launchd.loaded(label)
            }
        }
    }
}

/// `SMAppService.agent(plistName:)`: the bundle's agent, as the system's own login items keep it.
pub struct AgentService(Retained<AnyObject>);

impl AgentService {
    pub fn get(plist_name: &str) -> Option<Self> {
        let class = AnyClass::get(c"SMAppService")?;
        let name = NSString::from_str(plist_name);
        // SAFETY: the class method takes the property list's file name and gives the service object for it.
        let service: Option<Retained<AnyObject>> = unsafe { msg_send![class, agentServiceWithPlistName: &*name] };
        service.map(Self)
    }
}

impl LoginService for AgentService {
    fn status(&self) -> ServiceStatus {
        // SAFETY: `status` takes nothing and gives an `SMAppServiceStatus`, an NSInteger.
        let raw: isize = unsafe { msg_send![&*self.0, status] };
        ServiceStatus::of(raw)
    }

    fn register(&self) -> bool {
        // SAFETY: `registerAndReturnError:` gives a BOOL and fills the error on failure, which objc2 hands back as the result's error.
        let registered: Result<(), Retained<NSError>> = unsafe { msg_send![&*self.0, registerAndReturnError: _] };
        registered.is_ok()
    }

    fn unregister(&self) -> bool {
        // SAFETY: as `register`, for `unregisterAndReturnError:`.
        let unregistered: Result<(), Retained<NSError>> = unsafe { msg_send![&*self.0, unregisterAndReturnError: _] };
        unregistered.is_ok()
    }

    fn open_settings(&self) {
        if let Some(class) = AnyClass::get(c"SMAppService") {
            // SAFETY: the class method takes nothing and opens System Settings at Login Items.
            let () = unsafe { msg_send![class, openSystemSettingsLoginItems] };
        }
    }
}

/// launchctl for the person's own graphical session, `gui/<uid>`.
pub struct Launchctl {
    domain: String,
}

impl Launchctl {
    pub fn new() -> Self {
        Self { domain: format!("gui/{}", super::own_uid()) }
    }

    fn run(&self, args: &[&str]) -> bool {
        Command::new(LAUNCHCTL)
            .args(args)
            .env_clear()
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    }
}

impl Default for Launchctl {
    fn default() -> Self {
        Self::new()
    }
}

impl Launchd for Launchctl {
    fn bootstrap(&self, plist: &Path) -> bool {
        plist.to_str().is_some_and(|plist| self.run(&["bootstrap", &self.domain, plist]))
    }

    fn bootout(&self, label: &str) -> bool {
        self.run(&["bootout", &format!("{}/{label}", self.domain)])
    }

    fn loaded(&self, label: &str) -> bool {
        self.run(&["print", &format!("{}/{label}", self.domain)])
    }
}

/// Runs `act` with this build's way of registering the agent of the app `identifier`, as its signature calls for; `None` when it has none
/// (no service object, no home folder, no executable path a property list can name).
fn with_this_build<T>(identifier: &str, act: impl FnOnce(&Way<'_>) -> T) -> Option<T> {
    if crate::hands::developer_id() {
        let service = AgentService::get(&plist_name(identifier)?)?;
        return Some(act(&Way::Service(&service)));
    }
    let home = std::env::var_os("HOME").map(PathBuf::from).filter(|home| home.is_absolute())?;
    let exe = std::env::current_exe().ok().and_then(|exe| std::fs::canonicalize(exe).ok())?;
    let (path, text, label) = (agent_path(&home, identifier)?, agent_text(identifier, &exe)?, label(identifier)?);
    let launchd = Launchctl::new();
    Some(act(&Way::Agent { path: &path, text: &text, label: &label, launchd: &launchd }))
}

/// Registers this build's agent for the app `identifier`.
pub fn register_this_build(identifier: &str) -> Registered {
    with_this_build(identifier, |way| way.register()).unwrap_or(Registered::Failed)
}

/// Unregisters this build's agent for the app `identifier`; true once nothing of it is left registered.
pub fn unregister_this_build(identifier: &str) -> bool {
    with_this_build(identifier, |way| way.unregister()).unwrap_or(false)
}

/// Whether this build's agent is registered and allowed to run (Login Items approved, for a Developer ID build).
pub fn is_on_this_build(identifier: &str) -> bool {
    with_this_build(identifier, |way| way.is_on()).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};
    use std::fs;
    use std::path::{Path, PathBuf};

    use super::{Launchd, Registered, Way, agent_path, agent_text, label, plist_name};
    use crate::hands::login::{LoginService, ServiceStatus};
    use crate::hands::testing::TempDir;

    /// The system's login items as the tests make them answer.
    struct Service {
        status: Cell<ServiceStatus>,
        registers_to: ServiceStatus,
        calls: RefCell<Vec<&'static str>>,
    }

    impl Service {
        fn new(status: ServiceStatus, registers_to: ServiceStatus) -> Self {
            Self { status: Cell::new(status), registers_to, calls: RefCell::default() }
        }
    }

    impl LoginService for Service {
        fn status(&self) -> ServiceStatus {
            self.status.get()
        }

        fn register(&self) -> bool {
            self.calls.borrow_mut().push("register");
            self.status.set(self.registers_to);
            self.registers_to != ServiceStatus::NotRegistered
        }

        fn unregister(&self) -> bool {
            self.calls.borrow_mut().push("unregister");
            self.status.set(ServiceStatus::NotRegistered);
            true
        }

        fn open_settings(&self) {
            self.calls.borrow_mut().push("open_settings");
        }
    }

    /// launchd as the tests make it answer: what is loaded, and whether it takes a new agent.
    #[derive(Default)]
    struct Fake {
        loaded: RefCell<Option<PathBuf>>,
        refuses: bool,
        calls: RefCell<Vec<String>>,
    }

    impl Launchd for Fake {
        fn bootstrap(&self, plist: &Path) -> bool {
            self.calls.borrow_mut().push(String::from("bootstrap"));
            if self.refuses || !plist.exists() {
                return false;
            }
            self.loaded.replace(Some(plist.to_path_buf()));
            true
        }

        fn bootout(&self, label: &str) -> bool {
            self.calls.borrow_mut().push(format!("bootout {label}"));
            self.loaded.replace(None).is_some()
        }

        fn loaded(&self, _: &str) -> bool {
            self.loaded.borrow().is_some()
        }
    }

    #[test]
    fn each_channels_app_has_its_own_agent() {
        assert_eq!(label("im.sylo.desktop").as_deref(), Some("im.sylo.desktop.home"));
        assert_eq!(plist_name("im.sylo.desktop.staging").as_deref(), Some("im.sylo.desktop.staging.home.plist"));
        assert_eq!(agent_path(Path::new("/Users/ana"), "im.sylo.desktop"), Some(PathBuf::from("/Users/ana/Library/LaunchAgents/im.sylo.desktop.home.plist")));
        for id in ["", "../x", "im.sylo</string>", "im sylo"] {
            assert_eq!(label(id), None, "{id}");
            assert_eq!(agent_text(id, Path::new("/Applications/Sylo.app/Contents/MacOS/sylo-desktop")), None, "{id}");
        }
    }

    #[test]
    fn a_developer_id_build_registers_the_bundles_agent_with_the_system() {
        let service = Service::new(ServiceStatus::NotRegistered, ServiceStatus::Enabled);
        let way = Way::Service(&service);
        assert!(!way.is_on());
        assert_eq!(way.register(), Registered::On);
        assert!(way.is_on());
        assert_eq!(way.register(), Registered::On, "again changes nothing");
        assert_eq!(*service.calls.borrow(), ["register"]);
        assert!(way.unregister());
        assert!(!way.is_on());
        assert!(way.unregister(), "off already");
        assert_eq!(*service.calls.borrow(), ["register", "unregister"]);
    }

    #[test]
    fn an_agent_the_system_wants_approved_opens_login_items_and_one_it_refuses_fails() {
        let waiting = Service::new(ServiceStatus::NotRegistered, ServiceStatus::RequiresApproval);
        assert_eq!(Way::Service(&waiting).register(), Registered::NeedsApproval);
        assert_eq!(*waiting.calls.borrow(), ["register", "open_settings"]);
        assert!(!Way::Service(&waiting).is_on(), "nothing runs until the person approves");
        let refused = Service::new(ServiceStatus::NotRegistered, ServiceStatus::NotRegistered);
        assert_eq!(Way::Service(&refused).register(), Registered::Failed);
    }

    #[test]
    fn another_build_writes_its_agent_and_loads_it_now() {
        let dir = TempDir::new("home-register");
        let path = agent_path(dir.path(), "im.sylo.desktop").expect("a path");
        let text = agent_text("im.sylo.desktop", Path::new("/Applications/Sylo.app/Contents/MacOS/sylo-desktop")).expect("the text");
        let launchd = Fake::default();
        let way = Way::Agent { path: &path, text: &text, label: "im.sylo.desktop.home", launchd: &launchd };
        assert!(!way.is_on());
        assert_eq!(way.register(), Registered::On);
        assert!(way.is_on());
        assert_eq!(fs::read_to_string(&path).expect("the agent"), text);
        assert_eq!(way.register(), Registered::On, "loaded already: written again, not loaded twice");
        assert_eq!(*launchd.calls.borrow(), ["bootstrap"]);
        assert!(way.unregister());
        assert!(!way.is_on() && !path.exists());
        assert_eq!(*launchd.calls.borrow(), ["bootstrap", "bootout im.sylo.desktop.home"]);
        assert!(way.unregister(), "off already");
    }

    #[test]
    fn an_agent_launchd_refuses_is_not_left_to_start_at_the_next_login() {
        let dir = TempDir::new("home-register-refused");
        let path = agent_path(dir.path(), "im.sylo.desktop").expect("a path");
        let text = agent_text("im.sylo.desktop", Path::new("/Applications/Sylo.app/Contents/MacOS/sylo-desktop")).expect("the text");
        let launchd = Fake { refuses: true, ..Fake::default() };
        let way = Way::Agent { path: &path, text: &text, label: "im.sylo.desktop.home", launchd: &launchd };
        assert_eq!(way.register(), Registered::Failed);
        assert!(!path.exists());
    }

    #[test]
    fn the_agent_runs_the_app_with_home_and_comes_back_only_after_a_crash() {
        let text = agent_text("im.sylo.desktop.staging", Path::new("/Applications/Sylo Staging & Co.app/Contents/MacOS/sylo-desktop")).expect("the text");
        assert!(text.contains("\t<string>im.sylo.desktop.staging.home</string>\n"));
        assert!(text.contains("\t\t<string>/Applications/Sylo Staging &amp; Co.app/Contents/MacOS/sylo-desktop</string>\n\t\t<string>--home</string>\n"));
        assert!(text.contains("<key>KeepAlive</key>\n\t<dict>\n\t\t<key>SuccessfulExit</key>\n\t\t<false/>\n\t</dict>"), "a clean exit stays down");
        assert_eq!(agent_text("im.sylo.desktop", Path::new("relative/sylo-desktop")), None);
        assert_eq!(agent_text("im.sylo.desktop", Path::new("/Applications/Sylo\n.app/sylo-desktop")), None);
    }

    // launchd reads the file through the system's own property list parser, which plutil runs; and it says what the bundle's says.
    #[test]
    fn the_system_reads_both_agents_as_the_same_property_list() {
        let dir = TempDir::new("home-register-plutil");
        let path = dir.path().join("agent.plist");
        fs::write(&path, agent_text("im.sylo.desktop", Path::new("/Applications/Sylo.app/Contents/MacOS/sylo-desktop")).expect("the text")).expect("written");
        let bundled = Path::new(env!("CARGO_MANIFEST_DIR")).join("macos/im.sylo.desktop.home.plist");
        for file in [&path, &bundled] {
            let linted = std::process::Command::new("/usr/bin/plutil").arg("-lint").arg(file).output().expect("plutil runs");
            assert!(linted.status.success(), "{}", String::from_utf8_lossy(&linted.stdout));
        }
        let json = |file: &Path| -> serde_json::Value {
            let out = std::process::Command::new("/usr/bin/plutil").args(["-convert", "json", "-o", "-"]).arg(file).output().expect("plutil runs");
            serde_json::from_slice(&out.stdout).expect("json")
        };
        let (mut written, mut bundled) = (json(&path), json(&bundled));
        assert_eq!(bundled["ProgramArguments"], serde_json::json!(["sylo-desktop", "--home"]));
        assert_eq!(bundled["BundleProgram"], serde_json::json!("Contents/MacOS/sylo-desktop"));
        assert_eq!(bundled["AssociatedBundleIdentifiers"], serde_json::json!(["im.sylo.desktop"]));
        for key in ["ProgramArguments", "BundleProgram", "AssociatedBundleIdentifiers"] {
            written.as_object_mut().expect("a dictionary").remove(key);
            bundled.as_object_mut().expect("a dictionary").remove(key);
        }
        assert_eq!(written, bundled, "the same agent either way");
    }
}
