//! The window's commands for buckets, which `capabilities/drive-buckets.json` grants to the window `main` at the app's own address and nothing else. Each
//! answers `{ok: true, ...}` or `{ok: false, code}` (a check that failed also names its `step`); none answers a key, and none logs one.
//! - `drive_bucket_add {fields}`: the fields are checked, then the round trip (`check`) runs against the bucket, and only when it passes are the key and the
//!   place kept (`store`): `{ok: true, id}`. A failure writes nothing and answers `{ok: false, step, code, status?}`;
//! - `drive_bucket_list`: the places without their address or key, and this disk's free bytes, so the page can say whether a bucket's files fit;
//! - `drive_bucket_remove {id}`: marks the place as leaving. The runtime moves its files and the agent forgets the place once it is empty.

use serde_json::{Value, json};
use tauri::AppHandle;

/// The page's commands for buckets: build.rs's app manifest and `capabilities/drive-buckets.json` name exactly these, which a test checks.
pub const COMMANDS: [&str; 3] = ["drive_bucket_add", "drive_bucket_list", "drive_bucket_remove"];

fn unavailable() -> Value {
    json!({ "ok": false, "code": "unavailable" })
}

/// Checks the bucket and keeps it.
#[tauri::command]
async fn drive_bucket_add(handle: AppHandle, fields: Value) -> Value {
    tauri::async_runtime::spawn_blocking(move || live::add(&handle, &fields)).await.unwrap_or_else(|_| unavailable())
}

/// The places and this disk's free bytes.
#[tauri::command]
async fn drive_bucket_list(handle: AppHandle) -> Value {
    tauri::async_runtime::spawn_blocking(move || live::list(&handle)).await.unwrap_or_else(|_| unavailable())
}

/// Marks the place `id` as leaving.
#[tauri::command]
async fn drive_bucket_remove(handle: AppHandle, id: String) -> Value {
    tauri::async_runtime::spawn_blocking(move || live::remove(&handle, &id)).await.unwrap_or_else(|_| unavailable())
}

/// The commands' handler: exactly `COMMANDS`.
pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![drive_bucket_add, drive_bucket_list, drive_bucket_remove]
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
mod live {
    use serde_json::{Value, json};
    use tauri::{AppHandle, Manager};

    use super::super::check;
    use super::super::endpoint;
    use super::super::store::{self, Buckets, Opened, Place, Signer};
    use super::unavailable;
    use crate::home::Places;

    /// The places of this app's data folder and the keystore its keys are in.
    fn buckets_of(handle: &AppHandle) -> Option<Buckets> {
        let data = handle.path().app_local_data_dir().ok()?;
        let keys = handle.try_state::<std::sync::Arc<crate::native::Native>>().and_then(|native| native.keys())?;
        Some(Buckets::under(&data).with_keys(keys.system()))
    }

    pub fn add(handle: &AppHandle, fields: &Value) -> Value {
        let Some(buckets) = buckets_of(handle) else { return unavailable() };
        added(&buckets, fields, runtime_port(handle), now())
    }

    pub fn list(handle: &AppHandle) -> Value {
        let Some(buckets) = buckets_of(handle) else { return unavailable() };
        let free = Places::of(&handle.config().identifier).and_then(|places| crate::home::agent::free_bytes(&places.objects())).unwrap_or(0);
        listed(&buckets, free, runtime_port(handle))
    }

    pub fn remove(handle: &AppHandle, id: &str) -> Value {
        let Some(buckets) = buckets_of(handle) else { return unavailable() };
        removed(&buckets, id, runtime_port(handle))
    }

    /// The port the runtime of a Sylo that lives here listens on, which no plain address may name (0 where none does).
    fn runtime_port(handle: &AppHandle) -> u16 {
        let Some(places) = Places::of(&handle.config().identifier) else { return 0 };
        let Ok(text) = std::fs::read(places.root().join(crate::home::keeper::LOCAL_FILE)) else { return 0 };
        serde_json::from_slice::<Value>(&text).ok().and_then(|local| local["port"].as_u64()).and_then(|port| u16::try_from(port).ok()).unwrap_or(0)
    }

    fn now() -> u64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_secs())
    }

    fn refused(code: &str) -> Value {
        json!({ "ok": false, "step": "fields", "code": code })
    }

    /// The text of a field, if it is one.
    fn text<'a>(fields: &'a Value, name: &str) -> Option<&'a str> {
        fields.get(name).and_then(Value::as_str)
    }

    /// Checks `fields`, runs the round trip, and keeps the place and its key only when it passes.
    pub fn added(buckets: &Buckets, fields: &Value, runtime: u16, now: u64) -> Value {
        let (Some(name), Some(address), Some(bucket), Some(region)) =
            (text(fields, "name"), text(fields, "endpoint"), text(fields, "bucket"), text(fields, "region"))
        else {
            return refused("fields");
        };
        let Ok(endpoint) = endpoint::parse(address, runtime) else { return refused("endpoint") };
        if !store::name_ok(name) {
            return refused("name");
        }
        if !store::bucket_ok(bucket) {
            return refused("bucket");
        }
        if !store::region_ok(region) {
            return refused("region");
        }
        let (Some(key_id), Some(secret)) = (text(fields, "keyId"), text(fields, "secret")) else { return refused("keys") };
        let Some(signer) = Signer::new(key_id, secret, region) else { return refused("keys") };
        let Some(capacity) = fields.get("capacity").and_then(Value::as_u64).filter(|capacity| store::capacity_ok(*capacity)) else {
            return refused("capacity");
        };
        let Some(path_style) = fields.get("pathStyle").and_then(Value::as_bool) else { return refused("fields") };
        if buckets.places(runtime).len() >= store::MAX_PLACES {
            return refused("full");
        }
        let Ok(id) = store::new_id() else { return unavailable() };
        let place = Place {
            id: id.clone(),
            name: name.trim().to_owned(),
            endpoint,
            bucket: bucket.to_owned(),
            region: region.to_owned(),
            path_style,
            capacity,
            leaving: false,
            tested: now,
        };
        let opened = Opened { place, signer };
        if let Err(failed) = check::run(&opened) {
            let mut answer = json!({ "ok": false, "step": failed.step, "code": failed.code });
            if let Some(status) = failed.status {
                answer["status"] = json!(status);
            }
            return answer;
        }
        match buckets.write(&opened.place, key_id, secret, runtime) {
            Ok(()) => json!({ "ok": true, "id": id }),
            Err(_) => json!({ "ok": false, "step": "keep", "code": "failed" }),
        }
    }

    /// `{ok, free, places: [{id, name, capacity, leaving}]}`.
    pub fn listed(buckets: &Buckets, free: u64, runtime: u16) -> Value {
        let places: Vec<Value> = buckets
            .places(runtime)
            .iter()
            .map(|place| json!({ "id": place.id, "name": place.name, "capacity": place.capacity, "leaving": place.leaving }))
            .collect();
        json!({ "ok": true, "free": free, "places": places })
    }

    /// Marks `id` as leaving and nothing else.
    pub fn removed(buckets: &Buckets, id: &str, runtime: u16) -> Value {
        if !store::id_ok(id) {
            return json!({ "ok": false, "code": "no_place" });
        }
        match buckets.leave(id, runtime) {
            Ok(true) => json!({ "ok": true }),
            Ok(false) => json!({ "ok": false, "code": "no_place" }),
            Err(_) => unavailable(),
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod live {
    use serde_json::Value;
    use tauri::AppHandle;

    use super::unavailable;

    pub fn add(_: &AppHandle, _: &Value) -> Value {
        unavailable()
    }

    pub fn list(_: &AppHandle) -> Value {
        unavailable()
    }

    pub fn remove(_: &AppHandle, _: &str) -> Value {
        unavailable()
    }
}

#[cfg(all(test, any(target_os = "macos", target_os = "windows")))]
mod tests;
