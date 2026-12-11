//! A coding program's step (crypto objects spec, rules 225 and 226): the `code` action's members. The step is the person's yes to an answer
//! to a question before a tool, to words for a run or a session, or to a new run; the person's Sylo carries out exactly what the object says,
//! once, and no envelope, allowance or pre-approval covers it.

use crate::cbor::{Map, Value};
use crate::check::{invalid, is_bytes, is_text};
use crate::error::{Code, Result};

/// The action kind of a coding program's step (rule 225).
pub const KIND: &str = "code";
/// The members a code action has besides those every action has, whatever its step.
pub const REQUIRED: [&str; 3] = ["step", "program", "folder"];
/// The members a code action may have, each of one step or more.
pub const OPTIONAL: [&str; 8] = ["target", "request", "tool", "input", "hash", "text", "mode", "model"];

fn one_of(value: Option<&Value>, names: &[&str]) -> bool {
    value.and_then(Value::as_text).is_some_and(|text| names.contains(&text))
}

/// Rule 225's members, once rule 75's members and the code action's own names are known to be there: those of its step, and no other.
pub(crate) fn check_code(body: &Map) -> Result<()> {
    invalid(one_of(body.get("program"), &["claude-code"]))?;
    invalid(is_text(body.get("folder"), 1, 1024))?;
    let step = body.get("step").and_then(Value::as_text).ok_or(Code::InvalidObject)?;
    let (needed, allowed): (&[&str], &[&str]) = match step {
        "allow" => (&["target", "request", "tool", "input", "hash"], &[]),
        "send" => (&["target", "text"], &[]),
        "start" => (&["text", "mode"], &["model"]),
        _ => return Err(Code::InvalidObject),
    };
    invalid(needed.iter().all(|name| body.contains(name)))?;
    invalid(OPTIONAL.iter().all(|name| !body.contains(name) || needed.contains(name) || allowed.contains(name)))?;
    invalid(body.get("target").is_none_or(|_| is_text(body.get("target"), 1, 64)))?;
    invalid(body.get("request").is_none_or(|_| is_bytes(body.get("request"), 16)))?;
    invalid(body.get("tool").is_none_or(|_| is_text(body.get("tool"), 1, 64)))?;
    invalid(body.get("input").is_none_or(|_| is_text(body.get("input"), 1, 8000)))?;
    invalid(body.get("hash").is_none_or(|_| is_bytes(body.get("hash"), 32)))?;
    invalid(body.get("text").is_none_or(|_| is_text(body.get("text"), 1, 12_000)))?;
    invalid(body.get("mode").is_none_or(|_| one_of(body.get("mode"), &["default", "acceptEdits"])))?;
    invalid(body.get("model").is_none_or(|_| one_of(body.get("model"), &["opus", "sonnet", "haiku"])))
}
