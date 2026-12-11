//! The one budget of a check: how much work reading a file may take, and how long, shared by every part of it. A file is read by walking its bytes
//! (zip entries, PNG chunks, PDF objects) and inflating what is packed, and a small file can ask for a great deal of either; so everything that
//! scans, inflates or builds output from a file's bytes charges this budget first, and a file that runs it out is refused whole, in plain words,
//! rather than being read for as long as it asks. The same budget watches the clock and the person's Pause: the host's call has 20 seconds and a
//! Pause must stop the read, so neither is left to the parsers.

use std::cell::Cell;
use std::time::{Duration, Instant};

use super::Unreadable;

/// The work one file may cost: bytes scanned, inflated or built, all counted the same. A phone's 4 MiB file is a few million of these; 512 Mi is
/// a few seconds of the slowest parsing here; the clock is the limit that matters, and this one bounds what it can build.
pub const WORK: usize = 512 << 20;
/// The longest one file may take, whatever the call's budget says: the call has 20 seconds, and a file is not worth the whole of them.
// The test build's worker is a loaded host's too: its clocks are ceilings for a worker that hangs, so a file that asks for too much is refused at the memory cap
// the tests name and not at a clock that a busy machine reaches first.
pub const TIME: Duration = if cfg!(test) { Duration::from_secs(120) } else { Duration::from_secs(10) };

/// The work left, the moment the check ends, and whether the person's Pause or the call's budget has said stop.
pub struct Budget<'a> {
    left: Cell<usize>,
    since_look: Cell<usize>,
    until: Instant,
    stop: &'a dyn Fn() -> bool,
    stopped: Cell<bool>,
    failed: Cell<bool>,
}

/// How much work is done between two looks at the clock and at the call: a look costs more than a byte scanned.
const LOOK_EVERY: usize = 256 << 10;

impl<'a> Budget<'a> {
    /// A budget of `work` units and `time`, which also ends when `stop` says so.
    pub fn new(work: usize, time: Duration, stop: &'a dyn Fn() -> bool) -> Self {
        Self { left: Cell::new(work), since_look: Cell::new(0), until: Instant::now() + time, stop, stopped: Cell::new(false), failed: Cell::new(false) }
    }

    /// The default budget of a file's check, ended by `stop`.
    pub fn of(stop: &'a dyn Fn() -> bool) -> Self {
        Self::new(WORK, TIME, stop)
    }

    /// Spends `units` of work; the check is over when there is none left, the time is up, or the host was told to stop.
    pub fn charge(&self, units: usize) -> Result<(), Unreadable> {
        let Some(left) = self.left.get().checked_sub(units) else {
            self.left.set(0);
            self.failed.set(true);
            return Err(Unreadable);
        };
        self.left.set(left);
        let since = self.since_look.get() + units;
        if since >= LOOK_EVERY {
            self.since_look.set(0);
            self.look()?;
        } else {
            self.since_look.set(since);
        }
        Ok(())
    }

    /// Looks at the clock and the call now.
    pub fn look(&self) -> Result<(), Unreadable> {
        if self.failed.get() {
            return Err(Unreadable);
        }
        if (self.stop)() {
            self.stopped.set(true);
            self.failed.set(true);
            return Err(Unreadable);
        }
        if Instant::now() >= self.until {
            self.failed.set(true);
            return Err(Unreadable);
        }
        Ok(())
    }

    /// Whether the budget has run out, the time is up or a stop was said: once it has, it stays so.
    pub fn failed(&self) -> bool {
        self.failed.get()
    }

    /// Fails if the budget has already failed, for a loop that cannot return an error where it spends (an iterator that ends when the budget does).
    pub fn check(&self) -> Result<(), Unreadable> {
        if self.failed.get() { Err(Unreadable) } else { Ok(()) }
    }

    /// Whether the check ended because the Pause or the call's budget said stop (and not because the file asked too much).
    pub fn was_stopped(&self) -> bool {
        self.stopped.get()
    }
}

#[cfg(test)]
mod tests {
    use super::{Budget, Duration};

    #[test]
    fn work_runs_out_and_a_stop_is_told_apart_from_it() {
        let never = || false;
        let budget = Budget::new(100, Duration::from_secs(60), &never);
        assert!(budget.charge(60).is_ok() && budget.charge(40).is_ok());
        assert!(budget.charge(1).is_err() && !budget.was_stopped());
        let stop = || true;
        let budget = Budget::new(1 << 30, Duration::from_secs(60), &stop);
        assert!(budget.charge(1).is_ok(), "a look is made every so often");
        assert!(budget.charge(1 << 20).is_err() && budget.was_stopped());
        assert!(Budget::new(10, Duration::ZERO, &never).look().is_err(), "out of time");
    }
}
