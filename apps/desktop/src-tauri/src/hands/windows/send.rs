//! Input as the person's own hands make it, through `SendInput`: pointer moves and clicks, the wheel, Unicode text and named keys. Windows
//! sends them to the window in front, so a caller brings its target there first (`system::activate`) and checks the window at a point
//! (`system::window_at`) before it posts; every function here posts what it is told, and refuses nothing but a failed post. Events carry this
//! host's tag in their extra info, so a hook can tell them from the person's. A button that went down always gets its release.

#![allow(unsafe_code)]

use std::mem::size_of;

use windows::Win32::UI::Input::KeyboardAndMouse::{
    INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBD_EVENT_FLAGS, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MOUSE_EVENT_FLAGS,
    MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
    MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, MOUSEINPUT, SendInput, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SetCursorPos,
};

use super::model::{VirtualKey, WHEEL_DELTA};
use super::system::PerMonitor;

/// What every event of this host carries in its extra info, so a hook can tell it from the person's own.
pub const TAG: usize = 0x5359_4c4f;

/// Why input didn't all go: the system refused it (input blocked by another thread, or a window of a higher integrity level has the focus).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Refused {
    /// Some of the call's events went in before the refusal, so the app may have acted: a key acts as it goes down, whether its release goes or not.
    pub went: bool,
}

// Puts a batch of events in, and says how many of them went.
fn insert(inputs: &[INPUT]) -> usize {
    let Ok(size) = i32::try_from(size_of::<INPUT>()) else { return 0 };
    // SAFETY: a slice of fully initialised INPUT structures and the size of one, as the call wants them.
    unsafe { SendInput(inputs, size) as usize }
}

// The events of one call, put in batch by batch through `insert`, and whether any of them went in yet.
struct Posting<I> {
    insert: I,
    went: bool,
}

impl<I: FnMut(&[INPUT]) -> usize> Posting<I> {
    const fn new(insert: I) -> Self {
        Self { insert, went: false }
    }

    fn post(&mut self, inputs: &[INPUT]) -> Result<(), Refused> {
        let sent = (self.insert)(inputs);
        self.went |= sent > 0;
        if sent == inputs.len() { Ok(()) } else { Err(self.refused()) }
    }

    const fn refused(&self) -> Refused {
        Refused { went: self.went }
    }

    fn move_to(&mut self, x: i32, y: i32) -> Result<(), Refused> {
        let _aware = PerMonitor::enter();
        let (nx, ny) = normalized(x, y);
        self.post(&[mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, nx, ny, 0)])
    }

    // As `click`, with the pointer's place read by `at`.
    fn click(&mut self, (x, y): (i32, i32), right: bool, at: impl Fn() -> Option<(i32, i32)>) -> Result<(), Refused> {
        // The press goes where the pointer is, so the move is waited for: the pointer must be at the target (within a pixel of the scaling's
        // rounding) before the button goes down, or nothing is pressed.
        let mut arrived = false;
        for _ in 0..4 {
            self.move_to(x, y)?;
            std::thread::sleep(std::time::Duration::from_millis(40));
            if at().is_some_and(|(at_x, at_y)| (at_x - x).abs() <= 1 && (at_y - y).abs() <= 1) {
                arrived = true;
                break;
            }
        }
        if !arrived {
            return Err(self.refused());
        }
        let (down, up) = if right { (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP) } else { (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP) };
        self.post(&[mouse(down, 0, 0, 0)])?;
        std::thread::sleep(std::time::Duration::from_millis(12));
        self.post(&[mouse(up, 0, 0, 0)])
    }

    fn press(&mut self, key: VirtualKey, held: &[u16]) -> Result<(), Refused> {
        let plain = |vk: u16, up: bool| key_event(vk, 0, if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) });
        let mut down: Vec<INPUT> = held.iter().map(|vk| plain(*vk, false)).collect();
        down.push(key_event(key.code, 0, key_flags(key, false)));
        let sent = self.post(&down);
        std::thread::sleep(std::time::Duration::from_millis(12));
        let mut up = vec![key_event(key.code, 0, key_flags(key, true))];
        up.extend(held.iter().rev().map(|vk| plain(*vk, true)));
        // The releases go whether or not the presses did, and what went in of them counts too.
        let released = self.post(&up);
        sent.and(released).map_err(|_| self.refused())
    }
}

fn mouse(flags: MOUSE_EVENT_FLAGS, dx: i32, dy: i32, data: i32) -> INPUT {
    INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: flags, time: 0, dwExtraInfo: TAG } } }
}

fn key_event(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: TAG } } }
}

/// The pointer's place, as `(x, y)` in screen pixels.
pub fn pointer() -> Option<(i32, i32)> {
    let _aware = PerMonitor::enter();
    let mut point = windows::Win32::Foundation::POINT::default();
    // SAFETY: room for one point, which the call fills.
    unsafe { GetCursorPos(&raw mut point) }.ok()?;
    Some((point.x, point.y))
}

// A point of the virtual desktop as the 0..65535 range an absolute mouse event takes across it.
fn normalized(x: i32, y: i32) -> (i32, i32) {
    // SAFETY: the calls take a constant metric and give a number of pixels.
    let (left, top, width, height) = unsafe {
        (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN), GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN))
    };
    scale((x, y), (left, top, width, height))
}

/// A screen point as the absolute coordinates `SendInput` takes over a virtual desktop whose left, top, width and height are given.
pub fn scale((x, y): (i32, i32), (left, top, width, height): (i32, i32, i32, i32)) -> (i32, i32) {
    let along = |value: i32, origin: i32, extent: i32| {
        let span = i64::from(extent.max(2) - 1);
        let at = (i64::from(value) - i64::from(origin)).clamp(0, span);
        // Rounded to the nearest, so the event lands in the pixel and not on its edge.
        i32::try_from((at * 65535 + span / 2) / span).unwrap_or(65535)
    };
    (along(x, left, width), along(y, top, height))
}

/// Puts the pointer back where it was, without an event.
pub fn restore_pointer((x, y): (i32, i32)) {
    let _aware = PerMonitor::enter();
    // SAFETY: a point of any value; the call only moves the pointer.
    unsafe { SetCursorPos(x, y).ok() };
}

/// One press and release of the left or right button at a screen point; the release always follows a press that went.
pub fn click(x: i32, y: i32, right: bool) -> Result<(), Refused> {
    Posting::new(insert).click((x, y), right, pointer)
}

/// Turns the wheel at a screen point: `vertical` clicks (positive is up) and `horizontal` clicks (positive is left), a click being one line.
pub fn scroll(x: i32, y: i32, vertical: i32, horizontal: i32) -> Result<(), Refused> {
    let mut posting = Posting::new(insert);
    posting.move_to(x, y)?;
    if vertical != 0 {
        posting.post(&[mouse(MOUSEEVENTF_WHEEL, 0, 0, vertical.saturating_mul(WHEEL_DELTA))])?;
    }
    if horizontal != 0 {
        // The horizontal wheel counts positive to the right.
        posting.post(&[mouse(MOUSEEVENTF_HWHEEL, 0, 0, horizontal.saturating_neg().saturating_mul(WHEEL_DELTA))])?;
    }
    Ok(())
}

/// Types UTF-16 units into the focused element as Unicode, whatever the keyboard layout: each unit goes down and up, a character's two
/// halves of a surrogate pair together.
pub fn type_units(units: &[u16]) -> Result<(), Refused> {
    let mut events = Vec::with_capacity(units.len() * 2);
    for unit in units {
        events.push(key_event(0, *unit, KEYEVENTF_UNICODE));
        events.push(key_event(0, *unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
    }
    Posting::new(insert).post(&events)
}

fn key_flags(key: VirtualKey, up: bool) -> KEYBD_EVENT_FLAGS {
    let mut flags = KEYBD_EVENT_FLAGS(0);
    if key.extended {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    if up {
        flags |= KEYEVENTF_KEYUP;
    }
    flags
}

/// Presses one key with the modifiers held (their virtual keys), and releases them all, in reverse, even when the key itself was refused.
pub fn press(key: VirtualKey, held: &[u16]) -> Result<(), Refused> {
    Posting::new(insert).press(key, held)
}

/// A tap of a key that nothing is bound to (virtual key 0xE8, unassigned), which presses nothing in the app that has the front.
pub fn tap_unassigned() {
    let tap = [key_event(0xE8, 0, KEYBD_EVENT_FLAGS(0)), key_event(0xE8, 0, KEYEVENTF_KEYUP)];
    Posting::new(insert).post(&tap).ok();
}

/// Lets a program that isn't in front take the front: the system's foreground lock opens to a process that just made input.
pub fn unlock_foreground() {
    tap_unassigned();
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use windows::Win32::UI::Input::KeyboardAndMouse::{INPUT, KEYEVENTF_KEYUP};

    use super::super::after_post;
    use super::super::model::{VK_CONTROL, virtual_key};
    use super::{Posting, Refused, scale};
    use crate::hands::input::NotActed;
    use crate::hands::ops::Code;

    const STARTED: Result<(), NotActed> = Err(NotActed { code: Code::Failed, detail: None, started: true });

    // `SendInput` as a test has it: of a call's `n`th batch the first `takes[n]` events go in, and are kept in `went`.
    fn system<'a>(takes: &'a [usize], went: &'a RefCell<Vec<INPUT>>) -> impl FnMut(&[INPUT]) -> usize + 'a {
        let mut batch = 0;
        move |inputs: &[INPUT]| {
            let taken = takes.get(batch).map_or(0, |taken| (*taken).min(inputs.len()));
            batch += 1;
            went.borrow_mut().extend_from_slice(&inputs[..taken]);
            taken
        }
    }

    // A key event's virtual key, and whether it is the key's release.
    fn key_of(input: &INPUT) -> (u16, bool) {
        // SAFETY: a press posts keyboard events alone, so the union holds one.
        let key = unsafe { input.Anonymous.ki };
        (key.wVk.0, key.dwFlags.contains(KEYEVENTF_KEYUP))
    }

    // A key acts as it goes down: a press whose release the system refused after its key went down has started the call, which fails and is
    // never refused. So does one whose release alone went in.
    #[test]
    fn a_press_whose_key_went_down_and_whose_release_was_refused_has_started() {
        let enter = virtual_key("return").expect("a key");
        let went = RefCell::new(Vec::new());
        let pressed = Posting::new(system(&[1, 0], &went)).press(enter, &[]);
        assert_eq!(went.borrow().iter().map(key_of).collect::<Vec<_>>(), [(enter.code, false)], "down, and no release");
        assert_eq!(pressed, Err(Refused { went: true }));
        assert_eq!(after_post(false, pressed), STARTED);
        let went = RefCell::new(Vec::new());
        let released = Posting::new(system(&[0, 1], &went)).press(enter, &[VK_CONTROL]);
        assert_eq!(went.borrow().iter().map(key_of).collect::<Vec<_>>(), [(enter.code, true)], "the presses refused, the key's release went");
        assert_eq!(released, Err(Refused { went: true }));
        assert_eq!(after_post(false, released), STARTED);
    }

    // A press the system took none of changed nothing: it is refused, unless an earlier post of the same call went in.
    #[test]
    fn a_press_that_put_nothing_in_is_refused() {
        let enter = virtual_key("return").expect("a key");
        let went = RefCell::new(Vec::new());
        let pressed = Posting::new(system(&[0, 0], &went)).press(enter, &[VK_CONTROL]);
        assert!(went.borrow().is_empty());
        assert_eq!(pressed, Err(Refused { went: false }));
        assert_eq!(after_post(false, pressed), Err(NotActed::before_anything(Code::Failed)));
        assert_eq!(after_post(true, pressed), STARTED, "a post of the same call went in before it");
        assert_eq!(Posting::new(system(&[2, 2], &went)).press(enter, &[VK_CONTROL]), Ok(()));
        assert_eq!(went.borrow().len(), 4);
    }

    // A button acts as it goes down, as a key does; a click whose pointer never arrived has moved it, which counts as input that went in.
    #[test]
    fn a_click_that_put_any_event_in_has_started() {
        let arrived = || Some((10, 20));
        let went = RefCell::new(Vec::new());
        assert_eq!(Posting::new(system(&[1, 1, 0], &went)).click((10, 20), false, arrived), Err(Refused { went: true }));
        assert_eq!(went.borrow().len(), 2, "the move and the button's press");
        assert_eq!(Posting::new(system(&[1; 4], &went)).click((10, 20), true, || None), Err(Refused { went: true }), "moved, never arrived");
        let went = RefCell::new(Vec::new());
        assert_eq!(Posting::new(system(&[], &went)).click((10, 20), false, arrived), Err(Refused { went: false }));
        assert!(went.borrow().is_empty());
    }

    #[test]
    fn a_screen_point_is_scaled_over_the_virtual_desktop() {
        assert_eq!(scale((0, 0), (0, 0, 1920, 1080)), (0, 0));
        assert_eq!(scale((1919, 1079), (0, 0, 1920, 1080)), (65535, 65535));
        let (x, _) = scale((960, 0), (0, 0, 1920, 1080));
        assert!((32000..33500).contains(&x), "{x}");
        // A display to the left makes the desktop start at a negative x.
        assert_eq!(scale((-1920, 0), (-1920, 0, 3840, 1080)), (0, 0));
        assert_eq!(scale((1919, 0), (-1920, 0, 3840, 1080)).0, 65535);
        assert_eq!(scale((-5000, 5000), (0, 0, 100, 100)), (0, 65535), "outside is clamped to the edge");
    }
}
