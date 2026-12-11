//! Telling the person's Sylo where each run and each watched session is (the `state` of the `host_code` frame): a poll of the host's own runs
//! and of the sessions the person started, which says nothing until a state or the last output line changed.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::sync::{Arc, Mutex, Weak};
use std::thread;
use std::time::Duration;

use super::handover::{Candidate, Handover, Opener, QUIET_MS, run_session};
use super::permission::Gate;
use super::sessions::follow::{self, Follows};
use super::sessions::{Exclude, SessionInfo};
use super::steer::Turn;
use super::{CodeEvent, RunState, Sink, now_ms};
use crate::harness::{Harness, State};

/// How much of the end of a spool is looked at for the run's last words.
const LAST_WORDS_TAIL: u64 = 256 * 1024;

/// What the wire carries of a program's last words: masked, with no control character but tab and line feed, and no more than 8000 UTF-16
/// units, cut where a character ends. `None` when nothing is left.
pub fn last_words_of(said: &str) -> Option<String> {
    let masked = crate::redact::mask(said);
    let plain: String = masked.chars().map(|c| if c.is_control() && c != '\t' && c != '\n' { ' ' } else { c }).collect();
    let (mut units, mut kept) = (0, String::new());
    for c in plain.trim().chars() {
        units += c.len_utf16();
        if units > crate::wire::MAX_CODE_RESULT_TEXT {
            break;
        }
        kept.push(c);
    }
    (!kept.trim().is_empty()).then_some(kept)
}

/// How often the poll looks, in milliseconds.
const EVERY_MS: u64 = 1_000;

/// How often the thread wakes: the poll above runs every [`EVERY`], and the followed transcripts are looked at on each wake (rule 65).
const TICK: Duration = Duration::from_millis(follow::EVERY_MS);

/// How often a watched session is told of when it changes (rule 65), except that a session that needs the computer is told at once.
const SESSION_EVERY_MS: u64 = 60_000;

/// Looks at the sessions that may be seen, leaving out the ones named, as of a time.
pub type Look = Box<dyn Fn(&Exclude, u64) -> Vec<SessionInfo> + Send + Sync>;

/// The sessions the poll watches: what the person's settings let it see right now, asked for at each look (none while the host is paused or
/// unlinked), as the sessions of the program that the host's own runs aren't.
pub struct Sessions {
    pub look: Look,
    /// The sessions the host follows (`code_session_follow`): looked at every 100 milliseconds, and told of the moment their state changes.
    pub follows: Arc<Follows>,
    /// Whether the host watches now: linked, not paused, Remote on. A follow does not outlive it.
    pub on: Box<dyn Fn() -> bool + Send + Sync>,
}

/// What the poll remembers, to say only what changed.
#[derive(Default)]
pub struct Poll {
    runs: HashMap<String, (RunState, u64, Option<i64>)>,
    // What each session was last told as, and when.
    sessions: HashMap<String, (RunState, u64)>,
    // The output lines counted so far in each run's spool: how many whole lines, and up to which byte.
    counted: HashMap<String, (u64, u64)>,
    // The session each run of the host's own is, once its first line said so, and the sessions that may be handed over as of the last look.
    run_sessions: HashMap<String, String>,
    candidates: Vec<Candidate>,
}

impl Poll {
    /// One look: the events for whatever changed since the last.
    pub fn look(&mut self, harness: &Harness, gate: Option<&Gate>, sessions: Option<&Sessions>, now: u64) -> Vec<CodeEvent> {
        let mut events = Vec::new();
        self.candidates.clear();
        let runs = harness.runs();
        harness.feed_readiness(&runs, now);
        for run in &runs {
            let state = if !run.state.running() {
                RunState::Ended
            } else if gate.is_some_and(|gate| gate.asking(&run.id) > 0) {
                RunState::Asking
            } else if harness.turn(&run.id) == Some(Turn::Idle) {
                RunState::Waiting
            } else {
                RunState::Running
            };
            let cursor = self.lines(harness, &run.id);
            if let Some(candidate) = self.candidate_of_run(harness, run, state == RunState::Ended) {
                self.candidates.push(candidate);
            }
            // How it ended, when the program said: a run that was stopped or lost says none.
            let exit = match run.state {
                State::Finished(code) => Some(i64::from(code)),
                _ => None,
            };
            let before = self.runs.insert(run.id.clone(), (state, cursor, exit));
            if before != Some((state, cursor, exit)) {
                events.push(CodeEvent::State { run: Some(run.id.clone()), session: None, state, cursor, exit });
            }
            // A run's outcome follows its `ended`, once: the last line it has, how it ended and its last words, so a server that missed the rest
            // still has them (rule 74). One met already ended (the app opened after it) is told, since the server may not have it.
            if state == RunState::Ended && before.is_none_or(|(was, ..)| was != RunState::Ended) {
                events.push(CodeEvent::Result { run: run.id.clone(), exit, cursor, text: self.last_words(harness, &run.id) });
            }
        }
        // A run the host forgot says nothing more.
        self.runs.retain(|id, _| runs.iter().any(|run| &run.id == id));
        self.counted.retain(|id, _| runs.iter().any(|run| &run.id == id));
        self.run_sessions.retain(|id, _| runs.iter().any(|run| &run.id == id));
        if let Some(sessions) = sessions {
            let listed = (sessions.look)(&Exclude::of(harness), now);
            for info in &listed {
                self.candidates.push(Candidate {
                    session: info.session.clone(),
                    folder: info.folder.clone(),
                    last_ms: info.last_ms,
                    ended: info.state == RunState::Ended,
                    own: false,
                });
                // A session met for the first time is the baseline, not a change; only one that needs the computer is told at once. After that a
                // change is told at most once a minute for each session, and one held back is told the next look past the minute.
                let told = self.sessions.get(&info.session).copied();
                // A session that is followed is told of at once, whatever it changed to (rule 65, change `host-follow`).
                let due = match told {
                    None => info.state == RunState::NeedsComputer,
                    Some((state, _)) if state == info.state => false,
                    Some((_, at)) => {
                        info.state == RunState::NeedsComputer || now.saturating_sub(at) >= SESSION_EVERY_MS || sessions.follows.holds(&info.session, now)
                    }
                };
                if due || told.is_none() {
                    self.sessions.insert(info.session.clone(), (info.state, now));
                }
                if due {
                    events.push(CodeEvent::State { run: None, session: Some(info.session.clone()), state: info.state, cursor: 0, exit: None });
                }
            }
            self.sessions.retain(|id, _| listed.iter().any(|info| &info.session == id));
        }
        events
    }

    /// The sessions that may be handed over to the person's Sylo as of the last look (rule 118): the ones the person started in the folders Sylo
    /// is on for, and the host's own runs of Claude Code.
    pub fn candidates(&self) -> &[Candidate] {
        &self.candidates
    }

    // A run of the host's own as a session to hand over: its session is what its first line says, and it was last active when its output last
    // changed. None for a run that has not said (a Codex run says none).
    fn candidate_of_run(&mut self, harness: &Harness, run: &crate::harness::RunView, ended: bool) -> Option<Candidate> {
        if !self.run_sessions.contains_key(&run.id) {
            let session = run_session(harness, &run.id)?;
            self.run_sessions.insert(run.id.clone(), session);
        }
        let last_ms = harness
            .run_dir(&run.id)
            .and_then(|dir| std::fs::metadata(dir.join("events.ndjson")).and_then(|metadata| metadata.modified()).ok())
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(run.started_ms, |since| u64::try_from(since.as_millis()).unwrap_or(0));
        Some(Candidate { session: self.run_sessions.get(&run.id)?.clone(), folder: run.folder.clone(), last_ms, ended, own: true })
    }

    // The program's last words: the `result` of the last `result` line of the run's spool, masked as every result is (rule 13) and cut at the
    // most the wire carries (rule 883 of the client protocol). Content from a program, whatever it says.
    fn last_words(&self, harness: &Harness, id: &str) -> Option<String> {
        let mut file = File::open(harness.run_dir(id)?.join("events.ndjson")).ok()?;
        let length = file.metadata().ok()?.len();
        file.seek(SeekFrom::Start(length.saturating_sub(LAST_WORDS_TAIL))).ok()?;
        let mut tail = Vec::new();
        file.take(LAST_WORDS_TAIL).read_to_end(&mut tail).ok()?;
        let tail = String::from_utf8_lossy(&tail);
        let said = tail
            .lines()
            .rev()
            .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
            .find(|line| line.get("type").and_then(serde_json::Value::as_str) == Some("result"))?
            .get("result")?
            .as_str()?
            .to_owned();
        last_words_of(&said)
    }

    // The number of whole lines in a run's spool, counted on from where the last look stopped.
    fn lines(&mut self, harness: &Harness, id: &str) -> u64 {
        let Some(mut file) = harness.run_dir(id).and_then(|dir| File::open(dir.join("events.ndjson")).ok()) else { return 0 };
        let length = file.metadata().map_or(0, |metadata| metadata.len());
        let (mut lines, mut offset) = self.counted.get(id).copied().filter(|(_, offset)| *offset <= length).unwrap_or((0, 0));
        if file.seek(SeekFrom::Start(offset)).is_err() {
            return lines;
        }
        let mut chunk = vec![0; 256 * 1024];
        while offset < length {
            let Ok(read) = file.read(&mut chunk) else { break };
            if read == 0 {
                break;
            }
            // Only up to the last line break counts: the line after it is still being written.
            if let Some(last) = chunk[..read].iter().rposition(|byte| *byte == b'\n') {
                lines += chunk[..=last].iter().filter(|byte| **byte == b'\n').count() as u64;
                offset += last as u64 + 1;
                if file.seek(SeekFrom::Start(offset)).is_err() {
                    break;
                }
            } else if read == chunk.len() {
                // A line longer than a read: passed over, so that it can't hold back the lines behind it; its end is counted when it comes.
                offset += read as u64;
                if file.seek(SeekFrom::Start(offset)).is_err() {
                    break;
                }
            } else {
                break;
            }
        }
        self.counted.insert(id.to_owned(), (lines, offset));
        lines
    }
}

/// The followed sessions whose transcripts grew as of `now`: one `Grew` each, and nothing when the host does not watch (it is paused or unlinked, or
/// Remote is off), when a follow is held no more, or when nothing grew. Only `lstat`s the paths the follows name.
pub fn followed(sessions: Option<&Sessions>, now: u64) -> Vec<CodeEvent> {
    let Some(sessions) = sessions.filter(|sessions| !sessions.follows.is_empty()) else { return Vec::new() };
    if !(sessions.on)() {
        sessions.follows.clear();
        return Vec::new();
    }
    sessions.follows.tick(now).into_iter().map(|session| CodeEvent::Grew { session }).collect()
}

/// The candidates with the quiet clock a handover goes by (rule 118): a session is quiet when its **transcript** was last written that long ago.
/// The registry's `last_ms` is not that clock: the program's desktop app does not keep its record current, so a session it still calls `busy` since
/// yesterday can be written every minute. A session that is not over and whose record says it has been quiet is looked at (only its transcript's
/// modification time is read, through the opener, so with the checks of any read; the open is noted in `Files::opened`, and is made only while the person's
/// switch is heard on); its clock is the newer of the two. Every other candidate is left as it is (a
/// session that ended is due anyway, and one the record calls recent is not due yet). Only the candidates passed in are changed: the sessions the
/// phone lists keep the record's own `last_ms`.
fn written_since(mut candidates: Vec<Candidate>, now: u64, open: &dyn Fn(&str, &str) -> Option<File>) -> Vec<Candidate> {
    for candidate in &mut candidates {
        if candidate.own || candidate.ended || now.saturating_sub(candidate.last_ms) < QUIET_MS {
            continue;
        }
        let written = open(&candidate.session, &candidate.folder)
            .and_then(|file| file.metadata().ok())
            .and_then(|metadata| metadata.modified().ok())
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(0));
        candidate.last_ms = candidate.last_ms.max(written);
    }
    candidates
}

/// Whether the once-a-second poll is due at `now`, and when it is, sets the time of the next. A clock that was set back (a wall clock steps) leaves
/// `next` further off than one period: the poll runs at once and starts over from there, so a step never silences the poll for the length of the step.
fn poll_due(now: u64, next: &mut u64) -> bool {
    if now >= *next || *next > now.saturating_add(EVERY_MS) {
        *next = now.saturating_add(EVERY_MS);
        return true;
    }
    false
}

/// Starts the poll for as long as the harness is kept: each change goes to `sink`.
pub fn spawn(harness: &Arc<Harness>, gate: Option<Gate>, sessions: Option<Sessions>, sink: Arc<dyn Sink>, handing: Option<(Arc<Handover>, Opener)>) {
    let weak: Weak<Harness> = Arc::downgrade(harness);
    let poll = Mutex::new(Poll::default());
    thread::spawn(move || {
        let mut next_look = 0;
        loop {
            let Some(harness) = weak.upgrade() else { return };
            let now = now_ms();
            // The poll of runs and sessions runs once a second; the followed transcripts are looked at on every wake.
            let mut events = Vec::new();
            if poll_due(now, &mut next_look) {
                let (told, candidates) =
                    poll.lock().map(|mut poll| (poll.look(&harness, gate.as_ref(), sessions.as_ref(), now), poll.candidates().to_vec())).unwrap_or_default();
                events = told;
                // Sessions that ended or went quiet are written to the outbox, for the connection to send (rule 118).
                if let Some((handover, open)) = handing.as_ref() {
                    let at = now_ms();
                    // No transcript is opened, even for its time, while `collect` would build nothing (the switch is not heard on).
                    let candidates = if handover.listening() { written_since(candidates, at, &**open) } else { candidates };
                    handover.collect(&candidates, at, &**open);
                }
                if let Some(gate) = gate.as_ref() {
                    super::steer::supervise_adopted(&harness, gate, now_ms());
                }
            }
            drop(harness);
            events.extend(followed(sessions.as_ref(), now_ms()));
            for event in events {
                sink.event(event);
            }
            thread::sleep(TICK);
        }
    });
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::{Poll, Sessions, Sink, followed, poll_due, spawn};
    use crate::code::rig::{Rig, until};
    use crate::code::sessions::SessionInfo;
    use crate::code::sessions::follow::{Follows, Stat};
    use crate::code::steer::Turn;
    use crate::code::{CodeEvent, RunState, now_ms};

    fn states(events: &[CodeEvent]) -> Vec<(RunState, u64)> {
        events
            .iter()
            .filter_map(|event| match event {
                CodeEvent::State { state, cursor, .. } => Some((*state, *cursor)),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_run_is_reported_when_its_state_or_its_output_changes_and_not_otherwise() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the first turn ends", || {
            rig.harness.turn(&id) == Some(Turn::Idle) && rig.harness.events(&id, 0, 100).is_ok_and(|events| events.lines.len() >= 3)
        });
        let mut poll = Poll::default();
        let first = poll.look(&rig.harness, None, None, now_ms());
        let seen = states(&first);
        assert_eq!(seen.len(), 1, "{first:?}");
        assert_eq!(seen[0].0, RunState::Waiting);
        assert!(seen[0].1 >= 3, "the lines the spool holds are counted");
        // Nothing changed: nothing said.
        assert!(poll.look(&rig.harness, None, None, now_ms()).is_empty());
        // A new message makes a turn, and the end of it makes the run wait again with more lines.
        assert_eq!(rig.harness.send(&id, "work please", &rig.work.canonical()), Ok(()));
        let mut said = Vec::new();
        until("running is seen", || {
            said.extend(states(&poll.look(&rig.harness, None, None, now_ms())));
            said.iter().any(|(state, _)| *state == RunState::Running)
        });
        until("waiting is seen again", || {
            said.extend(states(&poll.look(&rig.harness, None, None, now_ms())));
            said.last().is_some_and(|(state, cursor)| *state == RunState::Waiting && *cursor > seen[0].1)
        });
        // The run ends: ended is said once, and then the run is quiet.
        assert_eq!(rig.harness.stop(&id), Ok(true));
        until("ended is seen", || states(&poll.look(&rig.harness, None, None, now_ms())).iter().any(|(state, _)| *state == RunState::Ended));
        assert!(poll.look(&rig.harness, None, None, now_ms()).is_empty());
    }

    #[test]
    fn a_line_still_being_written_is_not_counted() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the first turn ends", || rig.harness.turn(&id) == Some(Turn::Idle));
        let spool = rig.harness.run_dir(&id).expect("a folder").join("events.ndjson");
        let mut poll = Poll::default();
        let before = states(&poll.look(&rig.harness, None, None, now_ms()))[0].1;
        let mut text = std::fs::read(&spool).expect("spool");
        text.extend_from_slice(b"{\"type\":\"assistant\"");
        std::fs::write(&spool, &text).expect("a partial line");
        assert!(poll.look(&rig.harness, None, None, now_ms()).is_empty(), "half a line moves nothing");
        text.extend_from_slice(b"}\n");
        std::fs::write(&spool, &text).expect("the line is whole");
        assert_eq!(states(&poll.look(&rig.harness, None, None, now_ms()))[0].1, before + 1);
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    #[test]
    fn a_line_longer_than_a_read_does_not_hold_back_the_lines_behind_it() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the first turn ends", || rig.harness.turn(&id) == Some(Turn::Idle));
        let spool = rig.harness.run_dir(&id).expect("a folder").join("events.ndjson");
        let mut poll = Poll::default();
        let before = states(&poll.look(&rig.harness, None, None, now_ms()))[0].1;
        let mut text = std::fs::read(&spool).expect("spool");
        text.extend_from_slice(&vec![b'x'; 600 * 1024]);
        text.extend_from_slice(b"\n{\"type\":\"assistant\"}\n");
        std::fs::write(&spool, &text).expect("a long line and a short one");
        assert_eq!(states(&poll.look(&rig.harness, None, None, now_ms()))[0].1, before + 2);
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    fn info(session: &str, state: RunState) -> SessionInfo {
        SessionInfo {
            session: session.to_owned(),
            pid: 4242,
            folder: String::from("/tmp/work"),
            name: String::new(),
            state,
            steerable: true,
            started_ms: 0,
            last_ms: 0,
        }
    }

    fn told(events: &[CodeEvent]) -> Vec<(String, RunState)> {
        events
            .iter()
            .filter_map(|event| match event {
                CodeEvent::State { session: Some(session), state, run: None, .. } => Some((session.clone(), *state)),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_watched_session_is_met_silently_told_at_once_when_it_needs_the_computer_and_otherwise_once_a_minute() {
        let rig = Rig::new();
        let listed: Arc<Mutex<Vec<SessionInfo>>> = Arc::default();
        let seen = Arc::clone(&listed);
        let sessions = Sessions { look: Box::new(move |_, _| seen.lock().expect("lock").clone()), follows: Arc::default(), on: Box::new(|| true) };
        let set = |infos: Vec<SessionInfo>| *listed.lock().expect("lock") = infos;
        let mut poll = Poll::default();
        let look = |poll: &mut Poll, now: u64| told(&poll.look(&rig.harness, None, Some(&sessions), now));
        // A session met for the first time is the baseline: nothing is said, whatever it is doing.
        set(vec![info("a", RunState::Running), info("b", RunState::Waiting)]);
        assert!(look(&mut poll, 1_000).is_empty());
        // A change inside the minute is held back, except that the computer being needed is told at once.
        set(vec![info("a", RunState::Waiting), info("b", RunState::NeedsComputer)]);
        assert_eq!(look(&mut poll, 5_000), [(String::from("b"), RunState::NeedsComputer)]);
        assert!(look(&mut poll, 6_000).is_empty(), "said once");
        // The held change is told at the first look past the minute from when the session was last told of.
        assert!(look(&mut poll, 60_000).is_empty());
        assert_eq!(look(&mut poll, 61_000), [(String::from("a"), RunState::Waiting)]);
        assert!(look(&mut poll, 62_000).is_empty());
        // A session that is met first while it needs the computer is told at once.
        set(vec![info("a", RunState::Waiting), info("c", RunState::NeedsComputer)]);
        assert_eq!(look(&mut poll, 63_000), [(String::from("c"), RunState::NeedsComputer)]);
        set(vec![info("c", RunState::NeedsComputer), info("a", RunState::Running)]);
        assert!(look(&mut poll, 64_000).is_empty(), "a change within the minute of the last told");
        assert_eq!(look(&mut poll, 121_500), [(String::from("a"), RunState::Running)]);
        // No sessions to watch (the setting is off or the host is paused): nothing is looked at, so nothing is said.
        assert!(poll.look(&rig.harness, None, None, 65_000).is_empty());
    }

    #[test]
    fn a_run_that_ends_on_its_own_says_how_and_one_that_is_stopped_says_none() {
        let rig = Rig::new();
        rig.start("quit", None).expect("a run starts");
        let mut poll = Poll::default();
        let mut ended = Vec::new();
        until("the run ends on its own", || {
            for event in poll.look(&rig.harness, None, None, now_ms()) {
                if let CodeEvent::State { state: RunState::Ended, exit, .. } = event {
                    ended.push(exit);
                }
            }
            !ended.is_empty()
        });
        assert_eq!(ended, [Some(0)]);
        let stopped = rig.start("hello", None).expect("another run");
        until("it waits", || rig.harness.turn(&stopped) == Some(Turn::Idle));
        let mut poll = Poll::default();
        poll.look(&rig.harness, None, None, now_ms());
        assert_eq!(rig.harness.stop(&stopped), Ok(true));
        let mut exits = Vec::new();
        until("the stop is seen", || {
            for event in poll.look(&rig.harness, None, None, now_ms()) {
                if let CodeEvent::State { state: RunState::Ended, run: Some(run), exit, .. } = event
                    && run == stopped
                {
                    exits.push(exit);
                }
            }
            !exits.is_empty()
        });
        assert_eq!(exits, [None]);
    }

    // Rule 65, change `host-follow`: a state change of a followed session is told at once, not on the minute; one nobody follows still waits.
    #[test]
    fn a_followed_session_is_told_of_a_change_of_state_at_once() {
        let rig = Rig::new();
        let listed: Arc<Mutex<Vec<SessionInfo>>> = Arc::default();
        let seen = Arc::clone(&listed);
        let follows = Arc::new(Follows::default());
        let sessions = Sessions { look: Box::new(move |_, _| seen.lock().expect("lock").clone()), follows: Arc::clone(&follows), on: Box::new(|| true) };
        let set = |infos: Vec<SessionInfo>| *listed.lock().expect("lock") = infos;
        let mut poll = Poll::default();
        let look = |poll: &mut Poll, now: u64| told(&poll.look(&rig.harness, None, Some(&sessions), now));
        set(vec![info("a", RunState::Running), info("b", RunState::Running)]);
        assert!(look(&mut poll, 1_000).is_empty());
        let dir = crate::testing::TempDir::new("watch-follow-state");
        let path = dir.path().join("a.jsonl");
        std::fs::write(&path, "x\n").expect("a file");
        follows.hold("a", path, Stat::of(&std::fs::metadata(dir.path().join("a.jsonl")).expect("a file")), 2_000);
        // Both changed, inside the minute: the followed one is told, the other is held.
        set(vec![info("a", RunState::Waiting), info("b", RunState::Waiting)]);
        assert_eq!(look(&mut poll, 3_000), [(String::from("a"), RunState::Waiting)]);
        assert!(look(&mut poll, 4_000).is_empty(), "said once");
        // And again, at once, the next change.
        set(vec![info("a", RunState::Running), info("b", RunState::Waiting)]);
        assert_eq!(look(&mut poll, 5_000), [(String::from("a"), RunState::Running)]);
        // The lease over, it is held to the minute as any other session is.
        let past = 2_000 + super::follow::LEASE_MS;
        assert!(!follows.holds("a", past));
        set(vec![info("a", RunState::Waiting), info("b", RunState::Waiting)]);
        assert_eq!(
            look(&mut poll, past + 10_000),
            [(String::from("a"), RunState::Waiting), (String::from("b"), RunState::Waiting)],
            "more than a minute since each was told of: the held change of b too"
        );
        set(vec![info("a", RunState::Running), info("b", RunState::Waiting)]);
        assert!(look(&mut poll, past + 11_000).is_empty(), "a change within the minute of the last told is held");
        assert_eq!(look(&mut poll, past + 70_000), [(String::from("a"), RunState::Running)]);
    }

    // The followed transcripts are looked at only while the host watches: paused, unlinked or with Remote off, a follow ends and nothing is said.
    #[test]
    fn nothing_is_told_of_a_follow_while_the_host_does_not_watch() {
        let dir = crate::testing::TempDir::new("watch-follow-off");
        let path = dir.path().join("a.jsonl");
        std::fs::write(&path, "x\n").expect("a file");
        let follows = Arc::new(Follows::default());
        follows.hold("a", path.clone(), Stat::of(&std::fs::metadata(&path).expect("a file")), now_ms());
        let watching = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let on = Arc::clone(&watching);
        let sessions =
            Sessions { look: Box::new(|_, _| Vec::new()), follows: Arc::clone(&follows), on: Box::new(move || on.load(std::sync::atomic::Ordering::SeqCst)) };
        assert!(followed(Some(&sessions), now_ms()).is_empty());
        std::fs::write(&path, "x\ny\n").expect("an append");
        assert_eq!(followed(Some(&sessions), now_ms() + 200), [CodeEvent::Grew { session: String::from("a") }]);
        std::fs::write(&path, "x\ny\nz\n").expect("another");
        watching.store(false, std::sync::atomic::Ordering::SeqCst);
        assert!(followed(Some(&sessions), now_ms() + 400).is_empty());
        assert!(follows.is_empty(), "the follow ended");
        assert!(followed(None, now_ms()).is_empty());
    }

    // The once-a-second poll keeps its pace, and a wall clock that is set back does not silence it for the length of the step (rule 65).
    #[test]
    fn the_poll_runs_once_a_second_and_a_clock_set_back_does_not_stop_it() {
        let mut next = 0;
        assert!(poll_due(10_000_000, &mut next));
        assert!(!poll_due(10_000_100, &mut next) && !poll_due(10_000_999, &mut next));
        assert!(poll_due(10_001_000, &mut next));
        // The clock goes back an hour: the poll still runs, then goes on at its pace from the new time.
        let back = 10_001_000 - 3_600_000;
        assert!(poll_due(back, &mut next), "a step back of an hour polls at once");
        assert!(!poll_due(back + 500, &mut next) && poll_due(back + 1_000, &mut next));
    }

    struct Told(Mutex<Vec<CodeEvent>>);

    impl Sink for Told {
        fn event(&self, event: CodeEvent) {
            self.0.lock().expect("lock").push(event);
        }
    }

    // The thread itself: an append to a followed transcript is a `Grew` within 300 milliseconds, one for it and none for another file, and the
    // once-a-second poll still runs beside the 100 millisecond look.
    #[test]
    fn the_thread_tells_of_an_append_to_a_followed_transcript_within_300_milliseconds_and_of_nothing_else() {
        let dir = crate::testing::TempDir::new("watch-follow-thread");
        let (followed_file, other) = (dir.path().join("a.jsonl"), dir.path().join("b.jsonl"));
        std::fs::write(&followed_file, "x\n").expect("a file");
        std::fs::write(&other, "x\n").expect("a file");
        let harness = Arc::new(crate::harness::Harness::open(dir.path().join("code")));
        let follows = Arc::new(Follows::default());
        follows.hold("a", followed_file.clone(), Stat::of(&std::fs::metadata(&followed_file).expect("a file")), now_ms());
        let looks = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let counted = Arc::clone(&looks);
        let sessions = Sessions {
            look: Box::new(move |_, _| {
                counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Vec::new()
            }),
            follows: Arc::clone(&follows),
            on: Box::new(|| true),
        };
        let sink = Arc::new(Told(Mutex::default()));
        spawn(&harness, None, Some(sessions), Arc::clone(&sink) as Arc<dyn Sink>, None);
        std::thread::sleep(std::time::Duration::from_millis(350));
        assert!(sink.0.lock().expect("lock").is_empty(), "nothing grew: nothing said");
        let grew = || sink.0.lock().expect("lock").iter().filter(|event| matches!(event, CodeEvent::Grew { .. })).count();
        let appended = std::time::Instant::now();
        let append = |path: &std::path::Path| {
            use std::io::Write;
            std::fs::OpenOptions::new().append(true).open(path).and_then(|mut file| file.write_all(b"more\n")).expect("an append");
        };
        append(&other);
        append(&followed_file);
        while grew() == 0 && appended.elapsed() < std::time::Duration::from_secs(2) {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert!(appended.elapsed() < std::time::Duration::from_millis(300), "told in {:?}", appended.elapsed());
        std::thread::sleep(std::time::Duration::from_millis(400));
        assert_eq!(*sink.0.lock().expect("lock"), [CodeEvent::Grew { session: String::from("a") }], "one grew, for the followed file");
        assert!(looks.load(std::sync::atomic::Ordering::SeqCst) <= 2, "the poll of sessions is once a second, not every look");
        drop(harness);
    }

    // Rule 118: a session is quiet when its transcript is, not when its record says so (the record of a session the program's desktop app keeps is
    // not kept current), and what it says later is looked at again.
    #[test]
    fn a_handover_goes_by_the_transcripts_clock_when_the_record_is_stale() {
        use std::fs::{File, OpenOptions};
        use std::time::{Duration, SystemTime};

        use super::{QUIET_MS, written_since};
        use crate::code::handover::REWRITE_MS;
        use crate::code::handover::{Candidate, Handover};
        use crate::testing::TempDir;

        const SESSION: &str = "00000000-0000-4000-8000-000000000002";
        let dir = TempDir::new("quiet-clock");
        let path = dir.path().join("t.jsonl");
        let turn = |text: &str| {
            format!(
                "{{\"type\":\"user\",\"isMeta\":true,\"timestamp\":\"{}\",\"origin\":{{\"kind\":\"peer\"}},\"message\":{{\"content\":\"Another Claude session sent a message:\\n{text}\\n\\nThis came from another Claude session\"}}}}\n",
                "2999-01-01T00:00:00.000Z"
            )
        };
        std::fs::write(&path, turn("first ask")).expect("a transcript");
        let written = |ago_ms: u64, now: u64| {
            let time = SystemTime::UNIX_EPOCH + Duration::from_millis(now - ago_ms);
            OpenOptions::new().write(true).open(&path).and_then(|file| file.set_modified(time)).expect("set");
        };
        let open = |_: &str, _: &str| File::open(&path).ok();
        let now = now_ms();
        let stale = |ended: bool, own: bool| Candidate {
            session: SESSION.to_owned(),
            folder: String::from("/Users/ana/app"),
            last_ms: now - 5 * 60 * 60_000,
            ended,
            own,
        };
        // The record says quiet for five hours; the transcript was written a minute ago: not quiet.
        written(60_000, now);
        let live = written_since(vec![stale(false, false)], now, &open);
        assert!(now - live[0].last_ms < QUIET_MS, "a session written a minute ago is not quiet");
        // An ended session and the host's own run keep the clock they have; so does a session the record calls recent.
        assert_eq!(
            written_since(vec![stale(true, false), stale(false, true)], now, &open).iter().map(|c| c.last_ms).collect::<Vec<_>>(),
            [now - 5 * 60 * 60_000; 2]
        );
        let recent = Candidate { last_ms: now - 1000, ..stale(false, false) };
        assert_eq!(written_since(vec![recent.clone()], now, &open), [recent]);
        // The transcript is not there: the record's clock stands.
        let missing = |_: &str, _: &str| None;
        assert_eq!(written_since(vec![stale(false, false)], now, &missing)[0].last_ms, now - 5 * 60 * 60_000);

        // Through the whole of `collect`: not handed over while it is written; handed over once the transcript has been quiet for half an hour; and
        // what it says after that is handed over again once it is quiet again.
        let handover = Handover::open(&dir.path().join("handover"), Some("/Users/ana"), now);
        handover.set_journal(Some(true), now);
        handover.collect(&live, now, &open);
        assert_eq!(handover.waiting(), 0);
        let later = now + QUIET_MS + 60_000;
        written(QUIET_MS + 1000, later);
        handover.collect(&written_since(vec![stale(false, false)], later, &open), later, &open);
        assert_eq!(handover.waiting(), 1);
        let unit = handover.due(later).remove(0);
        assert_eq!(unit.turns[0].person, "first ask");
        handover.answered(&unit.unit, crate::wire::UnitOutcome::Taken, later);
        OpenOptions::new().append(true).open(&path).and_then(|mut file| std::io::Write::write_all(&mut file, turn("second ask").as_bytes())).expect("append");
        let after = later + 10 * 60_000;
        written(60_000, after);
        handover.collect(&written_since(vec![stale(false, false)], after, &open), after, &open);
        assert_eq!(handover.waiting(), 0, "written a minute ago");
        let quiet = after + REWRITE_MS;
        handover.collect(&written_since(vec![stale(false, false)], quiet, &open), quiet, &open);
        assert_eq!(handover.waiting(), 1);
        assert_eq!(handover.due(quiet).remove(0).turns[0].person, "second ask");
    }
}
