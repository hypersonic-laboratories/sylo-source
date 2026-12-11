//! The window's size, place and screen state, kept as they change and put back before the window first shows, so a restart (an update, a new
//! build, a relaunch after a crash) opens it as it was. The frame is saved a moment after the last move or resize, not only on quit, which an
//! installer's relaunch or a kill never reaches. A maximized or full-screen window keeps the frame it had before, so leaving that state returns
//! to it. A frame no display shows any more (a monitor unplugged) is brought back onto one.
//!
//! The pure parts (`State`, `merge`, `place`) are tested on every system; `restore`, `watch` and `save_now` apply them to the window `main`.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewWindow, WebviewWindowBuilder, WindowEvent};

/// The window described in tauri.conf.json: its label, and the least size it keeps.
const LABEL: &str = "main";
const MIN: (f64, f64) = (400.0, 600.0);
/// How long after the last move or resize the frame is written.
const QUIET: Duration = Duration::from_millis(500);
/// Least part of the frame, in physical pixels, a display must show for the frame to count as visible there.
const VISIBLE: (i64, i64) = (120, 60);

/// What is kept: the frame the window has when it is neither maximized nor full screen (its outer position in physical pixels and its content
/// size in logical ones, so a different scale still gives the same size on screen), and whether it was maximized or full screen.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct State {
    pub x: i32,
    pub y: i32,
    pub width: f64,
    pub height: f64,
    pub maximized: bool,
    pub fullscreen: bool,
}

/// What the window shows now.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Seen {
    pub frame: (i32, i32, f64, f64),
    pub maximized: bool,
    pub fullscreen: bool,
    pub minimized: bool,
}

/// A display, in physical pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Display {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

/// Where the window opens.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Placement {
    pub width: f64,
    pub height: f64,
    /// `None` leaves the window centred, as tauri.conf.json describes it.
    pub position: Option<(i32, i32)>,
    pub maximized: bool,
    pub fullscreen: bool,
}

/// A saved file's state, when it holds one that makes sense.
pub fn parse(saved: &str) -> Option<State> {
    let state: State = serde_json::from_str(saved).ok()?;
    (state.width.is_finite() && state.height.is_finite() && state.width >= MIN.0 && state.height >= MIN.1 && state.width < 20000.0 && state.height < 20000.0)
        .then_some(state)
}

/// The state after the window shows `seen`: a maximized, full-screen or minimized window keeps the frame it had, and a minimized one its flags too.
pub fn merge(kept: Option<State>, seen: Seen) -> Option<State> {
    if seen.minimized {
        return kept;
    }
    let flags = (seen.maximized, seen.fullscreen);
    if flags.0 || flags.1 {
        let base = kept.unwrap_or(State { x: seen.frame.0, y: seen.frame.1, width: seen.frame.2, height: seen.frame.3, maximized: false, fullscreen: false });
        return Some(State { maximized: flags.0, fullscreen: flags.1, ..base });
    }
    let (x, y, width, height) = seen.frame;
    Some(State { x, y, width, height, maximized: false, fullscreen: false })
}

fn overlap(low: i64, high: i64, other_low: i64, other_high: i64) -> i64 {
    (high.min(other_high) - low.max(other_low)).max(0)
}

/// Where `state` opens given the displays now: on the display that shows most of it, no bigger than that display and inside it; centred when no
/// display shows enough of it to find it.
pub fn place(state: State, displays: &[Display]) -> Placement {
    let size = |width: f64, height: f64| (width.max(MIN.0), height.max(MIN.1));
    let (width, height) = size(state.width, state.height);
    let centred = Placement { width, height, position: None, maximized: state.maximized, fullscreen: state.fullscreen };
    if displays.is_empty() {
        return centred;
    }
    // The scale of the display holding the frame's corner (the first display when none does) turns its logical size into pixels.
    let holds = |display: &Display| {
        let (x, y) = (i64::from(state.x), i64::from(state.y));
        x >= i64::from(display.x)
            && x < i64::from(display.x) + i64::from(display.width)
            && y >= i64::from(display.y)
            && y < i64::from(display.y) + i64::from(display.height)
    };
    let scale = displays.iter().find(|display| holds(display)).unwrap_or(&displays[0]).scale.max(0.5);
    let (pixels_wide, pixels_high) = ((width * scale).round() as i64, (height * scale).round() as i64);
    let shown = |display: &Display| {
        let wide = overlap(i64::from(state.x), i64::from(state.x) + pixels_wide, i64::from(display.x), i64::from(display.x) + i64::from(display.width));
        let high = overlap(i64::from(state.y), i64::from(state.y) + pixels_high, i64::from(display.y), i64::from(display.y) + i64::from(display.height));
        (wide, high)
    };
    let best = displays.iter().max_by_key(|display| {
        let (wide, high) = shown(display);
        wide * high
    });
    let Some(display) = best.filter(|display| {
        let (wide, high) = shown(display);
        wide >= VISIBLE.0.min(pixels_wide) && high >= VISIBLE.1.min(pixels_high)
    }) else {
        return centred;
    };
    // No bigger than the display, in logical pixels, and never under the least size.
    let (width, height) = size(width.min(f64::from(display.width) / display.scale.max(0.5)), height.min(f64::from(display.height) / display.scale.max(0.5)));
    let (pixels_wide, pixels_high) = ((width * display.scale.max(0.5)).round() as i64, (height * display.scale.max(0.5)).round() as i64);
    let fit = |at: i32, start: i32, length: u32, extent: i64| {
        let (start, end) = (i64::from(start), i64::from(start) + i64::from(length));
        i32::try_from(i64::from(at).min(end - extent).max(start)).unwrap_or(0)
    };
    let position = (fit(state.x, display.x, display.width, pixels_wide), fit(state.y, display.y, display.height, pixels_high));
    Placement { width, height, position: Some(position), maximized: state.maximized, fullscreen: state.fullscreen }
}

fn file(handle: &AppHandle) -> Option<PathBuf> {
    handle.path().app_data_dir().ok().map(|dir| dir.join("window-state.json"))
}

fn read(handle: &AppHandle) -> Option<State> {
    parse(&std::fs::read_to_string(file(handle)?).ok()?)
}

fn displays(handle: &AppHandle) -> Vec<Display> {
    handle
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|monitor| Display {
            x: monitor.position().x,
            y: monitor.position().y,
            width: monitor.size().width,
            height: monitor.size().height,
            scale: monitor.scale_factor(),
        })
        .collect()
}

/// The saved frame, placed on the displays there are now; `None` when nothing is saved.
pub fn saved(handle: &AppHandle) -> Option<Placement> {
    read(handle).map(|state| place(state, &displays(handle)))
}

/// The window's builder with the saved size, maximized and full-screen state in it (the place follows `put`, once the window exists).
pub fn sized<'a>(builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>, placement: Option<Placement>) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let Some(placement) = placement else { return builder };
    builder.inner_size(placement.width, placement.height).maximized(placement.maximized).fullscreen(placement.fullscreen)
}

/// Puts the still hidden window where it was; run before it shows, so it never jumps.
pub fn put(window: &WebviewWindow, placement: Option<Placement>) {
    if let Some((x, y)) = placement.and_then(|placement| placement.position) {
        let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    }
}

fn seen(window: &WebviewWindow) -> Option<Seen> {
    let (position, size, scale) = (window.outer_position().ok()?, window.inner_size().ok()?, window.scale_factor().ok()?);
    Some(Seen {
        frame: (position.x, position.y, f64::from(size.width) / scale, f64::from(size.height) / scale),
        maximized: window.is_maximized().unwrap_or(false),
        fullscreen: window.is_fullscreen().unwrap_or(false),
        minimized: window.is_minimized().unwrap_or(false),
    })
}

/// Writes what the window shows now, at once.
pub fn save_now(handle: &AppHandle) {
    let (Some(window), Some(file)) = (handle.get_webview_window(LABEL), file(handle)) else { return };
    let Some(now) = seen(&window) else { return };
    let kept = std::fs::read_to_string(&file).ok().and_then(|saved| parse(&saved));
    let Some(next) = merge(kept, now) else { return };
    if kept == Some(next) {
        return;
    }
    let Ok(text) = serde_json::to_string(&next) else { return };
    if let Some(folder) = file.parent() {
        let _ = std::fs::create_dir_all(folder);
    }
    // Written beside it and renamed over it, so a quit in the middle leaves the last whole file.
    let part = file.with_extension("json.part");
    if std::fs::write(&part, text).is_ok() {
        let _ = std::fs::rename(&part, &file);
    }
}

static LATEST: AtomicU64 = AtomicU64::new(0);

/// Watches the window's events: a move or a resize writes the frame once it has been quiet a moment, a close request writes it now.
pub fn watch(handle: &AppHandle, label: &str, event: &WindowEvent) {
    if label != LABEL {
        return;
    }
    match event {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            let ticket = LATEST.fetch_add(1, Ordering::SeqCst) + 1;
            let handle = handle.clone();
            std::thread::spawn(move || {
                std::thread::sleep(QUIET);
                if LATEST.load(Ordering::SeqCst) == ticket {
                    save_now(&handle);
                }
            });
        }
        WindowEvent::CloseRequested { .. } => save_now(handle),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAC: Display = Display { x: 0, y: 0, width: 3024, height: 1964, scale: 2.0 };
    const SIDE: Display = Display { x: 3024, y: 0, width: 1920, height: 1080, scale: 1.0 };

    fn state(x: i32, y: i32, width: f64, height: f64) -> State {
        State { x, y, width, height, maximized: false, fullscreen: false }
    }

    #[test]
    fn a_saved_state_reads_back_and_junk_does_not() {
        let kept = State { maximized: true, ..state(10, 20, 900.0, 700.0) };
        assert_eq!(parse(&serde_json::to_string(&kept).expect("json")), Some(kept));
        assert_eq!(parse("junk"), None);
        assert_eq!(parse(""), None);
        assert_eq!(parse(r#"{"x":0,"y":0,"width":10.0,"height":10.0,"maximized":false,"fullscreen":false}"#), None, "under the least size");
    }

    #[test]
    fn a_resize_is_kept_and_a_maximized_window_keeps_the_frame_it_left() {
        let before = state(100, 80, 1000.0, 700.0);
        let resized = Seen { frame: (120, 90, 1100.0, 760.0), maximized: false, fullscreen: false, minimized: false };
        assert_eq!(merge(Some(before), resized), Some(state(120, 90, 1100.0, 760.0)));
        let maximized = Seen { frame: (0, 0, 1512.0, 900.0), maximized: true, ..resized };
        assert_eq!(merge(Some(before), maximized), Some(State { maximized: true, ..before }));
        let full = Seen { fullscreen: true, maximized: false, ..maximized };
        assert_eq!(merge(Some(before), full), Some(State { fullscreen: true, ..before }));
        let minimized = Seen { minimized: true, ..resized };
        assert_eq!(merge(Some(before), minimized), Some(before), "minimizing changes nothing");
        assert_eq!(merge(None, maximized).map(|kept| kept.maximized), Some(true));
    }

    #[test]
    fn a_frame_on_a_display_that_is_still_there_opens_exactly_there() {
        let at = place(state(200, 160, 1280.0, 840.0), &[MAC, SIDE]);
        assert_eq!(at.position, Some((200, 160)));
        assert_eq!((at.width, at.height), (1280.0, 840.0));
        let beside = place(state(3100, 100, 1000.0, 700.0), &[MAC, SIDE]);
        assert_eq!(beside.position, Some((3100, 100)));
    }

    #[test]
    fn a_frame_whose_display_is_gone_is_centred_and_a_partly_hidden_one_is_pulled_in() {
        let gone = place(state(3100, 100, 1000.0, 700.0), &[MAC]);
        assert_eq!(gone.position, None, "no display shows it: centred, same size");
        assert_eq!((gone.width, gone.height), (1000.0, 700.0));
        let edge = place(state(2800, 1500, 1280.0, 840.0), &[MAC]);
        let (x, y) = edge.position.expect("a place");
        assert!(x + 2560 <= 3024 && y + 1680 <= 1964, "inside the display: {x},{y}");
    }

    #[test]
    fn a_frame_bigger_than_its_display_is_shrunk_to_it_and_never_below_the_least() {
        let big = place(state(3024, 0, 3000.0, 2000.0), &[MAC, SIDE]);
        assert_eq!((big.width, big.height), (1920.0, 1080.0));
        assert_eq!(big.position, Some((3024, 0)));
        let small = place(state(0, 0, 400.0, 600.0), &[MAC]);
        assert_eq!((small.width, small.height), (400.0, 600.0));
        assert_eq!(place(state(5, 5, 900.0, 700.0), &[]).position, None);
    }

    #[test]
    fn the_flags_come_back_with_the_frame() {
        let kept = State { maximized: true, ..state(10, 10, 900.0, 700.0) };
        let back = place(kept, &[MAC]);
        assert!(back.maximized && !back.fullscreen);
    }

    #[test]
    fn the_app_restores_the_frame_before_showing_and_watches_it_change() {
        let main = include_str!("main.rs");
        for wired in [
            "window_state::saved(app.handle())",
            "window_state::sized(",
            "window_state::put(&main, placement)",
            "window_state::watch(shown.app_handle(), shown.label(), event)",
            "window_state::save_now(handle)",
        ] {
            assert!(main.contains(wired), "main.rs lacks {wired}");
        }
        let put = main.find("window_state::put(&main").expect("put");
        let open = main.find("window::open(&main").expect("open");
        assert!(put < open, "the place is set before the window shows");
    }
}
