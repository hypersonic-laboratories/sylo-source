//! The device host on macOS: what the page's commands and the single entry read from the system and show through it (`commands::Native`).
//! Built only on macOS. Each module here that calls C or Objective-C allows unsafe code for itself alone, with a SAFETY comment on every
//! block.

mod a11y;
mod apps;
mod ask;
mod ax;
mod capture;
mod chatdb;
pub(crate) mod confirm;
mod guide;
mod icons;
mod input;
mod login_service;
pub(crate) mod monitor;
pub(crate) mod name;
mod network;
mod osascript;
mod overlay;
mod panes;
mod peer;
pub(crate) mod picker;
mod power;
mod shared_owner;
mod socket;
mod status;

mod tcc;
mod trash;
mod whatsapp;
mod windows;

// What Sylo.app's background agent (`crate::home`) shares with the host: the hold that keeps a plugged-in Mac awake, and how a Developer ID
// build is told apart, which decides how the agent is registered.
pub(crate) use login_service::developer_id;
pub(crate) use power::Plugged;
pub(super) use trash::rename_swap;

use std::collections::HashMap;
use std::ffi::c_void;
use std::fs;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex, PoisonError, mpsc};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use objc2::MainThreadMarker;
use objc2::rc::autoreleasepool;
use objc2_app_kit::{NSButton, NSWindow};
use objc2_foundation::NSString;
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Manager};

use super::chats;
use super::code::sessions::{Exclude, Scope, SessionInfo, Watcher};
use super::code::setup::Setup;
use super::code::{Gate, Sink};
use super::commands::{App, Confirm, Confirmation, Hands, Native, Outline, Pane, Permissions, Picked, Prompt, Status, Unread};
use super::driver::{Driver, System};
use super::edge;
use super::exec::{self as entry, Panel, Presses, Seen, Started};
use super::files::{self, Files};
use super::gate::{Aim, AskSpec, Crop, YES_DELAY_MS};
use super::harness::Harness;
use super::input::{Acted, Input, Inside, NotActed};
use super::login::{self, Way};
use super::ops::{Code, Op, OpClass, Target};
use super::outline::{self, Frame, Recognized, Refs};
use super::paths;
use super::policy::{self, Facts, Policy, Verdict};
use super::queue::Stop;
use super::scripted::{self, ScriptId};
use super::software::Software;

/// The host's own folder, inside the app's: its settings and its activity log, readable by the person alone.
const FOLDER: &str = "hands";
/// How long a confirmation, a picker or an Ask is up before a yes in it counts. The page or a call chooses the moment one shows, so a click
/// or a key the person was already making, for something else, could land on it; one made a second later was made at what they then saw.
const ARMS_AFTER: Duration = Duration::from_millis(YES_DELAY_MS);

/// Whether a yes made this long after its sheet or panel showed counts.
fn counts(shown_for: Duration) -> bool {
    shown_for >= ARMS_AFTER
}

/// A button that says yes, as it starts: no key reaches it, it never holds the keyboard's focus (so Space and Tab don't reach it), and it
/// takes no click until it is armed.
fn start_unarmed(yes: &NSButton) {
    yes.setKeyEquivalent(&NSString::from_str(""));
    yes.setRefusesFirstResponder(true);
    yes.setEnabled(false);
}

struct Mac {
    handle: AppHandle,
    home: Option<String>,
    /// Names and icons by the app's path, which the system doesn't change while the app stays where it is.
    apps: Arc<Mutex<HashMap<String, App>>>,
    /// The app's own cache folder, which the folder for pictures of windows is made under.
    cache: Option<PathBuf>,
    /// The elements of each app's latest look, for the calls that name one by its number.
    refs: Mutex<Refs<ax::Element>>,
    /// The coding runs, kept in a folder of their own beside the settings.
    harness: Arc<Harness>,
    /// The host's own folder, which the code host's socket lives in: private to the person, and shallow so the socket's path fits.
    code_dir: PathBuf,
    runs_dir: PathBuf,
    /// The gate that asks the person's device about a tool a steered run may not use, once the host has its connection.
    gate: std::sync::OnceLock<Gate>,
    /// The sessions the person started in their coding program, read through its own registry.
    watcher: Arc<Watcher>,
    /// Remote's setup in the person's coding program (rule 114): this app as the server it starts, the person's home, a folder of the host's own.
    /// `None` when the home folder or this app's own path cannot be found.
    setup: Option<Setup>,
    /// The software installs, with a scratch folder of their own beside the settings.
    software: Software,
    /// The files ops' work in the person's folders.
    files: Files,
    /// What holds the Mac awake while it is plugged in, when the person's setting asks.
    plugged: power::Plugged,
    /// WhatsApp, driven through accessibility.
    whatsapp: whatsapp::Desk,
    /// The Keychain, for the link's secret, on a build signed by a team (`kept::Secrets`); `None` on an ad-hoc build, which keeps it in the
    /// link's file.
    secrets: Option<Arc<dyn super::kept::Secrets>>,
    /// Where the session's secret is kept once it proved itself: the login Keychain under a service of its own, on a build signed by a team. A build
    /// with no such place (ad-hoc) keeps the session in memory alone, and its page hands it again at each start.
    session_secrets: Option<Arc<dyn super::kept::Secrets>>,
    /// This app's delivery endpoint for the programs of Sylo that share the person's sessions (rule 124), served for as long as the host is.
    endpoint: Mutex<Option<sylo_host_core::code::shared::endpoint::Registration>>,
    /// Who answers the person's confirmation and picker: `None` is the AppKit sheet; the code rig (`rig`) is the one that gives its own.
    confirm: Option<ConfirmWith>,
    pick: Option<PickWith>,
    /// Whether this host registers a login item (`Seams::login_items`).
    login_items: bool,
}

/// Answers a confirmation another way than the AppKit sheet does. Only the code rig makes one.
pub(crate) type ConfirmWith = Arc<dyn Fn(&Confirmation) -> Confirm + Send + Sync>;
/// Answers the folder picker another way than the AppKit panel does. Only the code rig makes one.
pub(crate) type PickWith = Arc<dyn Fn() -> Picked + Send + Sync>;

/// Where the host keeps the link's secret.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SecretsFrom {
    /// The login Keychain, on a build signed by a team (an ad-hoc build keeps it in the link's file).
    Keychain,
    /// The link's file only, never the Keychain.
    #[cfg_attr(not(feature = "code-rig"), allow(dead_code, reason = "only the code rig chooses it"))]
    LinkFile,
}

/// What the host takes from the app it runs in, in one place: `Seams::app()` is the shipping app exactly, and the code rig (`crate::rig`, a
/// developer's tool behind the `code-rig` feature) passes its own, so a headless host with software keys can stand where the app's is.
pub(crate) struct Seams {
    /// `None`: the confirmation is the AppKit sheet on the window.
    pub confirm: Option<ConfirmWith>,
    /// `None`: the folder is chosen in the system's panel.
    pub pick: Option<PickWith>,
    /// Whether the host moves, makes and reads the app's login item.
    pub login_items: bool,
    pub secrets: SecretsFrom,
    /// The identifier the edge is chosen for (`edge::of_this_build`); `None` is the app's own.
    pub edge_identifier: Option<&'static str>,
    /// Whether the host reaches the runtime's door on this Mac.
    pub door: bool,
    /// Whether the person's own input stops Sylo's (the event monitor).
    pub monitor: bool,
    /// The session Claude Code runs in; `None` is the person's (`claude_env::Person`).
    pub session: Option<Box<dyn sylo_host_core::claude_env::Session>>,
}

impl Seams {
    /// The shipping app's: what `open` and `connect` have always done.
    pub(crate) fn app() -> Self {
        Self { confirm: None, pick: None, login_items: true, secrets: SecretsFrom::Keychain, edge_identifier: None, door: true, monitor: true, session: None }
    }
}

/// The link's secret in the login Keychain, under this build's own service: a build signed by a team reads what the one before it kept, with
/// no prompt, since their designated requirement is the same.
struct KeychainSecrets {
    service: String,
}

impl super::kept::Secrets for KeychainSecrets {
    fn keep(&self, host: &str, secret: &str) -> bool {
        crate::keys::macos::keep_secret(&self.service, host, secret.as_bytes())
    }

    fn read(&self, host: &str) -> Option<String> {
        crate::keys::macos::read_secret(&self.service, host).and_then(|bytes| String::from_utf8(bytes.to_vec()).ok())
    }

    fn forget(&self, host: &str) {
        if !host.is_empty() {
            crate::keys::macos::forget_secret(&self.service, host);
        }
    }
}

impl Mac {
    // Opens the endpoint the other programs of Sylo hand words to a session of this host's by (rule 124). A host that cannot (a path or folder that is not the person's own, another
    // process already serving it) goes without: sessions are then reached as before, and nothing is said of it but a line with no words in it.
    fn serve_endpoint(self: &Arc<Self>) {
        let Some(home) = self.home.as_deref() else { return };
        let root = sylo_host_core::code::shared::root(Path::new(home));
        let config = self.watcher.claude_dir().to_path_buf();
        let host = sylo_host_core::code::shared::host_word();
        let Ok(registration) = sylo_host_core::code::shared::endpoint::listen_with(&root, &config, host, &["release"]) else { return };
        let log = Box::new(|line: String| {
            // (a pipe nobody reads fails the write: the log is never why something stops)
            let _ = std::io::Write::write_fmt(&mut std::io::stderr(), format_args!("{line}\n"));
        });
        let server =
            sylo_host_core::code::shared::endpoint::Server::new(&root, &config, host, Box::new(shared_owner::RemoteOwner::new(self, config.clone())), log);
        *self.endpoint.lock().unwrap_or_else(PoisonError::into_inner) = Some(server.serve(registration));
    }

    // The first launch of a Developer ID build moves a LaunchAgent an earlier build left to the system's login items (`login::migrate`).
    fn move_login_agent(&self) {
        let Some((_, path)) = self.login_agent() else { return };
        if !login_service::developer_id() {
            return;
        }
        let Some(service) = login_service::MainApp::get() else { return };
        match login::migrate(&path, &service) {
            login::Migrated::Nothing => {}
            login::Migrated::Moved => super::log::event("hands.login_item.moved", &[]),
            login::Migrated::Kept => super::log::event("hands.login_item.kept_agent", &[]),
            login::Migrated::AgentLeft => super::log::event("hands.login_item.agent_left", &[]),
        }
    }

    // A fresh install opens at login from its first launch, without asking: setup has no step for it, and Open at login in Settings turns it
    // off. Once per host folder (`login::default_on`), and only where nothing was set up before and the build has Computer use
    // (`login::default_applies`), so a choice already made stands and no build turns it on without a way to turn it off.
    fn default_login(&self, dir: &Path, fresh: bool) {
        let Some((text, path)) = self.login_agent() else { return };
        let marker = dir.join(login::DEFAULT_MARKER);
        match login_way(&path, &text, |way| login::default_on(&marker, fresh, way)) {
            login::Defaulted::Nothing => {}
            login::Defaulted::On => super::log::event("hands.login_item.default_on", &[]),
            login::Defaulted::Failed => super::log::event("hands.login_item.default_failed", &[]),
        }
    }

    // The LaunchAgent's text and where it goes, when the app runs as Sylo.app and the home folder is known: Launch Services opens an app by
    // its bundle id only when it is one.
    fn login_agent(&self) -> Option<(String, PathBuf)> {
        bundle()?;
        let identifier = &self.handle.config().identifier;
        let text = login::agent_text(identifier)?;
        Some((text, login::agent_path(Path::new(self.home.as_deref()?), identifier)?))
    }

    // The canonical paths a call's path arguments name (rule 16), every one or none (`files::paths_of`).
    fn paths(&self, op: &Op, args: &Map<String, Value>, full_disk: bool) -> Vec<String> {
        let Some(home) = self.home.as_deref() else { return Vec::new() };
        files::call_paths(op, args, home, full_disk, &self.harness, &self.watcher, self.now())
    }

    // The sessions the poll tells of: those in folders whose Coding sessions are on and whose looking is allowed, while the device is linked and not
    // paused (rule 65). Nothing is read of the program's folder while no folder has it on.
    fn watched(&self, settings: Arc<dyn Fn() -> Option<Policy> + Send + Sync>) -> super::code::watch::Sessions {
        let (watcher, home) = (Arc::clone(&self.watcher), self.home.clone());
        // A follow (rule 65, change `host-follow`) lasts only while the host watches: linked, not paused, Remote on.
        let (follows, watching) = (Arc::clone(watcher.follows()), Arc::clone(&settings));
        let on = move || watching().is_some_and(|settings| settings.remote);
        let look = move |exclude: &Exclude, now: u64| -> Vec<SessionInfo> {
            let (Some(home), Some(settings)) = (home.as_deref(), settings()) else {
                watcher.withdraw_search();
                return Vec::new();
            };
            if !settings.remote {
                watcher.withdraw_search();
                return Vec::new();
            }
            let full_disk = tcc::has_full_disk_access(Some(home));
            let unread = |path: &str| paths::unread(path, home, full_disk);
            let holds = |folder: &str| policy::reaches_sessions(&settings, home, folder, OpClass::See, |verdict| verdict == Verdict::Allow);
            // Remote is on here: the program's other folders are looked in too.
            let scope = Scope { unread: &unread, holds: &holds, others: true };
            // The transcripts of these sessions' folders are read into the search a little at a time, as the poll looks (rule 113).
            let roots = policy::session_roots(&settings, home);
            watcher.refresh_in(&roots, scope, exclude, now);
            watcher.list_in(scope, exclude, now, 50)
        };
        super::code::watch::Sessions { look: Box::new(look), follows, on: Box::new(on) }
    }

    // A picture of the window a click lands in, with the window's size and where the click lands in it, in points: only with Screen
    // Recording, only of the target app's own window as the window server lists it, and given back as the file it is in, which goes when
    // the picture is dropped. Its few seconds are its own: a picture that doesn't come in time is none.
    fn snapshot(&self, crop: &Crop) -> Option<(capture::Picture, Frame, (f64, f64))> {
        if tcc::permissions(self.home.as_deref()).screen_recording != Status::Granted {
            return None;
        }
        let pid = apps::pid(&crop.app)?;
        let window = ax::Element::app(pid)?.window()?.frame()?;
        let now = self.now();
        let on_screen = match &crop.aim {
            Aim::Ref(reference) => {
                self.refs.lock().unwrap_or_else(PoisonError::into_inner).get(&crop.app, reference, now).ok()?.frame().map(super::input::middle)?
            }
            Aim::Point(x, y) => {
                let look = self.refs.lock().unwrap_or_else(PoisonError::into_inner).frame(&crop.app, now).ok()?;
                super::input::on_screen(look, f64::from(*x), f64::from(*y))?
            }
        };
        let target = (on_screen.0 - window.x, on_screen.1 - window.y);
        let number = windows::number_of(pid, window)?;
        let dir = self.cache.as_deref().and_then(capture::folder)?;
        let picture = capture::take(&dir, |path| capture::command(number, path), &wait_briefly).ok()?;
        Some((picture, window, target))
    }

    // The installed app a call works in (rule 16), by its bundle id and the name the system shows: the op's fixed app, or the one its
    // `app` argument names by its bundle id, or else the only one by that name. The system is asked which apps there are, and no app
    // is asked anything.
    fn target(&self, op: &Op, args: &Map<String, Value>) -> Option<(String, String)> {
        let installed = |id: &str| self.apps(&[String::from(id)]).into_iter().next().flatten();
        let id = match op.target {
            Target::Fixed(id) => String::from(id),
            Target::AppArg => {
                let named = args.get("app")?.as_str()?;
                if installed(named).is_some() {
                    String::from(named)
                } else {
                    let mut found = apps::named(named, self.home.as_deref());
                    found.pop().filter(|_| found.is_empty())?
                }
            }
            // `open` names an app as `app_launch` does, or a page, which opens in Safari or Chrome (rule 16).
            Target::AppOrBrowser => match (args.get("app").and_then(Value::as_str), args.get("url")) {
                (Some(named), None) => {
                    if installed(named).is_some() {
                        String::from(named)
                    } else {
                        let mut found = apps::named(named, self.home.as_deref());
                        found.pop().filter(|_| found.is_empty())?
                    }
                }
                (None, Some(_)) => String::from(apps::url_browser()),
                _ => return None,
            },
            Target::None | Target::Browser | Target::Folders => return None,
        };
        // The name is the app's own words: one line, never more than a name's length.
        let name = crate::hands::redact::one_line(&installed(&id)?.name, 64);
        Some((apps::known_as(id), name))
    }
}

impl Native for Mac {
    fn permissions(&self) -> Permissions {
        tcc::permissions(self.home.as_deref())
    }

    fn apps(&self, apps: &[String]) -> Vec<Option<App>> {
        icons::apps(&self.handle, apps, &self.apps)
    }

    fn folder_name(&self, root: &str) -> Option<String> {
        icons::folder(root)
    }

    fn request(&self, prompt: &Prompt) -> bool {
        tcc::request(prompt)
    }

    fn can_ask(&self, prompt: &Prompt) -> bool {
        tcc::can_ask(prompt)
    }

    fn open_pane(&self, pane: Pane) -> bool {
        // A list in System Settings holds the apps that have asked the system for the permission, so Sylo asks first: that is what puts its
        // row there, switched off, for the guide to point at.
        register(pane, self.home.as_deref());
        let opened = panes::open(pane);
        // The panes with a list of apps get the guide over System Settings; the rest only open.
        match super::guide::Kind::of(pane).filter(|_| opened) {
            Some(kind) => guide::show(&self.handle, kind, self.home.clone()),
            // Another pane is now what System Settings shows: a guide for the last one would be looking at the wrong list.
            None if opened => guide::end(&self.handle),
            None => {}
        }
        opened
    }

    fn reset_permission(&self, pane: Pane) -> bool {
        let reset = tcc::reset(pane, &self.handle.config().identifier);
        if reset {
            // The next ask is a new one: register() may point at the pane again.
            forget_asked(pane);
        }
        reset
    }

    fn confirm(&self, confirmation: &Confirmation) -> Confirm {
        match &self.confirm {
            Some(answer) => answer(confirmation),
            None => confirm::confirm(&self.handle, confirmation),
        }
    }

    fn pick(&self) -> Picked {
        match &self.pick {
            Some(answer) => answer(),
            None => picker::pick(&self.handle),
        }
    }

    // The lock, the home folder and the app a call works in are read; everything else is the reading that refuses or asks, a screen
    // whose lock can't be read counts as locked, and an app that can't be found is no app. Nothing inside an app is read here.
    fn facts(&self, op: &Op, args: &Map<String, Value>) -> Seen {
        let unread = Seen::unread();
        let (app, app_name) = self.target(op, args).unzip();
        let full_disk = tcc::has_full_disk_access(self.home.as_deref());
        let paths = self.paths(op, args, full_disk);
        // Whether a write would replace a file is read from the path the resolver already followed, and counts as yes when it can't be.
        let exists = self.home.as_deref().is_none_or(|home| files::exists(op, &paths, home, full_disk));
        // Whether a script file would go into a vault: counts as yes when the home folder can't be read, so it asks.
        let script = self.home.as_deref().is_none_or(|home| files::script_into_vault(op, &paths, home, full_disk, &super::obsidian::Links::default()));
        Seen {
            facts: Facts { locked: status::locked().unwrap_or(true), home: self.home.clone(), app, paths, full_disk, exists, script, ..unread.facts },
            app_name: app_name.unwrap_or_default(),
            label: None,
        }
    }

    // A click's Ask shows the window around it, when Screen Recording lets a picture of that window be taken; the picture is read into the
    // panel and deleted as `show` returns, whatever happened.
    fn ask(&self, ask: &AskSpec, presses: Presses) -> Option<Box<dyn Panel>> {
        let picture = ask.crop().and_then(|crop| self.snapshot(crop));
        let snapshot = picture.as_ref().map(|(picture, window, target)| ask::Snapshot { path: picture.path().to_path_buf(), window: *window, target: *target });
        let shown = ask::show(&self.handle, ask, presses, snapshot);
        drop(picture);
        shown
    }

    fn now(&self) -> u64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX))
    }

    fn signer(&self, environment: &'static str) -> Option<Arc<dyn super::sign::Sign>> {
        // The window's own keys (`keys`), once the app has made its store: the same Secure Enclave keys the page's device is made of.
        let native = self.handle.try_state::<Arc<crate::native::Native>>()?;
        let store = native.keys()?.system();
        Some(Arc::new(super::sign::DeviceSigner::new(store, environment)))
    }

    fn start(&self, started: &Started<'_>, app: &str) -> bool {
        apps::start(app, &|child| started.wait(child), &|| started.stopped().is_some())
    }

    fn script(&self, started: &Started<'_>, script: ScriptId, input: &Value) -> Result<String, Unread> {
        osascript::run(osascript::command(script), input.to_string().into_bytes(), &|child| started.wait(child))
    }

    fn outline(&self, started: &Started<'_>, app: &str) -> Result<Outline, Unread> {
        let pid = apps::pid(app).ok_or(Unread::NotRunning)?;
        let (frame, walked) = autoreleasepool(|_| ax::look(pid, app, &|| started.stopped().is_some()))?;
        // A walk cut short by a stop is no look: nothing of it is given, and the app's earlier numbers stand.
        if let Some(stop) = started.stopped() {
            return Err(Unread::Stopped(stop));
        }
        self.refs.lock().unwrap_or_else(PoisonError::into_inner).put(app, frame, walked.nodes, self.now());
        Ok(Outline { frame, elements: walked.elements, more: walked.more })
    }

    fn login_item(&self) -> Option<bool> {
        let (text, path) = self.login_agent().filter(|_| self.login_items)?;
        Some(login_way(&path, &text, |way| way.is_on()))
    }

    fn set_login_item(&self, on: bool) -> bool {
        let Some((text, path)) = self.login_agent().filter(|_| self.login_items) else {
            return false;
        };
        login_way(&path, &text, |way| way.set(on))
    }

    // Launch Services opens a new Sylo.app with no arguments, so its window shows even when this one started at login, and once `open`
    // says it did, this one quits. The new one may start a moment before this one has gone, as any app's relaunch does.
    fn relaunch(&self) -> bool {
        relaunch(&self.handle)
    }

    // The same path as the menu bar item's Open Sylo, on the main thread.
    fn show_window(&self) {
        let handle = self.handle.clone();
        let _ = self.handle.run_on_main_thread(move || {
            crate::window::on(&handle, crate::window::Event::Open);
        });
    }

    fn computer(&self) -> Option<String> {
        name::computer()
    }

    fn secrets(&self) -> Option<Arc<dyn super::kept::Secrets>> {
        self.secrets.clone()
    }

    fn session_secrets(&self) -> Option<Arc<dyn super::kept::Secrets>> {
        self.session_secrets.clone()
    }

    fn harness(&self, _: &Started<'_>) -> Option<&Harness> {
        Some(&self.harness)
    }

    fn stop_channel_runs(&self) {
        let root = self.harness.channel_dir();
        for run in self.harness.runs().iter().filter(|run| run.state.running() && sylo_host_core::channel::under(&root, &run.folder)) {
            let _ = self.harness.stop(&run.id);
        }
    }

    fn code_live(&self) -> bool {
        self.harness.runs().iter().any(|run| run.state.running())
    }

    fn gate(&self, _: &Started<'_>) -> Option<&Gate> {
        self.gate.get()
    }

    fn prompt(&self, op: &Op, args: &Map<String, Value>, paths: &[String]) -> Option<String> {
        match op.name {
            "code_send" => self.harness.first_line(args.get("run").and_then(Value::as_str)?),
            "code_session_send" | "code_session_type" => Some(self.watcher.title(args.get("session").and_then(Value::as_str)?, paths.first()?)),
            _ => None,
        }
    }

    fn sessions(&self, _: &Started<'_>) -> Option<&Watcher> {
        self.home.is_some().then_some(&*self.watcher)
    }

    fn setup(&self, _: &Started<'_>) -> Option<&Setup> {
        self.setup.as_ref()
    }

    fn readiness(&self) -> Option<Arc<sylo_host_core::code::readiness::Signals>> {
        self.setup.as_ref().map(Setup::signals)
    }

    // The connection exists, so there is somewhere to tell the person's phone: the gate opens its socket and the watch of the runs starts. A
    // gate that cannot open (a path too long for a socket, another host holding it) leaves runs with none: the program denies what needs a yes.
    fn open_code(&self, sink: Arc<dyn Sink>, settings: Arc<dyn Fn() -> Option<Policy> + Send + Sync>) {
        if self.gate.get().is_some() {
            return;
        }
        let Ok(exe) = std::env::current_exe() else { return };
        let runs = Arc::clone(&self.harness);
        let alive = move |run: &str| runs.is_running(run);
        // Only the host's own helper is heard on the socket, by its code signature (rule 58).
        let gate = Gate::open_in(&self.code_dir, &self.runs_dir, exe, Arc::clone(&sink), alive, peer::is_ours).ok();
        match gate.as_ref() {
            Some(gate) => {
                let _ = self.gate.set(gate.clone());
            }
            None => super::log::event("hands.code_gate_unavailable", &[]),
        }
        // The digests of sessions that ended or went quiet wait in a folder of the host's own until your Sylo takes them (rule 118).
        // Before every send the folder of a digest is asked about again: still one the person has Sylo on for, and the device linked and not paused.
        let (looking, home) = (Arc::clone(&settings), self.home.clone());
        let scope: super::code::handover::Scope = Box::new(move |folder| match (home.as_deref(), looking()) {
            (Some(home), Some(settings)) => {
                if policy::reaches_sessions(&settings, home, folder, OpClass::See, |verdict| verdict == Verdict::Allow) {
                    super::code::handover::Standing::Open
                } else {
                    super::code::handover::Standing::Closed
                }
            }
            _ => super::code::handover::Standing::Held,
        });
        let outbox = Arc::new(super::code::handover::Handover::open(&self.code_dir.join("handover"), self.home.as_deref(), self.now()).with_scope(scope));
        sink.handover(Arc::clone(&outbox));
        // The data plane: a session's blocks pushed on channels, read under the same check as `code_session_read` (device-host rule 120).
        if let (Some(home), Some(port)) = (self.home.clone(), sink.data_port()) {
            let registry = Arc::new(super::code::stream::registry::Registry::new(PathBuf::from(&home).join(".claude")));
            let (looking, owned) = (Arc::clone(&settings), self.own_folders());
            let full_home = home.clone();
            let gate = super::stream_gate::ReadGate {
                watcher: Arc::clone(&self.watcher),
                harness: Arc::clone(&self.harness),
                home: home.clone(),
                settings: looking,
                full_disk: Arc::new(move || tcc::has_full_disk_access(Some(&full_home))),
                own: Arc::new(move || owned.clone()),
                now: Arc::new(super::code::now_ms),
                uploads: super::upload_bytes::Uploads::default(),
                listed: std::sync::Mutex::default(),
            };
            let gate: Arc<dyn super::code::stream::streams::Gate> = Arc::new(gate);
            let keys: Arc<dyn super::code::stream::emit::KeyOf> = Arc::new(super::stream_gate::HarnessKeys(Arc::clone(&self.harness)));
            // The window's own plane serves with the same gate, registry and keys; its cursors stay in memory, so nothing new is kept on disk.
            let (own_gate, own_registry, own_keys) = (Arc::clone(&gate), Arc::clone(&registry), Arc::clone(&keys));
            sink.data_local(Arc::new(move |port| {
                super::code::stream::streams::Plane::new(super::code::stream::streams::Config {
                    port,
                    gate: Arc::clone(&own_gate),
                    registry: Arc::clone(&own_registry),
                    keys: Some(Arc::clone(&own_keys)),
                    cursors: None,
                    tick_ms: 250,
                    timer: true,
                })
            }));
            let plane = super::code::stream::streams::Plane::new(super::code::stream::streams::Config {
                port,
                gate,
                registry,
                keys: Some(keys),
                cursors: Some(self.code_dir.join("stream-cursors.json")),
                tick_ms: 250,
                timer: true,
            });
            sink.data_plane(plane);
        }
        // The runs' spools and the listed sessions' transcripts feed the readiness word as they grow; the first call counts, and it is made once.
        if let (Some(signals), Some(home)) = (self.readiness(), self.home.clone()) {
            let feeds = super::code::readiness::Feeds::new(signals, PathBuf::from(home));
            self.harness.watch_readiness(Arc::clone(&feeds));
            self.watcher.watch_readiness(feeds);
        }
        let watcher = Arc::clone(&self.watcher);
        let open: super::code::handover::Opener = Box::new(move |session, folder| watcher.open_transcript(session, folder));
        super::code::watch::spawn(&self.harness, gate, Some(self.watched(settings)), sink, Some((outbox, open)));
    }

    fn end_runs(&self) {
        self.harness.stop_all(false);
    }

    fn close_runs(&self) {
        self.harness.stop_all(true);
    }

    fn open_runs(&self) {
        self.harness.reopen();
    }

    fn software(&self, _: &Started<'_>) -> Option<&Software> {
        self.home.is_some().then_some(&self.software)
    }

    fn files(&self, _: &Started<'_>) -> Option<&Files> {
        self.home.is_some().then_some(&self.files)
    }

    // The app's data, local data and config folders hold the hands' settings, the home's per-boot secret and the keys' files.
    fn own_folders(&self) -> Vec<PathBuf> {
        let path = self.handle.path();
        let known = [path.app_data_dir(), path.app_local_data_dir(), path.app_config_dir()].into_iter().filter_map(Result::ok);
        known.chain([self.code_dir.clone()]).map(|dir| fs::canonicalize(&dir).unwrap_or(dir)).collect()
    }

    fn trash(&self, _: &Started<'_>, path: &str) -> bool {
        trash::trash(path)
    }

    fn inside(&self, _: &Started<'_>, op: &Op, args: &Map<String, Value>, app: &str) -> Result<Inside, NotActed> {
        if tcc::permissions(self.home.as_deref()).accessibility != Status::Granted {
            return Err(NotActed::needs("accessibility"));
        }
        autoreleasepool(|_| input::inside(op, args, app, &self.refs, self.now()))
    }

    fn input(&self, started: &Started<'_>, app: &str, wanted: &Input) -> Result<Acted, NotActed> {
        autoreleasepool(|_| input::act(started, &self.handle, app, wanted, &self.refs, self.now()))
    }

    fn hold_awake(&self, hold: bool) {
        self.plugged.set(hold);
    }

    // `apps::open` says only whether the app runs then: a stop is the single entry's to read, and anything else is `failed`.
    fn open_app(&self, started: &Started<'_>, app: &str) -> Result<(), Code> {
        if apps::open(app, &|child| started.wait(child), &|| started.stopped().is_some()) { Ok(()) } else { Err(Code::Failed) }
    }

    fn chat_store(&self, started: &Started<'_>, query: chats::Query) -> Result<String, Unread> {
        let home = self.home.as_deref().ok_or(Unread::Failed)?;
        chatdb::read(home, query, &|child| started.wait(child))
    }

    fn open_link(&self, started: &Started<'_>, link: &chats::Link) -> bool {
        apps::open_link(link, &|| started.stopped().is_some())
    }

    fn whatsapp(&self, _: &Started<'_>) -> Option<&dyn super::whatsapp::WhatsApp> {
        Some(&self.whatsapp)
    }

    fn recognize(&self, started: &Started<'_>, app: &str, window: Frame) -> Result<Vec<Recognized>, Unread> {
        let wait = |child: &mut Child| -> Result<ExitStatus, Stop> { started.wait(child) };
        let pid = apps::pid(app).ok_or(Unread::Failed)?;
        let number = windows::number_of(pid, window).ok_or(Unread::Failed)?;
        let dir = self.cache.as_deref().and_then(capture::folder).ok_or(Unread::Failed)?;
        let picture = capture::take(&dir, |path| capture::command(number, path), &wait)?;
        let input = json!({"path": picture.path().to_str().ok_or(Unread::Failed)?});
        let printed = osascript::run(osascript::command(ScriptId::Ocr), input.to_string().into_bytes(), &wait);
        // The picture is gone before what was read of it is looked at, and on every way out above.
        drop(picture);
        let found = scripted::reply(&printed?).map_err(|_| Unread::Failed)?;
        outline::recognized(&found, window).ok_or(Unread::Failed)
    }
}

/// Waits up to two seconds for a process the host started outside any call, such as the picture an Ask shows, and ends it after.
fn wait_briefly(child: &mut Child) -> Result<ExitStatus, Stop> {
    let until = std::time::Instant::now() + Duration::from_secs(2);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) if std::time::Instant::now() < until => std::thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(Stop::Budget);
            }
        }
    }
}

/// Runs `with` on how this build opens at login: the system's login items for a Developer ID build, else the LaunchAgent at `path`.
fn login_way<T>(path: &Path, text: &str, with: impl FnOnce(&Way<'_>) -> T) -> T {
    match login_service::developer_id().then(login_service::MainApp::get).flatten() {
        Some(service) => with(&Way::Service(&service)),
        None => with(&Way::Agent { path, text }),
    }
}

/// Whether the system launched the app as a login item (a Developer ID build's), read while it finishes launching.
pub fn launched_at_login() -> bool {
    login_service::launched_at_login()
}

/// The Sylo.app this program runs from, if it runs from one.
fn bundle() -> Option<PathBuf> {
    std::env::current_exe().ok().and_then(|exe| fs::canonicalize(exe).ok()).and_then(|exe| login::bundle_of(&exe))
}

// The panes Sylo has already put its row in, this run: asking again is a no-op until a reset.
static ASKED: AtomicU8 = AtomicU8::new(0);

const fn asked_bit(pane: Pane) -> u8 {
    match pane {
        Pane::Accessibility => 1,
        Pane::ScreenRecording => 2,
        Pane::FullDiskAccess => 4,
        Pane::Calendars | Pane::Contacts | Pane::FilesAndFolders => 0,
    }
}

fn forget_asked(pane: Pane) {
    ASKED.fetch_and(!asked_bit(pane), Ordering::SeqCst);
}

// Puts Sylo in the list of `pane` in System Settings, once per run and pane: the system's own prompt for Accessibility and Screen Recording
// (the system lists the app whatever the answer, and shows it once), and a refused read of a guarded place for Full Disk Access, which has
// no prompt and lists an app that tried. Nothing is read from either place.
fn register(pane: Pane, home: Option<&str>) {
    let bit = asked_bit(pane);
    if bit == 0 {
        return;
    }
    if ASKED.fetch_or(bit, Ordering::SeqCst) & bit != 0 {
        return;
    }
    match pane {
        Pane::Accessibility => drop(tcc::request(&Prompt::Accessibility)),
        Pane::ScreenRecording => drop(tcc::request(&Prompt::ScreenRecording)),
        _ => {
            // Safari's folder is guarded and always there: a refused look at it is what lists an app under Full Disk Access.
            if let Some(home) = tcc::account_home().as_deref().or(home) {
                let _ = fs::read_dir(Path::new(home).join("Library/Safari"));
            }
            let _ = tcc::has_full_disk_access(home);
        }
    }
}

/// Starts Sylo.app again and ends this run of it, as a Screen Recording grant and an installed update both need. False when this isn't a run
/// of the app bundle, or the system can't open it.
pub(crate) fn relaunch(handle: &AppHandle) -> bool {
    open_again(handle, &relaunch_options(false, false))
}

/// The same, unseen: the new run opens in the background (`-g`), and with its window closed (`--login`, as at login) when `hidden` says this
/// run's was, so only the menu bar item shows.
pub(crate) fn relaunch_quietly(handle: &AppHandle, hidden: bool) -> bool {
    open_again(handle, &relaunch_options(true, hidden))
}

/// What `open` gets besides the bundle: its own options, then (after `--args`) the new run's. An automatic restart gives back the window as it
/// was: a closed one stays closed. Every restart tells the new run it is the old one's to take over (`--relaunched`), so it waits for this one to end.
fn relaunch_options(quiet: bool, hidden: bool) -> (Vec<&'static str>, Vec<&'static str>) {
    let before = if quiet { vec!["-n", "-g"] } else { vec!["-n"] };
    let mut after = vec![crate::instance::mac::RELAUNCHED];
    if quiet && hidden {
        after.push(super::login::AT_LOGIN);
    }
    (before, after)
}

// One restart at a time: the update's own restart and the watcher that follows another build in place can both come to it for one update, and
// two opens would start two new runs.
static RELAUNCHING: AtomicBool = AtomicBool::new(false);

/// Whether this is the first to ask on `flag`: the one that goes on to open the new run.
fn begin(flag: &AtomicBool) -> bool {
    !flag.swap(true, Ordering::SeqCst)
}

fn open_again(handle: &AppHandle, (before, after): &(Vec<&str>, Vec<&str>)) -> bool {
    let Some(bundle) = bundle() else {
        return false;
    };
    if !begin(&RELAUNCHING) {
        // Another path is already opening the new run and ending this one.
        return true;
    }
    // The new run starts before this one has gone: this run's marker goes first, so the new run doesn't take it for a crash.
    crate::diagnostics::leaving(handle);
    // `open` reads the arguments after `--args` as the app's own, so the bundle comes before them.
    let opened = Command::new("/usr/bin/open")
        .args(before)
        .arg(&bundle)
        .arg("--args")
        .args(after)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    if !opened.is_ok_and(|status| status.success()) {
        crate::diagnostics::staying(handle);
        RELAUNCHING.store(false, Ordering::SeqCst);
        return false;
    }
    handle.exit(0);
    true
}

/// Claude Code runs here as it does when the person starts it: with the sign-in and gateway variables of their own session (rule 42), which this
/// app reads by name from its own environment, launchd's and their login shell's, and passes to the program alone. Without this a Mac whose gateway
/// is in launchd would run Claude Code with the short list and no way in.
fn install_session(session: Option<Box<dyn sylo_host_core::claude_env::Session>>) {
    sylo_host_core::claude_env::install(session.unwrap_or_else(|| Box::new(sylo_host_core::claude_env::Person::new())));
}

/// The host, with its folder made private to the person; `None` when the app's own folder or the home folder can't be found.
pub fn open(handle: &AppHandle) -> Option<Hands> {
    open_with(handle, &mut Seams::app())
}

/// `open`, with what the host takes from the app given (`Seams`).
pub(crate) fn open_with(handle: &AppHandle, seams: &mut Seams) -> Option<Hands> {
    let (confirm, pick, login_items, secrets, session) = (seams.confirm.clone(), seams.pick.clone(), seams.login_items, seams.secrets, seams.session.take());
    let dir = handle.path().app_data_dir().ok()?.join(FOLDER);
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    builder.mode(0o700);
    builder.create(&dir).ok()?;
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).ok()?;
    // Nothing set up here before: the settings file is only written once a choice is made.
    let fresh = !dir.join(super::commands::POLICY_FILE).exists();
    let home = handle.path().home_dir().ok().and_then(|home| fs::canonicalize(home).ok()).and_then(|home| home.to_str().map(String::from));
    let cache = handle.path().app_cache_dir().ok();
    // A picture that a crash or a kill left behind goes now, not at the next look that takes one.
    if let Some(cache) = cache.as_deref().filter(|cache| cache.join(FOLDER).join("pictures").exists()) {
        let _ = capture::folder(cache);
    }
    install_session(session);
    // Its runs are kept apart from the app's.
    let harness = Arc::new(Harness::open(dir.join("code")));
    let claude = PathBuf::from(home.as_deref().unwrap_or("/var/empty")).join(".claude");
    let claude = fs::canonicalize(&claude).unwrap_or(claude);
    let person = home.as_deref().and_then(|home| fs::metadata(home).ok()).map(|metadata| std::os::unix::fs::MetadataExt::uid(&metadata));
    // The folders of this host are no session's inbox, whatever a registry record says.
    // The pictures and files a message to one of the person's sessions carries are written inside that session's own working folder, under `.sylo`; this
    // folder of Sylo's own (private) holds the ledger of them. What is a day old goes as the host starts and every ten minutes while it runs.
    // The program's other folders (rule 62, change `host-program-folders`): learned from the running programs of the person's while Remote is on, and kept
    // in a private file of this host's own code folder, so they are listed when no program of theirs runs.
    let watcher = Watcher::new(claude, vec![dir.clone()], person)
        .keeping(dir.join("sent"))
        .remembering(dir.join("program-folders.json"))
        .sharing(sylo_host_core::code::shared::root(Path::new(home.as_deref().unwrap_or("/var/empty"))));
    let watcher = Arc::new(match person {
        Some(person) => watcher
            .sighting(move || sylo_host_core::code::sessions::folders::live(person))
            .writing(move |session, config, default| sylo_host_core::code::sessions::folders::writing(person, session, config, default)),
        None => watcher,
    });
    watcher.sweep_kept(sylo_host_core::code::attach::SWEEP_EVERY);
    // The program is told this app's own path to start as the server (rule 106), so it is this process's executable, with its links resolved.
    let setup = home
        .as_deref()
        .zip(std::env::current_exe().ok().and_then(|exe| fs::canonicalize(exe).ok()))
        .map(|(home, exe)| Setup::new(Path::new(home), &exe, &dir.join("remote-plugin"), &handle.package_info().version.to_string()));
    let software = Software::new(dir.join("software"), PathBuf::from(home.as_deref().unwrap_or("/var/empty")));
    let files = Files::new(PathBuf::from(home.as_deref().unwrap_or("/var/empty")), Some(trash::rename_exclusive));
    let native = Arc::new(Mac {
        handle: handle.clone(),
        home: home.clone(),
        apps: Arc::default(),
        cache,
        refs: Mutex::default(),
        harness,
        code_dir: dir.clone(),
        runs_dir: dir.join("code"),
        gate: std::sync::OnceLock::new(),
        watcher,
        setup,
        software,
        files,
        plugged: power::Plugged::default(),
        whatsapp: whatsapp::Desk::new(handle.clone()),
        confirm,
        pick,
        login_items,
        secrets: (secrets == SecretsFrom::Keychain && crate::keys::macos::signed_by_team())
            .then(|| Arc::new(KeychainSecrets { service: format!("{}.host", handle.config().identifier) }) as Arc<dyn super::kept::Secrets>),
        session_secrets: (secrets == SecretsFrom::Keychain && crate::keys::macos::signed_by_team())
            .then(|| Arc::new(KeychainSecrets { service: format!("{}.session", handle.config().identifier) }) as Arc<dyn super::kept::Secrets>),
        endpoint: Mutex::new(None),
    });
    native.serve_endpoint();
    if login_items {
        native.move_login_agent();
        native.default_login(&dir, login::default_applies(fresh, super::edge::of_this_build(&handle.config().identifier).as_ref()));
    }
    Some(Hands::open(native, &dir, home))
}

/// What the host's own connection reaches the Mac through: the socket to this build's edge, the lock, the Mac's name, the system's
/// random numbers, and what keeps the Mac awake and the app from resting.
struct Wired {
    sockets: socket::Sockets,
    awake: power::Awake,
    linked: power::Linked,
    /// The file the background process tells the runtime's door in, while this Mac hosts the person's Sylo (device-host spec, rule 89).
    door: Option<std::path::PathBuf>,
}

// The driver's thread has no pool of its own, so each call into Foundation gets one: nothing it leaves behind (a request that held the
// token among it) outlives the call.
impl System for Wired {
    fn network(&self) -> Option<Arc<dyn crate::home::keeper::net::Network>> {
        Some(Arc::new(crate::home::keeper::net::System))
    }

    fn open(&self, attempt: u64, token: &str, events: &Driver) {
        autoreleasepool(|_| self.sockets.open(attempt, token, events));
    }

    fn door(&self) -> Option<super::local::Door> {
        self.door.as_deref().and_then(super::local::read)
    }

    fn open_local(&self, attempt: u64, door: &super::local::Door, events: &Driver) {
        autoreleasepool(|_| self.sockets.open_local(attempt, door, events));
    }

    fn send(&self, attempt: u64, text: &str) {
        autoreleasepool(|_| self.sockets.send(attempt, text));
    }

    fn send_binary(&self, attempt: u64, bytes: &[u8]) {
        autoreleasepool(|_| self.sockets.send_binary(attempt, bytes));
    }

    fn close(&self, attempt: u64, code: u16) {
        autoreleasepool(|_| self.sockets.close(attempt, code));
    }

    fn locked(&self) -> bool {
        status::locked().unwrap_or(true)
    }

    fn name(&self) -> String {
        name::computer().unwrap_or_default()
    }

    #[allow(unsafe_code, reason = "the system's random numbers are a C call")]
    fn random(&self, bytes: &mut [u8]) -> bool {
        // SAFETY: fills exactly `bytes`, which outlives the call. arc4random_buf never fails.
        unsafe { libc::arc4random_buf(bytes.as_mut_ptr().cast::<c_void>(), bytes.len()) };
        true
    }

    fn working(&self, working: bool) {
        self.awake.set(working);
    }

    fn linked(&self, linked: bool) {
        autoreleasepool(|_| self.linked.set(linked));
    }
}

/// Gives the host its own connection to your Sylo, when this build was made for an edge: its socket, and the Mac's sleep, wake and
/// lock. A build made for none links to nothing, and the page's `hands_token` and `hands_unlink` say so.
pub fn connect(handle: &AppHandle, hands: &Arc<Hands>) {
    connect_with(handle, hands, &Seams::app());
}

/// `connect`, with what the host takes from the app given (`Seams`).
pub(crate) fn connect_with(handle: &AppHandle, hands: &Arc<Hands>, seams: &Seams) {
    power::stay_responsive();
    // The person's own input stops Sylo's, and ⌃⌥⌘. pauses everything, whether or not this build links to an edge.
    if seams.monitor {
        let pausing = Arc::clone(hands);
        if !monitor::install(handle, Arc::new(move || entry::Host::pause(&*pausing))) {
            super::log::event("hands.monitor_unavailable", &[]);
        }
    }
    let Some(edge) = edge::of_this_build(seams.edge_identifier.unwrap_or(&handle.config().identifier)) else {
        return;
    };
    // The runtime's door on this Mac is reached only from a build that links hands at all: the same switch as the edge's.
    let door = Some(())
        .filter(|()| seams.door)
        .and_then(|()| crate::home::Places::of(&handle.config().identifier))
        .map(|places| places.root().join(crate::home::keeper::LOCAL_FILE));
    let wired =
        Arc::new(Wired { sockets: socket::Sockets::to(String::from(edge.url())), awake: power::Awake::default(), linked: power::Linked::default(), door });
    if let Some(driver) = hands.connect(&edge, wired) {
        if !network::watch(driver.clone()) {
            super::log::event("hands.network_unwatched", &[]);
        }
        if !power::watch(handle, driver) {
            super::log::event("hands.power_unwatched", &[]);
        }
    }
}

/// Runs `work` on the main thread, where AppKit wants it, and waits for what it gives; `None` when the main thread is gone or gives nothing.
fn on_main<T: Send + 'static>(handle: &AppHandle, work: impl FnOnce(MainThreadMarker) -> Option<T> + Send + 'static) -> Option<T> {
    if let Some(main) = MainThreadMarker::new() {
        return autoreleasepool(|_| work(main));
    }
    let (sender, receiver) = mpsc::channel();
    handle
        .run_on_main_thread(move || {
            if let Some(main) = MainThreadMarker::new() {
                let _ = sender.send(autoreleasepool(|_| work(main)));
            }
        })
        .ok()?;
    receiver.recv().ok().flatten()
}

/// Shows something on the window `main`, from the main thread: a sheet whose answer comes later through the caller's own channel. False when
/// there's no window to show it on.
#[allow(unsafe_code, reason = "Tauri gives the window as a pointer to its NSWindow")]
fn on_window(handle: &AppHandle, show: impl FnOnce(MainThreadMarker, &NSWindow) + Send + 'static) -> bool {
    let windows = handle.clone();
    on_main(handle, move |main| {
        let window = windows.get_webview_window("main")?;
        let pointer = window.ns_window().ok()?.cast::<NSWindow>();
        // SAFETY: Tauri gives the window's own NSWindow, which `window` keeps open while this runs, on the main thread, and nothing keeps
        // the reference past it: a sheet AppKit shows on it holds its own.
        let ns_window = unsafe { pointer.as_ref() }?;
        show(main, ns_window);
        Some(())
    })
    .is_some()
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_quiet_restart_gives_back_the_window_as_it_was() {
        use super::relaunch_options;
        let (before, after) = relaunch_options(true, true);
        assert_eq!((before, after), (vec!["-n", "-g"], vec!["--relaunched", "--login"]), "closed stays closed, in the background");
        let (before, after) = relaunch_options(true, false);
        assert_eq!((before, after), (vec!["-n", "-g"], vec!["--relaunched"]), "an open window comes back open");
        let (before, after) = relaunch_options(false, true);
        assert_eq!((before, after), (vec!["-n"], vec!["--relaunched"]), "a restart the person pressed may show the window");
    }

    #[test]
    fn only_the_first_restart_opens_a_new_run() {
        use std::sync::atomic::AtomicBool;
        let flag = AtomicBool::new(false);
        assert!(super::begin(&flag));
        assert!(!super::begin(&flag), "a second path for the same update opens nothing");
    }

    // The line that makes a gateway in launchd work for Claude Code on a Mac is the install of the person's session at the host's start. Installing it
    // here would read this machine's own launchd and login shell for every other test of the binary, so the guard is on the code that does it: the host's
    // start installs, and what it installs is the person's session (`claude_env::Person`).
    #[test]
    fn the_hosts_start_installs_the_persons_session_for_claude_code() {
        let source = include_str!("mod.rs");
        let from = |start: &str| {
            let at = source.find(start).expect("the function is there");
            let rest = &source[at..];
            &rest[..rest.find("\n}\n").expect("it ends")]
        };
        assert!(from("pub(crate) fn open_with(").contains("install_session(session);"), "the host's start no longer installs the person's session");
        assert!(from("fn install_session(").contains("claude_env::Person::new()"));
        assert!(from("pub fn open(handle: &AppHandle)").contains("open_with(handle, &mut Seams::app())"), "the app's own start is no longer the app's seams");
    }

    // The shipping app's seams are what it always did: the AppKit sheet and panel, a login item, the Keychain, its own edge, the runtime's door, the
    // event monitor and the person's session. A rig that changes one of these changes the shipping app.
    #[test]
    fn app_seams_are_todays() {
        let seams = super::Seams::app();
        assert!(seams.confirm.is_none() && seams.pick.is_none() && seams.session.is_none());
        assert!(seams.login_items && seams.door && seams.monitor);
        assert_eq!(seams.secrets, super::SecretsFrom::Keychain);
        assert_eq!(seams.edge_identifier, None);
    }
}
