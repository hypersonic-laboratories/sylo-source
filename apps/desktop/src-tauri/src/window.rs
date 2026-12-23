//! The window's life once the app keeps running in the background, as on a Mac with its menu bar item: closing the window hides it, and the
//! app leaves the Dock while it's hidden (macOS's Accessory activation policy) and comes back to it when the window shows again (Regular).
//! Only Quit, from the menu bar item or ⌘Q, ends the app. Launched at login, it starts hidden. On Windows the tray icon brings it back, and a close
//! hides it only while the PC's host is linked, as nothing else needs the app in the background there. Where nothing would bring a hidden window back
//! (no tray: Linux, or a system that wouldn't make one), closing the window closes it, and the app with it, as before.
//!
//! `Window` is the pure state machine the tests reach on every system; `on` applies its steps to the window `main`.
//!
//! The window also takes the page's colour (`window_tint`), answered here and never by the device host, so it holds on a PC that isn't linked
//! and on a Mac whose host couldn't start: macOS draws its transparent title bar in the window's colour, and a PC draws its frame in the app's
//! own light or dark, whatever Windows' own is (`Frame`). `tinted` is what each system does, for the tests to reach on every system.

use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::utils::config::WindowConfig;
use tauri::window::Color;
use tauri::{AppHandle, Manager, WebviewWindow};

/// What happens to the window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Event {
    /// Its close button, ⌘W, or Close Window in its menu.
    Close,
    /// Open Sylo, or Computer use settings…, in the menu bar item.
    Open,
    /// The app was opened again while it ran: a click on its Dock icon, or opening it from Finder or Spotlight.
    Reopen,
}

/// One thing to do to the window or the app, in order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    /// Shows the window, out of the Dock if minimized, in front and focused.
    Show,
    Hide,
    /// The app's icon in the Dock and its menu in the menu bar (true), or neither (false). macOS alone has the choice.
    Dock(bool),
}

/// Whether the window shows, and whether the app keeps running without it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Window {
    open: bool,
    keeps_running: bool,
}

impl Window {
    /// The window as the app starts: hidden when launched at login and something can bring it back, else showing. Gives what to do first.
    pub fn start(at_login: bool, keeps_running: bool) -> (Self, Vec<Step>) {
        let hidden = at_login && keeps_running;
        let window = Self { open: !hidden, keeps_running };
        (window, vec![Step::Dock(!hidden)])
    }

    pub const fn is_open(self) -> bool {
        self.open
    }

    /// What `event` does, or `None` when the window should close for good (and the app quit), which only a close does where the app
    /// doesn't keep running.
    pub fn on(&mut self, event: Event) -> Option<Vec<Step>> {
        match event {
            Event::Close if !self.keeps_running => None,
            Event::Close if !self.open => Some(Vec::new()),
            Event::Close => {
                self.open = false;
                Some(vec![Step::Hide, Step::Dock(false)])
            }
            // Into the Dock before showing, so the window comes up as an ordinary app's, in front.
            Event::Open | Event::Reopen => {
                self.open = true;
                Some(vec![Step::Dock(true), Step::Show])
            }
        }
    }

    /// What `event` does where the app keeps running without the window only while `holds` (on a PC: its host is linked); a close then closes for
    /// good, as where nothing keeps the app running.
    pub fn on_while(&mut self, event: Event, holds: bool) -> Option<Vec<Step>> {
        if event == Event::Close && !holds {
            return None;
        }
        self.on(event)
    }
}

/// The window's state, as the app keeps it.
pub struct Kept(Mutex<Window>);

impl Kept {
    pub const fn new(window: Window) -> Self {
        Self(Mutex::new(window))
    }
}

/// Whether the window is hidden, with the app running on in the menu bar.
#[cfg(target_os = "macos")]
pub fn is_hidden(handle: &AppHandle) -> bool {
    handle.try_state::<Kept>().is_some_and(|kept| !kept.0.lock().unwrap_or_else(PoisonError::into_inner).is_open())
}

/// The window tauri.conf.json describes, titled with the build's own name. A channel's overlay names the app and may not describe the window
/// (`OVERLAY_KEYS` in `tools/ci/rust_checks.py`), so the title follows the name: in the taskbar, the window list, and the bar where the system draws one.
pub fn titled(mut window: WindowConfig, product: &str) -> WindowConfig {
    window.title = String::from(product);
    window
}

/// The page's canvas before any of its script runs (apps/app's `public/index.html`), light and dark. The window is built hidden and shown in the one
/// for the system's light or dark (`open`), so it never shows the web view's own white before the page first paints.
pub const CANVAS: [Color; 2] = [Color(0xff, 0xff, 0xff, 255), Color(0x0b, 0x0b, 0x0c, 255)];

/// The canvas for the system's light (false) or dark (true).
pub const fn canvas(dark: bool) -> Color {
    CANVAS[dark as usize]
}

/// Opens the window `main`, built hidden: in the canvas for the light or dark the page will read (`system_dark`), then shown when it starts open,
/// as `Step::Show` shows it. The page tints it later (`window_tint`).
pub fn open(window: &WebviewWindow, shown: bool) {
    let dark = system_dark(window);
    // Best effort: a window left in the web view's own colour still opens.
    let _ = window.set_background_color(Some(canvas(dark)));
    if shown {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// How long after a run starts closed that the system's own "opened again" is not the person: Launch Services sends it for a launch's own
/// `open`, and the extension's wake (`open -b`) sends it too. Nothing in the Dock can be clicked meanwhile, as a closed window leaves it.
const QUIET_START: Duration = Duration::from_secs(20);

/// Whether an app opened again `since_start` after it started shows its window: not for a run that started closed and has only just begun.
pub fn reopen_shows(started_closed: bool, since_start: Duration) -> bool {
    !started_closed || since_start >= QUIET_START
}

/// When this run started, and whether with its window closed.
static BEGAN: OnceLock<(Instant, bool)> = OnceLock::new();

/// Notes how this run starts, for `reopen_shows`.
pub fn began(open: bool) {
    let _ = BEGAN.set((Instant::now(), !open));
}

/// Applies `event` to the window `main`; false when the window should close as asked, for good.
pub fn on(handle: &AppHandle, event: Event) -> bool {
    if event == Event::Reopen && BEGAN.get().is_some_and(|(at, closed)| !reopen_shows(*closed, at.elapsed())) {
        return true;
    }
    let Some(kept) = handle.try_state::<Kept>() else {
        return false;
    };
    let holds = keeps_running_now(handle);
    // A panic elsewhere can't leave the state half changed: it is one copied value.
    let steps = kept.0.lock().unwrap_or_else(PoisonError::into_inner).on_while(event, holds);
    let Some(steps) = steps else {
        return false;
    };
    apply(handle, &steps);
    true
}

/// Does `steps` to the window `main` and the app, in order. A step the system has no part for (the Dock outside macOS) does nothing.
pub fn apply(handle: &AppHandle, steps: &[Step]) {
    let window = handle.get_webview_window("main");
    for step in steps {
        // Each step is best effort: a window already shown or hidden, or gone as the app quits, leaves nothing to undo.
        match (step, &window) {
            (Step::Show, Some(window)) => {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            (Step::Hide, Some(window)) => {
                let _ = window.hide();
            }
            (Step::Dock(shown), _) => dock(handle, *shown),
            (_, None) => {}
        }
    }
}

/// Whether the app may keep running without its window as things stand: on Windows only while the PC's host is linked; elsewhere whenever the
/// window's own state says it can.
#[cfg(target_os = "windows")]
fn keeps_running_now(handle: &AppHandle) -> bool {
    handle.try_state::<std::sync::Arc<crate::hands::commands::Hands>>().is_some_and(|hands| hands.is_linked())
}

#[cfg(not(target_os = "windows"))]
const fn keeps_running_now(_: &AppHandle) -> bool {
    true
}

#[cfg(target_os = "macos")]
fn dock(handle: &AppHandle, shown: bool) {
    let policy = if shown { tauri::ActivationPolicy::Regular } else { tauri::ActivationPolicy::Accessory };
    let _ = handle.set_activation_policy(policy);
}

#[cfg(not(target_os = "macos"))]
const fn dock(_: &AppHandle, _: bool) {}

/// What a system's window does with the page's colour.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tinting {
    /// macOS: the window's colour, which its transparent title bar shows.
    Colour,
    /// Windows: the window's colour, and the frame in the app's own light or dark (`Frame`).
    ColourAndFrame,
    /// Linux: nothing, as the toolkit draws the window's bar, and the page is told it isn't supported.
    Unsupported,
}

/// This system's.
pub const TINTING: Tinting = if cfg!(target_os = "macos") {
    Tinting::Colour
} else if cfg!(target_os = "windows") {
    Tinting::ColourAndFrame
} else {
    Tinting::Unsupported
};

/// What the window does for one of the page's colours: its own colour (`None`: the system's), and on a PC its frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Tinted {
    pub colour: Option<Color>,
    pub frame: Option<Frame>,
}

/// How a PC draws the window's frame: dark or light, which its title and buttons are drawn for, and the caption in the page's colour where the
/// page gave one (Windows 11's caption colour), else Windows' own caption for that light or dark.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Frame {
    pub dark: bool,
    pub caption: Option<Color>,
}

impl Frame {
    /// The frame for the page's colour, with `system_dark` the light or dark the page reads as the system's. The page sends no colour only when
    /// its own is on the other side of that (the Mac's bar draws the system's words: apps/app's `core/desktop/tint.ts`), so the app is then the
    /// opposite of it.
    pub const fn of(tint: Option<Color>, system_dark: bool) -> Self {
        match tint {
            Some(colour) => Self { dark: !is_light(colour), caption: Some(colour) },
            None => Self { dark: !system_dark, caption: None },
        }
    }
}

/// Whether a colour is light: its luminance past the middle, computed as the page computes it, step for step in the same floating point, so the
/// two draw the line in the same place.
pub const fn is_light(Color(red, green, blue, _): Color) -> bool {
    0.2126 * (red as f64 / 255.0) + 0.7152 * (green as f64 / 255.0) + 0.0722 * (blue as f64 / 255.0) > 0.5
}

/// The colour a window's own bar and backdrop take, from the page's `#rrggbb`: macOS draws the transparent title bar in the window's colour,
/// so a screen with a backdrop of its own (the egg's) has no darker strip above it. An empty string gives the system's own colour back
/// (`Some(None)`); anything else is refused (`None`). Nothing else is read from the page.
pub fn parse_tint(color: &str) -> Option<Option<Color>> {
    if color.is_empty() {
        return Some(None);
    }
    let digits = color.strip_prefix('#')?;
    if digits.len() != 6 || !digits.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let channel = |at: usize| u8::from_str_radix(&digits[at..at + 2], 16).ok();
    Some(Some(Color(channel(0)?, channel(2)?, channel(4)?, 255)))
}

/// Whether the system is dark as the page will read it (`prefers-color-scheme`): the window's theme on a Mac (the Mac's own) and on a PC (Windows'
/// own app mode), which the web view follows.
#[cfg(not(target_os = "linux"))]
fn system_dark(window: &WebviewWindow) -> bool {
    window.theme().is_ok_and(|theme| theme == tauri::Theme::Dark)
}

/// On Linux the window's theme is always light here (Tauri is built without tao's `dbus`, which reads the desktop's portal), and WebKitGTK reads
/// GTK's own settings instead, so they are read as it reads them (`gtk_dark`). Called on the main thread, after the window is built (GTK is up).
#[cfg(target_os = "linux")]
fn system_dark(_window: &WebviewWindow) -> bool {
    use gtk::prelude::GtkSettingsExt;
    // Set at all, as WebKitGTK reads it: a value that is not UTF-8 still counts as set.
    let theme = std::env::var_os("GTK_THEME").map(|value| value.to_string_lossy().into_owned());
    gtk::Settings::default()
        .is_some_and(|settings| gtk_dark(settings.is_gtk_application_prefer_dark_theme(), theme.as_deref(), settings.gtk_theme_name().as_deref()))
}

/// WebKitGTK's rule for a dark system on GTK 3 (`SystemSettingsManagerProxy::darkMode`): GTK's prefer-dark setting; else `GTK_THEME`, when it is
/// set at all, dark by a `-dark`, `-Dark` or `:dark` ending; else the theme's name ending in `-dark` or `-Dark`.
#[cfg(any(target_os = "linux", test))]
fn gtk_dark(prefer_dark: bool, env_theme: Option<&str>, theme_name: Option<&str>) -> bool {
    const DARK: [&str; 2] = ["-dark", "-Dark"];
    if prefer_dark {
        return true;
    }
    if let Some(theme) = env_theme {
        return DARK.iter().any(|end| theme.ends_with(end)) || theme.ends_with(":dark");
    }
    theme_name.is_some_and(|name| DARK.iter().any(|end| name.ends_with(end)))
}

/// The page's `color` as `tinting` takes it: what the window does, or the command's answer when it does nothing. `system_dark` is read on a PC
/// alone, and only for a colour it takes.
pub fn tinted(tinting: Tinting, color: &str, system_dark: impl FnOnce() -> bool) -> Result<Tinted, Value> {
    if tinting == Tinting::Unsupported {
        return Err(json!({"supported": false}));
    }
    let colour = parse_tint(color).ok_or_else(|| refused("invalid"))?;
    let frame = (tinting == Tinting::ColourAndFrame).then(|| Frame::of(colour, system_dark()));
    Ok(Tinted { colour, frame })
}

fn refused(code: &str) -> Value {
    json!({"supported": true, "ok": false, "code": code})
}

/// `window_tint`: the page's `#rrggbb`, or the empty string for the system's own colour. The window's own command, with or without a host.
#[tauri::command]
pub async fn window_tint(window: WebviewWindow, color: String) -> Value {
    // What the page reads as the system's light or dark is the web view's, which Tauri keeps at the window's theme: Windows' own app mode.
    let tinted = match tinted(TINTING, &color, || window.theme().is_ok_and(|theme| theme == tauri::Theme::Dark)) {
        Ok(tinted) => tinted,
        Err(answer) => return answer,
    };
    if window.set_background_color(tinted.colour).is_err() {
        return refused("unavailable");
    }
    if let Some(frame) = tinted.frame
        && !draw(&window, frame)
    {
        return refused("unavailable");
    }
    json!({"supported": true, "ok": true})
}

/// Draws `frame` on the window, on the main thread, which alone may subclass it (`pc::keep`).
#[cfg(target_os = "windows")]
fn draw(window: &WebviewWindow, frame: Frame) -> bool {
    let Ok(hwnd) = window.hwnd() else {
        return false;
    };
    let hwnd = hwnd.0 as usize;
    window.run_on_main_thread(move || pc::keep(hwnd, frame)).is_ok()
}

// Only a PC has a frame to draw (`tinted`).
#[cfg(not(target_os = "windows"))]
const fn draw(_: &WebviewWindow, _: Frame) -> bool {
    false
}

/// A PC's frame, through DWM, and kept there against tao, which draws it in Windows' own light or dark again at every change of a system setting.
#[cfg(target_os = "windows")]
#[allow(unsafe_code)]
mod pc {
    use std::ffi::c_void;

    use tauri::window::Color;
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::Graphics::Dwm::{
        DWMWA_CAPTION_COLOR, DWMWA_COLOR_DEFAULT, DWMWA_USE_IMMERSIVE_DARK_MODE, DwmGetWindowAttribute, DwmSetWindowAttribute,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::GetActiveWindow;
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{DefWindowProcW, WM_NCACTIVATE, WM_NCDESTROY, WM_SETTINGCHANGE};
    use windows::core::BOOL;

    use super::Frame;

    /// The subclass's id among the window's others (the web view's own are there too).
    const SUBCLASS: usize = 0x5359_4c4f;

    /// Draws `frame` on the window `hwnd`, on its own thread, and keeps it: the subclass holds the frame and puts it back after any
    /// `WM_SETTINGCHANGE`, which tao answers, a theme or not, by setting the frame's dark mode to Windows' own (with no event when that didn't change).
    pub fn keep(hwnd: usize, frame: Frame) {
        let hwnd = HWND(hwnd as *mut c_void);
        apply(hwnd, frame);
        // SAFETY: on the window's own thread, as a subclass must be set; the procedure lives as long as the program, and the same procedure and id
        // only replace the frame it holds.
        let _ = unsafe { SetWindowSubclass(hwnd, Some(kept), SUBCLASS, bits(frame)) };
    }

    // Each attribute is best effort: Windows 10 has no caption colour and keeps its own, and a window gone as the app quits leaves nothing to do.
    fn apply(hwnd: HWND, frame: Frame) {
        let dark = BOOL::from(frame.dark);
        let caption = frame.caption.map_or(DWMWA_COLOR_DEFAULT, colorref);
        // SAFETY: a window handle of any value, and the attribute's own value and size: a BOOL.
        let _ = unsafe { DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, (&raw const dark).cast::<c_void>(), size_of::<BOOL>() as u32) };
        // SAFETY: as above, a COLORREF.
        let _ = unsafe { DwmSetWindowAttribute(hwnd, DWMWA_CAPTION_COLOR, (&raw const caption).cast::<c_void>(), size_of::<u32>() as u32) };
        redraw(hwnd);
    }

    /// The frame's dark mode as DWM holds it, or `None` where it can't say.
    fn dark_mode(hwnd: HWND) -> Option<bool> {
        let mut value = BOOL(0);
        // SAFETY: a window handle of any value, and room for the attribute's one BOOL.
        let read = unsafe { DwmGetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, (&raw mut value).cast::<c_void>(), size_of::<BOOL>() as u32) };
        read.is_ok().then(|| value.as_bool())
    }

    /// Paints the caption again, as tao does for a theme it is given (an inactive paint and an active one, ending in the window's own state): DWM
    /// can otherwise keep the old colours until the window is next activated.
    fn redraw(hwnd: HWND) {
        // SAFETY: no argument; on the window's own thread, whose active window it names.
        let active = unsafe { GetActiveWindow() } == hwnd;
        for on in if active { [false, true] } else { [true, false] } {
            // SAFETY: the default handling of the caption's activation paint, for a window of this thread: it paints, and activates nothing.
            unsafe { DefWindowProcW(hwnd, WM_NCACTIVATE, WPARAM(usize::from(on)), LPARAM(0)) };
        }
    }

    /// The window's messages, before tao's: after a change of a system setting has gone through the rest of the chain, the frame goes back on.
    unsafe extern "system" fn kept(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM, _: usize, frame: usize) -> LRESULT {
        if message == WM_NCDESTROY {
            // SAFETY: this procedure and id, on the window's own thread, as the window goes.
            let _ = unsafe { RemoveWindowSubclass(hwnd, Some(kept), SUBCLASS) };
        }
        // SAFETY: what the system just called this window with, passed on unchanged to the next procedure in its chain.
        let answer = unsafe { DefSubclassProc(hwnd, message, wparam, lparam) };
        if message == WM_SETTINGCHANGE {
            let frame = unbits(frame);
            // Only where tao changed it: a frame in Windows' own light or dark (the app following the system) is never painted again.
            if dark_mode(hwnd) != Some(frame.dark) {
                apply(hwnd, frame);
            }
        }
        answer
    }

    /// A colour as Windows' COLORREF, `0x00bbggrr`.
    const fn colorref(Color(red, green, blue, _): Color) -> u32 {
        (blue as u32) << 16 | (green as u32) << 8 | red as u32
    }

    /// The frame as the one number a subclass holds: the caption's red, green and blue in the low 24 bits, then whether there is a caption, then
    /// whether the frame is dark.
    const fn bits(frame: Frame) -> usize {
        let caption = match frame.caption {
            Some(Color(red, green, blue, _)) => 1 << 24 | (red as usize) << 16 | (green as usize) << 8 | blue as usize,
            None => 0,
        };
        (frame.dark as usize) << 25 | caption
    }

    const fn unbits(bits: usize) -> Frame {
        let caption = if bits & 1 << 24 == 0 { None } else { Some(Color((bits >> 16) as u8, (bits >> 8) as u8, bits as u8, 255)) };
        Frame { dark: bits & 1 << 25 != 0, caption }
    }

    #[cfg(test)]
    mod tests {
        use std::ffi::c_void;
        use std::sync::atomic::{AtomicBool, Ordering};

        use tauri::window::Color;
        use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
        use windows::Win32::Graphics::Dwm::{DWMWA_USE_IMMERSIVE_DARK_MODE, DwmSetWindowAttribute};
        use windows::Win32::System::LibraryLoader::GetModuleHandleW;
        use windows::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DefWindowProcW, DestroyWindow, RegisterClassExW, SendMessageW, WINDOW_EX_STYLE, WM_SETTINGCHANGE, WNDCLASSEXW, WS_OVERLAPPEDWINDOW,
        };
        use windows::core::{BOOL, w};

        use super::{Frame, bits, colorref, dark_mode, keep, unbits};

        #[test]
        fn a_colour_is_bgr_to_windows() {
            assert_eq!(colorref(Color(0x12, 0x34, 0x56, 255)), 0x0056_3412);
            assert_eq!(colorref(Color(0x0b, 0x0b, 0x0c, 255)), 0x000c_0b0b);
        }

        #[test]
        fn the_subclass_holds_the_whole_frame() {
            for caption in [None, Some(Color(0, 0, 0, 255)), Some(Color(0xff, 0xff, 0xff, 255)), Some(Color(0x23, 0x21, 0x1e, 255))] {
                for dark in [false, true] {
                    let frame = Frame { dark, caption };
                    assert_eq!(unbits(bits(frame)), frame, "{frame:?}");
                }
            }
            assert_ne!(bits(Frame { dark: false, caption: None }), bits(Frame { dark: false, caption: Some(Color(0, 0, 0, 255)) }), "black isn't none");
        }

        /// Windows' own light or dark, as the test's stand-in for tao reads it.
        static WINDOWS_DARK: AtomicBool = AtomicBool::new(false);

        // What tao does at any change of a system setting: the frame's dark mode set to Windows' own.
        unsafe extern "system" fn toolkit(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
            if message == WM_SETTINGCHANGE {
                let own = BOOL::from(WINDOWS_DARK.load(Ordering::SeqCst));
                // SAFETY: this test's window, and the attribute's one BOOL.
                let _ = unsafe { DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, (&raw const own).cast::<c_void>(), size_of::<BOOL>() as u32) };
            }
            // SAFETY: what the system just called this window with, passed on unchanged.
            unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
        }

        // A window that is never shown, told of a setting's change by this test alone (sent to it, not broadcast).
        #[test]
        #[ignore = "needs DWM, which a service's session has none of: run by hand at a desktop (it shows nothing)"]
        fn the_frame_stays_the_apps_after_the_toolkit_draws_windows_own() {
            // SAFETY: no name asks for this program's own module, which stays loaded.
            let module = unsafe { GetModuleHandleW(None) }.expect("this program");
            let class = WNDCLASSEXW {
                cbSize: size_of::<WNDCLASSEXW>() as u32,
                lpfnWndProc: Some(toolkit),
                hInstance: module.into(),
                lpszClassName: w!("SyloFrameTest"),
                ..Default::default()
            };
            // SAFETY: a class of the size it says, whose name is a constant and whose procedure lives as long as the program.
            assert_ne!(unsafe { RegisterClassExW(&raw const class) }, 0);
            // SAFETY: the class just registered, a top-level window with a frame and no WS_VISIBLE, never shown.
            let hwnd = unsafe {
                CreateWindowExW(WINDOW_EX_STYLE(0), w!("SyloFrameTest"), w!("Sylo"), WS_OVERLAPPEDWINDOW, 0, 0, 320, 240, None, None, Some(module.into()), None)
            }
            .expect("the window");
            let changed = || {
                // SAFETY: this test's own window, on its thread: the message goes through the subclass and the toolkit's procedure, and returns.
                unsafe { SendMessageW(hwnd, WM_SETTINGCHANGE, None, None) };
            };
            // A dark app under a light Windows, then a light app under a dark one.
            WINDOWS_DARK.store(false, Ordering::SeqCst);
            keep(hwnd.0 as usize, Frame { dark: true, caption: Some(Color(0x0b, 0x0b, 0x0c, 255)) });
            assert_eq!(dark_mode(hwnd), Some(true));
            changed();
            assert_eq!(dark_mode(hwnd), Some(true), "put back after the toolkit drew Windows' own");
            WINDOWS_DARK.store(true, Ordering::SeqCst);
            keep(hwnd.0 as usize, Frame { dark: false, caption: None });
            assert_eq!(dark_mode(hwnd), Some(false));
            changed();
            assert_eq!(dark_mode(hwnd), Some(false), "the subclass holds the newest frame");
            // SAFETY: this test's window, on its thread; the subclass removes itself as it goes.
            unsafe { DestroyWindow(hwnd) }.expect("destroyed");
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tauri::window::Color;

    use std::time::Duration;

    use super::{Event, Frame, Step, Tinted, Tinting, Window, canvas, gtk_dark, is_light, parse_tint, reopen_shows, tinted, titled};

    #[test]
    fn a_run_that_started_closed_is_not_opened_by_the_system_at_once() {
        assert!(!reopen_shows(true, Duration::ZERO), "the launch's own open, or the extension's wake");
        assert!(!reopen_shows(true, Duration::from_secs(19)));
        assert!(reopen_shows(true, Duration::from_secs(20)), "a person opening it from Spotlight later");
        assert!(reopen_shows(false, Duration::ZERO), "a run that started open always shows");
    }

    #[test]
    fn the_window_is_titled_with_the_builds_name_and_is_otherwise_as_described() {
        let described: tauri::utils::config::WindowConfig =
            serde_json::from_value(json!({"label": "main", "title": "Sylo", "width": 1280.0, "create": false})).expect("a window");
        for name in ["Sylo", "Sylo Staging", "Sylo Dev"] {
            let window = titled(described.clone(), name);
            assert_eq!(window.title, name);
            let mut expected = described.clone();
            expected.title = String::from(name);
            assert_eq!(window, expected, "nothing but the title changes");
        }
        // The window opens with that title: main.rs builds it from what this returns, for whatever the build is named.
        let main = include_str!("main.rs");
        assert!(main.contains("window::titled(described, &app.package_info().name)"));
        // The shown server titles the window again with the same name, which main.rs hands it (shown_server.rs reads none itself).
        assert!(main.contains("app.manage(sylo_desktop::shown_server::Shown::new(app.package_info().name.clone()));"));
        assert_eq!(main.matches("WebviewWindowBuilder::from_config").count(), 1, "one window, built from the titled description");
    }

    #[test]
    fn the_window_opens_in_the_pages_own_canvas() {
        // The page paints these before its script runs, per scheme: a window opened in another colour would flash it first.
        let page = include_str!("../../../app/public/index.html");
        for (dark, wanted) in [(false, "#FFFFFF"), (true, "#0B0B0C")] {
            let Color(red, green, blue, alpha) = canvas(dark);
            assert_eq!(format!("#{red:02X}{green:02X}{blue:02X}"), wanted);
            assert_eq!(alpha, 255, "opaque, so nothing behind the window shows through");
            let scheme = if dark { "dark" } else { "light" };
            assert!(page.contains(&format!(r#"<meta name="theme-color" media="(prefers-color-scheme: {scheme})" content="{wanted}" />"#)), "{scheme}");
        }
        assert!(
            page.contains("html, body { background-color: #FFFFFF;")
                && page.contains("@media (prefers-color-scheme: dark) { html, body { background-color: #0B0B0C; } }")
        );
    }

    #[test]
    fn linux_reads_dark_as_webkitgtk_does() {
        // GTK's prefer-dark setting wins over any theme.
        assert!(gtk_dark(true, None, Some("Adwaita")));
        assert!(gtk_dark(true, Some("Adwaita"), None));
        // Else GTK_THEME, when set, decides alone: the theme's name is not read.
        for (env, dark) in [("Adwaita:dark", true), ("Arc-Dark", true), ("Yaru-dark", true), ("Adwaita", false), ("", false), ("Adwaita:light", false)] {
            assert_eq!(gtk_dark(false, Some(env), Some("Yaru-dark")), dark, "{env}");
        }
        // Else the theme's name, by its ending (as WebKitGTK reads it: "-DARK" and ":dark" are not dark there).
        for (name, dark) in [("Adwaita-dark", true), ("Arc-Dark", true), ("Adwaita", false), ("Breeze", false), ("Yaru-DARK", false), ("Darkish", false)] {
            assert_eq!(gtk_dark(false, None, Some(name)), dark, "{name}");
        }
        assert!(!gtk_dark(false, None, None), "no settings: light, the canvas the window had before");
        // The window is opened in the colour this picks on Linux, and the Mac and PC keep the window's theme.
        // The code alone, not this test, which spells the same lines.
        let source = include_str!("window.rs").split("#[cfg(test)]\nmod tests").next().unwrap_or_default();
        assert!(source.contains("let dark = system_dark(window);"));
        assert!(source.contains("gtk_dark(settings.is_gtk_application_prefer_dark_theme(), theme.as_deref(), settings.gtk_theme_name().as_deref())"));
    }

    // `main.rs` builds the window, and is compiled into no test: a window that starts hidden is built unfocused there, so it never takes the
    // keyboard from what the person is in.
    #[test]
    fn a_window_that_starts_hidden_is_built_unfocused() {
        let main = include_str!("main.rs");
        assert!(main.contains("let starts_open = state.is_open();"));
        assert!(main.contains(".visible(false)\n"));
        assert_eq!(main.matches(".focused(starts_open)").count(), 1);
        assert_eq!(main.matches(".focused(").count(), 1, "nothing else says whether the window is built focused");
    }

    #[test]
    fn starts_showing_or_hidden_at_login() {
        let (window, steps) = Window::start(false, true);
        assert!(window.is_open());
        assert_eq!(steps, [Step::Dock(true)]);
        let (window, steps) = Window::start(true, true);
        assert!(!window.is_open(), "launched at login: the menu bar item alone");
        assert_eq!(steps, [Step::Dock(false)], "and no Dock icon");
        let (window, _) = Window::start(true, false);
        assert!(window.is_open(), "with nothing to bring it back, it shows");
    }

    #[test]
    fn closing_hides_and_opening_shows() {
        let (mut window, _) = Window::start(false, true);
        assert_eq!(window.on(Event::Close), Some(vec![Step::Hide, Step::Dock(false)]), "hidden, out of the Dock, still running");
        assert!(!window.is_open());
        assert_eq!(window.on(Event::Close), Some(Vec::new()), "hidden already");
        assert_eq!(window.on(Event::Open), Some(vec![Step::Dock(true), Step::Show]), "into the Dock first, then in front");
        assert!(window.is_open());
        assert_eq!(window.on(Event::Open), Some(vec![Step::Dock(true), Step::Show]), "open already: brought to the front");
        window.on(Event::Close);
        assert_eq!(window.on(Event::Reopen), Some(vec![Step::Dock(true), Step::Show]), "opened again from Finder or the Dock");
    }

    #[test]
    fn at_login_the_menu_bar_brings_it_back() {
        let (mut window, _) = Window::start(true, true);
        assert_eq!(window.on(Event::Close), Some(Vec::new()));
        assert_eq!(window.on(Event::Open), Some(vec![Step::Dock(true), Step::Show]));
    }

    // A PC's tray keeps the app running only while its host is linked: a close then hides the window, and otherwise quits, as before.
    #[test]
    fn a_pcs_close_hides_only_while_its_host_is_linked() {
        let (mut window, _) = Window::start(false, true);
        assert_eq!(window.on_while(Event::Close, false), None, "not linked: the window closes, and the app with it");
        assert!(window.is_open());
        assert_eq!(window.on_while(Event::Close, true), Some(vec![Step::Hide, Step::Dock(false)]), "linked: hidden in the tray");
        assert_eq!(window.on_while(Event::Open, false), Some(vec![Step::Dock(true), Step::Show]), "the tray's Open shows it whatever the link");
        let (mut window, _) = Window::start(false, false);
        assert_eq!(window.on_while(Event::Close, true), None, "with no tray, linked or not, a close quits");
        let (mut window, _) = Window::start(true, true);
        assert!(!window.is_open(), "launched at login: in the tray");
        assert_eq!(window.on_while(Event::Open, false), Some(vec![Step::Dock(true), Step::Show]));
    }

    #[test]
    fn without_a_menu_bar_item_closing_quits() {
        let (mut window, steps) = Window::start(false, false);
        assert_eq!(steps, [Step::Dock(true)]);
        assert_eq!(window.on(Event::Close), None, "the window closes, and the app with it");
        assert_eq!(window.on(Event::Reopen), Some(vec![Step::Dock(true), Step::Show]));
    }

    const LIGHT_CANVAS: Color = Color(0xff, 0xff, 0xff, 255);
    const DARK_CANVAS: Color = Color(0x0b, 0x0b, 0x0c, 255);

    fn never() -> bool {
        unreachable!("the system's light or dark is read on a PC alone")
    }

    #[test]
    fn a_tint_is_a_six_digit_hex_colour_and_nothing_else() {
        assert_eq!(parse_tint("#23211e"), Some(Some(Color(0x23, 0x21, 0x1e, 255))));
        assert_eq!(parse_tint("#FFFFFF"), Some(Some(LIGHT_CANVAS)));
        assert_eq!(parse_tint(""), Some(None), "empty gives the system's colour back");
        for bad in ["#", "23211e", "#23211", "#23211e0", "#23211g", "#+3211e", "red", "rgb(1,2,3)", "#２３２１１ｅ"] {
            assert_eq!(parse_tint(bad), None, "{bad:?}");
        }
    }

    // The page's own cases (`tint.test.ts`), and the line between: grey 0x80 is just past the middle, 0x7f just short of it.
    #[test]
    fn light_and_dark_are_told_apart_as_the_page_tells_them() {
        for light in ["#FFFFFF", "#EAE5E0", "#808080", "#00FF00"] {
            assert!(parse_tint(light).flatten().is_some_and(is_light), "{light}");
        }
        for dark in ["#0B0B0C", "#23211e", "#7F7F7F", "#FF0000", "#0000FF"] {
            assert!(parse_tint(dark).flatten().is_some_and(|colour| !is_light(colour)), "{dark}");
        }
    }

    #[test]
    fn each_system_does_its_own() {
        let dark = Some(Color(0x23, 0x21, 0x1e, 255));
        assert_eq!(tinted(Tinting::Colour, "#23211e", never), Ok(Tinted { colour: dark, frame: None }), "a Mac: the window's colour alone");
        assert_eq!(tinted(Tinting::Colour, "", never), Ok(Tinted { colour: None, frame: None }), "and the system's back");
        assert_eq!(
            tinted(Tinting::ColourAndFrame, "#23211e", || false),
            Ok(Tinted { colour: dark, frame: Some(Frame { dark: true, caption: dark }) }),
            "a PC: the colour, and the frame dark with its caption in it"
        );
        assert_eq!(
            tinted(Tinting::ColourAndFrame, "", || false),
            Ok(Tinted { colour: None, frame: Some(Frame { dark: true, caption: None }) }),
            "no colour under a light Windows: the app is dark, in Windows' own dark caption"
        );
        for color in ["#23211e", "", "red"] {
            assert_eq!(tinted(Tinting::Unsupported, color, never), Err(json!({"supported": false})), "Linux: {color:?}");
        }
        for tinting in [Tinting::Colour, Tinting::ColourAndFrame] {
            for bad in ["red", "#12", "#12345g", "rgb(1,2,3)"] {
                assert_eq!(tinted(tinting, bad, never), Err(json!({"supported": true, "ok": false, "code": "invalid"})), "{tinting:?} {bad:?}");
            }
        }
        let here = if cfg!(target_os = "macos") {
            Tinting::Colour
        } else if cfg!(target_os = "windows") {
            Tinting::ColourAndFrame
        } else {
            Tinting::Unsupported
        };
        assert_eq!(super::TINTING, here);
    }

    // What the page sends (`core/desktop/tint.ts`): its colour when the colour's light or dark is the system's, else the empty string.
    fn sent(app: Color, system_dark: bool) -> String {
        if is_light(app) == system_dark { String::new() } else { format!("#{:02x}{:02x}{:02x}", app.0, app.1, app.2) }
    }

    #[test]
    fn a_pcs_frame_follows_the_apps_light_or_dark_whatever_windows_is() {
        for (app, app_dark) in [(LIGHT_CANVAS, false), (DARK_CANVAS, true), (Color(0xea, 0xe5, 0xe0, 255), false), (Color(0x23, 0x21, 0x1e, 255), true)] {
            for system_dark in [false, true] {
                let color = sent(app, system_dark);
                let frame = tinted(Tinting::ColourAndFrame, &color, || system_dark).ok().and_then(|tinted| tinted.frame).expect("a PC's frame");
                assert_eq!(frame.dark, app_dark, "{app:?} under a {} Windows", if system_dark { "dark" } else { "light" });
                let agrees = app_dark == system_dark;
                assert_eq!(frame.caption, agrees.then_some(app), "the page's colour as the caption only when the page gave it");
            }
        }
    }
}
