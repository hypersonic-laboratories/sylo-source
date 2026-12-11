//! The Ask on a PC (rule 31); what answers it and why is the device-host spec's Windows entry. Only the low-level mouse hook answers it,
//! never a message to its window: a posted message says nothing of who made it, and the hook's events carry the system's injected mark.

#![allow(unsafe_code)]

use std::cell::{Cell, RefCell};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BeginPaint, COLOR_3DSHADOW, COLOR_BTNTEXT, COLOR_GRAYTEXT, COLOR_HIGHLIGHT, COLOR_WINDOW, COLOR_WINDOWTEXT,
    COLORONCOLOR, CreatePen, DFC_BUTTON, DFCS_BUTTONCHECK, DFCS_BUTTONPUSH, DFCS_CHECKED, DFCS_INACTIVE, DFCS_STATE, DIB_RGB_COLORS, DRAW_TEXT_FORMAT,
    DT_CENTER, DT_EDITCONTROL, DT_EXPANDTABS, DT_NOPREFIX, DT_SINGLELINE, DT_VCENTER, DT_WORDBREAK, DeleteObject, DrawFrameControl, Ellipse, EndPaint,
    FillRect, FrameRect, GetDC, GetMonitorInfoW, GetStockObject, GetSysColorBrush, GetTextExtentPoint32W, HALFTONE, HDC, HGDIOBJ, IntersectClipRect,
    InvalidateRect, MONITOR_DEFAULTTOPRIMARY, MONITORINFO, MonitorFromWindow, NULL_BRUSH, PAINTSTRUCT, PS_SOLID, ReleaseDC, RestoreDC, SRCCOPY,
    STRETCH_BLT_MODE, SaveDC, SelectObject, SetBkMode, SetBrushOrgEx, SetStretchBltMode, SetTextColor, StretchDIBits, TRANSPARENT,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::WindowsAndMessaging::{
    CS_DROPSHADOW, CallNextHookEx, CreateWindowExW, DefWindowProcW, DestroyWindow, GetForegroundWindow, GetWindowRect, HC_ACTION, HHOOK, HWND_TOPMOST,
    IDC_ARROW, LLMHF_INJECTED, LLMHF_LOWER_IL_INJECTED, LoadCursorW, MSLLHOOKSTRUCT, RegisterClassExW, SWP_NOACTIVATE, SWP_SHOWWINDOW, SetWindowPos,
    SetWindowsHookExW, UnhookWindowsHookEx, WH_MOUSE_LL, WM_ERASEBKGND, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEWHEEL, WM_PAINT, WNDCLASSEXW, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP, WindowFromPoint,
};
use windows::core::{HSTRING, PCWSTR, w};

use super::super::exec::{Panel, Presses};
use super::super::gate::{AskSpec, Pressed, Reached, YES_DELAY_MS};
use super::capture::Shot;
use super::floating::{self, ARM, Floating, Font, Made, scaled};
use super::model::{self, Rect};

/// The Ask's size and spacing, in pixels at 96 dots an inch, as the Mac's panel has them.
const WIDTH: i32 = 440;
const EDGE: i32 = 20;
const GAP: i32 = 12;
const BUTTON_HEIGHT: i32 = 32;
const BUTTON_LEAST: i32 = 88;
const BUTTON_PAD: i32 = 16;
const BUTTON_GAP: i32 = 8;
const OFFER_HEIGHT: i32 = 20;
/// The tallest the call's details show at once; more scrolls, with a bar that says so.
const DETAILS_MOST: i32 = 140;
const DETAILS_PAD: i32 = 6;
const SCROLL_BAR: i32 = 4;
/// The part of the window around a click the Ask shows, at 96 dots an inch: as wide as the Ask's inside, so a part cut at the window's own scale
/// fills its room in an Ask at the same scale. The ring on the click: its radius and how wide its line is.
pub const CROP_SIZE: (i32, i32) = (WIDTH - 2 * EDGE, 170);
const RING: i32 = 18;
const RING_LINE: i32 = 3;
/// How far below the top of the display the Ask sits.
const FROM_TOP: i32 = 120;
/// How long the Ask is up before a yes in it counts, by its own clock.
const ARMS_AFTER: Duration = Duration::from_millis(YES_DELAY_MS);
/// One turn of a wheel, which scrolls three lines.
const WHEEL_DELTA: i32 = 120;

const CLASS: PCWSTR = w!("SyloAsk");
const WRAPPED: DRAW_TEXT_FORMAT = DRAW_TEXT_FORMAT(DT_WORDBREAK.0 | DT_NOPREFIX.0);
// The call's own text, exactly as it goes: tabs shown, a word longer than a line broken rather than cut.
const DETAILED: DRAW_TEXT_FORMAT = DRAW_TEXT_FORMAT(DT_WORDBREAK.0 | DT_NOPREFIX.0 | DT_EDITCONTROL.0 | DT_EXPANDTABS.0);
const ONE_LINE: DRAW_TEXT_FORMAT = DRAW_TEXT_FORMAT(DT_SINGLELINE.0 | DT_VCENTER.0 | DT_NOPREFIX.0);

/// A part of the Ask a click answers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Part {
    Yes,
    No,
    Pause,
    /// The task grant's box, which a click ticks or clears.
    Offer,
}

/// What the Ask shows, held by its thread.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Words {
    title: String,
    yes: String,
    no: String,
    pause: String,
    offer: Option<String>,
    raised: Option<String>,
    details: String,
}

impl Words {
    fn of(ask: &AskSpec) -> Self {
        let said = ask.words();
        Self {
            title: said.title.clone(),
            yes: said.yes.clone(),
            no: said.no.clone(),
            pause: said.pause.clone(),
            offer: said.offer.clone(),
            raised: said.raised.clone(),
            details: String::from(ask.details()),
        }
    }
}

/// The part of a picture of the window a click aims at, shown between the Ask's title and its details: 32-bit rows from the top, `width` x
/// `height`, and where the click lands in it. Held by the Ask's thread until the Ask goes, and written nowhere.
#[derive(PartialEq, Eq)]
pub struct Cropped {
    bgra: Vec<u8>,
    width: u32,
    height: u32,
    click: (i32, i32),
}

impl Cropped {
    /// `part` of a picture of a window, with the click at `click`, both in the picture's pixels; `None` for a part with no area or not wholly
    /// inside the picture (`model::cut`), so the pixels drawn are always the part's whole rows.
    pub fn cut(shot: &Shot, part: Rect, click: (i32, i32)) -> Option<Self> {
        let bgra = model::cut(&shot.bgra, (shot.width, shot.height), part);
        Self::new(bgra, (part.width.unsigned_abs(), part.height.unsigned_abs()), (click.0.saturating_sub(part.x), click.1.saturating_sub(part.y)))
    }

    // The system reads `width` x `height` x 4 bytes from the pixels at each paint, so no part holds fewer, nor a side it can't take.
    fn new(bgra: Vec<u8>, (width, height): (u32, u32), click: (i32, i32)) -> Option<Self> {
        let sides = width > 0 && height > 0 && i32::try_from(width).is_ok() && i32::try_from(height).is_ok();
        let whole = u64::from(width) * u64::from(height) * 4 == bgra.len() as u64;
        (sides && whole).then_some(Self { bgra, width, height, click })
    }
}

// Its size alone: no pixel of a window reaches a message, a log or a failed test's output.
impl std::fmt::Debug for Cropped {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Cropped").field("width", &self.width).field("height", &self.height).field("bytes", &self.bgra.len()).finish_non_exhaustive()
    }
}

/// How tall or wide the Ask's text is at its display's scale, in pixels: the title, the details whole, what raised the Ask, and the words of
/// Pause, No and the yes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Measured {
    pub title: i32,
    pub details: Option<i32>,
    pub raised: Option<i32>,
    pub offer: bool,
    pub buttons: [i32; 3],
    /// Whether a part of the window's picture shows, in a room of a fixed size.
    pub crop: bool,
}

/// Where each part of the Ask is, in pixels from its top left.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Layout {
    pub width: i32,
    pub height: i32,
    pub title: Rect,
    pub crop: Option<Rect>,
    pub details: Option<Rect>,
    pub raised: Option<Rect>,
    pub offer: Option<Rect>,
    pub pause: Rect,
    pub no: Rect,
    pub yes: Rect,
}

/// The Ask laid out at `dpi` from the top: the title, the part of the window's picture, the details, what raised it, the task grant, then Pause on
/// the left and No and the yes on the right, the yes last.
pub fn layout(dpi: u32, measured: &Measured) -> Layout {
    let at = |length: i32| scaled(length, dpi);
    let (width, edge, gap) = (at(WIDTH), at(EDGE), at(GAP));
    let inner = width - 2 * edge;
    let mut y = edge;
    let mut next = |height: i32| {
        let rect = Rect { x: edge, y, width: inner, height };
        y += height + gap;
        rect
    };
    let title = next(measured.title.max(at(OFFER_HEIGHT)));
    let crop = measured.crop.then(|| next(at(CROP_SIZE.1)));
    let details = measured.details.map(|text| next((text + 2 * at(DETAILS_PAD)).min(at(DETAILS_MOST))));
    let raised = measured.raised.map(&mut next);
    let offer = measured.offer.then(|| next(at(OFFER_HEIGHT)));
    // Each button fits its words, and no two of the three meet however long their words are.
    let most = (inner - 2 * at(BUTTON_GAP)) / 3;
    let [pause, no, yes] = measured.buttons.map(|text| (text + 2 * at(BUTTON_PAD)).max(at(BUTTON_LEAST)).min(most));
    let height = at(BUTTON_HEIGHT);
    let yes = Rect { x: width - edge - yes, y, width: yes, height };
    let no = Rect { x: yes.x - at(BUTTON_GAP) - no, y, width: no, height };
    let pause = Rect { x: edge, y, width: pause, height };
    Layout { width, height: y + height + edge, title, crop, details, raised, offer, pause, no, yes }
}

/// The part of the window's picture the Ask shows: none unless the Ask is `kept_out` of every capture, as the part can show what the screen
/// doesn't (the window may be under others) and a recording of the screen would otherwise hold it.
pub fn pictured(part: Option<Cropped>, kept_out: bool) -> Option<Cropped> {
    part.filter(|_| kept_out)
}

/// Where a part of `width` x `height` pixels is drawn in its `room`: as large as fits with its shape kept, in the middle. A part cut at the
/// window's scale fills a room at the Ask's when the two scales match, and a smaller one cut from a small window keeps its shape.
pub fn fitted((width, height): (u32, u32), room: Rect) -> Rect {
    let (width, height) = (i64::from(width.max(1)), i64::from(height.max(1)));
    let (across, down) = (i64::from(room.width.max(0)), i64::from(room.height.max(0)));
    // The side whose ratio of room to part is the smaller fills the room: `across / width <= down / height`, compared crosswise.
    let (drawn_across, drawn_down) =
        if across * height <= down * width { (across, (height * across + width / 2) / width) } else { ((width * down + height / 2) / height, down) };
    let (drawn_across, drawn_down) = (drawn_across.min(across), drawn_down.min(down));
    let at = |length: i64| i32::try_from(length).unwrap_or(0);
    Rect { x: room.x + at((across - drawn_across) / 2), y: room.y + at((down - drawn_down) / 2), width: at(drawn_across), height: at(drawn_down) }
}

/// Where the ring's centre is in `drawn`, the part's place in the Ask: the middle of the pixel the click lands on in a part of `width` x `height`,
/// that pixel clamped inside the part, scaled as the part is drawn.
pub fn ring_at(click: (i32, i32), (width, height): (u32, u32), drawn: Rect) -> (i32, i32) {
    let along = |at: i32, part: u32, from: i32, across: i32| -> i32 {
        let part = i64::from(part.max(1));
        let pixel = i64::from(at).clamp(0, part - 1);
        let place = i64::from(from) + (2 * pixel + 1) * i64::from(across.max(0)) / (2 * part);
        i32::try_from(place).unwrap_or(from)
    };
    (along(click.0, width, drawn.x, drawn.width), along(click.1, height, drawn.y, drawn.height))
}

/// The part of the Ask at a point of it, if a click there answers one.
pub fn part_at(layout: &Layout, point: (i32, i32)) -> Option<Part> {
    [(Part::Yes, Some(layout.yes)), (Part::No, Some(layout.no)), (Part::Pause, Some(layout.pause)), (Part::Offer, layout.offer)]
        .into_iter()
        .find_map(|(part, rect)| rect.filter(|rect| rect.contains(point)).map(|_| part))
}

/// Whether a press or a release of the left button on `part` counts: never one the system marked injected, and on the yes only once it is
/// `armed` and the Ask has been up a second, as a disabled button tracks no press.
pub fn takes(part: Part, injected: bool, armed: bool, shown_for: Duration) -> bool {
    match part {
        Part::Yes => Reached::Click { posted: injected }.counts(armed && shown_for >= ARMS_AFTER),
        Part::No | Part::Pause | Part::Offer => !injected,
    }
}

/// What a click answers, from the part its press landed on (`down`, kept only for a press that counted) to the part its release did: that part
/// when both are the same and the release counts too. Anything else answers nothing.
pub fn answered(down: Option<Part>, up: Option<Part>, injected: bool, armed: bool, shown_for: Duration) -> Option<Part> {
    down.filter(|down| Some(*down) == up && takes(*down, injected, armed, shown_for))
}

/// How far the details scroll after a wheel turned `delta`, with `content` pixels of text in a box showing `shows`, a line being `line` tall.
pub fn scrolled(scroll: i32, delta: i32, line: i32, content: i32, shows: i32) -> i32 {
    let moved = scroll.saturating_sub(delta.saturating_mul(3).saturating_mul(line) / WHEEL_DELTA);
    moved.clamp(0, content.saturating_sub(shows).max(0))
}

thread_local! {
    // The Ask this thread shows, which its window and its hook read.
    static OPEN: RefCell<Option<Open>> = const { RefCell::new(None) };
    // Its window, which the hook reads before it borrows the Ask: finding the window at a point may call back into the window.
    static WINDOW: Cell<isize> = const { Cell::new(0) };
}

/// Where the Ask tells what the person pressed: the single entry's `Presses`, or a test's.
type Answer = Box<dyn Fn(Pressed) + Send>;

struct Open {
    words: Words,
    /// The part of the window's picture, dropped with the Ask.
    part: Option<Cropped>,
    layout: Layout,
    answer: Answer,
    shown: Instant,
    armed: bool,
    for_task: bool,
    /// The part the person's last press of the left button landed on, while it is down.
    down: Option<Part>,
    scroll: i32,
    /// The details' text, whole, and a line of it, in pixels, at the display's scale.
    content: i32,
    line: i32,
    dpi: u32,
    body: Font,
    title: Font,
}

impl Open {
    // The press or the release of the left button at a point of the Ask (`None` when the Ask wasn't the window there): a press is kept, and a
    // release answers what the two make.
    fn clicked(&mut self, window: HWND, down: bool, at: Option<(i32, i32)>, injected: bool) {
        let part = at.and_then(|point| part_at(&self.layout, point));
        let shown_for = self.shown.elapsed();
        if down {
            self.down = part.filter(|part| takes(*part, injected, self.armed, shown_for));
            return;
        }
        match answered(self.down.take(), part, injected, self.armed, shown_for) {
            Some(Part::Yes) => (self.answer)(Pressed::Yes { for_task: self.for_task }),
            Some(Part::No) => (self.answer)(Pressed::No),
            Some(Part::Pause) => (self.answer)(Pressed::Pause),
            Some(Part::Offer) => {
                self.for_task = !self.for_task;
                redraw(window);
            }
            None => {}
        }
    }

    // The details' box, and how much of their text it shows at once.
    fn details_box(&self) -> Option<(Rect, i32)> {
        let rect = self.layout.details?;
        Some((rect, rect.height - 2 * scaled(DETAILS_PAD, self.dpi)))
    }
}

fn redraw(window: HWND) {
    // SAFETY: a window of this thread's; the whole of it is drawn again at its next paint.
    let _ = unsafe { InvalidateRect(Some(window), None, false) };
}

unsafe extern "system" fn mouse_heard(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let message = u32::try_from(wparam.0).unwrap_or(0);
    if u32::try_from(code) == Ok(HC_ACTION) && matches!(message, WM_LBUTTONDOWN | WM_LBUTTONUP) {
        // SAFETY: for HC_ACTION the system passes a MSLLHOOKSTRUCT that lives for the call.
        let event = unsafe { &*(lparam.0 as *const MSLLHOOKSTRUCT) };
        let injected = event.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED) != 0;
        let window = floating::handle(WINDOW.get());
        let at = (!window.0.is_null()).then(|| within(window, event.pt)).flatten();
        OPEN.with(|open| {
            // Busy only if the window's own procedure holds it, which a click then can't answer.
            if let Ok(mut open) = open.try_borrow_mut()
                && let Some(open) = open.as_mut()
            {
                open.clicked(window, message == WM_LBUTTONDOWN, at, injected);
            }
        });
    }
    // SAFETY: what the system called the hook with, passed on unchanged, as every hook must.
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

// The point of the screen as a point of the Ask, when the Ask is the window there; the hook's points and the Ask's are both the screen's pixels.
fn within(window: HWND, at: POINT) -> Option<(i32, i32)> {
    // SAFETY: a point of any value; the call gives a handle or null.
    let there = unsafe { WindowFromPoint(at) };
    let mut rect = RECT::default();
    // SAFETY: a window of this thread's, and room for its rectangle.
    let placed = there == window && unsafe { GetWindowRect(window, &raw mut rect) }.is_ok();
    placed.then_some((at.x - rect.left, at.y - rect.top))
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
        // Drawn whole at each paint.
        WM_ERASEBKGND => LRESULT(1),
        ARM => {
            with_open(|open| open.armed = true);
            redraw(window);
            LRESULT(0)
        }
        // The details scroll under the wheel, from anyone: it answers nothing.
        WM_MOUSEWHEEL => {
            let delta = i32::from((wparam.0 >> 16) as u16 as i16);
            with_open(|open| {
                if let Some((_, shows)) = open.details_box() {
                    open.scroll = scrolled(open.scroll, delta, open.line, open.content, shows);
                }
            });
            redraw(window);
            LRESULT(0)
        }
        // SAFETY: what the system called the window with, passed on unchanged.
        _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
    }
}

fn with_open(change: impl FnOnce(&mut Open)) {
    OPEN.with(|open| {
        if let Ok(mut open) = open.try_borrow_mut()
            && let Some(open) = open.as_mut()
        {
            change(open);
        }
    });
}

fn rect_of(rect: Rect) -> RECT {
    RECT { left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height }
}

fn paint(window: HWND) {
    let mut paint = PAINTSTRUCT::default();
    // SAFETY: a window of this thread's, being painted, and room for what the call fills.
    let dc = unsafe { BeginPaint(window, &raw mut paint) };
    if !dc.is_invalid() {
        OPEN.with(|open| {
            if let Ok(open) = open.try_borrow()
                && let Some(open) = open.as_ref()
            {
                draw(dc, open);
            }
        });
    }
    // SAFETY: the paint BeginPaint began, ended once.
    let _ = unsafe { EndPaint(window, &raw const paint) };
}

fn draw(dc: HDC, open: &Open) {
    let layout = &open.layout;
    let whole = RECT { left: 0, top: 0, right: layout.width, bottom: layout.height };
    // SAFETY: the paint's own device context, the window's rectangles, and the system's own brushes, which are never deleted; each font selected
    // is put back before this returns.
    unsafe {
        FillRect(dc, &raw const whole, GetSysColorBrush(COLOR_WINDOW));
        FrameRect(dc, &raw const whole, GetSysColorBrush(COLOR_3DSHADOW));
        SetBkMode(dc, TRANSPARENT);
        let before = SelectObject(dc, HGDIOBJ(open.title.0.0));
        SetTextColor(dc, floating::colour(COLOR_WINDOWTEXT));
        floating::draw(dc, &open.words.title, &mut rect_of(layout.title), WRAPPED);
        if let (Some(part), Some(room)) = (open.part.as_ref(), layout.crop) {
            draw_part(dc, part, room, open.dpi);
        }
        SelectObject(dc, HGDIOBJ(open.body.0.0));
        if let Some((rect, shows)) = open.details_box() {
            let (pad, bar) = (scaled(DETAILS_PAD, open.dpi), scaled(SCROLL_BAR, open.dpi));
            let frame = rect_of(rect);
            FrameRect(dc, &raw const frame, GetSysColorBrush(COLOR_3DSHADOW));
            let inside = RECT { left: frame.left + pad, top: frame.top + pad, right: frame.right - pad - bar, bottom: frame.top + pad + shows };
            let saved = SaveDC(dc);
            IntersectClipRect(dc, inside.left, inside.top, inside.right, inside.bottom);
            let mut text = RECT { top: inside.top - open.scroll, bottom: inside.top - open.scroll + open.content, ..inside };
            floating::draw(dc, &open.words.details, &mut text, DETAILED);
            let _ = RestoreDC(dc, saved);
            // A bar where the text runs on past what shows, so nothing below goes unnoticed.
            if open.content > shows && shows > 0 {
                let thumb = (shows * shows / open.content).max(bar * 2).min(shows);
                let top = inside.top + open.scroll * (shows - thumb) / (open.content - shows);
                let thumb = RECT { left: inside.right, top, right: inside.right + bar, bottom: top + thumb };
                FillRect(dc, &raw const thumb, GetSysColorBrush(COLOR_3DSHADOW));
            }
        }
        if let (Some(raised), Some(rect)) = (open.words.raised.as_deref(), layout.raised) {
            SetTextColor(dc, floating::colour(COLOR_GRAYTEXT));
            floating::draw(dc, raised, &mut rect_of(rect), WRAPPED);
        }
        if let (Some(offer), Some(rect)) = (open.words.offer.as_deref(), layout.offer) {
            let side = rect.height - 4;
            let mut tick = RECT { left: rect.x, top: rect.y + 2, right: rect.x + side, bottom: rect.y + 2 + side };
            let ticked = if open.for_task { DFCS_CHECKED } else { DFCS_STATE(0) };
            let _ = DrawFrameControl(dc, &raw mut tick, DFC_BUTTON, DFCS_BUTTONCHECK | ticked);
            SetTextColor(dc, floating::colour(COLOR_WINDOWTEXT));
            floating::draw(dc, offer, &mut RECT { left: rect.x + side + scaled(8, open.dpi), ..rect_of(rect) }, ONE_LINE);
        }
        // The yes is drawn greyed until it is armed, as the Mac's is disabled.
        for (rect, words, live) in [(layout.pause, &open.words.pause, true), (layout.no, &open.words.no, true), (layout.yes, &open.words.yes, open.armed)] {
            let mut frame = rect_of(rect);
            let state = if live { DFCS_BUTTONPUSH } else { DFCS_BUTTONPUSH | DFCS_INACTIVE };
            let _ = DrawFrameControl(dc, &raw mut frame, DFC_BUTTON, state);
            SetTextColor(dc, floating::colour(if live { COLOR_BTNTEXT } else { COLOR_GRAYTEXT }));
            floating::draw(dc, words, &mut rect_of(rect), DRAW_TEXT_FORMAT(ONE_LINE.0 | DT_CENTER.0));
        }
        SelectObject(dc, before);
    }
}

// The part fitted into its room, the ring where the click lands and a frame as the details have; nothing of either is drawn past the part.
fn draw_part(dc: HDC, part: &Cropped, room: Rect, dpi: u32) {
    let drawn = fitted((part.width, part.height), room);
    let (x, y) = ring_at(part.click, (part.width, part.height), drawn);
    let (ring, line) = (scaled(RING, dpi), scaled(RING_LINE, dpi));
    // `Cropped::new` holds both sides within an i32 and the pixels at exactly width x height x 4 bytes, which the system reads here; rows from
    // the top, as a negative height says.
    let (width, height) = (part.width as i32, part.height as i32);
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..BITMAPINFOHEADER::default()
        },
        ..BITMAPINFO::default()
    };
    // SAFETY: the paint's own device context, its state saved and put back whole (clip, stretch mode, brush origin, pen and brush) before the pen
    // made here is deleted; pixels and a description that live through the call; the system's own brushes, never deleted.
    unsafe {
        let saved = SaveDC(dc);
        IntersectClipRect(dc, drawn.x, drawn.y, drawn.x + drawn.width, drawn.y + drawn.height);
        SetStretchBltMode(dc, stretching((part.width, part.height), drawn));
        // Halftone stretching needs the brush origin set again after it.
        let _ = SetBrushOrgEx(dc, 0, 0, None);
        let bits = Some(part.bgra.as_ptr().cast::<core::ffi::c_void>());
        StretchDIBits(dc, drawn.x, drawn.y, drawn.width, drawn.height, 0, 0, width, height, bits, &raw const info, DIB_RGB_COLORS, SRCCOPY);
        let pen = CreatePen(PS_SOLID, line, floating::colour(COLOR_HIGHLIGHT));
        if !pen.is_invalid() {
            SelectObject(dc, HGDIOBJ(pen.0));
            SelectObject(dc, GetStockObject(NULL_BRUSH));
            let _ = Ellipse(dc, x - ring, y - ring, x + ring, y + ring);
        }
        let _ = RestoreDC(dc, saved);
        if !pen.is_invalid() {
            let _ = DeleteObject(HGDIOBJ(pen.0));
        }
        let frame = rect_of(drawn);
        FrameRect(dc, &raw const frame, GetSysColorBrush(COLOR_3DSHADOW));
    }
}

// A part drawn at its own size goes pixel for pixel: a halftone copy blends each pixel with its neighbours even then, which blurs text. A part
// drawn larger or smaller is averaged.
fn stretching((width, height): (u32, u32), drawn: Rect) -> STRETCH_BLT_MODE {
    let own_size = i64::from(drawn.width) == i64::from(width) && i64::from(drawn.height) == i64::from(height);
    if own_size { COLORONCOLOR } else { HALFTONE }
}

fn text_width(dc: HDC, text: &str) -> i32 {
    let mut size = SIZE::default();
    // SAFETY: a device context of this thread's with a font selected, the text's own units and room for its size.
    let measured = unsafe { GetTextExtentPoint32W(dc, &floating::wide(text), &raw mut size) }.as_bool();
    if measured { size.cx } else { 0 }
}

// What the Ask's text needs at the window's scale, read through the window's own device context with each font in turn.
fn measure(window: HWND, words: &Words, body: &Font, title: &Font, dpi: u32) -> (Measured, i32) {
    let inner = scaled(WIDTH - 2 * EDGE, dpi);
    let details_width = inner - 2 * scaled(DETAILS_PAD, dpi) - scaled(SCROLL_BAR, dpi);
    // SAFETY: the window this thread just made; the context is released below, with its first font put back.
    let dc = unsafe { GetDC(Some(window)) };
    // SAFETY: as above, with fonts that outlive the context's use.
    let before = unsafe { SelectObject(dc, HGDIOBJ(title.0.0)) };
    let title = floating::height_of(dc, &words.title, inner, WRAPPED);
    // SAFETY: as above.
    unsafe { SelectObject(dc, HGDIOBJ(body.0.0)) };
    let details = (!words.details.is_empty()).then(|| floating::height_of(dc, &words.details, details_width, DETAILED));
    let raised = words.raised.as_deref().map(|raised| floating::height_of(dc, raised, inner, WRAPPED));
    let buttons = [&words.pause, &words.no, &words.yes].map(|text| text_width(dc, text));
    let line = floating::height_of(dc, "Ag", inner, WRAPPED).max(1);
    // SAFETY: the font that was selected first, and the context this function took.
    unsafe {
        SelectObject(dc, before);
        ReleaseDC(Some(window), dc);
    }
    // The text alone: whether the picture shows is the keep-out's answer, given once the window is made.
    (Measured { title, details, raised, offer: words.offer.is_some(), buttons, crop: false }, line)
}

fn register(module: HINSTANCE) -> bool {
    static REGISTERED: OnceLock<bool> = OnceLock::new();
    *REGISTERED.get_or_init(|| {
        // SAFETY: the system's own arrow, loaded from no module.
        let arrow = unsafe { LoadCursorW(None, IDC_ARROW) }.unwrap_or_default();
        let class = WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            style: CS_DROPSHADOW,
            lpfnWndProc: Some(window_said),
            hInstance: module,
            hCursor: arrow,
            lpszClassName: CLASS,
            ..Default::default()
        };
        // SAFETY: a class of the size it says, whose name is a constant and whose procedure lives as long as the process.
        unsafe { RegisterClassExW(&raw const class) != 0 }
    })
}

// The Ask's window, laid out for the display the person is looking at (the one of the window in front), with its hook in place; shown last.
fn make(words: Words, part: Option<Cropped>, answer: Answer) -> Option<Made> {
    // SAFETY: no name asks for this program's own module, which stays loaded.
    let module = HINSTANCE(unsafe { GetModuleHandleW(PCWSTR::null()) }.ok()?.0);
    if !register(module) {
        return None;
    }
    // SAFETY: the window in front, or null, and a constant flag; the call gives a display.
    let monitor = unsafe { MonitorFromWindow(GetForegroundWindow(), MONITOR_DEFAULTTOPRIMARY) };
    let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    // SAFETY: a display the system gave, and room of the size it says.
    if !unsafe { GetMonitorInfoW(monitor, &raw mut info) }.as_bool() {
        return None;
    }
    let work = info.rcWork;
    let styles = WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
    // SAFETY: the class registered above, in this module, made hidden on that display so it takes its scale, with no parent, menu or creation data.
    let window =
        unsafe { CreateWindowExW(styles, CLASS, &HSTRING::from(words.title.as_str()), WS_POPUP, work.left, work.top, 1, 1, None, None, Some(module), None) }
            .ok()?;
    match place(window, module, words, part, answer, work) {
        Some(made) => Some(made),
        None => {
            // SAFETY: the window made above, never shown, destroyed once.
            unsafe { DestroyWindow(window).ok() };
            None
        }
    }
}

fn place(window: HWND, module: HINSTANCE, words: Words, part: Option<Cropped>, answer: Answer, work: RECT) -> Option<Made> {
    // SAFETY: a window of this thread's.
    let dpi = unsafe { GetDpiForWindow(window) }.max(96);
    let (body, title) = (floating::message_font(dpi, (1, 1), false)?, floating::message_font(dpi, (5, 4), true)?);
    let (measured, line) = measure(window, &words, &body, &title, dpi);
    // Kept out before it is laid out, so an Ask a capture could take is laid out, and shown, without the window's picture.
    let part = pictured(part, floating::keep_out_of_captures(window, "hands.ask_capturable"));
    let layout = layout(dpi, &Measured { crop: part.is_some(), ..measured });
    let x = work.left + (work.right - work.left - layout.width) / 2;
    let y = (work.top + scaled(FROM_TOP, dpi)).min(work.bottom - layout.height).max(work.top);
    // SAFETY: a low-level hook with this module's own procedure, which lives as long as the process; global, as a low-level hook must be.
    let hook = unsafe { SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_heard), Some(module), 0) }.ok()?;
    WINDOW.set(window.0 as isize);
    let content = measured.details.unwrap_or(0);
    OPEN.with(|open| {
        open.replace(Some(Open {
            words,
            part,
            layout,
            answer,
            shown: Instant::now(),
            armed: false,
            for_task: false,
            down: None,
            scroll: 0,
            content,
            line,
            dpi,
            body,
            title,
        }))
    });
    // SAFETY: the window made on this thread, above every window that isn't topmost, shown without taking the front.
    unsafe { SetWindowPos(window, Some(HWND_TOPMOST), x, y, layout.width, layout.height, SWP_NOACTIVATE | SWP_SHOWWINDOW).ok() };
    Some(Made { window, ending: Box::new(move || ended(hook)) })
}

fn ended(hook: HHOOK) {
    // SAFETY: the hook this thread placed, taken away once.
    unsafe { UnhookWindowsHookEx(hook).ok() };
    WINDOW.set(0);
    OPEN.with(|open| open.take());
}

/// The Ask as the single entry holds it: its window, on its own thread.
struct Shown(Floating);

impl Panel for Shown {
    // A window that has gone takes no message, and its yes never takes a click.
    fn arm(&self) {
        self.0.post(ARM);
    }

    fn withdraw(&self) {
        self.0.close();
    }
}

impl Drop for Shown {
    fn drop(&mut self) {
        self.0.close();
    }
}

/// Shows the Ask and returns once it shows, with `part` of the window's picture between the title and the details while the Ask is kept out of
/// captures, and without it otherwise; `None` when it couldn't be shown with its hook in place, which answers nothing.
pub fn show(ask: &AskSpec, presses: Presses, part: Option<Cropped>) -> Option<Box<dyn Panel>> {
    let shown = open(Words::of(ask), part, Box::new(move |pressed| presses.press(pressed)))?;
    Some(Box::new(Shown(shown)))
}

fn open(words: Words, part: Option<Cropped>, answer: Answer) -> Option<Floating> {
    let (floating, made) = floating::open("sylo-ask", move || make(words, part, answer))?;
    made.recv().ok().filter(|made| *made).map(|_| floating)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::super::capture::Shot;
    use super::super::model::Rect;
    use super::{ARMS_AFTER, Layout, Measured, Part, answered, layout, part_at, scrolled, takes};
    use super::{CROP_SIZE, Cropped, fitted, pictured, ring_at};

    fn measured() -> Measured {
        Measured { title: 40, details: Some(300), raised: Some(32), offer: true, buttons: [60, 70, 50], crop: false }
    }

    // A picture of `width` x `height` whose pixel at x, y is `shade(x, y)`.
    fn picture(width: u32, height: u32, shade: impl Fn(u32, u32) -> [u8; 3]) -> Shot {
        let bgra = (0..height).flat_map(|y| (0..width).map(move |x| (x, y))).flat_map(|(x, y)| shade(x, y).into_iter().chain([0xFF])).collect();
        Shot { bgra, width, height, covers: Rect { x: 0, y: 0, width: width as i32, height: height as i32 } }
    }

    fn part(width: u32, height: u32, click: (i32, i32)) -> Cropped {
        Cropped::cut(&picture(width, height, |_, _| [9, 9, 9]), Rect { x: 0, y: 0, width: width as i32, height: height as i32 }, click).expect("a whole part")
    }

    fn inside(layout: &Layout, part: Part) -> (i32, i32) {
        let rect = match part {
            Part::Yes => layout.yes,
            Part::No => layout.no,
            Part::Pause => layout.pause,
            Part::Offer => layout.offer.expect("an offer"),
        };
        rect.middle()
    }

    #[test]
    fn its_parts_go_top_to_bottom_and_the_yes_is_last_on_the_right() {
        for dpi in [96, 120, 144, 192] {
            let laid = layout(dpi, &measured());
            let details = laid.details.expect("details");
            let (raised, offer) = (laid.raised.expect("raised"), laid.offer.expect("an offer"));
            assert!(laid.title.y < details.y && details.y + details.height < raised.y && raised.y + raised.height < offer.y, "{dpi}");
            assert!(offer.y + offer.height < laid.yes.y);
            assert!(laid.pause.x + laid.pause.width < laid.no.x && laid.no.x + laid.no.width < laid.yes.x, "no button meets another");
            assert_eq!(laid.yes.x + laid.yes.width + super::scaled(super::EDGE, dpi), laid.width, "the yes is last, on the right");
            assert_eq!(laid.yes.y + laid.yes.height + super::scaled(super::EDGE, dpi), laid.height);
            assert_eq!(laid.width, super::scaled(super::WIDTH, dpi));
        }
        let laid = layout(96, &measured());
        assert_eq!(laid.details.expect("details").height, super::DETAILS_MOST, "long details scroll in a box of the Mac's height");
        let short = layout(96, &Measured { details: Some(20), ..measured() });
        assert_eq!(short.details.expect("details").height, 20 + 2 * super::DETAILS_PAD);
        let bare = layout(96, &Measured { details: None, raised: None, offer: false, ..measured() });
        assert!(bare.details.is_none() && bare.raised.is_none() && bare.offer.is_none());
        assert!(bare.height < laid.height);
    }

    #[test]
    fn buttons_never_meet_however_long_their_words() {
        let laid = layout(144, &Measured { buttons: [2_000, 2_000, 2_000], ..measured() });
        assert!(laid.pause.x + laid.pause.width < laid.no.x && laid.no.x + laid.no.width < laid.yes.x);
        assert!(laid.pause.x >= 0 && laid.yes.x + laid.yes.width <= laid.width);
        let small = layout(96, &Measured { buttons: [1, 1, 1], ..measured() });
        assert_eq!(small.yes.width, super::BUTTON_LEAST);
    }

    #[test]
    fn a_click_lands_on_the_part_under_it_and_nowhere_else() {
        let laid = layout(120, &measured());
        for part in [Part::Yes, Part::No, Part::Pause, Part::Offer] {
            assert_eq!(part_at(&laid, inside(&laid, part)), Some(part));
        }
        assert_eq!(part_at(&laid, laid.title.middle()), None, "the title answers nothing");
        assert_eq!(part_at(&laid, laid.details.expect("details").middle()), None);
        assert_eq!(part_at(&laid, (laid.yes.x - 1, laid.yes.y)), None, "between two buttons");
        assert_eq!(part_at(&laid, (laid.yes.x + laid.yes.width, laid.yes.y)), None, "past the yes");
        assert_eq!(part_at(&layout(96, &Measured { offer: false, ..measured() }), inside(&laid, Part::Offer)), None, "no offer, no box");
    }

    #[test]
    fn only_the_persons_own_click_answers_and_the_yes_only_once_armed() {
        let (early, late) = (ARMS_AFTER - Duration::from_millis(1), ARMS_AFTER);
        assert_eq!(answered(Some(Part::Yes), Some(Part::Yes), false, true, late), Some(Part::Yes));
        assert_eq!(answered(Some(Part::Yes), Some(Part::Yes), true, true, late), None, "a release the system marked injected, Sylo's own among them");
        assert_eq!(answered(Some(Part::Yes), Some(Part::Yes), false, false, Duration::from_secs(60)), None, "before the single entry arms it");
        assert_eq!(answered(Some(Part::Yes), Some(Part::Yes), false, true, early), None, "before it has been up a second, by its own clock");
        assert_eq!(answered(None, Some(Part::Yes), false, true, late), None, "a release with no press of the person's on it: an injected press");
        assert_eq!(answered(Some(Part::No), Some(Part::Yes), false, true, late), None, "pressed on No, let go on the yes");
        assert_eq!(answered(Some(Part::Yes), None, false, true, late), None, "let go off the Ask, or with a window over it");
        for part in [Part::No, Part::Pause, Part::Offer] {
            assert_eq!(answered(Some(part), Some(part), false, false, Duration::ZERO), Some(part), "{part:?} answers at once");
            assert_eq!(answered(Some(part), Some(part), true, true, late), None, "{part:?}, injected");
        }
    }

    // A press is kept only where it counts: on the yes, only once it takes a click, so a press made before and let go after answers nothing.
    #[test]
    fn a_press_on_the_yes_before_it_takes_a_click_is_not_kept() {
        let late = ARMS_AFTER;
        assert!(takes(Part::Yes, false, true, late));
        assert!(!takes(Part::Yes, false, false, late) && !takes(Part::Yes, false, true, late - Duration::from_millis(1)));
        assert!(!takes(Part::Yes, true, true, late));
        assert!(takes(Part::No, false, false, Duration::ZERO) && !takes(Part::No, true, false, Duration::ZERO));
    }

    #[test]
    fn the_details_scroll_three_lines_a_turn_within_their_text() {
        assert_eq!(scrolled(0, -120, 16, 500, 128), 48, "a turn down");
        assert_eq!(scrolled(48, 120, 16, 500, 128), 0, "and back up");
        assert_eq!(scrolled(0, 120, 16, 500, 128), 0, "never above the top");
        assert_eq!(scrolled(360, -1200, 16, 500, 128), 372, "never past the end");
        assert_eq!(scrolled(0, -120, 16, 100, 128), 0, "text that fits doesn't scroll");
        assert!((0..=i32::MAX).contains(&scrolled(0, i32::MIN, i32::MAX, i32::MAX, 0)), "nothing overflows");
    }

    #[test]
    fn without_a_picture_the_layout_is_as_it_was() {
        let at = |x, y, width, height| Rect { x, y, width, height };
        let laid = layout(96, &measured());
        let was = Layout {
            width: 440,
            height: 352,
            title: at(20, 20, 400, 40),
            crop: None,
            details: Some(at(20, 72, 400, 140)),
            raised: Some(at(20, 224, 400, 32)),
            offer: Some(at(20, 268, 400, 20)),
            pause: at(20, 300, 92, 32),
            no: at(222, 300, 102, 32),
            yes: at(332, 300, 88, 32),
        };
        assert_eq!(laid, was);
        for dpi in [96, 120, 144, 192] {
            assert_eq!(layout(dpi, &measured()).crop, None, "{dpi}");
        }
    }

    #[test]
    fn the_windows_picture_goes_between_the_title_and_the_details_and_adds_only_its_height_and_a_gap() {
        for dpi in [96, 120, 144, 192] {
            let (bare, pictured) = (layout(dpi, &measured()), layout(dpi, &Measured { crop: true, ..measured() }));
            let crop = pictured.crop.expect("a room for the picture");
            let (edge, gap) = (super::scaled(super::EDGE, dpi), super::scaled(super::GAP, dpi));
            let room = Rect { x: edge, y: bare.title.y + bare.title.height + gap, width: pictured.width - 2 * edge, height: super::scaled(CROP_SIZE.1, dpi) };
            assert_eq!(crop, room, "{dpi}: as wide as the Ask's inside, right under the title");
            let details = pictured.details.expect("details");
            assert!(pictured.title.y + pictured.title.height < crop.y && crop.y + crop.height < details.y, "{dpi}: between the title and the details");
            let added = crop.height + gap;
            assert_eq!(pictured.height, bare.height + added, "{dpi}: taller by the picture and its gap alone");
            let down = |rect: Rect| Rect { y: rect.y + added, ..rect };
            assert_eq!((pictured.width, pictured.title), (bare.width, bare.title), "{dpi}");
            assert_eq!((pictured.details, pictured.raised, pictured.offer), (bare.details.map(down), bare.raised.map(down), bare.offer.map(down)), "{dpi}");
            assert_eq!((pictured.pause, pictured.no, pictured.yes), (down(bare.pause), down(bare.no), down(bare.yes)), "{dpi}: the buttons move down with it");
        }
    }

    #[test]
    fn a_click_on_the_windows_picture_answers_nothing() {
        for dpi in [96, 120, 144, 192] {
            let laid = layout(dpi, &Measured { crop: true, ..measured() });
            let crop = laid.crop.expect("a room for the picture");
            let (right, bottom) = (crop.x + crop.width - 1, crop.y + crop.height - 1);
            for point in [crop.middle(), (crop.x, crop.y), (right, crop.y), (crop.x, bottom), (right, bottom)] {
                assert_eq!(part_at(&laid, point), None, "{dpi}: {point:?}");
            }
            for part in [Part::Yes, Part::No, Part::Pause, Part::Offer] {
                assert_eq!(part_at(&laid, inside(&laid, part)), Some(part), "{dpi}: each part answers where it moved");
            }
        }
    }

    #[test]
    fn the_picture_shows_only_in_an_ask_kept_out_of_captures() {
        assert_eq!(pictured(Some(part(4, 2, (1, 1))), true), Some(part(4, 2, (1, 1))));
        assert_eq!(pictured(Some(part(4, 2, (1, 1))), false), None, "a capture could take the Ask, and the picture with it");
        assert_eq!(pictured(None, true), None);
    }

    // The keep-out is the system's answer for a window of the Ask's own, which a test can't make without showing it on the screen, so where it
    // is asked and what follows from it are read from the code itself.
    #[test]
    fn an_ask_a_capture_could_take_is_laid_out_without_the_picture() {
        let source = include_str!("ask.rs");
        let code = source.split("#[cfg(test)]").next().expect("the module's code");
        let place = &code[code.find("fn place(").expect("the Ask's placing")..];
        let kept = place.find("let part = pictured(part, floating::keep_out_of_captures(window, \"hands.ask_capturable\"));");
        let laid = place.find("let layout = layout(dpi, &Measured { crop: part.is_some(), ..measured });");
        assert!(kept.is_some() && laid.is_some() && kept < laid, "the part goes through the keep-out's answer before the Ask is laid out");
        assert_eq!(code.matches("keep_out_of_captures(").count(), 1, "asked once");
    }

    #[test]
    fn a_part_is_cut_whole_or_not_at_all_and_says_nothing_of_its_pixels() {
        let shot = picture(30, 20, |x, y| [x as u8, y as u8, 7]);
        let cut = Cropped::cut(&shot, Rect { x: 10, y: 5, width: 4, height: 3 }, (12, 6)).expect("a part inside the picture");
        assert_eq!((cut.width, cut.height, cut.click), (4, 3, (2, 1)), "the click is placed in the part");
        let rows: Vec<u8> = (5..8).flat_map(|y| (10..14).flat_map(move |x| [x, y, 7, 0xFF])).collect();
        assert!(cut.bgra == rows, "the part's own rows, top first");
        assert!(Cropped::cut(&shot, Rect { x: 28, y: 0, width: 4, height: 3 }, (29, 1)).is_none(), "past the picture's right edge");
        assert!(Cropped::cut(&shot, Rect { x: -1, y: 0, width: 4, height: 3 }, (0, 0)).is_none(), "before its left edge");
        assert!(Cropped::cut(&shot, Rect { x: 0, y: 0, width: 0, height: 3 }, (0, 0)).is_none(), "no area");
        let short = Shot { bgra: vec![0; 30 * 20 * 4 - 1], ..shot.clone() };
        assert!(Cropped::cut(&short, Rect { x: 0, y: 17, width: 30, height: 3 }, (0, 18)).is_none(), "a picture short of its last row");
        assert!(Cropped::new(vec![0; 15], (2, 2), (0, 0)).is_none() && Cropped::new(vec![0; 16], (2, 2), (0, 0)).is_some(), "exactly 4 bytes a pixel");
        let said = format!("{cut:?}");
        assert!(said.contains("width: 4") && !said.contains('['), "its size, never its pixels");
    }

    #[test]
    fn a_part_fills_its_room_with_its_shape_kept() {
        for dpi in [96, 120, 144, 192] {
            let room = layout(dpi, &Measured { crop: true, ..measured() }).crop.expect("a room");
            let size = |dpi| (super::scaled(CROP_SIZE.0, dpi).unsigned_abs(), super::scaled(CROP_SIZE.1, dpi).unsigned_abs());
            assert_eq!(fitted(size(dpi), room), room, "{dpi}: a part cut at the Ask's own scale fills its room");
            let other = fitted(size(if dpi == 96 { 144 } else { 96 }), room);
            assert!(room.width - other.width <= 1 && room.height - other.height <= 1, "{dpi}: and one cut at another scale, within a pixel");
        }
        let room = Rect { x: 20, y: 72, width: 400, height: 170 };
        assert_eq!(fitted((200, 170), room), Rect { x: 120, width: 200, ..room }, "a narrow window's part, in the middle");
        assert_eq!(fitted((400, 85), room), Rect { y: 72 + 42, height: 85, ..room }, "a short one");
        assert_eq!(fitted((100, 50), room), Rect { x: 50, width: 340, ..room }, "a small one grows to fit, its shape kept");
        assert_eq!(fitted((0, 0), room), Rect { x: 135, width: 170, ..room }, "a part of no size is taken as one pixel");
    }

    #[test]
    fn a_part_at_its_own_size_goes_pixel_for_pixel_and_one_scaled_is_averaged() {
        use windows::Win32::Graphics::Gdi::{COLORONCOLOR, HALFTONE};

        let room = Rect { x: 20, y: 72, width: 400, height: 170 };
        assert_eq!(super::stretching((400, 170), fitted((400, 170), room)), COLORONCOLOR, "as large as its room");
        assert_eq!(super::stretching((200, 170), fitted((200, 170), room)), COLORONCOLOR, "a narrow one, in the middle at its own size");
        assert_eq!(super::stretching((600, 255), fitted((600, 255), room)), HALFTONE, "drawn smaller");
        assert_eq!(super::stretching((100, 50), fitted((100, 50), room)), HALFTONE, "drawn larger");
    }

    #[test]
    fn the_ring_is_on_the_click_and_never_outside_the_part() {
        let room = Rect { x: 20, y: 72, width: 400, height: 170 };
        assert_eq!(ring_at((100, 50), (400, 170), room), (120, 122), "one to one");
        assert_eq!(ring_at((100, 50), (800, 340), room), (70, 97), "a part drawn at half its size");
        assert_eq!(ring_at((-30, 500), (400, 170), room), (20, 72 + 169), "a click left of and below the part: its corner");
        assert_eq!(ring_at((900, -4), (400, 170), room), (20 + 399, 72), "right of and above it");
        assert_eq!(ring_at((i32::MIN, i32::MAX), (u32::MAX, 1), room), (20, 72 + 85), "nothing overflows; one row is drawn the room's height");
    }

    // Painted into a surface in memory, as the window's paint would: nothing is shown on the screen.
    #[test]
    fn the_part_is_painted_in_its_room_with_the_ring_on_the_click_and_nothing_past_it() {
        use std::ffi::c_void;
        use std::time::Instant;

        use windows::Win32::Graphics::Gdi::{
            BI_RGB, BITMAPINFO, BITMAPINFOHEADER, COLOR_HIGHLIGHT, COLOR_WINDOW, CreateCompatibleDC, CreateDIBSection, DIB_RGB_COLORS, DeleteDC, DeleteObject,
            GdiFlush, SelectObject,
        };

        use super::super::floating::{colour, message_font};

        let bgr = |colour: windows::Win32::Foundation::COLORREF| [(colour.0 >> 16) as u8, (colour.0 >> 8) as u8, colour.0 as u8];
        let (highlight, window) = (bgr(colour(COLOR_HIGHLIGHT)), bgr(colour(COLOR_WINDOW)));
        if highlight == window {
            println!("This theme's highlight is its window colour, so a ring can't be told from what is around it.");
            return;
        }
        // Two shades the ring's colour never is, in squares of ten.
        let shade = move |x: u32, y: u32| highlight.map(|channel| channel ^ if (x / 10 + y / 10).is_multiple_of(2) { 0x80 } else { 0x40 });
        let laid = layout(96, &Measured { crop: true, ..measured() });
        let room = laid.crop.expect("a room");
        let size = (room.width.unsigned_abs(), room.height.unsigned_abs());
        let shot = picture(size.0, size.1, shade);
        let part = Cropped::cut(&shot, Rect { x: 0, y: 0, width: room.width, height: room.height }, (3, 3)).expect("a whole part");
        let open = super::Open {
            words: super::Words {
                title: String::from("Click “Pay now”?"),
                yes: String::from("Allow"),
                no: String::from("Don't Allow"),
                pause: String::from("Pause Sylo"),
                offer: Some(String::from("Allow for the rest of this task")),
                raised: Some(String::from("Its label says pay.")),
                details: String::from("The call's own text."),
            },
            part: Some(part),
            layout: laid,
            answer: Box::new(|_: crate::hands::gate::Pressed| {}),
            shown: Instant::now(),
            armed: false,
            for_task: false,
            down: None,
            scroll: 0,
            content: 0,
            line: 16,
            dpi: 96,
            body: message_font(96, (1, 1), false).expect("a font"),
            title: message_font(96, (5, 4), true).expect("a font"),
        };
        let (width, height) = (laid.width, laid.height);
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..BITMAPINFOHEADER::default()
            },
            ..BITMAPINFO::default()
        };
        let mut bits: *mut c_void = std::ptr::null_mut();
        // SAFETY: a memory context and a surface of the size the description says, whose pixels the system gives in `bits`; read only after the
        // drawing is flushed and while the surface lives, then everything made here is put back and deleted once.
        let pixels = unsafe {
            let dc = CreateCompatibleDC(None);
            let surface = CreateDIBSection(Some(dc), &raw const info, DIB_RGB_COLORS, &raw mut bits, None, 0).expect("a surface");
            let before = SelectObject(dc, surface.into());
            super::draw(dc, &open);
            let _ = GdiFlush();
            let pixels = std::slice::from_raw_parts(bits.cast::<u8>(), (width * height * 4) as usize).to_vec();
            SelectObject(dc, before);
            let _ = DeleteObject(surface.into());
            let _ = DeleteDC(dc);
            pixels
        };
        let at = |x: i32, y: i32| {
            let start = ((y * width + x) * 4) as usize;
            [pixels[start], pixels[start + 1], pixels[start + 2]]
        };
        // A corner where four squares meet, which a halftone copy blends even at one to one, then pixels inside the squares.
        for (x, y) in [(200, 100), (395, 165), (37, 3), (5, 160)] {
            assert!(at(room.x + x, room.y + y) == shade(x as u32, y as u32), "the part's pixel at {x}, {y}, top rows first");
        }
        let (ring_x, ring_y) = (room.x + 3, room.y + 3);
        assert!((ring_x + 14..=ring_x + 20).any(|x| at(x, ring_y) == highlight), "the ring, right of the click");
        for (x, y) in (1..room.x).flat_map(|x| (ring_y - 2..=ring_y + 2).map(move |y| (x, y))) {
            assert!(at(x, y) == window, "left of the part, where its ring would reach, at {x}, {y}: nothing drawn");
        }
        for y in [room.y - 6, room.y + room.height + 6] {
            assert!(at(room.x + 200, y) == window, "above and below the part, at row {y}: nothing drawn");
        }
    }

    /// Run by hand with the person at this PC: `cargo test --lib hands::windows::ask::tests::by_hand -- --ignored --nocapture`. Shows an Ask with a
    /// test pattern as the window's picture for a minute at most, clicks its yes once it is armed as Sylo's own input would (which must answer
    /// nothing), then waits for the person's own click.
    #[test]
    #[ignore = "needs a person at this PC: shows an Ask, clicks its yes with an injected click, and waits for the person to click it"]
    fn by_hand_the_ask_takes_the_persons_click_and_never_an_injected_one() {
        use windows::Win32::Foundation::RECT;
        use windows::Win32::UI::HiDpi::GetDpiForWindow;
        use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;

        use super::super::floating::{handle, scaled};
        use super::super::send;
        use crate::hands::gate::Pressed;

        let (said, answers) = std::sync::mpsc::channel();
        let words = super::Words {
            title: String::from("Click “Pay now” in Notepad?"),
            yes: String::from("Allow"),
            no: String::from("Don't Allow"),
            pause: String::from("Pause Sylo"),
            offer: Some(String::from("Allow for the rest of this task")),
            raised: Some(String::from("Its label says pay.")),
            details: "Each line of a long text, exactly as it goes.\n".repeat(30),
        };
        // Grey squares of twenty, the click where four of them meet.
        let squares = picture(800, 400, |x, y| [if (x / 20 + y / 20).is_multiple_of(2) { 0x40 } else { 0xC0 }; 3]);
        let part = super::Cropped::cut(&squares, Rect { x: 200, y: 100, width: CROP_SIZE.0, height: CROP_SIZE.1 }, (400, 180));
        assert!(part.is_some(), "a part inside the picture");
        let shown = super::open(
            words,
            part,
            Box::new(move |pressed| {
                let _ = said.send(pressed);
            }),
        )
        .expect("the Ask shows, its hook in place");
        std::thread::sleep(ARMS_AFTER + Duration::from_millis(200));
        assert!(shown.post(super::ARM));
        let window = handle(shown.window().expect("its window"));
        let mut rect = RECT::default();
        // SAFETY: the Ask's window, alive while `shown` is, and room for its rectangle; the second call only reads its scale.
        let dpi = unsafe {
            GetWindowRect(window, &raw mut rect).expect("where it is");
            GetDpiForWindow(window)
        };
        let yes = (rect.right - scaled(super::EDGE + 10, dpi), rect.bottom - scaled(super::EDGE + super::BUTTON_HEIGHT / 2, dpi));
        let before = send::pointer();
        send::click(yes.0, yes.1, false).expect("a click posted");
        if let Some(before) = before {
            send::restore_pointer(before);
        }
        assert!(answers.recv_timeout(Duration::from_secs(1)).is_err(), "an injected click on the yes answers nothing");
        println!("The Ask shows grey squares with a ring where four meet, between its title and its details. Click Allow on it.");
        assert!(matches!(answers.recv_timeout(Duration::from_secs(60)), Ok(Pressed::Yes { .. })), "the person's own click is a yes");
        shown.close();
    }
}
