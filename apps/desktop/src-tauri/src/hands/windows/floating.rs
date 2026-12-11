//! A window of the host's own on a thread of its own: the Ask and the overlay. Messages reach it only under the lock its thread takes
//! before destroying it, as a window's handle may name another program's window once it has gone.

#![allow(unsafe_code)]

use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;

use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CreateFontIndirectW, DRAW_TEXT_FORMAT, DT_CALCRECT, DeleteObject, DrawTextW, GetSysColor, HDC, HFONT, HGDIOBJ, LOGFONTW, SYS_COLOR_INDEX,
};
use windows::Win32::UI::HiDpi::SystemParametersInfoForDpi;
use windows::Win32::UI::WindowsAndMessaging::{
    DestroyWindow, DispatchMessageW, GetMessageW, MA_NOACTIVATE, MSG, NONCLIENTMETRICSW, PostMessageW, PostQuitMessage, SPI_GETNONCLIENTMETRICS,
    SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_MONITOR, WM_APP, WM_CLOSE, WM_MOUSEACTIVATE,
};

use super::super::log;
use super::system::PerMonitor;

/// The host's own messages to one of these windows: close it and end its thread, and for the Ask, arm its yes.
pub const CLOSE: u32 = WM_APP + 0x51;
pub const ARM: u32 = WM_APP + 0x52;

/// A window as its opener holds it, with its thread: where it is while it stands, and whether its opener closed it or it has gone.
#[derive(Debug, Default)]
struct Life {
    window: Option<isize>,
    closed: bool,
    gone: bool,
}

/// One of these windows, as its opener holds it. Every message goes to it under the lock its thread takes before the window goes, so none
/// reaches a window that has gone.
#[derive(Debug)]
pub struct Floating(Arc<Mutex<Life>>);

impl Floating {
    /// Posts one of the host's own messages to the window while it stands; false before it is made and once it has gone.
    pub fn post(&self, message: u32) -> bool {
        let life = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        match (life.window, life.gone) {
            // SAFETY: a window this module's thread made, which stands while `gone` is false under this lock.
            (Some(window), false) => unsafe { PostMessageW(Some(handle(window)), message, WPARAM(0), LPARAM(0)).is_ok() },
            _ => false,
        }
    }

    /// The window, once it is made and while it stands, for a test run by hand to find it on the screen.
    #[cfg(test)]
    pub fn window(&self) -> Option<isize> {
        let life = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        life.window.filter(|_| !life.gone)
    }

    /// Closes the window, now or as soon as it is made.
    pub fn close(&self) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).closed = true;
        self.post(CLOSE);
    }
}

/// What a thread made: the window, and what to undo once its messages end, before it is destroyed.
pub struct Made {
    pub window: HWND,
    pub ending: Box<dyn FnOnce()>,
}

/// Starts a thread named `name` that makes a window with `make` and serves it until it is closed. Gives the window as its opener holds it, and
/// whether it was made, which the opener may wait for or not; `None` when no thread could start.
pub fn open(name: &str, make: impl FnOnce() -> Option<Made> + Send + 'static) -> Option<(Floating, Receiver<bool>)> {
    let life = Arc::new(Mutex::new(Life::default()));
    let (made, making) = mpsc::channel();
    let held = Arc::clone(&life);
    let started = thread::Builder::new().name(String::from(name)).spawn(move || {
        // The window is made aware of each display's own scale, so its pixels are the screen's, as the hands' own are.
        let _aware = PerMonitor::enter();
        let Some(Made { window, ending }) = make() else {
            let _ = made.send(false);
            return;
        };
        let stays = {
            let mut life = held.lock().unwrap_or_else(PoisonError::into_inner);
            life.window = Some(window.0 as isize);
            !life.closed
        };
        let _ = made.send(true);
        if stays {
            let mut message = MSG::default();
            // SAFETY: a place for each message, on the thread that made the window, which is all this thread's messages are for.
            while unsafe { GetMessageW(&raw mut message, None, 0, 0) }.0 > 0 {
                // SAFETY: the message GetMessageW just gave.
                unsafe { DispatchMessageW(&raw const message) };
            }
        }
        held.lock().unwrap_or_else(PoisonError::into_inner).gone = true;
        ending();
        // SAFETY: the window this thread made, destroyed once, after nothing more can be posted to it.
        unsafe { DestroyWindow(window).ok() };
    });
    started.ok().map(|_| (Floating(life), making))
}

/// What a window of these answers before its own procedure: a click never brings it to the front, the host's own close ends its thread, and a
/// close anyone else posts (another program may) is ignored, so nothing but its opener takes it away.
pub fn answers(message: u32) -> Option<LRESULT> {
    match message {
        WM_MOUSEACTIVATE => Some(LRESULT(MA_NOACTIVATE as isize)),
        CLOSE => {
            // SAFETY: ends this thread's message loop, which then destroys the window.
            unsafe { PostQuitMessage(0) };
            Some(LRESULT(0))
        }
        WM_CLOSE => Some(LRESULT(0)),
        _ => None,
    }
}

/// Keeps the window out of every capture of the screen. Before Windows 10's 2004 update only a black box hides it there. False when neither
/// could be set, which is logged: nothing about what it shows is secret, and what answers it is the person's own hand alone.
pub fn keep_out_of_captures(window: HWND, name: &'static str) -> bool {
    // SAFETY: a window of this thread's, and a constant affinity.
    let kept = unsafe { SetWindowDisplayAffinity(window, WDA_EXCLUDEFROMCAPTURE).or_else(|_| SetWindowDisplayAffinity(window, WDA_MONITOR)) }.is_ok();
    if !kept {
        log::event(name, &[]);
    }
    kept
}

pub fn handle(window: isize) -> HWND {
    HWND(window as *mut core::ffi::c_void)
}

/// Text as the system's wide strings take it, with no terminator.
pub fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

/// One of the system's colours.
pub fn colour(index: SYS_COLOR_INDEX) -> COLORREF {
    // SAFETY: a constant index; the call only reads.
    COLORREF(unsafe { GetSysColor(index) })
}

/// A length in pixels at a display's scale, from one at 96 dots an inch.
pub fn scaled(length: i32, dpi: u32) -> i32 {
    i32::try_from((i64::from(length) * i64::from(dpi.max(96)) + 48) / 96).unwrap_or(length)
}

/// A font, deleted with this.
pub struct Font(pub HFONT);

impl Drop for Font {
    fn drop(&mut self) {
        // SAFETY: a font this module made, no longer selected into any device context once its owner drops it.
        let _ = unsafe { DeleteObject(HGDIOBJ(self.0.0)) };
    }
}

/// The system's message font at `dpi`, `grown` by a ratio and bold or not; the system's default font when the settings can't be read.
pub fn message_font(dpi: u32, grown: (i32, i32), bold: bool) -> Option<Font> {
    let mut metrics = NONCLIENTMETRICSW { cbSize: size_of::<NONCLIENTMETRICSW>() as u32, ..Default::default() };
    // SAFETY: a structure of the size it says, which the call fills for that scale.
    let read = unsafe { SystemParametersInfoForDpi(SPI_GETNONCLIENTMETRICS.0, metrics.cbSize, Some((&raw mut metrics).cast::<core::ffi::c_void>()), 0, dpi) };
    let mut font = if read.is_ok() { metrics.lfMessageFont } else { LOGFONTW { lfHeight: -scaled(12, dpi), ..Default::default() } };
    font.lfHeight = font.lfHeight.saturating_mul(grown.0) / grown.1.max(1);
    if bold {
        // FW_BOLD.
        font.lfWeight = 700;
    }
    // SAFETY: a font description that lives through the call.
    let made = unsafe { CreateFontIndirectW(&raw const font) };
    (!made.is_invalid()).then_some(Font(made))
}

/// Draws `text` in `rect` with the device context's font and colours, or with `DT_CALCRECT` sets `rect` to what it needs; gives the height.
pub fn draw(dc: HDC, text: &str, rect: &mut RECT, format: DRAW_TEXT_FORMAT) -> i32 {
    let mut units = wide(text);
    if units.is_empty() {
        return 0;
    }
    // SAFETY: a device context of this thread's, the text's own units and a rectangle that live through the call.
    unsafe { DrawTextW(dc, &mut units, rect, format) }
}

/// How tall `text` is, wrapped in `width` with `format`.
pub fn height_of(dc: HDC, text: &str, width: i32, format: DRAW_TEXT_FORMAT) -> i32 {
    let mut rect = RECT { left: 0, top: 0, right: width, bottom: 0 };
    draw(dc, text, &mut rect, format | DT_CALCRECT).max(0)
}

#[cfg(test)]
mod tests {
    use super::{CLOSE, answers, scaled, wide};
    use windows::Win32::UI::WindowsAndMessaging::{MA_NOACTIVATE, WM_CLOSE, WM_LBUTTONDOWN, WM_MOUSEACTIVATE};

    #[test]
    fn a_click_never_activates_it_and_only_the_hosts_own_close_ends_it() {
        assert_eq!(answers(WM_MOUSEACTIVATE).map(|answer| answer.0), Some(MA_NOACTIVATE as isize));
        assert_eq!(answers(WM_CLOSE).map(|answer| answer.0), Some(0), "a close another program posts is ignored");
        assert_eq!(answers(WM_LBUTTONDOWN), None, "the rest is the window's own");
        assert_ne!(CLOSE, WM_CLOSE);
    }

    #[test]
    fn lengths_scale_with_the_display_and_text_goes_as_wide_units() {
        assert_eq!(scaled(20, 96), 20);
        assert_eq!(scaled(20, 144), 30);
        assert_eq!(scaled(3, 120), 4, "rounded");
        assert_eq!(scaled(20, 0), 20, "a display that says nothing is taken at 96");
        assert_eq!(wide("Né"), [0x4E, 0xE9]);
    }
}
