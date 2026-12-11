//! The page's commands for the computer's own model apps, which `capabilities/local-model.json` grants to the window `main` at the app's own address and
//! nothing else. Each answers `{ok: true, ...}` or `{ok: false, code}`; the page never fetches the apps' addresses itself.
//! - `local_model_probe`: which of Ollama and LM Studio answer on their own ports, and the models of each that use tools and fit this computer's memory (`probe`);
//! - `local_model_probe_address {address, key?}`: the app at an address the person typed here (`target`), asked the same way, or as an OpenAI-format app
//!   (llama.cpp, vLLM, Jan, LocalAI) whose models are listed without a filter: `{ok: true, memoryBytes, apps: [one app]}`, or `{ok: false, code}` with
//!   `name`, `https`, `public`, `port` or `invalid` for an address this computer won't dial, `not_running` for nothing answering there and `not_model_app` for
//!   an answer that is not a model app's;
//! - `local_model_test {app, model, context, address?, key?}`: one real conversation with a tool, up to two minutes (`trial`);
//! - `local_model_use {app, model, context, address?, key?}`: the choice, kept (`choice`) only once the app answers and exactly that model, room and address passed
//!   the test of this computer (`not_tested` otherwise); the page sends the client protocol's `model_set` after it;
//! - `local_model_forget`: removes the choice and the key.
//!
//! `app` is `ollama`, `lmstudio` or `openai`. An address is taken for any of them, and without one Ollama and LM Studio are at their own default ports on the
//! loopback. The address and the key are the ones the page took from the person; they are kept only on this computer, and nothing here sends them anywhere
//! else.

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use super::choice::Files;
use super::page::{self, Asked};

/// The page's commands for the model apps: build.rs's app manifest and `capabilities/local-model.json` name exactly these, which a test checks.
pub const COMMANDS: [&str; 5] = ["local_model_probe", "local_model_probe_address", "local_model_test", "local_model_use", "local_model_forget"];

/// What apps and models this computer has.
#[tauri::command]
async fn local_model_probe() -> Value {
    tauri::async_runtime::spawn_blocking(page::probed).await.unwrap_or_else(|_| json!({"ok": false, "code": "unavailable"}))
}

/// The app at `address`, which the person typed on this computer.
#[tauri::command]
async fn local_model_probe_address(handle: AppHandle, address: String, key: Option<String>) -> Value {
    let runtime = runtime_port(&handle);
    tauri::async_runtime::spawn_blocking(move || page::probed_address(&address, key.as_deref(), runtime, super::memory::physical()))
        .await
        .unwrap_or_else(|_| json!({"ok": false, "code": "unavailable"}))
}

/// Whether `model` of `app` can do Sylo's work with room for `context` tokens of chat.
#[tauri::command]
async fn local_model_test(handle: AppHandle, app: String, model: String, context: u64, address: Option<String>, key: Option<String>) -> Value {
    let runtime = runtime_port(&handle);
    tauri::async_runtime::spawn_blocking(move || {
        page::tested(&Asked { app: &app, model: &model, context, address: address.as_deref(), key: key.as_deref() }, runtime)
    })
    .await
    .unwrap_or_else(|_| json!({"ok": false, "code": "failed"}))
}

/// Chooses `app` for the runtime's model calls once it answers and this computer has tested exactly this.
#[tauri::command]
async fn local_model_use(handle: AppHandle, app: String, model: String, context: u64, address: Option<String>, key: Option<String>) -> Value {
    let Some(files) = files_of(&handle) else { return json!({"ok": false, "code": "unavailable"}) };
    let runtime = runtime_port(&handle);
    tauri::async_runtime::spawn_blocking(move || {
        page::chosen(&files, &Asked { app: &app, model: &model, context, address: address.as_deref(), key: key.as_deref() }, runtime, super::memory::physical())
    })
    .await
    .unwrap_or_else(|_| json!({"ok": false, "code": "unavailable"}))
}

/// Removes the choice and the key.
#[tauri::command]
async fn local_model_forget(handle: AppHandle) -> Value {
    let Some(files) = files_of(&handle) else { return json!({"ok": false, "code": "unavailable"}) };
    tauri::async_runtime::spawn_blocking(move || page::forgotten(&files)).await.unwrap_or_else(|_| json!({"ok": false, "code": "unavailable"}))
}

/// The commands' handler: exactly `COMMANDS`.
pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![local_model_probe, local_model_probe_address, local_model_test, local_model_use, local_model_forget]
}

/// Where this computer keeps the choice and the key: the app's data folder and its keystore, and the choice an earlier build kept in the home's folder.
fn files_of(handle: &AppHandle) -> Option<Files> {
    let data = handle.path().app_local_data_dir().ok()?;
    let mut files = Files::under(&data);
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if let Some(places) = crate::home::Places::of(&handle.config().identifier) {
        files = files.with_legacy(places.root());
    }
    if let Some(keys) = handle.try_state::<std::sync::Arc<crate::native::Native>>().and_then(|native| native.keys()) {
        files = files.with_keys(keys.system());
    }
    Some(files)
}

/// The port the runtime of a Sylo that lives here listens on, which is never a target (0 where none lives here, or it doesn't listen). `forward` holds the
/// same rule on every call, with the runtime's port as it is then.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn runtime_port(handle: &AppHandle) -> u16 {
    let Some(places) = crate::home::Places::of(&handle.config().identifier) else { return 0 };
    let Ok(text) = std::fs::read(places.root().join(crate::home::keeper::LOCAL_FILE)) else { return 0 };
    serde_json::from_slice::<Value>(&text).ok().and_then(|local| local["port"].as_u64()).and_then(|port| u16::try_from(port).ok()).unwrap_or(0)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn runtime_port(_: &AppHandle) -> u16 {
    0
}

#[cfg(test)]
mod tests;
