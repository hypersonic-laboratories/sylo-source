//! Windows' one instance: the mutex `Local\<identifier>` says one runs in this session, and the auto-reset event `Local\<identifier>.show`
//! is how a second launch asks it to show its window. `Local\` is the person's own session, so another person signed in on the same PC has
//! their own. Both handles stay open for the whole run and close with the process, which is what frees the names.

#![allow(unsafe_code)]

use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use windows::Win32::Foundation::{CloseHandle, ERROR_ALREADY_EXISTS, GetLastError, HANDLE, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{CreateEventW, CreateMutexW, EVENT_MODIFY_STATE, INFINITE, OpenEventW, SetEvent, WaitForSingleObject};
use windows::Win32::UI::WindowsAndMessaging::{ASFW_ANY, AllowSetForegroundWindow};
use windows::core::HSTRING;

use super::{Claim, Held};
use crate::hands::log;

/// How long a second launch tries to reach the first's event, which the first makes a moment after its mutex.
const REACH_FOR: Duration = Duration::from_secs(2);
const REACH_EVERY: Duration = Duration::from_millis(50);

/// The mutex's handle, as its address, while this run holds it; 0 once it let it go.
static MUTEX: AtomicUsize = AtomicUsize::new(0);

/// This run is ending to start again: its mutex closes now, so the new run holds the name and starts as the one instance. Both runs wait on
/// the same event until this one ends.
pub fn leaving() {
    let held = MUTEX.swap(0, Ordering::SeqCst);
    if held != 0 {
        // SAFETY: the address is the mutex handle this process opened and closes only here, once (the swap leaves 0 behind).
        let _ = unsafe { CloseHandle(HANDLE(held as *mut core::ffi::c_void)) };
    }
}

/// The event a second launch sets. Kept as its address, as a handle is a pointer Rust won't send to another thread on its own; it stays open
/// for the process's life, so the address stays valid on any thread.
pub struct Event(usize);

impl Event {
    fn handle(&self) -> HANDLE {
        HANDLE(self.0 as *mut core::ffi::c_void)
    }

    /// Waits for the event on a thread of its own, calling `show` each time it is set.
    pub fn serve(self, show: impl Fn() + Send + 'static) {
        let started = std::thread::Builder::new().name(String::from("sylo-instance")).spawn(move || {
            loop {
                // SAFETY: the handle is the event this process made and never closes; INFINITE waits until it is set.
                let woke = unsafe { WaitForSingleObject(self.handle(), INFINITE) };
                if woke != WAIT_OBJECT_0 {
                    log::event("instance.wait_failed", &[]);
                    return;
                }
                show();
            }
        });
        if started.is_err() {
            log::event("instance.unserved", &[]);
        }
    }
}

fn names(identifier: &str) -> (HSTRING, HSTRING) {
    (HSTRING::from(format!("Local\\{identifier}")), HSTRING::from(format!("Local\\{identifier}.show")))
}

pub fn claim(identifier: &str) -> Claim {
    claimed(identifier, tell)
}

/// As `claim`, for a launch nobody opened (at login, a wake): an instance that runs is not asked to show its window, and nothing takes the
/// foreground.
pub fn claim_quietly(identifier: &str) -> Claim {
    claimed(identifier, |_| true)
}

/// `found` is what this launch does about an instance that already runs, given its event's name: true when this launch may end.
fn claimed(identifier: &str, found: impl FnOnce(&HSTRING) -> bool) -> Claim {
    let (mutex_name, event_name) = names(identifier);
    // SAFETY: no security attributes (the session's default), not owned, and a name that outlives the call. The last error is read at once,
    // with nothing called in between: a mutex that already exists is opened, and only the last error says so.
    let (mutex, already) = unsafe {
        let mutex = CreateMutexW(None, false, &mutex_name);
        (mutex, GetLastError() == ERROR_ALREADY_EXISTS)
    };
    let Ok(mutex) = mutex else {
        log::event("instance.no_mutex", &[]);
        return Claim::First(Held { event: None });
    };
    if already {
        // The other run's mutex, opened here: this launch ends, and its handle with it.
        if found(&event_name) {
            return Claim::Second;
        }
        // The one that holds the mutex didn't answer (it is starting or ending): this launch runs on, as the person opened it.
        log::event("instance.not_heard", &[]);
        return Claim::First(Held { event: None });
    }
    // Holding the mutex open is what says this instance runs; only `leaving` closes it.
    MUTEX.store(mutex.0 as usize, Ordering::SeqCst);
    // SAFETY: no security attributes, auto-reset (one wake for each set), not set, and a name that outlives the call. A run that is ending
    // may still hold the event: then this opens the same one.
    match unsafe { CreateEventW(None, false, false, &event_name) } {
        Ok(event) => Claim::First(Held { event: Some(Event(event.0 as usize)) }),
        Err(_) => {
            log::event("instance.no_event", &[]);
            Claim::First(Held { event: None })
        }
    }
}

/// Asks the instance that holds the mutex to show its window: lets it take the foreground, as the person just opened Sylo, and sets its
/// event. False when the event can't be reached in time.
fn tell(event_name: &HSTRING) -> bool {
    let until = std::time::Instant::now() + REACH_FOR;
    loop {
        // SAFETY: the right to set the event alone, not inherited, and a name that outlives the call.
        if let Ok(event) = unsafe { OpenEventW(EVENT_MODIFY_STATE, false, event_name) } {
            // SAFETY: ASFW_ANY names no process; it only passes on this launch's right to the foreground. A refusal leaves the window shown
            // behind the one in front, which is all that is lost.
            let _ = unsafe { AllowSetForegroundWindow(ASFW_ANY) };
            // SAFETY: the handle was just opened with the right to set it; it closes with this process, which ends next.
            return unsafe { SetEvent(event) }.is_ok();
        }
        if std::time::Instant::now() >= until {
            return false;
        }
        std::thread::sleep(REACH_EVERY);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;
    use std::time::Duration;

    use super::{claim, claim_quietly};
    use crate::instance::Claim;

    #[test]
    fn a_launch_nobody_opened_ends_without_asking_the_first_to_show() {
        let identifier = format!("im.sylo.desktop.quiet-{}", std::process::id());
        let Claim::First(held) = claim(&identifier) else { panic!("the first claim holds the place") };
        let (shown, heard) = mpsc::channel();
        held.serve(move || {
            let _ = shown.send(());
        });
        assert!(matches!(claim_quietly(&identifier), Claim::Second), "another runs, and this launch ends");
        assert!(heard.recv_timeout(Duration::from_millis(500)).is_err(), "and the first was asked nothing");
        assert!(matches!(claim(&identifier), Claim::Second));
        assert_eq!(heard.recv_timeout(Duration::from_secs(5)), Ok(()), "a launch the person made still asks");
        let alone = format!("im.sylo.desktop.quiet-alone-{}", std::process::id());
        assert!(matches!(claim_quietly(&alone), Claim::First(_)), "with none running, a quiet launch is the instance");
    }

    #[test]
    fn a_second_claim_in_the_session_asks_the_first_to_show() {
        let identifier = format!("im.sylo.desktop.test-{}", std::process::id());
        let Claim::First(held) = claim(&identifier) else { panic!("the first claim holds the place") };
        let (shown, heard) = mpsc::channel();
        held.serve(move || {
            let _ = shown.send(());
        });
        assert!(matches!(claim(&identifier), Claim::Second), "a second claim of the same name is told another runs");
        assert_eq!(heard.recv_timeout(Duration::from_secs(5)), Ok(()), "and the first is asked to show its window");
        let other = format!("im.sylo.desktop.other-{}", std::process::id());
        assert!(matches!(claim(&other), Claim::First(_)), "another channel's name is its own");
    }
}
