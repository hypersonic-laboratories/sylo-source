//! The kinds of model app Sylo can use, and the one JSON call every probe and test makes. Nothing here knows of the window or the app's data folder.

use serde_json::Value;

use super::http::{self, Failure, Request, Waits, Within};

/// The longest the page's question "what is here" may take in all, however the apps answer: each step is cut to what is left of it.
pub const PROBE_LIMIT: std::time::Duration = std::time::Duration::from_secs(8);

/// The most a JSON answer of an app may hold.
const MAX_JSON: usize = 8 * 1024 * 1024;

/// The kinds of model app Sylo can use as its main model on this computer: the two it knows by name, and any other that speaks the OpenAI format.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum App {
    Ollama,
    LmStudio,
    OpenAi,
}

impl App {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "ollama" => Some(Self::Ollama),
            "lmstudio" => Some(Self::LmStudio),
            "openai" => Some(Self::OpenAi),
            _ => None,
        }
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Ollama => "ollama",
            Self::LmStudio => "lmstudio",
            Self::OpenAi => "openai",
        }
    }

    /// The port the app listens on unless the person changed it: none for an app Sylo doesn't know by name.
    pub const fn default_port(self) -> Option<u16> {
        match self {
            Self::Ollama => Some(11434),
            Self::LmStudio => Some(1234),
            Self::OpenAi => None,
        }
    }

    /// The route the app answers a chat on at `target`: its own, or under the typed prefix for an OpenAI app.
    pub fn chat_path(self, target: &super::target::Target) -> String {
        match self {
            Self::Ollama => String::from("/api/chat"),
            Self::LmStudio => String::from("/v1/chat/completions"),
            Self::OpenAi => target.path("/chat/completions"),
        }
    }
}

/// One call whose answer is JSON: its status and body (`Null` for an empty or unreadable one).
///
/// # Errors
/// `http::send`'s.
pub fn call_json(request: &Request<'_>, waits: Waits) -> Result<(u16, Value), Failure> {
    let response = http::send(request, waits)?;
    let status = response.status;
    let body = response.body.bytes(MAX_JSON).map_err(|error| if http::timed_out(&error) { Failure::Timeout } else { Failure::Bad })?;
    Ok((status, serde_json::from_slice(&body).unwrap_or(Value::Null)))
}

/// `call_json` within one overall deadline: the call and the reading of its answer both stop at it.
///
/// # Errors
/// `http::send`'s, and `Timeout` once the deadline has passed.
pub fn call_json_within(request: &Request<'_>, within: Within) -> Result<(u16, Value), Failure> {
    if within.deadline.passed() {
        return Err(Failure::Timeout);
    }
    let response = http::send(request, within.cut())?;
    let status = response.status;
    let body = response.body.bytes_until(MAX_JSON, within.deadline).map_err(|error| if http::timed_out(&error) { Failure::Timeout } else { Failure::Bad })?;
    Ok((status, serde_json::from_slice(&body).unwrap_or(Value::Null)))
}
