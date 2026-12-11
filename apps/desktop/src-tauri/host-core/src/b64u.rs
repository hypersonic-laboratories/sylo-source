//! Base64url (docs/specs/base64url/v1.md): bytes as text, with one written form for each value. Decoding accepts exactly what encoding
//! writes and refuses everything else, so a host id, a secret or a token's claims read the same here as on every other part of Sylo.

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// Why a text isn't base64url, in the order a decoder checks (the spec's error table).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    InvalidCharacter,
    InvalidLength,
    NonCanonical,
}

impl Refused {
    pub const fn name(self) -> &'static str {
        match self {
            Self::InvalidCharacter => "invalid_character",
            Self::InvalidLength => "invalid_length",
            Self::NonCanonical => "non_canonical",
        }
    }
}

/// The text of `bytes`, without padding (rules 1 and 2).
pub fn encode(bytes: &[u8]) -> String {
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for group in bytes.chunks(3) {
        let bits = group.iter().enumerate().fold(0u32, |bits, (at, byte)| bits | (u32::from(*byte) << (16 - 8 * at)));
        for at in 0..=group.len() {
            text.push(char::from(ALPHABET[((bits >> (18 - 6 * at)) & 63) as usize]));
        }
    }
    text
}

/// The bytes `text` encodes, or why it isn't the one text encoding writes for them (rules 3 to 6): every character first, then the length,
/// then the last character's spare bits.
pub fn decode(text: &str) -> Result<Vec<u8>, Refused> {
    let values = text.bytes().map(value).collect::<Option<Vec<u32>>>().ok_or(Refused::InvalidCharacter)?;
    if values.len() % 4 == 1 {
        return Err(Refused::InvalidLength);
    }
    let mut bytes = Vec::with_capacity(values.len() * 3 / 4);
    for group in values.chunks(4) {
        let bits = group.iter().enumerate().fold(0u32, |bits, (at, value)| bits | (value << (18 - 6 * at)));
        let count = group.len() - 1;
        // The bits below the last whole byte fill out the last character, and must be zero (rule 6).
        if bits & (0x00ff_ffff >> (8 * count)) != 0 {
            return Err(Refused::NonCanonical);
        }
        bytes.extend_from_slice(&bits.to_be_bytes()[1..=count]);
    }
    Ok(bytes)
}

fn value(byte: u8) -> Option<u32> {
    let value = match byte {
        b'A'..=b'Z' => byte - b'A',
        b'a'..=b'z' => byte - b'a' + 26,
        b'0'..=b'9' => byte - b'0' + 52,
        b'-' => 62,
        b'_' => 63,
        _ => return None,
    };
    Some(u32::from(value))
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::{Refused, decode, encode};

    const VECTORS: &str = include_str!("../../../../../docs/specs/base64url/v1.vectors.json");

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    fn bytes_of(hex: &str) -> Vec<u8> {
        (0..hex.len()).step_by(2).map(|at| u8::from_str_radix(&hex[at..at + 2], 16).expect("hex")).collect()
    }

    #[test]
    fn base64url_vectors() {
        let file: Value = serde_json::from_str(VECTORS).expect("the base64url vectors parse");
        assert_eq!((file["spec"].as_str(), file["version"].as_str()), (Some("base64url"), Some("1.0")));
        let cases = file["cases"].as_array().expect("cases");
        let mut ran = 0;
        for case in cases {
            let id = case["id"].as_str().expect("an id");
            let inputs = &case["inputs"];
            match case["operation"].as_str() {
                Some("encode") => {
                    let bytes = bytes_of(inputs["bytes"]["hex"].as_str().expect("bytes"));
                    assert_eq!(encode(&bytes), case["expected"]["text"].as_str().expect("text"), "{id}");
                }
                Some("decode") => {
                    let decoded = decode(inputs["text"].as_str().expect("text"));
                    match case.get("expected") {
                        Some(expected) => {
                            assert_eq!(decoded.map(|bytes| hex(&bytes)).as_deref(), Ok(expected["bytes"]["hex"].as_str().expect("bytes")), "{id}")
                        }
                        None => assert_eq!(decoded.map_err(Refused::name), Err(case["error"].as_str().expect("an error")), "{id}"),
                    }
                }
                other => panic!("{id}: no runner here for {other:?}"),
            }
            ran += 1;
        }
        assert_eq!(ran, cases.len());
        assert!(ran > 10, "the vectors hold the cases");
    }

    #[test]
    fn every_length_round_trips_and_the_spare_bits_are_checked() {
        for length in 0..=48_usize {
            let bytes: Vec<u8> = (0..length).map(|at| (at * 37 + 11) as u8).collect();
            let text = encode(&bytes);
            assert_eq!(text.len(), (4 * length).div_ceil(3));
            assert_eq!(decode(&text), Ok(bytes), "{length} bytes");
        }
        assert_eq!(decode("AB"), Err(Refused::NonCanonical));
        assert_eq!(decode("AAB"), Err(Refused::NonCanonical));
        assert_eq!(decode("AAAB"), Ok(vec![0, 0, 1]));
        assert_eq!(decode("A"), Err(Refused::InvalidLength));
        assert_eq!(decode("AAAA AAAA"), Err(Refused::InvalidCharacter));
    }
}
