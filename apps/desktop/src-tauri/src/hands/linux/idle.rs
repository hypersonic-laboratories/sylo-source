//! How long the person has left the computer alone, and whether an input is theirs. Pure: `Tracker` turns samples of the pointer and the
//! keyboard (the fallback when the X server's screen saver extension isn't there) into an idle time, and `person_active` tells the
//! person's input from the hands' own, which XTEST makes look the same to the X server.

/// What one look at the input devices saw: the pointer's place and the buttons and modifiers held, and a hash of the keyboard's key map
/// (which keys are down).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Sample {
    pub pointer: (i32, i32),
    pub buttons: u32,
    pub keys: u64,
}

/// Idle time from polled samples: the time of the last change between two samples.
#[derive(Debug, Default)]
pub struct Tracker {
    last: Option<Sample>,
    changed_at: u64,
}

impl Tracker {
    /// Takes the sample seen at `now` (milliseconds on one clock) and gives how long nothing has changed. The first sample counts as a change:
    /// nothing is known of before it, so a first look reports 0 rather than a long idle that was never seen.
    pub fn observe(&mut self, now: u64, sample: Sample) -> u64 {
        if self.last != Some(sample) {
            self.last = Some(sample);
            self.changed_at = now;
        }
        now.saturating_sub(self.changed_at)
    }
}

/// How close to an event of the hands' own an input may be and still be taken as that event's: the X server and the poll don't agree on the
/// millisecond.
pub const OWN_SLACK_MS: u64 = 120;

/// Whether the person used the computer within `window_ms`, given the time now, how long the system says it has been idle, and when the hands
/// last posted an event (`None` if never). An input that came after the hands' last one, past the slack, is the person's; one that is within
/// the slack of it is the hands' own.
pub fn person_active(now: u64, idle_ms: u64, last_own: Option<u64>, window_ms: u64) -> bool {
    if idle_ms >= window_ms {
        return false;
    }
    let last_input = now.saturating_sub(idle_ms);
    match last_own {
        Some(own) => last_input > own.saturating_add(OWN_SLACK_MS),
        None => true,
    }
}

#[cfg(test)]
mod tests {
    use super::{Sample, Tracker, person_active};

    const S: Sample = Sample { pointer: (10, 10), buttons: 0, keys: 0 };

    #[test]
    fn idle_grows_until_a_sample_changes() {
        let mut tracker = Tracker::default();
        assert_eq!(tracker.observe(1_000, S), 0, "the first look counts as a change");
        assert_eq!(tracker.observe(1_500, S), 500);
        assert_eq!(tracker.observe(2_000, Sample { pointer: (11, 10), ..S }), 0, "the pointer moved");
        assert_eq!(tracker.observe(2_300, Sample { pointer: (11, 10), ..S }), 300);
        assert_eq!(tracker.observe(2_400, Sample { keys: 7, pointer: (11, 10), ..S }), 0, "a key went down");
        assert_eq!(tracker.observe(100, Sample { keys: 7, pointer: (11, 10), ..S }), 0, "a clock that went back never underflows");
    }

    #[test]
    fn the_hands_own_events_are_not_the_persons() {
        // Nothing within the window: the person is away.
        assert!(!person_active(10_000, 5_000, None, 1_500));
        // Input a moment ago and the hands never posted: the person's.
        assert!(person_active(10_000, 300, None, 1_500));
        // The hands posted at 9_800; the system saw input at 9_790..9_900: that is the hands'.
        assert!(!person_active(10_000, 150, Some(9_800), 1_500));
        // Input at 9_950 after the hands' last event at 9_500: the person's.
        assert!(person_active(10_000, 50, Some(9_500), 1_500));
    }
}
