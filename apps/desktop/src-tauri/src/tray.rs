//! The menu bar item on macOS, and the tray icon in Windows' notification area, through Tauri's tray: the shield glyph and its menu, kept to the
//! device host's state (`hands::menu_bar` says what each state shows, and what the menu holds). Its menu holds the status line, a line for where the
//! person's Sylo lives (Cloud, a computer's name, or This Computer; none while that is unknown), Open Sylo, Computer use settings… and Quit Sylo, and on
//! Windows Check for Updates… too, as a Windows app has no menu of its own to hold it. Pausing and resuming are on the window, not here. Where the host
//! couldn't start, the menu holds Open Sylo and Quit Sylo alone (and Check for Updates… on Windows). No tray is made on Linux, so it needs no app
//! indicator library at run time. The glyph has no words, so VoiceOver reads the item's label instead, its name and state ("Sylo, Working in Mail"),
//! kept to the state as the glyph is; on Windows the same words are its tooltip, which Narrator reads. A click on Windows' icon opens the window, as
//! that system's tray icons do, and the menu comes on a right click. Windows draws a tray icon as it is, so its glyph is black on a light taskbar and
//! white on a dark one, the taskbar's colour read again whenever the item is (within `REFRESH` of a change). A window on a server of the person's own
//! adds that server's line under the status lines, or first with a separator under it where the host couldn't start, and the same line after the
//! label (`shown_server`); with none, the item is exactly as above.

use std::sync::Arc;
use std::sync::mpsc::{self, Receiver, Sender};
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
use crate::shown_server::{self, Server};
use crate::window::{self, Event};

const STATUS: &str = "status";
const PLACE: &str = "place";
const SERVER: &str = "server";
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

// The status line, the place line under it, the server's line, and the menu that holds them: the place and server lines come and go with what is
// known, and where the host couldn't start, the server's line has a separator of its own under it.
struct Parts {
    menu: Menu<Wry>,
    status: MenuItem<Wry>,
    place: MenuItem<Wry>,
    server: MenuItem<Wry>,
    server_end: PredefinedMenuItem<Wry>,
}

/// What the item shows: the host's state (none where it couldn't start), the taskbar's colour, the server's line, and the label read for the glyph.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Drawn {
    host: Option<Shown>,
    light: bool,
    server: Option<String>,
    label: String,
}

impl Drawn {
    // The label is the host's ("Sylo, Ready"), or the bare name where it couldn't start, with the server's line after it when there is one.
    fn of(host: Option<Shown>, light: bool, server: Option<String>) -> Self {
        let label = host.as_ref().map_or_else(|| menu_bar::fixed("tooltip"), |host| host.label.clone());
        Self { label: shown_server::labelled(&label, server.as_deref()), host, light, server }
    }

    fn glyph(&self) -> Glyph {
        self.host.as_ref().map_or(Glyph::Idle, |host| host.glyph)
    }
}

/// Where the server's line goes: right under the status line and the place line where the host started, else first.
fn server_at(host: Option<&Shown>) -> usize {
    host.map_or(0, |host| PLACE_AT + usize::from(host.place.is_some()))
}

/// The word that wakes the item's writer: the host's state or the shown server moved, and it reads both afresh.
struct Wake(Sender<()>);

/// Tells the item the shown server moved (`shown_server::show`), from any thread: its writer draws it.
pub fn server_moved<R: tauri::Runtime>(handle: &AppHandle<R>) {
    if let Some(wake) = handle.try_state::<Wake>() {
        let _ = wake.0.send(());
    }
}

fn build(handle: &AppHandle, hands: Option<Arc<Hands>>) -> tauri::Result<()> {
    let first = hands.as_ref().map(|hands| hands.glance());
    let shown = first.as_ref().map(|(_, glance)| menu_bar::shown(glance));
    let menu = Menu::new(handle)?;
    let status = MenuItem::with_id(handle, STATUS, shown.as_ref().map_or("", |shown| shown.status.as_str()), false, None::<&str>)?;
    let place = MenuItem::with_id(handle, PLACE, shown.as_ref().and_then(|shown| shown.place.as_deref()).unwrap_or_default(), false, None::<&str>)?;
    let server = MenuItem::with_id(handle, SERVER, "", false, None::<&str>)?;
    let server_end = PredefinedMenuItem::separator(handle)?;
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
    let light = light_taskbar();
    let drawn = Drawn::of(shown.clone(), light, None);
    let label = drawn.label.clone();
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
    let parts = Parts { menu, status, place, server, server_end };
    let (wake, woken) = mpsc::channel();
    if let (Some(hands), Some((version, _))) = (hands.clone(), first) {
        let moved = wake.clone();
        thread::spawn(move || watch(&hands, version, &moved));
    }
    handle.manage(Wake(wake));
    let kept = handle.clone();
    thread::spawn(move || keep(&kept, hands.as_deref(), drawn, &tray, &parts, &woken));
    // The window is made after the item, so its page has said nothing yet; were it otherwise, its server is drawn at once.
    if shown_server::now(handle) != Server::None {
        server_moved(handle);
    }
    Ok(())
}

// Wakes the item's writer whenever the host's state moves, and at least every `REFRESH`.
fn watch(hands: &Hands, mut after: u64, moved: &Sender<()>) {
    loop {
        after = hands.wait_moved(after, REFRESH);
        if moved.send(()).is_err() {
            return;
        }
    }
}

// The item's one writer, for as long as the app runs: at each wake it reads the host's state, the taskbar's colour and the shown server, and changes
// what moved. Tauri carries each change to the main thread itself.
fn keep(handle: &AppHandle, hands: Option<&Hands>, mut drawn: Drawn, tray: &TrayIcon<Wry>, parts: &Parts, woken: &Receiver<()>) {
    while woken.recv().is_ok() {
        while woken.try_recv().is_ok() {}
        let host = hands.map(|hands| menu_bar::shown(&hands.glance().1));
        let now = Drawn::of(host, light_taskbar(), shown_server::line(&shown_server::now(handle)));
        if now != drawn {
            draw(tray, parts, &drawn, &now);
            drawn = now;
        }
    }
}

// Changes what moved from `was` to `now`. With no server, exactly what the item always changed: the glyph, the status line, the place line, the label.
fn draw(tray: &TrayIcon<Wry>, parts: &Parts, was: &Drawn, now: &Drawn) {
    if now.glyph() != was.glyph() || now.light != was.light {
        let _ = tray.set_icon_with_as_template(Some(glyph(now.glyph(), now.light)), HERE == Tray::MenuBar);
    }
    if let Some(host) = &now.host {
        let _ = parts.status.set_text(&host.status);
        let had = was.host.as_ref().is_some_and(|was| was.place.is_some());
        match &host.place {
            Some(words) => {
                let _ = parts.place.set_text(words);
                if !had {
                    let _ = parts.menu.insert(&parts.place, PLACE_AT);
                }
            }
            None if had => {
                let _ = parts.menu.remove(&parts.place);
            }
            None => {}
        }
    }
    // After the place line has moved, so the server's goes under it.
    let at = server_at(now.host.as_ref());
    match (&was.server, &now.server) {
        (None, Some(words)) => {
            let _ = parts.server.set_text(words);
            let _ = parts.menu.insert(&parts.server, at);
            if now.host.is_none() {
                let _ = parts.menu.insert(&parts.server_end, at + 1);
            }
        }
        (Some(old), Some(words)) if old != words => {
            let _ = parts.server.set_text(words);
        }
        (Some(_), None) => {
            let _ = parts.menu.remove(&parts.server);
            if now.host.is_none() {
                let _ = parts.menu.remove(&parts.server_end);
            }
        }
        _ => {}
    }
    if now.label != was.label {
        say(tray, now.label.clone());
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

#[cfg(test)]
mod tests {
    use super::{Drawn, HERE, server_at};
    use crate::hands::menu_bar::{self, Glance, Item, PLACE_AT, Place, Shown};
    use crate::shown_server::{self, Server};

    fn host(place: Place) -> Shown {
        menu_bar::shown(&Glance { linked: true, online: true, place, ..Glance::default() })
    }

    fn named() -> Option<String> {
        shown_server::line(&Server::Named { address: String::from("sylo.example.com"), group: String::from("K7MPQ") })
    }

    #[test]
    fn with_no_server_the_item_is_drawn_as_it_always_was() {
        for shown in [Some(host(Place::Cloud)), Some(host(Place::Unknown)), Some(menu_bar::shown(&Glance::default())), None] {
            let drawn = Drawn::of(shown.clone(), true, shown_server::line(&Server::None));
            let label = shown.as_ref().map_or_else(|| menu_bar::fixed("tooltip"), |shown| shown.label.clone());
            assert_eq!(drawn, Drawn { host: shown, light: true, server: None, label });
        }
        assert_eq!(Drawn::of(None, false, None).label, "Sylo", "the bare name, where the host couldn't start");
        assert_eq!(Drawn::of(Some(host(Place::Cloud)), false, None).label, "Sylo, Ready");
        // The item is built from that drawing, and a later one with no server changes only what it always changed.
        let source = include_str!("tray.rs").split("#[cfg(test)]").next().unwrap_or_default();
        assert!(source.contains("let drawn = Drawn::of(shown.clone(), light, None);\n    let label = drawn.label.clone();"));
        assert_eq!(source.matches("Drawn::of(").count(), 2, "the build's and the writer's");
    }

    #[test]
    fn a_server_follows_the_label() {
        assert_eq!(Drawn::of(Some(host(Place::Cloud)), true, named()).label, "Sylo, Ready · Your server: sylo.example.com · K7MPQ");
        assert_eq!(Drawn::of(None, true, named()).label, "Sylo · Your server: sylo.example.com · K7MPQ");
        assert_eq!(Drawn::of(None, true, shown_server::line(&Server::Unnamed)).label, "Sylo · Your server: its address can't be shown");
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Line {
        Item(Item),
        Place,
        Server,
        ServerEnd,
    }

    /// The menu as `build` makes it and `draw` changes it: the items, the place line at `PLACE_AT` while it is known, then the server's line.
    fn menu(host: Option<&Shown>) -> Vec<Line> {
        let mut lines: Vec<Line> = menu_bar::items(HERE, host.is_some()).into_iter().map(Line::Item).collect();
        if host.is_some_and(|host| host.place.is_some()) {
            lines.insert(PLACE_AT, Line::Place);
        }
        let at = server_at(host);
        lines.insert(at, Line::Server);
        if host.is_none() {
            lines.insert(at + 1, Line::ServerEnd);
        }
        lines
    }

    #[test]
    fn the_servers_line_goes_under_the_status_lines_or_first_with_a_separator_of_its_own() {
        use Item::{Line as Rule, Open, Status};
        let placed = host(Place::Cloud);
        let unplaced = host(Place::Unknown);
        assert_eq!(menu(Some(&placed))[..4], [Line::Item(Status), Line::Place, Line::Server, Line::Item(Rule)]);
        assert_eq!(menu(Some(&unplaced))[..3], [Line::Item(Status), Line::Server, Line::Item(Rule)]);
        assert_eq!(menu(None)[..3], [Line::Server, Line::ServerEnd, Line::Item(Open)], "where the host couldn't start");
        // The place line coming or going under a server's line leaves it where `server_at` says, as `draw` moves the place line first.
        let mut lines = menu(Some(&unplaced));
        lines.insert(PLACE_AT, Line::Place);
        assert_eq!(lines, menu(Some(&placed)));
        assert_eq!(lines.iter().position(|line| *line == Line::Server), Some(server_at(Some(&placed))));
        lines.retain(|line| *line != Line::Place);
        assert_eq!(lines, menu(Some(&unplaced)));
    }
}
