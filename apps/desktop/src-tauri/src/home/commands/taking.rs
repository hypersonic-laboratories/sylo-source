//! The window's side of a take-in (`home_take_in`, `home_cancel`, and what `home_status` says of it): the take-in's state machine (`home::take_in`) run with
//! this computer's system, its sheet, its keys and the network. What differs between a Mac and a PC is apart (`macos`, `windows`), behind `system`.
//!
//! - **space**: the agent there for it (`system::register`), then its runtime started and healthy, as the agent's state file says; the component's download
//!   is the agent's own.
//! - **keys**: the sheet (`system::ask`, its "Keep It Here" armed only after a second, its default "Not Now"), within the home's
//!   sheets' limits, then the presence check of `take_in::native::sign`. The engine asks for the signatures only after the sheet's yes in
//!   the same run, so nothing the page sends answers the sheet or signs.
//! - **moving** and **checking**: host requests of the take-in's own, the wait for the agent to take the cloud's package in (`await_import`) for an account
//!   with something to move, and the head read back from the backend once the page posted it.
//!
//! One take-in runs at a time in the app; a second call while one runs is `busy`, and a cancel while one runs ends its waits first (the agent's
//! import above all, which may last a large account's half hour). What the take-in did is logged as fixed codes and counts in the window's log,
//! never a key, a statement, a head or an id.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
pub(super) mod windows;

#[cfg(target_os = "macos")]
use macos as system;
#[cfg(target_os = "windows")]
use windows as system;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError, TryLockError};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::AppHandle;

use super::{Moved, SHEETS, ask_sheet, now_ms};
use crate::hands::b64u;
use crate::hands::log;
use crate::home::keeper::device::Hosted;
use crate::home::keeper::net::System;
use crate::home::state::{self, State, Status};
use crate::home::take_in::native::{MAX_CHAIN_BYTES, MAX_HEADS, Native};
use crate::home::take_in::{self, Answered, Cancel, Ended, Imported, Newest, Record, Signed, Steps, Stop, Stored, Wanted};
use crate::home::{Places, hosting, supervise};
use crate::keys::Store;

/// One take-in at a time in the app.
static RUNNING: Mutex<()> = Mutex::new(());
/// Set by a cancel while a take-in runs: the run's waits end at their next look, so the cancel goes on once it has.
static CANCELLING: AtomicBool = AtomicBool::new(false);
/// The step the running take-in shows, which `home_status` reports while it runs.
static LIVE: Mutex<Option<&'static str>> = Mutex::new(None);

/// How often a wait for the agent or its runtime says it still is.
const SAY_WAITING: Duration = Duration::from_secs(10);
/// How long the window waits for its page to post the head, and then for the agent to write the device's record, before it answers.
const POLL: Duration = Duration::from_millis(500);
/// How long cancel waits for the agent to end once it is unregistered.
const AGENT_END_WAIT: Duration = Duration::from_secs(30);
/// How long cancel waits for a take-in under way to end: its waits look every `POLL`, and a sheet or presence check up is the person's to answer.
const CANCEL_WAIT: Duration = Duration::from_secs(15);
/// How long the window waits for the agent to take the cloud's package in: no longer than the move statement lives.
const IMPORT_WAIT: Duration = Duration::from_secs(29 * 60);
/// How many looks in a row may find no record before the window takes it for gone: the agent writes it whole, and a read beside a rename can fail for a moment
/// on Windows. Provisional: about five seconds at `POLL`, and nothing says how long such a moment lasts.
const IMPORT_MISSES: u32 = 10;

/// The words of the take-in's sheet: where the Sylo will live and what still leaves the Mac, said plainly (home spec, security
/// considerations: model calls go through Sylo's service to the model provider, which keeps nothing).
pub fn sheet() -> crate::hands::commands::Confirmation {
    let here = system::THIS_COMPUTER;
    crate::hands::commands::Confirmation {
        title: format!("Keep your Sylo on {here}?"),
        lines: vec![
            format!("It will live here and run whenever {here} is on."),
            String::from("Model calls still go through Sylo to the model provider, which keeps nothing."),
            String::from("You can move it back to the cloud."),
        ],
        allow: String::from("Keep It Here"),
        dont: String::from("Not Now"),
    }
}

/// A stopped take-in's answer: its code, and for a refusal the fixed reason the page may have words for (a newer storage, a Sylo elsewhere).
fn stopped(stop: Stop) -> Value {
    match stop {
        Stop::Refused(reason) => json!({"ok": false, "code": stop.code(), "reason": reason}),
        _ => json!({"ok": false, "code": stop.code()}),
    }
}

/// The step names the window's log counts by.
fn step_number(step: &str) -> u64 {
    take_in::STEPS.iter().position(|shown| *shown == step).map_or(0, |at| at as u64 + 1)
}

fn native_with(keys: Box<dyn Store>) -> Native {
    Native { keys, network: Box::new(System), clock: Box::new(now_ms) }
}

/// The native side for what asks nobody: this device's background and vault keys, with no presence check to show.
fn unattended(identifier: &str, places: &Places) -> Option<Native> {
    places.keys().map(|folder| native_with(crate::keys::without_window(identifier, folder)))
}

/// The page's chain: base64url heads, each at most a head's 2 MiB, at most `MAX_HEADS` of them and `MAX_CHAIN_BYTES` in all.
fn heads_of(heads: &[String]) -> Option<Vec<Vec<u8>>> {
    if heads.is_empty() || heads.len() > MAX_HEADS {
        return None;
    }
    let decoded: Vec<Vec<u8>> =
        heads.iter().map(|head| b64u::decode(head).ok().filter(|bytes| !bytes.is_empty() && bytes.len() <= 2_097_152)).collect::<Option<_>>()?;
    (decoded.iter().map(Vec::len).sum::<usize>() <= MAX_CHAIN_BYTES).then_some(decoded)
}

/// `home_take_in`.
pub fn take_in(app: &AppHandle, tag: &str, heads: &[String], moved: Option<Moved>) -> Value {
    let identifier = app.config().identifier.clone();
    let Some(places) = Places::of(&identifier) else { return stopped(Stop::Failed("places")) };
    if places.away() {
        return stopped(Stop::Failed("away"));
    }
    let facts = hosting::facts(&identifier);
    let Some(build) = hosting::build(&identifier).filter(|_| facts.supports()) else { return stopped(Stop::Unsupported) };
    let Some(heads) = heads_of(heads) else { return stopped(Stop::Refused("chain")) };
    let _one = match RUNNING.try_lock() {
        Ok(guard) => guard,
        Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        Err(TryLockError::WouldBlock) => return stopped(Stop::Busy),
    };
    let Some(folder) = places.keys() else { return stopped(Stop::Failed("keys")) };
    let native = native_with(system::keys_for_the_person(app, &identifier, folder));
    let answered = moved.map(|moved| match moved {
        Moved::Ready { manifest, storage, activation } => Answered::Ready { manifest, storage, activation },
        Moved::Refused { code } => Answered::Refused(code),
        Moved::Aborted { code } => Answered::Aborted(code),
    });
    let wanted = match native.identify(tag, &heads, &build) {
        Ok(wanted) => Wanted { answered, ..wanted },
        Err(stop) => {
            log::event("home.take_in.refused", &[("step", 0), ("code", stop.number()), ("reason", stop.reason_number())]);
            return stopped(stop);
        }
    };
    #[cfg(target_os = "windows")]
    let places = match system::where_it_lives(app, places) {
        Ok(places) => places,
        Err(stop) => return stopped(stop),
    };
    let window = Window { app, identifier: &identifier, places: &places, native: &native };
    let ended = take_in::run(&places, &wanted, &window);
    let last = LIVE.lock().unwrap_or_else(PoisonError::into_inner).take().map_or(0, step_number);
    match ended {
        Ended::Home => {
            log::event("home.take_in.home", &[("step", last)]);
            json!({"ok": true})
        }
        Ended::Commit(head) => {
            log::event("home.take_in.commit", &[("step", last)]);
            json!({"ok": false, "code": "commit", "head": b64u::encode(&head)})
        }
        Ended::Begin { statement, abort } => {
            log::event("home.take_in.begin", &[("step", last), ("abort", u64::from(abort.is_some()))]);
            let mut answer = json!({"ok": false, "code": "begin", "statement": statement});
            if let Some(abort) = abort {
                answer["abort"] = json!(abort);
            }
            answer
        }
        Ended::Stopped(stop) => {
            log::event("home.take_in.stopped", &[("step", last), ("code", stop.number()), ("reason", stop.reason_number())]);
            stopped(stop)
        }
        Ended::StoppedMoving { stop, abort } => {
            log::event("home.take_in.stopped", &[("step", last), ("code", stop.number()), ("reason", stop.reason_number()), ("moving", 1)]);
            let mut answer = stopped(stop);
            answer["abort"] = json!(abort);
            answer
        }
    }
}

/// `home_cancel`: the take-in's record first, then the agent unregistered, then what the take-in made here.
pub fn cancel(app: &AppHandle) -> Value {
    let identifier = app.config().identifier.clone();
    let Some(places) = Places::of(&identifier) else { return json!({"ok": false, "code": "unavailable"}) };
    // With its drive away nothing says whether a Sylo moved in there, and nothing there can be removed.
    if places.away() {
        return json!({"ok": false, "code": "unavailable"});
    }
    let Some(_one) = ended_for_cancel(CANCEL_WAIT) else { return json!({"ok": false, "code": "busy"}) };
    let Some(native) = unattended(&identifier, &places) else { return json!({"ok": false, "code": "unavailable"}) };
    let restored = match take_in::cancel(&places, &|record| native.stored(record)) {
        Cancel::Committed => return json!({"ok": false, "code": "committed"}),
        Cancel::Offline => return json!({"ok": false, "code": "offline"}),
        Cancel::Cancelled { restored, abort } => (restored, abort),
        // No record: whatever storage is here isn't the take-in's to remove.
        Cancel::Nothing => (true, None),
    };
    let (restored, abort) = restored;
    if !system::unregister(&identifier) || !agent_ended(&places) {
        return json!({"ok": false, "code": "unavailable"});
    }
    take_in::wipe(&places, restored);
    #[cfg(target_os = "windows")]
    crate::home::place::forget(&places);
    log::event("home.take_in.cancelled", &[("restored", u64::from(restored))]);
    // The cloud's move under it, if one began, the page ends (the client protocol, rule 959).
    abort.map_or_else(|| json!({"ok": true}), |abort| json!({"ok": true, "abort": abort}))
}

/// The take-in lock for a cancel: at once with no take-in running, else once the one running ended its waits (`CANCELLING`), at most `wait`.
fn ended_for_cancel(wait: Duration) -> Option<MutexGuard<'static, ()>> {
    let until = Instant::now() + wait;
    let held = loop {
        match RUNNING.try_lock() {
            Ok(guard) => break Some(guard),
            Err(TryLockError::Poisoned(poisoned)) => break Some(poisoned.into_inner()),
            Err(TryLockError::WouldBlock) if Instant::now() < until => {
                CANCELLING.store(true, Ordering::SeqCst);
                std::thread::sleep(POLL);
            }
            Err(TryLockError::WouldBlock) => break None,
        }
    };
    CANCELLING.store(false, Ordering::SeqCst);
    held
}

/// Whether a cancel asked the take-in under way to end.
fn cancelling() -> bool {
    CANCELLING.load(Ordering::SeqCst)
}

/// Whether the agent's process is gone, waited for up to `AGENT_END_WAIT`.
fn agent_ended(places: &Places) -> bool {
    let until = Instant::now() + AGENT_END_WAIT;
    loop {
        let running = state::read(&places.state()).is_some_and(|state| supervise::alive(state.agent) && state.runtime.status != Status::Stopped);
        if !running {
            return true;
        }
        if Instant::now() >= until {
            return false;
        }
        std::thread::sleep(POLL);
    }
}

/// What `home_status` adds of the take-in to `answer`: `state`, `step`, `done` and `code` (`take_in::shown`).
pub fn shown(identifier: &str, places: &Places, not_home: bool, answer: &mut Value) {
    let live = *LIVE.lock().unwrap_or_else(PoisonError::into_inner);
    // Made only for a device record, which is a look at the system's keys: this runs for each of the page's polls.
    let keys_here = |hosted: &Hosted| unattended(identifier, places).is_some_and(|native| native.keys_here(hosted));
    if let (Value::Object(members), Value::Object(shown)) = (answer, take_in::shown(places, live, not_home, &keys_here)) {
        members.extend(shown);
    }
}

/// How long `wait_for_runtime` waits: for any agent at all, for the runtime of one that came up, between looks, and between saying it still does.
struct Waits {
    agent: Duration,
    runtime: Duration,
    poll: Duration,
    say: Duration,
}

/// Waits until the agent says its runtime runs, or why it can't. `look` gives the state of an agent that is alive, and `say` is told each `waits.say` whether
/// one was seen; a cancel ends the wait (`cancelled`).
fn wait_for_runtime(look: impl Fn() -> Option<State>, cancelled: impl Fn() -> bool, waits: &Waits, say: impl Fn(bool)) -> Result<(), Stop> {
    let began = Instant::now();
    let (mut last, mut seen, mut said) = (None, false, began);
    loop {
        if cancelled() {
            return Err(Stop::Failed("cancelled"));
        }
        match look() {
            Some(state) if state.runtime.status == Status::Running => return system::runs_a_home(&state),
            Some(state) if state.runtime.status == Status::Failed => return Err(Stop::Failed(state.runtime.code.map_or("no_start", state::Code::name))),
            Some(state) => {
                last = state.runtime.code;
                seen = true;
            }
            None => {}
        }
        if began.elapsed() >= if seen { waits.runtime } else { waits.agent } {
            // A download that never went through is the network's; anything else, the runtime's, or nobody having started the agent.
            return Err(match (last, seen) {
                (Some(state::Code::DownloadFailed), _) => Stop::Offline,
                (_, true) => Stop::Failed("no_start"),
                (_, false) => Stop::Failed(system::NO_AGENT),
            });
        }
        if said.elapsed() >= waits.say {
            said = Instant::now();
            say(seen);
        }
        std::thread::sleep(waits.poll);
    }
}

/// The take-in's steps on this computer.
struct Window<'a> {
    app: &'a AppHandle,
    identifier: &'a str,
    places: &'a Places,
    native: &'a Native,
}

impl Steps for Window<'_> {
    fn space(&self) -> Result<(), Stop> {
        self.places.make().map_err(|_| Stop::Failed("places"))?;
        system::register(self.identifier)?;
        let look = || state::read(&self.places.state()).filter(|state| supervise::alive(state.agent));
        wait_for_runtime(look, cancelling, &Waits { agent: system::AGENT_WAIT, runtime: system::RUNTIME_WAIT, poll: POLL, say: SAY_WAITING }, system::waiting)
    }

    fn consent(&self) -> Result<(), Stop> {
        let asked = ask_sheet(&SHEETS, now_ms(), || system::ask(self.app, &sheet()));
        asked.map_err(|code| match code {
            "throttled" => Stop::Throttled,
            "busy" => Stop::Busy,
            _ => Stop::Declined,
        })
    }

    fn sign(&self, wanted: &Wanted, heads: &[Vec<u8>]) -> Result<Signed, Stop> {
        self.native.sign(wanted, heads)
    }

    fn newest(&self, record: &Record) -> Result<Newest, Stop> {
        self.native.newest(record)
    }

    fn empty(&self, record: &Record) -> Result<bool, Stop> {
        self.native.empty(record)
    }

    fn stored(&self, record: &Record) -> Result<Stored, Stop> {
        self.native.stored(record)
    }

    fn keys_here(&self, hosted: &Hosted) -> bool {
        self.native.keys_here(hosted)
    }

    fn move_id(&self, signed: &Signed) -> Result<String, Stop> {
        self.native.move_id(signed)
    }

    /// Waits for the agent, the take-in's keeper, to say what it took in (`take_in::imported`), reading the record it writes.
    fn import(&self, record: &Record) -> Result<Imported, Stop> {
        let statement = record.moving.as_ref().and_then(|moving| moving.ready.as_ref()).map(|ready| ready.statement.clone());
        let path = self.places.root().join(take_in::FILE);
        let look = || take_in::read(&path);
        let agent = || state::read(&self.places.state()).is_some_and(|state| supervise::alive(state.agent));
        let waits = ImportWaits { whole: IMPORT_WAIT, agent: system::IMPORT_AGENT_WAIT, poll: POLL, say: SAY_WAITING };
        await_import(look, agent, cancelling, statement.as_deref(), &waits)
    }

    fn showing(&self, step: &'static str) {
        let before = LIVE.lock().unwrap_or_else(PoisonError::into_inner).replace(step);
        if before != Some(step) {
            log::event("home.take_in.step", &[("step", step_number(step))]);
        }
    }

    fn now(&self) -> u64 {
        now_ms()
    }
}

/// How long `await_import` waits: for all of it, for an agent that isn't there (`None`: however long), between looks, and between saying it still does.
struct ImportWaits {
    whole: Duration,
    agent: Option<Duration>,
    poll: Duration,
    say: Duration,
}

/// Waits for the record `look` reads to say what the agent took in under the statement of id `statement`. `agent` says whether an agent runs: where nothing
/// starts one again, one gone stops the wait rather than holding the cloud's Sylo still for the rest of the move's half hour. A cancel ends it (`cancelled`).
fn await_import(
    look: impl Fn() -> Option<Record>,
    agent: impl Fn() -> bool,
    cancelled: impl Fn() -> bool,
    statement: Option<&str>,
    waits: &ImportWaits,
) -> Result<Imported, Stop> {
    let (began, mut said, mut misses, mut gone_since) = (Instant::now(), Instant::now(), 0_u32, None::<Instant>);
    loop {
        if cancelled() {
            return import_ended(ImportEnd::Cancelled, Err(Stop::Failed("cancelled")));
        }
        match look() {
            Some(record) => {
                misses = 0;
                let moving = record.moving.as_ref().filter(|moving| moving.ready.as_ref().map(|ready| ready.statement.as_str()) == statement);
                match moving {
                    Some(moving) if moving.imported.is_some() => {
                        return import_ended(ImportEnd::Imported, moving.imported.clone().ok_or(Stop::Failed("record")));
                    }
                    Some(moving) if moving.failed.is_some() => return import_ended(ImportEnd::Refused, Err(import_stop(moving.failed.as_deref()))),
                    Some(_) => {}
                    None => return import_ended(ImportEnd::OtherStatement, Err(Stop::Failed("record"))),
                }
            }
            None => {
                misses += 1;
                if misses >= IMPORT_MISSES {
                    return import_ended(ImportEnd::NoRecord, Err(Stop::Failed("record")));
                }
            }
        }
        if began.elapsed() >= waits.whole {
            return import_ended(ImportEnd::Whole, Err(Stop::Failed("import")));
        }
        let here = agent();
        gone_since = if here { None } else { gone_since.or_else(|| Some(Instant::now())) };
        if let (Some(since), Some(wait)) = (gone_since, waits.agent)
            && since.elapsed() >= wait
        {
            return import_ended(ImportEnd::NoAgent, Err(Stop::Failed(system::NO_AGENT)));
        }
        if said.elapsed() >= waits.say {
            said = Instant::now();
            system::waiting(here);
        }
        std::thread::sleep(waits.poll);
    }
}

/// Why the wait for the agent's import ended, as the window's log numbers it.
#[derive(Clone, Copy)]
enum ImportEnd {
    Imported = 1,
    /// The agent couldn't take the package in, and said why.
    Refused = 2,
    /// The record is there, but not of the statement waited on.
    OtherStatement = 3,
    /// No record at `IMPORT_MISSES` looks in a row.
    NoRecord = 4,
    Whole = 5,
    NoAgent = 6,
    Cancelled = 7,
}

/// Logs why the import's wait ended, and how, then gives `ended` back.
fn import_ended(why: ImportEnd, ended: Result<Imported, Stop>) -> Result<Imported, Stop> {
    let reason = ended.as_ref().err().map_or(0, |stop| stop.reason_number());
    log::event("home.take_in.import_ended", &[("why", why as u64), ("reason", reason)]);
    ended
}

/// Why the agent couldn't take the cloud's package in, as the page has words for it (core/home/copy.ts `moveRefusedLine`): a newer storage
/// than this Mac's runtime, a full disk, a move that ended under it, a package that didn't arrive whole, or a failure to try again, this
/// computer's own storage failing under the import (`storage_failed`) among them, which no fault of the package is.
fn import_stop(code: Option<&str>) -> Stop {
    match code {
        Some("refused") => Stop::Refused("newer"),
        Some("disk_full") => Stop::Refused("disk_full"),
        Some("not_moving" | "expired" | "already_issued") => Stop::Refused("ended"),
        Some("unavailable" | "busy" | "failed" | "storage_failed") | None => Stop::Failed("import"),
        Some(_) => Stop::Refused("damaged"),
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::time::Duration;

    use super::{CANCELLING, ImportWaits, RUNNING, Stop, Waits, await_import, cancelling, ended_for_cancel, heads_of, sheet, system, wait_for_runtime};
    use crate::home::state::{Code, Runtime, State, Status};
    use crate::home::take_in::{Imported, MoveIn, Ready, Record, Step};

    #[test]
    fn the_sheet_keeps_the_sylo_where_it_is_by_default_and_says_what_still_leaves() {
        let sheet = sheet();
        assert_eq!((sheet.allow.as_str(), sheet.dont.as_str()), ("Keep It Here", "Not Now"));
        assert!(sheet.lines.iter().any(|line| line.contains("model provider")), "model calls still leave");
        assert!(sheet.lines.iter().any(|line| line.contains("back to the cloud")));
    }

    /// A Windows dialog can't say this Mac, and nothing a person reads names the being as anything but your Sylo.
    #[test]
    fn the_sheet_names_this_computer_and_your_sylo_and_nothing_else() {
        let sheet = sheet();
        let words = format!("{} {} {} {}", sheet.title, sheet.lines.join(" "), sheet.allow, sheet.dont);
        assert_eq!(sheet.title, format!("Keep your Sylo on {}?", system::THIS_COMPUTER));
        assert!(!words.contains(if cfg!(target_os = "windows") { "Mac" } else { "PC" }), "{words}");
        let lower = words.to_ascii_lowercase();
        for banned in ["agent", "assistant", "bot", "machine"] {
            assert!(!lower.contains(banned), "{banned}: {words}");
        }
    }

    /// `state` with this `version`, as the agent writes it.
    fn state_of(status: Status, version: Option<&str>, code: Option<Code>) -> State {
        State::new(1, Runtime { status, restarts: 0, at: 1, version: version.map(String::from), code })
    }

    const SHORT: Waits =
        Waits { agent: Duration::from_millis(40), runtime: Duration::from_millis(120), poll: Duration::from_millis(1), say: Duration::from_millis(5) };

    /// What a runtime on a home's bundle says it runs here.
    #[cfg(target_os = "windows")]
    const A_HOME: &str = crate::home::agent::HOME_VERSION;
    #[cfg(target_os = "macos")]
    const A_HOME: &str = "1.20260926.1";

    #[test]
    fn with_no_agent_the_wait_says_so_as_it_goes_and_ends_with_why() {
        let said = Cell::new(0);
        let ended = wait_for_runtime(
            || None,
            || false,
            &SHORT,
            |seen| {
                assert!(!seen);
                said.set(said.get() + 1);
            },
        );
        assert_eq!(ended, Err(Stop::Failed(system::NO_AGENT)));
        assert!(said.get() >= 1, "it says it waits while it does");
        if cfg!(target_os = "windows") {
            assert_eq!(system::NO_AGENT, "no_agent");
            assert_eq!(system::AGENT_WAIT, Duration::from_secs(120), "long enough to start it by hand");
            assert_eq!(system::RUNTIME_WAIT, Duration::from_secs(900), "and its first start's download of the component, as a Mac's");
        }
    }

    #[test]
    fn an_agent_that_comes_up_during_the_wait_is_simply_found() {
        let looks = Cell::new(0);
        let look = || {
            looks.set(looks.get() + 1);
            match looks.get() {
                0..=3 => None,
                4..=6 => Some(state_of(Status::Starting, Some(A_HOME), None)),
                _ => Some(state_of(Status::Running, Some(A_HOME), None)),
            }
        };
        assert_eq!(wait_for_runtime(look, || false, &SHORT, |_| {}), Ok(()));
    }

    #[test]
    fn an_agent_that_cant_run_anything_says_why_at_once_and_one_that_never_listens_ends_the_wait() {
        assert_eq!(
            wait_for_runtime(|| Some(state_of(Status::Failed, None, Some(Code::NoComponent))), || false, &SHORT, |_| {}),
            Err(Stop::Failed("no_component"))
        );
        assert_eq!(wait_for_runtime(|| Some(state_of(Status::Failed, None, None)), || false, &SHORT, |_| {}), Err(Stop::Failed("no_start")));
        assert_eq!(wait_for_runtime(|| Some(state_of(Status::Starting, None, None)), || false, &SHORT, |_| {}), Err(Stop::Failed("no_start")));
        assert_eq!(wait_for_runtime(|| Some(state_of(Status::Restarting, None, Some(Code::DownloadFailed))), || false, &SHORT, |_| {}), Err(Stop::Offline));
    }

    /// The fixture answers its health check as a home does: a head committed to it would leave the Sylo nothing to run on, so it stops here, before the sheet.
    #[cfg(target_os = "windows")]
    #[test]
    fn a_runtime_with_no_homes_bundle_takes_nothing_in() {
        assert_eq!(wait_for_runtime(|| Some(state_of(Status::Running, Some("developer"), None)), || false, &SHORT, |_| {}), Err(Stop::Failed("no_bundle")));
        assert_eq!(wait_for_runtime(|| Some(state_of(Status::Running, None, None)), || false, &SHORT, |_| {}), Err(Stop::Failed("no_bundle")));
    }

    #[test]
    fn the_page_hands_a_bounded_chain_of_heads() {
        assert!(heads_of(&[]).is_none());
        assert!(heads_of(&[String::from("not base64url!")]).is_none());
        assert!(heads_of(&[String::new()]).is_none());
        assert_eq!(heads_of(&[String::from("AQID")]), Some(vec![vec![1, 2, 3]]));
        assert!(heads_of(&vec![String::from("AQID"); super::MAX_HEADS + 1]).is_none());
    }

    // The page can't answer the sheet or have the take-in sign without it: its yes comes only from the native confirmation, and the
    // signatures only from the engine after it.
    #[test]
    fn the_sheet_is_the_native_one_and_its_yes_only_the_persons() {
        let file = include_str!("taking.rs");
        let source = &file[..file.find("#[cfg(test)]").expect("the tests")];
        let consent = &source[source.find("fn consent(&self)").expect("consent")..];
        let consent = &consent[..consent.find("\n    }\n").expect("its end")];
        assert!(consent.contains("system::ask(self.app, &sheet())"), "{consent}");
        assert!(consent.contains("ask_sheet(&SHEETS"), "within the home's sheets' limits");
        let mac = include_str!("taking/macos.rs");
        assert!(mac.contains("crate::hands::native_confirm(app, sheet)"), "{mac}");
        assert!(mac.contains("Confirm::Yes(_) => Answer::Yes"), "only the confirmation's yes is a yes");
        let pc = include_str!("taking/windows.rs");
        assert!(pc.contains("super::super::dialog::ask(Some(window), sheet)"), "{pc}");
        assert!(pc.contains("map_or(Answer::Closed,"), "with no window, nothing shows and it is no yes");
        // Nothing else here signs: the one call to the presence signatures is the engine's `sign` step.
        assert_eq!(source.matches("self.native.sign(").count(), 1);
        for each in [source, mac, pc] {
            assert_eq!(each.matches(".check(").count(), 0, "no presence check of its own");
        }
    }

    /// A take-in's record at the import of the statement of id `id`, with what the agent said of it so far.
    fn importing(id: &str, imported: Option<Imported>, failed: Option<&str>) -> Record {
        let ready = Ready { statement: String::from(id), manifest: String::from("m"), storage: 3, activation: String::from("a") };
        Record {
            version: 1,
            account: String::from("a"),
            device: String::from("d"),
            tag: String::from("t"),
            environment: String::from("local"),
            backend: String::from("b"),
            step: Step::Importing,
            at: 1,
            restored: false,
            signed: None,
            failed: None,
            moving: Some(MoveIn { ready: Some(ready), imported, failed: failed.map(String::from), ..MoveIn::default() }),
        }
    }

    const IMPORTS: ImportWaits = ImportWaits {
        whole: Duration::from_millis(200),
        agent: Some(Duration::from_millis(40)),
        poll: Duration::from_millis(1),
        say: Duration::from_millis(5),
    };

    #[test]
    fn the_window_hears_what_the_agent_took_in_or_why_not_for_the_statement_it_waits_on() {
        let took = Imported { package: String::from("p"), records: 1, blobs: 2 };
        let found = |record: Record| await_import(|| Some(record.clone()), || true, || false, Some("id"), &IMPORTS);
        assert_eq!(found(importing("id", Some(took.clone()), None)), Ok(took.clone()));
        assert_eq!(found(importing("id", None, Some("refused"))), Err(Stop::Refused("newer")));
        assert_eq!(found(importing("id", None, Some("disk_full"))), Err(Stop::Refused("disk_full")), "the words the page has for it");
        assert_eq!(found(importing("another", Some(took), None)), Err(Stop::Failed("record")), "another statement's is no answer to this one");
        assert_eq!(found(importing("id", None, None)), Err(Stop::Failed("import")), "and nothing said in all that time ends the wait");
    }

    /// A read beside the agent's rename can fail for a moment on Windows: one look isn't a record gone.
    #[test]
    fn a_look_that_finds_no_record_for_a_moment_is_no_end_and_a_record_gone_is() {
        let looks = Cell::new(0);
        let took = Imported { package: String::from("p"), records: 1, blobs: 2 };
        let look = || {
            looks.set(looks.get() + 1);
            (looks.get() > 3).then(|| importing("id", Some(took.clone()), None))
        };
        assert_eq!(await_import(look, || true, || false, Some("id"), &IMPORTS), Ok(took.clone()));
        assert_eq!(await_import(|| None, || true, || false, Some("id"), &IMPORTS), Err(Stop::Failed("record")));
    }

    /// Where nothing starts the agent again one gone stops the wait. A start again's moment isn't that, and with no such wait it waits on.
    #[test]
    fn an_agent_gone_for_longer_than_its_wait_stops_the_import_and_one_gone_for_a_moment_doesnt() {
        let still = || Some(importing("id", None, None));
        assert_eq!(await_import(still, || false, || false, Some("id"), &IMPORTS), Err(Stop::Failed(system::NO_AGENT)));
        let back = Cell::new(0);
        let answers = || {
            back.set(back.get() + 1);
            Some(importing("id", (back.get() > 20).then(|| Imported { package: String::from("p"), records: 0, blobs: 0 }), None))
        };
        let moments = Cell::new(0);
        let agent = || {
            moments.set(moments.get() + 1);
            moments.get() > 5
        };
        assert!(await_import(answers, agent, || false, Some("id"), &IMPORTS).is_ok(), "started again by whoever runs it");
        let waiting_on = ImportWaits { agent: None, ..IMPORTS };
        assert_eq!(await_import(still, || false, || false, Some("id"), &waiting_on), Err(Stop::Failed("import")), "no such wait: the whole wait");
        // The task that starts it again on a PC may have been taken away, and launchd starts a Mac's again only after an exit that isn't clean.
        assert_eq!(system::IMPORT_AGENT_WAIT, Some(Duration::from_secs(120)));
    }

    /// The one way into a move's steps is the take-in's run, past the question a Mac's build or a release build for Windows answers no to here, with no
    /// home's bundle, whatever the page says it began.
    #[test]
    fn nothing_of_a_move_runs_before_this_build_says_it_can_take_a_sylo_in() {
        let file = include_str!("taking.rs");
        let source = &file[..file.find("#[cfg(test)]").expect("the tests")];
        assert_eq!(source.matches("take_in::run(").count(), 1, "one way in");
        let asked = source.find("hosting::build(&identifier).filter(|_| facts.supports())").expect("the question");
        assert!(asked < source.find("take_in::run(").expect("the run"), "asked first");
        assert!(asked < source.find("moved.map(").expect("what the cloud answered"), "before what the page says is even read");
        if cfg!(any(target_os = "macos", all(target_os = "windows", not(debug_assertions)))) {
            assert_eq!(crate::home::hosting::build("im.sylo.desktop.staging"), None, "and here the answer is no");
        }
    }

    /// A cancel while the agent imports a large account: the window's wait ends at its next look, not at the move's half hour.
    #[test]
    fn a_cancel_ends_the_waits_of_a_take_in_under_way() {
        let still = || Some(importing("id", None, None));
        assert_eq!(await_import(still, || true, || true, Some("id"), &IMPORTS), Err(Stop::Failed("cancelled")));
        assert_eq!(wait_for_runtime(|| None, || true, &SHORT, |_| {}), Err(Stop::Failed("cancelled")));
    }

    /// The lock a take-in holds while it runs is a cancel's once that take-in's waits ended; one that doesn't end in time leaves the cancel `busy`.
    #[test]
    fn a_cancel_takes_the_take_ins_lock_once_its_waits_end_and_gives_up_on_one_that_doesnt() {
        assert!(ended_for_cancel(Duration::ZERO).is_some(), "nothing running");
        let (held, holding) = std::sync::mpsc::channel();
        let run = std::thread::spawn(move || {
            let _running = RUNNING.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            held.send(()).expect("told");
            let still = || Some(importing("id", None, None));
            let waits = ImportWaits { whole: Duration::from_secs(60), ..IMPORTS };
            await_import(still, || true, cancelling, Some("id"), &waits)
        });
        holding.recv().expect("running");
        let took = ended_for_cancel(Duration::from_secs(10));
        assert!(took.is_some(), "the run's wait ended at the cancel");
        assert_eq!(run.join().expect("the run"), Err(Stop::Failed("cancelled")));
        assert!(!CANCELLING.load(std::sync::atomic::Ordering::SeqCst), "nothing left asking the next run to end");
        drop(took);
        let (held, holding) = std::sync::mpsc::channel();
        let (go, gone) = std::sync::mpsc::channel::<()>();
        let stuck = std::thread::spawn(move || {
            let _running = RUNNING.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            held.send(()).expect("told");
            let _ = gone.recv();
        });
        holding.recv().expect("running");
        assert!(ended_for_cancel(Duration::from_millis(50)).is_none(), "a sheet up is the person's to answer");
        go.send(()).expect("let go");
        stuck.join().expect("the run");
    }

    #[test]
    fn an_import_refusal_says_why_in_words_the_page_has() {
        use super::{Stop, import_stop};
        assert_eq!(import_stop(Some("refused")), Stop::Refused("newer"));
        assert_eq!(import_stop(Some("disk_full")), Stop::Refused("disk_full"));
        assert_eq!(import_stop(Some("not_moving")), Stop::Refused("ended"));
        for code in ["wrong_package", "truncated", "bad_signature", "unknown_bundle_head"] {
            assert_eq!(import_stop(Some(code)), Stop::Refused("damaged"), "{code}");
        }
        assert_eq!(import_stop(Some("unavailable")), Stop::Failed("import"));
        assert_eq!(import_stop(Some("storage_failed")), Stop::Failed("import"), "this computer's storage, not the package");
        assert_eq!(import_stop(None), Stop::Failed("import"));
    }
}
