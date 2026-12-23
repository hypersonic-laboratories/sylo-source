//! Tauri's build step: it reads tauri.conf.json, compiles Tauri's permission files, and on Windows compiles the icon and the app's manifest
//! into the executable. It declares the page's commands in the app's own manifest, so they answer only where a capability grants them: the
//! window `main`, at the app's own address (capabilities/hands.json for the host and the app's settings, capabilities/device.json for this
//! computer's own: the updates, its keys and its crypto core, notifications and error reports, capabilities/home.json for how your Sylo's
//! runtime on this computer stands, capabilities/local-model.json for the computer's own model apps). No capability grants the page any of Tauri's
//! own commands, or any of the updater plugin's.

/// The page's commands, as `hands::commands::COMMANDS`, `device::COMMANDS`, `home::commands::COMMANDS`, `local_model::COMMANDS`, `home::bucket::commands::COMMANDS` and then `saved_download::COMMANDS` list them; tests check that
/// these, and the capabilities, name the same ones.
const COMMANDS: &[&str] = &[
    "hands_state",
    "hands_wait",
    "hands_activity",
    "hands_request_permission",
    "hands_open_settings",
    "hands_set_policy",
    "hands_pause",
    "hands_choose",
    "hands_token",
    "hands_unlink",
    "login_item_get",
    "login_item_set",
    "app_relaunch",
    "window_tint",
    "hands_set_keep_awake",
    "update_state",
    "update_install",
    "update_check",
    "update_open_download",
    "hands_take_join",
    "hands_reset_permission",
    "hands_set_remote",
    "hands_relink",
    "hands_place",
    "notify_show",
    "notify_previews_get",
    "notify_previews_set",
    "diagnostics_take",
    "hands_set_slack_code",
    "hands_session",
    "hands_session_forget",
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
    "home_status",
    "home_take_in",
    "home_cancel",
    "home_leave",
    "home_updates",
    "home_update_needed",
    "home_settings",
    "home_keep_awake",
    "local_model_probe",
    "local_model_probe_address",
    "local_model_test",
    "local_model_use",
    "local_model_forget",
    "drive_bucket_add",
    "drive_bucket_list",
    "drive_bucket_remove",
    "saved_file",
    "saved_reveal",
    "browser_open",
    "browser_show",
    "browser_hide",
    "browser_go",
    "browser_close",
    "browser_state",
    "browser_picture",
    "browser_zoom",
    "browser_clear",
    "terminal_open",
    "terminal_write",
    "terminal_resize",
    "terminal_read",
    "terminal_close",
    "changes_review",
    "changes_diff",
    "zoom_key",
    "code_local_attach",
    "code_local_data",
    "code_local_send",
    "code_local_start",
];

/// Windows' application manifest: Common Controls 6, which `common-controls-v6` (Tauri's, muda's, tray-icon's) imports from. Tauri's build puts
/// it in the app's resource, which only the app's program links; the library's test harness, which builds a Tauri app too (the update tests'
/// mock), then imports what comctl32 exports only under that manifest and Windows refuses to start it (STATUS_ENTRYPOINT_NOT_FOUND). So the
/// linker embeds it instead, in every program this package makes, and the resource carries none, so no program has two.
const WINDOWS_MANIFEST: &str = "windows/app.manifest";

fn main() {
    let mut attributes = tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS));
    let target = |key: &str| std::env::var(key).unwrap_or_default();
    if target("CARGO_CFG_TARGET_OS") == "windows" && target("CARGO_CFG_TARGET_ENV") == "msvc" {
        let manifest = std::path::Path::new(&target("CARGO_MANIFEST_DIR")).join(WINDOWS_MANIFEST);
        println!("cargo:rerun-if-changed={WINDOWS_MANIFEST}");
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
        attributes = attributes.windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
    }
    if let Err(error) = tauri_build::try_build(attributes) {
        println!("{error:#}");
        std::process::exit(1);
    }
}
