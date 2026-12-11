//! The writer lease (rule 124): the one place that says two programs never write a session at once.
//!
//! A session's lease is `flock(LOCK_EX | LOCK_NB)` on `s/<session>.lock`. The run's wrapper holds the locked file as its standard input (`Lease::stdin`), so
//! the kernel keeps the lease for exactly the life of the program's wrapper, including when this host ends and the run goes on. A start that writes a
//! session in place takes the lease first and `Cover` is what the start's spawn is given: there is no way to build a `Lease` but `acquire`, so no
//! spawn of a writer goes without one.
//!
//! ```compile_fail
//! // A lease is made by `acquire` alone: no other way to hold one.
//! let _ = sylo_host_core::code::shared::lease::Lease { session: String::new() };
//! ```

use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use super::{open_private, sessions_dir};
use crate::ops::is_session;

/// A session's writer lease, held until the value is dropped or the program that was given it ends.
#[derive(Debug)]
pub struct Lease {
    file: File,
    session: String,
    // The `s` folder, where the session's record is.
    folder: PathBuf,
}

/// Why a lease is not given.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LeaseError {
    /// Another process holds it: a program writes the session now.
    Busy,
    /// The id is not a session's, or the folder or file is not the person's own private place.
    Failed,
}

/// What a start that spawns a program is given: the lease of the session it writes in place, or the reason it writes none (it makes a copy under a new id,
/// or it is not a Claude Code session).
#[derive(Debug)]
pub enum Cover {
    Leased(Lease),
    Exempt(Exempt),
}

/// The starts that write no session of the person's in place.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Exempt {
    /// `--fork-session`: a copy under a new id.
    Fork,
    /// The person's Codex: a session of its own kind, never Claude Code's.
    Codex,
    /// A plain `code_start`: one prompt in a copy or a session of its own, never steered and never carried on in place.
    Unsteered,
}

impl Cover {
    /// The cover of a start, for the session it writes in place (`session`) taken from the lease folder `root` of the settings folder `config`, or none for one
    /// that makes a copy. A copy has no lease to hold; a session carried on has one or no start.
    pub fn take(root: &Path, config: &Path, session: &str, wait: Duration) -> Result<Self, LeaseError> {
        acquire(root, config, session, wait).map(Cover::Leased)
    }
}

/// Takes the lease of `session`, waiting at most `wait` for a program that is ending to let it go.
pub fn acquire(root: &Path, config: &Path, session: &str, wait: Duration) -> Result<Lease, LeaseError> {
    if !is_session(session) {
        return Err(LeaseError::Failed);
    }
    let folder = sessions_dir(root, config).map_err(|_| LeaseError::Failed)?;
    let file = open_private(&folder.join(format!("{session}.lock")), true, true).map_err(|_| LeaseError::Failed)?;
    let until = Instant::now() + wait;
    loop {
        match file.try_lock() {
            Ok(()) if !held_in_another_folder(root, &folder, session) => return Ok(Lease { file, session: session.to_owned(), folder }),
            // Held under another settings folder's name: the program that holds it writes this session's one transcript all the same, so this is as busy as its own.
            Ok(()) | Err(std::fs::TryLockError::WouldBlock) if Instant::now() < until => {
                let _ = file.unlock();
                std::thread::sleep(Duration::from_millis(10))
            }
            Ok(()) | Err(std::fs::TryLockError::WouldBlock) => return Err(LeaseError::Busy),
            Err(std::fs::TryLockError::Error(_)) => return Err(LeaseError::Failed),
        }
    }
}

/// Whether a program holds the session's lease in a folder of another settings folder under `root`. A session id names one transcript wherever the settings
/// folder is, and a program may write `~/.claude` while its host names another folder, so a lease is looked for under every folder's name, never made there.
fn held_in_another_folder(root: &Path, own: &Path, session: &str) -> bool {
    let Ok(entries) = std::fs::read_dir(root) else { return false };
    let own = own.canonicalize().unwrap_or_else(|_| own.to_path_buf());
    entries.flatten().any(|entry| {
        let folder = entry.path().join("s");
        if folder.canonicalize().is_ok_and(|real| real == own) {
            return false;
        }
        // A file that cannot be opened is no proof of a writer; one that is there and locked is.
        File::open(folder.join(format!("{session}.lock"))).is_ok_and(|file| matches!(file.try_lock(), Err(std::fs::TryLockError::WouldBlock)))
    })
}

impl Lease {
    pub fn session(&self) -> &str {
        &self.session
    }

    /// Records that `host` writes the session in place from `folder`: the one way an owner is written, so only while the lease is held (rule 124, item 3).
    pub fn set_owner(&self, host: &str, folder: &str) -> Result<(), super::index::IndexError> {
        super::index::set_owner(&self.folder, &self.session, host, folder)
    }

    /// The locked file as a program's standard input: the lease passes to the child with it, and this host's own copy is closed when the start's command is.
    pub(crate) fn stdin(self) -> io::Result<Stdio> {
        Ok(Stdio::from(self.file))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempDir;
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;

    const A: &str = "11111111-2222-4333-8444-555555555555";
    const B: &str = "aaaaaaaa-2222-4333-8444-555555555555";

    fn rig() -> (TempDir, std::path::PathBuf, std::path::PathBuf) {
        let dir = TempDir::new("lease");
        let root = dir.path().join("shared-sessions");
        let config = dir.path().join("claude");
        std::fs::create_dir_all(&config).unwrap();
        (dir, root, config)
    }

    /// The folder's name is the one Sylo RS computes (the first 16 hex characters of the SHA-256 of the settings folder's path, as given when it cannot be resolved):
    /// a drift here would give each program a lease file of its own and no lease at all.
    #[test]
    fn the_folder_name_is_the_one_sylo_rs_computes() {
        assert_eq!(super::super::cfg_name(Path::new("/nonexistent-config/x")), "489ed5e1e8f73b1a");
    }

    #[test]
    fn a_lease_held_under_another_settings_folder_blocks_the_start() {
        let (dir, root, config) = rig();
        let other = dir.path().join("proxy-config");
        std::fs::create_dir_all(&other).unwrap();
        let held = acquire(&root, &other, A, Duration::ZERO).expect("free");
        assert_eq!(acquire(&root, &config, A, Duration::ZERO).unwrap_err(), LeaseError::Busy, "another folder's lease is a writer");
        drop(held);
        acquire(&root, &config, A, Duration::from_secs(5)).expect("let go: a dead session starts as before");
    }

    #[test]
    fn lease_blocks_a_second_taker_and_a_drop_frees_it() {
        let (_dir, root, config) = rig();
        let first = acquire(&root, &config, A, Duration::ZERO).expect("free");
        assert_eq!(acquire(&root, &config, A, Duration::ZERO).unwrap_err(), LeaseError::Busy);
        // another session is its own lease
        let other = acquire(&root, &config, B, Duration::ZERO).expect("another session");
        drop(first);
        // Tests run in parallel in one process: a program spawned by another test holds a copy of the lock's descriptor between fork and exec, so the
        // lock is let go a moment after the drop, which is what `wait` is for.
        acquire(&root, &config, A, Duration::from_secs(5)).expect("let go");
        drop(other);
    }

    #[test]
    fn a_path_is_never_built_from_a_name_that_is_not_a_session() {
        let (_dir, root, config) = rig();
        for bad in ["", "../x", "11111111-2222-4333-8444-55555555555/../a", "not-a-session", "11111111-2222-4333-8444-55555555555G"] {
            assert_eq!(acquire(&root, &config, bad, Duration::ZERO).unwrap_err(), LeaseError::Failed, "{bad}");
        }
        assert!(!root.exists(), "nothing was made for a refused name");
    }

    #[test]
    fn the_folder_and_file_are_private_and_a_wider_folder_is_refused() {
        let (_dir, root, config) = rig();
        drop(acquire(&root, &config, A, Duration::ZERO).unwrap());
        let folder = sessions_dir(&root, &config).unwrap();
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&folder), 0o700);
        assert_eq!(mode(&folder.join(format!("{A}.lock"))), 0o600);
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(acquire(&root, &config, A, Duration::ZERO).unwrap_err(), LeaseError::Failed);
    }

    #[test]
    fn a_link_in_place_of_the_lease_file_is_not_followed() {
        let (dir, root, config) = rig();
        drop(acquire(&root, &config, A, Duration::ZERO).unwrap());
        let file = sessions_dir(&root, &config).unwrap().join(format!("{B}.lock"));
        let target = dir.path().join("target");
        std::fs::write(&target, "").unwrap();
        std::os::unix::fs::symlink(&target, &file).unwrap();
        assert_eq!(acquire(&root, &config, B, Duration::ZERO).unwrap_err(), LeaseError::Failed);
    }

    /// Many takers for one session at once: never more than one holds it, and every other is told Busy.
    #[test]
    fn lease_race_never_has_two_holders() {
        let (_dir, root, config) = rig();
        let holders = std::sync::atomic::AtomicUsize::new(0);
        let most = std::sync::atomic::AtomicUsize::new(0);
        let won = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..16 {
                scope.spawn(|| {
                    for _ in 0..50 {
                        if let Ok(lease) = acquire(&root, &config, A, Duration::ZERO) {
                            let now = holders.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
                            most.fetch_max(now, std::sync::atomic::Ordering::SeqCst);
                            won.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                            std::thread::yield_now();
                            holders.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
                            drop(lease);
                        }
                    }
                });
            }
        });
        assert_eq!(most.load(std::sync::atomic::Ordering::SeqCst), 1, "two held it at once");
        assert!(won.load(std::sync::atomic::Ordering::SeqCst) > 0);
    }

    /// The child holds the lease after this process's own copy is closed, and a second taker is refused until the child ends.
    #[test]
    fn lease_outlives_the_host() {
        let (_dir, root, config) = rig();
        let lease = acquire(&root, &config, A, Duration::ZERO).unwrap();
        let mut child = Command::new("/bin/sh").arg("-c").arg("exec /bin/sleep 30").stdin(lease.stdin().unwrap()).spawn().expect("spawned");
        // the host's copy was closed with the command: only the child holds it
        assert_eq!(acquire(&root, &config, A, Duration::ZERO).unwrap_err(), LeaseError::Busy, "the child holds it");
        child.kill().expect("killed");
        child.wait().expect("waited");
        acquire(&root, &config, A, Duration::from_secs(2)).expect("the child's end let it go");
    }
}
