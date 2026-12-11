//! The person's typed words to a session this host runs itself (remote-like-cli, `deliver`): one user line on the run's input pipe, written once for the key it is asked
//! under. The pipe belongs to the run's folder, not to a host object: a rebuilt host finds the run by the session its `meta.json` names and writes the same pipe, so
//! nothing is held in memory that a restart loses. `said_keys` is the one record: the key is on disk before the line is written and answered after, a repeat is told what
//! it was told, and a key found begun with no answer is settled by the session's transcript and never written again by the host.

use std::time::Duration;

use super::said_keys::{self, Answer, Entry, Scan};
use super::sessions::{Forwarded, Once, SessionError};
use super::steer::{SendError, Turn};
use crate::harness::{Harness, RunSession};

/// How long after a write the program is given to log the words before its transcript is looked in.
const LAG_MS: u64 = 2_000;

/// The session's transcript, as a look into it: where it ends now, and whether it holds words written after an offset.
pub struct Transcript<'a> {
    pub end: &'a dyn Fn() -> Option<u64>,
    pub scan: &'a dyn Fn(u64, &str) -> Scan,
}

/// The pictures and files that go with the words: the ids `list` names, and what keeps them where the session reads (it answers the note that follows the words, and is asked only once
/// the key is known to be new, so a repeat of a key never keeps them twice).
pub struct Files<'a> {
    pub list: &'a str,
    pub keep: &'a dyn Fn() -> Result<String, SessionError>,
    /// Undoes `keep` for words that were refused before a byte was written: the files are held again for the same ids.
    pub give_back: &'a dyn Fn(),
}

// Refused before a byte was written: the words were not given, so the key and the files are let go.
const fn untouched(error: &SessionError) -> bool {
    matches!(error, SessionError::Ended | SessionError::NotFound | SessionError::NotSteerable(_) | SessionError::Moved | SessionError::Text)
}

/// Says `text` to the run of this host that writes `session`, under `once`'s key when there is one.
///
/// - A key whose words went gives what it was told then, and nothing is written.
/// - A key left begun (the host stopped while it wrote) is settled by the transcript: found is `Taken`; missing is `NotSent` when the run is idle, which lets the key go so the
///   device's next ask writes, and `Unconfirmed` while the run works, when the program may not have logged them yet. Nothing is written by this call.
/// - A `check` never writes.
#[allow(
    clippy::too_many_arguments,
    reason = "the run, its session, the key, the words, their files, the transcript and the clock: one call, no struct would be read twice"
)]
pub fn to_run(
    harness: &Harness,
    run: &RunSession,
    session: &str,
    once: Option<Once<'_>>,
    text: &str,
    files: Option<Files<'_>>,
    transcript: &Transcript<'_>,
    now_ms: u64,
) -> Result<Forwarded, SessionError> {
    let said = |files: &Option<Files<'_>>| -> Result<String, SessionError> {
        match files {
            Some(files) => Ok(format!("{text}{}", (files.keep)()?)),
            None => Ok(text.to_owned()),
        }
    };
    let give_back = |files: &Option<Files<'_>>| {
        if let Some(files) = files {
            (files.give_back)();
        }
    };
    let Some(once) = once else {
        let written = write(harness, run, &said(&files)?);
        if written.as_ref().is_err_and(untouched) {
            give_back(&files);
        }
        return written;
    };
    let args = said_keys::args_digest(&[session, text, files.as_ref().map_or("", |files| files.list)]);
    let _flight = once.said.enter(once.key).ok_or(SessionError::Unconfirmed)?;
    match once.said.look(once.key, now_ms) {
        Some(entry) if entry.args != args => return Err(SessionError::Key),
        Some(Entry { answer: Some(Answer::Delivered), .. }) => return Ok(Forwarded::Taken),
        Some(Entry { answer: Some(Answer::Queued), .. }) => return Ok(Forwarded::Queued),
        Some(Entry { answer: Some(Answer::Held(_)), .. }) => return Ok(Forwarded::Held),
        Some(Entry { answer: Some(Answer::Blocked(_)), .. }) => return Err(SessionError::Failed),
        Some(entry) => return settle(harness, run, once, &entry, transcript, now_ms),
        None if once.check => return Err(if once.said.can_tell(once.key, now_ms) { SessionError::NotSent } else { SessionError::Unconfirmed }),
        None => {}
    }
    // The files are kept only for a new key, and the key is on disk before the pipe is touched.
    let text = said(&files)?;
    let text = text.as_str();
    let begun = Entry {
        key: once.key.to_owned(),
        args,
        at: now_ms,
        offset: (transcript.end)().unwrap_or(0),
        wrote: said_keys::text_digest(text),
        answer: None,
        person: once.person,
    };
    once.said.begin(&begun, now_ms).map_err(|_| SessionError::Failed)?;
    match write(harness, run, text) {
        Ok(done) => {
            let answer = if done == Forwarded::Queued { Answer::Queued } else { Answer::Delivered };
            drop(once.said.finish(once.key, &answer, now_ms));
            Ok(done)
        }
        // Refused before a byte was written: the key and the files were not used.
        Err(error) if untouched(&error) => {
            once.said.forget(once.key, now_ms);
            give_back(&files);
            Err(error)
        }
        // A write that failed midway may have gone: the key stays begun and the transcript answers the next ask.
        Err(error) => Err(error),
    }
}

fn settle(harness: &Harness, run: &RunSession, once: Once<'_>, entry: &Entry, transcript: &Transcript<'_>, now_ms: u64) -> Result<Forwarded, SessionError> {
    // The first call's write is given the program's logging lag before the transcript is looked in.
    let settled = entry.at.saturating_add(LAG_MS);
    if settled > now_ms {
        std::thread::sleep(Duration::from_millis((settled - now_ms).min(LAG_MS)));
    }
    match (transcript.scan)(entry.offset, &entry.wrote) {
        Scan::Found => {
            drop(once.said.finish(once.key, &Answer::Delivered, now_ms));
            Ok(Forwarded::Taken)
        }
        Scan::Missing if once.check || harness.turn(&run.id) != Some(Turn::Working) => {
            once.said.forget(once.key, now_ms);
            Err(SessionError::NotSent)
        }
        Scan::Missing | Scan::Unknown => Err(SessionError::Unconfirmed),
    }
}

fn write(harness: &Harness, run: &RunSession, text: &str) -> Result<Forwarded, SessionError> {
    // Whether a turn was under way when the words came: asked after the write it would read the turn those words began, or the program's answer to them.
    let working = harness.turn(&run.id) == Some(Turn::Working);
    match harness.send(&run.id, text, &run.folder) {
        Ok(()) => Ok(if working { Forwarded::Queued } else { Forwarded::Taken }),
        Err(SendError::Missing) => Err(SessionError::NotFound),
        Err(SendError::Ended) => Err(SessionError::Ended),
        Err(SendError::NotSteerable) => Err(SessionError::NotSteerable("Its input is not open.")),
        Err(SendError::Moved) => Err(SessionError::Moved),
        Err(SendError::Text) => Err(SessionError::Text),
        Err(_) => Err(SessionError::Failed),
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use std::fs;

    use super::{Files, Transcript, to_run, untouched};
    use crate::code::Steerable;
    use crate::code::rig::{Rig, until};
    use crate::code::said_keys::{self, Answer, Entry, SaidKeys, Scan};
    use crate::code::sessions::{Forwarded, Once, SessionError};
    use crate::code::steer::Turn;
    use crate::harness::{Harness, Mode, Start};

    const SESSION: &str = "5d1c3a52-1111-4222-8333-444455556666";

    fn lines(rig: &Rig, text: &str) -> usize {
        let seen = fs::read_to_string(rig.work.path().join("seen-input.txt")).unwrap_or_default();
        seen.lines().filter(|line| line.contains(text)).count()
    }

    fn started(rig: &Rig) -> String {
        let steer = Steerable { model: None, gate: None, codex: None, reserved: None, attached: &[] };
        let start = Start { folder: &rig.work.canonical(), text: "hello", mode: Mode::Default, resume: None };
        let id =
            rig.harness.start_steerable_as(&rig.found, rig.home.path(), &start, &steer, Some(SESSION), crate::code::now_ms(), &|| true).expect("a run starts");
        until("the first turn ends", || rig.harness.turn(&id) == Some(Turn::Idle));
        id
    }

    // Pictures and files for a session a run of this host writes are kept once for a key, and their note follows the words on the one line; a repeat of the key keeps nothing.
    #[test]
    fn deliver_with_files_keeps_them_once_for_a_key_and_names_them_after_the_words() {
        let rig = Rig::new();
        let id = started(&rig);
        let run = rig.harness.run_of_session(SESSION).expect("the run");
        let said = SaidKeys::open(rig.spool.path());
        let end = || Some(0);
        let missing = |_: u64, _: &str| Scan::Missing;
        let none = Transcript { end: &end, scan: &missing };
        let once = Some(Once { said: &said, key: "key-bbbb-0001", check: false, person: true });
        let kept = std::cell::Cell::new(0);
        let keep = || {
            kept.set(kept.get() + 1);
            Ok(String::from(" [FILES-NOTE]"))
        };
        let given = std::cell::Cell::new(0);
        let back = || given.set(given.get() + 1);
        let now = crate::code::now_ms();
        let with = || Some(Files { list: "a1,a2", keep: &keep, give_back: &back });
        assert_eq!(to_run(&rig.harness, &run, SESSION, once, "look at this", with(), &none, now), Ok(Forwarded::Taken));
        until("the program read the words and the note on one line", || lines(&rig, "look at this [FILES-NOTE]") == 1);
        let again = Some(Once { said: &said, key: "key-bbbb-0001", check: false, person: true });
        assert_eq!(to_run(&rig.harness, &run, SESSION, again, "look at this", with(), &none, now), Ok(Forwarded::Taken));
        assert_eq!(kept.get(), 1, "the same key keeps no file twice");
        assert_eq!(given.get(), 0, "words that went keep their files");
        let other = Some(Once { said: &said, key: "key-bbbb-0001", check: false, person: true });
        assert_eq!(
            to_run(&rig.harness, &run, SESSION, other, "look at this", Some(Files { list: "a3", keep: &keep, give_back: &back }), &none, now),
            Err(SessionError::Key),
            "other files under the key"
        );
        drop(id);
    }

    // Words refused before a byte was written (the run has ended) hand their files back, with a key and without one, and a key is let go: asking again keeps them again.
    #[test]
    fn deliver_refused_before_a_write_gives_the_files_back_and_lets_the_key_go() {
        let rig = Rig::new();
        let id = started(&rig);
        let run = rig.harness.run_of_session(SESSION).expect("the run");
        assert_eq!(rig.harness.stop(&id), Ok(true));
        until("the run has ended", || !rig.harness.is_running(&id));
        let said = SaidKeys::open(rig.spool.path());
        let end = || Some(0);
        let missing = |_: u64, _: &str| Scan::Missing;
        let none = Transcript { end: &end, scan: &missing };
        let kept = std::cell::Cell::new(0);
        let keep = || {
            kept.set(kept.get() + 1);
            Ok(String::from(" [FILES-NOTE]"))
        };
        let given = std::cell::Cell::new(0);
        let back = || given.set(given.get() + 1);
        let files = || Some(Files { list: "a1", keep: &keep, give_back: &back });
        let now = crate::code::now_ms();
        let once = Some(Once { said: &said, key: "key-cccc-0001", check: false, person: true });
        let refused = to_run(&rig.harness, &run, SESSION, once, "look at this", files(), &none, now).expect_err("the run has ended");
        assert!(untouched(&refused), "{refused:?}");
        assert_eq!((kept.get(), given.get()), (1, 1), "kept, then handed back");
        assert!(said.look("key-cccc-0001", now).is_none(), "the key was let go");
        let refused = to_run(&rig.harness, &run, SESSION, None, "look at this", files(), &none, now).expect_err("the run has ended");
        assert!(untouched(&refused), "{refused:?}");
        assert_eq!((kept.get(), given.get()), (2, 2), "and without a key");
    }

    // Words under a key reach the pipe once, however often they are asked and across a host that was rebuilt from disk; a key left begun is settled by the transcript and
    // the host never writes it again.
    #[test]
    fn deliver_once_writes_one_line_per_key_and_settles_a_begun_key_by_the_transcript() {
        let rig = Rig::new();
        let id = started(&rig);
        let said = SaidKeys::open(rig.spool.path());
        let (missing, found) = (|_: u64, _: &str| Scan::Missing, |_: u64, _: &str| Scan::Found);
        let end = || Some(0);
        let once = |key| Some(Once { said: &said, key, check: false, person: true });
        let now = crate::code::now_ms();
        // a host rebuilt from disk reaches the run by its session, and writes its pipe
        let rebuilt = Harness::open(rig.runs_dir());
        let run = rebuilt.run_of_session(SESSION).expect("the run is found again");
        assert!(run.running);
        let none = Transcript { end: &end, scan: &missing };
        assert_eq!(to_run(&rebuilt, &run, SESSION, once("key-aaaa-0001"), "look at this", None, &none, now), Ok(Forwarded::Taken));
        until("the program read it", || lines(&rig, "look at this") == 1);
        // the same key again, from the first host as well: told the same, written never
        assert_eq!(to_run(&rebuilt, &run, SESSION, once("key-aaaa-0001"), "look at this", None, &none, now), Ok(Forwarded::Taken));
        let run = rig.harness.run_of_session(SESSION).expect("the run");
        assert_eq!(to_run(&rig.harness, &run, SESSION, once("key-aaaa-0001"), "look at this", None, &none, now), Ok(Forwarded::Taken));
        assert_eq!(to_run(&rig.harness, &run, SESSION, once("key-aaaa-0001"), "other words", None, &none, now), Err(SessionError::Key));
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert_eq!(lines(&rig, "look at this"), 1, "one line on the pipe");
        // a key left begun with the words in the transcript: delivered, nothing written
        let begun = |key: &str, text: &str| Entry {
            key: key.to_owned(),
            args: said_keys::args_digest(&[SESSION, text, ""]),
            at: now - 10_000,
            offset: 0,
            wrote: said_keys::text_digest(text),
            answer: None,
            person: true,
        };
        said.begin(&begun("key-aaaa-0002", "already there"), now).expect("begun");
        let there = Transcript { end: &end, scan: &found };
        assert_eq!(to_run(&rig.harness, &run, SESSION, once("key-aaaa-0002"), "already there", None, &there, now), Ok(Forwarded::Taken));
        assert_eq!(said.look("key-aaaa-0002", now).and_then(|entry| entry.answer), Some(Answer::Delivered));
        // a key left begun with no words and an idle run: not written, and not written by this call either; the key is let go
        said.begin(&begun("key-aaaa-0003", "never went"), now).expect("begun");
        assert_eq!(to_run(&rig.harness, &run, SESSION, once("key-aaaa-0003"), "never went", None, &none, now), Err(SessionError::NotSent));
        assert!(said.look("key-aaaa-0003", now).is_none());
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert_eq!(lines(&rig, "already there") + lines(&rig, "never went"), 0, "the host never wrote either");
        // a check never writes
        let check = Some(Once { said: &said, key: "key-aaaa-0004", check: true, person: true });
        assert_eq!(to_run(&rig.harness, &run, SESSION, check, "fresh", None, &none, now), Err(SessionError::NotSent));
        assert_eq!(lines(&rig, "fresh"), 0);
        assert!(rig.harness.stop(&id).expect("known"));
    }
}
