//! The member checks every object's table relies on (crypto objects spec, rules 23 to 29, 35, 44, 50, 58 to 64, 67, 93, 122 and 124), and
//! getters for members a decoder has already checked.

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{self, MAX_INT, Map, Value};
use crate::error::{Code, Result};

/// The largest epoch and `seq` of a bundle head: 2^32 - 1.
pub const MAX_U32: i64 = 4_294_967_295;

/// `Ok` when `condition` holds, `invalid_object` otherwise.
#[expect(clippy::fn_params_excessive_bools, reason = "the one parameter is the condition a member table states; no enum would say more")]
pub(crate) fn invalid(condition: bool) -> Result<()> {
    if condition { Ok(()) } else { Err(Code::InvalidObject) }
}

/// The map has every member `required` lists and none that neither list names.
pub(crate) fn members(map: &Map, required: &[&str], optional: &[&str]) -> Result<()> {
    let complete = required.iter().all(|name| map.contains(name));
    let listed = map.keys().all(|key| required.contains(&key) || optional.contains(&key));
    invalid(complete && listed)
}

/// An integer from `low` to `high`.
pub(crate) fn is_int(value: Option<&Value>, low: i64, high: i64) -> bool {
    value.and_then(Value::as_int).is_some_and(|int| (low..=high).contains(&int))
}

/// A byte string of exactly `len` bytes.
pub(crate) fn is_bytes(value: Option<&Value>, len: usize) -> bool {
    is_bytes_in(value, len, len)
}

/// A byte string of `low` to `high` bytes.
pub(crate) fn is_bytes_in(value: Option<&Value>, low: usize, high: usize) -> bool {
    value.and_then(Value::as_bytes).is_some_and(|bytes| (low..=high).contains(&bytes.len()))
}

/// Text of `low` to `high` code points.
pub(crate) fn is_text(value: Option<&Value>, low: usize, high: usize) -> bool {
    value.and_then(Value::as_text).is_some_and(|text| (low..=high).contains(&text.chars().count()))
}

/// A time: an integer from 0 to 2^53 - 1.
pub(crate) fn is_time(value: Option<&Value>) -> bool {
    is_int(value, 0, MAX_INT)
}

/// A time as an object's member holds it.
///
/// # Errors
/// [`Code::InvalidObject`] for one past 2^53 - 1.
pub(crate) fn time_value(value: u64) -> Result<Value> {
    i64::try_from(value).ok().filter(|value| *value <= MAX_INT).map(Value::Int).ok_or(Code::InvalidObject)
}

/// A name: lowercase ASCII letters and digits in words joined by single hyphens, starting with a letter, 1 to 32 characters.
pub fn is_name_text(text: &str) -> bool {
    let mut words = text.split('-');
    let first_starts_with_letter = text.bytes().next().is_some_and(|byte| byte.is_ascii_lowercase());
    text.len() <= 32
        && first_starts_with_letter
        && words.all(|word| !word.is_empty() && word.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit()))
}

/// A value that is a name.
pub(crate) fn is_name(value: Option<&Value>) -> bool {
    value.and_then(Value::as_text).is_some_and(is_name_text)
}

fn is_id_char(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'
}

/// Id text: 1 to 64 characters from `A` to `Z`, `a` to `z`, `0` to `9`, `-` and `_`.
pub fn is_id_text(text: &str) -> bool {
    (1..=64).contains(&text.len()) && text.bytes().all(is_id_char)
}

/// A value that is id text.
pub(crate) fn is_id(value: Option<&Value>) -> bool {
    value.and_then(Value::as_text).is_some_and(is_id_text)
}

/// A routine or task id: 22 characters of the base64url alphabet, compared as text and never decoded (rule 29).
pub fn is_routine_id_text(text: &str) -> bool {
    text.len() == 22 && text.bytes().all(is_id_char)
}

/// A value that is a routine or task id.
pub(crate) fn is_routine_id(value: Option<&Value>) -> bool {
    value.and_then(Value::as_text).is_some_and(is_routine_id_text)
}

/// A vault record's id (rule 121) or a box's start (rule 125): 22 characters of the base64url alphabet, as a routine id is written.
pub(crate) fn is_record_id(value: Option<&Value>) -> bool {
    is_routine_id(value)
}

/// A handle: text of 1 to 320 code points with no control character (U+0000 to U+001F, U+007F to U+009F).
pub(crate) fn is_handle(value: Option<&Value>) -> bool {
    let no_control = value.and_then(Value::as_text).is_some_and(|text| !text.chars().any(|c| matches!(c, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}')));
    is_text(value, 1, 320) && no_control
}

/// A host (rule 124): 2 to 127 labels joined by `.`, at most 253 characters, each label 1 to 63 of `a` to `z`, `0` to `9` and `-`, neither
/// starting nor ending with `-`, and the last not digits alone, so no IPv4 address is one. An `xn--` label is an A-label, never decoded.
pub fn is_host_text(text: &str) -> bool {
    if text.len() > 253 {
        return false;
    }
    let mut labels = 0usize;
    let mut last = "";
    for label in text.split('.') {
        let well_formed = (1..=63).contains(&label.len())
            && label.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
            && !label.starts_with('-')
            && !label.ends_with('-');
        if !well_formed {
            return false;
        }
        labels = labels.saturating_add(1);
        last = label;
    }
    (2..=127).contains(&labels) && !last.bytes().all(|byte| byte.is_ascii_digit())
}

/// A port as an origin writes one (rule 124): 1 to 65535 without a leading zero, and never 443, which an `https` origin leaves out.
pub(crate) fn is_port_text(text: &str) -> bool {
    (1..=5).contains(&text.len())
        && text.bytes().all(|byte| byte.is_ascii_digit())
        && !text.starts_with('0')
        && text.parse::<u64>().is_ok_and(|port| port <= 65_535 && port != 443)
}

/// An origin (rule 124): `https://`, a host and optionally `:` and a port, as the WHATWG URL standard serializes an `https` origin of a
/// domain. Origins compare byte for byte.
pub fn is_origin_text(text: &str) -> bool {
    let Some(rest) = text.strip_prefix("https://") else {
        return false;
    };
    match rest.split_once(':') {
        Some((host, port)) => is_host_text(host) && is_port_text(port),
        None => is_host_text(rest),
    }
}

/// An array of 1 to `high` origins, in strictly increasing order of their UTF-8 bytes, so none is repeated (rules 122 and 126).
pub(crate) fn origin_list(value: Option<&Value>, high: usize) -> Result<()> {
    let items = value.and_then(Value::as_array).ok_or(Code::InvalidObject)?;
    invalid((1..=high).contains(&items.len()))?;
    let origins = items.iter().map(|item| item.as_text().filter(|text| is_origin_text(text)).ok_or(Code::InvalidObject)).collect::<Result<Vec<_>>>()?;
    invalid(strictly_increasing(&origins.iter().map(|origin| origin.as_bytes()).collect::<Vec<_>>()))
}

/// Text of a vault item or a fill (rule 122): 1 to `high` code points with no control character (U+0000 to U+001F, U+007F to U+009F), but
/// U+000A where `lines` allows it, as a note's does.
pub(crate) fn is_vault_text(value: Option<&Value>, high: usize, lines: Lines) -> bool {
    let clean = value
        .and_then(Value::as_text)
        .is_some_and(|text| !text.chars().any(|c| matches!(c, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}') && !(lines == Lines::Allowed && c == '\n')));
    clean && is_text(value, 1, high)
}

/// Whether a vault text may hold line feeds (rule 122): only a login's `note` does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Lines {
    /// U+000A may stand.
    Allowed,
    /// No control character at all.
    Refused,
}

/// The scope names of this version (rule 25), but `routine:<id>`.
pub const SCOPES: [&str; 9] = ["core", "conversation", "connectors", "files", "profile", "vault", "workspace", "logins", PEERS_SCOPE];

/// The scope whose epochs' keys another account seals to and the person's own Sylo signs with (rule 344): named by a sub-intent alone.
pub const PEERS_SCOPE: &str = "peers";

/// The epoch name the inner box of a talk record is sealed to (rule 371): one a bundle head lists and links, and no scope. It is left out of
/// [`SCOPES`] so that everything else that names one, an intent, a receipt, a scope-keys object or a log entry's items, refuses it.
pub const TALK_BOX: &str = "talk-box";

/// The prefix of a routine's own scope.
pub const ROUTINE_PREFIX: &str = "routine:";

/// A scope of rule 25: one of [`SCOPES`], or `routine:` followed by a routine id.
pub fn is_scope_text(text: &str) -> bool {
    SCOPES.contains(&text) || text.strip_prefix(ROUTINE_PREFIX).is_some_and(is_routine_id_text)
}

/// A scope in an epoch entry (rule 64): a name, optionally followed by `:` and id text.
pub(crate) fn is_bundle_scope(value: Option<&Value>) -> bool {
    value.and_then(Value::as_text).is_some_and(|text| match text.split_once(':') {
        Some((name, rest)) => is_name_text(name) && is_id_text(rest),
        None => is_name_text(text),
    })
}

/// A scope and one of its epochs.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ScopeEpoch {
    /// The scope's name.
    pub scope: String,
    /// The epoch, from 1 to 2^32 - 1.
    pub epoch: u32,
}

impl ScopeEpoch {
    /// The pair as a map of `scope` and `epoch`, as intents, receipts and the vectors write it.
    ///
    /// # Errors
    /// [`Code::Internal`] only on a builder bug.
    pub fn to_value(&self) -> Result<Value> {
        Ok(Value::Map(Map::new().with("scope", Value::text(&self.scope))?.with("epoch", Value::Int(i64::from(self.epoch)))?))
    }
}

/// Scope order (rule 44): by the scope's UTF-8 bytes, a prefix first, then by epoch.
pub(crate) fn scope_order_key(scope: &str, epoch: i64) -> (Vec<u8>, i64) {
    (scope.as_bytes().to_vec(), epoch)
}

/// An array of keys in strictly increasing order.
pub(crate) fn strictly_increasing<T: Ord>(keys: &[T]) -> bool {
    keys.windows(2).all(|pair| matches!(pair, [a, b] if a < b))
}

/// A list of scope epochs as intents and receipts carry it (rule 67): 1 to 32 maps of exactly `scope` (rule 25) and `epoch`, in scope order,
/// no pair repeated.
pub(crate) fn scope_list(value: Option<&Value>) -> Result<Vec<ScopeEpoch>> {
    scope_list_from(value, 1)
}

/// [`scope_list`] with at least `low` entries: a hands intent (rule 200) is the one object whose list is empty.
pub(crate) fn scope_list_from(value: Option<&Value>, low: usize) -> Result<Vec<ScopeEpoch>> {
    let items = value.and_then(Value::as_array).ok_or(Code::InvalidObject)?;
    invalid((low..=32).contains(&items.len()))?;
    let mut list = Vec::with_capacity(items.len());
    let mut order = Vec::with_capacity(items.len());
    for item in items {
        let entry = item.as_map().ok_or(Code::InvalidObject)?;
        members(entry, &["scope", "epoch"], &[])?;
        let scope = entry.get("scope").and_then(Value::as_text).filter(|scope| is_scope_text(scope)).ok_or(Code::InvalidObject)?;
        invalid(is_int(entry.get("epoch"), 1, MAX_U32))?;
        let epoch = int_of(entry, "epoch")?;
        order.push(scope_order_key(scope, epoch));
        list.push(ScopeEpoch { scope: String::from(scope), epoch: u32::try_from(epoch).map_err(|_| Code::InvalidObject)? });
    }
    invalid(strictly_increasing(&order))?;
    Ok(list)
}

/// `ext` (rule 93), when present: a map of 1 to 16 members whose keys are names, each optionally after `!`.
pub(crate) fn check_ext(map: &Map) -> Result<()> {
    let Some(ext) = map.get("ext") else {
        return Ok(());
    };
    let ext = ext.as_map().ok_or(Code::InvalidObject)?;
    invalid((1..=16).contains(&ext.len()))?;
    invalid(ext.keys().all(|key| is_name_text(key.strip_prefix('!').unwrap_or(key))))
}

/// Whether `ext` has a critical member other than those `known` lists, which this version knows for the object's type (rule 93): from
/// version 1.5, `!vault-card` on an action (rule 152), and none on any other type.
pub(crate) fn has_critical_extension(map: &Map, known: &[&str]) -> bool {
    map.get("ext").and_then(Value::as_map).is_some_and(|ext| ext.keys().any(|key| key.starts_with('!') && !known.contains(&key)))
}

/// An array of 1 to 100 handles, none repeated.
pub(crate) fn handles(value: Option<&Value>) -> Result<()> {
    distinct_texts(value, is_handle)
}

/// An array of 1 to 100 texts of 1 to 998 code points, none repeated.
pub(crate) fn item_texts(value: Option<&Value>) -> Result<()> {
    item_texts_up_to(value, 998)
}

/// An array of 1 to 100 texts of 1 to `high` code points, none repeated.
pub(crate) fn item_texts_up_to(value: Option<&Value>, high: usize) -> Result<()> {
    distinct_texts(value, |item| is_text(item, 1, high))
}

fn distinct_texts(value: Option<&Value>, each: impl Fn(Option<&Value>) -> bool) -> Result<()> {
    let items = value.and_then(Value::as_array).ok_or(Code::InvalidObject)?;
    invalid((1..=100).contains(&items.len()) && items.iter().all(|item| each(Some(item))))?;
    let mut texts: Vec<&str> = items.iter().filter_map(Value::as_text).collect();
    texts.sort_unstable();
    invalid(strictly_increasing(&texts))
}

/// The encoded length of `value`, for the limits rules 35 and 67 set on a context and a schedule.
pub(crate) fn encoded_len(value: &Value) -> Result<usize> {
    cbor::encode(value).map(|bytes| bytes.len()).map_err(|_| Code::InvalidObject)
}

/// A checked member's integer.
pub(crate) fn int_of(map: &Map, name: &str) -> Result<i64> {
    map.get(name).and_then(Value::as_int).ok_or(Code::Internal)
}

/// A checked member's integer, as an unsigned 64-bit number.
pub(crate) fn u64_of(map: &Map, name: &str) -> Result<u64> {
    u64::try_from(int_of(map, name)?).map_err(|_| Code::Internal)
}

/// A checked member's integer, as an unsigned 32-bit number.
pub(crate) fn u32_of(map: &Map, name: &str) -> Result<u32> {
    u32::try_from(int_of(map, name)?).map_err(|_| Code::Internal)
}

/// A checked member's bytes, as an array of `N`.
pub(crate) fn array_of<const N: usize>(map: &Map, name: &str) -> Result<[u8; N]> {
    map.get(name).and_then(Value::as_bytes).and_then(|bytes| bytes.try_into().ok()).ok_or(Code::Internal)
}

/// A checked optional member's bytes, as an array of `N`.
pub(crate) fn optional_array_of<const N: usize>(map: &Map, name: &str) -> Result<Option<[u8; N]>> {
    if map.contains(name) { array_of(map, name).map(Some) } else { Ok(None) }
}

/// A checked member's bytes.
pub(crate) fn bytes_of<'a>(map: &'a Map, name: &str) -> Result<&'a [u8]> {
    map.get(name).and_then(Value::as_bytes).ok_or(Code::Internal)
}

/// A checked member's text.
pub(crate) fn text_of(map: &Map, name: &str) -> Result<String> {
    map.get(name).and_then(Value::as_text).map(String::from).ok_or(Code::Internal)
}
