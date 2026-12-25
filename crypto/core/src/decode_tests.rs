//! Rule 48's decoding: each member check of each object type, with a case where it is the only flaw. Also the CBOR profile's heads (rules 2
//! and 4), the Unlock Log's entry bodies (backend API spec, rules 75 to 77), recovery words, service key names and ES256's edges.

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use p256::elliptic_curve::PrimeField;
use p256::{FieldBytes, Scalar};

use crate::cbor::{self, MAX_INT, Map, Value};
use crate::chain::{Chain, Verifier};
use crate::dev::DevDevice;
use crate::error::Code;
use crate::object::{self, ObjectType, check_context};
use crate::random::Random;
use crate::service::{self, Backend, Received, ServiceKey, Signed};
use crate::test_support::{Counter, T0, sign_any_head};
use crate::{b64u, bip39, es256};

/// A routine or task id: 22 characters of the base64url alphabet (rule 29).
const ROUTINE: &str = "AAAAAAAAAAAAAAAAAAAAAA";

fn map(members: Vec<(&str, Value)>) -> Map {
    members.into_iter().fold(Map::new(), |map, (name, value)| map.with(name, value).unwrap())
}

fn set(members: &Map, name: &str, value: Value) -> Map {
    members.without(&[name]).with(name, value).unwrap()
}

fn bytes(fill: u8, len: usize) -> Value {
    Value::Bytes(vec![fill; len])
}

fn int(value: u64) -> Value {
    Value::Int(i64::try_from(value).unwrap())
}

fn text(value: &str) -> Value {
    Value::text(value)
}

fn list(items: Vec<Value>) -> Value {
    Value::Array(items)
}

fn ext(names: &[&str]) -> Value {
    Value::Map(map(names.iter().map(|name| (*name, Value::Int(1))).collect()))
}

/// The body of an object of `kind`: `members` with `v` and `type` set.
fn body(kind: ObjectType, members: &Map) -> Map {
    members.without(&["v", "type"]).with("v", Value::Int(1)).unwrap().with("type", text(kind.name())).unwrap()
}

/// The encoding of `body` as given; a signed type is wrapped with a signature, which decoding never checks (rule 48).
fn raw(kind: ObjectType, body: &Map) -> Vec<u8> {
    let encoded = cbor::encode(&Value::Map(body.clone())).unwrap();
    if !kind.is_signed() {
        return encoded;
    }
    cbor::encode(&Value::Map(map(vec![("body", Value::Bytes(encoded)), ("sig", bytes(9, 64))]))).unwrap()
}

fn encoding(kind: ObjectType, members: &Map) -> Vec<u8> {
    raw(kind, &body(kind, members))
}

fn decoded(kind: ObjectType, members: &Map) -> crate::Result<()> {
    object::decode(kind, &encoding(kind, members)).map(drop)
}

fn scope(name: &str, epoch: u64) -> Value {
    Value::Map(map(vec![("scope", text(name)), ("epoch", int(epoch))]))
}

fn session_intent() -> Map {
    map(vec![
        ("kind", text("session")),
        ("account", bytes(1, 32)),
        ("bundle", bytes(2, 32)),
        ("by", bytes(3, 32)),
        ("scopes", list(vec![scope("core", 1)])),
        ("nbf", int(T0)),
        ("exp", int(T0 + 60_000)),
        ("nonce", bytes(4, 16)),
        ("reads", int(10)),
        ("aud", bytes(5, 32)),
    ])
}

fn routine_intent() -> Map {
    let session = session_intent().without(&["kind", "aud"]);
    let schedule = Value::Map(map(vec![("every", text("day"))]));
    let members = vec![("kind", text("routine")), ("routine", text(ROUTINE)), ("schedule", schedule), ("releases", int(5))];
    members.into_iter().fold(session, |map, (name, value)| map.with(name, value).unwrap())
}

fn connection() -> Map {
    map(vec![("account", bytes(1, 32)), ("bundle", bytes(2, 32)), ("by", bytes(3, 32)), ("aud", bytes(4, 32)), ("challenge", bytes(5, 32))])
}

fn request_proof() -> Map {
    map(vec![("account", bytes(1, 32)), ("bundle", bytes(2, 32)), ("by", bytes(3, 32)), ("request", bytes(4, 32)), ("at", int(T0)), ("nonce", bytes(5, 16))])
}

fn receipt() -> Map {
    map(vec![
        ("account", bytes(1, 32)),
        ("by", bytes(2, 32)),
        ("seq", int(1)),
        ("intent", bytes(3, 32)),
        ("deposit", bytes(4, 32)),
        ("aud", bytes(5, 32)),
        ("scopes", list(vec![scope("core", 1)])),
        ("due", int(T0)),
        ("at", int(T0)),
    ])
}

fn activation_key() -> Map {
    map(vec![("kem", int(32)), ("pk", bytes(1, 32)), ("sign", bytes(2, 32))])
}

fn scope_keys(scope: &str) -> Map {
    map(vec![("keys", list(vec![Value::Map(map(vec![("scope", text(scope)), ("epoch", int(1)), ("secret", bytes(1, 32))]))]))])
}

/// A known key (rule 58): 65 bytes starting with `0x04`; decoding doesn't check that it is a point.
fn known_key(role: &str, fill: u8) -> Value {
    let mut pk = vec![fill; 65];
    pk[0] = 4;
    Value::Map(map(vec![("role", text(role)), ("alg", text("es256")), ("pk", Value::Bytes(pk))]))
}

fn epoch_entry(kem: u64, pk: Value) -> Value {
    Value::Map(map(vec![("scope", text("core")), ("epoch", int(1)), ("kem", int(kem)), ("pk", pk), ("from", int(T0))]))
}

fn genesis() -> Map {
    let device = Value::Map(map(vec![("id", bytes(1, 16)), ("keys", list(vec![known_key("background", 2), known_key("passcode", 3)]))]));
    map(vec![
        ("seq", int(0)),
        ("identity", bytes(4, 32)),
        ("at", int(T0)),
        ("devices", list(vec![device])),
        ("scopes", list(vec![epoch_entry(32, bytes(5, 32))])),
    ])
}

fn action(kind: &str, members: Vec<(&str, Value)>) -> Map {
    let common = vec![("kind", text(kind)), ("account", bytes(1, 32)), ("run", text("run-1")), ("idem", bytes(2, 16)), ("connection", text("mail"))];
    map(common.into_iter().chain(members).collect())
}

fn send() -> Map {
    action("send", vec![("to", list(vec![text("ana@example.com")])), ("text", text("See you at noon"))])
}

fn attachment(size: u64, hash: usize) -> Value {
    Value::Map(map(vec![("name", text("plan.pdf")), ("media", text("application/pdf")), ("size", int(size)), ("hash", bytes(3, hash))]))
}

fn event() -> Map {
    action("event", vec![("title", text("Lunch")), ("start", int(T0)), ("end", int(T0 + 3_600_000))])
}

fn purchase() -> Map {
    action("purchase", vec![("merchant", text("shop.example.com")), ("amount", int(1999)), ("currency", text("EUR")), ("payment", text("site-card"))])
}

fn delete(items: Vec<Value>) -> Map {
    action("delete", vec![("what", text("email")), ("items", list(items))])
}

fn entry(event: &str, members: Vec<(&str, Value)>) -> Map {
    let common = vec![("id", bytes(6, 16)), ("at", int(T0)), ("event", text(event))];
    map(common.into_iter().chain(members).collect())
}

fn record() -> Map {
    map(vec![("scope", text("core")), ("kind", text("memory")), ("id", text("m1")), ("version", int(1))])
}

fn record_item() -> Value {
    Value::Map(record())
}

fn blob_item(id: &str) -> Value {
    Value::Map(map(vec![("scope", text("files")), ("blob", text(id))]))
}

fn read_entry(items: Vec<Value>) -> Map {
    entry("read", vec![("intent", bytes(7, 32)), ("items", list(items))])
}

fn pin() -> Map {
    map(vec![("seq", int(3)), ("hash", bytes(1, 32)), ("by", bytes(2, 32)), ("sig", bytes(3, 64))])
}

#[test]
fn a_signed_object_carries_a_signature_of_exactly_64_bytes() {
    let body = cbor::encode(&Value::Map(body(ObjectType::Connection, &connection()))).unwrap();
    for (len, expected) in [(63, Err(Code::InvalidObject)), (64, Ok(())), (65, Err(Code::InvalidObject))] {
        let signed = cbor::encode(&Value::Map(map(vec![("body", Value::Bytes(body.clone())), ("sig", bytes(9, len))]))).unwrap();
        assert_eq!(object::decode(ObjectType::Connection, &signed).map(drop), expected, "a signature of {len} bytes");
    }
}

#[test]
fn unsupported_version_comes_before_wrong_type() {
    let both = set(&set(&body(ObjectType::Connection, &connection()), "v", Value::Int(2)), "type", text("intent"));
    assert_eq!(object::decode(ObjectType::Connection, &raw(ObjectType::Connection, &both)).map(drop), Err(Code::UnsupportedVersion));
}

#[test]
fn a_kem_member_on_a_type_that_lists_none_is_an_unlisted_member_not_an_unknown_kem() {
    for (kind, members) in [(ObjectType::Intent, session_intent()), (ObjectType::Connection, connection()), (ObjectType::Receipt, receipt())] {
        assert_eq!(decoded(kind, &members), Ok(()));
        assert_eq!(decoded(kind, &members.with("kem", Value::Int(33)).unwrap()), Err(Code::InvalidObject), "{}", kind.name());
    }
    assert_eq!(decoded(ObjectType::ActivationKey, &set(&activation_key(), "kem", Value::Int(33))), Err(Code::UnknownKem));
}

#[test]
fn a_routine_id_is_22_characters_even_when_no_scope_names_the_routine() {
    assert_eq!(decoded(ObjectType::Intent, &routine_intent()), Ok(()));
    for len in [21, 23, 64] {
        assert_eq!(decoded(ObjectType::Intent, &set(&routine_intent(), "routine", text(&"A".repeat(len)))), Err(Code::InvalidObject), "{len} characters");
    }
}

#[test]
fn an_epoch_entry_holds_at_least_one_byte_of_key_whatever_its_kem() {
    let with_entry = |kem, pk| set(&genesis(), "scopes", list(vec![epoch_entry(kem, pk)]));
    assert_eq!(decoded(ObjectType::Bundle, &with_entry(33, bytes(5, 1))), Ok(()));
    assert_eq!(decoded(ObjectType::Bundle, &with_entry(33, bytes(5, 0))), Err(Code::InvalidObject));
}

#[test]
fn an_audience_and_a_bundle_head_are_named_by_32_byte_ids() {
    assert_eq!(decoded(ObjectType::Connection, &connection()), Ok(()));
    assert_eq!(decoded(ObjectType::Connection, &set(&connection(), "aud", bytes(4, 31))), Err(Code::InvalidObject));
    assert_eq!(decoded(ObjectType::Intent, &set(&session_intent(), "bundle", bytes(2, 31))), Err(Code::InvalidObject));
}

#[test]
fn times_are_integers_from_0_to_2_to_the_53_minus_1() {
    assert_eq!(decoded(ObjectType::Intent, &set(&set(&session_intent(), "nbf", int(0)), "exp", int(60_000))), Ok(()));
    assert_eq!(decoded(ObjectType::Intent, &set(&set(&session_intent(), "nbf", Value::Int(-1)), "exp", int(1000))), Err(Code::InvalidObject));
    assert_eq!(decoded(ObjectType::Intent, &set(&session_intent(), "nbf", text("1790000000000"))), Err(Code::InvalidObject));
    assert_eq!(decoded(ObjectType::Intent, &set(&session_intent(), "exp", text("1790000060000"))), Err(Code::InvalidObject));
    for at in [0, MAX_INT] {
        assert_eq!(decoded(ObjectType::RequestProof, &set(&request_proof(), "at", Value::Int(at))), Ok(()), "at {at}");
    }
    assert_eq!(decoded(ObjectType::RequestProof, &set(&request_proof(), "at", Value::Int(-1))), Err(Code::InvalidObject));
}

#[test]
fn a_subject_and_a_title_are_never_empty() {
    assert_eq!(decoded(ObjectType::Action, &send().with("subject", text("Lunch")).unwrap()), Ok(()));
    assert_eq!(decoded(ObjectType::Action, &send().with("subject", text("")).unwrap()), Err(Code::InvalidObject));
    assert_eq!(decoded(ObjectType::Action, &event()), Ok(()));
    assert_eq!(decoded(ObjectType::Action, &set(&event(), "title", text(""))), Err(Code::InvalidObject));
}

#[test]
fn attachments_are_1_to_20_and_each_one_is_checked() {
    let with = |items: Vec<Value>| send().with("attachments", list(items)).unwrap();
    assert_eq!(decoded(ObjectType::Action, &with(vec![attachment(1200, 32)])), Ok(()));
    assert_eq!(decoded(ObjectType::Action, &with(vec![attachment(0, 32)])), Ok(()), "an empty file");
    assert_eq!(decoded(ObjectType::Action, &with(vec![])), Err(Code::InvalidObject));
    assert_eq!(decoded(ObjectType::Action, &with(vec![attachment(1200, 32), attachment(1200, 31)])), Err(Code::InvalidObject));
}

#[test]
fn a_merchant_and_a_currency_take_only_their_characters() {
    assert_eq!(decoded(ObjectType::Action, &purchase()), Ok(()));
    assert_eq!(decoded(ObjectType::Action, &set(&purchase(), "merchant", text("shop_example.com"))), Err(Code::InvalidObject));
    for currency in ["EU", "EURO"] {
        assert_eq!(decoded(ObjectType::Action, &set(&purchase(), "currency", text(currency))), Err(Code::InvalidObject), "{currency}");
    }
}

#[test]
fn every_handle_and_item_is_checked_not_only_the_first() {
    let to = list(vec![text("ana@example.com"), text("bo\u{7}@example.com")]);
    assert_eq!(decoded(ObjectType::Action, &set(&send(), "to", to)), Err(Code::InvalidObject));
    assert_eq!(decoded(ObjectType::Action, &delete(vec![text("m1"), text(&"x".repeat(998))])), Ok(()));
    assert_eq!(decoded(ObjectType::Action, &delete(vec![text("m1"), text(&"x".repeat(999))])), Err(Code::InvalidObject));
}

#[test]
fn text_limits_count_code_points_not_bytes() {
    let long = "\u{e9}".repeat(998);
    assert_eq!(decoded(ObjectType::Action, &send().with("subject", text(&long)).unwrap()), Ok(()));
    let ctx = |value: &str| check_context(Some(&Value::Map(map(vec![("use", text("record")), ("note", text(value))]))));
    assert_eq!(ctx(&"\u{e9}".repeat(256)), Ok(()));
    assert_eq!(ctx(&"\u{e9}".repeat(257)), Err(Code::InvalidObject));
}

#[test]
fn names_are_lowercase_after_their_first_letter_too() {
    let ctx = |key: &str| check_context(Some(&Value::Map(map(vec![("use", text("record")), (key, int(1))]))));
    assert_eq!(ctx("note"), Ok(()));
    assert_eq!(ctx("aB"), Err(Code::InvalidObject));
}

#[test]
fn ext_is_checked_on_every_type_that_carries_it() {
    let types = [
        (ObjectType::ActivationKey, activation_key()),
        (ObjectType::ScopeKeys, scope_keys("core")),
        (ObjectType::Bundle, genesis()),
        (ObjectType::Intent, session_intent()),
        (ObjectType::Action, send()),
        (ObjectType::Receipt, receipt()),
        (ObjectType::UnlockLogEntry, read_entry(vec![record_item()])),
    ];
    for (kind, members) in types {
        let with = |value: Value| decoded(kind, &members.clone().with("ext", value).unwrap());
        assert_eq!(with(ext(&["note"])), Ok(()), "{}", kind.name());
        assert_eq!(with(ext(&[])), Err(Code::InvalidObject), "{}: an empty ext", kind.name());
        assert_eq!(with(ext(&["aB"])), Err(Code::InvalidObject), "{}: a key that isn't a name", kind.name());
        assert_eq!(with(ext(&["a", "B1"])), Err(Code::InvalidObject), "{}: a second key that isn't a name", kind.name());
    }
}

#[test]
fn a_scope_keys_object_may_carry_any_scope_of_rule_25_vault_included() {
    assert_eq!(decoded(ObjectType::ScopeKeys, &scope_keys("vault")), Ok(()));
    assert_eq!(decoded(ObjectType::ScopeKeys, &scope_keys("vaults")), Err(Code::InvalidObject));
}

#[test]
fn the_epoch_name_talk_box_is_no_scope_to_an_intent_a_receipt_a_scope_keys_object_or_an_entry() {
    let named = || list(vec![scope("talk-box", 1)]);
    assert_eq!(decoded(ObjectType::Intent, &set(&session_intent(), "scopes", named())), Err(Code::InvalidObject));
    assert_eq!(decoded(ObjectType::Intent, &set(&routine_intent(), "scopes", named())), Err(Code::InvalidObject));
    assert_eq!(decoded(ObjectType::Receipt, &set(&receipt(), "scopes", named())), Err(Code::InvalidObject));
    assert_eq!(decoded(ObjectType::ScopeKeys, &scope_keys("talk-box")), Err(Code::InvalidObject));
    let item = Value::Map(set(&record(), "scope", text("talk-box")));
    assert_eq!(decoded(ObjectType::UnlockLogEntry, &read_entry(vec![item])), Err(Code::InvalidObject));
}

#[test]
fn an_unlock_log_entry_of_each_event_decodes() {
    let entries = [
        entry("intent", vec![("intent", bytes(8, 300))]),
        read_entry(vec![record_item(), blob_item("b1")]),
        entry("write", vec![("intent", bytes(7, 32)), ("items", list(vec![record_item()]))]),
        entry("release", vec![("receipt", bytes(8, 300))]),
        entry("intent", vec![("intent", bytes(8, 300)), ("pin", Value::Map(pin()))]),
        entry("future-event", vec![("anything", int(1))]),
    ];
    for members in entries {
        assert_eq!(decoded(ObjectType::UnlockLogEntry, &members), Ok(()), "{members:?}");
    }
}

#[test]
fn an_unlock_log_entry_is_at_most_32768_bytes() {
    let padded = |len: usize| read_entry(vec![record_item()]).with("ext", Value::Map(map(vec![("pad", bytes(0, len))]))).unwrap();
    let overhead = encoding(ObjectType::UnlockLogEntry, &padded(1000)).len() - 1000;
    let at_limit = encoding(ObjectType::UnlockLogEntry, &padded(32_768 - overhead));
    assert_eq!(at_limit.len(), 32_768);
    assert_eq!(object::decode(ObjectType::UnlockLogEntry, &at_limit).map(drop), Ok(()));
    let over = encoding(ObjectType::UnlockLogEntry, &padded(32_769 - overhead));
    assert_eq!(over.len(), 32_769);
    assert_eq!(object::decode(ObjectType::UnlockLogEntry, &over).map(drop), Err(Code::TooLarge));
}

#[test]
fn an_entry_names_its_event_and_has_a_16_byte_id() {
    assert_eq!(decoded(ObjectType::UnlockLogEntry, &set(&read_entry(vec![record_item()]), "event", text("Read"))), Err(Code::InvalidObject));
    for len in [15, 17] {
        assert_eq!(decoded(ObjectType::UnlockLogEntry, &set(&read_entry(vec![record_item()]), "id", bytes(6, len))), Err(Code::InvalidObject));
    }
}

#[test]
fn an_entry_of_a_known_event_holds_exactly_its_members() {
    let read = read_entry(vec![record_item()]);
    assert_eq!(decoded(ObjectType::UnlockLogEntry, &read.clone().with("note", text("x")).unwrap()), Err(Code::InvalidObject));
    assert_eq!(decoded(ObjectType::UnlockLogEntry, &read.without(&["items"])), Err(Code::InvalidObject));
    assert_eq!(decoded(ObjectType::UnlockLogEntry, &set(&read, "intent", bytes(7, 31))), Err(Code::InvalidObject));
    assert_eq!(decoded(ObjectType::UnlockLogEntry, &entry("intent", vec![("intent", text("intent"))])), Err(Code::InvalidObject));
    assert_eq!(decoded(ObjectType::UnlockLogEntry, &entry("release", vec![("receipt", text("receipt"))])), Err(Code::InvalidObject));
}

#[test]
fn a_carried_log_pin_holds_exactly_its_seq_hash_by_and_sig() {
    let with = |pin: Map| decoded(ObjectType::UnlockLogEntry, &read_entry(vec![record_item()]).with("pin", Value::Map(pin)).unwrap());
    assert_eq!(with(pin()), Ok(()));
    assert_eq!(with(pin().with("at", int(T0)).unwrap()), Err(Code::InvalidObject));
    assert_eq!(with(set(&pin(), "seq", int(0))), Err(Code::InvalidObject));
    assert_eq!(with(set(&pin(), "sig", bytes(3, 63))), Err(Code::InvalidObject));
}

#[test]
fn entry_items_are_1_to_100_records_or_blobs_each_one_checked() {
    let read = |items: Vec<Value>| decoded(ObjectType::UnlockLogEntry, &read_entry(items));
    let changed = |name: &str, value: Value| Value::Map(set(&record(), name, value));
    assert_eq!(read(vec![record_item(); 100]), Ok(()));
    assert_eq!(read(vec![record_item(); 101]), Err(Code::InvalidObject));
    assert_eq!(read(vec![]), Err(Code::InvalidObject));
    assert_eq!(read(vec![record_item(), blob_item("b 1")]), Err(Code::InvalidObject));
    assert_eq!(read(vec![changed("version", int(0))]), Err(Code::InvalidObject));
    assert_eq!(read(vec![changed("scope", text("vaults"))]), Err(Code::InvalidObject));
}

#[test]
fn a_head_longer_than_its_argument_needs_is_non_canonical_at_the_one_byte_boundary() {
    assert_eq!(cbor::decode(&[0x18, 0x17], 16), Err(Code::NonCanonical));
    assert_eq!(cbor::decode(&[0x18, 0x18], 16), Ok(Value::Int(24)));
}

#[test]
fn additional_information_28_to_31_is_malformed_whatever_follows() {
    for first in [0x1c, 0x1d, 0x1e, 0x1f, 0x5c, 0x9c] {
        let input = [first, 0, 0, 0, 1, 0, 0, 0, 0];
        assert_eq!(cbor::decode(&input, 16), Err(Code::Malformed), "initial byte {first:#04x}");
    }
}

#[test]
fn recovery_words_whose_checksum_differs_only_in_its_low_bits_are_refused() {
    let english: Vec<&str> = include_str!("bip39-english.txt").lines().collect();
    let entropy = [0x5a; 32];
    let words = bip39::words(&entropy).unwrap();
    assert_eq!(bip39::entropy(&words).unwrap().expose(), entropy.as_slice());
    let mut split: Vec<&str> = words.split(' ').collect();
    // The last word holds the entropy's last 3 bits and all 8 of the checksum, so its lowest bit is the checksum's lowest (rule 30).
    let last = english.iter().position(|word| *word == split[23]).unwrap();
    split[23] = english[last ^ 1];
    assert_eq!(bip39::entropy(&split.join(" ")).err(), Some(Code::BadChecksum));
}

#[test]
fn a_service_key_is_known_only_by_its_exact_name() {
    let key = ServiceKey::from_bytes(&[3; 32]).unwrap();
    let public = key.public().unwrap();
    let (account, nonce, time) = (b64u::encode(&[1; 32]), b64u::encode(&[2; 16]), "1790000000000");
    let request = |name: &str| {
        let signed = Signed {
            env: "staging",
            key: name,
            method: "GET",
            target: "/v1/bundle",
            account: &account,
            intent: None,
            time,
            nonce: &nonce,
            body: service::Body::Bytes(b""),
        };
        let signature = b64u::encode(&key.sign(&signed).unwrap());
        let (names, accounts, times, nonces, signatures) = ([name], [account.as_str()], [time], [nonce.as_str()], [signature.as_str()]);
        let headers: [(&str, &[&str]); 5] =
            [("sylo-key", &names), ("sylo-account", &accounts), ("sylo-time", &times), ("sylo-nonce", &nonces), ("sylo-signature", &signatures)];
        let keys: [(&str, &[u8]); 1] = [("edge", &public)];
        let backend = Backend { env: "staging", keys: &keys, now: T0 };
        let received = Received { method: "GET", target: "/v1/bundle", headers: &headers, body: service::Body::Bytes(b"") };
        service::verify_request(&backend, &received, &|_| false).map(|verified| verified.key)
    };
    assert_eq!(request("edge"), Ok(String::from("edge")));
    assert_eq!(request("EDGE"), Err(Code::UnknownServiceKey));
}

fn scalar(bytes: [u8; 32]) -> Scalar {
    Option::from(Scalar::from_repr(FieldBytes::from(bytes))).unwrap()
}

/// (n - 1) / 2, the largest s rule 15 allows.
const HALF_ORDER: [u8; 32] = [
    0x7f, 0xff, 0xff, 0xff, 0x80, 0x00, 0x00, 0x00, 0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xde, 0x73, 0x7d, 0x56, 0xd3, 0x8b, 0xcf, 0x42, 0x79, 0xdc,
    0xe5, 0x61, 0x7e, 0x31, 0x92, 0xa8,
];

#[test]
fn a_signature_whose_s_is_half_the_order_is_accepted() {
    let message = b"s at the bound";
    let z = scalar(crate::hash::sha256(message));
    let nonce = [0x42; 32];
    let point = es256::PrivateKey::from_bytes(&nonce).unwrap().public().unwrap();
    let r: [u8; 32] = point[1..33].try_into().unwrap();
    // s = (z + r d) / k, so the key d = (s k - z) / r gives the s we choose.
    let chosen = (scalar(HALF_ORDER) * scalar(nonce) - z) * Option::<Scalar>::from(scalar(r).invert()).unwrap();
    let public = es256::PrivateKey::from_bytes(&chosen.to_repr()).unwrap().public().unwrap();
    let mut signature = [0; 64];
    signature[..32].copy_from_slice(&r);
    signature[32..].copy_from_slice(&HALF_ORDER);
    assert!(es256::verify(&public, message, &signature));
}

/// P-256's field prime p, big-endian.
const FIELD_PRIME: [u8; 32] = [
    0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
];

/// The first points whose x is a small integer, uncompressed: x + p still fits in 32 bytes, so it can be written either way.
fn small_x_points(count: usize) -> Vec<[u8; 65]> {
    (1..=u8::MAX)
        .filter_map(|x| {
            let mut compressed = [0; 33];
            compressed[0] = 2;
            compressed[32] = x;
            let key = p256::ecdsa::VerifyingKey::from_sec1_bytes(&compressed).ok()?;
            key.to_sec1_point(false).as_bytes().try_into().ok()
        })
        .take(count)
        .collect()
}

fn plus_p(x: &[u8]) -> [u8; 32] {
    let mut sum = [0; 32];
    let mut carry = 0u16;
    for index in (0..32).rev() {
        let [high, low] = u16::from(x[index]).checked_add(u16::from(FIELD_PRIME[index])).and_then(|digit| digit.checked_add(carry)).unwrap().to_be_bytes();
        sum[index] = low;
        carry = u16::from(high);
    }
    assert_eq!(carry, 0);
    sum
}

fn head_with_keys(device: &DevDevice, background: &[u8], passcode: &[u8], random: &mut dyn Random) -> Vec<u8> {
    let key = |role: &str, pk: &[u8]| Value::Map(map(vec![("role", text(role)), ("alg", text("es256")), ("pk", Value::bytes(pk))]));
    let entry = Value::Map(map(vec![("id", bytes(1, 16)), ("keys", list(vec![key("background", background), key("passcode", passcode)]))]));
    let identity = device.identity().unwrap().public().unwrap();
    let members = map(vec![("seq", int(0)), ("identity", Value::bytes(&identity)), ("at", int(T0)), ("devices", list(vec![entry])), ("scopes", list(vec![]))]);
    sign_any_head(device, &members, random)
}

#[test]
fn a_known_key_whose_x_is_written_as_x_plus_p_is_an_invalid_key() {
    let random = &mut Counter(40);
    let device = DevDevice::generate(random).unwrap();
    let points = small_x_points(2);
    let valid = head_with_keys(&device, &points[0], &points[1], random);
    assert!(Chain::verify(&[valid], Verifier::Development, None).is_ok());
    let mut shifted = points[0];
    shifted[1..33].copy_from_slice(&plus_p(&points[0][1..33]));
    let head = head_with_keys(&device, &shifted, &points[1], random);
    assert_eq!(Chain::verify(&[head], Verifier::Development, None).err(), Some(Code::InvalidKey));
}
