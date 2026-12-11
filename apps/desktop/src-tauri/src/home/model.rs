//! The person's own model app on this computer, as the runtime reaches it through the bridge (`POST /model`, operation 13; home spec, rule 74).
//!
//! The window writes the choice (`local_model::choice`: which kind of app, where it is, which model and how much room for a long chat this computer's test of
//! exactly that proved) and removes it when the person forgets it. Each call reads that file afresh, so a change applies to the next call and nothing is
//! cached. The call is forwarded by `local_model::forward`, the same code this computer's link uses: to the chosen target alone (the loopback, or an IP
//! literal on a private network the person typed here), never to a name, a redirect or the runtime's own port, and the app's answer is passed back as it
//! streams. The runtime names the kind of app it believes it is talking to (`x-local-app`: `ollama`, `lmstudio` or `openai`); if the file now says another,
//! nothing is sent (`changed`). What runs is what this computer tested, not what a frame says (`not_tested`). A call lives as long as its caller: it ends
//! when the runtime hangs up and at an overall deadline (`TOTAL`), closing the app's connection with it. Nothing of a call but its operation number is logged.

use super::operations::{Answered, Call, Reply, Streamed};
use crate::local_model::App;
use crate::local_model::choice::Files;
use crate::local_model::http::{self, Cancel};

pub use crate::local_model::forward::{LIVE, TOTAL};

/// The header that names the kind of app the runtime means.
const APP_HEADER: &str = "x-local-app";

/// Forwards `call` (operation 13) to the chosen app and streams its answer. `files` is where this computer keeps the choice, `runtime` the port the runtime
/// listens on (0 while it does not), which is never a target. `cancel` ends the call, whoever fires it (the bridge, when the runtime hangs up or `TOTAL`
/// passes).
pub fn forward(call: &Call<'_>, files: &Files, runtime: u16, waits: http::Waits, cancel: &Cancel) -> Answered {
    let named = call.headers.iter().find(|(name, _)| name == APP_HEADER).and_then(|(_, value)| App::parse(value));
    match crate::local_model::forward::forward(files, named, call.body, runtime, waits, cancel) {
        Ok(passed) => {
            let headers = passed.content_type.map(|kind| (String::from("content-type"), kind)).into_iter().collect();
            Answered::Stream(Streamed { status: passed.status, headers, body: Box::new(passed.body) })
        }
        Err(refused) => Answered::Whole(Reply::error(refused.status, refused.code)),
    }
}

#[cfg(test)]
mod tests;
