//! The keys' surface as the page reaches it: what it takes, what it answers, and how a hold spares a prompt without ever granting a signature.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::soft::{Presence, SoftKeys};
use super::{HELD_AFTER_CHECK, HELD_UNUSED, Keys, LOCKED_ANSWER, MAX_HOLDS, NATIVE_PREFIX, Refusal, Store, is_name, is_prompt, native_name, page_name};

/// A check that answers as told, and counts how often it asked.
struct Person {
    yes: std::sync::atomic::AtomicBool,
    asked: AtomicUsize,
}

impl Presence for Person {
    fn check(&self, _prompt: &str) -> Result<(), Refusal> {
        self.asked.fetch_add(1, Ordering::SeqCst);
        if self.yes.load(Ordering::SeqCst) { Ok(()) } else { Err(Refusal::Cancelled) }
    }
}

struct Folder(std::path::PathBuf);

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn keys(name: &str, fallback: bool) -> (Keys, Arc<Person>, Folder) {
    let dir = std::env::temp_dir().join(format!("sylo-keys-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let person = Arc::new(Person { yes: std::sync::atomic::AtomicBool::new(true), asked: AtomicUsize::new(0) });
    (Keys::new(Box::new(SoftKeys::new(dir.join("keys"), person.clone(), fallback))), person, Folder(dir))
}

/// Keys whose store says its presence keys sit in secure hardware, with a person who passes every check.
fn hardware_keys(name: &str) -> (Keys, Arc<Person>, Folder) {
    let dir = std::env::temp_dir().join(format!("sylo-keys-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let person = Arc::new(Person { yes: std::sync::atomic::AtomicBool::new(true), asked: AtomicUsize::new(0) });
    let soft = SoftKeys::new(dir.join("keys"), person.clone(), false);
    (Keys::new(Box::new(Told(soft, true))), person, Folder(dir))
}

fn signed(answer: &Value) -> bool {
    answer["ok"] == json!(true) && answer["signature"].is_array()
}

#[test]
fn names_and_prompts_are_what_a_page_sends_and_nothing_stranger() {
    assert!(is_name("sylo.AbC-d_9.passcode") && is_name("sylo.vault.x"));
    for bad in ["", ".x", "a/b", "a b", "ü", "a\0b", &"x".repeat(129)] {
        assert!(!is_name(bad), "{bad:?}");
    }
    assert!(is_prompt("Confirm it's you to let your Sylo run this routine"));
    for bad in ["", "two\nlines", "a\u{202e}b", "tab\there", &"x".repeat(241)] {
        assert!(!is_prompt(bad), "{bad:?}");
    }
    let (keys, _, _dir) = keys("bounds", false);
    assert_eq!(keys.generate("sylo.t.background", "admin")["code"], json!("ERR_MISUSE"));
    assert_eq!(keys.generate("../x", "background")["code"], json!("ERR_MISUSE"));
    keys.generate("sylo.t.passcode", "passcode");
    assert_eq!(keys.sign("sylo.t.passcode", b"m", "two\nlines")["code"], json!("ERR_MISUSE"));
    assert_eq!(keys.store("sylo.vault.t", &vec![0; super::MAX_BLOB + 1])["code"], json!("ERR_MISUSE"));
    assert_eq!(keys.agree("sylo.t.vault", &[4; 64])["code"], json!("ERR_MISUSE"));
}

#[test]
fn the_native_name_space_is_out_of_the_pages_reach_on_every_call_that_takes_a_name() {
    let (keys, _, dir) = keys("native-names", false);
    // native code writes through the store itself, as the local model's choice does
    let native = SoftKeys::new(dir.0.join("keys"), Arc::new(Person { yes: std::sync::atomic::AtomicBool::new(true), asked: AtomicUsize::new(0) }), false);
    let secret = native_name("model-key");
    assert!(secret.starts_with(NATIVE_PREFIX) && is_name(&secret) && !page_name(&secret));
    native.store(&secret, b"sk-secret").expect("stored by native code");
    for name in [secret.clone(), secret.to_uppercase(), secret.replace("sylo", "Sylo"), native_name(""), native_name("x.y")] {
        assert!(!page_name(&name), "{name}");
        let misuse = |answer: Value| assert_eq!(answer["code"], json!("ERR_MISUSE"), "{name}: {answer}");
        misuse(keys.load(&name));
        misuse(keys.store(&name, b"overwritten"));
        misuse(keys.erase(&name));
        misuse(keys.generate(&name, "background"));
        misuse(keys.public(&name));
        misuse(keys.sign_now(&name, b"m"));
        misuse(keys.sign(&name, b"m", "Confirm"));
        misuse(keys.hold_sign(1, &name, b"m", "Confirm", Instant::now));
        misuse(keys.agree(&name, &[4; 65]));
        misuse(keys.remove(&name));
        misuse(keys.asks_person(&name));
        misuse(keys.user_verified(&name));
    }
    // the page's own calls, as the window's synchronous requests make them
    for (op, body) in [
        ("keys/load", json!({"name": secret})),
        ("keys/erase", json!({"name": secret})),
        ("keys/store", json!({"name": secret, "bytes": "AAAA"})),
        ("keys/user_verified", json!({"alias": secret})),
    ] {
        let answer = crate::native::keys_answer(&keys, op, body.to_string().as_bytes()).expect("an answer");
        assert_eq!(answer["code"], json!("ERR_MISUSE"), "{op}");
    }
    // nothing of that moved the secret, and the page's own names are as they were
    assert_eq!(native.load(&secret).expect("asked"), Some(b"sk-secret".to_vec()));
    assert_eq!(keys.store("sylo.native", b"x")["ok"], json!(true), "the prefix names a space, not the word");
    assert_eq!(keys.store("sylo.vault.t", b"x")["ok"], json!(true));
    assert_eq!(keys.load("sylo.vault.t")["ok"], json!(true));
}

#[test]
fn a_new_key_answers_its_public_half_and_level_alone() {
    let (keys, _, _dir) = keys("generate", false);
    let made = keys.generate("sylo.t.background", "background");
    let members: Vec<&String> = made.as_object().unwrap().keys().collect();
    assert_eq!(members, ["level", "ok", "publicKey"]);
    assert_eq!(made["level"], json!("software"));
    assert_eq!(made["publicKey"].as_array().unwrap().len(), 65);
    assert_eq!(keys.public("sylo.t.background")["publicKey"], made["publicKey"]);
    assert_eq!(keys.public("sylo.t.none"), json!({"ok": true, "publicKey": null}));
}

#[test]
fn a_presence_key_with_no_check_is_refused_outside_a_development_build() {
    let (made, _, _dir) = keys("fallback", false);
    assert_eq!(made.generate("sylo.t.passcode", "presence-fallback")["code"], json!("ERR_NO_SECURE_HARDWARE"));
    let (dev, _, _dev_dir) = keys("fallback-dev", true);
    assert_eq!(dev.generate("sylo.t.passcode", "presence-fallback")["ok"], json!(true));
    assert_eq!(dev.software_fallback(), json!({"ok": true, "softwareFallback": true}));
}

#[test]
fn a_hold_asks_once_for_two_signatures_and_then_asks_again() {
    let (keys, person, _dir) = keys("hold", false);
    keys.generate("sylo.t.passcode", "passcode");
    let start = Instant::now();
    let handle = keys.hold_begin("Confirm it's you", start)["handle"].as_u64().unwrap();
    assert_eq!(person.asked.load(Ordering::SeqCst), 0, "nothing is asked until the first signature");
    assert!(signed(&keys.hold_sign(handle, "sylo.t.passcode", b"statement", "Confirm it's you", || start)));
    assert!(signed(&keys.hold_sign(handle, "sylo.t.passcode", b"request proof", "Confirm it's you", || start)));
    assert_eq!(person.asked.load(Ordering::SeqCst), 1, "one check, two signatures");
    // Its two used, the hold is gone: a third signature asks again.
    assert!(signed(&keys.hold_sign(handle, "sylo.t.passcode", b"third", "Confirm it's you", || start)));
    assert_eq!(person.asked.load(Ordering::SeqCst), 2);
}

#[test]
fn the_lock_copy_opened_under_a_hold_leaves_the_statement_its_signature_without_a_second_check() {
    let (keys, person, _dir) = hardware_keys("lock-hold");
    keys.generate("sylo.t.passcode", "passcode");
    let copy = vec![9u8; 64];
    assert_eq!(keys.lock_keep("sylo.t.passcode", "Confirm it's you", &copy)["ok"], json!(true));
    let kept = person.asked.load(Ordering::SeqCst);
    let start = Instant::now();
    let handle = keys.hold_begin_for("Confirm it's you", Some(LOCKED_ANSWER), start)["handle"].as_u64().unwrap();
    assert_eq!(keys.lock_open("sylo.t.passcode", "Confirm it's you", Some(handle), || start)["bytes"], json!(copy));
    assert!(signed(&keys.hold_sign(handle, "sylo.t.passcode", b"statement", "Confirm it's you", || start)));
    assert_eq!(person.asked.load(Ordering::SeqCst), kept + 1, "one check for the copy and the statement");
    // the hold's two are used: opening again asks again, and a hold never opens the copy for a check the person refused
    assert_eq!(keys.lock_open("sylo.t.passcode", "Confirm it's you", Some(handle), || start)["bytes"], json!(copy));
    assert_eq!(person.asked.load(Ordering::SeqCst), kept + 2);
    person.yes.store(false, Ordering::SeqCst);
    let held = keys.hold_begin_for("Confirm it's you", Some(LOCKED_ANSWER), start)["handle"].as_u64().unwrap();
    assert_eq!(keys.lock_open("sylo.t.passcode", "Confirm it's you", Some(held), || start)["code"], json!("ERR_CANCELLED"));
}

#[test]
fn the_lock_copy_opens_only_under_a_fresh_hold_made_for_a_locked_answer() {
    let (keys, person, _dir) = hardware_keys("lock-hold-purpose");
    keys.generate("sylo.t.passcode", "passcode");
    let copy = vec![9u8; 64];
    assert_eq!(keys.lock_keep("sylo.t.passcode", "Confirm it's you", &copy)["ok"], json!(true));
    let start = Instant::now();
    let open = |handle: u64| keys.lock_open("sylo.t.passcode", "Confirm it's you", Some(handle), || start);
    // a hold made for nothing in particular, or for a purpose nobody knows, never carries the copy
    let plain = keys.hold_begin("Confirm it's you", start)["handle"].as_u64().unwrap();
    assert_eq!(open(plain)["code"], json!("ERR_MISUSE"));
    assert_eq!(keys.hold_begin_for("Confirm it's you", Some("anything"), start)["code"], json!("ERR_MISUSE"));
    // a Locked hold that another approval's signature already used has an operation left, and opens nothing
    let asked = person.asked.load(Ordering::SeqCst);
    let used = keys.hold_begin_for("Confirm it's you", Some(LOCKED_ANSWER), start)["handle"].as_u64().unwrap();
    assert!(signed(&keys.hold_sign(used, "sylo.t.passcode", b"another approval", "Confirm it's you", || start)));
    assert_eq!(open(used)["code"], json!("ERR_MISUSE"));
    assert_eq!(person.asked.load(Ordering::SeqCst), asked + 1, "the refused open asked nobody and used no check");
    // a fresh Locked hold opens it
    let fresh = keys.hold_begin_for("Confirm it's you", Some(LOCKED_ANSWER), start)["handle"].as_u64().unwrap();
    assert_eq!(open(fresh)["bytes"], json!(copy));
}

#[test]
fn a_hold_ends_a_few_seconds_after_its_check_or_when_unused_for_long() {
    let (keys, person, _dir) = keys("hold-time", false);
    keys.generate("sylo.t.passcode", "passcode");
    let start = Instant::now();
    let handle = keys.hold_begin("Confirm", start)["handle"].as_u64().unwrap();
    assert!(signed(&keys.hold_sign(handle, "sylo.t.passcode", b"one", "Confirm", || start)));
    let late = start + HELD_AFTER_CHECK + Duration::from_millis(1);
    assert!(signed(&keys.hold_sign(handle, "sylo.t.passcode", b"two", "Confirm", || late)));
    assert_eq!(person.asked.load(Ordering::SeqCst), 2, "past its few seconds, the hold's check no longer counts");
    let unused = keys.hold_begin("Confirm", start)["handle"].as_u64().unwrap();
    assert!(signed(&keys.hold_sign(unused, "sylo.t.passcode", b"one", "Confirm", || start + HELD_UNUSED)));
    assert_eq!(person.asked.load(Ordering::SeqCst), 3, "a hold never used ends too");
}

#[test]
fn a_hold_whose_check_failed_or_ended_grants_nothing() {
    let (keys, person, _dir) = keys("hold-failed", false);
    keys.generate("sylo.t.passcode", "passcode");
    let start = Instant::now();
    person.yes.store(false, Ordering::SeqCst);
    let handle = keys.hold_begin("Confirm", start)["handle"].as_u64().unwrap();
    assert_eq!(keys.hold_sign(handle, "sylo.t.passcode", b"one", "Confirm", || start)["code"], json!("ERR_CANCELLED"));
    // The failed hold is gone: the next signature asks afresh (and is refused again).
    assert_eq!(keys.hold_sign(handle, "sylo.t.passcode", b"two", "Confirm", || start)["code"], json!("ERR_CANCELLED"));
    assert_eq!(person.asked.load(Ordering::SeqCst), 2);
    person.yes.store(true, Ordering::SeqCst);
    let ended = keys.hold_begin("Confirm", start)["handle"].as_u64().unwrap();
    assert!(signed(&keys.hold_sign(ended, "sylo.t.passcode", b"one", "Confirm", || start)));
    keys.hold_end(ended);
    assert!(signed(&keys.hold_sign(ended, "sylo.t.passcode", b"two", "Confirm", || start)));
    assert_eq!(person.asked.load(Ordering::SeqCst), 4, "an ended hold spares nothing");
    let reloaded = keys.hold_begin("Confirm", start)["handle"].as_u64().unwrap();
    assert!(signed(&keys.hold_sign(reloaded, "sylo.t.passcode", b"one", "Confirm", || start)));
    keys.end_holds();
    assert!(signed(&keys.hold_sign(reloaded, "sylo.t.passcode", b"two", "Confirm", || start)));
    assert_eq!(person.asked.load(Ordering::SeqCst), 6, "a page that loads again ends every hold");
}

#[test]
fn holds_are_few_at_once() {
    let (keys, _, _dir) = keys("holds", false);
    let now = Instant::now();
    for _ in 0..MAX_HOLDS {
        assert_eq!(keys.hold_begin("Confirm", now)["ok"], json!(true));
    }
    assert_eq!(keys.hold_begin("Confirm", now)["code"], json!("ERR_MISUSE"));
    assert_eq!(keys.hold_begin("Confirm", now + HELD_UNUSED)["ok"], json!(true), "lapsed ones make room");
}

/// A store that is the software one in everything but its answers to `user_verified` and `software_keyed` (its opposite), which it gives as told for any alias.
struct Told(SoftKeys, bool);

impl Store for Told {
    fn generate(&self, alias: &str, purpose: super::Purpose) -> Result<super::Made, Refusal> {
        self.0.generate(alias, purpose)
    }

    fn public(&self, alias: &str) -> Result<Option<[u8; 65]>, Refusal> {
        self.0.public(alias)
    }

    fn sign_now(&self, alias: &str, message: &[u8]) -> Result<Vec<u8>, Refusal> {
        self.0.sign_now(alias, message)
    }

    fn check(&self, prompt: &str) -> Box<dyn super::Checked> {
        self.0.check(prompt)
    }

    fn agree(&self, alias: &str, point: &[u8]) -> Result<zeroize::Zeroizing<[u8; 32]>, Refusal> {
        self.0.agree(alias, point)
    }

    fn remove(&self, alias: &str) {
        self.0.remove(alias);
    }

    fn store(&self, name: &str, bytes: &[u8]) -> Result<(), Refusal> {
        self.0.store(name, bytes)
    }

    fn load(&self, name: &str) -> Result<Option<Vec<u8>>, Refusal> {
        self.0.load(name)
    }

    fn erase(&self, name: &str) {
        self.0.erase(name);
    }

    fn biometrics(&self) -> super::Biometrics {
        self.0.biometrics()
    }

    fn software_fallback(&self) -> bool {
        self.0.software_fallback()
    }

    fn asks_person(&self, alias: &str) -> bool {
        self.0.asks_person(alias)
    }

    fn software_keyed(&self, _alias: &str) -> bool {
        !self.1
    }

    fn user_verified(&self, _alias: &str) -> bool {
        self.1
    }
}

#[test]
fn a_store_is_not_user_verified_by_default() {
    // The software store (Linux, a Mac's development build) and every store that doesn't override the method answer false, even for a presence key.
    let (keys, _, _dir) = keys("not-verified", false);
    keys.generate("sylo.t.passcode", "passcode");
    assert_eq!(keys.user_verified("sylo.t.passcode"), json!({"ok": true, "userVerified": false}));
    assert_eq!(keys.user_verified("sylo.t.none"), json!({"ok": true, "userVerified": false}));
}

#[test]
fn user_verified_refuses_a_native_name() {
    let (keys, _, _dir) = keys("verified-names", false);
    for bad in [native_name("model-key"), String::from("../x"), String::new()] {
        assert_eq!(keys.user_verified(&bad)["code"], json!("ERR_MISUSE"), "{bad:?}");
    }
}

#[test]
fn a_store_that_says_user_verified_passes_through_keys() {
    let dir = std::env::temp_dir().join(format!("sylo-keys-told-{}", std::process::id()));
    let _gone = Folder(dir.clone());
    let person = Arc::new(Person { yes: std::sync::atomic::AtomicBool::new(true), asked: AtomicUsize::new(0) });
    let soft = SoftKeys::new(dir.join("keys"), person, false);
    assert_eq!(Keys::new(Box::new(Told(soft, true))).user_verified("sylo.t.passcode"), json!({"ok": true, "userVerified": true}));
}

#[test]
fn the_lock_copy_opens_only_after_a_fresh_check_and_no_page_command_reaches_it() {
    let (keys, person, _dir) = hardware_keys("lock-copy");
    keys.generate("sylo.t.passcode", "passcode");
    keys.generate("sylo.t.background", "background");
    let copy = vec![7u8; 64];
    assert_eq!(keys.lock_keep("sylo.t.passcode", "Confirm it's you", &copy)["ok"], json!(true));
    let kept = person.asked.load(Ordering::SeqCst);
    assert!(kept >= 1, "keeping asks the person");
    let opened = keys.lock_open("sylo.t.passcode", "Confirm it's you", None, Instant::now);
    assert_eq!(opened["bytes"], json!(copy));
    assert!(person.asked.load(Ordering::SeqCst) > kept, "every open asks again");
    // the copy is in the native space: the page's own load, store and erase refuse it
    let name = native_name("lock.copy");
    assert_eq!(keys.load(&name)["code"], json!("ERR_MISUSE"));
    assert_eq!(keys.erase(&name)["code"], json!("ERR_MISUSE"));
    // a check the person does not pass gives no bytes
    person.yes.store(false, Ordering::SeqCst);
    let refused = keys.lock_open("sylo.t.passcode", "Confirm it's you", None, Instant::now);
    assert_eq!((refused["ok"].clone(), refused["code"].clone(), refused.get("bytes").cloned()), (json!(false), json!("ERR_CANCELLED"), None));
    assert_eq!(keys.lock_keep("sylo.t.passcode", "Confirm it's you", &[1; 64])["code"], json!("ERR_CANCELLED"));
    person.yes.store(true, Ordering::SeqCst);
    assert_eq!(keys.lock_open("sylo.t.passcode", "Confirm it's you", None, Instant::now)["bytes"], json!(copy), "a refused keep left the first copy");
    // a key that asks nobody is no check
    assert_eq!(keys.lock_open("sylo.t.background", "Confirm it's you", None, Instant::now)["ok"], json!(false));
    assert_eq!(keys.lock_keep("sylo.t.background", "Confirm it's you", &copy)["ok"], json!(false));
    assert_eq!(keys.lock_keep("sylo.t.passcode", "Confirm it's you", &[])["code"], json!("ERR_MISUSE"));
    assert_eq!(keys.lock_forget()["ok"], json!(true));
    assert_eq!(keys.lock_open("sylo.t.passcode", "Confirm it's you", None, Instant::now)["code"], json!("ERR_NO_KEY"));
}

#[test]
fn a_software_keyed_presence_key_keeps_no_lock_copy_and_opens_none() {
    // The software store asks the person, but its key has no secure hardware under it: the Rust gate refuses it whatever the page says.
    let (keys, person, _dir) = keys("lock-software", false);
    keys.generate("sylo.t.passcode", "passcode");
    let copy = vec![7u8; 64];
    assert_eq!(keys.lock_keep("sylo.t.passcode", "Confirm it's you", &copy)["ok"], json!(false));
    assert_eq!(person.asked.load(Ordering::SeqCst), 0, "refused before the person is asked");
    assert_eq!(keys.lock_open("sylo.t.passcode", "Confirm it's you", None, Instant::now)["code"], json!("ERR_UNAVAILABLE"));
}
