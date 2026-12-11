//! The Mac's sleep, as the agent hears it (home spec, rule 47; key release spec, rule 67): IOKit's system power notifications, on a thread of
//! the agent's own with its own run loop, since the agent has no window and no main run loop. Before the Mac sleeps the agent tells the
//! runtime `sleep` and holds the sleep until the runtime answers (it has then dropped every key and closed its tunnel), at most the notice's
//! wait, and never vetoes an idle sleep: a runtime that doesn't answer never keeps a Mac awake. When the Mac woke, or a sleep it was told of
//! didn't come, the agent tells the runtime `wake`.
//!
//! macOS gives a sleep about 30 seconds of answers in all, and the agent's 10 stay well inside it.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::sync::OnceLock;

use super::Power;

/// IOKit's messages (`IOKit/IOMessage.h`: `iokit_common_msg(n)`, `0xe0000000 | n`).
const CAN_SYSTEM_SLEEP: u32 = 0xe000_0270;
const SYSTEM_WILL_SLEEP: u32 = 0xe000_0280;
const SYSTEM_WILL_NOT_SLEEP: u32 = 0xe000_0290;
const SYSTEM_HAS_POWERED_ON: u32 = 0xe000_0300;

type NotificationPort = *mut c_void;
type RunLoopSource = *mut c_void;
type RunLoop = *mut c_void;
type CfString = *const c_void;
type Callback = extern "C" fn(refcon: *mut c_void, service: u32, message: u32, argument: *mut c_void);

#[link(name = "IOKit", kind = "framework")]
unsafe extern "C" {
    fn IORegisterForSystemPower(refcon: *mut c_void, port: *mut NotificationPort, callback: Callback, notifier: *mut u32) -> u32;
    fn IONotificationPortGetRunLoopSource(port: NotificationPort) -> RunLoopSource;
    fn IOAllowPowerChange(kernel_port: u32, notification: isize) -> i32;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRunLoopGetCurrent() -> RunLoop;
    fn CFRunLoopAddSource(run_loop: RunLoop, source: RunLoopSource, mode: CfString);
    fn CFRunLoopRun();
    static kCFRunLoopCommonModes: CfString;
}

/// The one watcher of the agent: what it is told, and IOKit's port to answer on.
struct Watcher {
    told: Box<dyn Fn(Power) + Send + Sync>,
    kernel: OnceLock<u32>,
}

static WATCHER: OnceLock<Watcher> = OnceLock::new();

extern "C" fn heard(_refcon: *mut c_void, _service: u32, message: u32, argument: *mut c_void) {
    let Some(watcher) = WATCHER.get() else { return };
    let answer = |watcher: &Watcher| {
        if let Some(kernel) = watcher.kernel.get() {
            // SAFETY: IOKit's own port for this registration and the notification id it passed in `argument`, answered once.
            unsafe { IOAllowPowerChange(*kernel, argument as isize) };
        }
    };
    match message {
        // An idle sleep may be vetoed; the agent never does: the person's settings decide when the Mac sleeps.
        CAN_SYSTEM_SLEEP => answer(watcher),
        SYSTEM_WILL_SLEEP => {
            (watcher.told)(Power::WillSleep);
            answer(watcher);
        }
        SYSTEM_WILL_NOT_SLEEP | SYSTEM_HAS_POWERED_ON => (watcher.told)(Power::Awake),
        _ => {}
    }
}

/// Starts watching the Mac's power on a thread of its own, telling `told` each time; once per agent (a second call changes nothing). False
/// when IOKit took no registration, and the runtime then drops its keys by its idle tail alone.
pub fn watch(told: impl Fn(Power) + Send + Sync + 'static) -> bool {
    if WATCHER.set(Watcher { told: Box::new(told), kernel: OnceLock::new() }).is_err() {
        return true;
    }
    let (registered, registering) = std::sync::mpsc::channel();
    let started = std::thread::Builder::new().name(String::from("sylo-home-sleep")).spawn(move || {
        let mut port: NotificationPort = std::ptr::null_mut();
        let mut notifier: u32 = 0;
        // SAFETY: a registration with IOKit's own out-parameters, on this thread, whose run loop then serves its callbacks for good.
        let kernel = unsafe { IORegisterForSystemPower(std::ptr::null_mut(), &raw mut port, heard, &raw mut notifier) };
        if kernel == 0 || port.is_null() {
            let _ = registered.send(false);
            return;
        }
        if let Some(watcher) = WATCHER.get() {
            let _ = watcher.kernel.set(kernel);
        }
        // SAFETY: the port IOKit just gave, its run loop source added to this thread's own run loop in the common modes, which run until
        // the agent ends.
        unsafe {
            CFRunLoopAddSource(CFRunLoopGetCurrent(), IONotificationPortGetRunLoopSource(port), kCFRunLoopCommonModes);
        }
        let _ = registered.send(true);
        // SAFETY: this thread's own run loop, which serves the power callbacks above.
        unsafe { CFRunLoopRun() };
    });
    started.is_ok() && registering.recv().unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::{CAN_SYSTEM_SLEEP, SYSTEM_HAS_POWERED_ON, SYSTEM_WILL_NOT_SLEEP, SYSTEM_WILL_SLEEP};

    #[test]
    fn the_messages_are_iokits() {
        // `iokit_common_msg(0x270)` and its neighbours, as IOKit/IOMessage.h defines them.
        assert_eq!(
            [CAN_SYSTEM_SLEEP, SYSTEM_WILL_SLEEP, SYSTEM_WILL_NOT_SLEEP, SYSTEM_HAS_POWERED_ON],
            [0xe000_0000 | 0x270, 0xe000_0000 | 0x280, 0xe000_0000 | 0x290, 0xe000_0000 | 0x300]
        );
    }
}
