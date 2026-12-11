//! The hands' X11 side, through `x11-dl` (libX11 and libXtst are opened at run time, so the binary starts on a machine without them):
//! the top-level windows, XTEST pointer, button, scroll and key events (typing any character, through a spare keycode when the layout has
//! none), XGetImage pictures, and how long the person has left the computer alone.
//!
//! No prompt exists for any of it on X11: the X server lets every client on the display do all of this, which is why the adapter, not the
//! system, is what keeps it to the app the person's Sylo asked about (`hands::linux`).
//!
//! The public types are the standard library's alone. One `X11` is one connection of its own to the display (never the window toolkit's), and
//! is used from one thread at a time (the adapter holds it in a mutex). Xlib's default error handler ends the process, so every call that can
//! fail on a window that has since closed runs under a handler of ours that records the error and passes every other connection's errors to
//! the handler that was there (`Trap`).
// An X id is a `c_ulong`: `u64` on 64-bit Linux, where a cast to `u64` is no change, and `u32` on 32-bit Linux, where it is.
#![allow(unsafe_code, clippy::unnecessary_cast, clippy::useless_conversion)]

use std::collections::HashSet;
use std::ffi::{CString, c_int, c_long, c_uchar, c_uint, c_ulong};
use std::fmt;
use std::ptr;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread;
use std::time::Duration;

use x11_dl::xlib::{self, Xlib};
use x11_dl::xss::Xss;
use x11_dl::xtest::Xf86vmode as XTest;

use super::idle::{Sample, Tracker};
use super::keymap::{self, Level, Mods, Table};
use super::tree::Rect;

/// Why an X11 call gave nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    /// libX11 or libXtst isn't on this computer, or there is no X display to open.
    Unavailable(&'static str),
    /// The X server refused or the window had gone: the call did nothing more.
    Failed(&'static str),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unavailable(why) | Self::Failed(why) => f.write_str(why),
        }
    }
}

impl std::error::Error for Error {}

/// A top-level window.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WindowInfo {
    pub id: u64,
    pub title: String,
    pub pid: Option<u32>,
    /// WM_CLASS: the instance name and the class name.
    pub instance: String,
    pub class: String,
    /// The window's client area, in screen coordinates.
    pub frame: Rect,
    pub hidden: bool,
    pub focused: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Button {
    Left,
    Middle,
    Right,
}

impl Button {
    const fn number(self) -> c_uint {
        match self {
            Self::Left => 1,
            Self::Middle => 2,
            Self::Right => 3,
        }
    }
}

/// A picture of part of the screen: `width * height * 4` bytes of RGBA, row by row from the top left (the alpha is always 255).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Image {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// Between the press and the release of one event, as a person's own has.
const BETWEEN: Duration = Duration::from_millis(12);
/// For a client to take in a remapped keycode before the key goes, and before the keycode is given back.
const REMAP_SETTLE: Duration = Duration::from_millis(30);

// What the error handler needs, which a C callback can only reach through statics.
static TRAPPING: Mutex<()> = Mutex::new(());
static CAUGHT: AtomicBool = AtomicBool::new(false);
static OURS: AtomicUsize = AtomicUsize::new(0);
static PREVIOUS: AtomicUsize = AtomicUsize::new(0);

type Handler = unsafe extern "C" fn(*mut xlib::Display, *mut xlib::XErrorEvent) -> c_int;

unsafe extern "C" fn on_error(display: *mut xlib::Display, event: *mut xlib::XErrorEvent) -> c_int {
    if display as usize == OURS.load(Ordering::SeqCst) {
        CAUGHT.store(true, Ordering::SeqCst);
        return 0;
    }
    let previous = PREVIOUS.load(Ordering::SeqCst);
    if previous == 0 {
        return 0;
    }
    // SAFETY: `previous` is the address of the handler Xlib gave back when ours was installed, with the signature `Handler` names.
    let previous: Handler = unsafe { std::mem::transmute::<usize, Handler>(previous) };
    // SAFETY: the same arguments Xlib gave this call, passed on to the handler that owned them before.
    unsafe { previous(display, event) }
}

/// The atoms the hands ask for, interned once.
struct Atoms {
    client_list: c_ulong,
    client_stacking: c_ulong,
    active: c_ulong,
    wm_name: c_ulong,
    wm_pid: c_ulong,
    wm_class: c_ulong,
    wm_state: c_ulong,
    net_wm_state: c_ulong,
    hidden: c_ulong,
    utf8: c_ulong,
    supporting_wm: c_ulong,
}

pub struct X11 {
    xlib: Xlib,
    xtest: XTest,
    xss: Option<Xss>,
    display: *mut xlib::Display,
    root: c_ulong,
    atoms: Atoms,
    /// Whether the screen saver extension answered, so idle time comes from the server and not from a poll.
    xss_ok: bool,
    tracker: Tracker,
    /// The keycode this connection remapped for a character the layout lacks, until it is given back.
    remapped: Option<u8>,
}

// SAFETY: the display pointer is used from one thread at a time (the adapter holds the connection in a mutex); Xlib's functions are not thread
// safe, but nothing here calls them from two threads at once.
unsafe impl Send for X11 {}

impl Drop for X11 {
    fn drop(&mut self) {
        self.give_back_keycode();
        // SAFETY: the display is the one XOpenDisplay gave and nothing else holds it.
        unsafe { (self.xlib.XCloseDisplay)(self.display) };
    }
}

impl X11 {
    /// Opens a connection to the display `name` (or `DISPLAY`'s), and checks the XTEST extension answers.
    pub fn open(name: Option<&str>) -> Result<Self, Error> {
        let xlib = Xlib::open().map_err(|_| Error::Unavailable("libX11 isn't installed"))?;
        let xtest = XTest::open().map_err(|_| Error::Unavailable("libXtst isn't installed"))?;
        let name = name.map(CString::new).transpose().map_err(|_| Error::Unavailable("the display's name is not one"))?;
        // SAFETY: XOpenDisplay takes a NUL-terminated name, or null for the environment's, and gives a display or null.
        let display = unsafe { (xlib.XOpenDisplay)(name.as_ref().map_or(ptr::null(), |name| name.as_ptr())) };
        if display.is_null() {
            return Err(Error::Unavailable("the X display can't be opened"));
        }
        // SAFETY: the display was just opened and is alive.
        let root = unsafe { (xlib.XDefaultRootWindow)(display) };
        let atom = |name: &CString| {
            // SAFETY: a live display, a NUL-terminated name, and only_if_exists false: the call interns the name and gives its atom.
            unsafe { (xlib.XInternAtom)(display, name.as_ptr(), 0) }
        };
        let intern = |text: &str| CString::new(text).map(|name| atom(&name)).unwrap_or(0);
        let atoms = Atoms {
            client_list: intern("_NET_CLIENT_LIST"),
            client_stacking: intern("_NET_CLIENT_LIST_STACKING"),
            active: intern("_NET_ACTIVE_WINDOW"),
            wm_name: intern("_NET_WM_NAME"),
            wm_pid: intern("_NET_WM_PID"),
            wm_class: intern("WM_CLASS"),
            wm_state: intern("WM_STATE"),
            net_wm_state: intern("_NET_WM_STATE"),
            hidden: intern("_NET_WM_STATE_HIDDEN"),
            utf8: intern("UTF8_STRING"),
            supporting_wm: intern("_NET_SUPPORTING_WM_CHECK"),
        };
        let xss = Xss::open().ok();
        let mut connection = Self { xlib, xtest, xss, display, root, atoms, xss_ok: false, tracker: Tracker::default(), remapped: None };
        connection.xss_ok = connection.xss_answers();
        Ok(connection)
    }

    fn xss_answers(&self) -> bool {
        let Some(xss) = &self.xss else { return false };
        let (mut event, mut error) = (0, 0);
        // SAFETY: a live display and two integers to write to.
        unsafe { (xss.XScreenSaverQueryExtension)(self.display, &raw mut event, &raw mut error) != 0 }
    }

    /// Runs `work` under the handler that records an X error instead of ending the process, and says whether the server reported one.
    fn guarded<T>(&self, work: impl FnOnce() -> T) -> Result<T, Error> {
        let _one_at_a_time = TRAPPING.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        CAUGHT.store(false, Ordering::SeqCst);
        OURS.store(self.display as usize, Ordering::SeqCst);
        // SAFETY: `on_error` has the signature of an Xlib error handler; the handler Xlib returns is kept to give back.
        let previous = unsafe { (self.xlib.XSetErrorHandler)(Some(on_error)) };
        PREVIOUS.store(previous.map_or(0, |handler| handler as usize), Ordering::SeqCst);
        let result = work();
        // SAFETY: a live display; XSync waits until every request has been answered, so an error has reached the handler by then.
        unsafe { (self.xlib.XSync)(self.display, 0) };
        // SAFETY: gives back the handler the call above returned, or Xlib's default when there was none.
        unsafe { (self.xlib.XSetErrorHandler)(previous) };
        OURS.store(0, Ordering::SeqCst);
        if CAUGHT.swap(false, Ordering::SeqCst) { Err(Error::Failed("the X server refused the request")) } else { Ok(result) }
    }

    // A property's raw bytes (for format 32, each item is a `c_long`), the format and the item count.
    fn property(&self, window: c_ulong, name: c_ulong, kind: c_ulong, items: c_long) -> Option<(Vec<u8>, c_int, usize)> {
        if name == 0 {
            return None;
        }
        let (mut actual, mut format, mut count, mut after) = (0 as c_ulong, 0 as c_int, 0 as c_ulong, 0 as c_ulong);
        let mut data: *mut c_uchar = ptr::null_mut();
        let status = self
            .guarded(|| {
                // SAFETY: a live display, a window id (a stale one is an X error, which `guarded` catches), and out parameters that outlive the call.
                unsafe {
                    (self.xlib.XGetWindowProperty)(
                        self.display,
                        window,
                        name,
                        0,
                        items,
                        0,
                        kind,
                        &raw mut actual,
                        &raw mut format,
                        &raw mut count,
                        &raw mut after,
                        &raw mut data,
                    )
                }
            })
            .ok()?;
        if status != 0 || data.is_null() {
            return None;
        }
        let bytes = match format {
            8 => usize::try_from(count).ok(),
            16 => usize::try_from(count).ok().map(|count| count * 2),
            32 => usize::try_from(count).ok().map(|count| count * std::mem::size_of::<c_long>()),
            _ => None,
        };
        let copied = bytes.filter(|_| actual != 0 || count > 0).map(|bytes| {
            // SAFETY: Xlib allocated `count` items of `format` bits at `data`, which is `bytes` long, and it is read before it is freed.
            unsafe { std::slice::from_raw_parts(data, bytes).to_vec() }
        });
        // SAFETY: `data` came from XGetWindowProperty and is freed once.
        unsafe { (self.xlib.XFree)(data.cast()) };
        copied.map(|bytes| (bytes, format, usize::try_from(count).unwrap_or(0)))
    }

    fn windows_of(&self, name: c_ulong) -> Option<Vec<u64>> {
        let (bytes, format, _) = self.property(self.root, name, xlib::XA_WINDOW, 4096)?;
        (format == 32).then(|| longs(&bytes).into_iter().map(|id| id as u64).collect())
    }

    fn cardinal(&self, window: c_ulong, name: c_ulong) -> Option<u64> {
        let (bytes, format, count) = self.property(window, name, xlib::XA_CARDINAL, 1)?;
        (format == 32 && count >= 1).then(|| longs(&bytes).first().map(|value| *value as u64)).flatten()
    }

    fn text(&self, window: c_ulong, name: c_ulong, kind: c_ulong) -> Option<String> {
        let (bytes, format, _) = self.property(window, name, kind, 1024)?;
        (format == 8).then(|| String::from_utf8_lossy(&bytes).trim_end_matches('\0').to_string())
    }

    fn attributes(&self, window: c_ulong) -> Option<xlib::XWindowAttributes> {
        // SAFETY: XWindowAttributes is plain data, for which all zeros is a valid value that XGetWindowAttributes then fills.
        let mut attributes: xlib::XWindowAttributes = unsafe { std::mem::zeroed() };
        let ok = self
            .guarded(|| {
                // SAFETY: a live display, a window id (stale ones are caught by `guarded`), and a structure to fill.
                unsafe { (self.xlib.XGetWindowAttributes)(self.display, window, &raw mut attributes) }
            })
            .ok()?;
        (ok != 0).then_some(attributes)
    }

    fn origin(&self, window: c_ulong) -> Option<(i32, i32)> {
        let (mut x, mut y, mut child) = (0 as c_int, 0 as c_int, 0 as c_ulong);
        let ok = self
            .guarded(|| {
                // SAFETY: a live display, two window ids, and out parameters that outlive the call.
                unsafe { (self.xlib.XTranslateCoordinates)(self.display, window, self.root, 0, 0, &raw mut x, &raw mut y, &raw mut child) }
            })
            .ok()?;
        (ok != 0).then_some((x, y))
    }

    /// The window the window manager says is active, or else the one the X server gives the keyboard to (the window under the pointer when
    /// the focus follows it).
    pub fn active_window(&self) -> Option<u64> {
        if let Some(active) = self.windows_of(self.atoms.active).and_then(|windows| windows.first().copied()).filter(|active| *active != 0) {
            return Some(active);
        }
        let (mut focus, mut revert) = (0 as c_ulong, 0 as c_int);
        // SAFETY: a live display and two out parameters that outlive the call.
        unsafe { (self.xlib.XGetInputFocus)(self.display, &raw mut focus, &raw mut revert) };
        // PointerRoot (1) and None (0) name no window.
        (focus > 1).then_some(focus as u64)
    }

    fn info(&self, window: u64, active: Option<u64>) -> Option<WindowInfo> {
        let id = c_ulong::try_from(window).ok()?;
        let attributes = self.attributes(id)?;
        let (x, y) = self.origin(id)?;
        let title = self.text(id, self.atoms.wm_name, self.atoms.utf8).or_else(|| self.text(id, xlib::XA_WM_NAME, xlib::XA_STRING)).unwrap_or_default();
        let class = self.text(id, self.atoms.wm_class, xlib::XA_STRING).unwrap_or_default();
        let mut parts = class.split('\0');
        let (instance, class) = (parts.next().unwrap_or_default().to_string(), parts.next().unwrap_or_default().to_string());
        let hidden = self.property(id, self.atoms.net_wm_state, xlib::XA_ATOM, 32).is_some_and(|(bytes, _, _)| longs(&bytes).contains(&self.atoms.hidden))
            || attributes.map_state != xlib::IsViewable;
        Some(WindowInfo {
            id: window,
            title,
            pid: self.cardinal(id, self.atoms.wm_pid).and_then(|pid| u32::try_from(pid).ok()),
            instance,
            class,
            frame: Rect { x, y, width: attributes.width, height: attributes.height },
            hidden,
            focused: active == Some(window),
        })
    }

    // The windows of an X server that has no window manager list: the root's children, and theirs when a frame holds the client.
    fn scanned(&self) -> Vec<u64> {
        let children = |window: c_ulong| -> Vec<c_ulong> {
            let (mut root, mut parent, mut count) = (0 as c_ulong, 0 as c_ulong, 0 as c_uint);
            let mut list: *mut c_ulong = ptr::null_mut();
            let ok = self
                .guarded(|| {
                    // SAFETY: a live display, a window id, and out parameters that outlive the call.
                    unsafe { (self.xlib.XQueryTree)(self.display, window, &raw mut root, &raw mut parent, &raw mut list, &raw mut count) }
                })
                .unwrap_or(0);
            if ok == 0 || list.is_null() {
                return Vec::new();
            }
            // SAFETY: XQueryTree gave `count` window ids at `list`, read before it is freed.
            let found = unsafe { std::slice::from_raw_parts(list, usize::try_from(count).unwrap_or(0)).to_vec() };
            // SAFETY: `list` came from XQueryTree and is freed once.
            unsafe { (self.xlib.XFree)(list.cast()) };
            found
        };
        let is_client = |window: c_ulong| {
            self.property(window, self.atoms.wm_class, xlib::XA_STRING, 4).is_some()
                || self.property(window, self.atoms.wm_state, self.atoms.wm_state, 2).is_some()
        };
        let mut found = Vec::new();
        for top in children(self.root) {
            if is_client(top) {
                found.push(top as u64);
            } else {
                found.extend(children(top).into_iter().filter(|child| is_client(*child)).map(|child| child as u64));
            }
        }
        found
    }

    /// The top-level windows, lowest first (the window manager's stacking order when it gives one).
    pub fn windows(&self) -> Vec<WindowInfo> {
        let ids = self.windows_of(self.atoms.client_stacking).or_else(|| self.windows_of(self.atoms.client_list)).unwrap_or_else(|| self.scanned());
        let active = self.active_window();
        let mut seen = HashSet::new();
        ids.into_iter().filter(|id| seen.insert(*id)).filter_map(|id| self.info(id, active)).collect()
    }

    /// The topmost visible window that holds the screen point `(x, y)`.
    pub fn window_at(&self, x: i32, y: i32) -> Option<WindowInfo> {
        self.windows().into_iter().rev().find(|window| !window.hidden && window.frame.contains(x, y))
    }

    /// Brings a window to the front and gives it the keyboard: through the window manager when there is one, and directly when there is none.
    pub fn activate(&self, window: u64) -> Result<(), Error> {
        let id = c_ulong::try_from(window).map_err(|_| Error::Failed("no such window"))?;
        let has_wm = self.windows_of(self.atoms.supporting_wm).is_some();
        self.guarded(|| {
            if has_wm {
                // SAFETY: XEvent is a union of plain structures, for which all zeros is valid.
                let mut event: xlib::XEvent = unsafe { std::mem::zeroed() };
                let message = xlib::XClientMessageEvent {
                    type_: xlib::ClientMessage,
                    serial: 0,
                    send_event: 1,
                    display: self.display,
                    window: id,
                    message_type: self.atoms.active,
                    format: 32,
                    data: xlib::ClientMessageData::from([1, xlib::CurrentTime as c_long, 0, 0, 0]),
                };
                event.client_message = message;
                // SAFETY: a live display, the root window, and an event this function built for the window manager (EWMH's activation request).
                unsafe {
                    (self.xlib.XSendEvent)(self.display, self.root, 0, xlib::SubstructureNotifyMask | xlib::SubstructureRedirectMask, &raw mut event);
                }
            } else {
                // SAFETY: a live display and a window id; a stale one is an X error that `guarded` catches.
                unsafe {
                    (self.xlib.XRaiseWindow)(self.display, id);
                    (self.xlib.XSetInputFocus)(self.display, id, xlib::RevertToPointerRoot, xlib::CurrentTime);
                }
            }
        })
    }

    fn flush(&self) {
        // SAFETY: a live display.
        unsafe { (self.xlib.XFlush)(self.display) };
    }

    /// Moves the pointer to the screen point `(x, y)`.
    pub fn move_pointer(&self, x: i32, y: i32) -> Result<(), Error> {
        let sent = self.guarded(|| {
            // SAFETY: a live display, screen -1 (the current one), a point and a delay of 0 (now).
            unsafe { (self.xtest.XTestFakeMotionEvent)(self.display, -1, x, y, 0) }
        })?;
        self.flush();
        if sent == 0 { Err(Error::Failed("the pointer could not be moved")) } else { Ok(()) }
    }

    fn button_event(&self, number: c_uint, down: bool) -> Result<(), Error> {
        let sent = self.guarded(|| {
            // SAFETY: a live display, a button number of the core protocol, a press or release, and a delay of 0 (now).
            unsafe { (self.xtest.XTestFakeButtonEvent)(self.display, number, c_int::from(down), 0) }
        })?;
        self.flush();
        if sent == 0 { Err(Error::Failed("the button could not be pressed")) } else { Ok(()) }
    }

    /// Presses and releases a button `count` times at `(x, y)` after moving the pointer there; a release always follows a press that went,
    /// so no button stays down.
    pub fn click(&self, x: i32, y: i32, button: Button, count: u32) -> Result<(), Error> {
        self.move_pointer(x, y)?;
        thread::sleep(BETWEEN);
        for _ in 0..count.max(1) {
            self.button_event(button.number(), true)?;
            thread::sleep(BETWEEN);
            self.button_event(button.number(), false)?;
            thread::sleep(BETWEEN);
        }
        Ok(())
    }

    /// Scrolls `lines` lines with the wheel at `(x, y)`: up and left are positive (buttons 4 and 6), down and right negative (5 and 7).
    pub fn scroll(&self, x: i32, y: i32, vertical: i32, horizontal: i32) -> Result<(), Error> {
        self.move_pointer(x, y)?;
        thread::sleep(BETWEEN);
        for (lines, positive, negative) in [(vertical, 4, 5), (horizontal, 6, 7)] {
            let number = if lines >= 0 { positive } else { negative };
            for _ in 0..lines.unsigned_abs() {
                self.button_event(number, true)?;
                self.button_event(number, false)?;
            }
        }
        Ok(())
    }

    fn table(&self) -> Option<Table> {
        let (mut first, mut last) = (0 as c_int, 0 as c_int);
        // SAFETY: a live display and two out parameters.
        unsafe { (self.xlib.XDisplayKeycodes)(self.display, &raw mut first, &raw mut last) };
        let count = last.checked_sub(first)?.checked_add(1).filter(|count| *count > 0)?;
        let mut per = 0 as c_int;
        // SAFETY: a live display, the key range the server just gave, and an out parameter; gives `count * per` keysyms or null.
        let syms = unsafe { (self.xlib.XGetKeyboardMapping)(self.display, c_uchar::try_from(first).ok()?, count, &raw mut per) };
        if syms.is_null() {
            return None;
        }
        let per_code = usize::try_from(per).ok().filter(|per| *per > 0)?;
        // SAFETY: Xlib gave `count * per` keysyms at `syms`, read before it is freed.
        let all = unsafe { std::slice::from_raw_parts(syms, usize::try_from(count).ok()? * per_code) };
        let table = Table { first: u8::try_from(first).ok()?, per: per_code, syms: all.iter().map(|sym| u32::try_from(*sym).unwrap_or(0)).collect() };
        // SAFETY: `syms` came from XGetKeyboardMapping and is freed once.
        unsafe { (self.xlib.XFree)(syms.cast()) };
        Some(table)
    }

    fn key_event(&self, code: u8, down: bool) -> Result<(), Error> {
        let sent = self.guarded(|| {
            // SAFETY: a live display, a keycode from the server's own key map, a press or release, and a delay of 0 (now).
            unsafe { (self.xtest.XTestFakeKeyEvent)(self.display, c_uint::from(code), c_int::from(down), 0) }
        })?;
        self.flush();
        if sent == 0 { Err(Error::Failed("the key could not be pressed")) } else { Ok(()) }
    }

    fn remap(&self, code: u8, keysym: u32, per: usize) -> Result<(), Error> {
        let mut syms: Vec<c_ulong> = vec![c_ulong::from(keysym); per.max(1)];
        let count = c_int::try_from(syms.len()).map_err(|_| Error::Failed("the key map is too wide"))?;
        self.guarded(|| {
            // SAFETY: a live display, one keycode, `count` keysyms for it, and `syms` holds exactly that many.
            unsafe { (self.xlib.XChangeKeyboardMapping)(self.display, c_int::from(code), count, syms.as_mut_ptr(), 1) }
        })?;
        // SAFETY: a live display; waits until the server has the new map.
        unsafe { (self.xlib.XSync)(self.display, 0) };
        thread::sleep(REMAP_SETTLE);
        Ok(())
    }

    fn give_back_keycode(&mut self) {
        if let Some(code) = self.remapped.take() {
            let mut none: [c_ulong; 1] = [0];
            // A failure leaves the spare keycode with a character on it, which no real key uses: harmless, and nothing more to do.
            let _ = self.guarded(|| {
                // SAFETY: a live display, one keycode, one keysym (none) and an array of that length.
                unsafe { (self.xlib.XChangeKeyboardMapping)(self.display, c_int::from(code), 1, none.as_mut_ptr(), 1) }
            });
        }
    }

    /// Presses and releases the key that gives `keysym`, `times` times, with `mods` held. A keysym the layout has is pressed on its own key,
    /// with Shift added when it sits on the shifted level; one it lacks goes through a spare keycode.
    pub fn key(&mut self, keysym: u32, mods: Mods, times: u32) -> Result<(), Error> {
        let table = self.table().ok_or(Error::Failed("the keyboard's key map can't be read"))?;
        let (code, shifted) = match table.find(keysym) {
            Some((code, level)) => (code, level == Level::Shifted),
            None => (self.spare_for(&table, keysym)?, false),
        };
        let mut held = Vec::new();
        for modifier in mods.keysyms() {
            held.push(table.find(modifier).map(|(code, _)| code).ok_or(Error::Failed("the keyboard has no such modifier"))?);
        }
        if shifted && !mods.shift {
            held.push(table.find(keymap::XK_SHIFT_L).map(|(code, _)| code).ok_or(Error::Failed("the keyboard has no Shift"))?);
        }
        let result = self.chord(&held, code, times);
        self.settle_remap();
        result
    }

    fn spare_for(&mut self, table: &Table, keysym: u32) -> Result<u8, Error> {
        let spare = table.spare().ok_or(Error::Failed("the keyboard has no spare key for this character"))?;
        self.remap(spare, keysym, table.per)?;
        self.remapped = Some(spare);
        Ok(spare)
    }

    fn settle_remap(&mut self) {
        if self.remapped.is_some() {
            thread::sleep(REMAP_SETTLE);
            self.give_back_keycode();
        }
    }

    // Modifiers down, the key `times` times, modifiers up in reverse; a key that went down always comes up, however the rest went.
    fn chord(&self, held: &[u8], code: u8, times: u32) -> Result<(), Error> {
        let mut down = Vec::new();
        let mut result = Ok(());
        for modifier in held {
            result = self.key_event(*modifier, true);
            if result.is_err() {
                break;
            }
            down.push(*modifier);
        }
        if result.is_ok() {
            for _ in 0..times.max(1) {
                result = self.key_event(code, true);
                if result.is_ok() {
                    thread::sleep(BETWEEN);
                }
                let released = self.key_event(code, false);
                result = result.and(released);
                if result.is_err() {
                    break;
                }
            }
        }
        for modifier in down.iter().rev() {
            let _ = self.key_event(*modifier, false);
        }
        result
    }

    /// Types `text` into the window that has the keyboard, one character at a time. A control character is skipped (a line break goes through
    /// `key` as Return).
    pub fn type_text(&mut self, text: &str) -> Result<(), Error> {
        let mut result = Ok(());
        for c in text.chars() {
            let Some(keysym) = keymap::keysym_of_char(c) else { continue };
            result = self.key(keysym, Mods::default(), 1);
            if result.is_err() {
                break;
            }
            thread::sleep(Duration::from_millis(4));
        }
        result
    }

    /// A picture of the screen's rectangle `rect` (cut to the screen), with whatever windows cover it, as the person sees it.
    pub fn capture_screen(&self, rect: Rect) -> Result<Image, Error> {
        self.capture_drawable(self.root, rect)
    }

    /// A picture of one window's own pixels. A window another covers, or one that isn't mapped, may not give them: `capture_screen` of its
    /// frame is what is on the screen.
    pub fn capture_window(&self, window: u64) -> Result<Image, Error> {
        let id = c_ulong::try_from(window).map_err(|_| Error::Failed("no such window"))?;
        let attributes = self.attributes(id).ok_or(Error::Failed("no such window"))?;
        self.capture_drawable(id, Rect { x: 0, y: 0, width: attributes.width, height: attributes.height })
    }

    fn capture_drawable(&self, drawable: c_ulong, rect: Rect) -> Result<Image, Error> {
        let bounds = self.attributes(drawable).ok_or(Error::Failed("nothing to take a picture of"))?;
        let x = rect.x.max(0);
        let y = rect.y.max(0);
        let width = (rect.x + rect.width).min(bounds.width) - x;
        let height = (rect.y + rect.height).min(bounds.height) - y;
        let (w, h) = (c_uint::try_from(width).ok().filter(|w| *w > 0), c_uint::try_from(height).ok().filter(|h| *h > 0));
        let (Some(w), Some(h)) = (w, h) else { return Err(Error::Failed("the picture would be empty")) };
        let image = self.guarded(|| {
            // SAFETY: a live display, a drawable id (a stale one is an X error that `guarded` catches), a rectangle inside it, all planes, ZPixmap.
            unsafe { (self.xlib.XGetImage)(self.display, drawable, x, y, w, h, c_ulong::MAX, xlib::ZPixmap) }
        })?;
        if image.is_null() {
            return Err(Error::Failed("the X server gave no picture"));
        }
        // SAFETY: XGetImage gave a valid XImage, which is read below and destroyed once; `data` holds `bytes_per_line * height` bytes.
        let converted = unsafe { to_rgba(&*image) };
        // SAFETY: the image came from XGetImage; its own destroy function frees the data and the structure.
        unsafe {
            if let Some(destroy) = (*image).funcs.destroy_image {
                destroy(image);
            }
        }
        converted.ok_or(Error::Failed("the screen's pixel format isn't one the hands read"))
    }

    /// How long, in milliseconds, nothing has used the keyboard or the pointer: the X server's own count when its screen saver extension is
    /// there, otherwise the time since two looks at the devices last differed. The hands' own events count as use; the adapter tells them apart
    /// (`idle::person_active`).
    pub fn idle_ms(&mut self, now: u64) -> u64 {
        if let (true, Some(xss)) = (self.xss_ok, &self.xss) {
            // SAFETY: the call takes nothing and gives a structure to free, or null.
            let info = unsafe { (xss.XScreenSaverAllocInfo)() };
            if !info.is_null() {
                // SAFETY: a live display, the root window, and the structure just allocated.
                let ok = unsafe { (xss.XScreenSaverQueryInfo)(self.display, self.root, info) };
                // SAFETY: `info` is a valid XScreenSaverInfo that was just filled, or all zeros.
                let idle = unsafe { (*info).idle };
                // SAFETY: `info` came from XScreenSaverAllocInfo and is freed once.
                unsafe { (self.xlib.XFree)(info.cast()) };
                if ok != 0 {
                    return u64::from(idle);
                }
            }
        }
        let sample = self.sample();
        self.tracker.observe(now, sample)
    }

    fn sample(&self) -> Sample {
        let (mut root, mut child, mut root_x, mut root_y, mut win_x, mut win_y, mut mask) =
            (0 as c_ulong, 0 as c_ulong, 0 as c_int, 0 as c_int, 0 as c_int, 0 as c_int, 0 as c_uint);
        // SAFETY: a live display, the root window, and out parameters that outlive the call.
        unsafe {
            (self.xlib.XQueryPointer)(
                self.display,
                self.root,
                &raw mut root,
                &raw mut child,
                &raw mut root_x,
                &raw mut root_y,
                &raw mut win_x,
                &raw mut win_y,
                &raw mut mask,
            )
        };
        let mut keys = [0 as std::ffi::c_char; 32];
        // SAFETY: a live display and the 32 bytes XQueryKeymap writes.
        unsafe { (self.xlib.XQueryKeymap)(self.display, keys.as_mut_ptr()) };
        let hash = keys.iter().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| (hash ^ u64::from(*byte as u8)).wrapping_mul(0x0100_0000_01b3));
        Sample { pointer: (root_x, root_y), buttons: mask, keys: hash }
    }
}

/// The `c_long` items of a format-32 property's bytes.
fn longs(bytes: &[u8]) -> Vec<c_ulong> {
    let (items, _) = bytes.as_chunks::<{ std::mem::size_of::<c_long>() }>();
    items.iter().map(|raw| c_ulong::from_ne_bytes(*raw)).collect()
}

/// Turns a ZPixmap of 24 or 32 bits per pixel into RGBA by the image's own channel masks and byte order.
///
/// # Safety
/// `image` must be a valid XImage whose `data` holds `bytes_per_line * height` bytes.
unsafe fn to_rgba(image: &xlib::XImage) -> Option<Image> {
    let (width, height) = (usize::try_from(image.width).ok()?, usize::try_from(image.height).ok()?);
    let (bytes_per_pixel, stride) = (usize::try_from(image.bits_per_pixel).ok()? / 8, usize::try_from(image.bytes_per_line).ok()?);
    if !(3..=4).contains(&bytes_per_pixel) || image.data.is_null() || stride < width * bytes_per_pixel {
        return None;
    }
    // SAFETY: the caller's guarantee: `stride * height` bytes at `data`.
    let data = unsafe { std::slice::from_raw_parts(image.data.cast::<u8>(), stride * height) };
    let shift = |mask: c_ulong| usize::try_from(mask.trailing_zeros()).unwrap_or(0);
    let (red, green, blue) = (shift(image.red_mask), shift(image.green_mask), shift(image.blue_mask));
    let msb_first = image.byte_order == xlib::MSBFirst;
    let mut rgba = Vec::with_capacity(width * height * 4);
    for row in data.chunks_exact(stride).take(height) {
        for pixel in row.chunks_exact(bytes_per_pixel).take(width) {
            let value = pixel.iter().enumerate().fold(0_u64, |value, (at, byte)| {
                let place = if msb_first { bytes_per_pixel - 1 - at } else { at };
                value | (u64::from(*byte) << (8 * place))
            });
            // A channel is the eight bits its mask picks; `& 0xff` of the shifted value is that byte for the usual 8-bit masks.
            rgba.extend_from_slice(&[(value >> red) as u8, (value >> green) as u8, (value >> blue) as u8, 255]);
        }
    }
    Some(Image { width: u32::try_from(width).ok()?, height: u32::try_from(height).ok()?, rgba })
}
