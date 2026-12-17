//! The agent's main: `sylo-desktop --home`, as launchd runs it on a Mac (`register`) and the person's Scheduled Task on Windows (`login_task`). It builds no
//! window anyone can see, tray or web view, and touches nothing of the window's; it hosts your Sylo's runtime until it is asked to stop.
//!
//! In order, the same code on both systems: the panic hook (`diagnostics`, the agent's own records), the home's folders, the lock that keeps one agent per
//! person (a second one ends at once, cleanly), the agent's log with its error reports (`keeper::report`: the last run's panics sent now, and the few
//! failures it reports as it logs them), the ways it hears a stop, then the runtime: its program (the pinned component, or on Windows a developer's build's
//! program it is told), the keeper (when `device.json` names this computer's device) and this start's per-boot secret, the bridge, any runtime an earlier
//! agent left running, the configuration, and the supervisor, with the computer held awake while it runs and its output read (`supervise::output`). Each status is
//! written to `state.json`.
//!
//! What only one system does has its seam here, each in that system's own file (`macos`, `windows`): `hold_signals` and `Stopping`, how a stop reaches the
//! agent; `Given`, what it runs; `Bridged`, how the runtime reaches it; and `Beside`, everything else that runs beside the runtime: the app's updates and
//! what a home its chain no longer names does. The watch's take-in and move paths are `watch`'s, and the leave with its wipe `leaving`'s, on both.
//!
//! Its exit says what should happen next: 0 for "nothing to do until the next login" (stopped, a second agent, no component pinned, or one that failed its
//! check, which no restart would change, or a home that is no longer this computer, wiped), and 1 for a start again: a take-in just finished, a wipe that
//! couldn't finish, or a failure a restart may cure (the folders, the ways of stopping, the bridge's socket, the configuration), which launchd retries at its
//! own pace. Downloads that fail are retried by the supervisor itself. A window that waits on an agent which ended with 0 waits only a few minutes for it.

use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use super::awake;
use super::component::Refusal;
use super::keeper::device::{Hosted, Unread};
use super::keeper::report::own::{self, Reporting};
use super::keeper::report::{self, Reports};
use super::keeper::{Answers, Keeper, Local, system_keys};
use super::logs::{Log, Sink, said};
use super::notice::{self, Notice, Space};
use super::power::Hosting;
use super::private;
use super::sleep::Power;
use super::state::{self, Code, Runtime, State, Status};
use super::supervise::{self, FIXTURE, Output, Report, Stop, Supervisor};
use super::{Places, bridge, update};
use crate::diagnostics;
use crate::local_model::choice::Files;

mod leaving;
#[cfg(target_os = "macos")]
mod macos;
mod watch;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "macos")]
use macos as system;
#[cfg(target_os = "windows")]
use windows as system;

#[cfg(target_os = "macos")]
pub use macos::bundled_config;
#[cfg(all(target_os = "windows", debug_assertions))]
pub use windows::told;
#[cfg(target_os = "windows")]
pub use windows::{HOME_VERSION, ask_to_stop, bundled_config};

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX)).unwrap_or_default()
}

/// How often the keeper's chain is looked at while the agent hosts.
const HOSTS_EVERY: Duration = Duration::from_secs(30);

/// How often the watch reads a take-in's head back, when the agent has been up for `waited`: often at first, rarely once it has waited long.
fn take_in_every(waited: Duration) -> Duration {
    const EVERY: Duration = Duration::from_secs(2);
    const SOON: Duration = Duration::from_secs(120);
    const LATER: Duration = Duration::from_secs(60);
    const LONG: Duration = Duration::from_secs(3600);
    const RARELY: Duration = Duration::from_secs(600);
    match waited {
        waited if waited < SOON => EVERY,
        waited if waited < LONG => LATER,
        _ => RARELY,
    }
}

/// What `state.json` says, kept between reports, and what the keeper and the local secret are told of the runtime's starts.
struct Written {
    path: std::path::PathBuf,
    version: Mutex<Option<String>>,
    keeper: Option<Arc<Keeper>>,
    local: Arc<Local>,
}

impl Written {
    fn put(&self, status: Status, restarts: u32, code: Option<Code>) {
        let version = self.version.lock().unwrap_or_else(PoisonError::into_inner).clone();
        let runtime = Runtime { status, restarts, at: now_ms(), version, code };
        let _ = state::write(&self.path, &State::new(std::process::id(), runtime));
    }

    fn report(&self, report: Report) {
        match report {
            Report::Starting { version, restarts } => {
                *self.version.lock().unwrap_or_else(PoisonError::into_inner) = Some(version);
                // A new runtime: a new activation, which gets nothing until its own ticket, and no port until it listens.
                self.local.set_port(0);
                if let Some(keeper) = &self.keeper {
                    keeper.runtime_started();
                }
                self.put(Status::Starting, restarts, None);
            }
            Report::Running { restarts, port } => {
                self.local.set_port(port);
                self.put(Status::Running, restarts, None);
            }
            Report::Restarting { restarts, code, failing } => {
                self.local.set_port(0);
                self.put(if failing { Status::Failing } else { Status::Restarting }, restarts, Some(code));
            }
            Report::Refused(_) => self.put(Status::Failed, 0, Some(Code::ComponentRefused)),
            Report::Stopped => {
                self.local.set_port(0);
                self.put(Status::Stopped, 0, None);
            }
        }
    }
}

/// What this start of the agent is, as the work beside its runtime needs to know it.
#[cfg_attr(target_os = "windows", allow(dead_code, reason = "what only the Mac's work beside the runtime reads so far"))]
struct Agent<'a> {
    identifier: &'a str,
    version: &'a str,
    places: &'a Places,
    local: &'a Arc<Local>,
    stop: &'a Arc<Stop>,
    log: &'a Arc<dyn Sink>,
    /// The keeper, if this computer hosts: never the take-in's.
    keeper: Option<&'a Arc<Keeper>>,
    /// The account the keeper hosts, or moves in.
    account: Option<[u8; 32]>,
    /// The move statement the take-in's keeper is under, when the keeper is that (base64url).
    taking_in: Option<&'a str>,
    /// The runtime's own stop, which the agent's asks too, and set once a leave past its head stopped it for good (`leaving::holds_back`).
    runtime_stop: &'a Arc<Stop>,
    held_back: &'a Arc<AtomicBool>,
}

/// Runs the agent for the app `identifier` at `version`, and gives its exit status once the error reports it sent are on their way.
pub fn run(identifier: &str, version: &str) -> i32 {
    let code = host(identifier, version, &system::Given::of_this_build(identifier));
    report::settle();
    code
}

fn host(identifier: &str, version: &str, given: &system::Given) -> i32 {
    diagnostics::install_for_agent(identifier, version);
    let stop = Arc::new(Stop::default());
    // Before any thread starts, so on a Mac every thread has the signals blocked and only the waiting one takes them.
    if !system::hold_signals(&stop) {
        said("home.agent.no_signals", &[]);
        return 1;
    }
    let Some(places) = Places::of(identifier) else {
        said("home.agent.no_home", &[]);
        return 1;
    };
    // Nothing to do until the drive is back: the login task starts this again each minute, which finds it.
    if places.away() {
        said("home.agent.away", &[]);
        return 1;
    }
    if places.make().is_err() {
        said("home.agent.places", &[]);
        return 1;
    }
    // The move back's decisions and the wipe's outcome outlive the home's folder, and the agent's log in it, beside the app's own log.
    if let Some(folder) = crate::hands::log::app_folder(identifier) {
        crate::hands::log::keep_leave(folder.join(crate::hands::log::LEAVE_FILE));
    }
    let Some(lock) = private::lock(&places.lock()) else {
        system::already_running(&places);
        return 0;
    };
    // What this build carries, said once by the agent that holds the lock: the window offers what needs it only while this very process
    // runs, known by its number and its start. A start that can't be read says nothing, and no earlier agent's word is left standing.
    match supervise::started(std::process::id()) {
        Some(start) => {
            let _ = state::write_carries(&places.carries(), &state::Carries::this_build(std::process::id(), start));
        }
        None => {
            let _ = std::fs::remove_file(places.carries());
        }
    }
    let agent_log: Arc<dyn Sink> = Arc::new(Log::new(&places.logs()));
    let reports = Arc::new(Reports::of_this_build(&places.logs(), Arc::clone(&agent_log)));
    let sink: Arc<dyn Sink> = Arc::new(Reporting::new(agent_log, Arc::clone(&reports), version));
    sink.event("home.agent.started", &[]);
    // Taken by the one agent that holds the lock, and reported by it, as no page runs beside it.
    if let Some(data) = diagnostics::folder(identifier) {
        own::report_panics(&reports, &diagnostics::take_agent_panics(&data));
    }
    let Some(_stopping) = system::Stopping::listen(identifier, &stop, sink.as_ref()) else {
        sink.event("home.agent.no_stop", &[]);
        return 1;
    };
    let Some(mut beside) = system::Beside::begin(&places, version, sink.as_ref()) else {
        return 1;
    };
    let Ok(local) = Local::new(places.root())
        .map(|local| Arc::new(local.with_model(model_files(identifier, &places)).with_reports(reports).with_buckets(bucket_routes(identifier, &places))))
    else {
        sink.event("home.agent.no_secret", &[]);
        return 1;
    };
    let hosted = keeper_of(identifier, &places, &sink);
    // The take-in's keeper (a move in, before the commit) keeps no home: no notice and no update is the agent's then.
    let taking_in = hosted.as_ref().and_then(|hosted| hosted.taking_in.clone());
    let move_account = hosted.as_ref().map(|hosted| hosted.account);
    let account = move_account.filter(|_| taking_in.is_none());
    let keeper = hosted.map(|hosted| Arc::new(hosted.keeper));
    let home_keeper = keeper.clone().filter(|_| taking_in.is_none());
    let written = Written { path: places.state(), version: Mutex::new(None), keeper: keeper.clone(), local: Arc::clone(&local) };
    let (runtime_stop, held_back) = (Arc::new(Stop::default()), Arc::new(AtomicBool::new(false)));
    stop.also(&runtime_stop);
    let agent = Agent {
        identifier,
        version,
        places: &places,
        local: &local,
        stop: &stop,
        log: &sink,
        keeper: home_keeper.as_ref(),
        account: move_account,
        taking_in: taking_in.as_deref(),
        runtime_stop: &runtime_stop,
        held_back: &held_back,
    };
    // A home whose account's chain no longer names this computer runs nothing until a new take-in (home spec, rule 8), and a leave it keeps the folder for
    // runs no runtime while it waits for the cloud's word.
    if let Some(keeper) = home_keeper.as_ref().filter(|keeper| keeper.hosts() == Some(false)) {
        if let Some(code) = beside.not_home(&agent, keeper, &written) {
            return code;
        }
        held_back.store(true, Ordering::SeqCst);
        sink.event("home.agent.held_back", &[("start", 1)]);
    }
    let Some(pin) = given.pin() else {
        sink.event("home.agent.no_component", &[]);
        written.put(Status::Failed, 0, Some(Code::NoComponent));
        return 0;
    };
    let (peer, leaving) = (Arc::new(AtomicU32::new(0)), Arc::new(AtomicBool::new(false)));
    let answers: Arc<dyn bridge::Answerer> = Arc::new(Answers { keeper: keeper.clone(), local: Arc::clone(&local) });
    let Some(bridged) = system::Bridged::serve(identifier, Arc::clone(&peer), answers, Arc::clone(&sink), Arc::clone(&leaving)) else {
        sink.event("home.agent.no_bridge", &[]);
        written.put(Status::Failed, 0, Some(Code::Bridge));
        return 1;
    };
    supervise::end_left_behind(&places.started(), &given.runtime_folder(&places), sink.as_ref());
    // The home's own bundle, inside the app and sealed by its signature, when this build carries one; the fixture otherwise.
    let bundled = given.bundled_config();
    let written_config = bundled.clone().map_or_else(|| supervise::write_fixture(&places.runtime().join(FIXTURE)), Ok);
    let Ok(config) = written_config else {
        sink.event("home.agent.no_config", &[]);
        written.put(Status::Failed, 0, Some(Code::Config));
        leaving.store(true, Ordering::SeqCst);
        return 1;
    };
    let component = given.component(identifier, pin, &places, &sink);
    sink.event("home.agent.bundle", &[("bundled", u64::from(bundled.is_some()))]);
    // On a computer that hosts, the agent updates the app itself (`update`); once its drain says `update`, no other notice goes.
    let updating = Arc::new(AtomicBool::new(false));
    beside.start_updates(&agent, &updating);
    // Held awake while it hosts and the person's switch (`awake`) is on, which it follows while it runs.
    let power = Hosting::default();
    let hosting = awake::Holder::new(move |on| power.set(on));
    if hosting.follow(places.root().to_path_buf(), Arc::clone(&leaving)).is_err() {
        sink.event("home.agent.no_awake_switch", &[]);
    }
    // The runtime's notices (home spec, rule 47): a start once it listens and with each health check, the drive's room as it crosses rule 36's line,
    // and the computer's sleep and wake.
    if let Some(account) = account {
        let (local_starts, leaving_starts, updating_starts) = (Arc::clone(&local), Arc::clone(&leaving), Arc::clone(&updating));
        let (store, disk_log) = (places.objects(), Arc::clone(&sink));
        let started = std::thread::Builder::new()
            .name(String::from("sylo-home-notices"))
            .spawn(move || starts(&local_starts, &account, &store, &leaving_starts, &updating_starts, disk_log.as_ref()));
        if started.is_err() {
            sink.event("home.agent.no_notices", &[]);
        }
        let local_power = Arc::clone(&local);
        let power_log = Arc::clone(&sink);
        let updating_power = Arc::clone(&updating);
        let watched = given.watch_sleep(move |power| tell_power(power, &local_power, &account, &updating_power, power_log.as_ref()));
        if !watched {
            sink.event("home.agent.no_power", &[]);
        }
    }
    let ended = Arc::new(Ended::default());
    beside.watch_home(&agent, &ended);
    watch_drive(&places, &lock, &stop, &ended, &sink, DRIVE_LOOK_EVERY);
    let report = |report: Report| written.report(report);
    let output = Output::new(&places.logs(), Arc::clone(&sink));
    let supervisor = Supervisor {
        component: &component,
        args: given.args(&bridged, &config, &places),
        env: given.env(&places),
        cwd: places.root().to_path_buf(),
        started: places.started(),
        peer: &peer,
        stop: &runtime_stop,
        report: &report,
        log: sink.as_ref(),
        output: &output,
        timing: given.timing(),
    };
    let ran = if held_back.load(Ordering::SeqCst) {
        written.put(Status::Stopped, 0, None);
        Ok(())
    } else {
        // Said before the component is made ready, which may be a download of minutes: a take-in waiting on this agent knows it came up.
        written.put(Status::Starting, 0, None);
        supervisor.run()
    };
    local.set_port(0);
    hosting.end();
    leaving.store(true, Ordering::SeqCst);
    bridged.close();
    // The runtime stopped for a leave past its head: the agent waits, its watch wiping on the cloud's word, until that or a stop (a logout, an update) ends it.
    if held_back.load(Ordering::SeqCst) {
        until_stopped(&stop, HELD_LOOK_EVERY);
    }
    match ran {
        Ok(()) => sink.event("home.agent.stopped", &[]),
        Err(refusal) => {
            sink.event("home.agent.refused", &[("reason", refusal.number())]);
            // Nothing on disk and nowhere to download it from: as good as no component at all.
            if refusal == Refusal::NoSource {
                written.put(Status::Failed, 0, Some(Code::NoComponent));
            }
        }
    }
    // The login task's next start finds the drive, or says it's away.
    if ended.drive_gone.load(Ordering::SeqCst) {
        return 1;
    }
    if let Some(code) = beside.wiped(&agent, &ended) {
        return code;
    }
    // The take-in wrote `device.json`, which the agent reads only at its start: launchd starts it again for an exit that isn't clean.
    if ended.taken_in.load(Ordering::SeqCst) {
        return 1;
    }
    beside.finish_update(&agent).unwrap_or(0)
}

/// How often a running agent looks for the drive of a chosen folder.
const DRIVE_LOOK_EVERY: Duration = Duration::from_secs(10);
/// How often an agent whose runtime a leave stopped looks whether it is asked to end.
const HELD_LOOK_EVERY: Duration = Duration::from_millis(250);

/// Returns once `stop` is asked, looking every `every`.
fn until_stopped(stop: &Stop, every: Duration) {
    while !stop.requested() {
        std::thread::sleep(every);
    }
}

/// The runtime as the updates ask it (`update::drain`): once a leave past its head stopped it (`held_back`), nothing is at work, so a quiet moment, a press
/// and a build on probation go on as over a runtime with nothing to do, which none would be.
struct UpdateRuntime {
    loopback: update::drain::Loopback,
    held_back: Arc<AtomicBool>,
}

impl update::drain::Runtime for UpdateRuntime {
    fn activity(&self) -> Option<update::quiet::Activity> {
        if self.held_back.load(Ordering::SeqCst) {
            return Some(update::quiet::Activity { devices: 0, runs: 0, update_needed: false });
        }
        self.loopback.activity()
    }

    fn notice_update(&self) -> Option<u16> {
        self.loopback.notice_update()
    }
}

/// The runtime the updates of `agent`, hosting `account`, ask: on its loopback, or nothing at work once a leave stopped it.
fn update_runtime(agent: &Agent<'_>, account: [u8; 32], updating: &Arc<AtomicBool>) -> Arc<dyn update::drain::Runtime> {
    let loopback = update::drain::Loopback { local: Arc::clone(agent.local), account, updating: Arc::clone(updating) };
    Arc::new(UpdateRuntime { loopback, held_back: Arc::clone(agent.held_back) })
}

/// Ends the agent when the drive of a chosen folder goes, as nothing else would: the runtime's health check reads no file, what it holds open stays dead
/// even once the drive is back, and the login task's next start does nothing while this agent runs. Only a handle sees a drive that went and came back
/// between two looks: the path is there again, on a new volume, and the handle stays dead.
fn watch_drive(places: &Places, lock: &private::Lock, stop: &Arc<Stop>, ended: &Arc<Ended>, log: &Arc<dyn Sink>, every: Duration) {
    if !places.is_chosen() {
        return;
    }
    let Ok(handle) = lock.handle() else {
        log.event("home.agent.no_drive_watch", &[]);
        return;
    };
    let (places, stop, ended, gone_log) = (places.clone(), Arc::clone(stop), Arc::clone(ended), Arc::clone(log));
    let started = std::thread::Builder::new().name(String::from("sylo-home-drive")).spawn(move || {
        if until_gone(|| places.away() || handle.metadata().is_err(), &stop, every) {
            gone_log.event("home.agent.drive_gone", &[]);
            ended.drive_gone.store(true, Ordering::SeqCst);
            stop.request();
        }
    });
    if started.is_err() {
        log.event("home.agent.no_drive_watch", &[]);
    }
}

/// Looks every `every`: true once `gone` says so, false once a stop is asked.
fn until_gone(gone: impl Fn() -> bool, stop: &Stop, every: Duration) -> bool {
    while !stop.requested() {
        if gone() {
            return true;
        }
        std::thread::sleep(every);
    }
    false
}

/// Why the agent's watch ended its runtime: the take-in finished (the agent starts again as the home's keeper), or the account's chain no
/// longer names this computer (the home is wiped).
#[derive(Default)]
struct Ended {
    taken_in: AtomicBool,
    /// The drive of a chosen folder went (`watch_drive`).
    drive_gone: AtomicBool,
    /// The home is to be wiped once the runtime stopped (home spec, rule 67), for this reason's number; 0 for none.
    wipe: AtomicU64,
}

/// How often the agent tells a listening runtime `start` again, as often as the supervisor checks its health.
const START_EVERY: std::time::Duration = std::time::Duration::from_secs(30);

/// When the runtime was last told `start`, and on which port.
#[derive(Default)]
struct StartTold(Option<(u16, std::time::Instant)>);

impl StartTold {
    /// Whether `start` is due on `port` at `now`: once it listens on a port it wasn't told on, and every `START_EVERY` after. A runtime with no port
    /// (it is starting again) forgets the last, so one that comes back on the same port is told at once too.
    fn due(&mut self, port: u16, now: std::time::Instant) -> bool {
        if port == 0 {
            self.0 = None;
            return false;
        }
        self.0.is_none_or(|(at_port, at)| at_port != port || now.saturating_duration_since(at) >= START_EVERY)
    }

    /// The runtime on `port` answered `start` at `now`, or didn't (`None`), and is asked again a second later.
    fn answered(&mut self, port: u16, now: Option<std::time::Instant>) {
        self.0 = now.map(|at| (port, at));
    }
}

/// Tells the runtime `start` once it listens on a new port, and again every `START_EVERY`, until the agent leaves or its update has said
/// `update` (`update::drain`). With each start it answers, the drive holding the store (`store`) is read, and its room told as `DiskTold` says.
fn starts(local: &Local, account: &[u8; 32], store: &Path, leaving: &AtomicBool, updating: &AtomicBool, log: &dyn Sink) {
    let mut told = StartTold::default();
    let mut disk = DiskTold::default();
    while !leaving.load(Ordering::SeqCst) && !updating.load(Ordering::SeqCst) {
        let port = local.port();
        if told.due(port, std::time::Instant::now()) {
            let answered = notice::send(port, account, local.agent(), Notice::Start);
            // Asked again a second later when it didn't answer, as at its start.
            told.answered(port, (answered == Some(200)).then(std::time::Instant::now));
            if answered == Some(200) {
                disk.tell(port, system::free_bytes(store), |said| notice::send(port, account, local.agent(), said), log);
            }
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
}

/// What the runtime on which port was last told of the store's drive (home spec, rule 47): it is told at its first check, and then only when rule 36's
/// line is crossed, so its writes are refused while the drive is under it (rule 36) and taken again once there's room.
#[derive(Default)]
struct DiskTold(Option<(u16, Space)>);

impl DiskTold {
    /// Tells the runtime on `port` of a drive with `free` bytes, by `send`, when that isn't what it was told last. Nothing when the system won't say
    /// what is free; told again at the next check when the runtime didn't take it.
    fn tell(&mut self, port: u16, free: Option<u64>, send: impl FnOnce(Notice) -> Option<u16>, log: &dyn Sink) {
        let Some(space) = free.map(Space::of) else { return };
        if self.0 == Some((port, space)) {
            return;
        }
        let answered = send(Notice::Disk(space));
        log.event("home.agent.disk", &[("low", u64::from(space == Space::Low)), ("status", u64::from(answered.unwrap_or(0)))]);
        if answered == Some(200) {
            self.0 = Some((port, space));
        }
    }
}

/// Tells the runtime what the computer's power said, and logs how it answered.
fn tell_power(power: Power, local: &Local, account: &[u8; 32], updating: &AtomicBool, log: &dyn Sink) {
    let notice = if power == Power::WillSleep { Notice::Sleep } else { Notice::Wake };
    if notice == Notice::Wake && updating.load(Ordering::SeqCst) {
        return;
    }
    let answered = notice::send(local.port(), account, local.agent(), notice);
    log.event("home.agent.notice", &[("sleep", u64::from(notice == Notice::Sleep)), ("status", u64::from(answered.unwrap_or(0)))]);
}

/// The keeper this start's is, with the account it hosts or moves in, and the statement it is under when it's the take-in's before its commit (a move in).
struct KeptHome {
    keeper: Keeper,
    account: [u8; 32],
    taking_in: Option<String>,
}

/// The bytes free on the volume `folder` is on, if the system can say.
pub fn free_bytes(folder: &Path) -> Option<u64> {
    system::free_bytes(folder)
}

/// The buckets the person brought: the places file in the app's data folder and the keystore their keys are in.
fn bucket_routes(identifier: &str, places: &Places) -> Arc<super::bucket::routes::Routes> {
    let buckets = super::bucket::Buckets::under(places.data());
    let buckets = match system_keys(identifier, places) {
        Some(keys) => buckets.with_keys(Arc::from(keys)),
        None => buckets,
    };
    let objects = places.objects();
    Arc::new(super::bucket::routes::Routes::new(buckets, Arc::new(move || system::free_bytes(&objects))))
}

/// Where the person's own model choice and its key are kept: the app's data folder (with the choice an earlier build kept in the home's folder, still read),
/// and the keystore the keeper opens the home's keys with.
fn model_files(identifier: &str, places: &Places) -> Files {
    let files = Files::under(places.data()).with_legacy(places.root());
    match system_keys(identifier, places) {
        Some(keys) => files.with_keys(Arc::from(keys)),
        None => files,
    }
}

/// The keeper of the home the take-in named on this computer, with this build's keys and the system's network, and the account it hosts, during a
/// move's tail with its record; before a move in's commit, the take-in's keeper, under its statement; `None` (and the bridge answers
/// `unavailable` for everything it would sign) while neither is there or one doesn't read.
fn keeper_of(identifier: &str, places: &Places, log: &Arc<dyn Sink>) -> Option<KeptHome> {
    let hosted = match Hosted::read(&places.device()) {
        Ok(hosted) => hosted,
        Err(Unread::Missing) => return watch::take_in_keeper(identifier, places, log),
        Err(unread) => {
            log.event(
                "home.keeper.no_device",
                &[(
                    "reason",
                    match unread {
                        Unread::Missing => 1,
                        Unread::Unsafe => 2,
                        Unread::Malformed => 3,
                    },
                )],
            );
            return None;
        }
    };
    let account = hosted.account;
    let keys = system_keys(identifier, places)?;
    let made = Keeper::new(hosted, places.root(), keys, Box::new(super::keeper::net::System), Box::new(now_ms), Arc::clone(log));
    if made.is_err() {
        log.event("home.keeper.no_storage", &[]);
    }
    made.ok().map(|keeper| KeptHome { keeper: watch::in_a_move(keeper, places), account, taking_in: None })
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead as _, BufReader, Read as _, Write as _};
    use std::net::{Ipv4Addr, TcpListener};
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use super::{DiskTold, Local, Power, Written, tell_power, until_gone};
    use crate::hands::b64u;
    use crate::hands::testing::TempDir;
    use crate::home::keeper::LOCAL_FILE;
    use crate::home::logs::Recorded;
    use crate::home::notice::{MIN_FREE, Notice, Space};
    use crate::home::private;
    use crate::home::state::{self, Code, Status};
    use crate::home::supervise::{Report, Stop};

    fn written(folder: &Path) -> (Written, Arc<Local>) {
        let local = Arc::new(Local::new(folder).expect("a secret"));
        (Written { path: folder.join(state::FILE), version: Mutex::new(None), keeper: None, local: Arc::clone(&local) }, local)
    }

    /// The runtime hears of the drive at its first check and when rule 36's line is crossed, not at every check; a new runtime hears again.
    #[test]
    fn the_drive_is_told_at_the_first_check_and_at_each_crossing_and_never_twice_alike() {
        let mut disk = DiskTold::default();
        let log = Recorded::default();
        let mut said = Vec::new();
        let roomy = Some(MIN_FREE * 3);
        let tight = Some(MIN_FREE - 1);
        for (port, free, answer) in [
            (7, roomy, 200),
            (7, roomy, 200),
            (7, tight, 200),
            (7, tight, 200),
            (7, None, 200),
            (7, roomy, 503),
            (7, roomy, 200),
            (7, roomy, 200),
            (8, roomy, 200),
        ] {
            disk.tell(
                port,
                free,
                |notice| {
                    said.push((port, notice));
                    Some(answer)
                },
                &log,
            );
        }
        let room = Notice::Disk(Space::Room);
        let low = Notice::Disk(Space::Low);
        assert_eq!(said, [(7, room), (7, low), (7, room), (7, room), (8, room)], "a refused notice is told again, and a system that won't say tells nothing");
        assert_eq!(log.lines()[1], "home.agent.disk low=1 status=200");
        assert_eq!(log.lines()[2], "home.agent.disk low=0 status=503");
    }

    /// While a leave past its head holds the runtime back, the updates find nothing at work, asking no runtime; before it, they ask the runtime.
    #[test]
    fn the_updates_find_nothing_at_work_once_a_leave_held_the_runtime_back() {
        use crate::home::update::drain::Runtime as _;
        let dir = TempDir::new("home-update-held");
        let local = Arc::new(Local::new(dir.path()).expect("a secret"));
        let held_back = Arc::new(AtomicBool::new(false));
        let loopback = crate::home::update::drain::Loopback { local: Arc::clone(&local), account: [7; 32], updating: Arc::new(AtomicBool::new(false)) };
        let runtime = super::UpdateRuntime { loopback, held_back: Arc::clone(&held_back) };
        assert_eq!(runtime.activity(), None, "no runtime listening, and none held back: it didn't answer");
        held_back.store(true, Ordering::SeqCst);
        let idle = runtime.activity().expect("nothing at work");
        assert_eq!((idle.devices, idle.runs, idle.update_needed), (0, 0, false));
    }

    #[test]
    fn an_agent_whose_runtime_is_held_back_waits_for_its_stop_alone() {
        let stop = Arc::new(Stop::default());
        let asked = Arc::clone(&stop);
        // Timed from before the spawn: a thread that starts late (Windows, a loaded runner) would otherwise see less than the 50 ms slept below.
        let began = std::time::Instant::now();
        let waited = std::thread::spawn(move || {
            super::until_stopped(&asked, Duration::from_millis(5));
            began.elapsed()
        });
        std::thread::sleep(Duration::from_millis(50));
        assert!(!waited.is_finished());
        stop.request();
        assert!(waited.join().expect("it ended") >= Duration::from_millis(50));
    }

    #[test]
    fn it_looks_until_the_drive_goes_and_a_stop_is_no_drive_gone() {
        let stop = Stop::default();
        let looks = AtomicU32::new(0);
        assert!(until_gone(|| looks.fetch_add(1, Ordering::SeqCst) == 2, &stop, Duration::ZERO));
        assert_eq!(looks.load(Ordering::SeqCst), 3);
        stop.request();
        assert!(!until_gone(|| true, &stop, Duration::ZERO));
    }

    /// Waits for what `watch_drive` does in its own thread, long past its looks.
    #[cfg(target_os = "windows")]
    fn soon(done: impl Fn() -> bool) -> bool {
        let until = std::time::Instant::now() + Duration::from_secs(10);
        while !done() && std::time::Instant::now() < until {
            std::thread::sleep(Duration::from_millis(5));
        }
        done()
    }

    #[cfg(target_os = "windows")]
    fn watched(places: &crate::home::Places, lock: &private::Lock) -> (Arc<Stop>, Arc<super::Ended>, Arc<Recorded>) {
        let (stop, ended, log) = (Arc::new(Stop::default()), Arc::new(super::Ended::default()), Arc::new(Recorded::default()));
        let sink: Arc<dyn crate::home::logs::Sink> = Arc::clone(&log) as Arc<dyn crate::home::logs::Sink>;
        super::watch_drive(places, lock, &stop, &ended, &sink, Duration::from_millis(1));
        (stop, ended, log)
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn a_chosen_folder_that_goes_ends_the_agent_and_says_why() {
        let dir = TempDir::new("home-drive-gone");
        let root = dir.path().join("Sylo").join("home");
        std::fs::create_dir_all(&root).expect("a folder");
        let places = crate::home::Places::chosen(dir.path(), root.clone());
        let lock = private::lock(&dir.path().join("agent.lock")).expect("the lock");
        let (stop, ended, log) = watched(&places, &lock);
        std::thread::sleep(Duration::from_millis(50));
        assert!(!stop.requested(), "the folder is there");
        std::fs::remove_dir_all(&root).expect("gone");
        assert!(soon(|| stop.requested()));
        assert!(soon(|| log.has("home.agent.drive_gone")));
        assert!(ended.drive_gone.load(Ordering::SeqCst), "told before the stop, so the agent's end reads it");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn the_usual_folder_is_not_watched_as_it_is_made_as_needed() {
        let dir = TempDir::new("home-drive-usual");
        let places = crate::home::Places::under(dir.path());
        let lock = private::lock(&dir.path().join("agent.lock")).expect("the lock");
        let (stop, ended, _log) = watched(&places, &lock);
        std::thread::sleep(Duration::from_millis(50));
        assert!(!stop.requested());
        assert!(!ended.drive_gone.load(Ordering::SeqCst));
    }

    #[test]
    fn dropping_a_lock_lets_it_go_though_a_second_handle_stays() {
        let dir = TempDir::new("home-lock-handle");
        let path = dir.path().join("agent.lock");
        let held = private::lock(&path).expect("the first takes it");
        let handle = held.handle().expect("a second handle");
        assert!(handle.metadata().is_ok());
        drop(held);
        let again = private::lock(&path);
        assert!(again.is_some(), "free, with the second handle still open");
        drop(handle);
    }

    #[test]
    fn start_is_told_on_each_new_port_every_half_minute_and_at_once_after_a_restart_on_the_same_port() {
        let mut told = super::StartTold::default();
        let now = std::time::Instant::now();
        assert!(!told.due(0, now), "no port: nothing to tell");
        assert!(told.due(4242, now));
        told.answered(4242, None);
        assert!(told.due(4242, now), "asked again when it didn't answer");
        told.answered(4242, Some(now));
        assert!(!told.due(4242, now + std::time::Duration::from_secs(29)));
        assert!(told.due(4242, now + super::START_EVERY));
        assert!(told.due(4343, now), "a new port");
        told.answered(4242, Some(now));
        assert!(!told.due(0, now), "the runtime starts again");
        assert!(told.due(4242, now + std::time::Duration::from_secs(5)), "on the same port it is told at once");
    }

    #[test]
    fn one_agent_at_a_time() {
        let dir = TempDir::new("home-lock");
        let path = dir.path().join("agent.lock");
        let held = private::lock(&path).expect("the first takes it");
        assert!(private::lock(&path).is_none(), "a second doesn't");
        drop(held);
        assert!(private::lock(&path).is_some(), "and it is free once the first ends");
    }

    #[test]
    fn each_report_moves_the_state_and_only_a_listening_runtime_has_a_port() {
        let dir = TempDir::new("home-written");
        let (written, local) = written(dir.path());
        let path = dir.path().join(state::FILE);
        let told = dir.path().join(LOCAL_FILE);
        let status = || state::read(&path).expect("the state");

        written.report(Report::Starting { version: String::from("1.2.3"), restarts: 0 });
        assert_eq!((status().runtime.status, status().runtime.version.as_deref()), (Status::Starting, Some("1.2.3")));
        assert_eq!(status().agent, std::process::id(), "so a reader can tell whether its writer is still there");
        assert!(!told.exists());

        written.report(Report::Running { restarts: 0, port: 4242 });
        assert_eq!(status().runtime.status, Status::Running);
        assert_eq!(local.port(), 4242);
        assert!(told.exists(), "the computer's host is told where it listens");

        written.report(Report::Restarting { restarts: 1, code: Code::Crashed, failing: false });
        assert_eq!((status().runtime.status, status().runtime.restarts, status().runtime.code), (Status::Restarting, 1, Some(Code::Crashed)));
        assert_eq!(local.port(), 0);
        assert!(!told.exists());

        written.report(Report::Starting { version: String::from("1.2.3"), restarts: 1 });
        assert_eq!((status().runtime.status, status().runtime.code), (Status::Starting, None));

        written.report(Report::Restarting { restarts: 5, code: Code::NoStart, failing: true });
        assert_eq!((status().runtime.status, status().runtime.restarts, status().runtime.code), (Status::Failing, 5, Some(Code::NoStart)));

        written.report(Report::Running { restarts: 5, port: 4343 });
        written.report(Report::Stopped);
        assert_eq!((status().runtime.status, status().runtime.code), (Status::Stopped, None));
        assert_eq!(local.port(), 0);
        assert!(!told.exists(), "nothing says it still listens");
        assert_eq!(status().runtime.version.as_deref(), Some("1.2.3"), "and the window can still show which it was");
    }

    /// The runtime on a port of its own, for one notice: the request as it came, answered with `{}`.
    fn runtime_for_one_notice() -> (u16, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a port");
        let port = listener.local_addr().expect("its address").port();
        let heard = std::thread::spawn(move || {
            let (stream, _) = listener.accept().expect("the notice");
            let mut reader = BufReader::new(stream);
            let (mut head, mut line, mut length) = (String::new(), String::new(), 0_usize);
            while reader.read_line(&mut line).is_ok_and(|read| read > 2) {
                if let Some(said) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = said.trim().parse().expect("a length");
                }
                head.push_str(&line);
                line.clear();
            }
            let mut body = vec![0_u8; length];
            reader.read_exact(&mut body).expect("its body");
            reader.into_inner().write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}").expect("answered");
            format!("{head}\n{}", String::from_utf8_lossy(&body))
        });
        (port, heard)
    }

    #[test]
    fn the_computers_sleep_and_wake_reach_the_runtime_with_the_agents_secret() {
        let dir = TempDir::new("home-power");
        let local = Local::new(dir.path()).expect("a secret");
        let log = Recorded::default();
        let (updating, account) = (AtomicBool::new(false), [7_u8; 32]);
        for (power, word, line) in
            [(Power::WillSleep, "sleep", "home.agent.notice sleep=1 status=200"), (Power::Awake, "wake", "home.agent.notice sleep=0 status=200")]
        {
            let (port, heard) = runtime_for_one_notice();
            local.set_port(port);
            tell_power(power, &local, &account, &updating, &log);
            let request = heard.join().expect("the runtime");
            assert!(request.starts_with("POST /notice HTTP/1.1\r\n"), "{request}");
            assert!(request.contains(&format!("sylo-agent: {}", b64u::encode(local.agent()))), "{request}");
            assert!(request.contains(&format!(r#""notice":"{word}""#)) && request.contains(&b64u::encode(&account)), "{request}");
            assert_eq!(log.lines().last().map(String::as_str), Some(line));
        }
    }

    #[test]
    fn a_wake_waits_for_an_update_that_said_update_and_a_sleep_is_told_all_the_same() {
        let dir = TempDir::new("home-power-update");
        let local = Local::new(dir.path()).expect("a secret");
        let log = Recorded::default();
        let updating = AtomicBool::new(true);
        tell_power(Power::Awake, &local, &[7; 32], &updating, &log);
        assert!(log.lines().is_empty(), "nothing told");
        let (port, heard) = runtime_for_one_notice();
        local.set_port(port);
        tell_power(Power::WillSleep, &local, &[7; 32], &updating, &log);
        assert!(heard.join().expect("the runtime").contains(r#""notice":"sleep""#));
    }

    #[test]
    fn with_no_runtime_listening_a_notice_goes_nowhere_and_says_so() {
        let dir = TempDir::new("home-power-none");
        let local = Local::new(dir.path()).expect("a secret");
        let log = Recorded::default();
        tell_power(Power::WillSleep, &local, &[7; 32], &AtomicBool::new(false), &log);
        assert_eq!(log.lines(), ["home.agent.notice sleep=1 status=0"]);
    }
}
