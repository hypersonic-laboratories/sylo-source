//! A move in from the cloud's record on this computer, `move.json` (the person's alone, written whole): what the keeper may release keys for, and what it did
//! (home spec, rules 50 to 52).
//!
//! The take-in writes it once the cloud's move package is ready to take in (`Stage::Import`), with the move statement this computer's presence key
//! signed; turns it to `Stage::Tail` when it writes `device.json` after the head naming this computer is stored; the agent turns it to
//! `Stage::Done` once the runtime says it took the tail, and the take-in to `Stage::Ended` when the move ends without its head (the cloud's
//! abort or its time, a cancel). The keeper reads it before each move's keys and adds each activation it signed an intent for.
//!
//! **What the keeper may sign** (`authorize`): a session intent for `core` alone, for the runtime's activation, only while the record is at
//! the stage the purpose needs (`import`: before the commit and before the statement's `exp`; `tail`: after the commit), at most once for each
//! activation and purpose, and nothing once the record is done or ended, at a later start of the agent included, since the record outlives
//! the agent. Whether the statement still verifies against the newest chain, and whether that chain names this computer as the home, are the
//! keeper's own checks with the crypto core, made beside these.
//!
//! **One change at a time.** The record is changed by three processes' threads: the window's take-in (its commit and its end), the agent
//! (the tail taken, the move settled) and either one's keeper (each intent it signed). Every change reads, checks and writes the record
//! under its lock (`locked`: `private::wait_for_lock` on `move.lock` beside it, which also keeps two threads of one process apart, as each takes
//! the lock on a handle of its own), so no change is made on a record read before another was written. The keeper holds the lock only
//! to check and to write, never across its network requests: it checks the record again under the lock before it records an intent and
//! gives it, so an end or a done written while it signed wins, and a second intent for the same activation and purpose is refused.

use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::keeper::write_private;
use super::private;

/// The record's name in the home's folder.
pub const FILE: &str = "move.json";
/// The record's form; a reader takes no other.
const VERSION: u32 = 1;
/// The most the record holds: a statement of 2 KiB and a list of activations, with room to spare.
const MAX_RECORD: u64 = 256 * 1024;
/// The most intents the record lists: two for each start of the runtime, far more than one move takes.
pub const MAX_ISSUED: usize = 64;
/// A move's intent lasts this long at most (home spec, rule 51).
pub const INTENT_MS: u64 = 15 * 60_000;

/// Where the move stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    /// The cloud's package is ready and the head isn't stored yet: keys for the import.
    Import,
    /// The head naming this computer is stored: keys for the tail.
    Tail,
    /// The runtime took the tail: no keys any more.
    Done,
    /// The move ended without its head: no keys any more.
    Ended,
}

/// What a move's keys are for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Purpose {
    Import,
    Tail,
}

impl Purpose {
    /// The purpose a request names, or none.
    pub fn named(text: &str) -> Option<Self> {
        match text {
            "import" => Some(Self::Import),
            "tail" => Some(Self::Tail),
            _ => None,
        }
    }
}

/// One intent the keeper signed: the activation it was for (its id, base64url) and why.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Issued {
    pub activation: String,
    pub purpose: Purpose,
    pub at: u64,
}

/// The record.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Moving {
    pub version: u32,
    /// The account and the device moved to, base64url.
    pub account: String,
    pub device: String,
    /// The move statement (base64url), its id (base64url) and its `exp`.
    pub statement: String,
    pub id: String,
    pub exp: u64,
    pub stage: Stage,
    pub issued: Vec<Issued>,
    /// Set once the agent saw the runtime done with the move (home spec, rule 53), so a later start asks it nothing more.
    #[serde(default)]
    pub settled: bool,
    /// When the record was last written.
    pub at: u64,
}

/// Why the keeper may not sign a move's intent now, as the runtime is told it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    /// No move holds for that purpose: none, another stage, done, ended, or past the statement's `exp`.
    NotMoving,
    /// One was signed for this activation and purpose already.
    AlreadyIssued,
}

impl Refused {
    pub const fn code(self) -> &'static str {
        match self {
            Self::NotMoving => "not_moving",
            Self::AlreadyIssued => "already_issued",
        }
    }
}

impl Moving {
    /// A record at the import stage for the move `statement` (its id and `exp`) of `account` to `device`.
    pub fn begun(account: &str, device: &str, statement: &str, id: &str, exp: u64, at: u64) -> Self {
        Self {
            version: VERSION,
            account: String::from(account),
            device: String::from(device),
            statement: String::from(statement),
            id: String::from(id),
            exp,
            stage: Stage::Import,
            issued: Vec::new(),
            settled: false,
            at,
        }
    }

    /// Whether the keeper may sign a move's intent for `purpose` and the activation of id `activation` at `now` (the module's rules).
    ///
    /// # Errors
    /// The refusal.
    pub fn authorize(&self, purpose: Purpose, activation: &str, now: u64) -> Result<(), Refused> {
        let stage_fits = match purpose {
            Purpose::Import => self.stage == Stage::Import && now < self.exp,
            Purpose::Tail => self.stage == Stage::Tail,
        };
        if !stage_fits {
            return Err(Refused::NotMoving);
        }
        if self.issued.iter().any(|issued| issued.purpose == purpose && issued.activation == activation) {
            return Err(Refused::AlreadyIssued);
        }
        if self.issued.len() >= MAX_ISSUED {
            return Err(Refused::NotMoving);
        }
        Ok(())
    }

    /// The `exp` of an intent signed at `now` for `purpose`: 15 minutes on, and for the import never past the statement's own.
    pub fn intent_exp(&self, purpose: Purpose, now: u64) -> u64 {
        let end = now.saturating_add(INTENT_MS);
        match purpose {
            Purpose::Import => end.min(self.exp),
            Purpose::Tail => end,
        }
    }
}

/// Reads the record at `path`: the person's own file, nobody else's to reach, never a link, of this build's form; `None` for anything else.
pub fn read(path: &Path) -> Option<Moving> {
    let found = private::look(path).ok()?;
    if !found.file || !found.own || !found.private {
        return None;
    }
    let mut text = Vec::new();
    private::read_file(path).ok()?.take(MAX_RECORD + 1).read_to_end(&mut text).ok()?;
    if u64::try_from(text.len()).ok()? > MAX_RECORD {
        return None;
    }
    serde_json::from_slice::<Moving>(&text).ok().filter(|record| record.version == VERSION)
}

/// Writes `record` whole (`keeper::write_private`).
///
/// # Errors
/// The system's.
pub fn write(path: &Path, record: &Moving) -> io::Result<()> {
    let text = serde_json::to_vec(record).map_err(io::Error::other)?;
    write_private(path, &text)
}

/// The lock beside the record at `path`: `move.lock`.
fn lock_path(path: &Path) -> PathBuf {
    path.with_extension("lock")
}

/// Runs `change` on the record at `path` as it is now (none when there is none, or it doesn't read) under the record's lock, which no other
/// change of the record holds meanwhile, in this process or another. `change` writes what it changes with [`write`] before it returns. With
/// no home folder at all there is no record and no lock to take: `change` gets none.
///
/// # Errors
/// The system's when the lock can't be taken, or `change`'s.
pub fn locked<T>(path: &Path, change: impl FnOnce(Option<Moving>) -> io::Result<T>) -> io::Result<T> {
    let _held = match private::wait_for_lock(&lock_path(path)) {
        Ok(held) => held,
        Err(error) if error.kind() == io::ErrorKind::NotFound && path.parent().is_some_and(|folder| !folder.exists()) => return change(None),
        Err(error) => return Err(error),
    };
    change(read(path))
}

/// Moves the record at `path` to `stage`, if there is one and it isn't done or ended already: the take-in's commit and end, the agent's done.
///
/// # Errors
/// The system's.
pub fn advance(path: &Path, stage: Stage, now: u64) -> io::Result<()> {
    locked(path, |record| advanced(path, record, stage, now))
}

/// `advance`'s change, for a caller that holds the record's lock (`locked`) and read `record` under it.
///
/// # Errors
/// The system's.
pub fn advanced(path: &Path, record: Option<Moving>, stage: Stage, now: u64) -> io::Result<()> {
    let Some(mut record) = record else { return Ok(()) };
    if matches!(record.stage, Stage::Done | Stage::Ended) || record.stage == stage {
        return Ok(());
    }
    record.stage = stage;
    record.at = now;
    write(path, &record)
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead as _, BufReader, Write as _};
    use std::path::Path;
    use std::process::{Child, Command, Stdio};
    use std::sync::mpsc;
    use std::time::Duration;

    use super::{Issued, MAX_ISSUED, Moving, Purpose, Refused, Stage, advance, locked, read, write};
    use crate::hands::testing::TempDir;

    const T0: u64 = 1_790_000_000_000;
    /// The helper's flag: what it does and the record it does it to.
    const HELPER: &str = "SYLO_TEST_MOVE_IN_HELPER";
    /// How many changes each thread or process of a test makes.
    const CHANGES: u64 = 20;

    fn begun() -> Moving {
        Moving::begun("acc", "dev", "statement", "id", T0 + 1_800_000, T0)
    }

    /// One read, check and write under the lock, with room between them for anything the lock doesn't keep out to overwrite this change or lose it.
    fn count_one(path: &Path) {
        locked(path, |record| {
            let mut record = record.expect("the record, as every change finds it");
            let seen = record.at;
            std::thread::sleep(Duration::from_millis(2));
            record.at = seen + 1;
            write(path, &record)
        })
        .expect("changed");
    }

    /// A separate process of this test program, doing to the record what its flag says. Run as an ordinary test, nothing.
    #[test]
    fn helper() {
        let Some(asked) = std::env::var_os(HELPER) else { return };
        let asked = asked.to_string_lossy().into_owned();
        let (what, path) = asked.split_once('=').expect("what and a path");
        let path = Path::new(path);
        match what {
            "count" => (0..CHANGES).for_each(|_| count_one(path)),
            // Holds the lock until it is killed, having said so.
            "hold" => {
                locked(path, |_| {
                    println!("held");
                    std::io::stdout().flush()?;
                    std::thread::sleep(Duration::from_secs(600));
                    Ok(())
                })
                .expect("held");
            }
            _ => panic!("no such helper"),
        }
    }

    /// A helper process, ended when the test ends however it ends.
    struct Helper(Child);

    impl Drop for Helper {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    fn helper_process(what: &str, path: &Path) -> Helper {
        let spawned = Command::new(std::env::current_exe().expect("this test program"))
            .args(["--exact", "home::move_in::tests::helper", "--nocapture", "--test-threads=1", "-q"])
            .env(HELPER, format!("{what}={}", path.display()))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("the helper");
        Helper(spawned)
    }

    #[test]
    fn two_threads_of_one_process_never_change_the_record_at_once() {
        let folder = TempDir::new("move-in-threads");
        let path = folder.path().join(super::FILE);
        write(&path, &Moving { at: 0, ..begun() }).expect("written");
        std::thread::scope(|scope| {
            for _ in 0..3 {
                scope.spawn(|| (0..CHANGES).for_each(|_| count_one(&path)));
            }
        });
        assert_eq!(read(&path).map(|record| record.at), Some(3 * CHANGES), "no change was made on a record read before another was written");
    }

    /// The window, the agent and either one's keeper: each change read, checked and written under the one lock, across real processes.
    #[test]
    fn two_processes_and_a_thread_never_change_the_record_at_once() {
        let folder = TempDir::new("move-in-processes");
        let path = folder.path().join(super::FILE);
        write(&path, &Moving { at: 0, ..begun() }).expect("written");
        let mut others = [helper_process("count", &path), helper_process("count", &path)];
        (0..CHANGES).for_each(|_| count_one(&path));
        for other in &mut others {
            assert!(other.0.wait().expect("its end").success());
        }
        assert_eq!(read(&path).map(|record| record.at), Some(3 * CHANGES), "no change was made on a record read before another was written");
    }

    /// A kill ends a keeper between its check and its write, and the lock goes with it, so no later change waits for good.
    #[test]
    fn a_process_killed_holding_the_lock_lets_it_go() {
        let folder = TempDir::new("move-in-killed");
        let path = folder.path().join(super::FILE);
        write(&path, &begun()).expect("written");
        let mut holder = helper_process("hold", &path);
        // Below the test harness's own first lines.
        let said = BufReader::new(holder.0.stdout.take().expect("its output")).lines().map_while(Result::ok).any(|line| line == "held");
        assert!(said, "it says it holds it");
        let (changed, changing) = mpsc::channel();
        let waiting = path.clone();
        let change = std::thread::spawn(move || {
            advance(&waiting, Stage::Ended, T0).expect("changed");
            changed.send(()).expect("told");
        });
        assert!(changing.recv_timeout(Duration::from_millis(200)).is_err(), "it waits for the one who holds it");
        holder.0.kill().expect("killed");
        holder.0.wait().expect("its end");
        changing.recv_timeout(Duration::from_secs(30)).expect("and goes on once that one is gone");
        change.join().expect("the change");
        assert_eq!(read(&path).map(|record| record.stage), Some(Stage::Ended));
    }

    #[test]
    fn with_no_home_folder_there_is_no_record_and_no_lock_to_take() {
        let folder = TempDir::new("move-in-no-folder");
        let path = folder.path().join("gone").join(super::FILE);
        assert!(locked(&path, |record| Ok(record.is_none())).expect("asked"));
        advance(&path, Stage::Ended, T0).expect("nothing to end");
    }

    #[test]
    fn a_record_through_a_link_or_that_others_can_reach_is_no_record() {
        let folder = TempDir::new("move-in-unsafe");
        let path = folder.path().join(super::FILE);
        let elsewhere = folder.path().join("elsewhere.json");
        write(&elsewhere, &begun()).expect("written");
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&elsewhere, &path).is_ok();
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_file(&elsewhere, &path).is_ok();
        if linked {
            assert_eq!(read(&path), None, "never read through a link");
            assert!(locked(&path, |record| Ok(record.is_none())).expect("asked"));
        } else {
            eprintln!("this account can't make a file link here");
        }
        let open = folder.path().join("open.json");
        std::fs::write(&open, serde_json::to_vec(&begun()).expect("its text")).expect("a file made by no private call");
        crate::home::private::tests::opened_up(&open);
        assert_eq!(read(&open), None, "nobody else's to reach");
    }

    #[test]
    fn an_import_is_signed_once_for_each_activation_while_the_statement_is_current() {
        let mut moving = begun();
        assert_eq!(moving.authorize(Purpose::Import, "a1", T0), Ok(()));
        moving.issued.push(Issued { activation: String::from("a1"), purpose: Purpose::Import, at: T0 });
        assert_eq!(moving.authorize(Purpose::Import, "a1", T0), Err(Refused::AlreadyIssued), "a second intent in the same activation");
        assert_eq!(moving.authorize(Purpose::Import, "a2", T0), Ok(()), "a runtime started again has another activation");
        assert_eq!(moving.authorize(Purpose::Import, "a2", T0 + 1_800_000), Err(Refused::NotMoving), "a timed-out statement");
        assert_eq!(moving.authorize(Purpose::Tail, "a2", T0), Err(Refused::NotMoving), "no tail before the commit");
        assert_eq!(moving.intent_exp(Purpose::Import, T0 + 1_790_000), T0 + 1_800_000, "never past the statement");
        assert_eq!(moving.intent_exp(Purpose::Import, T0), T0 + 900_000);
    }

    #[test]
    fn the_tail_is_signed_after_the_commit_and_nothing_once_done_or_ended() {
        let mut moving = begun();
        moving.stage = Stage::Tail;
        assert_eq!(moving.authorize(Purpose::Import, "a1", T0), Err(Refused::NotMoving), "no import after the commit");
        assert_eq!(moving.authorize(Purpose::Tail, "a1", T0 + 7_200_000), Ok(()), "the tail outlives the statement");
        moving.issued.push(Issued { activation: String::from("a1"), purpose: Purpose::Tail, at: T0 });
        assert_eq!(moving.authorize(Purpose::Tail, "a1", T0), Err(Refused::AlreadyIssued));
        for stage in [Stage::Done, Stage::Ended] {
            moving.stage = stage;
            assert_eq!(moving.authorize(Purpose::Tail, "a9", T0), Err(Refused::NotMoving), "{stage:?}");
            assert_eq!(moving.authorize(Purpose::Import, "a9", T0), Err(Refused::NotMoving), "{stage:?}");
        }
    }

    /// Once for each activation and each purpose, not once for each activation: a runtime that took the import and is still the same one takes the tail.
    #[test]
    fn one_activation_has_one_of_each_purpose() {
        let mut moving = begun();
        moving.issued.push(Issued { activation: String::from("a1"), purpose: Purpose::Import, at: T0 });
        moving.stage = Stage::Tail;
        assert_eq!(moving.authorize(Purpose::Tail, "a1", T0), Ok(()));
    }

    #[test]
    fn the_list_of_intents_is_bounded() {
        let mut moving = begun();
        moving.issued = (0..MAX_ISSUED).map(|n| Issued { activation: format!("a{n}"), purpose: Purpose::Import, at: T0 }).collect();
        assert_eq!(moving.authorize(Purpose::Import, "new", T0), Err(Refused::NotMoving));
    }

    #[test]
    fn the_record_is_private_whole_and_only_moves_forward() {
        let folder = TempDir::new("move-in-record");
        let path = folder.path().join(super::FILE);
        assert_eq!(read(&path), None);
        write(&path, &begun()).expect("written");
        assert_eq!(read(&path), Some(begun()));
        advance(&path, Stage::Tail, T0 + 1).expect("advanced");
        assert_eq!(read(&path).map(|record| record.stage), Some(Stage::Tail));
        advance(&path, Stage::Done, T0 + 2).expect("advanced");
        advance(&path, Stage::Tail, T0 + 3).expect("not back");
        assert_eq!(read(&path).map(|record| record.stage), Some(Stage::Done), "a done move never opens again, at a later start included");
        std::fs::write(&path, b"{}").expect("written");
        assert_eq!(read(&path), None, "a record of another form is none");
    }
}
