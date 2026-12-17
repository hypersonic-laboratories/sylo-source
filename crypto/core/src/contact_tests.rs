//! A contact card and its box as two linked people's devices use them (people spec 1.6, rules 33, 55 and 56): a card sealed under the
//! pair's contact key opens for its reader with what it was given, and nothing else does: not another writer, reader, invite or `rev`, not
//! another key, not a changed byte; and a card not of rule 55's shape is never sealed nor taken.

use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::cbor::{self, Map, Value};
use crate::contact::{self, BOX_LIMIT, ContactCard, NO_READER};
use crate::error::Code;
use crate::hash::Tag;
use crate::random::Random;

const KEY: [u8; 32] = [0x4c; 32];
const INVITE: [u8; 16] = [0x1d; 16];
const N: [u8; 32] = [0x6e; 32];
const SAM: [u8; 32] = [0x5a; 32];
const HAMED: [u8; 32] = [0x4a; 32];

fn card(rev: u64) -> ContactCard {
    ContactCard {
        from: SAM,
        to: if rev == 0 { NO_READER } else { HAMED },
        rev,
        name: String::from("Sam"),
        creature: String::from("fox"),
        birthday: None,
        at: 1_800_000_000_000,
    }
}

fn sealed(card: &ContactCard) -> Vec<u8> {
    contact::seal_with(&KEY, &INVITE, &N, card).expect("a card of rule 55 seals")
}

fn flip(bytes: &[u8], at: usize) -> Vec<u8> {
    let mut changed = bytes.to_vec();
    changed[at] ^= 0x01;
    changed
}

/// A box of exactly the given members, with `sealed` the encryption of `plaintext` under the box's key, bound as given.
fn box_of(plaintext: &[u8], from: &[u8], to: &[u8], rev: u64) -> Vec<u8> {
    use chacha20poly1305::aead::{AeadInOut as _, KeyInit as _};
    use chacha20poly1305::{ChaCha20Poly1305, Nonce};

    use crate::hash;
    let card_key = hash::hkdf(&KEY, &hash::tagged(Tag::ContactCard, &[Value::bytes(&N)]).unwrap()).unwrap();
    let ad = hash::tagged(Tag::ContactCardAd, &[Value::bytes(from), Value::bytes(to), Value::bytes(&INVITE), Value::Int(i64::try_from(rev).unwrap())]).unwrap();
    let mut bytes = plaintext.to_vec();
    let tag = ChaCha20Poly1305::new_from_slice(card_key.expose()).unwrap().encrypt_inout_detached(&Nonce::default(), &ad, bytes.as_mut_slice().into()).unwrap();
    bytes.extend_from_slice(&tag);
    let members = Map::new().with("v", Value::Int(1)).unwrap().with("n", Value::bytes(&N)).unwrap().with("sealed", Value::bytes(&bytes)).unwrap();
    cbor::encode(&Value::Map(members)).unwrap()
}

#[test]
fn a_card_sealed_opens_for_its_reader_as_it_was_written() {
    for written in [card(0), card(1), ContactCard { birthday: Some(String::from("1990-02-28")), ..card(7) }] {
        let opened = contact::open(&KEY, &sealed(&written), &written.from, &written.to, &INVITE, written.rev).expect("opens");
        assert_eq!(opened, written);
    }
    assert_eq!(Tag::ContactCard.as_str(), "sylo/v1/contact-card");
    assert_eq!(Tag::ContactCardAd.as_str(), "sylo/v1/contact-card-ad");
}

#[test]
fn a_box_opens_only_with_what_it_was_sealed_for() {
    let written = card(1);
    let sealed = sealed(&written);
    let open = |key: &[u8], sealed: &[u8], from: &[u8], to: &[u8], invite: &[u8], rev: u64| contact::open(key, sealed, from, to, invite, rev).err();
    assert_eq!(open(&KEY, &sealed, &SAM, &SAM, &INVITE, 1), Some(Code::BadContactCard), "another reader");
    assert_eq!(open(&KEY, &sealed, &HAMED, &HAMED, &INVITE, 1), Some(Code::BadContactCard), "another writer");
    assert_eq!(open(&KEY, &sealed, &SAM, &HAMED, &[0x1e; 16], 1), Some(Code::BadContactCard), "another invite");
    assert_eq!(open(&KEY, &sealed, &SAM, &HAMED, &INVITE, 2), Some(Code::BadContactCard), "another rev");
    assert_eq!(open(&[0x4d; 32], &sealed, &SAM, &HAMED, &INVITE, 1), Some(Code::BadContactCard), "another key");
    let last = sealed.len() - 1;
    assert_eq!(open(&KEY, &flip(&sealed, last), &SAM, &HAMED, &INVITE, 1), Some(Code::BadContactCard), "a byte of sealed changed");
    // An invite card is opened with no reader and rev 0, and is no contact card.
    let invite_card = contact::seal_with(&KEY, &INVITE, &N, &card(0)).unwrap();
    assert_eq!(open(&KEY, &invite_card, &SAM, &HAMED, &INVITE, 0), Some(Code::BadContactCard));
    assert!(contact::open(&KEY, &invite_card, &SAM, &NO_READER, &INVITE, 0).is_ok());
}

#[test]
fn a_card_that_names_another_rev_or_reader_than_its_box_is_refused() {
    let plaintext = card(2).encode().unwrap();
    // Sealed for rev 1, saying rev 2: the box opens, the card doesn't match.
    assert_eq!(contact::open(&KEY, &box_of(&plaintext, &SAM, &HAMED, 1), &SAM, &HAMED, &INVITE, 1).err(), Some(Code::BadContactCard));
    let other_reader = ContactCard { to: [0x7b; 32], ..card(1) }.encode().unwrap();
    assert_eq!(contact::open(&KEY, &box_of(&other_reader, &SAM, &HAMED, 1), &SAM, &HAMED, &INVITE, 1).err(), Some(Code::BadContactCard));
}

#[test]
fn a_box_not_of_its_shape_is_malformed() {
    let good = sealed(&card(1));
    let open = |sealed: &[u8]| contact::open(&KEY, sealed, &SAM, &HAMED, &INVITE, 1).err();
    let with = |change: &dyn Fn(Map) -> Map| {
        let map = cbor::decode(&good, BOX_LIMIT).unwrap().as_map().unwrap().clone();
        cbor::encode(&Value::Map(change(map))).unwrap()
    };
    assert_eq!(open(&with(&|map| map.with("w", Value::Int(0)).unwrap())), Some(Code::MalformedCard), "a fourth member");
    assert_eq!(open(&with(&|map| map.without(&["v"]).with("v", Value::Int(2)).unwrap())), Some(Code::MalformedCard), "v 2");
    assert_eq!(open(&with(&|map| map.without(&["n"]).with("n", Value::bytes(&N[..31])).unwrap())), Some(Code::MalformedCard), "n of 31");
    assert_eq!(open(&with(&|map| map.without(&["sealed"]))), Some(Code::MalformedCard), "no sealed");
    let mut long = good.clone();
    long.resize(BOX_LIMIT + 1, 0);
    assert_eq!(open(&long), Some(Code::MalformedCard), "1025 bytes");
    // A map whose head says one byte longer than it needs: not canonical.
    let mut loose = vec![0xb9, 0x00, 0x03];
    loose.extend_from_slice(&good[1..]);
    assert_eq!(open(&loose), Some(Code::MalformedCard), "not canonical");
    // Sizes of what the reader gives are told first.
    assert_eq!(contact::open(&KEY[..31], &good, &SAM, &HAMED, &INVITE, 1).err(), Some(Code::MalformedCard));
    assert_eq!(contact::open(&KEY, &good, &SAM, &HAMED, &INVITE[..15], 1).err(), Some(Code::MalformedCard));
    assert_eq!(contact::open(&KEY, &good, &SAM, &HAMED, &INVITE, 1 << 32).err(), Some(Code::MalformedCard));
    // A sealed shorter than its tag doesn't open.
    assert_eq!(open(&with(&|map| map.without(&["sealed"]).with("sealed", Value::bytes(&[0; 15])).unwrap())), Some(Code::BadContactCard));
}

#[test]
fn what_a_box_opens_to_must_be_a_card_of_rule_55() {
    let good = card(1).encode().unwrap();
    let map = cbor::decode(&good, BOX_LIMIT).unwrap().as_map().unwrap().clone();
    let malformed = |plaintext: &[u8]| contact::open(&KEY, &box_of(plaintext, &SAM, &HAMED, 1), &SAM, &HAMED, &INVITE, 1).err();
    let encoded = |map: Map| cbor::encode(&Value::Map(map)).unwrap();
    assert_eq!(malformed(&encoded(map.clone().with("photo", Value::bytes(&[1])).unwrap())), Some(Code::MalformedCard), "a member more");
    assert_eq!(malformed(&encoded(map.without(&["creature"]))), Some(Code::MalformedCard), "a member missing");
    assert_eq!(malformed(&encoded(map.without(&["v"]).with("v", Value::Int(2)).unwrap())), Some(Code::MalformedCard), "v 2");
    let mut loose = vec![0xb8, 0x07];
    loose.extend_from_slice(&good[1..]);
    assert_eq!(malformed(&loose), Some(Code::MalformedCard), "not canonical");
    assert_eq!(malformed(&[0xa0]), Some(Code::MalformedCard), "an empty map");
}

#[test]
fn names_are_refused_as_rule_55_says() {
    let named = |name: &str| contact::seal_with(&KEY, &INVITE, &N, &ContactCard { name: String::from(name), ..card(1) }).err();
    for refused in [
        "",
        " Sam",
        "Sam ",
        "Sam\u{a0}",
        "\u{3000}Sam",
        "Zoe\u{308}",
        "Sam\u{202e}",
        "Sam\u{200e}",
        "Sam\u{2066}",
        "Sam\u{61c}",
        "Sam\u{200b}",
        "Sam\u{200d}",
        "Sam\u{2060}",
        "Sam\u{feff}",
        "Sam\u{2028}",
        "Sam\u{2029}",
        "Sam\u{7}",
        "Sam\n",
        "Sam\u{85}",
    ] {
        assert_eq!(named(refused), Some(Code::MalformedCard), "{refused:?}");
    }
    assert_eq!(named(&"a".repeat(65)), Some(Code::MalformedCard));
    for taken in ["Sam Lee", "Zoë", "김하늘", "Ольга", "\u{1f98a}", "O'Brien-Smith"] {
        assert_eq!(named(taken), None, "{taken}");
    }
    // 64 code points of four bytes each.
    assert_eq!(named(&"\u{1f994}".repeat(64)), None);
}

#[test]
fn creatures_births_revs_and_readers_are_refused_as_rule_55_says() {
    let sealing = |card: ContactCard| contact::seal_with(&KEY, &INVITE, &N, &card).err();
    for creature in ["Hedgehog", "", "red fox", &"a".repeat(33)] {
        assert_eq!(sealing(ContactCard { creature: String::from(creature), ..card(1) }), Some(Code::MalformedCard), "{creature}");
    }
    // Any name is taken as a creature; a reader draws one it doesn't know as the hedgehog.
    assert_eq!(sealing(ContactCard { creature: String::from("dragon"), ..card(1) }), None);
    for birthday in ["02-30", "2026-02-29", "0000-01-01", "13-01", "1-1", "00-10", "04-31", "2026-1-01", "+026-01-01", "1990-02-28 "] {
        assert_eq!(sealing(ContactCard { birthday: Some(String::from(birthday)), ..card(1) }), Some(Code::MalformedCard), "{birthday}");
    }
    for birthday in ["02-29", "2024-02-29", "2000-02-29", "0001-01-01", "9999-12-31", "12-31"] {
        assert_eq!(sealing(ContactCard { birthday: Some(String::from(birthday)), ..card(1) }), None, "{birthday}");
    }
    assert_eq!(sealing(ContactCard { birthday: Some(String::from("1900-02-29")), ..card(1) }), Some(Code::MalformedCard));
    assert_eq!(sealing(ContactCard { rev: 1 << 32, ..card(1) }), Some(Code::MalformedCard));
    assert_eq!(sealing(ContactCard { rev: (1 << 32) - 1, ..card(1) }), None);
    // An invite card has no reader, and a contact card has one.
    assert_eq!(sealing(ContactCard { to: HAMED, ..card(0) }), Some(Code::MalformedCard));
    assert_eq!(sealing(ContactCard { to: NO_READER, ..card(1) }), Some(Code::MalformedCard));
    assert_eq!(contact::seal_with(&KEY, &INVITE, &N[..31], &card(1)).err(), Some(Code::MalformedCard));
    assert_eq!(contact::seal_with(&KEY[..31], &INVITE, &N, &card(1)).err(), Some(Code::MalformedCard));
    assert_eq!(contact::seal_with(&KEY, &INVITE[..15], &N, &card(1)).err(), Some(Code::MalformedCard));
}

struct Counting(u8);

impl Random for Counting {
    fn fill(&mut self, out: &mut [u8]) -> Result<(), Code> {
        self.0 = self.0.wrapping_add(1);
        out.fill(self.0);
        Ok(())
    }
}

#[test]
fn each_box_draws_its_own_n_so_no_key_seals_twice() {
    let mut random = Counting(0);
    let first = contact::seal(&KEY, &INVITE, &card(1), &mut random).unwrap();
    let second = contact::seal(&KEY, &INVITE, &card(1), &mut random).unwrap();
    assert_ne!(first, second);
    for sealed in [&first, &second] {
        assert_eq!(contact::open(&KEY, sealed, &SAM, &HAMED, &INVITE, 1).unwrap(), card(1));
    }
    assert!(!format!("{:?}", card(1)).contains("Sam"), "a card's Debug shows no name");
}

#[test]
fn a_safety_code_is_six_groups_of_five_digits_of_its_hash() {
    let (code, text) = contact::safety_code(&SAM, &[0x11; 32]).unwrap();
    assert_eq!(Tag::SafetyCode.as_str(), "sylo/v1/safety-code");
    let groups: Vec<&str> = text.split(' ').collect();
    assert_eq!(groups.len(), 6);
    for (index, group) in groups.iter().enumerate() {
        let mut wide = [0u8; 8];
        wide[3..].copy_from_slice(&code[5 * index..5 * index + 5]);
        assert_eq!(*group, format!("{:05}", u64::from_be_bytes(wide) % 100_000));
    }
    assert_ne!(contact::safety_code(&SAM, &[0x12; 32]).unwrap().0, code, "another identity, another code");
    assert_eq!(contact::safety_code(&SAM[..31], &[0x11; 32]).err(), Some(Code::MalformedInput));
    assert_eq!(contact::safety_code(&SAM, &[0x11; 33]).err(), Some(Code::MalformedInput));
}
