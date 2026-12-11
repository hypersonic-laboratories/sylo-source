//! Zooming the whole window like a browser: Cmd or Ctrl with plus, minus and 0 (the numpad's too, and Cmd or Ctrl with = for plus), in steps from
//! 50% to 200%, kept across restarts in the app's data folder. On a Mac the View menu holds Zoom In, Zoom Out and Actual Size and owns the keys; on
//! Windows and Linux, which have no menu bar, a small script in the page sends the keys here (`zoom_key`). The page names no number: only a key,
//! which maps to a step, so the level is always one of `STEPS`.

use std::path::PathBuf;
use std::sync::Mutex;

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

/// The page's command here: `generate_handler!` below, build.rs's app manifest and capabilities/zoom.json name exactly this, which a test checks.
pub const COMMANDS: [&str; 1] = ["zoom_key"];

/// The levels, in percent, a browser's own steps.
pub const STEPS: [u32; 11] = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
pub const ACTUAL: u32 = 100;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Zoom {
    In,
    Out,
    Reset,
}

/// What a key press means, as the page's `KeyboardEvent` names it (`key` and `code`), when Cmd or Ctrl is held.
pub fn action_for(key: &str, code: &str) -> Option<Zoom> {
    match (code, key) {
        ("Equal" | "NumpadAdd", _) | (_, "+" | "=") => Some(Zoom::In),
        ("Minus" | "NumpadSubtract", _) | (_, "-" | "_") => Some(Zoom::Out),
        ("Digit0" | "Numpad0", _) | (_, "0") => Some(Zoom::Reset),
        _ => None,
    }
}

/// The level after `action` from `current`: the next step above or below it (from a level between steps too), never past either end.
pub fn step(current: u32, action: Zoom) -> u32 {
    match action {
        Zoom::Reset => ACTUAL,
        Zoom::In => STEPS.iter().copied().find(|&step| step > current).unwrap_or(STEPS[STEPS.len() - 1]),
        Zoom::Out => STEPS.iter().rev().copied().find(|&step| step < current).unwrap_or(STEPS[0]),
    }
}

/// A level read from the saved file: one of the steps, else the actual size.
pub fn parse(saved: &str) -> u32 {
    saved.trim().parse::<u32>().ok().filter(|level| STEPS.contains(level)).unwrap_or(ACTUAL)
}

struct Level {
    file: Option<PathBuf>,
    percent: Mutex<u32>,
}

fn file(handle: &AppHandle) -> Option<PathBuf> {
    handle.path().app_data_dir().ok().map(|dir| dir.join("zoom"))
}

/// Applies the saved level to the window, and keeps the state for the steps after it.
pub fn start(handle: &AppHandle) {
    let file = file(handle);
    let percent = file.as_deref().map_or(ACTUAL, load);
    handle.manage(Level { file, percent: Mutex::new(percent) });
    apply(handle, percent);
}

/// Applies the kept level again, as a page that has loaded may have dropped it.
pub fn reapply(handle: &AppHandle) {
    if let Some(level) = handle.try_state::<Level>() {
        apply(handle, *level.percent.lock().unwrap_or_else(std::sync::PoisonError::into_inner));
    }
}

fn apply(handle: &AppHandle, percent: u32) {
    if let Some(window) = handle.get_webview_window("main") {
        let _ = window.set_zoom(f64::from(percent) / 100.0);
    }
}

/// Steps the zoom, applies it and keeps it; the level now.
pub fn change(handle: &AppHandle, action: Zoom) -> Option<u32> {
    let level = handle.try_state::<Level>()?;
    let mut percent = level.percent.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let next = step(*percent, action);
    *percent = next;
    apply(handle, next);
    if let Some(file) = &level.file {
        save(file, next);
    }
    Some(next)
}

/// The level kept in `file`, the actual size when there is none.
pub fn load(file: &std::path::Path) -> u32 {
    std::fs::read_to_string(file).ok().map_or(ACTUAL, |saved| parse(&saved))
}

/// Keeps `percent` in `file`, whole or not at all: written beside it and moved over it.
pub fn save(file: &std::path::Path, percent: u32) {
    if let Some(parent) = file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let beside = file.with_extension("tmp");
    if std::fs::write(&beside, percent.to_string()).is_ok() {
        let _ = std::fs::rename(&beside, file);
    }
}

/// The script Windows and Linux run in the page: the keys go to `zoom_key`.
pub const SCRIPT: &str = r#"
window.addEventListener("keydown", (event) => {
  if (!event.ctrlKey || event.metaKey || event.altKey) return;
  const known = ["Equal", "NumpadAdd", "Minus", "NumpadSubtract", "Digit0", "Numpad0"].includes(event.code) || ["+", "=", "-", "_", "0"].includes(event.key);
  if (!known || !window.__TAURI_INTERNALS__) return;
  event.preventDefault();
  window.__TAURI_INTERNALS__.invoke("zoom_key", { key: event.key, code: event.code }).catch(() => {});
}, true);
"#;

#[tauri::command]
async fn zoom_key(handle: AppHandle, key: String, code: String) -> Value {
    match action_for(&key, &code).and_then(|action| change(&handle, action)) {
        Some(percent) => json!({"ok": true, "percent": percent}),
        None => json!({"ok": false}),
    }
}

/// The commands' handler: exactly `COMMANDS`.
pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![zoom_key]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steps_go_one_level_and_stop_at_the_ends() {
        assert_eq!(step(100, Zoom::In), 110);
        assert_eq!(step(100, Zoom::Out), 90);
        assert_eq!(step(200, Zoom::In), 200);
        assert_eq!(step(50, Zoom::Out), 50);
        assert_eq!(step(150, Zoom::Reset), 100);
        assert_eq!(step(105, Zoom::In), 110);
        assert_eq!(step(105, Zoom::Out), 100);
    }

    #[test]
    fn plus_equals_minus_zero_and_the_numpad_all_map() {
        assert_eq!(action_for("+", "Equal"), Some(Zoom::In));
        assert_eq!(action_for("=", "Equal"), Some(Zoom::In));
        assert_eq!(action_for("+", "NumpadAdd"), Some(Zoom::In));
        assert_eq!(action_for("-", "NumpadSubtract"), Some(Zoom::Out));
        assert_eq!(action_for("-", "Minus"), Some(Zoom::Out));
        assert_eq!(action_for("0", "Numpad0"), Some(Zoom::Reset));
        assert_eq!(action_for("0", "Digit0"), Some(Zoom::Reset));
        assert_eq!(action_for("a", "KeyA"), None);
        assert_eq!(action_for("c", "KeyC"), None);
    }

    #[test]
    fn a_saved_level_is_a_step_or_the_actual_size() {
        assert_eq!(parse("150\n"), 150);
        assert_eq!(parse("133"), ACTUAL);
        assert_eq!(parse("junk"), ACTUAL);
        assert_eq!(parse(""), ACTUAL);
    }

    #[test]
    fn every_change_is_kept_and_comes_back_at_the_next_start() {
        let root = std::env::temp_dir().join(format!("sylo-zoom-test-{}", std::process::id()));
        let file = root.join("data").join("zoom");
        assert_eq!(load(&file), ACTUAL);
        let mut level = ACTUAL;
        for action in [Zoom::In, Zoom::In, Zoom::Out, Zoom::In] {
            level = step(level, action);
            save(&file, level);
            assert_eq!(load(&file), level);
        }
        assert_eq!(load(&file), 125);
        save(&file, step(level, Zoom::Reset));
        assert_eq!(load(&file), ACTUAL);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn the_level_is_applied_again_as_each_page_starts_and_when_the_window_opens() {
        let main = include_str!("main.rs");
        let handler = main.split(".on_page_load(").nth(1).and_then(|rest| rest.split(".on_new_window(").next()).expect("the page-load handler");
        assert!(handler.contains("zoom::reapply(") && !handler.contains("Finished"), "reapplied on every load event");
        let after_open = main.split("window::open(&main, state.is_open());").nth(1).expect("the open call");
        assert!(after_open.trim_start().starts_with("zoom::reapply("));
    }

    #[test]
    fn the_surface_is_exactly_this() {
        let source = include_str!("zoom.rs");
        assert!(source.contains("tauri::generate_handler![zoom_key]"));
        let manifest = include_str!("../build.rs");
        assert!(COMMANDS.iter().all(|command| manifest.contains(&format!("\"{command}\""))));
        let capability: Value = serde_json::from_str(include_str!("../capabilities/zoom.json")).expect("the capability");
        assert_eq!(capability["permissions"], json!(["allow-zoom-key"]));
        assert_eq!(capability["windows"], json!(["main"]));
    }
}
