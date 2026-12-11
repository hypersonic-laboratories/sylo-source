//! What the person does with the mouse and the keyboard, while Sylo's hands work (mac-hands.md "Hands" and "The kill switch"). An NSEvent
//! global monitor, which the Accessibility grant allows, hears every mouse, scroll and key event that goes to another app, and a local one
//! those that go to Sylo itself; each is handed to `takeover::Watch`, which drops the ones that carry this launch's tag (the host's own) and
//! records the person's. Input stops with `person_active` when the person used either in the last 1.5 seconds, or when the HID system's idle
//! time, which only hardware moves, says they did. Control-Option-Command-period pauses everything, from whichever app is in front.
//!
//! Nothing an event holds is kept: only when it came, and whether it was the chord. No key's character is read.

#![allow(unsafe_code)]

use std::cell::RefCell;
use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use block2::RcBlock;
use core_graphics::event::EventField;
use objc2::encode::{Encoding, RefEncode};
use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_app_kit::{NSEvent, NSEventMask, NSEventType};
use tauri::AppHandle;

use super::super::log;
use super::super::takeover::{self, Heard, Meant, Watch};

/// A CGEvent, which this code only ever holds by pointer.
#[repr(C)]
pub struct CgEvent {
    _opaque: [u8; 0],
}

// SAFETY: a CGEventRef points to the opaque `struct __CGEvent`, which is the encoding given.
unsafe impl RefEncode for CgEvent {
    const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("__CGEvent", &[]));
}

// SAFETY: CoreGraphics' declarations, as CGEvent.h and CGEventSource.h give them: an event and a field's number give the field's value as
// a 64-bit integer; a source state's id (an int32_t) and an event type (a uint32_t) give the seconds since such an event, as a double.
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGEventGetIntegerValueField(event: *const CgEvent, field: u32) -> i64;
    fn CGEventSourceSecondsSinceLastEventType(state: i32, kind: u32) -> f64;
}

/// kCGEventSourceStateHIDSystemState: the state hardware events make, which events posted to a process don't touch.
const HID_SYSTEM_STATE: i32 = 1;
/// kCGAnyInputEventType.
const ANY_INPUT: u32 = u32::MAX;

/// The events the monitors hear: the mouse moving, its buttons, dragging, scrolling, keys going down, and modifiers on their own.
fn heard_mask() -> NSEventMask {
    NSEventMask::MouseMoved
        | NSEventMask::LeftMouseDown
        | NSEventMask::LeftMouseUp
        | NSEventMask::RightMouseDown
        | NSEventMask::RightMouseUp
        | NSEventMask::OtherMouseDown
        | NSEventMask::LeftMouseDragged
        | NSEventMask::RightMouseDragged
        | NSEventMask::ScrollWheel
        | NSEventMask::KeyDown
        | NSEventMask::FlagsChanged
}

thread_local! {
    // The monitors, which AppKit keeps only while something holds them: on the main thread, for as long as the app runs.
    static MONITORS: RefCell<Vec<Retained<AnyObject>>> = const { RefCell::new(Vec::new()) };
}

/// The mark every input event the host posts carries, in the event's user data: made once for this launch from the system's random
/// numbers, and never zero, which is what an event nobody marked holds.
pub fn tag() -> i64 {
    static TAG: OnceLock<i64> = OnceLock::new();
    *TAG.get_or_init(|| {
        let mut bytes = [0_u8; 8];
        // SAFETY: fills exactly the eight bytes of `bytes`, which outlives the call.
        unsafe { libc::arc4random_buf(bytes.as_mut_ptr().cast::<c_void>(), bytes.len()) };
        i64::from_ne_bytes(bytes) | 1
    })
}

/// The user data the event's source set, which the host's own events carry its tag in; 0 for an event without a CGEvent.
pub fn user_data(event: &NSEvent) -> i64 {
    // SAFETY: -[NSEvent CGEvent] takes nothing and gives a CGEvent this code doesn't own, or null: the event's own or an autoreleased
    // one, so it lasts while `event` is borrowed and no autorelease pool drains, which is all of this function.
    let made_from: *const CgEvent = unsafe { msg_send![event, CGEvent] };
    if made_from.is_null() {
        return 0;
    }
    // SAFETY: checked not to be null, and read at once, within this function.
    unsafe { CGEventGetIntegerValueField(made_from, EventField::EVENT_SOURCE_USER_DATA) }
}

/// Whether an event is one the host itself posted.
pub fn posted_by_the_host(event: &NSEvent) -> bool {
    user_data(event) == tag()
}

/// The process that made the event's source (`kCGEventSourceUnixProcessID`): 0 for the HID system, which is what the person's own mouse and
/// keyboard are, and the poster's id for an event another program posted with CGEventPost. `None` for an NSEvent that holds no CGEvent, which
/// no hardware makes.
pub fn source_process(event: &NSEvent) -> Option<i64> {
    // SAFETY: -[NSEvent CGEvent] takes nothing and gives a CGEvent this code doesn't own, or null, valid while `event` is borrowed.
    let made_from: *const CgEvent = unsafe { msg_send![event, CGEvent] };
    if made_from.is_null() {
        return None;
    }
    // SAFETY: checked not to be null, and read at once, within this function.
    Some(unsafe { CGEventGetIntegerValueField(made_from, EventField::EVENT_SOURCE_UNIX_PROCESS_ID) })
}

/// The system's own assistive apps, by exact path under `/System`, which the system's protection keeps any other program from writing:
/// VoiceOver, Switch Control (Assistive Control), Voice Control (it runs in the dictation input method, `com.apple.speech.CommandAndControl`),
/// Pointer Control and Dwell Control. Never a name, a folder or a signature alone, as `osascript` and the other programs that ship with
/// the system can post a click for any script. Which of them click or press for Voice Control is read from the system's launch files, not
/// observed on a Mac with Voice Control on.
const ASSISTIVE_APPS: [&str; 6] = [
    "/System/Library/CoreServices/VoiceOver.app/Contents/MacOS/VoiceOver",
    "/System/Library/CoreServices/VoiceOver.app/Contents/MacOS/VoiceOverStarter",
    "/System/Library/Input Methods/Assistive Control.app/Contents/MacOS/Assistive Control",
    "/System/Library/Input Methods/DictationIM.app/Contents/MacOS/DictationIM",
    "/System/Library/CoreServices/UniversalAccessControl.app/Contents/MacOS/UniversalAccessControl",
    "/System/Library/CoreServices/Dwell Control.app/Contents/MacOS/Dwell Control",
];

/// The system's accessibility daemon, which is always running, so its clicks count only while a setting says an assistive feature is on.
const ASSISTIVE_DAEMONS: [&str; 1] = ["/usr/sbin/universalaccessd"];

/// Whether `program`, the path a process runs, is one of the system's assistive apps.
pub fn is_assistive_app(program: &str) -> bool {
    ASSISTIVE_APPS.contains(&program)
}

/// Whether `program` is one of the system's assistive apps or its accessibility daemon: a poster whose click is the person's.
pub fn is_assistive_helper(program: &str) -> bool {
    is_assistive_app(program) || ASSISTIVE_DAEMONS.contains(&program)
}

/// The program the process `pid` runs, as the system knows it.
fn program_of(pid: i64) -> Option<String> {
    let pid = libc::pid_t::try_from(pid).ok().filter(|pid| *pid > 0)?;
    let mut buffer = vec![0_u8; usize::try_from(libc::PROC_PIDPATHINFO_MAXSIZE).ok()?];
    // SAFETY: `buffer` is writable memory of the size given, which outlives the call.
    let length = unsafe { libc::proc_pidpath(pid, buffer.as_mut_ptr().cast::<c_void>(), u32::try_from(buffer.len()).ok()?) };
    let length = usize::try_from(length).ok().filter(|length| *length > 0)?;
    buffer.truncate(length);
    String::from_utf8(buffer).ok()
}

/// Every process now running, by id.
fn all_pids() -> Vec<i64> {
    // SAFETY: with no buffer, proc_listallpids only counts the processes.
    let counted = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    let Some(room) = usize::try_from(counted).ok().filter(|counted| *counted > 0).map(|counted| counted.saturating_mul(2).saturating_add(64)) else {
        return Vec::new();
    };
    let mut pids = vec![0_i32; room];
    let Ok(bytes) = i32::try_from(room.saturating_mul(std::mem::size_of::<i32>())) else { return Vec::new() };
    // SAFETY: `pids` is writable memory of exactly `bytes` bytes, which outlives the call.
    let listed = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast::<c_void>(), bytes) };
    pids.truncate(usize::try_from(listed).unwrap_or(0).min(room));
    pids.into_iter().filter(|pid| *pid > 0).map(i64::from).collect()
}

/// The processes now running one of the system's assistive apps or its accessibility daemon, by id.
pub fn assistive_pids() -> Vec<i64> {
    all_pids().into_iter().filter(|pid| program_of(*pid).is_some_and(|program| is_assistive_helper(&program))).collect()
}

/// Whether a click is one the Ask's yes refuses: one the host posted; one with no CGEvent; or one whose source is not the HID system, unless
/// the source is a process that was already running one of the system's assistive helpers when the Ask showed (`helpers`) and still is. Reading
/// them before closes the race of a program posting a click and then exec-ing a helper's binary, which keeps its process id: such a process
/// was not a helper when the Ask showed. The accessibility daemon runs always, so its clicks count only while `assistive` (the person's own
/// settings say an assistive feature is on, read only then); an assistive app's own clicks count whenever it runs, as only that app, driven by
/// the person, posts under its process id. `program_of_source` gives the program a source process runs.
pub fn refused_click(
    host_marked: bool,
    source: Option<i64>,
    helpers: &[i64],
    assistive: impl FnOnce() -> bool,
    program_of_source: impl FnOnce(i64) -> Option<String>,
) -> bool {
    match source {
        _ if host_marked => true,
        Some(0) => false,
        Some(pid) if helpers.contains(&pid) => match program_of_source(pid) {
            Some(program) if is_assistive_app(&program) => false,
            Some(program) => !(ASSISTIVE_DAEMONS.contains(&program.as_str()) && assistive()),
            None => true,
        },
        Some(_) | None => true,
    }
}

/// [`refused_click`] for an event in hand.
pub fn refuses_click(event: &NSEvent, helpers: &[i64], assistive: impl FnOnce() -> bool) -> bool {
    refused_click(posted_by_the_host(event), source_process(event), helpers, assistive, program_of)
}

fn watch() -> MutexGuard<'static, Watch> {
    static WATCH: OnceLock<Mutex<Watch>> = OnceLock::new();
    WATCH.get_or_init(|| Mutex::new(Watch::new(tag()))).lock().unwrap_or_else(PoisonError::into_inner)
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX))
}

/// How long since the last hardware input, in milliseconds, when the system says.
pub(crate) fn hid_idle_ms() -> Option<u64> {
    // Outside the login session (a daemon, a build runner) the call waits on a window server connection that never comes: no reading.
    if !super::status::in_session() || !hid_idle_answers() {
        return None;
    }
    Duration::try_from_secs_f64(hid_idle_seconds()).ok().map(|idle| u64::try_from(idle.as_millis()).unwrap_or(u64::MAX))
}

fn hid_idle_seconds() -> f64 {
    // SAFETY: the call takes a source state's id and an event type, and gives a number of seconds.
    unsafe { CGEventSourceSecondsSinceLastEventType(HID_SYSTEM_STATE, ANY_INPUT) }
}

/// Whether the HID idle time answers here, asked once per process on a thread of its own: where the session check misreads a context, a
/// call that never returns costs that one thread and two seconds, never the caller.
fn hid_idle_answers() -> bool {
    static ANSWERS: OnceLock<bool> = OnceLock::new();
    *ANSWERS.get_or_init(|| {
        returns_within(Duration::from_secs(2), || {
            hid_idle_seconds();
        })
    })
}

/// Whether `call`, run on a thread of its own, returns within `limit`; one that doesn't is left to its thread.
fn returns_within(limit: Duration, call: impl FnOnce() + Send + 'static) -> bool {
    let (sent, answer) = std::sync::mpsc::channel();
    let asked = thread::Builder::new().name("hid-idle-probe".into()).spawn(move || {
        call();
        let _ = sent.send(());
    });
    asked.is_ok() && answer.recv_timeout(limit).is_ok()
}

/// Whether the person used the mouse or the keyboard in the last 1.5 seconds.
pub fn person_active() -> bool {
    watch().person_active(now(), hid_idle_ms())
}

/// The host is about to post one of its own events.
pub fn posting() {
    watch().posted(now());
}

/// What an event the monitors heard is, by its kind: a key with its code and modifiers, a modifier alone, or the pointer.
fn heard_of(event: &NSEvent) -> Heard {
    let kind = event.r#type();
    if kind == NSEventType::KeyDown {
        #[allow(clippy::cast_possible_truncation, reason = "the modifier flags sit in the low 32 bits")]
        let flags = event.modifierFlags().0 as u64;
        Heard::Key { code: event.keyCode(), modifiers: takeover::modifiers_of(flags) }
    } else if kind == NSEventType::FlagsChanged {
        Heard::Modifier
    } else {
        Heard::Pointer
    }
}

fn hear(event: &NSEvent, stop: &Arc<dyn Fn() + Send + Sync>) {
    let meant = watch().heard(heard_of(event), user_data(event), now());
    if meant == Meant::Stop {
        log::event("hands.stop_chord", &[]);
        // Off the main thread: pausing withdraws an Ask, which runs on it.
        let stop = Arc::clone(stop);
        if thread::Builder::new().name(String::from("sylo-stop")).spawn(move || stop()).is_err() {
            log::event("hands.stop_chord_unheard", &[]);
        }
    }
}

/// Starts the monitors, once for the app's life: the person's input stops Sylo's, and the chord calls `stop`. False when the main thread
/// couldn't be reached or the system gave no monitor; the HID system's idle time still stops input then, and the menu bar's Pause still
/// pauses.
pub fn install(handle: &AppHandle, stop: Arc<dyn Fn() + Send + Sync>) -> bool {
    super::on_main(handle, move |_main| {
        if MONITORS.with(|monitors| !monitors.borrow().is_empty()) {
            return Some(());
        }
        let elsewhere = Arc::clone(&stop);
        let global = RcBlock::new(move |event: NonNull<NSEvent>| {
            // SAFETY: AppKit hands the monitor an event that lives for the call.
            hear(unsafe { event.as_ref() }, &elsewhere);
        });
        let here = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
            // SAFETY: as above; the event goes on to the app unchanged.
            hear(unsafe { event.as_ref() }, &stop);
            event.as_ptr()
        });
        let global = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(heard_mask(), &global)?;
        // SAFETY: the handler gives back the event it was handed, which AppKit then delivers as it would have.
        let local = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(heard_mask(), &here) };
        MONITORS.with(|monitors| {
            let mut monitors = monitors.borrow_mut();
            monitors.push(global);
            monitors.extend(local);
        });
        Some(())
    })
    .is_some()
}

#[cfg(test)]
mod tests {
    use objc2::runtime::AnyClass;
    use objc2::sel;

    use std::thread;
    use std::time::Duration;

    use super::{CgEvent, all_pids, hid_idle_ms, is_assistive_app, is_assistive_helper, program_of, refused_click, returns_within, tag};

    #[test]
    fn the_hosts_mark_is_never_an_unmarked_events() {
        assert_ne!(tag(), 0);
        assert_eq!(tag() & 1, 1);
        assert_eq!(tag(), tag(), "one mark for the whole launch");
    }

    #[test]
    fn the_hid_idle_time_reads_as_milliseconds_or_nothing() {
        // On a machine with no person at it the number may be large, but it is never negative.
        assert!(hid_idle_ms().is_none_or(|idle| idle < u64::MAX));
    }

    // A call that never returns (the HID idle time outside the login session) is given up on at the limit, and one that returns is taken.
    #[test]
    fn a_call_that_never_returns_is_given_up_on() {
        let started = std::time::Instant::now();
        assert!(!returns_within(Duration::from_millis(200), || thread::sleep(Duration::from_secs(3600))));
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(returns_within(Duration::from_secs(5), || ()));
    }

    #[test]
    fn messages_sent_by_hand_are_as_appkit_declares_them() {
        let class = AnyClass::get(c"NSEvent").expect("NSEvent");
        class.verify_sel::<(), *const CgEvent>(sel!(CGEvent)).expect("-[NSEvent CGEvent]");
    }

    const VOICE_OVER: &str = "/System/Library/CoreServices/VoiceOver.app/Contents/MacOS/VoiceOver";
    const DAEMON: &str = "/usr/sbin/universalaccessd";

    #[test]
    fn a_click_is_the_person_s_from_the_hid_system_or_a_helper_that_was_running_before_the_ask() {
        let never = |_: i64| -> Option<String> { panic!("no program is looked up when the source decides") };
        let off = || false;
        let on = || true;
        let program = |program: &'static str| move |_: i64| Some(String::from(program));
        let helpers = [77_i64];
        for list in [&[][..], &helpers[..]] {
            assert!(!refused_click(false, Some(0), list, off, never), "the HID system's, which is the person's mouse or trackpad");
            assert!(refused_click(true, Some(0), list, on, never), "the host's own mark, whatever the source");
            assert!(refused_click(true, Some(77), list, on, program(VOICE_OVER)), "the host's mark, even from a helper's id");
            assert!(refused_click(false, None, list, on, never), "an event with no CGEvent is nobody's hardware");
            assert!(refused_click(false, Some(4242), list, on, never), "another program, which was no helper before the Ask");
        }
        assert!(!refused_click(false, Some(77), &helpers, off, program(VOICE_OVER)), "an assistive app's click counts whenever it runs");
        assert!(refused_click(false, Some(77), &[], on, never), "a process that was no helper before the Ask showed, which may have exec-ed one since");
        assert!(refused_click(false, Some(77), &helpers, on, program("/usr/bin/osascript")), "an id that now runs a program that runs any script");
        assert!(refused_click(false, Some(77), &helpers, on, |_| None), "a source whose program the system doesn't tell");
        // The always-running accessibility daemon counts only while the person's settings say an assistive feature is on.
        assert!(refused_click(false, Some(77), &helpers, off, program(DAEMON)), "the daemon's click with every assistive feature off");
        assert!(!refused_click(false, Some(77), &helpers, on, program(DAEMON)), "the daemon's click with one on");
        assert!(refused_click(false, Some(77), &[], on, never), "and only a daemon that ran before the Ask");
        for app in super::ASSISTIVE_APPS {
            assert!(is_assistive_app(app) && is_assistive_helper(app) && !refused_click(false, Some(77), &helpers, off, program(app)), "{app}");
            assert!(app.starts_with("/System/"), "{app} is where the system's protection keeps writers out");
        }
        for daemon in super::ASSISTIVE_DAEMONS {
            assert!(!is_assistive_app(daemon) && is_assistive_helper(daemon) && daemon.starts_with("/usr/sbin/"), "{daemon}");
        }
        for not in ["VoiceOver", "/tmp/VoiceOver", "/System/Library/CoreServices/VoiceOver.app/Contents/MacOS/VoiceOver/../x", ""] {
            assert!(!is_assistive_helper(not), "{not:?}");
        }
    }

    #[test]
    fn a_source_process_is_looked_up_by_its_id() {
        // SAFETY: getpid takes nothing and gives this process's id.
        let me = i64::from(unsafe { libc::getpid() });
        assert!(program_of(me).is_some_and(|program| program.starts_with('/')), "this process runs a program by its path");
        assert_eq!(program_of(0), None, "no program for id 0");
        assert_eq!(program_of(-1), None);
        assert_eq!(program_of(i64::MAX), None, "an id too large for a process id");
    }

    #[test]
    fn the_running_processes_are_listed_and_the_assistive_ones_picked_out_by_path() {
        // SAFETY: getpid takes nothing and gives this process's id.
        let me = i64::from(unsafe { libc::getpid() });
        assert!(all_pids().contains(&me), "this process is among those running");
        assert!(!super::assistive_pids().contains(&me), "and is no assistive helper");
    }
}
