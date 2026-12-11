//! What this PC actually tells a process with no window that shows, written down with the time of each, so a person can sleep and wake it, unplug it, and
//! sign out during a run and read what came. Run by hand, from the person's own terminal, in `apps/desktop/src-tauri`:
//! `cargo test --frozen --lib home::agent::windows::tests::power_events -- --ignored --nocapture`. It lasts five minutes unless `SYLO_TEST_POWER_MINUTES` says
//! otherwise, and also writes to `target/home-power-events.log`, as a sign-out or a shutdown ends it before a terminal could show anything.
//!
//! Each line is the milliseconds since the epoch and what came, and:
//!
//! - `suspend` is held for 10 seconds, ticking each quarter second, as the agent holds one for a runtime's answer. How long the ticks go on says how long this
//!   PC really waits for a callback before it sleeps;
//! - `gap` is a second's look that took much longer, the time the PC was asleep;
//! - `display` and `power source` are the notices a window would get, for comparing with the slow look that `home::power` makes (`mains`);
//! - `console` and `session` are what reach it at a sign-out or a shutdown (`agent::windows` says what to expect: `session` only).

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::fs::File;
use std::io::Write as _;
use std::path::Path;
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use windows::Win32::Foundation::{ERROR_SUCCESS, HANDLE, HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Console::SetConsoleCtrlHandler;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Power::{
    DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS, GetSystemPowerStatus, POWERBROADCAST_SETTING, PowerRegisterSuspendResumeNotification, PowerSettingRegisterNotification,
    SYSTEM_POWER_STATUS,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DEVICE_NOTIFY_CALLBACK, DefWindowProcW, DispatchMessageW, GetMessageW, MSG, PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMESUSPEND, PBT_APMSUSPEND,
    RegisterClassExW, WINDOW_EX_STYLE, WM_CLOSE, WM_ENDSESSION, WM_POWERBROADCAST, WM_QUERYENDSESSION, WNDCLASSEXW, WS_OVERLAPPED,
};
use windows::core::{BOOL, GUID, w};

/// winnt.h's GUID_ACDC_POWER_SOURCE: 0 mains, 1 battery, 2 short-term (a UPS).
const POWER_SOURCE: GUID = GUID::from_u128(0x5d3e_9a59_e9d5_4b00_a6bd_ff34_ff51_6548);
/// winnt.h's GUID_CONSOLE_DISPLAY_STATE: 0 off, 1 on, 2 dimmed.
const DISPLAY: GUID = GUID::from_u128(0x6fe6_9556_704a_47a0_8f24_c28d_936f_da47);
/// How long a suspend's callback holds it, and how often it says it still does.
const SUSPEND_HOLD: Duration = Duration::from_secs(10);
const SUSPEND_TICK: Duration = Duration::from_millis(250);

/// The file, for what the system calls with no way to carry it.
static WRITTEN: OnceLock<Mutex<File>> = OnceLock::new();

fn said(what: &str) {
    let at = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_millis());
    let line = format!("{at} {what}");
    println!("{line}");
    if let Some(file) = WRITTEN.get() {
        let mut file = file.lock().unwrap_or_else(PoisonError::into_inner);
        let _ = writeln!(file, "{line}");
        let _ = file.sync_all();
    }
}

unsafe extern "system" fn suspend_said(_: *const c_void, event: u32, _: *const c_void) -> u32 {
    match event {
        PBT_APMSUSPEND => {
            said("suspend: told");
            let began = Instant::now();
            while began.elapsed() < SUSPEND_HOLD {
                std::thread::sleep(SUSPEND_TICK);
                said(&format!("suspend: still held after {} ms", began.elapsed().as_millis()));
            }
            said("suspend: let go");
        }
        PBT_APMRESUMEAUTOMATIC => said("resume: automatic"),
        PBT_APMRESUMESUSPEND => said("resume: by a person"),
        other => said(&format!("suspend's notice: {other}")),
    }
    ERROR_SUCCESS.0
}

unsafe extern "system" fn setting_said(_: *const c_void, _: u32, setting: *const c_void) -> u32 {
    // SAFETY: for these registrations the system passes a POWERBROADCAST_SETTING, which holds at least one byte of data, alive for the call.
    let (guid, value) = unsafe {
        let setting = setting.cast::<POWERBROADCAST_SETTING>();
        ((*setting).PowerSetting, (*setting).Data[0])
    };
    let name = if guid == POWER_SOURCE {
        "power source"
    } else if guid == DISPLAY {
        "display"
    } else {
        "another setting"
    };
    said(&format!("{name}: {value}"));
    ERROR_SUCCESS.0
}

unsafe extern "system" fn console_said(kind: u32) -> BOOL {
    said(&format!("console: {kind}"));
    true.into()
}

unsafe extern "system" fn session_said(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match message {
        WM_QUERYENDSESSION => {
            said(&format!("session: may it end? {:#x}", lparam.0));
            LRESULT(1)
        }
        WM_ENDSESSION => {
            said(&format!("session: ends {} {:#x}", wparam.0, lparam.0));
            LRESULT(0)
        }
        WM_CLOSE => {
            said("session: close");
            LRESULT(0)
        }
        WM_POWERBROADCAST => {
            said(&format!("window's power notice: {}", wparam.0));
            LRESULT(1)
        }
        // SAFETY: what the system just called this window with, passed on unchanged.
        _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
    }
}

/// A window as the agent's, on a thread of its own that serves it for the rest of the run.
fn hold_a_window() {
    std::thread::spawn(|| {
        // SAFETY: no name asks for this program's own module.
        let module = unsafe { GetModuleHandleW(windows::core::PCWSTR::null()) }.expect("this program");
        let class = WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(session_said),
            hInstance: HINSTANCE(module.0),
            lpszClassName: w!("SyloHomePowerEvents"),
            ..Default::default()
        };
        // SAFETY: a class of the size it says, with a constant name and a procedure that lives as long as the process.
        assert_ne!(unsafe { RegisterClassExW(&raw const class) }, 0, "the class");
        // SAFETY: the class just registered, in this module, never shown.
        let made = unsafe {
            CreateWindowExW(WINDOW_EX_STYLE(0), w!("SyloHomePowerEvents"), w!("Sylo"), WS_OVERLAPPED, 0, 0, 0, 0, None, None, Some(HINSTANCE(module.0)), None)
        };
        said(if made.is_ok() { "session: a window holds" } else { "session: no window" });
        let mut message = MSG::default();
        // SAFETY: a place for each message, on the thread that made the window.
        while unsafe { GetMessageW(&raw mut message, None, 0, 0) }.0 > 0 {
            // SAFETY: the message just given.
            unsafe { DispatchMessageW(&raw const message) };
        }
    });
}

fn on_mains() -> Option<u8> {
    let mut status = SYSTEM_POWER_STATUS::default();
    // SAFETY: a place for the answer, alive for the call.
    unsafe { GetSystemPowerStatus(&raw mut status) }.ok().map(|()| status.ACLineStatus)
}

#[test]
#[ignore = "run by hand, by a person who sleeps and wakes this PC during it: it would interrupt anyone using it"]
fn power_events_are_written_down_while_a_person_sleeps_and_wakes_this_pc() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join("home-power-events.log");
    let _ = WRITTEN.set(Mutex::new(File::create(&path).expect("the file")));
    println!("also written to {}", path.display());
    let minutes = std::env::var("SYLO_TEST_POWER_MINUTES").ok().and_then(|minutes| minutes.parse::<u64>().ok()).unwrap_or(5);
    said(&format!("watching for {minutes} minutes: sleep and wake this PC now, unplug it if it can be, sign out if you like"));
    // SAFETY: a constant name; the module, if loaded, stays loaded.
    said(&format!("user32 loaded: {}", unsafe { GetModuleHandleW(w!("user32.dll")) }.is_ok()));
    said(&format!("mains: {:?} (1 mains, 0 battery, 255 unknown)", on_mains()));

    let suspend = Box::leak(Box::new(DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS { Callback: Some(suspend_said), Context: std::ptr::null_mut() }));
    let settings = Box::leak(Box::new(DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS { Callback: Some(setting_said), Context: std::ptr::null_mut() }));
    let mut registration = std::ptr::null_mut();
    // SAFETY: as `sleep::windows::watch`; never unregistered, as the run ends with the process.
    let registered =
        unsafe { PowerRegisterSuspendResumeNotification(DEVICE_NOTIFY_CALLBACK, HANDLE(std::ptr::from_mut(suspend).cast::<c_void>()), &raw mut registration) };
    said(&format!("suspend's notice registered: {}", registered == ERROR_SUCCESS));
    for (name, guid) in [("power source", &POWER_SOURCE), ("display", &DISPLAY)] {
        let mut registration = std::ptr::null_mut();
        // SAFETY: the same, for a setting's GUID the call reads.
        let registered = unsafe {
            PowerSettingRegisterNotification(
                std::ptr::from_ref(guid),
                DEVICE_NOTIFY_CALLBACK,
                HANDLE(std::ptr::from_mut(settings).cast::<c_void>()),
                &raw mut registration,
            )
        };
        said(&format!("{name}'s notice registered: {}", registered == ERROR_SUCCESS));
    }
    // SAFETY: a routine that lives as long as the process.
    let console = unsafe { SetConsoleCtrlHandler(Some(console_said), true) };
    said(&format!("console's handler set: {}", console.is_ok()));
    hold_a_window();

    let began = Instant::now();
    let (mut last, mut mains) = (Instant::now(), on_mains());
    while began.elapsed() < Duration::from_secs(minutes * 60) {
        std::thread::sleep(Duration::from_secs(1));
        if last.elapsed() > Duration::from_secs(3) {
            said(&format!("gap: {} ms since the last look", last.elapsed().as_millis()));
        }
        last = Instant::now();
        let now = on_mains();
        if now != mains {
            said(&format!("mains: {now:?}"));
            mains = now;
        }
    }
    said("done");
}
