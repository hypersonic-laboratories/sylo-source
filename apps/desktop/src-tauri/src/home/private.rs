//! What only this person can reach: a private folder, a private file written whole, a look at a path that never follows a link, and an exclusive
//! lock that either never waits (`lock`) or waits its turn (`wait_for_lock`). The home's files go through here, so what "the person's own" means on each
//! system lives in one place.
//!
//! - **macOS and Linux** (`unix`): modes 0700 and 0600, the owner's uid, `O_NOFOLLOW`, `flock`.
//! - **Windows** (`windows`): a DACL holding this user alone with inheritance off, set as the file or folder is made so it is never open for a
//!   moment; the owner's SID against this process's user; any reparse point (a symbolic link, a junction, a cloud placeholder) refused where
//!   Unix refuses a link; `LockFileEx`. Every folder `Places` makes gets that DACL of its own, handed down to what is made inside it, as workerd
//!   can't be asked to set one on its own files.
//!
//! Either system's lock belongs to the handle that took it, not the process: a second handle waits or is refused in this process as in any other.

use std::io::{self, Write};
use std::path::Path;

#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;

#[cfg(unix)]
use unix as system;
#[cfg(windows)]
use windows as system;

pub use system::{Lock, append_file, folder, lock, look, new_file, read_file, replace, wait_for_lock};
#[cfg(unix)]
pub use unix::own_uid;
#[cfg(windows)]
pub use windows::{own_account, own_event, own_sid, read_private};

/// What a path is, looked at without following a link.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Found {
    /// A regular file: no folder, no link and no other reparse point.
    pub file: bool,
    /// This person's own.
    pub own: bool,
    /// Nobody else can reach it through its permissions.
    pub private: bool,
    pub len: u64,
}

/// Writes `bytes` to a new private file at `fresh` and renames it over `path`, flushed first, so a reader or a crash finds the old file or the new
/// one and never half of either. A `fresh` left behind by a crash is the caller's to clear, as this refuses one that is there.
///
/// # Errors
/// The system's.
pub fn write_whole(fresh: &Path, path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = new_file(fresh)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    // Windows renames a file open here only if every handle shares deletion; closing it first needs no such care.
    drop(file);
    replace(fresh, path)
}

#[cfg(test)]
pub(crate) mod tests {
    use std::fs;
    use std::io::{Read, Write};
    use std::path::Path;

    use super::{append_file, folder, lock, look, new_file, read_file, wait_for_lock, write_whole};
    use crate::hands::testing::TempDir;

    /// Opens `path` to everyone, as a person's own tool or a careless copy might.
    pub(crate) fn opened_up(path: &Path) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = if path.is_dir() { 0o755 } else { 0o644 };
            fs::set_permissions(path, fs::Permissions::from_mode(mode)).expect("opened up");
        }
        #[cfg(windows)]
        super::windows::tests::opened_up(path);
    }

    /// A link at `link` to `target`, a file, or `None` where this account may not make one (Windows without Developer Mode or elevation).
    fn file_link(target: &Path, link: &Path) -> Option<()> {
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(target, link);
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_file(target, link);
        made.ok()
    }

    #[test]
    fn a_new_file_is_this_persons_alone_and_never_opens_one_already_there() {
        let dir = TempDir::new("private-new");
        let path = dir.path().join("record.json");
        new_file(&path).expect("made").write_all(b"one").expect("written");
        let found = look(&path).expect("there");
        assert!(found.file && found.own && found.private, "{found:?}");
        assert_eq!(found.len, 3);
        assert!(new_file(&path).is_err(), "a file already there is not taken over");
        assert_eq!(fs::read(&path).expect("read"), b"one");
    }

    #[test]
    fn a_file_written_whole_replaces_the_old_one_and_stays_private() {
        let dir = TempDir::new("private-whole");
        let (path, fresh) = (dir.path().join("state.json"), dir.path().join("state.new"));
        write_whole(&fresh, &path, b"first").expect("written");
        write_whole(&fresh, &path, b"second").expect("written again");
        assert_eq!(fs::read(&path).expect("read"), b"second");
        assert!(look(&path).expect("there").private);
        assert!(!fresh.exists(), "nothing left beside it");
        fs::write(&fresh, b"a leftover").expect("a crash's leftover");
        assert!(write_whole(&fresh, &path, b"third").is_err(), "the caller clears a leftover first");
        assert_eq!(fs::read(&path).expect("read"), b"second", "and the old file stands");
    }

    #[test]
    fn a_log_file_is_made_private_and_written_at_its_end() {
        let dir = TempDir::new("private-append");
        let path = dir.path().join("agent.log");
        append_file(&path).expect("made").write_all(b"one\n").expect("written");
        append_file(&path).expect("opened").write_all(b"two\n").expect("written");
        assert_eq!(fs::read_to_string(&path).expect("read"), "one\ntwo\n");
        let found = look(&path).expect("there");
        assert!(found.file && found.own && found.private, "{found:?}");
        assert_eq!(append_file(&path).expect("opened").metadata().expect("read back").len(), 8, "its size can be asked, as the log does");
    }

    #[test]
    fn a_file_others_can_reach_is_seen_for_what_it_is() {
        let dir = TempDir::new("private-open");
        let path = dir.path().join("open.json");
        fs::write(&path, b"x").expect("a file");
        opened_up(&path);
        let found = look(&path).expect("there");
        assert!(found.file && found.own && !found.private, "{found:?}");
    }

    #[test]
    fn a_folder_is_made_private_a_file_is_no_folder_and_one_opened_up_is_closed_again() {
        let dir = TempDir::new("private-folder");
        let made = dir.path().join("deep").join("home");
        folder(&made).expect("made, with its parents");
        assert!(look(&made).expect("there").private);
        assert!(!look(&made).expect("there").file);
        fs::write(made.join("inside"), b"x").expect("a file inside");
        opened_up(&made);
        assert!(!look(&made).expect("there").private);
        folder(&made).expect("made again");
        assert!(look(&made).expect("there").private, "closed again");
        let file = made.join("inside");
        assert!(folder(&file).is_err(), "a file is no folder");
    }

    #[test]
    fn a_lock_held_is_refused_a_second_time_and_free_once_let_go() {
        let dir = TempDir::new("private-lock");
        let path = dir.path().join("agent.lock");
        let held = lock(&path).expect("the first takes it");
        assert!(lock(&path).is_none(), "a second, even in this process, is turned away at once");
        assert!(look(&path).expect("there").private);
        drop(held);
        assert!(lock(&path).is_some(), "free once let go");
    }

    #[test]
    fn a_lock_waited_for_is_taken_only_once_the_one_holding_it_lets_go() {
        let dir = TempDir::new("private-lock-wait");
        let path = dir.path().join("move.lock");
        let held = wait_for_lock(&path).expect("free, so taken at once");
        assert!(look(&path).expect("there").private);
        assert!(lock(&path).is_none(), "the same lock as the one that never waits");
        let (taken, taking) = std::sync::mpsc::channel();
        let waiter = {
            let path = path.clone();
            std::thread::spawn(move || {
                let second = wait_for_lock(&path).expect("taken once it is free");
                taken.send(()).expect("told");
                drop(second);
            })
        };
        assert!(taking.recv_timeout(std::time::Duration::from_millis(200)).is_err(), "a second handle of this process waits");
        drop(held);
        taking.recv_timeout(std::time::Duration::from_secs(30)).expect("and goes on as soon as the first lets go");
        waiter.join().expect("the waiter");
        assert!(lock(&path).is_some(), "free again");
    }

    #[test]
    fn a_lock_waited_for_in_a_folder_that_isnt_there_says_so() {
        let dir = TempDir::new("private-lock-none");
        let error = wait_for_lock(&dir.path().join("gone").join("move.lock")).expect_err("nowhere to make it");
        assert_eq!(error.kind(), std::io::ErrorKind::NotFound);
    }

    #[test]
    fn a_link_to_a_file_is_never_followed() {
        let dir = TempDir::new("private-link");
        let (target, link) = (dir.path().join("elsewhere"), dir.path().join("record.json"));
        fs::write(&target, b"someone's").expect("a file");
        if file_link(&target, &link).is_none() {
            eprintln!("this account can't make a file link here; folders' links are tested with a junction");
            return;
        }
        let found = look(&link).expect("the link itself");
        assert!(!found.file, "{found:?}");
        let mut text = String::new();
        let read = read_file(&link).and_then(|mut file| file.read_to_string(&mut text));
        assert!(read.is_err() || text.is_empty(), "read through a link: {text}");
        assert!(lock(&link).is_none(), "no lock through a link");
        assert!(wait_for_lock(&link).is_err(), "nor one waited for");
        assert!(new_file(&link).is_err(), "nothing made through a link");
        assert_eq!(fs::read(&target).expect("read"), b"someone's", "the file it points at is left alone");
    }

    #[test]
    fn what_someone_else_owns_is_not_this_persons() {
        let dir = TempDir::new("private-other");
        let path = dir.path().join("theirs");
        new_file(&path).expect("made");
        let found = super::system::tests::look_as_someone_else(&path);
        assert!(found.file && !found.own, "{found:?}");
    }
}
