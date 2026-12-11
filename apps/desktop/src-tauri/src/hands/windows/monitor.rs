//! Take-over and the stop chord on a PC, as `macos::monitor` is a Mac's. Low-level hooks hear every key of the session, so they are in place only
//! while a call runs and `LINGER` after, and keep only when an event came and whether it was the chord. What `SendInput` posts, the host's own
//! included, the system marks injected: passing over those leaves the person's own hands, and another program's input still stops Sylo's through
//! the idle time. Windows drops a low-level hook it timed out on without telling its owner, so they are placed anew at each call, and whenever
//! input reached the system that they never heard.

#![allow(unsafe_code)]

use std::cell::{Cell, RefCell};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{HINSTANCE, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::SystemInformation::GetTickCount;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetMessageW, HC_ACTION, HHOOK, KBDLLHOOKSTRUCT, KillTimer, LLKHF_INJECTED, LLKHF_LOWER_IL_INJECTED, LLMHF_INJECTED,
    LLMHF_LOWER_IL_INJECTED, MSG, MSLLHOOKSTRUCT, PostThreadMessageW, SetTimer, SetWindowsHookExW, UnhookWindowsHookEx, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_APP,
    WM_KEYDOWN, WM_SYSKEYDOWN, WM_TIMER,
};
use windows::core::PCWSTR;

use super::super::input::OVERLAY_QUIET_MS;
use super::super::log;
use super::super::takeover::{Heard, Meant, Watch};
use super::model::{STOP_CHORD, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT};
use super::send::{self, TAG};
use super::system;

/// How long the hooks stay once no call runs: one piece of work's steps follow each other within a few seconds (`input::OVERLAY_QUIET_MS`), so
/// the chord pressed between two of them still pauses.
pub const LINGER: Duration = Duration::from_millis(OVERLAY_QUIET_MS);
/// How often, in milliseconds, the hooks' thread looks whether it may end and whether the hooks still hear.
const LOOK_EVERY_MS: u32 = 1000;
/// How old an input must be before hooks that never heard it count as gone. Provisional, not measured: the system waits on a low-level hook
/// before it passes an event on, and the hooks' thread does nothing else, so live hooks have heard an input well within this.
pub const HEARD_WITHIN_MS: u64 = 500;
/// How the chord is written for the person, on the overlay's pill.
pub const STOP_CHORD_SHOWN: &str = "Ctrl+Alt+Win+.";
/// The host's own message to the hooks' thread: place them anew.
const REPLACE: u32 = WM_APP + 0x53;

/// What the chord calls: the person's Pause, off the hooks' thread.
pub type Stop = Arc<dyn Fn() + Send + Sync>;

thread_local! {
    // What the chord calls, on the hooks' own thread, which is where the system calls them.
    static STOP: RefCell<Option<Stop>> = const { RefCell::new(None) };
    // Whether the chord's period is down, so its repeats and its release are kept from the apps too, and it pauses once.
    static PERIOD_HELD: Cell<bool> = const { Cell::new(false) };
}

/// The system's tick count when either hook last heard any event, injected or not.
static HEARD: AtomicU32 = AtomicU32::new(0);

fn tick() -> u32 {
    // SAFETY: the call takes nothing and gives the milliseconds since the system started, as a wrapping 32-bit count.
    unsafe { GetTickCount() }
}

fn watch() -> MutexGuard<'static, Watch> {
    static WATCH: OnceLock<Mutex<Watch>> = OnceLock::new();
    WATCH.get_or_init(|| Mutex::new(Watch::new(TAG as i64))).lock().unwrap_or_else(PoisonError::into_inner)
}

/// Whether the person used the mouse or the keyboard in the last 1.5 seconds, at `now` on the host's clock: an event the hooks heard, or the idle
/// time ending then, unless just after one of the host's own events.
pub fn person_active(now: u64) -> bool {
    watch().person_active(now, system::idle_ms())
}

/// The host is about to post one of its own events, at `now`.
pub fn posting(now: u64) {
    watch().posted(now);
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX))
}

/// One event a hook heard, as far as take-over and the chord need it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Input {
    /// The mouse moved, a button went down or up, or a wheel turned.
    Pointer { injected: bool },
    /// A key went down or up, by its virtual key.
    Key { vk: u16, down: bool, injected: bool },
}

/// The modifiers held as a key goes down, as the keyboard's state says, whoever pressed them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Held {
    pub control: bool,
    pub alt: bool,
    pub windows: bool,
    pub shift: bool,
}

impl Held {
    fn now() -> Self {
        Self {
            control: system::key_down(VK_CONTROL),
            alt: system::key_down(VK_MENU),
            windows: system::key_down(VK_LWIN) || system::key_down(VK_RWIN),
            shift: system::key_down(VK_SHIFT),
        }
    }
}

/// Whether a key going down is the stop chord: the period key with Control, Alt and the Windows key held, and Shift not.
pub fn is_stop_chord(vk: u16, held: Held) -> bool {
    vk == STOP_CHORD.1 && held.control && held.alt && held.windows && !held.shift
}

/// Whether an event goes on to the apps and the shell, or is kept from them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pass {
    On,
    Kept,
}

/// What one event means and whether it goes on. One the system marked injected means nothing and goes on. The period that completes the chord
/// is the stop, and it, its repeats and its release are kept from the apps and the shell, so neither the app in front nor Windows' own Win+period
/// gets them; `period_held` says whether that period is down, and `held` is read only for a period going down that could be it.
pub fn heard(input: Input, period_held: &mut bool, held: impl FnOnce() -> Held) -> (Option<Meant>, Pass) {
    match input {
        Input::Pointer { injected: true } | Input::Key { injected: true, .. } => (None, Pass::On),
        Input::Key { vk, down, .. } if vk == STOP_CHORD.1 && *period_held => {
            *period_held = down;
            (Some(Meant::Person), Pass::Kept)
        }
        Input::Key { vk, down: true, .. } if vk == STOP_CHORD.1 && is_stop_chord(vk, held()) => {
            *period_held = true;
            (Some(Meant::Stop), Pass::Kept)
        }
        Input::Pointer { .. } | Input::Key { .. } => (Some(Meant::Person), Pass::On),
    }
}

// An event as the watch takes it: the person's, and never the Mac's chord, whose key codes are not Windows' (`is_stop_chord` tells it here).
const fn heard_of(input: Input) -> Heard {
    match input {
        Input::Pointer { .. } => Heard::Pointer,
        Input::Key { .. } => Heard::Modifier,
    }
}

fn hear(input: Input) -> Pass {
    HEARD.store(tick(), Ordering::Relaxed);
    let (meant, pass) = PERIOD_HELD.with(|period| {
        let mut held = period.get();
        let said = heard(input, &mut held, Held::now);
        period.set(held);
        said
    });
    let Some(meant) = meant else { return pass };
    // No event that means anything is the host's own: the injected ones mean nothing, so none carries its tag.
    watch().heard(heard_of(input), 0, now());
    if meant == Meant::Stop {
        // The shell opens Start on the Windows key's release when no other key went down while it was held, and the chord's period is kept from
        // it: a key bound to nothing goes down in its place. Its release is never kept, which would leave the key held in the system's state.
        send::tap_unassigned();
        let stop = STOP.with(|stop| stop.borrow().clone());
        // Off the hooks' thread, which must answer the system at once: pausing withdraws an Ask and waits on locks.
        let pausing = thread::Builder::new().name(String::from("sylo-stop")).spawn(move || {
            log::event("hands.stop_chord", &[]);
            if let Some(stop) = stop {
                stop();
            }
        });
        if pausing.is_err() {
            log::event("hands.stop_chord_unheard", &[]);
        }
    }
    pass
}

unsafe extern "system" fn mouse_heard(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if u32::try_from(code) == Ok(HC_ACTION) {
        // SAFETY: for HC_ACTION the system passes a MSLLHOOKSTRUCT that lives for the call.
        let event = unsafe { &*(lparam.0 as *const MSLLHOOKSTRUCT) };
        hear(Input::Pointer { injected: event.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED) != 0 });
    }
    // SAFETY: what the system called the hook with, passed on unchanged, as every hook must.
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

unsafe extern "system" fn key_heard(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if u32::try_from(code) == Ok(HC_ACTION) {
        // SAFETY: for HC_ACTION the system passes a KBDLLHOOKSTRUCT that lives for the call.
        let event = unsafe { &*(lparam.0 as *const KBDLLHOOKSTRUCT) };
        let injected = (event.flags & (LLKHF_INJECTED | LLKHF_LOWER_IL_INJECTED)).0 != 0;
        let down = matches!(u32::try_from(wparam.0), Ok(WM_KEYDOWN | WM_SYSKEYDOWN));
        // A low-level hook keeps an event from everyone else by answering non-zero and calling no further hook.
        if hear(Input::Key { vk: u16::try_from(event.vkCode).unwrap_or(0), down, injected }) == Pass::Kept {
            return LRESULT(1);
        }
    }
    // SAFETY: as above.
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

/// Whether the hooks have gone deaf: input reached the system `idle` milliseconds ago, after the last event they heard `heard_age` ago, and long
/// enough ago (`HEARD_WITHIN_MS`) that live hooks would have heard it.
pub fn deaf(heard_age: u64, idle: u64) -> bool {
    idle < heard_age && idle >= HEARD_WITHIN_MS
}

fn deaf_now() -> bool {
    let heard_age = u64::from(tick().wrapping_sub(HEARD.load(Ordering::Relaxed)));
    system::idle_ms().is_some_and(|idle| deaf(heard_age, idle))
}

/// The hooks' life, shared with their thread: whether a call runs, since when none has, the thread's id once its hooks are in place, and whether
/// the thread has ended.
#[derive(Debug)]
pub struct Life {
    working: bool,
    idle_since: Instant,
    thread: u32,
    ended: bool,
}

impl Life {
    fn working() -> Self {
        Self { working: true, idle_since: Instant::now(), thread: 0, ended: false }
    }
}

/// Whether the hooks may go: no call runs, and none has for `LINGER`.
pub fn may_end(working: bool, idle_for: Duration) -> bool {
    !working && idle_for >= LINGER
}

// Ends the hooks' life once it may, under the lock `Monitor::working` takes too, so a call that starts meanwhile finds it going on or ended,
// never ending; a message is posted to the thread only while it hasn't, so its id never names another thread.
fn ends(life: &Mutex<Life>) -> bool {
    let mut life = life.lock().unwrap_or_else(PoisonError::into_inner);
    life.ended = may_end(life.working, life.idle_since.elapsed());
    life.ended
}

/// What starts the hooks' thread for a life, and says whether they are in place.
type Starter = fn(Arc<Mutex<Life>>, Stop) -> bool;
/// What asks a live thread to place its hooks anew.
type Renewer = fn(&Life);

/// Take-over's hooks for the host's life: in place while a call runs and `LINGER` after, placed anew with each call, then gone.
pub struct Monitor {
    stop: Stop,
    start: Starter,
    renew: Renewer,
    life: Mutex<Option<Arc<Mutex<Life>>>>,
}

impl Monitor {
    /// The hooks, whose chord calls `stop`.
    pub fn new(stop: Stop) -> Self {
        Self { stop, start: hook, renew: ask_to_replace, life: Mutex::new(None) }
    }

    /// One that never puts a hook in place, for the tests of what holds it.
    #[cfg(test)]
    pub fn unhooked() -> Self {
        Self { stop: Arc::new(|| {}), start: |_, _| false, renew: |_| {}, life: Mutex::new(None) }
    }

    /// A call runs, or none does any more: the hooks go in place, or are placed anew, or start counting down to going.
    pub fn working(&self, working: bool) {
        let mut current = self.life.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(life) = current.as_ref() {
            let mut life = life.lock().unwrap_or_else(PoisonError::into_inner);
            if !life.ended {
                if life.working && !working {
                    life.idle_since = Instant::now();
                }
                if working {
                    (self.renew)(&life);
                }
                life.working = working;
                return;
            }
        }
        *current = None;
        if working {
            let life = Arc::new(Mutex::new(Life::working()));
            if (self.start)(Arc::clone(&life), Arc::clone(&self.stop)) {
                *current = Some(life);
            } else {
                log::event("hands.monitor_unavailable", &[]);
            }
        }
    }

    #[cfg(test)]
    fn life(&self) -> Option<Arc<Mutex<Life>>> {
        self.life.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }
}

// Called under the life's lock while it hasn't ended, so the thread is there to take the message.
fn ask_to_replace(life: &Life) {
    if life.thread != 0 {
        // SAFETY: a thread id this module's thread gave, which stands until it marks its life ended under the lock held here.
        let _ = unsafe { PostThreadMessageW(life.thread, REPLACE, WPARAM(0), LPARAM(0)) };
    }
}

/// Puts both hooks in place on a thread of their own, which serves them until their life ends, and says whether they are in place. The thread
/// must keep taking messages: the system calls a low-level hook through its owner's queue, and waits for each.
fn hook(life: Arc<Mutex<Life>>, stop: Stop) -> bool {
    let (placed, placing) = mpsc::channel();
    let started = thread::Builder::new().name(String::from("sylo-hands-monitor")).spawn(move || {
        STOP.with(|held| held.replace(Some(stop)));
        let hooks = place();
        if hooks.is_some() {
            // SAFETY: the call takes nothing and gives this thread's id.
            life.lock().unwrap_or_else(PoisonError::into_inner).thread = unsafe { GetCurrentThreadId() };
        }
        let _ = placed.send(hooks.is_some());
        let Some(mut hooks) = hooks else {
            life.lock().unwrap_or_else(PoisonError::into_inner).ended = true;
            return;
        };
        serve(&life, &mut hooks);
        life.lock().unwrap_or_else(PoisonError::into_inner).ended = true;
        unhook(hooks);
    });
    started.is_ok() && placing.recv().unwrap_or(false)
}

// The hooks' messages until their life ends, placing them anew when asked or when they missed input. Input on the secure desktop (the lock
// screen, a UAC prompt) never reaches them, so while it shows, and at the first look after, everything up to then counts as heard.
fn serve(life: &Mutex<Life>, hooks: &mut (HHOOK, HHOOK)) {
    // SAFETY: a timer of this thread's own, with no window and no procedure: the system posts WM_TIMER to this thread's queue.
    let timer = unsafe { SetTimer(None, 0, LOOK_EVERY_MS, None) };
    let mut was_locked = false;
    let mut message = MSG::default();
    // SAFETY: a place for each message, on the thread the hooks belong to, which is all its messages are for.
    while unsafe { GetMessageW(&raw mut message, None, 0, 0) }.0 > 0 {
        match message.message {
            WM_TIMER => {
                if ends(life) {
                    break;
                }
                let locked = system::locked();
                if locked || was_locked {
                    HEARD.store(tick(), Ordering::Relaxed);
                } else if deaf_now() {
                    replace(hooks, true);
                }
                was_locked = locked;
            }
            REPLACE => replace(hooks, deaf_now()),
            // SAFETY: the message GetMessageW just gave.
            _ => unsafe {
                DispatchMessageW(&raw const message);
            },
        }
    }
    // SAFETY: the timer this thread made, ended once.
    unsafe { KillTimer(None, timer).ok() };
}

// Places the hooks anew, the new pair before the old goes, so no event passes between them unheard. Logged when it was needed: the old ones
// had missed input, or the system had already taken them away.
fn replace(hooks: &mut (HHOOK, HHOOK), missed: bool) {
    let Some(fresh) = place() else {
        log::event("hands.monitor_unavailable", &[]);
        return;
    };
    let gone = !unhook(std::mem::replace(hooks, fresh));
    HEARD.store(tick(), Ordering::Relaxed);
    if missed || gone {
        log::event("hands.monitor_replaced", &[]);
    }
}

// Both hooks, or neither: one alone would hear half of the person.
fn place() -> Option<(HHOOK, HHOOK)> {
    // SAFETY: no name asks for this program's own module, which stays loaded.
    let module = unsafe { GetModuleHandleW(PCWSTR::null()) }.ok()?;
    // SAFETY: a low-level hook with this module's own procedure, which lives as long as the process; global, as a low-level hook must be.
    let mouse = unsafe { SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_heard), Some(HINSTANCE(module.0)), 0) }.ok()?;
    // SAFETY: as above.
    match unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(key_heard), Some(HINSTANCE(module.0)), 0) } {
        Ok(keys) => {
            HEARD.store(tick(), Ordering::Relaxed);
            Some((mouse, keys))
        }
        Err(_) => {
            // SAFETY: the hook just placed, taken away once.
            unsafe { UnhookWindowsHookEx(mouse).ok() };
            None
        }
    }
}

// Takes both hooks away, and says whether both were still there to take.
fn unhook((mouse, keys): (HHOOK, HHOOK)) -> bool {
    // SAFETY: the hooks this thread placed, each taken away once.
    let (mouse, keys) = unsafe { (UnhookWindowsHookEx(mouse), UnhookWindowsHookEx(keys)) };
    mouse.is_ok() && keys.is_ok()
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use super::{HEARD_WITHIN_MS, Held, Input, LINGER, Life, Monitor, Pass, STOP_CHORD_SHOWN, deaf, heard, heard_of, is_stop_chord, may_end};
    use crate::hands::takeover::{Heard, Meant, PERIOD_KEY, Watch, is_stop_chord as is_the_macs_chord};
    use crate::hands::windows::model::{self, VK_CONTROL, VK_LWIN, VK_MENU};

    const PERIOD: u16 = 0xBE;
    const CHORD: Held = Held { control: true, alt: true, windows: true, shift: false };

    fn key(vk: u16, down: bool) -> Input {
        Input::Key { vk, down, injected: false }
    }

    #[test]
    fn the_chord_is_control_alt_windows_and_period_and_nothing_else() {
        assert!(is_stop_chord(PERIOD, CHORD));
        assert_eq!(model::STOP_CHORD, ([VK_CONTROL, VK_MENU, VK_LWIN], PERIOD), "the period the chord names is this one");
        for held in
            [Held { shift: true, ..CHORD }, Held { control: false, ..CHORD }, Held { alt: false, ..CHORD }, Held { windows: false, ..CHORD }, Held::default()]
        {
            assert!(!is_stop_chord(PERIOD, held), "{held:?}");
        }
        for other in [0xBC, 0x6E, 0x2F, u16::from(b'A')] {
            assert!(!is_stop_chord(other, CHORD), "the comma, the keypad's decimal point, Help and A: {other:#x}");
        }
        assert_eq!(STOP_CHORD_SHOWN, "Ctrl+Alt+Win+.");
    }

    #[test]
    fn only_what_the_system_didnt_mark_injected_is_the_persons_and_only_their_period_stops() {
        let never = || -> Held { panic!("the keyboard's state is read only for a period going down") };
        let mut held = false;
        assert_eq!(heard(Input::Pointer { injected: false }, &mut held, never), (Some(Meant::Person), Pass::On), "their mouse, trackpad or wheel");
        assert_eq!(heard(Input::Pointer { injected: true }, &mut held, never), (None, Pass::On), "an injected move or click, the host's own among them");
        assert_eq!(heard(key(u16::from(b'A'), true), &mut held, never), (Some(Meant::Person), Pass::On));
        assert_eq!(heard(key(u16::from(b'A'), false), &mut held, never), (Some(Meant::Person), Pass::On), "a key let go is theirs too");
        let injected = Input::Key { vk: PERIOD, down: true, injected: true };
        assert_eq!(heard(injected, &mut held, never), (None, Pass::On), "an injected period never pauses, whatever is held");
        assert_eq!(heard(key(PERIOD, true), &mut held, Held::default), (Some(Meant::Person), Pass::On), "a plain period");
        assert_eq!(heard(key(PERIOD, false), &mut held, never), (Some(Meant::Person), Pass::On));
        assert!(!held);
    }

    // The chord's period, its repeats and its release are kept from the apps and the shell, it pauses once however long it is held, and the keys
    // around it (Control, Alt and the Windows key, their releases included) go on, so none is left held in the system's state.
    #[test]
    fn the_chords_period_is_kept_from_everyone_and_pauses_once() {
        let never = || -> Held { panic!("read only for a period that could start the chord") };
        let mut held = false;
        for modifier in [VK_CONTROL, VK_MENU, VK_LWIN] {
            assert_eq!(heard(key(modifier, true), &mut held, never), (Some(Meant::Person), Pass::On));
        }
        assert_eq!(heard(key(PERIOD, true), &mut held, || CHORD), (Some(Meant::Stop), Pass::Kept));
        assert!(held);
        assert_eq!(heard(key(PERIOD, true), &mut held, never), (Some(Meant::Person), Pass::Kept), "a repeat is kept and pauses nothing more");
        let injected = Input::Key { vk: PERIOD, down: false, injected: true };
        assert_eq!(heard(injected, &mut held, never), (None, Pass::On), "an injected release is not the person's");
        assert!(held);
        assert_eq!(heard(key(PERIOD, false), &mut held, never), (Some(Meant::Person), Pass::Kept), "its release is kept too");
        assert!(!held);
        assert_eq!(heard(key(VK_LWIN, false), &mut held, never), (Some(Meant::Person), Pass::On), "the Windows key's release goes on");
        assert_eq!(heard(key(PERIOD, true), &mut held, Held::default), (Some(Meant::Person), Pass::On), "the next plain period goes on");
    }

    #[test]
    fn the_watch_takes_the_persons_events_and_never_reads_a_windows_key_as_the_macs_chord() {
        let mac = crate::hands::keys::parse("ctrl+opt+cmd+.").expect("a chord").modifiers;
        assert!(is_the_macs_chord(PERIOD_KEY, mac));
        let mut watch = Watch::new(super::TAG as i64);
        for input in [Input::Pointer { injected: false }, key(PERIOD_KEY, true)] {
            assert_ne!(heard_of(input), Heard::Key { code: PERIOD_KEY, modifiers: mac });
            assert_eq!(watch.heard(heard_of(input), 0, 1_000), Meant::Person, "{input:?}");
        }
        assert!(watch.person_active(1_000, None));
    }

    #[test]
    fn the_hooks_go_only_once_no_call_has_run_for_a_while() {
        assert!(!may_end(true, Duration::from_secs(3600)), "never while a call runs");
        assert!(!may_end(false, LINGER - Duration::from_millis(1)), "nor between two steps of one piece of work");
        assert!(may_end(false, LINGER));
        assert_eq!(LINGER, Duration::from_secs(10));
    }

    // Hooks the system took away hear nothing more: input newer than the last they heard, and old enough that live ones would have, says so.
    #[test]
    fn hooks_that_missed_input_have_gone_deaf() {
        assert!(deaf(5_000, HEARD_WITHIN_MS), "input half a second ago, nothing heard for five");
        assert!(!deaf(5_000, HEARD_WITHIN_MS - 1), "too new to tell: live hooks may not have been called yet");
        assert!(!deaf(300, 2_000), "they heard something after the last input");
        assert!(!deaf(2_000, 2_000), "they heard the last input itself");
        assert!(!deaf(0, 0));
    }

    static STARTS: AtomicU64 = AtomicU64::new(0);
    static RENEWS: AtomicU64 = AtomicU64::new(0);

    fn counted() -> Monitor {
        Monitor {
            stop: Arc::new(|| {}),
            start: |_, _| {
                STARTS.fetch_add(1, Ordering::SeqCst);
                true
            },
            renew: |_| {
                RENEWS.fetch_add(1, Ordering::SeqCst);
            },
            life: Mutex::new(None),
        }
    }

    // What holds the hooks, with a starter that counts and places nothing: in place from the first call, placed anew with each call after, kept
    // while it counts down from the last, and in place anew once their thread has ended.
    #[test]
    fn the_hooks_are_placed_with_the_first_call_anew_with_each_after_and_again_once_they_have_gone() {
        let monitor = counted();
        let (starts, renews) = (STARTS.load(Ordering::SeqCst), RENEWS.load(Ordering::SeqCst));
        monitor.working(false);
        assert!(monitor.life().is_none(), "nothing is placed while no call runs");
        monitor.working(true);
        monitor.working(true);
        assert_eq!(STARTS.load(Ordering::SeqCst) - starts, 1, "placed once");
        assert_eq!(RENEWS.load(Ordering::SeqCst) - renews, 1, "and placed anew with the next call, in case the system took them");
        let life = monitor.life().expect("in place");
        monitor.working(false);
        {
            let life = life.lock().expect("the life");
            assert!(!life.working && !life.ended && life.idle_since.elapsed() < LINGER, "counting down");
        }
        assert_eq!(RENEWS.load(Ordering::SeqCst) - renews, 1, "no call, no new hooks");
        monitor.working(true);
        assert!(life.lock().expect("the life").working, "a call within the linger keeps them");
        assert_eq!((STARTS.load(Ordering::SeqCst) - starts, RENEWS.load(Ordering::SeqCst) - renews), (1, 2));
        // Their thread ended (its time ran out, or it could place nothing): the next call places them on a new one.
        life.lock().expect("the life").ended = true;
        monitor.working(false);
        assert!(monitor.life().is_none());
        monitor.working(true);
        assert_eq!((STARTS.load(Ordering::SeqCst) - starts, RENEWS.load(Ordering::SeqCst) - renews), (2, 2));
    }

    #[test]
    fn hooks_that_cant_be_placed_are_tried_again_with_the_next_call() {
        let monitor = Monitor::unhooked();
        monitor.working(true);
        assert!(monitor.life().is_none(), "the idle time is all that stops input meanwhile");
        monitor.working(false);
        monitor.working(true);
        assert!(monitor.life().is_none());
    }

    #[test]
    fn a_life_is_marked_ended_once_no_call_has_run_for_the_linger() {
        let life = Mutex::new(Life { working: false, idle_since: Instant::now().checked_sub(LINGER).expect("a past"), thread: 0, ended: false });
        assert!(super::ends(&life) && life.lock().expect("the life").ended);
        let life = Mutex::new(Life::working());
        assert!(!super::ends(&life) && !life.lock().expect("the life").ended);
    }

    /// Run by hand with the person at this PC: `cargo test --lib hands::windows::monitor::tests::by_hand -- --ignored --nocapture`. Places the real
    /// hooks for a minute at most and takes them away.
    #[test]
    #[ignore = "needs a person at this PC to move the mouse and press Control, Alt, the Windows key and period"]
    fn by_hand_the_persons_input_is_heard_and_the_chord_pauses() {
        let (paused, pauses) = std::sync::mpsc::channel();
        let monitor = Monitor::new(Arc::new(move || {
            let _ = paused.send(());
        }));
        monitor.working(true);
        assert!(monitor.life().is_some(), "the hooks are in place");
        monitor.working(true);
        println!("Move the mouse, then press Control+Alt+Windows+period: no period should reach this window, and Start should not open.");
        assert!(pauses.recv_timeout(Duration::from_secs(60)).is_ok(), "the chord paused");
        assert!(super::person_active(super::now()), "and the person is active");
        {
            let life = monitor.life().expect("in place");
            let mut life = life.lock().expect("the life");
            life.working = false;
            life.idle_since = Instant::now().checked_sub(LINGER).expect("a past");
        }
        std::thread::sleep(Duration::from_millis(1500));
        assert!(monitor.life().expect("its life").lock().expect("the life").ended, "the hooks went");
    }
}
