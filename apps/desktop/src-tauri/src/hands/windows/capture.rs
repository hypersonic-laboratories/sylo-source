//! A picture of one window, in memory: its own drawing alone (`drawn`), through `PrintWindow` with `PW_RENDERFULLCONTENT`, which asks the window
//! to draw itself (so it works behind other windows and for windows drawn by the GPU, and needs no consent), and none while the screen is locked,
//! of a minimized window or of one that asks to be kept out of captures; one at a time and within a limit (`bounded`). For `take`, which nothing
//! calls, a copy of the screen's pixels where the drawing comes back black (`screen_copy`), and JPEG or PNG made by the system's own imaging
//! component (WIC), so no codec is carried, fitted to a longest side first. Neither `drawn` nor `bounded` ever copies the screen.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::mem::size_of;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{HGLOBAL, HWND, RECT};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CAPTUREBLT, CreateCompatibleBitmap, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC,
    GetDIBits, HBITMAP, HDC, MONITOR_DEFAULTTONEAREST, MonitorFromWindow, ReleaseDC, SRCCOPY, SelectObject,
};
use windows::Win32::Graphics::Imaging::{
    CLSID_WICImagingFactory, GUID_ContainerFormatJpeg, GUID_ContainerFormatPng, GUID_WICPixelFormat24bppBGR, IWICImagingFactory, WICBitmapEncoderNoCache,
};
use windows::Win32::Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow};
use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, IStream, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, GetDpiForWindow, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::{GetWindowDisplayAffinity, GetWindowRect, IsIconic, WDA_NONE};
use windows::core::GUID;

use super::super::queue::Stop;
use super::model::{self, Picture, Rect};
use super::system::{self, PerMonitor};

/// `PW_RENDERFULLCONTENT`: the window draws all of itself, the parts the GPU composes included.
const RENDER_FULL_CONTENT: PRINT_WINDOW_FLAGS = PRINT_WINDOW_FLAGS(2);

/// How long a picture may take, as a Mac's picture for an Ask is given.
pub const PICTURE_TIME: Duration = Duration::from_secs(2);
/// How often a wait for a picture reads its stop, as a Mac's waits do.
const POLL: Duration = Duration::from_millis(25);

/// The format a picture is made in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Jpeg,
    Png,
}

/// Why no picture was made.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failed {
    /// The window is gone, or has no area.
    NoWindow,
    /// A drawing surface couldn't be made, the window's drawing failed (`PrintWindow` said so), or its pixels couldn't be read.
    Surface,
    /// The pixels couldn't be encoded.
    Encode,
    /// The window drew nothing itself, and the screen doesn't show all of it (it isn't in front, or something covers part of it), so no
    /// picture is made rather than one of what covers it.
    Covered,
    /// The screen is locked or shows a secure desktop, before the pixels were asked for or by the time they came.
    Locked,
    /// The window is minimized.
    Minimized,
    /// The window asks the system to keep it out of captures (`kept_out`), before its pixels were asked for or by the time they came.
    KeptOut,
    /// The window's drawing came, and is all black: it drew nothing into the bitmap, or drew it black.
    Blank,
    /// The window is larger than a picture may be (`model::over`).
    TooLarge,
    /// The picture took longer than its limit.
    TimedOut,
    /// Another picture is still being taken (`bounded`).
    Busy,
    /// The call was stopped while it waited.
    Stopped(Stop),
}

/// A picture of a window: its pixels as 32-bit rows from the top, `width` x `height`, and the rectangle of the screen they cover, in physical
/// pixels (`GetWindowRect`'s). A window not aware of the display's scale draws smaller than that rectangle (`drawn_size`), so a place in the
/// picture is a place on the screen only through `model::on_screen`.
#[derive(Clone, PartialEq, Eq)]
pub struct Shot {
    pub bgra: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub covers: Rect,
}

// Its size and place alone: no pixel of a window reaches a message, a log or a failed test's output.
impl std::fmt::Debug for Shot {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Shot")
            .field("width", &self.width)
            .field("height", &self.height)
            .field("covers", &self.covers)
            .field("bytes", &self.bgra.len())
            .finish_non_exhaustive()
    }
}

// Owns the drawing surfaces of one capture and gives them back on every way out.
struct Surfaces {
    screen: HDC,
    memory: HDC,
    bitmap: HBITMAP,
    previous: windows::Win32::Graphics::Gdi::HGDIOBJ,
}

impl Surfaces {
    fn new(width: i32, height: i32) -> Option<Self> {
        // SAFETY: a null window asks for the screen's drawing context, which is released in `drop`.
        let screen = unsafe { GetDC(None) };
        if screen.is_invalid() {
            return None;
        }
        // SAFETY: the screen's context, alive through the call; the memory context is deleted in `drop`.
        let memory = unsafe { CreateCompatibleDC(Some(screen)) };
        // SAFETY: the screen's context and a size in pixels; the bitmap is deleted in `drop`.
        let bitmap = unsafe { CreateCompatibleBitmap(screen, width, height) };
        if memory.is_invalid() || bitmap.is_invalid() {
            // SAFETY: each handle that was made, given back once, and the screen's context released.
            unsafe {
                if !memory.is_invalid() {
                    DeleteDC(memory).as_bool();
                }
                if !bitmap.is_invalid() {
                    DeleteObject(bitmap.into()).as_bool();
                }
                ReleaseDC(None, screen);
            }
            return None;
        }
        // SAFETY: a context and a bitmap made above; the bitmap is selected into it and the previous object kept to put back.
        let previous = unsafe { SelectObject(memory, bitmap.into()) };
        Some(Self { screen, memory, bitmap, previous })
    }

    // The bitmap's pixels as top-down 32-bit rows.
    fn pixels(&self, width: i32, height: i32) -> Option<Vec<u8>> {
        // The bitmap is taken out of the context while it is read, as the call requires.
        // SAFETY: a context and the object it held before the bitmap was selected.
        unsafe { SelectObject(self.memory, self.previous) };
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                // Negative: rows from the top, as encoders take them.
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..BITMAPINFOHEADER::default()
            },
            ..BITMAPINFO::default()
        };
        let mut pixels = vec![0_u8; usize::try_from(width).ok()? * usize::try_from(height).ok()? * 4];
        // SAFETY: a context, the bitmap made for it (not selected into any context now), `height` rows, a buffer of width x height x 4 bytes and
        // a header that describes it.
        let rows = unsafe {
            GetDIBits(self.memory, self.bitmap, 0, u32::try_from(height).ok()?, Some(pixels.as_mut_ptr().cast::<c_void>()), &raw mut info, DIB_RGB_COLORS)
        };
        // SAFETY: the bitmap goes back into the context, so the next draw lands in it.
        unsafe { SelectObject(self.memory, self.bitmap.into()) };
        (rows == height).then_some(pixels)
    }
}

impl Drop for Surfaces {
    fn drop(&mut self) {
        // SAFETY: the handles `new` made and kept, each given back once: the context first (with its first object back in it), then the bitmap.
        unsafe {
            SelectObject(self.memory, self.previous);
            DeleteObject(self.bitmap.into()).as_bool();
            DeleteDC(self.memory).as_bool();
            ReleaseDC(None, self.screen);
        }
    }
}

/// The window's own place, which a picture of it covers.
pub fn window_rect(hwnd: isize) -> Option<(i32, i32, i32, i32)> {
    let _aware = PerMonitor::enter();
    let mut rect = RECT::default();
    // SAFETY: a window handle of any value and room for one rectangle.
    unsafe { GetWindowRect(HWND(hwnd as *mut c_void), &raw mut rect) }.ok()?;
    Some((rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top))
}

/// The size the window draws itself at, in pixels, given its rectangle on the screen: a window that isn't aware of the display's scale
/// (a DPI-unaware app on a display set above 100%) draws at its own 96 dpi, smaller than the rectangle the system gives it, so a bitmap of the
/// rectangle's size would hold the drawing in its corner.
pub fn drawn_size(hwnd: isize, width: i32, height: i32) -> (i32, i32) {
    let _aware = PerMonitor::enter();
    let window = HWND(hwnd as *mut c_void);
    // SAFETY: a window handle of any value; the call gives its DPI, or 0 for none.
    let own = unsafe { GetDpiForWindow(window) };
    // SAFETY: a window handle of any value; the call gives the display it is mostly on.
    let monitor = unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST) };
    let (mut across, mut down) = (0_u32, 0_u32);
    // SAFETY: a monitor handle and room for the two DPIs the call writes.
    let effective = unsafe { GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &raw mut across, &raw mut down) }.is_ok().then_some(across);
    model::drawn_size(width, height, own, effective.unwrap_or(0))
}

/// The dots an inch the window draws itself at: 96 for one not aware of the display's scale, the display's own for one that is, and 0 for
/// no window.
pub fn dpi(hwnd: isize) -> u32 {
    // SAFETY: a window handle of any value; the call gives its DPI, or 0 for none.
    unsafe { GetDpiForWindow(HWND(hwnd as *mut c_void)) }
}

/// Whether the window asks the system to keep it out of captures (`WDA_MONITOR`, `WDA_EXCLUDEFROMCAPTURE`), as a protected video's, a bank's or a
/// password manager's may. The system reads it of any process's window, layered or not (measured on Windows 11), so a read that fails counts as one.
pub fn kept_out(hwnd: isize) -> bool {
    let mut affinity = WDA_NONE.0;
    // SAFETY: a window handle of any value and room for the one value the call writes.
    let read = unsafe { GetWindowDisplayAffinity(HWND(hwnd as *mut c_void), &raw mut affinity) };
    read.is_err() || affinity != WDA_NONE.0
}

/// The steps of a picture of one window as this PC takes them, apart from their order (`drawn_by`), so the order and every answer are tested
/// with fakes.
trait Drawing {
    /// Whether the screen is locked or shows a secure desktop (`system::locked`).
    fn locked(&self) -> bool;
    /// The window's rectangle on the screen, which a picture of it covers; `None` once it has gone.
    fn rect(&self) -> Option<Rect>;
    fn minimized(&self) -> bool;
    /// Whether it asks to be kept out of captures (`kept_out`).
    fn kept_out(&self) -> bool;
    /// The size it draws itself at, for its rectangle (`drawn_size`).
    fn size(&self, rect: Rect) -> (i32, i32);
    /// Its own drawing at that size as 32-bit rows from the top, all black where it drew nothing; `Surface` when no bitmap could be made or
    /// read, or the system said the drawing failed.
    fn print(&self, width: i32, height: i32) -> Result<Vec<u8>, Failed>;
}

// A picture in its order, each step asked only once the one before let it go on: the lock, the window, minimized, kept out and its size, all
// before any pixel is asked for. The lock and the window's affinity are read again once the pixels came, so a screen locked or a window kept
// out while it drew gives no picture, its pixels dropped unread.
fn drawn_by(steps: &impl Drawing) -> Result<Shot, Failed> {
    if steps.locked() {
        return Err(Failed::Locked);
    }
    let covers = steps.rect().filter(|rect| rect.visible()).ok_or(Failed::NoWindow)?;
    if steps.minimized() {
        return Err(Failed::Minimized);
    }
    if steps.kept_out() {
        return Err(Failed::KeptOut);
    }
    if model::over(covers.width.unsigned_abs(), covers.height.unsigned_abs()) {
        return Err(Failed::TooLarge);
    }
    let (width, height) = steps.size(covers);
    let bgra = steps.print(width, height)?;
    if model::blank(&bgra) {
        return Err(Failed::Blank);
    }
    if steps.locked() {
        return Err(Failed::Locked);
    }
    if steps.kept_out() {
        return Err(Failed::KeptOut);
    }
    Ok(Shot { bgra, width: width.unsigned_abs(), height: height.unsigned_abs(), covers })
}

/// A window of this desktop's, by its handle.
struct On(isize);

impl On {
    fn handle(&self) -> HWND {
        HWND(self.0 as *mut c_void)
    }
}

impl Drawing for On {
    fn locked(&self) -> bool {
        system::locked()
    }

    fn rect(&self) -> Option<Rect> {
        window_rect(self.0).map(|(x, y, width, height)| Rect { x, y, width, height })
    }

    fn minimized(&self) -> bool {
        // SAFETY: a window handle of any value; the call only reads.
        unsafe { IsIconic(self.handle()) }.as_bool()
    }

    fn kept_out(&self) -> bool {
        kept_out(self.0)
    }

    fn size(&self, rect: Rect) -> (i32, i32) {
        drawn_size(self.0, rect.width, rect.height)
    }

    fn print(&self, width: i32, height: i32) -> Result<Vec<u8>, Failed> {
        let surfaces = Surfaces::new(width, height).ok_or(Failed::Surface)?;
        // SAFETY: a window handle of any value and the memory context made above, alive through the call.
        let drew = unsafe { PrintWindow(self.handle(), surfaces.memory, RENDER_FULL_CONTENT) }.as_bool();
        // A failed call is a failure, which trying again may mend (a hung or closing window fails it), never "kept out": a window kept out of
        // captures draws nothing whether the call fails or not (measured on Windows 11), and only its affinity, read before and after, says so.
        if !drew {
            return Err(Failed::Surface);
        }
        surfaces.pixels(width, height).ok_or(Failed::Surface)
    }
}

/// A picture of the window from its own drawing alone, never the screen's pixels: what is pictured is that window and nothing else, in front or
/// behind others (`drawn_by` says when there is none). On the caller's thread, for as long as the window takes to draw: `bounded` limits it.
pub fn drawn(hwnd: isize) -> Result<Shot, Failed> {
    let _aware = PerMonitor::enter();
    drawn_by(&On(hwnd))
}

/// The one picture being taken, held by the thread taking it.
static TAKING: AtomicBool = AtomicBool::new(false);

/// `drawn` on a thread of its own, waited on for `limit` at most and ended early by `stop`, read every 25 ms. A window whose thread doesn't answer
/// holds `PrintWindow`, and so that thread, past the limit: the thread keeps the one picture at a time until the window answers, so a hung window
/// costs one thread and one bitmap however often it is asked for, and each picture asked for meanwhile is `Busy`.
pub fn bounded(hwnd: isize, limit: Duration, stop: &dyn Fn() -> Option<Stop>) -> Result<Shot, Failed> {
    limited(&TAKING, limit, stop, move || drawn(hwnd))
}

// `take` on a thread of its own while `slot` is free, as `bounded` says. The thread gives the slot back before it sends the picture, so a caller
// that has one finds the slot free; a picture that comes once its caller stopped waiting is dropped unread with the channel.
fn limited(
    slot: &'static AtomicBool,
    limit: Duration,
    stop: &dyn Fn() -> Option<Stop>,
    take: impl FnOnce() -> Result<Shot, Failed> + Send + 'static,
) -> Result<Shot, Failed> {
    if let Some(stop) = stop() {
        return Err(Failed::Stopped(stop));
    }
    if slot.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
        return Err(Failed::Busy);
    }
    let held = Held(slot);
    let (sent, taken) = mpsc::sync_channel(1);
    let started = thread::Builder::new().name(String::from("sylo-picture")).spawn(move || {
        let shot = take();
        drop(held);
        let _ = sent.send(shot);
    });
    // A thread that didn't start gave the slot back as its closure was dropped.
    if started.is_err() {
        return Err(Failed::Surface);
    }
    let until = Instant::now() + limit;
    loop {
        match taken.recv_timeout(POLL.min(until.saturating_duration_since(Instant::now()))) {
            Ok(shot) => return shot,
            Err(RecvTimeoutError::Disconnected) => return Err(Failed::Surface),
            Err(RecvTimeoutError::Timeout) => {}
        }
        if let Some(stop) = stop() {
            return Err(Failed::Stopped(stop));
        }
        if Instant::now() >= until {
            return Err(Failed::TimedOut);
        }
    }
}

// The one picture at a time, given back once the capture holding it returned, on every way out of it, a panic included.
struct Held(&'static AtomicBool);

impl Drop for Held {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// The window's pixels as 32-bit rows from the top, with how they were got: its own drawing (`drawn`), or where that came back black, the
/// screen's copy of its visible frame (`screen_copy`).
pub fn pixels(hwnd: isize) -> Result<(Vec<u8>, i32, i32, &'static str), Failed> {
    match drawn(hwnd) {
        Ok(shot) => {
            let (width, height) = (i32::try_from(shot.width).map_err(|_| Failed::Surface)?, i32::try_from(shot.height).map_err(|_| Failed::Surface)?);
            Ok((shot.bgra, width, height, "print-window"))
        }
        Err(Failed::Blank) => screen_copy(hwnd).map(|(pixels, width, height)| (pixels, width, height, "screen")),
        Err(failed) => Err(failed),
    }
}

// The screen's pixels of a window that drew nothing itself. The screen shows what is in front, so its pixels are the window's only while the
// window is in front and is the window at every point of a grid across it, checked before the copy and again after it (one that came in front
// meanwhile spoils it); and only of its visible frame, as the invisible borders around it show what is behind. Otherwise there is no picture.
// What the check can't see stays a hazard: a click-through window of another program over it, and a window kept out of captures, which is not on
// the screen at all, so what is behind it would be copied as its own. So `drawn` and `bounded` never come here.
fn screen_copy(hwnd: isize) -> Result<(Vec<u8>, i32, i32), Failed> {
    let _aware = PerMonitor::enter();
    let frame = system::visible_frame(hwnd).ok_or(Failed::NoWindow)?;
    if !shown_whole(hwnd, frame) {
        return Err(Failed::Covered);
    }
    let surfaces = Surfaces::new(frame.width, frame.height).ok_or(Failed::Surface)?;
    // SAFETY: the memory context and the screen's, both alive; the rectangle is on the virtual desktop, which `shown_whole` checked.
    let copied = unsafe { BitBlt(surfaces.memory, 0, 0, frame.width, frame.height, Some(surfaces.screen), frame.x, frame.y, SRCCOPY | CAPTUREBLT) };
    if system::visible_frame(hwnd) != Some(frame) || !shown_whole(hwnd, frame) {
        return Err(Failed::Covered);
    }
    if copied.is_ok()
        && let Some(pixels) = surfaces.pixels(frame.width, frame.height)
    {
        return Ok((pixels, frame.width, frame.height));
    }
    Err(Failed::Surface)
}

// Whether the screen shows all of the window's frame (`model::shown_whole`): it is the window in front, and the top-level window at each point.
fn shown_whole(hwnd: isize, frame: Rect) -> bool {
    let in_front = system::foreground().is_some_and(|(front, _)| front == hwnd);
    model::shown_whole(frame, in_front, system::desktop(), &|(x, y)| system::window_at(x, y).is_some_and(|(top, _)| top == hwnd))
}

/// A picture of the window, no larger than `max_edge` on its longer side, in `format`.
pub fn take(hwnd: isize, format: Format, max_edge: u32) -> Result<Picture, Failed> {
    let (bgra, width, height, method) = pixels(hwnd)?;
    let (width, height) = (u32::try_from(width).map_err(|_| Failed::Surface)?, u32::try_from(height).map_err(|_| Failed::Surface)?);
    let (to_width, to_height) = model::fit(width, height, max_edge);
    let bgr = model::scale_to_bgr(&bgra, (width, height), (to_width, to_height));
    let bytes = encode(&bgr, to_width, to_height, format).ok_or(Failed::Encode)?;
    Ok(Picture { bytes, width: to_width, height: to_height, method })
}

fn encode(bgr: &[u8], width: u32, height: u32, format: Format) -> Option<Vec<u8>> {
    // SAFETY: the thread joins the multithreaded apartment, or already is in one; a failure because it chose another is not one here.
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok().ok() };
    // SAFETY: the imaging factory's class id, in this process.
    let factory: IWICImagingFactory = unsafe { CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER) }.ok()?;
    // SAFETY: a null memory handle asks for a stream on memory the system grows, which is freed with the stream.
    let stream: IStream = unsafe { CreateStreamOnHGlobal(HGLOBAL(std::ptr::null_mut()), true) }.ok()?;
    let container: GUID = match format {
        Format::Jpeg => GUID_ContainerFormatJpeg,
        Format::Png => GUID_ContainerFormatPng,
    };
    // SAFETY: a container's class id and no vendor, which asks for the system's own encoder.
    let encoder = unsafe { factory.CreateEncoder(&container, std::ptr::null()) }.ok()?;
    // SAFETY: the stream made above, alive through the call.
    unsafe { encoder.Initialize(&stream, WICBitmapEncoderNoCache) }.ok()?;
    let mut frame = None;
    // SAFETY: room for the frame the call hands back; no options asked.
    unsafe { encoder.CreateNewFrame(&raw mut frame, std::ptr::null_mut()) }.ok()?;
    let frame = frame?;
    // SAFETY: a frame just made, with no options.
    unsafe { frame.Initialize(None) }.ok()?;
    // SAFETY: a frame just made and a size in pixels.
    unsafe { frame.SetSize(width, height) }.ok()?;
    let mut format_id = GUID_WICPixelFormat24bppBGR;
    // SAFETY: a frame and a pixel format id the call may change to the nearest one the encoder takes.
    unsafe { frame.SetPixelFormat(&raw mut format_id) }.ok()?;
    if format_id != GUID_WICPixelFormat24bppBGR {
        return None;
    }
    // SAFETY: `height` rows of `width` x 3 bytes in the buffer, which the stride says.
    unsafe { frame.WritePixels(height, width.checked_mul(3)?, bgr) }.ok()?;
    // SAFETY: the frame, then the encoder, committed once each.
    unsafe { frame.Commit() }.ok()?;
    // SAFETY: as above.
    unsafe { encoder.Commit() }.ok()?;
    read_stream(&stream)
}

// Everything written to a memory stream, from its start.
fn read_stream(stream: &IStream) -> Option<Vec<u8>> {
    let mut stat = STATSTG::default();
    // SAFETY: room for the stream's statistics, without a name (so nothing is allocated).
    unsafe { stream.Stat(&raw mut stat, STATFLAG_NONAME) }.ok()?;
    let size = usize::try_from(stat.cbSize).ok()?;
    // SAFETY: rewinds the stream, with no place of the previous position wanted.
    unsafe { stream.Seek(0, STREAM_SEEK_SET, None) }.ok()?;
    let mut bytes = vec![0_u8; size];
    let mut read = 0_u32;
    // SAFETY: a buffer of `size` bytes and room for the count read.
    unsafe { stream.Read(bytes.as_mut_ptr().cast::<c_void>(), u32::try_from(size).ok()?, Some(&raw mut read)) }.ok().ok()?;
    bytes.truncate(read as usize);
    (!bytes.is_empty()).then_some(bytes)
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::process::{Child, Command};
    use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

    use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows::Win32::Graphics::Gdi::{BLACKNESS, GetStockObject, HBRUSH, PatBlt, WHITE_BRUSH};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, HWND_TOPMOST, IsWindow, RegisterClassExW, SW_SHOWMINNOACTIVE, SW_SHOWNOACTIVATE, SWP_NOACTIVATE, SWP_NOSIZE,
        SetWindowDisplayAffinity, SetWindowPos, ShowWindow, WDA_EXCLUDEFROMCAPTURE, WDA_MONITOR, WINDOW_DISPLAY_AFFINITY, WNDCLASSEXW, WS_EX_NOACTIVATE,
        WS_OVERLAPPEDWINDOW,
    };
    use windows::core::w;

    use super::super::floating::{self, Floating, Made};
    use super::*;

    const PLACE: Rect = Rect { x: -800, y: 40, width: 4, height: 2 };

    // A drawing of `width` x `height` with nothing black in it.
    fn drawing(width: usize, height: usize) -> Vec<u8> {
        vec![200; width * height * 4]
    }

    // A window as a test describes it: each answer of its steps, the first and the second read of the lock and of its affinity apart, and the
    // steps asked of it in order.
    struct Fake {
        locked: [bool; 2],
        rect: Option<Rect>,
        minimized: bool,
        kept_out: [bool; 2],
        size: (i32, i32),
        print: Result<Vec<u8>, Failed>,
        asked: RefCell<Vec<&'static str>>,
    }

    impl Fake {
        fn plain() -> Self {
            Self {
                locked: [false; 2],
                rect: Some(PLACE),
                minimized: false,
                kept_out: [false; 2],
                size: (4, 2),
                print: Ok(drawing(4, 2)),
                asked: RefCell::default(),
            }
        }

        fn times(&self, step: &str) -> usize {
            self.asked.borrow().iter().filter(|asked| **asked == step).count()
        }

        // Notes the step and says how many times it was asked before.
        fn ask(&self, step: &'static str) -> usize {
            let before = self.times(step);
            self.asked.borrow_mut().push(step);
            before
        }
    }

    impl Drawing for Fake {
        fn locked(&self) -> bool {
            self.locked[self.ask("locked").min(1)]
        }

        fn rect(&self) -> Option<Rect> {
            self.ask("rect");
            self.rect
        }

        fn minimized(&self) -> bool {
            self.ask("minimized");
            self.minimized
        }

        fn kept_out(&self) -> bool {
            self.kept_out[self.ask("kept_out").min(1)]
        }

        fn size(&self, rect: Rect) -> (i32, i32) {
            self.ask("size");
            assert_eq!(Some(rect), self.rect, "the size it draws at, for its own rectangle");
            self.size
        }

        fn print(&self, width: i32, height: i32) -> Result<Vec<u8>, Failed> {
            self.ask("print");
            assert_eq!((width, height), self.size, "drawn at the size it draws itself at");
            self.print.clone()
        }
    }

    #[test]
    fn a_picture_is_taken_past_every_check_and_the_lock_and_affinity_read_again_after() {
        let plain = Fake::plain();
        let shot = drawn_by(&plain).expect("a picture");
        assert_eq!((shot.width, shot.height, shot.covers), (4, 2, PLACE));
        assert_eq!(shot.bgra, drawing(4, 2));
        assert_eq!(*plain.asked.borrow(), ["locked", "rect", "minimized", "kept_out", "size", "print", "locked", "kept_out"]);
    }

    #[test]
    fn each_check_refuses_before_any_pixel_is_asked_for() {
        let cases = [
            (Fake { locked: [true, false], ..Fake::plain() }, Failed::Locked, "locked"),
            (Fake { rect: None, ..Fake::plain() }, Failed::NoWindow, "rect"),
            (Fake { rect: Some(Rect { height: 0, ..PLACE }), ..Fake::plain() }, Failed::NoWindow, "rect"),
            (Fake { minimized: true, ..Fake::plain() }, Failed::Minimized, "minimized"),
            (Fake { kept_out: [true, false], ..Fake::plain() }, Failed::KeptOut, "kept_out"),
            (Fake { rect: Some(Rect { width: 6_000, height: 6_001, ..PLACE }), ..Fake::plain() }, Failed::TooLarge, "kept_out"),
            (Fake { rect: Some(Rect { width: 16_385, height: 1, ..PLACE }), ..Fake::plain() }, Failed::TooLarge, "kept_out"),
        ];
        for (fake, failed, last) in cases {
            assert_eq!(drawn_by(&fake), Err(failed));
            assert_eq!(fake.asked.borrow().last(), Some(&last), "{failed:?}: nothing asked after it");
            assert_eq!(fake.times("print"), 0, "{failed:?}: no pixel asked for");
        }
    }

    // A drawing that came all black is `Blank`; a drawing the system failed is `Surface`, a failure, never taken for a window kept out.
    #[test]
    fn a_window_that_drew_all_black_gives_no_picture_and_a_failed_drawing_is_a_failure() {
        for (print, failed) in [(Ok(vec![0; 4 * 2 * 4]), Failed::Blank), (Err(Failed::Surface), Failed::Surface)] {
            let fake = Fake { print, ..Fake::plain() };
            assert_eq!(drawn_by(&fake), Err(failed));
            assert_eq!(fake.asked.borrow().last(), Some(&"print"), "{failed:?}");
        }
    }

    #[test]
    fn a_lock_or_a_keep_out_that_came_while_it_drew_drops_the_pixels() {
        let locked = Fake { locked: [false, true], ..Fake::plain() };
        assert_eq!(drawn_by(&locked), Err(Failed::Locked));
        assert_eq!((locked.times("print"), locked.times("locked")), (1, 2), "read again once the pixels came");
        let kept_out = Fake { kept_out: [false, true], ..Fake::plain() };
        assert_eq!(drawn_by(&kept_out), Err(Failed::KeptOut));
        assert_eq!((kept_out.times("print"), kept_out.times("kept_out")), (1, 2));
    }

    #[test]
    fn a_window_unaware_of_the_scale_is_pictured_at_the_size_it_draws_over_its_whole_rectangle() {
        // 780 x 540 on a display at 150%, drawn at 96 dpi.
        let place = Rect { x: -800, y: 40, width: 780, height: 540 };
        let fake = Fake { rect: Some(place), size: (520, 360), print: Ok(drawing(520, 360)), ..Fake::plain() };
        let shot = drawn_by(&fake).expect("a picture");
        assert_eq!((shot.width, shot.height, shot.covers), (520, 360, place));
        assert_eq!(shot.bgra.len(), 520 * 360 * 4);
        assert_eq!(format!("{shot:?}"), "Shot { width: 520, height: 360, covers: Rect { x: -800, y: 40, width: 780, height: 540 }, bytes: 748800, .. }");
    }

    // Nothing of a picture touches a disk, and the screen's pixels are copied in one place alone, which neither `drawn` nor `bounded` reaches.
    #[test]
    fn a_picture_is_the_windows_own_drawing_and_never_a_file() {
        let code = include_str!("capture.rs").split("#[cfg(test)]").next().expect("the module's code");
        for named in ["std::fs", "fs::", "File", "Path", "path::"] {
            assert!(!code.contains(named), "{named}");
        }
        let item = |start: &str| code.split(start).nth(1).and_then(|rest| rest.split("\n}\n").next()).unwrap_or_else(|| panic!("{start}"));
        assert_eq!(code.matches("BitBlt(").count(), 1, "the screen is copied in one place");
        assert!(item("fn screen_copy(").contains("BitBlt("));
        assert_eq!(code.matches("screen_copy(").count(), 2, "its own line and one call");
        assert!(item("pub fn pixels(").contains("screen_copy("), "the call, for `take`");
        for reached in ["pub fn drawn(", "fn drawn_by(", "impl Drawing for On {", "pub fn bounded(", "fn limited("] {
            let body = item(reached);
            for never in ["screen_copy", "BitBlt", "pixels(hwnd", "take(hwnd"] {
                assert!(!body.contains(never), "{reached} reaches {never}");
            }
        }
        assert!(item("pub fn bounded(").contains("limited(&TAKING, limit, stop, move || drawn(hwnd))"));
        assert!(!item("impl Drawing for On {").contains("Failed::Blank"), "a drawing the system failed is a failure: only one that came black is blank");
    }

    /// Held while a test takes pictures through the process's one at a time (`TAKING`).
    static ONE_PICTURE: Mutex<()> = Mutex::new(());

    fn one_picture() -> MutexGuard<'static, ()> {
        ONE_PICTURE.lock().unwrap_or_else(PoisonError::into_inner)
    }

    // Whether the slot is free within a second.
    fn let_go(slot: &AtomicBool) -> bool {
        (0..100).any(|_| {
            let free = !slot.load(Ordering::Acquire);
            if !free {
                thread::sleep(Duration::from_millis(10));
            }
            free
        })
    }

    #[test]
    fn a_capture_past_its_limit_times_out_and_one_that_ends_lets_go_on_every_way_out() {
        static SLOT: AtomicBool = AtomicBool::new(false);
        let shot = Shot { bgra: drawing(1, 1), width: 1, height: 1, covers: PLACE };
        let given = shot.clone();
        assert_eq!(limited(&SLOT, PICTURE_TIME, &|| None, move || Ok(given)), Ok(shot));
        assert!(!SLOT.load(Ordering::Acquire), "given back before the picture came");
        let (release, released) = mpsc::channel::<()>();
        let asked = Instant::now();
        let late = limited(&SLOT, Duration::from_millis(100), &|| None, move || {
            let _ = released.recv();
            Err(Failed::Surface)
        });
        assert_eq!(late, Err(Failed::TimedOut));
        assert!((Duration::from_millis(100)..Duration::from_secs(1)).contains(&asked.elapsed()), "{:?}", asked.elapsed());
        assert!(SLOT.load(Ordering::Acquire), "held while the capture runs");
        drop(release);
        assert!(let_go(&SLOT), "given back once the capture returned");
        assert_eq!(limited(&SLOT, PICTURE_TIME, &|| None, || panic!("a capture that panics")), Err(Failed::Surface));
        assert!(let_go(&SLOT), "given back by a capture that panicked");
    }

    #[test]
    fn one_picture_at_a_time_and_the_next_once_the_first_returns() {
        let _one = one_picture();
        let (release, released) = mpsc::channel::<()>();
        let held = limited(&TAKING, Duration::from_millis(50), &|| None, move || {
            let _ = released.recv();
            Err(Failed::Surface)
        });
        assert_eq!(held, Err(Failed::TimedOut));
        assert!(TAKING.load(Ordering::Acquire), "the capture that ran out of time still holds the one picture");
        assert_eq!(bounded(0, PICTURE_TIME, &|| None), Err(Failed::Busy));
        drop(release);
        assert!(let_go(&TAKING), "given back once the capture returned");
        // Past the slot the lock is read first, so a locked runner answers Locked where a desk answers NoWindow: either way, not Busy.
        let next = bounded(0, PICTURE_TIME, &|| None);
        assert!(matches!(next, Err(Failed::NoWindow | Failed::Locked)), "the next one is taken: {next:?}");
    }

    #[test]
    fn a_stop_answers_at_once_and_the_capture_lets_go_once_it_returns() {
        let _one = one_picture();
        assert_eq!(bounded(0, PICTURE_TIME, &|| Some(Stop::Cancelled)), Err(Failed::Stopped(Stop::Cancelled)));
        assert!(!TAKING.load(Ordering::Acquire), "none was started");
        let began = Arc::new(AtomicBool::new(false));
        let beginning = Arc::clone(&began);
        let (release, released) = mpsc::channel::<()>();
        let asked = Instant::now();
        let stopped = limited(&TAKING, PICTURE_TIME, &|| began.load(Ordering::Acquire).then_some(Stop::Paused), move || {
            beginning.store(true, Ordering::Release);
            let _ = released.recv();
            Err(Failed::Surface)
        });
        assert_eq!(stopped, Err(Failed::Stopped(Stop::Paused)));
        assert!(asked.elapsed() < Duration::from_secs(1), "at once, not at the limit: {:?}", asked.elapsed());
        assert!(TAKING.load(Ordering::Acquire), "the capture still runs");
        drop(release);
        assert!(let_go(&TAKING), "given back once the capture returned");
    }

    // These tests need a desktop that is open to the user: a locked session (a runner with nobody signed in at the console) shows no window to
    // a program and refuses every picture, so there they say so and pass. At a desk they run in full.
    fn desktop_open() -> bool {
        let open = !system::locked();
        if !open {
            eprintln!("skipped: this desktop is locked");
        }
        open
    }

    /// A program the test started, ended by its own handle however the test ends.
    struct Started(Child);

    impl Drop for Started {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    // A Character Map of the test's own, and its window once it shows one.
    fn character_map() -> (Started, system::TopWindow) {
        let root = std::env::var("SystemRoot").expect("SystemRoot");
        let started = Started(Command::new(std::path::Path::new(&root).join("System32").join("charmap.exe")).spawn().expect("Character Map"));
        let pid = started.0.id();
        let window = (0..50)
            .find_map(|_| {
                thread::sleep(Duration::from_millis(100));
                system::top_windows().into_iter().find(|window| window.pid == pid)
            })
            .expect("its window");
        (started, window)
    }

    #[test]
    fn a_window_gives_its_own_drawing_over_its_whole_rectangle() {
        if !desktop_open() {
            return;
        }
        let _one = one_picture();
        let (_started, window) = character_map();
        assert!(!system::locked(), "run at an unlocked desktop");
        let shot = bounded(window.hwnd, PICTURE_TIME, &|| None).expect("a picture");
        let (x, y, width, height) = window_rect(window.hwnd).expect("its rectangle");
        assert_eq!(shot.covers, Rect { x, y, width, height }, "what GetWindowRect says");
        assert_eq!((shot.width.cast_signed(), shot.height.cast_signed()), drawn_size(window.hwnd, width, height));
        assert_eq!(shot.bgra.len(), shot.width as usize * shot.height as usize * 4);
        assert!(!model::blank(&shot.bgra), "its own drawing");
        assert!(!kept_out(window.hwnd), "another program's ordinary window reads as not kept out");
    }

    #[test]
    fn a_minimized_window_gives_no_picture() {
        if !desktop_open() {
            return;
        }
        let _one = one_picture();
        let (_started, window) = character_map();
        let hwnd = HWND(window.hwnd as *mut c_void);
        // SAFETY: the test's own Character Map's window, minimized without taking the front.
        unsafe { ShowWindow(hwnd, SW_SHOWMINNOACTIVE).as_bool() };
        let minimized = (0..40).any(|_| {
            thread::sleep(Duration::from_millis(50));
            // SAFETY: as above; the call only reads.
            unsafe { IsIconic(hwnd) }.as_bool()
        });
        assert!(minimized, "minimized");
        assert_eq!(bounded(window.hwnd, PICTURE_TIME, &|| None), Err(Failed::Minimized));
    }

    // A white window of the test's own on a thread of its own that serves its messages, as the host's own windows are made (`floating`), closed as
    // this drops.
    struct Own(Floating);

    impl Drop for Own {
        fn drop(&mut self) {
            self.0.close();
        }
    }

    unsafe extern "system" fn plain_window(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        // SAFETY: what the system just called this window with, passed on unchanged.
        floating::answers(message).unwrap_or_else(|| unsafe { DefWindowProcW(window, message, wparam, lparam) })
    }

    fn own_window() -> (Own, isize) {
        static REGISTERED: OnceLock<bool> = OnceLock::new();
        let (floating, made) = floating::open("sylo-capture-test", || {
            // SAFETY: no name asks for this program's own module, which stays loaded.
            let module = unsafe { GetModuleHandleW(None) }.ok()?;
            let registered = *REGISTERED.get_or_init(|| {
                let class = WNDCLASSEXW {
                    cbSize: size_of::<WNDCLASSEXW>() as u32,
                    lpfnWndProc: Some(plain_window),
                    hInstance: module.into(),
                    // SAFETY: a stock object, which is never deleted.
                    hbrBackground: HBRUSH(unsafe { GetStockObject(WHITE_BRUSH) }.0),
                    lpszClassName: w!("SyloCaptureTest"),
                    ..Default::default()
                };
                // SAFETY: a class of the size it says, whose name is a constant and whose procedure lives as long as the program.
                unsafe { RegisterClassExW(&raw const class) != 0 }
            });
            if !registered {
                return None;
            }
            // SAFETY: the class registered above, a top-level window with a frame, made hidden and shown below without taking the front.
            let window = unsafe {
                CreateWindowExW(
                    WS_EX_NOACTIVATE,
                    w!("SyloCaptureTest"),
                    w!("Sylo capture test"),
                    WS_OVERLAPPEDWINDOW,
                    120,
                    120,
                    360,
                    240,
                    None,
                    None,
                    Some(module.into()),
                    None,
                )
            }
            .ok()?;
            // SAFETY: the window just made on this thread.
            unsafe { ShowWindow(window, SW_SHOWNOACTIVATE).as_bool() };
            Some(Made { window, ending: Box::new(|| {}) })
        })
        .expect("a thread for it");
        let own = Own(floating);
        assert_eq!(made.recv_timeout(Duration::from_secs(5)), Ok(true), "the window");
        let hwnd = own.0.window().expect("its handle");
        (own, hwnd)
    }

    fn keep_out(hwnd: isize, affinity: WINDOW_DISPLAY_AFFINITY) {
        // SAFETY: the test's own window, alive while its `Own` is, and a constant affinity.
        unsafe { SetWindowDisplayAffinity(HWND(hwnd as *mut c_void), affinity) }.expect("the affinity set");
    }

    // The window's own steps but for its affinity, read as not kept out: what its drawing gives once past that check.
    struct PastTheCheck(On);

    impl Drawing for PastTheCheck {
        fn locked(&self) -> bool {
            self.0.locked()
        }

        fn rect(&self) -> Option<Rect> {
            self.0.rect()
        }

        fn minimized(&self) -> bool {
            self.0.minimized()
        }

        fn kept_out(&self) -> bool {
            false
        }

        fn size(&self, rect: Rect) -> (i32, i32) {
            self.0.size(rect)
        }

        fn print(&self, width: i32, height: i32) -> Result<Vec<u8>, Failed> {
            self.0.print(width, height)
        }
    }

    // The window's drawing into a bitmap of its size filled black first: whether the call said it drew, and whether the bitmap is still black,
    // read whatever the call said.
    fn drawn_over_black(hwnd: isize) -> (bool, bool) {
        let on = On(hwnd);
        let (width, height) = on.size(on.rect().expect("its rectangle"));
        let surfaces = Surfaces::new(width, height).expect("a bitmap");
        // SAFETY: the memory context made above, alive through both calls; the test's own window, alive while its `Own` is.
        let drew = unsafe {
            PatBlt(surfaces.memory, 0, 0, width, height, BLACKNESS).as_bool();
            PrintWindow(on.handle(), surfaces.memory, RENDER_FULL_CONTENT).as_bool()
        };
        (drew, surfaces.pixels(width, height).is_some_and(|pixels| model::blank(&pixels)))
    }

    // A window kept out of captures gives no picture, and past that check its own drawing gives none either: nothing is drawn, whether the call
    // says it drew or failed. Two guards, each holding alone; what the drawing answers follows what the call said, never the affinity.
    #[test]
    fn a_window_kept_out_of_captures_gives_no_picture() {
        if !desktop_open() {
            return;
        }
        let _one = one_picture();
        let (_own, hwnd) = own_window();
        assert!(!kept_out(hwnd));
        let shot = bounded(hwnd, PICTURE_TIME, &|| None).expect("a picture of the window as it is");
        assert!(!model::blank(&shot.bgra));
        {
            let _aware = PerMonitor::enter();
            assert_eq!(drawn_over_black(hwnd), (true, false), "the white window drawn over the black");
        }
        for affinity in [WDA_EXCLUDEFROMCAPTURE, WDA_MONITOR] {
            keep_out(hwnd, affinity);
            assert!(kept_out(hwnd), "{affinity:?}");
            assert_eq!(bounded(hwnd, PICTURE_TIME, &|| None), Err(Failed::KeptOut), "{affinity:?}");
            let _aware = PerMonitor::enter();
            let (drew, black) = drawn_over_black(hwnd);
            assert!(black, "{affinity:?}: nothing drawn");
            let answered = if drew { Failed::Blank } else { Failed::Surface };
            assert_eq!(drawn_by(&PastTheCheck(On(hwnd))), Err(answered), "{affinity:?}: past the check, no picture (the call said it drew: {drew})");
        }
        keep_out(hwnd, WDA_NONE);
        assert!(!kept_out(hwnd));
        assert!(kept_out(0), "a read that fails counts as kept out");
    }

    // A drawing the system fails, as it fails a window that has gone, is a failure that trying again may mend: `Surface`, never `Blank`, which a
    // look takes for a window that drew nothing and says so.
    #[test]
    fn a_drawing_the_system_fails_is_a_failure() {
        let (own, hwnd) = own_window();
        own.0.close();
        let destroyed = (0..50).any(|_| {
            // SAFETY: a window handle of any value; the call only reads.
            let gone = !unsafe { IsWindow(Some(HWND(hwnd as *mut c_void))) }.as_bool();
            if !gone {
                thread::sleep(Duration::from_millis(100));
            }
            gone
        });
        assert!(destroyed, "the window closed");
        assert_eq!(On(hwnd).print(360, 240), Err(Failed::Surface), "a window that has gone");
        assert_eq!(On(0).print(360, 240), Err(Failed::Surface), "no window at all");
    }

    #[test]
    #[ignore = "by hand: opens two Character Map windows on this desktop and puts one over the other"]
    fn a_covered_window_is_not_copied_from_the_screen() {
        let (_first, under) = character_map();
        let (_second, over) = character_map();
        let frame = system::visible_frame(under.hwnd).expect("a frame");
        assert!(!shown_whole(under.hwnd, frame), "not in front");
        assert!(system::activate(under.hwnd));
        assert!(shown_whole(under.hwnd, frame), "in front, with nothing over it");
        let (x, y) = frame.middle();
        // SAFETY: the test's own window, moved over the middle of the other's and kept on top, without taking the front.
        unsafe { SetWindowPos(HWND(over.hwnd as *mut c_void), Some(HWND_TOPMOST), x, y, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE) }.expect("moved");
        assert!(system::foreground().is_some_and(|(front, _)| front == under.hwnd), "still in front");
        assert!(!shown_whole(under.hwnd, frame), "in front, but partly covered");
    }
}
