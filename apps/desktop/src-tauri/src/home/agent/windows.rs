//! Windows' side of the agent: how a stop reaches it, what it runs, the bridge's port, and the app's updates on a PC that hosts. It is started at login and
//! again whenever it ends by the person's Scheduled Task (`login_task`), which a take-in registers.
//!
//! **What reaches a process like this, and what it does with each:**
//!
//! - **Ctrl+C, Ctrl+Break and a closed console**, when run by hand: `SetConsoleCtrlHandler`. A closed console ends the process when the handler returns or
//!   after five seconds, so the handler waits for the agent's end.
//! - **A sign-out and a shutdown** don't come that way. Windows calls no console handler with `CTRL_LOGOFF_EVENT` or `CTRL_SHUTDOWN_EVENT` in a process that
//!   has loaded user32 or gdi32, which it takes for a Windows application whatever its subsystem, and this executable has both. What such a process gets is
//!   `WM_QUERYENDSESSION` and `WM_ENDSESSION`, sent to top-level windows alone: a message-only window gets neither. So a thread here holds one top-level
//!   window that is never shown, with no extended style, as the console API's own documentation advises. The first is always answered yes: the agent never
//!   stands between a person and their sign-out. Only the second, saying the session really ends, stops it, and the session may end as soon as its
//!   handler returns, so the handler waits for the agent's end too.
//! - **A plain `taskkill`** asks through the same window (`WM_CLOSE`), which only a window lets it do.
//! - **The window, later**, or anything else of this person's: `ask_to_stop`, an auto-reset named event. `Local\` keeps it to the person's own session, where
//!   their window is; the name carries their SID, as a program run as someone else in that session has an agent of its own; and it is the person's alone,
//!   set in the call that makes it (`private::own_event`).
//!
//! However it ends, the runtime goes with it (`supervise::windows`, its job), and anything that didn't get to `state.json` reads as stopped, its writer gone.
//!
//! **What it runs:** a channel's build, the runtime component it pins (`component`), downloaded from the channel and checked before every start, with the
//! home's bundle the setup put beside the app (`home\config.capnp`; the fixture without one, so no take-in goes on with it). A developer's build may instead
//! be told its program by `SYLO_DEV_HOME_PROGRAM`, and the bundle's folder by `SYLO_DEV_HOME_BUNDLE` (`component::given`); with neither a channel nor a
//! program it hosts nothing.
//!
//! **A take-in** is the window's to run, and the watch finishes it as a Mac's does (`watch`): once the backend holds its head `device.json` is written, by the
//! window or by this, and the agent ends with the exit that says to start it again, now as the home's keeper. A move in ends it the same way before the head,
//! to start again as the take-in's keeper, which takes the cloud's package in. The login task (`login_task`) starts it again within a minute, whatever its exit.
//! Whoever runs it by hand has to, as the README's command does, or the keeper never comes up, the move waits and the Sylo never answers.
//!
//! **The move back to the cloud** is the same code on a PC as on a Mac, the agent's part of it in `agent::leaving`: the runtime held, the move's package,
//! and once the keeper's verified chain names this computer no more, the runtime stopped for good and the wipe (home spec, rules 65 and 67), whatever moved it:
//! at once for a home moved back without it or removed, on the cloud's word that it has this leave's package whole for one that left. The wipe takes the
//! login task away last, so a wipe cut short is started again and finished.
//!
//! **The app's updates** on a PC that hosts are the agent's, as a Mac's are (`update`): checked, staged and installed at a quiet moment, on the relay's refusal
//! or on Restart, with the runtime drained first, its storage copied and the app's own files kept, and both put back if the new build's runtime doesn't start.
//! A build is put in place by its own setup, which the agent starts once it has stopped the runtime, and which starts the new agent when it is done.
//!
//! Every call below is the `windows` crate's binding of the Win32 function of that name, with the arguments its declaration takes.

#![allow(unsafe_code)]

use std::ffi::OsString;
use std::io;
use std::os::windows::io::{AsRawHandle as _, FromRawHandle as _, OwnedHandle};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock, PoisonError, mpsc};
use std::time::Duration;

use windows::Win32::Foundation::{HANDLE, HINSTANCE, HWND, LPARAM, LRESULT, WAIT_OBJECT_0, WPARAM};
use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
use windows::Win32::System::Console::{CTRL_BREAK_EVENT, CTRL_C_EVENT, CTRL_CLOSE_EVENT, CTRL_LOGOFF_EVENT, CTRL_SHUTDOWN_EVENT, SetConsoleCtrlHandler};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{EVENT_MODIFY_STATE, INFINITE, OpenEventW, SetEvent, SetProcessShutdownParameters, WaitForSingleObject};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, MSG, RegisterClassExW, WINDOW_EX_STYLE, WM_CLOSE, WM_ENDSESSION, WM_QUERYENDSESSION,
    WNDCLASSEXW, WS_OVERLAPPED,
};
use windows::core::{BOOL, HSTRING, PCWSTR, w};

use super::super::bridge::{self, Bridge};
use super::super::component::{self, Arch, Check, Link, Pin, Refusal, Source, Verified};
use super::super::keeper::Keeper;
use super::super::keeper::device::Hosted;
use super::super::leave::{self, Action};
use super::super::logs::{Log, Sink};
use super::super::sleep::{self, Power};
use super::super::state::{Code, Status};
use super::super::supervise::{self, FIXTURE, Stop, Timing};
use super::super::{Places, private, update};
use super::leaving::{self, leave_turn, leave_turn_now};
use super::watch;
use super::{Agent, Ended, Written};

/// How long a closed console's or a session's end waits for the agent's end. Windows gives either five seconds before it ends the process regardless, and a
/// stop takes far less: the runtime's end is at once, and all that follows is a file.
const END_WAIT: Duration = Duration::from_secs(4);
/// The level every process starts at (`GetProcessShutdownParameters`), which this keeps.
const SHUTDOWN_LEVEL: u32 = 0x280;
/// winbase.h's SHUTDOWN_NORETRY: a process that is slow to end at a shutdown is simply ended, with no dialog asking the person about it.
const SHUTDOWN_NORETRY: u32 = 1;
/// The window's class, which is how a test finds it.
const CLASS: PCWSTR = w!("SyloHomeAgent");
/// Who a stop reaches, for what the system calls with no way to carry it. One agent per process.
static ENDING: OnceLock<Arc<Ending>> = OnceLock::new();

/// The agent's stop, however it is asked, and when it has ended.
struct Ending {
    stop: Arc<Stop>,
    finished: Mutex<bool>,
    changed: Condvar,
}

impl Ending {
    fn new(stop: Arc<Stop>) -> Self {
        Self { stop, finished: Mutex::new(false), changed: Condvar::new() }
    }

    /// Asks the supervisor to stop.
    fn begin(&self) {
        self.stop.request();
    }

    /// Asks the agent to stop and returns once it has, or after `within`.
    fn begin_and_wait(&self, within: Duration) {
        self.begin();
        let finished = self.finished.lock().unwrap_or_else(PoisonError::into_inner);
        let _ = self.changed.wait_timeout_while(finished, within, |finished| !*finished);
    }

    fn finish(&self) {
        *self.finished.lock().unwrap_or_else(PoisonError::into_inner) = true;
        self.changed.notify_all();
    }
}

/// Nothing of this kind on Windows has to come before the agent's threads.
pub(super) const fn hold_signals(_: &Arc<Stop>) -> bool {
    true
}

/// A second agent has no console to say so on, and it is the first that would be looked into: the log takes it, as `append_file` shares the day's file.
pub(super) fn already_running(places: &Places) {
    Log::new(&places.logs()).event("home.agent.already_running", &[]);
}

/// The stop event's name for this person and the app `identifier`.
fn stop_name(identifier: &str) -> io::Result<String> {
    Ok(format!("Local\\{identifier}.home.stop.{}", private::own_sid()?))
}

/// Asks the agent of the app `identifier`, if this person's session has one, to stop as it does at a sign-out. False when none is there to ask. It doesn't
/// wait: `state.json` says when it has.
pub fn ask_to_stop(identifier: &str) -> bool {
    let Ok(name) = stop_name(identifier) else { return false };
    // SAFETY: the right to set it alone, not inherited, and a name that outlives the call.
    let Ok(event) = (unsafe { OpenEventW(EVENT_MODIFY_STATE, false, &HSTRING::from(name)) }) else { return false };
    // SAFETY: the handle OpenEventW just gave, which nothing else owns.
    let event = unsafe { OwnedHandle::from_raw_handle(event.0) };
    // SAFETY: an open event, with the right to set it.
    unsafe { SetEvent(HANDLE(event.as_raw_handle())) }.is_ok()
}

/// How each of the system's calls reaches this agent's stop, from when it holds the lock: a second agent must never hold the first's event open.
pub(super) struct Stopping {
    ending: Arc<Ending>,
}

impl Stopping {
    /// Listens for a stop. `None` when nothing could ask it to, beyond a console that may not be there: the event is the one way that doesn't depend on how the
    /// agent was started.
    pub(super) fn listen(identifier: &str, stop: &Arc<Stop>, log: &dyn Sink) -> Option<Self> {
        let ending = Arc::clone(ENDING.get_or_init(|| Arc::new(Ending::new(Arc::clone(stop)))));
        let event = private::own_event(&stop_name(identifier).ok()?).ok()?;
        let waited = Arc::clone(&ending);
        std::thread::Builder::new()
            .name(String::from("sylo-home-stop"))
            .spawn(move || {
                // SAFETY: an open event, which this thread owns and keeps open for the wait.
                if unsafe { WaitForSingleObject(HANDLE(event.as_raw_handle()), INFINITE) } == WAIT_OBJECT_0 {
                    waited.begin();
                }
            })
            .ok()?;
        if !hear_the_console() {
            log.event("home.agent.no_console_handler", &[]);
        }
        if !hear_the_session() {
            log.event("home.agent.no_session_window", &[]);
        }
        Some(Self { ending })
    }
}

impl Drop for Stopping {
    /// The agent's last act: nothing the session's end waits for is left to do.
    fn drop(&mut self) {
        self.ending.finish();
    }
}

/// Whether the console's `kind` of event stops the agent: all five do, and anything else is another handler's.
const fn stops_the_agent(kind: u32) -> bool {
    matches!(kind, CTRL_C_EVENT | CTRL_BREAK_EVENT | CTRL_CLOSE_EVENT | CTRL_LOGOFF_EVENT | CTRL_SHUTDOWN_EVENT)
}

unsafe extern "system" fn console_said(kind: u32) -> BOOL {
    let stops = stops_the_agent(kind);
    if stops && let Some(ending) = ENDING.get() {
        ending.begin_and_wait(END_WAIT);
    }
    stops.into()
}

fn hear_the_console() -> bool {
    // SAFETY: with no routine, this says only that this process doesn't ignore Ctrl+C, as one started in a process group of its own inherits doing.
    let _ = unsafe { SetConsoleCtrlHandler(None, false) };
    // SAFETY: a routine that lives as long as the process, as this is never taken back.
    unsafe { SetConsoleCtrlHandler(Some(console_said), true) }.is_ok()
}

unsafe extern "system" fn session_said(window: HWND, message: u32, ending_session: WPARAM, detail: LPARAM) -> LRESULT {
    match (message, ENDING.get()) {
        (WM_QUERYENDSESSION, _) => LRESULT(1),
        (WM_ENDSESSION, Some(ending)) if ending_session.0 != 0 => {
            ending.begin_and_wait(END_WAIT);
            LRESULT(0)
        }
        (WM_ENDSESSION, _) => LRESULT(0),
        (WM_CLOSE, Some(ending)) => {
            ending.begin();
            LRESULT(0)
        }
        // SAFETY: what the system just called this window with, passed on unchanged.
        _ => unsafe { DefWindowProcW(window, message, ending_session, detail) },
    }
}

/// The window a session's end reaches, on the thread that goes on to serve its messages. Hidden, as it has no `WS_VISIBLE` and nothing ever shows it.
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
    // SAFETY: the class just registered, in this module, with no parent, menu or creation data: a top-level window, unlike `HWND_MESSAGE`'s.
    unsafe { CreateWindowExW(WINDOW_EX_STYLE(0), CLASS, w!("Sylo"), WS_OVERLAPPED, 0, 0, 0, 0, None, None, Some(HINSTANCE(module.0)), None) }
}

/// Starts the thread that holds the session's window and answers it for good. False when there's none, as where a session has no desktop.
fn hear_the_session() -> bool {
    // SAFETY: plain values, for this process: it keeps its place in the order and is never the reason for a dialog.
    let _ = unsafe { SetProcessShutdownParameters(SHUTDOWN_LEVEL, SHUTDOWN_NORETRY) };
    let (made, making) = mpsc::channel();
    let started = std::thread::Builder::new().name(String::from("sylo-home-session")).spawn(move || {
        let window = session_window();
        let _ = made.send(window.is_ok());
        if window.is_err() {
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

/// What this start runs, if anything. Its fields other than `program` hold what only a test changes.
pub(super) struct Runs {
    program: Program,
    args: Option<Vec<OsString>>,
    env: Vec<(OsString, OsString)>,
    timing: Timing,
    /// A test's agent, to see what one does when the system takes no registration.
    #[cfg(test)]
    no_power: bool,
}

/// The program a start runs: this build's pinned component, made ready before every start, or one it was given (a developer's build's, or a test's).
pub(super) enum Program {
    Pinned(Pin),
    #[cfg_attr(not(debug_assertions), allow(dead_code, reason = "a release build is told no program; only its tests give one"))]
    Given {
        component: Box<dyn Fn() -> Result<Verified, Refusal> + Send + Sync>,
        /// A runtime left behind is this home's only if it is this program, in no folder of the home's, as `component` isn't either.
        path: PathBuf,
    },
}

/// What this build runs, and the home's bundle it runs on.
pub(super) struct Given {
    runs: Option<Runs>,
    config: Option<PathBuf>,
}

/// Where a developer's build is told its program and the home's bundle's folder. The names aren't in any other build.
#[cfg(debug_assertions)]
const PROGRAM: &str = "SYLO_DEV_HOME_PROGRAM";
#[cfg(debug_assertions)]
const BUNDLE: &str = "SYLO_DEV_HOME_BUNDLE";
/// What `state.json` says of a program nobody pinned, running the fixture.
#[cfg(debug_assertions)]
const GIVEN_VERSION: &str = "developer";
/// What it says of that program running a home's bundle: the one runtime a developer's take-in goes on with.
pub const HOME_VERSION: &str = "developer-home";

/// What a developer's build is told it runs: the program, and the home's bundle's configuration, which is a file there. The window asks too, as a take-in is no
/// use without them, and the agent runs them.
#[cfg(debug_assertions)]
pub fn told() -> (Option<PathBuf>, Option<PathBuf>) {
    let program = std::env::var_os(PROGRAM).map(PathBuf::from).filter(|program| program.is_absolute());
    let config = std::env::var_os(BUNDLE).map(|folder| PathBuf::from(folder).join("config.capnp")).filter(|config| config.is_file());
    (program, config)
}

/// The home's own bundle's configuration the setup installed beside the app (`home\config.capnp`), as a Mac's is inside Sylo.app; `None` for a build that
/// carries none, which runs the fixture.
pub fn bundled_config() -> Option<PathBuf> {
    let config = std::env::current_exe().ok()?.parent()?.join("home").join("config.capnp");
    config.is_file().then_some(config)
}

impl Given {
    /// A developer's build told its program runs that; else a build that can fetch the component it pins (a channel's, under its own identity) runs it, on
    /// the bundle beside it; any other runs nothing.
    pub(super) fn of_this_build(identifier: &str) -> Self {
        #[cfg(debug_assertions)]
        if let (Some(program), config) = told() {
            let version = if config.is_some() { HOME_VERSION } else { GIVEN_VERSION };
            let path = program.clone();
            let component = Box::new(move || Ok(component::given(&program, version)));
            return Self { runs: Some(Runs::of(Program::Given { component, path })), config };
        }
        let pin = component::PINNED.filter(|pin| Link::of_this_build(identifier, pin.version).is_some());
        Self { runs: pin.map(|pin| Runs::of(Program::Pinned(pin))), config: bundled_config() }
    }

    pub(super) const fn pin(&self) -> Option<&Runs> {
        self.runs.as_ref()
    }

    pub(super) fn runtime_folder(&self, places: &Places) -> PathBuf {
        match self.runs.as_ref().map(|runs| &runs.program) {
            Some(Program::Given { path, .. }) => path.clone(),
            _ => places.runtime(),
        }
    }

    pub(super) fn bundled_config(&self) -> Option<PathBuf> {
        self.config.clone()
    }

    /// The component as the program says: one given, as it is given; the pinned one made ready just now, each time it is called.
    pub(super) fn component<'a>(
        &self,
        identifier: &str,
        runs: &'a Runs,
        places: &Places,
        sink: &Arc<dyn Sink>,
    ) -> impl Fn() -> Result<Verified, Refusal> + Sync + use<'a> {
        let pinned = match &runs.program {
            Program::Pinned(pin) => Some(pinned(identifier, *pin, places, sink)),
            Program::Given { .. } => None,
        };
        move || match (&runs.program, &pinned) {
            (Program::Given { component, .. }, _) => component(),
            (Program::Pinned(_), Some(ready)) => ready(),
            (Program::Pinned(_), None) => Err(Refusal::NoSource),
        }
    }

    pub(super) fn args(&self, bridged: &Bridged, config: &Path, places: &Places) -> Vec<OsString> {
        let test_args = self.runs.as_ref().and_then(|runs| runs.args.clone());
        test_args.unwrap_or_else(|| supervise::args(config, &places.objects(), &places.blobs(), bridged.port))
    }

    pub(super) fn env(&self, places: &Places) -> Vec<(OsString, OsString)> {
        let told = self.runs.as_ref().map_or_else(Vec::new, |runs| runs.env.clone());
        supervise::temp_env(places).into_iter().chain(told).collect()
    }

    pub(super) fn timing(&self) -> Timing {
        self.runs.as_ref().map_or_else(Timing::default, |runs| runs.timing)
    }

    pub(super) fn watch_sleep(&self, told: impl Fn(Power) + Send + Sync + 'static) -> bool {
        #[cfg(test)]
        if self.runs.as_ref().is_some_and(|runs| runs.no_power) {
            return false;
        }
        sleep::watch(told)
    }
}

impl Runs {
    fn of(program: Program) -> Self {
        Self {
            program,
            args: None,
            env: Vec::new(),
            timing: Timing::default(),
            #[cfg(test)]
            no_power: false,
        }
    }
}

/// The pinned component made ready for a start: the one on disk if it passes its check, else downloaded from this build's channel. While an update is under
/// way nothing else in `runtime\` goes, as the build it replaced may be put back and run its own.
fn pinned(identifier: &str, pin: Pin, places: &Places, sink: &Arc<dyn Sink>) -> Box<dyn Fn() -> Result<Verified, Refusal> + Send + Sync> {
    let link = Link::of_this_build(identifier, pin.version);
    let check = Check::this_app();
    let (runtime, files, sink) = (places.runtime(), update::record::Files::under(places.root()), Arc::clone(sink));
    Box::new(move || {
        let source = link.as_ref().map(|(link, key)| (link as &dyn Source, *key));
        let ready = if files.record().pending.is_some() {
            component::prefetch(&runtime, &pin, Arch::this(), source, &check)
        } else {
            component::ready(&runtime, &pin, Arch::this(), source, &check, FIXTURE)
        };
        for refusal in &ready.refused {
            sink.event("home.component.refused", &[("reason", refusal.number())]);
        }
        ready.component
    })
}

/// The bridge's port, answered from now on (`bridge::windows`). `leaving` lets it go.
pub(super) struct Bridged {
    port: u16,
}

impl Bridged {
    pub(super) fn serve(_: &str, peer: Arc<AtomicU32>, answers: Arc<dyn bridge::Answerer>, log: Arc<dyn Sink>, leaving: Arc<AtomicBool>) -> Option<Self> {
        let bound = Bridge::bind().ok()?;
        let port = bound.port();
        bound.serve(peer, answers, log, leaving).ok()?;
        Some(Self { port })
    }

    /// A Mac removes its socket's file here; a port needs nothing.
    pub(super) const fn close(&self) {}
}

/// What runs beside the runtime on Windows: an update under way across a restart and a build on probation (`begin`), the updates' watch (`start_updates`,
/// `finish_update`), the watch of a take-in and a move in, and the leave with the wipe after it (`not_home`, `watch_home`, `wiped`), as a Mac's.
pub(super) struct Beside {
    start: update::Start,
    /// The device record this start reads, which the watch compares with what is on disk later (a take-in writes a new one).
    started_with: Option<Hosted>,
    host: Option<Arc<update::Host>>,
}

impl Beside {
    /// An update under way first (`update`): one whose setup is still running over this build, which ends this start at once, as does a build on probation
    /// that has gone back (`None`). Then what an earlier going back left beside the app goes, and a press of Restart opens the new build's window.
    pub(super) fn begin(places: &Places, version: &str, log: &dyn Sink) -> Option<Self> {
        let files = update::record::Files::under(places.root());
        if update::setup::installing(&files, version) {
            log.event("home.update.setup_running", &[]);
            return None;
        }
        if let Some(installed) = update::setup::this_install() {
            update::setup::clear_replaced(&installed);
        }
        let start = update::on_start(&files, &places.objects(), version, &update::judge(), log);
        if start == update::Start::RolledBack {
            return None;
        }
        if matches!(start, update::Start::Probation(_)) && update::setup::reopen_window(&files, &update::setup::open_window) {
            log.event("home.update.window_reopened", &[]);
        }
        Some(Self { start, started_with: Hosted::read(&places.device()).ok(), host: None })
    }

    /// What a home does that its chain no longer names, once the agent looks at its start, and the exit it ends with: `None` for a leave not yet due to wipe.
    pub(super) fn not_home(&self, agent: &Agent<'_>, keeper: &Arc<Keeper>, written: &Written) -> Option<i32> {
        // Moved back to the cloud: a leave not yet due to wipe, or one whose record can't be read, runs on, its runtime refused by the relay; any other
        // home is wiped (rule 67).
        let action = leave_turn_now(agent.places, keeper, agent.local, agent.log.as_ref());
        leaving::said(action, agent.log.as_ref());
        if let Action::Wipe(reason) = action {
            return Some(leaving::wipe_home(agent.places, agent.log.as_ref(), reason.number(), || unregistered(agent.identifier)));
        }
        if leaving::stays_at_start(action, agent.places.root().join(leave::FILE).exists()) {
            return None;
        }
        // A chain the keeper can't place this computer in: nothing runs, and the task goes, as it would start the agent each minute to find the same.
        agent.log.event("home.agent.not_home", &[("unregistered", u64::from(unregistered(agent.identifier)))]);
        written.put(Status::Failed, 0, Some(Code::NotHome));
        Some(0)
    }

    /// The updates' watch, on a PC that hosts with a build that updates at all (`update::Host`), as a Mac's.
    pub(super) fn start_updates(&mut self, agent: &Agent<'_>, updating: &Arc<AtomicBool>) {
        self.host = agent.keeper.and_then(|keeper| {
            let host = Arc::new(update::Host::of_this_build(agent.identifier, agent.version, agent.places)?);
            let runtime = super::update_runtime(agent, *keeper.account(), updating);
            host.watch(self.start.clone(), runtime, Arc::new(UpdateEnds { stop: Arc::clone(agent.stop) }), Arc::clone(agent.stop), Arc::clone(agent.log));
            Some(host)
        });
    }

    /// The take-in and a move in as a Mac watches them (`watch`), and beside them the leave's turn, as a Mac's (`leave_turn`).
    pub(super) fn watch_home(&mut self, agent: &Agent<'_>, ended: &Arc<Ended>) {
        watch::watch_home(agent, self.started_with.take(), ended, leave_turn(agent, ended));
    }

    /// Wipes the home if the watch said to once the runtime stopped, and gives the exit it ends with.
    pub(super) fn wiped(&self, agent: &Agent<'_>, ended: &Ended) -> Option<i32> {
        let reason = ended.wipe.load(Ordering::SeqCst);
        (reason != 0).then(|| leaving::wipe_home(agent.places, agent.log.as_ref(), reason, || unregistered(agent.identifier)))
    }

    /// An update's end, once the supervisor stopped, and the exit it ends with when it has one: its setup started, or the build on probation gone back.
    pub(super) fn finish_update(&self, agent: &Agent<'_>) -> Option<i32> {
        let host = self.host.as_ref()?;
        if !agent.stop.requested() {
            host.supervisor_ended();
        }
        host.finish(agent.log.as_ref())
    }
}

/// The drain's end of the agent (`update::drain`) on a PC: the supervisor's stop.
struct UpdateEnds {
    stop: Arc<Stop>,
}

impl update::drain::Ends for UpdateEnds {
    fn stop(&self) {
        self.stop.request();
    }
}

/// The login task taken away: never by a test's agent, which has none and touches nothing of the system's.
fn unregistered(identifier: &str) -> bool {
    cfg!(test) || super::super::login_task::unregister_this_build(identifier)
}

/// What's free for this person on the volume holding `folder`, as the system says now: a quota counts, as a write would meet it. `None` when it won't say, and
/// the import then asks the runtime alone.
pub(super) fn free_bytes(folder: &Path) -> Option<u64> {
    let mut free = 0_u64;
    // SAFETY: a wide path alive for the call and a place for the one number asked for.
    unsafe { GetDiskFreeSpaceExW(&HSTRING::from(folder.as_os_str()), Some(&raw mut free), None, None) }.ok()?;
    Some(free)
}

#[cfg(test)]
mod tests;
