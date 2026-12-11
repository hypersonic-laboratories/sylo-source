//! Opening at login on macOS: a LaunchAgent in the person's own `~/Library/LaunchAgents`, which launchd reads when they log in and which
//! asks Launch Services to open the app hidden, in the background, with `--login`, so the window starts closed and only the menu bar item
//! shows. Nothing here runs anything: the file is written whole or removed, and whether it's there is the setting. Turning it on loosens
//! what the Mac does unasked, so the host writes it only after the person's yes in a native confirmation; turning it off applies at once.
//!
//! A build signed with a Developer ID uses the system's own login items instead (`SMAppService.mainApp`, which the person sees in System
//! Settings → General → Login Items, `macos/login_service.rs`): the system launches the app itself, which tells such a launch from the
//! launch Apple event and starts hidden too. Turning it on registers the app; when the system wants the person's approval first, it opens
//! that pane. Any other build (ad hoc, Apple Development) keeps the LaunchAgent, as `SMAppService` is unreliable for them; the choice is
//! made at run time from the app's own signature (`Way`). The first launch of a Developer ID build moves a LaunchAgent that was on to the
//! login item (`migrate`), so the person's choice carries over, made once already behind the native confirmation.
//!
//! Either way only Sylo.app can be opened by its bundle id, so outside it (a bare binary run from a build folder) there is no such setting.
//! The agent is named after the app's bundle id (`im.sylo.desktop.login`, `im.sylo.desktop.staging.login`), so each channel's app has its
//! own and a tester running both turns each on or off alone; so is the login item, which the system keeps by the app's own identity.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::edge::Edge;

/// What the LaunchAgent's label, which is also its file's name, adds to the app's bundle id.
const LABEL_SUFFIX: &str = ".login";
/// The argument a launch at login carries: the app then starts with its window closed.
pub const AT_LOGIN: &str = "--login";
// The longest bundle id the file names; Launch Services' own limit is higher than any real one.
const MAX_ID: usize = 255;

/// The LaunchAgent's label for the app `bundle_id`.
pub fn label(bundle_id: &str) -> String {
    format!("{bundle_id}{LABEL_SUFFIX}")
}

/// Where the LaunchAgent of the app `bundle_id` lives, in the home folder `home`. `None` for an id that isn't one.
pub fn agent_path(home: &Path, bundle_id: &str) -> Option<PathBuf> {
    is_bundle_id(bundle_id).then(|| home.join("Library").join("LaunchAgents").join(format!("{}.plist", label(bundle_id))))
}

/// Whether `bundle_id` is one the file can name as it is: letters, digits, dots and hyphens, as Apple's bundle ids are. Nothing in the
/// file is ever escaped, so nothing that would need escaping reaches it.
pub fn is_bundle_id(bundle_id: &str) -> bool {
    !bundle_id.is_empty()
        && bundle_id.len() <= MAX_ID
        && !bundle_id.starts_with(['.', '-'])
        && bundle_id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'.' || byte == b'-')
}

/// The LaunchAgent's text for the app `bundle_id`: run once, at login, in the person's own graphical session, `open -g -j -b <id> --args
/// --login` (in the background, hidden, by bundle id, so it opens Sylo.app wherever the person keeps it). `None` for an id that isn't one.
pub fn agent_text(bundle_id: &str) -> Option<String> {
    if !is_bundle_id(bundle_id) {
        return None;
    }
    let label = label(bundle_id);
    Some(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>{label}</string>
	<key>ProgramArguments</key>
	<array>
		<string>/usr/bin/open</string>
		<string>-g</string>
		<string>-j</string>
		<string>-b</string>
		<string>{bundle_id}</string>
		<string>--args</string>
		<string>{AT_LOGIN}</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>LimitLoadToSessionType</key>
	<string>Aqua</string>
</dict>
</plist>
"#
    ))
}

/// Whether the app opens at login: its LaunchAgent is there. One the person or another app changed still counts, so turning the setting off
/// removes it, and turning it on writes it again as it should be.
pub fn is_on(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

/// Writes the LaunchAgent at `path`, making its folder when there is none: whole, a new file flushed and renamed over any old one, mode
/// 0644, as launchd ignores an agent that others may write.
pub fn write(path: &Path, text: &str) -> io::Result<()> {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a file's path"));
    };
    fs::create_dir_all(dir)?;
    let temp = dir.join(format!(".{}.{}.{}.tmp", name.to_string_lossy(), std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed)));
    let written = (|| {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o644);
        let mut file = options.open(&temp)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        fs::rename(&temp, path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written
}

/// Removes the LaunchAgent; one that isn't there is already off.
pub fn remove(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// The app bundle the program `exe` runs from (`…/Sylo.app` for `…/Sylo.app/Contents/MacOS/sylo-desktop`), or `None` outside one.
pub fn bundle_of(exe: &Path) -> Option<PathBuf> {
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    let named = |path: &Path, name: &str| path.file_name().is_some_and(|file| file == name);
    let is_app = bundle.extension().is_some_and(|extension| extension == "app") && bundle.file_stem().is_some_and(|stem| !stem.is_empty());
    (named(macos, "MacOS") && named(contents, "Contents") && is_app).then(|| bundle.to_path_buf())
}

/// Whether this launch is the one the LaunchAgent made, from the program's arguments (the program's own path first).
pub fn at_login<T: AsRef<std::ffi::OsStr>>(args: impl IntoIterator<Item = T>) -> bool {
    args.into_iter().skip(1).any(|arg| arg.as_ref() == AT_LOGIN)
}

/// Where the app stands in the system's own login items, as `SMAppService.status` says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServiceStatus {
    NotRegistered,
    /// It opens at login.
    Enabled,
    /// Registered, and waiting for the person's approval in System Settings: it doesn't open at login yet.
    RequiresApproval,
    /// The system can't find the app's item (a copy that isn't the installed one).
    NotFound,
}

impl ServiceStatus {
    /// The status from `SMAppServiceStatus`'s value. One this build doesn't know counts as not found, so it reads as off.
    pub const fn of(raw: isize) -> Self {
        match raw {
            0 => Self::NotRegistered,
            1 => Self::Enabled,
            2 => Self::RequiresApproval,
            _ => Self::NotFound,
        }
    }
}

/// The system's own login items for this app (`SMAppService.mainApp`); a fake in the tests.
pub trait LoginService {
    fn status(&self) -> ServiceStatus;
    fn register(&self) -> bool;
    fn unregister(&self) -> bool;
    /// Opens System Settings at Login Items, where the person approves it.
    fn open_settings(&self);
}

/// How this build opens at login: the system's login items for a Developer ID build, else the LaunchAgent at `path` with `text`.
pub enum Way<'a> {
    Service(&'a dyn LoginService),
    Agent { path: &'a Path, text: &'a str },
}

impl Way<'_> {
    /// Whether the app opens at login now. A login item that waits for the person's approval doesn't yet.
    pub fn is_on(&self) -> bool {
        match self {
            Self::Service(service) => service.status() == ServiceStatus::Enabled,
            Self::Agent { path, .. } => is_on(path),
        }
    }

    /// Opens the app at login from now on (`on`), or no longer; false when that couldn't be kept. Turning a login item on that the system
    /// wants approved opens Login Items for the person, and counts as kept: it opens at login once they approve it there.
    pub fn set(&self, on: bool) -> bool {
        match (self, on) {
            (Self::Service(service), true) => {
                if service.status() == ServiceStatus::Enabled {
                    return true;
                }
                let registered = service.register();
                if service.status() == ServiceStatus::RequiresApproval {
                    service.open_settings();
                    return true;
                }
                registered
            }
            (Self::Service(service), false) => matches!(service.status(), ServiceStatus::NotRegistered | ServiceStatus::NotFound) || service.unregister(),
            (Self::Agent { path, text }, true) => write(path, text).is_ok(),
            (Self::Agent { path, .. }, false) => remove(path).is_ok(),
        }
    }
}

/// What moving an old LaunchAgent to the login item came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Migrated {
    /// No agent was there: nothing to move.
    Nothing,
    /// The login item opens the app at login now, and the agent is gone.
    Moved,
    /// The login item couldn't take its place (the system refused it, or wants an approval the person never gave): the agent stays, and
    /// still opens the app at login. The next launch tries again.
    Kept,
    /// The login item took its place, but the agent couldn't be removed. Both would open the app at login, which opens it once.
    AgentLeft,
}

/// At a launch of a Developer ID build, an agent left by an earlier build at `agent` moves to the login item: the login item is registered
/// first, and the agent removed only once it is on, so the person's choice is never lost on the way. One the system wants approved is
/// taken back (nothing is left waiting that the person didn't ask for now), and the agent stays.
pub fn migrate(agent: &Path, service: &dyn LoginService) -> Migrated {
    if !is_on(agent) {
        return Migrated::Nothing;
    }
    if service.status() != ServiceStatus::Enabled {
        service.register();
        if service.status() != ServiceStatus::Enabled {
            if service.status() == ServiceStatus::RequiresApproval {
                service.unregister();
            }
            return Migrated::Kept;
        }
    }
    if remove(agent).is_ok() { Migrated::Moved } else { Migrated::AgentLeft }
}

/// The file, in the host's own folder, that says the first-launch default was settled: written the first time, so the default is applied
/// once and a later Off is never undone by it.
pub const DEFAULT_MARKER: &str = "login-default";

/// What the first-launch default came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Defaulted {
    /// Settled before, or not a fresh install: nothing was changed.
    Nothing,
    /// The app opens at login now (it already did, or it was turned on).
    On,
    /// It could not be turned on (the system refused it, or wants the person's approval, which nothing asks for here).
    Failed,
}

/// Whether the first-launch default is for this build: only a Mac with nothing set up before (`fresh`), and only in a build made for an edge
/// where Computer use is on in the page (release.ts `computerUse`: production, staging, dev for the dev build, or local). A build with no
/// edge links nothing, so it opens at login only when the person turns that on in Settings.
pub fn default_applies(fresh: bool, edge: Option<&Edge>) -> bool {
    fresh && edge.is_some()
}

/// The default of a fresh install: Open at login is on. Applied once (`marker`), and only where `fresh` says nothing was set up before, so
/// a Mac whose person already chose keeps their choice. A login item the system wants approved is taken back, as in `migrate`: nothing is
/// left waiting that the person didn't ask for, and Open at login in Settings still turns it on, at once, with the person's press.
pub fn default_on(marker: &Path, fresh: bool, way: &Way<'_>) -> Defaulted {
    if marker.exists() {
        return Defaulted::Nothing;
    }
    // Written first: a default that cannot be written down would come back every launch and undo an Off.
    if write(marker, "1\n").is_err() || !fresh {
        return Defaulted::Nothing;
    }
    if way.is_on() {
        return Defaulted::On;
    }
    let on = match way {
        Way::Service(service) => {
            service.register();
            if service.status() == ServiceStatus::RequiresApproval {
                service.unregister();
            }
            service.status() == ServiceStatus::Enabled
        }
        Way::Agent { .. } => way.set(true),
    };
    if on { Defaulted::On } else { Defaulted::Failed }
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};
    use std::fs;
    use std::path::{Path, PathBuf};

    use super::{
        AT_LOGIN, LoginService, Migrated, ServiceStatus, Way, agent_path, agent_text, at_login, bundle_of, is_bundle_id, is_on, label, migrate, remove, write,
    };
    use crate::hands::testing::TempDir;

    /// The system's login items, as the tests make them answer: what `register` leads to, and what each call was.
    struct Fake {
        status: Cell<ServiceStatus>,
        registers_to: ServiceStatus,
        refuses: bool,
        calls: RefCell<Vec<&'static str>>,
    }

    impl Fake {
        fn new(status: ServiceStatus, registers_to: ServiceStatus) -> Self {
            Self { status: Cell::new(status), registers_to, refuses: false, calls: RefCell::new(Vec::new()) }
        }

        fn calls(&self) -> Vec<&'static str> {
            self.calls.borrow().clone()
        }
    }

    impl LoginService for Fake {
        fn status(&self) -> ServiceStatus {
            self.status.get()
        }

        fn register(&self) -> bool {
            self.calls.borrow_mut().push("register");
            if self.refuses {
                return false;
            }
            self.status.set(self.registers_to);
            true
        }

        fn unregister(&self) -> bool {
            self.calls.borrow_mut().push("unregister");
            if self.refuses {
                return false;
            }
            self.status.set(ServiceStatus::NotRegistered);
            true
        }

        fn open_settings(&self) {
            self.calls.borrow_mut().push("open_settings");
        }
    }

    #[test]
    fn the_systems_status_maps_to_on_only_when_enabled() {
        assert_eq!(
            [0, 1, 2, 3, 99, -1].map(ServiceStatus::of),
            [
                ServiceStatus::NotRegistered,
                ServiceStatus::Enabled,
                ServiceStatus::RequiresApproval,
                ServiceStatus::NotFound,
                ServiceStatus::NotFound,
                ServiceStatus::NotFound
            ]
        );
        for (status, on) in
            [(ServiceStatus::NotRegistered, false), (ServiceStatus::Enabled, true), (ServiceStatus::RequiresApproval, false), (ServiceStatus::NotFound, false)]
        {
            let fake = Fake::new(status, status);
            assert_eq!(Way::Service(&fake).is_on(), on, "{status:?}");
        }
    }

    #[test]
    fn the_default_is_only_for_a_fresh_mac_in_a_build_with_computer_use() {
        let staging = crate::hands::edge::parse("wss://edge.staging.sylo.im/connect");
        let local = crate::hands::edge::parse("ws://127.0.0.1:8787/connect");
        assert!(staging.is_some() && local.is_some());
        assert!(super::default_applies(true, staging.as_ref()));
        assert!(super::default_applies(true, local.as_ref()));
        // production's page has Computer use as staging's does, so a production channel's build defaults as a staging one
        let production = crate::hands::edge::of_a_production_build();
        assert_eq!(production.as_ref().map(crate::hands::edge::Edge::env), Some("production"));
        assert!(super::default_applies(true, production.as_ref()));
        // a build with no edge links nothing, so its login item is left alone: none given, and an address this build doesn't take
        assert!(!super::default_applies(true, crate::hands::edge::parse("wss://edge.sylo.im/connect").as_ref()));
        assert!(!super::default_applies(true, None));
        // a Mac that was set up before keeps its choice, whatever the build
        assert!(!super::default_applies(false, staging.as_ref()));
        assert!(!super::default_applies(false, production.as_ref()));
    }

    #[test]
    fn the_first_launch_asks_default_applies_before_it_defaults() {
        // `macos::open` needs the app's handle, so the call is pinned in its source: the default is handed `default_applies`, never a bare `fresh`
        let source = include_str!("macos/mod.rs");
        assert!(
            source.contains("native.default_login(&dir, login::default_applies(fresh, super::edge::of_this_build(&handle.config().identifier).as_ref()));"),
            "a build with no way to turn Open at login off would turn it on"
        );
        assert!(!source.contains("native.default_login(&dir, fresh)"));
    }

    #[test]
    fn a_fresh_install_opens_at_login_once_and_a_later_off_stays() {
        let dir = TempDir::new("login-default-fresh");
        let marker = dir.path().join(super::DEFAULT_MARKER);
        let fake = Fake::new(ServiceStatus::NotRegistered, ServiceStatus::Enabled);
        assert_eq!(super::default_on(&marker, true, &Way::Service(&fake)), super::Defaulted::On);
        assert_eq!(fake.calls(), ["register"]);
        assert!(marker.exists());
        // the person turns it off; the next launch does not turn it on again
        assert!(Way::Service(&fake).set(false));
        assert_eq!(super::default_on(&marker, true, &Way::Service(&fake)), super::Defaulted::Nothing);
        assert!(!Way::Service(&fake).is_on());
    }

    #[test]
    fn a_mac_that_was_set_up_before_keeps_its_choice() {
        let dir = TempDir::new("login-default-old");
        let marker = dir.path().join(super::DEFAULT_MARKER);
        let fake = Fake::new(ServiceStatus::NotRegistered, ServiceStatus::Enabled);
        assert_eq!(super::default_on(&marker, false, &Way::Service(&fake)), super::Defaulted::Nothing);
        assert!(fake.calls().is_empty(), "nothing asked of the system");
        assert!(marker.exists(), "settled, so a later fresh-looking launch doesn't apply it either");
    }

    #[test]
    fn a_login_item_that_wants_approval_is_taken_back_at_first_launch() {
        let dir = TempDir::new("login-default-approval");
        let marker = dir.path().join(super::DEFAULT_MARKER);
        let fake = Fake::new(ServiceStatus::NotRegistered, ServiceStatus::RequiresApproval);
        assert_eq!(super::default_on(&marker, true, &Way::Service(&fake)), super::Defaulted::Failed);
        assert_eq!(fake.calls(), ["register", "unregister"], "no pane is opened, and nothing is left waiting");
    }

    #[test]
    fn the_launch_agent_is_written_by_the_default_too() {
        let dir = TempDir::new("login-default-agent");
        let marker = dir.path().join(super::DEFAULT_MARKER);
        let agent = dir.path().join("im.sylo.desktop.login.plist");
        let way = Way::Agent { path: &agent, text: "x" };
        assert_eq!(super::default_on(&marker, true, &way), super::Defaulted::On);
        assert!(is_on(&agent));
    }

    #[test]
    fn turning_the_login_item_on_registers_it() {
        let fake = Fake::new(ServiceStatus::NotRegistered, ServiceStatus::Enabled);
        assert!(Way::Service(&fake).set(true));
        assert!(Way::Service(&fake).is_on());
        assert_eq!(fake.calls(), ["register"]);
        assert!(Way::Service(&fake).set(true), "on already");
        assert_eq!(fake.calls(), ["register"], "nothing more asked of the system");
        let refused = Fake { refuses: true, ..Fake::new(ServiceStatus::NotRegistered, ServiceStatus::Enabled) };
        assert!(!Way::Service(&refused).set(true), "a refusal isn't kept");
    }

    #[test]
    fn a_login_item_that_wants_approval_opens_login_items() {
        let fake = Fake::new(ServiceStatus::NotRegistered, ServiceStatus::RequiresApproval);
        assert!(Way::Service(&fake).set(true), "kept: it opens at login once approved");
        assert!(!Way::Service(&fake).is_on(), "not yet on");
        assert_eq!(fake.calls(), ["register", "open_settings"]);
    }

    #[test]
    fn turning_the_login_item_off_unregisters_it() {
        let fake = Fake::new(ServiceStatus::Enabled, ServiceStatus::Enabled);
        assert!(Way::Service(&fake).set(false));
        assert!(!Way::Service(&fake).is_on());
        assert_eq!(fake.calls(), ["unregister"]);
        let off = Fake::new(ServiceStatus::NotRegistered, ServiceStatus::Enabled);
        assert!(Way::Service(&off).set(false));
        assert!(off.calls().is_empty(), "off already");
        let waiting = Fake::new(ServiceStatus::RequiresApproval, ServiceStatus::RequiresApproval);
        assert!(Way::Service(&waiting).set(false));
        assert_eq!(waiting.calls(), ["unregister"], "one waiting for approval is taken back");
    }

    #[test]
    fn other_builds_keep_the_launch_agent() {
        let dir = TempDir::new("login-way");
        let path = agent_path(dir.path(), "im.sylo.desktop").expect("the app's own id");
        let text = agent_text("im.sylo.desktop").expect("the text");
        let way = Way::Agent { path: &path, text: &text };
        assert!(!way.is_on());
        assert!(way.set(true));
        assert!(way.is_on());
        assert_eq!(fs::read_to_string(&path).expect("the agent"), text);
        assert!(way.set(false));
        assert!(!way.is_on());
    }

    #[test]
    fn a_launch_agent_that_was_on_moves_to_the_login_item() {
        let dir = TempDir::new("login-migrate");
        let path = agent_path(dir.path(), "im.sylo.desktop").expect("the app's own id");
        let fake = Fake::new(ServiceStatus::NotRegistered, ServiceStatus::Enabled);
        assert_eq!(migrate(&path, &fake), Migrated::Nothing, "no agent: nothing registered");
        assert!(fake.calls().is_empty());
        write(&path, &agent_text("im.sylo.desktop").expect("the text")).expect("written");
        assert_eq!(migrate(&path, &fake), Migrated::Moved);
        assert!(!is_on(&path), "the agent is gone");
        assert_eq!(fake.status(), ServiceStatus::Enabled, "and the login item opens the app instead");
        assert_eq!(migrate(&path, &fake), Migrated::Nothing, "once");
    }

    #[test]
    fn a_launch_agent_stays_until_the_login_item_takes_its_place() {
        let dir = TempDir::new("login-migrate-kept");
        let path = agent_path(dir.path(), "im.sylo.desktop").expect("the app's own id");
        write(&path, &agent_text("im.sylo.desktop").expect("the text")).expect("written");
        let refused = Fake { refuses: true, ..Fake::new(ServiceStatus::NotRegistered, ServiceStatus::Enabled) };
        assert_eq!(migrate(&path, &refused), Migrated::Kept);
        assert!(is_on(&path), "the person's choice still opens the app");
        let waiting = Fake::new(ServiceStatus::NotRegistered, ServiceStatus::RequiresApproval);
        assert_eq!(migrate(&path, &waiting), Migrated::Kept);
        assert_eq!(waiting.calls(), ["register", "unregister"], "nothing left waiting that the person didn't ask for now");
        assert!(is_on(&path));
        let enabled = Fake::new(ServiceStatus::Enabled, ServiceStatus::Enabled);
        assert_eq!(migrate(&path, &enabled), Migrated::Moved, "a login item already on: the agent just goes");
        assert!(enabled.calls().is_empty());
    }

    #[test]
    fn lives_in_the_persons_launch_agents_one_for_each_channel() {
        let home = Path::new("/Users/ana");
        assert_eq!(agent_path(home, "im.sylo.desktop"), Some(PathBuf::from("/Users/ana/Library/LaunchAgents/im.sylo.desktop.login.plist")));
        assert_eq!(agent_path(home, "im.sylo.desktop.staging"), Some(PathBuf::from("/Users/ana/Library/LaunchAgents/im.sylo.desktop.staging.login.plist")));
        assert_eq!(label("im.sylo.desktop"), "im.sylo.desktop.login");
        assert_eq!(agent_path(home, "../../.ssh/x"), None);
    }

    #[test]
    fn opens_the_app_hidden_by_its_bundle_id_at_login() {
        let text = agent_text("im.sylo.desktop").expect("the app's own id");
        let expected = concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n",
            "<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n",
            "<plist version=\"1.0\">\n",
            "<dict>\n",
            "\t<key>Label</key>\n",
            "\t<string>im.sylo.desktop.login</string>\n",
            "\t<key>ProgramArguments</key>\n",
            "\t<array>\n",
            "\t\t<string>/usr/bin/open</string>\n",
            "\t\t<string>-g</string>\n",
            "\t\t<string>-j</string>\n",
            "\t\t<string>-b</string>\n",
            "\t\t<string>im.sylo.desktop</string>\n",
            "\t\t<string>--args</string>\n",
            "\t\t<string>--login</string>\n",
            "\t</array>\n",
            "\t<key>RunAtLoad</key>\n",
            "\t<true/>\n",
            "\t<key>LimitLoadToSessionType</key>\n",
            "\t<string>Aqua</string>\n",
            "</dict>\n",
            "</plist>\n",
        );
        assert_eq!(text, expected);
        assert!(!text.contains("KeepAlive"), "it runs once at login and is never restarted");
    }

    #[test]
    fn names_only_a_bundle_id() {
        for id in ["im.sylo.desktop", "com.example.App-2"] {
            assert!(is_bundle_id(id), "{id}");
        }
        for id in ["", ".im.sylo", "-x", "im.sylo</string><string>-a", "im sylo", "im.sylo&x", "ím.sylo", &"a".repeat(256)] {
            assert!(!is_bundle_id(id), "{id}");
            assert_eq!(agent_text(id), None, "{id}");
            assert_eq!(agent_path(Path::new("/Users/ana"), id), None, "{id}");
        }
    }

    #[test]
    fn writes_whole_and_removes() {
        let dir = TempDir::new("login");
        let path = agent_path(dir.path(), "im.sylo.desktop").expect("the app's own id");
        assert!(!is_on(&path));
        assert!(remove(&path).is_ok(), "removing one that isn't there is already off");
        let text = agent_text("im.sylo.desktop").expect("the text");
        write(&path, &text).expect("written, its folder made");
        assert!(is_on(&path));
        assert_eq!(fs::read_to_string(&path).expect("the file"), text);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).expect("the file").permissions().mode() & 0o777, 0o644, "only the person may change it");
        }
        fs::write(&path, "changed by someone else").expect("a change");
        assert!(is_on(&path), "a file changed elsewhere still counts as on");
        write(&path, &text).expect("written again");
        assert_eq!(fs::read_to_string(&path).expect("the file"), text);
        let left: Vec<_> = fs::read_dir(path.parent().expect("its folder")).expect("the folder").collect();
        assert_eq!(left.len(), 1, "no temporary file left behind");
        remove(&path).expect("removed");
        assert!(!is_on(&path));
    }

    // launchd reads the file through the system's own property list parser, which plutil runs.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_system_reads_it_as_a_property_list() {
        let dir = TempDir::new("login-plutil");
        let path = agent_path(dir.path(), "im.sylo.desktop").expect("the app's own id");
        write(&path, &agent_text("im.sylo.desktop").expect("the text")).expect("written");
        let linted = std::process::Command::new("/usr/bin/plutil").arg("-lint").arg(&path).output().expect("plutil runs");
        assert!(linted.status.success(), "{}", String::from_utf8_lossy(&linted.stdout));
    }

    #[test]
    fn knows_the_bundle_it_runs_from() {
        assert_eq!(bundle_of(Path::new("/Applications/Sylo.app/Contents/MacOS/sylo-desktop")), Some(PathBuf::from("/Applications/Sylo.app")));
        for exe in [
            "/Users/ana/sylo/apps/desktop/src-tauri/target/release/sylo-desktop",
            "/Applications/Sylo/Contents/MacOS/sylo-desktop",
            "/Applications/Sylo.app/Contents/Resources/sylo-desktop",
            "/Applications/Sylo.app/MacOS/sylo-desktop",
            "/Applications/.app/Contents/MacOS/sylo-desktop",
            "sylo-desktop",
        ] {
            assert_eq!(bundle_of(Path::new(exe)), None, "{exe}");
        }
    }

    #[test]
    fn a_launch_at_login_says_so() {
        assert!(at_login(["/Applications/Sylo.app/Contents/MacOS/sylo-desktop", AT_LOGIN]));
        assert!(!at_login(["/Applications/Sylo.app/Contents/MacOS/sylo-desktop"]));
        assert!(!at_login([AT_LOGIN]), "the program's own path is not an argument");
        assert!(!at_login(["sylo-desktop", "--login=no", "-psn_0_12345"]));
    }
}
