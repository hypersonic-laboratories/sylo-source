//! A web device's secrets at rest (crypto objects spec, rule 252). The known answers were computed apart from this crate, with Python's
//! `hashlib`, `hmac` and `cryptography` over the spec's own definitions of T, HKDF and the seal.

use alloc::string::String;
use alloc::vec;
use core::fmt::Write as _;

use crate::error::Code;
use crate::test_support::Counter;
use crate::web_rest::{MOST_PLAINTEXT, NONCE_LEN, Purpose, RestKey, TAG_LEN, prf_salt};

fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::new(), |mut out, byte| {
        write!(out, "{byte:02x}").unwrap();
        out
    })
}

const PRF: [u8; 32] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31];
const ID: [u8; 16] = [0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x4b, 0x4c, 0x4d, 0x4e, 0x4f];
const NONCE: [u8; NONCE_LEN] = [0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xab];

#[test]
fn the_prf_salts_are_the_hashes_of_their_tagged_purposes() {
    assert_eq!(hex(&prf_salt(Purpose::Unlock).unwrap()), "d4650e34b8cc74b32d85a3975abc72b058b72aaceb080c18f2e730d1c51adee3");
    assert_eq!(hex(&prf_salt(Purpose::Vault).unwrap()), "6e9b737869561c8a2e5cc1b4b969f211d4a8f5939558386ff7d314bc552e51d4");
}

#[test]
fn a_seal_matches_the_known_answer_and_opens() {
    let key = RestKey::derive(&PRF, &ID, Purpose::Unlock).unwrap();
    let sealed = key.seal_with_nonce(b"the recipient secret", NONCE).unwrap();
    assert_eq!(hex(&sealed), "a0a1a2a3a4a5a6a7a8a9aaab3002275340f30b6b4c37d216c29efd47c8cb6e36db66b40aa3e60ac4b47cbe7a5d35b7ec");
    assert_eq!(key.open(&sealed).unwrap().as_slice(), b"the recipient secret");
}

#[test]
fn a_seal_takes_a_fresh_nonce_and_round_trips_empty_and_largest() {
    let key = RestKey::derive(&PRF, &ID, Purpose::Unlock).unwrap();
    let mut random = Counter(10);
    let one = key.seal(b"x", &mut random).unwrap();
    let two = key.seal(b"x", &mut random).unwrap();
    assert_ne!(one[..NONCE_LEN], two[..NONCE_LEN]);
    for plaintext in [vec![], vec![9u8; MOST_PLAINTEXT]] {
        let sealed = key.seal(&plaintext, &mut random).unwrap();
        assert_eq!(sealed.len(), NONCE_LEN + plaintext.len() + TAG_LEN);
        assert_eq!(key.open(&sealed).unwrap().as_slice(), plaintext.as_slice());
    }
    assert_eq!(key.seal(&vec![0u8; MOST_PLAINTEXT + 1], &mut random).unwrap_err(), Code::TooLarge);
}

#[test]
fn another_prf_output_device_or_purpose_does_not_open_it() {
    let key = RestKey::derive(&PRF, &ID, Purpose::Unlock).unwrap();
    let sealed = key.seal(b"secret", &mut Counter(20)).unwrap();
    let mut other_prf = PRF;
    other_prf[31] ^= 1;
    let mut other_id = ID;
    other_id[0] ^= 1;
    for other in [
        RestKey::derive(&other_prf, &ID, Purpose::Unlock).unwrap(),
        RestKey::derive(&PRF, &other_id, Purpose::Unlock).unwrap(),
        RestKey::derive(&PRF, &ID, Purpose::Vault).unwrap(),
    ] {
        assert_eq!(other.open(&sealed).unwrap_err(), Code::OpenFailed);
    }
}

#[test]
fn a_changed_or_cut_seal_is_refused() {
    let key = RestKey::derive(&PRF, &ID, Purpose::Unlock).unwrap();
    let sealed = key.seal(b"secret", &mut Counter(30)).unwrap();
    for at in [0, NONCE_LEN, sealed.len() - 1] {
        let mut changed = sealed.clone();
        changed[at] ^= 0x80;
        assert_eq!(key.open(&changed).unwrap_err(), Code::OpenFailed, "byte {at}");
    }
    assert_eq!(key.open(&sealed[..NONCE_LEN + TAG_LEN - 1]).unwrap_err(), Code::Malformed);
    assert_eq!(key.open(&vec![0u8; NONCE_LEN + TAG_LEN + MOST_PLAINTEXT + 1]).unwrap_err(), Code::Malformed);
}

#[test]
fn a_prf_output_or_id_of_the_wrong_length_is_refused() {
    assert_eq!(RestKey::derive(&PRF[..31], &ID, Purpose::Unlock).unwrap_err(), Code::InvalidKey);
    assert_eq!(RestKey::derive(&PRF, &ID[..15], Purpose::Unlock).unwrap_err(), Code::Malformed);
    assert_eq!(Purpose::parse("unlock").unwrap(), Purpose::Unlock);
    assert_eq!(Purpose::parse("vault").unwrap(), Purpose::Vault);
    assert_eq!(Purpose::parse("Unlock").unwrap_err(), Code::Malformed);
}
