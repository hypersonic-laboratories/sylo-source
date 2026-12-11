//! What VoiceOver, Switch Control and the other assistive apps hear of the host's own native views: labels and roles where AppKit's own say
//! too little, an announcement for what shows without taking the keyboard (the Ask, the overlay), and whether VoiceOver or Switch Control
//! is on now (the system's two answers, and the person's flags for the others), which the Ask's yes button asks before it takes their press (`gate::Reached`).

#![allow(unsafe_code)]

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{MainThreadMarker, msg_send};
use objc2_app_kit::{NSApplication, NSWorkspace};
use objc2_foundation::{NSDictionary, NSString};

/// AppKit's NSAccessibilityPriorityHigh: spoken at once, over what the reader was saying.
const PRIORITY_HIGH: isize = 90;
/// AppKit's NSAccessibilityStaticTextRole: words to read, not a field to edit.
pub const STATIC_TEXT: &str = "AXStaticText";

// SAFETY: AppKit's declarations, as NSAccessibility.h and NSAccessibilityConstants.h give them: the function takes an element, a
// notification's name and a dictionary of its details (or nil) and keeps none of them past the call; the three are constant strings AppKit
// owns for the life of the process.
#[link(name = "AppKit", kind = "framework")]
unsafe extern "C" {
    fn NSAccessibilityPostNotificationWithUserInfo(element: &AnyObject, notification: &NSString, info: Option<&NSDictionary<NSString, AnyObject>>);
    static NSAccessibilityAnnouncementRequestedNotification: &'static NSString;
    static NSAccessibilityAnnouncementKey: &'static NSString;
    static NSAccessibilityPriorityKey: &'static NSString;
}

/// The person's own settings that say an assistive feature besides VoiceOver and Switch Control is on, as (domain, key): Voice Control
/// (`CommandAndControlEnabled`), Dwell Control and Mouse Keys. Any one set means a person may be answering through it.
const SETTINGS: [(&str, &str); 3] =
    [("com.apple.Accessibility", "CommandAndControlEnabled"), ("com.apple.universalaccess", "dwellEnabled"), ("com.apple.universalaccess", "mouseDriver")];

// SAFETY: CoreFoundation's declaration, as CFPreferences.h gives it: a key and an application id (both CFStrings, which NSString is) and a
// pointer to a Boolean that may be null give the value as a Boolean, false when there is none; none is kept past the call.
#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFPreferencesGetAppBooleanValue(key: &NSString, application: &NSString, valid: *mut u8) -> u8;
}

fn setting_is_on(domain: &str, key: &str) -> bool {
    // SAFETY: both strings are live NSStrings for the call, and a null `valid` is allowed.
    unsafe { CFPreferencesGetAppBooleanValue(&NSString::from_str(key), &NSString::from_str(domain), std::ptr::null_mut()) != 0 }
}

/// Whether any of `SETTINGS` is on, as `read` (domain, then key) says.
fn any_setting(read: impl Fn(&str, &str) -> bool) -> bool {
    SETTINGS.iter().any(|(domain, key)| read(domain, key))
}

/// Whether an assistive feature is on now, as the person's settings say: VoiceOver and Switch Control as the system answers
/// (`NSWorkspace`), Voice Control, Dwell Control and Mouse Keys by their flags. Read at the moment it matters, never kept. These are
/// settings, not proof: a program of the same user can write them (measured), so this stops a program that doesn't, and not one that does.
/// A running process says nothing: any program can start the system's assistive apps on demand.
pub fn assistive_running() -> bool {
    let workspace = NSWorkspace::sharedWorkspace();
    // SAFETY: -[NSWorkspace isVoiceOverEnabled] and -[NSWorkspace isSwitchControlEnabled] take nothing and give a BOOL.
    let by_the_system = unsafe {
        let voice_over: bool = msg_send![&workspace, isVoiceOverEnabled];
        let switch_control: bool = msg_send![&workspace, isSwitchControlEnabled];
        voice_over || switch_control
    };
    by_the_system || any_setting(setting_is_on)
}

/// What an assistive app says for `element`, a view or a cell, in place of what AppKit would make up.
pub fn label(element: &AnyObject, text: &str) {
    // SAFETY: -[NSObject(NSAccessibility) setAccessibilityLabel:] takes a string, which it copies.
    unsafe { msg_send![element, setAccessibilityLabel: &*NSString::from_str(text)] }
}

/// What kind of thing an assistive app says `element` is, by AppKit's name for the role.
pub fn role(element: &AnyObject, role: &str) {
    // SAFETY: -[NSObject(NSAccessibility) setAccessibilityRole:] takes a role's name, a string, which it copies.
    unsafe { msg_send![element, setAccessibilityRole: &*NSString::from_str(role)] }
}

/// Leaves `element` out of what assistive apps read: a picture that only repeats what the words beside it say.
pub fn decorative(element: &AnyObject) {
    // SAFETY: -[NSObject(NSAccessibility) setAccessibilityElement:] takes a BOOL.
    unsafe { msg_send![element, setAccessibilityElement: false] }
}

/// Has VoiceOver say `text` now, over what it was reading: for something that shows without taking the keyboard, which it wouldn't otherwise
/// notice. Nothing is said when no assistive app runs.
pub fn announce(main: MainThreadMarker, text: &str) {
    let Some(numbers) = AnyClass::get(c"NSNumber") else {
        return;
    };
    let app = NSApplication::sharedApplication(main);
    let said = NSString::from_str(text);
    // SAFETY: +[NSNumber numberWithInteger:] takes an NSInteger and gives a number. The three constants are AppKit's own strings, and the
    // notification is posted on the main thread, as AppKit asks, for the app itself, which outlives the call.
    unsafe {
        let priority: Option<Retained<AnyObject>> = msg_send![numbers, numberWithInteger: PRIORITY_HIGH];
        let Some(priority) = priority else { return };
        let info = NSDictionary::<NSString, AnyObject>::from_slices(
            &[NSAccessibilityAnnouncementKey, NSAccessibilityPriorityKey],
            &[&*said as &AnyObject, &*priority],
        );
        NSAccessibilityPostNotificationWithUserInfo(&app, NSAccessibilityAnnouncementRequestedNotification, Some(&info));
    }
}

#[cfg(test)]
mod tests {
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::sel;

    use super::{
        NSAccessibilityAnnouncementKey, NSAccessibilityAnnouncementRequestedNotification, NSAccessibilityPriorityKey, SETTINGS, any_setting, assistive_running,
        setting_is_on,
    };

    // The messages this module sends by hand, checked against what AppKit itself declares for them.
    #[test]
    fn messages_sent_by_hand_are_as_appkit_declares_them() {
        let class = |name| AnyClass::get(name).expect("an AppKit class");
        for selector in [sel!(isVoiceOverEnabled), sel!(isSwitchControlEnabled)] {
            class(c"NSWorkspace").verify_sel::<(), Bool>(selector).expect("NSWorkspace's assistive apps");
        }
        for view in [c"NSView", c"NSTextView", c"NSImageView", c"NSButtonCell", c"NSPanel"] {
            class(view).verify_sel::<(*mut AnyObject,), ()>(sel!(setAccessibilityLabel:)).expect("setAccessibilityLabel:");
            class(view).verify_sel::<(*mut AnyObject,), ()>(sel!(setAccessibilityRole:)).expect("setAccessibilityRole:");
            class(view).verify_sel::<(Bool,), ()>(sel!(setAccessibilityElement:)).expect("setAccessibilityElement:");
        }
        class(c"NSNumber").metaclass().verify_sel::<(isize,), *mut AnyObject>(sel!(numberWithInteger:)).expect("numberWithInteger:");
    }

    #[test]
    fn the_announcement_is_appkit_s_own_and_the_assistive_check_reads() {
        // SAFETY: AppKit's constant strings, which live for the process.
        let names = unsafe { (NSAccessibilityAnnouncementRequestedNotification, NSAccessibilityAnnouncementKey, NSAccessibilityPriorityKey) };
        assert_eq!(
            (names.0.to_string(), names.1.to_string(), names.2.to_string()),
            (String::from("AXAnnouncementRequested"), String::from("AXAnnouncementKey"), String::from("AXPriorityKey"))
        );
        // On a build machine neither runs; either way the answer comes back without asking anything of the person.
        let _ = assistive_running();
    }

    #[test]
    fn the_flags_of_voice_control_dwell_control_and_mouse_keys_say_an_assistive_feature_is_on() {
        for (domain, key) in SETTINGS {
            assert!(any_setting(|d, k| d == domain && k == key), "{domain} {key} alone");
        }
        assert!(!any_setting(|_, _| false), "none set");
        assert!(!setting_is_on("im.sylo.test.no-such-domain", "NoSuchKey"), "a flag nobody set is off");
    }
}
