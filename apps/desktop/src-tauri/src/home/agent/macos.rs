//! The Mac's side of the agent: its signals (SIGTERM at logout or `launchctl bootout`, SIGINT and SIGHUP when run by hand), which a thread of its own waits for
//! with them blocked everywhere else, the pinned component, the bridge's socket, and all that runs beside the runtime here alone.
//!
//! Beside the runtime it watches the take-in and a move in (`watch`), and the move back with its wipe (`leaving`), the same on Windows; and on a Mac that
//! hosts, it ends the runtime for good once the keeper's chain no longer names this Mac (`not_home`, home spec rule 8), and starts nothing at a later start
//! either. A Mac keeps no backups, as a PC keeps none.

#![allow(unsafe_code)]

use std::ffi::{CString, OsString};
use std::os::unix::ffi::OsStrExt as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

use super::super::component::{self, Arch, Check, Link, Pin, Refusal, Source, Verified};
use super::super::keeper::Keeper;
use super::super::keeper::device::Hosted;
use super::super::leave::{self, Action};
use super::super::logs::Sink;
use super::super::sleep::{self, Power};
use super::super::state::{Code, Status};
use super::super::supervise::{self, FIXTURE, Stop, Timing};
use super::super::{Places, bridge, own_uid, update};
use super::leaving::{self, leave_turn, leave_turn_now};
use super::watch;
use super::{Agent, Ended, Written};
use crate::hands::log;

/// Blocks the signals that end the agent in this thread and every thread it starts after, and waits for them on a thread of its own, which asks `stop`.
pub(super) fn hold_signals(stop: &Arc<Stop>) -> bool {
    wait_for_signals(Arc::clone(stop))
}

fn wait_for_signals(stop: Arc<Stop>) -> bool {
    // SAFETY: an all-zero `sigset_t` is a valid value of the plain C type, which sigemptyset then sets.
    let mut set: libc::sigset_t = unsafe { std::mem::zeroed() };
    // SAFETY: `set` is a live signal set; the calls only change it and this thread's mask.
    let blocked = unsafe {
        libc::sigemptyset(&mut set);
        for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
            libc::sigaddset(&mut set, signal);
        }
        libc::pthread_sigmask(libc::SIG_BLOCK, &set, std::ptr::null_mut()) == 0
    };
    if !blocked {
        return false;
    }
    let waiting = std::thread::Builder::new().name(String::from("sylo-home-signals")).spawn(move || {
        let mut signal: libc::c_int = 0;
        // SAFETY: `set` is the signal set blocked above and `signal` a place for the one that came.
        while unsafe { libc::sigwait(&set, &mut signal) } != 0 {}
        stop.request();
    });
    waiting.is_ok()
}

/// A second agent says so where launchd keeps what it says; the first holds the log.
pub(super) fn already_running(_: &Places) {
    log::event("home.agent.already_running", &[]);
}

/// A Mac hears a stop through the signals alone, held from the agent's start.
pub(super) struct Stopping;

impl Stopping {
    pub(super) fn listen(_: &str, _: &Arc<Stop>, _: &dyn Sink) -> Option<Self> {
        Some(Self)
    }
}

/// What a Mac runs: always the pinned component, and the home's bundle when the app carries it. A test may run another program on a bundle it names
/// (`told`), which no build of the app can.
pub(super) struct Given {
    #[cfg(test)]
    told: Option<Told>,
}

/// A test's program in place of the pinned component, and the home's bundle's configuration in place of the app's.
#[cfg(test)]
struct Told {
    program: PathBuf,
    config: PathBuf,
}

/// The component, checked and made ready each time it is asked for.
type Component = Box<dyn Fn() -> Result<Verified, Refusal> + Sync>;

impl Given {
    pub(super) const fn of_this_build(_: &str) -> Self {
        Self {
            #[cfg(test)]
            told: None,
        }
    }

    pub(super) const fn pin(&self) -> Option<Pin> {
        component::PINNED
    }

    /// Where a runtime left behind must be to be this home's.
    pub(super) fn runtime_folder(&self, places: &Places) -> PathBuf {
        places.runtime()
    }

    pub(super) fn bundled_config(&self) -> Option<PathBuf> {
        #[cfg(test)]
        if let Some(told) = &self.told {
            return Some(told.config.clone());
        }
        bundled_config()
    }

    /// The component as `pin` makes it ready, checked just now, each time it is called.
    pub(super) fn component(&self, identifier: &str, pin: Pin, places: &Places, sink: &Arc<dyn Sink>) -> Component {
        #[cfg(test)]
        if let Some(told) = &self.told {
            let program = told.program.clone();
            return Box::new(move || Ok(Verified::unchecked(&program, tests::TOLD_VERSION)));
        }
        let link = Link::of_this_build(identifier, pin.version);
        let check = Check::this_app();
        let runtime = places.runtime();
        let sink = Arc::clone(sink);
        Box::new(move || {
            let source = link.as_ref().map(|(link, key)| (link as &dyn Source, *key));
            let ready = component::ready(&runtime, &pin, Arch::this(), source, &check, FIXTURE);
            for refusal in &ready.refused {
                sink.event("home.component.refused", &[("reason", refusal.number())]);
            }
            ready.component
        })
    }

    pub(super) fn args(&self, bridged: &Bridged, config: &Path, places: &Places) -> Vec<OsString> {
        supervise::args(config, &places.objects(), &places.blobs(), &bridged.socket)
    }

    pub(super) fn env(&self, _: &Places) -> Vec<(OsString, OsString)> {
        Vec::new()
    }

    pub(super) fn timing(&self) -> Timing {
        Timing::default()
    }

    pub(super) fn watch_sleep(&self, told: impl Fn(Power) + Send + Sync + 'static) -> bool {
        sleep::watch(told)
    }
}

/// The bridge's socket, in a short private place, answered from now on.
pub(super) struct Bridged {
    socket: PathBuf,
}

impl Bridged {
    pub(super) fn serve(
        identifier: &str,
        peer: Arc<AtomicU32>,
        answers: Arc<dyn bridge::Answerer>,
        log: Arc<dyn Sink>,
        leaving: Arc<AtomicBool>,
    ) -> Option<Self> {
        let socket = bridge::folder_for(identifier, bridge::user_temp().as_deref(), own_uid()).and_then(|folder| bridge::place(&folder).ok())?;
        bridge::Bridge::bind(&socket).and_then(|bound| bound.serve(peer, answers, log, leaving)).ok()?;
        Some(Self { socket })
    }

    pub(super) fn close(&self) {
        let _ = std::fs::remove_file(&self.socket);
    }
}

/// What runs beside the runtime on a Mac: an update under way across the restart, the updates' watch and the watch of the home, with the leave's turn.
pub(super) struct Beside {
    start: update::Start,
    /// The device record this start reads, which the watch compares with what is on disk later (a take-in writes a new one).
    started_with: Option<Hosted>,
    host: Option<Arc<update::Host>>,
}

impl Beside {
    /// An update under way across the restart, first (`update`): a build on probation, or one that has gone back and ends for launchd, as `None`.
    pub(super) fn begin(places: &Places, version: &str, log: &dyn Sink) -> Option<Self> {
        let start = update::on_start(&update::record::Files::under(places.root()), &places.objects(), version, &update::judge(), log);
        if start == update::Start::RolledBack {
            return None;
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
        if !leaving::stays_at_start(action, agent.places.root().join(leave::FILE).exists()) {
            agent.log.event("home.agent.not_home", &[]);
            written.put(Status::Failed, 0, Some(Code::NotHome));
            return Some(0);
        }
        None
    }

    pub(super) fn start_updates(&mut self, agent: &Agent<'_>, updating: &Arc<AtomicBool>) {
        self.host = agent.keeper.and_then(|keeper| {
            let host = Arc::new(update::Host::of_this_build(agent.identifier, agent.version, agent.places)?);
            let runtime = super::update_runtime(agent, *keeper.account(), updating);
            host.watch(self.start.clone(), runtime, Arc::new(UpdateEnds { stop: Arc::clone(agent.stop) }), Arc::clone(agent.stop), Arc::clone(agent.log));
            Some(host)
        });
    }

    /// The take-in and a move in (`watch`), and beside them the leave's turn (`leave_turn`), as a PC's.
    pub(super) fn watch_home(&mut self, agent: &Agent<'_>, ended: &Arc<Ended>) {
        watch::watch_home(agent, self.started_with.take(), ended, leave_turn(agent, ended));
    }

    /// Wipes the home if the watch said to once the runtime stopped, and gives the exit it ends with: 1 for a wipe that couldn't finish, which launchd starts
    /// again, as it isn't clean.
    pub(super) fn wiped(&self, agent: &Agent<'_>, ended: &Ended) -> Option<i32> {
        let reason = ended.wipe.load(Ordering::SeqCst);
        (reason != 0).then(|| leaving::wipe_home(agent.places, agent.log.as_ref(), reason, || unregistered(agent.identifier)))
    }

    /// An update's end, once the supervisor stopped, and the exit it ends with when it has one.
    pub(super) fn finish_update(&self, agent: &Agent<'_>) -> Option<i32> {
        let host = self.host.as_ref()?;
        if !agent.stop.requested() {
            host.supervisor_ended();
        }
        host.finish(agent.log.as_ref())
    }
}

/// The drain's end of the agent (`update::drain`): the supervisor's stop.
struct UpdateEnds {
    stop: Arc<Stop>,
}

impl update::drain::Ends for UpdateEnds {
    fn stop(&self) {
        self.stop.request();
    }
}

/// launchd's agent unregistered, once the home's folder is gone: never by a test's agent, which registered nothing and touches nothing of the system's.
fn unregistered(identifier: &str) -> bool {
    cfg!(test) || super::super::register::unregister_this_build(identifier)
}

/// The home's own bundle's configuration inside this app (`Contents/Resources/home/config.capnp`), sealed by its signature; `None` for a
/// build that carries none, which runs the fixture.
pub fn bundled_config() -> Option<PathBuf> {
    bundled_config_of(&std::env::current_exe().ok()?)
}

/// The bundle's configuration in the app whose executable (`Contents/MacOS/<name>`) is `executable`, when it is there.
fn bundled_config_of(executable: &Path) -> Option<PathBuf> {
    let config = executable.parent()?.parent()?.join("Resources").join("home").join("config.capnp");
    config.is_file().then_some(config)
}

/// What's free for this person on the volume holding `folder`, as the system says now: the blocks `statfs` counts free to a user who isn't root, as a write
/// would meet them. `None` when it won't say, and then the runtime is told nothing of its drive and an import asks the runtime alone.
pub(super) fn free_bytes(folder: &Path) -> Option<u64> {
    let path = CString::new(folder.as_os_str().as_bytes()).ok()?;
    // SAFETY: an all-zero `statfs` is a valid value of the plain C struct the call fills.
    let mut found: libc::statfs = unsafe { std::mem::zeroed() };
    // SAFETY: `path` is a NUL-terminated string and `found` is writable memory of the struct's size, both outliving the call.
    let status = unsafe { libc::statfs(path.as_ptr(), &mut found) };
    if status != 0 {
        return None;
    }
    found.f_bavail.checked_mul(u64::from(found.f_bsize))
}

#[cfg(test)]
mod tests;
