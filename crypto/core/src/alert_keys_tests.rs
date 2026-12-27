//! What a phone's notification code opens a chat's alerts with (`crate::alert_keys`): sealed by a talk handle to that code's key, opened with
//! that key's answer alone, and holding the alert secret and the people the phone draws alerts from.

use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::alert::{Known, Said};
use crate::alert_keys::{self, AlertKeys, MAX_PEOPLE, Person};
use crate::cbor::{self, Map, Value};
use crate::chat::direct_chat;
use crate::error::Code;
use crate::hash::HASH_LEN;
use crate::random::Random;
use crate::talk::Number;
use crate::talk_handle::NewAlert;
use crate::talk_handle_tests::Friend;
use crate::talk_tests::READY;
use crate::test_support::{Counter, ExtensionKey};
use crate::{notice_keys, vault};

const FIRST: Number = Number { rotations: 0, n: 1 };

fn named<'a>(friend: &Friend, name: &'a str) -> Person<'a> {
    Person { known: Known { account: friend.id(), identity: *friend.chain.identity(), number: FIRST }, name }
}

/// Someone who is in no chat here, told from the others by `at`.
fn stranger(at: usize, name: &str) -> Person<'_> {
    let mut account = [0; HASH_LEN];
    account[..8].copy_from_slice(&at.to_le_bytes());
    Person { known: Known { account, identity: [9; 32], number: FIRST }, name }
}

/// The item as the notification code opens it: a point asked of its key, and the key's answer.
fn opened(key: &ExtensionKey, sealed: &[u8], random: &mut dyn Random) -> Result<AlertKeys, Code> {
    let (blind, point) = alert_keys::request(sealed, random)?;
    alert_keys::open(&blind, sealed, &key.agree(&point))
}

fn alert(from: &Friend, to: &Friend, words: &str, random: &mut dyn Random) -> Vec<u8> {
    let chat = direct_chat(&from.id(), &to.id()).unwrap();
    from.talk.make_alert(&from.newest(), &NewAlert { chat: &chat, id: [7; 16], words, to: &to.card, at: READY }, random).unwrap()
}

#[test]
fn the_notification_code_opens_an_alert_and_gives_the_name_its_person_knows_the_sender_by() {
    let random = &mut Counter(10_000);
    let (ana, ben, cy) = (Friend::new(random), Friend::new(random), Friend::new(random));
    let key = ExtensionKey::new(random);
    let people = [named(&cy, "Cy"), named(&ana, "Ana Ruiz")];
    let sealed = ben.talk.seal_alert_keys(&ben.newest(), &key.public(), &people, &[], random).unwrap();
    let keys = opened(&key, &sealed, random).unwrap();
    let shown = keys.open_alert(&alert(&ana, &ben, "See you at 7?", random), READY).unwrap();
    let chat = direct_chat(&ana.id(), &ben.id()).unwrap();
    assert_eq!(shown.name.as_deref(), Some("Ana Ruiz"));
    assert_eq!(shown.said, Said { words: String::from("See you at 7?"), from: ana.id(), chat, id: [7; 16], at: READY });

    // What `alert::open` refuses, it refuses: one sealed to someone else, one too old, and one from somebody who isn't in the item.
    assert_eq!(keys.open_alert(&alert(&ana, &cy, "K", random), READY).err(), Some(Code::WrongRecipient));
    assert_eq!(keys.open_alert(&alert(&ana, &ben, "K", random), READY + 4_500_001).err(), Some(Code::StaleItem));
    let without = ben.talk.seal_alert_keys(&ben.newest(), &key.public(), &[named(&cy, "Cy")], &[], random).unwrap();
    assert_eq!(opened(&key, &without, random).unwrap().open_alert(&alert(&ana, &ben, "K", random), READY).err(), Some(Code::UnknownKey));
    // The number kept is the one its app checked: a card before it draws nothing.
    let newer = Person { known: Known { number: Number { rotations: 0, n: 2 }, ..named(&ana, "Ana").known }, name: "Ana" };
    let sealed = ben.talk.seal_alert_keys(&ben.newest(), &key.public(), &[newer], &[], random).unwrap();
    assert_eq!(opened(&key, &sealed, random).unwrap().open_alert(&alert(&ana, &ben, "K", random), READY).err(), Some(Code::StaleCard));
}

#[test]
fn the_item_opens_with_that_codes_key_alone_and_as_no_other_kind_of_storage() {
    let random = &mut Counter(10_100);
    let ben = Friend::new(random);
    let (key, other) = (ExtensionKey::new(random), ExtensionKey::new(random));
    let sealed = ben.talk.seal_alert_keys(&ben.newest(), &key.public(), &[], &[], random).unwrap();
    assert!(opened(&key, &sealed, random).is_ok());
    assert_eq!(opened(&other, &sealed, random).err(), Some(Code::OpenFailed));
    let mut changed = sealed.clone();
    changed[20] ^= 1; // inside `ct`, the second member
    assert_eq!(opened(&key, &changed, random).err(), Some(Code::OpenFailed));

    // The iPhone's extension has one key for its notice keys and these: neither is taken for the other, nor for a device's vault.
    assert_eq!(notice_keys::request(&sealed, random).err(), Some(Code::InvalidObject));
    assert_eq!(vault::request(&sealed, random).err(), Some(Code::InvalidObject));
    let kept = vault::seal(&key.public(), b"a device", random).unwrap();
    assert_eq!(alert_keys::request(&kept, random).err(), Some(Code::InvalidObject));
    let renamed = cbor::decode(&kept, kept.len()).unwrap().as_map().unwrap().without(&["type"]).with("type", Value::text("alert-vault")).unwrap();
    assert_eq!(opened(&key, &cbor::encode(&Value::Map(renamed)).unwrap(), random).err(), Some(Code::OpenFailed), "the key comes from the kind too");
    assert_eq!(ben.talk.seal_alert_keys(&ben.newest(), &[4; 65], &[], &[], random).err(), Some(Code::InvalidKey));
}

#[test]
fn it_holds_a_thousand_people_with_the_longest_names_and_no_more() {
    let random = &mut Counter(10_200);
    let (ana, ben) = (Friend::new(random), Friend::new(random));
    let key = ExtensionKey::new(random);
    let longest = "\u{1F33F}".repeat(64);
    let mut people: Vec<_> = (1..MAX_PEOPLE).map(|at| stranger(at, &longest)).collect();
    for person in &mut people {
        person.known.number = Number { rotations: u32::MAX, n: u32::MAX };
    }
    people.push(named(&ana, "Ana"));
    let sealed = ben.talk.seal_alert_keys(&ben.newest(), &key.public(), &people, &[], random).unwrap();
    let shown = opened(&key, &sealed, random).unwrap().open_alert(&alert(&ana, &ben, "K", random), READY).unwrap();
    assert_eq!((shown.name.as_deref().unwrap_or_default(), shown.said.words.as_str()), ("Ana", "K"));
    people.push(stranger(MAX_PEOPLE, "One more"));
    assert_eq!(ben.talk.seal_alert_keys(&ben.newest(), &key.public(), &people, &[], random).err(), Some(Code::TooLarge));
}

#[test]
fn a_person_is_in_it_once_with_a_name_a_contact_card_may_have() {
    let random = &mut Counter(10_300);
    let (ana, ben) = (Friend::new(random), Friend::new(random));
    let phone = ExtensionKey::new(random).public();
    let mut sealing = |people: &[Person<'_>]| ben.talk.seal_alert_keys(&ben.newest(), &phone, people, &[], random).err();
    let long = "a".repeat(65);
    // A direction override would draw a name as another one.
    for name in ["", " Ana", "Ana\n", "\u{202e}anA", long.as_str()] {
        assert_eq!(sealing(&[named(&ana, name)]), Some(Code::InvalidObject), "{name:?}");
    }
    assert_eq!(sealing(&[named(&ana, "Ana"), named(&ana, "Ben")]), Some(Code::InvalidObject));
    let unnumbered = Person { known: Known { number: Number { rotations: 1, n: 0 }, ..named(&ana, "Ana").known }, name: "Ana" };
    assert_eq!(sealing(&[unnumbered]), Some(Code::InvalidObject));
    assert_eq!(sealing(&[named(&ana, "Ana")]), None);
}

#[test]
fn a_payload_of_another_form_opens_nothing() {
    let random = &mut Counter(10_400);
    let (ana, ben) = (Friend::new(random), Friend::new(random));
    let key = ExtensionKey::new(random);
    let sealed = ben.talk.seal_alert_keys(&ben.newest(), &key.public(), &[named(&ana, "Ana")], &[], random).unwrap();
    let (blind, point) = alert_keys::request(&sealed, random).unwrap();
    let payload = vault::open_as(vault::ALERT, &blind, &sealed, &key.agree(&point)).unwrap();
    let whole = cbor::decode(&payload, payload.len()).unwrap().as_map().unwrap().clone();
    let person = whole.get("people").and_then(Value::as_array).unwrap()[0].as_map().unwrap().clone();
    let mut answer = |payload: &[u8]| {
        let sealed = vault::seal_as(vault::ALERT, &key.public(), payload, random).unwrap();
        opened(&key, &sealed, random).err()
    };
    let mut with = |name: &str, value: Value| answer(&cbor::encode(&Value::Map(whole.without(&[name]).with(name, value).unwrap())).unwrap());
    assert_eq!(with("v", Value::Int(1)), None);
    let one = |name: &str, value: Value| Value::Array(vec![Value::Map(person.without(&[name]).with(name, value).unwrap())]);
    for (name, value) in [
        ("v", Value::Int(2)),
        ("type", Value::text("notice-keys")),
        ("account", Value::bytes(&[1; 31])),
        ("n", Value::Int(0)),
        ("rotations", Value::Int(-1)),
        ("alert", Value::bytes(&[1; 33])),
        ("talk", Value::bytes(&[1; 32])),
        ("people", Value::Map(Map::new())),
        ("people", Value::Array(vec![Value::Map(person.clone()); 2])),
        ("people", Value::Array(vec![Value::Int(1)])),
        ("people", one("account", Value::bytes(&[1; 31]))),
        ("people", one("identity", Value::bytes(&[1; 33]))),
        ("people", one("n", Value::Int(0))),
        ("people", one("rotations", Value::text("0"))),
        ("people", one("name", Value::text(""))),
        ("people", one("name", Value::text("\u{202e}anA"))),
        ("people", one("muted", Value::Bool(true))),
    ] {
        assert_eq!(with(name, value.clone()), Some(Code::InvalidObject), "{name}");
    }
    // One person more than an app puts in, though they fit.
    let many = |count: usize| {
        let each = (0..count).map(|at| {
            let mut account = [0; HASH_LEN];
            account[..8].copy_from_slice(&at.to_le_bytes());
            Value::Map(person.without(&["account"]).with("account", Value::bytes(&account)).unwrap())
        });
        Value::Array(each.collect())
    };
    assert_eq!(with("people", many(MAX_PEOPLE)), None);
    assert_eq!(with("people", many(MAX_PEOPLE + 1)), Some(Code::InvalidObject));
    assert_eq!(answer(b"\x00\x00"), Some(Code::InvalidObject));
}

#[test]
fn it_shows_nothing_of_what_it_holds() {
    let random = &mut Counter(10_500);
    let (ana, ben) = (Friend::new(random), Friend::new(random));
    let key = ExtensionKey::new(random);
    let sealed = ben.talk.seal_alert_keys(&ben.newest(), &key.public(), &[named(&ana, "Ana")], &[], random).unwrap();
    assert_eq!(format!("{:?}", opened(&key, &sealed, random).unwrap()), "AlertKeys { number: Number { rotations: 0, n: 1 }, people: 1, .. }");
    assert!(!format!("{:?}", named(&ana, "Ana")).contains("Ana"));
}
