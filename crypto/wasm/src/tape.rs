//! The tape: how arguments and results cross between JavaScript and the instance. Not a protocol format: it carries a call's values, never
//! an object anyone signs or stores, and both ends are this package's.
//!
//! ```text
//! value := 0x00                      null
//!        | 0x01 | 0x02               false | true
//!        | 0x03 i64                  an integer, 8 bytes little-endian
//!        | 0x04 len bytes            bytes, len a u32 little-endian
//!        | 0x05 len utf8             text
//!        | 0x06 count value*         an array
//!        | 0x07 count (len utf8 value)*  a map of text keys, in no particular order, none repeated
//! ```

use std::collections::BTreeMap;

use zeroize::Zeroize;

/// Nesting deeper than this is refused, so a hostile tape can't exhaust the instance's stack.
const MAX_DEPTH: usize = 32;

/// A value on the tape. Its bytes and text are wiped when it is dropped: tapes carry secrets (a service key's seed, a plaintext).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Tape {
    /// `null`, or an absent optional.
    Null,
    /// A boolean.
    Bool(bool),
    /// An integer; JavaScript's side keeps to plus or minus 2^53 - 1.
    Int(i64),
    /// Bytes.
    Bytes(Vec<u8>),
    /// Text.
    Text(String),
    /// An array.
    Array(Vec<Tape>),
    /// A map of named values.
    Map(BTreeMap<String, Tape>),
}

impl Drop for Tape {
    fn drop(&mut self) {
        match self {
            Self::Bytes(bytes) => bytes.zeroize(),
            Self::Text(text) => text.zeroize(),
            Self::Null | Self::Bool(_) | Self::Int(_) | Self::Array(_) | Self::Map(_) => {}
        }
    }
}

impl Tape {
    /// Text.
    pub fn text(text: &str) -> Self {
        Self::Text(String::from(text))
    }

    /// Bytes.
    pub fn bytes(bytes: &[u8]) -> Self {
        Self::Bytes(bytes.to_vec())
    }
}

/// Reads one value filling `input`.
///
/// # Errors
/// A message naming what is wrong: the tape is this package's own, so anything else is a bug on the JavaScript side.
pub fn read(input: &[u8]) -> Result<Tape, String> {
    let mut reader = Reader { input, pos: 0 };
    let value = reader.value(0)?;
    if reader.pos == input.len() { Ok(value) } else { Err(String::from("bytes after the value")) }
}

struct Reader<'a> {
    input: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, count: usize) -> Result<&'a [u8], String> {
        let end = self.pos.checked_add(count).ok_or("overflow")?;
        let bytes = self.input.get(self.pos..end).ok_or("the tape ends early")?;
        self.pos = end;
        Ok(bytes)
    }

    fn u32(&mut self) -> Result<usize, String> {
        let bytes: [u8; 4] = self.take(4)?.try_into().map_err(|_| "a short length")?;
        usize::try_from(u32::from_le_bytes(bytes)).map_err(|_| String::from("a length past usize"))
    }

    fn text(&mut self) -> Result<String, String> {
        let len = self.u32()?;
        let raw = self.take(len)?;
        std::str::from_utf8(raw).map(String::from).map_err(|_| String::from("text that isn't UTF-8"))
    }

    fn value(&mut self, depth: usize) -> Result<Tape, String> {
        if depth > MAX_DEPTH {
            return Err(String::from("nested too deep"));
        }
        let inner = depth.checked_add(1).ok_or("overflow")?;
        let tag = *self.take(1)?.first().ok_or("the tape ends early")?;
        Ok(match tag {
            0 => Tape::Null,
            1 => Tape::Bool(false),
            2 => Tape::Bool(true),
            3 => Tape::Int(i64::from_le_bytes(self.take(8)?.try_into().map_err(|_| "a short integer")?)),
            4 => {
                let len = self.u32()?;
                Tape::Bytes(self.take(len)?.to_vec())
            }
            5 => Tape::Text(self.text()?),
            6 => {
                let count = self.u32()?;
                let mut items = Vec::new();
                for _ in 0..count {
                    items.push(self.value(inner)?);
                }
                Tape::Array(items)
            }
            7 => {
                let count = self.u32()?;
                let mut members = BTreeMap::new();
                for _ in 0..count {
                    let key = self.text()?;
                    let value = self.value(inner)?;
                    if members.insert(key, value).is_some() {
                        return Err(String::from("a repeated key"));
                    }
                }
                Tape::Map(members)
            }
            _ => return Err(String::from("an unknown tag")),
        })
    }
}

/// Writes `value`.
///
/// # Errors
/// A message for a length past 2^32 - 1, which no value of this API reaches.
pub fn write(value: &Tape, out: &mut Vec<u8>) -> Result<(), String> {
    let len = |len: usize| u32::try_from(len).map(u32::to_le_bytes).map_err(|_| String::from("a length past 2^32 - 1"));
    match value {
        Tape::Null => out.push(0),
        Tape::Bool(false) => out.push(1),
        Tape::Bool(true) => out.push(2),
        Tape::Int(int) => {
            out.push(3);
            out.extend_from_slice(&int.to_le_bytes());
        }
        Tape::Bytes(bytes) => {
            out.push(4);
            out.extend_from_slice(&len(bytes.len())?);
            out.extend_from_slice(bytes);
        }
        Tape::Text(text) => {
            out.push(5);
            out.extend_from_slice(&len(text.len())?);
            out.extend_from_slice(text.as_bytes());
        }
        Tape::Array(items) => {
            out.push(6);
            out.extend_from_slice(&len(items.len())?);
            for item in items {
                write(item, out)?;
            }
        }
        Tape::Map(members) => {
            out.push(7);
            out.extend_from_slice(&len(members.len())?);
            for (key, item) in members {
                out.extend_from_slice(&len(key.len())?);
                out.extend_from_slice(key.as_bytes());
                write(item, out)?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::{Tape, read, write};

    #[test]
    fn round_trips() {
        let value = Tape::Map(BTreeMap::from([
            (String::from("a"), Tape::Array(vec![Tape::Null, Tape::Bool(true), Tape::Int(-7)])),
            (String::from("b"), Tape::bytes(&[1, 2, 3])),
            (String::from("c"), Tape::text("é")),
        ]));
        let mut out = Vec::new();
        write(&value, &mut out).unwrap();
        assert_eq!(read(&out), Ok(value));
    }

    #[test]
    fn refuses_trailing_bytes_and_repeated_keys() {
        assert!(read(&[0, 0]).is_err());
        assert!(read(&[7, 2, 0, 0, 0, 1, 0, 0, 0, b'a', 0, 1, 0, 0, 0, b'a', 0]).is_err());
    }
}
