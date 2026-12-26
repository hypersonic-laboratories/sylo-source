//! The bodies of the items with words between two contacts (people spec 1.8, rule 64): a request, a question, an answer and a withdrawal.
//! Each is a canonical CBOR map of exactly its kind's members, carried as a peer item's `body` ([`crate::peers`]). One check serves the
//! writer and the reader, so nothing is written that a contact's Sylo would drop.

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{self, Map, Value};
use crate::contact::is_white_space;
use crate::error::{Code, Result};
use crate::nfc::{is_nfc, to_nfc};
use crate::peers::BODY_LIMIT;

/// The length of the item id `re` holds (rule 64).
const RE_LEN: usize = 16;
/// What an answer's `did` may say (rule 64).
const DID: [&str; 2] = ["on_it", "seen"];

/// Whether a text may not hold `c` (rule 64): a control character but the line feed, a direction embedding, override or isolate, or a line
/// or paragraph separator.
const fn is_refused(c: char) -> bool {
    matches!(c, '\0'..='\u{9}' | '\u{b}'..='\u{1f}' | '\u{7f}'..='\u{9f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// Whether `c` is of the general category Cf (Unicode 15.1, as the tables of [`crate::nfc`]).
const fn is_format(c: char) -> bool {
    matches!(
        c,
        '\u{ad}'
            | '\u{600}'..='\u{605}'
            | '\u{61c}'
            | '\u{6dd}'
            | '\u{70f}'
            | '\u{890}'..='\u{891}'
            | '\u{8e2}'
            | '\u{180e}'
            | '\u{200b}'..='\u{200f}'
            | '\u{202a}'..='\u{202e}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{206f}'
            | '\u{feff}'
            | '\u{fff9}'..='\u{fffb}'
            | '\u{110bd}'
            | '\u{110cd}'
            | '\u{13430}'..='\u{1343f}'
            | '\u{1bca0}'..='\u{1bca3}'
            | '\u{1d173}'..='\u{1d17a}'
            | '\u{e0001}'
            | '\u{e0020}'..='\u{e007f}'
    )
}

/// A text of rule 64: no refused character, at least one that is neither `White_Space` nor a format character, in NFC.
pub(crate) fn is_item_text(text: &str) -> bool {
    is_plain_text(text) && text.chars().any(|c| !is_white_space(c) && !is_format(c))
}

/// A text of rule 64 but that it may be blank, as an alert's words may be (crypto objects spec, rule 382).
pub(crate) fn is_plain_text(text: &str) -> bool {
    !text.chars().any(is_refused) && is_nfc(text)
}

/// Rule 64's members of a body of `kind`.
fn check(kind: &str, members: &Map) -> Result<()> {
    let text = || members.get("text").and_then(Value::as_text).is_some_and(is_item_text);
    let re = || members.get("re").and_then(Value::as_bytes).is_some_and(|re| re.len() == RE_LEN);
    let did = || members.get("did").and_then(Value::as_text).is_some_and(|did| DID.contains(&did));
    let shaped = match kind {
        "request" | "ask" => members.len() == 1 && text(),
        "answer" => members.len() == 2 && re() && (did() || text()),
        "withdraw" => members.len() == 1 && re(),
        _ => return Err(Code::UnknownItemKind),
    };
    if shaped { Ok(()) } else { Err(Code::MalformedItemBody) }
}

/// A text as rule 64's writer first makes it: a carriage return and a line feed together, a carriage return alone, U+2028 and U+2029 each
/// one line feed, a tab a space, and the whole in NFC. Nothing else changes: [`write()`] refuses what still breaks the rule.
pub fn item_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        out.push(match c {
            '\r' => {
                chars.next_if_eq(&'\n');
                '\n'
            }
            '\u{2028}' | '\u{2029}' => '\n',
            '\t' => ' ',
            other => other,
        });
    }
    to_nfc(out)
}

/// The body of an item of `kind` with `members` (rule 64, operation `write_item_body`), its text as it will be sent ([`item_text`]).
///
/// # Errors
/// The first that applies: [`Code::UnknownItemKind`]; [`Code::TooLarge`] for a body over [`BODY_LIMIT`] bytes; [`Code::MalformedItemBody`]
/// for members not as rule 64 says.
pub fn write(kind: &str, members: Map) -> Result<Vec<u8>> {
    let checked = check(kind, &members);
    if checked == Err(Code::UnknownItemKind) {
        return Err(Code::UnknownItemKind);
    }
    // What the profile can't encode at all has no length: its members are the fault.
    let body = cbor::encode(&Value::Map(members)).map_err(|_| Code::MalformedItemBody)?;
    if body.len() > BODY_LIMIT {
        return Err(Code::TooLarge);
    }
    checked.map(|()| body)
}

/// The members of an opened item's body (rule 64, operation `read_item_body`).
///
/// # Errors
/// [`Code::UnknownItemKind`], then [`Code::MalformedItemBody`] for a body over [`BODY_LIMIT`] bytes, not canonical CBOR, or whose members
/// are not as rule 64 says.
pub fn read(kind: &str, body: &[u8]) -> Result<Map> {
    // No kind has an empty map, so what isn't a map is refused as one, after its kind.
    let members = match cbor::decode(body, BODY_LIMIT) {
        Ok(Value::Map(ref mut map)) => core::mem::take(map),
        _ => Map::new(),
    };
    check(kind, &members)?;
    Ok(members)
}
