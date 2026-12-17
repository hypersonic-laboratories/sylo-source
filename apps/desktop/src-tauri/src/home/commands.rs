//! The page's commands for your Sylo on this computer, which `capabilities/home.json` grants to the window `main` at the app's own address and
//! nothing else:
//! - `home_status`, read-only: it reads the state file and the take-in's and the leave's records the agent writes, and starts, stops or asks
//!   nothing. It says where the home stands (`state`: `none`, `preparing`, `moving`, `home` or `failed`, with the take-in's `step`, `done` and
//!   `code`), how the runtime stands, a move back to the cloud under way (`leave`: its `step`, `back`, and `code` after one that stopped short,
//!   `leave::shown`), on a computer that hosts, "Update automatically", and what the running agent carries that the window must not assume
//!   (`carries`, `state::carried`: `rotation_at_home` once its keeper follows a rotation made here);
//! - `home_take_in {tag, heads, moved?}`, taking your Sylo in on this computer (`take_in`), run or resumed from where it stands: the page names its
//!   own device's key set and hands the account's chain, both public, and the native side checks both and trusts neither. For an account
//!   with a Sylo to move it answers `{ok: false, code: "begin", statement, abort?}`: the page ends the cloud's move of `abort` if given, sends
//!   the cloud Sylo `home_move_begin` with the statement, and asks again with `moved`, what the cloud answered (`ready` with the package's
//!   public manifest, its storage version and the activation key object its connection proved, `refused` with a code, or `aborted`), which
//!   the runtime checks against the statement with the crypto core before it takes anything. Its keys step asks
//!   with a native sheet whose default is "Not Now" and whose "Keep It Here" takes a click only after a second, then with the computer's
//!   presence key (Touch ID or the Mac's password, Windows Hello on a PC), which signs the move and home statements and nothing else: nothing
//!   the page sends answers either. It answers `{ok}` once this computer hosts, `{ok: false, code: "commit", head}` when the head waits for the
//!   page to post it (and ask again), or `{ok: false, code}`;
//! - `home_cancel`, a take-in given up before its head is stored: the agent unregistered and what the take-in made here removed;
//! - `home_leave {tag, heads, remove?, back?, stay?}`, the move back to the cloud (`leaving`; home spec, rules 65 to 67). On the computer that hosts
//!   it runs or resumes the leave: a native sheet whose default is "Not Now" and whose "Move It" takes a click only after a second, then the
//!   computer's presence key, which signs the move statement to the cloud and the home statement leaving this computer; it answers
//!   `{ok: false, code: "commit", head}` for the page to post, and `{ok}` once the keeper verified it. `back` is the cloud's word that it has the Sylo
//!   back (`{package?, left, aside}`), taken only when it names this leave's package with nothing left or set aside, else `refused` `not_back`;
//!   `stay`, before the head, that the person stays. On another computer of the account it answers `{ok, head}`, the head without the home (with
//!   `remove`, without the computer either) for the page to post. The page can't sign either statement (`keys::native_kinds`);
//! - `home_updates {auto}`, "Update automatically": whether the agent installs the app's updates by itself at a quiet hour (home spec, rule
//!   49). Only a computer that hosts takes it (`not_home` anywhere else); it is a plain switch, applied at once, since off only delays an update,
//!   and the relay's refusal of a runtime too old still starts one.
//! - `home_update_needed`, the window's word that its own connection was refused as too old (the client protocol's `home_update_needed` or
//!   `unsupported_version`): on a computer that hosts, the agent updates as the relay's refusal makes it (`not_home` anywhere else, where the
//!   window tells the person to update, as it always has). It takes nothing, and can only bring an update the agent would take anyway sooner.
//! - `home_settings` and `home_keep_awake {on}`: where your Sylo is stored on this computer, said in words and never as the full path, and the
//!   switch that keeps the computer awake while it hosts, a plain switch applied at once. Only a computer that hosts takes either (`not_home`).
//!
//! The home's sheets show one at a time, and three declines within ten minutes turn the page away for the next ten (`throttled`). None takes
//! a path, an address, a version, a key, a device id or an account id. On a system that can't host (Linux) each answers `unsupported`.
//!
//! Windows takes every one of them as a Mac does: its sheet is a dialog of its own (`dialog`), the take-in first asks where your Sylo lives
//! (`place_dialog`), and its presence check is Windows Hello.

// The device host's own confirmation on a PC asks through the same dialog (`hands::windows::confirm`).
#[cfg(target_os = "windows")]
pub(crate) mod dialog;
#[cfg(any(target_os = "macos", target_os = "windows"))]
mod leaving;
#[cfg(target_os = "windows")]
mod place_dialog;
#[cfg(any(target_os = "macos", target_os = "windows"))]
mod taking;

use serde_json::{Value, json};
use tauri::AppHandle;

#[cfg(any(target_os = "macos", target_os = "windows", test))]
use std::sync::{Mutex, PoisonError};

#[cfg(any(target_os = "macos", target_os = "windows", test))]
use crate::hands::limits::{Answer, AskRefused, Asks};

/// The home's sheets' limits (the take-in's and the leave's), kept for as long as the app runs: one at a time, and none for ten minutes after
/// three declines. A Mac and Windows show them.
#[cfg(any(target_os = "macos", target_os = "windows"))]
static SHEETS: Mutex<Asks> = Mutex::new(Asks::new());

/// Asks the person with `sheet`, within `asks`' limits, at `now`: `Ok` for their yes; `busy` while a sheet is up; `throttled` while three
/// declines turn the page away; `declined` for their No or a sheet that closed unanswered, of which only the No counts toward the three.
#[cfg(any(target_os = "macos", target_os = "windows", test))]
fn ask_sheet(asks: &Mutex<Asks>, now: u64, sheet: impl FnOnce() -> Answer) -> Result<(), &'static str> {
    let open = asks.lock().unwrap_or_else(PoisonError::into_inner).open(now).map_err(|refused| match refused {
        AskRefused::Busy => "busy",
        AskRefused::Cooldown => "throttled",
    })?;
    // The lock isn't held while the sheet is up, so a second ask finds it open and is `busy`.
    let answer = sheet();
    // The answer's time: a sheet can stay up for minutes, and the ten that three declines start count from the last of them.
    asks.lock().unwrap_or_else(PoisonError::into_inner).close(open, answer, now.max(now_ms()));
    if answer == Answer::Yes { Ok(()) } else { Err("declined") }
}

/// Whether one of the home's own sheets is up now: the window doesn't restart onto a newer build under it.
// Only the Mac relaunches onto a newer build (updates::host), and SHEETS exists only there.
#[cfg(target_os = "macos")]
pub fn sheet_open() -> bool {
    SHEETS.lock().unwrap_or_else(PoisonError::into_inner).is_open()
}

/// The page's commands for the home: build.rs's app manifest and `capabilities/home.json` name exactly these, which a test checks.
pub const COMMANDS: [&str; 8] =
    ["home_status", "home_take_in", "home_cancel", "home_leave", "home_updates", "home_update_needed", "home_settings", "home_keep_awake"];

/// Starts looking for the drive of a chosen folder, for as long as the window runs.
#[cfg(target_os = "windows")]
pub fn watch_away(identifier: String) {
    place_dialog::watch_away(identifier);
}

/// Registers the agent's login task again, off this thread, where a Sylo lives on this PC and an uninstall took the task away (`login_task`).
#[cfg(target_os = "windows")]
pub fn register_again(identifier: String) {
    taking::windows::register_again(identifier);
}

/// How the home stands, from the agent's state file (`state::status`) and the take-in's and the leave's records.
#[tauri::command]
async fn home_status(app: AppHandle) -> Value {
    let identifier = app.config().identifier.clone();
    tauri::async_runtime::spawn_blocking(move || answer(&identifier)).await.unwrap_or_else(|_| json!({"ok": false, "code": "unavailable"}))
}

/// What the cloud Sylo answered the move the page began (the client protocol, rules 958 and 959): public, and checked natively.
#[derive(Clone, Debug, serde::Deserialize, PartialEq, Eq)]
#[serde(tag = "state", rename_all = "snake_case", deny_unknown_fields)]
pub enum Moved {
    Ready {
        manifest: String,
        storage: u64,
        activation: String,
    },
    Refused {
        code: String,
    },
    /// With the cloud's code: `timeout`, or why its export couldn't go on.
    Aborted {
        #[serde(default)]
        code: Option<String>,
    },
}

/// Takes your Sylo in on this computer, or goes on with the take-in under way (`taking`).
#[tauri::command]
async fn home_take_in(app: AppHandle, tag: String, heads: Vec<String>, moved: Option<Moved>) -> Value {
    tauri::async_runtime::spawn_blocking(move || take_in(&app, &tag, &heads, moved)).await.unwrap_or_else(|_| json!({"ok": false, "code": "failed"}))
}

/// Gives up a take-in before its head is stored: `{ok}`, or `{ok: false, code}` with `committed` (too late: the head is stored or this Mac
/// hosts), `offline` (whether it is stored can't be told now), `busy` (a take-in is running) or `unavailable`.
#[tauri::command]
async fn home_cancel(app: AppHandle) -> Value {
    tauri::async_runtime::spawn_blocking(move || cancel(&app)).await.unwrap_or_else(|_| json!({"ok": false, "code": "unavailable"}))
}

/// The move back to the cloud, from the computer that hosts or without it (`leaving`), or the cloud's word on it (`back`). Anywhere but a Mac or a PC,
/// `unsupported`.
#[tauri::command]
async fn home_leave(app: AppHandle, tag: String, heads: Vec<String>, remove: Option<bool>, back: Option<Back>, stay: Option<bool>) -> Value {
    let flags = (remove == Some(true), stay == Some(true));
    tauri::async_runtime::spawn_blocking(move || leave(&app, &tag, &heads, back.as_ref(), flags))
        .await
        .unwrap_or_else(|_| json!({"ok": false, "code": "failed"}))
}

// The cloud's word that it has the Sylo back (the client protocol, rule 997), as the page passes it on: public, and checked against the leave natively.
#[cfg(any(target_os = "macos", target_os = "windows"))]
use super::leave::Back;
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
type Back = serde_json::Value;

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn leave(app: &AppHandle, tag: &str, heads: &[String], back: Option<&Back>, (remove, stay): (bool, bool)) -> Value {
    leaving::leave(app, &leaving::Asked { tag, heads, remove, back, stay })
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn leave(_: &AppHandle, _: &str, _: &[String], _: Option<&Back>, _: (bool, bool)) -> Value {
    json!({"ok": false, "code": "unsupported"})
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn take_in(app: &AppHandle, tag: &str, heads: &[String], moved: Option<Moved>) -> Value {
    taking::take_in(app, tag, heads, moved)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn take_in(_: &AppHandle, _: &str, _: &[String], _: Option<Moved>) -> Value {
    json!({"ok": false, "code": "unsupported"})
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn cancel(app: &AppHandle) -> Value {
    taking::cancel(app)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn cancel(_: &AppHandle) -> Value {
    json!({"ok": false, "code": "unsupported"})
}

/// "Update automatically": `{ok}`, or `{ok: false, code}` with `not_home` (this Mac hosts no Sylo) or `unavailable`.
#[tauri::command]
async fn home_updates(app: AppHandle, auto: bool) -> Value {
    let identifier = app.config().identifier.clone();
    tauri::async_runtime::spawn_blocking(move || set_auto(&identifier, auto)).await.unwrap_or_else(|_| json!({"ok": false, "code": "unavailable"}))
}

/// The window was refused as too old: `{ok}`, or `{ok: false, code}` with `not_home` (this Mac hosts no Sylo) or `unavailable`.
#[tauri::command]
async fn home_update_needed(app: AppHandle) -> Value {
    let identifier = app.config().identifier.clone();
    tauri::async_runtime::spawn_blocking(move || needed(&identifier)).await.unwrap_or_else(|_| json!({"ok": false, "code": "unavailable"}))
}

/// What the home's settings page shows: where your Sylo is stored on this computer and whether it is held awake. `{ok: false, code}` with
/// `not_home` (this computer hosts no Sylo) or `unavailable`.
#[tauri::command]
async fn home_settings(app: AppHandle) -> Value {
    let identifier = app.config().identifier.clone();
    tauri::async_runtime::spawn_blocking(move || settings(&identifier)).await.unwrap_or_else(|_| json!({"ok": false, "code": "unavailable"}))
}

/// The switch that keeps this computer awake while it hosts, a plain switch applied at once (`awake`): `{ok}`, or `{ok: false, code}` with `not_home` or
/// `unavailable`.
#[tauri::command]
async fn home_keep_awake(app: AppHandle, on: bool) -> Value {
    let identifier = app.config().identifier.clone();
    tauri::async_runtime::spawn_blocking(move || keep_awake(&identifier, on)).await.unwrap_or_else(|_| json!({"ok": false, "code": "unavailable"}))
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn settings(identifier: &str) -> Value {
    match super::Places::of(identifier) {
        Some(places) => settings_of(&places),
        None => json!({"ok": false, "code": "unavailable"}),
    }
}

/// The settings of the home in `places`, only where this computer hosts. The place is said in words, never the full path.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn settings_of(places: &super::Places) -> Value {
    if !places.device().exists() {
        return json!({"ok": false, "code": "not_home"});
    }
    let mut answer = json!({"ok": true, "keepAwake": super::awake::read(places.root()), "canKeepAwake": true});
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(std::path::PathBuf::from);
    if let Some((volume, folder)) = stored_on(places.root(), home.as_deref()) {
        answer["storedOn"] = json!({"volume": volume, "folder": folder});
    }
    answer
}

/// The volume and the folder (under the person's own folder as `~`) a path is on.
#[cfg(target_os = "macos")]
fn stored_on(root: &std::path::Path, home: Option<&std::path::Path>) -> Option<(String, String)> {
    let volume = root
        .strip_prefix("/Volumes")
        .ok()
        .and_then(|rest| rest.components().next())
        .map(|name| name.as_os_str().to_string_lossy().into_owned())
        .or_else(|| boot_volume(std::path::Path::new("/Volumes")))?;
    let folder = match home.and_then(|home| root.strip_prefix(home).ok()) {
        Some(rest) => format!("~/{}", rest.display()),
        None => root.display().to_string(),
    };
    Some((volume, folder))
}

/// The startup volume's name: the entry of `/Volumes` that is the root.
#[cfg(target_os = "macos")]
fn boot_volume(volumes: &std::path::Path) -> Option<String> {
    std::fs::read_dir(volumes)
        .ok()?
        .flatten()
        .find(|entry| std::fs::canonicalize(entry.path()).is_ok_and(|real| real == std::path::Path::new("/")))
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
}

#[cfg(target_os = "windows")]
fn stored_on(root: &std::path::Path, home: Option<&std::path::Path>) -> Option<(String, String)> {
    use std::path::Component;

    let mut parts = root.components();
    let Some(Component::Prefix(prefix)) = parts.next() else { return None };
    let volume = prefix.as_os_str().to_string_lossy().trim_start_matches(r"\\?\").to_owned();
    let folder = match home.and_then(|home| root.strip_prefix(home).ok()) {
        Some(rest) => format!(r"~\{}", rest.display()),
        None => parts.as_path().display().to_string(),
    };
    Some((volume, folder))
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn settings(_: &str) -> Value {
    json!({"ok": false, "code": "unsupported"})
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn keep_awake(identifier: &str, on: bool) -> Value {
    let Some(places) = super::Places::of(identifier) else {
        return json!({"ok": false, "code": "unavailable"});
    };
    awake_switch(&places, on)
}

/// The switch, written for the agent only where this computer hosts.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn awake_switch(places: &super::Places, on: bool) -> Value {
    if !places.device().exists() {
        return json!({"ok": false, "code": "not_home"});
    }
    match super::awake::write(places.root(), on) {
        Ok(()) => json!({"ok": true}),
        Err(_) => json!({"ok": false, "code": "unavailable"}),
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn keep_awake(_: &str, _: bool) -> Value {
    json!({"ok": false, "code": "unsupported"})
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn needed(identifier: &str) -> Value {
    let Some(places) = super::Places::of(identifier) else {
        return json!({"ok": false, "code": "unavailable"});
    };
    if !places.device().exists() {
        return json!({"ok": false, "code": "not_home"});
    }
    match super::update::record::Files::under(places.root()).put_ask(super::update::record::Asked::Needed, now_ms()) {
        Ok(()) => json!({"ok": true}),
        Err(_) => json!({"ok": false, "code": "unavailable"}),
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn needed(_: &str) -> Value {
    json!({"ok": false, "code": "unsupported"})
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn set_auto(identifier: &str, auto: bool) -> Value {
    match super::Places::of(identifier) {
        Some(places) => auto_switch(&places, auto),
        None => json!({"ok": false, "code": "unavailable"}),
    }
}

/// The switch, written for the agent only where this computer hosts.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn auto_switch(places: &super::Places, auto: bool) -> Value {
    if !places.device().exists() {
        return json!({"ok": false, "code": "not_home"});
    }
    match super::update::record::Files::under(places.root()).put_auto(auto) {
        Ok(()) => json!({"ok": true}),
        Err(_) => json!({"ok": false, "code": "unavailable"}),
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn set_auto(_: &str, _: bool) -> Value {
    json!({"ok": false, "code": "unsupported"})
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn answer(identifier: &str) -> Value {
    let Some(places) = super::Places::of(identifier) else {
        return json!({"ok": false, "code": "unavailable"});
    };
    // Never the "nothing here" a missing state reads as: the page would offer to take in a Sylo that's on a drive that isn't there.
    if places.away() {
        return json!({"ok": false, "code": "away"});
    }
    let found = super::state::read(&places.state());
    let not_home = found.as_ref().is_some_and(|state| state.runtime.code == Some(super::state::Code::NotHome));
    let carries = super::state::read_carries(&places.carries());
    let carried = super::state::carried(found.as_ref(), carries.as_ref(), super::supervise::alive, super::supervise::started);
    let mut answer = super::state::status(found, super::supervise::alive);
    if !carried.is_empty() {
        answer["carries"] = json!(carried);
    }
    if let Some(leave) = super::leave::shown(&places) {
        answer["leave"] = leave;
    }
    taking::shown(identifier, &places, not_home, &mut answer);
    if places.device().exists() {
        answer["update"] = json!({ "auto": super::update::record::Files::under(places.root()).auto() });
    }
    answer
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn answer(_: &str) -> Value {
    json!({"ok": false, "code": "unsupported"})
}

#[cfg(any(target_os = "macos", target_os = "windows", test))]
fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX)).unwrap_or_default()
}

/// The commands' handler: exactly `COMMANDS`.
pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![home_status, home_take_in, home_cancel, home_leave, home_updates, home_update_needed, home_settings, home_keep_awake]
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::COMMANDS;

    #[test]
    fn the_home_surface_is_exactly_these_and_takes_nothing_but_the_switch() {
        let source = include_str!("commands.rs");
        let start = source.find("tauri::generate_handler![").map(|start| start + "tauri::generate_handler![".len()).expect("the handler");
        let handled: Vec<&str> = source[start..source[start..].find(']').map(|end| start + end).expect("its end")].split(',').map(str::trim).collect();
        assert_eq!(handled, COMMANDS, "the handler");
        let capability: Value = serde_json::from_str(include_str!("../../capabilities/home.json")).expect("the capability");
        assert_eq!(capability["identifier"], json!("home"));
        assert_eq!(capability["windows"], json!(["main"]));
        let allowed: Vec<Value> = COMMANDS.iter().map(|command| json!(format!("allow-{}", command.replace('_', "-")))).collect();
        assert_eq!(capability["permissions"], Value::from(allowed), "it grants these, and no other");
        // Nothing the page can call takes a path, an address, a version, a key, a device id or an account id: the status, the cancel, the leave
        // and the update's word nothing, the switches a bool, and the take-in only the public names of the window's device and chain, checked.
        for (signature, why) in [
            ("async fn home_status(app: AppHandle) -> Value {", "home_status takes nothing from the page"),
            (
                "async fn home_take_in(app: AppHandle, tag: String, heads: Vec<String>, moved: Option<Moved>) -> Value {",
                "home_take_in takes a key set's name, a public chain and the cloud's public answer to the move",
            ),
            ("async fn home_cancel(app: AppHandle) -> Value {", "home_cancel takes nothing"),
            (
                "async fn home_leave(app: AppHandle, tag: String, heads: Vec<String>, remove: Option<bool>, back: Option<Back>, stay: Option<bool>) -> Value {",
                "home_leave takes a key set's name, a public chain and three words: remove the computer, the cloud's public word that it has it, or stay",
            ),
            ("async fn home_updates(app: AppHandle, auto: bool) -> Value {", "home_updates takes the switch alone"),
            ("async fn home_update_needed(app: AppHandle) -> Value {", "home_update_needed takes nothing"),
            ("async fn home_settings(app: AppHandle) -> Value {", "home_settings takes nothing"),
            ("async fn home_keep_awake(app: AppHandle, on: bool) -> Value {", "home_keep_awake takes the switch alone"),
        ] {
            assert!(source.contains(&format!("#[tauri::command]\n{signature}")), "{why}");
        }
        let code = &source[..source.find("#[cfg(test)]\nmod tests").expect("the tests")];
        assert_eq!(code.matches("#[tauri::command]").count(), COMMANDS.len(), "no other command");
        let manifest = include_str!("../../build.rs");
        for command in COMMANDS {
            assert!(manifest.contains(&format!("\"{command}\",")), "build.rs names {command}");
        }
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn update_automatically_is_refused_on_a_computer_that_hosts_nothing_and_kept_on_one_that_does() {
        use crate::hands::testing::TempDir;
        use crate::home::Places;
        use crate::home::update::record::Files;

        let dir = TempDir::new("home-updates-switch");
        let places = Places::under(dir.path());
        places.make().expect("the home's folders");
        assert_eq!(super::auto_switch(&places, false), json!({"ok": false, "code": "not_home"}), "not a host");
        assert!(Files::under(places.root()).auto(), "and nothing was written: on, as every host starts");
        std::fs::write(places.device(), b"{}").expect("a device record");
        assert_eq!(super::auto_switch(&places, false), json!({"ok": true}));
        assert!(!Files::under(places.root()).auto(), "off, as the person set it");
        assert_eq!(super::auto_switch(&places, true), json!({"ok": true}));
        assert!(Files::under(places.root()).auto());
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn the_settings_and_the_awake_switch_are_a_hosts_alone_and_the_switch_is_kept() {
        use crate::hands::testing::TempDir;
        use crate::home::Places;

        let dir = TempDir::new("home-settings");
        let places = Places::under(dir.path());
        places.make().expect("the home's folders");
        assert_eq!(super::settings_of(&places), json!({"ok": false, "code": "not_home"}));
        assert_eq!(super::awake_switch(&places, false), json!({"ok": false, "code": "not_home"}));
        assert!(crate::home::awake::read(places.root()), "and nothing was written: on");
        std::fs::write(places.device(), b"{}").expect("a device record");
        let shown = super::settings_of(&places);
        assert_eq!((&shown["ok"], &shown["keepAwake"], &shown["canKeepAwake"]), (&json!(true), &json!(true), &json!(true)));
        assert_eq!(super::awake_switch(&places, false), json!({"ok": true}));
        assert_eq!(super::settings_of(&places)["keepAwake"], json!(false));
        assert_eq!(super::awake_switch(&places, true), json!({"ok": true}));
        assert_eq!(super::settings_of(&places)["keepAwake"], json!(true));
        assert!(shown["storedOn"]["volume"].as_str().is_some_and(|volume| !volume.is_empty()), "where it is kept is said: {shown}");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_place_is_a_volume_and_a_folder_under_the_persons_own() {
        use std::path::Path;
        let home = Path::new("/Users/x");
        let root = Path::new("/Users/x/Library/Application Support/im.sylo.desktop/home");
        let (volume, folder) = super::stored_on(root, Some(home)).expect("a place");
        assert!(!volume.is_empty() && volume != "/");
        assert_eq!(folder, "~/Library/Application Support/im.sylo.desktop/home");
        assert_eq!(super::stored_on(Path::new("/Volumes/Work/Sylo/home"), None), Some((String::from("Work"), String::from("/Volumes/Work/Sylo/home"))));
        assert!(super::boot_volume(Path::new("/Volumes")).is_some(), "the startup volume has a name");
    }

    /// A take-in, a leave and the app's updates on Windows are the Mac's commands, and neither has a backups' switch, as a computer keeps no backups.
    #[test]
    fn windows_takes_the_take_in_the_leave_and_the_updates_as_a_mac_and_neither_a_backups_switch() {
        let source = include_str!("commands.rs");
        for gated in [
            "fn take_in(app",
            "fn cancel(app",
            "fn leave(app",
            "fn answer(identifier",
            "fn settings(identifier",
            "fn keep_awake(identifier",
            "fn set_auto(identifier",
            "fn needed(identifier",
        ] {
            let at = source.find(gated).expect(gated);
            assert!(source[..at].ends_with("#[cfg(any(target_os = \"macos\", target_os = \"windows\"))]\n"), "{gated}");
        }
        let code = &source[..source.find("#[cfg(test)]\nmod tests").expect("the tests")];
        assert!(!code.contains("backup"), "no backups' state or switch");
    }

    // The capability test of the plan: every capability file the app has, and every `home_*` grant in it, is exactly home.json's list.
    #[test]
    fn no_capability_grants_a_home_command_but_these() {
        let allowed: Vec<String> = COMMANDS.iter().map(|command| format!("allow-{}", command.replace('_', "-"))).collect();
        for (name, file) in [
            ("home.json", include_str!("../../capabilities/home.json")),
            ("hands.json", include_str!("../../capabilities/hands.json")),
            ("device.json", include_str!("../../capabilities/device.json")),
        ] {
            let capability: Value = serde_json::from_str(file).expect("a capability");
            let granted: Vec<&str> = capability["permissions"].as_array().expect("its grants").iter().filter_map(Value::as_str).collect();
            for grant in granted.iter().filter(|grant| grant.starts_with("allow-home-") || grant.starts_with("home")) {
                assert!(name == "home.json" && allowed.iter().any(|allowed| allowed == grant), "{name} grants {grant}");
            }
        }
    }

    #[test]
    fn leaving_goes_through_the_leaving_module_on_a_mac_and_a_pc_and_is_unsupported_anywhere_else() {
        let source = include_str!("commands.rs");
        let elsewhere =
            &source[source.find("#[cfg(not(any(target_os = \"macos\", target_os = \"windows\")))]\nfn leave(").expect("the other systems' leave")..];
        let body = &elsewhere[..elsewhere.find("\n}\n").expect("its end")];
        assert!(body.contains(r#"json!({"ok": false, "code": "unsupported"})"#), "{body}");
        let hosts = &source[source.find("#[cfg(any(target_os = \"macos\", target_os = \"windows\"))]\nfn leave(").expect("a Mac's and a PC's leave")..];
        assert!(hosts[..hosts.find("\n}\n").expect("its end")].contains("leaving::leave("), "the leave is the leaving module's");
    }

    #[test]
    fn three_declines_turn_the_page_away_for_ten_minutes_and_a_closed_sheet_is_no_decline() {
        use std::sync::Mutex;

        use super::ask_sheet;
        use crate::hands::limits::{Answer, Asks, COOLDOWN_MS};

        let asks = Mutex::new(Asks::new());
        let now = super::now_ms();
        for _ in 0..4 {
            assert_eq!(ask_sheet(&asks, now, || Answer::Closed), Err("declined"), "a sheet closed unanswered isn't a No");
        }
        assert_eq!(ask_sheet(&asks, now, || Answer::Yes), Ok(()));
        for _ in 0..3 {
            assert_eq!(ask_sheet(&asks, now, || Answer::No), Err("declined"));
        }
        let mut shown = false;
        assert_eq!(
            ask_sheet(&asks, now, || {
                shown = true;
                Answer::Yes
            }),
            Err("throttled")
        );
        assert!(!shown, "no sheet is shown while the page is turned away");
        assert_eq!(ask_sheet(&asks, now + COOLDOWN_MS + 60_000, || Answer::Yes), Ok(()), "ten minutes on, it asks again");
    }

    // Only home.json grants a home command; the hands' test checks the folder holds no other capability file.
    #[test]
    fn no_other_capability_grants_a_home_command() {
        for file in [include_str!("../../capabilities/hands.json"), include_str!("../../capabilities/device.json")] {
            assert!(!file.contains("allow-home-"), "{file}");
        }
    }
}
