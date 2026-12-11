//! A call for the person's own model, forwarded to the app they chose (`choice`), on every system and for every caller: the agent of a Sylo that lives on this
//! computer (`home::model`, operation 13; home spec, rule 74) and this computer's own link. The caller names the kind of app it believes it is talking to; the
//! file is read afresh, and the call is sent to that target alone, never to a name, a redirect, a port the rule refuses (`target`) or the runtime's own, and
//! the app's answer is passed back as it streams.
//!
//! If the file now says another kind, nothing is sent (`changed`). What runs is what this computer tested, not what a caller says: a body that names another
//! model, or asks for more room than the test had, is not sent (`not_tested`), so no other device of the person can point this computer's app at a model it
//! never tried (an Ollama cloud model, whose prompts leave the computer, among them). A call lives as long as its caller: it ends when the caller hangs up and
//! at an overall deadline (`TOTAL`), closing the app's connection with it (`Cancel`). Nothing of a call is logged, and no frame or error carries an address.

use std::time::Duration;

use serde_json::Value;

use super::App;
use super::choice::{Choice, Files};
use super::http::{self, Body, Cancel, Failure, Request, Response};
use super::target::Endpoint;

/// How long each step of a call may take, no more than the edge's own for a local model (`LOCAL_LIMITS` in apps/edge/src/model/stream-fn.ts: 90 s to the
/// first token, 60 s between pieces): a cold load takes 10 to 30 seconds, and a big prompt more.
pub const LIVE: http::Waits = http::Waits { connect: Duration::from_secs(3), first_byte: Duration::from_secs(90), idle: Duration::from_secs(60) };
/// The longest a whole call may take, the edge's `totalMs` for a local model.
pub const TOTAL: Duration = Duration::from_secs(600);

/// Why a call was not sent, or the app gave no answer: the status and the code the caller is told. Nothing in it names an address.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Refused {
    pub status: u16,
    pub code: &'static str,
}

/// The app's answer, as it comes: only its type is passed on.
pub struct Passed {
    pub status: u16,
    pub content_type: Option<String>,
    pub body: Body,
}

const fn refused(status: u16, code: &'static str) -> Result<Passed, Refused> {
    Err(Refused { status, code })
}

/// Whether `body` asks for only what this computer tested: the chosen model, and for Ollama (whose request names its room, `options.num_ctx`) no more room
/// than the test had. A body that is not a JSON object, or names no model, is not one.
pub fn tested(choice: &Choice, body: &[u8]) -> bool {
    let Ok(value) = serde_json::from_slice::<Value>(body) else { return false };
    if value["model"].as_str() != Some(choice.model.as_str()) {
        return false;
    }
    match value["options"]["num_ctx"].as_u64() {
        Some(asked) => asked <= choice.context,
        None => value["options"].get("num_ctx").is_none(),
    }
}

/// Forwards `body` (a chat) to the chosen app and gives its answer to stream. `named` is the kind of app the caller means (`None` when it named none or one
/// that is not a kind), `runtime` the port the runtime listens on (0 while it does not), which is never a target. `cancel` ends the call, whoever fires it
/// (the bridge or the link, when the caller hangs up or `TOTAL` passes).
///
/// # Errors
/// `Refused`: `bad_request` (400), `not_set` (503, no choice, or a key the keystore no longer holds), `changed` and `not_tested` (409), `not_running` (503),
/// `timeout` (504), `bad_upstream` (502, an answer that is not one, or a redirect).
pub fn forward(files: &Files, named: Option<App>, body: &[u8], runtime: u16, waits: http::Waits, cancel: &Cancel) -> Result<Passed, Refused> {
    let Some(named) = named else { return refused(400, "bad_request") };
    if body.is_empty() {
        return refused(400, "bad_request");
    }
    let Some(choice) = files.read(runtime) else { return refused(503, "not_set") };
    if choice.app != named {
        return refused(409, "changed");
    }
    if !tested(&choice, body) {
        return refused(409, "not_tested");
    }
    let key = if choice.keyed {
        match files.key(&choice.target) {
            Some(key) => Some(key),
            None => return refused(503, "not_set"),
        }
    } else {
        None
    };
    let path = choice.app.chat_path(&choice.target);
    let at = Endpoint::keyed(&choice.target, key.as_ref().map(|key| key.as_str()));
    match http::send_with(&Request::post(at, &path, body), waits, Some(cancel)) {
        Ok(response) => passed(response),
        Err(Failure::Refused) => refused(503, "not_running"),
        Err(Failure::Timeout) => refused(504, "timeout"),
        Err(Failure::Bad) => refused(502, "bad_upstream"),
    }
}

/// The app's answer, as it comes. Only its type is passed on; a redirect is never followed or passed, since the caller's own fetch might.
fn passed(response: Response) -> Result<Passed, Refused> {
    if (300..400).contains(&response.status) {
        return refused(502, "bad_upstream");
    }
    let content_type = response.header("content-type").map(str::to_owned);
    Ok(Passed { status: response.status, content_type, body: response.body })
}

#[cfg(test)]
mod tests;
