//! Windows' side of `power`: a power request (`PowerCreateRequest`, then `PowerSetRequest` with `PowerRequestSystemRequired`), which keeps the system from
//! sleeping on its own and leaves the display to sleep. Unlike a Mac's `caffeinate -s` it holds on battery too, so it is held only while the system says the
//! computer is on mains power, and let go when that stops.
//!
//! **A slow look rather than a notice.** `GetSystemPowerStatus` is read as hosting begins and every `LOOK_EVERY` after, on a thread of its own. A notice
//! (`PowerSettingRegisterNotification`) would be at once, but its callback runs on the system's thread and has to be unregistered against one in flight, for
//! a hold that matters only over minutes: a request kept on battery for at most a look longer lets no timer of the person's run out early, and a person who
//! closes the lid sleeps the computer whatever is held.
//!
//! The request goes with its handle, so it goes when the process does, however that ends.
//!
//! Every call below is the `windows` crate's binding of the Win32 function of that name, with the arguments its declaration takes.

#![allow(unsafe_code)]

use std::os::windows::io::{AsRawHandle as _, FromRawHandle as _, OwnedHandle};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::Duration;

use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::Power::{
    GetSystemPowerStatus, PowerClearRequest, PowerCreateRequest, PowerRequestSystemRequired, PowerSetRequest, SYSTEM_POWER_STATUS,
};
use windows::Win32::System::Threading::{POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT};
use windows::core::{HSTRING, PWSTR};

/// How often the power source is looked at: as often as the supervisor looks at the runtime's health, so this wakes the computer no more than hosting does.
const LOOK_EVERY: Duration = Duration::from_secs(30);
/// What `powercfg /requests` shows an administrator this hold as.
const REASON: &str = "Keeping your Sylo running while this PC is plugged in";
/// winnt.h's POWER_REQUEST_CONTEXT_VERSION.
const CONTEXT_VERSION: u32 = 0;
/// `SYSTEM_POWER_STATUS.ACLineStatus` when on mains power; 0 is on battery and 255 unknown, neither of which is mains.
const ON_MAINS: u8 = 1;

/// Where the computer gets its power from; a fake in the tests.
trait Source: Send + Sync {
    fn on_mains(&self) -> bool;
}

/// The system's own answer. One it can't give isn't mains.
struct SystemPower;

impl Source for SystemPower {
    fn on_mains(&self) -> bool {
        let mut status = SYSTEM_POWER_STATUS::default();
        // SAFETY: a place for the answer, alive for the call.
        unsafe { GetSystemPowerStatus(&raw mut status) }.is_ok() && status.ACLineStatus == ON_MAINS
    }
}

/// The hold itself; a fake in the tests. `hold` and `release` are called in turn, as a request counts each set against a clear.
trait Request: Send {
    /// Whether it holds now.
    fn hold(&mut self) -> bool;
    fn release(&mut self);
}

/// A power request, made the first time it is held.
#[derive(Default)]
struct PowerRequest(Option<OwnedHandle>);

impl PowerRequest {
    fn made() -> Option<OwnedHandle> {
        let reason = HSTRING::from(REASON);
        let mut context = REASON_CONTEXT { Version: CONTEXT_VERSION, Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING, ..Default::default() };
        context.Reason.SimpleReasonString = PWSTR(reason.as_ptr().cast_mut());
        // SAFETY: a context the call reads and copies, with a string alive for the call.
        let request = unsafe { PowerCreateRequest(&raw const context) }.ok()?;
        // SAFETY: the handle the call just gave, which nothing else owns; closing it ends the request.
        Some(unsafe { OwnedHandle::from_raw_handle(request.0) })
    }
}

impl Request for PowerRequest {
    fn hold(&mut self) -> bool {
        if self.0.is_none() {
            self.0 = Self::made();
        }
        // SAFETY: an open power request, and a request type of the system's.
        self.0.as_ref().is_some_and(|request| unsafe { PowerSetRequest(HANDLE(request.as_raw_handle()), PowerRequestSystemRequired) }.is_ok())
    }

    fn release(&mut self) {
        if let Some(request) = &self.0 {
            // SAFETY: as above; `Hold` calls this only for a set that held.
            let _ = unsafe { PowerClearRequest(HANDLE(request.as_raw_handle()), PowerRequestSystemRequired) };
        }
    }
}

/// The request and whether it is held now, which makes each set and clear come once.
struct Held {
    request: Box<dyn Request>,
    holding: bool,
}

impl Held {
    fn follow(&mut self, on_mains: bool) {
        if on_mains && !self.holding {
            self.holding = self.request.hold();
        } else if !on_mains && self.holding {
            self.request.release();
            self.holding = false;
        }
    }
}

/// What the agent's thread and the look's share.
struct Hold {
    source: Box<dyn Source>,
    held: Mutex<Held>,
    hosting: Mutex<bool>,
    changed: Condvar,
}

impl Hold {
    fn look(&self) {
        let on_mains = self.source.on_mains();
        self.held.lock().unwrap_or_else(PoisonError::into_inner).follow(on_mains);
    }

    /// Follows the power source until hosting ends.
    fn keep_looking(&self, every: Duration) {
        let mut hosting = self.hosting.lock().unwrap_or_else(PoisonError::into_inner);
        while *hosting {
            hosting = self.changed.wait_timeout(hosting, every).unwrap_or_else(PoisonError::into_inner).0;
            if *hosting {
                self.look();
            }
        }
    }
}

/// The hold while the agent hosts.
pub struct Hosting {
    hold: Arc<Hold>,
    every: Duration,
    looking: Mutex<Option<JoinHandle<()>>>,
}

impl Default for Hosting {
    fn default() -> Self {
        Self::of(Box::new(SystemPower), Box::new(PowerRequest::default()), LOOK_EVERY)
    }
}

impl Hosting {
    fn of(source: Box<dyn Source>, request: Box<dyn Request>, every: Duration) -> Self {
        let held = Mutex::new(Held { request, holding: false });
        Self { hold: Arc::new(Hold { source, held, hosting: Mutex::new(false), changed: Condvar::new() }), every, looking: Mutex::new(None) }
    }

    /// Holds the computer awake while `hosting` and on mains power, and lets it sleep again when not. Returns with the hold as the power source says now.
    pub fn set(&self, hosting: bool) {
        let mut looking = self.looking.lock().unwrap_or_else(PoisonError::into_inner);
        *self.hold.hosting.lock().unwrap_or_else(PoisonError::into_inner) = hosting;
        self.hold.changed.notify_all();
        if !hosting {
            if let Some(thread) = looking.take() {
                let _ = thread.join();
            }
            self.hold.held.lock().unwrap_or_else(PoisonError::into_inner).follow(false);
            return;
        }
        if looking.is_some() {
            return;
        }
        self.hold.look();
        let (hold, every) = (Arc::clone(&self.hold), self.every);
        // With no thread to see it end, a hold on mains power could outlast the plug: rather no hold.
        match std::thread::Builder::new().name(String::from("sylo-home-power")).spawn(move || hold.keep_looking(every)) {
            Ok(thread) => *looking = Some(thread),
            Err(_) => self.hold.held.lock().unwrap_or_else(PoisonError::into_inner).follow(false),
        }
    }

    #[cfg(test)]
    pub(crate) fn is_holding(&self) -> bool {
        self.hold.held.lock().unwrap_or_else(PoisonError::into_inner).holding
    }
}

impl Drop for Hosting {
    fn drop(&mut self) {
        self.set(false);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::sync::{Arc, Mutex, PoisonError};
    use std::time::{Duration, Instant};

    use super::{Hosting, ON_MAINS, PowerRequest, Request, Source, SystemPower};

    /// A power source a test sets.
    struct Plug(Arc<AtomicBool>);

    impl Source for Plug {
        fn on_mains(&self) -> bool {
            self.0.load(Ordering::SeqCst)
        }
    }

    /// A request that says what it was asked, and refuses when told to.
    #[derive(Clone, Default)]
    struct Calls {
        said: Arc<Mutex<Vec<&'static str>>>,
        refusals: Arc<AtomicU32>,
    }

    impl Calls {
        fn all(&self) -> Vec<&'static str> {
            self.said.lock().unwrap_or_else(PoisonError::into_inner).clone()
        }
    }

    impl Request for Calls {
        fn hold(&mut self) -> bool {
            if self.refusals.load(Ordering::SeqCst) > 0 {
                self.refusals.fetch_sub(1, Ordering::SeqCst);
                self.said.lock().unwrap_or_else(PoisonError::into_inner).push("refused");
                return false;
            }
            self.said.lock().unwrap_or_else(PoisonError::into_inner).push("hold");
            true
        }

        fn release(&mut self) {
            self.said.lock().unwrap_or_else(PoisonError::into_inner).push("release");
        }
    }

    fn hosting(on_mains: bool) -> (Hosting, Arc<AtomicBool>, Calls) {
        let plug = Arc::new(AtomicBool::new(on_mains));
        let calls = Calls::default();
        (Hosting::of(Box::new(Plug(Arc::clone(&plug))), Box::new(calls.clone()), Duration::from_millis(5)), plug, calls)
    }

    fn until(what: &str, done: impl Fn() -> bool) {
        let by = Instant::now() + Duration::from_secs(10);
        while !done() {
            assert!(Instant::now() < by, "{what}");
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    #[test]
    fn a_plugged_in_computer_is_held_awake_while_hosting_and_released_on_stop() {
        let (hosting, _, calls) = hosting(true);
        assert!(!hosting.is_holding(), "nothing until it hosts");
        hosting.set(true);
        assert!(hosting.is_holding(), "at once, not at the first look");
        hosting.set(true);
        hosting.set(false);
        assert!(!hosting.is_holding());
        assert_eq!(calls.all(), ["hold", "release"], "a request counts its sets, so each comes once");
    }

    #[test]
    fn on_battery_nothing_is_held_and_the_hold_follows_the_plug() {
        let (hosting, plug, calls) = hosting(false);
        hosting.set(true);
        assert!(!hosting.is_holding(), "as a Mac's -s on battery");
        plug.store(true, Ordering::SeqCst);
        until("plugged in", || hosting.is_holding());
        plug.store(false, Ordering::SeqCst);
        until("unplugged", || !hosting.is_holding());
        plug.store(true, Ordering::SeqCst);
        until("plugged in again", || hosting.is_holding());
        hosting.set(false);
        assert!(!hosting.is_holding());
        assert_eq!(calls.all(), ["hold", "release", "hold", "release"]);
    }

    #[test]
    fn a_stop_ends_the_look_at_once_and_nothing_follows_the_plug_after_it() {
        let plug = Arc::new(AtomicBool::new(true));
        let calls = Calls::default();
        let hosting = Hosting::of(Box::new(Plug(Arc::clone(&plug))), Box::new(calls.clone()), Duration::from_secs(3600));
        hosting.set(true);
        let began = Instant::now();
        hosting.set(false);
        assert!(began.elapsed() < Duration::from_secs(60), "it didn't wait out its hour");
        plug.store(false, Ordering::SeqCst);
        plug.store(true, Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(20));
        assert_eq!(calls.all(), ["hold", "release"]);
    }

    #[test]
    fn a_request_the_system_refuses_is_asked_again_at_the_next_look() {
        let (hosting, _, calls) = hosting(true);
        calls.refusals.store(1, Ordering::SeqCst);
        hosting.set(true);
        until("held at a later look", || hosting.is_holding());
        hosting.set(false);
        assert_eq!(calls.all(), ["refused", "hold", "release"], "and nothing to clear for the set that didn't take");
    }

    #[test]
    fn dropped_it_holds_nothing() {
        let calls = {
            let (hosting, _, calls) = hosting(true);
            hosting.set(true);
            calls
        };
        assert_eq!(calls.all(), ["hold", "release"]);
    }

    #[test]
    fn only_a_system_that_says_mains_is_on_mains() {
        assert_eq!(ON_MAINS, 1, "ACLineStatus's documented value");
        // Whatever this computer is on, it answers and hosting can follow it.
        let _ = SystemPower.on_mains();
    }

    /// The system's own request, set and cleared: it takes the hold with nothing to ask of anyone, and goes with its handle.
    #[test]
    fn the_systems_request_holds_and_lets_go() {
        let mut request = PowerRequest::default();
        assert!(request.hold(), "a request any program may make");
        request.release();
        assert!(request.hold(), "and again on the same handle");
        request.release();
    }
}
