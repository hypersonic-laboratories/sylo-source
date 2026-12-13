//! The device host's hands on Windows (`commands::Native`): what the page's commands and the single entry read from the system and do through
//! it, for computer use. Built only on Windows. The primitives are in `uia` (UI Automation, which needs no permission), `send` (`SendInput`),
//! `capture` (`PrintWindow`) and `system` (windows, processes, integrity, idle time, the secure desktop), over the plain types in `model`;
//! this module turns them into the host's portable ones (`outline`, `input`) the way `macos` does, and leaves what is the Mac's alone (Messages,
//! WhatsApp, Obsidian, osascript, the permission prompts) answering that it can't.
//!
//! The app a call names is the one host-core's `pc_apps` finds among the apps whose windows show and those Windows lists (`apps`, whose
//! catalogue the host keeps). One that runs is brought to the front; one that doesn't is started only for `app_launch` and `open`, as the person,
//! never elevated and past the same commit point as an event (`Native::launch`). Nothing starts an app hidden, and the desktop is no app's window.
//!
//! Around them, what keeps the person in charge as on a Mac: the Ask (`ask`), the overlay around a window being driven (`overlay`), both windows of
//! the host's own (`floating`), and take-over and the stop chord (`monitor`). None of it runs while Sylo itself runs elevated: the host then
//! offers no hands at all (`no_hands`).
//!
//! Beside the hands, the host's wiring: its connection to your Sylo (`link`, over WinHTTP's WebSocket in `socket`, told of network changes by
//! `network`; where the person's Sylo lives on this PC, to the runtime the home's agent started, `runtime`), the confirmation (`confirm`), the
//! signer (`sign::DeviceSigner`, over the CNG keys), and opening at login (`login`). And the person's files as the files ops reach them (`files`,
//! the disk `pc_files` walks from the user folder of the account Sylo runs as), with the system's folder picker (`device::chooser`), which chooses
//! an Obsidian vault there. And the text in a picture of a window (`recognize`, which `look --ocr` reads): the window's own drawing (`capture`),
//! the password fields its look listed painted over, read by Windows' own text recognition (`ocr`), all in memory.

mod apps;
mod ask;
mod capture;
mod confirm;
mod files;
mod floating;
mod link;
mod login;
mod model;
mod monitor;
pub mod name;
mod network;
mod ocr;
mod overlay;
mod picker;
mod recycle;
mod runtime;
mod secret;
mod send;
mod socket;
mod system;
mod uia;

pub use link::{connect, open};
pub(crate) use login::forget as forget_login;
pub(crate) use system::idle_ms;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value};
use sylo_host_core::pc_apps::{self, Entry, Found, Level, Program};
use sylo_host_core::pc_files::{self, Held as _};
use sylo_host_core::pc_vaults;
use tauri::{AppHandle, Manager};

use super::commands::{App, Confirm, Confirmation, Native, Outline, Pane, PcFiles, Permissions, Picked, Prompt, Refusal, Status, Unread};
use super::exec::{Panel, Presses, Seen, Started};
use super::gate::{Aim, AskSpec, Crop};
use super::input::{self, Acted, Input, Inside, NotActed, Spot};
use super::log;
use super::ops::{Code, Op, Target};
use super::outline::{self, Boxed, Element, Frame, Recognized, Refs, Texts, Unpictured};
use super::policy::Facts;
use super::queue::Stop;
use super::sensitive;
use super::sign::{DeviceSigner, Sign};

use apps::Waited;
use capture::Shot;
use model::{Limits, Node, Rect, app_name};

/// The wake of the extension's native host: this app's own program started again as a launch at login starts it (`apps::start_own`). The
/// path is the running program's own, never one a caller gives. False when it can't be named or the system refuses the start.
pub fn open_at_login_hidden() -> bool {
    let own = std::env::current_exe().and_then(fs::canonicalize).ok();
    own.as_deref().and_then(Path::to_str).and_then(sylo_host_core::pc_paths::of_final).is_some_and(|path| apps::start_own(&path).is_ok())
}

/// How long a look may walk an app's tree, as the Mac's does.
const WALK_TIME: Duration = Duration::from_millis(1500);
/// How long an app gets to start.
const START_WAIT: Duration = Duration::from_secs(10);
/// How far, in pixels, a window may sit from where its look saw it and still be where the look's points are measured from.
const SLACK: i32 = 2;
/// How many of the screen's pixels a password field is painted past each of its edges: within `SLACK` the window's corner and its size may each
/// be off, so an edge of a field may be off by twice it, and one more for a place rounded to whole pixels.
const PAINT_MARGIN: i32 = 2 * SLACK + 1;
/// The most top-level menus, and items in one menu, a path is looked for among.
const MOST_MENUS: usize = 64;
const MOST_ITEMS: usize = 200;

pub struct Windows {
    /// The elements of each app's latest look, for the calls that name one by its number.
    refs: Mutex<Refs<uia::Element>>,
    /// Where the password fields of the latest look are, which a picture of its window paints over before its text is read (`secret_boxes`).
    secrets: Mutex<Option<Secrets>>,
    /// The app around the host: its window, which owns the confirmation, its keys, which sign, and its own settings. None for the hands alone.
    app: Option<AppHandle>,
    /// "Keep this PC awake while it's plugged in" (`awake`): a power request, held only on mains power, as the home's is while it hosts.
    plugged: crate::home::power::Hosting,
    /// The user folder of the account Sylo runs as, read once as the host opened (`files::home`): what the files ops reach. None for the hands
    /// alone, or a profile on no drive letter, which no files op reaches.
    home: Option<String>,
    /// The apps Windows lists, as last read, and each package's apps: where a call's app is found when it doesn't run.
    apps: apps::Apps,
    /// Where the host's link keeps its secret: sealed for this user, in the host's own folder (`secret`). None for the hands alone.
    link_secret: Option<Arc<dyn super::kept::Secrets>>,
    /// The session's secret, sealed in a file of its own beside the link's once its first token proved it.
    session_secret: Option<Arc<dyn super::kept::Secrets>>,
}

impl Windows {
    pub fn new() -> Self {
        Self {
            refs: Mutex::new(Refs::default()),
            secrets: Mutex::new(None),
            app: None,
            plugged: crate::home::power::Hosting::default(),
            home: None,
            apps: apps::Apps::default(),
            link_secret: None,
            session_secret: None,
        }
    }

    /// The host's hands in the app `app`, whose files ops reach the user folder `home` and whose link is kept in the host's own folder `dir`.
    pub fn in_app(app: AppHandle, home: Option<String>, dir: &Path) -> Self {
        let link_secret = Some(secret::store(dir, &app.config().identifier));
        let session_secret = Some(secret::session_store(dir, &app.config().identifier));
        Self { app: Some(app), home, link_secret, session_secret, ..Self::new() }
    }

    // What the files ops may reach, read at each call: the user folder, but for the folders this app keeps its own data and the person's Sylo in,
    // wherever the person chose to keep it. A folder outside the user folder is one no files op reaches anyway, and never matches.
    fn reach(&self) -> Option<pc_files::Reach> {
        Some(pc_files::Reach::new(self.home.clone()?, self.own_texts()?))
    }

    // The folders the reach keeps out as the app's own, as canonical text: none for the hands alone, and `None` where the Sylo's place can't be read.
    fn own_texts(&self) -> Option<Vec<String>> {
        let own = match self.app.as_ref() {
            Some(app) => Self::on_disk(Self::own_of(Self::data_folders(app), crate::home::Places::of(&app.config().identifier))?),
            None => Vec::new(),
        };
        Some(own.iter().filter_map(|folder| folder.to_str()).filter_map(files::text_of_system).collect())
    }

    // What a listed target is judged against: the user folder the host opened with, the Windows folder `windows` as the system names it, and
    // the folders the reach keeps out with this program's own. None without one of them, so no catalogue is read and only apps that run are found.
    fn places(&self, windows: Option<String>) -> Option<pc_apps::Places> {
        let mut own = self.own_texts()?;
        own.push(files::text_of_system(login::this_program()?.parent()?.to_str()?)?);
        Some(pc_apps::Places { home: self.home.clone()?, windows: windows?, own })
    }

    // The window that owns what the host shows, found as the confirmation finds it. None for the hands alone, or before the window is made.
    fn owner(&self) -> Option<usize> {
        let window = self.app.as_ref()?.get_webview_window("main")?;
        window.hwnd().ok().map(|hwnd| hwnd.0 as usize)
    }

    // The app's data folders and where the person's Sylo lives on this PC with the app's data folder its home keeps. None when where the Sylo lives
    // can't be read (its note doesn't read): it may be in the user folder, so the files ops reach nothing rather than a Sylo they can't tell apart.
    fn own_of(mut own: Vec<PathBuf>, places: Option<crate::home::Places>) -> Option<Vec<PathBuf>> {
        let places = places?;
        own.extend([places.root().to_path_buf(), places.data().to_path_buf()]);
        Some(own)
    }

    // The app's local and roaming data, its config and its cache.
    fn data_folders(app: &AppHandle) -> Vec<PathBuf> {
        let path = app.path();
        [path.app_local_data_dir(), path.app_data_dir(), path.app_config_dir(), path.app_cache_dir()].into_iter().filter_map(Result::ok).collect()
    }

    // Each folder as the disk names it where it is there.
    fn on_disk(folders: Vec<PathBuf>) -> Vec<PathBuf> {
        folders.into_iter().map(|folder| fs::canonicalize(&folder).unwrap_or(folder)).collect()
    }

    // The value opening at login is named by: this build's identifier, only in a channel's build, as only Sylo.app opens at login on a Mac.
    fn login_name(&self) -> Option<String> {
        let identifier = &self.app.as_ref()?.config().identifier;
        crate::updates::channel::of_this_build(identifier).is_ok().then(|| identifier.clone())
    }

    fn clock() -> u64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX))
    }

    // The window to drive for an app as the policy knows it (`model::known_as`): the one of its running processes in front. Never this app's own.
    fn window_for(app: &str) -> Option<system::TopWindow> {
        let running = system::running();
        let id = running.iter().map(|running| running.id.as_str()).find(|id| id.eq_ignore_ascii_case(app) || model::known_as(id).eq_ignore_ascii_case(app))?;
        system::front_window_of(id)
    }

    // The app `named` names on this PC (rule 16): the one `pc_apps::resolve` finds among the apps that run and, through the kept catalogue, those
    // Windows lists. None for no app or two. Nothing else is looked in: `System32` and the Windows folder are no source of their own.
    fn resolved(&self, named: &str) -> Option<Resolved> {
        let folder = apps::windows_folder();
        let running = running_apps(folder.as_deref());
        let found = |catalogue: &[Entry]| match pc_apps::resolve(named, &running, catalogue) {
            Found::One { program, name } => Some(Pick { listed: catalogue.iter().any(|entry| entry.program.same(&program)), program, name }),
            Found::None => None,
        };
        let picked = match self.places(folder) {
            Some(places) => self.apps.find(&places, found),
            None => found(&[]),
        }?;
        Some(self.judged(picked, &running))
    }

    // What the policy and a launch are told of the program a name found: a packaged app as its manifest says, so one drawn in the system's frame
    // is known by that frame; the name Start shows for it, else the name its program gives itself, never the Mac twin the policy knows it by.
    fn judged(&self, picked: Pick, running: &[pc_apps::Running]) -> Resolved {
        let Pick { program, name, listed } = picked;
        let (program, manifest) = match &program {
            Program::Exe(path) => (program.clone(), Some(path.clone())),
            Program::Packaged { aumid, .. } => self.apps.facts(aumid).map_or((program.clone(), None), |facts| (facts.packaged(aumid), facts.program)),
        };
        let exe = match &program {
            Program::Exe(path) => Some(model::app_id(path)),
            Program::Packaged { exe, .. } => exe.as_deref().map(model::app_id),
        };
        let policy = model::known_as(&pc_apps::policy_exe(&program));
        let shown = name.unwrap_or_else(|| {
            let described = running.iter().find(|app| app.program.same(&program)).and_then(|app| app.description.clone());
            let described = described.or_else(|| manifest.as_deref().and_then(|path| system::described(&apps::system_form(path))));
            model::shown_name(described.as_deref(), exe.as_deref().unwrap_or(&policy))
        });
        Resolved { program, policy, shown, exe, manifest, listed }
    }

    // The app the policy knows by `id`, as a call would name it: the program of the one in front of the apps that run under that id, as
    // `window_for` picks it, else the id itself; none that the policy knows by another id.
    fn known(&self, id: &str) -> Option<Resolved> {
        let runs = Self::window_for(id).map(|window| model::app_id(&window.exe));
        self.resolved(runs.as_deref().unwrap_or(id)).filter(|found| found.policy == id)
    }

    // The app a call works in (rule 16), as the policy knows it, with the name the person knows it by.
    fn target(&self, op: &Op, args: &Map<String, Value>) -> Option<(String, String)> {
        let named = |name: &str| self.resolved(name).map(|found| (found.policy, found.shown));
        match op.target {
            // The fixed apps are the Mac's (Messages, WhatsApp, Obsidian).
            Target::Fixed(_) | Target::None | Target::Browser | Target::Folders => None,
            Target::AppArg => named(args.get("app")?.as_str()?),
            Target::AppOrBrowser => match (args.get("app").and_then(Value::as_str), args.get("url")) {
                (Some(app), None) => named(app),
                (None, Some(_)) => {
                    // The page opens in the person's own default browser; the policy is told the one that runs, or Edge, which every Windows has.
                    let running = system::running();
                    let open = ["chrome", "msedge", "firefox", "brave"].into_iter().find_map(|id| running.iter().find(|app| app.id == id));
                    let browser = open.map_or("msedge", |app| app.id.as_str());
                    let shown = open.map_or_else(|| app_name(browser), |app| model::shown_name(system::described(&app.exe).as_deref(), &app.id));
                    Some((model::known_as(browser), shown))
                }
                _ => None,
            },
        }
    }

    // The window is of a process this host's input can reach: not elevated, not of a higher integrity level (UIPI). An elevated app ignores
    // what is posted to it, and UI Automation can't read it either.
    fn reachable(window: &system::TopWindow) -> Result<(), NotActed> {
        match model::unreachable(system::own_standing(), system::standing_of(window.pid)) {
            None => Ok(()),
            Some(why) => Err(NotActed { code: Code::ProtectedApp, detail: Some(why), started: false }),
        }
    }

    fn referred(&self, app: &str, reference: &str, now: u64) -> Result<uia::Element, NotActed> {
        self.refs.lock().unwrap_or_else(PoisonError::into_inner).get(app, reference, now).cloned().map_err(NotActed::before_anything)
    }

    fn look_frame(&self, app: &str, now: u64) -> Result<Frame, NotActed> {
        self.refs.lock().unwrap_or_else(PoisonError::into_inner).frame(app, now).map_err(NotActed::before_anything)
    }

    // A look of `app`, ended early by `stop` (a call's `Started::stopped`). A walk cut short by a stop is no look: nothing of it is given or
    // kept, and the app's earlier numbers stand.
    fn outlined(&self, app: &str, stop: &dyn Fn() -> Option<Stop>) -> Result<Outline, Unread> {
        let window = Self::window_for(app).ok_or(Unread::NotRunning)?;
        // UI Automation can't read an app of a higher level either: it answers nothing, which is no look.
        Self::reachable(&window).map_err(|_| Unread::Failed)?;
        let until = Instant::now() + WALK_TIME;
        let (bounds, walked) = uia::look(window.hwnd, Limits::LOOK, &|| stop().is_some() || Instant::now() >= until).map_err(|why| match why {
            uia::LookError::NoWindow => Unread::NoWindow,
            uia::LookError::Failed => Unread::Failed,
        })?;
        if let Some(stopped) = stop() {
            return Err(Unread::Stopped(stopped));
        }
        let frame = frame_of(bounds);
        let elements: Vec<Element> = walked.nodes.iter().map(element_of).collect();
        self.keep_secret_boxes(app, frame, &walked.nodes);
        self.refs.lock().unwrap_or_else(PoisonError::into_inner).put(app, frame, walked.handles, Self::clock());
        Ok(Outline { frame, elements, more: walked.more })
    }

    // Keeps where the password fields of a look of `app` at `frame` are, in place of the latest look's: each one the look listed, and each
    // element whose password flag couldn't be read, which may be one. One with no place can't be painted over, so the look keeps none.
    fn keep_secret_boxes(&self, app: &str, frame: Frame, nodes: &[Node]) {
        let boxes = nodes.iter().filter(|node| node.password).map(|node| node.bounds).collect();
        *self.secrets.lock().unwrap_or_else(PoisonError::into_inner) = Some(Secrets { app: String::from(app), frame, boxes });
    }

    // Where the password fields of the latest look are on the screen, only where that look was of `app` at `frame` and placed every one: never
    // another app's or another look's, so a picture paints over the fields of its own look, or there is none.
    fn secret_boxes(&self, app: &str, frame: Frame) -> Option<Vec<Rect>> {
        let kept = self.secrets.lock().unwrap_or_else(PoisonError::into_inner);
        kept.as_ref().filter(|kept| kept.app == app && kept.frame == frame).and_then(|kept| kept.boxes.clone())
    }

    // The text in a picture of the window a look of `app` at `frame` just read (`look_pictured`), its waits ended early by `stop`, and one log
    // line of how it ended.
    fn recognized(&self, app: &str, frame: Frame, stop: &dyn Fn() -> Option<Stop>) -> Result<Vec<Recognized>, Unread> {
        let began = Instant::now();
        let pictured = self.look_pictured(&Picture { windows: self, stop }, app, frame);
        logged(Purpose::Look, pictured.ended(), (pictured.width, pictured.height), pictured.lines.as_ref().map_or(0, Vec::len), began.elapsed());
        pictured.answer()
    }

    // A picture through `steps` of the window a look of `app` at `frame` read, with that look's password fields painted over (`pictured`). With
    // no such look kept, or one with a password field it couldn't place, whose fields would then be unknown, no picture is taken.
    fn look_pictured<P: Picturing>(&self, steps: &P, app: &str, frame: Frame) -> Pictured {
        match self.secret_boxes(app, frame) {
            Some(secrets) => pictured(steps, app, frame, &secrets),
            None => Pictured::none(Ended::Failed),
        }
    }
}

/// Where the password fields of a look are on the screen, in pixels, with the app and the frame of that look.
struct Secrets {
    app: String,
    frame: Frame,
    /// `None` where one of them had no place.
    boxes: Option<Vec<Rect>>,
}

/// What a name found, before it is judged: the program, the name Start shows for it, and whether Windows lists it.
struct Pick {
    program: Program,
    name: Option<String>,
    listed: bool,
}

/// The app a call's name found on this PC, as the policy is told it and a launch starts it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Resolved {
    /// What starts it, a packaged app's as its manifest says.
    program: Program,
    /// The id the policy knows it by (`model::known_as`): a packaged app drawn in the system's frame is that frame's.
    policy: String,
    /// The name it is shown by: the one Start shows, else the one its program gives itself.
    shown: String,
    /// Its program's exe id, which its windows are known by; none for a packaged app whose manifest names no program.
    exe: Option<String>,
    /// The program file whose manifest says what it asks to run as.
    manifest: Option<String>,
    /// Windows lists it. Only such a program is ever started: one found only as it runs is brought, never started by its path.
    listed: bool,
}

// The apps that run, as `pc_apps` matches a name against them: the programs of the windows that show, front first, but never this process's
// (`system::top_windows`), each process's read once.
fn running_apps(windows: Option<&str>) -> Vec<pc_apps::Running> {
    let program = |window: &system::TopWindow| program_of(system::app_model_id(window.pid), &window.exe, || system::canonical_program(&window.exe), windows);
    running_of(&system::top_windows(), program, system::described)
}

// Each program of `windows` once, in their order, with the name it gives itself; a process with several windows is read once.
fn running_of(
    windows: &[system::TopWindow],
    program: impl Fn(&system::TopWindow) -> Option<Program>,
    described: impl Fn(&str) -> Option<String>,
) -> Vec<pc_apps::Running> {
    let mut read: Vec<u32> = Vec::new();
    let mut apps: Vec<pc_apps::Running> = Vec::new();
    for window in windows {
        if read.contains(&window.pid) {
            continue;
        }
        read.push(window.pid);
        let Some(program) = program(window) else { continue };
        if !apps.iter().any(|app| app.program.same(&program)) {
            apps.push(pc_apps::Running { description: described(&window.exe), program });
        }
    }
    apps
}

// The program a process runs: a package's app by its app user model id, with its program's file name, counted as drawn in the system's frame
// until its manifest says otherwise; any other by its canonical path, a `SysWOW64` one as its `System32` namesake in the Windows folder `windows`.
fn program_of(aumid: Option<String>, exe: &str, canonical: impl FnOnce() -> Option<String>, windows: Option<&str>) -> Option<Program> {
    if let Some(aumid) = aumid {
        let file = exe.rsplit(['\\', '/']).next().filter(|file| !file.is_empty()).map(str::to_owned);
        return Some(Program::Packaged { aumid, exe: file, own_windows: false });
    }
    let path = canonical()?;
    Some(Program::Exe(windows.and_then(|windows| pc_apps::namesake_in_system32(&path, windows)).unwrap_or(path)))
}

/// The steps of a launch as this PC takes them, apart from their order (`launched`), so the order and every answer are tested with fakes.
trait Launching {
    type Window;
    type Process;
    /// The app the call's name finds now.
    fn found(&self, named: &str) -> Option<Resolved>;
    /// A window of the app's that shows now.
    fn shown(&self, found: &Resolved) -> Option<Self::Window>;
    /// What its program's manifest asks to run as.
    fn level(&self, found: &Resolved) -> Level;
    /// The commit point before each event: the person, the lock and the single entry.
    fn commit_point(&self) -> Result<(), Code>;
    /// The call's own commit, which the queue counts: past it, the queue answers no refusal as refused.
    fn may_commit(&self) -> Result<(), Code>;
    fn start(&self, found: &Resolved) -> Result<Self::Process, apps::Refused>;
    /// Waits for a window of the app or of the process started.
    fn wait(&self, found: &Resolved, process: &Self::Process) -> Waited;
    /// The window the wait saw.
    fn window_of(&self, found: &Resolved, process: &Self::Process) -> Option<Self::Window>;
    /// Whether input may reach a window: a refusal says why (`elevated`).
    fn reach(&self, window: &Self::Window) -> Result<(), NotActed>;
    /// Brings a window to the front, and says whether it is there.
    fn activate(&self, window: &Self::Window) -> bool;
}

// A launch in its order, each step asked only once the one before let it go on: the call's name found again as the policy decided it, a window
// of it brought where one shows, else the manifest read, the launch's commit passed, then the start, the wait and the bring of what it showed.
// Up to the start nothing has started, so a refusal is refused; after it the call fails.
fn launched<L: Launching>(steps: &L, app: &str, named: &str) -> Result<(), NotActed> {
    let found = steps.found(named).filter(|found| found.policy == app).ok_or_else(failed)?;
    // The person, the lock and the single entry first, then the call's own commit: the queue answers a refusal as refused only before the call
    // commits, and nothing is started, brought or answered done without that commit.
    let commit = || steps.commit_point().and_then(|()| steps.may_commit());
    let bring = |window: &L::Window| brought(steps.reach(window), commit, || steps.activate(window));
    if let Some(window) = steps.shown(&found) {
        return bring(&window);
    }
    if !found.listed {
        return Err(failed());
    }
    if steps.level(&found) == Level::Elevated {
        return Err(NotActed::from(apps::Refused::ELEVATED));
    }
    commit().map_err(NotActed::before_anything)?;
    let process = steps.start(&found).map_err(NotActed::from)?;
    let after = |code| NotActed { code, detail: None, started: true };
    match steps.wait(&found, &process) {
        Waited::Window => steps.window_of(&found, &process).map_or(Err(after(Code::Failed)), |window| bring(&window).map_err(|not| not.after(true))),
        Waited::Done => Ok(()),
        Waited::Failed => Err(after(Code::Failed)),
        Waited::Stopped(stop) => Err(after(stopped_code(stop))),
    }
}

/// A launch on this PC, for one call.
struct Launch<'a, 'b> {
    windows: &'a Windows,
    started: &'a Started<'b>,
}

impl Launching for Launch<'_, '_> {
    type Window = system::TopWindow;
    type Process = apps::Process;

    fn found(&self, named: &str) -> Option<Resolved> {
        self.windows.resolved(named)
    }

    fn shown(&self, found: &Resolved) -> Option<system::TopWindow> {
        found.exe.as_deref().and_then(system::front_window_of)
    }

    fn level(&self, found: &Resolved) -> Level {
        found.manifest.as_deref().map_or(Level::Unknown, apps::level_of)
    }

    fn commit_point(&self) -> Result<(), Code> {
        commit_point(self.started)
    }

    fn may_commit(&self) -> Result<(), Code> {
        self.started.may_commit()
    }

    fn start(&self, found: &Resolved) -> Result<apps::Process, apps::Refused> {
        apps::start(&found.program)
    }

    // The start has passed the call's commit, past which `stopped` no longer says a Pause or a cancel: the wait reads them still, so either ends it.
    fn wait(&self, found: &Resolved, process: &apps::Process) -> Waited {
        apps::wait(process, START_WAIT, || self.started.stopped_past_commit(), || started_window(found.exe.as_deref(), process.id()).is_some())
    }

    fn window_of(&self, found: &Resolved, process: &apps::Process) -> Option<system::TopWindow> {
        started_window(found.exe.as_deref(), process.id())
    }

    fn reach(&self, window: &system::TopWindow) -> Result<(), NotActed> {
        Windows::reachable(window)
    }

    // Bringing a window to the front takes the front from the person's window and may tap a key, so it comes only past the launch's commit.
    fn activate(&self, window: &system::TopWindow) -> bool {
        system::activate(window.hwnd)
    }
}

// The frontmost window of an app just started: of the process started, or of its program's exe id, as an app that handed over to itself
// already running shows one.
fn started_window(exe: Option<&str>, pid: u32) -> Option<system::TopWindow> {
    system::top_windows().into_iter().find(|window| window.pid == pid || exe.is_some_and(|exe| model::app_id(&window.exe) == exe))
}

// A window brought to the front, only once input may reach it and then only once the commit point lets the event go; `activate` says whether it
// is in front then. A bring starts nothing, so each refusal says nothing started, and one of a window input may not reach says why (`elevated`).
fn brought(reach: Result<(), NotActed>, commit: impl FnOnce() -> Result<(), Code>, activate: impl FnOnce() -> bool) -> Result<(), NotActed> {
    reach?;
    commit().map_err(NotActed::before_anything)?;
    if activate() { Ok(()) } else { Err(failed()) }
}

// The commit point before each event the host posts, a window it brings to the front included: the person must not have used the mouse or
// keyboard in the last 1.5 seconds (`monitor`), the screen must not be locked or showing a secure desktop, and the single entry must let it go.
// The host's own post is noted then, so the idle it makes isn't taken for the person's.
fn commit_point(started: &Started<'_>) -> Result<(), Code> {
    may_post(monitor::person_active(Windows::clock()), system::locked, || started.before_event())?;
    monitor::posting(Windows::clock());
    Ok(())
}

// A commit point's checks in their order, each read only once the one before it passed: the person, the lock, then the single entry's own.
fn may_post(person_active: bool, locked: impl FnOnce() -> bool, before: impl FnOnce() -> Result<(), Code>) -> Result<(), Code> {
    if person_active {
        return Err(Code::PersonActive);
    }
    if locked() {
        return Err(Code::Locked);
    }
    before()
}

// The folders no files op moves or trashes, each walked as a path is to the disk's own names, and its handle let go at once: one not there keeps
// its path as written, and one kept out or that the disk would not say is left out, as no op reaches it anyway.
fn kept_on_disk(reach: &pc_files::Reach, folders: &[String]) -> Vec<String> {
    folders.iter().filter_map(|folder| pc_files::place_of(&files::Local, reach, folder).into_path()).collect()
}

impl Default for Windows {
    fn default() -> Self {
        Self::new()
    }
}

fn failed() -> NotActed {
    NotActed::before_anything(Code::Failed)
}

fn obscured() -> NotActed {
    NotActed::before_anything(Code::Obscured)
}

const fn stopped_code(stop: Stop) -> Code {
    match stop {
        Stop::Cancelled => Code::Cancelled,
        Stop::Paused => Code::Paused,
        Stop::Budget => Code::Budget,
    }
}

fn frame_of(bounds: Rect) -> Frame {
    Frame { x: f64::from(bounds.x), y: f64::from(bounds.y), width: f64::from(bounds.width), height: f64::from(bounds.height) }
}

// A frame's place and size as the whole pixels the system takes; a frame outside what a pixel count holds is none.
fn pixels_of(frame: Frame) -> Option<Rect> {
    let whole = |value: f64| (value.is_finite() && value.abs() < 1.0e7).then(|| value.round() as i32);
    Some(Rect { x: whole(frame.x)?, y: whole(frame.y)?, width: whole(frame.width)?, height: whole(frame.height)? })
}

fn element_of(node: &Node) -> Element {
    let texts = (!node.password).then(|| Texts { title: node.name.clone(), description: node.automation_id.clone(), value: node.value.clone() });
    Element { role: model::role_words(node), texts }
}

// What the floors read of an element: whether it is a button, and its label. A password field's label is never read.
fn floor_element(node: &Node) -> sensitive::Element {
    sensitive::Element { button: node.is_button(), label: node.label() }
}

fn moved(seen: Rect, now: Rect) -> bool {
    (seen.x - now.x).abs() > SLACK || (seen.y - now.y).abs() > SLACK || (seen.width - now.width).abs() > SLACK || (seen.height - now.height).abs() > SLACK
}

// A menu item a path names: the top-level one from the menu bar, then each below it in the menu its parent opened. `open` is told before each
// menu is opened, which is a commit point.
fn walk_menu(root: &uia::Element, pid: u32, titles: &[String], mut open: impl FnMut() -> Result<(), NotActed>) -> Result<uia::Element, NotActed> {
    let not_found = NotActed::before_anything(Code::NotFound);
    let named = |items: Vec<uia::Element>, title: &str| {
        let items: Vec<(uia::Element, String)> = items
            .into_iter()
            .map(|item| {
                let name = item.node().name;
                (item, name)
            })
            .collect();
        let exact = items.iter().position(|(_, name)| name == title);
        let at = exact.or_else(|| {
            let mut matching = items.iter().enumerate().filter(|(_, (_, name))| name.to_lowercase() == title.to_lowercase());
            let first = matching.next()?.0;
            matching.next().is_none().then_some(first)
        });
        at.and_then(|at| items.into_iter().nth(at)).map(|(item, _)| item)
    };
    let bar = root.menu_bar().ok_or(not_found)?;
    let (first, rest) = titles.split_first().ok_or(not_found)?;
    let mut current = named(bar.children(MOST_MENUS), first).ok_or(not_found)?;
    for title in rest {
        open()?;
        if !current.expand() {
            return Err(not_found.after(true));
        }
        // A menu takes a moment to open, and is a window of the app's own where it opens apart from the bar.
        let mut next = None;
        for _ in 0..6 {
            std::thread::sleep(Duration::from_millis(120));
            next = current.menu_item(title).or_else(|| uia::Element::popup_menu_item(pid, title)).or_else(|| named(current.children(MOST_ITEMS), title));
            if next.is_some() {
                break;
            }
        }
        current = next.ok_or_else(|| not_found.after(true))?;
    }
    Ok(current)
}

impl Native for Windows {
    // Nothing on Windows is granted by the system for this: UI Automation, `SendInput`, `PrintWindow` and Windows' own text recognition ask
    // nobody. The rest is the Mac's.
    fn permissions(&self) -> Permissions {
        Permissions { accessibility: Status::Granted, screen_recording: Status::Granted, ..Permissions::default() }
    }

    // Each app by the id the policy knows it by, as the menu bar names the app Sylo works in.
    fn apps(&self, apps: &[String]) -> Vec<Option<App>> {
        apps.iter().map(|id| self.known(id).map(|found| App { name: found.shown, icon: None })).collect()
    }

    fn folder_name(&self, _root: &str) -> Option<String> {
        None
    }

    fn request(&self, _prompt: &Prompt) -> bool {
        false
    }

    fn can_ask(&self, _prompt: &Prompt) -> bool {
        false
    }

    fn open_pane(&self, _pane: Pane) -> bool {
        false
    }

    // The home's own task dialog, owned by the window; with no window, nothing was shown and nothing was answered.
    fn confirm(&self, confirmation: &Confirmation) -> Confirm {
        confirm::confirm(self.app.as_ref(), confirmation)
    }

    // The window's own keys (`keys`, CNG), once the app has made its store: the device the page's own is made of, signing with its background key.
    fn signer(&self, environment: &'static str) -> Option<Arc<dyn Sign>> {
        let native = self.app.as_ref()?.try_state::<Arc<crate::native::Native>>()?;
        let store = native.keys()?.system();
        Some(Arc::new(DeviceSigner::new(store, environment)))
    }

    fn login_item(&self) -> Option<bool> {
        Some(login::is_on(&login::Registry, &self.login_name()?))
    }

    fn set_login_item(&self, on: bool) -> bool {
        let (Some(name), Some(program)) = (self.login_name(), login::this_program()) else {
            return false;
        };
        login::set(&login::Registry, &name, &program, on)
    }

    // A new run of this program with no argument, so its window shows. This run gives up its place first, or the new one would take itself for a
    // second launch and end; Windows then has no `open` to say it started, so a run that couldn't start stays, without its place.
    fn relaunch(&self) -> bool {
        let (Some(app), Some(program)) = (self.app.as_ref(), login::this_program()) else {
            return false;
        };
        crate::diagnostics::leaving(app);
        crate::instance::leaving();
        let null = std::process::Stdio::null;
        if std::process::Command::new(program).stdin(null()).stdout(null()).stderr(null()).spawn().is_err() {
            crate::diagnostics::staying(app);
            return false;
        }
        app.exit(0);
        true
    }

    // The same path as the tray's Open Sylo, on the main thread.
    fn show_window(&self) {
        let Some(app) = self.app.clone() else {
            return;
        };
        let shown = app.clone();
        let _ = app.run_on_main_thread(move || {
            crate::window::on(&shown, crate::window::Event::Open);
        });
    }

    fn hold_awake(&self, hold: bool) {
        self.plugged.set(hold);
    }

    // The system's chooser for a folder, owned by the window, with the Mac's words; with no window to own it nothing shows, as on a Mac.
    fn pick(&self) -> Picked {
        let Some(owner) = self.owner() else {
            return Picked::Cancelled;
        };
        picker::pick(owner)
    }

    // A folder op's paths are walked on this PC's disk from the user folder, one name at a time, each opened by itself and kept out when its rules
    // or its marks protect it, and whether a write's path has anything at it and a move takes a vault along are read by the same walks
    // (`pc_files::policy_facts`). With no user folder there are no paths, which is outside the folders, and both count as yes, as a Mac's do.
    fn facts(&self, op: &Op, args: &Map<String, Value>) -> Seen {
        let unread = Seen::unread();
        let (app, app_name) = self.target(op, args).unzip();
        let pc_files::PolicyFacts { paths, exists, script } = match (op.target, self.reach()) {
            (Target::Folders, Some(reach)) => pc_files::policy_facts(&files::Local, &reach, op, args),
            (_, Some(_)) => pc_files::PolicyFacts { paths: Vec::new(), exists: false, script: false },
            (_, None) => pc_files::PolicyFacts { paths: Vec::new(), exists: true, script: true },
        };
        let home = self.home.clone();
        Seen {
            facts: Facts { locked: system::locked(), home, app, paths, full_disk: false, exists, script, ..unread.facts },
            app_name: app_name.map(|name| super::redact::one_line(&name, 64)).unwrap_or_default(),
            label: None,
        }
    }

    // The PC's own Ask, which nothing but the person's own click answers; a click's shows the part of the window around where it lands
    // (`asked`). `Native::ask` is given no stop to poll, so the picture's own two seconds bound it.
    fn ask(&self, ask: &AskSpec, presses: Presses) -> Option<Box<dyn Panel>> {
        asked(&Picture { windows: self, stop: &|| None }, ask, |part| ask::show(ask, presses, part))
    }

    // A token's elevation is fixed for its process's life, so it is read once.
    fn no_hands(&self) -> Option<&'static str> {
        static REFUSED: OnceLock<Option<&'static str>> = OnceLock::new();
        *REFUSED.get_or_init(system::host_refusal)
    }

    // The app the call named, found again: its window brought where one shows, else it is started (`launched`). A PC has no `open_app`, so
    // nothing opens an app by the policy id alone, which a role's twin shares with other programs.
    fn launch(&self, started: &Started<'_>, app: &str, named: &str) -> Result<(), NotActed> {
        launched(&Launch { windows: self, started }, app, named)
    }

    // Where the person's Desktop, Documents and Downloads are, and the folders never moved or trashed, are read at each call too: OneDrive's
    // backup can move them at any time.
    fn pc_files(&self, _: &Started<'_>) -> Option<PcFiles<'_>> {
        let reach = self.reach()?;
        let name_roots = files::name_folders(reach.home());
        let kept = kept_on_disk(&reach, &files::kept_folders());
        Some(PcFiles { disk: &files::Local, reach, name_roots, kept })
    }

    // Never while Sylo itself runs elevated: what it made would be the administrators' own, in the person's folder.
    fn new_sylo_folder(&self, home: &str) -> Option<String> {
        if self.no_hands().is_some() {
            return None;
        }
        files::new_sylo_folder(home)
    }

    // Walked as the files ops walk a path, against what they may reach, so a link there counts where it leads. Not while Sylo itself runs
    // elevated, as no Sylo folder is made then and no op runs.
    fn sylo_folder(&self) -> Result<String, Refusal> {
        if self.no_hands().is_some() {
            return Err(Refusal::Unavailable);
        }
        let reach = self.reach().ok_or(Refusal::Unavailable)?;
        pc_files::sylo_folder(&files::Local, &reach).map_err(|why| match why {
            pc_files::SyloFolder::Protected => Refusal::Protected,
            pc_files::SyloFolder::Unavailable => Refusal::Unavailable,
        })
    }

    // A folder that holds anything, or isn't the one made, is refused and stays as it is: there is nothing more to do then.
    fn unmake_sylo_folder(&self, root: &str) {
        let _ = files::unmake_sylo_folder(root);
    }

    // Walked as a files op walks a path, so a link there counts where it leads, by the disk's own names. Kept out is `protected`, as is a network
    // place or a volume with no letter, which no walk from the user folder reaches; with no user folder nothing is reached.
    fn chosen_folder(&self, picked: &Path) -> Result<String, Refusal> {
        let reach = self.reach().ok_or(Refusal::Invalid)?;
        let text = files::text_of_system(picked.to_str().ok_or(Refusal::Invalid)?).ok_or(Refusal::Protected)?;
        match pc_files::place_of(&files::Local, &reach, &text) {
            pc_files::Place::There(real, held) if held.facts().is_ok_and(|facts| facts.folder) => Ok(real),
            pc_files::Place::KeptOut => Err(Refusal::Protected),
            pc_files::Place::There(..) | pc_files::Place::Missing(_) | pc_files::Place::Unreadable => Err(Refusal::Invalid),
        }
    }

    // From the folder's listing alone, as the Obsidian ops read a vault; with no user folder nothing is reached, so nothing is known.
    fn holds_a_vault(&self, root: &str) -> Option<bool> {
        pc_vaults::is_vault(&files::Local, &self.reach()?, root)
    }

    // The app's local and roaming data, its config and its cache, and where the person's Sylo lives on this PC with the app's data folder its home
    // keeps, each as the disk names it where it is there.
    fn own_folders(&self) -> Vec<PathBuf> {
        let Some(app) = self.app.as_ref() else { return Vec::new() };
        let data = Self::data_folders(app);
        Self::on_disk(Self::own_of(data.clone(), crate::home::Places::of(&app.config().identifier)).unwrap_or(data))
    }

    fn now(&self) -> u64 {
        Self::clock()
    }

    // No op of a PC's starts an app hidden: one starts only for `app_launch` and `open`, in front (`launch`).
    fn start(&self, _: &Started<'_>, _app: &str) -> bool {
        false
    }

    fn outline(&self, started: &Started<'_>, app: &str) -> Result<Outline, Unread> {
        self.outlined(app, &|| started.stopped())
    }

    // In memory alone, with no file at any point: the window's pixels and the grey picture are dropped before this returns.
    fn recognize(&self, started: &Started<'_>, app: &str, window: Frame) -> Result<Vec<Recognized>, Unread> {
        self.recognized(app, window, &|| started.stopped())
    }

    fn computer(&self) -> Option<String> {
        name::computer()
    }

    fn secrets(&self) -> Option<Arc<dyn super::kept::Secrets>> {
        self.link_secret.clone()
    }

    fn session_secrets(&self) -> Option<Arc<dyn super::kept::Secrets>> {
        self.session_secret.clone()
    }

    fn inside(&self, _: &Started<'_>, op: &Op, args: &Map<String, Value>, app: &str) -> Result<Inside, NotActed> {
        let wanted = Input::of(op.name, args).ok_or_else(failed)?;
        let window = Self::window_for(app).ok_or_else(obscured)?;
        Self::reachable(&window)?;
        let now = Self::clock();
        let nothing = Inside { element: None, secure_field: false, text_field: false, system_menu: false };
        match &wanted {
            Input::Click { spot, .. } => {
                let element = match spot {
                    Spot::Ref(reference) => Some(self.referred(app, reference, now)?),
                    Spot::Point { x, y } => {
                        let at = input::on_screen(self.look_frame(app, now)?, *x, *y).ok_or_else(obscured)?;
                        let at = pixels_of(Frame { x: at.0, y: at.1, width: 0.0, height: 0.0 }).ok_or_else(obscured)?;
                        uia::Element::at((at.x, at.y), window.pid)
                    }
                };
                Ok(Inside { element: element.as_ref().map(|element| floor_element(&element.node())), ..nothing })
            }
            Input::Type { into, .. } => {
                // The element typed into: the one the call names, or the app's focused one, which only the window in front has.
                let element = match into {
                    Some(reference) => self.referred(app, reference, now)?,
                    None => uia::Element::focused(window.pid).ok_or_else(obscured)?,
                };
                Ok(Inside { secure_field: element.is_password(), element: Some(floor_element(&element.node())), ..nothing })
            }
            Input::Key { chord, .. } => {
                let focused = uia::Element::focused(window.pid).map(|element| element.node());
                let text_field = focused.as_ref().is_none_or(Node::takes_text);
                // What a key presses, as a click would: the focused button. A window's default button isn't readable through UI Automation.
                let presses = match chord.key {
                    "return" | "enter" => focused.filter(Node::is_button),
                    "space" => focused,
                    _ => None,
                };
                Ok(Inside { element: presses.as_ref().map(floor_element), text_field, ..nothing })
            }
            Input::Menu { titles } => {
                let shown: Vec<&str> = titles.iter().map(String::as_str).collect();
                Ok(Inside { system_menu: input::reaches_system_menu(false, &shown), ..nothing })
            }
            Input::Scroll { .. } | Input::OpenApp { .. } | Input::OpenUrl { .. } => Ok(nothing),
        }
    }

    fn input(&self, started: &Started<'_>, app: &str, wanted: &Input) -> Result<Acted, NotActed> {
        match wanted {
            Input::OpenApp { named } => {
                // As `app_launch`: the app the call named, never another program of its role, with the same answers.
                return self.launch(started, app, named).map(|()| Acted::default());
            }
            Input::OpenUrl { url } => {
                started.may_commit().map_err(NotActed::before_anything)?;
                // Explorer opens the address in the person's default browser, and takes it as one argument, not as a command line.
                let opened = url.starts_with("https://")
                    && std::process::Command::new("explorer.exe")
                        .arg(url)
                        .stdin(std::process::Stdio::null())
                        .stdout(std::process::Stdio::null())
                        .stderr(std::process::Stdio::null())
                        .status()
                        .is_ok();
                return opened.then(Acted::default).ok_or(NotActed { code: Code::Failed, detail: None, started: true });
            }
            _ => {}
        }
        let window = Self::window_for(app).ok_or_else(obscured)?;
        Self::reachable(&window)?;
        let root = uia::window(window.hwnd).ok_or_else(failed)?;
        let seen_window = root.bounds().ok_or_else(obscured)?;
        // From here to the op's end, however it ends, the person sees which window Sylo works in, and the chord that stops it.
        let _overlay = overlay::show(system::visible_frame(window.hwnd).unwrap_or(seen_window));
        let now = Self::clock();
        let mut poster = Poster { started, acted: false };
        match wanted {
            Input::Click { spot, double, right } => {
                let (element, point) = match spot {
                    Spot::Ref(reference) => {
                        let element = self.referred(app, reference, now)?;
                        let point = element.bounds().map(Rect::middle);
                        (Some(element), point)
                    }
                    Spot::Point { x, y } => {
                        let seen = self.look_frame(app, now)?;
                        if moved(pixels_of(seen).ok_or_else(obscured)?, seen_window) {
                            return Err(obscured());
                        }
                        let at = input::on_screen(seen, *x, *y).ok_or_else(obscured)?;
                        let at = pixels_of(Frame { x: at.0, y: at.1, width: 0.0, height: 0.0 }).ok_or_else(obscured)?;
                        (None, Some((at.x, at.y)))
                    }
                };
                // A plain click on an element is a press through UI Automation, which moves no pointer and takes no focus.
                if let Some(element) = element.as_ref().filter(|_| !*double && !*right) {
                    poster.step(window.pid)?;
                    match element.press() {
                        Some(uia::Pressed::Errored) => {
                            poster.acted = true;
                            return Err(poster.not(Code::Failed));
                        }
                        Some(_) => return Ok(Acted { label: Some(element.node().label()) }),
                        None => {}
                    }
                }
                let point = point.ok_or_else(obscured)?;
                poster.may_reach(seen_window, point, window.pid)?;
                let label = element.or_else(|| uia::Element::at(point, window.pid)).map(|element| element.node().label());
                let before = send::pointer();
                let mut result = Ok(());
                for _ in 0..if *double { 2 } else { 1 } {
                    poster.step(window.pid)?;
                    result = poster.posted(send::click(point.0, point.1, *right));
                    if result.is_err() {
                        break;
                    }
                }
                if let Some(before) = before {
                    send::restore_pointer(before);
                }
                result.map(|()| Acted { label })
            }
            Input::Type { text, into } => {
                poster.step(window.pid)?;
                if !poster.in_front(&window) {
                    return Err(poster.not(Code::Obscured));
                }
                let field = match into {
                    Some(reference) => {
                        let field = self.referred(app, reference, now)?;
                        if !field.focus() {
                            return Err(poster.not(Code::Failed));
                        }
                        poster.acted = true;
                        field
                    }
                    None => uia::Element::focused(window.pid).ok_or_else(obscured)?,
                };
                // Read again at the moment of typing: a field that became a password field since the verdict is never typed into.
                if field.is_password() {
                    return Err(poster.not(Code::SecureField));
                }
                // As the Mac puts text in through accessibility: the field's own value is set, where that is what typing would leave, and read
                // back. Nothing is posted that way, so no focus that moves can take any of the text.
                poster.step(window.pid)?;
                match field.type_value(text) {
                    uia::Typed::Set => return Ok(Acted::default()),
                    uia::Typed::Changed => {
                        poster.acted = true;
                        return Err(poster.not(Code::Failed));
                    }
                    uia::Typed::Not => {}
                }
                // Otherwise key by key, into the element that has the focus now: the field, or what it holds (a combo box's text).
                let typing = uia::Element::focused(window.pid).filter(|focused| focused.within(&field)).ok_or_else(|| poster.not(Code::Obscured))?;
                for chunk in input::chunks(text) {
                    poster.step(window.pid)?;
                    // Typing goes to the window in front: stop if the person, or something, moved to another.
                    if foreground_pid() != Some(window.pid) {
                        return Err(poster.not(Code::Obscured));
                    }
                    poster.focus_holds(&typing, window.pid)?;
                    poster.posted(send::type_units(&chunk))?;
                }
                Ok(Acted::default())
            }
            Input::Key { chord, times } => {
                let key = model::virtual_key(chord.key).ok_or_else(failed)?;
                let m = chord.modifiers;
                let held = model::held_keys(
                    m.contains(super::keys::Modifiers::CTRL),
                    m.contains(super::keys::Modifiers::OPT),
                    m.contains(super::keys::Modifiers::SHIFT),
                    m.contains(super::keys::Modifiers::CMD),
                );
                if model::refused_chord(&held, key) {
                    return Err(NotActed::before_anything(Code::NotAllowed));
                }
                poster.step(window.pid)?;
                if !poster.in_front(&window) {
                    return Err(poster.not(Code::Obscured));
                }
                for _ in 0..*times {
                    poster.step(window.pid)?;
                    if foreground_pid() != Some(window.pid) {
                        return Err(poster.not(Code::Obscured));
                    }
                    poster.posted(send::press(key, &held))?;
                }
                Ok(Acted::default())
            }
            Input::Scroll { direction, amount, at } => {
                let (point, label) = match at {
                    Some(reference) => {
                        let element = self.referred(app, reference, now)?;
                        (element.bounds().map(Rect::middle).ok_or_else(obscured)?, Some(element.node().label()))
                    }
                    None => (seen_window.middle(), None),
                };
                poster.may_reach(seen_window, point, window.pid)?;
                poster.step(window.pid)?;
                let (vertical, horizontal) = input::wheels(*direction, *amount);
                let before = send::pointer();
                let sent = send::scroll(point.0, point.1, vertical, horizontal);
                if let Some(before) = before {
                    send::restore_pointer(before);
                }
                poster.posted(sent)?;
                Ok(Acted { label })
            }
            Input::Menu { titles } => {
                let shown: Vec<&str> = titles.iter().map(String::as_str).collect();
                if input::reaches_system_menu(false, &shown) {
                    return Err(NotActed::before_anything(Code::NotAllowed));
                }
                poster.step(window.pid)?;
                if !poster.in_front(&window) {
                    return Err(poster.not(Code::Obscured));
                }
                let item = walk_menu(&root, window.pid, titles, || {
                    poster.step(window.pid)?;
                    poster.acted = true;
                    Ok(())
                })?;
                if !item.enabled() {
                    return Err(poster.not(Code::NotAllowed));
                }
                poster.step(window.pid)?;
                match item.press() {
                    Some(uia::Pressed::Errored) => {
                        poster.acted = true;
                        Err(poster.not(Code::Failed))
                    }
                    Some(_) => Ok(Acted::default()),
                    None => Err(poster.not(Code::Failed)),
                }
            }
            Input::OpenApp { .. } | Input::OpenUrl { .. } => Err(failed()),
        }
    }
}

fn foreground_pid() -> Option<u32> {
    system::foreground().map(|(_, pid)| pid)
}

// A post the system refused fails the call, and leaves it started once any event went in, before the post or in it: the app may have acted.
fn after_post(acted: bool, sent: Result<(), send::Refused>) -> Result<(), NotActed> {
    sent.map_err(|refused| NotActed { code: Code::Failed, detail: None, started: acted || refused.went })
}

/// The commit point before each event, each press and each value set, and what the op has done so far.
struct Poster<'a> {
    started: &'a Started<'a>,
    acted: bool,
}

impl Poster<'_> {
    const fn not(&self, code: Code) -> NotActed {
        NotActed { code, detail: None, started: self.acted }
    }

    fn step(&mut self, _pid: u32) -> Result<(), NotActed> {
        commit_point(self.started).map_err(|code| self.not(code))
    }

    // A post that went whole has acted; one the system refused has too once any of its events went in.
    fn posted(&mut self, sent: Result<(), send::Refused>) -> Result<(), NotActed> {
        after_post(self.acted, sent)?;
        self.acted = true;
        Ok(())
    }

    // Typing and keys go to the window in front: brings the target there, and says whether it is.
    fn in_front(&self, window: &system::TopWindow) -> bool {
        foreground_pid() == Some(window.pid) || system::activate(window.hwnd) && foreground_pid() == Some(window.pid)
    }

    // A point is clicked or scrolled only inside the target window, only where that window is the one at that point, and only where no window
    // there, the deepest included, is Sylo's, a protected program's or one this host must not reach (`model::reach_at`), as the Mac checks.
    fn may_reach(&self, window: Rect, point: (i32, i32), pid: u32) -> Result<(), NotActed> {
        match model::reach_at(window.contains(point), pid, system::owners_at(point.0, point.1), &system::barred) {
            Ok(()) => Ok(()),
            Err(model::Unreached::Covered) => Err(self.not(Code::Obscured)),
            Err(model::Unreached::Protected) => Err(self.not(Code::ProtectedApp)),
        }
    }

    // Before each chunk of typing: the focus is still in the element typing began in, and neither is a password field now.
    fn focus_holds(&self, typing: &uia::Element, pid: u32) -> Result<(), NotActed> {
        let focus = uia::Element::focused(pid).map(|now| model::Focus { same: now.same_as(typing), password: now.is_password() || typing.is_password() });
        match model::focus_moved(focus) {
            None => Ok(()),
            Some(model::Moved::Secure) => Err(self.not(Code::SecureField)),
            Some(model::Moved::Away) => Err(self.not(Code::Obscured)),
        }
    }
}

/// How a picture of a look's window ended without lines: in a word of the log's (`word`), and as the look answers it (`unread`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Ended {
    /// The window is gone, or isn't where the look saw it, before the pixels were asked for or once they came.
    Moved,
    /// Its process is one input may not reach (`system::barred`).
    Barred,
    /// The screen was locked or showed a secure desktop, before the pixels were asked for or once they came.
    Locked,
    Minimized,
    /// The window asks the system to keep it out of captures.
    KeptOut,
    /// The window's drawing came all black: it drew nothing for the picture, or drew it black. A drawing the system failed is `Failed`.
    Blank,
    /// This PC has no language Windows reads text in.
    NoLanguage,
    /// The window is larger than a picture may be, or the picture than recognition takes.
    TooLarge,
    /// The picture or the recognition ran past its limit.
    TimedOut,
    /// A picture or a recognition is still being made, or one let go still runs.
    Busy,
    Stopped(Stop),
    /// The system failed a step.
    Failed,
}

impl Ended {
    const fn word(self) -> &'static str {
        match self {
            Self::Moved => "moved",
            Self::Barred => "barred",
            Self::Locked => "locked",
            Self::Minimized => "minimized",
            Self::KeptOut => "kept_out",
            Self::Blank => "blank",
            Self::NoLanguage => "no_language",
            Self::TooLarge => "too_large",
            Self::TimedOut => "timed_out",
            Self::Busy => "busy",
            Self::Stopped(_) => "stopped",
            Self::Failed => "failed",
        }
    }

    /// How a picture that gave `got` ended, in a word of the log's: `read` where it gave what it was taken for.
    fn of<T>(got: &Result<T, Self>) -> &'static str {
        got.as_ref().map_or_else(|ended| ended.word(), |_| "read")
    }

    // A minimized window, one kept out of pictures or that drew nothing, and a PC with no language stand until something on the PC changes: the
    // look keeps its elements and says which. A stop is the stop, and anything else is `failed`, as a Mac's look answers.
    const fn unread(self) -> Unread {
        match self {
            Self::Minimized => Unread::NoPicture(Unpictured::Minimized),
            Self::KeptOut | Self::Blank => Unread::NoPicture(Unpictured::KeptOut),
            Self::NoLanguage => Unread::NoPicture(Unpictured::NoLanguage),
            Self::Stopped(stop) => Unread::Stopped(stop),
            Self::Moved | Self::Barred | Self::Locked | Self::TooLarge | Self::TimedOut | Self::Busy | Self::Failed => Unread::Failed,
        }
    }
}

// A window gone by the time it is pictured has moved from where its look saw it.
impl From<capture::Failed> for Ended {
    fn from(failed: capture::Failed) -> Self {
        match failed {
            capture::Failed::NoWindow => Self::Moved,
            capture::Failed::Locked => Self::Locked,
            capture::Failed::Minimized => Self::Minimized,
            capture::Failed::KeptOut => Self::KeptOut,
            capture::Failed::Blank => Self::Blank,
            capture::Failed::TooLarge => Self::TooLarge,
            capture::Failed::TimedOut => Self::TimedOut,
            capture::Failed::Busy => Self::Busy,
            capture::Failed::Stopped(stop) => Self::Stopped(stop),
            capture::Failed::Surface | capture::Failed::Encode | capture::Failed::Covered => Self::Failed,
        }
    }
}

impl From<ocr::Failed> for Ended {
    fn from(failed: ocr::Failed) -> Self {
        match failed {
            ocr::Failed::Stopped(stop) => Self::Stopped(stop),
            ocr::Failed::TooLarge => Self::TooLarge,
            ocr::Failed::TimedOut => Self::TimedOut,
            ocr::Failed::Busy => Self::Busy,
            ocr::Failed::System => Self::Failed,
        }
    }
}

/// What a picture of a look's window gave: its lines, or how it ended without them, and the size of the window's drawing where one came.
struct Pictured {
    lines: Result<Vec<Recognized>, Ended>,
    width: u32,
    height: u32,
}

impl Pictured {
    fn none(ended: Ended) -> Self {
        Self { lines: Err(ended), width: 0, height: 0 }
    }

    /// How it ended, in a word of the log's.
    fn ended(&self) -> &'static str {
        Ended::of(&self.lines)
    }

    /// What `recognize` answers.
    fn answer(self) -> Result<Vec<Recognized>, Unread> {
        self.lines.map_err(Ended::unread)
    }
}

/// The steps of a picture of a look's window as this PC takes them, for the look's text or a click's Ask, apart from their order (`pictured`,
/// `snapshot`), so the order and every answer are tested with fakes.
trait Picturing {
    type Window;
    /// The frame of the latest look of `app`, while its numbers hold (`Windows::look_frame`).
    fn look(&self, app: &str) -> Option<Frame>;
    /// Where the element `reference` of the latest look of `app` is on the screen now (`Windows::referred`); none for a stale ref.
    fn element(&self, app: &str, reference: &str) -> Option<Rect>;
    /// The window a look of `app` reads now (`Windows::window_for`).
    fn window(&self, app: &str) -> Option<Self::Window>;
    /// Where it is on the screen now, measured as a look measures it: UI Automation's bounds of the window.
    fn place(&self, window: &Self::Window) -> Option<Rect>;
    /// Whether the screen is locked or shows a secure desktop (`system::locked`).
    fn locked(&self) -> bool;
    /// Whether its process is one input may not reach (`system::barred`): Sylo's own, a protected program, one unreadable or elevated.
    fn barred(&self, window: &Self::Window) -> bool;
    fn minimized(&self, window: &Self::Window) -> bool;
    /// Its own drawing, one at a time and within a limit (`capture::bounded`).
    fn capture(&self, window: &Self::Window) -> Result<Shot, capture::Failed>;
    /// The dots an inch it draws itself at: 96 for a window not aware of the display's scale, the display's own for one that is.
    fn dpi(&self, window: &Self::Window) -> u32;
    /// The longest side of a picture recognition takes (`ocr::longest_side`).
    fn longest_side(&self) -> Option<u32>;
    /// The lines recognition reads in a grey picture (`ocr::read`).
    fn read(&self, grey: &[u8], width: u32, height: u32) -> Result<ocr::Read, ocr::Failed>;
}

/// A picture of a look's window on this PC, for one call: the looks are the hands' own (`windows`), and its waits end early at the call's stop.
struct Picture<'a> {
    windows: &'a Windows,
    stop: &'a dyn Fn() -> Option<Stop>,
}

impl Picturing for Picture<'_> {
    type Window = system::TopWindow;

    fn look(&self, app: &str) -> Option<Frame> {
        self.windows.look_frame(app, Windows::clock()).ok()
    }

    // Read now, as a click on it is aimed (`input`).
    fn element(&self, app: &str, reference: &str) -> Option<Rect> {
        self.windows.referred(app, reference, Windows::clock()).ok()?.bounds()
    }

    fn window(&self, app: &str) -> Option<system::TopWindow> {
        Windows::window_for(app)
    }

    // As a click measures its look's window again (`moved`): the look's frame is UI Automation's bounds, which need not be `GetWindowRect`'s.
    fn place(&self, window: &system::TopWindow) -> Option<Rect> {
        uia::window(window.hwnd)?.bounds()
    }

    fn locked(&self) -> bool {
        system::locked()
    }

    fn barred(&self, window: &system::TopWindow) -> bool {
        system::barred(window.pid)
    }

    // Read as the windows were listed, a moment ago; the capture reads it again right before the pixels.
    fn minimized(&self, window: &system::TopWindow) -> bool {
        window.minimized
    }

    fn capture(&self, window: &system::TopWindow) -> Result<Shot, capture::Failed> {
        capture::bounded(window.hwnd, capture::PICTURE_TIME, self.stop)
    }

    // A window gone by now gives 0, which scales as 96 does.
    fn dpi(&self, window: &system::TopWindow) -> u32 {
        capture::dpi(window.hwnd)
    }

    fn longest_side(&self) -> Option<u32> {
        ocr::longest_side()
    }

    fn read(&self, grey: &[u8], width: u32, height: u32) -> Result<ocr::Read, ocr::Failed> {
        ocr::read(grey, width, height, self.stop)
    }
}

// A picture of the window a look of `app` at `look` read, and the lines read in it; `secrets` are where the look's password fields are on
// the screen. The size is the window's drawing's, where one came.
fn pictured<P: Picturing>(steps: &P, app: &str, look: Frame, secrets: &[Rect]) -> Pictured {
    match taken(steps, app, look) {
        Ok((_, shot)) => {
            let (width, height) = (shot.width, shot.height);
            Pictured { lines: read_from(steps, shot, look, secrets), width, height }
        }
        Err(ended) => Pictured::none(ended),
    }
}

// The window's own drawing, and the window, each step asked only once the one before let it go on: the window, where its look saw it; the
// lock, its process and whether it is minimized, all before any pixel is asked for; then the pixels, and once they came the lock and the
// window's place read again, so a screen locked or a window moved while it drew gives nothing, as the look's places would be off in it.
fn taken<P: Picturing>(steps: &P, app: &str, look: Frame) -> Result<(P::Window, Shot), Ended> {
    let window = steps.window(app).ok_or(Ended::Moved)?;
    let seen = pixels_of(look).ok_or(Ended::Moved)?;
    let in_place = || steps.place(&window).is_some_and(|now| !moved(seen, now));
    if !in_place() {
        return Err(Ended::Moved);
    }
    if steps.locked() {
        return Err(Ended::Locked);
    }
    if steps.barred(&window) {
        return Err(Ended::Barred);
    }
    if steps.minimized(&window) {
        return Err(Ended::Minimized);
    }
    let shot = steps.capture(&window)?;
    if steps.locked() {
        return Err(Ended::Locked);
    }
    if !in_place() {
        return Err(Ended::Moved);
    }
    Ok((window, shot))
}

// The drawing as one grey picture no longer than recognition takes, with the window's own pixels dropped before the engine starts; each of
// the look's password fields, grown by `PAINT_MARGIN`, painted over in that picture's pixels before its text is read; then each line placed in
// the look's window points.
fn read_from<P: Picturing>(steps: &P, shot: Shot, look: Frame, secrets: &[Rect]) -> Result<Vec<Recognized>, Ended> {
    let side = steps.longest_side().ok_or(Ended::Failed)?;
    let Shot { bgra, width, height, covers } = shot;
    let size = model::fit(width, height, side);
    let mut grey = model::grey(&bgra, (width, height), size);
    drop(bgra);
    // Grown on the screen, then scaled into the picture and clipped to it with the field (`in_picture`), so the margin is whole at any size.
    let fields: Vec<Rect> = secrets.iter().filter_map(|secret| model::in_picture(secret.grown(PAINT_MARGIN), covers, size)).collect();
    model::paint_over(&mut grey, size, &fields);
    match steps.read(&grey, size.0, size.1)? {
        ocr::Read::NoLanguage => Err(Ended::NoLanguage),
        ocr::Read::Lines(lines) => Ok(outline::placed(lines.into_iter().map(|line| in_window(line, covers, size, look)).collect())),
    }
}

// A line's place, from the grey picture's pixels to the screen's through the rectangle the picture covers, then from the corner of the look's
// frame, never the picture's: a click at its middle lands on it by the sum a click makes (`input::on_screen`).
fn in_window(line: ocr::Line, covers: Rect, size: (u32, u32), look: Frame) -> Boxed {
    let on_screen = model::on_screen(line.place, covers, size);
    Boxed {
        text: line.text,
        x: f64::from(on_screen.x) - look.x,
        y: f64::from(on_screen.y) - look.y,
        width: f64::from(on_screen.width),
        height: f64::from(on_screen.height),
    }
}

/// What a picture for a click's Ask gave: the part of the window around where the click lands, or how it ended without one, and the size of
/// the window's drawing where one came.
struct Snapshot {
    part: Result<ask::Cropped, Ended>,
    width: u32,
    height: u32,
}

impl Snapshot {
    fn none(ended: Ended) -> Self {
        Self { part: Err(ended), width: 0, height: 0 }
    }

    /// How it ended, in a word of the log's.
    fn ended(&self) -> &'static str {
        Ended::of(&self.part)
    }
}

// The Ask, shown by `show` with the part of the window around where its click lands when its spec carries a crop and a picture came, and
// without one however the picture ended: no picture is never a refusal. An Ask with no crop takes no picture at all.
fn asked<P: Picturing, T>(steps: &P, spec: &AskSpec, show: impl FnOnce(Option<ask::Cropped>) -> Option<T>) -> Option<T> {
    let Some(crop) = spec.crop() else { return show(None) };
    let began = Instant::now();
    let snapshot = snapshot(steps, crop);
    logged(Purpose::Ask, snapshot.ended(), (snapshot.width, snapshot.height), 0, began.elapsed());
    show(snapshot.part.ok())
}

// A picture of the window a click's look read, taken as a look's is (`taken`), and the part of it around where the click lands; the rest of its
// pixels go before the Ask shows. Its password fields stay as the window drew them: the part is shown to the person alone, and never read.
fn snapshot<P: Picturing>(steps: &P, crop: &Crop) -> Snapshot {
    let Some((look, at)) = aimed(steps, crop) else { return Snapshot::none(Ended::Failed) };
    match taken(steps, &crop.app, look) {
        Ok((window, shot)) => Snapshot { part: part_around(&shot, at, steps.dpi(&window)).ok_or(Ended::Failed), width: shot.width, height: shot.height },
        Err(ended) => Snapshot::none(ended),
    }
}

// Where a click lands on the screen, as the click itself aims (`input`), with the frame of the look it is measured in: the middle of the
// element a ref names, or the look's point. None for a stale ref or no look, which the click would answer too.
fn aimed<P: Picturing>(steps: &P, crop: &Crop) -> Option<(Frame, (i32, i32))> {
    let look = steps.look(&crop.app)?;
    let at = match &crop.aim {
        Aim::Ref(reference) => steps.element(&crop.app, reference)?.middle(),
        Aim::Point(x, y) => {
            let (x, y) = input::on_screen(look, f64::from(*x), f64::from(*y))?;
            let at = pixels_of(Frame { x, y, width: 0.0, height: 0.0 })?;
            (at.x, at.y)
        }
    };
    Some((look, at))
}

// The part of a picture of the window around `at`, where a click lands on the screen: `ask::CROP_SIZE` at the window's own `dpi`, in the
// picture's pixels, kept inside it by `input::crop_around`, with the pixel the click lands on. None for a click outside the picture.
fn part_around(shot: &Shot, at: (i32, i32), dpi: u32) -> Option<ask::Cropped> {
    let click = model::in_picture(Rect { x: at.0, y: at.1, width: 1, height: 1 }, shot.covers, (shot.width, shot.height))?;
    let size = (f64::from(floating::scaled(ask::CROP_SIZE.0, dpi)), f64::from(floating::scaled(ask::CROP_SIZE.1, dpi)));
    let part = input::crop_around((f64::from(shot.width), f64::from(shot.height)), (f64::from(click.x), f64::from(click.y)), size);
    // `crop_around` keeps the part's whole-pixel sides and its corner within the picture, so rounding the corner still leaves it inside.
    ask::Cropped::cut(shot, pixels_of(part)?, (click.x, click.y))
}

/// What a picture of a window is taken for, in a word of the log's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Purpose {
    /// The text of a look with `ocr`.
    Look,
    /// The part of the window a click's Ask shows.
    Ask,
}

impl Purpose {
    const fn word(self) -> &'static str {
        match self {
            Self::Look => "look",
            Self::Ask => "ask",
        }
    }
}

// A picture's one log line: what it was for, how it ended and its numbers, never a word read, a title or a pixel.
fn logged(purpose: Purpose, ended: &'static str, (width, height): (u32, u32), lines: usize, took: Duration) {
    let fields = [
        ("ms", u64::try_from(took.as_millis()).unwrap_or(u64::MAX)),
        ("width", u64::from(width)),
        ("height", u64::from(height)),
        ("lines", u64::try_from(lines).unwrap_or(u64::MAX)),
    ];
    log::event_words("hands.picture", &[("for", purpose.word()), ("ended", ended)], &fields);
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::collections::VecDeque;
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt as _, OsStringExt as _};
    use std::path::{Path, PathBuf};
    use std::time::{Duration, Instant};

    use serde_json::json;
    use sylo_host_core::pc_apps::{self, Level, Listed, Program, Running};

    use super::apps::{self, Refused, Waited};
    use super::ask::Cropped;
    use super::capture::{self, Shot};
    use super::model::{self, Node, Patterns, Rect};
    use super::ocr::{self, Line, Read};
    use super::system::{self, TopWindow};
    use super::{
        Ended, Launching, PAINT_MARGIN, Pictured, Picturing, Purpose, Resolved, Snapshot, Windows, asked, brought, element_of, floor_element, frame_of,
        kept_on_disk, launched, may_post, moved, pictured, pixels_of, program_of, running_apps, running_of, snapshot,
    };
    use crate::hands::commands::{Native, Outline, Prompt, Refusal, Status, Unread};
    use crate::hands::gate::{Aim, AskSpec, Crop, Named};
    use crate::hands::input::NotActed;
    use crate::hands::ops::Code;
    use crate::hands::outline::{self, Frame, Recognized, Unpictured};
    use crate::hands::queue::Stop;

    const CALCULATOR: &str = "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App";
    const TERMINAL: &str = "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App";
    const NOTEPAD: &str = "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App";
    const PAINT: &str = "Microsoft.Paint_8wekyb3d8bbwe!App";

    fn node(role: &str, name: &str) -> Node {
        Node {
            role: String::from(role),
            name: String::from(name),
            value: Some(String::from("v")),
            automation_id: String::from("id1"),
            bounds: None,
            enabled: true,
            focused: false,
            password: false,
            patterns: Patterns::INVOKE,
        }
    }

    #[test]
    fn an_element_says_its_role_name_and_value_but_a_password_field_says_only_what_it_is() {
        let button = element_of(&node("Button", "Send"));
        assert_eq!(button.role, "button");
        let texts = button.texts.expect("texts");
        assert_eq!((texts.title.as_str(), texts.description.as_str(), texts.value.as_deref()), ("Send", "id1", Some("v")));
        let secret = element_of(&Node::secret("Edit", None));
        assert_eq!(secret.role, "password field");
        assert!(secret.texts.is_none());
    }

    #[test]
    fn the_floors_read_a_button_and_its_label_and_nothing_of_a_password_field() {
        let floor = floor_element(&node("Button", "Pay now"));
        assert!(floor.button);
        assert_eq!(floor.label, "Pay now id1");
        let secret = floor_element(&Node::secret("Edit", None));
        assert!(!secret.button && secret.label.is_empty());
    }

    #[test]
    fn a_window_that_moved_is_not_where_its_look_saw_it() {
        let seen = Rect { x: 100, y: 50, width: 800, height: 600 };
        assert!(!moved(seen, seen));
        assert!(!moved(seen, Rect { x: 101, y: 49, ..seen }));
        assert!(moved(seen, Rect { x: 110, ..seen }));
        assert!(moved(seen, Rect { height: 500, ..seen }));
    }

    #[test]
    fn frames_and_pixels_convert_both_ways() {
        let rect = Rect { x: -1920, y: 10, width: 800, height: 600 };
        let frame = frame_of(rect);
        assert_eq!(frame, Frame { x: -1920.0, y: 10.0, width: 800.0, height: 600.0 });
        assert_eq!(pixels_of(frame), Some(rect));
        assert_eq!(pixels_of(Frame { x: f64::NAN, ..frame }), None);
        assert_eq!(pixels_of(Frame { width: 1.0e12, ..frame }), None);
    }

    #[test]
    fn nothing_is_asked_of_the_person_for_the_system() {
        let windows = Windows::new();
        let permissions = windows.permissions();
        assert_eq!((permissions.accessibility, permissions.screen_recording), (Status::Granted, Status::Granted));
        assert!(!windows.can_ask(&Prompt::Accessibility) && !windows.request(&Prompt::ScreenRecording));
    }

    // The hands are off exactly while this process's own standing refuses them: run as administrator, the reason is `host_elevated`.
    #[test]
    fn the_hands_are_off_while_sylo_itself_runs_elevated() {
        let windows = Windows::new();
        assert_eq!(windows.no_hands(), super::system::host_refusal());
        assert_eq!(windows.no_hands(), windows.no_hands(), "read once");
        assert!(windows.no_hands().is_none_or(|why| why == super::model::HOST_ELEVATED));
    }

    // A commit point stops for the person first, then the lock, and only then asks the single entry, each read only once the one before passed.
    #[test]
    fn a_commit_point_stops_for_the_person_then_the_lock_then_the_single_entry() {
        let never_locked = || -> bool { panic!("the lock is read only once the person isn't active") };
        let never_asked = || -> Result<(), Code> { panic!("the single entry is asked last") };
        assert_eq!(may_post(true, never_locked, never_asked), Err(Code::PersonActive));
        assert_eq!(may_post(false, || true, never_asked), Err(Code::Locked));
        assert_eq!(may_post(false, || false, || Err(Code::Paused)), Err(Code::Paused));
        assert_eq!(may_post(false, || false, || Ok(())), Ok(()));
    }

    // Bringing an app's window to the front takes the front and may tap a key, so it waits for a window input may reach and for a commit point.
    // It starts nothing, so each refusal says nothing started, and one of a window input may not reach keeps why.
    #[test]
    fn a_window_is_brought_to_the_front_only_where_input_may_reach_and_past_a_commit_point() {
        let never_committed = || -> Result<(), Code> { panic!("no commit point for a window input may not reach") };
        let never_activated = || -> bool { panic!("nothing is brought to the front") };
        let elevated = NotActed { code: Code::ProtectedApp, detail: Some("elevated"), started: false };
        assert_eq!(brought(Err(elevated), never_committed, never_activated), Err(elevated));
        let refused = |code| Err(NotActed::before_anything(code));
        assert_eq!(brought(Ok(()), || Err(Code::PersonActive), never_activated), refused(Code::PersonActive), "the person typing keeps their window");
        assert_eq!(brought(Ok(()), || Err(Code::Locked), never_activated), refused(Code::Locked));
        assert_eq!(brought(Ok(()), || Ok(()), || false), refused(Code::Failed));
        assert_eq!(brought(Ok(()), || Ok(()), || true), Ok(()));
        // And `open` and `app_launch` both bring through it, past the launch's commit, as each event of the other ops passes its commit point.
        let code = include_str!("mod.rs").split("#[cfg(test)]").next().expect("the module's code");
        let launched = code.split("fn launched<").nth(1).and_then(|rest| rest.split("\n}\n").next()).expect("launched");
        assert!(launched.contains("let bring = |window: &L::Window| brought(steps.reach(window), commit, || steps.activate(window));"), "{launched}");
        let steps = code.split("impl Launching for Launch<'_, '_> {").nth(1).and_then(|rest| rest.split("\n}\n").next()).expect("the launch's steps");
        let method = |name: &str| steps.split(name).nth(1).and_then(|rest| rest.split("\n    }").next()).unwrap_or_else(|| panic!("{name}"));
        assert!(method("fn reach(").ends_with("Windows::reachable(window)") && method("fn activate(").ends_with("system::activate(window.hwnd)"));
        let step = code.split("fn step(").nth(1).and_then(|rest| rest.split("\n    }\n").next()).expect("step");
        assert!(step.contains("commit_point(self.started)"));
        assert_eq!(code.matches("system::activate(").count(), 2, "a launch's, and the one the hands' own ops reach only past a commit point");
    }

    /// What a step of a fake launch answers, each answer once and in turn: a step asked once more than it has answers panics, so a launch that
    /// asks anything after the step that decides fails the test.
    struct Answers<T>(RefCell<VecDeque<T>>);

    impl<T> Default for Answers<T> {
        fn default() -> Self {
            Self(RefCell::new(VecDeque::new()))
        }
    }

    fn answers<T>(each: impl IntoIterator<Item = T>) -> Answers<T> {
        Answers(RefCell::new(each.into_iter().collect()))
    }

    /// A launch's steps as a test sets each one, and each step asked, in order.
    #[derive(Default)]
    struct Steps {
        found: Answers<Option<Resolved>>,
        shown: Answers<Option<u32>>,
        level: Answers<Level>,
        commit_point: Answers<Result<(), Code>>,
        may_commit: Answers<Result<(), Code>>,
        start: Answers<Result<u32, Refused>>,
        wait: Answers<Waited>,
        window_of: Answers<Option<u32>>,
        reach: Answers<Result<(), NotActed>>,
        activate: Answers<bool>,
        asked: RefCell<Vec<String>>,
    }

    impl Steps {
        /// A launch of `found` that shows no window, whose manifest asks for nothing more, past the commit point and the call's own commit.
        fn ready(found: Resolved) -> Self {
            Self {
                found: answers([Some(found)]),
                shown: answers([None]),
                level: answers([Level::Invoker]),
                commit_point: answers([Ok(())]),
                may_commit: answers([Ok(())]),
                ..Self::default()
            }
        }

        /// A launch of `found` whose window `window` shows already, which input may reach, past both commits, and brought.
        fn showing(found: Resolved, window: u32) -> Self {
            Self {
                found: answers([Some(found)]),
                shown: answers([Some(window)]),
                reach: answers([Ok(())]),
                commit_point: answers([Ok(())]),
                may_commit: answers([Ok(())]),
                activate: answers([true]),
                ..Self::default()
            }
        }

        /// A launch of `found` started as process 5, whose window 9 the wait saw: past both commits twice, before the start and before the bring.
        fn started(found: Resolved) -> Self {
            Self {
                commit_point: answers([Ok(()), Ok(())]),
                may_commit: answers([Ok(()), Ok(())]),
                start: answers([Ok(5)]),
                wait: answers([Waited::Window]),
                window_of: answers([Some(9)]),
                reach: answers([Ok(())]),
                activate: answers([true]),
                ..Self::ready(found)
            }
        }

        fn ask<T>(&self, step: String, answers: &Answers<T>) -> T {
            self.asked.borrow_mut().push(step.clone());
            answers.0.borrow_mut().pop_front().unwrap_or_else(|| panic!("{step} is asked after the step that decides"))
        }

        fn asked(&self) -> Vec<String> {
            self.asked.borrow().clone()
        }
    }

    impl Launching for Steps {
        type Window = u32;
        type Process = u32;

        fn found(&self, named: &str) -> Option<Resolved> {
            self.ask(format!("found {named}"), &self.found)
        }

        fn shown(&self, _: &Resolved) -> Option<u32> {
            self.ask(String::from("shown"), &self.shown)
        }

        fn level(&self, _: &Resolved) -> Level {
            self.ask(String::from("level"), &self.level)
        }

        fn commit_point(&self) -> Result<(), Code> {
            self.ask(String::from("commit point"), &self.commit_point)
        }

        fn may_commit(&self) -> Result<(), Code> {
            self.ask(String::from("may commit"), &self.may_commit)
        }

        fn start(&self, found: &Resolved) -> Result<u32, Refused> {
            self.ask(format!("start {}", found.policy), &self.start)
        }

        fn wait(&self, _: &Resolved, process: &u32) -> Waited {
            self.ask(format!("wait {process}"), &self.wait)
        }

        fn window_of(&self, _: &Resolved, process: &u32) -> Option<u32> {
            self.ask(format!("window of {process}"), &self.window_of)
        }

        fn reach(&self, window: &u32) -> Result<(), NotActed> {
            self.ask(format!("reach {window}"), &self.reach)
        }

        fn activate(&self, window: &u32) -> bool {
            self.ask(format!("activate {window}"), &self.activate)
        }
    }

    /// A program a name found, listed, known to the policy as `policy`.
    fn found(policy: &str) -> Resolved {
        let path = String::from("/C:/Program Files/App/app.exe");
        Resolved {
            program: Program::Exe(path.clone()),
            policy: String::from(policy),
            shown: String::from("App"),
            exe: Some(String::from("app")),
            manifest: Some(path),
            listed: true,
        }
    }

    fn refused(code: Code) -> Result<(), NotActed> {
        Err(NotActed::before_anything(code))
    }

    fn failed_after(code: Code) -> Result<(), NotActed> {
        Err(NotActed { code, detail: None, started: true })
    }

    // Whether each start and each bring in `asked` came only after the commit point and then the call's own commit, both asked anew for it.
    fn committed_before_each_act(asked: &[String]) -> bool {
        let (mut point, mut committed) = (false, false);
        for step in asked {
            if step == "commit point" {
                (point, committed) = (true, false);
            } else if step == "may commit" {
                committed = point;
            } else if step.starts_with("start ") || step.starts_with("activate ") {
                if !committed {
                    return false;
                }
                (point, committed) = (false, false);
            }
        }
        true
    }

    // A launch goes on only for the app the policy decided on, found again by the name the call gave, never by the policy id; one found as
    // another app, or not at all (installed or removed in between), is refused `failed`, and nothing more is asked.
    #[test]
    fn a_launch_goes_on_only_for_the_app_the_policy_decided_on_found_by_the_calls_own_name() {
        let steps = Steps { found: answers([Some(found("notepad"))]), ..Steps::default() };
        assert_eq!(launched(&steps, "com.apple.Terminal", "Notepad"), refused(Code::Failed));
        assert_eq!(steps.asked(), ["found Notepad"], "the name the call gave");
        let steps = Steps { found: answers([None]), ..Steps::default() };
        assert_eq!(launched(&steps, "notepad", "notepad"), refused(Code::Failed));
        let steps = Steps::showing(found("com.apple.Terminal"), 3);
        assert_eq!(launched(&steps, "com.apple.Terminal", "cmd"), Ok(()));
        let asked = ["found cmd", "shown", "reach 3", "commit point", "may commit", "activate 3"];
        assert_eq!(steps.asked(), asked, "a role's twin is found by the name the call gave");
    }

    // An app whose window shows already is brought to the front and never started, past the commit point and then the call's own commit. Each
    // refusal before the call commits is refused with the code that kept it back, and with its detail for a window run as administrator, and
    // asks nothing after; no refusal comes after the call's own commit but the system's own, which brought nothing. An app found only as it
    // runs, whose window is gone by now, is never started by its path.
    #[test]
    fn an_app_whose_window_shows_is_brought_and_never_started() {
        let steps = Steps::showing(found("notepad"), 7);
        assert_eq!(launched(&steps, "notepad", "notepad"), Ok(()));
        assert_eq!(steps.asked(), ["found notepad", "shown", "reach 7", "commit point", "may commit", "activate 7"]);
        let elevated = NotActed { code: Code::ProtectedApp, detail: Some("elevated"), started: false };
        let steps = Steps { reach: answers([Err(elevated)]), commit_point: answers([]), may_commit: answers([]), ..Steps::showing(found("notepad"), 7) };
        assert_eq!(launched(&steps, "notepad", "notepad"), Err(elevated));
        assert_eq!(steps.asked(), ["found notepad", "shown", "reach 7"], "no commit for a window input may not reach");
        for code in [Code::PersonActive, Code::Locked, Code::Cancelled] {
            let steps = Steps { commit_point: answers([Err(code)]), may_commit: answers([]), ..Steps::showing(found("notepad"), 7) };
            assert_eq!(launched(&steps, "notepad", "notepad"), refused(code));
            assert_eq!(steps.asked(), ["found notepad", "shown", "reach 7", "commit point"], "{code:?}: the call never committed");
        }
        for stop in [Code::Cancelled, Code::Paused, Code::Budget] {
            let steps = Steps { may_commit: answers([Err(stop)]), activate: answers([]), ..Steps::showing(found("notepad"), 7) };
            assert_eq!(launched(&steps, "notepad", "notepad"), refused(stop));
            assert_eq!(steps.asked(), ["found notepad", "shown", "reach 7", "commit point", "may commit"], "{stop:?}");
        }
        let steps = Steps { activate: answers([false]), ..Steps::showing(found("notepad"), 7) };
        assert_eq!(launched(&steps, "notepad", "notepad"), refused(Code::Failed));
        let only_running = Resolved { listed: false, ..found("notepad") };
        let steps = Steps { found: answers([Some(only_running)]), shown: answers([None]), ..Steps::default() };
        assert_eq!(launched(&steps, "notepad", "notepad"), refused(Code::Failed));
        assert_eq!(steps.asked(), ["found notepad", "shown"]);
    }

    // No launch is answered done, nor starts or brings anything, but after the commit point and then the call's own commit, asked anew before
    // each start and each bring: the queue counts a call done only once it committed, and answers a refusal refused only before.
    #[test]
    fn no_launch_is_done_without_the_calls_own_commit_after_the_commit_point() {
        let done =
            Steps { wait: answers([Waited::Done]), window_of: answers([]), reach: answers([]), activate: answers([]), ..Steps::started(found("notepad")) };
        for steps in [Steps::showing(found("notepad"), 7), Steps::started(found("notepad")), done] {
            assert_eq!(launched(&steps, "notepad", "notepad"), Ok(()));
            let asked = steps.asked();
            assert!(asked.iter().any(|step| step == "may commit") && committed_before_each_act(&asked), "{asked:?}");
        }
        let start_first = ["commit point", "may commit", "start notepad", "activate 9"].map(String::from);
        assert!(!committed_before_each_act(&start_first), "the bring after a start commits anew");
        assert!(!committed_before_each_act(&["may commit", "commit point", "start notepad"].map(String::from)), "the commit point comes first");
        assert!(!committed_before_each_act(&["commit point", "activate 7"].map(String::from)), "the call's own commit before a bring");
    }

    // A program whose manifest asks for more than the person's standing is refused `protected_app` `elevated` before any commit; one whose
    // manifest says nothing that can be read is no reason to refuse.
    #[test]
    fn a_program_whose_manifest_asks_for_more_than_the_persons_standing_is_refused_before_any_commit_point() {
        let steps = Steps { level: answers([Level::Elevated]), commit_point: answers([]), may_commit: answers([]), ..Steps::ready(found("notepad")) };
        assert_eq!(launched(&steps, "notepad", "notepad"), Err(NotActed { code: Code::ProtectedApp, detail: Some("elevated"), started: false }));
        assert_eq!(steps.asked(), ["found notepad", "shown", "level"]);
        let unread = Refused { code: Code::Failed, detail: None };
        let steps = Steps { level: answers([Level::Unknown]), start: answers([Err(unread)]), ..Steps::ready(found("notepad")) };
        assert_eq!(launched(&steps, "notepad", "notepad"), refused(Code::Failed));
        assert_eq!(steps.asked().last().map(String::as_str), Some("start notepad"), "an unread manifest goes on to the start");
    }

    // Nothing starts until the commit point and then the call's own commit both let it, each asked once the step before passed: the person at
    // the keyboard or mouse, a locked screen or a stop at the commit point are refused before the call commits, as is a stop at its own commit.
    #[test]
    fn nothing_starts_until_the_commit_point_and_then_the_calls_own_commit_let_it() {
        for code in [Code::PersonActive, Code::Locked, Code::Cancelled] {
            let steps = Steps { commit_point: answers([Err(code)]), may_commit: answers([]), ..Steps::ready(found("notepad")) };
            assert_eq!(launched(&steps, "notepad", "notepad"), refused(code));
            assert_eq!(steps.asked(), ["found notepad", "shown", "level", "commit point"], "{code:?}: the call never committed");
        }
        for stop in [Code::Cancelled, Code::Paused, Code::Budget] {
            let steps = Steps { may_commit: answers([Err(stop)]), ..Steps::ready(found("notepad")) };
            assert_eq!(launched(&steps, "notepad", "notepad"), refused(stop));
            assert_eq!(steps.asked(), ["found notepad", "shown", "level", "commit point", "may commit"], "{stop:?}");
        }
    }

    // A start the system refused started nothing: refused with its code and detail, and nothing waited for.
    #[test]
    fn a_start_the_system_refused_is_refused_with_its_code_and_detail() {
        for refusal in [Refused::ELEVATED, Refused { code: Code::Failed, detail: None }] {
            let steps = Steps { start: answers([Err(refusal)]), ..Steps::ready(found("notepad")) };
            assert_eq!(launched(&steps, "notepad", "notepad"), Err(NotActed { code: refusal.code, detail: refusal.detail, started: false }));
            assert_eq!(steps.asked().last().map(String::as_str), Some("start notepad"));
        }
        assert_eq!(Refused::ELEVATED, Refused { code: Code::ProtectedApp, detail: Some("elevated") });
    }

    // After a start, a window of the app is brought to the front past its own commits, and the app may have started whatever comes next: a bring
    // kept back fails with its code and detail, a window gone by then fails, and so do a process that ended badly and a stop. With no window, a
    // process that runs is done.
    #[test]
    fn after_a_start_its_window_is_brought_and_anything_but_done_fails() {
        let steps = Steps::started(found("notepad"));
        assert_eq!(launched(&steps, "notepad", "notepad"), Ok(()));
        let whole = ["found notepad", "shown", "level", "commit point", "may commit", "start notepad", "wait 5", "window of 5"];
        let bring = ["reach 9", "commit point", "may commit", "activate 9"];
        assert_eq!(steps.asked(), [whole.as_slice(), bring.as_slice()].concat(), "the launch's whole order");
        let elevated = NotActed { code: Code::ProtectedApp, detail: Some("elevated"), started: false };
        let steps = Steps { reach: answers([Err(elevated)]), activate: answers([]), ..Steps::started(found("notepad")) };
        assert_eq!(launched(&steps, "notepad", "notepad"), Err(elevated.after(true)), "why kept, once it started");
        for code in [Code::PersonActive, Code::Locked, Code::Cancelled] {
            let steps = Steps { commit_point: answers([Ok(()), Err(code)]), activate: answers([]), ..Steps::started(found("notepad")) };
            assert_eq!(launched(&steps, "notepad", "notepad"), failed_after(code));
            let steps = Steps { may_commit: answers([Ok(()), Err(code)]), activate: answers([]), ..Steps::started(found("notepad")) };
            assert_eq!(launched(&steps, "notepad", "notepad"), failed_after(code));
        }
        let steps = Steps { activate: answers([false]), ..Steps::started(found("notepad")) };
        assert_eq!(launched(&steps, "notepad", "notepad"), failed_after(Code::Failed));
        let gone = Steps { window_of: answers([None]), reach: answers([]), activate: answers([]), ..Steps::started(found("notepad")) };
        assert_eq!(launched(&gone, "notepad", "notepad"), failed_after(Code::Failed));
        let done = Steps { wait: answers([Waited::Done]), window_of: answers([]), ..Steps::started(found("notepad")) };
        assert_eq!(launched(&done, "notepad", "notepad"), Ok(()));
        assert_eq!(done.asked().last().map(String::as_str), Some("wait 5"), "nothing brought");
        let ended = Steps { wait: answers([Waited::Failed]), ..Steps::started(found("notepad")) };
        assert_eq!(launched(&ended, "notepad", "notepad"), failed_after(Code::Failed));
        for (stop, code) in [(Stop::Cancelled, Code::Cancelled), (Stop::Paused, Code::Paused), (Stop::Budget, Code::Budget)] {
            let stopped = Steps { wait: answers([Waited::Stopped(stop)]), ..Steps::started(found("notepad")) };
            assert_eq!(launched(&stopped, "notepad", "notepad"), failed_after(code));
        }
    }

    // A launch passes the commit point and then the call's own commit before it starts or brings anything, starts only through `apps::start`
    // and brings only through `brought`; it is `app_launch`'s and `open`'s both, by the name the call gave, and nothing on a PC starts an app
    // hidden or by the policy id alone. Nothing in it, in `apps.rs` or in `system.rs` starts a program through `cmd.exe` or a command.
    #[test]
    fn a_launch_commits_before_it_starts_or_brings_anything_and_starts_no_other_way() {
        let code = include_str!("mod.rs").split("#[cfg(test)]").next().expect("the module's code");
        let item = |of: &str, end: &str| code.split(of).nth(1).and_then(|rest| rest.split(end).next()).unwrap_or_else(|| panic!("{of}"));
        let launched = item("fn launched<", "\n}\n");
        assert!(launched.contains("let commit = || steps.commit_point().and_then(|()| steps.may_commit());"), "{launched}");
        assert!(launched.contains("if let Some(window) = steps.shown(&found) {\n        return bring(&window);\n    }"), "{launched}");
        let at = |what: &str| launched.find(what).unwrap_or_else(|| panic!("{what}"));
        assert!(at("steps.found(named)") < at("let commit =") && at("let bring =") < at("steps.shown(") && at("steps.shown(") < at("found.listed"));
        assert!(at("found.listed") < at("steps.level(") && at("steps.level(") < at("commit().map_err(NotActed::before_anything)?;"));
        assert!(at("commit().map_err(NotActed::before_anything)?;") < at("steps.start(") && at("steps.start(") < at("steps.wait("));
        let steps = item("impl Launching for Launch<'_, '_> {", "\n}\n");
        let method = |name: &str| steps.split(name).nth(1).and_then(|rest| rest.split("\n    }").next()).unwrap_or_else(|| panic!("{name}"));
        assert!(method("fn found(").ends_with("self.windows.resolved(named)"));
        assert!(method("fn commit_point(").ends_with("commit_point(self.started)"));
        assert!(method("fn may_commit(").ends_with("self.started.may_commit()"));
        assert!(method("fn start(").ends_with("apps::start(&found.program)"));
        // Past the call's commit `stopped` says no Pause or cancel, so the wait after a start reads the stops that hold past it.
        assert!(method("fn wait(").contains("|| self.started.stopped_past_commit(),"), "a Pause or a cancel ends the wait");
        let launch = item("    fn launch(&self, started: &Started<'_>, app: &str, named: &str)", "\n    }\n");
        assert!(launch.ends_with("launched(&Launch { windows: self, started }, app, named)"), "{launch}");
        let open = item("Input::OpenApp { named } => {", "\n            }\n");
        assert!(open.ends_with("return self.launch(started, app, named).map(|()| Acted::default());"), "{open}");
        assert_eq!(item("    fn start(&self, _: &Started<'_>, _app: &str) -> bool {", "\n    }\n").trim(), "false", "no app starts hidden");
        for gone in ["fn open_app(", "fn wait_running(", "system::launch(", "SystemRoot", "fn bring("] {
            assert!(!code.contains(gone), "{gone}");
        }
        assert!(
            item("    fn resolved(&self, named: &str)", "\n    }\n").contains("let folder = apps::windows_folder();"),
            "the system's, not the environment's"
        );
        let lines = |source: &str| {
            let code = source.split("#[cfg(test)]").next().expect("the code");
            code.lines().filter(|line| !line.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n")
        };
        for (name, source) in [("launched", String::from(launched)), ("the launch's steps", String::from(steps)), ("apps.rs", lines(include_str!("apps.rs")))] {
            for other in ["cmd.exe", "Command::new", "system::launch"] {
                assert!(!source.contains(other), "{other} in {name}");
            }
        }
        assert!(!lines(include_str!("system.rs")).contains("fn launch("), "system.rs starts nothing");
    }

    // host-core's id of a program and the hands' own are one, so the windows a launch looks for and drives are those of the program the policy
    // was told: letter case, `.EXE`, no extension, a dotted name and a `SysWOW64` one.
    #[test]
    fn host_core_and_the_hands_name_a_program_alike() {
        for path in [
            "/C:/Program Files/App/App.EXE",
            "/C:/Windows/System32/notepad.exe",
            "/C:/Tools/NoExtension",
            "/C:/Tools/my.app.exe",
            "/C:/Tools/v1.2",
            "/C:/Tools/archive.exe.bak",
            "/C:/Windows/SysWOW64/CMD.exe",
            "/C:/Program Files/Ünïcode/ÉCLAIR.Exe",
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        ] {
            assert_eq!(pc_apps::policy_exe(&Program::Exe(String::from(path))), model::app_id(path), "{path}");
        }
    }

    fn window(pid: u32, exe: &str) -> TopWindow {
        TopWindow {
            hwnd: 0,
            pid,
            exe: String::from(exe),
            title: String::from("A window"),
            bounds: Rect { x: 0, y: 0, width: 10, height: 10 },
            minimized: false,
        }
    }

    // The apps that run are each program once, front first, each process read once: a package's app by its app user model id and its program's
    // file name, counted as drawn in the system's frame until its manifest says otherwise; any other by its canonical path, a `SysWOW64` one as its
    // `System32` namesake; and one on no drive letter is none.
    #[test]
    fn the_apps_that_run_are_each_program_once_by_package_or_path() {
        let terminal = r"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.0.0.0_x64__8wekyb3d8bbwe\WindowsTerminal.exe";
        let packaged = program_of(Some(String::from(TERMINAL)), terminal, || panic!("a package's app is never named by its path"), Some("/C:/Windows"));
        assert_eq!(packaged, Some(Program::Packaged { aumid: String::from(TERMINAL), exe: Some(String::from("WindowsTerminal.exe")), own_windows: false }));
        let wow = || Some(String::from("/C:/Windows/SysWOW64/cmd.exe"));
        assert_eq!(
            program_of(None, r"C:\Windows\SysWOW64\cmd.exe", wow, Some("/C:/Windows")),
            Some(Program::Exe(String::from("/C:/Windows/System32/cmd.exe")))
        );
        assert_eq!(program_of(None, r"C:\Windows\SysWOW64\cmd.exe", wow, None), Some(Program::Exe(String::from("/C:/Windows/SysWOW64/cmd.exe"))));
        assert_eq!(program_of(None, r"\\server\share\app.exe", || None, Some("/C:/Windows")), None);

        let windows = [window(1, "a"), window(2, "b"), window(1, "a"), window(3, "c"), window(4, "d"), window(5, "e")];
        let (read, described) = (RefCell::new(Vec::new()), RefCell::new(Vec::new()));
        let program = |window: &TopWindow| {
            read.borrow_mut().push(window.pid);
            match window.pid {
                1 => Some(Program::Exe(String::from("/C:/Apps/a.exe"))),
                2 => Some(Program::Exe(String::from("/C:/APPS/A.EXE"))),
                3 => None,
                4 => Some(Program::Packaged { aumid: String::from(TERMINAL), exe: None, own_windows: false }),
                _ => Some(Program::Packaged { aumid: TERMINAL.to_uppercase(), exe: None, own_windows: false }),
            }
        };
        let describe = |exe: &str| {
            described.borrow_mut().push(String::from(exe));
            Some(format!("{exe} described"))
        };
        let running = running_of(&windows, program, describe);
        assert_eq!(
            running,
            [
                Running { program: Program::Exe(String::from("/C:/Apps/a.exe")), description: Some(String::from("a described")) },
                Running {
                    program: Program::Packaged { aumid: String::from(TERMINAL), exe: None, own_windows: false },
                    description: Some(String::from("d described"))
                },
            ]
        );
        assert_eq!(read.take(), [1, 2, 3, 4, 5], "each process read once");
        assert_eq!(described.take(), ["a", "d"], "each program described once");
    }

    /// The hands with this PC's own user folder, so the apps Windows lists are read.
    fn on_this_pc() -> Windows {
        Windows { home: Some(super::files::home().expect("a user folder")), ..Windows::new() }
    }

    /// What the policy is told of `app_launch` with `app` named: its id and the name it is shown by.
    fn launch_facts(windows: &Windows, named: &str) -> (Option<String>, String) {
        let op = crate::hands::ops::find("app_launch").expect("an op");
        let seen = windows.facts(op, &args(&serde_json::json!({ "app": named })));
        (seen.facts.app, seen.app_name)
    }

    /// A launch with this PC's own resolution and, where `shows`, its own windows, that brings and starts nothing: it notes the window it would
    /// bring and the program it would start, and refuses the start.
    struct Choosing<'a> {
        windows: &'a Windows,
        shows: bool,
        brought: RefCell<Option<u32>>,
        started: RefCell<Option<Program>>,
    }

    impl<'a> Choosing<'a> {
        fn new(windows: &'a Windows, shows: bool) -> Self {
            Self { windows, shows, brought: RefCell::new(None), started: RefCell::new(None) }
        }
    }

    impl Launching for Choosing<'_> {
        type Window = TopWindow;
        type Process = ();

        fn found(&self, named: &str) -> Option<Resolved> {
            self.windows.resolved(named)
        }

        fn shown(&self, found: &Resolved) -> Option<TopWindow> {
            found.exe.as_deref().filter(|_| self.shows).and_then(system::front_window_of)
        }

        fn level(&self, found: &Resolved) -> Level {
            found.manifest.as_deref().map_or(Level::Unknown, apps::level_of)
        }

        fn may_commit(&self) -> Result<(), Code> {
            Ok(())
        }

        fn commit_point(&self) -> Result<(), Code> {
            Ok(())
        }

        fn start(&self, found: &Resolved) -> Result<(), Refused> {
            *self.started.borrow_mut() = Some(found.program.clone());
            Err(Refused { code: Code::Failed, detail: None })
        }

        fn wait(&self, _: &Resolved, _: &()) -> Waited {
            panic!("nothing started, so nothing is waited for")
        }

        fn window_of(&self, _: &Resolved, _: &()) -> Option<TopWindow> {
            panic!("nothing started, so no window of it")
        }

        fn reach(&self, _: &TopWindow) -> Result<(), NotActed> {
            Ok(())
        }

        fn activate(&self, window: &TopWindow) -> bool {
            *self.brought.borrow_mut() = Some(window.pid);
            true
        }
    }

    // Google Chrome by the name Start shows it by is known to the policy as its twin and shown by that name, in any letter case; skipped where
    // Start lists no Google Chrome.
    #[test]
    fn google_chrome_by_its_start_name_is_its_twin_and_shown_by_that_name() {
        let shortcut = |root: String| Path::new(&root).join(r"Microsoft\Windows\Start Menu\Programs\Google Chrome.lnk").is_file();
        if !["ProgramData", "APPDATA"].into_iter().filter_map(|name| std::env::var(name).ok()).any(shortcut) {
            println!("skipped: Start lists no Google Chrome here");
            return;
        }
        let windows = on_this_pc();
        assert_eq!(launch_facts(&windows, "Google Chrome"), (Some(String::from("com.google.Chrome")), String::from("Google Chrome")));
        assert_eq!(launch_facts(&windows, "google chrome").0.as_deref(), Some("com.google.Chrome"));
    }

    // `cmd` is `System32`'s cmd.exe, known to the policy as the terminals' twin, and it is what a launch would start, never the twin's first
    // program: a launch is run up to its start with this PC's own resolution, and its start refused, so nothing starts.
    #[test]
    fn cmd_is_system32s_cmd_known_as_the_terminals_twin_and_what_a_launch_would_start() {
        let windows = on_this_pc();
        let folder = apps::windows_folder().expect("the Windows folder");
        let found = windows.resolved("cmd").expect("cmd is listed");
        assert!(found.program.same(&Program::Exe(format!("{folder}/System32/cmd.exe"))), "{found:?}");
        assert_eq!((found.policy.as_str(), found.exe.as_deref(), found.listed), ("com.apple.Terminal", Some("cmd"), true));
        assert_eq!(launch_facts(&windows, "cmd").0.as_deref(), Some("com.apple.Terminal"));
        let choosing = Choosing::new(&windows, false);
        assert_eq!(launched(&choosing, "com.apple.Terminal", "cmd"), refused(Code::Failed), "the start refused here");
        assert_eq!(choosing.started.take(), Some(found.program), "cmd.exe, never Windows Terminal");
    }

    // Programs Windows lists nowhere are no app, though `System32` holds them: `logoff` would sign the person out, `tsdiscon` drop the session,
    // `fodhelper` raise itself and `shutdown` end the PC. With no user folder there is no catalogue, and they are none there either.
    // An edition of Windows may lack some of them (the session tools are not on every PC): one it lacks is no app all the same, and is said.
    #[test]
    fn programs_windows_lists_nowhere_are_no_app_though_system32_holds_them() {
        let folder = apps::windows_folder().expect("the Windows folder");
        let windows = on_this_pc();
        let mut held = 0;
        for named in ["logoff", "tsdiscon", "fodhelper", "shutdown", "LogOff.exe"] {
            let file = format!("{folder}/System32/{}", if named.ends_with(".exe") { String::from(named) } else { format!("{named}.exe") });
            if Path::new(&apps::system_form(&file)).is_file() {
                held += 1;
            } else {
                println!("{file} is not on this PC");
            }
            assert_eq!(launch_facts(&windows, named).0, None, "{named}");
            assert_eq!(launch_facts(&Windows::new(), named).0, None, "{named}, with no user folder");
        }
        assert!(held > 0, "System32 holds none of them, so nothing was tried");
    }

    // A packaged app drawn in the system's frame is known to the policy by that frame, which it refuses before anything starts; skipped where
    // Calculator isn't installed.
    #[test]
    fn a_packaged_app_drawn_in_the_systems_frame_is_known_by_its_frame() {
        let windows = on_this_pc();
        let Some(facts) = windows.apps.facts(CALCULATOR) else {
            println!("skipped: no Calculator here");
            return;
        };
        assert!(!facts.own_windows, "Calculator is drawn in the frame");
        let found = windows.resolved("Calculator").expect("Calculator by its Start name");
        assert!(matches!(&found.program, Program::Packaged { aumid, own_windows: false, .. } if aumid == CALCULATOR), "{found:?}");
        assert_eq!(launch_facts(&windows, "Calculator").0, Some(model::known_as("applicationframehost")));
        assert!(model::protected("applicationframehost"));
    }

    // A packaged app that runs is found by the name Start shows it by as the app that runs, drawing its own windows as its manifest says, and a
    // launch of it brings its window and starts nothing; skipped where none of these runs with a window. Nothing is brought here.
    #[test]
    fn a_packaged_app_that_runs_is_found_by_its_start_name_and_brought_not_started() {
        let windows = on_this_pc();
        let running = running_apps(apps::windows_folder().as_deref());
        let runs = |aumid: &&str| running.iter().any(|app| matches!(&app.program, Program::Packaged { aumid: own, .. } if own == aumid));
        let Some(aumid) = [TERMINAL, NOTEPAD, PAINT].into_iter().find(runs) else {
            println!("skipped: none of Terminal, Notepad and Paint runs with a window");
            return;
        };
        println!("runs: {aumid}");
        let places = windows.places(apps::windows_folder()).expect("this PC's places");
        let start = |entries: &[pc_apps::Entry]| {
            entries.iter().find_map(|entry| match (&entry.listed, &entry.program) {
                (Listed::Start(name), Program::Packaged { aumid: own, .. }) if own == aumid => Some(name.clone()),
                _ => None,
            })
        };
        let name = windows.apps.find(&places, start).expect("listed by Start");
        let found = windows.resolved(&name).expect("found by its Start name");
        assert!(matches!(&found.program, Program::Packaged { aumid: own, own_windows: true, .. } if own == aumid), "{found:?}");
        assert!(found.listed);
        let choosing = Choosing::new(&windows, true);
        assert_eq!(launched(&choosing, &found.policy, &name), Ok(()));
        assert!(choosing.brought.take().is_some() && choosing.started.take().is_none(), "brought, never started again");
    }

    // A target is judged against the user folder the host opened with, the Windows folder the system names, and the folders the host keeps its
    // own in with this program's; with no user folder, or no Windows folder, there are no places and so no catalogue.
    #[test]
    fn a_target_is_judged_against_the_user_folder_the_windows_folder_and_sylos_own() {
        let folder = apps::windows_folder().expect("the Windows folder");
        assert_eq!(Windows::new().places(Some(folder.clone())), None, "no user folder");
        let windows = Windows { home: Some(String::from("/C:/Users/ana")), ..Windows::new() };
        assert_eq!(windows.places(None), None, "no Windows folder");
        let program = std::env::current_exe().expect("this program");
        let own = vec![canonical_of(program.parent().expect("its folder"))];
        let places = pc_apps::Places { home: String::from("/C:/Users/ana"), windows: folder.clone(), own };
        assert_eq!(windows.places(Some(folder)), Some(places));
    }

    // The menu bar names the app Sylo works in by the id the policy knows it by: File Explorer by its Start name, and none for an id that is no
    // app, or that names an app the policy knows by another id (`cmd` is the terminals' twin).
    #[test]
    fn an_app_is_named_by_the_id_the_policy_knows_it_by() {
        let windows = on_this_pc();
        let names = windows.apps(&[String::from("explorer"), String::from("logoff"), String::from("cmd")]);
        let mut names = names.into_iter().map(|app| app.map(|app| app.name)).collect::<Vec<_>>();
        if super::apps::in_session_zero() && names.first() == Some(&None) {
            eprintln!("SKIPPED File Explorer's name: session 0 has no desktop, and the Start menu's apps folder does not list it there");
            names[0] = Some(String::from("File Explorer"));
        }
        assert_eq!(names, [Some(String::from("File Explorer")), None, None]);
    }

    /// The canonical path of a folder of the test's, as the standard library finds it.
    fn canonical_of(path: &std::path::Path) -> String {
        let found = std::fs::canonicalize(path).expect("there");
        sylo_host_core::pc_paths::of_final(found.to_str().expect("a Unicode path")).expect("on a drive letter")
    }

    fn args(value: &serde_json::Value) -> serde_json::Map<String, serde_json::Value> {
        value.as_object().cloned().unwrap_or_default()
    }

    // A files op's paths are walked on this PC's disk from the user folder the host opened with, by the disk's own names; one kept out, or a host
    // with no user folder, gives none. Its home is that folder, never the environment's.
    #[test]
    fn a_files_ops_paths_are_walked_from_the_user_folder_the_host_opened_with() {
        let dir = crate::hands::testing::TempDir::new("windows-facts");
        std::fs::create_dir_all(dir.path().join("Sylo").join("Notes")).expect("a folder");
        std::fs::create_dir_all(dir.path().join("AppData").join("Local")).expect("a folder");
        std::fs::write(dir.path().join("Sylo").join("Plan.txt"), b"x").expect("a file");
        let home = canonical_of(dir.path());
        let windows = Windows { home: Some(home.clone()), ..Windows::new() };
        let op = |name: &str| crate::hands::ops::find(name).expect("an op");
        let read = |path: &str| windows.facts(op("files_read"), &args(&serde_json::json!({ "path": path }))).facts;
        let facts = read("~/sylo/PLAN.TXT");
        assert_eq!((facts.home.as_deref(), facts.paths), (Some(home.as_str()), vec![format!("{home}/Sylo/Plan.txt")]));
        assert_eq!(read("~/Sylo/new.txt").paths, [format!("{home}/Sylo/new.txt")], "a file not made yet");
        for kept in ["~/AppData/Local/x", "~/.ssh/id_ed25519", "/C:/Windows/win.ini", "~/nul.txt"] {
            assert_eq!(read(kept).paths, Vec::<String>::new(), "{kept}");
        }
        let listed = windows.facts(op("files_list"), &args(&serde_json::json!({ "limit": 5 }))).facts;
        assert_eq!(listed.paths, [format!("{home}/Sylo")], "no folder is the Sylo folder");
        assert!(!listed.full_disk, "a PC has no such grant");
        // An op that works in no folder gets no path, and the hands alone reach no file.
        assert_eq!(windows.facts(op("status"), &args(&serde_json::json!({}))).facts.paths, Vec::<String>::new());
        let alone = Windows::new().facts(op("files_read"), &args(&serde_json::json!({ "path": "~/Sylo/Plan.txt" }))).facts;
        assert_eq!((alone.home, alone.paths), (None, Vec::new()));
    }

    // What the files ops may reach is the user folder, with nothing of the app's own kept out when there is no app around the hands.
    #[test]
    fn the_reach_is_the_user_folder_the_host_opened_with() {
        assert_eq!(Windows::new().reach(), None);
        let windows = Windows { home: Some(String::from("/C:/Users/ana")), ..Windows::new() };
        assert_eq!(windows.reach(), Some(sylo_host_core::pc_files::Reach::new(String::from("/C:/Users/ana"), Vec::new())));
        assert_eq!(windows.own_folders(), Vec::<std::path::PathBuf>::new());
    }

    // A Sylo kept in the user folder is kept out only where the host can tell where it lives: a note of that place that doesn't read reaches nothing.
    #[test]
    fn nothing_is_reached_when_where_the_sylo_lives_does_not_read() {
        let data = std::path::PathBuf::from(r"C:\Users\ana\AppData\Local\im.sylo.desktop.test");
        assert_eq!(Windows::own_of(vec![data.clone()], None), None);
        let home = crate::home::Places::under(&data);
        assert_eq!(Windows::own_of(vec![data.clone()], Some(home)), Some(vec![data.clone(), data.join("home"), data]));
    }

    // The Sylo folder is made in the user folder it is given, as `files::new_sylo_folder` makes it, and never while Sylo itself runs elevated.
    #[test]
    fn the_sylo_folder_is_made_in_the_user_folder_and_never_while_elevated() {
        let dir = crate::hands::testing::TempDir::new("windows-sylo");
        let home = canonical_of(dir.path());
        let windows = Windows::new();
        let made = windows.new_sylo_folder(&home);
        if windows.no_hands().is_some() {
            assert_eq!(made, None);
            assert!(!dir.path().join("Sylo").exists());
        } else {
            assert_eq!(made, Some(format!("{home}/Sylo")));
            assert!(dir.path().join("Sylo").is_dir());
        }
    }

    // `~/Sylo` is walked as the files ops walk a path: nothing there gives the path it would be made at, a folder there its name as the disk holds
    // it, a file `unavailable` and a hidden folder `protected`; a host with no user folder reads none, nor one whose Sylo itself runs elevated. A
    // folder made and then not kept is taken away only while it is empty.
    #[test]
    fn the_sylo_folder_is_walked_as_the_files_ops_walk_a_path() {
        let dir = crate::hands::testing::TempDir::new("windows-sylo-walk");
        let home = canonical_of(dir.path());
        let windows = Windows { home: Some(home.clone()), ..Windows::new() };
        assert_eq!(Windows::new().sylo_folder(), Err(Refusal::Unavailable), "no user folder");
        if windows.no_hands().is_some() {
            assert_eq!(windows.sylo_folder(), Err(Refusal::Unavailable));
            return;
        }
        assert_eq!(windows.sylo_folder(), Ok(format!("{home}/Sylo")), "not there yet");
        std::fs::create_dir(dir.path().join("sylo")).expect("a folder");
        assert_eq!(windows.sylo_folder(), Ok(format!("{home}/sylo")), "by the disk's name");
        std::fs::write(dir.path().join("sylo").join("note.txt"), b"x").expect("a file");
        windows.unmake_sylo_folder(&format!("{home}/sylo"));
        assert!(dir.path().join("sylo").join("note.txt").is_file(), "a folder holding anything stays");
        std::fs::remove_file(dir.path().join("sylo").join("note.txt")).expect("its file");
        windows.unmake_sylo_folder(&format!("{home}/sylo"));
        assert!(!dir.path().join("sylo").exists(), "an empty one is taken away");
        std::fs::write(dir.path().join("Sylo"), b"x").expect("a file");
        assert_eq!(windows.sylo_folder(), Err(Refusal::Unavailable), "a file");
        std::fs::remove_file(dir.path().join("Sylo")).expect("the file");
        std::fs::create_dir(dir.path().join("Sylo")).expect("a folder");
        assert!(std::process::Command::new("attrib").arg("+h").arg(dir.path().join("Sylo")).status().expect("attrib runs").success());
        assert_eq!(windows.sylo_folder(), Err(Refusal::Protected), "hidden");
    }

    // A PC reads the facts `exists` and `script` on its own disk by the walks its files ops make: a write onto anything there, and a move of a
    // folder holding an `.obsidian` at any depth. An op in no folder reads neither, and with no user folder both count as yes, as a Mac's do.
    #[test]
    fn a_pc_reads_exists_and_script_on_its_own_disk() {
        let dir = crate::hands::testing::TempDir::new("windows-policy-facts");
        std::fs::create_dir_all(dir.path().join("Sylo").join("Vault").join("Notes").join(".obsidian")).expect("a vault deep in a folder");
        std::fs::create_dir_all(dir.path().join("Sylo").join("Plain")).expect("a folder");
        std::fs::write(dir.path().join("Sylo").join("Plain").join("a.txt"), b"x").expect("a file");
        std::fs::write(dir.path().join("Sylo").join("Plan.txt"), b"x").expect("a file");
        let home = canonical_of(dir.path());
        let windows = Windows { home: Some(home.clone()), ..Windows::new() };
        let op = |name: &str| crate::hands::ops::find(name).expect("an op");
        let facts = |name: &str, called: &serde_json::Value| windows.facts(op(name), &args(called)).facts;
        let write = |path: &str| facts("files_write", &serde_json::json!({ "path": path, "text": "x" }));
        let there = write("~/sylo/plan.txt");
        assert_eq!((there.paths, there.exists, there.script), (vec![format!("{home}/Sylo/Plan.txt")], true, false));
        assert!(!write("~/Sylo/new.txt").exists, "a new name");
        let moved = |from: &str| facts("files_move", &serde_json::json!({ "from": from, "to": "~/Sylo/Moved" }));
        let vault = moved("~/Sylo/Vault");
        assert!(vault.script && !vault.exists, "{vault:?}");
        assert!(!moved("~/Sylo/Plain").script, "a plain folder");
        assert!(!moved("~/Sylo/Plan.txt").script, "a file takes no vault along");
        let status = facts("status", &serde_json::json!({}));
        assert!(!status.exists && !status.script);
        let alone = Windows::new().facts(op("files_write"), &args(&serde_json::json!({ "path": "~/Sylo/Plan.txt", "text": "x" }))).facts;
        assert_eq!((alone.paths, alone.exists, alone.script), (Vec::new(), true, true));
    }

    // The policy reads `script` as the PC read it on its own disk: the single entry adds no Mac's check of a vault's own words over a PC's paths.
    #[test]
    fn the_single_entry_adds_no_macs_vault_check_to_a_pcs_paths() {
        let exec = include_str!("../exec.rs");
        let decided = exec.split("    fn decided(").nth(1).and_then(|rest| rest.split("\n    }\n").next()).expect("decided");
        let (guard, _) = decided.split_once("super::files::script_into_vault(").expect("the Mac's check");
        assert!(guard.contains("&& !sylo_host_core::pc_paths::is_canonical(home)\n"), "{guard}");
    }

    // The folders never moved or trashed are named as the disk names them, wherever the system says they are: one not there keeps its path as
    // written, and one outside the user folder or kept out is left out. A PC's files carry them, read at each call.
    #[test]
    fn the_folders_never_moved_are_named_as_the_disk_names_them() {
        let dir = crate::hands::testing::TempDir::new("windows-kept");
        std::fs::create_dir_all(dir.path().join("Desktop")).expect("a folder");
        std::fs::create_dir_all(dir.path().join("OneDrive").join("Documents")).expect("a folder");
        let home = canonical_of(dir.path());
        let reach = sylo_host_core::pc_files::Reach::new(home.clone(), Vec::new());
        let named = [
            format!("{home}/desktop"),
            format!("{home}/onedrive/DOCUMENTS"),
            format!("{home}/Music"),
            format!("{home}/AppData/Roaming/Videos"),
            String::from("/D:/Pictures"),
        ];
        assert_eq!(kept_on_disk(&reach, &named), [format!("{home}/Desktop"), format!("{home}/OneDrive/Documents"), format!("{home}/Music")]);
        let code = include_str!("mod.rs").split("#[cfg(test)]").next().expect("the module's code");
        let pc_files = code.split("fn pc_files(").nth(1).and_then(|rest| rest.split("\n    }\n").next()).expect("pc_files");
        assert!(pc_files.contains("let kept = kept_on_disk(&reach, &files::kept_folders());") && pc_files.ends_with("name_roots, kept })"), "{pc_files}");
    }

    // The host opens with the user folder of the account it runs as, read once, and gives it both to its hands and to the host's settings.
    #[test]
    fn the_host_opens_with_the_tokens_user_folder() {
        let link = include_str!("link.rs").split("#[cfg(test)]").next().expect("the module's code");
        let open = link.split("pub fn open(").nth(1).and_then(|rest| rest.split("\n}\n").next()).expect("open");
        assert!(open.contains("let home = super::files::home();"), "{open}");
        assert!(
            open.contains("Windows::in_app(handle.clone(), home.clone(), &dir)") && open.contains("Hands::open_on(Platform::Windows, native, &dir, home)"),
            "{open}"
        );
        assert!(!include_str!("mod.rs").split("#[cfg(test)]").next().expect("the module's code").contains("USERPROFILE"));
    }

    /// A junction at `link` to the folder `target`, as a person or a sync app makes one: no privilege needed, unlike a symbolic link.
    fn junction(target: &Path, link: &Path) {
        let made = std::process::Command::new("cmd").arg("/C").arg("mklink").arg("/J").arg(link).arg(target).output().expect("cmd runs");
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
    }

    // With no window to own the picker nothing shows, as on a Mac; with one, the system's chooser shows (`picker`).
    #[test]
    fn the_folder_picker_shows_only_over_the_hosts_window() {
        let code = include_str!("mod.rs").split("#[cfg(test)]").next().expect("the module's code");
        let pick = code.split("fn pick(&self) -> Picked {").nth(1).and_then(|rest| rest.split("\n    }\n").next()).expect("pick");
        assert_eq!(pick.trim(), "let Some(owner) = self.owner() else {\n            return Picked::Cancelled;\n        };\n        picker::pick(owner)");
        assert_eq!(Windows::new().owner(), None, "the hands alone have no window");
    }

    // A folder picked is walked as a files op walks a path, from the user folder the host opened with, to where it leads by the disk's names: a
    // junction is its target. Hidden, dot, `AppData`, outside the user folder or on a network place is `protected`; a file or nothing is `invalid`.
    #[test]
    fn a_folder_picked_is_walked_to_where_it_leads_by_the_disks_names() {
        let dir = crate::hands::testing::TempDir::new("windows-picked");
        std::fs::create_dir_all(dir.path().join("Documents").join("Notes")).expect("a folder");
        std::fs::create_dir_all(dir.path().join("Hidden").join("Inside")).expect("a folder");
        std::fs::create_dir_all(dir.path().join(".config")).expect("a dot folder");
        std::fs::create_dir_all(dir.path().join("AppData").join("Local")).expect("a folder");
        std::fs::write(dir.path().join("Plan.txt"), b"x").expect("a file");
        assert!(std::process::Command::new("attrib").arg("+h").arg(dir.path().join("Hidden")).status().expect("attrib runs").success());
        let home = canonical_of(dir.path());
        // As the chooser gives a folder: on its drive letter, with no `\\?\`.
        let found = std::fs::canonicalize(dir.path()).expect("there");
        let root = PathBuf::from(found.to_str().and_then(|found| found.strip_prefix(r"\\?\")).expect("on a drive letter"));
        junction(&root.join("Documents").join("Notes"), &root.join("Notes link"));
        let windows = Windows { home: Some(home.clone()), ..Windows::new() };
        assert_eq!(windows.chosen_folder(&root.join("Notes link")), Ok(format!("{home}/Documents/Notes")), "a junction is the folder it leads to");
        assert_eq!(windows.chosen_folder(&root.join("documents").join("NOTES")), Ok(format!("{home}/Documents/Notes")), "by the disk's names");
        assert_eq!(windows.chosen_folder(&root), Ok(home.clone()), "the user folder, which the host then takes for no vault");
        for kept in [
            root.join("Hidden").join("Inside"),
            root.join("Hidden"),
            root.join(".config"),
            root.join("AppData").join("Local"),
            PathBuf::from(r"C:\"),
            PathBuf::from(r"\\server\share\Notes"),
        ] {
            assert_eq!(windows.chosen_folder(&kept), Err(Refusal::Protected), "{}", kept.display());
        }
        let odd: Vec<u16> = root.as_os_str().encode_wide().chain([0xD800]).collect();
        for none in [root.join("Plan.txt"), root.join("Gone"), PathBuf::from(OsString::from_wide(&odd))] {
            assert_eq!(windows.chosen_folder(&none), Err(Refusal::Invalid), "{}", none.display());
        }
        assert_eq!(Windows::new().chosen_folder(&root.join("Documents").join("Notes")), Err(Refusal::Invalid), "no user folder");
    }

    // Whether a folder holds a vault is read from its listing as the Obsidian ops read it; with no user folder nothing is known.
    #[test]
    fn a_folder_holds_a_vault_by_its_own_listing() {
        let dir = crate::hands::testing::TempDir::new("windows-holds-vault");
        std::fs::create_dir_all(dir.path().join("Notes").join(".obsidian")).expect("a vault");
        std::fs::create_dir_all(dir.path().join("Plain")).expect("a folder");
        let home = canonical_of(dir.path());
        let windows = Windows { home: Some(home.clone()), ..Windows::new() };
        assert_eq!(windows.holds_a_vault(&format!("{home}/Notes")), Some(true));
        assert_eq!(windows.holds_a_vault(&format!("{home}/Plain")), Some(false));
        assert_eq!(Windows::new().holds_a_vault(&format!("{home}/Notes")), None, "no user folder");
    }

    /// A look's frame, the same place in whole pixels, and the screen's rectangle a picture of its window covers: a pixel across and two down
    /// from it, as `GetWindowRect` may stand apart from UI Automation's bounds.
    const LOOK: Frame = Frame { x: 100.0, y: 50.0, width: 400.0, height: 200.0 };
    const SEEN: Rect = Rect { x: 100, y: 50, width: 400, height: 200 };
    const COVERS: Rect = Rect { x: 101, y: 52, width: 400, height: 200 };
    /// A line of a fake picture's, 30 x 5 at (10, 20) of it.
    const READ_AT: Rect = Rect { x: 10, y: 20, width: 30, height: 5 };

    /// A white drawing of `width` x `height` over `COVERS`.
    fn white(width: u32, height: u32) -> Shot {
        Shot { bgra: vec![255; width as usize * height as usize * 4], width, height, covers: COVERS }
    }

    fn total_at(place: Rect) -> Line {
        Line { text: String::from("Total"), place }
    }

    fn total_placed(x: f64, y: f64, width: f64, height: f64) -> Recognized {
        Recognized { text: String::from("Total"), x, y, width, height }
    }

    /// A picture's steps as a test sets each one, each step asked, in order, and the picture the reader was given.
    struct Pictures {
        look: Option<Frame>,
        element: Option<Rect>,
        window: Option<u32>,
        /// The first read of the window's place, and every one after.
        place: [Option<Rect>; 2],
        /// The first read of the lock, and every one after.
        locked: [bool; 2],
        barred: bool,
        minimized: bool,
        capture: Result<Shot, capture::Failed>,
        dpi: u32,
        side: Option<u32>,
        read: Result<Read, ocr::Failed>,
        asked: RefCell<Vec<String>>,
        given: RefCell<Option<(Vec<u8>, u32, u32)>>,
    }

    impl Pictures {
        /// Window 7, where its look saw it, of a process input may reach, on an unlocked screen, drawn at half its size at 96 dots an inch
        /// and read as one line; the look kept, with an element at 40 x 20 at (141, 72).
        fn plain() -> Self {
            Self {
                look: Some(LOOK),
                element: Some(Rect { x: 141, y: 72, width: 40, height: 20 }),
                window: Some(7),
                place: [Some(SEEN); 2],
                locked: [false; 2],
                barred: false,
                minimized: false,
                capture: Ok(white(200, 100)),
                dpi: 96,
                side: Some(4096),
                read: Ok(Read::Lines(vec![total_at(READ_AT)])),
                asked: RefCell::default(),
                given: RefCell::default(),
            }
        }

        fn note(&self, step: impl Into<String>) {
            self.asked.borrow_mut().push(step.into());
        }

        fn asked(&self) -> Vec<String> {
            self.asked.borrow().clone()
        }

        fn was_asked(&self, step: &str) -> bool {
            self.asked.borrow().iter().any(|asked| asked == step)
        }

        // Notes the step and says how many times it was asked before.
        fn times(&self, step: String) -> usize {
            let before = self.asked.borrow().iter().filter(|asked| **asked == step).count();
            self.note(step);
            before
        }
    }

    impl Picturing for Pictures {
        type Window = u32;

        fn look(&self, app: &str) -> Option<Frame> {
            self.note(format!("look {app}"));
            self.look
        }

        fn element(&self, app: &str, reference: &str) -> Option<Rect> {
            self.note(format!("element {app} {reference}"));
            self.element
        }

        fn window(&self, app: &str) -> Option<u32> {
            self.note(format!("window {app}"));
            self.window
        }

        fn place(&self, window: &u32) -> Option<Rect> {
            self.place[self.times(format!("place {window}")).min(1)]
        }

        fn locked(&self) -> bool {
            self.locked[self.times(String::from("locked")).min(1)]
        }

        fn barred(&self, window: &u32) -> bool {
            self.note(format!("barred {window}"));
            self.barred
        }

        fn minimized(&self, window: &u32) -> bool {
            self.note(format!("minimized {window}"));
            self.minimized
        }

        fn capture(&self, window: &u32) -> Result<Shot, capture::Failed> {
            self.note(format!("capture {window}"));
            self.capture.clone()
        }

        fn dpi(&self, window: &u32) -> u32 {
            self.note(format!("dpi {window}"));
            self.dpi
        }

        fn longest_side(&self) -> Option<u32> {
            self.note("side");
            self.side
        }

        fn read(&self, grey: &[u8], width: u32, height: u32) -> Result<Read, ocr::Failed> {
            self.note(format!("read {width} x {height}"));
            *self.given.borrow_mut() = Some((grey.to_vec(), width, height));
            self.read.clone()
        }
    }

    // A picture of a look's window asks each step in its order, each once the one before let it go on, and gives each line in the look's window
    // points: (10, 20) of a picture of 200 x 100 over 400 x 200 at (101, 52) is (121, 92) on the screen, (21, 42) from the look's corner.
    #[test]
    fn a_picture_asks_each_step_in_order_and_places_its_lines_in_the_looks_window_points() {
        let plain = Pictures::plain();
        let pictured = pictured(&plain, "notepad", LOOK, &[]);
        assert_eq!((pictured.ended(), pictured.width, pictured.height), ("read", 200, 100));
        assert_eq!(pictured.answer(), Ok(vec![total_placed(51.0, 47.0, 60.0, 10.0)]));
        let order = ["window notepad", "place 7", "locked", "barred 7", "minimized 7", "capture 7", "locked", "place 7", "side", "read 200 x 100"];
        assert_eq!(plain.asked(), order);
    }

    // A line's place goes from the picture's pixels to the screen's through what the picture covers, then from the corner of the look's frame,
    // never the picture's: drawn at the window's size the numbers are the picture's, at half of it twice them, and a picture fitted down to the
    // longest side recognition takes is read and placed at its fitted size.
    #[test]
    fn a_lines_place_is_in_the_looks_window_points_whatever_size_the_picture_is() {
        let whole = Pictures { capture: Ok(white(400, 200)), ..Pictures::plain() };
        assert_eq!(pictured(&whole, "notepad", LOOK, &[]).answer(), Ok(vec![total_placed(26.0, 24.5, 30.0, 5.0)]), "at the window's size");
        let half = Pictures::plain();
        assert_eq!(pictured(&half, "notepad", LOOK, &[]).answer(), Ok(vec![total_placed(51.0, 47.0, 60.0, 10.0)]), "twice the numbers");
        let fitted = Pictures { capture: Ok(white(400, 200)), side: Some(200), ..Pictures::plain() };
        assert_eq!(pictured(&fitted, "notepad", LOOK, &[]).answer(), Ok(vec![total_placed(51.0, 47.0, 60.0, 10.0)]), "fitted to the side");
        assert_eq!(fitted.asked().last().map(String::as_str), Some("read 200 x 100"));
    }

    // A window that moved by more than two pixels since its look, in place or in size, is gone or has no place now, is no picture: `failed`, and
    // nothing is captured. Two pixels off is where the look's points still land.
    #[test]
    fn a_window_that_moved_since_its_look_is_failed_and_nothing_is_captured() {
        for place in [Some(Rect { x: 103, ..SEEN }), Some(Rect { y: 47, ..SEEN }), Some(Rect { width: 403, ..SEEN }), None] {
            let moved = Pictures { place: [place; 2], ..Pictures::plain() };
            let pictured = pictured(&moved, "notepad", LOOK, &[]);
            assert_eq!((pictured.ended(), pictured.answer()), ("moved", Err(Unread::Failed)), "{place:?}");
            assert_eq!(moved.asked(), ["window notepad", "place 7"], "{place:?}: nothing asked after it");
        }
        let gone = Pictures { window: None, ..Pictures::plain() };
        assert_eq!(pictured(&gone, "notepad", LOOK, &[]).ended(), "moved");
        assert_eq!(gone.asked(), ["window notepad"]);
        let near = Pictures { place: [Some(Rect { x: 102, y: 48, width: 398, height: 202 }); 2], ..Pictures::plain() };
        assert_eq!(pictured(&near, "notepad", LOOK, &[]).ended(), "read", "two pixels off");
    }

    // A window where its look saw it as its pixels are asked for, but moved, resized or gone by the time they came, gives nothing to read: the
    // look's places and its password fields would be off in the picture. `failed`, and the reader is never called.
    #[test]
    fn a_window_that_moved_while_it_drew_is_failed_and_nothing_is_read() {
        for after in [Some(Rect { x: 103, ..SEEN }), Some(Rect { y: 47, ..SEEN }), Some(Rect { height: 197, ..SEEN }), None] {
            let steps = Pictures { place: [Some(SEEN), after], ..Pictures::plain() };
            let pictured = pictured(&steps, "notepad", LOOK, &[]);
            assert_eq!((pictured.ended(), pictured.answer()), ("moved", Err(Unread::Failed)), "{after:?}");
            assert_eq!(steps.asked().last().map(String::as_str), Some("place 7"), "{after:?}: nothing asked after it");
            assert!(steps.was_asked("capture 7") && !steps.was_asked("side") && steps.given.borrow().is_none(), "{after:?}: the reader never called");
        }
        let near = Pictures { place: [Some(SEEN), Some(Rect { x: 102, y: 48, width: 398, height: 202 })], ..Pictures::plain() };
        assert_eq!(pictured(&near, "notepad", LOOK, &[]).ended(), "read", "two pixels off once the pixels came");
    }

    // A window of a process input may not reach (Sylo's own, a protected program, one elevated or unreadable) is no picture: nothing is captured.
    #[test]
    fn a_window_of_a_barred_process_is_failed_and_nothing_is_captured() {
        let barred = Pictures { barred: true, ..Pictures::plain() };
        let pictured = pictured(&barred, "notepad", LOOK, &[]);
        assert_eq!((pictured.ended(), pictured.answer()), ("barred", Err(Unread::Failed)));
        assert_eq!(barred.asked(), ["window notepad", "place 7", "locked", "barred 7"]);
    }

    // A locked screen before the picture is `failed` with nothing captured; one locked by the time the pixels came is `failed` too, and they go
    // unread: the reader is never called.
    #[test]
    fn a_screen_locked_before_or_once_the_pixels_came_is_failed_and_nothing_is_read() {
        let before = Pictures { locked: [true, false], ..Pictures::plain() };
        let pictured_before = pictured(&before, "notepad", LOOK, &[]);
        assert_eq!((pictured_before.ended(), pictured_before.answer()), ("locked", Err(Unread::Failed)));
        assert_eq!(before.asked(), ["window notepad", "place 7", "locked"]);
        let after = Pictures { locked: [false, true], ..Pictures::plain() };
        let pictured_after = pictured(&after, "notepad", LOOK, &[]);
        assert_eq!((pictured_after.ended(), pictured_after.answer()), ("locked", Err(Unread::Failed)));
        assert_eq!(after.asked().last().map(String::as_str), Some("locked"));
        assert!(after.was_asked("capture 7") && !after.was_asked("side") && after.given.borrow().is_none(), "the reader never called");
    }

    // A minimized window, one kept out of captures and one whose drawing came all black say why, as does a PC with no language to read in; a
    // picture or recognition past its size, its limit or the one at a time is `failed`, as is the system failing a step, a drawing among them,
    // and a stop is the stop.
    #[test]
    fn each_way_a_picture_ends_is_answered_as_a_look_answers_it() {
        let minimized = Pictures { minimized: true, ..Pictures::plain() };
        let pictured_minimized = pictured(&minimized, "notepad", LOOK, &[]);
        assert_eq!((pictured_minimized.ended(), pictured_minimized.answer()), ("minimized", Err(Unread::NoPicture(Unpictured::Minimized))));
        assert_eq!(minimized.asked().last().map(String::as_str), Some("minimized 7"), "nothing captured");
        let captures = [
            (capture::Failed::Minimized, "minimized", Unread::NoPicture(Unpictured::Minimized)),
            (capture::Failed::KeptOut, "kept_out", Unread::NoPicture(Unpictured::KeptOut)),
            // A drawing that came all black, which stands until the window draws: the look is done and says so.
            (capture::Failed::Blank, "blank", Unread::NoPicture(Unpictured::KeptOut)),
            (capture::Failed::TooLarge, "too_large", Unread::Failed),
            (capture::Failed::TimedOut, "timed_out", Unread::Failed),
            (capture::Failed::Busy, "busy", Unread::Failed),
            (capture::Failed::Stopped(Stop::Paused), "stopped", Unread::Stopped(Stop::Paused)),
            (capture::Failed::Locked, "locked", Unread::Failed),
            (capture::Failed::NoWindow, "moved", Unread::Failed),
            // A drawing the system failed (a hung or closing window's), or no bitmap: a failure, which trying again may mend.
            (capture::Failed::Surface, "failed", Unread::Failed),
            (capture::Failed::Covered, "failed", Unread::Failed),
            (capture::Failed::Encode, "failed", Unread::Failed),
        ];
        for (failed, word, answer) in captures {
            let steps = Pictures { capture: Err(failed), ..Pictures::plain() };
            let pictured = pictured(&steps, "notepad", LOOK, &[]);
            assert_eq!((pictured.ended(), pictured.answer()), (word, Err(answer)), "{failed:?}");
            assert_eq!(steps.asked().last().map(String::as_str), Some("capture 7"), "{failed:?}: nothing read");
        }
        let reads = [
            (Ok(Read::NoLanguage), "no_language", Unread::NoPicture(Unpictured::NoLanguage)),
            (Err(ocr::Failed::TooLarge), "too_large", Unread::Failed),
            (Err(ocr::Failed::TimedOut), "timed_out", Unread::Failed),
            (Err(ocr::Failed::Busy), "busy", Unread::Failed),
            (Err(ocr::Failed::System), "failed", Unread::Failed),
            (Err(ocr::Failed::Stopped(Stop::Budget)), "stopped", Unread::Stopped(Stop::Budget)),
        ];
        for (read, word, answer) in reads {
            let steps = Pictures { read: read.clone(), ..Pictures::plain() };
            let pictured = pictured(&steps, "notepad", LOOK, &[]);
            assert_eq!((pictured.ended(), pictured.answer()), (word, Err(answer)), "{read:?}");
            assert_eq!(steps.asked().last().map(String::as_str), Some("read 200 x 100"), "{read:?}");
        }
        let no_side = Pictures { side: None, ..Pictures::plain() };
        assert_eq!(pictured(&no_side, "notepad", LOOK, &[]).answer(), Err(Unread::Failed), "the engine's limit unread");
        assert!(!no_side.was_asked("read 200 x 100"));
    }

    // How many pixels of a grey picture of `width` x `height`, white as the fake window draws it, are other than `painted` painted over and the
    // rest white.
    fn wrongly_painted(grey: &[u8], (width, height): (u32, u32), painted: &[Rect]) -> usize {
        let shade = |x: i32, y: i32| if painted.iter().any(|rect| rect.contains((x, y))) { model::PAINTED } else { 255 };
        let (width, height) = (width.cast_signed(), height.cast_signed());
        (0..height).flat_map(|y| (0..width).map(move |x| (x, y))).filter(|&(x, y)| grey[(y * width + x) as usize] != shade(x, y)).count()
    }

    // Each password field the look listed, grown on the screen by the margin a window within its slack may be off by, is painted over in the grey
    // picture's own pixels before its text is read, at whatever size it is read; one outside the picture paints nothing, and the rest of the
    // picture is as the window drew it.
    #[test]
    fn the_looks_password_fields_are_painted_over_with_a_margin_in_the_pictures_pixels_before_it_is_read() {
        // 40 x 20 at (141, 72) on the screen, 5 more on each side, is 50 x 30 at (35, 15) of a picture of 400 x 200 over 400 x 200 at (101, 52);
        // at half that size, read so or fitted down to the side, its edges at 17.5, 42.5, 7.5 and 22.5 rounded outward: 26 x 16 at (17, 7).
        assert_eq!(PAINT_MARGIN, 5);
        let field = Rect { x: 141, y: 72, width: 40, height: 20 };
        let outside = Rect { x: 0, y: 0, width: 10, height: 10 };
        let half = Rect { x: 17, y: 7, width: 26, height: 16 };
        let sizes = [
            (Pictures { capture: Ok(white(400, 200)), ..Pictures::plain() }, (400, 200), Rect { x: 35, y: 15, width: 50, height: 30 }),
            (Pictures::plain(), (200, 100), half),
            (Pictures { capture: Ok(white(400, 200)), side: Some(200), ..Pictures::plain() }, (200, 100), half),
        ];
        for (steps, size, painted) in sizes {
            assert_eq!(pictured(&steps, "notepad", LOOK, &[field, outside]).ended(), "read");
            let (grey, width, height) = steps.given.take().expect("a picture read");
            assert_eq!((grey.len(), (width, height)), (size.0 as usize * size.1 as usize, size), "one grey byte a pixel");
            assert_eq!(wrongly_painted(&grey, size, &[painted]), 0, "{size:?}: painted over exactly where the field and its margin are");
        }
        let none = Pictures::plain();
        assert_eq!(pictured(&none, "notepad", LOOK, &[]).ended(), "read");
        assert!(none.given.take().is_some_and(|(grey, ..)| grey.iter().all(|shade| *shade == 255)), "nothing painted with no field");
    }

    // A picture paints over the password fields of its own look alone: none kept for another app's look or another look of the app, and a look
    // of another app takes the place of the one kept. With none kept for its look, nothing is pictured and the look fails.
    #[test]
    fn a_picture_paints_over_the_password_fields_of_its_own_look_alone() {
        let windows = Windows::new();
        assert_eq!(windows.secret_boxes("notepad", LOOK), None, "no look yet");
        let unpictured = windows.recognized("notepad", LOOK, &|| -> Option<Stop> { panic!("nothing pictured, so no wait") });
        assert_eq!(unpictured.err(), Some(Unread::Failed));
        let field = Rect { x: 141, y: 72, width: 40, height: 20 };
        let unread = Rect { x: 300, y: 90, width: 40, height: 20 };
        let nodes = [
            node("Edit", "To"),
            Node::secret("Edit", Some(field)),
            Node::secret("Custom", Some(unread)),
            Node { bounds: Some(SEEN), ..node("Button", "Send") },
        ];
        windows.keep_secret_boxes("notepad", LOOK, &nodes);
        assert_eq!(windows.secret_boxes("notepad", LOOK), Some(vec![field, unread]), "each one, an unread flag counted as one");
        assert_eq!(windows.secret_boxes("wordpad", LOOK), None, "another app's");
        assert_eq!(windows.secret_boxes("notepad", Frame { x: 101.0, ..LOOK }), None, "another look's");
        windows.keep_secret_boxes("wordpad", LOOK, &[]);
        assert_eq!(windows.secret_boxes("wordpad", LOOK), Some(Vec::new()));
        assert_eq!(windows.secret_boxes("notepad", LOOK), None, "the latest look's alone");
    }

    // A look with a password field it couldn't place, its own or one whose flag couldn't be read, keeps none: a picture of it would leave that
    // field as the window drew it, so none is taken and the look is `failed`, as with no look kept. With every field placed it is read.
    #[test]
    fn a_look_with_a_password_field_it_couldnt_place_takes_no_picture() {
        let windows = Windows::new();
        let field = Rect { x: 141, y: 72, width: 40, height: 20 };
        for unplaced in [Node::secret("Edit", None), Node::secret("Custom", None)] {
            windows.keep_secret_boxes("notepad", LOOK, &[node("Edit", "To"), Node::secret("Edit", Some(field)), unplaced]);
            assert_eq!(windows.secret_boxes("notepad", LOOK), None, "no field kept");
            let steps = Pictures::plain();
            let looked = windows.look_pictured(&steps, "notepad", LOOK);
            assert_eq!((looked.ended(), looked.answer()), ("failed", Err(Unread::Failed)));
            assert!(steps.asked().is_empty(), "nothing asked, nothing captured: {:?}", steps.asked());
        }
        windows.keep_secret_boxes("notepad", LOOK, &[node("Edit", "To"), Node::secret("Edit", Some(field))]);
        let steps = Pictures::plain();
        let looked = windows.look_pictured(&steps, "notepad", LOOK);
        assert_eq!((looked.ended(), looked.answer()), ("read", Ok(vec![total_placed(51.0, 47.0, 60.0, 10.0)])));
        let (grey, ..) = steps.given.take().expect("a picture read");
        assert_eq!(wrongly_painted(&grey, (200, 100), &[Rect { x: 17, y: 7, width: 26, height: 16 }]), 0, "its field painted over");
    }

    // A second look of the app at the same frame takes the place of the first's fields: a field that appeared since is painted over, and one that
    // went is not.
    #[test]
    fn a_second_look_at_the_same_frame_replaces_the_fields_kept() {
        let windows = Windows::new();
        let went = Rect { x: 141, y: 72, width: 40, height: 20 };
        // Grown, 50 x 30 at (194, 95) of a picture at the window's size, and 25 x 16 at (97, 47) of one at half of it.
        let came = Rect { x: 300, y: 152, width: 40, height: 20 };
        windows.keep_secret_boxes("notepad", LOOK, &[Node::secret("Edit", Some(went))]);
        windows.keep_secret_boxes("notepad", LOOK, &[Node::secret("Edit", Some(came))]);
        assert_eq!(windows.secret_boxes("notepad", LOOK), Some(vec![came]));
        let steps = Pictures::plain();
        assert_eq!(windows.look_pictured(&steps, "notepad", LOOK).ended(), "read");
        let (grey, ..) = steps.given.take().expect("a picture read");
        assert_eq!(wrongly_painted(&grey, (200, 100), &[Rect { x: 97, y: 47, width: 25, height: 16 }]), 0, "the field that came alone");
    }

    // What a picture was for and how it ended are logged in fixed words alone, with numbers, in one line made in one place; nothing of a picture
    // touches a disk or prints, a look's `recognize` and `outline` wait on the call's own stop, and the Ask's picture waits on none.
    #[test]
    fn a_pictures_log_line_holds_fixed_words_and_numbers_and_nothing_of_it_touches_a_disk() {
        let mut words =
            ["read", "minimized", "kept_out", "blank", "no_language", "too_large", "timed_out", "busy", "moved", "barred", "locked", "stopped", "failed"];
        let ended = [
            Ended::Moved,
            Ended::Barred,
            Ended::Locked,
            Ended::Minimized,
            Ended::KeptOut,
            Ended::Blank,
            Ended::NoLanguage,
            Ended::TooLarge,
            Ended::TimedOut,
            Ended::Busy,
            Ended::Stopped(Stop::Cancelled),
            Ended::Failed,
        ];
        let mut said: Vec<&str> = ended.into_iter().map(|ended| Pictured::none(ended).ended()).collect();
        said.push(Pictured { lines: Ok(Vec::new()), width: 1, height: 1 }.ended());
        said.sort_unstable();
        words.sort_unstable();
        assert_eq!(said, words, "each way it ends has a word of its own, from the fixed list");
        let mut snapped: Vec<&str> = ended.into_iter().map(|ended| Snapshot::none(ended).ended()).collect();
        let part = Cropped::cut(&white(2, 2), Rect { x: 0, y: 0, width: 1, height: 1 }, (0, 0)).ok_or(Ended::Failed);
        snapped.push(Snapshot { part, width: 2, height: 2 }.ended());
        snapped.sort_unstable();
        assert_eq!(snapped, words, "an Ask's picture ends in the same words");
        assert_eq!([Purpose::Look, Purpose::Ask].map(Purpose::word), ["look", "ask"], "what it was for, in a fixed word");
        let code = include_str!("mod.rs").split("#[cfg(test)]").next().expect("the module's code");
        let item = |start: &str| code.split(start).nth(1).and_then(|rest| rest.split("\n}\n").next()).unwrap_or_else(|| panic!("{start}"));
        let method = |start: &str| code.split(start).nth(1).and_then(|rest| rest.split("\n    }\n").next()).unwrap_or_else(|| panic!("{start}"));
        let logged = item("fn logged(");
        assert!(logged.contains(r#"log::event_words("hands.picture", &[("for", purpose.word()), ("ended", ended)], &fields);"#), "{logged}");
        assert_eq!(code.matches("\"hands.picture\"").count(), 1, "one line, made in one place");
        assert!(method("    fn recognized(&self").contains("logged(Purpose::Look, pictured.ended(), "), "a look's line says it is a look's");
        assert!(item("fn asked<").contains("logged(Purpose::Ask, snapshot.ended(), "), "an Ask's line says it is an Ask's");
        assert_eq!(code.matches("logged(Purpose::").count(), 2, "one line for each picture, made where it ends");
        assert!(method("    fn recognize(&self").ends_with("self.recognized(app, window, &|| started.stopped())"));
        assert!(method("    fn recognized(&self").contains("self.look_pictured(&Picture { windows: self, stop }, app, frame);"), "its own look's fields");
        assert!(method("    fn outline(&self").ends_with("self.outlined(app, &|| started.stopped())"));
        assert!(method("    fn ask(&self").ends_with("asked(&Picture { windows: self, stop: &|| None }, ask, |part| ask::show(ask, presses, part))"));
        let outlined = method("    fn outlined(&self");
        let kept = outlined.find("self.keep_secret_boxes(app, frame, &walked.nodes);").expect("the look's password fields kept");
        assert!(outlined.find("if let Some(stopped) = stop()").is_some_and(|stopped| stopped < kept), "never a look cut short by a stop");
        let picture = [
            method("    fn recognize(&self"),
            method("    fn recognized(&self"),
            method("    fn look_pictured<"),
            method("    fn keep_secret_boxes(&self"),
            method("    fn secret_boxes(&self"),
            item("impl Picturing for Picture<'_> {"),
            item("fn pictured<"),
            item("fn taken<"),
            item("fn read_from<"),
            item("fn in_window("),
            method("    fn ask(&self"),
            item("fn asked<"),
            item("fn snapshot<"),
            item("fn aimed<"),
            item("fn part_around("),
            logged,
        ];
        for body in picture {
            for never in ["fs::", "File", "Path", "println!", "eprintln!", "dbg!", "format!", "log::event("] {
                assert!(!body.contains(never), "{never} in {body}");
            }
        }
    }

    /// A window of 1000 x 600 as its look saw it, and the screen's rectangle a picture of it covers, a pixel across and two down from it. Its
    /// element e4 is 40 x 20 at (501, 352), whose middle, (521, 362) on the screen, is (420, 310) of a picture at the window's size.
    const WIDE_LOOK: Frame = Frame { x: 100.0, y: 50.0, width: 1000.0, height: 600.0 };
    const WIDE_SEEN: Rect = Rect { x: 100, y: 50, width: 1000, height: 600 };
    const WIDE_COVERS: Rect = Rect { x: 101, y: 52, width: 1000, height: 600 };
    const E4: Rect = Rect { x: 501, y: 352, width: 40, height: 20 };

    /// A drawing of `width` x `height` over `covers` whose every pixel says where it is (blue and green the low bytes of x and y, red their
    /// high bits), so a part cut from anywhere else is told apart.
    fn shaded(width: u32, height: u32, covers: Rect) -> Shot {
        let pixel = |x: u32, y: u32| [x as u8, y as u8, ((x >> 8) | ((y >> 8) << 4)) as u8, 0xFF];
        Shot { bgra: (0..height).flat_map(|y| (0..width).flat_map(move |x| pixel(x, y))).collect(), width, height, covers }
    }

    /// The steps of a picture for a click's Ask in that window, drawn at its size at `dpi`.
    fn aiming(dpi: u32) -> Pictures {
        let capture = Ok(shaded(1000, 600, WIDE_COVERS));
        Pictures { look: Some(WIDE_LOOK), element: Some(E4), place: [Some(WIDE_SEEN); 2], capture, dpi, ..Pictures::plain() }
    }

    /// A click's Ask in Notepad, showing where `aim` lands, or with no crop.
    fn click_ask(aim: Option<Aim>) -> AskSpec {
        let args = match &aim {
            Some(Aim::Point(x, y)) => json!({"app": "notepad", "x": x, "y": y}),
            _ => json!({"app": "notepad", "ref": "e4"}),
        };
        let spec = AskSpec::of("click", &args, Named { app: "Notepad", ..Named::default() }, None, None).expect("a click's Ask");
        match aim {
            Some(aim) => spec.with_crop(Crop { app: String::from("notepad"), aim }),
            None => spec,
        }
    }

    /// The part of `shot` a test expects, which must be one.
    fn cut_from(shot: &Shot, part: Rect, click: (i32, i32)) -> Option<Cropped> {
        Some(Cropped::cut(shot, part, click).expect("a part inside the picture"))
    }

    /// The part a click's Ask was shown with, `None` inside for none; the Ask must show.
    fn shown_with(steps: &Pictures, spec: &AskSpec) -> Option<Cropped> {
        let mut shown = None;
        let answered = asked(steps, spec, |part| {
            shown = Some(part);
            Some(())
        });
        assert_eq!(answered, Some(()), "the Ask's own answer is given back");
        shown.expect("the Ask is shown")
    }

    // A click's Ask shows the part of the window around where the click lands, aimed as the click aims: a ref at the middle of its element where
    // it is now, a point at the look's point. Each step of the picture is asked in a look's order, and the window's scale last, for the cut.
    #[test]
    fn a_clicks_ask_shows_the_part_around_its_elements_middle_or_the_looks_point() {
        let shot = shaded(1000, 600, WIDE_COVERS);
        let by_ref = aiming(96);
        let part = shown_with(&by_ref, &click_ask(Some(Aim::Ref(String::from("e4")))));
        assert_eq!(part, cut_from(&shot, Rect { x: 220, y: 225, width: 400, height: 170 }, (420, 310)), "the click in the part's middle");
        let order =
            ["look notepad", "element notepad e4", "window notepad", "place 7", "locked", "barred 7", "minimized 7", "capture 7", "locked", "place 7", "dpi 7"];
        assert_eq!(by_ref.asked(), order);
        // (300, 100) of the look at (100, 50) is (400, 150) on the screen, (299, 98) of the picture.
        let by_point = aiming(96);
        let part = shown_with(&by_point, &click_ask(Some(Aim::Point(300, 100))));
        assert_eq!(part, cut_from(&shot, Rect { x: 99, y: 13, width: 400, height: 170 }, (299, 98)), "the look's point");
        assert!(by_point.was_asked("look notepad") && !by_point.was_asked("element notepad e4"), "a point names no element");
    }

    // The part is the Ask's room at the window's own scale, in the picture's pixels, moved inward to stay inside the picture and no larger than
    // it, and the click's place in it is the pixel it lands on: at 100% and 150%, and for a window drawn at 96 dots an inch on a display at 150%.
    #[test]
    fn the_part_is_cut_around_the_click_at_the_windows_own_scale() {
        let ask = click_ask(Some(Aim::Ref(String::from("e4"))));
        let wide = shaded(1000, 600, WIDE_COVERS);
        // At 150%: 600 x 255 around (420, 310), its top at 182.5 rounded to 183, so the click is 127 below it.
        assert_eq!(shown_with(&aiming(144), &ask), cut_from(&wide, Rect { x: 120, y: 183, width: 600, height: 255 }, (420, 310)), "150%");
        // A click near the top right corner at 150%, (950, 20) of the picture: the part moved inward, the click off its middle.
        let corner = Pictures { element: Some(Rect { x: 1041, y: 62, width: 20, height: 20 }), ..aiming(144) };
        assert_eq!(shown_with(&corner, &ask), cut_from(&wide, Rect { x: 400, y: 0, width: 600, height: 255 }, (950, 20)), "kept inside");
        // A window not aware of the display's scale, 1500 x 900 on the screen and drawn at 1000 x 600: (731, 517) is (420, 310) of its picture.
        let unaware_covers = Rect { width: 1500, height: 900, ..WIDE_COVERS };
        let unaware = Pictures {
            look: Some(Frame { width: 1500.0, height: 900.0, ..WIDE_LOOK }),
            place: [Some(Rect { width: 1500, height: 900, ..WIDE_SEEN }); 2],
            element: Some(Rect { x: 721, y: 507, width: 20, height: 20 }),
            capture: Ok(shaded(1000, 600, unaware_covers)),
            ..aiming(96)
        };
        let drawn = shaded(1000, 600, unaware_covers);
        assert_eq!(shown_with(&unaware, &ask), cut_from(&drawn, Rect { x: 220, y: 225, width: 400, height: 170 }, (420, 310)), "drawn smaller");
        // A window smaller than the part: all of it, the click where it lands.
        let small = Pictures {
            look: Some(Frame { width: 300.0, height: 100.0, ..WIDE_LOOK }),
            place: [Some(Rect { width: 300, height: 100, ..WIDE_SEEN }); 2],
            element: Some(Rect { x: 241, y: 92, width: 20, height: 20 }),
            capture: Ok(shaded(300, 100, Rect { width: 300, height: 100, ..WIDE_COVERS })),
            ..aiming(96)
        };
        let whole = shaded(300, 100, Rect { width: 300, height: 100, ..WIDE_COVERS });
        assert_eq!(shown_with(&small, &ask), cut_from(&whole, Rect { x: 0, y: 0, width: 300, height: 100 }, (150, 50)), "a small window, whole");
    }

    // Whatever keeps the picture from coming, the Ask still shows, without a part: no picture is never a refusal. A stale ref, no look, a window
    // gone or moved, a locked screen, a barred process and a minimized window are found before any pixel is asked for, and nothing is captured;
    // a window moved while it drew is found once the pixels came, and its part is not shown.
    #[test]
    fn an_ask_whose_picture_fails_any_way_still_shows_without_a_part() {
        let ask = click_ask(Some(Aim::Ref(String::from("e4"))));
        let crop = ask.crop().expect("a crop").clone();
        let ways: [(&str, Pictures, &str, bool); 15] = [
            ("a stale ref", Pictures { element: None, ..aiming(96) }, "failed", false),
            ("no look", Pictures { look: None, ..aiming(96) }, "failed", false),
            ("the window gone", Pictures { window: None, ..aiming(96) }, "moved", false),
            ("the window moved", Pictures { place: [Some(Rect { x: 103, ..WIDE_SEEN }); 2], ..aiming(96) }, "moved", false),
            ("moved while it drew", Pictures { place: [Some(WIDE_SEEN), Some(Rect { x: 103, ..WIDE_SEEN })], ..aiming(96) }, "moved", true),
            ("locked before", Pictures { locked: [true, false], ..aiming(96) }, "locked", false),
            ("a barred process", Pictures { barred: true, ..aiming(96) }, "barred", false),
            ("a minimized window", Pictures { minimized: true, ..aiming(96) }, "minimized", false),
            ("kept out", Pictures { capture: Err(capture::Failed::KeptOut), ..aiming(96) }, "kept_out", true),
            ("a blank drawing", Pictures { capture: Err(capture::Failed::Blank), ..aiming(96) }, "blank", true),
            ("a time-out", Pictures { capture: Err(capture::Failed::TimedOut), ..aiming(96) }, "timed_out", true),
            ("a busy capture", Pictures { capture: Err(capture::Failed::Busy), ..aiming(96) }, "busy", true),
            ("locked once the pixels came", Pictures { locked: [false, true], ..aiming(96) }, "locked", true),
            ("a click outside the picture", Pictures { element: Some(Rect { x: 1200, ..E4 }), ..aiming(96) }, "failed", true),
            ("the system failing", Pictures { capture: Err(capture::Failed::Surface), ..aiming(96) }, "failed", true),
        ];
        for (way, steps, word, captured) in ways {
            assert_eq!(shown_with(&steps, &ask), None, "{way}: shown without a part");
            assert_eq!(steps.was_asked("capture 7"), captured, "{way}: captured or not");
            let again = Pictures { asked: RefCell::default(), given: RefCell::default(), ..steps };
            assert_eq!(snapshot(&again, &crop).ended(), word, "{way}: logged as");
        }
    }

    // An Ask whose spec carries no crop takes no picture: no look is read, no window found, nothing captured, and it shows as it is.
    #[test]
    fn an_ask_with_no_crop_takes_no_picture() {
        let steps = aiming(96);
        assert_eq!(shown_with(&steps, &click_ask(None)), None);
        assert!(steps.asked().is_empty(), "nothing asked: {:?}", steps.asked());
    }

    /// A Character Map of the test's own, ended however the test ends.
    struct CharacterMap(std::process::Child);

    impl Drop for CharacterMap {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    // These tests need a desktop that is open to the user: a locked session (a runner with nobody signed in at the console) shows no window to
    // a program and refuses every picture, so there they say so and pass. At a desk they run in full.
    fn desktop_open() -> bool {
        let open = !system::locked();
        if !open {
            eprintln!("skipped: this desktop is locked");
        }
        open
    }

    // A Character Map of the test's own, and its window once it shows one.
    fn character_map() -> (CharacterMap, TopWindow) {
        let folder = apps::windows_folder().expect("the Windows folder");
        let started = CharacterMap(std::process::Command::new(apps::system_form(&format!("{folder}/System32/charmap.exe"))).spawn().expect("Character Map"));
        let pid = started.0.id();
        let window = (0..50)
            .find_map(|_| {
                std::thread::sleep(Duration::from_millis(100));
                system::top_windows().into_iter().find(|window| window.pid == pid)
            })
            .expect("its window");
        (started, window)
    }

    // A look of `app` and the text in a picture of its window, as `look --ocr` asks for them, made again for up to 10 s while the window may still
    // be drawing itself (no line yet, or a drawing of nothing) or another test's picture or recognition holds the one at a time.
    fn looked_with_text(windows: &Windows, app: &str) -> (Outline, Result<Vec<Recognized>, Unread>) {
        let until = Instant::now() + Duration::from_secs(10);
        loop {
            let look = windows.outlined(app, &|| None).expect("a look of the window");
            let read = windows.recognized(app, look.frame, &|| None);
            let again = matches!(read, Err(Unread::Failed | Unread::NoPicture(Unpictured::KeptOut))) || read.as_ref().is_ok_and(Vec::is_empty);
            if !again || Instant::now() >= until {
                return (look, read);
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }

    // A look with `ocr` of a Character Map of the test's own gives its elements, then the header of the text recognized in a picture of its window
    // and at least one line, a line that reads as an element's name placed inside that element. On a PC with no language for text recognition it
    // passes saying so, unless SYLO_TEST_OCR says this one has one. Nothing read, and no title, is in what a failure prints.
    #[test]
    fn a_look_with_ocr_reads_the_text_of_a_window_where_its_elements_are() {
        if !desktop_open() {
            return;
        }
        let (_started, window) = character_map();
        let app = model::app_id(&window.exe);
        let windows = Windows::new();
        let (look, read) = looked_with_text(&windows, &app);
        if read == Err(Unread::NoPicture(Unpictured::NoLanguage)) {
            assert!(std::env::var_os("SYLO_TEST_OCR").is_none(), "SYLO_TEST_OCR is set, and this PC has no language for text recognition");
            eprintln!("no language for text recognition on this PC: not read");
            return;
        }
        let lines = match read {
            Ok(lines) => lines,
            Err(why) => panic!("no line read: {why:?}"),
        };
        let mut text = outline::text(look.frame, &look.elements, look.more, None);
        outline::add_recognized(&mut text, &lines);
        let said = text.finish();
        let header = "\nText recognized in a picture of the window, each line with the middle of its place and its size:\n";
        assert!(said.starts_with("Window: ") && said.contains("\ne1 "), "the window's size and its elements first");
        let quoted = said.split_once(header).map(|(_, after)| after.lines().filter(|line| line.starts_with('"')).count());
        assert!(quoted.is_some_and(|count| count >= 1), "the header and at least one line after it: {quoted:?}");
        // Words alone, in lower case: a label's colon or a doubled space is no part of what it says.
        let plain = |text: &str| text.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ");
        let now = Windows::clock();
        let named: Vec<(String, Rect)> = (1..=look.elements.len())
            .filter_map(|number| {
                let name = look.elements[number - 1].texts.as_ref().map(|texts| plain(&texts.title)).filter(|name| name.chars().count() >= 3)?;
                Some((name, windows.referred(&app, &format!("e{number}"), now).ok()?.bounds()?))
            })
            .collect();
        // A field named by its label shares the label's name: a line is placed right when it is inside one element of its name.
        let (mut matched, mut inside) = (0, 0);
        for line in &lines {
            let bounds: Vec<Rect> = named.iter().filter(|(name, _)| *name == plain(&line.text)).map(|(_, bounds)| *bounds).collect();
            if bounds.is_empty() {
                continue;
            }
            matched += 1;
            let at = pixels_of(Frame { x: look.frame.x + line.x, y: look.frame.y + line.y, width: 0.0, height: 0.0 }).expect("a point");
            inside += usize::from(bounds.iter().any(|bounds| bounds.contains((at.x, at.y))));
        }
        eprintln!("{} elements, {} lines read, {matched} read as an element's name, {inside} of them inside one", look.elements.len(), lines.len());
        assert!(matched >= 1 && inside == matched, "each line read as an element's name lands inside one: {matched} matched, {inside} inside");
    }
}
