//! When a computer that hosts may install an update by itself: a quiet moment, at any hour (a build that waited for a night was always a day
//! behind, and a window the person opens by hand is no help on a computer nobody keeps an eye on). All of these at once:
//!
//! - **Nobody at this computer:** no keyboard or mouse input for 15 minutes (the system's own idle time, on a PC the session's). Its own window
//!   is connected to your Sylo like any device, and a Mac's stays so from the tray all night, so it is this, not its connection, that says
//!   whether someone is here.
//! - **Nobody elsewhere:** no other device has a channel open to your Sylo, as the runtime counts them (home spec, rule 48).
//! - **Nothing working:** no run in flight, as the runtime counts them.
//!
//! What the runtime can't answer (its object not started, an older runtime) is never quiet. The person's switch ("Update automatically")
//! turns the quiet moment off; it never stops an update the relay asks for or one the person presses Restart for.

use std::time::Duration;

/// How long nobody has touched this Mac.
pub const NOBODY_HERE: Duration = Duration::from_secs(15 * 60);

/// What the runtime says is under way (home spec, rule 48).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Activity {
    /// Channels open from devices other than this Mac.
    pub devices: u32,
    /// Runs your Sylo is working on now.
    pub runs: u32,
    /// The relay's last answer to the runtime's tunnel was `update_needed` (rule 5).
    pub update_needed: bool,
}

/// One look at the Mac.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Moment {
    /// How long since the last keyboard or mouse input, when the system says.
    pub idle: Option<Duration>,
    /// What the runtime said, when it answered.
    pub activity: Option<Activity>,
}

/// Whether `moment` is a quiet one.
pub fn quiet_hour(moment: &Moment) -> bool {
    let nobody_here = moment.idle.is_some_and(|idle| idle >= NOBODY_HERE);
    let nothing_on = moment.activity.is_some_and(|activity| activity.devices == 0 && activity.runs == 0);
    nobody_here && nothing_on
}

/// How long since the last keyboard or mouse input on this computer.
pub fn idle() -> Option<Duration> {
    crate::hands::hid_idle_ms().map(Duration::from_millis)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{Activity, Moment, NOBODY_HERE, quiet_hour};

    const QUIET: Moment = Moment { idle: Some(Duration::from_secs(3600)), activity: Some(Activity { devices: 0, runs: 0, update_needed: false }) };

    #[test]
    fn a_quiet_moment_is_any_hour_with_nobody_here_or_elsewhere_and_nothing_working() {
        assert!(quiet_hour(&QUIET));
        assert!(quiet_hour(&Moment { idle: Some(NOBODY_HERE), ..QUIET }));
    }

    #[test]
    fn a_person_connected_holds_it() {
        assert!(!quiet_hour(&Moment { activity: Some(Activity { devices: 1, ..Activity::default() }), ..QUIET }), "a phone's channel open");
        assert!(!quiet_hour(&Moment { idle: Some(Duration::from_secs(60)), ..QUIET }), "someone at this Mac a minute ago");
        assert!(!quiet_hour(&Moment { idle: None, ..QUIET }), "the system didn't say");
    }

    #[test]
    fn a_run_in_flight_holds_it() {
        assert!(!quiet_hour(&Moment { activity: Some(Activity { runs: 1, ..Activity::default() }), ..QUIET }));
        assert!(!quiet_hour(&Moment { activity: None, ..QUIET }), "a runtime that doesn't answer is never quiet");
    }
}
