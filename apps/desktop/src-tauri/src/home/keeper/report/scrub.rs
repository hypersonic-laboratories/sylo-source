//! The runtime's error event as it leaves this computer: `contentFreeEvent` (`packages/diagnostics/src/error-event.ts`) and the field rule it reads
//! (`fields.ts`), ported field for field. Every field is copied from an allowlist into a fresh object and everything else is dropped, so a runtime
//! whose own scrub broke or changed still sends no content. Each regular expression there is a character check here, over ASCII alone, as `\w`
//! without the `u` flag is; the tests hold each expression to the source it was ported from.

use serde_json::{Map, Value, json};

/// Sentry's severity levels.
const LEVELS: [&str; 6] = ["fatal", "error", "warning", "log", "info", "debug"];
/// The class name a report site's frames come under, and the one exception value an event keeps: the diagnostics package's own words.
pub const REPORTED_FROM: &str = "ReportedFrom";
pub const REPORTED_FROM_TEXT: &str = "Where this error was reported: it came with no frames of its own, so these are the reporting code's.";
/// As many causes as the SDKs' linked-errors integration reads, and the error itself.
const MAX_EXCEPTIONS: usize = 5 + 1;
const MAX_FRAMES: usize = 50;
/// One bundle per frame at most.
const MAX_DEBUG_IMAGES: usize = MAX_FRAMES;
/// `Number.MAX_SAFE_INTEGER`: a position past it is no integer JavaScript holds exactly.
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

/// The fields of `event` that can't hold content, with the tags `tags` names: ids, codes, the stack's frames, the bundles they ran in and the release.
pub fn content_free(event: &Value, tags: &[&str]) -> Map<String, Value> {
    let event = Some(event);
    let mut kept = Map::new();
    if let Some(id) = text(own(event, "event_id")).filter(|id| is_event_id(id)) {
        kept.insert(String::from("event_id"), Value::from(id));
    }
    if let Some(timestamp @ Value::Number(_)) = own(event, "timestamp") {
        kept.insert(String::from("timestamp"), timestamp.clone());
    }
    if let Some(level) = text(own(event, "level")).filter(|level| LEVELS.contains(level)) {
        kept.insert(String::from("level"), Value::from(level));
    }
    for name in ["platform", "release", "environment"] {
        if let Some(found) = code(own(event, name)) {
            kept.insert(String::from(name), Value::from(found));
        }
    }
    if let Some(sdk) = name_and_version(own(event, "sdk")) {
        kept.insert(String::from("sdk"), sdk);
    }
    if let Some(tags) = content_free_tags(own(event, "tags"), tags) {
        kept.insert(String::from("tags"), Value::Object(tags));
    }
    if let Some(runtime) = name_and_version(own(own(event, "contexts"), "runtime")) {
        kept.insert(String::from("contexts"), json!({ "runtime": runtime }));
    }
    let exceptions: Vec<Value> = last(list(own(own(event, "exception"), "values")), MAX_EXCEPTIONS).iter().map(exception).collect();
    if !exceptions.is_empty() {
        kept.insert(String::from("exception"), json!({ "values": exceptions }));
    }
    let images: Vec<Value> = list(own(own(event, "debug_meta"), "images")).iter().take(MAX_DEBUG_IMAGES).filter_map(debug_image).collect();
    if !images.is_empty() {
        kept.insert(String::from("debug_meta"), json!({ "images": images }));
    }
    kept
}

/// A report site keeps our words, compared whole, and no mechanism: the tracker shows a missing `handled` as "handled: no".
fn exception(value: &Value) -> Value {
    let value = Some(value);
    let kind = text(own(value, "type"));
    let site = kind == Some(REPORTED_FROM);
    let mut kept = Map::new();
    kept.insert(String::from("type"), Value::from(kind.filter(|kind| is_error_name(kind)).unwrap_or("Error")));
    if site && text(own(value, "value")) == Some(REPORTED_FROM_TEXT) {
        kept.insert(String::from("value"), Value::from(REPORTED_FROM_TEXT));
    }
    // Present at all, even as `null`, it is a mechanism: the source reads `undefined` alone as none.
    if let Some(mechanism) = own(value, "mechanism").filter(|_| !site) {
        kept.insert(String::from("mechanism"), content_free_mechanism(mechanism));
    }
    let frames: Vec<Value> = last(list(own(own(value, "stacktrace"), "frames")), MAX_FRAMES).iter().map(frame).collect();
    if !frames.is_empty() {
        kept.insert(String::from("stacktrace"), json!({ "frames": frames }));
    }
    Value::Object(kept)
}

fn content_free_mechanism(value: &Value) -> Value {
    let value = Some(value);
    let mut kept = Map::new();
    kept.insert(String::from("type"), Value::from(code(own(value, "type")).unwrap_or("generic")));
    for name in ["handled", "synthetic"] {
        if let Some(flag @ Value::Bool(_)) = own(value, name) {
            kept.insert(String::from(name), flag.clone());
        }
    }
    Value::Object(kept)
}

fn frame(value: &Value) -> Value {
    let value = Some(value);
    let mut kept = Map::new();
    for (name, rule) in [("function", is_function as fn(&str) -> bool), ("filename", is_file), ("abs_path", is_file)] {
        if let Some(found) = text(own(value, name)).filter(|found| rule(found)) {
            kept.insert(String::from(name), Value::from(found));
        }
    }
    for name in ["lineno", "colno"] {
        if let Some(at) = own(value, name).and_then(position) {
            kept.insert(String::from(name), Value::from(at));
        }
    }
    if let Some(flag @ Value::Bool(_)) = own(value, "in_app") {
        kept.insert(String::from("in_app"), flag.clone());
    }
    Value::Object(kept)
}

/// A source map's image as the SDKs list it: the bundle's file, as the frames name it, and its debug id. Other images are left out.
fn debug_image(value: &Value) -> Option<Value> {
    let value = Some(value);
    let file = text(own(value, "code_file")).filter(|file| is_file(file))?;
    let id = text(own(value, "debug_id")).filter(|id| is_debug_id(id))?;
    (text(own(value, "type")) == Some("sourcemap")).then(|| json!({ "type": "sourcemap", "code_file": file, "debug_id": id }))
}

fn content_free_tags(value: Option<&Value>, allowed: &[&str]) -> Option<Map<String, Value>> {
    let mut tags = Map::new();
    for name in allowed {
        if let Some(tag) = own(value, name).filter(|tag| is_field_name(name) && is_field_value(tag)) {
            tags.insert(String::from(*name), tag.clone());
        }
    }
    (!tags.is_empty()).then_some(tags)
}

fn name_and_version(value: Option<&Value>) -> Option<Value> {
    let mut kept = Map::new();
    for name in ["name", "version"] {
        if let Some(found) = code(own(value, name)) {
            kept.insert(String::from(name), Value::from(found));
        }
    }
    (!kept.is_empty()).then_some(Value::Object(kept))
}

/// A line or column: a non-negative integer JavaScript holds exactly, given back as an integer whether the JSON wrote `12` or `12.0`.
fn position(value: &Value) -> Option<u64> {
    let Value::Number(number) = value else { return None };
    // A whole number from 0 to 2^53 - 1, which the cast holds exactly.
    let whole = |float: f64| float.fract() == 0.0 && (0.0..=MAX_SAFE_INTEGER as f64).contains(&float);
    let from_float = || number.as_f64().filter(|float| whole(*float)).map(|float| float as u64);
    number.as_u64().filter(|at| *at <= MAX_SAFE_INTEGER).or_else(from_float)
}

/// A member of an object; nothing of anything else, as the source's `own` reads only an object's own properties.
fn own<'a>(value: Option<&'a Value>, name: &str) -> Option<&'a Value> {
    value?.as_object()?.get(name)
}

fn list(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Array(items)) => items,
        _ => &[],
    }
}

/// The last `most` of `items`, as `slice(-most)` gives them.
fn last(items: &[Value], most: usize) -> &[Value] {
    &items[items.len().saturating_sub(most)..]
}

fn text(value: Option<&Value>) -> Option<&str> {
    value?.as_str()
}

fn code(value: Option<&Value>) -> Option<&str> {
    text(value).filter(|found| is_code(found))
}

/// `\w`, as JavaScript reads it without the `u` flag.
const fn is_word(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

/// `/^[0-9a-f]{32}$/`.
pub(super) fn is_event_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`.
pub(super) fn is_debug_id(id: &str) -> bool {
    id.len() == 36 && id.bytes().enumerate().all(|(at, byte)| if matches!(at, 8 | 13 | 18 | 23) { byte == b'-' } else { byte.is_ascii_hexdigit() })
}

/// `/^[A-Za-z_$][\w$]{0,99}$/`: a class name as `error.name` holds one.
pub(super) fn is_error_name(name: &str) -> bool {
    let Some((first, rest)) = name.as_bytes().split_first() else { return false };
    (first.is_ascii_alphabetic() || matches!(first, b'_' | b'$')) && rest.len() <= 99 && rest.iter().all(|byte| is_word(*byte) || *byte == b'$')
}

/// `/^(?:(?:new|async) )?[\w$.<>#/-]{1,200}$/`. The class holds no space, so the prefix is taken whole or not at all.
pub(super) fn is_function(name: &str) -> bool {
    let rest = name.strip_prefix("new ").or_else(|| name.strip_prefix("async ")).unwrap_or(name);
    (1..=200).contains(&rest.len()) && rest.bytes().all(|byte| is_word(byte) || b"$.<>#/-".contains(&byte))
}

/// `/^[\w$.:/\\@~+%=<>-]{1,500}$/`: a path or a URL, without spaces or a query.
pub(super) fn is_file(file: &str) -> bool {
    (1..=500).contains(&file.len()) && file.bytes().all(|byte| is_word(byte) || b"$.:/\\@~+%=<>-".contains(&byte))
}

/// `/^[A-Za-z0-9_.:-]{1,64}$/`: a code, such as `network`, `web.read` or `ECONNRESET`.
pub(in crate::home) fn is_code(value: &str) -> bool {
    (1..=64).contains(&value.len()) && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte))
}

/// `/^[a-z][a-z0-9_]{0,63}$/`: a field's name, snake_case.
pub(in crate::home) fn is_field_name(name: &str) -> bool {
    let Some((first, rest)) = name.as_bytes().split_first() else { return false };
    first.is_ascii_lowercase() && rest.len() <= 63 && rest.iter().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'_')
}

/// A finite number, a boolean or a code. JSON holds no number that isn't finite.
pub(in crate::home) fn is_field_value(value: &Value) -> bool {
    matches!(value, Value::Bool(_) | Value::Number(_)) || value.as_str().is_some_and(is_code)
}
