//! What the Mac's power and session tell the host, and what the host asks of them. Sleep and wake come from NSWorkspace, and the
//! screen's lock from the notifications the login window posts to every app; each is passed to the driver, which decides what follows.
//! While a call runs the Mac is kept from falling asleep idle (`caffeinate -i`, which ends with the app), and the app isn't put to rest in the
//! background for its whole life (`stay_responsive`, so setup isn't frozen behind other windows; the hold while linked is covered by it).
//! With the person's "Keep this Mac awake while it's plugged in" (`awake`), the Mac is kept from sleeping at all while it is linked and not
//! paused (`caffeinate -s`, which the system honours only on AC power, and which ends with the app too).

#![allow(unsafe_code)]

use std::cell::RefCell;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, PoisonError};

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{
    NSWorkspace, NSWorkspaceDidWakeNotification, NSWorkspaceSessionDidBecomeActiveNotification, NSWorkspaceSessionDidResignActiveNotification,
    NSWorkspaceWillSleepNotification,
};
use objc2_foundation::{NSActivityOptions, NSDistributedNotificationCenter, NSProcessInfo, NSString};
use tauri::AppHandle;

use super::super::driver::{Driver, Event};

/// What the login window posts when the screen locks and unlocks.
const SCREEN_LOCKED: &str = "com.apple.screenIsLocked";
const SCREEN_UNLOCKED: &str = "com.apple.screenIsUnlocked";
const CAFFEINATE: &str = "/usr/bin/caffeinate";

thread_local! {
    // The observer, which a notification center doesn't keep: it lives on the main thread for as long as the app runs.
    static WATCHING: RefCell<Option<Retained<Observer>>> = const { RefCell::new(None) };
}

define_class!(
    // SAFETY: NSObject asks nothing of a subclass, the class is used on the main thread alone, and it has no Drop of its own.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "SyloHandsPower"]
    #[ivars = Driver]
    struct Observer;

    impl Observer {
        #[unsafe(method(slept:))]
        fn slept(&self, _notification: Option<&AnyObject>) {
            self.ivars().send(Event::Sleep);
        }

        #[unsafe(method(woke:))]
        fn woke(&self, _notification: Option<&AnyObject>) {
            self.ivars().send(Event::Wake);
        }

        // The screen locked or unlocked, or the session went to another person and came back: the host reads how it stands again.
        #[unsafe(method(moved:))]
        fn moved(&self, _notification: Option<&AnyObject>) {
            self.ivars().send(Event::Status);
        }
    }
);

/// Tells `driver` when the Mac sleeps and wakes, and when its screen locks or unlocks, for as long as the app runs. False when the main
/// thread couldn't be reached, in which case the host learns of a lock at its next ping, and of a sleep when its socket drops.
pub fn watch(handle: &AppHandle, driver: Driver) -> bool {
    super::on_main(handle, move |main| {
        let observer = observer(main, driver);
        let workspace = NSWorkspace::sharedWorkspace().notificationCenter();
        // SAFETY: the observer implements each selector with one object argument, as a notification's observer must, and is kept for
        // the app's life in WATCHING, so the center never calls an observer that is gone. The names are AppKit's own.
        unsafe {
            workspace.addObserver_selector_name_object(&observer, sel!(slept:), Some(NSWorkspaceWillSleepNotification), None);
            workspace.addObserver_selector_name_object(&observer, sel!(woke:), Some(NSWorkspaceDidWakeNotification), None);
            workspace.addObserver_selector_name_object(&observer, sel!(moved:), Some(NSWorkspaceSessionDidResignActiveNotification), None);
            workspace.addObserver_selector_name_object(&observer, sel!(moved:), Some(NSWorkspaceSessionDidBecomeActiveNotification), None);
        }
        let everywhere = NSDistributedNotificationCenter::defaultCenter();
        for name in [SCREEN_LOCKED, SCREEN_UNLOCKED] {
            // SAFETY: as above; the name is text, and only its arrival is read, never what it carries.
            unsafe { everywhere.addObserver_selector_name_object(&observer, sel!(moved:), Some(&NSString::from_str(name)), None) };
        }
        WATCHING.with(|watching| watching.replace(Some(observer)));
        Some(())
    })
    .is_some()
}

fn observer(main: MainThreadMarker, driver: Driver) -> Retained<Observer> {
    let this = Observer::alloc(main).set_ivars(driver);
    // SAFETY: NSObject's own `init`, on an object just allocated with its ivars set.
    unsafe { msg_send![super(this), init] }
}

// One `caffeinate <flag> -w <this app>` held while `on`, ended when not, and ending by itself if the app does.
fn hold(keeping: &Mutex<Option<Child>>, flag: &str, on: bool) {
    let mut keeping = keeping.lock().unwrap_or_else(PoisonError::into_inner);
    if on && keeping.is_none() {
        let app = std::process::id().to_string();
        let mut command = Command::new(CAFFEINATE);
        command.args([flag, "-w", app.as_str()]).env_clear().stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        *keeping = command.spawn().ok();
    } else if !on && let Some(mut child) = keeping.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Keeps the Mac from falling asleep idle while a call runs: one `caffeinate -i -w <this app>`, ended when no call runs, and ending by
/// itself if the app does. The display may still sleep and the screen may still lock.
#[derive(Default)]
pub struct Awake(Mutex<Option<Child>>);

impl Awake {
    pub fn set(&self, working: bool) {
        hold(&self.0, "-i", working);
    }

    /// Whether a process of this host's is keeping the Mac awake.
    #[cfg(test)]
    fn is_keeping(&self) -> bool {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).as_mut().is_some_and(|child| matches!(child.try_wait(), Ok(None)))
    }
}

impl Drop for Awake {
    fn drop(&mut self) {
        self.set(false);
    }
}

/// Keeps the Mac from sleeping while it is plugged in, as the person's setting asks, while it is linked and not paused: one
/// `caffeinate -s -w <this app>`. The system honours `-s` only on AC power, so on battery the Mac sleeps as it always does; the display may
/// still sleep and the screen may still lock.
#[derive(Default)]
pub struct Plugged(Mutex<Option<Child>>);

impl Plugged {
    pub fn set(&self, hold_it: bool) {
        hold(&self.0, "-s", hold_it);
    }

    /// Whether a process of this host's is holding the Mac awake.
    #[cfg(test)]
    pub(crate) fn is_holding(&self) -> bool {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).as_mut().is_some_and(|child| matches!(child.try_wait(), Ok(None)))
    }
}

impl Drop for Plugged {
    fn drop(&mut self) {
        self.set(false);
    }
}

/// An activity NSProcessInfo was told of, which it takes back to end.
struct Activity(Retained<ProtocolObject<dyn NSObjectProtocol>>);

// SAFETY: the token is opaque: this code only hands it back to NSProcessInfo, whose methods may be called from any thread.
unsafe impl Send for Activity {}

/// Keeps the system from putting the app to rest for the whole of its life, linked or not. The window is often behind others, on another desktop
/// or still showing setup when the app is in the background, and App Nap would hold the page's timers, drawing and Accessibility tree back until
/// a key arrives: setup would look frozen and read as empty to VoiceOver. The Mac may still sleep when idle. Held once; the system takes it back
/// when the app quits.
pub fn stay_responsive() {
    static HELD: std::sync::Once = std::sync::Once::new();
    HELD.call_once(|| {
        let reason = NSString::from_str("Sylo's window and the link to this Mac stay responsive in the background");
        let token = NSProcessInfo::processInfo().beginActivityWithOptions_reason(NSActivityOptions::UserInitiatedAllowingIdleSystemSleep, &reason);
        // Kept for the life of the process: it is never ended, and the system ends it with the process.
        std::mem::forget(token);
    });
}

/// Keeps the app from being put to rest in the background (App Nap, or being ended to free memory) while the device is linked, so its
/// socket and the page's token stay live with the window hidden. The Mac may still sleep when idle.
#[derive(Default)]
pub struct Linked(Mutex<Option<Activity>>);

impl Linked {
    pub fn set(&self, linked: bool) {
        let mut activity = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let process = NSProcessInfo::processInfo();
        if linked && activity.is_none() {
            let reason = NSString::from_str("Linked to work on this Mac when asked");
            *activity = Some(Activity(process.beginActivityWithOptions_reason(NSActivityOptions::UserInitiatedAllowingIdleSystemSleep, &reason)));
        } else if !linked && let Some(Activity(token)) = activity.take() {
            // SAFETY: the token is the one beginActivityWithOptions:reason: gave, ended once.
            unsafe { process.endActivity(&token) };
        }
    }
}

#[cfg(test)]
mod tests {
    use objc2::runtime::AnyObject;
    use objc2::{ClassType, sel};

    use super::{Awake, Linked, Observer, Plugged};

    #[test]
    fn the_mac_is_kept_awake_only_while_a_call_runs() {
        let awake = Awake::default();
        assert!(!awake.is_keeping());
        awake.set(true);
        assert!(awake.is_keeping(), "caffeinate runs");
        awake.set(true);
        awake.set(false);
        assert!(!awake.is_keeping(), "and is ended with the last call");
        awake.set(false);
        // Dropped while a call runs, as when the app quits, it leaves no process behind.
        let awake = Awake::default();
        awake.set(true);
        let child = awake.0.lock().expect("the lock").as_ref().map(std::process::Child::id).expect("a process");
        drop(awake);
        // `kill -0` only asks whether the process is there.
        let there = std::process::Command::new("/bin/kill").args(["-0", &child.to_string()]).stderr(std::process::Stdio::null()).status();
        assert!(there.is_ok_and(|status| !status.success()), "the process is gone");
    }

    #[test]
    fn plugged_in_it_is_held_only_while_asked_to_be() {
        let plugged = Plugged::default();
        assert!(!plugged.is_holding());
        plugged.set(true);
        plugged.set(true);
        assert!(plugged.is_holding(), "caffeinate -s runs");
        plugged.set(false);
        assert!(!plugged.is_holding());
    }

    #[test]
    fn an_activity_begins_and_ends_with_the_link() {
        let linked = Linked::default();
        linked.set(true);
        linked.set(true);
        assert!(linked.0.lock().expect("the lock").is_some());
        linked.set(false);
        linked.set(false);
        assert!(linked.0.lock().expect("the lock").is_none());
    }

    // The observer's methods as a notification center calls them: one object, nothing back.
    #[test]
    fn the_observer_answers_each_notification() {
        for selector in [sel!(slept:), sel!(woke:), sel!(moved:)] {
            Observer::class().verify_sel::<(*mut AnyObject,), ()>(selector).expect("an observer's method");
        }
    }
}
