//! The canonical CBOR profile every object is written in (crypto objects spec, rules 1 to 9): its values, the one encoder and the decoder
//! that refuses everything else, in the order rule 7 gives.

use alloc::string::String;
use alloc::vec::Vec;
use core::cmp::Ordering;

use zeroize::Zeroize;

use crate::error::{Code, Result};

/// The largest magnitude an integer of the profile may have, 2^53 - 1 (rule 1).
pub const MAX_INT: i64 = 9_007_199_254_740_991;
/// The deepest a value may nest: the value itself is at depth 1 (rule 3).
pub const MAX_DEPTH: usize = 16;

const MAJOR_UNSIGNED: u8 = 0;
const MAJOR_NEGATIVE: u8 = 1;
const MAJOR_BYTES: u8 = 2;
const MAJOR_TEXT: u8 = 3;
const MAJOR_ARRAY: u8 = 4;
const MAJOR_MAP: u8 = 5;
const MAJOR_TAG: u8 = 6;
const MAJOR_SIMPLE: u8 = 7;
const FALSE: u8 = 0xf4;
const TRUE: u8 = 0xf5;

/// A value of the profile (rule 1). Its bytes and text are wiped when it is dropped, since a decoder also reads plaintext that holds secrets
/// (a scope-keys object), on its refusals as on its success.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Value {
    /// An integer from -(2^53 - 1) to 2^53 - 1.
    Int(i64),
    /// A byte string.
    Bytes(Vec<u8>),
    /// A text string; Rust's `String` is always well-formed UTF-8.
    Text(String),
    /// An array of values.
    Array(Vec<Value>),
    /// A map whose keys are text, in canonical order.
    Map(Map),
    /// `false` or `true`.
    Bool(bool),
}

impl Drop for Value {
    fn drop(&mut self) {
        match self {
            Self::Bytes(bytes) => bytes.zeroize(),
            Self::Text(text) => text.zeroize(),
            Self::Int(_) | Self::Array(_) | Self::Map(_) | Self::Bool(_) => {}
        }
    }
}

impl Zeroize for Value {
    fn zeroize(&mut self) {
        match self {
            Self::Int(int) => int.zeroize(),
            Self::Bytes(bytes) => bytes.zeroize(),
            Self::Text(text) => text.zeroize(),
            Self::Array(items) => items.iter_mut().for_each(Zeroize::zeroize),
            Self::Map(map) => map.zeroize(),
            Self::Bool(boolean) => *boolean = false,
        }
    }
}

impl Value {
    /// The integer, if this is one.
    pub fn as_int(&self) -> Option<i64> {
        if let Self::Int(value) = self { Some(*value) } else { None }
    }

    /// The bytes, if this is a byte string.
    pub fn as_bytes(&self) -> Option<&[u8]> {
        if let Self::Bytes(bytes) = self { Some(bytes) } else { None }
    }

    /// The text, if this is a text string.
    pub fn as_text(&self) -> Option<&str> {
        if let Self::Text(text) = self { Some(text) } else { None }
    }

    /// The items, if this is an array.
    pub fn as_array(&self) -> Option<&[Value]> {
        if let Self::Array(items) = self { Some(items) } else { None }
    }

    /// The map, if this is one.
    pub fn as_map(&self) -> Option<&Map> {
        if let Self::Map(map) = self { Some(map) } else { None }
    }

    /// The boolean, if this is one.
    pub fn as_bool(&self) -> Option<bool> {
        if let Self::Bool(value) = self { Some(*value) } else { None }
    }

    /// A text value.
    pub fn text(text: &str) -> Self {
        Self::Text(String::from(text))
    }

    /// A byte string value.
    pub fn bytes(bytes: &[u8]) -> Self {
        Self::Bytes(bytes.to_vec())
    }
}

/// A map of the profile: text keys in canonical order (rule 5), none repeated. Building one sorts its keys; decoding one refuses keys out of
/// order, so a map always has exactly one encoding.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Map(Vec<(String, Value)>);

impl Zeroize for Map {
    fn zeroize(&mut self) {
        for (key, value) in &mut self.0 {
            key.zeroize();
            value.zeroize();
        }
    }
}

impl Map {
    /// An empty map.
    pub const fn new() -> Self {
        Self(Vec::new())
    }

    /// Adds `key` with `value`, keeping canonical order.
    ///
    /// # Errors
    /// [`Code::Internal`] if the key is there already: a builder bug, since decoded maps never repeat a key.
    pub fn insert(&mut self, key: &str, value: Value) -> Result<()> {
        match self.0.binary_search_by(|(existing, _)| key_order(existing, key)) {
            Ok(_) => Err(Code::Internal),
            Err(index) => {
                self.0.insert(index, (String::from(key), value));
                Ok(())
            }
        }
    }

    /// The map with `key` set to `value`.
    ///
    /// # Errors
    /// As [`Map::insert`].
    pub fn with(mut self, key: &str, value: Value) -> Result<Self> {
        self.insert(key, value)?;
        Ok(self)
    }

    /// The value of `key`.
    pub fn get(&self, key: &str) -> Option<&Value> {
        self.0.binary_search_by(|(existing, _)| key_order(existing, key)).ok().and_then(|index| self.0.get(index)).map(|(_, value)| value)
    }

    /// Whether the map has `key`.
    pub fn contains(&self, key: &str) -> bool {
        self.get(key).is_some()
    }

    /// The map without the members `keys` names.
    #[must_use]
    pub fn without(&self, keys: &[&str]) -> Self {
        Self(self.0.iter().filter(|(key, _)| !keys.contains(&key.as_str())).cloned().collect())
    }

    /// The keys, in canonical order.
    pub fn keys(&self) -> impl Iterator<Item = &str> {
        self.0.iter().map(|(key, _)| key.as_str())
    }

    /// The members, in canonical order.
    pub fn iter(&self) -> impl Iterator<Item = (&str, &Value)> {
        self.0.iter().map(|(key, value)| (key.as_str(), value))
    }

    /// How many members it has.
    pub fn len(&self) -> usize {
        self.0.len()
    }

    /// Whether it has none.
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

/// Canonical key order: by the keys' encodings, which for text is by length and then by bytes, since the head carries the length (rule 5).
pub fn key_order(a: &str, b: &str) -> Ordering {
    a.len().cmp(&b.len()).then_with(|| a.as_bytes().cmp(b.as_bytes()))
}

/// The one encoding of `value` (rule 8).
///
/// # Errors
/// [`Code::Malformed`] for a value nested deeper than 16 or an integer outside the profile's range.
pub fn encode(value: &Value) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    write(value, 1, &mut out)?;
    Ok(out)
}

/// Appends the encoding of `value` at `depth` to `out`.
fn write(value: &Value, depth: usize, out: &mut Vec<u8>) -> Result<()> {
    if depth > MAX_DEPTH {
        return Err(Code::Malformed);
    }
    let inner = depth.checked_add(1).ok_or(Code::Internal)?;
    match value {
        Value::Int(int) => {
            if int.unsigned_abs() > MAX_INT.unsigned_abs() {
                return Err(Code::Malformed);
            }
            match u64::try_from(*int) {
                Ok(unsigned) => head(MAJOR_UNSIGNED, unsigned, out),
                // -1 - n for a negative n is |n| - 1, which can't underflow since |n| >= 1.
                Err(_) => head(MAJOR_NEGATIVE, int.unsigned_abs().checked_sub(1).ok_or(Code::Internal)?, out),
            }
        }
        Value::Bytes(bytes) => {
            head(MAJOR_BYTES, len_u64(bytes.len())?, out);
            out.extend_from_slice(bytes);
        }
        Value::Text(text) => {
            head(MAJOR_TEXT, len_u64(text.len())?, out);
            out.extend_from_slice(text.as_bytes());
        }
        Value::Array(items) => {
            head(MAJOR_ARRAY, len_u64(items.len())?, out);
            for item in items {
                write(item, inner, out)?;
            }
        }
        Value::Map(map) => {
            head(MAJOR_MAP, len_u64(map.len())?, out);
            for (key, item) in map.iter() {
                if inner > MAX_DEPTH {
                    return Err(Code::Malformed);
                }
                head(MAJOR_TEXT, len_u64(key.len())?, out);
                out.extend_from_slice(key.as_bytes());
                write(item, inner, out)?;
            }
        }
        Value::Bool(boolean) => out.push(if *boolean { TRUE } else { FALSE }),
    }
    Ok(())
}

fn len_u64(len: usize) -> Result<u64> {
    u64::try_from(len).map_err(|_| Code::Internal)
}

/// Writes the shortest head for `argument` (rule 4).
fn head(major: u8, argument: u64, out: &mut Vec<u8>) {
    let major = major << 5;
    if let Ok(small) = u8::try_from(argument) {
        if small < 24 {
            out.push(major | small);
        } else {
            out.extend_from_slice(&[major | 0x18, small]);
        }
    } else if let Ok(two) = u16::try_from(argument) {
        out.push(major | 0x19);
        out.extend_from_slice(&two.to_be_bytes());
    } else if let Ok(four) = u32::try_from(argument) {
        out.push(major | 0x1a);
        out.extend_from_slice(&four.to_be_bytes());
    } else {
        out.push(major | 0x1b);
        out.extend_from_slice(&argument.to_be_bytes());
    }
}

/// Decodes `data` as one value of the profile, refusing an input longer than `limit` before reading it (rule 7).
///
/// # Errors
/// [`Code::TooLarge`], [`Code::Malformed`] at the first problem in byte order, then [`Code::NonCanonical`].
pub fn decode(data: &[u8], limit: usize) -> Result<Value> {
    if data.len() > limit {
        return Err(Code::TooLarge);
    }
    let (value, used, canonical) = decode_prefix(data, data.len(), Window::Whole)?;
    if used != data.len() {
        return Err(Code::Malformed);
    }
    if !canonical {
        return Err(Code::NonCanonical);
    }
    Ok(value)
}

/// What lies past the bytes a prefix decode may read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Window {
    /// Nothing: a read past the end is `malformed`.
    Whole,
    /// More input, beyond a limit: a read past the end is `too_large` (an envelope's header, rule 33).
    Cut,
}

/// Reads one value from the start of `data[..end]`, in byte order, refusing with `malformed` (or `too_large` past a [`Window::Cut`]) at the
/// first problem. Gives the value, how many bytes it took, and whether every head was the shortest and every map's keys in order, which rule
/// 7 judges only once the whole value has been read.
///
/// # Errors
/// [`Code::Malformed`] or [`Code::TooLarge`] as above.
pub fn decode_prefix(data: &[u8], end: usize, window: Window) -> Result<(Value, usize, bool)> {
    let window_data = data.get(..end).ok_or(Code::Internal)?;
    let mut parser = Parser { data: window_data, window, pos: 0, canonical: true };
    let value = parser.item(1, Position::Value)?;
    Ok((value, parser.pos, parser.canonical))
}

/// Where the first value of `data` ends, from its heads alone: nothing it holds is judged or kept, a tag, a float or any depth included, and a
/// count or a length past the bytes left ends the walk at once.
///
/// # Errors
/// [`Code::TooLarge`] when `data` ends within the value, and [`Code::Malformed`] for an additional information of 28 to 31, whichever the walk
/// meets first.
pub(crate) fn first_value_end(data: &[u8]) -> Result<usize> {
    let mut parser = Parser { data, window: Window::Cut, pos: 0, canonical: true };
    // The values still to be read: the first, then each array's items and each map's keys and values as their heads announce them.
    let mut pending: u64 = 1;
    while pending > 0 {
        let first = *parser.take(1)?.first().ok_or(Code::Internal)?;
        let argument = parser.argument(first & 0x1f)?;
        let announced = match first >> 5 {
            MAJOR_BYTES | MAJOR_TEXT => {
                parser.take(argument)?;
                0
            }
            MAJOR_ARRAY => argument,
            MAJOR_MAP => argument.saturating_mul(2),
            MAJOR_TAG => 1,
            _ => 0,
        };
        pending = pending.saturating_sub(1).saturating_add(announced);
        // No value takes less than a byte.
        if pending > len_u64(data.len().saturating_sub(parser.pos))? {
            return Err(Code::TooLarge);
        }
    }
    Ok(parser.pos)
}

/// Reads one value from the start of `data` as an element of an array at the top, at the depth an element has there: what a reader that takes
/// the array in pieces reads element by element, refusing as [`decode_prefix`] does (crypto objects spec, rule 298).
///
/// # Errors
/// [`Code::Malformed`], or [`Code::TooLarge`] for a read past the end of a [`Window::Cut`].
pub(crate) fn decode_element(data: &[u8], window: Window) -> Result<(Value, usize, bool)> {
    let mut parser = Parser { data, window, pos: 0, canonical: true };
    let value = parser.item(2, Position::Value)?;
    Ok((value, parser.pos, parser.canonical))
}

/// The head at the start of `data`, of an array as its first byte says: its length, how many bytes the head takes and whether it is the
/// shortest; `None` while `data` ends within it.
///
/// # Errors
/// [`Code::Malformed`] for an additional information of 28 to 31; [`Code::Internal`] for a first byte of another major type.
pub(crate) fn array_head(data: &[u8]) -> Result<Option<(u64, usize, bool)>> {
    let Some((first, rest)) = data.split_first() else {
        return Ok(None);
    };
    if first >> 5 != MAJOR_ARRAY {
        return Err(Code::Internal);
    }
    let mut parser = Parser { data: rest, window: Window::Cut, pos: 0, canonical: true };
    match parser.argument(first & 0x1f) {
        Ok(argument) => Ok(Some((argument, parser.pos.checked_add(1).ok_or(Code::Internal)?, parser.canonical))),
        Err(Code::TooLarge) => Ok(None),
        Err(code) => Err(code),
    }
}

/// Whether a value whose first byte is `first` is an array.
pub(crate) const fn starts_array(first: u8) -> bool {
    first >> 5 == MAJOR_ARRAY
}

/// Appends the shortest head of an array of `len` items (rule 4): an array's encoding is its head and its items' encodings in order.
pub(crate) fn write_array_head(len: usize, out: &mut Vec<u8>) -> Result<()> {
    head(MAJOR_ARRAY, len_u64(len)?, out);
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Position {
    Value,
    Key,
}

struct Parser<'a> {
    data: &'a [u8],
    window: Window,
    pos: usize,
    canonical: bool,
}

impl<'a> Parser<'a> {
    /// The next `count` bytes; a string's length is checked against what is left before any of its bytes are read (rule 33).
    fn take(&mut self, count: u64) -> Result<&'a [u8]> {
        let past = match self.window {
            Window::Whole => Code::Malformed,
            Window::Cut => Code::TooLarge,
        };
        let count = usize::try_from(count).map_err(|_| past)?;
        let stop = self.pos.checked_add(count).ok_or(past)?;
        let bytes = self.data.get(self.pos..stop).ok_or(past)?;
        self.pos = stop;
        Ok(bytes)
    }

    fn item(&mut self, depth: usize, position: Position) -> Result<Value> {
        if depth > MAX_DEPTH {
            return Err(Code::Malformed);
        }
        let first = *self.take(1)?.first().ok_or(Code::Internal)?;
        let major = first >> 5;
        let info = first & 0x1f;
        if position == Position::Key && major != MAJOR_TEXT {
            return Err(Code::Malformed);
        }
        if major == MAJOR_TAG {
            return Err(Code::Malformed);
        }
        if major == MAJOR_SIMPLE {
            return match info {
                20 => Ok(Value::Bool(false)),
                21 => Ok(Value::Bool(true)),
                _ => Err(Code::Malformed),
            };
        }
        let argument = self.argument(info)?;
        let inner = depth.checked_add(1).ok_or(Code::Internal)?;
        match major {
            MAJOR_UNSIGNED => {
                let value = i64::try_from(argument).ok().filter(|value| *value <= MAX_INT).ok_or(Code::Malformed)?;
                Ok(Value::Int(value))
            }
            MAJOR_NEGATIVE => {
                // -1 - argument, within -(2^53 - 1): the argument is at most 2^53 - 2.
                let magnitude = i64::try_from(argument).ok().filter(|value| *value < MAX_INT).ok_or(Code::Malformed)?;
                Ok(Value::Int(magnitude.checked_add(1).and_then(i64::checked_neg).ok_or(Code::Internal)?))
            }
            MAJOR_BYTES => Ok(Value::Bytes(self.take(argument)?.to_vec())),
            MAJOR_TEXT => {
                let raw = self.take(argument)?;
                let text = core::str::from_utf8(raw).map_err(|_| Code::Malformed)?;
                Ok(Value::Text(String::from(text)))
            }
            MAJOR_ARRAY => {
                let mut items = Vec::new();
                let mut left = argument;
                while left > 0 {
                    items.push(self.item(inner, Position::Value)?);
                    left = left.checked_sub(1).ok_or(Code::Internal)?;
                }
                Ok(Value::Array(items))
            }
            MAJOR_MAP => self.map(argument, inner),
            _ => Err(Code::Malformed),
        }
    }

    /// The argument of a head whose additional information is `info`, noting a head longer than rule 4 allows.
    fn argument(&mut self, info: u8) -> Result<u64> {
        let (size, shortest) = match info {
            0..=23 => return Ok(u64::from(info)),
            24 => (1, 24),
            25 => (2, 1 << 8),
            26 => (4, 1 << 16),
            27 => (8, 1 << 32),
            _ => return Err(Code::Malformed),
        };
        let bytes = self.take(size)?;
        let mut argument: u64 = 0;
        for byte in bytes {
            argument = argument.checked_shl(8).ok_or(Code::Internal)? | u64::from(*byte);
        }
        if argument < shortest {
            self.canonical = false;
        }
        Ok(argument)
    }

    fn map(&mut self, count: u64, inner: usize) -> Result<Value> {
        let mut entries: Vec<(String, Value)> = Vec::new();
        let mut previous: Option<&'a [u8]> = None;
        let mut left = count;
        while left > 0 {
            let start = self.pos;
            let key = self.item(inner, Position::Key)?;
            let raw = self.data.get(start..self.pos).ok_or(Code::Internal)?;
            if previous.is_some_and(|previous| previous >= raw) {
                self.canonical = false;
            }
            previous = Some(raw);
            let value = self.item(inner, Position::Value)?;
            let key = key.as_text().map(String::from).ok_or(Code::Internal)?;
            entries.push((key, value));
            left = left.checked_sub(1).ok_or(Code::Internal)?;
        }
        // Keys out of order or repeated make the input non_canonical, which the caller refuses before it looks at the map; kept in the order
        // read, a map with repeated keys never reaches anyone.
        Ok(Value::Map(Map(entries)))
    }
}

#[cfg(test)]
mod tests {
    use alloc::vec;

    use super::{Code, Map, Value, decode, encode};

    #[test]
    fn keys_sort_shorter_first() {
        let map = Map::new().with("aa", Value::Int(1)).and_then(|map| map.with("b", Value::Int(2))).map(Value::Map);
        let bytes = map.and_then(|map| encode(&map));
        assert_eq!(bytes, Ok(vec![0xa2, 0x61, b'b', 0x02, 0x62, b'a', b'a', 0x01]));
    }

    #[test]
    fn a_repeated_key_is_a_builder_bug() {
        assert_eq!(Map::new().with("a", Value::Int(1)).and_then(|map| map.with("a", Value::Int(2))), Err(Code::Internal));
    }

    #[test]
    fn integers_at_the_edges_round_trip() {
        for value in [0, 23, 24, 255, 256, 65535, 65536, 4_294_967_295, 4_294_967_296, super::MAX_INT, -1, -24, -25, -super::MAX_INT] {
            let bytes = encode(&Value::Int(value));
            assert_eq!(bytes.and_then(|bytes| decode(&bytes, 64)), Ok(Value::Int(value)));
        }
    }

    #[test]
    fn integers_past_the_profile_are_refused_both_ways() {
        assert_eq!(encode(&Value::Int(super::MAX_INT + 1)), Err(Code::Malformed));
        assert_eq!(decode(&[0x1b, 0, 0x20, 0, 0, 0, 0, 0, 0], 64), Err(Code::Malformed));
        assert_eq!(decode(&[0x3b, 0, 0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], 64), Err(Code::Malformed));
    }
}
