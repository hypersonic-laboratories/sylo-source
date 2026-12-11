//! Strict JSON as the client protocol's rule 2 reads it, for a processor's payment request and its answer (crypto objects spec, rules 157 to
//! 160): well-formed UTF-8 with no unpaired surrogate, no member name twice, and every number an integer within 2^53 - 1 and not `-0`. It is
//! written again as ECMAScript's `JSON.stringify` writes such a value, members in the order read; and JSON Pointers (RFC 6901) find and set
//! values in it. A value may hold a card, so its text is wiped when dropped.

use alloc::string::String;
use alloc::vec::Vec;

use zeroize::Zeroize;

use crate::cbor::MAX_INT;

/// How deep arrays and objects may nest: a bound of this reader, far past what a processor writes, so reading never runs out of stack.
pub const MAX_DEPTH: usize = 64;

/// A JSON value.
#[derive(Clone, PartialEq, Eq)]
pub enum Json {
    /// `null`.
    Null,
    /// `true` or `false`.
    Bool(bool),
    /// An integer within plus or minus 2^53 - 1.
    Int(i64),
    /// Text.
    Text(String),
    /// An array.
    Array(Vec<Json>),
    /// An object's members, in the order read.
    Object(Vec<(String, Json)>),
}

impl Drop for Json {
    fn drop(&mut self) {
        match self {
            Self::Text(text) => text.zeroize(),
            Self::Object(members) => members.iter_mut().for_each(|(name, _)| name.zeroize()),
            Self::Null | Self::Bool(_) | Self::Int(_) | Self::Array(_) => {}
        }
    }
}

// What a value holds may be a card: it is never printed.
impl core::fmt::Debug for Json {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("Json(..)")
    }
}

impl Json {
    /// The member `name` of an object.
    pub fn member(&self, name: &str) -> Option<&Self> {
        match self {
            Self::Object(members) => members.iter().find(|(each, _)| each == name).map(|(_, value)| value),
            Self::Null | Self::Bool(_) | Self::Int(_) | Self::Text(_) | Self::Array(_) => None,
        }
    }

    /// The text this value is, if it is text.
    pub fn as_text(&self) -> Option<&str> {
        if let Self::Text(text) = self { Some(text) } else { None }
    }

    /// Every text this value holds, its members' names left out, depth first.
    pub fn texts(&self) -> Vec<&str> {
        let mut out = Vec::new();
        let mut stack = Vec::from([self]);
        while let Some(value) = stack.pop() {
            match value {
                Self::Text(text) => out.push(text.as_str()),
                Self::Array(items) => stack.extend(items.iter().rev()),
                Self::Object(members) => stack.extend(members.iter().rev().map(|(_, value)| value)),
                Self::Null | Self::Bool(_) | Self::Int(_) => {}
            }
        }
        out
    }
}

/// Reads `data` as one strict JSON value, with whitespace around it; `None` for anything else.
pub fn read(data: &[u8]) -> Option<Json> {
    read_bounded(data, usize::MAX)
}

/// Reads `data` as [`read`] does, and refuses a document of more than `values` values (each scalar, array and object counts one): a bound for
/// a reader of a document someone else wrote, since the tree it builds costs memory in proportion to the values, not the bytes (`[[],[],...]`
/// is three bytes a value).
pub fn read_bounded(data: &[u8], values: usize) -> Option<Json> {
    let text = core::str::from_utf8(data).ok()?;
    let mut reader = Reader { bytes: text.as_bytes(), at: 0, left: values };
    let value = reader.value(0)?;
    reader.space();
    (reader.at == reader.bytes.len()).then_some(value)
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
    /// How many more values this document may hold.
    left: usize,
}

/// Whether no two members share a name: by sorting the names, so an object of many members is read in time to match.
fn distinct(members: &[(String, Json)]) -> bool {
    let mut names: Vec<&str> = members.iter().map(|(name, _)| name.as_str()).collect();
    names.sort_unstable();
    !names.windows(2).any(|pair| pair.first() == pair.get(1))
}

impl Reader<'_> {
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.at).copied()
    }

    fn bump(&mut self) -> Option<u8> {
        let byte = self.peek()?;
        self.at = self.at.checked_add(1)?;
        Some(byte)
    }

    fn space(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.at = self.at.saturating_add(1);
        }
    }

    fn literal(&mut self, word: &[u8], value: Json) -> Option<Json> {
        let end = self.at.checked_add(word.len())?;
        if self.bytes.get(self.at..end)? == word {
            self.at = end;
            Some(value)
        } else {
            None
        }
    }

    fn value(&mut self, depth: usize) -> Option<Json> {
        self.left = self.left.checked_sub(1)?;
        self.space();
        match self.peek()? {
            b'{' if depth < MAX_DEPTH => self.object(depth.saturating_add(1)),
            b'[' if depth < MAX_DEPTH => self.array(depth.saturating_add(1)),
            b'"' => self.text().map(Json::Text),
            b't' => self.literal(b"true", Json::Bool(true)),
            b'f' => self.literal(b"false", Json::Bool(false)),
            b'n' => self.literal(b"null", Json::Null),
            b'-' | b'0'..=b'9' => self.int(),
            _ => None,
        }
    }

    fn object(&mut self, depth: usize) -> Option<Json> {
        self.bump()?;
        let mut members: Vec<(String, Json)> = Vec::new();
        self.space();
        if self.peek()? == b'}' {
            self.bump()?;
            return Some(Json::Object(members));
        }
        loop {
            self.space();
            if self.peek()? != b'"' {
                return None;
            }
            let name = self.text()?;
            self.space();
            if self.bump()? != b':' {
                return None;
            }
            let value = self.value(depth)?;
            members.push((name, value));
            self.space();
            match self.bump()? {
                b',' => {}
                b'}' => return distinct(&members).then_some(Json::Object(members)),
                _ => return None,
            }
        }
    }

    fn array(&mut self, depth: usize) -> Option<Json> {
        self.bump()?;
        let mut items = Vec::new();
        self.space();
        if self.peek()? == b']' {
            self.bump()?;
            return Some(Json::Array(items));
        }
        loop {
            items.push(self.value(depth)?);
            self.space();
            match self.bump()? {
                b',' => {}
                b']' => return Some(Json::Array(items)),
                _ => return None,
            }
        }
    }

    /// An integer: `-` optionally, then `0` or a digit from 1 and more digits; no fraction, no exponent, not `-0`, within 2^53 - 1.
    fn int(&mut self) -> Option<Json> {
        let start = self.at;
        let negative = self.peek()? == b'-';
        if negative {
            self.bump()?;
        }
        let first = self.bump()?;
        if !first.is_ascii_digit() {
            return None;
        }
        if first != b'0' {
            while self.peek().is_some_and(|byte| byte.is_ascii_digit()) {
                self.bump()?;
            }
        }
        if matches!(self.peek(), Some(b'.' | b'e' | b'E' | b'0'..=b'9')) {
            return None;
        }
        let digits = core::str::from_utf8(self.bytes.get(start..self.at)?).ok()?;
        if digits == "-0" {
            return None;
        }
        let value: i64 = digits.parse().ok()?;
        (value.checked_abs()? <= MAX_INT).then_some(Json::Int(value))
    }

    fn hex4(&mut self) -> Option<u32> {
        let mut value = 0u32;
        for _ in 0..4 {
            let digit = char::from(self.bump()?).to_digit(16)?;
            value = value.checked_mul(16)?.checked_add(digit)?;
        }
        Some(value)
    }

    /// A string: raw text but control characters, or escapes, a surrogate escape only as half of a pair.
    fn text(&mut self) -> Option<String> {
        self.bump()?;
        let mut out = String::new();
        loop {
            let start = self.at;
            while self.peek().is_some_and(|byte| byte != b'"' && byte != b'\\' && byte >= 0x20) {
                self.bump()?;
            }
            out.push_str(core::str::from_utf8(self.bytes.get(start..self.at)?).ok()?);
            match self.bump()? {
                b'"' => return Some(out),
                b'\\' => {}
                _ => {
                    out.zeroize();
                    return None;
                }
            }
            let escaped = match self.bump()? {
                b'"' => '"',
                b'\\' => '\\',
                b'/' => '/',
                b'b' => '\u{8}',
                b'f' => '\u{c}',
                b'n' => '\n',
                b'r' => '\r',
                b't' => '\t',
                b'u' => self.unicode_escape()?,
                _ => return None,
            };
            out.push(escaped);
        }
    }

    fn unicode_escape(&mut self) -> Option<char> {
        let high = self.hex4()?;
        if !(0xD800..=0xDFFF).contains(&high) {
            return char::from_u32(high);
        }
        if high > 0xDBFF || self.bump()? != b'\\' || self.bump()? != b'u' {
            return None;
        }
        let low = self.hex4()?;
        if !(0xDC00..=0xDFFF).contains(&low) {
            return None;
        }
        let point = high.checked_sub(0xD800)?.checked_mul(0x400)?.checked_add(low.checked_sub(0xDC00)?)?.checked_add(0x10000)?;
        char::from_u32(point)
    }
}

/// `value` as ECMAScript's `JSON.stringify` writes it: no space, members in their order, text raw but `"`, `\` and control characters.
pub fn write(value: &Json) -> Vec<u8> {
    let mut out = Vec::new();
    write_into(value, &mut out);
    out
}

fn write_into(value: &Json, out: &mut Vec<u8>) {
    match value {
        Json::Null => out.extend_from_slice(b"null"),
        Json::Bool(true) => out.extend_from_slice(b"true"),
        Json::Bool(false) => out.extend_from_slice(b"false"),
        Json::Int(int) => out.extend_from_slice(alloc::format!("{int}").as_bytes()),
        Json::Text(text) => write_text(text, out),
        Json::Array(items) => {
            out.push(b'[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(b',');
                }
                write_into(item, out);
            }
            out.push(b']');
        }
        Json::Object(members) => {
            out.push(b'{');
            for (index, (name, item)) in members.iter().enumerate() {
                if index > 0 {
                    out.push(b',');
                }
                write_text(name, out);
                out.push(b':');
                write_into(item, out);
            }
            out.push(b'}');
        }
    }
}

fn write_text(text: &str, out: &mut Vec<u8>) {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    out.push(b'"');
    for byte in text.bytes() {
        match byte {
            b'"' => out.extend_from_slice(b"\\\""),
            b'\\' => out.extend_from_slice(b"\\\\"),
            b'\n' => out.extend_from_slice(b"\\n"),
            b'\r' => out.extend_from_slice(b"\\r"),
            b'\t' => out.extend_from_slice(b"\\t"),
            0x08 => out.extend_from_slice(b"\\b"),
            0x0c => out.extend_from_slice(b"\\f"),
            0x00..=0x1f => {
                out.extend_from_slice(b"\\u00");
                out.push(HEX.get(usize::from(byte >> 4)).copied().unwrap_or(b'0'));
                out.push(HEX.get(usize::from(byte & 0x0f)).copied().unwrap_or(b'0'));
            }
            _ => out.push(byte),
        }
    }
    out.push(b'"');
}

/// A JSON Pointer's reference tokens (RFC 6901), `~1` read as `/` and `~0` as `~`; `None` for text that isn't one.
pub fn pointer(text: &str) -> Option<Vec<String>> {
    if text.is_empty() {
        return Some(Vec::new());
    }
    let rest = text.strip_prefix('/')?;
    Some(rest.split('/').map(|token| token.replace("~1", "/").replace("~0", "~")).collect())
}

/// An array index as a pointer writes one: `0`, or digits from 1 without a leading zero.
fn index(token: &str) -> Option<usize> {
    let well_formed = token == "0" || (!token.starts_with('0') && !token.is_empty() && token.bytes().all(|byte| byte.is_ascii_digit()));
    if well_formed { token.parse().ok() } else { None }
}

/// The value `at` names in `document`, if it holds one.
pub fn get<'a>(document: &'a Json, at: &str) -> Option<&'a Json> {
    let mut here = document;
    for token in pointer(at)? {
        here = match here {
            Json::Object(members) => members.iter().find(|(name, _)| *name == token).map(|(_, value)| value)?,
            Json::Array(items) => items.get(index(&token)?)?,
            Json::Null | Json::Bool(_) | Json::Int(_) | Json::Text(_) => return None,
        };
    }
    Some(here)
}

/// The value `at` names in `document`, to change, if it holds one.
pub fn get_mut<'a>(document: &'a mut Json, at: &str) -> Option<&'a mut Json> {
    let mut here = document;
    for token in pointer(at)? {
        here = match here {
            Json::Object(members) => members.iter_mut().find(|(name, _)| *name == token).map(|(_, value)| value)?,
            Json::Array(items) => items.get_mut(index(&token)?)?,
            Json::Null | Json::Bool(_) | Json::Int(_) | Json::Text(_) => return None,
        };
    }
    Some(here)
}

/// Sets every place `tokens` names in `document` to `to`, a token `*` standing for each member of an object or item of an array there; a
/// place the document doesn't hold is left alone (rule 160).
pub fn set_all(document: &mut Json, tokens: &[String], to: &Json) {
    let Some((head, rest)) = tokens.split_first() else {
        return;
    };
    let mut places: Vec<&mut Json> = match document {
        Json::Object(members) => members.iter_mut().filter(|(name, _)| head == "*" || name == head).map(|(_, value)| value).collect(),
        Json::Array(items) if head == "*" => items.iter_mut().collect(),
        Json::Array(items) => index(head).and_then(|at| items.get_mut(at)).into_iter().collect(),
        Json::Null | Json::Bool(_) | Json::Int(_) | Json::Text(_) => Vec::new(),
    };
    for place in &mut places {
        if rest.is_empty() {
            **place = to.clone();
        } else {
            set_all(place, rest, to);
        }
    }
}
