//! What the agent watches beside its runtime, the same on a Mac and on Windows: a take-in's head read back from the backend, then `device.json` written and the
//! agent ended to start again, as it is too when the window's own take-in wrote a device record other than the one this start read; and a move in from the
//! cloud (home spec, rules 50 to 53).
//!
//! Once the take-in has the cloud's package ready, the agent starts again as the take-in's keeper (`take_in_keeper`, under the statement) and has the runtime
//! take the package in and copy the backend's records and blobs (`POST /move`), writing what it took into the take-in's record. After the commit, as the home's
//! keeper, it watches the runtime take the tail, marks the move done once it has, so no key is released for it again, and settled once the runtime is done, with
//! no package made of it (a computer keeps no backups). What the caller adds to that loop is its `beside`: the leave's turn and its wipe (`leaving`).
//!
//! **The disk.** Rule 36 refuses a write that would leave under 1 GB free, and the runtime holds no way to ask the system what is free: it knows only what
//! the agent's `disk` notice told it (rule 47), which comes with the health checks. So before each try at an import the agent asks the system itself
//! (`system::free_bytes`), and refuses the import `disk_full` for it.

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::super::keeper::device::Hosted;
use super::super::keeper::net::System;
use super::super::keeper::{Keeper, Local, system_keys};
use super::super::logs::Sink;
use super::super::move_in::{self, Stage};
use super::super::notice::{Loopback, MIN_FREE};
use super::super::supervise::Stop;
use super::super::take_in::native::Native;
use super::super::take_in::{self, Record, Stored, Watched};
use super::super::{Places, private};
use super::{Agent, Ended, KeptHome, now_ms, system, take_in_every};
use crate::hands::b64u;

/// How often the watch asks the runtime where a move's tail stands.
const MOVE_EVERY: Duration = Duration::from_secs(5);
/// How long the agent gives the runtime to take a move's package in, and to copy the backend's records and blobs: a large account's.
const IMPORT_WAIT: Duration = Duration::from_secs(25 * 60);
/// How long the runtime has to say where a move stands.
const STATE_WAIT: Duration = Duration::from_secs(10);

/// Why the watch's thread ends the agent to start it again.
const TAKEN_IN: &str = "home.agent.taken_in";
const MOVING_IN: &str = "home.agent.moving_in";

/// Starts the agent's watch on a thread of its own, of this start of `agent`, which read the device record `started_with`. `beside` runs at each turn, and true
/// from it has ended the agent.
pub(super) fn watch_home(agent: &Agent<'_>, started_with: Option<Hosted>, ended: &Arc<Ended>, mut beside: impl FnMut() -> bool + Send + 'static) {
    let (keeper, taking_in, account, local) = (agent.keeper.cloned(), agent.taking_in.map(String::from), agent.account, Arc::clone(agent.local));
    let (identifier, places, stop, ended) = (agent.identifier.to_owned(), agent.places.clone(), Arc::clone(agent.stop), Arc::clone(ended));
    let (log, said) = (Arc::clone(agent.log), Arc::clone(agent.log));
    let started = std::thread::Builder::new().name(String::from("sylo-home-watch")).spawn(move || {
        // A background key and a vault key, which ask for nothing: this can read a head back, and has no way to a presence check.
        let native = system_keys(&identifier, &places).map(|keys| Native { keys, network: Box::new(System), clock: Box::new(now_ms) });
        let since = Instant::now();
        let (mut looked, mut moves_looked) = (None::<Instant>, None::<Instant>);
        while !stop.requested() {
            // A move's tail, on a computer that hosts: done once the runtime took it (home spec, rule 53).
            if let (Some(_), Some(account)) = (keeper.as_ref(), account)
                && moves_looked.is_none_or(|at| at.elapsed() >= MOVE_EVERY)
            {
                moves_looked = Some(Instant::now());
                watch_tail(&places, &local, &account, log.as_ref());
            }
            // The keeper reads `device.json` only at its start: a new one (the window finished a take-in) needs a new start.
            if device_written(&places, started_with.as_ref()) {
                start_again(TAKEN_IN, &stop, &ended, log.as_ref());
                return;
            }
            if beside() {
                return;
            }
            // The record is looked at each turn, and only the backend and the runtime are asked when due: an agent up for an hour, as one a person started may
            // be, would otherwise find the cloud's package ready ten minutes late, of a move that lasts half an hour.
            if let Some(native) = native.as_ref() {
                let due = looked.is_none_or(|at| at.elapsed() >= take_in_every(since.elapsed()));
                if due {
                    looked = Some(Instant::now());
                }
                let stored = |record: &Record| if due { native.stored(record) } else { Err(take_in::Stop::Offline) };
                match take_in_turn(&places, &stored, taking_in.as_deref()) {
                    Turn::Nothing => {}
                    Turn::StartAgain(why) => {
                        start_again(why, &stop, &ended, log.as_ref());
                        return;
                    }
                    Turn::Import => {
                        if let (true, Some(account)) = (due, account) {
                            import_move(&places, &local, &account, system::free_bytes(&places.objects()), log.as_ref());
                        }
                    }
                }
            }
            std::thread::sleep(Duration::from_secs(1));
        }
    });
    if started.is_err() {
        said.event("home.agent.no_watch", &[]);
    }
}

/// Whether a device record other than the one this start read is there.
fn device_written(places: &Places, started_with: Option<&Hosted>) -> bool {
    let now_hosted = Hosted::read(&places.device()).ok();
    now_hosted.is_some() && now_hosted.as_ref() != started_with
}

/// Ends the runtime for the agent to start again, saying `why`: launchd or whoever runs it starts it again for an exit that isn't clean.
fn start_again(why: &'static str, stop: &Stop, ended: &Ended, log: &dyn Sink) {
    log.event(why, &[]);
    ended.taken_in.store(true, Ordering::SeqCst);
    stop.request();
}

/// What a look at the take-in says this start does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Turn {
    Nothing,
    StartAgain(&'static str),
    /// The cloud's package is ready and this start's keeper is the take-in's, under its statement.
    Import,
}

/// A look at the take-in, `stored` asking the backend whether it holds the signed head. A package under any statement but `taking_in`, the one this start's
/// keeper is under, needs a new start: every host request of a keeper carries its own statement, so a take-in signed again would go on under one the backend
/// has done with. Only once the move's record is at its import under that statement, though: a start before then finds no keeper (`take_in_keeper`) and
/// would end again at once, every few seconds, until the window writes the record, which a closed window never does.
fn take_in_turn(places: &Places, stored: &dyn Fn(&Record) -> Result<Stored, take_in::Stop>, taking_in: Option<&str>) -> Turn {
    match take_in::watch(places, stored) {
        Watched::Finished => Turn::StartAgain(TAKEN_IN),
        Watched::Importing => {
            let Some((statement, _)) = take_in::read(&places.root().join(take_in::FILE)).as_ref().and_then(take_in::importable) else { return Turn::Nothing };
            if taking_in == Some(statement.as_str()) {
                Turn::Import
            } else if importing_under(places, &statement).is_some() {
                Turn::StartAgain(MOVING_IN)
            } else {
                Turn::Nothing
            }
        }
        Watched::None | Watched::Waiting => Turn::Nothing,
    }
}

/// The move's record, while it is at its import under `statement` (base64url): what a take-in's keeper is made under.
fn importing_under(places: &Places, statement: &str) -> Option<move_in::Moving> {
    move_in::read(&places.moving()).filter(|moving| moving.stage == Stage::Import && moving.statement == statement)
}

/// The take-in's keeper, before a move in's commit: of the device its record names, its storage apart from the home's, under its statement.
pub(super) fn take_in_keeper(identifier: &str, places: &Places, log: &Arc<dyn Sink>) -> Option<KeptHome> {
    let record = take_in::read(&places.root().join(take_in::FILE))?;
    let (statement, _) = take_in::importable(&record)?;
    let moving = importing_under(places, &statement)?;
    let hosted = record.hosted()?;
    let account = hosted.account;
    let folder = places.move_keeper();
    private::folder(&folder).ok()?;
    let keys = system_keys(identifier, places)?;
    let made = Keeper::new(hosted, &folder, keys, Box::new(System), Box::new(now_ms), Arc::clone(log));
    let bytes = b64u::decode(&moving.statement).ok()?;
    log.event("home.keeper.take_in", &[]);
    made.ok().map(|keeper| KeptHome { keeper: keeper.moving(places.moving(), Some(bytes)), account, taking_in: Some(statement) })
}

/// A move's tail keeps the home's keeper under its record.
pub(super) fn in_a_move(keeper: Keeper, places: &Places) -> Keeper {
    let tail = move_in::read(&places.moving()).is_some_and(|moving| moving.stage == Stage::Tail);
    if tail { keeper.moving(places.moving(), None) } else { keeper }
}

/// What the runtime answered a step of the import, with `error` of a refusal or `failed`.
fn refusal_of(body: &[u8]) -> String {
    serde_json::from_slice::<Value>(body).ok().and_then(|json| json["error"].as_str().map(String::from)).unwrap_or_else(|| String::from("failed"))
}

/// The refusals of a move's import and sweep (home spec, rules 36 and 50) the log names, each by its place from 1, as a line holds no text; 0 is any other.
/// The first two are this computer's own storage failing, full or broken, and never a fault of the package.
const REFUSALS: [&str; 12] = [
    "disk_full",
    "storage_failed",
    "invalid_object",
    "wrong_package",
    "truncated",
    "refused",
    "not_moving",
    "already_issued",
    "expired",
    "busy",
    "wrong_account",
    "failed",
];

/// A refusal's code as the log's number for it (`REFUSALS`).
fn refusal_number(code: &str) -> u64 {
    REFUSALS.iter().position(|known| *known == code).and_then(|at| u64::try_from(at).ok()).map_or(0, |at| at + 1)
}

/// Logs that `step` (1 the import, 2 the sweep) was refused with `code`, and tells the take-in's record.
fn refused(places: &Places, statement: &str, step: u64, code: String, log: &dyn Sink) {
    log.event("home.agent.import_refused", &[("step", step), ("code", refusal_number(&code))]);
    let _ = take_in::imported(places, statement, Err(code), now_ms());
}

/// The take-in's import (home spec, rule 50): the runtime takes the cloud's package in, then copies what the backend holds of the scopes, and the take-in's
/// record is told what it took, or why it couldn't. A runtime out of reach is asked again at the watch's next turn, and `free` is what the system says is free
/// on the store's volume, where it says (the module's disk).
pub(super) fn import_move(places: &Places, local: &Local, account: &[u8; 32], free: Option<u64>, log: &dyn Sink) {
    let Some(record) = take_in::read(&places.root().join(take_in::FILE)) else { return };
    let Some((statement, ready)) = take_in::importable(&record) else { return };
    if free.is_some_and(|free| free < MIN_FREE) {
        refused(places, &ready.statement, 1, String::from("disk_full"), log);
        return;
    }
    let runtime = Loopback { local };
    let account = b64u::encode(account);
    let asked = |body: Value| runtime.post_within("/move", &body, IMPORT_WAIT);
    let import = json!({ "account": account, "step": "import", "statement": statement, "manifest": ready.manifest, "activation": ready.activation });
    let taken = match asked(import) {
        Ok((200, body)) => serde_json::from_slice::<Value>(&body).ok(),
        Ok((503, _)) | Err(_) => return,
        Ok((_, body)) => {
            refused(places, &ready.statement, 1, refusal_of(&body), log);
            return;
        }
    };
    let Some(package) = taken.as_ref().and_then(|json| json["package"].as_str().map(String::from)) else { return };
    let swept = match asked(json!({ "account": account, "step": "sweep" })) {
        Ok((200, body)) => serde_json::from_slice::<Value>(&body).unwrap_or_default(),
        Ok((503, _)) | Err(_) => return,
        Ok((_, body)) => {
            refused(places, &ready.statement, 2, refusal_of(&body), log);
            return;
        }
    };
    let imported = take_in::Imported { package, records: swept["records"].as_u64().unwrap_or(0), blobs: swept["blobs"].as_u64().unwrap_or(0) };
    log.event("home.agent.imported", &[("records", imported.records), ("blobs", imported.blobs)]);
    let _ = take_in::imported(places, &ready.statement, Ok(imported), now_ms());
}

/// A move's tail on a computer that hosts (home spec, rules 51 and 53): the move is done once the runtime says it took the tail, so no key is released for it
/// again, and settled once the runtime says it is done, after which it is never asked again.
fn watch_tail(places: &Places, local: &Local, account: &[u8; 32], log: &dyn Sink) {
    let path = places.moving();
    let Some(moving) = move_in::read(&path) else { return };
    if !matches!(moving.stage, Stage::Tail | Stage::Done) || moving.settled {
        return;
    }
    let runtime = Loopback { local };
    let asked = runtime.post_within("/move", &json!({ "account": b64u::encode(account), "step": "state" }), STATE_WAIT);
    let Ok((200, body)) = asked else { return };
    let stage = serde_json::from_slice::<Value>(&body).ok().and_then(|json| json["move"].as_str().map(String::from));
    match stage.as_deref() {
        Some("taken") if moving.stage == Stage::Tail => {
            let _ = move_in::advance(&path, Stage::Done, now_ms());
            log.event("home.agent.tail_taken", &[]);
        }
        Some("done") => {
            let _ = move_in::advance(&path, Stage::Done, now_ms());
            // Once: the record keeps that it settled, so a later start asks the runtime nothing. Under the record's lock, so it is written on the record as it
            // is now.
            let settled = move_in::locked(&path, |record| {
                let Some(mut done) = record.filter(|record| !record.settled) else { return Ok(false) };
                done.settled = true;
                done.at = now_ms();
                move_in::write(&path, &done).map(|()| true)
            });
            if settled.unwrap_or(false) {
                log.event("home.agent.moved_in", &[]);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests;
