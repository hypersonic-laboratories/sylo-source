//! `application/x-www-form-urlencoded` bodies as the WHATWG URL standard reads and writes them, for a processor's payment request (crypto
//! objects spec, rule 157): each pair found where its value stands in the body, so the card replaces a value and every other byte stays.

use alloc::string::String;
use alloc::vec::Vec;

use zeroize::Zeroize;

/// One pair of a body: its name, read, and where its value's bytes are.
#[derive(Clone, PartialEq, Eq)]
pub struct Pair {
    /// The name, as the parser reads it.
    pub name: String,
    /// Where the value's bytes start and end in the body.
    pub value: core::ops::Range<usize>,
}

impl core::fmt::Debug for Pair {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Pair").field("value", &self.value).finish_non_exhaustive()
    }
}

impl Drop for Pair {
    fn drop(&mut self) {
        self.name.zeroize();
    }
}

/// The body's pairs, as the parser splits it: on `&`, each non-empty piece a name up to its first `=` and the value after it.
pub fn pairs(body: &[u8]) -> Vec<Pair> {
    let mut out = Vec::new();
    let mut start = 0usize;
    for piece in body.split(|byte| *byte == b'&') {
        let end = start.saturating_add(piece.len());
        if !piece.is_empty() {
            let (name, value_start) = match piece.iter().position(|byte| *byte == b'=') {
                Some(eq) => (piece.get(..eq).unwrap_or_default(), start.saturating_add(eq).saturating_add(1)),
                None => (piece, end),
            };
            out.push(Pair { name: text(name), value: value_start..end });
        }
        start = end.saturating_add(1);
    }
    out
}

/// A name's or value's bytes as the parser reads them: `+` as a space, `%` and two hex digits as that byte, then UTF-8 with each ill-formed
/// sequence replaced by U+FFFD.
pub fn text(raw: &[u8]) -> String {
    let mut bytes = Vec::with_capacity(raw.len());
    let mut at = 0usize;
    while let Some(&byte) = raw.get(at) {
        let escaped = (byte == b'%')
            .then(|| raw.get(at.saturating_add(1)..at.saturating_add(3)))
            .flatten()
            .and_then(|hex| core::str::from_utf8(hex).ok())
            .filter(|hex| hex.bytes().all(|digit| digit.is_ascii_hexdigit()))
            .and_then(|hex| u8::from_str_radix(hex, 16).ok());
        if let Some(decoded) = escaped {
            bytes.push(decoded);
            at = at.saturating_add(3);
        } else {
            bytes.push(if byte == b'+' { b' ' } else { byte });
            at = at.saturating_add(1);
        }
    }
    let read = String::from_utf8_lossy(&bytes).into_owned();
    bytes.zeroize();
    read
}

/// A name or value as the serializer writes it: `*`, `-`, `.`, `_`, ASCII letters and digits as they are, a space as `+`, every other byte
/// of its UTF-8 as `%` and two uppercase hex digits.
pub fn write(text: &str) -> Vec<u8> {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = Vec::with_capacity(text.len());
    for byte in text.bytes() {
        match byte {
            b'*' | b'-' | b'.' | b'_' | b'0'..=b'9' | b'A'..=b'Z' | b'a'..=b'z' => out.push(byte),
            b' ' => out.push(b'+'),
            _ => {
                out.push(b'%');
                out.push(HEX.get(usize::from(byte >> 4)).copied().unwrap_or(b'0'));
                out.push(HEX.get(usize::from(byte & 0x0f)).copied().unwrap_or(b'0'));
            }
        }
    }
    out
}
