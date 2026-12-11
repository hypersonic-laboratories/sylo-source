use std::fs;

use serde_json::json;

use super::{Choice, FILE, FOLDER, Files, LEGACY_FILE, MAX_FILE, key_name, read_file_by};
use crate::hands::testing::TempDir;
use crate::home::private::Found;
use crate::local_model::App;
use crate::local_model::stub::keystore;
use crate::local_model::target::Target;

struct Never;

impl crate::keys::soft::Presence for Never {
    fn check(&self, _prompt: &str) -> Result<(), crate::keys::Refusal> {
        Err(crate::keys::Refusal::Unavailable)
    }
}

fn choice(app: App, target: Target) -> Choice {
    Choice { app, target, model: String::from("m"), context: 32_768, keyed: false }
}

fn lan() -> Target {
    Target::parse("192.168.1.20:8000/v1", 0).expect("a private address")
}

fn put(dir: &TempDir, text: &str) {
    fs::create_dir_all(dir.path().join(FOLDER)).expect("a folder");
    fs::write(dir.path().join(FOLDER).join(FILE), text).expect("a file");
}

#[test]
fn the_choice_is_read_afresh_each_time_and_only_what_the_target_rule_allows_is_one() {
    let dir = TempDir::new("choice-afresh");
    let files = Files::under(dir.path());
    assert_eq!(files.read(0), None);
    let ollama = choice(App::Ollama, Target::loopback(11434));
    files.write(&ollama, None).expect("written");
    assert_eq!(files.read(0), Some(ollama));
    let studio = choice(App::LmStudio, Target::loopback(1234));
    files.write(&studio, None).expect("written");
    assert_eq!(files.read(0), Some(studio), "no cache");
    let typed = choice(App::OpenAi, lan());
    files.write(&typed, None).expect("written");
    assert_eq!(files.read(0), Some(typed.clone()));
    assert_eq!(files.read(8000).as_ref(), Some(&typed), "the runtime listens on the loopback, so its port is no business of a network address");
    files.forget().expect("forgotten");
    files.forget().expect("and again");
    assert_eq!(files.read(0), None);
}

#[test]
fn a_file_that_is_not_exactly_a_tested_choice_at_an_allowed_target_is_none() {
    let dir = TempDir::new("choice-bad");
    let files = Files::under(dir.path());
    let good = json!({"v": 2, "app": "openai", "target": {"ip": "192.168.1.20", "port": 8000, "prefix": "/v1"}, "model": "m", "context": 32768, "keyed": false, "tested": true});
    put(&dir, &good.to_string());
    assert!(files.read(0).is_some(), "the control");
    let mutate = |change: &dyn Fn(&mut serde_json::Value)| {
        let mut value = good.clone();
        change(&mut value);
        value.to_string()
    };
    for (why, text) in [
        ("untested", mutate(&|v| v["tested"] = json!(false))),
        (
            "no test stamp",
            mutate(&|v| {
                v.as_object_mut().expect("a map").remove("tested");
            }),
        ),
        ("another version", mutate(&|v| v["v"] = json!(1))),
        ("a host name", mutate(&|v| v["target"]["ip"] = json!("example.com"))),
        ("a public address", mutate(&|v| v["target"]["ip"] = json!("8.8.8.8"))),
        ("a metadata address", mutate(&|v| v["target"]["ip"] = json!("169.254.169.254"))),
        ("port 0", mutate(&|v| v["target"]["port"] = json!(0))),
        ("a port past 65535", mutate(&|v| v["target"]["port"] = json!(70_000))),
        ("a port as text", mutate(&|v| v["target"]["port"] = json!("8000"))),
        ("a climbing prefix", mutate(&|v| v["target"]["prefix"] = json!("/../x"))),
        ("an unknown app", mutate(&|v| v["app"] = json!("llama"))),
        ("a prefix for Ollama", mutate(&|v| v["app"] = json!("ollama"))),
        ("no model", mutate(&|v| v["model"] = json!(""))),
        ("a model with a control character", mutate(&|v| v["model"] = json!("m\nx"))),
        ("no room", mutate(&|v| v["context"] = json!(0))),
        (
            "no key flag",
            mutate(&|v| {
                v.as_object_mut().expect("a map").remove("keyed");
            }),
        ),
        ("not an object", String::from("[]")),
        ("not JSON", String::from("x")),
        ("too long", format!("{good}{}", " ".repeat(3000))),
    ] {
        put(&dir, &text);
        assert_eq!(files.read(0), None, "{why}");
    }
    put(&dir, &mutate(&|v| v["target"] = json!({"ip": "127.0.0.1", "port": 1023, "prefix": ""})));
    assert_eq!(files.read(0), None, "a loopback port below 1024");
    put(&dir, &mutate(&|v| v["target"] = json!({"ip": "127.0.0.1", "port": 9000, "prefix": ""})));
    assert!(files.read(0).is_some());
    assert_eq!(files.read(9000), None, "the runtime's own port");
}

#[test]
fn the_file_and_its_folder_are_the_persons_alone_and_never_a_link() {
    let dir = TempDir::new("choice-private");
    let files = Files::under(dir.path());
    files.write(&choice(App::OpenAi, lan()), None).expect("written");
    let path = dir.path().join(FOLDER).join(FILE);
    let found = crate::home::private::look(&path).expect("there");
    assert!(found.file && found.own && found.private, "{found:?}");
    #[cfg(unix)]
    {
        let elsewhere = dir.path().join("elsewhere.json");
        fs::copy(&path, &elsewhere).expect("a copy");
        fs::remove_file(&path).expect("removed");
        std::os::unix::fs::symlink(&elsewhere, &path).expect("a link");
        assert_eq!(files.read(0), None, "a link is no choice");
    }
}

#[test]
fn the_key_is_in_the_keystore_alone_goes_and_comes_with_the_choice_and_must_fit_a_header() {
    let dir = TempDir::new("choice-key");
    let files = Files::under(dir.path()).with_keys(keystore(dir.path()));
    let keyed = Choice { keyed: true, ..choice(App::OpenAi, lan()) };
    files.write(&keyed, Some("sk-abc_123")).expect("written");
    assert_eq!(files.key(&keyed.target).as_deref().map(String::as_str), Some("sk-abc_123"));
    let kept = fs::read_to_string(dir.path().join(FOLDER).join(FILE)).expect("the file");
    assert!(!kept.contains("sk-abc") && kept.contains("\"keyed\":true"), "{kept}");
    // a choice written without a key takes the old key out
    files.write(&choice(App::OpenAi, lan()), None).expect("written");
    assert!(files.key(&keyed.target).is_none());
    for bad in ["", "a b", "a\r\nx-evil: 1", "é"] {
        let rejected = files.write(&keyed, Some(bad));
        assert!(rejected.is_err(), "{bad:?}");
    }
    assert!(files.write(&keyed, None).is_err(), "a keyed choice without its key");
    assert!(files.write(&choice(App::OpenAi, lan()), Some("k")).is_err(), "a key for a choice that has none");
    files.write(&keyed, Some("sk-abc_123")).expect("written");
    files.forget().expect("forgotten");
    assert!(files.key(&keyed.target).is_none());
    assert!(keystore(dir.path()).load(&key_name()).expect("asked").is_none(), "the key went with the choice");
    // no keystore, no key to keep
    let bare = Files::under(dir.path());
    assert!(bare.write(&keyed, Some("sk-abc_123")).is_err());
}

const OLD: &str = r#"{"app":"ollama","port":11434,"model":"m","context":32768}"#;

#[test]
fn a_choice_an_earlier_build_kept_in_the_homes_folder_is_taken_in_as_one_of_the_new_kind_on_its_first_read() {
    let data = TempDir::new("choice-legacy");
    let home = data.path().join("home");
    fs::create_dir_all(&home).expect("a home");
    let files = Files::under(data.path()).with_legacy(&home);
    let new_file = data.path().join(FOLDER).join(FILE);
    fs::write(home.join(LEGACY_FILE), OLD).expect("a file");
    assert_eq!(files.read(11434), None, "the runtime's port is as much refused here");
    assert!(home.join(LEGACY_FILE).exists() && !new_file.exists(), "nothing is written for a choice that is refused");
    let taken = choice(App::Ollama, Target::loopback(11434));
    assert_eq!(files.read(0), Some(taken.clone()));
    assert!(!home.join(LEGACY_FILE).exists(), "the old file is gone");
    let written: serde_json::Value = serde_json::from_slice(&fs::read(&new_file).expect("the new file")).expect("JSON");
    assert_eq!(
        (written["v"].clone(), written["app"].clone(), written["model"].clone(), written["keyed"].clone()),
        (json!(2), json!("ollama"), json!("m"), json!(false))
    );
    // read by a build that knows no home folder, it is the same choice, and it is the file's now
    assert_eq!(Files::under(data.path()).read(0), Some(taken.clone()));
    assert_eq!(files.read(0), Some(taken));
    // and the old file is never read again: a copy left beside it by hand changes nothing
    fs::write(home.join(LEGACY_FILE), r#"{"app":"lmstudio","port":1234,"model":"other","context":32768}"#).expect("a file");
    assert_eq!(files.read(0).expect("the choice").model, "m");
    files.forget().expect("forgotten");
    assert!(!home.join(LEGACY_FILE).exists() && files.read(0).is_none());
}

/// The guard in `Files::read` that takes the old file in only where the new one is not there at all (`NotFound`): a file of the new kind that is there but cannot be read
/// (too big here, where a write would succeed over it, unlike a folder) is never replaced by a read, and the old file is left where it is. Without the guard the read would
/// write the old choice over it and remove the old file.
#[test]
fn a_file_of_the_new_kind_that_cannot_be_read_is_never_written_over_by_taking_the_old_one_in() {
    let data = TempDir::new("choice-legacy-guard");
    let home = data.path().join("home");
    fs::create_dir_all(&home).expect("a home");
    let files = Files::under(data.path()).with_legacy(&home);
    fs::write(home.join(LEGACY_FILE), OLD).expect("a file");
    let new_file = data.path().join(FOLDER).join(FILE);
    fs::create_dir_all(new_file.parent().expect("its folder")).expect("a folder");
    let too_big = vec![b' '; MAX_FILE + 1];
    fs::write(&new_file, &too_big).expect("a file that is too big to be read");
    assert_eq!(files.read(0), Some(choice(App::Ollama, Target::loopback(11434))), "the old choice is still the one read");
    assert_eq!(fs::read(&new_file).expect("the file").len(), too_big.len(), "the file that could not be read is not written over");
    assert!(home.join(LEGACY_FILE).exists(), "and the old file is not removed");
    // with the new file gone, the next read takes the old one in
    fs::remove_file(&new_file).expect("cleared");
    assert!(files.read(0).is_some() && new_file.exists() && !home.join(LEGACY_FILE).exists());
}

#[test]
fn an_earlier_builds_file_that_the_rule_refuses_is_neither_a_choice_nor_taken_in() {
    let data = TempDir::new("choice-legacy-bad");
    let home = data.path().join("home");
    fs::create_dir_all(&home).expect("a home");
    let files = Files::under(data.path()).with_legacy(&home);
    for bad in [
        r#"{"app":"ollama","port":1023,"model":"m","context":32768}"#,
        r#"{"app":"openai","port":8000,"model":"m","context":32768}"#,
        r#"{"app":"ollama","port":"11434","model":"m","context":32768}"#,
        r#"{"app":"ollama","port":11434,"model":"","context":32768}"#,
    ] {
        fs::write(home.join(LEGACY_FILE), bad).expect("a file");
        assert_eq!(files.read(0), None, "{bad}");
        assert!(!data.path().join(FOLDER).join(FILE).exists(), "{bad}");
    }
    // a file of the new kind that can't be read is never written over by a read
    fs::write(home.join(LEGACY_FILE), OLD).expect("a file");
    fs::create_dir_all(data.path().join(FOLDER).join(FILE)).expect("a folder where the file goes");
    assert!(files.read(0).is_some() && home.join(LEGACY_FILE).exists());
    assert!(data.path().join(FOLDER).join(FILE).is_dir());
    // the next choice and a forget remove it as before
    fs::remove_dir(data.path().join(FOLDER).join(FILE)).expect("cleared");
    let typed = choice(App::OpenAi, lan());
    files.write(&typed, None).expect("written");
    assert!(!home.join(LEGACY_FILE).exists(), "the next choice replaces it");
    assert_eq!(files.read(0), Some(typed));
}

#[test]
fn a_key_is_sent_only_to_the_target_it_was_stored_for() {
    let dir = TempDir::new("choice-bound");
    let files = Files::under(dir.path()).with_keys(keystore(dir.path()));
    let there = choice(App::OpenAi, lan());
    let keyed = Choice { keyed: true, ..there.clone() };
    files.write(&keyed, Some("sk-for-there")).expect("written");
    for (why, other) in [
        ("another address", "192.168.1.21:8000/v1"),
        ("another port", "192.168.1.20:8001/v1"),
        ("another prefix", "192.168.1.20:8000/openai"),
        ("no prefix", "192.168.1.20:8000"),
        ("the loopback", "127.0.0.1:8000/v1"),
    ] {
        let other = Target::parse(other, 0).expect("an allowed address");
        assert_eq!(files.key(&other), None, "{why}");
    }
    assert!(files.key(&keyed.target).is_some(), "the control");
    // the file comes to name another address with no write of a key (another process of this person, or half a write): the key does not follow it
    let moved = json!({"v": 2, "app": "openai", "target": {"ip": "192.168.1.99", "port": 8000, "prefix": "/v1"}, "model": "m", "context": 32768, "keyed": true, "tested": true});
    put(&dir, &moved.to_string());
    let read = files.read(0).expect("a choice, naming the new address");
    assert!(read.keyed);
    assert_eq!(files.key(&read.target), None, "the key for the old address is not sent to the new one");
    assert!(files.key(&keyed.target).is_some(), "and is still the old address's");
    // a blob that is not what is written, or holds a key that does not fit, gives nothing
    for blob in
        ["sk-bare", "{}", r#"{"for":"192.168.1.20|8000|/v1"}"#, r#"{"for":"192.168.1.20|8000|/v1","key":"a b"}"#, r#"{"for":"192.168.1.20|8000|/v1","key":7}"#]
    {
        keystore(dir.path()).store(&key_name(), blob.as_bytes()).expect("stored");
        assert_eq!(files.key(&keyed.target), None, "{blob}");
    }
    // a new key for a new address is bound to it, and the old address has none
    files.write(&Choice { target: read.target.clone(), ..keyed.clone() }, Some("sk-for-new")).expect("written");
    assert_eq!(files.key(&read.target).as_deref().map(String::as_str), Some("sk-for-new"));
    assert_eq!(files.key(&keyed.target), None);
}

#[test]
fn a_failed_write_of_the_file_leaves_the_old_choice_with_its_own_key_and_a_failed_key_leaves_no_choice() {
    let dir = TempDir::new("choice-order");
    let files = Files::under(dir.path()).with_keys(keystore(dir.path()));
    let old = Choice { keyed: true, ..choice(App::OpenAi, lan()) };
    files.write(&old, Some("sk-old")).expect("written");
    let path = dir.path().join(FOLDER).join(FILE);
    // the file can't be replaced (a folder is where it goes): the new key must not be stored, so it is not sent to the old address
    let kept = fs::read(&path).expect("the file");
    fs::remove_file(&path).expect("removed");
    fs::create_dir(&path).expect("a folder where the file goes");
    let new = Choice { target: Target::parse("192.168.1.30:9000/v1", 0).expect("an address"), keyed: true, ..old.clone() };
    assert!(files.write(&new, Some("sk-new")).is_err());
    fs::remove_dir(&path).expect("cleared");
    fs::write(&path, kept).expect("the old file back");
    assert_eq!(files.read(0), Some(old.clone()));
    assert_eq!(files.key(&old.target).as_deref().map(String::as_str), Some("sk-old"), "the old address keeps its own key");
    assert_eq!(files.key(&new.target), None, "the new key was never kept");
    // the keystore can't take the key (a folder is where its blob goes): no half-made choice is left
    let blob = dir.path().join("keys").join(format!("{}.blob", key_name()));
    let _ = fs::remove_file(&blob);
    fs::create_dir(&blob).expect("a folder where the blob goes");
    assert!(files.write(&new, Some("sk-new")).is_err());
    assert_eq!(files.read(0), None, "no choice, rather than one without its key");
}

#[test]
fn the_key_is_kept_under_a_name_the_pages_key_commands_refuse() {
    let name = key_name();
    assert!(crate::keys::is_name(&name), "a name the keystore takes");
    assert!(!crate::keys::page_name(&name), "and the page's commands do not");
    assert!(name.starts_with(crate::keys::NATIVE_PREFIX));
    let dir = TempDir::new("choice-native");
    let files = Files::under(dir.path()).with_keys(keystore(dir.path()));
    let keyed = Choice { keyed: true, ..choice(App::OpenAi, lan()) };
    files.write(&keyed, Some("sk-abc_123")).expect("written");
    // through the page's own commands over the same keystore
    let page = crate::keys::Keys::new(Box::new(crate::keys::soft::SoftKeys::new(dir.path().join("keys"), std::sync::Arc::new(Never), false)));
    for body in [json!({"name": name}), json!({"name": name.to_uppercase()})] {
        for op in ["keys/load", "keys/erase"] {
            let answer = crate::native::keys_answer(&page, op, body.to_string().as_bytes()).expect("an answer");
            assert_eq!(answer["code"], json!("ERR_MISUSE"), "{op}");
        }
    }
    let answer = crate::native::keys_answer(&page, "keys/store", json!({"name": name, "bytes": "AAAA"}).to_string().as_bytes()).expect("an answer");
    assert_eq!(answer["code"], json!("ERR_MISUSE"));
    assert_eq!(files.key(&keyed.target).as_deref().map(String::as_str), Some("sk-abc_123"), "the key is as it was");
}

#[test]
fn a_file_that_is_not_this_persons_own_is_no_choice_and_dropping_that_check_is_caught() {
    let dir = TempDir::new("choice-owner");
    let files = Files::under(dir.path());
    files.write(&choice(App::OpenAi, lan()), None).expect("written");
    let path = dir.path().join(FOLDER).join(FILE);
    let len = fs::metadata(&path).expect("there").len();
    let found = |own: bool, file: bool, len: u64| move |_: &std::path::Path| Ok(Found { file, own, private: true, len });
    assert!(read_file_by(&path, found(true, true, len)).is_some(), "the control: the same file, as this person's own");
    assert!(read_file_by(&path, found(false, true, len)).is_none(), "someone else's file");
    assert!(read_file_by(&path, found(true, false, len)).is_none(), "not a file");
    assert!(read_file_by(&path, found(true, true, 2049)).is_none(), "too long");
    assert!(read_file_by(&path, |_: &std::path::Path| Err(std::io::Error::other("gone"))).is_none());
}
