//! Runs the base64url spec's vectors against a small implementation written from the spec text, and against the crypto core's own encoder
//! and decoder, which refuse with no code of their own (their one caller answers every refusal with one code of its own), so a case's error
//! is checked there only as a refusal.

use std::error::Error;
use std::fmt::Debug;

use sylo_crypto_core::b64u;
use sylo_vectors::{Case, Outcome, coverage, load, run};

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

#[test]
fn base64url_v1_vectors_pass() -> Result<(), Box<dyn Error>> {
    let file = load("base64url", 1)?;
    run(&file, check)?;
    Ok(())
}

#[test]
fn the_cores_base64url_holds_to_the_vectors() -> Result<(), Box<dyn Error>> {
    let file = load("base64url", 1)?;
    run(&file, check_core)?;
    Ok(())
}

#[test]
fn this_runner_claims_exactly_what_it_runs() {
    let claims = coverage::read(&coverage::rust_side()).expect("the Rust side's claims file reads");
    let runs = ["encode", "decode"].into_iter().map(String::from).collect::<std::collections::BTreeSet<_>>();
    assert_eq!(coverage::claimed(&claims, "base64url (Rust)", "base64url"), runs);
    assert_eq!(coverage::claimed(&claims, "core's base64url (Rust)", "base64url"), runs);
}

fn check_core(case: &Case) -> Result<(), Box<dyn Error>> {
    match (case.operation.as_str(), &case.outcome) {
        ("encode", Outcome::Expected(expected)) => same(b64u::encode(case.inputs.bytes("bytes")?).as_str(), expected.text("text")?),
        ("decode", Outcome::Expected(expected)) => {
            let bytes = b64u::decode(case.inputs.text("text")?).ok_or("refused")?;
            same(bytes.as_slice(), expected.bytes("bytes")?)
        }
        ("decode", Outcome::Error(code)) => match b64u::decode(case.inputs.text("text")?) {
            None => Ok(()),
            Some(bytes) => Err(format!("decoded to {bytes:02x?}, expected a refusal ({code})").into()),
        },
        (operation, _) => Err(format!("no check for `{operation}` with this outcome").into()),
    }
}

fn check(case: &Case) -> Result<(), Box<dyn Error>> {
    match (case.operation.as_str(), &case.outcome) {
        ("encode", Outcome::Expected(expected)) => same(encode(case.inputs.bytes("bytes")?).as_str(), expected.text("text")?),
        ("decode", Outcome::Expected(expected)) => {
            let bytes = decode(case.inputs.text("text")?).map_err(|code| format!("refused with {code}"))?;
            same(bytes.as_slice(), expected.bytes("bytes")?)
        }
        ("decode", Outcome::Error(code)) => match decode(case.inputs.text("text")?) {
            Err(refusal) if refusal == code => Ok(()),
            Err(refusal) => Err(format!("refused with {refusal}, expected {code}").into()),
            Ok(bytes) => Err(format!("decoded to {bytes:02x?}, expected {code}").into()),
        },
        (operation, _) => Err(format!("no check for `{operation}` with this outcome").into()),
    }
}

fn same<T: PartialEq + Debug + ?Sized>(got: &T, expected: &T) -> Result<(), Box<dyn Error>> {
    if got == expected { Ok(()) } else { Err(format!("got {got:?}, expected {expected:?}").into()) }
}

fn encode(bytes: &[u8]) -> String {
    let (groups, rest) = bytes.as_chunks::<3>();
    let mut values = Vec::new();
    for &[a, b, c] in groups {
        values.extend([a >> 2, (a & 0x03) << 4 | b >> 4, (b & 0x0f) << 2 | c >> 6, c & 0x3f]);
    }
    match *rest {
        [a] => values.extend([a >> 2, (a & 0x03) << 4]),
        [a, b] => values.extend([a >> 2, (a & 0x03) << 4 | b >> 4, (b & 0x0f) << 2]),
        _ => {}
    }
    values.into_iter().map(|value| ALPHABET.get(usize::from(value)).map_or('?', |&c| char::from(c))).collect()
}

fn decode(text: &str) -> Result<Vec<u8>, &'static str> {
    let values: Vec<u8> = text.chars().map(value_of).collect::<Option<_>>().ok_or("invalid_character")?;
    let (groups, rest) = values.as_chunks::<4>();
    let mut bytes = Vec::new();
    for &[a, b, c, d] in groups {
        bytes.extend([a << 2 | b >> 4, b << 4 | c >> 2, c << 6 | d]);
    }
    match *rest {
        [] => {}
        [_] => return Err("invalid_length"),
        [a, b] if b.trailing_zeros() >= 4 => bytes.push(a << 2 | b >> 4),
        [a, b, c] if c.trailing_zeros() >= 2 => bytes.extend([a << 2 | b >> 4, b << 4 | c >> 2]),
        _ => return Err("non_canonical"),
    }
    Ok(bytes)
}

fn value_of(character: char) -> Option<u8> {
    ALPHABET.iter().position(|&a| char::from(a) == character).and_then(|position| u8::try_from(position).ok())
}
