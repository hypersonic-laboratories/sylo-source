//! Take-over and the stop chord (device-host rule 38, mac-hands.md "Hands" and "The kill switch"), as pure Rust the tests reach on every
//! system. The person's own mouse and keyboard always win: input stops with `person_active` when they used either in the last 1.5 seconds,
//! and Sylo never fights them for the pointer. Control-Option-Command-period (⌃⌥⌘.) pauses everything at once, from any app.
//!
//! What the system hears comes in two ways, and either counts. `macos::monitor` hands every mouse, scroll and key event the system's monitors
//! see to `Watch::heard`, which drops the ones that carry this launch's tag: the host's own posted events. And the HID system's idle time, which
//! only hardware moves, is read at each event the host is about to post; an idle that ended right after one of the host's own events could be
//! that event, so it doesn't count. Every time is in milliseconds, read by the caller, and a clock that goes back reads as the person being
//! there, which only ever stops input.

use super::keys::Modifiers;

/// How recently the person's own input stops Sylo's (rule 38).
pub const TAKEOVER_MS: u64 = 1500;
/// How soon after one of the host's own events an end of the HID system's idle may be that event, and so isn't taken for the person.
pub const OWN_ECHO_MS: u64 = 100;
/// The period key's virtual key code (kVK_ANSI_Period): where it sits on the keyboard, whatever the layout prints on it.
pub const PERIOD_KEY: u16 = 47;

/// The modifier bits AppKit's event flags and CoreGraphics' event flags share: Shift, Control, Option and Command.
pub const SHIFT_BIT: u64 = 1 << 17;
pub const CONTROL_BIT: u64 = 1 << 18;
pub const OPTION_BIT: u64 = 1 << 19;
pub const COMMAND_BIT: u64 = 1 << 20;

/// The four modifiers an event's flags hold. Caps Lock, Fn and the keypad's bit are not modifiers here.
pub fn modifiers_of(flags: u64) -> Modifiers {
    [(SHIFT_BIT, Modifiers::SHIFT), (CONTROL_BIT, Modifiers::CTRL), (OPTION_BIT, Modifiers::OPT), (COMMAND_BIT, Modifiers::CMD)]
        .into_iter()
        .filter(|(bit, _)| flags & bit != 0)
        .fold(Modifiers::default(), |held, (_, modifier)| held.with(modifier))
}

/// The event flags that hold `modifiers` down, for an event the host posts.
pub fn flags_of(modifiers: Modifiers) -> u64 {
    [(Modifiers::SHIFT, SHIFT_BIT), (Modifiers::CTRL, CONTROL_BIT), (Modifiers::OPT, OPTION_BIT), (Modifiers::CMD, COMMAND_BIT)]
        .into_iter()
        .filter(|(modifier, _)| modifiers.contains(*modifier))
        .fold(0, |flags, (_, bit)| flags | bit)
}

/// Whether a key press is the stop chord: the period key with Control, Option and Command held, and Shift not. Nothing else matches.
pub fn is_stop_chord(key_code: u16, modifiers: Modifiers) -> bool {
    key_code == PERIOD_KEY && modifiers == Modifiers::CTRL.with(Modifiers::OPT).with(Modifiers::CMD)
}

/// What kind of event the system's monitors heard.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Heard {
    /// The mouse moved or was dragged, a button went down or up, or something scrolled.
    Pointer,
    /// A key went down: its virtual key code and the modifiers held.
    Key { code: u16, modifiers: Modifiers },
    /// A modifier went down or up on its own.
    Modifier,
}

/// What an event the monitors heard means.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Meant {
    /// One of the host's own events: it changes nothing.
    Ours,
    /// The person's own input: Sylo's stops.
    Person,
    /// The person pressed the stop chord: everything pauses.
    Stop,
}

/// What the host knows of the person's own input: when they last touched the mouse or the keyboard, and when the host last posted.
#[derive(Clone, Debug)]
pub struct Watch {
    tag: i64,
    person: Option<u64>,
    posted: Option<u64>,
}

impl Watch {
    /// A watch for the events this launch's own tag marks. The tag is never zero, which is what an event nobody marked holds.
    pub const fn new(tag: i64) -> Self {
        Self { tag, person: None, posted: None }
    }

    /// Takes one event the monitors heard at `now`, with the user data its event source set.
    pub fn heard(&mut self, heard: Heard, user_data: i64, now: u64) -> Meant {
        if self.tag != 0 && user_data == self.tag {
            return Meant::Ours;
        }
        self.person = Some(self.person.map_or(now, |before| before.max(now)));
        match heard {
            Heard::Key { code, modifiers } if is_stop_chord(code, modifiers) => Meant::Stop,
            _ => Meant::Person,
        }
    }

    /// The host is about to post, or just posted, one of its own events at `now`.
    pub fn posted(&mut self, now: u64) {
        self.posted = Some(now);
    }

    /// Whether the person used the mouse or the keyboard in the last 1.5 seconds: an event the monitors heard, or the HID system's idle time
    /// (`hid_idle_ms`, when it could be read) ending then, unless it ended just after one of the host's own events.
    pub fn person_active(&self, now: u64, hid_idle_ms: Option<u64>) -> bool {
        let recent = |at: u64| now < at || now - at < TAKEOVER_MS;
        if self.person.is_some_and(recent) {
            return true;
        }
        let Some(idle) = hid_idle_ms else { return false };
        let at = now.saturating_sub(idle);
        let ours = self.posted.is_some_and(|posted| at >= posted && at - posted <= OWN_ECHO_MS);
        recent(at) && !ours
    }
}

#[cfg(test)]
mod tests {
    use super::{COMMAND_BIT, CONTROL_BIT, Heard, Meant, OPTION_BIT, PERIOD_KEY, SHIFT_BIT, TAKEOVER_MS, Watch, flags_of, is_stop_chord, modifiers_of};
    use crate::hands::keys::{self, Modifiers};

    const TAG: i64 = 0x5eed_0001;
    const CAPS_LOCK: u64 = 1 << 16;
    const FN: u64 = 1 << 23;

    fn chord(keys: &str) -> Modifiers {
        keys::parse(keys).expect("a chord").modifiers
    }

    #[test]
    fn only_the_chord_matches() {
        let stop = chord("ctrl+opt+cmd+.");
        assert!(is_stop_chord(PERIOD_KEY, stop));
        assert!(is_stop_chord(PERIOD_KEY, modifiers_of(CONTROL_BIT | OPTION_BIT | COMMAND_BIT | CAPS_LOCK | FN)), "Caps Lock and Fn are not modifiers");
        for held in ["cmd+.", "ctrl+cmd+.", "opt+cmd+.", "ctrl+opt+.", "ctrl+opt+shift+cmd+.", "."] {
            assert!(!is_stop_chord(PERIOD_KEY, chord(held)), "{held}");
        }
        assert!(!is_stop_chord(43, stop), "the comma key");
        assert!(!is_stop_chord(65, stop), "the keypad's decimal point");
    }

    #[test]
    fn modifiers_go_both_ways_and_nothing_else_comes_along() {
        for keys in ["a", "shift+a", "ctrl+opt+a", "ctrl+opt+shift+cmd+a", "cmd+a"] {
            let held = chord(keys);
            assert_eq!(modifiers_of(flags_of(held)), held, "{keys}");
        }
        assert_eq!(flags_of(chord("ctrl+opt+shift+cmd+a")), SHIFT_BIT | CONTROL_BIT | OPTION_BIT | COMMAND_BIT);
        assert_eq!(flags_of(chord("a")), 0);
        assert!(modifiers_of(CAPS_LOCK | FN).is_empty());
    }

    #[test]
    fn own_events_arent_the_persons() {
        let mut watch = Watch::new(TAG);
        assert_eq!(watch.heard(Heard::Pointer, TAG, 1_000), Meant::Ours);
        assert_eq!(watch.heard(Heard::Key { code: PERIOD_KEY, modifiers: chord("ctrl+opt+cmd+.") }, TAG, 1_000), Meant::Ours, "not even the chord");
        assert!(!watch.person_active(1_000, None));
        assert_eq!(watch.heard(Heard::Pointer, 0, 2_000), Meant::Person, "an event nobody marked is the person's");
        assert!(watch.person_active(2_000, None));
        assert_eq!(watch.heard(Heard::Key { code: 0, modifiers: Modifiers::default() }, TAG + 1, 2_000), Meant::Person, "another tag is not ours");
        // A watch with no tag takes every event for the person's: no event of the host's can then pass for one.
        assert_eq!(Watch::new(0).heard(Heard::Modifier, 0, 1), Meant::Person);
    }

    #[test]
    fn the_chord_stops_and_counts_as_the_person() {
        let mut watch = Watch::new(TAG);
        assert_eq!(watch.heard(Heard::Key { code: PERIOD_KEY, modifiers: chord("ctrl+opt+cmd+.") }, 0, 5_000), Meant::Stop);
        assert!(watch.person_active(5_000, None));
    }

    #[test]
    fn the_person_counts_for_a_second_and_a_half() {
        let mut watch = Watch::new(TAG);
        watch.heard(Heard::Pointer, 0, 10_000);
        assert!(watch.person_active(10_000 + TAKEOVER_MS - 1, None));
        assert!(!watch.person_active(10_000 + TAKEOVER_MS, None));
        // A clock set back counts as the person being there.
        assert!(watch.person_active(9_000, None));
        // A later event wins over an earlier one heard late.
        watch.heard(Heard::Pointer, 0, 20_000);
        watch.heard(Heard::Pointer, 0, 15_000);
        assert!(watch.person_active(20_000 + TAKEOVER_MS - 1, None));
    }

    #[test]
    fn hardware_input_counts_unless_it_is_the_hosts_own_echo() {
        let mut watch = Watch::new(TAG);
        assert!(watch.person_active(50_000, Some(200)), "the HID system saw input 0.2 s ago");
        assert!(!watch.person_active(50_000, Some(TAKEOVER_MS)), "1.5 s idle");
        assert!(!watch.person_active(50_000, None));
        watch.posted(49_950);
        assert!(!watch.person_active(50_000, Some(20)), "an idle that ended 30 ms after the host's own event");
        assert!(watch.person_active(50_000, Some(60)), "one that ended before it");
        watch.posted(49_000);
        assert!(watch.person_active(50_000, Some(20)), "one that ended long after it");
        assert!(!watch.person_active(50_000, Some(u64::MAX)), "an idle longer than the clock");
    }
}
