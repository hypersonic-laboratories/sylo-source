//! The debug trace seal (crypto objects spec, rules 144 to 147).

use alloc::vec;

use crate::cbor::Value;
use crate::envelope::{self, Header};
use crate::error::Code;
use crate::kem::{KEM_X25519, Recipient};
use crate::test_support::Counter;
use crate::trace::{self, MOST_PLAINTEXT, TraceKey};

fn team() -> TraceKey {
    TraceKey::generate(&mut Counter(900)).unwrap()
}

#[test]
fn a_trace_sealed_to_the_public_key_opens_with_the_key() {
    let key = team();
    let sealed = trace::seal(key.public(), "acct_1", "turn-7", b"the turn", &mut Counter(1)).unwrap();
    assert_eq!(key.open("acct_1", "turn-7", &sealed).unwrap().as_slice(), b"the turn");
    let header = Header::decode(&sealed).unwrap();
    assert_eq!(header.kid, key.kid().unwrap());
    assert!(!header.auth);
    assert_eq!(header.ctx.get("use").and_then(Value::as_text), Some("debug-trace"));
}

#[test]
fn an_empty_trace_and_the_largest_one_round_trip() {
    let key = team();
    for plaintext in [vec![], vec![7u8; MOST_PLAINTEXT]] {
        let sealed = trace::seal(key.public(), "a", "b", &plaintext, &mut Counter(2)).unwrap();
        assert_eq!(key.open("a", "b", &sealed).unwrap().as_slice(), plaintext.as_slice());
    }
}

#[test]
fn a_trace_of_another_account_or_id_is_refused() {
    let key = team();
    let sealed = trace::seal(key.public(), "acct_1", "turn-7", b"x", &mut Counter(3)).unwrap();
    assert_eq!(key.open("acct_2", "turn-7", &sealed).unwrap_err(), Code::WrongContext);
    assert_eq!(key.open("acct_1", "turn-8", &sealed).unwrap_err(), Code::WrongContext);
}

#[test]
fn another_key_does_not_open_a_trace() {
    let sealed = trace::seal(team().public(), "a", "b", b"x", &mut Counter(4)).unwrap();
    let other = TraceKey::generate(&mut Counter(5000)).unwrap();
    assert_eq!(other.open("a", "b", &sealed).unwrap_err(), Code::WrongRecipient);
}

#[test]
fn a_tampered_trace_is_refused() {
    let key = team();
    let sealed = trace::seal(key.public(), "a", "b", b"some trace text", &mut Counter(6)).unwrap();
    let header = Header::decode(&sealed).unwrap();
    for at in [header.len, sealed.len() - 1] {
        let mut changed = sealed.clone();
        changed[at] ^= 1;
        assert_eq!(key.open("a", "b", &changed).unwrap_err(), Code::OpenFailed, "byte {at}");
    }
    let mut changed = sealed.clone();
    changed[header.len - 1] ^= 1;
    assert!(key.open("a", "b", &changed).is_err());
    assert!(key.open("a", "b", &sealed[..sealed.len() - 1]).is_err());
    assert!(key.open("a", "b", b"not an envelope").is_err());
}

#[test]
fn an_authenticated_envelope_is_not_a_trace() {
    let key = team();
    let ctx = trace::context("a", "b").unwrap();
    let recipient = Recipient::derive(KEM_X25519.into(), &[3u8; 32]).unwrap();
    let authenticated = envelope::seal(KEM_X25519.into(), recipient.public(), &ctx, b"x", Some(recipient.auth_key()), &mut Counter(7)).unwrap();
    let team_auth = Recipient::derive(KEM_X25519.into(), &key.to_file()[4..]).unwrap();
    let to_team = envelope::seal(KEM_X25519.into(), key.public(), &ctx, b"x", Some(team_auth.auth_key()), &mut Counter(8)).unwrap();
    assert_eq!(key.open("a", "b", &to_team).unwrap_err(), Code::AuthMismatch);
    assert_eq!(key.open("a", "b", &authenticated).unwrap_err(), Code::AuthMismatch);
}

#[test]
fn a_trace_is_over_the_limit_or_names_a_bad_id() {
    let key = team();
    let seal = |account: &str, id: &str, size: usize| trace::seal(key.public(), account, id, &vec![0u8; size], &mut Counter(9));
    assert_eq!(seal("a", "b", MOST_PLAINTEXT + 1).unwrap_err(), Code::TooLarge);
    let long = "x".repeat(129);
    let longest = "x".repeat(128);
    assert!(seal(&longest, &longest, 1).is_ok());
    for bad in ["", "a b", "a.b", "a/b", "é", &long] {
        assert_eq!(seal(bad, "b", 1).unwrap_err(), Code::InvalidObject, "account {bad:?}");
        assert_eq!(seal("a", bad, 1).unwrap_err(), Code::InvalidObject, "id {bad:?}");
        let sealed = seal("a", "b", 1).unwrap();
        assert_eq!(key.open(bad, "b", &sealed).unwrap_err(), Code::InvalidObject);
        assert_eq!(key.open("a", bad, &sealed).unwrap_err(), Code::InvalidObject);
    }
}

#[test]
fn a_public_key_that_cannot_be_sealed_to_is_refused() {
    for public in [vec![], vec![1u8; 31], vec![1u8; 33], vec![0u8; 32]] {
        assert_eq!(trace::seal(&public, "a", "b", b"x", &mut Counter(10)).unwrap_err(), Code::InvalidKey, "{} bytes", public.len());
    }
}

#[test]
fn the_key_round_trips_through_its_file() {
    let key = team();
    let file = key.to_file();
    assert_eq!(file.len(), trace::FILE_LEN);
    let again = TraceKey::from_file(&file).unwrap();
    assert_eq!(again.public(), key.public());
    assert_eq!(again.kid().unwrap(), key.kid().unwrap());
    let sealed = trace::seal(key.public(), "a", "b", b"x", &mut Counter(11)).unwrap();
    assert_eq!(again.open("a", "b", &sealed).unwrap().as_slice(), b"x");
}

#[test]
fn a_malformed_file_is_refused() {
    let file = team().to_file();
    let mut wrong_tag = file.to_vec();
    wrong_tag[3] = b'2';
    let mut long = file.to_vec();
    long.push(0);
    for bad in [vec![], file[..35].to_vec(), long, wrong_tag, file[4..].to_vec(), vec![0u8; 36]] {
        assert_eq!(TraceKey::from_file(&bad).unwrap_err(), Code::Malformed, "{} bytes", bad.len());
    }
}

#[test]
fn the_debug_form_shows_no_secret() {
    let key = team();
    let shown = alloc::format!("{key:?}");
    assert!(shown.starts_with("TraceKey"));
    assert!(!shown.contains(&alloc::format!("{:?}", &key.to_file()[4..])));
}
