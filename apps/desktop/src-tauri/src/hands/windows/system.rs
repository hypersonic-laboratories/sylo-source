//! What Windows says of the machine, through Win32: the top-level windows and the apps that own them, the integrity a process runs at (and so
//! whether input can reach it), who is in front, whether the person is using the keyboard or mouse, and whether the screen is locked or showing
//! a secure desktop (the lock screen, a UAC prompt). Nothing here reads anything inside an app.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::mem::{offset_of, size_of};

use windows::Win32::Foundation::{CloseHandle, ERROR_SUCCESS, HANDLE, HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute};
use windows::Win32::Security::{
    GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TOKEN_ELEVATION, TOKEN_MANDATORY_LABEL, TOKEN_QUERY, TokenElevation, TokenIntegrityLevel,
};
use windows::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
use windows::Win32::Storage::Packaging::Appx::{APPLICATION_USER_MODEL_ID_MAX_LENGTH, GetApplicationUserModelId};
use windows::Win32::System::RemoteDesktop::{
    WTS_CURRENT_SESSION, WTS_SESSIONSTATE_UNLOCK, WTSFreeMemory, WTSINFOEX_LEVEL1_W, WTSINFOEXW, WTSQuerySessionInformationW, WTSSessionInfoEx,
};
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, DESKTOP_ACCESS_FLAGS, DESKTOP_CONTROL_FLAGS, GetUserObjectInformationW, OpenInputDesktop, UOI_NAME,
};
use windows::Win32::System::SystemInformation::GetTickCount;
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentProcessId, OpenProcess, OpenProcessToken, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::Win32::UI::HiDpi::{DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetThreadDpiAwarenessContext};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, GetLastInputInfo, LASTINPUTINFO};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GA_ROOT, GWL_EXSTYLE, GetAncestor, GetClassNameW, GetForegroundWindow, GetSystemMetrics, GetWindowLongPtrW, GetWindowRect, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SW_RESTORE,
    SetForegroundWindow, ShowWindow, WS_EX_TOOLWINDOW, WindowFromPoint,
};
use windows::core::{HSTRING, PWSTR};

use super::model::{self, Integrity, Owners, Rect, Running, Standing, app_id, app_name};

/// A top-level window of the person's, in z-order (the one in front first).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TopWindow {
    pub hwnd: isize,
    pub pid: u32,
    pub exe: String,
    pub title: String,
    pub bounds: Rect,
    pub minimized: bool,
}

fn handle(hwnd: isize) -> HWND {
    HWND(hwnd as *mut c_void)
}

/// While it lives, this thread is aware of each display's own scale (per monitor, v2), and when it ends the thread's own awareness is put
/// back. Every primitive that reads or posts a point holds one, so the pixels of UI Automation, of window rectangles, of `SendInput` and of a
/// capture are the screen's own on every display, whatever the process's awareness is (the app's manifest names none, and that is left alone).
pub struct PerMonitor(DPI_AWARENESS_CONTEXT);

impl PerMonitor {
    pub fn enter() -> Self {
        // SAFETY: a constant context; the call changes only this thread's awareness and gives the one it had, or null when it refused.
        Self(unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) })
    }
}

impl Drop for PerMonitor {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            // SAFETY: the context the thread had before `enter`, which the system gave and which stays valid for the process's life.
            unsafe { SetThreadDpiAwarenessContext(self.0) };
        }
    }
}

pub fn own_pid() -> u32 {
    // SAFETY: the call takes nothing and gives this process's id.
    unsafe { GetCurrentProcessId() }
}

// The full path of a process's program, or None for one that can't be opened (a protected process, another user's).
fn image_path(pid: u32) -> Option<String> {
    // SAFETY: a process id of any value; the call gives a handle this code closes below, or an error.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let mut buffer = vec![0_u16; 1024];
    let mut length = u32::try_from(buffer.len()).unwrap_or(1024);
    // SAFETY: a process handle alive through the call, a buffer of `length` units, and `length` to be set to what was written.
    let read = unsafe { QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &raw mut length) };
    // SAFETY: the handle this function opened, closed once.
    unsafe { CloseHandle(process).ok() };
    read.ok()?;
    buffer.truncate(length as usize);
    Some(String::from_utf16_lossy(&buffer))
}

/// The program of a running process, as its full path.
pub fn exe_of(pid: u32) -> Option<String> {
    image_path(pid)
}

/// A running program's full path (`exe_of`) as a canonical path by the names the disk holds, links followed, or as the system wrote it where its
/// file won't open now; `None` for a program on no drive letter.
pub fn canonical_program(exe: &str) -> Option<String> {
    let written = super::files::text_of_system(exe)?;
    Some(super::files::resolve(&written).unwrap_or(written))
}

/// The app user model id of a packaged app's process (`<family>!<app>`); `None` for a process of no package's app, or one that can't be opened.
pub fn app_model_id(pid: u32) -> Option<String> {
    // SAFETY: a process id of any value; the call gives a handle this code closes below, or an error.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let mut id = [0_u16; APPLICATION_USER_MODEL_ID_MAX_LENGTH as usize];
    let mut length = APPLICATION_USER_MODEL_ID_MAX_LENGTH;
    // SAFETY: a process handle alive through the call, a buffer of `length` units, the most an id takes, and `length` to be set to what it wrote.
    let read = unsafe { GetApplicationUserModelId(process, &raw mut length, Some(PWSTR(id.as_mut_ptr()))) };
    // SAFETY: the handle this function opened, closed once.
    unsafe { CloseHandle(process).ok() };
    if read != ERROR_SUCCESS {
        return None;
    }
    let end = id.iter().position(|&unit| unit == 0).unwrap_or(id.len());
    String::from_utf16(&id[..end]).ok().filter(|id| !id.is_empty())
}

fn cloaked(hwnd: HWND) -> bool {
    let mut value = 0_u32;
    // SAFETY: a window handle of any value, and room for the one 32-bit value the attribute is.
    let read = unsafe { DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&raw mut value).cast::<c_void>(), size_of::<u32>() as u32) };
    read.is_ok() && value != 0
}

fn title_of(hwnd: HWND) -> String {
    let mut buffer = [0_u16; 256];
    // SAFETY: a window handle of any value and a buffer of 256 units; the call gives how many it wrote.
    let length = unsafe { GetWindowTextW(hwnd, &mut buffer) };
    String::from_utf16_lossy(&buffer[..usize::try_from(length).unwrap_or(0).min(buffer.len())])
}

fn bounds_of(hwnd: HWND) -> Option<Rect> {
    let _aware = PerMonitor::enter();
    let mut rect = RECT::default();
    // SAFETY: a window handle of any value and room for one rectangle.
    unsafe { GetWindowRect(hwnd, &raw mut rect) }.ok()?;
    Some(Rect::from_edges(rect.left, rect.top, rect.right, rect.bottom))
}

unsafe extern "system" fn collect(hwnd: HWND, found: LPARAM) -> windows::core::BOOL {
    // SAFETY: `found` is the address of the `Vec` `top_windows` passed, alive and used by this thread alone through the call.
    let found = unsafe { &mut *(found.0 as *mut Vec<HWND>) };
    found.push(hwnd);
    true.into()
}

// The class a window was made with (`Progman`, `CabinetWClass`), or nothing when the system won't say.
fn class_of(hwnd: HWND) -> String {
    let mut buffer = [0_u16; 256];
    // SAFETY: a window handle of any value and a buffer of 256 units; the call gives how many it wrote.
    let length = unsafe { GetClassNameW(hwnd, &mut buffer) };
    String::from_utf16_lossy(&buffer[..usize::try_from(length).unwrap_or(0).min(buffer.len())])
}

// Whether a window of this class is the desktop, which Explorer draws under every app (`Progman`, titled "Program Manager", and `WorkerW`
// behind it): no app's window, so File Explorer runs only while a folder window shows, and no op brings the desktop forward.
fn is_desktop(class: &str) -> bool {
    class.eq_ignore_ascii_case("Progman") || class.eq_ignore_ascii_case("WorkerW")
}

/// The visible top-level windows of the person's apps, front first: no tool windows, nothing cloaked (a packaged app's hidden windows), nothing
/// without a title, not the desktop, and never one of this process's own.
pub fn top_windows() -> Vec<TopWindow> {
    let mut all: Vec<HWND> = Vec::new();
    // SAFETY: the callback only pushes onto the `Vec` whose address is passed, which outlives the call.
    unsafe { EnumWindows(Some(collect), LPARAM((&raw mut all) as isize)).ok() };
    let own = own_pid();
    let mut windows = Vec::new();
    for hwnd in all {
        // SAFETY: a window handle of any value; each call only reads.
        let visible = unsafe { IsWindowVisible(hwnd).as_bool() };
        if !visible || cloaked(hwnd) {
            continue;
        }
        // SAFETY: as above.
        let styles = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) };
        if styles as u32 & WS_EX_TOOLWINDOW.0 != 0 {
            continue;
        }
        let title = title_of(hwnd);
        if title.trim().is_empty() {
            continue;
        }
        if is_desktop(&class_of(hwnd)) {
            continue;
        }
        let mut pid = 0_u32;
        // SAFETY: a window handle of any value and room for the process id.
        unsafe { GetWindowThreadProcessId(hwnd, Some(&raw mut pid)) };
        if pid == 0 || pid == own {
            continue;
        }
        let (Some(exe), Some(bounds)) = (image_path(pid), bounds_of(hwnd)) else { continue };
        // SAFETY: a window handle of any value; the call only reads.
        let minimized = unsafe { IsIconic(hwnd).as_bool() };
        windows.push(TopWindow { hwnd: hwnd.0 as isize, pid, exe, title, bounds, minimized });
    }
    windows
}

/// The apps with a visible window, each once, in the order their frontmost window is.
pub fn running() -> Vec<Running> {
    let mut apps: Vec<Running> = Vec::new();
    for window in top_windows() {
        let id = app_id(&window.exe);
        if !apps.iter().any(|app| app.id == id) {
            apps.push(Running { name: app_name(&id), id, exe: window.exe, pid: window.pid });
        }
    }
    apps
}

/// The window to drive for an app: the one in front if it is the app's, else its frontmost visible one.
pub fn front_window_of(id: &str) -> Option<TopWindow> {
    let front = foreground().map(|(hwnd, _)| hwnd);
    let mut own: Vec<TopWindow> = top_windows().into_iter().filter(|window| app_id(&window.exe) == id).collect();
    let at = own.iter().position(|window| Some(window.hwnd) == front).unwrap_or(0);
    (!own.is_empty()).then(|| own.swap_remove(at))
}

/// The window in front, and the process it belongs to.
pub fn foreground() -> Option<(isize, u32)> {
    // SAFETY: the call takes nothing and gives a handle or null.
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0.is_null() {
        return None;
    }
    let mut pid = 0_u32;
    // SAFETY: a window handle and room for the process id.
    unsafe { GetWindowThreadProcessId(hwnd, Some(&raw mut pid)) };
    (pid != 0).then_some((hwnd.0 as isize, pid))
}

fn pid_of(hwnd: HWND) -> Option<u32> {
    let mut pid = 0_u32;
    // SAFETY: a window handle of any value and room for the process id.
    unsafe { GetWindowThreadProcessId(hwnd, Some(&raw mut pid)) };
    (pid != 0).then_some(pid)
}

// The deepest window under a point of the screen, and its top-level window: what a click there would reach.
fn windows_at(x: i32, y: i32) -> Option<(HWND, HWND)> {
    let _aware = PerMonitor::enter();
    // SAFETY: a point of any value; the call gives a handle or null.
    let hit = unsafe { WindowFromPoint(POINT { x, y }) };
    if hit.0.is_null() {
        return None;
    }
    // SAFETY: a window handle; the call gives its root window or null.
    let root = unsafe { GetAncestor(hit, GA_ROOT) };
    Some((hit, if root.0.is_null() { hit } else { root }))
}

/// The top-level window under a point of the screen, and its process: what a click there would reach.
pub fn window_at(x: i32, y: i32) -> Option<(isize, u32)> {
    let (_, root) = windows_at(x, y)?;
    pid_of(root).map(|pid| (root.0 as isize, pid))
}

/// The processes of the top-level window and of the deepest window under a point of the screen.
pub fn owners_at(x: i32, y: i32) -> Option<Owners> {
    let (hit, root) = windows_at(x, y)?;
    Some(Owners { top: pid_of(root)?, deepest: pid_of(hit)? })
}

/// Whether input must never reach a window of this process at a point: Sylo itself, a protected program (`model::protected`), a program that
/// can't be read (which may be either), or a process this host's input must not reach (`model::unreachable`).
pub fn barred(pid: u32) -> bool {
    pid == own_pid() || image_path(pid).is_none_or(|exe| model::protected(&app_id(&exe))) || model::unreachable(own_standing(), standing_of(pid)).is_some()
}

/// Why the hands must not run in this process at all, or `None` when they may (`model::refused_host`), for the host's wiring to ask before it
/// offers them and for a page to show: `model::HOST_ELEVATED` while Sylo runs elevated. Every target is refused meanwhile (`reachable`).
pub fn host_refusal() -> Option<&'static str> {
    model::refused_host(own_standing())
}

/// Where the window shows on the screen: its frame as the compositor draws it, without the invisible borders `GetWindowRect` counts, through
/// which what is behind it shows.
pub fn visible_frame(hwnd: isize) -> Option<Rect> {
    let _aware = PerMonitor::enter();
    let mut rect = RECT::default();
    // SAFETY: a window handle of any value, and room for the one rectangle the attribute is; the compositor gives it in physical pixels.
    unsafe { DwmGetWindowAttribute(handle(hwnd), DWMWA_EXTENDED_FRAME_BOUNDS, (&raw mut rect).cast::<c_void>(), size_of::<RECT>() as u32) }.ok()?;
    Some(Rect::from_edges(rect.left, rect.top, rect.right, rect.bottom)).filter(|frame| frame.visible())
}

/// The virtual desktop, every display together, in physical pixels.
pub fn desktop() -> Rect {
    let _aware = PerMonitor::enter();
    // SAFETY: the calls take a constant metric and give a number of pixels.
    unsafe {
        Rect {
            x: GetSystemMetrics(SM_XVIRTUALSCREEN),
            y: GetSystemMetrics(SM_YVIRTUALSCREEN),
            width: GetSystemMetrics(SM_CXVIRTUALSCREEN),
            height: GetSystemMetrics(SM_CYVIRTUALSCREEN),
        }
    }
}

/// What a program says it is in its version resource (`FileDescription`), the name Windows shows for it (`Google Chrome`); `None` for a
/// program that says nothing. Text the program wrote, so only ever shown, as `model::shown_name` takes it.
pub fn described(exe: &str) -> Option<String> {
    let path = HSTRING::from(exe);
    // SAFETY: a path the call reads; no handle is asked for.
    let size = unsafe { GetFileVersionInfoSizeW(&path, None) };
    // A version resource is a few kilobytes; one past a megabyte is not read.
    if size == 0 || size > 1 << 20 {
        return None;
    }
    // Four-byte units, as the resource's own structures are aligned.
    let mut block = vec![0_u32; (size as usize).div_ceil(4)];
    // SAFETY: a path, and a buffer of at least `size` bytes the call fills with the resource.
    unsafe { GetFileVersionInfoW(&path, None, size, block.as_mut_ptr().cast::<c_void>()) }.ok()?;
    // A value of the resource as UTF-16 units; the call gives a binary value's length in bytes and a string's in characters, which `units` turns
    // into a count of units.
    let value = |name: &str, units: fn(u32) -> usize| -> Option<&[u16]> {
        let mut found: *mut c_void = std::ptr::null_mut();
        let mut length = 0_u32;
        // SAFETY: the resource the call above filled, alive while `block` is, a name it reads, and room for a pointer into the resource and its
        // length; the pointer is used only while `block` lives.
        let read = unsafe { VerQueryValueW(block.as_ptr().cast::<c_void>(), &HSTRING::from(name), &raw mut found, &raw mut length) };
        let count = units(length);
        let (start, at) = (block.as_ptr().addr(), found.addr());
        // Only a value that lies inside the resource, at an address a unit may be read at, is read.
        let inside = at >= start && at % 2 == 0 && at.checked_add(count * 2).is_some_and(|end| end <= start + block.len() * 4);
        (read.as_bool() && count > 0 && inside).then(|| {
            // SAFETY: `count` UTF-16 units at an aligned address inside the buffer, checked just above, which outlives the slice.
            unsafe { std::slice::from_raw_parts(found.cast::<u16>(), count) }
        })
    };
    // The language and code page the strings are kept under, or else US English in Unicode.
    let translation = value("\\VarFileInfo\\Translation", |bytes| bytes as usize / 2)
        .filter(|units| units.len() >= 2)
        .map_or_else(|| String::from("040904b0"), |units| format!("{:04x}{:04x}", units[0], units[1]));
    let units = value(&format!("\\StringFileInfo\\{translation}\\FileDescription"), |characters| characters as usize)?;
    let text = &units[..units.iter().position(|unit| *unit == 0).unwrap_or(units.len())];
    Some(String::from_utf16_lossy(text))
}

/// Brings the window to the front, restoring it if it was minimized, and says whether it is in front when this returns. The person's
/// foreground lock is let through by a press of Alt, the one way a program that isn't in front is let to take it.
pub fn activate(hwnd: isize) -> bool {
    let window = handle(hwnd);
    // SAFETY: a window handle of any value; the call only reads.
    if unsafe { IsIconic(window).as_bool() } {
        // SAFETY: a window handle of any value and a constant command.
        unsafe { ShowWindow(window, SW_RESTORE).as_bool() };
    }
    for attempt in 0..2 {
        // SAFETY: a window handle of any value; the call asks the system to bring it to the front.
        let asked = unsafe { SetForegroundWindow(window).as_bool() };
        if asked && foreground().map(|(front, _)| front) == Some(hwnd) {
            return true;
        }
        if attempt == 0 {
            super::send::unlock_foreground();
        }
    }
    foreground().map(|(front, _)| front) == Some(hwnd)
}

fn token_standing(token: HANDLE) -> Standing {
    let mut elevation = TOKEN_ELEVATION::default();
    let mut returned = 0_u32;
    // SAFETY: a token handle alive through the call and room for the one elevation value it writes.
    let elevated = unsafe {
        GetTokenInformation(token, TokenElevation, Some((&raw mut elevation).cast::<c_void>()), size_of::<TOKEN_ELEVATION>() as u32, &raw mut returned)
    }
    .ok()
    .map(|()| elevation.TokenIsElevated != 0);
    let mut size = 0_u32;
    // SAFETY: the first call only asks how large the answer is, with no buffer, and is expected to fail for that.
    unsafe { GetTokenInformation(token, TokenIntegrityLevel, None, 0, &raw mut size).ok() };
    let mut integrity = None;
    if size as usize >= size_of::<TOKEN_MANDATORY_LABEL>() {
        // Eight-byte units, so the label's pointer is aligned.
        let mut buffer = vec![0_u64; (size as usize).div_ceil(8)];
        // SAFETY: a token handle alive through the call and a buffer of at least `size` bytes.
        let read = unsafe { GetTokenInformation(token, TokenIntegrityLevel, Some(buffer.as_mut_ptr().cast::<c_void>()), size, &raw mut size) };
        if read.is_ok() {
            // SAFETY: the buffer holds a TOKEN_MANDATORY_LABEL the call wrote, at an aligned address, with a SID that points inside the buffer.
            let label = unsafe { &*buffer.as_ptr().cast::<TOKEN_MANDATORY_LABEL>() };
            // SAFETY: the SID is the one the label holds, valid while the buffer is; the count is a byte the SID starts with.
            let count = unsafe { *GetSidSubAuthorityCount(label.Label.Sid) };
            if count > 0 {
                // SAFETY: the last sub-authority of that SID, which `count` says exists; it is the integrity level's RID.
                let rid = unsafe { *GetSidSubAuthority(label.Label.Sid, u32::from(count) - 1) };
                integrity = Some(Integrity::of_rid(rid));
            }
        }
    }
    Standing { integrity, elevated }
}

/// This process's own standing, which a target's is measured against.
pub fn own_standing() -> Standing {
    let mut token = HANDLE::default();
    // SAFETY: this process's pseudo-handle, a constant access and room for the token handle, which this code closes below.
    let opened = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw mut token) };
    if opened.is_err() {
        return Standing { integrity: None, elevated: None };
    }
    let standing = token_standing(token);
    // SAFETY: the token handle opened above, closed once.
    unsafe { CloseHandle(token).ok() };
    standing
}

/// A process's standing: its integrity level and whether its token is elevated. Unread (`None`) for a process that can't be opened, which
/// is how a process of a higher level or a protected one answers a program of a lower one.
pub fn standing_of(pid: u32) -> Standing {
    let unread = Standing { integrity: None, elevated: None };
    // SAFETY: a process id of any value; the call gives a handle this code closes below, or an error.
    let Ok(process) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }) else { return unread };
    let mut token = HANDLE::default();
    // SAFETY: a process handle alive through the call, a constant access and room for the token handle, closed below.
    let opened = unsafe { OpenProcessToken(process, TOKEN_QUERY, &raw mut token) };
    let standing = if opened.is_ok() {
        let standing = token_standing(token);
        // SAFETY: the token handle opened above, closed once.
        unsafe { CloseHandle(token).ok() };
        standing
    } else {
        unread
    };
    // SAFETY: the process handle opened above, closed once.
    unsafe { CloseHandle(process).ok() };
    standing
}

/// How long the keyboard and the mouse have been idle, in milliseconds: the time since the last input of anyone's, the host's own events
/// included (the caller discounts those). `None` when the system won't say.
pub fn idle_ms() -> Option<u64> {
    let mut info = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    // SAFETY: a LASTINPUTINFO with its size set, which the call fills.
    let read = unsafe { GetLastInputInfo(&raw mut info) };
    if !read.as_bool() {
        return None;
    }
    // SAFETY: the call takes nothing and gives the milliseconds since the system started, as a wrapping 32-bit count.
    let now = unsafe { GetTickCount() };
    Some(u64::from(now.wrapping_sub(info.dwTime)))
}

/// Whether the screen is locked or the input desktop is a secure one (the lock screen, a UAC prompt, Ctrl-Alt-Del). Both are asked, as each
/// misses what the other sees: while the lock screen stands the input desktop is still the person's own, and a UAC prompt locks no session.
pub fn locked() -> bool {
    session_locked() || on_secure_desktop()
}

// Whether Windows says this session is anything but unlocked. A session whose state can't be read counts as locked.
fn session_locked() -> bool {
    let mut buffer = PWSTR::null();
    let mut bytes = 0_u32;
    // SAFETY: this machine's server (none named) and this process's own session; the call gives a buffer this code frees below, and its size.
    let asked = unsafe { WTSQuerySessionInformationW(None, WTS_CURRENT_SESSION, WTSSessionInfoEx, &raw mut buffer, &raw mut bytes) };
    if buffer.is_null() {
        return true;
    }
    // SAFETY: the buffer the call gave, of the size it gave, read as bytes before it is freed below.
    let info = unsafe { std::slice::from_raw_parts(buffer.0.cast::<u8>(), usize::try_from(bytes).unwrap_or(0)) };
    let flags = asked.ok().and_then(|()| session_flags(info));
    // SAFETY: the buffer the call above gave, freed once, with nothing borrowed from it left.
    unsafe { WTSFreeMemory(buffer.0.cast::<c_void>()) };
    session_reads_locked(flags)
}

// The flags in what Windows gave of a session (a `WTSINFOEXW`): level 1's, and `None` for another level or for bytes too few to hold them.
fn session_flags(info: &[u8]) -> Option<i32> {
    let at = |offset: usize| info.get(offset..offset + 4).and_then(|four| four.try_into().ok()).map(i32::from_ne_bytes);
    let flags = offset_of!(WTSINFOEXW, Data) + offset_of!(WTSINFOEX_LEVEL1_W, SessionFlags);
    at(offset_of!(WTSINFOEXW, Level)).filter(|level| *level == 1).and_then(|_| at(flags))
}

// The session's flags as Windows gave them, `None` when they couldn't be read: only a plain "unlocked" is not locked.
fn session_reads_locked(flags: Option<i32>) -> bool {
    flags.and_then(|flags| u32::try_from(flags).ok()) != Some(WTS_SESSIONSTATE_UNLOCK)
}

// Whether the desktop that takes the person's input is not the one their apps are on, so nothing posted reaches an app. A desktop that can't be
// opened counts as a secure one.
fn on_secure_desktop() -> bool {
    // SAFETY: constant flags and access; the call gives a desktop handle this code closes below, or an error when the input desktop is a
    // secure one this process may not open.
    let Ok(desktop) = (unsafe { OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_ACCESS_FLAGS(0x0100)) }) else { return true };
    let mut name = [0_u16; 64];
    let mut needed = 0_u32;
    // SAFETY: the desktop handle opened above, a buffer of 64 units (128 bytes) and room for the length the call needs.
    let read = unsafe { GetUserObjectInformationW(HANDLE(desktop.0), UOI_NAME, Some(name.as_mut_ptr().cast::<c_void>()), 128, Some(&raw mut needed)) };
    // SAFETY: the desktop handle opened above, closed once.
    unsafe { CloseDesktop(desktop).ok() };
    if read.is_err() {
        return true;
    }
    let length = name.iter().position(|unit| *unit == 0).unwrap_or(name.len());
    !String::from_utf16_lossy(&name[..length]).eq_ignore_ascii_case("default")
}

/// Whether a key is down at this moment, by virtual key code, whoever pressed it.
pub fn key_down(vk: u16) -> bool {
    // SAFETY: a virtual key code of any value; the call only reads the keyboard's state.
    unsafe { GetAsyncKeyState(i32::from(vk)) as u16 & 0x8000 != 0 }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use windows::Win32::UI::HiDpi::{AreDpiAwarenessContextsEqual, DPI_AWARENESS_CONTEXT_UNAWARE, GetThreadDpiAwarenessContext};

    use super::*;

    fn thread_is(context: DPI_AWARENESS_CONTEXT) -> bool {
        // SAFETY: the calls take nothing and two contexts, and only read this thread's awareness.
        unsafe { AreDpiAwarenessContextsEqual(GetThreadDpiAwarenessContext(), context).as_bool() }
    }

    #[test]
    fn the_hands_work_aware_of_each_displays_scale_and_put_the_thread_back() {
        // SAFETY: changes only this test's own thread, and is put back at the end.
        let original = unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_UNAWARE) };
        {
            let _aware = PerMonitor::enter();
            assert!(thread_is(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2));
            {
                let _again = PerMonitor::enter();
            }
            assert!(thread_is(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2), "an inner scope puts back the outer one's");
        }
        assert!(thread_is(DPI_AWARENESS_CONTEXT_UNAWARE), "the thread's own awareness is back");
        // SAFETY: the context this thread had when the test began.
        unsafe { SetThreadDpiAwarenessContext(original) };
    }

    #[test]
    fn a_program_is_shown_by_the_name_it_gives_itself() {
        let root = std::env::var("SystemRoot").expect("SystemRoot");
        let name = described(&Path::new(&root).join("System32").join("cmd.exe").to_string_lossy()).expect("cmd.exe describes itself");
        assert!(!name.trim().is_empty() && !name.contains('\0'), "{name:?}");
        assert_eq!(model::shown_name(Some(&name), "cmd"), name.trim());
        assert_eq!(described(&Path::new(&root).join("System32").join("no-such-program.exe").to_string_lossy()), None);
    }

    // The desktop is Explorer's windows of the classes `Progman` and `WorkerW`, none of them an app's: the list of windows holds none, whatever
    // else of theirs would pass its other checks.
    #[test]
    fn the_desktop_is_no_apps_window() {
        assert!(is_desktop("Progman") && is_desktop("WorkerW") && is_desktop("progman"));
        assert!(!is_desktop("CabinetWClass") && !is_desktop("Chrome_WidgetWin_1") && !is_desktop("Shell_TrayWnd") && !is_desktop(""));
        let shown: Vec<String> = top_windows().into_iter().map(|window| class_of(handle(window.hwnd))).filter(|class| is_desktop(class)).collect();
        assert_eq!(shown, Vec::<String>::new());
        let mut all: Vec<HWND> = Vec::new();
        // SAFETY: the callback only pushes onto the `Vec` whose address is passed, which outlives the call.
        unsafe { EnumWindows(Some(collect), LPARAM((&raw mut all) as isize)).ok() };
        // SAFETY: a window handle of any value; each call only reads.
        let passes = |hwnd: HWND| unsafe {
            IsWindowVisible(hwnd).as_bool()
                && !cloaked(hwnd)
                && GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 == 0
                && !title_of(hwnd).trim().is_empty()
        };
        let kept_out = all.into_iter().filter(|hwnd| is_desktop(&class_of(*hwnd)) && passes(*hwnd)).count();
        println!("desktop windows that pass every other check of the list: {kept_out}");
        let code = include_str!("system.rs").split("#[cfg(test)]").next().expect("the module's code");
        let listed = code.split("pub fn top_windows(").nth(1).and_then(|rest| rest.split("\n}\n").next()).expect("top_windows");
        assert!(listed.contains("        if is_desktop(&class_of(hwnd)) {\n            continue;\n        }\n"), "{listed}");
    }

    // A process of no package's app has no app user model id, nor has one that can't be opened; a running program is named by the disk's
    // names, one on no drive letter by none, and one not there by its path as written.
    #[test]
    fn a_process_of_no_packages_app_has_no_app_model_id_and_a_program_its_canonical_path() {
        assert_eq!(app_model_id(own_pid()), None, "the test's own process");
        assert_eq!(app_model_id(0), None, "the idle process, which can't be opened");
        let own = exe_of(own_pid()).expect("this program");
        let canonical = canonical_program(&own.to_uppercase()).expect("on a drive letter");
        let found = std::fs::canonicalize(&own).expect("there");
        assert_eq!(Some(canonical), sylo_host_core::pc_paths::of_final(found.to_str().expect("a Unicode path")), "by the disk's names");
        assert_eq!(canonical_program(r"\\server\share\app.exe"), None);
        assert_eq!(canonical_program(r"C:\No Such Folder\app.exe"), Some(String::from("/C:/No Such Folder/app.exe")));
    }

    #[test]
    fn sylo_and_a_process_that_cant_be_read_are_barred() {
        assert!(barred(own_pid()), "this process");
        assert!(barred(0), "the idle process, which can't be opened");
        assert!(barred(u32::MAX - 3), "no such process");
    }

    // The windows on this desktop of the programs `model::protected` names.
    fn protected_windows() -> Vec<TopWindow> {
        top_windows().into_iter().filter(|window| model::protected(&app_id(&window.exe))).collect()
    }

    #[test]
    #[ignore = "by hand: needs KeePass 2, Windows Security, Settings or another protected program open on this desktop"]
    fn the_protected_programs_open_now_are_barred_everywhere() {
        let open = protected_windows();
        assert!(!open.is_empty(), "open a protected program first");
        for window in open {
            let id = app_id(&window.exe);
            assert!(barred(window.pid), "{id}");
            let (x, y) = window.bounds.middle();
            if let Some(owners) = owners_at(x, y).filter(|owners| owners.top == window.pid) {
                assert_eq!(model::reach_at(true, window.pid, Some(owners), &barred), Err(model::Unreached::Protected), "{id}");
            }
            println!("{id}: barred");
        }
    }

    #[test]
    #[ignore = "by hand: needs a program started as administrator (Notepad, Run as administrator) open on this desktop"]
    fn an_elevated_window_is_never_reached() {
        let ours = own_standing();
        let elevated: Vec<TopWindow> = top_windows()
            .into_iter()
            .filter(|window| {
                let theirs = standing_of(window.pid);
                theirs.elevated != Some(false) || theirs.integrity.is_none_or(|level| level >= Integrity::High)
            })
            .collect();
        assert!(!elevated.is_empty(), "start a program as administrator first");
        for window in elevated {
            assert!(model::unreachable(ours, standing_of(window.pid)).is_some(), "{}", app_id(&window.exe));
            assert!(barred(window.pid), "{}", app_id(&window.exe));
        }
    }

    #[test]
    fn only_a_session_windows_calls_unlocked_is_not_locked() {
        assert!(!session_reads_locked(Some(1)));
        // 0 is locked and -1 is Windows' "not known".
        for flags in [Some(0), Some(-1), Some(2), None] {
            assert!(session_reads_locked(flags), "{flags:?}");
        }
    }

    #[test]
    fn a_sessions_flags_are_read_only_from_a_whole_level_one_answer() {
        // As Windows lays it out: the level, four bytes of padding, the session's id, its state, then its flags.
        let answer = |level: i32, flags: i32| [level, 0, 7, 0, flags, 0].map(i32::to_ne_bytes).concat();
        for flags in [0, 1, -1] {
            assert_eq!(session_flags(&answer(1, flags)), Some(flags));
            assert_eq!(session_flags(&answer(1, flags)[..20]), Some(flags), "the flags are its last bytes read");
        }
        assert_eq!(session_flags(&answer(1, 1)[..19]), None, "a byte short of the flags");
        assert_eq!(session_flags(&answer(2, 1)), None, "another level");
        assert_eq!(session_flags(&[]), None);
        assert!(session_reads_locked(session_flags(&answer(1, 1)[..19])), "which counts as locked");
        assert!(!session_reads_locked(session_flags(&answer(1, 1))));
    }

    #[test]
    #[ignore = "by hand: run from a terminal started as administrator"]
    fn no_hands_while_this_process_runs_elevated() {
        assert_eq!(host_refusal(), Some(model::HOST_ELEVATED));
        assert_eq!(model::unreachable(own_standing(), standing_of(own_pid())), Some(model::HOST_ELEVATED));
    }
}
