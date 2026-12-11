//! The Mac's one place: an exclusive lock on a file in the app's data folder, held for the whole run. Launch Services keeps one instance only
//! for a plain open; `open -n`, which a restart into an update uses, starts a second whatever runs, so the lock is what keeps two from living at
//! once. The system drops it with the process, so a crash leaves none.

use std::fs::{File, OpenOptions};
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Marks a run that an earlier run of the app started on purpose (an update, a permission's restart): it waits for that run to end.
pub const RELAUNCHED: &str = "--relaunched";
/// How long a relaunched run waits for the run before it to let go: its exit saves and closes things, but a minute is a run that is stuck.
const HANDOFF: Duration = Duration::from_secs(60);
const STEP: Duration = Duration::from_millis(100);

/// What a launch does about the place, given whether another run holds it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Handoff {
    /// Nothing holds it: this run takes it.
    Take,
    /// An earlier run that is ending holds it: look again.
    Wait,
    /// Another run lives on: this launch ends.
    GiveUp,
}

/// The decision, apart from the lock. A run that was started on purpose by the one holding the place waits for it to end, up to `HANDOFF`;
/// any other launch, or one that has waited out, never runs beside it.
pub fn handoff(held_elsewhere: bool, relaunched: bool, waited: Duration) -> Handoff {
    match (held_elsewhere, relaunched) {
        (false, _) => Handoff::Take,
        (true, true) if waited < HANDOFF => Handoff::Wait,
        (true, _) => Handoff::GiveUp,
    }
}

/// Whether `args` (the program's own first) mark a run started on purpose by the one before it.
pub fn relaunched<T: AsRef<std::ffi::OsStr>>(args: impl IntoIterator<Item = T>) -> bool {
    args.into_iter().skip(1).any(|arg| arg.as_ref() == RELAUNCHED)
}

/// The lock this run holds.
static HELD: Mutex<Option<File>> = Mutex::new(None);

/// Takes the lock at `path` as `handoff` says, looking every `STEP`. `None` when the file can't be made (then the run goes on alone, as
/// anywhere the place can't be held), `Some(false)` when another run lives on, `Some(true)` when this one holds it.
pub fn take(path: &Path, relaunched: bool, mut sleep: impl FnMut(Duration)) -> Option<bool> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).ok()?;
    }
    let file = OpenOptions::new().create(true).truncate(false).write(true).open(path).ok()?;
    let started = Instant::now();
    loop {
        let held_elsewhere = match file.try_lock() {
            Ok(()) => false,
            Err(std::fs::TryLockError::WouldBlock) => true,
            Err(std::fs::TryLockError::Error(_)) => return None,
        };
        match handoff(held_elsewhere, relaunched, started.elapsed()) {
            Handoff::Take => {
                *HELD.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(file);
                return Some(true);
            }
            Handoff::Wait => sleep(STEP),
            Handoff::GiveUp => return Some(false),
        }
    }
}

/// The run lets go of the place, as it ends itself to start again by another way than `open`.
pub fn leaving() {
    *HELD.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = None;
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{HANDOFF, Handoff, handoff, relaunched};

    #[test]
    fn a_free_place_is_taken_by_anyone() {
        assert_eq!(handoff(false, false, Duration::ZERO), Handoff::Take);
        assert_eq!(handoff(false, true, Duration::ZERO), Handoff::Take);
    }

    #[test]
    fn a_second_launch_never_runs_beside_the_first() {
        assert_eq!(handoff(true, false, Duration::ZERO), Handoff::GiveUp);
        assert_eq!(handoff(true, false, HANDOFF * 2), Handoff::GiveUp);
    }

    #[test]
    fn a_relaunched_run_waits_for_the_one_before_it_to_end() {
        assert_eq!(handoff(true, true, Duration::ZERO), Handoff::Wait);
        assert_eq!(handoff(true, true, HANDOFF - Duration::from_millis(1)), Handoff::Wait);
        assert_eq!(handoff(true, true, HANDOFF), Handoff::GiveUp, "a run stuck for a minute is not run beside");
    }

    #[test]
    fn the_flag_is_an_argument_of_its_own() {
        assert!(relaunched(["sylo-desktop", "--login", "--relaunched"]));
        assert!(!relaunched(["sylo-desktop", "--login"]));
        assert!(!relaunched(["--relaunched"]), "the program's own path is not an argument");
    }

    #[test]
    fn the_lock_is_held_to_the_end_and_handed_on() {
        let dir = std::env::temp_dir().join(format!("sylo-instance-{}", std::process::id()));
        let path = dir.join("instance.lock");
        // The first takes it; a plain second launch gives up; a relaunched one waits, and takes it when the first lets go.
        assert_eq!(super::take(&path, false, |_| {}), Some(true));
        assert_eq!(super::take(&path, false, |_| {}), Some(false));
        let mut looks = 0;
        let handed = super::take(&path, true, |_| {
            looks += 1;
            if looks == 3 {
                super::leaving();
            }
        });
        assert_eq!(handed, Some(true));
        assert!(looks >= 3);
        super::leaving();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
