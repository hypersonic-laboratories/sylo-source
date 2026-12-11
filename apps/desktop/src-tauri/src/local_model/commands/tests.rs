use serde_json::{Value, json};

use super::COMMANDS;

#[test]
fn the_surface_is_exactly_these_and_takes_an_address_only_as_typed_text_never_a_path() {
    let source = include_str!("../commands.rs");
    let start = source.find("tauri::generate_handler![").map(|start| start + "tauri::generate_handler![".len()).expect("the handler");
    let handled: Vec<&str> = source[start..source[start..].find(']').map(|end| start + end).expect("its end")].split(',').map(str::trim).collect();
    assert_eq!(handled, COMMANDS, "the handler");
    let capability: Value = serde_json::from_str(include_str!("../../../capabilities/local-model.json")).expect("the capability");
    assert_eq!(capability["identifier"], json!("local-model"));
    assert_eq!(capability["windows"], json!(["main"]));
    let allowed: Vec<Value> = COMMANDS.iter().map(|command| json!(format!("allow-{}", command.replace('_', "-")))).collect();
    assert_eq!(capability["permissions"], Value::from(allowed), "it grants these, and no other");
    for (signature, why) in [
        ("async fn local_model_probe() -> Value {", "the probe takes nothing"),
        ("async fn local_model_probe_address(handle: AppHandle, address: String, key: Option<String>) -> Value {", "an address as typed text, and a key"),
        (
            "async fn local_model_test(handle: AppHandle, app: String, model: String, context: u64, address: Option<String>, key: Option<String>) -> Value {",
            "the test takes a kind of app, a model's name, a number, and the address and key when typed",
        ),
        (
            "async fn local_model_use(handle: AppHandle, app: String, model: String, context: u64, address: Option<String>, key: Option<String>) -> Value {",
            "the choice takes the same",
        ),
        ("async fn local_model_forget(handle: AppHandle) -> Value {", "forgetting takes nothing"),
    ] {
        assert!(source.contains(&format!("#[tauri::command]\n{signature}")), "{why}");
    }
    let code = &source[..source.find("#[cfg(test)]\nmod tests").expect("the tests")];
    assert_eq!(code.matches("#[tauri::command]").count(), COMMANDS.len(), "no other command");
    let manifest = include_str!("../../../build.rs");
    for command in COMMANDS {
        assert!(manifest.contains(&format!("\"{command}\",")), "build.rs names {command}");
    }
}
