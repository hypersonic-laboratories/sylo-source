//! Windows' sleep, as the agent hears it (home spec, rule 47; key release spec, rule 67): `PowerRegisterSuspendResumeNotification` with a callback, which needs
//! no window, on a thread of the system's. Before the computer suspends the agent tells the runtime `sleep`, and when it resumed, `wake`.
//!
//! **What a suspend waits for.** The callback holding the system back is all Windows offers, and it offers little: the documentation gives a suspend about
//! two seconds, against the 30 of a Mac, and there is no veto to withhold. So the runtime is told at the same moment and answered for as on a Mac, up to the
//! notice's wait, but past those two seconds or so the computer may already be asleep, the notice's answer coming after it wakes. A runtime that has dropped
//! its keys by then has done what the rule asks. One that hadn't holds them through that sleep, which is why how long this really waits is measured by hand
//! (`home::agent::windows::tests`, the on-device test of power events).
//!
//! **Which resume.** `PBT_APMRESUMEAUTOMATIC` comes at every resume, and `PBT_APMRESUMESUSPEND` after it when a person woke the computer: one `wake` for the
//! pair, however they arrive. There is no "a sleep it was told of didn't come" here, as nothing can veto one once told.
//!
//! Registered for the agent's whole life, as a Mac's is, and never unregistered: it goes with the process.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};

use windows::Win32::Foundation::{ERROR_SUCCESS, HANDLE};
use windows::Win32::System::Power::{DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS, PowerRegisterSuspendResumeNotification};
use windows::Win32::UI::WindowsAndMessaging::{DEVICE_NOTIFY_CALLBACK, PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMESUSPEND, PBT_APMSUSPEND};

use super::Power;

/// The one watcher of the agent: what it is told, and whether this resume's `wake` was told.
struct Watcher {
    told: Box<dyn Fn(Power) + Send + Sync>,
    woke: AtomicBool,
}

impl Watcher {
    fn new(told: impl Fn(Power) + Send + Sync + 'static) -> Self {
        Self { told: Box::new(told), woke: AtomicBool::new(false) }
    }

    fn hear(&self, event: u32) {
        match event {
            PBT_APMSUSPEND => {
                self.woke.store(false, Ordering::SeqCst);
                (self.told)(Power::WillSleep);
            }
            // Told even with no suspend heard before it: a suspend the system forces gives no notice, and the tunnel is gone all the same.
            PBT_APMRESUMEAUTOMATIC => {
                self.woke.store(true, Ordering::SeqCst);
                (self.told)(Power::Awake);
            }
            PBT_APMRESUMESUSPEND if !self.woke.swap(true, Ordering::SeqCst) => (self.told)(Power::Awake),
            _ => {}
        }
    }
}

static WATCHER: OnceLock<Watcher> = OnceLock::new();

unsafe extern "system" fn heard(_context: *const c_void, event: u32, _setting: *const c_void) -> u32 {
    if let Some(watcher) = WATCHER.get() {
        watcher.hear(event);
    }
    ERROR_SUCCESS.0
}

/// Starts watching the computer's power, telling `told` each time; once per agent (a second call changes nothing). False when the system took no
/// registration, and the runtime then drops its keys by its idle tail alone.
pub fn watch(told: impl Fn(Power) + Send + Sync + 'static) -> bool {
    if WATCHER.set(Watcher::new(told)).is_err() {
        return true;
    }
    // Kept for good: nothing says the system copies it, and the registration lasts as long as the process.
    let parameters = Box::leak(Box::new(DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS { Callback: Some(heard), Context: std::ptr::null_mut() }));
    let mut registration = std::ptr::null_mut();
    // SAFETY: with `DEVICE_NOTIFY_CALLBACK` the recipient is the address of those parameters, whose callback has the type the system calls; the handle it
    // gives is written to a place alive for the call, and never unregistered.
    let status = unsafe {
        PowerRegisterSuspendResumeNotification(DEVICE_NOTIFY_CALLBACK, HANDLE(std::ptr::from_mut(parameters).cast::<c_void>()), &raw mut registration)
    };
    status == ERROR_SUCCESS
}

/// As the system's call would come: what a test's agent, with its real registration, is told by no system.
#[cfg(test)]
pub(crate) fn hear_as_the_system_says(event: u32) {
    // SAFETY: the callback's own arguments, which it doesn't read.
    let _ = unsafe { heard(std::ptr::null(), event, std::ptr::null()) };
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex, PoisonError};

    use windows::Win32::UI::WindowsAndMessaging::{PBT_APMPOWERSTATUSCHANGE, PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMESUSPEND, PBT_APMSUSPEND};

    use super::{Power, Watcher};

    fn watching() -> (Watcher, Arc<Mutex<Vec<Power>>>) {
        let told = Arc::new(Mutex::new(Vec::new()));
        let telling = Arc::clone(&told);
        (Watcher::new(move |power| telling.lock().unwrap_or_else(PoisonError::into_inner).push(power)), told)
    }

    fn hears(events: &[u32]) -> Vec<Power> {
        let (watcher, told) = watching();
        for event in events {
            watcher.hear(*event);
        }
        told.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    #[test]
    fn a_suspend_is_told_before_it_comes_and_a_person_waking_it_is_told_once() {
        assert_eq!(hears(&[PBT_APMSUSPEND, PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMESUSPEND]), [Power::WillSleep, Power::Awake]);
    }

    #[test]
    fn a_timer_waking_it_is_told_too_and_each_round_is_its_own() {
        assert_eq!(hears(&[PBT_APMSUSPEND, PBT_APMRESUMEAUTOMATIC]), [Power::WillSleep, Power::Awake]);
        assert_eq!(
            hears(&[PBT_APMSUSPEND, PBT_APMRESUMEAUTOMATIC, PBT_APMSUSPEND, PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMESUSPEND]),
            [Power::WillSleep, Power::Awake, Power::WillSleep, Power::Awake]
        );
    }

    #[test]
    fn a_resume_with_no_suspend_before_it_is_told_for_the_tunnel_it_broke() {
        assert_eq!(hears(&[PBT_APMRESUMEAUTOMATIC]), [Power::Awake]);
        assert_eq!(hears(&[PBT_APMRESUMESUSPEND]), [Power::Awake], "whichever the system gives alone");
        assert_eq!(hears(&[PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMEAUTOMATIC]), [Power::Awake, Power::Awake]);
    }

    #[test]
    fn nothing_else_the_system_says_reaches_the_runtime() {
        assert_eq!(hears(&[PBT_APMPOWERSTATUSCHANGE, 0, 99]), []);
    }
}
