//! The menu bar item on macOS, and the tray icon in Windows' notification area, through Tauri's tray: the shield glyph and its menu, kept to the
//! device host's state (`hands::menu_bar` says what each state shows, and what the menu holds). Its menu holds the status line, a line for where the
//! person's Sylo lives (Cloud, a computer's name, or This Computer; none while that is unknown), Open Sylo, Computer use settings… and Quit Sylo, and on
//! Windows Check for Updates… too, as a Windows app has no menu of its own to hold it. Pausing and resuming are on the window, not here. Where the host
//! couldn't start, the menu holds Open Sylo and Quit Sylo alone (and Check for Updates… on Windows). No tray is made on Linux, so it needs no app
//! indicator library at run time. The glyph has no words, so VoiceOver reads the item's label instead, its name and state ("Sylo, Working in Mail"),
//! kept to the state as the glyph is; on Windows the same words are its tooltip, which Narrator reads. A click on Windows' icon opens the window, as
//! that system's tray icons do, and the menu comes on a right click. Windows draws a tray icon as it is, so its glyph is black on a light taskbar and
//! white on a dark one, the taskbar's colour read again whenever the item is (within `REFRESH` of a change).

use std::sync::Arc;
use std::thread;
use std::time::Duration;

#[cfg(target_os = "macos")]
use objc2::msg_send;
#[cfg(target_os = "macos")]
use objc2::rc::Retained;
#[cfg(target_os = "macos")]
use objc2::runtime::AnyObject;
#[cfg(target_os = "macos")]
use objc2_foundation::NSString;

use tauri::image::Image;
use tauri::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Manager, Wry};

use crate::hands::commands::Hands;
use crate::hands::log;
use crate::hands::menu_bar::{self, GLYPH_PX, Glyph, Item, PLACE_AT, Shown, Tray};
use crate::window::{self, Event};

const STATUS: &str = "status";
const PLACE: &str = "place";
const OPEN: &str = "open";
const SETTINGS: &str = "settings";
const UPDATES: &str = "updates";
const QUIT: &str = "quit";
// How long the item waits for the host's state to move before reading it again anyway: an app's name can change without the state moving.
const REFRESH: Duration = Duration::from_secs(30);
/// What the page hears when the person picks Computer use settings…: a fixed event it listens for, and never text of the native side's.
const OPEN_SETTINGS: &str = r#"window.dispatchEvent(new CustomEvent("sylo:menu", { detail: "computer-use" }));"#;

/// Where this system's item lives.
#[cfg(target_os = "macos")]
const HERE: Tray = Tray::MenuBar;
#[cfg(not(target_os = "macos"))]
const HERE: Tray = Tray::Taskbar;

// The Mac's is a template, which macOS draws light or dark to suit the menu bar; Windows draws a tray icon as it is, so its follows the taskbar.
fn glyph(glyph: Glyph, light: bool) -> Image<'static> {
    let rgba = if HERE == Tray::MenuBar { menu_bar::draw(glyph) } else { menu_bar::draw_for_taskbar(glyph, light) };
    Image::new_owned(rgba, GLYPH_PX, GLYPH_PX)
}

/// Whether Windows' taskbar is light: the person's own choice of colour for Windows itself (Settings, Personalization, Colors), which is dark unless
/// they chose light or it can't be read.
#[cfg(target_os = "windows")]
#[allow(unsafe_code, reason = "the registry is a C interface")]
fn light_taskbar() -> bool {
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};
    use windows::core::w;
    let (mut light, mut size) = (0_u32, size_of::<u32>() as u32);
    // SAFETY: a key and a value name that are constants, and a place of the four bytes a DWORD takes, which the call writes no more than.
    let read = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"),
            w!("SystemUsesLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some((&raw mut light).cast()),
            Some(&raw mut size),
        )
    };
    read == ERROR_SUCCESS && light == 1
}

// The menu bar takes a template whatever its colour.
#[cfg(not(target_os = "windows"))]
const fn light_taskbar() -> bool {
    true
}

/// Makes the item, with the host the app holds, if any. False when the system wouldn't make one: then the window doesn't hide on close, as nothing
/// would bring it back.
pub fn make(handle: &AppHandle) -> bool {
    let hands = handle.try_state::<Arc<Hands>>().map(|hands| Arc::clone(hands.inner()));
    match build(handle, hands) {
        Ok(()) => true,
        Err(_) => {
            log::event("app.tray_unavailable", &[]);
            false
        }
    }
}

// The status line, the place line under it, and the menu that holds them: the place line comes and goes with what is known.
struct Parts {
    menu: Menu<Wry>,
    status: MenuItem<Wry>,
    place: MenuItem<Wry>,
}

fn build(handle: &AppHandle, hands: Option<Arc<Hands>>) -> tauri::Result<()> {
    let first = hands.as_ref().map(|hands| hands.glance());
    let shown = first.as_ref().map(|(_, glance)| menu_bar::shown(glance));
    let menu = Menu::new(handle)?;
    let status = MenuItem::with_id(handle, STATUS, shown.as_ref().map_or("", |shown| shown.status.as_str()), false, None::<&str>)?;
    let place = MenuItem::with_id(handle, PLACE, shown.as_ref().and_then(|shown| shown.place.as_deref()).unwrap_or_default(), false, None::<&str>)?;
    for item in menu_bar::items(HERE, shown.is_some()) {
        match item {
            Item::Status => menu.append(&status)?,
            Item::Line => menu.append(&PredefinedMenuItem::separator(handle)?)?,
            Item::Open => menu.append(&MenuItem::with_id(handle, OPEN, menu_bar::fixed("open"), true, None::<&str>)?)?,
            Item::Settings => menu.append(&MenuItem::with_id(handle, SETTINGS, menu_bar::fixed("settings"), true, None::<&str>)?)?,
            Item::Updates => menu.append(&MenuItem::with_id(handle, UPDATES, crate::hands::copy::template("menu.check_updates"), true, None::<&str>)?)?,
            Item::Quit => menu.append(&MenuItem::with_id(handle, QUIT, menu_bar::fixed("quit"), true, None::<&str>)?)?,
        }
    }
    if shown.as_ref().is_some_and(|shown| shown.place.is_some()) {
        menu.insert(&place, PLACE_AT)?;
    }
    let label = shown.as_ref().map_or_else(|| menu_bar::fixed("tooltip"), |shown| shown.label.clone());
    let light = light_taskbar();
    let builder = TrayIconBuilder::with_id("sylo")
        .icon(glyph(shown.as_ref().map_or(Glyph::Idle, |shown| shown.glyph), light))
        .icon_as_template(HERE == Tray::MenuBar)
        .tooltip(if HERE == Tray::MenuBar { menu_bar::fixed("tooltip") } else { label.clone() })
        .menu(&menu)
        .show_menu_on_left_click(HERE == Tray::MenuBar)
        .on_menu_event(move |handle, event| chosen(handle, &event));
    #[cfg(target_os = "windows")]
    let builder = builder.on_tray_icon_event(|tray, event| {
        use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
            window::on(tray.app_handle(), Event::Open);
        }
    });
    let tray = builder.build(handle)?;
    say(&tray, label);
    if let (Some(hands), Some((version, _)), Some(shown)) = (hands, first, shown) {
        let parts = Parts { menu, status, place };
        thread::spawn(move || follow(&hands, version, (shown, light), &tray, &parts));
    }
    Ok(())
}

// Keeps the item to the host's state, and Windows' to the taskbar's colour, for as long as the app runs. Tauri carries each change to the main thread
// itself.
fn follow(hands: &Hands, mut after: u64, (mut shown, mut light): (Shown, bool), tray: &TrayIcon<Wry>, parts: &Parts) {
    loop {
        hands.wait_moved(after, REFRESH);
        let (version, glance) = hands.glance();
        after = version;
        let now = menu_bar::shown(&glance);
        let light_now = light_taskbar();
        if now == shown && light_now == light {
            continue;
        }
        if now.glyph != shown.glyph || light_now != light {
            let _ = tray.set_icon_with_as_template(Some(glyph(now.glyph, light_now)), HERE == Tray::MenuBar);
            light = light_now;
        }
        let _ = parts.status.set_text(&now.status);
        match (&shown.place, &now.place) {
            (_, Some(words)) => {
                let _ = parts.place.set_text(words);
                if shown.place.is_none() {
                    let _ = parts.menu.insert(&parts.place, PLACE_AT);
                }
            }
            (Some(_), None) => {
                let _ = parts.menu.remove(&parts.place);
            }
            (None, None) => {}
        }
        if now.label != shown.label {
            say(tray, now.label.clone());
        }
        shown = now;
    }
}

// What VoiceOver reads for the item: the label of the status item's button, which Tauri's tray leaves unset. Set on the main thread, where
// Tauri runs this; a status item the system took away is left alone.
#[cfg(target_os = "macos")]
#[allow(unsafe_code, reason = "the status item's button is AppKit's, reached by its own messages")]
fn say(tray: &TrayIcon<Wry>, label: String) {
    let _ = tray.with_inner_tray_icon(move |inner| {
        let Some(item) = inner.ns_status_item() else {
            return;
        };
        // SAFETY: -[NSStatusItem button] takes nothing and gives the item's button, or nil; -[NSObject(NSAccessibility) setAccessibilityLabel:]
        // takes a string, which it copies. Both on the main thread, with objects alive through the calls.
        unsafe {
            let button: Option<Retained<AnyObject>> = msg_send![&*item, button];
            if let Some(button) = button {
                let _: () = msg_send![&*button, setAccessibilityLabel: &*NSString::from_str(&label)];
            }
        }
    });
}

// What Narrator reads for the icon, and what shows as the pointer rests on it: its tooltip.
#[cfg(not(target_os = "macos"))]
fn say(tray: &TrayIcon<Wry>, label: String) {
    let _ = tray.set_tooltip(Some(label));
}

// The person picked an item. Menu events come on the main thread.
fn chosen(handle: &AppHandle, event: &MenuEvent) {
    let tell = |what: &str| {
        window::on(handle, Event::Open);
        if let Some(window) = handle.get_webview_window("main") {
            let _ = window.eval(what);
        }
    };
    match event.id().as_ref() {
        OPEN => {
            window::on(handle, Event::Open);
        }
        SETTINGS => tell(OPEN_SETTINGS),
        // The same event the Mac's app menu item sends: the page asks the feed and shows the answer in Settings.
        UPDATES => tell(crate::updates::CHECK_EVENT),
        QUIT => handle.exit(0),
        _ => {}
    }
}
