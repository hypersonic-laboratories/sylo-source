//! Allowances (crypto objects spec, rules 216 to 219): the consequential actions that may be taken without an approval card, in an object of
//! their own that names its holder. A routine holds one through its routine intent, whose `ext` names the object's id, so the presence key that
//! signs the routine signs them and the backend, which reads the intent, learns only that id. What an allowance covers (`covers`) holds
//! whatever holds the allowances; binding them to a routine is `covers_routine_action`'s. The person's Sylo counts the uses and records each
//! before the action goes out.

use alloc::vec::Vec;

use crate::cbor::{MAX_INT, Map, Value};
use crate::chain::Chain;
use crate::check::{array_of, check_ext, invalid, is_bytes, is_handle, is_id, is_int, is_name, is_name_text, is_text, is_time, members};
use crate::error::{Code, Result};
use crate::hash::HASH_LEN;
use crate::hash::object_id;
use crate::object::{self, IntentKind, ObjectType};
use crate::verify;

/// The member of a routine intent's `ext` that names its allowances object (rule 217), and the object's list of allowances (rule 216).
pub const ALLOW: &str = "allow";
/// The holder a routine's allowances name (rule 217).
pub const ROUTINE_HOLDER: &str = "routine";
/// The action kinds a routine allowance may cover: never a purchase or a call (rule 216).
pub const KINDS: [&str; 5] = ["send", "event", "delete", "share", "app"];
/// The most allowances a routine names (rule 216).
pub const MAX_ALLOWANCES: usize = 4;

/// Two names joined by `separator`, each a name (`mail send`, `github.comment`).
fn is_pair(text: &str, separator: char) -> bool {
    text.split_once(separator).is_some_and(|(first, second)| is_name_text(first) && is_name_text(second))
}

fn is_field_value(value: Option<&Value>) -> bool {
    is_text(value, 1, 20_000) || is_int(value, -MAX_INT, MAX_INT) || value.and_then(Value::as_bool).is_some()
}

/// Rule 216's members of one allowance.
fn check_allowance(allowance: &Value) -> Result<()> {
    let map = allowance.as_map().ok_or(Code::InvalidObject)?;
    let kind = map.get("kind").and_then(Value::as_text).filter(|kind| KINDS.contains(kind)).ok_or(Code::InvalidObject)?;
    let mut required = Vec::from(["command", "kind", "connection", "perRun", "perDay"]);
    let mut optional = Vec::from(["to"]);
    match kind {
        "app" => {
            required.push("tool");
            optional.push("fields");
        }
        "delete" => required.push("what"),
        _ => {}
    }
    members(map, &required, &optional)?;
    invalid(map.get("command").and_then(Value::as_text).is_some_and(|command| is_pair(command, ' ')))?;
    invalid(is_id(map.get("connection")))?;
    invalid(map.get("tool").is_none_or(|tool| tool.as_text().is_some_and(|tool| is_pair(tool, '.'))))?;
    invalid(map.get("what").is_none_or(|what| is_name(Some(what))))?;
    if let Some(to) = map.get("to") {
        let to = to.as_array().ok_or(Code::InvalidObject)?;
        invalid((1..=20).contains(&to.len()) && to.iter().all(|item| is_handle(Some(item))))?;
        let repeated = to.iter().enumerate().any(|(index, item)| to.get(..index).is_some_and(|before| before.contains(item)));
        invalid(!repeated)?;
    }
    if let Some(fields) = map.get("fields") {
        let fields = fields.as_array().ok_or(Code::InvalidObject)?;
        invalid((1..=16).contains(&fields.len()))?;
        let mut names: Vec<&str> = Vec::new();
        for field in fields {
            let field = field.as_map().ok_or(Code::InvalidObject)?;
            members(field, &["name", "value"], &[])?;
            let name = field.get("name").and_then(Value::as_text).filter(|_| is_name(field.get("name"))).ok_or(Code::InvalidObject)?;
            invalid(!names.contains(&name))?;
            names.push(name);
            invalid(is_field_value(field.get("value")))?;
        }
    }
    invalid(is_int(map.get("perRun"), 1, 20))?;
    let per_run = map.get("perRun").and_then(Value::as_int).ok_or(Code::InvalidObject)?;
    invalid(is_int(map.get("perDay"), per_run, 50))
}

/// Rule 216: an allowances object, a nonce, its holder and 1 to 4 allowances, none the same as another.
pub(crate) fn check_allowances(map: &Map) -> Result<()> {
    members(map, &["v", "type", "nonce", "holder", ALLOW], &["exp", "ext"])?;
    invalid(is_bytes(map.get("nonce"), 16))?;
    invalid(is_name(map.get("holder")))?;
    invalid(map.get("exp").is_none_or(|exp| is_time(Some(exp))))?;
    let allowances = map.get(ALLOW).and_then(Value::as_array).ok_or(Code::InvalidObject)?;
    invalid((1..=MAX_ALLOWANCES).contains(&allowances.len()))?;
    for allowance in allowances {
        check_allowance(allowance)?;
    }
    let repeated = allowances.iter().enumerate().any(|(index, item)| allowances.get(..index).is_some_and(|before| before.contains(item)));
    invalid(!repeated)?;
    check_ext(map)
}

/// Rule 217: `allow` in an intent's `ext`, the 32-byte id of its allowances object, which only a routine intent may carry. Called when the
/// intent is decoded (rule 48).
pub(crate) fn check_allow(body: &Map, kind: &str) -> Result<()> {
    let Some(allow) = body.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(ALLOW)) else {
        return Ok(());
    };
    invalid(kind == "routine" && is_bytes(Some(allow), HASH_LEN))
}

/// The uses so far under one allowance, as the person's Sylo counts them (rule 218).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Uses {
    /// In this run of the routine.
    pub run: u64,
    /// Since the start of the day in the zone of the routine's schedule.
    pub day: u64,
}

/// Rule 218's steps, in order: why an allowance doesn't cover an action, the furthest step one of them failed at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Uncovered {
    /// Outside content started the work: never covered, whatever the allowances say.
    Outside,
    /// The routine intent has no allowance.
    None,
    /// No allowance names the command, the action's kind and its connected account.
    Command,
    /// Another tool, or for a delete, another kind of thing.
    Target,
    /// A pinned field the call doesn't hold with that value.
    Fields,
    /// A recipient the allowance doesn't list, or recipients and no list.
    Recipients,
    /// A send with attachments.
    Attachments,
    /// The run's uses are used up.
    PerRun,
    /// The day's uses are used up.
    PerDay,
}

impl Uncovered {
    /// The reason's name, as the operation gives it in `why`.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Outside => "outside",
            Self::None => "none",
            Self::Command => "command",
            Self::Target => "target",
            Self::Fields => "fields",
            Self::Recipients => "recipients",
            Self::Attachments => "attachments",
            Self::PerRun => "per_run",
            Self::PerDay => "per_day",
        }
    }
}

/// Who started the work an action is proposed in (rule 218): the person (their message, their routine), or outside content (an email, a page,
/// a reply), whose work no allowance covers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Started {
    /// The person.
    Person,
    /// Outside content.
    Outside,
}

impl Started {
    /// The starter by its name in the operation's `started`.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "person" => Some(Self::Person),
            "outside" => Some(Self::Outside),
            _ => None,
        }
    }
}

/// The action rule 218 checks: the action object's bytes, the command that proposed it, the uses so far under each allowance, and who started
/// the work (`person` or `outside`).
#[derive(Debug, Clone, Copy)]
pub struct Proposed<'a> {
    /// The action object's bytes.
    pub action: &'a [u8],
    /// The command's namespace and action, such as `mail send`.
    pub command: &'a str,
    /// One map of `run` and `day` for each allowance, in their order.
    pub used: &'a Value,
    /// Who started the work: `person` or `outside`.
    pub started: &'a str,
}

/// What rule 218 tells: the routine's root intent's id, and the index of the allowance that covers the action, or why none does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Coverage {
    /// The root intent's id, which the person's Sylo records each use under.
    pub intent: [u8; HASH_LEN],
    /// The covering allowance's index, from 0; or why the action needs an approval card.
    pub covered: core::result::Result<usize, Uncovered>,
}

/// The recipients of an action (rule 218): a send's `to`, `cc` and `bcc`, an event's `attendees` and a share's `with`.
fn recipients(action: &Map, kind: &str) -> Vec<Value> {
    let names: &[&str] = match kind {
        "send" => &["to", "cc", "bcc"],
        "event" => &["attendees"],
        "share" => &["with"],
        _ => &[],
    };
    names.iter().filter_map(|name| action.get(name).and_then(Value::as_array)).flatten().cloned().collect()
}

/// The first of rule 218's steps the allowance fails for the action, or `None` when it covers it.
fn failure(allowance: &Map, action: &Map, command: &str, uses: Uses) -> Option<Uncovered> {
    let text = |map: &Map, name: &str| map.get(name).and_then(Value::as_text).map(alloc::string::String::from);
    let kind = text(action, "kind").unwrap_or_default();
    if text(allowance, "command").as_deref() != Some(command)
        || text(allowance, "kind").as_deref() != Some(kind.as_str())
        || text(allowance, "connection") != text(action, "connection")
    {
        return Some(Uncovered::Command);
    }
    let target = match kind.as_str() {
        "app" => Some("tool"),
        "delete" => Some("what"),
        _ => None,
    };
    if target.is_some_and(|name| action.get(name) != allowance.get(name)) {
        return Some(Uncovered::Target);
    }
    let fields = action.get("fields").and_then(Value::as_array).unwrap_or_default();
    let held = |name: Option<&Value>, value: Option<&Value>| {
        fields.iter().filter_map(Value::as_map).any(|field| field.get("name") == name && field.get("value") == value)
    };
    let pinned = allowance.get("fields").and_then(Value::as_array).unwrap_or_default();
    if !pinned.iter().filter_map(Value::as_map).all(|field| held(field.get("name"), field.get("value"))) {
        return Some(Uncovered::Fields);
    }
    let reached = recipients(action, &kind);
    let listed = allowance.get("to").and_then(Value::as_array).unwrap_or_default();
    if !reached.iter().all(|recipient| listed.contains(recipient)) {
        return Some(Uncovered::Recipients);
    }
    if kind == "send" && action.contains("attachments") {
        return Some(Uncovered::Attachments);
    }
    let count = |name: &str| allowance.get(name).and_then(Value::as_int).and_then(|int| u64::try_from(int).ok()).unwrap_or(0);
    if uses.run >= count("perRun") {
        return Some(Uncovered::PerRun);
    }
    if uses.day >= count("perDay") {
        return Some(Uncovered::PerDay);
    }
    None
}

/// `used` as rule 218's step 3 reads it: one map of exactly `run` and `day` for each allowance, in their order.
fn uses_of(used: &Value, count: usize) -> Result<Vec<Uses>> {
    let entries = used.as_array().ok_or(Code::InvalidObject)?;
    invalid(entries.len() == count)?;
    entries
        .iter()
        .map(|entry| {
            let map = entry.as_map().ok_or(Code::InvalidObject)?;
            members(map, &["run", "day"], &[])?;
            invalid(is_int(map.get("run"), 0, MAX_INT) && is_int(map.get("day"), 0, MAX_INT))?;
            let read = |name: &str| map.get(name).and_then(Value::as_int).and_then(|int| u64::try_from(int).ok()).ok_or(Code::InvalidObject);
            Ok(Uses { run: read("run")?, day: read("day")? })
        })
        .collect()
}

/// Whether one of a routine's allowances covers an action (rule 218): the root intent checked as rule 70 says in the background role
/// (steps 1 to 8 and 10), then the allowances object it names, then the action, then `used`, then each allowance in order.
///
/// # Errors
/// Rule 70's codes for the intent, [`Code::WrongAudience`] for an intent that isn't a routine's; rule 48's for the allowances object and
/// [`Code::WrongAllow`] for one the intent doesn't name; rule 48's for the action and [`Code::WrongAccount`] for another account's;
/// [`Code::InvalidObject`] for `used` that isn't one map of `run` and `day` per allowance.
pub fn covers_routine_action(chain: &Chain, intent: &[u8], allowances: Option<&[u8]>, proposed: Proposed<'_>, now: u64) -> Result<Coverage> {
    // The routine's intent is the verifier's own record, taken from a device and checked then (rule 250).
    let (body, id, _) = verify::verify_intent_object(chain, intent, now, verify::Taken::Kept)?;
    if body.kind != IntentKind::Routine {
        return Err(Code::WrongAudience);
    }
    let decoded = object::decode(ObjectType::Intent, intent)?;
    let named = decoded.map.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(ALLOW)).and_then(Value::as_bytes);
    let kept = match (named, allowances) {
        (None, None) => None,
        (Some(named), Some(bytes)) => {
            let object = object::decode(ObjectType::Allowances, bytes)?;
            let held = object.map.get("holder").and_then(Value::as_text) == Some(ROUTINE_HOLDER);
            if object_id(bytes)?.as_slice() != named || !held {
                return Err(Code::WrongAllow);
            }
            if object.map.get("exp").and_then(Value::as_int).and_then(|exp| u64::try_from(exp).ok()).is_some_and(|exp| now >= exp) {
                return Err(Code::Expired);
            }
            Some(object)
        }
        (None, Some(_)) | (Some(_), None) => return Err(Code::WrongAllow),
    };
    let Proposed { action, command, used, started } = proposed;
    let action = object::decode(ObjectType::Action, action)?;
    if array_of::<HASH_LEN>(&action.map, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    let allow = kept.as_ref().and_then(|object| object.map.get(ALLOW)).and_then(Value::as_array).unwrap_or_default();
    let counts = uses_of(used, allow.len())?;
    let started = Started::from_name(started).ok_or(Code::InvalidObject)?;
    Ok(Coverage { intent: id, covered: covers(allow, &action.map, command, &counts, started)? })
}

/// Rule 218's steps, which hold whatever holds the allowances: none for work outside content started; otherwise the index of the first of
/// `allow` that covers the decoded `action` proposed by `command`, given the uses under each in `counts`, or the furthest step one failed at.
///
/// # Errors
/// [`Code::Internal`] for allowances that aren't checked maps, or counts of another length.
pub fn covers(allow: &[Value], action: &Map, command: &str, counts: &[Uses], started: Started) -> Result<core::result::Result<usize, Uncovered>> {
    if allow.len() != counts.len() {
        return Err(Code::Internal);
    }
    if started == Started::Outside {
        return Ok(Err(Uncovered::Outside));
    }
    if allow.is_empty() {
        return Ok(Err(Uncovered::None));
    }
    let mut furthest = Uncovered::Command;
    for (index, (allowance, uses)) in allow.iter().zip(counts).enumerate() {
        let allowance = allowance.as_map().ok_or(Code::Internal)?;
        match failure(allowance, action, command, *uses) {
            None => return Ok(Ok(index)),
            Some(why) => furthest = furthest.max(why),
        }
    }
    Ok(Err(furthest))
}
