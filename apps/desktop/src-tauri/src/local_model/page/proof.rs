//! The proof against a real model app, which a person or a worker runs by hand (it needs one) on any system: `SYLO_PROOF_ADDRESS` is the address as it is
//! typed (a private network address of the computer the app listens on, to prove a typed address that is not the loopback), `SYLO_PROOF_OUT` a file to write
//! what was found to, and optionally `SYLO_PROOF_KEY` and `SYLO_PROOF_MODEL`. It does what the page does, in the page's order, against that app: refused
//! addresses, the look, the choice refused before the test, the test, the choice kept after it, the app called through the forwarder the runtime and the
//! link use, another model refused, and the choice forgotten. Beside the unit tests it is `cargo test --lib real_app -- --ignored --nocapture`.

use serde_json::{Value, json};

use crate::local_model::App;
use crate::local_model::choice::Files;
use crate::local_model::page::{self, Asked};

fn asked<'a>(app: &'a str, model: &'a str, context: u64, address: Option<&'a str>, key: Option<&'a str>) -> Asked<'a> {
    Asked { app, model, context, address, key }
}

/// A folder of this run's own, removed with it.
struct Scratch(std::path::PathBuf);

impl Scratch {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "sylo-proof-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |time| time.as_nanos())
        ));
        std::fs::create_dir_all(&path).expect("a scratch folder");
        Self(path)
    }

    fn path(&self) -> &std::path::Path {
        &self.0
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Runs the proof; panics on the first thing that is not as it should be.
pub fn run() {
    let env = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
    let address = env("SYLO_PROOF_ADDRESS").expect("SYLO_PROOF_ADDRESS");
    let key = env("SYLO_PROOF_KEY");
    let key = key.as_deref();
    let dir = Scratch::new();
    let files = Files::under(dir.path()).with_keys(crate::local_model::stub::keystore(dir.path()));
    let mut found = serde_json::Map::new();
    found.insert(String::from("os"), json!(std::env::consts::OS));

    // refused addresses, as typed, on this system's own resolver-free path
    let mut refusals = serde_json::Map::new();
    for typed in [
        "http://example.com:8080/v1",
        "http://localhost.evil.test:8080",
        "http://1.1.1.1:80/v1",
        "http://8.8.8.8:8080",
        "http://169.254.169.254/latest",
        "https://192.168.1.20:8000/v1",
        "http://[::ffff:8.8.8.8]:80",
    ] {
        refusals.insert(typed.to_owned(), page::probed_address(typed, None, 0, 16 << 30));
    }
    found.insert(String::from("refused"), Value::Object(refusals));

    // probe
    let shown = page::probed_address(&address, key, 0, 0);
    assert_eq!(shown["ok"], json!(true), "{shown}");
    let app = shown["apps"][0]["app"].as_str().expect("an app").to_owned();
    let models = shown["apps"][0]["models"].as_array().expect("models").clone();
    let model = env("SYLO_PROOF_MODEL").or_else(|| models.first().and_then(|model| model["id"].as_str().map(str::to_owned))).expect("a model");
    found.insert(String::from("probe"), json!({"app": app, "state": shown["apps"][0]["state"], "models": models.len(), "model": model, "maxContext": models.iter().find(|m| m["id"] == json!(model)).map(|m| m["maxContext"].clone())}));
    let context = 8192_u64;

    // the choice before the test: refused by Rust
    let before = page::chosen(&files, &asked(&app, &model, context, Some(&address), key), 0, 0);
    assert_eq!(before, json!({"ok": false, "code": "not_tested"}), "{before}");
    assert_eq!(files.read(0), None);
    found.insert(String::from("use_before_test"), before);

    // the test: tool use and the room, on the real app
    let outcome = page::tested(&asked(&app, &model, context, Some(&address), key), 0);
    found.insert(String::from("test"), outcome.clone());
    assert!(matches!(outcome["verdict"].as_str(), Some("passed" | "too_slow")), "{outcome}");

    // the choice after it: written, here, on this system
    let after = page::chosen(&files, &asked(&app, &model, context, Some(&address), key), 0, 0);
    assert_eq!(after, json!({"ok": true}), "{after}");
    let path = dir.path().join(crate::local_model::choice::FOLDER).join(crate::local_model::choice::FILE);
    #[cfg(unix)]
    let modes = {
        use std::os::unix::fs::PermissionsExt as _;
        json!({"file": format!("{:o}", std::fs::metadata(&path).expect("file").permissions().mode() & 0o777), "folder": format!("{:o}", std::fs::metadata(path.parent().expect("folder")).expect("folder").permissions().mode() & 0o777)})
    };
    #[cfg(not(unix))]
    let modes = json!(null);
    let kept = std::fs::read_to_string(&path).expect("the file");
    found.insert(String::from("saved"), json!({"ok": after, "path_ends_with": "model/choice.json", "modes": modes, "has_key": key.is_some(), "key_in_file": key.is_some_and(|key| kept.contains(key)), "tested_stamp": kept.contains("\"tested\":true")}));

    // the real call, through the forwarder the runtime and the link use
    let chat =
        json!({"model": model, "messages": [{"role": "user", "content": "Reply with the single word: pong"}], "max_tokens": 16, "stream": false}).to_string();
    let kind = App::parse(&app).expect("a kind");
    let waits = crate::local_model::forward::LIVE;
    let mut passed = crate::local_model::forward::forward(&files, Some(kind), chat.as_bytes(), 0, waits, &crate::local_model::http::Cancel::new())
        .unwrap_or_else(|refused| panic!("{refused:?}"));
    let status = passed.status;
    let mut text = String::new();
    std::io::Read::read_to_string(&mut passed.body, &mut text).expect("a body");
    found.insert(String::from("call"), json!({"status": status, "body_head": text.chars().take(240).collect::<String>()}));
    assert_eq!(status, 200);

    // another model is never sent
    let other = json!({"model": "some-other-model", "messages": []}).to_string();
    let refused = crate::local_model::forward::forward(&files, Some(kind), other.as_bytes(), 0, waits, &crate::local_model::http::Cancel::new());
    found.insert(String::from("call_other_model"), json!(refused.err().map(|refused| (refused.status, refused.code))));

    assert_eq!(page::forgotten(&files), json!({"ok": true}));
    assert!(!path.exists());
    found.insert(String::from("forgotten"), json!(true));
    let out = Value::Object(found);
    println!("{out:#}");
    if let Some(file) = env("SYLO_PROOF_OUT") {
        std::fs::write(file, format!("{out:#}\n")).expect("the evidence");
    }
}
