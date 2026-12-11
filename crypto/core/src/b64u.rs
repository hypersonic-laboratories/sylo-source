//! Base64url as the base64url spec writes it: the URL-safe alphabet, no padding, and one text per byte string, so a decoder refuses a length
//! that leaves one character over and fill bits that aren't zero.

use alloc::string::String;
use alloc::vec::Vec;

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

fn symbol(value: u8) -> char {
    ALPHABET.get(usize::from(value & 0x3f)).map_or('A', |byte| char::from(*byte))
}

/// The text of `bytes`.
pub fn encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().saturating_mul(4).div_ceil(3));
    let (groups, rest) = bytes.as_chunks::<3>();
    for &[a, b, c] in groups {
        out.extend([symbol(a >> 2), symbol((a & 0x03) << 4 | b >> 4), symbol((b & 0x0f) << 2 | c >> 6), symbol(c)]);
    }
    match *rest {
        [a] => out.extend([symbol(a >> 2), symbol((a & 0x03) << 4)]),
        [a, b] => out.extend([symbol(a >> 2), symbol((a & 0x03) << 4 | b >> 4), symbol((b & 0x0f) << 2)]),
        _ => {}
    }
    out
}

fn value_of(byte: u8) -> Option<u8> {
    ALPHABET.iter().position(|symbol| *symbol == byte).and_then(|position| u8::try_from(position).ok())
}

/// The bytes `text` stands for, or `None` for text that isn't the one encoding of any bytes.
pub fn decode(text: &str) -> Option<Vec<u8>> {
    let values: Vec<u8> = text.bytes().map(value_of).collect::<Option<_>>()?;
    let (groups, rest) = values.as_chunks::<4>();
    let mut bytes = Vec::with_capacity(values.len().saturating_mul(3).div_ceil(4));
    for &[a, b, c, d] in groups {
        bytes.extend([a << 2 | b >> 4, b << 4 | c >> 2, c << 6 | d]);
    }
    match *rest {
        [] => {}
        [a, b] if b.trailing_zeros() >= 4 => bytes.push(a << 2 | b >> 4),
        [a, b, c] if c.trailing_zeros() >= 2 => bytes.extend([a << 2 | b >> 4, b << 4 | c >> 2]),
        _ => return None,
    }
    Some(bytes)
}

/// The bytes `text` stands for when it is the encoding of exactly `N` bytes.
pub fn decode_exact<const N: usize>(text: &str) -> Option<[u8; N]> {
    decode(text)?.try_into().ok()
}

#[cfg(test)]
mod tests {
    use super::{decode, encode};

    #[test]
    fn round_trips_every_tail() {
        for len in 0..7u8 {
            let bytes: alloc::vec::Vec<u8> = (0..len).map(|n| n.wrapping_mul(37)).collect();
            assert_eq!(decode(&encode(&bytes)), Some(bytes));
        }
    }

    #[test]
    fn refuses_padding_fill_bits_and_a_lone_character() {
        assert_eq!(decode("Zg=="), None);
        assert_eq!(decode("Zh"), None);
        assert_eq!(decode("Z"), None);
    }
}
