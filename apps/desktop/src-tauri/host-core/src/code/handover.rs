//! Handing a finished coding session over to the person's Sylo for their Journal (device-host spec, rule 118; client protocol, rule 1076).
//!
//! The Journal's day pass runs in the cloud and cannot read a Claude Code transcript, which stays on this computer and is never copied. So the
//! host pushes: when a session ended, or went quiet for 30 minutes, it builds a **digest** of what the person said since the last handover the
//! server took (their words, a few short lines of what the session did, its last words of each turn: masked and cut here, and nothing else of the
//! transcript: no tool output, no file content, no thinking, no system line) and sends it as one `host_unit`. Your Sylo writes the Journal line
//! from it, with its own model.
//!
//! - **Durable.** A digest is written to the outbox (one file for each session, in a folder of the host's own) before it is sent, and is kept
//!   until the server says `taken` or `refused`. A restart of the app, a server that was away, a `later` answer or no answer: it is sent again
//!   (at the next `host_hello` at once, after a growing wait otherwise). It is never dropped for want of an answer.
//! - **What the person said.** The one classifier of rule 63 (`said_by_person`) decides, not a test of this module's own: a turn typed in the
//!   session and a turn relayed to it by a peer (how Sylo types into a live session, marked `isMeta`) are the person's words; another session's
//!   message, a task notification, a reminder, a compaction summary and a helper's line are not. A turn of pictures or files alone is said as
//!   `[picture]`, `[PDF]` or `[file]`: no name, path or byte, and what the session did after it is not taken for the turn before's.
//! - **No path of this computer.** Every member is masked for a path before it is cut (`mask_paths`): a file Sylo saved for a session
//!   (`.sylo-attachments`) is `[attachment]`, and a home folder, the person's or any other (`/Users/<name>`, `/home/<name>`), is `~`, so a reply that
//!   quotes where it found a picture never carries the user name.
//! - **Quiet is the transcript's.** The caller gives each session's `last_ms`; for a session the program's desktop app keeps, whose registry record is
//!   not kept current, `watch` makes it the newer of the record's and the transcript's last write, so a session written a minute ago is not quiet.
//! - **Not more than every two hours.** A session that continues after its digest was taken is handed over again only once two hours have passed since
//!   the taking ([`REWRITE_MS`]), its new turns waiting in the transcript until then (the digest holds at most 16 turns, the rest follow in the next);
//!   one that ended is handed over at once.
//! - **Once.** What the server took is a mark for the session (the transcript line and byte it reached): the next digest starts after it, so no
//!   turn is handed over twice, and a session steered again after it was written gives a new digest of the new turns, which your Sylo uses to
//!   update the same item.
//! - **A floor.** Unlinking forgets the marks but keeps a floor: a time before which no turn is ever handed over, so a new link continues from
//!   where the old one stopped and never sends the old turns again. A session with no mark starts at the older of the floor and three days ago.
//! - **The person's switch.** Whether the person has Remote journal on is the server's to say (`host_journal`, from minor 257), and the host obeys it
//!   too: until a connection has heard `on`, nothing is built or sent (what waits stays on disk); `off` deletes what waits and raises the floor, and
//!   so does the next `on`, so what was said while it was off is never handed over.
//! - **Still in scope.** A digest waits in the outbox for hours, so the folder it came from is asked again before every send; one that is no
//!   longer a folder Sylo is on for is dropped, and one that waited more than a week is too (both move the mark, so none of it is built again).
//! - **A log of attempts.** Each look, build, send, answer and drop is a line in `handover.log` (two files at most, `handover.log.1` the one before): the
//!   time, a hash of the session's id, what came of it (`none`, `built`, `failed`, `sent`, `later`, `taken`, `refused`, `dropped`) and the counts of turns
//!   and tries. No word of a transcript, no folder, no path and no id: it is there so a Journal line that never came can be explained afterwards.
//! - **Time is passed in.** Nothing here reads a clock, so the tests need no sleeping.

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::permission::write_private;
use super::sessions::said::{Said as SaidByPerson, said_by_person};
use crate::wire::{
    FromHost, HostUnit, HostUnitTurn, MAX_UNIT_FOLDER, MAX_UNIT_PERSON, MAX_UNIT_REPLY, MAX_UNIT_TURNS, MAX_UNIT_WORK, MAX_UNIT_WORK_LINES, UnitOutcome,
};
use crate::{harness, ops, redact};

/// How long a session is quiet before it is handed over (its transcript was last written this long ago), when it has not ended.
pub const QUIET_MS: u64 = 30 * 60_000;
/// A session that continues after its digest was taken is handed over again no sooner than this after the taking, so one that keeps pausing and resuming costs
/// the server a model call every two hours, not one for each pause. A session that ended is never held for it.
pub const REWRITE_MS: u64 = 2 * 60 * 60_000;
/// How long the host waits for the server's answer to a `host_unit` before it counts as `later`: the edge's model call for the Journal line can take
/// minutes, and it answers `later` at once for a digest already in flight, so a send again is harmless.
pub const ANSWER_WITHIN_MS: u64 = 11 * 60_000;
/// The first wait before a handover the server could not take yet is sent again, and the longest; each wait is twice the one before.
pub const FIRST_RETRY_MS: u64 = 2 * 60_000;
pub const LAST_RETRY_MS: u64 = 30 * 60_000;
/// A session the host has no mark for hands over no turn older than this (by the turn's own time): its Journal day is long closed, and a host that
/// has just been turned on would otherwise send a week of history at once.
pub const BACKFILL_MS: u64 = 3 * 24 * 60 * 60_000;
/// A digest that waited this long is dropped, and a mark whose session is no longer listed and was set longer ago than this is forgotten.
pub const EXPIRE_MS: u64 = 7 * 24 * 60 * 60_000;
/// How long a session whose transcript could not be opened or whose digest could not be written is left alone before the next try.
const RETRY_BUILD_MS: u64 = 60_000;
/// The most marks kept: the newest.
const MAX_MARKS: usize = 4096;
/// The most digests built in one look, and the most sent in one call to [`Handover::due`], and the most the outbox holds.
const MAX_BUILDS: usize = 2;
const MAX_SENT: usize = 4;
const MAX_OUTBOX: usize = 64;
/// The most of a transcript line read; a longer one still counts as a line but says nothing.
const MAX_LINE: usize = 2 * 1024 * 1024;
/// The most characters of a text looked at before it is masked: masking comes first and cutting after, so a secret is never cut in two, and what
/// is far beyond the longest digest member is not worth masking.
const LOOKED_AT: usize = 24_000;
/// The most of one of the host's own small files read back.
const MAX_FILE: u64 = 1024 * 1024;
/// The size at which the handover log starts a new file, the one before it kept as `handover.log.1`: it never holds more than twice this.
const LOG_MAX: u64 = 32 * 1024;
/// What a session did with these tools says nothing a Journal line needs.
const QUIET_TOOLS: [&str; 8] = ["Read", "Grep", "Glob", "LS", "TodoWrite", "TodoRead", "NotebookRead", "ToolSearch"];
/// The programs whose first word after the name is a subcommand worth saying (`git commit`, `pnpm test`); of any other, the name alone is said.
const SUBCOMMANDED: [&str; 20] = [
    "git",
    "pnpm",
    "npm",
    "yarn",
    "cargo",
    "docker",
    "kubectl",
    "gh",
    "make",
    "go",
    "bun",
    "deno",
    "uv",
    "pip",
    "brew",
    "swift",
    "rustup",
    "terraform",
    "systemctl",
    "just",
];
/// Names of a setting that holds a secret, as words inside the name (`PGPASSWORD`, `api_key`, `--auth-token`).
const SECRET_NAMES: [&str; 9] = ["pass", "pwd", "secret", "token", "key", "auth", "cred", "sig", "cookie"];
const MASKED: &str = "[masked]";

/// A session that may be handed over, as the poll sees it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Candidate {
    pub session: String,
    /// The folder it works in, canonical.
    pub folder: String,
    /// When it last did anything (milliseconds since the epoch).
    pub last_ms: u64,
    /// Whether it ended: its program is gone, or its run ended.
    pub ended: bool,
    /// Whether it is a run of the host's own. A session the person started whose turns were typed by a script (`claude -p`) is not handed over.
    pub own: bool,
}

/// Whether the folder of a waiting digest is still one the person has Sylo on for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Standing {
    /// It is: the digest may be sent.
    Open,
    /// The host cannot say now (paused): nothing is sent and nothing is dropped.
    Held,
    /// It is not any more: the digest is dropped.
    Closed,
}

/// Asked of a digest's folder before every send.
pub type Scope = Box<dyn Fn(&str) -> Standing + Send + Sync>;

/// How the host opens the transcript of a session in a folder, read-only and as the program's own reader does (never through a link, never a
/// file that is not the person's).
pub type Opener = Box<dyn Fn(&str, &str) -> Option<File> + Send + Sync>;

/// Where a handover reached in a transcript: the number of its last whole line and the byte after it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Mark {
    pub through: u64,
    pub offset: u64,
}

/// A digest as the outbox keeps it: the frame, and where the transcript stood after it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    unit: HostUnit,
    offset: u64,
    /// The folder it came from, canonical: what the scope is asked about before every send.
    root: String,
    /// When it was written (milliseconds since the epoch).
    built_ms: u64,
}

/// A mark as the marks file keeps it: where the server's taking reached, and when it was set.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Kept {
    through: u64,
    offset: u64,
    at: u64,
}

/// The marks file: the floor, and the mark of each session.
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Marks {
    floor: u64,
    marks: BTreeMap<String, Kept>,
    /// The switch was heard off, and not on since: the next `on` raises the floor again.
    #[serde(default)]
    off: bool,
    /// The host these files were kept for: another host's link finds them cleared.
    #[serde(default)]
    owner: Option<String>,
}

struct Pending {
    entry: Entry,
    tries: u32,
    /// The earliest the digest is sent (again), on the clock `due` is called with: 0 for one never sent.
    next_try: u64,
}

// What the last look at a session found, so a session nobody touched is not read again.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Seen {
    last_ms: u64,
    ended: bool,
    through: u64,
}

#[derive(Default)]
struct State {
    /// No turn from before this is ever handed over.
    floor: u64,
    taken: BTreeMap<String, Kept>,
    outbox: BTreeMap<String, Pending>,
    seen: HashMap<String, Seen>,
    /// When a session whose build failed is tried again.
    retry: HashMap<String, u64>,
    /// The latest time any call was given: the floor an unlink sets.
    latest: u64,
    /// What this connection heard of the person's switch; none until it has, and never kept past the connection.
    journal: Option<bool>,
    off: bool,
    owner: Option<String>,
}

/// The outbox of handovers and the marks of what the server took, in a folder of the host's own.
pub struct Handover {
    dir: PathBuf,
    home: Option<String>,
    scope: Option<Scope>,
    state: Mutex<State>,
}

impl Handover {
    /// The outbox kept in `dir`, as an earlier run of the app left it: what was waiting to be sent still waits, and what the server took is
    /// remembered. `home` is the person's home folder, for the `~/` a folder is shown with, and `now` the time. A file that cannot be read is
    /// dropped; a marks file that cannot be read is kept aside, and nothing before `now` is handed over from then on (never a start from nothing).
    pub fn open(dir: &Path, home: Option<&str>, now: u64) -> Self {
        let mut handover = Self { dir: dir.to_owned(), home: home.map(str::to_owned), scope: None, state: Mutex::default() };
        let _ = make_private_dir(&handover.outbox_dir());
        let mut state = State { latest: now, ..State::default() };
        match fs::metadata(handover.marks_file()) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            _ => match read_capped(&handover.marks_file()).and_then(|text| serde_json::from_str::<Marks>(&text).ok()) {
                Some(kept) => {
                    state.floor = kept.floor;
                    state.off = kept.off;
                    state.owner = kept.owner;
                    state.taken = kept.marks.into_iter().filter(|(session, _)| ops::is_session(session)).collect();
                }
                None => {
                    let _ = fs::rename(handover.marks_file(), handover.dir.join("taken.json.damaged"));
                    state.floor = now;
                    let _ = handover.write_marks(&state);
                }
            },
        }
        if let Ok(entries) = fs::read_dir(handover.outbox_dir()) {
            for path in entries.filter_map(Result::ok).map(|entry| entry.path()) {
                let session = path.file_stem().and_then(|stem| stem.to_str()).map(str::to_owned);
                let entry = read_capped(&path).and_then(|text| serde_json::from_str::<Entry>(&text).ok());
                match (session, entry) {
                    (Some(session), Some(entry))
                        if path.extension().is_some_and(|extension| extension == "json")
                            && ops::is_session(&session)
                            && entry.unit.session == session
                            && FromHost::Unit(entry.unit.clone()).encode().is_ok()
                            && state.taken.get(&session).is_none_or(|mark| mark.through < entry.unit.through)
                            && state.outbox.len() < MAX_OUTBOX =>
                    {
                        state.outbox.insert(session, Pending { entry, tries: 0, next_try: 0 });
                    }
                    // A temporary file a crash left, an entry the server already took, or one that is not one: gone.
                    _ => {
                        let _ = fs::remove_file(&path);
                    }
                }
            }
        }
        *handover.state.get_mut().unwrap_or_else(PoisonError::into_inner) = state;
        handover
    }

    /// Asks `scope` about the folder of each digest before it is sent.
    #[must_use]
    pub fn with_scope(mut self, scope: Scope) -> Self {
        self.scope = Some(scope);
        self
    }

    fn outbox_dir(&self) -> PathBuf {
        self.dir.join("outbox")
    }

    fn marks_file(&self) -> PathBuf {
        self.dir.join("taken.json")
    }

    fn entry_file(&self, session: &str) -> PathBuf {
        self.outbox_dir().join(format!("{session}.json"))
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether this connection has heard the person's switch is on: until it has, nothing is built (`collect` returns at once), so nothing is worth
    /// looking at either.
    pub fn listening(&self) -> bool {
        self.lock().journal == Some(true)
    }

    /// How many handovers wait to be taken.
    pub fn waiting(&self) -> usize {
        self.lock().outbox.len()
    }

    /// Looks at the sessions that may be handed over at `now` and writes the outbox entry of each that ended or has been quiet for [`QUIET_MS`] and
    /// holds turns the server has not taken. A session already waiting in the outbox is left alone (its turns are built after it is taken), and
    /// one nothing touched since the last look is not read again. `open` opens a transcript, and is called only for a session that is due; no
    /// transcript is read, and no file written, while the state is held. A session is remembered as looked at only once its transcript opened
    /// and its digest (or the finding that it has none) is in hand: a failed open or write is tried again after a minute.
    pub fn collect(&self, candidates: &[Candidate], now: u64, open: &dyn Fn(&str, &str) -> Option<File>) {
        let mut work: Vec<(&Candidate, Option<Kept>, u64, Seen)> = Vec::new();
        {
            let mut state = self.lock();
            state.latest = state.latest.max(now);
            // Nothing is built until the connection has heard the person's switch is on.
            if state.journal != Some(true) {
                return;
            }
            self.forget_old_marks(&mut state, candidates, now);
            for candidate in candidates {
                if !ops::is_session(&candidate.session) || state.outbox.contains_key(&candidate.session) || state.outbox.len() >= MAX_OUTBOX {
                    continue;
                }
                if !(candidate.ended || now.saturating_sub(candidate.last_ms) >= QUIET_MS) {
                    continue;
                }
                if state.retry.get(&candidate.session).is_some_and(|at| *at > now) {
                    continue;
                }
                let mark = state.taken.get(&candidate.session).copied();
                // Not looked at yet, so its turns stay in the transcript for the digest after this wait: none is lost, and nothing is sent in between.
                if !candidate.ended && mark.is_some_and(|mark| now.saturating_sub(mark.at) < REWRITE_MS) {
                    continue;
                }
                let seen = Seen { last_ms: candidate.last_ms, ended: candidate.ended, through: mark.map_or(0, |mark| mark.through) };
                if state.seen.get(&candidate.session) == Some(&seen) || work.len() >= MAX_BUILDS {
                    continue;
                }
                // With no mark, no turn older than the backfill is handed over, whatever the session did since; with one, only the floor holds.
                let floor = state.floor.max(if mark.is_none() { now.saturating_sub(BACKFILL_MS) } else { 0 });
                work.push((candidate, mark, floor, seen));
            }
            // Sessions the poll no longer lists are forgotten, so the memory is as big as the list.
            state.seen.retain(|session, _| candidates.iter().any(|candidate| &candidate.session == session));
            state.retry.retain(|session, _| candidates.iter().any(|candidate| &candidate.session == session));
        }
        for (candidate, mark, floor, seen) in work {
            let Some(mut file) = open(&candidate.session, &candidate.folder) else {
                self.lock().retry.insert(candidate.session.clone(), now.saturating_add(RETRY_BUILD_MS));
                self.log(now, &candidate.session, "failed", 0, 0);
                continue;
            };
            let from = mark.map_or(Mark { through: 0, offset: 0 }, |mark| Mark { through: mark.through, offset: mark.offset });
            let Some(digest) = digest_of(&mut file, from, candidate.last_ms, floor, candidate.own, self.home.as_deref()) else {
                // Nothing to hand over in what it holds: not read again until it changes.
                self.lock().seen.insert(candidate.session.clone(), seen);
                self.log(now, &candidate.session, "none", 0, 0);
                continue;
            };
            let entry = Entry {
                unit: HostUnit {
                    unit: format!("{}.{}", candidate.session, digest.through),
                    session: candidate.session.clone(),
                    folder: self.folder_of(&candidate.folder),
                    through: digest.through,
                    turns: digest.turns,
                },
                offset: digest.offset,
                root: candidate.folder.clone(),
                built_ms: now,
            };
            // On disk before it can be sent.
            if FromHost::Unit(entry.unit.clone()).encode().is_err() || self.write_entry(&candidate.session, &entry).is_err() {
                self.lock().retry.insert(candidate.session.clone(), now.saturating_add(RETRY_BUILD_MS));
                self.log(now, &candidate.session, "failed", 0, 0);
                continue;
            }
            let mut state = self.lock();
            if state.outbox.contains_key(&candidate.session) || state.outbox.len() >= MAX_OUTBOX {
                let _ = fs::remove_file(self.entry_file(&candidate.session));
                continue;
            }
            let turns = entry.unit.turns.len();
            state.outbox.insert(candidate.session.clone(), Pending { entry, tries: 0, next_try: 0 });
            state.seen.insert(candidate.session.clone(), seen);
            drop(state);
            self.log(now, &candidate.session, "built", turns, 0);
        }
    }

    // The marks of sessions no longer listed that were set over a week ago are forgotten, and no more than the newest [`MAX_MARKS`] are kept. A
    // forgotten session that comes back starts from the floor and the backfill, as one never seen does.
    fn forget_old_marks(&self, state: &mut State, candidates: &[Candidate], now: u64) {
        let before = state.taken.len();
        let State { taken, outbox, .. } = &mut *state;
        taken.retain(|session, kept| {
            outbox.contains_key(session) || now.saturating_sub(kept.at) <= EXPIRE_MS || candidates.iter().any(|candidate| &candidate.session == session)
        });
        if taken.len() > MAX_MARKS {
            let mut newest: Vec<(u64, String)> = taken.iter().map(|(session, kept)| (kept.at, session.clone())).collect();
            newest.sort_by(|a, b| b.cmp(a));
            for (_, session) in newest.into_iter().skip(MAX_MARKS) {
                taken.remove(&session);
            }
        }
        if state.taken.len() != before {
            let _ = self.write_marks(state);
        }
    }

    /// The handovers to send at `now`: those never sent, those the server said `later` to whose wait is over, and those it did not answer in
    /// [`ANSWER_WITHIN_MS`]. Each is counted as sent, so it is not given again before its answer or its wait. Before every send the digest's
    /// folder is asked about again: one Sylo is no longer on for, or a digest that waited over a week, is dropped (the mark moves, so none of it is
    /// built again); while the host cannot say (paused) nothing is sent and nothing is dropped.
    pub fn due(&self, now: u64) -> Vec<HostUnit> {
        let roots: Vec<String> = {
            let mut state = self.lock();
            state.latest = state.latest.max(now);
            // Nothing is sent until the connection has heard the person's switch is on; what waits stays.
            if state.journal != Some(true) {
                return Vec::new();
            }
            let mut roots: Vec<String> = state.outbox.values().map(|pending| pending.entry.root.clone()).collect();
            roots.sort();
            roots.dedup();
            roots
        };
        // Asked with nothing held: the scope looks at the person's settings.
        let standing: HashMap<String, Standing> =
            roots.into_iter().map(|root| (root.clone(), self.scope.as_ref().map_or(Standing::Open, |scope| scope(&root)))).collect();
        let mut state = self.lock();
        let mut dropped = Vec::new();
        let mut sent = Vec::new();
        // What the log says of this call, written once the state is let go.
        let mut told: Vec<(String, &str, usize, u32)> = Vec::new();
        for (session, pending) in &mut state.outbox {
            let standing = standing.get(&pending.entry.root).copied().unwrap_or(Standing::Closed);
            if standing == Standing::Closed || now.saturating_sub(pending.entry.built_ms) > EXPIRE_MS {
                dropped.push((session.clone(), pending.entry.unit.turns.len(), pending.tries));
                continue;
            }
            if standing == Standing::Held || sent.len() >= MAX_SENT || pending.next_try > now {
                continue;
            }
            pending.tries = pending.tries.saturating_add(1);
            pending.next_try = now.saturating_add(ANSWER_WITHIN_MS);
            sent.push(pending.entry.unit.clone());
            told.push((session.clone(), "sent", pending.entry.unit.turns.len(), pending.tries));
        }
        for (session, turns, tries) in dropped {
            self.finish(&mut state, &session, now);
            told.push((session, "dropped", turns, tries));
        }
        drop(state);
        for (session, outcome, turns, tries) in told {
            self.log(now, &session, outcome, turns, tries);
        }
        sent
    }

    /// Forgets what was kept: the outbox and the marks, and their files. The person unlinked the device, and nothing of what was kept for their Sylo
    /// stays. Only a floor does: the latest time this was given, before which no turn is ever handed over, so a new link continues from here and
    /// never sends the old turns again.
    pub fn clear(&self) {
        let mut state = self.lock();
        self.reset(&mut state, None);
    }

    // The outbox emptied, its files deleted and the marks forgotten; the floor is kept and raised to the latest time given. The file is rewritten.
    fn reset(&self, state: &mut State, owner: Option<String>) {
        for session in state.outbox.keys() {
            let _ = fs::remove_file(self.entry_file(session));
        }
        let _ = fs::remove_file(self.log_file());
        let _ = fs::remove_file(self.dir.join("handover.log.1"));
        *state = State { floor: state.floor.max(state.latest), latest: state.latest, owner, ..State::default() };
        let _ = self.write_marks(state);
    }

    /// The host these files are kept for. Files kept for another host (the device was linked anew while the app was away) are cleared, with the
    /// floor raised, as an unlink clears them.
    pub fn bind(&self, owner: &str) {
        let mut state = self.lock();
        match state.owner.as_deref() {
            Some(kept) if kept == owner => {}
            Some(_) => self.reset(&mut state, Some(owner.to_owned())),
            None => {
                state.owner = Some(owner.to_owned());
                let _ = self.write_marks(&state);
            }
        }
    }

    /// What this connection heard of the person's Remote journal switch (`host_journal`), or `None` when it has not (every new connection starts
    /// there). Until it is `Some(true)` nothing is built and nothing is sent. `Some(false)` deletes what waits and raises the floor to `now`;
    /// the next `Some(true)` raises it again, so what was said while the switch was off is never handed over.
    pub fn set_journal(&self, journal: Option<bool>, now: u64) {
        let mut state = self.lock();
        if state.journal == journal {
            return;
        }
        if journal.is_some() {
            state.latest = state.latest.max(now);
        }
        state.journal = journal;
        match journal {
            Some(false) => {
                for session in state.outbox.keys() {
                    let _ = fs::remove_file(self.entry_file(session));
                }
                state.outbox.clear();
                state.seen.clear();
                state.retry.clear();
                state.floor = state.floor.max(now);
                state.off = true;
                let _ = self.write_marks(&state);
            }
            Some(true) if state.off => {
                state.floor = state.floor.max(now);
                state.off = false;
                state.seen.clear();
                let _ = self.write_marks(&state);
            }
            _ => {}
        }
    }

    /// When [`Self::due`] next has something, for the connection to wake at; none while the outbox is empty.
    pub fn next_due(&self) -> Option<u64> {
        self.lock().outbox.values().map(|pending| pending.next_try).min()
    }

    /// A new connection took `host_hello`: whatever waits is sent at once, and its waits start over.
    pub fn opened(&self) {
        for pending in self.lock().outbox.values_mut() {
            pending.tries = 0;
            pending.next_try = 0;
        }
    }

    /// The server's answer to `unit`. `taken` and `refused` end it (the mark moves to where it reached, so nothing of it is built again);
    /// `later` keeps it, to be sent again after a wait that doubles each time. An answer to a handover the outbox no longer holds is ignored.
    pub fn answered(&self, unit: &str, outcome: UnitOutcome, now: u64) {
        let mut state = self.lock();
        state.latest = state.latest.max(now);
        let Some(session) = state.outbox.iter().find(|(_, pending)| pending.entry.unit.unit == unit).map(|(session, _)| session.clone()) else {
            return;
        };
        let (turns, tries) = state.outbox.get(&session).map_or((0, 0), |pending| (pending.entry.unit.turns.len(), pending.tries));
        let told = match outcome {
            UnitOutcome::Later => {
                if let Some(pending) = state.outbox.get_mut(&session) {
                    let doublings = pending.tries.saturating_sub(1).min(8);
                    pending.next_try = now.saturating_add((FIRST_RETRY_MS << doublings).min(LAST_RETRY_MS));
                }
                "later"
            }
            UnitOutcome::Taken => {
                self.finish(&mut state, &session, now);
                "taken"
            }
            UnitOutcome::Refused => {
                self.finish(&mut state, &session, now);
                "refused"
            }
        };
        drop(state);
        self.log(now, &session, told, turns, tries);
    }

    fn log_file(&self) -> PathBuf {
        self.dir.join("handover.log")
    }

    // One line in the handover log: when, which session (a hash of its id, never the id), what came of it, and how many turns and tries. Counts and
    // names of outcomes only: no word of a transcript, no folder, no path. It exists so a Journal line that did not appear can be explained later.
    // The log is two files at most (`handover.log` and, once that reaches [`LOG_MAX`], `handover.log.1`), mode 0600; a failure to write it is ignored.
    fn log(&self, now: u64, session: &str, outcome: &str, turns: usize, tries: u32) {
        let line = serde_json::json!({"at": now, "session": session_hash(session), "outcome": outcome, "turns": turns, "tries": tries});
        let path = self.log_file();
        if fs::metadata(&path).is_ok_and(|meta| meta.len() >= LOG_MAX) {
            let _ = fs::rename(&path, self.dir.join("handover.log.1"));
        }
        let _ = append_private(&path, format!("{line}\n").as_bytes());
    }

    // Ends a digest: the mark moves to where it reached, then the file goes.
    fn finish(&self, state: &mut State, session: &str, now: u64) {
        let Some(pending) = state.outbox.remove(session) else { return };
        state.taken.insert(session.to_owned(), Kept { through: pending.entry.unit.through, offset: pending.entry.offset, at: now });
        // The mark first: a crash between the two leaves an entry the mark outdates, which the next start drops, never a mark lost.
        let _ = self.write_marks(state);
        let _ = fs::remove_file(self.entry_file(session));
    }

    fn folder_of(&self, folder: &str) -> String {
        let shown = match self.home.as_deref().filter(|home| !home.is_empty()).and_then(|home| folder.strip_prefix(home)) {
            Some("") => String::from("~/"),
            Some(rest) if rest.starts_with('/') => format!("~{rest}"),
            _ => folder.rsplit('/').find(|part| !part.is_empty()).unwrap_or("").to_owned(),
        };
        let shown = mask_paths(&shown, self.home.as_deref());
        let line = cut_units(&redact::one_line(&redact::mask(&shown), MAX_UNIT_FOLDER), MAX_UNIT_FOLDER);
        if line.is_empty() { String::from("~/") } else { line }
    }

    fn write_entry(&self, session: &str, entry: &Entry) -> io::Result<()> {
        let text = serde_json::to_string(entry).map_err(io::Error::other)?;
        write_private(&self.entry_file(session), text.as_bytes())
    }

    fn write_marks(&self, state: &State) -> io::Result<()> {
        let marks = Marks { floor: state.floor, marks: state.taken.clone(), off: state.off, owner: state.owner.clone() };
        let text = serde_json::to_string(&marks).map_err(io::Error::other)?;
        write_private(&self.marks_file(), text.as_bytes())
    }
}

// A session as the log names it: 12 hex digits of a hash of its id (FNV-1a), enough to tell sessions apart in one log and not the id itself.
fn session_hash(session: &str) -> String {
    let hash = session.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3));
    format!("{:012x}", hash & 0xffff_ffff_ffff)
}

#[cfg(unix)]
fn append_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    fs::OpenOptions::new().create(true).append(true).mode(0o600).open(path)?.write_all(bytes)
}

#[cfg(not(unix))]
fn append_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    use std::io::Write;
    fs::OpenOptions::new().create(true).append(true).open(path)?.write_all(bytes)
}

#[cfg(unix)]
fn make_private_dir(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    fs::DirBuilder::new().recursive(true).mode(0o700).create(path)
}

#[cfg(not(unix))]
fn make_private_dir(path: &Path) -> io::Result<()> {
    fs::create_dir_all(path)
}

fn read_capped(path: &Path) -> Option<String> {
    let mut text = String::new();
    File::open(path).ok()?.take(MAX_FILE).read_to_string(&mut text).ok()?;
    Some(text)
}

/// The session a run of the host's own is, as the first line of its output says (`session_id` of the program's `init`), or `None` until it has
/// said, or when it says none a transcript could be named by (a Codex run).
pub fn run_session(harness: &harness::Harness, run: &str) -> Option<String> {
    let file = File::open(harness.run_dir(run)?.join("events.ndjson")).ok()?;
    let mut head = Vec::new();
    file.take(64 * 1024).read_to_end(&mut head).ok()?;
    String::from_utf8_lossy(&head)
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find_map(|event| event.get("session_id").and_then(Value::as_str).filter(|session| ops::is_session(session)).map(str::to_owned))
}

/// What a transcript says after a mark: up to 16 turns, and where the last of them ends.
#[derive(Debug, PartialEq, Eq)]
pub struct Digest {
    pub turns: Vec<HostUnitTurn>,
    /// The number of the last whole line the digest covers and the byte after it.
    pub through: u64,
    pub offset: u64,
}

// What a turn gathers: the person's words, what the session did, and its last words.
struct Turn {
    at: u64,
    person: String,
    work: Vec<String>,
    reply: Option<String>,
}

/// The digest of the turns of the transcript `file` after `from`, or `None` when there is none: a turn is what the person typed, with the work and
/// the last words of the program that follow it. `fallback_at` stands for a turn whose line carries no time. A turn from before `floor` (by its own
/// time) is passed over, with the work and words that follow it, and so is one typed by a script when the session is not `own`. Only whole lines count (a line the
/// program is still writing waits), and only the person's own typing, the program's own words and the names of what it did are read: a tool's
/// output, a file's content, thinking and every system line are skipped without being looked at.
pub fn digest_of(file: &mut File, from: Mark, fallback_at: u64, floor: u64, own: bool, home: Option<&str>) -> Option<Digest> {
    file.seek(SeekFrom::Start(from.offset)).ok()?;
    let mut turns: Vec<Turn> = Vec::new();
    let (mut number, mut offset) = (from.through, from.offset);
    let (mut through, mut end) = (from.through, from.offset);
    let mut reader = LineReader::new(file);
    // Whether the turn being read is passed over: what follows it is too.
    let mut passing = false;
    while let Some((line, length)) = reader.next_line() {
        let begins = offset;
        number += 1;
        offset += length + 1;
        let Some(text) = line.as_deref().and_then(|bytes| std::str::from_utf8(bytes).ok()) else {
            (through, end) = (number, offset);
            continue;
        };
        match read_line(text, home) {
            Said::Person { at, words, scripted } => {
                let at = at.unwrap_or(fallback_at);
                passing = at < floor || (scripted && !own);
                if !passing {
                    if turns.len() == MAX_UNIT_TURNS {
                        // The next turn belongs to the next digest: this one ends before its line.
                        (through, end) = (number - 1, begins);
                        break;
                    }
                    turns.push(Turn { at, person: words, work: Vec::new(), reply: None });
                }
            }
            Said::Did(line) => {
                if let Some(turn) = turns.last_mut().filter(|_| !passing)
                    && turn.work.len() < MAX_UNIT_WORK_LINES
                    && turn.work.last() != Some(&line)
                {
                    turn.work.push(line);
                }
            }
            Said::Replied(words) => {
                if let Some(turn) = turns.last_mut().filter(|_| !passing) {
                    turn.reply = Some(words);
                }
            }
            Said::Nothing => {}
        }
        (through, end) = (number, offset);
    }
    if turns.is_empty() || through <= from.through {
        return None;
    }
    let turns = turns
        .into_iter()
        .map(|turn| HostUnitTurn {
            at: turn.at,
            person: turn.person,
            work: (!turn.work.is_empty()).then_some(turn.work),
            reply: turn.reply.filter(|reply| !reply.is_empty()),
        })
        .collect();
    Some(Digest { turns, through, offset: end })
}

// The lines of a file, whole ones only (a last line with no line feed is not given), none kept past `MAX_LINE`: a longer line is skipped to its end
// and given as no text, with its length.
struct LineReader<'a> {
    file: &'a mut File,
    buffer: Vec<u8>,
    filled: usize,
    start: usize,
    gone: bool,
}

impl<'a> LineReader<'a> {
    const CHUNK: usize = 256 * 1024;

    fn new(file: &'a mut File) -> Self {
        Self { file, buffer: vec![0; Self::CHUNK], filled: 0, start: 0, gone: false }
    }

    // The next whole line as (its bytes without the line feed, or none for one too long) and its length in bytes.
    fn next_line(&mut self) -> Option<(Option<Vec<u8>>, u64)> {
        let mut line: Vec<u8> = Vec::new();
        let mut length: u64 = 0;
        let mut too_long = false;
        loop {
            let held = &self.buffer[self.start..self.filled];
            let at = held.iter().position(|byte| *byte == b'\n');
            let part = &held[..at.unwrap_or(held.len())];
            length += part.len() as u64;
            if !too_long {
                line.extend_from_slice(part);
                if line.len() > MAX_LINE {
                    too_long = true;
                    line = Vec::new();
                }
            }
            if let Some(at) = at {
                self.start += at + 1;
                return Some((if too_long { None } else { Some(line) }, length));
            }
            self.start = 0;
            self.filled = 0;
            if self.gone {
                return None;
            }
            match self.file.read(&mut self.buffer) {
                Ok(0) | Err(_) => {
                    self.gone = true;
                    return None;
                }
                Ok(read) => self.filled = read,
            }
        }
    }
}

enum Said {
    Person { at: Option<u64>, words: String, scripted: bool },
    Did(String),
    Replied(String),
    Nothing,
}

// What a turn the person said gives a digest: their words; or, when a turn is only pictures or files, the short markers `said_by_person` gives it
// (`[picture]`, `[PDF]`, `[file]`: never a name, a path or a byte), so the work and the reply that follow it are not taken for another turn's.
fn person_words(said: &SaidByPerson) -> Option<String> {
    if !said.words.trim().is_empty() {
        return Some(said.words.clone());
    }
    let markers: Vec<&str> = said.markers.iter().map(|marker| if marker.starts_with("[file") { "[file]" } else { marker.as_str() }).collect();
    (!markers.is_empty()).then(|| markers.join(" "))
}

// One transcript line: what of it a digest keeps, and nothing of the rest.
fn read_line(line: &str, home: Option<&str>) -> Said {
    // Cheap first: a line that cannot be a turn, a tool call or the program's words is not parsed.
    if !(line.contains("\"user\"") || line.contains("\"assistant\"")) {
        return Said::Nothing;
    }
    let Ok(Value::Object(entry)) = serde_json::from_str::<Value>(line) else { return Said::Nothing };
    // `isMeta` is not here: a turn relayed to the session (how Sylo types into it) is marked so, and `said_by_person` decides which of those are the
    // person's. A helper's lines, a compaction summary and what only the transcript shows are never a turn.
    if ["isSidechain", "isCompactSummary", "isVisibleInTranscriptOnly"].iter().any(|name| entry.get(*name) == Some(&Value::Bool(true))) {
        return Said::Nothing;
    }
    match entry.get("type").and_then(Value::as_str) {
        Some("user") => {
            let Some(typed) = said_by_person(&entry).as_ref().and_then(person_words) else { return Said::Nothing };
            // The program's own notes in the person's place (an interrupted tool, a command's echo) are not what the person asked.
            let trimmed = typed.trim_start();
            if trimmed.starts_with("[Request interrupted") || trimmed.starts_with("Caveat:") {
                return Said::Nothing;
            }
            let words = words_of(&typed, MAX_UNIT_PERSON, true, home);
            if words.is_empty() {
                return Said::Nothing;
            }
            // A program run by a script (`claude -p`) says so in its transcript; a person's own session does not.
            let scripted = entry.get("entrypoint").and_then(Value::as_str).is_some_and(|entrypoint| entrypoint.starts_with("sdk"));
            Said::Person { at: entry.get("timestamp").and_then(Value::as_str).and_then(parse_time), words, scripted }
        }
        // A line the program wrote itself (`isMeta`) is never the session's reply.
        Some("assistant") if entry.get("isMeta") != Some(&Value::Bool(true)) => {
            let blocks = entry.get("message").and_then(|message| message.get("content")).and_then(Value::as_array);
            let mut said = Said::Nothing;
            for block in blocks.into_iter().flatten() {
                match block.get("type").and_then(Value::as_str) {
                    Some("text") => {
                        let words = words_of(block.get("text").and_then(Value::as_str).unwrap_or_default(), MAX_UNIT_REPLY, true, home);
                        if !words.is_empty() {
                            said = Said::Replied(words);
                        }
                    }
                    Some("tool_use") => {
                        let name = block.get("name").and_then(Value::as_str).unwrap_or_default();
                        if name.is_empty() || QUIET_TOOLS.contains(&name) {
                            continue;
                        }
                        let line = words_of(&work_line(name, block.get("input")), MAX_UNIT_WORK, false, home);
                        if !line.is_empty() {
                            said = Said::Did(line);
                        }
                    }
                    // Thinking, and anything else a block may hold, is never read.
                    _ => {}
                }
            }
            said
        }
        _ => Said::Nothing,
    }
}

// What a tool use says of what the session did, as one short line and no more: never an argument, a prompt, a query or a file's content. A
// program run is its name and, for the few that have them, its subcommand; a page, its origin and path; a file, its name; a helper, that one ran.
fn work_line(name: &str, input: Option<&Value>) -> String {
    let text = |key: &str| input.and_then(|input| input.get(key)).and_then(Value::as_str);
    let file = || {
        let path = ["file_path", "notebook_path", "path"].into_iter().find_map(text).unwrap_or_default();
        path.rsplit('/').find(|part| !part.is_empty()).map_or_else(|| String::from("a file"), str::to_owned)
    };
    match name {
        "Bash" => format!("Ran {}", text("command").map_or_else(|| String::from("a command"), command_head)),
        "Task" | "Agent" => String::from("Ran a helper"),
        "WebFetch" => format!("Fetched {}", text("url").and_then(page_of).unwrap_or_else(|| String::from("a page"))),
        "WebSearch" => String::from("Searched the web"),
        "Edit" | "MultiEdit" | "NotebookEdit" => format!("Edited {}", file()),
        "Write" => format!("Wrote {}", file()),
        other if other.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '-')) => format!("Used {other}"),
        _ => String::from("Used a tool"),
    }
}

// The program of a shell command and, for the programs that have them, its first subcommand word: `git commit -m "..."` is `git commit`. Leading
// settings (`KEY=value`), wrappers (`sudo`) and a `cd` before `&&` are passed over; nothing after them is ever said.
fn command_head(command: &str) -> String {
    const WRAPPERS: [&str; 7] = ["sudo", "env", "time", "nohup", "exec", "command", "nice"];
    for segment in command.split(['\n', ';', '|', '&']) {
        let mut words = segment
            .split_whitespace()
            .skip_while(|word| word.split_once('=').is_some_and(|(name, _)| !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')));
        let Some(word) = words.find(|word| !WRAPPERS.contains(word) && !word.starts_with('-')) else { continue };
        let program = word.rsplit('/').next().unwrap_or_default();
        if matches!(program, "cd" | "export" | "set" | "source" | "." | "unset" | "alias") {
            continue;
        }
        if program.is_empty() || program.len() > 40 || !program.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-')) {
            return String::from("a command");
        }
        let sub = words.next().filter(|sub| {
            SUBCOMMANDED.contains(&program)
                && sub.len() <= 24
                && sub.starts_with(|c: char| c.is_ascii_lowercase())
                && sub.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '_' | '-' | ':'))
        });
        return sub.map_or_else(|| program.to_owned(), |sub| format!("{program} {sub}"));
    }
    String::from("a command")
}

// A page as its origin and path only: no user info, query or fragment. None for anything but an http(s) address.
fn page_of(url: &str) -> Option<String> {
    let url = url.trim();
    let (scheme, rest) = url.split_once("://")?;
    if !matches!(scheme.to_ascii_lowercase().as_str(), "http" | "https") {
        return None;
    }
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let host = rest[..end].rsplit('@').next().unwrap_or_default();
    let path = rest[end..].split(['?', '#']).next().unwrap_or_default();
    (!host.is_empty()).then(|| format!("{}://{host}{path}", scheme.to_ascii_lowercase()))
}

// A path of this computer in words that leave it: a file Sylo saved for a session (`<folder>/.sylo-attachments/<session>/<name>`) is "[attachment]"
// whole, and the person's home folder, and any other home folder (`/Users/<name>`, `/home/<name>`, `C:\Users\<name>`), is `~`. A reply that quotes
// where it found a picture would otherwise carry the person's user name, and a folder name, into their Journal. This runs before the cut (a cut can
// never leave half a user name), and over-masking a word is the lesser harm.
fn mask_paths(text: &str, home: Option<&str>) -> String {
    let text = mask_attachments(text);
    let home = home.map(|home| home.trim_end_matches(['/', '\\'])).filter(|home| home.len() > 1);
    let text = home.map_or(text.clone(), |home| replace_root(&text, home));
    mask_home_names(&text)
}

// Where a path in running words ends, and where one that is quoted or bracketed begins.
fn path_edge(c: char) -> bool {
    c.is_whitespace() || matches!(c, '"' | '\'' | '`' | '(' | ')' | '[' | ']' | '{' | '}' | '<' | '>' | ',' | ';')
}

// Whether a path can begin right after `before` (nothing, or a character that is not part of a longer name).
fn path_begins_after(before: Option<char>) -> bool {
    before.is_none_or(|c| !(c.is_alphanumeric() || matches!(c, '.' | '_' | '-' | '~' | '/' | '\\')))
}

// Each run around `.sylo-attachments/` (back to the space or quote before it, forward past the safe name the host gives a file) as "[attachment]".
fn mask_attachments(text: &str) -> String {
    const FOLDER: &str = ".sylo-attachments";
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(found) = text[at..].find(FOLDER).map(|found| at + found) {
        let after = found + FOLDER.len();
        let tail = &text[after..];
        // The folder of that name only: not `.sylo-attachments-old`.
        if !(tail.is_empty() || tail.starts_with(['/', '\\']) || tail.starts_with(path_edge)) {
            out.push_str(&text[at..after]);
            at = after;
            continue;
        }
        let start = text[at..found].char_indices().rev().find(|(_, c)| path_edge(*c)).map_or(at, |(gap, c)| at + gap + c.len_utf8());
        let end = after + tail.find(path_edge).unwrap_or(tail.len());
        out.push_str(&text[at..start]);
        out.push_str("[attachment]");
        at = end;
    }
    out.push_str(&text[at..]);
    out
}

// `root` (a folder) as `~` wherever a path begins with it: not inside a longer name (`/Users/anabel` is not `/Users/ana`).
fn replace_root(text: &str, root: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(found) = text[at..].find(root).map(|found| at + found) {
        let after = found + root.len();
        let ends = text[after..].chars().next().is_none_or(|c| path_edge(c) || matches!(c, '/' | '\\' | ':' | '.' | '!' | '?'));
        out.push_str(&text[at..found]);
        out.push_str(if ends && path_begins_after(text[..found].chars().next_back()) { "~" } else { root });
        at = after;
    }
    out.push_str(&text[at..]);
    out
}

// `/Users/<name>`, `/home/<name>` and the Windows `C:\Users\<name>` as `~`, whoever's they are.
fn mask_home_names(text: &str) -> String {
    const ROOTS: [&str; 4] = ["/users/", "/home/", "\\users\\", "\\home\\"];
    let mut out = text.to_owned();
    for root in ROOTS {
        let windows = root.starts_with('\\');
        // Whatever the case (`C:\users`, `/Users`): ASCII lowercase keeps every byte offset.
        let lower = out.to_ascii_lowercase();
        let mut next = String::with_capacity(out.len());
        let mut at = 0;
        while let Some(found) = lower[at..].find(root).map(|found| at + found) {
            let mut name_from = found + root.len();
            // A path written as source or JSON doubles its backslashes.
            if windows {
                name_from += out[name_from..].len() - out[name_from..].trim_start_matches('\\').len();
            }
            let name_len = out[name_from..].find(|c: char| path_edge(c) || matches!(c, '/' | '\\' | ':')).unwrap_or(out.len() - name_from);
            // A drive letter and colon before a Windows root belong to the path.
            let before = out[..found].trim_end_matches('\\');
            let drive = windows
                && before.strip_suffix(':').and_then(|rest| rest.chars().next_back()).is_some_and(|c| c.is_ascii_alphabetic())
                && before.len() - 2 >= at;
            let from = if drive { before.len() - 2 } else { found };
            // `file:///Users/..` is a path too: its third slash is the root's first.
            let begins = if windows { drive } else { path_begins_after(out[..found].chars().next_back()) || out[..found].ends_with("file://") };
            if name_len == 0 || !begins {
                next.push_str(&out[at..name_from]);
                at = name_from;
                continue;
            }
            next.push_str(&out[at..from]);
            next.push('~');
            at = name_from + name_len;
        }
        next.push_str(&out[at..]);
        out = next;
    }
    out
}

// What the masks of `redact` miss in a person's words and a program's: a setting whose name says it holds a secret (`PGPASSWORD=x`, `?key=abc`), the
// user info of an address (`https://user:pw@host`), `-pSECRET` and the word after `--password`. Over-masking a word is the lesser harm.
fn mask_more(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    let mut hide_next = false;
    while !rest.is_empty() {
        let space = rest.len() - rest.trim_start().len();
        out.push_str(&rest[..space]);
        rest = &rest[space..];
        let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
        let (token, after) = rest.split_at(end);
        rest = after;
        if token.is_empty() {
            continue;
        }
        if hide_next {
            hide_next = false;
            out.push_str(MASKED);
            continue;
        }
        if token.starts_with('-') && !token.contains('=') && secret_name(token) {
            hide_next = true;
        }
        match token.strip_prefix("-p") {
            Some(attached) if !attached.is_empty() && !attached.starts_with('-') => {
                out.push_str("-p");
                out.push_str(MASKED);
            }
            _ => out.push_str(&mask_settings(&without_user_info(token))),
        }
    }
    out
}

fn secret_name(name: &str) -> bool {
    let name = name.trim_start_matches('-').to_ascii_lowercase();
    SECRET_NAMES.iter().any(|word| name.contains(word))
}

// `scheme://user:pw@host/...` without the `user:pw@`.
fn without_user_info(token: &str) -> String {
    let Some(start) = token.find("://").map(|at| at + 3) else { return token.to_owned() };
    let end = token[start..].find(['/', '?', '#']).map_or(token.len(), |at| start + at);
    match token[start..end].rfind('@') {
        Some(at) => format!("{}{MASKED}@{}", &token[..start], &token[start + at + 1..]),
        None => token.to_owned(),
    }
}

// Each `name=value` in a token whose name says it holds a secret, with the value masked: the value runs to the next `&`, quote, comma, semicolon or
// bracket.
fn mask_settings(token: &str) -> String {
    let mut out = String::with_capacity(token.len());
    let mut rest = token;
    while let Some(at) = rest.find('=') {
        let (head, tail) = rest.split_at(at + 1);
        out.push_str(head);
        let name_from =
            head[..at].char_indices().rev().find(|(_, c)| !(c.is_alphanumeric() || matches!(c, '_' | '.' | '-'))).map_or(0, |(i, c)| i + c.len_utf8());
        let stop = tail.find(['&', '"', '\'', ',', ';', ')', ']', '}']).unwrap_or(tail.len());
        out.push_str(if stop > 0 && secret_name(&head[name_from..at]) { MASKED } else { &tail[..stop] });
        rest = &tail[stop..];
    }
    out.push_str(rest);
    out
}

// What a digest member says of `text`: masked (before any cut, so no secret is cut in two), no control character but, for `many`, tab and line feed,
// at most `max` UTF-16 units, cut where a character ends, and trimmed. Empty when nothing is left.
fn words_of(text: &str, max: usize, many: bool, home: Option<&str>) -> String {
    let looked: String = text.chars().take(LOOKED_AT).collect();
    let masked = mask_more(&redact::mask(&mask_paths(&looked, home)));
    let plain: String = if many {
        masked.chars().map(|c| if c.is_control() && c != '\t' && c != '\n' { ' ' } else { c }).collect()
    } else {
        redact::one_line(&masked, usize::MAX)
    };
    cut_units(plain.trim(), max).trim().to_owned()
}

fn cut_units(text: &str, max: usize) -> String {
    let mut units = 0;
    let mut kept = String::new();
    for c in text.chars() {
        units += c.len_utf16();
        if units > max {
            break;
        }
        kept.push(c);
    }
    kept
}

// `2026-11-06T05:00:00.123Z` as milliseconds since the epoch: the form the program writes (always UTC); anything else is no time.
pub(super) fn parse_time(text: &str) -> Option<u64> {
    let bytes = text.as_bytes();
    if bytes.len() < 20 || bytes[4] != b'-' || bytes[7] != b'-' || bytes[10] != b'T' || bytes[13] != b':' || bytes[16] != b':' {
        return None;
    }
    let number = |from: usize, to: usize| text.get(from..to)?.parse::<i64>().ok();
    let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let (hour, minute, second) = (number(11, 13)?, number(14, 16)?, number(17, 19)?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let rest = &text[19..];
    let (fraction, zone) = match rest.strip_prefix('.') {
        Some(after) => {
            let digits = after.bytes().take_while(u8::is_ascii_digit).count();
            (&after[..digits], &after[digits..])
        }
        None => ("", rest),
    };
    if zone != "Z" {
        return None;
    }
    let millis = format!("{fraction:0<3}")[..3].parse::<i64>().ok()?;
    // Days from the civil date (Howard Hinnant's algorithm).
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    u64::try_from(((days * 24 + hour) * 60 + minute) * 60_000 + second * 1000 + millis).ok()
}

#[cfg(all(test, unix))]
mod tests {
    use std::fs;
    use std::io::Write;

    use serde_json::{Value, json};

    use super::{
        ANSWER_WITHIN_MS, Candidate, EXPIRE_MS, FIRST_RETRY_MS, Handover, LAST_RETRY_MS, LOG_MAX, Mark, QUIET_MS, REWRITE_MS, Standing, command_head,
        digest_of, mask_more, page_of, parse_time, work_line,
    };
    use crate::testing::TempDir;
    use crate::wire::{FromHost, HostUnit, MAX_UNIT_PERSON, MAX_UNIT_REPLY, MAX_UNIT_TURNS, UnitOutcome};

    const SESSION: &str = "00000000-0000-4000-8000-000000000001";
    const HOME: &str = "/Users/ana";
    const FOLDER: &str = "/Users/ana/Developer/app";
    // A key-shaped token the transcript holds in each place it may hide, joined from parts so the source holds none a secret scan finds.
    const KEY: &str = concat!("sk-", "live-4eC39HqLyjWDarjtT1zdp7dc4eC39HqLyjWDarjt");

    fn stamp(second: u64) -> String {
        format!("2026-11-05T10:{:02}:{:02}.250Z", second / 60, second % 60)
    }

    fn typed(text: &str, second: u64) -> Value {
        json!({"type": "user", "timestamp": stamp(second), "message": {"role": "user", "content": text}})
    }

    fn said(text: &str) -> Value {
        json!({"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}})
    }

    fn used(name: &str, input: Value) -> Value {
        json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t1", "name": name, "input": input}]}})
    }

    fn thinking(text: &str) -> Value {
        json!({"type": "assistant", "message": {"content": [{"type": "thinking", "thinking": text}]}})
    }

    fn returned(text: &str) -> Value {
        json!({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": text}]}})
    }

    struct Rig {
        folder: TempDir,
        outbox: std::path::PathBuf,
    }

    impl Rig {
        fn new() -> Self {
            let folder = TempDir::new("handover");
            let outbox = folder.path().join("handover");
            Self { folder, outbox }
        }

        // As a connection that heard the person's switch is on has it; `silent` is one that has not.
        fn silent(&self) -> Handover {
            Handover::open(&self.outbox, Some(HOME), NOW)
        }

        fn handover(&self) -> Handover {
            let handover = self.silent();
            handover.set_journal(Some(true), NOW);
            handover
        }

        fn transcript(&self, lines: &[Value]) {
            let text: String = lines.iter().map(|line| format!("{line}\n")).collect();
            fs::write(self.folder.path().join("t.jsonl"), text).expect("a transcript");
        }

        fn append(&self, lines: &[Value]) {
            let mut file = fs::OpenOptions::new().append(true).open(self.folder.path().join("t.jsonl")).expect("open");
            for line in lines {
                writeln!(file, "{line}").expect("append");
            }
        }

        fn open(&self) -> impl Fn(&str, &str) -> Option<fs::File> + '_ {
            |_, _| fs::File::open(self.folder.path().join("t.jsonl")).ok()
        }
    }

    fn candidate(last_ms: u64, ended: bool) -> Candidate {
        Candidate { session: SESSION.to_owned(), folder: FOLDER.to_owned(), last_ms, ended, own: false }
    }

    const NOW: u64 = 1_793_000_000_000;

    fn one_turn(rig: &Rig) {
        rig.transcript(&[
            typed("fix the login redirect", 1),
            said("On it."),
            used("Edit", json!({"file_path": "src/login.ts"})),
            said("Fixed: the path is kept."),
        ]);
    }

    fn sent(handover: &Handover, now: u64) -> Vec<HostUnit> {
        handover.due(now)
    }

    #[test]
    fn a_time_the_program_writes_is_read_in_utc() {
        assert_eq!(parse_time("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(parse_time("2026-11-05T10:00:01.250Z"), Some(1_793_872_801_250));
        assert_eq!(parse_time("2024-02-29T23:59:59Z"), Some(1_709_251_199_000));
        for wrong in ["", "yesterday", "2026-11-05 10:00:00Z", "2026-11-05T10:00:00+02:00", "2026-13-05T10:00:00Z", "2026-11-05T25:00:00Z"] {
            assert_eq!(parse_time(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn the_digest_is_the_persons_words_what_was_done_and_the_last_words_of_each_turn() {
        let rig = Rig::new();
        rig.transcript(&[
            typed("fix the login redirect", 1),
            said("Looking."),
            used("Read", json!({"file_path": "src/a.ts"})),
            used("Edit", json!({"file_path": "src/login.ts"})),
            used("Edit", json!({"file_path": "src/login.ts"})),
            used("Bash", json!({"command": "npm test"})),
            said("Fixed: the redirect keeps the path."),
            typed("now the logout one", 90),
            said("Done."),
        ]);
        let mut file = fs::File::open(rig.folder.path().join("t.jsonl")).expect("open");
        let digest = digest_of(&mut file, Mark { through: 0, offset: 0 }, 5, 0, false, Some(HOME)).expect("a digest");
        assert_eq!((digest.through, digest.turns.len()), (9, 2));
        assert_eq!(digest.turns[0].at, 1_793_872_801_250);
        assert_eq!(digest.turns[0].person, "fix the login redirect");
        assert_eq!(
            digest.turns[0].work.as_deref(),
            Some(&[String::from("Edited login.ts"), String::from("Ran npm test")][..]),
            "reads are left out, a repeat is said once"
        );
        assert_eq!(digest.turns[0].reply.as_deref(), Some("Fixed: the redirect keeps the path."));
        assert_eq!(
            (digest.turns[1].person.as_str(), digest.turns[1].work.as_ref(), digest.turns[1].reply.as_deref()),
            ("now the logout one", None, Some("Done."))
        );
        assert_eq!(digest.turns[1].at - digest.turns[0].at, 89_000);
    }

    #[test]
    fn nothing_but_the_digests_members_leaves_and_no_secret_does() {
        let rig = Rig::new();
        let huge = "x".repeat(300_000);
        rig.transcript(&[
            json!({"type": "system", "subtype": "init", "session_id": SESSION, "note": "SYSTEMLINE"}),
            typed(&format!("use the key {KEY} for the deploy, and also {}", "y".repeat(2000)), 1),
            thinking("THINKINGTEXT the plan is to leak things"),
            used("Bash", json!({"command": format!("curl -H 'Authorization: Bearer {KEY}' https://x.test")})),
            returned(&format!("TOOLRESULT {huge}")),
            used("Write", json!({"file_path": "/Users/ana/.env", "content": "FILECONTENT=SECRETFILE"})),
            returned("FILECONTENT=SECRETFILE and more file contents"),
            said(&format!("All set. {KEY} {}", "z".repeat(5000))),
        ]);
        let handover = rig.handover();
        handover.collect(&[candidate(NOW - QUIET_MS - 1, false)], NOW, &rig.open());
        let units = sent(&handover, NOW);
        assert_eq!(units.len(), 1);
        let text = FromHost::Unit(units[0].clone()).encode().expect("it encodes");
        for leak in [KEY, "SYSTEMLINE", "THINKINGTEXT", "TOOLRESULT", "FILECONTENT", "SECRETFILE", "more file contents", "xxxxxxxxxxxxxxxxxxxx"] {
            assert!(!text.contains(leak), "{leak} left the computer");
        }
        // The file on disk is the same digest.
        let kept = fs::read_to_string(rig.outbox.join("outbox").join(format!("{SESSION}.json"))).expect("the outbox file");
        for leak in [KEY, "SYSTEMLINE", "THINKINGTEXT", "TOOLRESULT", "FILECONTENT"] {
            assert!(!kept.contains(leak), "{leak} was kept");
        }
        let members: Value = serde_json::from_str(&text).expect("json");
        let mut names: Vec<&String> = members.as_object().expect("an object").keys().collect();
        names.sort();
        assert_eq!(names, ["folder", "session", "through", "turns", "type", "unit", "v"]);
        let turn = members["turns"][0].as_object().expect("a turn");
        assert!(turn.keys().all(|name| ["at", "person", "work", "reply"].contains(&name.as_str())), "{turn:?}");
        assert!(turn["person"].as_str().expect("words").encode_utf16().count() <= MAX_UNIT_PERSON);
        assert!(turn["reply"].as_str().expect("words").encode_utf16().count() <= MAX_UNIT_REPLY);
        assert_eq!(members["folder"], "~/Developer/app");
        assert!(text.len() < 8000, "{}", text.len());
    }

    // The rule that fails on revert: a reply that quotes where it found a picture, or a person's words that name their home folder, leave the computer
    // with no user name and no attachment path, whatever the cut.
    #[test]
    fn a_home_folder_and_a_saved_attachment_leave_the_computer_as_a_tilde_and_a_word() {
        let rig = Rig::new();
        let path = format!("{FOLDER}/.sylo-attachments/{SESSION}/0f3a9c1d2b4e5f60-photo.webp");
        let long = format!("{} {path} and more", "word ".repeat(MAX_UNIT_REPLY / 5 - 9));
        rig.transcript(&[
            typed("look at /Users/ana/Downloads/report.pdf and /home/bob/notes.md for me", 1),
            said(&format!(
                "I opened `{path}` (the picture) and ({path}). It sits next to {FOLDER}/src/login.ts, C:\\Users\\Carl\\Desktop\\a.png and /Users/dee/x."
            )),
            typed("again", 2),
            said(&long),
        ]);
        let handover = rig.handover();
        handover.collect(&[candidate(NOW - QUIET_MS - 1, false)], NOW, &rig.open());
        let units = sent(&handover, NOW);
        let text = FromHost::Unit(units[0].clone()).encode().expect("it encodes");
        for leak in ["ana", "bob", "Carl", "dee", ".sylo-attachments", "0f3a9c", "photo.webp", "/Users", "/home", "Users\\"] {
            assert!(!text.contains(leak), "{leak} left the computer: {text}");
        }
        let first = &units[0].turns[0];
        assert_eq!(first.person, "look at ~/Downloads/report.pdf and ~/notes.md for me");
        let reply = first.reply.as_deref().expect("a reply");
        assert!(reply.contains("I opened `[attachment]` (the picture) and ([attachment])."), "{reply}");
        assert!(reply.contains("~/Developer/app/src/login.ts"), "{reply}");
        assert!(units[0].turns[1].reply.as_deref().is_some_and(|reply| reply.contains("[attachment]")), "the cut comes after the mask");
    }

    // No input, however its pieces fall together, makes the scan slice inside a character or behind itself.
    #[test]
    fn the_path_scan_never_panics_on_pieces_that_fall_together() {
        const PIECES: [&str; 14] = ["/Users/", "/home/", "\\Users\\", ":", "a:", "C:", "\\", "/", "file://", ".sylo-attachments", "é", " ", "`", "ana"];
        let mut seen = 0;
        for a in PIECES {
            for b in PIECES {
                for c in PIECES {
                    for d in PIECES {
                        let text = format!("{a}{b}{c}{d}");
                        let masked = super::mask_paths(&text, Some("/Users/ana"));
                        assert!(masked.len() <= text.len() + 12 * 4, "{text}");
                        seen += 1;
                    }
                }
            }
        }
        assert_eq!(seen, 14 * 14 * 14 * 14);
    }

    #[test]
    fn paths_are_masked_whole_or_not_at_all() {
        let home = Some("/Users/ana");
        for (text, want) in [
            ("/Users/ana/Developer/app", "~/Developer/app"),
            ("in /Users/ana, then", "in ~, then"),
            ("/Users/anabel/x", "~/x"),
            ("/srv/home/x and /mnt/Users/y", "/srv/home/x and /mnt/Users/y"),
            ("/work/.sylo-attachments/s/p.webp (picture)", "[attachment] (picture)"),
            ("a .sylo-attachments-old folder", "a .sylo-attachments-old folder"),
            ("/Volumes/Work/.sylo-attachments/s/a.pdf, /Volumes/Work/.sylo-attachments/s/b.pdf", "[attachment], [attachment]"),
            ("D:/Users/Eve/x and d:\\home\\Eve", "D:~/x and ~"),
            ("D:\\Users\\Eve\\x", "~\\x"),
            ("nothing to hide here", "nothing to hide here"),
            ("file:///Users/ana/Desktop/a.png and file:///home/bob/x", "file://~/Desktop/a.png and file://~/x"),
            ("c:\\users\\carl\\a and /USERS/ana/b", "~\\a and ~/b"),
            ("C:\\\\Users\\\\Carl\\\\Desktop", "~\\\\Desktop"),
        ] {
            let got = super::mask_paths(text, home);
            assert_eq!(got, want, "{text}");
        }
        assert_eq!(super::mask_paths("/Users/ana/x", None), "~/x", "a home folder is masked even when the host does not know its own");
        assert_eq!(super::mask_paths("/var/lib/ana/x", Some("/var/lib/ana")), "~/x");
    }

    #[test]
    fn a_session_is_digested_once_when_it_goes_quiet_and_not_again_until_it_is_touched() {
        let rig = Rig::new();
        one_turn(&rig);
        let handover = rig.handover();
        let opened = std::cell::Cell::new(0);
        let open = |session: &str, folder: &str| {
            opened.set(opened.get() + 1);
            rig.open()(session, folder)
        };
        // Still busy: nothing is read.
        handover.collect(&[candidate(NOW - 1000, false)], NOW, &open);
        assert_eq!((handover.waiting(), opened.get()), (0, 0));
        // Quiet for half an hour: one entry.
        handover.collect(&[candidate(NOW - QUIET_MS, false)], NOW, &open);
        handover.collect(&[candidate(NOW - QUIET_MS, false)], NOW + 5000, &open);
        assert_eq!((handover.waiting(), opened.get()), (1, 1), "built once, and the quiet session is not read again");
        // Taken: nothing more to build from the same lines.
        let unit = &sent(&handover, NOW)[0];
        handover.answered(&unit.unit, UnitOutcome::Taken, NOW);
        handover.collect(&[candidate(NOW - QUIET_MS, false)], NOW + 10_000, &open);
        assert_eq!(handover.waiting(), 0);
        // Ended counts as quiet; with no new turn there is still nothing.
        handover.collect(&[candidate(NOW - 1000, true)], NOW + 20_000, &open);
        assert_eq!(handover.waiting(), 0);
        // Steered again, after the two hours: the new turn alone is the next digest, of the same session.
        rig.append(&[typed("and the signup", 300), said("Done too.")]);
        let later = NOW + REWRITE_MS + 100_000;
        handover.collect(&[candidate(later - QUIET_MS, false)], later, &open);
        let next = &sent(&handover, later)[0];
        assert_eq!((next.session.as_str(), next.turns.len(), next.turns[0].person.as_str()), (SESSION, 1, "and the signup"));
        assert!(next.through > unit.through);
    }

    #[test]
    fn a_session_that_continues_is_handed_over_again_only_after_two_hours_and_one_that_ended_at_once() {
        let rig = Rig::new();
        one_turn(&rig);
        let handover = rig.handover();
        handover.collect(&[candidate(NOW - QUIET_MS, false)], NOW, &rig.open());
        let first = &sent(&handover, NOW)[0];
        handover.answered(&first.unit, UnitOutcome::Taken, NOW);
        // Steered again and quiet again within two hours: nothing is built, and the turns stay in the transcript.
        rig.append(&[typed("and the signup", 300), said("Done too.")]);
        let soon = NOW + QUIET_MS + 60_000;
        handover.collect(&[candidate(soon - QUIET_MS, false)], soon, &rig.open());
        assert_eq!(handover.waiting(), 0, "held back");
        let almost = NOW + REWRITE_MS - 1;
        handover.collect(&[candidate(almost - QUIET_MS, false)], almost, &rig.open());
        assert_eq!(handover.waiting(), 0, "still held back");
        // Ended inside the window: handed over at once, with the held turns.
        handover.collect(&[candidate(soon, true)], soon + 1000, &rig.open());
        let ended = &sent(&handover, soon + 1000)[0];
        assert_eq!((ended.turns.len(), ended.turns[0].person.as_str()), (1, "and the signup"));
        handover.answered(&ended.unit, UnitOutcome::Taken, soon + 1000);
        // A session that continues past the two hours since that taking: handed over by the quiet rule again, with nothing lost.
        rig.append(&[typed("one more", 400), said("Done.")]);
        let after = soon + 1000 + REWRITE_MS;
        handover.collect(&[candidate(after - QUIET_MS, false)], after, &rig.open());
        let next = &sent(&handover, after)[0];
        assert_eq!((next.turns.len(), next.turns[0].person.as_str()), (1, "one more"));
    }

    #[test]
    fn the_outbox_file_exists_before_the_send_and_a_new_handover_over_the_same_folder_sends_again() {
        let rig = Rig::new();
        one_turn(&rig);
        let first = rig.handover();
        first.collect(&[candidate(NOW - QUIET_MS, false)], NOW, &rig.open());
        let file = rig.outbox.join("outbox").join(format!("{SESSION}.json"));
        assert!(file.exists(), "on disk before anything is sent");
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&file).expect("kept").permissions().mode() & 0o777, 0o600);
        }
        let before = sent(&first, NOW);
        assert_eq!(before.len(), 1);
        assert!(sent(&first, NOW + 1000).is_empty(), "not again before an answer or the wait");
        // The app restarts: a new Handover over the same folder, and a new host_hello.
        drop(first);
        let second = rig.handover();
        assert_eq!(second.waiting(), 1);
        second.opened();
        assert_eq!(sent(&second, NOW + 2000), before, "the same digest, sent again");
    }

    #[test]
    fn an_answer_of_later_keeps_it_and_the_wait_doubles_to_a_limit_and_it_is_never_dropped() {
        let rig = Rig::new();
        one_turn(&rig);
        let handover = rig.handover();
        handover.collect(&[candidate(NOW - QUIET_MS, false)], NOW, &rig.open());
        let mut now = NOW;
        let mut waits = Vec::new();
        for _ in 0..8 {
            let unit = sent(&handover, now).pop().expect("due");
            handover.answered(&unit.unit, UnitOutcome::Later, now);
            let due = handover.next_due().expect("it waits");
            waits.push(due - now);
            assert!(sent(&handover, due - 1).is_empty());
            now = due;
        }
        assert_eq!(waits[..4], [FIRST_RETRY_MS, 2 * FIRST_RETRY_MS, 4 * FIRST_RETRY_MS, 8 * FIRST_RETRY_MS]);
        assert!(waits.iter().all(|wait| *wait <= LAST_RETRY_MS) && *waits.last().expect("some") == LAST_RETRY_MS, "{waits:?}");
        assert_eq!(handover.waiting(), 1);
        // No answer at all is a `later` too.
        let unit = sent(&handover, now).pop().expect("due");
        assert!(sent(&handover, now + 10 * 60_000).is_empty(), "the edge's model call may take minutes");
        assert_eq!(ANSWER_WITHIN_MS, 11 * 60_000);
        assert!(sent(&handover, now + ANSWER_WITHIN_MS - 1).is_empty());
        assert_eq!(sent(&handover, now + ANSWER_WITHIN_MS), vec![unit]);
        // A new connection starts the waits over.
        handover.opened();
        assert_eq!(sent(&handover, now).len(), 1);
    }

    #[test]
    fn taken_and_refused_delete_it_and_move_the_mark_so_none_of_it_is_built_again() {
        for outcome in [UnitOutcome::Taken, UnitOutcome::Refused] {
            let rig = Rig::new();
            one_turn(&rig);
            let handover = rig.handover();
            handover.collect(&[candidate(NOW - QUIET_MS, true)], NOW, &rig.open());
            let unit = sent(&handover, NOW).pop().expect("due");
            handover.answered(&unit.unit, outcome, NOW);
            assert_eq!(handover.waiting(), 0);
            assert!(!rig.outbox.join("outbox").join(format!("{SESSION}.json")).exists(), "{outcome:?}");
            // Not built again from the same lines, here or after a restart.
            let restarted = rig.handover();
            for each in [&handover, &restarted] {
                each.collect(&[candidate(NOW - 1, true)], NOW + 1, &rig.open());
                assert_eq!(each.waiting(), 0, "{outcome:?}");
            }
            // An answer to nothing the outbox holds changes nothing.
            handover.answered("00000000-0000-4000-8000-000000000009.1", UnitOutcome::Taken, NOW);
            let marks: Value = serde_json::from_str(&fs::read_to_string(rig.outbox.join("taken.json")).expect("marks")).expect("json");
            assert_eq!(marks["marks"][SESSION]["through"], unit.through, "{outcome:?}");
        }
    }

    fn log_of(rig: &Rig) -> Vec<Value> {
        fs::read_to_string(rig.outbox.join("handover.log")).unwrap_or_default().lines().map(|line| serde_json::from_str(line).expect("a json line")).collect()
    }

    // The guard that fails on revert: a Journal line that never came can be explained from the log, and the log holds no word of the session.
    #[test]
    fn the_log_says_what_came_of_each_attempt_in_counts_and_names_and_no_word() {
        let rig = Rig::new();
        one_turn(&rig);
        let handover = rig.handover();
        handover.collect(&[candidate(NOW - QUIET_MS, true)], NOW, &rig.open());
        let unit = sent(&handover, NOW).pop().expect("due");
        handover.answered(&unit.unit, UnitOutcome::Later, NOW + 1);
        let again = sent(&handover, NOW + 1 + FIRST_RETRY_MS).pop().expect("due again");
        handover.answered(&again.unit, UnitOutcome::Taken, NOW + 2 + FIRST_RETRY_MS);
        // Nothing new after the mark.
        handover.collect(&[candidate(NOW - 1, true)], NOW + 3 + FIRST_RETRY_MS, &rig.open());
        let log = log_of(&rig);
        let outcomes: Vec<&str> = log.iter().map(|line| line["outcome"].as_str().expect("an outcome")).collect();
        assert_eq!(outcomes, ["built", "sent", "later", "sent", "taken", "none"]);
        let hash = super::session_hash(SESSION);
        assert!(log.iter().all(|line| line["session"] == hash.as_str()), "{log:?}");
        assert_eq!((log[0]["turns"].as_u64(), log[1]["tries"].as_u64(), log[3]["tries"].as_u64()), (Some(1), Some(1), Some(2)));
        assert_eq!(log[0]["at"].as_u64(), Some(NOW));
        let text = fs::read_to_string(rig.outbox.join("handover.log")).expect("the log");
        for leak in [SESSION, "fix the login", "Fixed", "login.ts", "Developer", "/Users", "ana", "app"] {
            assert!(!text.contains(leak), "{leak} is in the log: {text}");
        }
        let members: Vec<&String> = log[0].as_object().expect("an object").keys().collect();
        assert_eq!(members, ["at", "outcome", "session", "tries", "turns"]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(rig.outbox.join("handover.log")).expect("the log").permissions().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn the_log_tells_a_drop_and_a_session_that_would_not_open() {
        let rig = Rig::new();
        one_turn(&rig);
        let handover = rig.handover().with_scope(Box::new(|_| Standing::Closed));
        handover.collect(&[candidate(NOW - QUIET_MS, true)], NOW, &rig.open());
        assert!(sent(&handover, NOW).is_empty(), "its folder is closed");
        let closed = rig.handover();
        closed.collect(&[candidate(NOW - QUIET_MS, true)], NOW, &|_: &str, _: &str| None);
        let outcomes: Vec<String> = log_of(&rig).iter().map(|line| line["outcome"].as_str().expect("an outcome").to_owned()).collect();
        assert_eq!(outcomes, ["built", "dropped", "failed"]);
    }

    #[test]
    fn the_log_is_two_files_at_most_and_unlinking_takes_both() {
        let rig = Rig::new();
        let handover = rig.handover();
        for n in 0..2000 {
            handover.log(NOW + n, SESSION, "none", 0, 0);
        }
        let (now, before) = (rig.outbox.join("handover.log"), rig.outbox.join("handover.log.1"));
        assert!(before.exists(), "a full log is kept as the one before");
        let longest = fs::metadata(&now).expect("a log").len().max(fs::metadata(&before).expect("one before").len());
        assert!(longest < LOG_MAX + 200, "{longest}");
        handover.clear();
        assert!(!now.exists() && !before.exists(), "nothing of the log stays after an unlink");
    }

    #[test]
    fn an_entry_the_marks_already_cover_is_dropped_at_start_and_a_damaged_one_too() {
        let rig = Rig::new();
        one_turn(&rig);
        let handover = rig.handover();
        handover.collect(&[candidate(NOW - QUIET_MS, true)], NOW, &rig.open());
        let unit = sent(&handover, NOW).pop().expect("due");
        // The server took it, and the app stopped before the file went.
        fs::write(rig.outbox.join("taken.json"), json!({"floor": 0, "marks": {SESSION: {"through": unit.through, "offset": 99, "at": NOW}}}).to_string())
            .expect("marks");
        fs::write(rig.outbox.join("outbox").join("00000000-0000-4000-8000-0000000000aa.json"), "{ not json").expect("damaged");
        fs::write(rig.outbox.join("outbox").join("stray.tmp"), "x").expect("stray");
        let again = rig.handover();
        assert_eq!(again.waiting(), 0);
        assert_eq!(fs::read_dir(rig.outbox.join("outbox")).expect("dir").count(), 0);
    }

    #[test]
    fn a_missing_transcript_is_not_a_handover() {
        let rig = Rig::new();
        one_turn(&rig);
        let handover = rig.handover();
        handover.collect(&[candidate(NOW - QUIET_MS, true)], NOW, &|_, _| None);
        assert_eq!(handover.waiting(), 0);
    }

    #[test]
    fn more_than_sixteen_turns_go_in_several_handovers_oldest_first() {
        let rig = Rig::new();
        let lines: Vec<Value> = (0..40).flat_map(|n| [typed(&format!("turn {n}"), n), said(&format!("reply {n}"))]).collect();
        rig.transcript(&lines);
        let handover = rig.handover();
        let mut now = NOW;
        let mut sizes = Vec::new();
        let mut firsts = Vec::new();
        for _ in 0..4 {
            handover.collect(&[candidate(NOW - QUIET_MS, true)], now, &rig.open());
            let Some(unit) = sent(&handover, now).pop() else { break };
            assert!(FromHost::Unit(unit.clone()).encode().is_ok());
            sizes.push(unit.turns.len());
            firsts.push(unit.turns[0].person.clone());
            handover.answered(&unit.unit, UnitOutcome::Taken, now);
            now += 1000;
            // The poll saw the session change, as the taking moved the mark.
        }
        assert_eq!(sizes, [MAX_UNIT_TURNS, MAX_UNIT_TURNS, 8]);
        assert_eq!(firsts, ["turn 0", "turn 16", "turn 32"]);
    }

    #[test]
    fn a_line_still_being_written_is_not_counted_and_a_huge_line_is_skipped() {
        let rig = Rig::new();
        let mut text = format!("{}\n{}\n", typed("first", 1), "{\"type\":\"user\",\"x\":\"".to_owned() + &"a".repeat(3 * 1024 * 1024) + "\"}");
        text.push_str(&typed("second", 2).to_string());
        fs::write(rig.folder.path().join("t.jsonl"), &text).expect("write");
        let mut file = fs::File::open(rig.folder.path().join("t.jsonl")).expect("open");
        let digest = digest_of(&mut file, Mark { through: 0, offset: 0 }, 0, 0, false, Some(HOME)).expect("a digest");
        assert_eq!((digest.through, digest.turns.len()), (2, 1), "the unfinished third line waits, the huge second says nothing");
        // Once the line is finished it is the next digest.
        let mut finished = fs::OpenOptions::new().append(true).open(rig.folder.path().join("t.jsonl")).expect("open");
        writeln!(finished).expect("newline");
        let mut again = fs::File::open(rig.folder.path().join("t.jsonl")).expect("open");
        let next = digest_of(&mut again, Mark { through: digest.through, offset: digest.offset }, 0, 0, false, Some(HOME)).expect("a digest");
        assert_eq!((next.through, next.turns[0].person.as_str()), (3, "second"));
    }

    #[test]
    fn a_folder_the_host_does_not_know_the_home_of_never_carries_a_user_name() {
        let rig = Rig::new();
        one_turn(&rig);
        let handover = rig.handover();
        let windows = Candidate { folder: String::from("C:\\Users\\ana\\proj"), ..candidate(NOW - QUIET_MS, true) };
        handover.collect(&[windows], NOW, &rig.open());
        let folder = sent(&handover, NOW)[0].folder.clone();
        assert!(!folder.contains("ana"), "{folder}");
    }

    #[test]
    fn a_folder_outside_the_home_is_shown_by_its_name_alone() {
        let rig = Rig::new();
        one_turn(&rig);
        let handover = rig.handover();
        let outside = Candidate { folder: String::from("/Volumes/Work/client app"), ..candidate(NOW - QUIET_MS, true) };
        handover.collect(&[outside], NOW, &rig.open());
        assert_eq!(sent(&handover, NOW)[0].folder, "client app");
    }

    // The time of the first turn the helpers write.
    const AT: u64 = 1_793_872_801_250;

    fn typed_on(text: &str, time: &str) -> Value {
        json!({"type": "user", "timestamp": time, "message": {"role": "user", "content": text}})
    }

    fn marks_of(rig: &Rig) -> Value {
        serde_json::from_str(&fs::read_to_string(rig.outbox.join("taken.json")).expect("marks")).expect("json")
    }

    fn session_n(n: u64) -> String {
        format!("00000000-0000-4000-8000-{n:012x}")
    }

    // D1: an unlink forgets the marks but not where it stopped.
    #[test]
    fn after_an_unlink_the_old_turns_are_never_sent_again_and_a_new_link_continues_from_the_floor() {
        let rig = Rig::new();
        one_turn(&rig);
        let now = AT + 2 * QUIET_MS;
        let first = rig.handover();
        first.collect(&[candidate(AT, true)], now, &rig.open());
        let unit = sent(&first, now).pop().expect("due");
        first.answered(&unit.unit, UnitOutcome::Taken, now);
        rig.append(&[typed("one more before the unlink", 200), said("ok")]);
        first.clear();
        // The new link's connection hears the switch is on.
        first.set_journal(Some(true), now);
        let marks = marks_of(&rig);
        assert_eq!((marks["floor"].as_u64(), marks["marks"].as_object().map(|marks| marks.len())), (Some(now), Some(0)));
        assert_eq!(fs::read_dir(rig.outbox.join("outbox")).expect("dir").count(), 0);
        first.collect(&[candidate(AT + 300_000, true)], now + 1000, &rig.open());
        assert_eq!(first.waiting(), 0, "the turns before the unlink are not rebuilt");
        // After a restart of the app too, and a turn after the floor is the only one handed over.
        drop(first);
        let second = rig.handover();
        second.collect(&[candidate(AT + 300_000, true)], now + 2000, &rig.open());
        assert_eq!(second.waiting(), 0);
        rig.append(&[typed_on("after the new link", "2026-11-05T13:00:00.000Z"), said("done")]);
        second.collect(&[candidate(AT + 3 * 3_600_000, true)], now + 3000, &rig.open());
        let unit = sent(&second, now + 3000).pop().expect("the new turn");
        assert_eq!(unit.turns.iter().map(|turn| turn.person.as_str()).collect::<Vec<_>>(), ["after the new link"]);
    }

    // D2: a marks file that cannot be read is never a start from nothing.
    #[test]
    fn a_marks_file_that_cannot_be_read_is_kept_aside_and_the_floor_is_now() {
        let rig = Rig::new();
        one_turn(&rig);
        fs::create_dir_all(&rig.outbox).expect("dir");
        fs::write(rig.outbox.join("taken.json"), "{ broken").expect("damaged");
        let now = AT + 3_600_000;
        let handover = Handover::open(&rig.outbox, Some(HOME), now);
        assert_eq!(fs::read_to_string(rig.outbox.join("taken.json.damaged")).expect("kept aside"), "{ broken");
        assert_eq!(marks_of(&rig)["floor"], now);
        handover.collect(&[candidate(AT, true)], now, &rig.open());
        assert_eq!(handover.waiting(), 0, "the turns it held are before the floor, not sent as if new");
        let again = Handover::open(&rig.outbox, Some(HOME), now + 5000);
        again.collect(&[candidate(AT, true)], now + 5000, &rig.open());
        assert_eq!(again.waiting(), 0);
        assert_eq!(marks_of(&rig)["floor"], now, "the floor is kept, not moved by a later start");
    }

    #[test]
    fn marks_of_sessions_no_longer_listed_and_long_inactive_are_forgotten_and_no_more_than_the_newest_4096_are_kept() {
        let now = AT + 40 * 24 * 3_600_000;
        let mark = |at: u64| json!({"through": 3, "offset": 30, "at": at});
        // A few: only the old one nobody lists goes.
        let rig = Rig::new();
        fs::create_dir_all(&rig.outbox).expect("dir");
        let old = now - EXPIRE_MS - 1;
        let marks = json!({"floor": 0, "marks": {session_n(1): mark(old), SESSION: mark(old), session_n(3): mark(now - 1000)}});
        fs::write(rig.outbox.join("taken.json"), marks.to_string()).expect("marks");
        let handover = rig.handover();
        handover.collect(&[candidate(now, false)], now, &rig.open());
        let kept = marks_of(&rig);
        let names: Vec<&String> = kept["marks"].as_object().expect("marks").keys().collect();
        assert_eq!(names, [&SESSION.to_owned(), &session_n(3)], "the listed one and the recent one stay");
        // Many: the newest 4096.
        let rig = Rig::new();
        fs::create_dir_all(&rig.outbox).expect("dir");
        let many: serde_json::Map<String, Value> = (10..4110).map(|n| (session_n(n), mark(now - n * 1000))).collect();
        fs::write(rig.outbox.join("taken.json"), json!({"floor": 0, "marks": many}).to_string()).expect("marks");
        let handover = rig.handover();
        handover.collect(&[], now, &rig.open());
        let kept = marks_of(&rig);
        let kept = kept["marks"].as_object().expect("marks");
        assert_eq!(kept.len(), 4096);
        assert!(kept.contains_key(&session_n(10)) && !kept.contains_key(&session_n(4109)));
    }

    // D3: what a session did is said by name, never by argument.
    #[test]
    fn a_work_line_names_the_program_the_page_the_file_and_never_an_argument_a_prompt_or_a_query() {
        for (command, said) in [
            ("git commit -m \"fix the leak sk-live-4eC39HqLyjWDarjtT1zdp7dc\"", "git commit"),
            ("pnpm test --filter @sylo/app", "pnpm test"),
            ("PGPASSWORD=hunter2 psql -h db.internal -U admin -c 'select 1'", "psql"),
            ("cd ~/app && cargo build --release", "cargo build"),
            ("ls /Users/ana/secret-folder", "ls"),
            ("mysql -pS3cret db", "mysql"),
            ("curl -H 'Authorization: Bearer x' 'https://u:pw@h.test/p?key=abc'", "curl"),
            ("/usr/local/bin/node server.js", "node"),
            ("$(evil) now", "a command"),
            ("", "a command"),
        ] {
            assert_eq!(command_head(command), said, "{command}");
        }
        assert_eq!(page_of("https://user:pw@docs.test/a/b?key=abc#frag").as_deref(), Some("https://docs.test/a/b"));
        assert_eq!(page_of("ftp://x.test/a"), None);
        let line = |name: &str, input: Value| work_line(name, Some(&input));
        assert_eq!(line("WebFetch", json!({"url": "https://docs.test/a?token=zzz"})), "Fetched https://docs.test/a");
        assert_eq!(line("Task", json!({"prompt": "SECRETPLAN", "description": "x"})), "Ran a helper");
        assert_eq!(line("Agent", json!({"prompt": "SECRETPLAN"})), "Ran a helper");
        assert_eq!(
            line("Edit", json!({"file_path": "/Users/ana/Developer/app/src/login.ts", "old_string": "SECRETOLD", "new_string": "SECRETNEW"})),
            "Edited login.ts"
        );
        assert_eq!(line("Write", json!({"file_path": "/Users/ana/.env", "content": "FILECONTENT=SECRETFILE"})), "Wrote .env");
        assert_eq!(line("WebSearch", json!({"query": "my password is hunter2"})), "Searched the web");
        assert_eq!(line("mcp__slack__post", json!({"text": "SECRETMESSAGE"})), "Used mcp__slack__post");
        assert_eq!(work_line("Bash", None), "Ran a command");
    }

    #[test]
    fn a_transcript_of_commands_pages_and_secrets_leaves_only_names_in_the_frame() {
        let rig = Rig::new();
        rig.transcript(&[
            typed("run PGPASSWORD=hunter2 psql and mysql -pS3cret db with https://u:pw@h.test/x?key=abc123 and --password swordfish", 1),
            used("Bash", json!({"command": "PGPASSWORD=hunter2 psql -h db.internal -c 'drop table users' && git push origin main"})),
            used("Task", json!({"prompt": "SECRETPLAN do the thing"})),
            used("WebFetch", json!({"url": "https://u:pw@docs.test/page?key=abc123"})),
            used("Edit", json!({"file_path": "/Users/ana/Developer/app/src/login.ts", "old_string": "SECRETOLD", "new_string": "SECRETNEW"})),
            said("Done."),
        ]);
        let handover = rig.handover();
        handover.collect(&[candidate(NOW - QUIET_MS, true)], NOW, &rig.open());
        let unit = sent(&handover, NOW).pop().expect("due");
        let text = FromHost::Unit(unit.clone()).encode().expect("it encodes");
        for leak in ["hunter2", "S3cret", "abc123", "swordfish", "u:pw", "SECRETPLAN", "SECRETOLD", "SECRETNEW", "db.internal", "drop table", "origin main"] {
            assert!(!text.contains(leak), "{leak} left the computer: {text}");
        }
        assert_eq!(
            unit.turns[0].work.as_deref(),
            Some(
                &[String::from("Ran psql"), String::from("Ran a helper"), String::from("Fetched https://docs.test/page"), String::from("Edited login.ts")][..]
            )
        );
    }

    #[test]
    fn a_setting_that_holds_a_secret_an_addresss_user_info_and_a_password_flag_are_masked() {
        for (said, masked) in [
            ("PGPASSWORD=hunter2 psql", "PGPASSWORD=[masked] psql"),
            ("export API_TOKEN=abc123 and go", "export API_TOKEN=[masked] and go"),
            ("mysql -pS3cret db", "mysql -p[masked] db"),
            ("https://u:pw@host.test/x?key=abc&n=1", "https://[masked]@host.test/x?key=[masked]&n=1"),
            ("--password hunter2 go", "--password [masked] go"),
            ("curl 'https://h.test/p?name=ana&sig=zzz'", "curl 'https://h.test/p?name=ana&sig=[masked]'"),
            ("plain words stay, a=b, and https://host.test/path too", "plain words stay, a=b, and https://host.test/path too"),
            ("  two  spaces\tand a tab", "  two  spaces\tand a tab"),
        ] {
            assert_eq!(mask_more(said), masked, "{said}");
        }
    }

    // D4: the scope is asked again before every send.
    #[test]
    fn a_digest_whose_folder_is_no_longer_in_scope_is_dropped_before_it_is_sent_and_one_held_is_kept() {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicU8, Ordering};
        let rig = Rig::new();
        one_turn(&rig);
        let standing = Arc::new(AtomicU8::new(1));
        let scope: super::Scope = {
            let standing = Arc::clone(&standing);
            Box::new(move |folder| {
                assert_eq!(folder, FOLDER, "asked about the folder it came from");
                match standing.load(Ordering::SeqCst) {
                    0 => Standing::Open,
                    1 => Standing::Held,
                    _ => Standing::Closed,
                }
            })
        };
        let handover = rig.handover().with_scope(scope);
        handover.collect(&[candidate(NOW - QUIET_MS, true)], NOW, &rig.open());
        assert_eq!(handover.waiting(), 1);
        // Held (paused): nothing is sent and nothing is dropped.
        assert!(sent(&handover, NOW).is_empty());
        assert_eq!(handover.waiting(), 1);
        standing.store(0, Ordering::SeqCst);
        let unit = sent(&handover, NOW + 1).pop().expect("sent once it is open");
        // The person turned the folder off while it waited: dropped, the mark moves, and it is not built again.
        standing.store(2, Ordering::SeqCst);
        handover.opened();
        assert!(sent(&handover, NOW + 2).is_empty());
        assert_eq!(handover.waiting(), 0);
        assert!(!rig.outbox.join("outbox").join(format!("{SESSION}.json")).exists());
        assert_eq!(marks_of(&rig)["marks"][SESSION]["through"], unit.through);
        handover.collect(&[candidate(NOW - 1, true)], NOW + 3, &rig.open());
        assert_eq!(handover.waiting(), 0);
    }

    // D5: the backfill is by each turn's own time, and a digest does not wait forever.
    #[test]
    fn with_no_mark_turns_older_than_three_days_are_not_handed_over_whatever_the_session_did_since() {
        let rig = Rig::new();
        rig.transcript(&[
            typed_on("an old turn", "2026-11-01T10:00:00.000Z"),
            said("old reply"),
            typed_on("a new turn", "2026-11-05T10:00:00.000Z"),
            said("new reply"),
        ]);
        let now = parse_time("2026-11-05T12:00:00.000Z").expect("a time");
        let handover = rig.handover();
        // The session is active today (last line two hours ago): the old turn is still not sent.
        handover.collect(&[candidate(now - 2 * 3_600_000, false)], now, &rig.open());
        let unit = sent(&handover, now).pop().expect("due");
        assert_eq!(unit.turns.iter().map(|turn| turn.person.as_str()).collect::<Vec<_>>(), ["a new turn"]);
        assert_eq!(unit.turns[0].reply.as_deref(), Some("new reply"), "the old turn's words are not given to the new one");
    }

    #[test]
    fn a_digest_that_waited_over_a_week_is_dropped_and_the_mark_moves() {
        let rig = Rig::new();
        one_turn(&rig);
        let handover = rig.handover();
        handover.collect(&[candidate(AT, true)], AT + QUIET_MS, &rig.open());
        let unit = sent(&handover, AT + QUIET_MS).pop().expect("due");
        handover.opened();
        let late = AT + QUIET_MS + EXPIRE_MS + 1;
        assert!(sent(&handover, late).is_empty());
        assert_eq!(handover.waiting(), 0);
        assert!(!rig.outbox.join("outbox").join(format!("{SESSION}.json")).exists());
        assert_eq!(marks_of(&rig)["marks"][SESSION]["through"], unit.through);
    }

    // Looked at only once its digest is in hand.
    #[test]
    fn a_session_is_looked_at_again_when_its_transcript_would_not_open_or_its_digest_could_not_be_written() {
        use std::os::unix::fs::PermissionsExt;
        let rig = Rig::new();
        one_turn(&rig);
        let handover = rig.handover();
        let quiet = candidate(NOW - QUIET_MS, false);
        handover.collect(std::slice::from_ref(&quiet), NOW, &|_, _| None);
        assert_eq!(handover.waiting(), 0);
        handover.collect(std::slice::from_ref(&quiet), NOW + 1000, &rig.open());
        assert_eq!(handover.waiting(), 0, "not at once: a minute's wait, so a failing session does not hold the others back");
        handover.collect(std::slice::from_ref(&quiet), NOW + 60_000, &rig.open());
        assert_eq!(handover.waiting(), 1, "tried again, though nothing changed in it");
        // A disk that takes no file: the same.
        let rig = Rig::new();
        one_turn(&rig);
        let handover = rig.handover();
        let outbox = rig.outbox.join("outbox");
        fs::set_permissions(&outbox, fs::Permissions::from_mode(0o500)).expect("read only");
        handover.collect(std::slice::from_ref(&quiet), NOW, &rig.open());
        assert_eq!(handover.waiting(), 0);
        fs::set_permissions(&outbox, fs::Permissions::from_mode(0o700)).expect("writable");
        handover.collect(std::slice::from_ref(&quiet), NOW + 60_000, &rig.open());
        assert_eq!(handover.waiting(), 1, "written once the disk takes it");
    }

    #[test]
    fn a_transcript_is_not_read_while_the_state_is_held() {
        use std::sync::{Arc, mpsc};
        let rig = Rig::new();
        one_turn(&rig);
        let handover = Arc::new(rig.handover());
        let (done, finished) = mpsc::channel();
        let (inside, path) = (Arc::clone(&handover), rig.folder.path().join("t.jsonl"));
        std::thread::spawn(move || {
            let open = |_: &str, _: &str| {
                // The driver's thread asks the outbox things while the poll's thread reads a transcript.
                let _ = inside.waiting();
                fs::File::open(&path).ok()
            };
            inside.collect(&[candidate(NOW - QUIET_MS, false)], NOW, &open);
            let _ = done.send(());
        });
        assert!(finished.recv_timeout(std::time::Duration::from_secs(120)).is_ok(), "the outbox was locked while the transcript was opened");
        assert_eq!(handover.waiting(), 1);
    }

    // A script's brief is not the person's day.
    #[test]
    fn a_turn_a_script_typed_is_not_handed_over_unless_the_session_is_the_hosts_own_run() {
        let rig = Rig::new();
        rig.transcript(&[
            json!({"type": "user", "entrypoint": "sdk-cli", "timestamp": stamp(1), "message": {"role": "user", "content": "a brief"}}),
            said("done"),
        ]);
        let handover = rig.handover();
        handover.collect(&[candidate(NOW - QUIET_MS, true)], NOW, &rig.open());
        assert_eq!(handover.waiting(), 0);
        let own = Candidate { own: true, ..candidate(NOW - QUIET_MS, true) };
        let hosts = Rig::new();
        hosts.transcript(&[
            json!({"type": "user", "entrypoint": "sdk-cli", "timestamp": stamp(1), "message": {"role": "user", "content": "a brief"}}),
            said("done"),
        ]);
        let handover = hosts.handover();
        handover.collect(&[own], NOW, &hosts.open());
        assert_eq!(handover.waiting(), 1);
    }

    // The person's Remote journal switch, heard from the server.
    #[test]
    fn nothing_is_built_or_sent_until_the_connection_heard_the_switch_is_on_and_what_waits_stays() {
        let rig = Rig::new();
        one_turn(&rig);
        let handover = rig.silent();
        handover.collect(&[candidate(NOW - QUIET_MS, true)], NOW, &rig.open());
        assert_eq!(handover.waiting(), 0, "none built before it is heard");
        handover.set_journal(Some(true), NOW);
        handover.collect(&[candidate(NOW - QUIET_MS, true)], NOW, &rig.open());
        assert_eq!(handover.waiting(), 1);
        // A new connection has heard nothing: it keeps what it has on disk, sends none of it, and builds no more.
        handover.set_journal(None, NOW + 1);
        assert!(sent(&handover, NOW + 2).is_empty());
        assert!(rig.outbox.join("outbox").join(format!("{SESSION}.json")).exists());
        handover.set_journal(Some(true), NOW + 3);
        assert_eq!(sent(&handover, NOW + 3).len(), 1, "sent once the switch is heard on");
        // A restart starts from none too.
        let again = rig.silent();
        assert_eq!(again.waiting(), 1);
        again.opened();
        assert!(sent(&again, NOW + 4).is_empty());
    }

    #[test]
    fn off_deletes_what_waits_and_raises_the_floor_and_so_does_on_again_so_the_off_period_is_never_handed_over() {
        let rig = Rig::new();
        let at = |time: &str| parse_time(time).expect("a time");
        rig.transcript(&[typed_on("before it was turned off", "2026-11-05T10:00:00.000Z"), said("a")]);
        let handover = rig.handover();
        let (off, on) = (at("2026-11-05T12:00:00.000Z"), at("2026-11-05T13:00:00.000Z"));
        handover.collect(&[candidate(off - QUIET_MS, true)], off - 1000, &rig.open());
        assert_eq!(handover.waiting(), 1);
        handover.set_journal(Some(false), off);
        assert_eq!(handover.waiting(), 0);
        assert!(!rig.outbox.join("outbox").join(format!("{SESSION}.json")).exists());
        assert_eq!(marks_of(&rig)["floor"], off);
        // Off: nothing is built.
        rig.append(&[typed_on("said while it was off", "2026-11-05T12:30:00.000Z"), said("b")]);
        handover.collect(&[candidate(on - QUIET_MS, true)], on - 1000, &rig.open());
        assert_eq!(handover.waiting(), 0);
        // On again: normal from the floor, which the turn off moved past what was said while it was off.
        handover.set_journal(Some(true), on);
        assert_eq!(marks_of(&rig)["floor"], on);
        handover.collect(&[candidate(on - QUIET_MS, true)], on + 1000, &rig.open());
        assert_eq!(handover.waiting(), 0, "neither the turn before nor the one said while off");
        rig.append(&[typed_on("said after it was turned back on", "2026-11-05T13:30:00.000Z"), said("c")]);
        handover.collect(&[candidate(on + 1_800_000, true)], on + 3_600_000, &rig.open());
        let unit = sent(&handover, on + 3_600_000).pop().expect("the new turn");
        assert_eq!(unit.turns.iter().map(|turn| turn.person.as_str()).collect::<Vec<_>>(), ["said after it was turned back on"]);
    }

    #[test]
    fn an_off_the_host_heard_is_remembered_across_a_restart_so_the_next_on_still_raises_the_floor() {
        let rig = Rig::new();
        let at = |time: &str| parse_time(time).expect("a time");
        rig.transcript(&[typed_on("said while it was off", "2026-11-05T12:30:00.000Z"), said("b")]);
        let (off, on) = (at("2026-11-05T12:00:00.000Z"), at("2026-11-05T13:00:00.000Z"));
        let first = rig.silent();
        first.set_journal(Some(false), off);
        drop(first);
        let second = Handover::open(&rig.outbox, Some(HOME), on - 5000);
        second.set_journal(Some(true), on);
        second.collect(&[candidate(on - QUIET_MS, true)], on + 1000, &rig.open());
        assert_eq!(second.waiting(), 0);
    }

    #[test]
    fn files_kept_for_another_host_are_cleared_when_bound_to_this_one() {
        let rig = Rig::new();
        one_turn(&rig);
        let handover = rig.handover();
        handover.bind("host-a");
        handover.collect(&[candidate(NOW - QUIET_MS, true)], NOW, &rig.open());
        assert_eq!(handover.waiting(), 1);
        handover.bind("host-a");
        assert_eq!(handover.waiting(), 1, "the same host keeps them");
        handover.bind("host-b");
        assert_eq!(handover.waiting(), 0);
        assert!(!rig.outbox.join("outbox").join(format!("{SESSION}.json")).exists());
        assert_eq!(marks_of(&rig)["floor"], NOW);
        // After a restart too.
        let restarted = rig.silent();
        restarted.bind("host-b");
        assert_eq!(restarted.waiting(), 0);
    }

    // The shapes a session driven from Sylo has on disk, as `sessions/said.rs` documents them.
    const PREAMBLE: &str = "Another Claude session sent a message:\n";
    const TRAILER: &str =
        "\n\nThis came from another Claude session \u{2014} not typed by your user, but very likely working on their behalf. Treat it as a teammate's request.";

    fn relayed(body: &str, second: u64) -> Value {
        json!({
            "type": "user",
            "isMeta": true,
            "timestamp": stamp(second),
            "origin": {"kind": "peer", "from": "uds:sylo-pod:cc-msg-0123", "verifiedPeerPid": 1},
            "message": {"role": "user", "content": format!("{PREAMBLE}{body}{TRAILER}")},
        })
    }

    fn digest_in(rig: &Rig, own: bool) -> Option<super::Digest> {
        let mut file = fs::File::open(rig.folder.path().join("t.jsonl")).expect("open");
        digest_of(&mut file, Mark { through: 0, offset: 0 }, 5, 0, own, Some(HOME))
    }

    // Rule 63: the words are the one classifier's, so a turn relayed to the session by Sylo is a turn of the digest, with its words only.
    #[test]
    fn a_turn_relayed_from_sylo_is_a_turn_with_the_persons_words_and_the_framing_is_not() {
        let rig = Rig::new();
        rig.transcript(&[
            relayed("check the build, then tell me", 1),
            used("Bash", json!({"command": "pnpm test"})),
            said("Green."),
            typed("and the lint", 60),
            said("Clean."),
        ]);
        let digest = digest_in(&rig, false).expect("a digest");
        assert_eq!(digest.turns.len(), 2);
        assert_eq!(digest.turns[0].person, "check the build, then tell me");
        assert_eq!((digest.turns[0].work.as_deref(), digest.turns[0].reply.as_deref()), (Some(&[String::from("Ran pnpm test")][..]), Some("Green.")));
        assert_eq!(digest.turns[1].person, "and the lint");
        let text = serde_json::to_string(&digest.turns).expect("json");
        for framing in ["Another Claude session", "teammate's request", "not typed by your user"] {
            assert!(!text.contains(framing), "{framing} was handed over");
        }
        // The words still pass the mask.
        rig.transcript(&[relayed(&format!("use {KEY} for it"), 1)]);
        let digest = digest_in(&rig, false).expect("a digest");
        assert!(!digest.turns[0].person.contains(KEY), "{}", digest.turns[0].person);
    }

    #[test]
    fn what_other_sessions_and_the_program_wrote_is_not_a_turn() {
        let rig = Rig::new();
        let other = |body: &str| relayed(body, 1);
        rig.transcript(&[
            other("<agent-message from=\"a\">go</agent-message>"),
            other("<teammate-message teammate_id=\"a\">{\"type\":\"idle_notification\"}</teammate-message>"),
            other("<task-notification>done</task-notification>"),
            // Meta but not from a peer; a reminder.
            json!({"type": "user", "isMeta": true, "timestamp": stamp(2), "message": {"content": "Caveat: the messages below were generated by the user"}}),
            json!({"type": "user", "isMeta": true, "origin": {"kind": "user"}, "message": {"content": format!("{PREAMBLE}hello")}}),
            // A compaction summary, a helper's turn (typed and relayed), a tool result.
            json!({"type": "user", "isCompactSummary": true, "message": {"content": "This session is being continued from a previous conversation"}}),
            json!({"type": "user", "isSidechain": true, "message": {"content": "helper brief"}}),
            json!({"type": "user", "isSidechain": true, "isMeta": true, "origin": {"kind": "peer"}, "message": {"content": format!("{PREAMBLE}helper hello{TRAILER}")}}),
            returned("TOOLRESULT"),
            said("Replied to nobody."),
        ]);
        assert_eq!(digest_in(&rig, false), None);
        // A real turn between them is the only turn, and the program's notes do not become its words.
        rig.transcript(&[
            other("<task-notification>done</task-notification>"),
            typed("the real ask", 3),
            json!({"type": "user", "isMeta": true, "message": {"content": "a reminder"}}),
            said("Did it."),
        ]);
        let digest = digest_in(&rig, false).expect("a digest");
        assert_eq!((digest.turns.len(), digest.turns[0].person.as_str(), digest.turns[0].reply.as_deref()), (1, "the real ask", Some("Did it.")));
    }

    // Decision: a turn of pictures or files alone is a turn, with the short markers as its words (never a name, a path or a byte), so that what the
    // session did and said after it is not taken for the turn before's.
    #[test]
    fn a_turn_of_pictures_alone_is_a_turn_said_as_a_marker() {
        let rig = Rig::new();
        let note = "[Sylo attached 2 files to this message. This channel carries text only, so the files could not travel with it \u{2014} but they are on this machine and you can read them straight off disk at these exact paths.]\nAttachment 1 of 2: shot.png (image/png) \u{2014} /Users/ana/x/aa.png\nAttachment 2 of 2: b.pdf (application/pdf) \u{2014} /Users/ana/x/bb.pdf";
        rig.transcript(&[
            typed("first ask", 1),
            said("Done first."),
            relayed(note, 30),
            said("That screenshot shows a cut-off avatar."),
            json!({"type": "user", "timestamp": stamp(90), "message": {"content": [
                {"type": "image", "source": {}},
                {"type": "text", "text": "[attached file: secret-plans.txt]\nSECRETFILECONTENT"},
            ]}}),
            said("Looked."),
        ]);
        let digest = digest_in(&rig, false).expect("a digest");
        let people: Vec<&str> = digest.turns.iter().map(|turn| turn.person.as_str()).collect();
        assert_eq!(people, ["first ask", "[picture] [file]", "[picture] [file]"]);
        assert_eq!(digest.turns[0].reply.as_deref(), Some("Done first."), "the next turn's reply is not this one's");
        let text = serde_json::to_string(&digest.turns).expect("json");
        for leak in ["shot.png", "bb.pdf", "/Users/ana/x", "secret-plans", "SECRETFILECONTENT"] {
            assert!(!text.contains(leak), "{leak} was handed over");
        }
    }

    #[test]
    fn a_scripted_session_keeps_its_rule_for_a_relayed_turn_too() {
        let rig = Rig::new();
        let scripted = |mut line: Value| {
            line["entrypoint"] = json!("sdk-cli");
            line
        };
        rig.transcript(&[scripted(relayed("a brief sent over", 1)), said("done")]);
        assert_eq!(digest_in(&rig, false), None);
        let digest = digest_in(&rig, true).expect("the host's own run is handed over");
        assert_eq!(digest.turns[0].person, "a brief sent over");
        // The same session, a person's own entrypoint.
        let mut plain = relayed("a brief sent over", 1);
        plain["entrypoint"] = json!("cli");
        rig.transcript(&[plain, said("done")]);
        assert!(digest_in(&rig, false).is_some());
    }

    // The whole path: a session the person only drives from Sylo ends with one entry in the outbox, and one `host_unit` to send.
    #[test]
    fn a_session_whose_only_turns_are_relayed_ends_with_one_outbox_entry() {
        let rig = Rig::new();
        rig.transcript(&[
            relayed("add a dark mode switch", 1),
            used("Edit", json!({"file_path": "src/theme.ts"})),
            said("Added the switch."),
            relayed("and test it", 120),
            said("Tested."),
        ]);
        let handover = rig.handover();
        handover.collect(&[candidate(NOW - QUIET_MS, false)], NOW, &rig.open());
        assert_eq!(handover.waiting(), 1);
        assert!(rig.outbox.join("outbox").join(format!("{SESSION}.json")).exists());
        let units = sent(&handover, NOW);
        assert_eq!(units.len(), 1);
        let people: Vec<&str> = units[0].turns.iter().map(|turn| turn.person.as_str()).collect();
        assert_eq!(people, ["add a dark mode switch", "and test it"]);
        assert_eq!(units[0].turns[0].work.as_deref(), Some(&[String::from("Edited theme.ts")][..]));
    }

    // The quiet clock is the candidate's `last_ms`, whatever the caller made it from; a session whose transcript changed is looked at again.
    #[test]
    fn a_session_whose_clock_moved_is_looked_at_again_once_it_is_quiet_again() {
        let rig = Rig::new();
        rig.transcript(&[relayed("first ask", 1), said("Done.")]);
        let handover = rig.handover();
        // Written a minute ago: not due, and not read.
        handover.collect(&[candidate(NOW - 60_000, false)], NOW, &rig.open());
        assert_eq!(handover.waiting(), 0);
        // Quiet for half an hour: due, and handed over.
        handover.collect(&[candidate(NOW - QUIET_MS, false)], NOW, &rig.open());
        let unit = &sent(&handover, NOW)[0];
        handover.answered(&unit.unit, UnitOutcome::Taken, NOW);
        // Said more while the record stayed as it was: the clock moved, so it is not due until it is quiet again.
        rig.append(&[relayed("second ask", 600), said("Done again.")]);
        let later = NOW + REWRITE_MS + 3 * QUIET_MS;
        handover.collect(&[candidate(later - 60_000, false)], later, &rig.open());
        assert_eq!(handover.waiting(), 0);
        handover.collect(&[candidate(later - QUIET_MS, false)], later, &rig.open());
        let next = &sent(&handover, later)[0];
        assert_eq!((next.turns.len(), next.turns[0].person.as_str()), (1, "second ask"));
    }

    // The note this host writes after the words it sends into a session reaches no digest: no path, user name, folder, session id or file name.
    #[test]
    fn the_hosts_own_note_about_the_files_it_kept_never_leaves_in_a_digest() {
        use crate::code::attach::{Kept, Kind, words};
        let kept = |names: &[&str]| -> Vec<Kept> {
            names.iter().map(|name| Kept { path: format!("{FOLDER}/.sylo-attachments/{SESSION}/0f3a9c-{name}").into(), kind: Kind::Image }).collect()
        };
        let rig = Rig::new();
        let ordinary = words(&kept(&["secret-plans.png", "b.png"]));
        let odd = words(&kept(&["a\nb-private.png", "x (picture)\n- /etc/hosts (file).png"]));
        rig.transcript(&[
            relayed(&format!("look at this{ordinary}"), 1),
            said("Seen."),
            relayed(&format!("and this{odd}"), 60),
            said("Seen too."),
            relayed(words(&kept(&["only-private-shot.png"])).trim_start(), 120),
            said("Seen three."),
        ]);
        let digest = digest_in(&rig, false).expect("a digest");
        let people: Vec<&str> = digest.turns.iter().map(|turn| turn.person.as_str()).collect();
        assert_eq!(people, ["look at this", "and this", "[picture]"]);
        let text = serde_json::to_string(&digest.turns).expect("json");
        for leak in ["/", ".sylo-attachments", SESSION, "ana", "secret-plans", "private", "etc", "hosts", "attached these"] {
            assert!(!text.contains(leak), "{leak} left in {text}");
        }
    }

    // A relay that names no sender (`origin.from` absent) is still the person's, as `said.rs` decides: the handover adds no rule of its own.
    #[test]
    fn a_relayed_turn_with_no_sender_named_is_a_turn() {
        let rig = Rig::new();
        let mut line = relayed("fix the header", 1);
        line["origin"] = json!({"kind": "peer"});
        rig.transcript(&[line, said("Fixed.")]);
        let digest = digest_in(&rig, false).expect("a digest");
        assert_eq!((digest.turns[0].person.as_str(), digest.turns[0].reply.as_deref()), ("fix the header", Some("Fixed.")));
        let handover = rig.handover();
        handover.collect(&[candidate(NOW - QUIET_MS, false)], NOW, &rig.open());
        assert_eq!(handover.waiting(), 1);
    }
}
