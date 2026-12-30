//! The window's scheme: who may ask, what each route answers, the crypto core's instances through it, and that nothing key-like ever comes
//! back to the page.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{Value, json};
use sylo_crypto_wasm::tape::{self, Tape};
use tauri::http::{Request, StatusCode, header};

use super::{MAX_BODY, MAX_INSTANCES, Native, ROUTES, Refused, Route, ShelfAct, route};
use crate::chats::shelf::Shelf;
use crate::hands::b64u;
use crate::keys::soft::{Presence, SoftKeys};
use crate::keys::{Keys, Refusal};

/// A check of the person that always passes, as a person who answers yes.
struct Yes;

impl Presence for Yes {
    fn check(&self, _prompt: &str) -> Result<(), Refusal> {
        Ok(())
    }
}

struct Folder(std::path::PathBuf);

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn native(name: &str) -> (Native, Folder) {
    let dir = std::env::temp_dir().join(format!("sylo-native-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let keys = Keys::new(Box::new(SoftKeys::new(dir.join("keys"), Arc::new(Yes), false)));
    (Native::new(Some(keys)), Folder(dir))
}

fn request(path: &str, origin: Option<&str>, body: Vec<u8>) -> Request<Vec<u8>> {
    let mut built = Request::builder().method("POST").uri(format!("sylo://localhost/{path}"));
    if let Some(origin) = origin {
        built = built.header(header::ORIGIN, origin);
    }
    built.body(body).unwrap()
}

/// Asks as the window's page does, and gives the status and the answer's text.
fn ask(native: &Native, path: &str, body: Vec<u8>) -> (StatusCode, String) {
    let answer = native.answer("main", request(path, Some("tauri://localhost"), body));
    assert_eq!(answer.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).map(|value| value.to_str().unwrap()), Some("tauri://localhost"));
    (answer.status(), String::from_utf8(answer.body().clone()).unwrap())
}

fn json_of(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}

fn call_tape(operation: &str, args: Vec<(&str, Tape)>) -> Vec<u8> {
    let members: BTreeMap<String, Tape> = args.into_iter().map(|(name, value)| (String::from(name), value)).collect();
    let mut out = Vec::new();
    tape::write(&Tape::Array(vec![Tape::text(operation), Tape::Map(members)]), &mut out).unwrap();
    out
}

/// A call through the scheme: its status digit and its output tape.
fn call(native: &Native, instance: u64, operation: &str, args: Vec<(&str, Tape)>) -> (u8, Tape) {
    let (status, text) = ask(native, &format!("crypto/call/{instance}"), call_tape(operation, args));
    assert_eq!(status, StatusCode::OK);
    let (digit, output) = text.split_at(1);
    (digit.parse().unwrap(), tape::read(&b64u::decode(output).unwrap()).unwrap())
}

#[test]
fn every_route_reads_and_nothing_else_does() {
    assert_eq!(route("sylo://localhost/crypto/make"), Ok(Route::Make));
    assert_eq!(route("sylo://localhost/crypto/call/7"), Ok(Route::Call(7)));
    assert_eq!(route("sylo://localhost/crypto/end/18446744073709551615"), Ok(Route::End(u64::MAX)));
    assert_eq!(route("sylo://localhost/crypto/import/3/12"), Ok(Route::Import(3, 12)));
    for known in ROUTES.iter().filter(|known| known.starts_with("keys/")) {
        assert_eq!(route(&format!("sylo://localhost/{known}")), Ok(Route::Keys(known)));
    }
    for other in [
        "sylo://localhost/",
        "sylo://localhost/crypto/call/0",
        "sylo://localhost/crypto/call/+1",
        "sylo://localhost/crypto/call/1a",
        "sylo://localhost/crypto/call/",
        "sylo://localhost/crypto/import",
        "sylo://localhost/crypto/import/3",
        "sylo://localhost/crypto/import/3/",
        "sylo://localhost/crypto/import/0/1",
        "sylo://localhost/crypto/import/3/0",
        "sylo://localhost/crypto/import/3/+1",
        "sylo://localhost/crypto/import/3/1/2",
        "sylo://localhost/crypto/import/3/..%2Fetc",
        "sylo://localhost/crypto/import/3/%2Fetc%2Fpasswd",
        "sylo://localhost/crypto/import/3/1?path=/etc/passwd",
        "sylo://localhost/crypto/make?x=1",
        "sylo://localhost/keys/sign_now#x",
        "sylo://localhost/keys/export",
        "sylo://localhost/keys/sign",
        "sylo://example.com/crypto/make",
        "sylo://localhost.example.com/crypto/make",
        "https://sylo.localhost/crypto/make",
        "tauri://localhost/crypto/make",
    ] {
        assert_eq!(route(other), Err(Refused::NotFound), "{other}");
    }
    let listed: Vec<&str> = ROUTES.to_vec();
    assert_eq!(listed.len(), 23);
    assert!(listed.iter().all(|route| route.starts_with("crypto/") || route.starts_with("keys/") || route.starts_with("shelf/") || *route == "home/facts"));
    assert_eq!(route("sylo://localhost/home/facts"), Ok(Route::HomeFacts));
}

fn shelf_route(act: ShelfAct, key: Option<&str>) -> Route {
    Route::Shelf(act, String::from("sylo-chats"), key.map(String::from))
}

// The store's routes name a shelf and a key of its safe set and nothing else: no path, no other shelf, no name a disk could read as more.
#[test]
fn the_stores_routes_read_and_no_other_name_does() {
    assert_eq!(route("sylo://localhost/shelf/open/sylo-chats"), Ok(shelf_route(ShelfAct::Open, None)));
    assert_eq!(route("sylo://localhost/shelf/clear/sylo-chats"), Ok(shelf_route(ShelfAct::Clear, None)));
    assert_eq!(route("sylo://localhost/shelf/get/sylo-chats/owner"), Ok(shelf_route(ShelfAct::Get, Some("owner"))));
    assert_eq!(route("sylo://localhost/shelf/set/sylo-chats/s:17"), Ok(shelf_route(ShelfAct::Set, Some("s:17"))));
    assert_eq!(route("sylo://localhost/shelf/remove/sylo-chats/index"), Ok(shelf_route(ShelfAct::Remove, Some("index"))));
    for known in ROUTES.iter().filter(|known| known.starts_with("shelf/")) {
        let key = if matches!(*known, "shelf/open" | "shelf/clear") { "" } else { "/owner" };
        assert!(matches!(route(&format!("sylo://localhost/{known}/sylo-chats{key}")), Ok(Route::Shelf(..))), "{known}");
    }
    for other in [
        "sylo://localhost/shelf/",
        "sylo://localhost/shelf/open",
        "sylo://localhost/shelf/open/",
        "sylo://localhost/shelf/open/sylo-cache",
        "sylo://localhost/shelf/open/sylo-chats/owner",
        "sylo://localhost/shelf/get/sylo-chats",
        "sylo://localhost/shelf/get/sylo-chats/",
        "sylo://localhost/shelf/get/sylo-chats/owner/more",
        "sylo://localhost/shelf/get/sylo-chats/..",
        "sylo://localhost/shelf/get/sylo-chats/../keys/x",
        "sylo://localhost/shelf/get/../keys/owner",
        "sylo://localhost/shelf/get/sylo-chats/%2E%2E",
        "sylo://localhost/shelf/get/sylo-chats/..%2Fkeys",
        "sylo://localhost/shelf/get/sylo-chats/Owner",
        "sylo://localhost/shelf/get/sylo-chats/.owner",
        "sylo://localhost/shelf/get/sylo-chats/s:1:2",
        "sylo://localhost/shelf/get/sylo-chats/owner?x=1",
        "sylo://localhost/shelf/get/sylo-chats/owner#x",
        "sylo://localhost/shelf/get/sylo-vault-copy/owner",
        "sylo://localhost/shelf/read/sylo-chats/owner",
        "sylo://localhost/shelf/clear/sylo-chats/owner",
        "sylo://localhost/shelf/list/sylo-chats",
        "sylo://example.com/shelf/open/sylo-chats",
    ] {
        assert_eq!(route(other), Err(Refused::NotFound), "{other}");
    }
}

// The window's own page keeps, reads, replaces, removes and wipes values through the scheme; another origin, another window or another method reaches
// nothing and learns nothing, and a computer with no store says so.
#[test]
fn the_page_keeps_its_sealed_chats_through_the_scheme_and_nothing_else_reaches_them() {
    let (native, dir) = native("shelf");
    let native = native.with_chats(Shelf::in_app_data(&dir.0));
    assert_eq!(ask(&native, "shelf/open/sylo-chats", Vec::new()), (StatusCode::OK, String::from("1")));
    assert_eq!(ask(&native, "shelf/get/sylo-chats/owner", Vec::new()), (StatusCode::OK, String::from("0")));
    assert_eq!(ask(&native, "shelf/set/sylo-chats/s:1", vec![0, 1, 254, 255]), (StatusCode::OK, String::from("1")));
    assert_eq!(ask(&native, "shelf/get/sylo-chats/s:1", Vec::new()), (StatusCode::OK, format!("1{}", b64u::encode(&[0, 1, 254, 255]))));
    assert_eq!(ask(&native, "shelf/set/sylo-chats/s:2", Vec::new()), (StatusCode::OK, String::from("1")));
    assert_eq!(ask(&native, "shelf/get/sylo-chats/s:2", Vec::new()), (StatusCode::OK, String::from("1")), "an empty value is kept, and told from none");
    assert_eq!(ask(&native, "shelf/remove/sylo-chats/s:2", Vec::new()), (StatusCode::OK, String::from("1")));
    assert_eq!(ask(&native, "shelf/get/sylo-chats/s:2", Vec::new()).1, "0");
    // what lies on the disk is the value the page sent, sealed by it, under the store's folder in the app's data
    assert_eq!(std::fs::read(dir.0.join("chats/sylo-chats/v.s.1")).expect("kept"), [0, 1, 254, 255]);
    // a value past the limit is refused, and what was kept stays
    assert_eq!(ask(&native, "shelf/set/sylo-chats/s:1", vec![7; MAX_BODY]).0, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(ask(&native, "shelf/get/sylo-chats/s:1", Vec::new()).1, format!("1{}", b64u::encode(&[0, 1, 254, 255])));
    for (label, origin, method) in [
        ("main", None, "POST"),
        ("main", Some("https://www.google.com"), "POST"),
        ("main", Some("null"), "POST"),
        ("main", Some("tauri://localhost.example.com"), "POST"),
        ("other", Some("tauri://localhost"), "POST"),
        ("main", Some("tauri://localhost"), "GET"),
    ] {
        for (path, body) in [("shelf/get/sylo-chats/s:1", Vec::new()), ("shelf/set/sylo-chats/s:1", vec![9]), ("shelf/clear/sylo-chats", Vec::new())] {
            let mut built = Request::builder().method(method).uri(format!("sylo://localhost/{path}"));
            if let Some(origin) = origin {
                built = built.header(header::ORIGIN, origin);
            }
            let answer = native.answer(label, built.body(body).unwrap());
            assert_eq!(answer.status(), StatusCode::FORBIDDEN, "{label} {origin:?} {method} {path}");
            assert!(answer.body().is_empty() && answer.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());
        }
    }
    assert_eq!(std::fs::read(dir.0.join("chats/sylo-chats/v.s.1")).expect("kept"), [0, 1, 254, 255], "none of them wrote or wiped");
    assert_eq!(ask(&native, "shelf/clear/sylo-chats", Vec::new()), (StatusCode::OK, String::from("1")));
    assert_eq!(ask(&native, "shelf/get/sylo-chats/s:1", Vec::new()).1, "0");
    assert!(!dir.0.join("chats/sylo-chats").exists());
    // a bad name is no route; a computer with no store (no data folder) answers that it has none
    assert_eq!(ask(&native, "shelf/get/sylo-chats/../../keys/x", Vec::new()).0, StatusCode::NOT_FOUND);
    assert_eq!(ask(&Native::new(None), "shelf/open/sylo-chats", Vec::new()).0, StatusCode::SERVICE_UNAVAILABLE);
}

#[test]
fn only_the_windows_own_page_may_ask_and_others_learn_nothing() {
    let (native, _dir) = native("who");
    for (label, origin, method) in [
        ("main", None, "POST"),
        ("main", Some("https://www.google.com"), "POST"),
        ("main", Some("null"), "POST"),
        ("main", Some("tauri://localhost.example.com"), "POST"),
        ("main", Some("http://tauri.localhost"), "POST"),
        ("other", Some("tauri://localhost"), "POST"),
        ("main", Some("tauri://localhost"), "GET"),
        ("main", Some("tauri://localhost"), "OPTIONS"),
    ] {
        let mut built = Request::builder().method(method).uri("sylo://localhost/crypto/make");
        if let Some(origin) = origin {
            built = built.header(header::ORIGIN, origin);
        }
        let answer = native.answer(label, built.body(Vec::new()).unwrap());
        assert_eq!(answer.status(), StatusCode::FORBIDDEN, "{label} {origin:?} {method}");
        assert!(answer.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none(), "a page that isn't the app's can't read the refusal");
        assert!(answer.body().is_empty());
    }
    assert!(native.instance(1).is_none(), "nothing was made for any of them");
    // Each system's own spelling of the app's origin may.
    for origin in ["tauri://localhost", "https://tauri.localhost"] {
        let answer = native.answer("main", request("crypto/make", Some(origin), Vec::new()));
        assert_eq!(answer.status(), StatusCode::OK);
        assert_eq!(answer.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).unwrap(), origin);
        assert_eq!(answer.headers().get(header::CACHE_CONTROL).unwrap(), "no-store");
    }
}

#[test]
fn a_body_past_the_limit_is_refused_before_it_runs() {
    let (native, _dir) = native("limit");
    let (status, _) = ask(&native, "crypto/make", vec![0; MAX_BODY + 1]);
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert!(native.instance(1).is_none());
}

#[test]
fn the_page_reaches_the_phones_core_through_its_own_instances() {
    let (native, _dir) = native("core");
    let (status, made) = ask(&native, "crypto/make", Vec::new());
    assert_eq!(status, StatusCode::OK);
    let instance = json_of(&made)["instance"].as_u64().unwrap();
    let (done, version) = call(&native, instance, "version", vec![]);
    let Tape::Map(version) = &version else { panic!("a map") };
    assert_eq!((done, version["abi"].clone(), version["testInputs"].clone()), (0, Tape::Int(2), Tape::Bool(false)));
    assert_eq!(call(&native, instance, "instance.init", vec![("environment", Tape::text("staging"))]).0, 0);
    // A dev device's file never comes out, whatever the page asks: the native instance's refusal, by its words.
    let made = call(&native, instance, "dev.create", vec![]).1;
    let Tape::Map(made) = &made else { panic!("a map") };
    let exported = call(&native, instance, "dev.export", vec![("handle", made["handle"].clone())]);
    assert_eq!(exported, (2, Tape::text("this device's keys are the platform's: a dev device's file never leaves a native instance")));
    // Two instances are two: one's handles mean nothing in the other.
    let other = json_of(&ask(&native, "crypto/make", Vec::new()).1)["instance"].as_u64().unwrap();
    assert_ne!(other, instance);
    assert_eq!(call(&native, other, "instance.init", vec![("environment", Tape::text("staging"))]).0, 0);
    assert_eq!(call(&native, other, "dev.info", vec![("handle", made["handle"].clone())]).0, 2, "no such handle there");
    // Ended, it answers nothing more; a number it never had is refused.
    assert_eq!(ask(&native, &format!("crypto/end/{instance}"), Vec::new()).0, StatusCode::OK);
    assert_eq!(ask(&native, &format!("crypto/call/{instance}"), call_tape("version", vec![])).0, StatusCode::BAD_REQUEST);
    assert_eq!(ask(&native, "crypto/call/999", call_tape("version", vec![])).0, StatusCode::BAD_REQUEST);
    // A page that loads again ends every instance the last one made.
    native.end_all();
    assert!(native.instance(other).is_none());
}

#[test]
fn a_page_gone_wrong_cant_make_instances_without_end() {
    let (native, _dir) = native("many");
    for _ in 0..MAX_INSTANCES {
        assert!(native.make().is_some());
    }
    assert_eq!(ask(&native, "crypto/make", Vec::new()).0, StatusCode::BAD_REQUEST);
    native.end(1);
    assert!(native.make().is_some(), "one ended makes room for one");
}

#[test]
fn the_keys_answer_their_synchronous_calls_by_json() {
    let (native, _dir) = native("keys");
    let keys = native.keys().unwrap();
    let made = keys.generate("sylo.tag.background", "background");
    assert_eq!(made["ok"], json!(true));
    let public: Vec<u8> = serde_json::from_value(made["publicKey"].clone()).unwrap();
    let (status, answer) = ask(&native, "keys/public", json!({"alias": "sylo.tag.background"}).to_string().into_bytes());
    assert_eq!((status, json_of(&answer)["publicKey"].clone()), (StatusCode::OK, json!(public)));
    let message = b"a connection proof";
    let signed = json_of(&ask(&native, "keys/sign_now", json!({"alias": "sylo.tag.background", "message": b64u::encode(message)}).to_string().into_bytes()).1);
    let signature: Vec<u8> = serde_json::from_value(signed["signature"].clone()).unwrap();
    assert!(sylo_crypto_native::soft::verifies(&public, message, &signature));
    let stored = ask(&native, "keys/store", json!({"name": "sylo.vault.tag", "bytes": b64u::encode(b"sealed")}).to_string().into_bytes());
    assert_eq!(json_of(&stored.1), json!({"ok": true}));
    assert_eq!(json_of(&ask(&native, "keys/load", json!({"name": "sylo.vault.tag"}).to_string().into_bytes()).1)["bytes"], json!(b"sealed".to_vec()));
    assert_eq!(json_of(&ask(&native, "keys/biometrics", Vec::new()).1), json!({"ok": true, "biometrics": "unavailable"}));
    assert_eq!(json_of(&ask(&native, "keys/software_fallback", Vec::new()).1), json!({"ok": true, "softwareFallback": false}));
    assert_eq!(json_of(&ask(&native, "keys/legacy", Vec::new()).1), json!({"ok": true, "legacy": false}));
    // The class `passkey` is the system store's word alone: this store (software keys) answers false, and the route is the page's one way to ask.
    let verified = ask(&native, "keys/user_verified", json!({"alias": "sylo.tag.background"}).to_string().into_bytes());
    assert_eq!((verified.0, json_of(&verified.1)), (StatusCode::OK, json!({"ok": true, "userVerified": false})));
    assert_eq!(ask(&native, "keys/user_verified", Vec::new()).0, StatusCode::BAD_REQUEST);
    // A body that doesn't hold what the call takes is refused, with nothing done.
    for body in
        [b"not json".to_vec(), b"[]".to_vec(), json!({"alias": 7}).to_string().into_bytes(), json!({"name": "x", "bytes": "%%%"}).to_string().into_bytes()]
    {
        assert_eq!(ask(&native, "keys/store", body).0, StatusCode::BAD_REQUEST);
    }
    // A presence key never signs through the synchronous way: that takes its check, which only a command makes.
    keys.generate("sylo.tag.passcode", "passcode");
    let refused = json_of(&ask(&native, "keys/sign_now", json!({"alias": "sylo.tag.passcode", "message": b64u::encode(message)}).to_string().into_bytes()).1);
    assert_eq!(refused["code"], json!("ERR_MISUSE"));
}

#[test]
fn a_computer_with_no_keys_answers_that_it_has_none() {
    let native = Native::new(None);
    assert_eq!(ask(&native, "keys/biometrics", Vec::new()).0, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(ask(&native, "crypto/make", Vec::new()).0, StatusCode::OK, "the core needs no keys of the system's");
}

/// Every byte string an answer holds, as text it might be written in: raw, hex, base64url, and JSON's array of numbers.
fn spellings(secret: &[u8]) -> Vec<String> {
    let hex: String = secret.iter().map(|byte| format!("{byte:02x}")).collect();
    let numbers = serde_json::to_string(secret).unwrap();
    vec![hex, b64u::encode(secret), numbers[1..numbers.len() - 1].to_owned()]
}

#[test]
fn nothing_key_like_crosses_to_the_page() {
    let (native, dir) = native("nothing-crosses");
    let keys = native.keys().unwrap();
    let message = b"an approval's statement";
    let mut answers: Vec<String> = Vec::new();
    for (alias, purpose) in [("sylo.t.background", "background"), ("sylo.t.passcode", "passcode"), ("sylo.t.vault", "vault")] {
        answers.push(keys.generate(alias, purpose).to_string());
        answers.push(ask(&native, "keys/public", json!({"alias": alias}).to_string().into_bytes()).1);
        answers.push(ask(&native, "keys/asks_person", json!({"alias": alias}).to_string().into_bytes()).1);
        answers.push(ask(&native, "keys/user_verified", json!({"alias": alias}).to_string().into_bytes()).1);
    }
    answers.push(ask(&native, "keys/sign_now", json!({"alias": "sylo.t.background", "message": b64u::encode(message)}).to_string().into_bytes()).1);
    answers.push(keys.sign("sylo.t.passcode", message, "Confirm it's you").to_string());
    let hold = json_of(&ask(&native, "keys/hold_begin", json!({"prompt": "Confirm it's you"}).to_string().into_bytes()).1)["handle"].as_u64().unwrap();
    answers.push(keys.hold_sign(hold, "sylo.t.passcode", message, "Confirm it's you", std::time::Instant::now).to_string());
    answers.push(keys.hold_sign(hold, "sylo.t.passcode", b"its request proof", "Confirm it's you", std::time::Instant::now).to_string());
    let peer = sylo_crypto_native::soft::SoftKey::generate().unwrap().public().unwrap();
    answers.push(keys.agree("sylo.t.vault", &peer).to_string());
    // Every member any answer has is one of these, all public values or words: never a key's scalar or a file's bytes.
    let allowed = [
        "ok",
        "publicKey",
        "level",
        "signature",
        "shared",
        "bytes",
        "handle",
        "biometrics",
        "softwareFallback",
        "asksPerson",
        "userVerified",
        "code",
        "status",
    ];
    for answer in &answers {
        let value = json_of(answer);
        for name in value.as_object().unwrap().keys() {
            assert!(allowed.contains(&name.as_str()), "{name} in {answer}");
        }
    }
    // And no answer holds a key's private half, in any spelling, nor any key file's bytes.
    for entry in std::fs::read_dir(dir.0.join("keys")).unwrap() {
        let file = std::fs::read(entry.unwrap().path()).unwrap();
        let scalar = &file[file.len() - 32..];
        for spelling in spellings(scalar).iter().chain(spellings(&file).iter()) {
            assert!(answers.iter().all(|answer| !answer.contains(spelling.as_str())), "a key's bytes reached an answer");
        }
    }
    // The vault's ECDH answer is the x-coordinate the core asks for, as on a phone: 32 bytes, never the key.
    let shared: Vec<u8> = serde_json::from_value(json_of(answers.last().unwrap())["shared"].clone()).unwrap();
    assert_eq!(shared.len(), 32);
}

/// A home statement's and a move statement's signing inputs as the core prepares them, from a device of `keys`' passcode and background keys.
fn statement_messages(keys: &SoftKeys) -> Vec<Vec<u8>> {
    use crate::keys::{Purpose, Store};
    let listed: Vec<Tape> = [("background", Purpose::Background), ("passcode", Purpose::Passcode)]
        .into_iter()
        .map(|(role, purpose)| {
            let made = keys.generate(&format!("sylo.tag.{role}"), purpose).unwrap();
            Tape::Map(BTreeMap::from([(String::from("role"), Tape::text(role)), (String::from("pk"), Tape::Bytes(made.public.to_vec()))]))
        })
        .collect();
    let instance = sylo_crypto_native::Instance::new();
    let run = |operation: &str, args: Vec<(&str, Tape)>| {
        let outcome = instance.call(call_tape(operation, args));
        assert_eq!(outcome.status, 0, "{operation}");
        tape::read(&outcome.output).unwrap()
    };
    run("instance.init", vec![("environment", Tape::text("local"))]);
    let created = run("device.create", vec![("keys", Tape::Array(listed)), ("marker", Tape::text("dev"))]);
    let Tape::Map(created) = &created else { panic!("a map") };
    let handle = created["handle"].clone();
    let members = |pairs: Vec<(&str, Tape)>| Tape::Map(pairs.into_iter().map(|(name, value)| (String::from(name), value)).collect());
    let home = members(vec![
        ("account", Tape::Bytes(vec![1; 32])),
        ("prev", Tape::Bytes(vec![2; 32])),
        ("seq", Tape::Int(1)),
        ("to", Tape::Bytes(vec![3; 16])),
        ("at", Tape::Int(1_790_000_000_000)),
    ]);
    let moving = members(vec![
        ("account", Tape::Bytes(vec![1; 32])),
        ("bundle", Tape::Bytes(vec![2; 32])),
        ("to", Tape::Bytes(vec![3; 16])),
        ("at", Tape::Int(1_790_000_000_000)),
        ("exp", Tape::Int(1_790_000_600_000)),
    ]);
    [("home", home), ("home-move", moving)]
        .into_iter()
        .map(|(kind, members)| {
            let prepared =
                run("device.prepare", vec![("handle", handle.clone()), ("type", Tape::text(kind)), ("members", members), ("role", Tape::text("passcode"))]);
            let Tape::Map(prepared) = &prepared else { panic!("a map") };
            let Tape::Bytes(message) = &prepared["message"] else { panic!("bytes") };
            message.clone()
        })
        .collect()
}

#[test]
fn the_page_prepares_finishes_and_signs_no_home_or_move_statement() {
    let (native, _dir) = native("home-kinds");
    let (_, made) = ask(&native, "crypto/make", Vec::new());
    let instance = json_of(&made)["instance"].as_u64().unwrap();
    for operation in ["device.prepare", "device.finish", "dev.sign"] {
        for kind in ["home", "home-move"] {
            let (status, output) = call(&native, instance, operation, vec![("handle", Tape::Int(1)), ("type", Tape::text(kind))]);
            assert_eq!((status, output), (2, Tape::text(crate::keys::native_kinds::REFUSED)), "{operation} {kind}");
        }
        // Any other kind reaches the instance, which answers for itself.
        let (_, output) = call(&native, instance, operation, vec![("handle", Tape::Int(1)), ("type", Tape::text("intent"))]);
        assert_ne!(output, Tape::text(crate::keys::native_kinds::REFUSED), "{operation}");
    }

    // Nor does any of the page's ways to the keys sign one, whatever the page's own code did to get the message.
    let dir = std::env::temp_dir().join(format!("sylo-native-home-kinds-keys-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let soft = SoftKeys::new(dir.join("keys"), Arc::new(Yes), false);
    let messages = statement_messages(&soft);
    let keys = Keys::new(Box::new(soft));
    for message in &messages {
        let refused = |answer: Value| answer["ok"] == json!(false) && answer["code"] != json!(null);
        assert!(refused(keys.sign("sylo.tag.passcode", message, "Sign")), "keys_sign");
        let hold = keys.hold_begin("Sign", std::time::Instant::now())["handle"].as_u64().unwrap();
        assert!(refused(keys.hold_sign(hold, "sylo.tag.passcode", message, "Sign", std::time::Instant::now)), "keys_hold_sign");
        assert!(refused(keys.sign_now("sylo.tag.background", message)), "keys/sign_now");
    }
    assert_eq!(keys.sign_now("sylo.tag.background", b"no object's signing input")["ok"], json!(true), "anything else still signs");
    assert_eq!(keys.sign("sylo.tag.passcode", b"no object's signing input", "Sign")["ok"], json!(true));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn page_may_call_reads_the_call_and_lets_a_broken_one_through_to_its_instance() {
    use super::page_may_call;
    assert!(!page_may_call(&call_tape("device.prepare", vec![("type", Tape::text("home"))])));
    assert!(!page_may_call(&call_tape("device.prepare", vec![("type", Tape::text("host-proof"))])));
    assert!(!page_may_call(&call_tape("background.prepare", vec![("type", Tape::text("home-ticket"))])), "the background key alone too");
    assert!(!page_may_call(&call_tape("background.finish", vec![("type", Tape::text("tunnel-proof"))])));
    assert!(page_may_call(&call_tape("background.prepare", vec![("type", Tape::text("request-proof"))])), "a request proof is the page's to sign");
    for kind in ["home-ticket", "tunnel-proof", "home-receipt", "home-manifest"] {
        assert!(!page_may_call(&call_tape("device.finish", vec![("type", Tape::text(kind))])), "{kind}");
    }
    assert!(page_may_call(&call_tape("device.prepare", vec![("type", Tape::text("approval"))])));
    assert!(page_may_call(&call_tape("device.sign_head", vec![("type", Tape::text("home"))])), "no type is signed there");
    assert!(page_may_call(b"not a tape"));
}

#[test]
fn the_page_seals_no_alert_keys_and_opens_no_alert() {
    // A computer has no notification code to keep them for (crypto objects spec, rule 382), though its core is the phones' own.
    let (native, _dir) = native("alert-calls");
    let (_, made) = ask(&native, "crypto/make", Vec::new());
    let instance = json_of(&made)["instance"].as_u64().unwrap();
    for operation in ["talk.seal_alert_keys", "alert.request", "alert.open"] {
        assert!(!super::page_may_call(&call_tape(operation, vec![])), "{operation}");
        assert_eq!(call(&native, instance, operation, vec![]), (2, Tape::text(super::PHONES_ONLY)), "{operation}");
    }
    // Its other calls on a talk handle reach the instance, which answers for itself.
    let (_, output) = call(&native, instance, "talk.make_alert", vec![("handle", Tape::Int(1))]);
    assert_ne!(output, Tape::text(super::PHONES_ONLY));
}

/// What the page's refusal of a host proof says, as an instance's misuse.
const HOST_PROOF_REFUSED: &str = crate::keys::native_kinds::REFUSED;

/// A host proof's signing input as the core prepares it for a device of `keys`' background key, with that device's handle in `instance`.
fn host_proof_input(keys: &SoftKeys, instance: &sylo_crypto_native::Instance) -> (Tape, Vec<u8>, Vec<u8>) {
    use crate::keys::{Purpose, Store};
    let listed: Vec<Tape> = [("background", Purpose::Background), ("passcode", Purpose::Passcode)]
        .into_iter()
        .map(|(role, purpose)| {
            let made = keys.generate(&format!("sylo.tag.{role}"), purpose).unwrap();
            Tape::Map(BTreeMap::from([(String::from("role"), Tape::text(role)), (String::from("pk"), Tape::Bytes(made.public.to_vec()))]))
        })
        .collect();
    let run = |operation: &str, args: Vec<(&str, Tape)>| {
        let outcome = instance.call(call_tape(operation, args));
        assert_eq!(outcome.status, 0, "{operation}");
        tape::read(&outcome.output).unwrap()
    };
    run("instance.init", vec![("environment", Tape::text("local"))]);
    let created = run("device.create", vec![("keys", Tape::Array(listed)), ("marker", Tape::text("dev"))]);
    let Tape::Map(created) = &created else { panic!("a map") };
    let handle = created["handle"].clone();
    let members = Tape::Map(BTreeMap::from([
        (String::from("account"), Tape::Bytes(vec![1; 32])),
        (String::from("bundle"), Tape::Bytes(vec![2; 32])),
        (String::from("host"), Tape::text("host-mac-a")),
        (String::from("aud"), Tape::Bytes(vec![3; 32])),
        (String::from("at"), Tape::Int(1_790_000_000_000)),
    ]));
    let prepared =
        run("device.prepare", vec![("handle", handle.clone()), ("type", Tape::text("host-proof")), ("members", members), ("role", Tape::text("background"))]);
    let Tape::Map(prepared) = &prepared else { panic!("a map") };
    let (Tape::Bytes(message), Tape::Bytes(body)) = (&prepared["message"], &prepared["body"]) else { panic!("bytes") };
    (handle, message.clone(), body.clone())
}

#[test]
fn the_page_prepares_finishes_and_signs_no_host_proof_and_the_hosts_own_signer_still_does() {
    let (native, _dir) = native("host-proof-kinds");
    let (_, made) = ask(&native, "crypto/make", Vec::new());
    let instance = json_of(&made)["instance"].as_u64().unwrap();
    for operation in ["device.prepare", "device.finish", "dev.sign"] {
        let (status, output) = call(&native, instance, operation, vec![("handle", Tape::Int(1)), ("type", Tape::text("host-proof"))]);
        assert_eq!((status, output), (2, Tape::text(HOST_PROOF_REFUSED)), "{operation}");
        // Any other kind reaches the instance, which answers for itself.
        let (_, output) = call(&native, instance, operation, vec![("handle", Tape::Int(1)), ("type", Tape::text("approval"))]);
        assert_ne!(output, Tape::text(HOST_PROOF_REFUSED), "{operation}");
    }

    // A real host proof's signing input, as the core prepares it: refused on every one of the page's ways to the keys.
    let dir = std::env::temp_dir().join(format!("sylo-native-host-proof-keys-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let soft = SoftKeys::new(dir.join("keys"), Arc::new(Yes), false);
    let core = sylo_crypto_native::Instance::new();
    let (device, message, body) = host_proof_input(&soft, &core);
    let keys = Keys::new(Box::new(soft));
    let refused = |answer: Value| answer["ok"] == json!(false) && answer["code"] == json!("ERR_MISUSE");
    assert!(refused(keys.sign("sylo.tag.passcode", &message, "Sign")), "keys_sign");
    let hold = keys.hold_begin("Sign", std::time::Instant::now())["handle"].as_u64().unwrap();
    assert!(refused(keys.hold_sign(hold, "sylo.tag.passcode", &message, "Sign", std::time::Instant::now)), "keys_hold_sign");
    assert!(refused(keys.sign_now("sylo.tag.background", &message)), "keys/sign_now");
    let page = super::keys_answer(&keys, "keys/sign_now", json!({"alias": "sylo.tag.background", "message": b64u::encode(&message)}).to_string().as_bytes());
    assert!(refused(page.unwrap()), "keys/sign_now through the scheme");
    // A signing input whose body can't be read is refused too.
    let mut cut = message.clone();
    cut.pop();
    assert!(refused(keys.sign_now("sylo.tag.background", &cut)), "an unreadable signing input");

    // Anything else still signs.
    assert_eq!(keys.sign_now("sylo.tag.background", b"no object's signing input")["ok"], json!(true));
    assert_eq!(keys.sign("sylo.tag.passcode", b"no object's signing input", "Sign")["ok"], json!(true));

    // The host's own signer reaches the store itself (`hands::sign`): its proof signs and the core finishes it.
    let signature = keys.system().sign_now("sylo.tag.background", &message).unwrap();
    let finished = core.call(call_tape(
        "device.finish",
        vec![
            ("handle", device),
            ("type", Tape::text("host-proof")),
            ("role", Tape::text("background")),
            ("body", Tape::Bytes(body)),
            ("signature", Tape::Bytes(signature)),
        ],
    ));
    assert_eq!(finished.status, 0, "the host's own proof is finished");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The home keeper's own objects (crypto objects spec, rules 268, 270, 280 and 283), which only the keeper signs, with the home device's
/// background key (`home::keeper::device`).
const KEEPERS_KINDS: [&str; 4] = ["home-ticket", "tunnel-proof", "home-receipt", "home-manifest"];

/// An object's kind, its signing input and its body, as `device.prepare` gives them.
type Prepared = (&'static str, Vec<u8>, Vec<u8>);

/// A home ticket's and a tunnel proof's signing inputs as the core prepares them for a device of `keys`' background key in `instance`, with
/// that device's handle: what a compromised page would most want signed, to be the home to the person's other devices.
fn keepers_inputs(keys: &SoftKeys, instance: &sylo_crypto_native::Instance) -> (Tape, Vec<Prepared>) {
    let (device, _, _) = host_proof_input(keys, instance);
    let run = |operation: &str, args: Vec<(&str, Tape)>| {
        let outcome = instance.call(call_tape(operation, args));
        assert_eq!(outcome.status, 0, "{operation}: {:?}", tape::read(&outcome.output));
        tape::read(&outcome.output).unwrap()
    };
    let info = run("device.info", vec![("handle", device.clone())]);
    let Tape::Map(info) = &info else { panic!("a map") };
    let made = run("activation.create", vec![]);
    let Tape::Map(made) = &made else { panic!("a map") };
    let key = run("activation.channel_key", vec![("handle", made["handle"].clone())]);
    let Tape::Map(key) = &key else { panic!("a map") };
    let members = |pairs: Vec<(&str, Tape)>| Tape::Map(pairs.into_iter().map(|(name, value)| (String::from(name), value)).collect());
    let ticket = members(vec![
        ("account", Tape::Bytes(vec![1; 32])),
        ("bundle", Tape::Bytes(vec![2; 32])),
        ("device", info["id"].clone()),
        ("activation", made["keyObject"].clone()),
        ("key", key["key"].clone()),
        ("at", Tape::Int(1_790_000_000_000)),
        ("exp", Tape::Int(1_790_000_000_000 + 3_600_000)),
    ]);
    let proof = members(vec![
        ("account", Tape::Bytes(vec![1; 32])),
        ("bundle", Tape::Bytes(vec![2; 32])),
        ("challenge", Tape::Bytes(vec![4; 32])),
        ("ticket", Tape::Bytes(vec![5; 32])),
        ("at", Tape::Int(1_790_000_000_000)),
    ]);
    let inputs = [("home-ticket", ticket), ("tunnel-proof", proof)]
        .into_iter()
        .map(|(kind, members)| {
            let prepared =
                run("device.prepare", vec![("handle", device.clone()), ("type", Tape::text(kind)), ("members", members), ("role", Tape::text("background"))]);
            let Tape::Map(prepared) = &prepared else { panic!("a map") };
            let (Tape::Bytes(message), Tape::Bytes(body)) = (&prepared["message"], &prepared["body"]) else { panic!("bytes") };
            (kind, message.clone(), body.clone())
        })
        .collect();
    (device, inputs)
}

#[test]
fn the_page_prepares_finishes_and_signs_none_of_the_keepers_objects_and_the_keepers_own_signer_still_does() {
    let (native, _dir) = native("keeper-kinds");
    let (_, made) = ask(&native, "crypto/make", Vec::new());
    let instance = json_of(&made)["instance"].as_u64().unwrap();
    for operation in ["device.prepare", "device.finish", "dev.sign", "background.prepare", "background.finish"] {
        for kind in KEEPERS_KINDS {
            let (status, output) = call(&native, instance, operation, vec![("handle", Tape::Int(1)), ("type", Tape::text(kind))]);
            assert_eq!((status, output), (2, Tape::text(crate::keys::native_kinds::REFUSED)), "{operation} {kind}");
        }
    }
    for kind in KEEPERS_KINDS {
        assert!(crate::keys::native_kinds::NATIVE_ONLY.contains(&kind), "{kind} is the native code's alone");
    }

    // A real ticket's and tunnel proof's signing inputs, as the core prepares them: refused on every one of the page's ways to the keys.
    let dir = std::env::temp_dir().join(format!("sylo-native-keeper-kinds-keys-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let soft = SoftKeys::new(dir.join("keys"), Arc::new(Yes), false);
    let core = sylo_crypto_native::Instance::new();
    let (device, inputs) = keepers_inputs(&soft, &core);
    let keys = Keys::new(Box::new(soft));
    let refused = |answer: Value| answer["ok"] == json!(false) && answer["code"] == json!("ERR_MISUSE");
    for (kind, message, body) in inputs {
        assert!(refused(keys.sign("sylo.tag.passcode", &message, "Sign")), "keys_sign {kind}");
        let hold = keys.hold_begin("Sign", std::time::Instant::now())["handle"].as_u64().unwrap();
        assert!(refused(keys.hold_sign(hold, "sylo.tag.passcode", &message, "Sign", std::time::Instant::now)), "keys_hold_sign {kind}");
        assert!(refused(keys.sign_now("sylo.tag.background", &message)), "keys/sign_now {kind}");
        let page =
            super::keys_answer(&keys, "keys/sign_now", json!({"alias": "sylo.tag.background", "message": b64u::encode(&message)}).to_string().as_bytes());
        assert!(refused(page.unwrap()), "keys/sign_now through the scheme {kind}");

        // The keeper reaches the store itself (`home::keeper::device`): its object signs and the core finishes it.
        let signature = keys.system().sign_now("sylo.tag.background", &message).unwrap();
        let finished = core.call(call_tape(
            "device.finish",
            vec![
                ("handle", device.clone()),
                ("type", Tape::text(kind)),
                ("role", Tape::text("background")),
                ("body", Tape::Bytes(body)),
                ("signature", Tape::Bytes(signature)),
            ],
        ));
        assert_eq!(finished.status, 0, "{kind}: the keeper's own signature finishes");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

const IMPORT_AT: i64 = 1_790_000_000_000;
/// A made-up export in the format Chrome and the browsers built on it write: example sites and invented passwords only.
const EXPORT: &str = "name,url,username,password,note\nExample,https://login.example.com/signin,ana@example.com,correct horse,\nShop,https://shop.example.com/,ana,battery staple,gift list\nApp,android://com.example.app,ana,staple,\n";

/// A made-up RoboForm export as RoboForm writes one: its `Login` and `Pwd` columns, a site it matches loosely with an empty `Url`, a bookmark that
/// holds no login, and, after `Folder`, one quoted `RfFieldsV2` field for each form field a login saves, so a row has 8 or more fields under a
/// header of 8.
const ROBOFORM_EXPORT: &str = concat!(
    "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n",
    "Example,https://login.example.com/signin,https://login.example.com/,ana@example.com,correct horse,,Work,\"user$,Name,,TXT,formvalue-a\",\"pass$,Word,,PWD,formvalue-b\"\n",
    "Shop,,https://shop.example.com/,ana,battery staple,gift list,,\"q$,Q,,TXT,formvalue-c\"\n",
    "A bookmark,https://docs.example.com/,https://docs.example.com/,,,,Links,\n",
    "Forum,https://forum.example.com,,ana,,,,\"user$,Name,,txt,formvalue-h\",\"pass$,Word,,pwd,formvalue-i\"\n",
    "Mail,https://mail.example.com,,ana,staple pass,,,\"a$,A,,TXT,formvalue-d\",\"b$,B,,TXT,formvalue-e\",\"c$,C,,TXT,formvalue-f\",\"d$,D,,TXT,formvalue-g\"\n",
);

fn tape_member(value: &Tape, name: &str) -> Tape {
    let Tape::Map(members) = value else { panic!("a map") };
    members[name].clone()
}

/// A page's instance with a device whose vault is open: the handles an import asks for.
fn device_of(native: &Native, dir: &Folder) -> (u64, Tape, Tape) {
    use crate::keys::{Purpose, Store};
    let keys = SoftKeys::new(dir.0.join("import-keys"), Arc::new(Yes), false);
    let listed: Vec<Tape> = [("background", Purpose::Background), ("passcode", Purpose::Passcode)]
        .into_iter()
        .map(|(role, purpose)| {
            let made = keys.generate(&format!("sylo.tag.{role}"), purpose).unwrap();
            Tape::Map(BTreeMap::from([(String::from("role"), Tape::text(role)), (String::from("pk"), Tape::Bytes(made.public.to_vec()))]))
        })
        .collect();
    let instance = json_of(&ask(native, "crypto/make", Vec::new()).1)["instance"].as_u64().unwrap();
    assert_eq!(call(native, instance, "instance.init", vec![("environment", Tape::text("staging"))]).0, 0);
    let device = tape_member(&call(native, instance, "device.create", vec![("keys", Tape::Array(listed))]).1, "handle");
    let epochs = Tape::Array(
        ["core", "vault"]
            .map(|scope| {
                Tape::Map(BTreeMap::from([
                    (String::from("scope"), Tape::text(scope)),
                    (String::from("epoch"), Tape::Int(1)),
                    (String::from("from"), Tape::Int(IMPORT_AT)),
                ]))
            })
            .to_vec(),
    );
    let genesis = call(native, instance, "device.genesis", vec![("handle", device.clone()), ("at", Tape::Int(IMPORT_AT)), ("epochs", epochs)]);
    let head = tape_member(&genesis.1, "head");
    let chain = tape_member(&call(native, instance, "chain.open", vec![("heads", Tape::Array(vec![head])), ("pinned", Tape::Null)]).1, "handle");
    (instance, device, chain)
}

fn import_tape(device: &Tape, chain: &Tape) -> Vec<u8> {
    call_tape(
        "device.import_logins",
        vec![
            ("handle", device.clone()),
            ("chain", chain.clone()),
            ("held", Tape::Array(vec![])),
            ("neverFill", Tape::Array(vec![])),
            ("now", Tape::Int(IMPORT_AT + 60_000)),
        ],
    )
}

#[test]
fn an_export_the_person_picked_is_read_by_the_core_and_only_counts_come_back_to_the_page() {
    let (native, dir) = native("import");
    let (instance, device, chain) = device_of(&native, &dir);
    let file = dir.0.join("export.csv");
    std::fs::write(&file, EXPORT).unwrap();
    let token = native.hold_pick(file.clone()).unwrap();
    let (status, text) = ask(&native, &format!("crypto/import/{instance}/{token}"), import_tape(&device, &chain));
    assert_eq!(status, StatusCode::OK);
    assert!(!text.contains("correct horse"));
    let (digit, output) = text.split_at(1);
    assert_eq!(digit, "0");
    let imported = tape::read(&b64u::decode(output).unwrap()).unwrap();
    let counts = tape_member(&imported, "counts");
    assert_eq!((tape_member(&counts, "logins"), tape_member(&counts, "not_website")), (Tape::Int(2), Tape::Int(1)));
    let listed = tape_member(&imported, "records");
    let Tape::Array(records) = &listed else { panic!("records") };
    assert_eq!(records.len(), 2);
    // Sealed records and counts only: nothing of a password or a site is in what the page got back.
    let seen = format!("{imported:?}");
    for secret in ["correct horse", "battery staple", "example.com"] {
        assert!(!seen.contains(secret), "{secret}");
    }
    // The pick is kept until the person lets it go; letting it go keeps their file, and erasing deletes it.
    assert!(native.drop_pick(token, false));
    assert!(file.exists());
    assert!(!native.drop_pick(token, false), "a pick is dropped once");
    let again = native.hold_pick(file.clone()).unwrap();
    assert!(native.drop_pick(again, true));
    assert!(!file.exists());
}

#[test]
fn a_roboform_export_the_person_picked_gives_its_logins_through_the_same_route() {
    let (native, dir) = native("import-roboform");
    let (instance, device, chain) = device_of(&native, &dir);
    let file = dir.0.join("roboform.csv");
    std::fs::write(&file, ROBOFORM_EXPORT).unwrap();
    let token = native.hold_pick(file.clone()).unwrap();
    let (status, text) = ask(&native, &format!("crypto/import/{instance}/{token}"), import_tape(&device, &chain));
    assert_eq!(status, StatusCode::OK);
    let (digit, output) = text.split_at(1);
    assert_eq!(digit, "0");
    let imported = tape::read(&b64u::decode(output).unwrap()).unwrap();
    let counts = tape_member(&imported, "counts");
    // Four logins (one found by its match address, one whose password is only a form field, two with form fields after the folder), the bookmark counted as another kind of item and no row unreadable.
    assert_eq!((tape_member(&counts, "logins"), tape_member(&counts, "other"), tape_member(&counts, "unreadable")), (Tape::Int(4), Tape::Int(1), Tape::Int(0)));
    let listed = tape_member(&imported, "records");
    let Tape::Array(records) = &listed else { panic!("records") };
    assert_eq!(records.len(), 4);
    let seen = format!("{imported:?}");
    for secret in ["correct horse", "battery staple", "staple pass", "example.com", "gift list", "formvalue"] {
        assert!(!seen.contains(secret), "{secret}");
    }
    assert!(native.drop_pick(token, false));
    assert!(file.exists());
}

#[test]
fn a_page_can_only_import_a_file_the_person_picked() {
    let (native, dir) = native("import-picks");
    let (instance, device, chain) = device_of(&native, &dir);
    let file = dir.0.join("export.csv");
    std::fs::write(&file, EXPORT).unwrap();
    let tape = import_tape(&device, &chain);
    // A pick that was never made, a number the page guesses, and an instance that isn't there are refused with no work done.
    for path in [format!("crypto/import/{instance}/1"), format!("crypto/import/{instance}/2"), format!("crypto/import/{instance}/99999")] {
        assert_eq!(ask(&native, &path, tape.clone()).0, StatusCode::BAD_REQUEST, "{path}");
    }
    let token = native.hold_pick(file.clone()).unwrap();
    assert_eq!(ask(&native, &format!("crypto/import/999/{token}"), tape.clone()).0, StatusCode::BAD_REQUEST);
    // The page names no path: a path in the address is no route.
    for path in ["crypto/import/1/%2Fetc%2Fpasswd", "crypto/import/1/../../etc/passwd", "crypto/import/1/file:///etc/passwd"] {
        assert_eq!(ask(&native, path, tape.clone()).0, StatusCode::NOT_FOUND, "{path}");
    }
    // Only the import is read: any other call through the route is the instance's to refuse.
    let (status, text) = ask(&native, &format!("crypto/import/{instance}/{token}"), call_tape("version", vec![]));
    assert_eq!((status, text.split_at(1).0), (StatusCode::OK, "2"));
    // A pick vanishes when the page loads again, and with the oldest when more than four are held.
    native.end_all();
    assert!(!native.drop_pick(token, false));
    let first = native.hold_pick(file.clone()).unwrap();
    for _ in 0..4 {
        native.hold_pick(file.clone()).unwrap();
    }
    assert!(!native.drop_pick(first, false), "the oldest of five was dropped");
}
