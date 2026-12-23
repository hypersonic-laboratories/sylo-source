//! The page's commands for this computer as a device (capabilities/device.json, the window `main` at the app's own address alone): the keys'
//! calls that wait on the person or on the system (making a key, a presence key's signature behind its check, one under a hold, a vault
//! key's ECDH) and a card's send from the crypto core's native instance, which `@sylo/crypto` awaits. What the page's device code calls
//! synchronously goes through the app's scheme instead (`native`). Each command runs on a worker thread, never the main one: a check's
//! sheet or dialog is the system's, over the window, and the page keeps drawing while it waits.
//!
//! They pass aliases, messages, prompts, public points and a call's tape; they give back public keys, DER signatures, x-coordinates and a
//! call's output tape. No command gives a private key, and none exports one. One more takes the server of the person's own the window is on,
//! which the window's title and the tray show (`shown_server`).

use std::sync::Arc;

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::hands::b64u;
use crate::keys::Keys;
use crate::native::{ExportPick, Native};

/// Windows' own chooser, for a file here and for the folder a person's Sylo lives in.
#[cfg(target_os = "windows")]
pub(crate) mod chooser;

/// The page's commands here. `generate_handler!` below, build.rs's app manifest and capabilities/device.json name exactly these, which a test
/// checks.
pub const COMMANDS: [&str; 12] = [
    "keys_generate",
    "keys_sign",
    "keys_hold_sign",
    "keys_agree",
    "lock_keep",
    "lock_open",
    "lock_forget",
    "crypto_card_pay",
    "crypto_import_pick",
    "crypto_import_erase",
    "link_open",
    "window_server",
];

/// What a command answers when this computer has no keys (no folder for them) or the app isn't set up yet.
fn unavailable() -> Value {
    json!({"ok": false, "code": "ERR_UNAVAILABLE"})
}

/// Runs `work` with the keys on a worker thread, where a check may block until the person answers.
async fn with_keys(handle: AppHandle, work: impl FnOnce(&Keys) -> Value + Send + 'static) -> Value {
    let Some(keys) = handle.try_state::<Arc<Native>>().and_then(|native| native.keys()) else {
        return unavailable();
    };
    tauri::async_runtime::spawn_blocking(move || work(&keys)).await.unwrap_or_else(|_| unavailable())
}

#[tauri::command]
async fn keys_generate(handle: AppHandle, alias: String, purpose: String) -> Value {
    with_keys(handle, move |keys| keys.generate(&alias, &purpose)).await
}

// The prompt is the page's words, shown in the system's own check, as on a phone.
#[tauri::command]
async fn keys_sign(handle: AppHandle, alias: String, message: Vec<u8>, prompt: String) -> Value {
    with_keys(handle, move |keys| keys.sign(&alias, &message, &prompt)).await
}

#[tauri::command]
async fn keys_hold_sign(handle: AppHandle, hold: u64, alias: String, message: Vec<u8>, prompt: String) -> Value {
    with_keys(handle, move |keys| keys.hold_sign(hold, &alias, &message, &prompt, std::time::Instant::now)).await
}

#[tauri::command]
async fn keys_agree(handle: AppHandle, alias: String, point: Vec<u8>) -> Value {
    with_keys(handle, move |keys| keys.agree(&alias, &point)).await
}

// The Locked folder's copy: kept and opened only after a fresh check by the presence key `alias`, which shows `prompt`.
#[tauri::command]
async fn lock_keep(handle: AppHandle, alias: String, prompt: String, bytes: Vec<u8>) -> Value {
    with_keys(handle, move |keys| keys.lock_keep(&alias, &prompt, &bytes)).await
}

#[tauri::command]
async fn lock_open(handle: AppHandle, alias: String, prompt: String, hold: Option<u64>) -> Value {
    with_keys(handle, move |keys| keys.lock_open(&alias, &prompt, hold, std::time::Instant::now)).await
}

#[tauri::command]
async fn lock_forget(handle: AppHandle) -> Value {
    with_keys(handle, Keys::lock_forget).await
}

// A card's send (crypto objects spec, rule 161) from the instance the page holds as `instance`: the instance takes the purchase and its code
// out at once and sends the card from a thread of its own; nothing of the card comes back.
#[tauri::command]
async fn crypto_card_pay(handle: AppHandle, instance: u64, tape: Vec<u8>) -> Value {
    let Some(found) = handle.try_state::<Arc<Native>>().and_then(|native| native.instance(instance)) else {
        return json!({"ok": false, "code": "ERR_NO_INSTANCE"});
    };
    let outcome = found.card_pay(tape).await;
    json!({"ok": true, "status": outcome.status, "output": b64u::encode(&outcome.output)})
}

/// The system's chooser for an export file: a Mac's own panel on the window, or Windows' own dialog owned by it. Linux has none yet.
#[cfg(target_os = "macos")]
fn choose_export(handle: &AppHandle) -> Option<ExportPick> {
    Some(crate::hands::native_pick_export(handle))
}

#[cfg(target_os = "windows")]
fn choose_export(handle: &AppHandle) -> Option<ExportPick> {
    // With no window to own it nothing shows, as on a Mac.
    let Some(owner) = handle.get_webview_window("main").and_then(|window| window.hwnd().ok()).map(|hwnd| hwnd.0 as usize) else {
        return Some(ExportPick::Cancelled);
    };
    let since = std::time::Instant::now();
    let chosen = chooser::choose(Some(owner), chooser::Wanted::File, crate::hands::copy::template("picker.export"));
    Some(export_pick(chosen, since.elapsed()))
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn choose_export(_: &AppHandle) -> Option<ExportPick> {
    None
}

/// How long the chooser is up before a choice in it counts: the Mac's second, as the page chooses the moment it shows.
#[cfg(target_os = "windows")]
const ARMS_AFTER: std::time::Duration = std::time::Duration::from_millis(crate::hands::gate::YES_DELAY_MS);

/// What Windows' chooser gave, as the import takes it, by the Mac's rules: nothing chosen in its first second counts, as a key on its way when the
/// page raised it could have chosen. A path that isn't Unicode is unreadable too, as the scheme hands the core its path as text.
#[cfg(target_os = "windows")]
fn export_pick(chosen: chooser::Chosen, shown_for: std::time::Duration) -> ExportPick {
    match chosen {
        chooser::Chosen::Path(_) | chooser::Chosen::Unreadable if shown_for < ARMS_AFTER => ExportPick::Cancelled,
        chooser::Chosen::Path(path) if path.to_str().is_some() => ExportPick::File(path),
        chooser::Chosen::Path(_) | chooser::Chosen::Unreadable => ExportPick::Unreadable,
        chooser::Chosen::Nothing => ExportPick::Cancelled,
    }
}

// Importing another manager's export (crypto objects spec, rule 194): the system's chooser is shown here, in native code, and only the
// person's choice is held, as a token; the page never names a path, it asks the core (`crypto/import/<n>/<token>` of the scheme) to read the
// pick by its token, so none of the file's passwords passes through the page. The answer is the token, or no token when the person closed the
// chooser, or why there is none.
#[tauri::command]
async fn crypto_import_pick(handle: AppHandle) -> Value {
    let Some(native) = handle.try_state::<Arc<Native>>().map(|native| Arc::clone(native.inner())) else {
        return unavailable();
    };
    let asked = handle.clone();
    let chosen = tauri::async_runtime::spawn_blocking(move || choose_export(&asked)).await.ok().flatten();
    match chosen {
        None => unavailable(),
        Some(ExportPick::Cancelled) => json!({"ok": true, "token": Value::Null}),
        Some(ExportPick::Unreadable) => json!({"ok": false, "code": "ERR_FAILURE"}),
        Some(ExportPick::File(path)) => {
            native.hold_pick(path).map_or_else(|| json!({"ok": false, "code": "ERR_FAILURE"}), |token| json!({"ok": true, "token": token}))
        }
    }
}

// Forgets a pick, and deletes the file it stood for when the person chose to: the file is theirs, on their own disk, and the page can name only
// one they picked.
#[tauri::command]
async fn crypto_import_erase(handle: AppHandle, token: u64, delete: bool) -> Value {
    let Some(native) = handle.try_state::<Arc<Native>>() else {
        return unavailable();
    };
    json!({"ok": native.drop_pick(token, delete)})
}

// One of the page's links, handed to the system: its default browser, or the app of a mail address or a phone number. Every link the page opens
// comes here (core/links of the app): the web view loads only the app's own pages (`may_load`), and WebKit refuses a link's new window by that
// same check before it asks for the window, so the page has to say where a link goes. This is also where the answer to "did the browser open"
// is: the system's opener is waited for, and `ok` is true only when it took the address. Only a web address
// (http or https, with no credentials), a mailto:, a tel: or an sms: is handed on; the page can't name a file, a script or another app's scheme.
#[tauri::command]
async fn link_open(url: String) -> Value {
    match tauri::async_runtime::spawn_blocking(move || crate::opener::open_link(&url)).await {
        Ok(Ok(())) => json!({"ok": true}),
        Ok(Err(crate::opener::LinkFailure::Refused)) => json!({"ok": false, "code": "ERR_INVALID"}),
        Ok(Err(crate::opener::LinkFailure::Unopened)) | Err(_) => json!({"ok": false, "code": "ERR_UNOPENED"}),
    }
}

// The server of the person's own the window is on, as its page says once its pin is known and at each change: shown in the window's title and the
// tray, in memory alone (`shown_server`). Only the window `main`'s page; a word this side won't paint shows as a server with no name, never as none.
#[tauri::command]
async fn window_server(handle: AppHandle, webview: tauri::Webview, server: Option<Value>) -> Value {
    if !crate::shown_server::may_tell(webview.label()) {
        return json!({"ok": false, "code": "ERR_FORBIDDEN"});
    }
    let shown = crate::shown_server::read(server.as_ref());
    let named = shown != crate::shown_server::Server::Unnamed;
    crate::shown_server::show(&handle, shown);
    if named { json!({"ok": true}) } else { json!({"ok": false, "code": "ERR_INVALID"}) }
}

/// The commands' handler: exactly `COMMANDS`, which the capability grants to the window `main` and to no other address.
pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        keys_generate,
        keys_sign,
        keys_hold_sign,
        keys_agree,
        lock_keep,
        lock_open,
        lock_forget,
        crypto_card_pay,
        crypto_import_pick,
        crypto_import_erase,
        link_open,
        window_server
    ]
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::COMMANDS;

    // The names a list of items in a source file holds, between `open` and the first `close` after it, without quotes.
    fn listed<'a>(source: &'a str, open: &str, close: &str) -> Vec<&'a str> {
        let start = source.find(open).map(|start| start + open.len()).expect("the list is there");
        let end = source[start..].find(close).map(|end| start + end).expect("the list ends");
        source[start..end].split(',').map(|name| name.trim().trim_matches('"')).filter(|name| !name.is_empty()).collect()
    }

    #[test]
    fn the_device_surface_is_exactly_these() {
        let source = include_str!("device.rs");
        assert_eq!(listed(source, "tauri::generate_handler![", "]"), COMMANDS, "the handler");
        let defined: Vec<&str> = source.split("#[tauri::command]\nasync fn ").skip(1).filter_map(|rest| rest.split('(').next()).collect();
        assert_eq!(defined, COMMANDS, "the commands this file defines");
        let manifest = listed(include_str!("../build.rs"), "const COMMANDS: &[&str] = &[", "];");
        assert!(COMMANDS.iter().all(|command| manifest.contains(command)), "build.rs's app manifest names each");
        let capability: Value = serde_json::from_str(include_str!("../capabilities/device.json")).expect("the capability");
        let granted: Vec<&str> = capability["permissions"].as_array().expect("its permissions").iter().filter_map(Value::as_str).collect();
        let allowed: Vec<String> = COMMANDS.iter().map(|command| format!("allow-{}", command.replace('_', "-"))).collect();
        let ours: Vec<&str> = granted
            .iter()
            .copied()
            .filter(|permission| {
                permission.starts_with("allow-keys-")
                    || permission.starts_with("allow-lock-")
                    || permission.starts_with("allow-crypto-")
                    || permission.starts_with("allow-link-")
                    || permission.starts_with("allow-window-")
            })
            .collect();
        assert_eq!(ours, allowed, "the capability grants each command, and no other keys', lock's, crypto core's, link or window command");
        assert_eq!(capability["windows"], serde_json::json!(["main"]));
        // The app's own address alone: a capability with no remote URLs is the local origin's, so a page of the web (a tab's, a frame's) reaches none.
        assert!(capability.get("remote").is_none() && capability.get("webviews").is_none(), "{capability}");
        // No command, and no route of the scheme, exports a key.
        for name in COMMANDS.iter().chain(crate::native::ROUTES.iter()) {
            assert!(!name.contains("export") && !name.contains("private"), "{name}");
        }
    }

    #[cfg(target_os = "windows")]
    mod on_windows {
        use std::collections::BTreeMap;
        use std::ffi::OsString;
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        use std::path::PathBuf;
        use std::time::Duration;

        use sylo_crypto_wasm::tape::{self, Tape};
        use tauri::http::{Request, StatusCode, header};

        use super::super::chooser::tests::given;
        use super::super::chooser::{self, Chosen};
        use super::super::{ARMS_AFTER, export_pick};
        use crate::hands::b64u;
        use crate::hands::testing::TempDir;
        use crate::native::{ExportPick, Native};

        #[test]
        fn a_choice_counts_once_the_chooser_was_up_a_second_and_only_with_a_path_the_core_takes() {
            let file = PathBuf::from(r"C:\Users\Zoë\Mis documentos\export.csv");
            assert_eq!(ARMS_AFTER, Duration::from_secs(1));
            assert_eq!(export_pick(Chosen::Path(file.clone()), ARMS_AFTER), ExportPick::File(file.clone()));
            assert_eq!(export_pick(Chosen::Path(file.clone()), Duration::from_secs(60)), ExportPick::File(file.clone()));
            for early in [Duration::ZERO, Duration::from_millis(200), ARMS_AFTER - Duration::from_millis(1)] {
                assert_eq!(export_pick(Chosen::Path(file.clone()), early), ExportPick::Cancelled, "{early:?}");
                assert_eq!(export_pick(Chosen::Unreadable, early), ExportPick::Cancelled, "{early:?}");
            }
            assert_eq!(export_pick(Chosen::Unreadable, ARMS_AFTER), ExportPick::Unreadable);
            assert_eq!(export_pick(Chosen::Nothing, Duration::from_secs(60)), ExportPick::Cancelled, "closed");
            let odd: Vec<u16> = r"C:\Users\x\export".encode_utf16().chain([0xD800]).chain(".csv".encode_utf16()).collect();
            assert_eq!(export_pick(Chosen::Path(PathBuf::from(OsString::from_wide(&odd))), ARMS_AFTER), ExportPick::Unreadable, "no text for the core");
        }

        /// The core's words for `device.import_logins` of pick `token` in a new instance, asked as the window asks: a file it opens meets the
        /// instance's missing environment next, one it can't open says so.
        fn imported(native: &Native, token: u64) -> String {
            let instance = native.make().expect("an instance");
            let mut call = Vec::new();
            tape::write(&Tape::Array(vec![Tape::text("device.import_logins"), Tape::Map(BTreeMap::new())]), &mut call).expect("a call");
            let request = Request::builder()
                .method("POST")
                .uri(format!("sylo://localhost/crypto/import/{instance}/{token}"))
                .header(header::ORIGIN, "https://tauri.localhost")
                .body(call)
                .expect("a request");
            let answer = native.answer("main", request);
            assert_eq!(answer.status(), StatusCode::OK);
            let text = String::from_utf8(answer.body().clone()).expect("text");
            let (digit, output) = text.split_at(1);
            assert_eq!(digit, "2", "a misuse either way");
            let read = tape::read(&b64u::decode(output).expect("base64url")).expect("a tape");
            let Tape::Text(words) = &read else { panic!("words") };
            words.clone()
        }

        #[test]
        fn a_windows_path_the_chooser_gives_is_the_file_the_core_opens_and_the_erase_deletes() {
            let dir = TempDir::new("import-windows-path");
            // A space, letters outside ASCII and more than MAX_PATH's 260 units: a person's export can be at any of them.
            let mut folder = dir.path().join("Mis exportaciones ñ 書類");
            while folder.as_os_str().encode_wide().count() < 300 {
                folder.push("una carpeta más");
            }
            std::fs::create_dir_all(&folder).expect("the folders");
            let file = folder.join("Contraseñas de Chrome.csv");
            std::fs::write(&file, "name,url,username,password\n").expect("an export");
            let ExportPick::File(picked) = export_pick(chooser::read(Ok(given(&file))), ARMS_AFTER) else { panic!("a file") };
            assert_eq!(picked, file);
            let native = Native::new(None);
            let token = native.hold_pick(picked).expect("held");
            let opened = imported(&native, token);
            assert!(opened.contains("`instance.init` comes first"), "the core opened the file: {opened}");
            assert!(native.drop_pick(token, true), "erased");
            assert!(!file.exists());
            // The same path, now with no file at it: the words above were the file's.
            let again = native.hold_pick(file).expect("held");
            assert_eq!(imported(&native, again), "the export file couldn't be opened");
        }
    }
}
