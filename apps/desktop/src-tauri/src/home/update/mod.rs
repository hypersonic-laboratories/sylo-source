//! Updates on a computer that hosts your Sylo (home spec, rule 49). Every other device updates as the desktop app always has: downloaded in the
//! background and installed only when the person presses Restart (`updates`). A computer that hosts may have nobody to press it, a Mac mini in a
//! cupboard or a PC under a desk, and holds everything of your Sylo, which must get its fixes; so there, and there alone, the agent updates the app
//! itself:
//!
//! - **When** (`due`): at a quiet moment (`quiet`), unless the person turned "Update automatically" off; at once when the relay refused the
//!   runtime `update_needed` (rule 5), or this Mac's own window was refused as too old (the client protocol's `home_update_needed`), or once
//!   the run in flight ends, ten minutes at most; and at once when the person presses Restart.
//! - **What it takes** (`feed`, `stage`): only a strictly newer build of this channel (never below the highest it ever installed, never one
//!   it went back from), signed by the channel's key compiled into this app for the version the feed names, unpacked privately, this app's
//!   own code by its designated requirement, and with its own runtime component ready before anything of the running one is touched.
//! - **How** (`drain`, and `install` on a Mac, `setup` on a PC): the runtime drained within its bounds (runs in flight, `update`, the stop), its
//!   storage cloned (copied on a PC), and then on a Mac the bundles swapped in one step and the agent ends so
//!   launchd starts the new one; on a PC the app's own files kept and the new build's setup started, which ends the agent and starts the new one.
//! - **Health, and going back** (`on_start`, `Probation`): the new agent is on probation until its runtime's object starts (it answers
//!   `/activity`), three minutes at most and three starts at most. If it doesn't, the agent puts the storage's copy back and the replaced
//!   bundle (on a PC the app's kept files) in place, and ends: launchd or the login task starts the version the person had, exactly that one,
//!   and the version gone back from is never taken again. Once the object starts, the update is committed: the copy, the replaced bundle and the
//!   older component go. A PC's new build downloads its own component at its first start, within its probation, as its setup can't be run before
//!   it is installed; a Mac's new build makes its own ready before anything is touched.
//!
//! An app the person can't replace (an administrator put it where they can't write) is never installed by the agent; the window's Restart does
//! it, as on any other computer. Everything here is content-free in the log: names, numbers and codes.

pub mod drain;
pub mod feed;
#[cfg(target_os = "macos")]
pub mod install;
pub mod quiet;
pub mod record;
#[cfg(target_os = "windows")]
pub mod setup;
#[cfg(target_os = "macos")]
pub mod stage;
pub mod version;

#[cfg(test)]
mod tests;

#[cfg(target_os = "macos")]
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::Url;

use self::drain::{Bounds, Ends, Runtime};
use self::feed::Offer;
#[cfg(target_os = "macos")]
use self::install::restore;
use self::quiet::Moment;
use self::record::{Asked, Code, Files, Pending, Phase, Shown};
#[cfg(target_os = "windows")]
use self::setup::{Staged, restore};
#[cfg(target_os = "macos")]
use self::stage::{Checks, Staged};
use super::component;
use super::logs::Sink;
use super::supervise::{FIXTURE, Stop};

/// How often the agent looks: its switch, the person's ask, the runtime's activity, the hour.
const TICK: Duration = Duration::from_secs(5);
/// The first check after the agent starts, and every one after.
const FIRST_CHECK: Duration = Duration::from_secs(60);
const CHECK_EVERY: Duration = Duration::from_secs(30 * 60);
/// While the relay refuses the runtime, the feed is asked this often until it offers a newer build.
const RELAY_CHECK_EVERY: Duration = Duration::from_secs(15 * 60);
/// The longest an update the relay asked for waits on a run in flight: with the tunnel refused, a run can't reach its models anyway.
pub const RELAY_RUN_WAIT: Duration = Duration::from_secs(10 * 60);
/// How long a new build has to start its object, and how many starts it gets.
pub const PROBATION: Duration = Duration::from_secs(3 * 60);
pub const MAX_STARTS: u32 = 3;
/// The most a feed's archive is: the app is a few hundred megabytes at the very most.
const MAX_ARCHIVE: usize = 1024 * 1024 * 1024;
const FEED_TIMEOUT: Duration = Duration::from_secs(30);
const ARCHIVE_TIMEOUT: Duration = Duration::from_secs(20 * 60);

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX)).unwrap_or_default()
}

/// Why an update goes in now, for the log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    Pressed,
    Relay,
    Quiet,
}

impl Why {
    const fn number(self) -> u64 {
        match self {
            Self::Pressed => 1,
            Self::Relay => 2,
            Self::Quiet => 3,
        }
    }
}

/// What the agent is waiting on for a staged build.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Waits {
    /// The person pressed Restart.
    pub pressed: bool,
    /// This Mac's own window was refused as too old (the client protocol's `home_update_needed` or `unsupported_version`).
    pub refused: bool,
    /// When a refusal was first seen while a run was in flight.
    pub relay_since: Option<Instant>,
}

impl Waits {
    /// Whether a refusal, the relay's or the window's, asks for an update.
    pub fn needed(&self, moment: &Moment) -> bool {
        self.refused || moment.activity.is_some_and(|activity| activity.update_needed)
    }
}

/// Whether a staged build goes in now, and why: a press at once; a refusal (the relay's of the runtime, or of this Mac's window) once no
/// run is in flight, or `RELAY_RUN_WAIT` after it was first seen; otherwise a quiet moment, if the person keeps "Update automatically" on.
pub fn due(waits: &mut Waits, moment: &Moment, auto: bool, now: Instant) -> Option<Why> {
    if waits.pressed {
        return Some(Why::Pressed);
    }
    if waits.needed(moment) {
        let since = *waits.relay_since.get_or_insert(now);
        let idle = moment.activity.is_some_and(|activity| activity.runs == 0);
        if idle || now.duration_since(since) >= RELAY_RUN_WAIT {
            return Some(Why::Relay);
        }
    }
    (auto && quiet::quiet_hour(moment)).then_some(Why::Quiet)
}

/// What a press comes to once the feed was asked for it: nothing while a build is staged (that build goes in). With none staged the press ends
/// here, `Some(reached)`, whether the feed answered or not, and isn't kept: a build staged later would otherwise go in at once, unasked.
pub fn press_found_nothing(waits: &mut Waits, staged: bool, reached: bool) -> Option<bool> {
    if !waits.pressed || staged {
        return None;
    }
    waits.pressed = false;
    Some(reached)
}

/// Takes the person's ask, a press with `Installing` shown first (`installing`): a window reading between the two would otherwise find the ask
/// gone with the phase before it still shown, and end the press as up to date or failed while the agent goes on.
pub fn take_ask(files: &Files, installing: &dyn Fn()) -> Option<Asked> {
    if files.ask() == Some(Asked::Install) {
        installing();
    }
    files.take_ask()
}

/// What the agent shows as it starts: a failure the run before it said stays said until this run's first check (an install that couldn't go in
/// ends that run, and a press then reads as failed and why, never as up to date); otherwise current. Writability is judged again, so not that.
pub fn shown_at_start(before: Option<&Shown>) -> (Phase, Option<String>, Option<Code>) {
    match before {
        Some(Shown { phase: Phase::Failed, version, code, .. }) if *code != Some(Code::NotWritable) => (Phase::Failed, version.clone(), *code),
        _ => (Phase::Current, None, None),
    }
}

/// Whether the feed is asked now: the first check a minute after the agent starts, then every half hour, at once when the person asks,
/// and every quarter of an hour while the relay refuses the runtime.
pub fn check_due(last: Option<Instant>, started: Instant, now: Instant, asked: bool, update_needed: bool) -> bool {
    match last {
        None => asked || update_needed || now.duration_since(started) >= FIRST_CHECK,
        Some(last) => asked || now.duration_since(last) >= if update_needed { RELAY_CHECK_EVERY } else { CHECK_EVERY },
    }
}

/// What the agent does once its supervisor has ended.
#[derive(Debug, PartialEq, Eq)]
enum After {
    Install(Staged, Why),
    RollBack,
}

/// How a new agent starts, given the record.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Start {
    /// No update under way.
    Normal,
    /// This build was just installed: it is on probation until its object starts.
    Probation(Pending),
    /// It started too often without its object starting: it has gone back, and the agent ends so the version the person had starts.
    RolledBack,
}

/// How a bundle is judged, which the tests stand in for.
pub struct Judge<'a> {
    pub this_apps: &'a dyn Fn(&Path) -> bool,
    pub version_of: &'a dyn Fn(&Path) -> Option<String>,
}

/// The live judge: Security's check against this app's designated requirement, and the Info.plist's version.
#[cfg(target_os = "macos")]
pub fn judge() -> Judge<'static> {
    Judge { this_apps: &crate::updates::this_apps, version_of: &crate::updates::bundle_version }
}

/// The live judge: the kept files hold this app's program, signed by the publisher this build names where it names one, at the version they were kept as.
#[cfg(target_os = "windows")]
pub fn judge() -> Judge<'static> {
    setup::judge()
}

/// Puts the replaced build back at `installed`: a Mac's bundle swapped back in one step, a PC's kept files copied back.
#[cfg(target_os = "macos")]
fn put_back(previous: &Path, installed: &Path) -> std::io::Result<()> {
    install::swap(previous, installed)
}

#[cfg(target_os = "windows")]
use self::setup::put_back;

/// What the agent finds of an update when it starts, before anything else of the runtime: the probation of a build just installed, the end
/// of a rollback that put this one back, or a build that started `MAX_STARTS` times without its object starting, which goes back now.
pub fn on_start(files: &Files, objects: &Path, running: &str, judge: &Judge<'_>, log: &dyn Sink) -> Start {
    // The record names versions as the feed does, so this build's own is read as `Host` records it.
    let running = version::without_build(running);
    let mut record = files.record();
    let Some(mut pending) = record.pending.clone() else {
        return Start::Normal;
    };
    if pending.to == running {
        pending.starts = pending.starts.saturating_add(1);
        if pending.starts > MAX_STARTS {
            log.event("home.update.probation_starts", &[("starts", u64::from(pending.starts))]);
            return if roll_back(files, objects, judge, log) { Start::RolledBack } else { Start::Normal };
        }
        record.pending = Some(pending.clone());
        let _ = files.put_record(&record);
        return Start::Probation(pending);
    }
    if pending.from == running {
        // The bundle is back, and the agent ended before its record said so: the storage too, then the record.
        if pending.snapshot.exists() && restore(objects, &pending.snapshot).is_err() {
            log.event("home.update.restore_failed", &[]);
        }
        remove_staged(&pending.previous);
        record.refuse(&pending.to);
        record.pending = None;
        let _ = files.put_record(&record);
        log.event("home.update.rolled_back", &[]);
        return Start::Normal;
    }
    // Neither version runs (the person installed another by hand): what the update left is no longer anyone's way back.
    remove_staged(&pending.previous);
    let _ = std::fs::remove_dir_all(&pending.snapshot);
    record.pending = None;
    let _ = files.put_record(&record);
    log.event("home.update.pending_dropped", &[]);
    Start::Normal
}

/// Removes a bundle (on a PC, a setup or the app's kept files) the agent staged, and the staging folder it sits in (named `bundle`, the agent's own): never
/// anything else.
fn remove_staged(bundle: &Path) {
    match bundle.parent().filter(|folder| folder.file_name().is_some_and(|name| name == "bundle")) {
        Some(folder) => {
            let _ = std::fs::remove_dir_all(folder);
        }
        None => {
            let _ = std::fs::remove_dir_all(bundle);
        }
    }
}

/// Goes back from the build on probation, with its runtime stopped: only to the bundle the pending update replaced, and only when it is
/// still this app's own code at exactly the version it replaced. The storage's copy goes back first, then the bundle; the version gone back
/// from is never taken again. False when there is no way back, and nothing was changed.
pub fn roll_back(files: &Files, objects: &Path, judge: &Judge<'_>, log: &dyn Sink) -> bool {
    let mut record = files.record();
    let Some(pending) = record.pending.clone() else {
        return false;
    };
    let previous_ok = (judge.this_apps)(&pending.previous) && (judge.version_of)(&pending.previous).as_deref() == Some(pending.from.as_str());
    if !previous_ok {
        log.event("home.update.rollback_refused", &[]);
        return false;
    }
    if pending.snapshot.exists() && restore(objects, &pending.snapshot).is_err() {
        log.event("home.update.restore_failed", &[]);
        return false;
    }
    if put_back(&pending.previous, &pending.installed).is_err() {
        log.event("home.update.rollback_failed", &[]);
        return false;
    }
    // What the swap put at `previous` is the build gone back from.
    remove_staged(&pending.previous);
    record.refuse(&pending.to);
    record.pending = None;
    let _ = files.put_record(&record);
    log.event("home.update.rolled_back", &[]);
    true
}

/// Commits the build on probation: its object started. The copy of the storage, the replaced bundle and every other component go; the
/// version is the highest installed.
pub fn commit(files: &Files, runtime: &Path, keep: &[&str], log: &dyn Sink) {
    let mut record = files.record();
    let Some(pending) = record.pending.take() else {
        return;
    };
    remove_staged(&pending.previous);
    let _ = std::fs::remove_dir_all(&pending.snapshot);
    component::prune(runtime, keep);
    let higher = record.highest.as_deref().and_then(version::Version::parse) < version::Version::parse(&pending.to);
    if higher {
        record.highest = Some(pending.to.clone());
    }
    let _ = files.put_record(&record);
    log.event("home.update.committed", &[]);
}

/// Installs `staged` in place of the bundle at `installed`, with the runtime stopped: the storage cloned, the bundles swapped, the record
/// written so the new agent knows it is on probation, and the window whether the person pressed Restart for it (`why`). A PC's is
/// `setup::install_staged`.
#[cfg(target_os = "macos")]
pub fn install_staged(files: &Files, objects: &Path, staged: &Staged, installed: &Path, from: &str, why: Why, log: &dyn Sink) -> bool {
    let snapshot = files.folder().join("snapshot");
    if install::snapshot(objects, &snapshot).is_err() {
        log.event("home.update.snapshot_failed", &[]);
        return false;
    }
    let mut record = files.record();
    record.pending = Some(Pending {
        from: String::from(from),
        to: staged.version.clone(),
        installed: installed.to_path_buf(),
        previous: staged.bundle.clone(),
        snapshot: snapshot.clone(),
        at: now_ms(),
        starts: 0,
        pressed: why == Why::Pressed,
    });
    // Written before the swap: an agent that finds it with the old version running finishes it as gone back.
    if files.put_record(&record).is_err() {
        let _ = std::fs::remove_dir_all(&snapshot);
        return false;
    }
    if install::swap(&staged.bundle, installed).is_err() {
        record.pending = None;
        let _ = files.put_record(&record);
        let _ = std::fs::remove_dir_all(&snapshot);
        log.event("home.update.install_failed", &[]);
        return false;
    }
    log.event("home.update.installed", &[]);
    true
}

/// Whether the runtime's object answers (`/activity`) within `within`, asked every `step`, unless the agent is stopped first: the new build's
/// health.
pub fn probe(runtime: &dyn Runtime, stop: &Stop, within: Duration, step: Duration) -> bool {
    let started = Instant::now();
    while started.elapsed() < within && !stop.requested() {
        if runtime.activity().is_some() {
            return true;
        }
        std::thread::sleep(step);
    }
    false
}

/// The agent's update side on a computer that hosts, for this build.
pub struct Host {
    files: Files,
    objects: PathBuf,
    runtime_folder: PathBuf,
    /// This build's version without its build metadata (`version::without_build`): what it is compared with in the feed, and recorded as.
    version: String,
    channel: &'static str,
    key: &'static str,
    feed: Url,
    /// The bundle the app runs from (on a PC, its folder), and whether the agent may replace it.
    installed: Option<PathBuf>,
    writable: bool,
    /// The program's own name, which the new build is run by to make its component ready (a Mac's).
    #[cfg(target_os = "macos")]
    program: OsString,
    after: Mutex<Option<After>>,
    checks: Mutex<u64>,
}

impl Host {
    /// This build's, when it updates at all (a channel with its key) and runs from a bundle.
    pub fn of_this_build(identifier: &str, version: &str, places: &super::Places) -> Option<Self> {
        let (channel, key) = crate::updates::channel::of_this_build(identifier).ok()?;
        let feed = Url::parse(channel.feed).ok()?;
        #[cfg(target_os = "macos")]
        let (installed, program) = (crate::updates::this_bundle(), std::env::current_exe().ok()?.file_name()?.to_os_string());
        #[cfg(target_os = "macos")]
        let writable = installed.as_deref().is_some_and(install::writable);
        #[cfg(target_os = "windows")]
        let installed = setup::this_install();
        #[cfg(target_os = "windows")]
        let writable = installed.as_deref().is_some_and(setup::writable);
        let files = Files::under(places.root());
        files.make().ok()?;
        Some(Self {
            files,
            objects: places.objects(),
            runtime_folder: places.runtime(),
            version: String::from(version::without_build(version)),
            channel: channel.name,
            key,
            feed,
            installed,
            writable,
            #[cfg(target_os = "macos")]
            program,
            after: Mutex::new(None),
            checks: Mutex::new(0),
        })
    }

    pub fn files(&self) -> &Files {
        &self.files
    }

    fn show(&self, phase: Phase, version: Option<&str>, code: Option<Code>) {
        let checks = *self.checks.lock().unwrap_or_else(PoisonError::into_inner);
        self.files.show(&Shown { phase, version: version.map(String::from), code, checks, pid: std::process::id() });
    }

    /// Where a build is staged: the agent's own folder when it is on the app's volume, else a private folder beside the app (a swap only
    /// works within one volume).
    #[cfg(target_os = "macos")]
    fn staging(&self, installed: &Path) -> Option<PathBuf> {
        let parent = installed.parent()?;
        if install::same_volume(self.files.folder(), parent) {
            return Some(self.files.folder().join("bundle"));
        }
        let beside = parent.join(format!(".sylo-update-{}", super::own_uid()));
        super::private_folder(&beside).ok()?;
        Some(beside.join("bundle"))
    }

    /// Where a build is staged on a PC: the agent's own folder, as a setup is copied, never renamed, into place.
    #[cfg(target_os = "windows")]
    fn staging(&self, _: &Path) -> Option<PathBuf> {
        Some(self.files.folder().join("bundle"))
    }

    /// Asks the feed, and stages what it offers when this build may take it. False when the feed couldn't be asked or didn't answer.
    fn check(&self, staged: &mut Option<Staged>, log: &dyn Sink) -> bool {
        let Some(installed) = self.installed.clone() else {
            return false;
        };
        *self.checks.lock().unwrap_or_else(PoisonError::into_inner) += 1;
        let record = self.files.record();
        let Ok(body) = component::download(self.feed.as_str(), feed::MAX_FEED, FEED_TIMEOUT) else {
            // The feed out of reach changes nothing: what is staged stays, and the next check asks again.
            log.event("home.update.check_failed", &[]);
            return false;
        };
        let offer = feed::offer(&self.feed, &body, feed::platform())
            .filter(|offer| version::may_install(self.channel, &self.version, record.highest.as_deref(), &offer.version) && !record.refused(&offer.version));
        log.event("home.update.checked", &[("found", u64::from(offer.is_some()))]);
        let Some(offer) = offer else {
            // The feed offers nothing newer any more: a build it withdrew isn't installed.
            if let Some(withdrawn) = staged.take() {
                remove_staged(&withdrawn.bundle);
            }
            self.show(Phase::Current, None, None);
            return true;
        };
        if staged.as_ref().is_some_and(|staged| staged.version == offer.version) {
            self.show(Phase::Ready, Some(&offer.version), None);
            return true;
        }
        self.show(Phase::Downloading, Some(&offer.version), None);
        let Some(folder) = self.staging(&installed) else {
            self.show(Phase::Failed, Some(&offer.version), Some(Code::Install));
            return true;
        };
        match self.fetch_and_stage(&offer, &folder) {
            Ok(ready) => {
                log.event("home.update.staged", &[]);
                self.show(Phase::Ready, Some(&ready.version), None);
                *staged = Some(ready);
            }
            Err(code) => {
                log.event("home.update.failed", &[("code", code.number())]);
                let _ = std::fs::remove_dir_all(&folder);
                self.show(Phase::Failed, Some(&offer.version), Some(code));
            }
        }
        true
    }

    #[cfg(target_os = "macos")]
    fn fetch_and_stage(&self, offer: &Offer, folder: &Path) -> Result<Staged, Code> {
        let archive = component::download(offer.url.as_str(), MAX_ARCHIVE, ARCHIVE_TIMEOUT).map_err(|_| Code::Download)?;
        let program = self.program.clone();
        let prefetch = move |bundle: &Path, version: &str| stage::run_prefetch(&stage::program_in(bundle, &program), version, stage::PREFETCH_WAIT);
        let checks = Checks { key: self.key, this_apps: &crate::updates::this_apps, version_of: &crate::updates::bundle_version, prefetch: &prefetch };
        stage::stage(&archive, offer, &checks, folder)
    }

    /// The setup the feed names, downloaded and checked as the window's updater checks one, staged in `folder`.
    #[cfg(target_os = "windows")]
    fn fetch_and_stage(&self, offer: &Offer, folder: &Path) -> Result<Staged, Code> {
        let archive = component::download(offer.url.as_str(), MAX_ARCHIVE, ARCHIVE_TIMEOUT).map_err(|_| Code::Download)?;
        let checks = setup::Checks { key: self.key, publisher: crate::updates::publisher(), signer: &crate::updates::signer_organization };
        setup::stage(&archive, offer, &checks, folder)
    }

    /// The update thread. A build on probation (`start`) is checked first: committed once the runtime's object answers, or, if it hasn't in
    /// `PROBATION`, the agent's supervisor is ended and `finish` goes back. Then it checks, stages, waits for its moment, drains the runtime
    /// and has the supervisor end, after which `finish` installs. On a Mac where the agent can't replace the app it only says so, and the
    /// window's Restart does it.
    pub fn watch(self: &Arc<Self>, start: Start, runtime: Arc<dyn Runtime>, ends: Arc<dyn Ends + Send + Sync>, stop: Arc<Stop>, log: Arc<dyn Sink>) {
        let host = Arc::clone(self);
        let started = std::thread::Builder::new().name(String::from("sylo-home-updates")).spawn(move || {
            if matches!(start, Start::Probation(_)) && !host.probation(runtime.as_ref(), &stop, log.as_ref()) {
                return;
            }
            host.run(runtime.as_ref(), ends.as_ref(), &stop, log.as_ref());
        });
        if started.is_err() {
            self.files.show(&Shown { phase: Phase::Failed, version: None, code: Some(Code::Install), checks: 0, pid: std::process::id() });
        }
    }

    /// The probation: true once committed; false when it goes back (or the agent stopped first).
    fn probation(&self, runtime: &dyn Runtime, stop: &Stop, log: &dyn Sink) -> bool {
        if probe(runtime, stop, PROBATION, Duration::from_secs(2)) {
            commit(&self.files, &self.runtime_folder, &[component::PINNED.as_ref().map_or("", |pin| pin.version), FIXTURE], log);
            return true;
        }
        if !stop.requested() {
            log.event("home.update.unhealthy", &[]);
            *self.after.lock().unwrap_or_else(PoisonError::into_inner) = Some(After::RollBack);
            stop.request();
        }
        false
    }

    fn run(&self, runtime: &dyn Runtime, ends: &dyn Ends, stop: &Stop, log: &dyn Sink) {
        if !self.writable || self.installed.is_none() {
            log.event("home.update.not_writable", &[]);
            self.show(Phase::Failed, None, Some(Code::NotWritable));
            return;
        }
        let (phase, version, code) = shown_at_start(self.files.shown().as_ref());
        self.show(phase, version.as_deref(), code);
        let started = Instant::now();
        let (mut last, mut staged, mut waits) = (None, None::<Staged>, Waits::default());
        while !stop.requested() {
            // The window shows the press under way from here, through the check a press with nothing staged makes, until the agent ends.
            let installing = || self.show(Phase::Installing, staged.as_ref().map(|ready| ready.version.as_str()), None);
            let asked = take_ask(&self.files, &installing);
            if let Some(ask) = asked {
                log.event("home.update.asked", &[("ask", ask.number()), ("staged", u64::from(staged.is_some()))]);
            }
            if asked == Some(Asked::Install) {
                waits.pressed = true;
                // Again for a press written between the look and the take.
                installing();
            }
            waits.refused |= asked == Some(Asked::Needed);
            let moment = Moment { idle: quiet::idle(), activity: runtime.activity() };
            let update_needed = waits.needed(&moment);
            let now = Instant::now();
            let ask_feed = asked == Some(Asked::Check) || (asked.is_some() && staged.is_none());
            if check_due(last, started, now, ask_feed, update_needed) {
                last = Some(now);
                let reached = self.check(&mut staged, log);
                if let Some(reached) = press_found_nothing(&mut waits, staged.is_some(), reached) {
                    log.event("home.update.press_nothing", &[("reached", u64::from(reached))]);
                    if !reached {
                        self.show(Phase::Failed, None, Some(Code::Download));
                    }
                }
            }
            if let Some(ready) = staged.as_ref() {
                match due(&mut waits, &moment, self.files.auto(), now) {
                    Some(why) => {
                        let runs = moment.activity.map_or(0, |activity| activity.runs);
                        log.event("home.update.installing", &[("why", why.number()), ("runs", u64::from(runs))]);
                        // Waiting while your Sylo finishes its runs, then installing until the agent ends: the window shows both.
                        self.show(if runs > 0 { Phase::Waiting } else { Phase::Installing }, Some(&ready.version), None);
                        *self.after.lock().unwrap_or_else(PoisonError::into_inner) = Some(After::Install(ready.clone(), why));
                        let version = ready.version.clone();
                        drain::drain(runtime, ends, &Bounds::default(), log, &|| self.show(Phase::Installing, Some(&version), None));
                        return;
                    }
                    None if waits.relay_since.is_some() || waits.pressed => self.show(Phase::Waiting, Some(&ready.version), None),
                    None => {}
                }
            }
            std::thread::sleep(TICK);
        }
    }

    /// Once the supervisor has ended: installs a staged build or goes back from one on probation, and gives the agent's exit status (1, so
    /// launchd or the login task starts the agent again on the build now in place); `None` when there was nothing to do.
    pub fn finish(&self, log: &dyn Sink) -> Option<i32> {
        let after = self.after.lock().unwrap_or_else(PoisonError::into_inner).take()?;
        match after {
            After::Install(staged, why) => {
                let installed = self.installed.as_deref()?;
                #[cfg(target_os = "macos")]
                let installed_now = install_staged(&self.files, &self.objects, &staged, installed, &self.version, why, log);
                #[cfg(target_os = "windows")]
                let installed_now = setup::install_staged(&self.files, &self.objects, &staged, installed, &self.version, why, log, &setup::start);
                if !installed_now {
                    self.show(Phase::Failed, Some(&staged.version), Some(Code::Install));
                }
            }
            After::RollBack => {
                roll_back(&self.files, &self.objects, &judge(), log);
            }
        }
        // Started again either way: on the new build, or on the same one, whose runtime was stopped for nothing.
        Some(1)
    }

    /// The supervisor ended by itself (its component refused, say): while this build is still on probation, it goes back.
    pub fn supervisor_ended(&self) {
        let on_probation = self.files.record().pending.is_some_and(|pending| pending.to == self.version);
        let mut after = self.after.lock().unwrap_or_else(PoisonError::into_inner);
        if on_probation && after.is_none() {
            *after = Some(After::RollBack);
        }
    }
}

/// Whether this launch is the new build's prefetch: exactly `--home-prefetch` after the program's own path.
#[cfg(target_os = "macos")]
pub fn prefetch_asked<T: Into<OsString>>(args: impl IntoIterator<Item = T>) -> bool {
    let args: Vec<OsString> = args.into_iter().skip(1).map(Into::into).collect();
    args.len() == 1 && args[0] == stage::PREFETCH_ARG
}

/// `--home-prefetch`: this build's pinned component made ready in the home's `runtime/`, deleting nothing there, and this build's version
/// printed alone, as the feed names it (`version::without_build`), for the agent to check. Exit 0 once it is ready; 1 otherwise, with nothing printed.
#[cfg(target_os = "macos")]
pub fn prefetch_main(identifier: &str, version: &str) -> i32 {
    use super::component::{Arch, Check, Link, Source};
    let Some(places) = super::Places::of(identifier) else {
        return 1;
    };
    let Some(pin) = component::PINNED else {
        return 1;
    };
    if super::private_folder(places.root()).and_then(|()| super::private_folder(&places.runtime())).is_err() {
        return 1;
    }
    let link = Link::of_this_build(identifier, pin.version);
    let source = link.as_ref().map(|(link, key)| (link as &dyn Source, *key));
    if component::prefetch(&places.runtime(), &pin, Arch::this(), source, &Check::this_app()).component.is_err() {
        return 1;
    }
    println!("{}", version::without_build(version));
    0
}
