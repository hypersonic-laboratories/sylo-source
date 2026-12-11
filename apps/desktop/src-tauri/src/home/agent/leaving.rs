//! The move back to the cloud as a computer's agent does it (home spec, rules 65 to 67), a Mac's and a PC's alike: the steps the leave's state machine
//! (`leave`) gives it, the runtime held and let go on its loopback (`POST /move`), the move's package, and the wipe once the keeper's verified chain says
//! the Sylo is the cloud's. Only a PC's chosen place (`place`) is one system's.
//!
//! **No backups.** A computer keeps none, so the files go up with the move's package, under the hold. The package is `backup`'s code
//! (`Packages::package_move`): the runtime makes the parts holding no key, each file the backend lacks is checked by the core and uploaded from the
//! store's folder, and the manifest, signed with the home device's background key, is stored last and given to the runtime, which tells the relay. What
//! the computer keeps of it is the count of the manifests it signed (`backup.json`'s `seq`), so each move's package is newer than one an earlier leave
//! left behind (crypto objects spec, rule 283).
//!
//! **Past the head** the folder waits for the cloud's word with no runtime: the turn that first keeps it stops the runtime (`holds_back`), and an agent that
//! starts while it waits starts none, so nothing on this computer acts as the Sylo the cloud now is. The watch's turns go on, and the cloud's word wipes.
//!
//! **The wipe** (rule 67) deletes the home's folder in an order a kill can't leave half done for good: everything but the records a start needs to go on with
//! it (`LAST`: the device's and the keeper's, which make the keeper that reads the chain, then the leave's own at its wipe); then those; on a PC then a chosen
//! place's note, so neither a later start nor the window's look for its drive (`place_dialog::watch_away`) takes that folder for away; then the folder (and
//! on a PC the `Sylo` folder made for it, if nothing else is in it); and only then the agent's registration with the system, the login task on a PC and
//! launchd's agent on a Mac. A kill in the first part leaves a start that finds the leave at its wipe and goes on with it. A file held for longer than the
//! few tries fails the wipe with an exit that starts the agent again (the task within a minute; launchd, as the exit isn't clean, at once), to try once
//! more. The device's keys are beside the folder, never in it, and stay.

use std::fs;
use std::io;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::{Agent, Ended, HOSTS_EVERY, now_ms};
use crate::hands::b64u;
use crate::home::Places;
use crate::home::backup::{self, Loopback, Outcome, Packages, Unanswered};
use crate::home::keeper::{Keeper, Local, RECORD_FILE, device};
use crate::home::leave::{self, Action, DropHead, Ops, Packaged, Standing};
use crate::home::logs::Sink;
#[cfg(target_os = "windows")]
use crate::home::place;
use crate::home::supervise::Stop;

/// How long the runtime has to answer a step of the move: a hold ends every channel before it answers.
const MOVE_WAIT: Duration = Duration::from_secs(120);
/// What the wipe deletes last, in this order: what makes the keeper that reads the chain, then the leave's own files at its wipe, the count of what
/// its package sent and its record.
const LAST: [&str; 4] = [device::FILE, RECORD_FILE, leave::UPLOAD, leave::FILE];
/// How often the wipe tries to empty the folder, and how long apart: a scanner may hold a file the runtime just closed for a moment.
const WIPE_TRIES: u32 = 5;
const WIPE_WAIT: Duration = Duration::from_millis(200);

/// The runtime as the leave asks it: `/move`, beside the package's routes.
pub(super) trait Runtime: backup::Runtime {
    /// `POST /move` with `body`: its status and body.
    ///
    /// # Errors
    /// `Unanswered` when it isn't listening or didn't answer.
    fn post_move(&self, body: &Value) -> Result<(u16, Vec<u8>), Unanswered>;
}

impl Runtime for Loopback<'_> {
    fn post_move(&self, body: &Value) -> Result<(u16, Vec<u8>), Unanswered> {
        self.post_within("/move", body, MOVE_WAIT)
    }
}

/// The leave's work (`leave::Ops`): the runtime's loopback, the move's package and the keeper's verified chain.
pub(super) struct Leaving<'a> {
    pub(super) keeper: &'a Keeper,
    pub(super) runtime: &'a dyn Runtime,
    pub(super) places: &'a Places,
    pub(super) log: &'a dyn Sink,
}

impl Leaving<'_> {
    fn account(&self) -> String {
        b64u::encode(self.keeper.account())
    }

    fn packages(&self) -> Packages<'_> {
        Packages {
            host: self.keeper,
            runtime: self.runtime,
            blobs: self.places.blobs(),
            record: self.places.backup(),
            upload: Some(self.places.root().join(leave::UPLOAD)),
            log: self.log,
        }
    }
}

impl Ops for Leaving<'_> {
    fn hold(&self, statement: &str) -> Result<(), String> {
        match self.runtime.post_move(&json!({ "account": self.account(), "step": "leave", "statement": statement })) {
            Ok((200, _)) => Ok(()),
            Ok((400 | 409, body)) => Err(serde_json::from_slice::<Value>(&body)
                .ok()
                .and_then(|json| json["error"].as_str().map(String::from))
                .unwrap_or_else(|| String::from("leave_refused"))),
            _ => Err(String::from("unavailable")),
        }
    }

    fn stay(&self) {
        let _ = self.runtime.post_move(&json!({ "account": self.account(), "step": "stay" }));
    }

    fn package(&self, statement_id: &[u8; 32]) -> Packaged {
        match self.packages().package_move(now_ms(), statement_id) {
            Outcome::Stored { package } => Packaged::Stored(package),
            Outcome::Full => Packaged::Full,
            Outcome::Failed(_) => Packaged::Failed,
        }
    }

    fn delete_package(&self, package: &[u8; 16]) {
        self.packages().delete_package(package);
    }

    fn standing(&self) -> Option<Standing> {
        self.keeper.standing()
    }

    fn drop_head(&self) -> DropHead {
        match self.runtime.post_move(&json!({ "account": self.account(), "step": "dropped" })) {
            Ok((200, body)) => serde_json::from_slice::<Value>(&body)
                .ok()
                .and_then(|json| json["head"].as_str().map(String::from))
                .map_or(DropHead::Unavailable, DropHead::Holds),
            Ok((409, _)) => DropHead::NotYet,
            _ => DropHead::Unavailable,
        }
    }

    fn who(&self) -> ([u8; 32], [u8; 16], String) {
        let (device, tag) = self.keeper.host();
        (*self.keeper.account(), device, String::from(tag))
    }
}

/// Wipes the home at `places` once its runtime stopped (the module's wipe), for the reason numbered `reason`, and gives the agent's exit: 0 once the folder is
/// gone and `unregister` was asked to take the agent's registration away, 1 when the folder couldn't be emptied, the registration left to start the agent
/// again. Logged to the app's own log alone (the system's on a Mac), as the agent's own goes with the folder.
pub(super) fn wipe_home(places: &Places, log: &dyn Sink, reason: u64, unregister: impl FnOnce() -> bool) -> i32 {
    let emptied = (0..WIPE_TRIES).any(|tried| {
        if tried > 0 {
            std::thread::sleep(WIPE_WAIT);
        }
        empty(places.root()).is_ok()
    });
    if !emptied {
        crate::hands::log::event("home.agent.wipe_failed", &[("reason", reason)]);
        return 1;
    }
    #[cfg(target_os = "windows")]
    if places.is_chosen() {
        let _ = fs::remove_file(places.data().join(place::FILE));
    }
    // The agent's own log was emptied out of its folder while open, and Windows keeps a folder whose deleted file is still held.
    log.release();
    // Windows keeps a just-emptied folder busy for a moment (a scanner or indexer holding a handle), so the folder's own removal is retried like the emptying.
    let wiped = (0..WIPE_TRIES).any(|tried| {
        if tried > 0 {
            std::thread::sleep(WIPE_WAIT);
        }
        leave::wipe(places).is_ok()
    });
    #[cfg(target_os = "windows")]
    if places.is_chosen() {
        place::remove_empty(places.root());
    }
    let unregistered = unregister();
    crate::hands::log::event("home.agent.wiped", &[("reason", reason), ("folder", u64::from(wiped)), ("unregistered", u64::from(unregistered))]);
    0
}

/// Deletes everything in the home's folder `root` but `LAST`, then `LAST` in its order, never through a link. A folder that isn't there is empty already.
///
/// # Errors
/// The system's, with `LAST` still there unless everything else went; `InvalidData` for a root that is a link or no folder.
pub(super) fn empty(root: &Path) -> io::Result<()> {
    match fs::symlink_metadata(root) {
        Ok(found) if found.file_type().is_dir() => {}
        Ok(_) => return Err(io::Error::new(io::ErrorKind::InvalidData, "the home's folder isn't a folder")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    }
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if LAST.iter().any(|last| entry.file_name() == *last) {
            continue;
        }
        let (path, kind) = (entry.path(), entry.file_type()?);
        if kind.is_dir() {
            fs::remove_dir_all(&path)?;
        } else if kind.is_symlink() {
            // A link to a folder is removed as a folder on Windows; neither way follows it.
            fs::remove_file(&path).or_else(|_| fs::remove_dir(&path))?;
        } else {
            fs::remove_file(&path)?;
        }
    }
    for last in LAST {
        match fs::remove_file(root.join(last)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
    }
    Ok(())
}

/// How often the watch looks at a leave under way.
const LEAVE_EVERY: Duration = Duration::from_secs(2);

/// The leave's turn of the home at `places` now (`leave::agent_turn`), with the runtime on its loopback and the keeper's verified chain.
pub(super) fn leave_turn_now(places: &Places, keeper: &Keeper, local: &Local, log: &dyn Sink) -> Action {
    let runtime = Loopback { local };
    leave::agent_turn(places, &Leaving { keeper, runtime: &runtime, places, log }, now_ms())
}

/// The watch's turn of a leave, on a computer that hosts: a leave under way is looked at every few seconds, the keeper's chain every half minute, and true
/// once the home is to be wiped. What each turn decided is said once each time it changes (`said`); a folder kept past its head stops the runtime
/// (`holds_back`).
pub(super) fn leave_turn(agent: &Agent<'_>, ended: &Arc<Ended>) -> impl FnMut() -> bool + Send + 'static + use<> {
    let (keeper, local, places) = (agent.keeper.cloned(), Arc::clone(agent.local), agent.places.clone());
    let (log, stop, ended) = (Arc::clone(agent.log), Arc::clone(agent.stop), Arc::clone(ended));
    let (runtime, held_back) = (Arc::clone(agent.runtime_stop), Arc::clone(agent.held_back));
    let mut looked = Instant::now();
    let mut last = Action::Nothing;
    move || {
        let every = if places.root().join(leave::FILE).exists() { LEAVE_EVERY } else { HOSTS_EVERY };
        let Some(keeper) = keeper.as_ref().filter(|_| looked.elapsed() >= every) else { return false };
        looked = Instant::now();
        let action = leave_turn_now(&places, keeper, &local, log.as_ref());
        if action != last {
            said(action, log.as_ref());
            last = action;
        }
        holds_back(action, &held_back, &runtime, log.as_ref());
        ends_for_the_wipe(action, &stop, &ended, log.as_ref())
    }
}

/// Stops the runtime for good once a turn keeps the folder of a computer the keeper's chain no longer names (a leave past its head, or a record that
/// can't be read): it would serve nothing, and its statement's end must never let it go on as the Sylo the cloud now is (home spec, rules 65 and 67).
/// The agent stays, for the cloud's word and the wipe. True when this turn stopped it; once stopped, it is never started again in this agent.
pub(super) fn holds_back(action: Action, held_back: &AtomicBool, runtime: &Stop, log: &dyn Sink) -> bool {
    let Action::Keep(kept) = action else { return false };
    if held_back.swap(true, Ordering::SeqCst) {
        return false;
    }
    log.event("home.agent.held_back", &[("why", kept.number())]);
    runtime.request();
    true
}

/// Whether an agent that finds, at its start, a home its chain no longer names and no wipe due stays and keeps looking, its runtime held
/// back: for a leave whose record is there (past its head, or unreadable), and for a computer held after a replaced fork (home spec, rule
/// 67), which has no leave record and must still be here when its keys are erased, to wipe the home then. An agent that ended instead
/// would, on a PC, take its own task away, and the folder would stay for good. Any other home the keeper can't place ends the agent.
pub(super) fn stays_at_start(action: Action, has_leave_record: bool) -> bool {
    has_leave_record || action == Action::Keep(leave::Kept::Replaced)
}

/// Says what a leave's turn decided, content-free, in the agent's log and in `leave.log`, which outlives the folder: `home.leave.wipe` with
/// `Wiped::number`, or `home.leave.kept` with `Kept::number`.
pub(super) fn said(action: Action, log: &dyn Sink) {
    match action {
        Action::Nothing => {}
        Action::Wipe(reason) => {
            crate::hands::log::event("home.leave.wipe", &[("reason", reason.number())]);
            log.event("home.leave.wipe", &[("reason", reason.number())]);
        }
        Action::Keep(kept) => {
            crate::hands::log::event("home.leave.kept", &[("why", kept.number())]);
            log.event("home.leave.kept", &[("why", kept.number())]);
        }
    }
}

/// Whether the leave's turn ended the runtime, for the wipe once it stopped: only a wipe, whose reason the agent's end reads.
pub(super) fn ends_for_the_wipe(action: Action, stop: &Stop, ended: &Ended, log: &dyn Sink) -> bool {
    let Action::Wipe(reason) = action else { return false };
    log.event("home.agent.not_home", &[("reason", reason.number())]);
    ended.wipe.store(reason.number(), Ordering::SeqCst);
    stop.request();
    true
}

#[cfg(test)]
mod tests;
