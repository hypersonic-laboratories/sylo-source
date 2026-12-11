//! Which gates this build of the host keeps. The host's own security gates (the hourly counts of sends and Trash moves, the cooldown after three Noes,
//! the 30-minute task grant, the floors a mail, messaging, browser or terminal app raises) are on in every build but the staging channel's, which
//! turns them off so the owner can work without them while the product is built. The choice is made when the host is compiled, from the channel
//! the build names (`SYLO_UPDATE_CHANNEL`, which `tools/ci/rust.sh desktop build --channel` sets and refuses from anywhere else), and nothing the
//! server, a file or a call says can change it: a build with no channel, an unknown one or production's keeps every gate.
//!
//! The host's tests and any build with the `test-support` feature always keep every gate, whatever the channel, so the rules they check are the
//! production ones; the staging behaviour is tested through the `*_for` functions and the explicit constructors that take the answer.

/// The channel whose builds turn the gates off.
pub const STAGING: &str = "staging";

/// What this build was made for, as `SYLO_UPDATE_CHANNEL` said when it was compiled.
pub const fn channel() -> Option<&'static str> {
    option_env!("SYLO_UPDATE_CHANNEL")
}

/// Whether a build of `channel` turns the gates off: only the staging channel's does.
pub fn gates_off_for(channel: Option<&str>) -> bool {
    channel == Some(STAGING)
}

/// Whether this build turns the gates off.
pub fn gates_off() -> bool {
    !cfg!(any(test, feature = "test-support")) && gates_off_for(channel())
}

#[cfg(test)]
mod tests {
    use super::{channel, gates_off, gates_off_for};

    #[test]
    fn only_the_staging_channel_turns_the_gates_off() {
        assert!(gates_off_for(Some("staging")));
        for other in [None, Some("production"), Some(""), Some("Staging"), Some("staging "), Some("staging-2"), Some("dev"), Some("unknown")] {
            assert!(!gates_off_for(other), "{other:?} keeps every gate");
        }
    }

    #[test]
    fn a_test_build_keeps_every_gate_whatever_its_channel() {
        let _ = channel();
        assert!(!gates_off());
    }
}
