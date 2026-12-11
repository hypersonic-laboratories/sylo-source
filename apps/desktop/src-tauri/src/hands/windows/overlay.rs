//! The acting overlay on a PC, as `macos/overlay.rs` is a Mac's. Layered and transparent to the mouse, so every click passes it, and kept
//! out of captures, so a picture of the window never holds it; it is only ever a picture, never in the path of an event.

#![allow(unsafe_code)]

use std::cell::RefCell;
use std::sync::OnceLock;

use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, RECT, SIZE, WPARAM};
use windows::Win32::Graphics::Dwm::DwmGetColorizationColor;
use windows::Win32::Graphics::Gdi::{
    BeginPaint, CreatePen, CreateSolidBrush, DRAW_TEXT_FORMAT, DT_CENTER, DT_NOPREFIX, DT_SINGLELINE, DT_VCENTER, DeleteObject, EndPaint, FillRect,
    GetStockObject, GetTextExtentPoint32W, HDC, HGDIOBJ, NULL_BRUSH, NULL_PEN, PAINTSTRUCT, PS_SOLID, Rectangle, RoundRect, SelectObject, SetBkMode,
    SetTextColor, TRANSPARENT,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, HWND_TOPMOST, LWA_COLORKEY, RegisterClassExW, SWP_NOACTIVATE, SWP_SHOWWINDOW,
    SetLayeredWindowAttributes, SetWindowPos, WM_ERASEBKGND, WM_PAINT, WNDCLASSEXW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
    WS_EX_TRANSPARENT, WS_POPUP,
};
use windows::core::{PCWSTR, w};

use super::super::input;
use super::floating::{self, Floating, Font, Made, scaled};
use super::model::Rect;
use super::monitor::STOP_CHORD_SHOWN;

/// The border's width, the pill's height, its padding and how far from the window's top it sits, in pixels at 96 dots an inch, as the Mac's.
const BORDER: i32 = 3;
const PILL_HEIGHT: i32 = 24;
const PILL_PADDING: i32 = 12;
const PILL_FROM_TOP: i32 = 8;
/// What the window shows through: every pixel of this colour is not drawn, and the mouse passes the window anyway.
const SEE_THROUGH: COLORREF = rgb(255, 0, 255);
/// The pill, a dark grey under white words, as the Mac's black at 72 percent reads over a light window.
const PILL: COLORREF = rgb(51, 51, 51);
const WORDS: COLORREF = rgb(255, 255, 255);
/// The accent when the system gives none: Windows' own default blue.
const ACCENT: COLORREF = rgb(0, 120, 215);
/// The Mac's chord in the pill's words, which a PC shows as its own.
const MAC_CHORD: &str = "⌃⌥⌘.";

const CLASS: PCWSTR = w!("SyloActing");
const ONE_LINE: DRAW_TEXT_FORMAT = DRAW_TEXT_FORMAT(DT_SINGLELINE.0 | DT_VCENTER.0 | DT_CENTER.0 | DT_NOPREFIX.0);

const fn rgb(red: u8, green: u8, blue: u8) -> COLORREF {
    COLORREF(red as u32 | (green as u32) << 8 | (blue as u32) << 16)
}

/// The pill's words: the Mac's line from copy/en.json, with the PC's chord in the place of the Mac's.
pub fn words() -> String {
    input::overlay_words().replace(MAC_CHORD, STOP_CHORD_SHOWN)
}

/// The accent as GDI takes it, from the compositor's `0xAARRGGBB`, and never the colour the window shows through.
pub fn accent_of(argb: u32) -> COLORREF {
    let [blue, green, red, _] = argb.to_le_bytes();
    let accent = rgb(red, green, blue);
    if accent == SEE_THROUGH { rgb(254, 0, 255) } else { accent }
}

/// Where the pill goes in a window `width` wide, for words `text` wide: centred at its top, as wide as the words with their padding, and never
/// past the border.
pub fn pill(width: i32, text: i32, dpi: u32) -> Rect {
    let wide = (text + 2 * scaled(PILL_PADDING, dpi)).min(width - 2 * scaled(BORDER, dpi)).max(0);
    Rect { x: (width - wide) / 2, y: scaled(PILL_FROM_TOP, dpi), width: wide, height: scaled(PILL_HEIGHT, dpi) }
}

thread_local! {
    // What this thread's overlay draws.
    static SHOWN: RefCell<Option<Drawn>> = const { RefCell::new(None) };
}

struct Drawn {
    words: String,
    accent: COLORREF,
    dpi: u32,
    font: Font,
}

/// The overlay around one window, taken away when this is dropped.
pub struct Showing(Floating);

impl Drop for Showing {
    fn drop(&mut self) {
        self.0.close();
    }
}

/// Shows the overlay around `frame`, a window's place on the screen in pixels, and gives what takes it away; `None` when no thread could start
/// for it, which leaves the op as it was.
pub fn show(frame: Rect) -> Option<Showing> {
    let words = words();
    floating::open("sylo-overlay", move || make(frame, words)).map(|(floating, _)| Showing(floating))
}

unsafe extern "system" fn window_said(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if let Some(answer) = floating::answers(message) {
        return answer;
    }
    match message {
        WM_PAINT => {
            paint(window);
            LRESULT(0)
        }
        WM_ERASEBKGND => LRESULT(1),
        // SAFETY: what the system called the window with, passed on unchanged.
        _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
    }
}

fn paint(window: HWND) {
    let mut paint = PAINTSTRUCT::default();
    // SAFETY: a window of this thread's, being painted, and room for what the call fills.
    let dc = unsafe { BeginPaint(window, &raw mut paint) };
    let mut client = RECT::default();
    // SAFETY: as above, and room for its rectangle.
    if !dc.is_invalid() && unsafe { GetClientRect(window, &raw mut client) }.is_ok() {
        SHOWN.with(|shown| {
            if let Ok(shown) = shown.try_borrow()
                && let Some(shown) = shown.as_ref()
            {
                draw(dc, client, shown);
            }
        });
    }
    // SAFETY: the paint BeginPaint began, ended once.
    let _ = unsafe { EndPaint(window, &raw const paint) };
}

fn draw(dc: HDC, client: RECT, shown: &Drawn) {
    let border = scaled(BORDER, shown.dpi);
    // SAFETY: the paint's own device context; every pen and brush made here is put back and deleted before this returns, and the stock ones
    // are the system's, never deleted.
    unsafe {
        let see_through = CreateSolidBrush(SEE_THROUGH);
        FillRect(dc, &raw const client, see_through);
        let _ = DeleteObject(HGDIOBJ(see_through.0));
        let pen = CreatePen(PS_SOLID, border, shown.accent);
        let pen_before = SelectObject(dc, HGDIOBJ(pen.0));
        let brush_before = SelectObject(dc, GetStockObject(NULL_BRUSH));
        // A pen this wide is drawn centred on the line, so the line runs half its width in from the edge.
        let half = border / 2;
        let _ = Rectangle(dc, client.left + half, client.top + half, client.right - half, client.bottom - half);
        SelectObject(dc, pen_before);
        let _ = DeleteObject(HGDIOBJ(pen.0));
        let font_before = SelectObject(dc, HGDIOBJ(shown.font.0.0));
        let units = floating::wide(&shown.words);
        let mut size = SIZE::default();
        let _ = GetTextExtentPoint32W(dc, &units, &raw mut size);
        let at = pill(client.right - client.left, size.cx, shown.dpi);
        let fill = CreateSolidBrush(PILL);
        SelectObject(dc, HGDIOBJ(fill.0));
        let pen_before = SelectObject(dc, GetStockObject(NULL_PEN));
        let _ = RoundRect(dc, at.x, at.y, at.x + at.width, at.y + at.height, at.height, at.height);
        SelectObject(dc, pen_before);
        SelectObject(dc, brush_before);
        let _ = DeleteObject(HGDIOBJ(fill.0));
        SetBkMode(dc, TRANSPARENT);
        SetTextColor(dc, WORDS);
        floating::draw(dc, &shown.words, &mut RECT { left: at.x, top: at.y, right: at.x + at.width, bottom: at.y + at.height }, ONE_LINE);
        SelectObject(dc, font_before);
    }
}

fn register(module: HINSTANCE) -> bool {
    static REGISTERED: OnceLock<bool> = OnceLock::new();
    *REGISTERED.get_or_init(|| {
        let class = WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(window_said),
            hInstance: module,
            lpszClassName: CLASS,
            ..Default::default()
        };
        // SAFETY: a class of the size it says, whose name is a constant and whose procedure lives as long as the process.
        unsafe { RegisterClassExW(&raw const class) != 0 }
    })
}

fn the_accent() -> COLORREF {
    let (mut argb, mut opaque) = (0_u32, windows::core::BOOL(0));
    // SAFETY: room for the colour and whether it is blended, which the call fills.
    let read = unsafe { DwmGetColorizationColor(&raw mut argb, &raw mut opaque) };
    if read.is_ok() { accent_of(argb) } else { ACCENT }
}

fn make(frame: Rect, words: String) -> Option<Made> {
    // SAFETY: no name asks for this program's own module, which stays loaded.
    let module = HINSTANCE(unsafe { GetModuleHandleW(PCWSTR::null()) }.ok()?.0);
    if !register(module) {
        return None;
    }
    let styles = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
    // SAFETY: the class registered above, in this module, made hidden where the window is, with no parent, menu or creation data.
    let window =
        unsafe { CreateWindowExW(styles, CLASS, w!(""), WS_POPUP, frame.x, frame.y, frame.width, frame.height, None, None, Some(module), None) }.ok()?;
    // SAFETY: a layered window of this thread's; its see-through colour is never drawn.
    let keyed = unsafe { SetLayeredWindowAttributes(window, SEE_THROUGH, 255, LWA_COLORKEY) }.is_ok();
    // SAFETY: as above.
    let dpi = unsafe { GetDpiForWindow(window) }.max(96);
    let Some(font) = floating::message_font(dpi, (1, 1), false).filter(|_| keyed) else {
        // SAFETY: the window made above, never shown, destroyed once.
        unsafe { DestroyWindow(window).ok() };
        return None;
    };
    floating::keep_out_of_captures(window, "hands.overlay_capturable");
    SHOWN.with(|shown| shown.replace(Some(Drawn { words, accent: the_accent(), dpi, font })));
    // SAFETY: the window made on this thread, above every window that isn't topmost, shown without taking the front.
    unsafe { SetWindowPos(window, Some(HWND_TOPMOST), frame.x, frame.y, frame.width, frame.height, SWP_NOACTIVATE | SWP_SHOWWINDOW).ok() };
    Some(Made {
        window,
        ending: Box::new(|| {
            SHOWN.with(|shown| shown.take());
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::{BORDER, MAC_CHORD, PILL_FROM_TOP, PILL_HEIGHT, SEE_THROUGH, accent_of, pill, rgb, words};
    use crate::hands::input::overlay_words;
    use crate::hands::windows::monitor::STOP_CHORD_SHOWN;

    #[test]
    fn the_pill_says_the_pcs_chord_in_the_macs_words() {
        assert!(overlay_words().contains(MAC_CHORD), "copy/en.json's line names the Mac's chord, which a PC's takes the place of");
        let said = words();
        assert!(said.contains(STOP_CHORD_SHOWN) && !said.contains('⌘'), "{said}");
        assert_eq!(said, overlay_words().replace(MAC_CHORD, "Ctrl+Alt+Win+."));
    }

    #[test]
    fn the_accent_is_the_systems_and_never_the_see_through_colour() {
        assert_eq!(accent_of(0xC4_00_78_D7), rgb(0, 0x78, 0xD7), "the compositor's ARGB, as GDI's BGR");
        assert_eq!(accent_of(0xFF_FF_00_FF), rgb(254, 0, 255));
        assert_ne!(accent_of(0x00_FF_00_FF), SEE_THROUGH);
    }

    #[test]
    fn the_pill_sits_centred_at_the_top_and_inside_the_border() {
        let at = pill(800, 200, 96);
        assert_eq!((at.y, at.height, at.width), (PILL_FROM_TOP, PILL_HEIGHT, 224));
        assert_eq!(at.x * 2 + at.width, 800, "centred");
        let narrow = pill(100, 400, 96);
        assert_eq!((narrow.x, narrow.width), (BORDER, 100 - 2 * BORDER), "never past the border of a narrow window");
        assert_eq!(pill(4, 400, 96).width, 0);
        let scaled = pill(1600, 300, 192);
        assert_eq!((scaled.y, scaled.height, scaled.width), (16, 48, 348));
    }

    /// Run by hand with the person at this PC: `cargo test --lib hands::windows::overlay::tests::by_hand -- --ignored --nocapture`.
    #[test]
    #[ignore = "needs a person at this PC to look: draws the overlay around the window in front for eight seconds"]
    fn by_hand_the_overlay_goes_around_the_window_in_front_and_is_found_past() {
        use crate::hands::windows::system;

        let (window, _) = system::foreground().expect("a window in front");
        let frame = system::visible_frame(window).expect("where it is");
        println!("The window in front has a border and a pill for eight seconds: click through it, and take a picture of the screen (Windows+Shift+S).");
        let showing = super::show(frame).expect("the overlay");
        std::thread::sleep(std::time::Duration::from_secs(8));
        let (x, y) = frame.middle();
        assert_eq!(system::window_at(x, y).map(|(at, _)| at), Some(window), "the window under a point is found past the overlay");
        drop(showing);
    }
}
