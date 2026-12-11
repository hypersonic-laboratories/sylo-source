//! A sign-in with another company's account beyond its vectors (crypto objects spec, rules 293 and 294): the members hold to their bounds,
//! and the action a device makes is the one the request names.

use alloc::string::String;

use crate::cbor::{Map, Value};
use crate::error::Code;
use crate::make;
use crate::object::{self, ObjectType};
use crate::sso::{self, SsoRequest};
use crate::test_support::Counter;

const ORIGIN: &str = "https://suno.example.com";
const TOP: &str = "https://suno.example.com";

fn request(user: Option<&str>) -> SsoRequest<'_> {
    SsoRequest { id: "sso_1", run: "run_sso_1", origin: ORIGIN, top: TOP, provider: "google", user, expires: 1_790_000_300_000 }
}

fn base(changes: &[(&str, Value)]) -> Map {
    let mut map = Map::new()
        .with("kind", Value::text("sso"))
        .unwrap()
        .with("account", Value::bytes(&[3; 32]))
        .unwrap()
        .with("run", Value::text("run_sso_1"))
        .unwrap()
        .with("idem", Value::bytes(&[7; 16]))
        .unwrap()
        .with("connection", Value::text("sso_1"))
        .unwrap()
        .with("origin", Value::text(ORIGIN))
        .unwrap()
        .with("top", Value::text(TOP))
        .unwrap()
        .with("provider", Value::text("google"))
        .unwrap()
        .with("exp", Value::Int(1_790_000_240_000))
        .unwrap();
    for (name, value) in changes {
        map = map.without(&[name]);
        map.insert(name, value.clone()).unwrap();
    }
    map
}

fn encoded(map: &Map) -> Result<alloc::vec::Vec<u8>, Code> {
    make::encode_object(ObjectType::Action, map)
}

#[test]
fn a_sign_in_with_and_without_its_user_is_an_action() {
    for map in [base(&[]), base(&[("user", Value::text("j@example.com"))])] {
        assert!(object::decode(ObjectType::Action, &encoded(&map).unwrap()).is_ok());
    }
}

#[test]
fn members_hold_to_their_bounds() {
    assert!(encoded(&base(&[("user", Value::text(&"a".repeat(1024)))])).is_ok());
    let wrong: [Map; 11] = [
        base(&[("user", Value::text(&"a".repeat(1025)))]),
        base(&[("user", Value::text(""))]),
        base(&[("user", Value::text("a\nb"))]),
        base(&[("origin", Value::text("http://suno.example.com"))]),
        base(&[("origin", Value::text("https://suno.example.com/path"))]),
        base(&[("top", Value::text("suno.example.com"))]),
        base(&[("provider", Value::text("Google"))]),
        base(&[("provider", Value::text(""))]),
        base(&[("exp", Value::text("soon"))]),
        base(&[("exp", Value::Int(-1))]),
        base(&[("account", Value::text("j@example.com"))]),
    ];
    for map in wrong {
        assert_eq!(encoded(&map).err(), Some(Code::InvalidObject));
    }
    for name in ["origin", "top", "provider", "exp"] {
        assert_eq!(encoded(&base(&[]).without(&[name])).err(), Some(Code::InvalidObject), "{name}");
    }
    assert_eq!(encoded(&base(&[("step", Value::text("allow"))])).err(), Some(Code::InvalidObject));
}

#[test]
fn a_device_makes_the_action_the_request_names() {
    let mut random = Counter(1);
    let made = sso::action(&[5; 32], &request(Some("j@example.com")), 1_790_000_240_000, &mut random).unwrap();
    let decoded = object::decode(ObjectType::Action, &made).unwrap();
    let text = |name: &str| decoded.map.get(name).and_then(Value::as_text).map(String::from);
    assert_eq!(text("kind").as_deref(), Some("sso"));
    assert_eq!((text("origin").as_deref(), text("top").as_deref(), text("provider").as_deref()), (Some(ORIGIN), Some(TOP), Some("google")));
    assert_eq!((text("connection").as_deref(), text("run").as_deref(), text("user").as_deref()), (Some("sso_1"), Some("run_sso_1"), Some("j@example.com")));
    assert_eq!(decoded.map.get("exp").and_then(Value::as_int), Some(1_790_000_240_000));
    let bare = sso::action(&[5; 32], &request(None), 1_790_000_240_000, &mut random).unwrap();
    assert!(object::decode(ObjectType::Action, &bare).unwrap().map.get("user").is_none());
    assert_ne!(made, bare);
}

#[test]
fn an_action_lasts_no_longer_than_its_request() {
    let mut random = Counter(1);
    assert!(sso::action(&[5; 32], &request(None), 1_790_000_300_000, &mut random).is_ok());
    assert_eq!(sso::action(&[5; 32], &request(None), 1_790_000_300_001, &mut random).err(), Some(Code::InvalidObject));
}

/// A web entry's passkey approves a sign-in with another company's account (rule 294): the generic check takes it, and so does the paired
/// Chrome's, as the passkey's check is the person's; only a device whose keys are in software is refused.
#[test]
fn passkey_class_sso_approval_verifies() {
    use alloc::format;

    use crate::hash::{KeyAlg, key_id, object_id, sha256};
    use crate::make::signed_body;
    use crate::object::Role;
    use crate::passkey::{self, Environment};
    use crate::test_support::{T0, account_with_a_web_entry};
    use crate::verify::{self, Command, Taken};

    let random = &mut Counter(11);
    let (_, browser, _, mut chain) = account_with_a_web_entry(random, T0 + 86_400_000);
    chain.set_environment(Some(Environment::STAGING));
    let request = SsoRequest { id: "sso_1", run: "run_sso_1", origin: ORIGIN, top: TOP, provider: "google", user: None, expires: T0 + 600_000 };
    let action = sso::action(chain.account(), &request, T0 + 300_000, random).unwrap();
    let int = |value: u64| Value::Int(i64::try_from(value).unwrap());
    let passkey_key = browser.key(Role::Passcode).unwrap();
    let by = key_id(KeyAlg::Named("webauthn-es256"), &passkey_key.public().unwrap()).unwrap();
    let members = Map::new()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("action", Value::bytes(&object_id(&action).unwrap()))
        .unwrap()
        .with("count", Value::Int(1))
        .unwrap()
        .with("nbf", int(T0))
        .unwrap()
        .with("exp", int(T0 + 100_000))
        .unwrap()
        .with("nonce", Value::bytes(&[0x44; 16]))
        .unwrap();
    let body = signed_body(ObjectType::Approval, &members, &by).unwrap();
    let mut ad = sha256(b"keys.staging.sylo.im").to_vec();
    ad.extend_from_slice(&[0x01 | 0x04, 0, 0, 0, 0]);
    let cd = format!(r#"{{"type":"webauthn.get","challenge":"{}","origin":"https://keys.staging.sylo.im"}}"#, passkey::challenge(&body).unwrap()).into_bytes();
    let mut message = ad.clone();
    message.extend_from_slice(&sha256(&cd));
    let sig = passkey_key.sign_deterministic(&message).unwrap();
    let outer = Map::new()
        .with("body", Value::bytes(&body))
        .unwrap()
        .with("sig", Value::bytes(&sig))
        .unwrap()
        .with("ad", Value::bytes(&ad))
        .unwrap()
        .with("cd", Value::bytes(&cd))
        .unwrap();
    let approval = crate::cbor::encode(&Value::Map(outer)).unwrap();
    let taken = Taken::Proved(*browser.id());
    let now = T0 + 60_000;
    let command = Command { kind: "sso", connection: request.id, run: request.run };
    let generic = verify::verify_approval(&chain, &approval, &action, command, now, 0, None, taken).unwrap();
    assert_eq!(generic.signed.role, Role::Passkey);
    assert_eq!(sso::verify_sso_approval(&chain, &approval, &action, &request, now, 0, None, taken).unwrap().signed.role, Role::Passkey);
}
