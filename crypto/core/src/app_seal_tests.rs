//! The app seal (crypto objects spec, rule 302): its bytes, every refusal in order, and the guards that fail if the payload key stops binding the
//! app, the key id, `r` or the outer context, or if `r` stops being drawn here.

use alloc::format;
use alloc::vec;
use alloc::vec::Vec;

use crate::app_seal::{self, HEADER_LIMIT, app_open, app_seal, app_seal_with};
use crate::cbor::{self, Map, Value, Window};
use crate::envelope::{self, Authentication};
use crate::error::{Code, Result};
use crate::kem::{KEM_X25519, Recipient};
use crate::object::{CHUNK_TAG_LEN, payload_framing_valid};
use crate::random::Random;
use crate::test_support::Counter;
use crate::unlock_log::record_context;

const CHUNK: usize = 65_536;
const FK: [u8; 32] = [0x11; 32];
const KID: [u8; 16] = [0x22; 16];
const R: [u8; 32] = [0x33; 32];
const APP: &str = "meeting-notes";

fn ctx() -> Map {
    record_context("core", "app-kv", "bucket-1", 3).unwrap()
}

fn text(len: usize) -> Vec<u8> {
    (0..len).map(|index| u8::try_from(index % 251).unwrap()).collect()
}

fn sealed() -> Vec<u8> {
    app_seal_with(&FK, APP, &KID, &ctx(), b"remember the dentist", &R).unwrap()
}

/// A sealed value's header as a map, and where its payload starts.
fn split(sealed: &[u8]) -> (Map, usize) {
    let (value, used, canonical) = cbor::decode_prefix(sealed, sealed.len().min(HEADER_LIMIT), Window::Cut).unwrap();
    assert!(canonical);
    (value.as_map().unwrap().clone(), used)
}

/// `sealed` with its header changed by `change`, its payload as it was: what a forger who can't make the key can do.
fn reheader(sealed: &[u8], change: impl FnOnce(&mut Map)) -> Vec<u8> {
    let (mut map, used) = split(sealed);
    change(&mut map);
    let mut changed = cbor::encode(&Value::Map(map)).unwrap();
    changed.extend_from_slice(&sealed[used..]);
    changed
}

/// `map` with its member `name` given `value`, or added.
fn set(map: &mut Map, name: &str, value: Value) {
    *map = map.without(&[name]);
    map.insert(name, value).unwrap();
}

fn open(sealed: &[u8]) -> Result<Vec<u8>> {
    app_open(&FK, APP, &KID, &ctx(), sealed).map(|plaintext| plaintext.to_vec())
}

/// Sixteen bytes after a header: framed as a payload, and opening under no key.
fn headed(map: Map) -> Vec<u8> {
    let mut data = cbor::encode(&Value::Map(map)).unwrap();
    data.extend_from_slice(&[0; 16]);
    data
}

fn good_header() -> Map {
    split(&sealed()).0
}

#[test]
fn a_seal_opens_at_every_chunk_boundary_and_its_payload_is_an_envelopes() {
    for len in [0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 2 * CHUNK - 1, 2 * CHUNK, 2 * CHUNK + 1, 3 * CHUNK] {
        let plaintext = text(len);
        let sealed = app_seal_with(&FK, APP, &KID, &ctx(), &plaintext, &R).unwrap();
        let (_, used) = split(&sealed);
        let chunks = len.div_ceil(CHUNK).max(1);
        assert_eq!(sealed.len() - used, len + chunks * CHUNK_TAG_LEN, "the payload of {len} bytes of plaintext");
        assert!(payload_framing_valid(sealed.len() - used), "{len}");
        assert_eq!(open(&sealed).unwrap(), plaintext, "{len} bytes of plaintext");
    }
}

#[test]
fn the_header_is_the_five_members_and_nothing_else() {
    let sealed = sealed();
    let (map, used) = split(&sealed);
    assert_eq!(map.len(), 5);
    assert_eq!(map.get("v"), Some(&Value::Int(1)));
    assert_eq!(map.get("type"), Some(&Value::text("app-seal")));
    assert_eq!(map.get("app"), Some(&Value::text(APP)));
    assert_eq!(map.get("kid"), Some(&Value::bytes(&KID)));
    assert_eq!(map.get("r"), Some(&Value::bytes(&R)));
    assert!(used <= HEADER_LIMIT);
}

#[test]
fn the_app_seal_goes_inside_the_ordinary_envelope_under_the_same_context() {
    let recipient = Recipient::derive(KEM_X25519.into(), &[7; 32]).unwrap();
    let random = &mut Counter(5);
    let inner = app_seal(&FK, APP, &KID, &ctx(), b"saved item", random).unwrap();
    let outer = envelope::seal(KEM_X25519.into(), recipient.public(), &ctx(), &inner, Some(recipient.auth_key()), random).unwrap();
    let opened = envelope::open_with(&recipient, KEM_X25519.into(), &ctx(), Authentication::Required, &outer).unwrap();
    assert_eq!(app_open(&FK, APP, &KID, &ctx(), &opened.plaintext).unwrap().as_slice(), b"saved item");
}

#[test]
fn a_flipped_byte_anywhere_fails_the_open() {
    let sealed = sealed();
    for index in 0..sealed.len() {
        let mut flipped = sealed.clone();
        flipped[index] ^= 0x01;
        assert!(open(&flipped).is_err(), "byte {index} of {}", sealed.len());
    }
}

#[test]
fn a_flipped_r_or_payload_byte_is_an_authentication_failure() {
    let sealed = sealed();
    let (_, used) = split(&sealed);
    let r_at = sealed.windows(R.len()).position(|window| window == R).unwrap();
    for index in [r_at, r_at + 31, used, sealed.len() - 1] {
        let mut flipped = sealed.clone();
        flipped[index] ^= 0x80;
        assert_eq!(open(&flipped), Err(Code::OpenFailed), "byte {index}");
    }
}

#[test]
fn another_key_opens_nothing() {
    let sealed = sealed();
    assert_eq!(app_open(&[0x12; 32], APP, &KID, &ctx(), &sealed).unwrap_err(), Code::OpenFailed);
}

#[test]
fn a_context_that_differs_in_any_way_opens_nothing() {
    let sealed = sealed();
    let record = |scope: &str, kind: &str, id: &str, version: u64| record_context(scope, kind, id, version).unwrap();
    for other in [
        record("core", "app-kv", "bucket-2", 3),
        record("core", "app-kv", "bucket-1", 4),
        record("core", "app-key", "bucket-1", 3),
        record("files", "app-kv", "bucket-1", 3),
        ctx().without(&["version"]),
        ctx().without(&["id"]),
        ctx().with("extra", Value::Int(1)).unwrap(),
    ] {
        assert_eq!(app_open(&FK, APP, &KID, &other, &sealed).unwrap_err(), Code::OpenFailed, "{other:?}");
    }
}

#[test]
fn another_app_or_key_id_is_refused_by_name_before_any_key_is_tried() {
    let sealed = sealed();
    assert_eq!(app_open(&FK, "other-app", &KID, &ctx(), &sealed).unwrap_err(), Code::WrongItem);
    assert_eq!(app_open(&FK, "meeting-note", &KID, &ctx(), &sealed).unwrap_err(), Code::WrongItem);
    assert_eq!(app_open(&FK, APP, &[0x23; 16], &ctx(), &sealed).unwrap_err(), Code::KeyMismatch);
}

#[test]
fn the_payload_key_binds_the_app_the_key_id_and_r_as_well_as_the_context() {
    // A header rewritten to name another app, key id or r, opened as that app, key id and r: no argument disagrees with the header, so only the
    // payload key can refuse it. A payload key that left the app, the key id, `r` or the context out of its `info` would open every one of these.
    let sealed = sealed();
    let as_app = reheader(&sealed, |map| set(map, "app", Value::text("other-app")));
    assert_eq!(app_open(&FK, "other-app", &KID, &ctx(), &as_app).unwrap_err(), Code::OpenFailed);
    let as_kid = reheader(&sealed, |map| set(map, "kid", Value::bytes(&[0x23; 16])));
    assert_eq!(app_open(&FK, APP, &[0x23; 16], &ctx(), &as_kid).unwrap_err(), Code::OpenFailed);
    let as_r = reheader(&sealed, |map| set(map, "r", Value::bytes(&[0x34; 32])));
    assert_eq!(open(&as_r), Err(Code::OpenFailed));
    // The context is bound too: the same payload opened under another context.
    let other = record_context("core", "app-kv", "bucket-9", 3).unwrap();
    assert_eq!(app_open(&FK, APP, &KID, &other, &sealed).unwrap_err(), Code::OpenFailed);
}

#[test]
fn a_seal_never_opens_for_a_prefix_of_the_same_name_or_a_swapped_app_and_key_id() {
    let one = app_seal_with(&FK, "ab", &KID, &ctx(), b"x", &R).unwrap();
    let two = app_seal_with(&FK, "a", &KID, &ctx(), b"x", &R).unwrap();
    assert_ne!(one, two);
    assert_eq!(app_open(&FK, "a", &KID, &ctx(), &one).unwrap_err(), Code::WrongItem);
}

#[test]
fn every_seal_draws_its_own_r_from_the_random_source() {
    // `fresh-r`: two seals of one plaintext differ in `r` and in the payload, because `r` is drawn here and never passed.
    let random = &mut Counter(1);
    let a = app_seal(&FK, APP, &KID, &ctx(), b"one plaintext", random).unwrap();
    let b = app_seal(&FK, APP, &KID, &ctx(), b"one plaintext", random).unwrap();
    let (a_header, a_used) = split(&a);
    let (b_header, b_used) = split(&b);
    assert_ne!(a_header.get("r"), b_header.get("r"));
    assert_ne!(a[a_used..], b[b_used..]);
    assert_eq!(open(&a).unwrap(), b"one plaintext");
    assert_eq!(open(&b).unwrap(), b"one plaintext");
}

/// A source that records how it was used and gives one byte value.
struct Fixed {
    byte: u8,
    asked: Vec<usize>,
}

impl Random for Fixed {
    fn fill(&mut self, out: &mut [u8]) -> Result<()> {
        self.asked.push(out.len());
        out.fill(self.byte);
        Ok(())
    }
}

struct Failing;

impl Random for Failing {
    fn fill(&mut self, _: &mut [u8]) -> Result<()> {
        Err(Code::Internal)
    }
}

#[test]
fn r_is_exactly_the_one_draw_of_32_bytes_the_source_gave() {
    let mut random = Fixed { byte: 0xab, asked: Vec::new() };
    let sealed = app_seal(&FK, APP, &KID, &ctx(), b"x", &mut random).unwrap();
    assert_eq!(random.asked, vec![32]);
    assert_eq!(split(&sealed).0.get("r"), Some(&Value::bytes(&[0xab; 32])));
    assert_eq!(sealed, app_seal_with(&FK, APP, &KID, &ctx(), b"x", &[0xab; 32]).unwrap());
    assert_eq!(app_seal(&FK, APP, &KID, &ctx(), b"x", &mut Failing), Err(Code::Internal));
}

#[test]
fn a_seal_refuses_its_arguments_in_order() {
    let ok = |fk: &[u8], app: &str, kid: &[u8], ctx: &Map| app_seal_with(fk, app, kid, ctx, b"x", &R);
    assert_eq!(ok(&FK, APP, &KID, &Map::new()), Err(Code::InvalidObject), "a context with no use");
    assert_eq!(ok(&FK[..31], APP, &KID, &ctx()), Err(Code::InvalidKey), "a folder key of 31 bytes");
    assert_eq!(ok(&[0; 33], APP, &KID, &ctx()), Err(Code::InvalidKey), "a folder key of 33 bytes");
    assert_eq!(ok(&FK, APP, &KID[..15], &ctx()), Err(Code::InvalidObject), "a key id of 15 bytes");
    assert_eq!(ok(&FK, "", &KID, &ctx()), Err(Code::InvalidObject), "no app");
    assert_eq!(ok(&FK, &"a".repeat(65), &KID, &ctx()), Err(Code::InvalidObject), "an app of 65 characters");
    assert_eq!(ok(&[0; 31], "", &KID[..15], &Map::new()), Err(Code::InvalidObject), "the context is checked first");
    assert_eq!(ok(&[0; 31], "", &KID[..15], &ctx()), Err(Code::InvalidKey), "then the folder key");
    assert_eq!(ok(&FK, "", &KID[..15], &ctx()), Err(Code::InvalidObject));
    assert_eq!(app_seal_with(&FK, APP, &KID, &ctx(), b"x", &R[..31]), Err(Code::Internal), "an r of 31 bytes, which only a test gives");
    assert!(ok(&FK, &"a".repeat(64), &KID, &ctx()).is_ok(), "an app of 64 characters");
    assert!(ok(&FK, &"é".repeat(64), &KID, &ctx()).is_ok(), "64 characters of two bytes each");
    assert_eq!(ok(&FK, &"\u{1F600}".repeat(64), &KID, &ctx()), Err(Code::TooLarge), "64 characters of four bytes make a header past 256 bytes");
}

#[test]
fn an_open_refuses_its_arguments_before_it_reads_the_seal() {
    let sealed = sealed();
    assert_eq!(app_open(&FK[..31], APP, &KID, &ctx(), &sealed).unwrap_err(), Code::InvalidKey);
    assert_eq!(app_open(&FK, APP, &KID[..15], &ctx(), &sealed).unwrap_err(), Code::InvalidObject);
    assert_eq!(app_open(&FK, "", &KID, &ctx(), &sealed).unwrap_err(), Code::InvalidObject);
    assert_eq!(app_open(&FK, APP, &KID, &Map::new(), &sealed).unwrap_err(), Code::InvalidObject);
}

#[test]
fn a_malformed_header_is_refused_before_anything_is_decrypted_and_never_guessed() {
    let header = good_header;
    let with = |name: &str, value: Value| {
        let mut map = header();
        set(&mut map, name, value);
        map
    };
    let refused = |data: &[u8]| open(data).unwrap_err();
    // The sixteen zero bytes that follow each would be `open_failed` under any key: every code below comes from the header.
    assert_eq!(open(&headed(header())), Err(Code::OpenFailed), "a good header with a payload that doesn't open");
    assert_eq!(refused(&[]), Code::Malformed, "nothing");
    assert_eq!(refused(&headed(header())[..10]), Code::Malformed, "a header cut short");
    assert_eq!(refused(&cbor::encode(&Value::Int(5)).unwrap()), Code::Malformed, "a value that isn't a map");
    assert_eq!(refused(&cbor::encode(&Value::Array(vec![])).unwrap()), Code::Malformed, "an array");
    assert_eq!(refused(&headed(with("v", Value::Int(2)))), Code::UnsupportedVersion);
    assert_eq!(refused(&headed(with("v", Value::text("1")))), Code::UnsupportedVersion);
    assert_eq!(refused(&headed(header().without(&["v"]))), Code::UnsupportedVersion);
    assert_eq!(refused(&headed(with("type", Value::text("envelope")))), Code::WrongType);
    assert_eq!(refused(&headed(header().without(&["type"]))), Code::WrongType);
    for name in ["app", "kid", "r"] {
        assert_eq!(refused(&headed(header().without(&[name]))), Code::InvalidObject, "no {name}");
    }
    assert_eq!(refused(&headed(with("extra", Value::Int(1)))), Code::InvalidObject, "a sixth member");
    assert_eq!(refused(&headed(with("app", Value::text("")))), Code::InvalidObject, "an empty app");
    assert_eq!(refused(&headed(with("app", Value::text(&"a".repeat(65))))), Code::InvalidObject, "an app of 65 characters");
    assert_eq!(refused(&headed(with("app", Value::bytes(APP.as_bytes())))), Code::InvalidObject, "an app of bytes");
    assert_eq!(refused(&headed(with("kid", Value::bytes(&[0x22; 15])))), Code::InvalidObject, "a key id of 15 bytes");
    assert_eq!(refused(&headed(with("kid", Value::bytes(&[0x22; 17])))), Code::InvalidObject, "a key id of 17 bytes");
    assert_eq!(refused(&headed(with("kid", Value::text("0123456789abcdef")))), Code::InvalidObject, "a key id of text");
    assert_eq!(refused(&headed(with("r", Value::bytes(&[0x33; 31])))), Code::InvalidObject, "an r of 31 bytes");
    assert_eq!(refused(&headed(with("r", Value::bytes(&[0x33; 33])))), Code::InvalidObject, "an r of 33 bytes");
}

#[test]
fn a_header_that_is_not_canonical_or_not_whole_is_refused() {
    let sealed = sealed();
    let (_, used) = split(&sealed);
    // The same five members with the key `v` written `q`, which sorts before the `r` it follows: keys out of canonical order.
    let mut swapped = sealed.clone();
    let v_at = swapped.windows(2).position(|pair| pair == [0x61, b'v']).unwrap();
    swapped[v_at + 1] = b'q';
    assert_eq!(open(&swapped).unwrap_err(), Code::NonCanonical);
    // A header that runs past 256 bytes is refused as too large however it continues.
    let mut long = cbor::encode(&Value::Map(Map::new().with("app", Value::text(&"a".repeat(300))).unwrap())).unwrap();
    long.extend_from_slice(&sealed[used..]);
    assert_eq!(open(&long).unwrap_err(), Code::TooLarge);
    // A one-byte non-canonical head: `v` written as a two-byte integer.
    let mut head = sealed.clone();
    head.splice(v_at + 2..v_at + 3, [0x18, 0x01]);
    assert_eq!(open(&head).unwrap_err(), Code::NonCanonical);
}

#[test]
fn a_payload_that_is_not_framed_as_rule_39_says_is_refused_before_it_is_tried() {
    let header = cbor::encode(&Value::Map(good_header())).unwrap();
    for len in [0, 1, CHUNK_TAG_LEN - 1] {
        let mut data = header.clone();
        data.extend_from_slice(&vec![0; len]);
        assert_eq!(open(&data).unwrap_err(), Code::InvalidObject, "a payload of {len} bytes");
    }
    let mut data = header.clone();
    data.extend_from_slice(&vec![0; CHUNK + 2 * CHUNK_TAG_LEN]);
    assert_eq!(open(&data).unwrap_err(), Code::InvalidObject, "a last chunk of the tag alone after a full one");
    let mut data = header;
    data.extend_from_slice(&vec![0; CHUNK + 2 * CHUNK_TAG_LEN + 1]);
    assert_eq!(open(&data).unwrap_err(), Code::OpenFailed, "framed, and so tried, and refused by its tag");
}

#[test]
fn a_prefix_or_a_truncated_seal_is_never_a_shorter_plaintext() {
    let plaintext = text(CHUNK + 100);
    let sealed = app_seal_with(&FK, APP, &KID, &ctx(), &plaintext, &R).unwrap();
    let (_, used) = split(&sealed);
    for cut in [sealed.len() - 1, used + CHUNK + CHUNK_TAG_LEN, used + CHUNK_TAG_LEN, used + 1] {
        assert!(open(&sealed[..cut]).is_err(), "cut at {cut}");
    }
    // Dropping the first chunk, or swapping the two, is refused by the chunks' nonces.
    let (first, second) = sealed[used..].split_at(CHUNK + CHUNK_TAG_LEN);
    let mut swapped = sealed[..used].to_vec();
    swapped.extend_from_slice(second);
    swapped.extend_from_slice(first);
    assert!(open(&swapped).is_err());
    let mut dropped = sealed[..used].to_vec();
    dropped.extend_from_slice(second);
    assert_eq!(open(&dropped).unwrap_err(), Code::OpenFailed);
}

#[test]
fn the_tag_is_the_one_the_spec_names() {
    assert_eq!(crate::hash::Tag::AppSeal.as_str(), "sylo/v1/app-seal");
    assert_eq!(app_seal::KEY_LEN, 32);
    assert_eq!(app_seal::KID_LEN, 16);
    assert_eq!(app_seal::R_LEN, 32);
}

#[test]
fn an_app_is_counted_in_scalar_values_and_compared_byte_for_byte() {
    let astral = |count: usize| "\u{1F600}".repeat(count);
    let seal = |app: &str| app_seal_with(&FK, app, &KID, &ctx(), b"x", &R);
    // 64 scalar values of which 32 are four bytes each: counted as scalar values, not bytes.
    let mixed = format!("{}{}", astral(32), "a".repeat(32));
    assert!(seal(&mixed).is_ok());
    assert_eq!(app_open(&FK, &mixed, &KID, &ctx(), &seal(&mixed).unwrap()).unwrap().as_slice(), b"x");
    // The header's 256 bytes still hold: 43 astral values fit, 44 do not, and a 65th scalar value is refused before the header's size is known.
    assert!(seal(&astral(43)).is_ok());
    assert_eq!(seal(&astral(44)), Err(Code::TooLarge));
    assert_eq!(seal(&astral(64)), Err(Code::TooLarge));
    assert_eq!(seal(&astral(65)), Err(Code::InvalidObject));
    // No normalization: a precomposed letter and its decomposed spelling are two apps.
    let composed = seal("caf\u{e9}").unwrap();
    assert_eq!(app_open(&FK, "caf\u{e9}", &KID, &ctx(), &composed).unwrap().as_slice(), b"x");
    assert_eq!(app_open(&FK, "cafe\u{301}", &KID, &ctx(), &composed).unwrap_err(), Code::WrongItem);
}
