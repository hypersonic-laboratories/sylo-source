//! The Mac's side of `power`, with the host's own hold (`hands::macos::power`): one `caffeinate -s -w <agent>` while the agent supervises the runtime, which
//! the system honours only on AC power.

use crate::hands::Plugged;

/// The hold while the agent hosts.
#[derive(Default)]
pub struct Hosting(Plugged);

impl Hosting {
    /// Holds the Mac awake while `hosting`, and lets it sleep again when not.
    pub fn set(&self, hosting: bool) {
        self.0.set(hosting);
    }
}

#[cfg(test)]
mod tests {
    use super::Hosting;

    #[test]
    fn the_mac_is_held_awake_while_hosting_and_released_on_stop() {
        let hosting = Hosting::default();
        assert!(!hosting.0.is_holding());
        hosting.set(true);
        hosting.set(true);
        assert!(hosting.0.is_holding(), "caffeinate -s runs for the agent");
        hosting.set(false);
        assert!(!hosting.0.is_holding(), "and is gone once it stops hosting");
    }
}
