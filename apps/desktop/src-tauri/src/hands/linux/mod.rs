//! The Linux hands (docs/architecture/linux-wayland-hands.md): the same reads and ops as `macos`, on the OS's own primitives. The tree is
//! AT-SPI (`atspi`), input is XTEST and pictures are XGetImage (`x11`), and nothing needs a permission on X11. On Wayland a program has no
//! global input or capture, so the adapter reaches only the windows an X server shows (XWayland) and answers a native Wayland window, and
//! a session with no X display at all, with the reason and nothing done (`session`).
//!
//! The primitives (`session`, `keymap`, `idle`, `tree`, `png`, `apps`, `x11`, `atspi`) use the standard library's types alone, so they build
//! and are tested in a scratch crate on a machine with no GTK headers. This file adapts them to the host's portable types (`outline`,
//! `input`, `commands::Native`), the way `macos/mod.rs` adapts the Mac's. What it does not wire: the host's connection to your Sylo
//! (`driver::System`: the web socket, the link and the sign-in) and the Ask window (`ask` answers that it can't be shown, so a call that
//! needs a yes is not let through): the doc says what each needs.

// Nothing calls the adapter until the host's connection is wired, and the primitives it doesn't use yet are the next lanes' (portals).
#![allow(dead_code)]

pub mod apps;
pub mod atspi;
pub mod idle;
pub mod keymap;
pub mod png;
mod proc;
pub mod session;
pub mod tree;
pub mod x11;

use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value};

use super::commands::{App, Confirm, Confirmation, Native, Outline, Pane, Permissions, Picked, Prompt, Status, Unread};
use super::exec::{Panel, Presses, Seen, Started};
use super::gate::AskSpec;
use super::input::{self, Acted, Input, Inside, NotActed, Spot};
use super::ops::{Code, Op, Target};
use super::outline::{self, Frame, Refs, Texts};
use super::policy::Facts;
use super::queue::Stop;
use super::redact;
use super::sensitive;
use atspi::{Atspi, Handle};
use session::{Reach, Session};
use tree::{Info, Limits, Rect};
use x11::{Button, WindowInfo, X11};

/// How far, in pixels, a window may sit from where its look saw it and still be where the look's points are measured from.
const SLACK: f64 = 2.0;
/// How long the person's own use of the computer keeps the hands' events waiting (the Mac's 1.5 s).
const PERSON_WINDOW_MS: u64 = 1_500;
/// How long a look walks the tree, at most.
const WALK_TIME: Duration = Duration::from_secs(8);
/// How long an app gets to answer AT-SPI once the accessibility flag is turned on, and how long one gets to start.
const SETTLE: Duration = Duration::from_millis(900);
const START_WAIT: Duration = Duration::from_secs(10);
/// How many layers of layout-only containers one step of a look sees through.
const PASS_THROUGH_DEPTH: usize = 8;
/// The most characters one run of typing posts between two commit points.
const TYPE_RUN: usize = 8;

const fn stopped_code(stop: Stop) -> Code {
    match stop {
        Stop::Cancelled => Code::Cancelled,
        Stop::Paused => Code::Paused,
        Stop::Budget => Code::Budget,
    }
}

fn obscured() -> NotActed {
    NotActed::before_anything(Code::Obscured)
}

fn failed() -> NotActed {
    NotActed::before_anything(Code::Failed)
}

// The hands can't reach anything here: the op is refused with the reason and nothing is done.
fn unreachable_here(reason: &'static str) -> NotActed {
    NotActed { code: Code::Unsupported, detail: Some(reason), started: false }
}

fn moved(seen: Frame, now: Frame) -> bool {
    let off = |a: f64, b: f64| (a - b).abs() > SLACK;
    off(seen.x, now.x) || off(seen.y, now.y) || off(seen.width, now.width) || off(seen.height, now.height)
}

fn frame_of(rect: Rect) -> Frame {
    Frame { x: f64::from(rect.x), y: f64::from(rect.y), width: f64::from(rect.width), height: f64::from(rect.height) }
}

// A point in screen pixels, from the portable look's points (which on Linux are pixels).
fn pixel(point: (f64, f64)) -> (i32, i32) {
    (point.0.round().clamp(-100_000.0, 100_000.0) as i32, point.1.round().clamp(-100_000.0, 100_000.0) as i32)
}

// What the floors read of an element: whether it is a button, and its label. A password field's label is never read.
fn floor_element(info: &Info) -> sensitive::Element {
    let label = if info.is_password() { String::new() } else { format!("{} {}", info.name, info.description).trim().to_string() };
    sensitive::Element { button: info.is_button(), label }
}

// The modifiers of a chord as X11's keys. The Mac's command key is the one a shortcut's other systems call Control; Option is Alt.
fn mods_of(modifiers: super::keys::Modifiers) -> keymap::Mods {
    use super::keys::Modifiers;
    keymap::Mods {
        ctrl: modifiers.contains(Modifiers::CTRL) || modifiers.contains(Modifiers::CMD),
        alt: modifiers.contains(Modifiers::OPT),
        shift: modifiers.contains(Modifiers::SHIFT),
        logo: false,
    }
}

/// The app a call works in: its process and its front window.
struct Found {
    pid: u32,
    window: WindowInfo,
}

/// The hands on Linux.
pub struct Linux {
    session: Session,
    home: Option<String>,
    folders: Vec<PathBuf>,
    own_pid: u32,
    x: Mutex<Option<X11>>,
    refs: Mutex<Refs<Handle>>,
    /// The accessibility flag was checked (and turned on if it was off) by this run.
    flagged: AtomicBool,
    /// When the hands last posted an event, in milliseconds since 1970; 0 before the first.
    last_own: AtomicU64,
}

impl Default for Linux {
    fn default() -> Self {
        Self::new()
    }
}

impl Linux {
    pub fn new() -> Self {
        let get = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
        let home = get("HOME");
        Self {
            session: Session::current(),
            folders: apps::folders(get("XDG_DATA_HOME").as_deref(), get("XDG_DATA_DIRS").as_deref(), home.as_deref()),
            home,
            own_pid: std::process::id(),
            x: Mutex::new(None),
            refs: Mutex::new(Refs::default()),
            flagged: AtomicBool::new(false),
            last_own: AtomicU64::new(0),
        }
    }

    fn now_ms(&self) -> u64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX))
    }

    /// Why nothing here can be reached, or `None` when something can.
    pub fn unavailable(&self) -> Option<&'static str> {
        match self.session.reach() {
            Reach::Unavailable(reason) => Some(reason),
            Reach::Full | Reach::XClientsOnly => None,
        }
    }

    // Runs `work` on the connection to the X display, opened on first use; `None` when it can't be opened.
    fn with_x<T>(&self, work: impl FnOnce(&mut X11) -> T) -> Option<T> {
        let mut slot = self.x.lock().unwrap_or_else(PoisonError::into_inner);
        if slot.is_none() {
            *slot = X11::open(self.session.display.as_deref()).ok();
        }
        slot.as_mut().map(work)
    }

    fn atspi(&self) -> Option<Atspi> {
        self.flag();
        Atspi::open().ok()
    }

    // The session's accessibility flag, turned on the first time the hands read or press something in an app (never at startup), and the
    // apps given a moment to answer with their whole window when it was off.
    fn flag(&self) {
        if self.flagged.swap(true, Ordering::SeqCst) {
            return;
        }
        let was_on = atspi::accessibility_enabled() == Some(true);
        if !was_on && atspi::enable_accessibility() {
            thread::sleep(SETTLE);
        }
    }

    fn entry(&self, id: &str) -> Option<apps::Entry> {
        apps::entry(&self.folders, id)
    }

    // The process and the front window of the app `id`, from the X server's windows: the focused one, else the topmost that is showing.
    fn find(&self, id: &str) -> Option<Found> {
        let entry = self.entry(id);
        let windows = self.with_x(|x| x.windows())?;
        let belongs = |window: &WindowInfo| {
            let pid = window.pid?;
            let program = std::fs::read_link(format!("/proc/{pid}/exe")).ok().and_then(|path| path.file_name().map(|name| name.to_string_lossy().into_owned()));
            let running = apps::Running { instance: &window.instance, class: &window.class, program: program.as_deref() };
            apps::belongs(id, entry.as_ref(), &running).then_some(pid)
        };
        let mut mine: Vec<(u32, WindowInfo)> = windows.into_iter().rev().filter_map(|window| belongs(&window).map(|pid| (pid, window))).collect();
        mine.sort_by_key(|(_, window)| (!window.focused, window.hidden));
        mine.into_iter().next().map(|(pid, window)| Found { pid, window })
    }

    // The installed app a call works in (rule 16): the op's fixed app, or the one its `app` argument names by its id or else the only one by
    // that name, or a running window's class. Gives the id the policy knows it by and the name shown for it.
    fn target(&self, op: &Op, args: &Map<String, Value>) -> Option<(String, String)> {
        let id = match op.target {
            Target::Fixed(id) => String::from(id),
            Target::AppArg => self.resolve(args.get("app")?.as_str()?)?,
            Target::AppOrBrowser => match (args.get("app").and_then(Value::as_str), args.get("url")) {
                (Some(named), None) => self.resolve(named)?,
                (None, Some(_)) => self.browser()?,
                _ => return None,
            },
            Target::None | Target::Browser | Target::Folders => return None,
        };
        let entry = self.entry(&id);
        let own = self.find(&id).is_some_and(|found| found.pid == self.own_pid);
        let name = entry.as_ref().map(|entry| entry.name.clone()).filter(|name| !name.is_empty()).unwrap_or_else(|| id.clone());
        let known = if own || id.to_lowercase().contains("sylo") {
            String::from(apps::OWN_APP)
        } else {
            apps::policy_id(&id, &entry.as_ref().map(|entry| vec![entry.program.as_str(), entry.wm_class.as_str()]).unwrap_or_default())
        };
        Some((known, redact::one_line(&name, 64)))
    }

    // The id an `app` argument names: an installed app's desktop id, else the id of the only installed app with that name, else the class of a
    // running window.
    fn resolve(&self, named: &str) -> Option<String> {
        if self.entry(named).is_some() || self.find(named).is_some() {
            return Some(String::from(named.trim_end_matches(".desktop")));
        }
        let wanted = named.to_lowercase();
        let mut found: Vec<String> =
            apps::installed(&self.folders).into_values().filter(|entry| entry.name.to_lowercase() == wanted).map(|entry| entry.id).collect();
        found.pop().filter(|_| found.is_empty())
    }

    // The default browser's id, as the portable policy's lists spell the browsers it knows.
    fn browser(&self) -> Option<String> {
        let out = proc::run("xdg-settings", &["get", "default-web-browser"], Duration::from_secs(2))?;
        let id = out.trim().trim_end_matches(".desktop").to_string();
        let known = match id.to_lowercase().as_str() {
            "firefox" | "org.mozilla.firefox" => "org.mozilla.firefox",
            "google-chrome" | "com.google.chrome" => "com.google.Chrome",
            "brave-browser" | "com.brave.browser" => "com.brave.Browser",
            "microsoft-edge" | "com.microsoft.edge" => "com.microsoft.edgemac",
            _ => return (!id.is_empty()).then_some(id),
        };
        Some(String::from(known))
    }

    // Whether the screen is locked: logind's hint, or the desktop's screen saver. Unreadable counts as unlocked: a plain X session (Xvfb, a
    // window manager alone) has neither, and a locker that sets neither is caught by the window check (`Obscured`).
    fn locked(&self) -> bool {
        let session = std::env::var("XDG_SESSION_ID").ok().filter(|id| !id.is_empty());
        let hinted = session
            .as_deref()
            .and_then(|id| proc::run("loginctl", &["show-session", id, "-p", "LockedHint", "--value"], Duration::from_secs(1)))
            .is_some_and(|out| out.trim() == "yes");
        hinted
            || proc::run(
                "gdbus",
                &[
                    "call",
                    "--session",
                    "--dest",
                    "org.gnome.ScreenSaver",
                    "--object-path",
                    "/org/gnome/ScreenSaver",
                    "--method",
                    "org.gnome.ScreenSaver.GetActive",
                ],
                Duration::from_secs(1),
            )
            .is_some_and(|out| out.contains("true"))
    }

    // The window of AT-SPI that is the X window `found`: the one whose rectangle is nearest to it, else the active one, else the first.
    fn accessible_window(&self, at: &Atspi, found: &Found) -> Option<(Handle, Info)> {
        let app = at.applications().into_iter().find(|app| app.pid == Some(found.pid))?;
        let windows = at.windows(&app.handle);
        let target = found.window.frame;
        let distance = |info: &Info| {
            info.bounds.map_or(i64::MAX, |b| {
                i64::from((b.x - target.x).abs() + (b.y - target.y).abs() + (b.width - target.width).abs() + (b.height - target.height).abs())
            })
        };
        let best = windows.iter().enumerate().min_by_key(|(_, (_, info))| distance(info)).map(|(index, _)| index);
        let active = windows.iter().position(|(_, info)| info.states.active);
        let at_index = best.filter(|index| distance(&windows[*index].1) < 64).or(active).or_else(|| (!windows.is_empty()).then_some(0))?;
        windows.into_iter().nth(at_index)
    }

    // The element of the app's latest look that a number names, or `stale_ref`.
    fn referred(&self, app: &str, reference: &str, now: u64) -> Result<Handle, NotActed> {
        self.refs.lock().unwrap_or_else(PoisonError::into_inner).get(app, reference, now).cloned().map_err(NotActed::before_anything)
    }

    fn look_frame(&self, app: &str, now: u64) -> Result<Frame, NotActed> {
        self.refs.lock().unwrap_or_else(PoisonError::into_inner).frame(app, now).map_err(NotActed::before_anything)
    }

    // The deepest element of the window that has the keyboard focus.
    fn focused_in(&self, at: &Atspi, window: &Handle, stop: &dyn Fn() -> bool) -> Option<(Handle, Info)> {
        let walked = tree::walk(at, window, Limits::DEFAULT, stop);
        walked.nodes.into_iter().zip(walked.handles).filter(|(plain, _)| plain.info.states.focused).map(|(plain, handle)| (handle, plain.info)).next_back()
    }

    // The window's default button, which Return presses when the focus isn't on a button.
    fn default_button(&self, at: &Atspi, window: &Handle, stop: &dyn Fn() -> bool) -> Option<Info> {
        let walked = tree::walk(at, window, Limits::DEFAULT, stop);
        walked.nodes.into_iter().map(|plain| plain.info).find(|info| info.states.default_button && info.is_button())
    }

    // Before every event: the person must not be using the computer, and the single entry must let it go.
    fn step(&self, started: &Started<'_>, acted: bool) -> Result<(), NotActed> {
        let now = self.now_ms();
        let idle = self.with_x(|x| x.idle_ms(now));
        let own = Some(self.last_own.load(Ordering::SeqCst)).filter(|at| *at > 0);
        if idle.is_some_and(|idle| idle::person_active(now, idle, own, PERSON_WINDOW_MS)) {
            return Err(NotActed { code: Code::PersonActive, detail: None, started: acted });
        }
        started.before_event().map_err(|code| NotActed { code, detail: None, started: acted })
    }

    fn posted(&self) {
        self.last_own.store(self.now_ms(), Ordering::SeqCst);
    }

    // A point is clicked or scrolled only inside the target window, and only where that window is the one in front.
    fn may_reach(&self, found: &Found, window: Frame, point: (f64, f64)) -> Result<(), NotActed> {
        let (x, y) = pixel(point);
        let ours = input::within(window, point) && self.with_x(|connection| connection.window_at(x, y)).flatten().is_some_and(|top| top.pid == Some(found.pid));
        if ours { Ok(()) } else { Err(NotActed::before_anything(Code::Obscured)) }
    }

    // Gives the target's window the keyboard, and checks it has it: keys go to whichever window has the focus.
    fn ensure_active(&self, found: &Found) -> Result<(), NotActed> {
        let has = |this: &Self| {
            this.with_x(|x| x.active_window().and_then(|id| x.windows().into_iter().find(|window| window.id == id)))
                .flatten()
                .is_some_and(|window| window.pid == Some(found.pid))
        };
        if has(self) {
            return Ok(());
        }
        self.with_x(|x| x.activate(found.window.id)).ok_or_else(obscured)?.map_err(|_| obscured())?;
        thread::sleep(Duration::from_millis(200));
        if has(self) { Ok(()) } else { Err(obscured()) }
    }

    fn start_app(&self, started: &Started<'_>, id: &str) -> bool {
        if let Some(found) = self.find(id) {
            return self.with_x(|x| x.activate(found.window.id)).is_some_and(|done| done.is_ok());
        }
        let entry = self.entry(id);
        let path = self.folders.iter().map(|folder| folder.join(format!("{id}.desktop"))).find(|path| path.is_file());
        let mut launches: Vec<(String, Vec<String>)> = vec![(String::from("gtk-launch"), vec![String::from(id)])];
        if let Some(path) = path {
            launches.push((String::from("gio"), vec![String::from("launch"), path.to_string_lossy().into_owned()]));
        }
        if let Some(entry) = &entry {
            launches.push((entry.program.clone(), Vec::new()));
        }
        for (program, arguments) in launches {
            let Ok(mut child) = Command::new(&program).args(&arguments).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() else {
                continue;
            };
            // The launchers exit once the app is started; an app run directly keeps running, and is waited for only until a window shows.
            if program == entry.as_ref().map_or("", |entry| entry.program.as_str()) {
                break;
            }
            if started.wait(&mut child).is_ok_and(|status| status.success()) {
                break;
            }
        }
        let until = Instant::now() + START_WAIT;
        while Instant::now() < until && started.stopped().is_none() {
            if self.find(id).is_some() {
                return true;
            }
            thread::sleep(Duration::from_millis(200));
        }
        false
    }
}

// The portable look's walk over AT-SPI: the roles as the Mac writes them, so a password field is `AXSecureTextField` and is read no further.
struct Walker(Atspi);

impl outline::Tree for Walker {
    type Node = Handle;

    fn role(&self, node: &Handle) -> Option<(String, String)> {
        let (name, id) = self.0.role(node);
        if name.is_empty() && id == 0 { None } else { Some((tree::ax_role(&name, id), String::new())) }
    }

    fn texts(&self, node: &Handle) -> Texts {
        let (_, id) = self.0.role(node);
        let text_role = matches!(
            id,
            tree::role::ENTRY | tree::role::TEXT | tree::role::PARAGRAPH | tree::role::TERMINAL | tree::role::SPIN_BUTTON | tree::role::DOCUMENT_FRAME
        );
        // A check box and its kin say whether they are on, as the Mac's value does.
        let toggle = matches!(id, 7 | 8 | 44 | 45 | 62);
        let value = if text_role {
            self.0.text(node)
        } else if toggle {
            Some(String::from(if self.0.states(node).checked { "1" } else { "0" }))
        } else {
            None
        };
        Texts { title: self.0.name(node).unwrap_or_default(), description: self.0.description(node).unwrap_or_default(), value }
    }

    // Layout-only containers are skipped over (`tree::flatten`), so GTK4's several layers per widget don't spend the look's depth and count.
    fn children(&self, node: &Handle, most: usize) -> Vec<Handle> {
        tree::flatten(&self.0, node, most, PASS_THROUGH_DEPTH)
    }
}

impl Native for Linux {
    // Nothing is granted on Linux: X11 has no permission to ask for. Accessibility and the screen are reachable (`Granted`, nothing to grant)
    // where a session lets the hands in, and not (`NotGranted`, with `unavailable` giving why) on Wayland with no X display; the Mac's other
    // permissions don't exist here, which `Unknown` says.
    fn permissions(&self) -> Permissions {
        let reachable = if self.unavailable().is_none() { Status::Granted } else { Status::NotGranted };
        Permissions { accessibility: reachable, screen_recording: reachable, ..Permissions::default() }
    }

    fn apps(&self, apps: &[String]) -> Vec<Option<App>> {
        apps.iter()
            .map(|id| self.entry(id).filter(|entry| !entry.name.is_empty()).map(|entry| App { name: redact::one_line(&entry.name, 64), icon: None }))
            .collect()
    }

    fn folder_name(&self, root: &str) -> Option<String> {
        std::path::Path::new(root).file_name().map(|name| name.to_string_lossy().into_owned())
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

    fn confirm(&self, _confirmation: &Confirmation) -> Confirm {
        Confirm::Closed
    }

    fn pick(&self) -> Picked {
        Picked::Cancelled
    }

    fn facts(&self, op: &Op, args: &Map<String, Value>) -> Seen {
        let unread = Seen::unread();
        let (app, app_name) = self.target(op, args).unzip();
        Seen { facts: Facts { locked: self.locked(), home: self.home.clone(), app, ..unread.facts }, app_name: app_name.unwrap_or_default(), label: None }
    }

    // There is no Ask window on Linux yet: it answers that it couldn't be shown, so a call that needs a yes is not let through.
    fn ask(&self, _ask: &AskSpec, _presses: Presses) -> Option<Box<dyn Panel>> {
        None
    }

    fn now(&self) -> u64 {
        self.now_ms()
    }

    fn outline(&self, started: &Started<'_>, app: &str) -> Result<Outline, Unread> {
        if self.unavailable().is_some() {
            return Err(Unread::Failed);
        }
        let found = self.find(app).ok_or(Unread::NotRunning)?;
        let at = self.atspi().ok_or(Unread::Failed)?;
        let (window, info) = self.accessible_window(&at, &found).ok_or(Unread::NoWindow)?;
        let frame = frame_of(Some(found.window.frame).filter(Rect::is_drawn).or(info.bounds).ok_or(Unread::NoWindow)?);
        let until = Instant::now() + WALK_TIME;
        let walked = outline::walk(&Walker(at), &window, &|| started.stopped().is_some() || Instant::now() >= until);
        // A walk cut short by a stop is no look: nothing of it is given, and the app's earlier numbers stand.
        if let Some(stop) = started.stopped() {
            return Err(Unread::Stopped(stop));
        }
        self.refs.lock().unwrap_or_else(PoisonError::into_inner).put(app, frame, walked.nodes, self.now_ms());
        Ok(Outline { frame, elements: walked.elements, more: walked.more })
    }

    fn computer(&self) -> Option<String> {
        std::fs::read_to_string("/proc/sys/kernel/hostname").ok().map(|name| name.trim().to_string()).filter(|name| !name.is_empty())
    }

    fn inside(&self, started: &Started<'_>, op: &Op, args: &Map<String, Value>, app: &str) -> Result<Inside, NotActed> {
        if let Some(reason) = self.unavailable() {
            return Err(unreachable_here(reason));
        }
        let input = Input::of(op.name, args).ok_or_else(failed)?;
        let nothing = Inside { element: None, secure_field: false, text_field: false, system_menu: false };
        let found = self.find(app).ok_or_else(obscured)?;
        let at = self.atspi().ok_or_else(failed)?;
        let stop = || started.stopped().is_some();
        let now = self.now_ms();
        match &input {
            Input::Click { spot, .. } => {
                let element = match spot {
                    Spot::Ref(reference) => Some(at.node_info(&self.referred(app, reference, now)?)),
                    Spot::Point { x, y } => {
                        let point = pixel(input::on_screen(self.look_frame(app, now)?, *x, *y).ok_or_else(obscured)?);
                        let (window, _) = self.accessible_window(&at, &found).ok_or_else(obscured)?;
                        at.at_point(&window, point.0, point.1).map(|handle| at.node_info(&handle))
                    }
                };
                Ok(Inside { element: element.as_ref().map(floor_element), ..nothing })
            }
            Input::Type { into, .. } => {
                let info = match into {
                    Some(reference) => at.node_info(&self.referred(app, reference, now)?),
                    None => {
                        let (window, _) = self.accessible_window(&at, &found).ok_or_else(obscured)?;
                        self.focused_in(&at, &window, &stop).ok_or_else(obscured)?.1
                    }
                };
                Ok(Inside { secure_field: info.is_password(), element: Some(floor_element(&info)), ..nothing })
            }
            Input::Key { chord, .. } => {
                let (window, _) = self.accessible_window(&at, &found).ok_or_else(obscured)?;
                let focused = self.focused_in(&at, &window, &stop).map(|(_, info)| info);
                let text_field = focused.as_ref().is_none_or(Info::takes_text);
                // What a key presses, as a click would: the focused element, or for Return and Enter a window's default button.
                let presses = match chord.key {
                    "return" | "enter" => focused.filter(Info::is_button).or_else(|| self.default_button(&at, &window, &stop)),
                    "space" => focused,
                    _ => None,
                };
                Ok(Inside { element: presses.as_ref().map(floor_element), text_field, ..nothing })
            }
            Input::Menu { .. } => Err(NotActed::before_anything(Code::Unsupported)),
            Input::Scroll { .. } | Input::OpenApp { .. } | Input::OpenUrl { .. } => Ok(nothing),
        }
    }

    fn input(&self, started: &Started<'_>, app: &str, wanted: &Input) -> Result<Acted, NotActed> {
        match wanted {
            Input::OpenApp { .. } => {
                started.may_commit().map_err(NotActed::before_anything)?;
                return self.start_app(started, app).then(Acted::default).ok_or_else(|| NotActed {
                    code: started.stopped().map_or(Code::Failed, stopped_code),
                    detail: None,
                    started: true,
                });
            }
            Input::OpenUrl { url } => {
                started.may_commit().map_err(NotActed::before_anything)?;
                let opened = Command::new("xdg-open")
                    .arg(url)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .ok()
                    .and_then(|mut child| started.wait(&mut child).ok());
                return opened.is_some_and(|status| status.success()).then(Acted::default).ok_or(NotActed { code: Code::Failed, detail: None, started: true });
            }
            _ => {}
        }
        if let Some(reason) = self.unavailable() {
            return Err(unreachable_here(reason));
        }
        let found = self.find(app).ok_or_else(obscured)?;
        let window = frame_of(found.window.frame);
        let at = self.atspi().ok_or_else(failed)?;
        let stop = || started.stopped().is_some();
        let now = self.now_ms();
        let mut acted = false;
        match wanted {
            Input::Click { spot, double, right } => {
                let (element, point) = match spot {
                    Spot::Ref(reference) => {
                        let handle = self.referred(app, reference, now)?;
                        let point = at.bounds(&handle).map(frame_of).map(input::middle);
                        (Some(handle), point)
                    }
                    Spot::Point { x, y } => {
                        let seen = self.look_frame(app, now)?;
                        if moved(seen, window) {
                            return Err(obscured());
                        }
                        (None, Some(input::on_screen(seen, *x, *y).ok_or_else(obscured)?))
                    }
                };
                let info = element.as_ref().map(|handle| at.node_info(handle));
                // A plain click on an element is its press action through AT-SPI, which moves no pointer and takes no focus.
                let pressable = element
                    .as_ref()
                    .zip(info.as_ref())
                    .filter(|_| !*double && !*right)
                    .and_then(|(handle, info)| info.press_action().map(|index| (handle, info, index)));
                if let Some((handle, info, index)) = pressable {
                    self.step(started, acted)?;
                    if at.do_action(handle, index) {
                        return Ok(Acted { label: Some(floor_element(info).label) });
                    }
                }
                let point = point.ok_or_else(obscured)?;
                self.may_reach(&found, window, point)?;
                let label = info.as_ref().map(|info| floor_element(info).label).or_else(|| {
                    let (window, _) = self.accessible_window(&at, &found)?;
                    let (x, y) = pixel(point);
                    at.at_point(&window, x, y).map(|handle| floor_element(&at.node_info(&handle)).label)
                });
                self.step(started, acted)?;
                let (x, y) = pixel(point);
                let button = if *right { Button::Right } else { Button::Left };
                let clicked = self.with_x(|connection| connection.click(x, y, button, if *double { 2 } else { 1 }));
                self.posted();
                clicked.ok_or_else(failed)?.map_err(|_| NotActed { code: Code::Failed, detail: None, started: true })?;
                Ok(Acted { label })
            }
            Input::Type { text, into } => {
                let (window_handle, _) = self.accessible_window(&at, &found).ok_or_else(obscured)?;
                let field = match into {
                    Some(reference) => {
                        let handle = self.referred(app, reference, now)?;
                        self.step(started, acted)?;
                        if !at.focus(&handle) {
                            return Err(NotActed { code: Code::Failed, detail: None, started: false });
                        }
                        acted = true;
                        (handle.clone(), at.node_info(&handle))
                    }
                    None => self.focused_in(&at, &window_handle, &stop).ok_or_else(obscured)?,
                };
                // Read again at the moment of typing: a field that became a password field since the verdict is never typed into.
                if field.1.is_password() {
                    return Err(NotActed { code: Code::SecureField, detail: None, started: acted });
                }
                self.step(started, acted)?;
                if at.insert_text(&field.0, text) {
                    return Ok(Acted::default());
                }
                self.ensure_active(&found)?;
                let letters: Vec<char> = text.chars().collect();
                for run in letters.chunks(TYPE_RUN) {
                    self.step(started, acted)?;
                    let run: String = run.iter().collect();
                    let typed = self.with_x(|connection| connection.type_text(&run));
                    acted = true;
                    self.posted();
                    typed.ok_or_else(failed)?.map_err(|_| NotActed { code: Code::Failed, detail: None, started: true })?;
                }
                Ok(Acted::default())
            }
            Input::Key { chord, times } => {
                let keysym = keymap::keysym_of_key(chord.key).ok_or_else(failed)?;
                let mods = mods_of(chord.modifiers);
                self.ensure_active(&found)?;
                for _ in 0..*times {
                    self.step(started, acted)?;
                    let pressed = self.with_x(|connection| connection.key(keysym, mods, 1));
                    acted = true;
                    self.posted();
                    pressed.ok_or_else(failed)?.map_err(|_| NotActed { code: Code::Failed, detail: None, started: true })?;
                }
                Ok(Acted::default())
            }
            Input::Scroll { direction, amount, at: reference } => {
                let (point, label) = match reference {
                    Some(reference) => {
                        let handle = self.referred(app, reference, now)?;
                        let info = at.node_info(&handle);
                        (info.bounds.map(|rect| input::middle(frame_of(rect))).ok_or_else(obscured)?, Some(floor_element(&info).label))
                    }
                    None => (input::middle(window), None),
                };
                self.may_reach(&found, window, point)?;
                self.step(started, acted)?;
                let (vertical, horizontal) = input::wheels(*direction, *amount);
                let (x, y) = pixel(point);
                let scrolled = self.with_x(|connection| connection.scroll(x, y, vertical, horizontal));
                self.posted();
                scrolled.ok_or_else(failed)?.map_err(|_| NotActed { code: Code::Failed, detail: None, started: true })?;
                Ok(Acted { label })
            }
            Input::Menu { .. } => Err(NotActed::before_anything(Code::Unsupported)),
            Input::OpenApp { .. } | Input::OpenUrl { .. } => Err(failed()),
        }
    }

    fn open_app(&self, started: &Started<'_>, app: &str) -> Result<(), Code> {
        if self.start_app(started, app) { Ok(()) } else { Err(Code::Failed) }
    }
}

#[cfg(test)]
mod tests {
    use super::{Frame, Info, apps, floor_element, mods_of, moved, pixel};
    use crate::hands::keys::Modifiers;

    #[test]
    fn a_window_that_moved_is_not_where_its_look_saw_it() {
        let seen = Frame { x: 100.0, y: 50.0, width: 800.0, height: 600.0 };
        assert!(!moved(seen, seen));
        assert!(!moved(seen, Frame { x: 101.5, y: 49.0, ..seen }));
        assert!(moved(seen, Frame { x: 110.0, ..seen }));
        assert!(moved(seen, Frame { height: 500.0, ..seen }));
    }

    #[test]
    fn a_password_fields_label_is_never_read_and_a_buttons_is() {
        let button =
            Info { role: String::from("push button"), role_id: 43, name: String::from("Pay now"), description: String::from("Card"), ..Info::default() };
        let element = floor_element(&button);
        assert!(element.button);
        assert_eq!(element.label, "Pay now Card");
        let password = Info { role: String::from("password text"), role_id: 40, name: String::from("Password"), ..Info::default() };
        assert_eq!(floor_element(&password).label, "");
    }

    #[test]
    fn the_command_key_is_control_and_points_round_to_pixels() {
        assert!(mods_of(Modifiers::CMD).ctrl && !mods_of(Modifiers::CMD).logo);
        assert!(mods_of(Modifiers::OPT).alt);
        assert!(mods_of(Modifiers::CTRL.with(Modifiers::SHIFT)).shift);
        assert_eq!(pixel((10.4, 20.6)), (10, 21));
        assert_eq!(pixel((f64::NAN, 1e12)), (0, 100_000));
    }

    #[test]
    fn sylo_is_the_own_app() {
        assert_eq!(apps::OWN_APP, crate::hands::sensitive::OWN_APP);
    }
}
