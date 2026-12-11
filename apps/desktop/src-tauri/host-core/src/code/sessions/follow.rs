//! Following a session's transcript (device-host spec, rules 63 and 65, change `host-follow`): the table a `code_session_follow` puts a session in,
//! and what the watch thread asks of it every 100 milliseconds.
//!
//! - **A follow is a read that was allowed.** `Watcher::follow_in` runs the checks a read of the session runs (`find`, the transcript's name made
//!   from the session's id and folder, and the one reader that refuses a link, a file that isn't the person's and a file with two names) and
//!   puts nothing in the table that a read would refuse. The path in the table is that one, never an argument.
//! - **A tick only looks.** It `lstat`s the exact path, never opens or reads it. The same inode, no link, and a longer file or a new time is
//!   one `grew`; another inode, a link, a file that is gone or a lease that ran out ends the follow, and nothing is said of it.
//! - **A bounded table.** At most [`MOST`] sessions; a ninth drops the one followed least recently. Each is held [`LEASE_MS`] from its latest call.

use std::fs::{self, Metadata};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use super::{Exclude, Scope, SessionError, Watcher, identity};

/// The most sessions a host follows at once.
pub const MOST: usize = 8;
/// How long a follow lasts after the call that made it.
pub const LEASE_MS: u64 = 120_000;
/// How often a followed session is told of at the most, and how often the watch thread looks.
pub const EVERY_MS: u64 = 100;

/// What a look at a file says: who it is (device and inode), how long it is and when it changed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stat {
    dev: u64,
    ino: u64,
    length: u64,
    modified: Option<SystemTime>,
}

impl Stat {
    pub(crate) fn of(metadata: &Metadata) -> Self {
        let (dev, ino) = identity(metadata);
        Self { dev, ino, length: metadata.len(), modified: metadata.modified().ok() }
    }

    const fn same_file(&self, other: &Self) -> bool {
        self.dev == other.dev && self.ino == other.ino
    }
}

struct Followed {
    session: String,
    path: PathBuf,
    seen: Stat,
    until: u64,
    // When the session was last told of, for the one-in-100-milliseconds limit.
    told: Option<u64>,
}

/// The sessions a host follows, oldest call first.
#[derive(Default)]
pub struct Follows {
    table: Mutex<Vec<Followed>>,
}

impl Follows {
    fn table(&self) -> std::sync::MutexGuard<'_, Vec<Followed>> {
        self.table.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Follows `session`, whose transcript at `path` was `seen` just now, for [`LEASE_MS`] from `now`. A call for a session already followed renews
    /// it, and keeps what it had seen of the same file, so growth not yet told of is not forgotten.
    pub(crate) fn hold(&self, session: &str, path: PathBuf, seen: Stat, now: u64) {
        let mut table = self.table();
        let kept = table.iter().position(|each| each.session == session).map(|at| table.remove(at));
        let (seen, told) = match kept {
            Some(old) if old.path == path && old.seen.same_file(&seen) => (old.seen, old.told),
            _ => (seen, None),
        };
        table.push(Followed { session: session.to_owned(), path, seen, until: now.saturating_add(LEASE_MS), told });
        while table.len() > MOST {
            table.remove(0);
        }
    }

    /// Whether `session` is followed at `now`.
    pub fn holds(&self, session: &str, now: u64) -> bool {
        self.table().iter().any(|each| each.session == session && now < each.until)
    }

    /// Whether no session is followed.
    pub fn is_empty(&self) -> bool {
        self.table().is_empty()
    }

    /// Ends every follow (the host is paused, unlinked, or Remote is off).
    pub fn clear(&self) {
        self.table().clear();
    }

    /// One look at each followed transcript at `now`: the sessions that grew since the last look, each at most once in [`EVERY_MS`]. Only `lstat`.
    pub fn tick(&self, now: u64) -> Vec<String> {
        let looking: Vec<(String, PathBuf, Stat)> = {
            let mut table = self.table();
            table.retain(|each| now < each.until);
            table.iter().map(|each| (each.session.clone(), each.path.clone(), each.seen)).collect()
        };
        // The looks are made without the table held, so a call that follows is never held up by a slow disk.
        let looked: Vec<Option<Stat>> = looking.iter().map(|(_, path, seen)| look(path, seen)).collect();
        let mut grew = Vec::new();
        let mut table = self.table();
        for ((session, path, seen), now_seen) in looking.into_iter().zip(looked) {
            let Some(at) = table.iter().position(|each| each.session == session && each.path == path && each.seen.same_file(&seen)) else { continue };
            let Some(now_seen) = now_seen else {
                table.remove(at);
                continue;
            };
            let each = &mut table[at];
            if now_seen == each.seen || each.told.is_some_and(|told| now < told.saturating_add(EVERY_MS)) {
                continue;
            }
            each.seen = now_seen;
            each.told = Some(now);
            grew.push(session);
        }
        grew
    }
}

// What `lstat` says of the path now, or `None` when the follow is over: the path is gone, is a link or is no regular file, or is another file than
// the one followed.
fn look(path: &Path, followed: &Stat) -> Option<Stat> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return None;
    }
    let seen = Stat::of(&metadata);
    seen.same_file(followed).then_some(seen)
}

impl Watcher {
    /// Follows a session's transcript for [`LEASE_MS`] (`code_session_follow`): allowed exactly when a read of the session is. It opens the
    /// transcript as a read does, to be sure of the file and who it is, and reads nothing from it.
    pub fn follow_in(&self, session: &str, scope: Scope<'_>, exclude: &Exclude, now_ms: u64) -> Result<(), SessionError> {
        let (record, info) = self.find(session, scope, exclude, now_ms)?;
        let path = self.transcript(&record, &info.folder).ok_or(SessionError::NotFound)?;
        let file = self.files.open(&path).map_err(|_| SessionError::NotFound)?;
        let metadata = file.metadata().map_err(|_| SessionError::Failed)?;
        self.follows.hold(session, path, Stat::of(&metadata), now_ms);
        Ok(())
    }

    /// The sessions this host follows, which the watch thread looks at.
    pub const fn follows(&self) -> &Arc<Follows> {
        &self.follows
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use std::collections::HashSet;
    use std::fs;
    use std::io::Write;
    use std::os::unix::fs::MetadataExt;
    use std::path::{Path, PathBuf};

    use serde_json::json;

    use super::{EVERY_MS, Follows, LEASE_MS, MOST, Stat};
    use crate::code::now_ms;
    use crate::code::sessions::{Exclude, Scope, SessionError, Watcher};
    use crate::testing::TempDir;

    fn append(path: &Path, text: &str) {
        fs::OpenOptions::new().append(true).open(path).and_then(|mut file| file.write_all(text.as_bytes())).expect("an append");
    }

    fn follow(follows: &Follows, session: &str, path: &Path, now: u64) {
        follows.hold(session, path.to_owned(), Stat::of(&fs::metadata(path).expect("a file")), now);
    }

    fn transcript(dir: &TempDir, name: &str) -> PathBuf {
        let path = dir.path().join(name);
        fs::write(&path, "{\"type\":\"user\"}\n").expect("a transcript");
        path
    }

    // Rule 65: a followed transcript that grew is told once, within the 100 milliseconds of the look that finds it; one nobody follows is not.
    #[test]
    fn an_append_to_a_followed_transcript_is_one_grew_within_300_milliseconds_and_an_unfollowed_one_is_none() {
        let dir = TempDir::new("follow-grow");
        let (followed, other) = (transcript(&dir, "a.jsonl"), transcript(&dir, "b.jsonl"));
        let follows = Follows::default();
        follow(&follows, "a", &followed, 1_000);
        assert!(follows.tick(1_100).is_empty(), "nothing changed: nothing said");
        append(&followed, "{\"type\":\"assistant\"}\n");
        append(&other, "{\"type\":\"assistant\"}\n");
        let told = follows.tick(1_200);
        assert_eq!(told, ["a"], "one grew, for the followed session alone");
        assert!(follows.tick(1_300).is_empty() && follows.tick(1_400).is_empty(), "said once, not again until it grows again");
        append(&followed, "more\n");
        assert_eq!(follows.tick(1_500), ["a"]);
    }

    // The same line, held to 100 milliseconds a session: growth inside the hundred is told by the next look past it, never lost.
    #[test]
    fn a_session_is_told_of_at_most_once_in_100_milliseconds_and_what_grew_meanwhile_is_told_after() {
        let dir = TempDir::new("follow-rate");
        let path = transcript(&dir, "a.jsonl");
        let follows = Follows::default();
        follow(&follows, "a", &path, 1_000);
        append(&path, "one\n");
        assert_eq!(follows.tick(1_010), ["a"]);
        append(&path, "two\n");
        assert!(follows.tick(1_050).is_empty(), "inside the hundred");
        assert_eq!(follows.tick(1_010 + EVERY_MS), ["a"], "and told at the first look past it");
        assert!(follows.tick(1_300).is_empty());
    }

    #[test]
    fn a_follow_lapses_with_its_lease_and_a_call_for_it_renews_the_lease() {
        let dir = TempDir::new("follow-lease");
        let path = transcript(&dir, "a.jsonl");
        let follows = Follows::default();
        follow(&follows, "a", &path, 1_000);
        assert!(follows.holds("a", 1_000 + LEASE_MS - 1) && !follows.holds("a", 1_000 + LEASE_MS));
        // Renewed 100 s in: it lives 120 s from that call.
        follow(&follows, "a", &path, 101_000);
        append(&path, "x\n");
        assert_eq!(follows.tick(1_000 + LEASE_MS + 5_000), ["a"], "past the first lease, inside the second");
        assert!(follows.holds("a", 101_000 + LEASE_MS - 1));
        // Past the lease: no grew for an append, and the follow is gone.
        append(&path, "y\n");
        assert!(follows.tick(101_000 + LEASE_MS).is_empty());
        assert!(follows.is_empty(), "dropped, without a word");
    }

    #[test]
    fn the_ninth_follow_drops_the_first_and_a_renewed_one_is_not_the_oldest() {
        let dir = TempDir::new("follow-most");
        let follows = Follows::default();
        let paths: Vec<PathBuf> = (0..=MOST).map(|number| transcript(&dir, &format!("{number}.jsonl"))).collect();
        for (number, path) in paths.iter().enumerate().take(MOST) {
            follow(&follows, &format!("s{number}"), path, 1_000 + number as u64);
        }
        // s0 is asked for again: s1 is now the oldest.
        follow(&follows, "s0", &paths[0], 2_000);
        follow(&follows, "s8", &paths[MOST], 2_001);
        let held: HashSet<usize> = (0..=MOST).filter(|number| follows.holds(&format!("s{number}"), 2_002)).collect();
        assert_eq!(held.len(), MOST);
        assert!(!held.contains(&1) && held.contains(&0) && held.contains(&8), "{held:?}");
        // And the plain case: nine in a row drop the first.
        let plain = Follows::default();
        for (number, path) in paths.iter().enumerate() {
            follow(&plain, &format!("s{number}"), path, 1_000 + number as u64);
        }
        assert!(!plain.holds("s0", 1_100) && (1..=MOST).all(|number| plain.holds(&format!("s{number}"), 1_100)));
    }

    // A follow is for one file: a link in its place, another file under its name, or none at all ends it without a word, and a link is never read through.
    #[test]
    fn a_path_swapped_for_a_link_or_another_file_or_removed_gives_none_and_ends_the_follow() {
        let dir = TempDir::new("follow-swap");
        let secret = dir.path().join("secret.txt");
        fs::write(&secret, "private\n").expect("a file");
        for way in ["link", "link to the same file", "other file", "removed", "folder"] {
            let path = transcript(&dir, "t.jsonl");
            let follows = Follows::default();
            follow(&follows, "a", &path, 1_000);
            let aside = dir.path().join("aside.jsonl");
            if way == "link to the same file" {
                // The file itself, moved aside, with a link to it in its place: what a look that follows links would take for the same file.
                fs::rename(&path, &aside).expect("moved aside");
                std::os::unix::fs::symlink(&aside, &path).expect("a link");
            } else {
                fs::remove_file(&path).expect("gone");
                match way {
                    "link" => std::os::unix::fs::symlink(&secret, &path).expect("a link"),
                    "other file" => fs::write(&path, "a different file, longer than the one before it\n").expect("another file"),
                    "folder" => fs::create_dir(&path).expect("a folder"),
                    _ => {}
                }
            }
            assert!(follows.tick(1_200).is_empty(), "{way}: no grew");
            assert!(follows.is_empty(), "{way}: the follow is dropped");
            // And it does not come back when the file grows afterwards.
            if way == "other file" {
                append(&path, "more\n");
                assert!(follows.tick(1_400).is_empty(), "{way}: dropped for good");
            }
            let _ = fs::remove_dir_all(&path).or_else(|_| fs::remove_file(&path));
            let _ = fs::remove_file(&aside);
        }
    }

    #[test]
    fn a_touch_alone_is_a_change_of_time_and_is_told() {
        let dir = TempDir::new("follow-touch");
        let path = transcript(&dir, "a.jsonl");
        let follows = Follows::default();
        follow(&follows, "a", &path, 1_000);
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
        fs::File::options().write(true).open(&path).and_then(|file| file.set_modified(later)).expect("touched");
        assert_eq!(follows.tick(1_200), ["a"]);
    }

    struct Rig {
        home: TempDir,
        watcher: Watcher,
        children: Vec<std::process::Child>,
    }

    impl Rig {
        fn new() -> Self {
            let home = TempDir::new("follow-rig");
            let claude = PathBuf::from(home.canonical()).join(".claude");
            fs::create_dir_all(claude.join("sessions")).expect("sessions");
            fs::create_dir_all(claude.join("projects")).expect("projects");
            let person = fs::metadata(home.path()).ok().map(|metadata| metadata.uid());
            Self { watcher: Watcher::new(claude, Vec::new(), person).binding(|_, _| true), home, children: Vec::new() }
        }

        fn id(number: u64) -> String {
            format!("00000000-0000-4000-8000-{number:012x}")
        }

        fn folder(&self, name: &str) -> String {
            let path = PathBuf::from(self.home.canonical()).join(name);
            fs::create_dir_all(&path).expect("a folder");
            path.to_str().expect("utf8").to_owned()
        }

        // A live session of the program in `cwd`, with a transcript.
        fn session(&mut self, number: u64, cwd: &str) -> PathBuf {
            let child = std::process::Command::new("/bin/sleep").arg("60").stdin(std::process::Stdio::null()).spawn().expect("a process");
            let pid = child.id();
            let started = crate::harness::start_token(pid).expect("it runs");
            self.children.push(child);
            let claude = PathBuf::from(self.home.canonical()).join(".claude");
            let record = json!({"pid": pid, "sessionId": Self::id(number), "cwd": cwd, "startedAt": now_ms() - 60_000, "procStart": started, "name": "rig", "status": "idle", "updatedAt": now_ms()});
            fs::write(claude.join("sessions").join(format!("{pid}.json")), record.to_string()).expect("a record");
            let slug: String = cwd.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
            let dir = claude.join("projects").join(slug);
            fs::create_dir_all(&dir).expect("a project");
            let path = dir.join(format!("{}.jsonl", Self::id(number)));
            fs::write(&path, "{\"type\":\"user\",\"permissionMode\":\"default\",\"message\":{\"role\":\"user\",\"content\":\"hi\"}}\n").expect("a transcript");
            path
        }
    }

    impl Drop for Rig {
        fn drop(&mut self) {
            for child in &mut self.children {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    type Case<'a> = (&'a str, u64, &'a dyn Fn(&str) -> bool, &'a Exclude, Result<(), SessionError>);

    fn state(holds: &dyn Fn(&str) -> bool) -> Scope<'_> {
        Scope { unread: &|_| false, holds, others: false }
    }

    // Rule 63: a follow passes exactly what a read passes. The same session, the same scope and the same exclusions are read and followed alike: what a
    // read refuses (a folder not chosen, a session that is not there or not a session's name, a host's own run) is refused, and nothing is followed.
    #[test]
    fn a_follow_is_refused_whatever_a_read_of_the_same_session_is_refused() {
        let mut rig = Rig::new();
        let chosen = rig.folder("chosen");
        let outside = rig.folder("outside");
        let path = rig.session(1, &chosen);
        rig.session(2, &outside);
        rig.session(3, &chosen);
        let (everywhere, nowhere) = (|_: &str| true, |_: &str| false);
        let inside = |folder: &str| folder.starts_with(&chosen);
        let own = Exclude { sessions: HashSet::from([Rig::id(3)]), ..Exclude::default() };
        let none = Exclude::default();
        let now = now_ms();
        // Each case is asked of a read and of a follow; the two answers are the same.
        let cases: [Case<'_>; 7] = [
            ("in a chosen folder", 1, &inside, &none, Ok(())),
            ("outside the chosen folders", 2, &inside, &none, Err(SessionError::NotFound)),
            ("no folder chosen", 1, &nowhere, &none, Err(SessionError::NotFound)),
            ("not a session of the person's", 99, &everywhere, &none, Err(SessionError::NotFound)),
            ("a host's own run", 3, &everywhere, &own, Err(SessionError::NotFound)),
            ("the same session, not excluded", 3, &everywhere, &none, Ok(())),
            ("everywhere", 2, &everywhere, &none, Ok(())),
        ];
        for (name, number, holds, exclude, expected) in cases {
            let session = Rig::id(number);
            let read = rig.watcher.read_in(&session, state(holds), exclude, None, now).map(|_| ());
            let before = rig.watcher.follows().holds(&session, now);
            let followed = rig.watcher.follow_in(&session, state(holds), exclude, now);
            assert_eq!(followed, expected, "{name}");
            assert_eq!(followed, read, "{name}: a follow answers as a read does");
            assert_eq!(rig.watcher.follows().holds(&session, now), before || expected.is_ok(), "{name}: only an allowed follow is in the table");
        }
        // A session that is followed is followed at its transcript's path, and an append to it is told.
        append(&path, "{\"type\":\"assistant\"}\n");
        assert_eq!(rig.watcher.follows().tick(now + 200), [Rig::id(1)]);
        // A transcript that is a link is not followed, as a read does not read one.
        let linked = rig.session(4, &chosen);
        let target = rig.home.path().join("elsewhere.jsonl");
        fs::rename(&linked, &target).expect("moved");
        std::os::unix::fs::symlink(&target, &linked).expect("a link in its place");
        let session = Rig::id(4);
        assert_eq!(rig.watcher.read_in(&session, state(&everywhere), &none, None, now).map(|_| ()), Err(SessionError::NotFound));
        assert_eq!(rig.watcher.follow_in(&session, state(&everywhere), &none, now), Err(SessionError::NotFound));
        assert!(!rig.watcher.follows().holds(&session, now));
    }
}
