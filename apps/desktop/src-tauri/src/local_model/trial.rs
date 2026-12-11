//! The test of a model before it becomes Sylo's: one real, streamed conversation with one tool. The model is asked to look a word up with the tool,
//! it is handed the tool's answer, and it must say the word back. That proves what Sylo needs of a main model (it calls a tool and reads the answer)
//! at the room for chat the person is about to ask for, and it measures how long the first words take and how fast it writes. Ollama is asked on its
//! own chat route with `num_ctx`, and what it really granted is read from `/api/ps`; LM Studio is made to load the model with the room if it holds less.
//! An app that speaks only the OpenAI format (`App::OpenAi`, at an address the person typed) is asked on its chat route with the same tool, and where it does
//! not report the room it gives a request (vLLM's `max_model_len`, llama.cpp's `n_ctx`) a second call fills that room with about as much text as the chat will
//! hold, which also times what a long chat will cost. Only codes, counts and durations leave this module; no model name, prompt or word is logged.
//!
//! A test that passes (or is only too slow to talk with) is remembered here, in memory, for ten minutes, with the exact app, address, model and room it was
//! for (`was_tested`): the choice (`commands`) is written for nothing else, so a model nobody tried on this computer is never one it uses.

use std::io::{BufRead, BufReader};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::http::{self, Deadline, Failure, Request, Waits, Within};
use super::probe;
use super::target::{Endpoint, Target};
use super::{App, PROBE_LIMIT, call_json};

/// The whole test's limit.
pub const LIMIT: Duration = Duration::from_secs(120);
/// First words later than this, or writing slower than `MIN_TOKENS_PER_SECOND`, make a model too slow to talk with.
const SLOWEST_FIRST_WORDS_MS: u64 = 60_000;
const MIN_TOKENS_PER_SECOND: f64 = 3.0;
/// The most a reply may write: a model that thinks past it has not answered a question this small.
const MAX_TOKENS: u64 = 2048;
/// The longest silence between two pieces of a streamed reply.
const IDLE: Duration = Duration::from_secs(60);
const TOOL: &str = "lookup_word";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Passed,
    TooSlow,
    NoTool,
    ContextShort,
    NotRunning,
    ModelMissing,
    Failed,
}

impl Verdict {
    pub const fn word(self) -> &'static str {
        match self {
            Self::Passed => "passed",
            Self::TooSlow => "too_slow",
            Self::NoTool => "no_tool",
            Self::ContextShort => "context_short",
            Self::NotRunning => "not_running",
            Self::ModelMissing => "model_missing",
            Self::Failed => "failed",
        }
    }
}

/// What the test found out.
#[derive(Clone, Debug, PartialEq)]
pub struct Outcome {
    pub verdict: Verdict,
    pub first_words_ms: Option<u64>,
    pub tokens_per_second: Option<f64>,
    pub used_tool: Option<bool>,
    pub context: Option<u64>,
    pub better_pick: Option<String>,
}

impl Outcome {
    const fn of(verdict: Verdict) -> Self {
        Self { verdict, first_words_ms: None, tokens_per_second: None, used_tool: None, context: None, better_pick: None }
    }

    pub fn to_json(&self) -> Value {
        let mut out = json!({ "ok": true, "verdict": self.verdict.word() });
        if let Some(ms) = self.first_words_ms {
            out["firstWordsMs"] = json!(ms);
        }
        if let Some(rate) = self.tokens_per_second {
            out["tokensPerSecond"] = json!((rate * 10.0).round() / 10.0);
        }
        if let Some(used) = self.used_tool {
            out["usedTool"] = json!(used);
        }
        if let Some(context) = self.context {
            out["context"] = json!(context);
        }
        if let Some(pick) = &self.better_pick {
            out["betterPick"] = json!(pick);
        }
        out
    }
}

/// What to test: `model` of `app` at `target` (with `key` when the app asks for one), with room for `context` tokens of chat. `memory` is this computer's, for
/// judging a smaller pick (0 where the app is not on this computer: what fits is its owner's business).
#[derive(Clone)]
pub struct Ask<'a> {
    pub app: App,
    pub target: Target,
    pub key: Option<&'a str>,
    pub model: &'a str,
    pub context: u64,
    pub memory: u64,
}

/// Says whether there is a key, never what it is: a `{:?}` of an ask is safe to log.
impl std::fmt::Debug for Ask<'_> {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Ask")
            .field("app", &self.app)
            .field("target", &self.target)
            .field("keyed", &self.key.is_some())
            .field("model", &self.model)
            .field("context", &self.context)
            .field("memory", &self.memory)
            .finish()
    }
}

impl Ask<'_> {
    fn endpoint(&self) -> Endpoint<'_> {
        Endpoint::keyed(&self.target, self.key)
    }
}

/// Runs the test within `limit`.
pub fn run(ask: &Ask<'_>, limit: Duration) -> Outcome {
    let deadline = Deadline::after(limit);
    let word = fresh_word();
    // Ollama's and LM Studio's routes are at the address's root.
    let root = ask.target.root();
    let at = Endpoint::keyed(&root, ask.key);
    let mut outcome = match ask.app {
        App::Ollama => script(&Ollama { at, model: ask.model, context: ask.context }, &word, ask.context, deadline),
        App::LmStudio => match studio_ready(ask, at, deadline) {
            Ok(granted) if granted < ask.context => Outcome { context: Some(granted), ..Outcome::of(Verdict::ContextShort) },
            Ok(granted) => {
                let mut outcome = script(&Studio { at, path: App::LmStudio.chat_path(&root), model: ask.model }, &word, ask.context, deadline);
                outcome.context.get_or_insert(granted);
                outcome
            }
            Err(stop) => stop,
        },
        App::OpenAi => openai_test(ask, &word, deadline),
    };
    if outcome.verdict == Verdict::TooSlow {
        outcome.better_pick = smaller_pick(ask);
    }
    if matches!(outcome.verdict, Verdict::Passed | Verdict::TooSlow) {
        remember(ask);
    }
    outcome
}

/// How long a test is remembered, and how many are.
const REMEMBER_FOR: Duration = Duration::from_secs(600);
const REMEMBER_MOST: usize = 32;

struct Tried {
    app: App,
    target: Target,
    model: String,
    context: u64,
    at: Instant,
}

static TRIED: Mutex<Vec<Tried>> = Mutex::new(Vec::new());

fn remember(ask: &Ask<'_>) {
    let mut tried = TRIED.lock().unwrap_or_else(PoisonError::into_inner);
    tried.retain(|each| each.at.elapsed() < REMEMBER_FOR && !same(each, ask.app, &ask.target, ask.model, ask.context));
    if tried.len() >= REMEMBER_MOST {
        tried.remove(0);
    }
    tried.push(Tried { app: ask.app, target: ask.target.clone(), model: ask.model.to_owned(), context: ask.context, at: Instant::now() });
}

fn same(tried: &Tried, app: App, target: &Target, model: &str, context: u64) -> bool {
    tried.app == app && &tried.target == target && tried.model == model && tried.context == context
}

/// Records `ask` as a test that passed, for a test of the code that reads the record.
#[cfg(test)]
pub fn remember_for_tests(ask: &Ask<'_>) {
    remember(ask);
}

/// Whether this computer ran the test of exactly this model of this app at this address with exactly this room, and it passed (or was only too slow to talk
/// with), in the last ten minutes. The only way a choice is ever written.
pub fn was_tested(app: App, target: &Target, model: &str, context: u64) -> bool {
    let tried = TRIED.lock().unwrap_or_else(PoisonError::into_inner);
    tried.iter().any(|each| each.at.elapsed() < REMEMBER_FOR && same(each, app, target, model, context))
}

/// A plain word the model can not know before it asks the tool. One word, with no number or hyphen to drop: a small model hands a word back
/// whole but trims "cedar-4242" to "cedar", which would fail a model that did use the tool.
fn fresh_word() -> String {
    const WORDS: [&str; 48] = [
        "cedar", "maple", "river", "amber", "flint", "harbor", "willow", "copper", "lantern", "meadow", "pebble", "thistle", "juniper", "saffron", "quartz",
        "marble", "orchid", "falcon", "garnet", "hazel", "indigo", "jasmine", "kestrel", "lagoon", "mosaic", "nectar", "olive", "plume", "quiver", "ripple",
        "sorrel", "tundra", "umber", "velvet", "walnut", "yarrow", "zephyr", "anchor", "bramble", "cobalt", "dune", "ember", "fennel", "glacier", "heron",
        "ivory", "juno", "kelp",
    ];
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.subsec_nanos());
    WORDS[(nanos / 8) as usize % WORDS.len()].to_owned()
}

/// A short question's waits, with at most `PROBE_LIMIT` for all of them.
fn quick() -> Within {
    Within::new(Waits::QUICK, Deadline::after(PROBE_LIMIT))
}

/// The largest probed model smaller than the one tried, which fits and uses tools.
fn smaller_pick(ask: &Ask<'_>) -> Option<String> {
    let report = match ask.app {
        App::Ollama => probe::ollama(ask.endpoint(), ask.memory, quick()),
        App::LmStudio => probe::lmstudio(ask.endpoint(), ask.memory, quick()),
        // The list says nothing of sizes, so no model is known to be smaller.
        App::OpenAi => return None,
    }?;
    let tried = report.models.iter().find(|model| model.id == ask.model)?.size;
    report.models.iter().filter(|model| model.size > 0 && model.size < tried).max_by_key(|model| model.size).map(|model| model.id.clone())
}

/// One reply of the model.
#[derive(Debug, Default)]
struct Turn {
    text: String,
    calls: Vec<Call>,
    first_ms: Option<u64>,
    tokens: u64,
    /// Seconds the model spent writing, as it or the stream tells.
    writing: f64,
}

#[derive(Clone, Debug)]
struct Call {
    id: String,
    name: String,
    arguments: Value,
}

/// Why a turn gave no reply.
#[derive(Debug)]
enum Trouble {
    Status(u16, String),
    Net(Failure),
    Late,
}

impl Trouble {
    fn verdict(&self) -> Verdict {
        match self {
            Self::Status(404, _) => Verdict::ModelMissing,
            // An app started without tool use says so in its own words: Ollama "does not support tools", vLLM "--enable-auto-tool-choice", llama.cpp "--jinja".
            Self::Status(400 | 422 | 500 | 501, message) if message.contains("tool") || message.contains("jinja") => Verdict::NoTool,
            Self::Status(..) | Self::Net(Failure::Bad) => Verdict::Failed,
            Self::Net(Failure::Refused) => Verdict::NotRunning,
            Self::Net(Failure::Timeout) | Self::Late => Verdict::TooSlow,
        }
    }
}

/// One app's way of having a conversation with a tool.
trait Talk {
    fn turn(&self, messages: &[Value], deadline: Deadline) -> Result<Turn, Trouble>;
    fn assistant(&self, turn: &Turn) -> Value;
    fn tool_result(&self, call: &Call, word: &str) -> Value;
    /// The room the app granted for the chat, once the model is loaded and has been asked.
    fn granted(&self) -> Option<u64>;
}

/// The conversation: ask, tool call, tool answer, final text.
fn script(talk: &dyn Talk, word: &str, asked: u64, deadline: Deadline) -> Outcome {
    let mut messages = vec![json!({
        "role": "user",
        "content": format!("Use the {TOOL} tool to look up today's word, then reply with that word and nothing else."),
    })];
    let first = match talk.turn(&messages, deadline) {
        Ok(turn) => turn,
        Err(trouble) => return Outcome::of(trouble.verdict()),
    };
    let granted = talk.granted();
    let mut outcome = Outcome { context: granted, ..Outcome::of(Verdict::Passed) };
    if granted.is_some_and(|granted| granted < asked) {
        outcome.verdict = Verdict::ContextShort;
        return outcome;
    }
    let Some(call) = first.calls.iter().find(|call| call.name == TOOL).or_else(|| first.calls.first()).cloned() else {
        outcome.verdict = Verdict::NoTool;
        outcome.used_tool = Some(false);
        return outcome;
    };
    outcome.used_tool = Some(true);
    messages.push(talk.assistant(&first));
    messages.push(talk.tool_result(&call, word));
    let last = match talk.turn(&messages, deadline) {
        Ok(turn) => turn,
        Err(trouble) => {
            outcome.verdict = trouble.verdict();
            return outcome;
        }
    };
    outcome.first_words_ms = last.first_ms;
    // The reply that wrote the most tells the speed best; a one-word reply is too short to time.
    let timed = if last.tokens >= first.tokens { &last } else { &first };
    if timed.tokens >= 8 && timed.writing > 0.0 {
        outcome.tokens_per_second = Some(timed.tokens as f64 / timed.writing);
    }
    if !last.text.to_lowercase().contains(&word.to_lowercase()) {
        outcome.verdict = Verdict::Failed;
    } else if outcome.first_words_ms.is_some_and(|ms| ms > SLOWEST_FIRST_WORDS_MS) || outcome.tokens_per_second.is_some_and(|rate| rate < MIN_TOKENS_PER_SECOND)
    {
        outcome.verdict = Verdict::TooSlow;
    }
    outcome
}

fn waits_for(deadline: Deadline) -> Waits {
    Waits {
        connect: Duration::from_secs(1),
        first_byte: deadline.left().max(Duration::from_millis(1)),
        idle: IDLE.min(deadline.left()).max(Duration::from_millis(1)),
    }
}

/// Sends a streamed chat and reads its status; an error status becomes a trouble carrying the app's message.
fn open(at: Endpoint<'_>, path: &str, body: &Value, deadline: Deadline) -> Result<http::Response, Trouble> {
    let bytes = body.to_string();
    let response = http::send(&Request::post(at, path, bytes.as_bytes()), waits_for(deadline)).map_err(Trouble::Net)?;
    if response.status == 200 {
        return Ok(response);
    }
    let status = response.status;
    let text = response.body.bytes(16 * 1024).ok().and_then(|body| serde_json::from_slice::<Value>(&body).ok()).unwrap_or(Value::Null);
    let message = text["error"].as_str().or_else(|| text["error"]["message"].as_str()).unwrap_or_default().to_lowercase();
    Err(Trouble::Status(status, message))
}

fn elapsed_ms(since: Instant) -> u64 {
    u64::try_from(since.elapsed().as_millis()).unwrap_or(u64::MAX)
}

fn read_error(error: &std::io::Error) -> Trouble {
    if http::timed_out(error) { Trouble::Net(Failure::Timeout) } else { Trouble::Net(Failure::Bad) }
}

struct Ollama<'a> {
    at: Endpoint<'a>,
    model: &'a str,
    context: u64,
}

fn tool_spec() -> Value {
    json!([{
        "type": "function",
        "function": {
            "name": TOOL,
            "description": "Looks up today's word.",
            "parameters": { "type": "object", "properties": {}, "required": [] },
        },
    }])
}

impl Talk for Ollama<'_> {
    fn turn(&self, messages: &[Value], deadline: Deadline) -> Result<Turn, Trouble> {
        let body = json!({
            "model": self.model,
            "messages": messages,
            "tools": tool_spec(),
            "stream": true,
            "options": { "num_ctx": self.context, "num_predict": MAX_TOKENS, "temperature": 0 },
        });
        let began = Instant::now();
        let response = open(self.at, "/api/chat", &body, deadline)?;
        let mut turn = Turn::default();
        for line in BufReader::new(response.body).lines() {
            if deadline.passed() {
                return Err(Trouble::Late);
            }
            let line = line.map_err(|error| read_error(&error))?;
            let Ok(piece) = serde_json::from_str::<Value>(&line) else { continue };
            if let Some(error) = piece["error"].as_str() {
                return Err(Trouble::Status(500, error.to_lowercase()));
            }
            let message = &piece["message"];
            let content = message["content"].as_str().unwrap_or_default();
            let thinking = message["thinking"].as_str().unwrap_or_default();
            let calls = message["tool_calls"].as_array();
            if turn.first_ms.is_none() && (!content.is_empty() || !thinking.is_empty() || calls.is_some_and(|calls| !calls.is_empty())) {
                turn.first_ms = Some(elapsed_ms(began));
            }
            turn.text.push_str(content);
            for call in calls.into_iter().flatten() {
                turn.calls.push(Call {
                    id: call["id"].as_str().unwrap_or_default().to_owned(),
                    name: call["function"]["name"].as_str().unwrap_or_default().to_owned(),
                    arguments: call["function"]["arguments"].clone(),
                });
            }
            if piece["done"].as_bool() == Some(true) {
                turn.tokens = piece["eval_count"].as_u64().unwrap_or(0);
                turn.writing = piece["eval_duration"].as_f64().unwrap_or(0.0) / 1e9;
                return Ok(turn);
            }
        }
        // The stream ended without its last piece: whatever was said stands, with no timing.
        Ok(turn)
    }

    fn assistant(&self, turn: &Turn) -> Value {
        let calls: Vec<Value> = turn.calls.iter().map(|call| json!({ "function": { "name": call.name, "arguments": call.arguments } })).collect();
        json!({ "role": "assistant", "content": turn.text, "tool_calls": calls })
    }

    fn tool_result(&self, call: &Call, word: &str) -> Value {
        json!({ "role": "tool", "tool_name": call.name, "content": word })
    }

    fn granted(&self) -> Option<u64> {
        let (status, ps) = call_json(&Request::get(self.at, "/api/ps"), Waits::QUICK).ok()?;
        if status != 200 {
            return None;
        }
        let loaded = ps["models"].as_array()?.iter().find(|model| model["name"] == self.model || model["model"] == self.model)?;
        loaded["context_length"].as_u64()
    }
}

/// A chat on an OpenAI-format route: LM Studio's, or a typed address's.
struct Studio<'a> {
    at: Endpoint<'a>,
    path: String,
    model: &'a str,
}

impl Talk for Studio<'_> {
    fn turn(&self, messages: &[Value], deadline: Deadline) -> Result<Turn, Trouble> {
        let body = json!({
            "model": self.model,
            "messages": messages,
            "tools": tool_spec(),
            "stream": true,
            "stream_options": { "include_usage": true },
            "max_tokens": MAX_TOKENS,
            "temperature": 0,
        });
        let began = Instant::now();
        let response = open(self.at, &self.path, &body, deadline)?;
        let (mut turn, mut pieces, mut first_at, mut last_at) = (Turn::default(), 0_u64, None::<Instant>, Instant::now());
        for line in BufReader::new(response.body).lines() {
            if deadline.passed() {
                return Err(Trouble::Late);
            }
            let line = line.map_err(|error| read_error(&error))?;
            let Some(data) = line.strip_prefix("data:").map(str::trim) else { continue };
            if data == "[DONE]" {
                break;
            }
            let Ok(piece) = serde_json::from_str::<Value>(data) else { continue };
            if piece["error"].is_object() {
                return Err(Trouble::Status(500, piece["error"]["message"].as_str().unwrap_or_default().to_lowercase()));
            }
            if let Some(used) = piece["usage"]["completion_tokens"].as_u64() {
                turn.tokens = used;
            }
            let delta = &piece["choices"][0]["delta"];
            let content = delta["content"].as_str().unwrap_or_default();
            let thinking = delta["reasoning_content"].as_str().unwrap_or_default();
            let calls = delta["tool_calls"].as_array();
            if content.is_empty() && thinking.is_empty() && calls.is_none() {
                continue;
            }
            let now = Instant::now();
            if turn.first_ms.is_none() {
                turn.first_ms = Some(elapsed_ms(began));
                first_at = Some(now);
            }
            last_at = now;
            pieces += 1;
            turn.text.push_str(content);
            for call in calls.into_iter().flatten() {
                let index = call["index"].as_u64().map_or(0, |index| index as usize);
                while turn.calls.len() <= index {
                    turn.calls.push(Call { id: String::new(), name: String::new(), arguments: json!("") });
                }
                let slot = &mut turn.calls[index];
                if let Some(id) = call["id"].as_str() {
                    slot.id = id.to_owned();
                }
                if let Some(name) = call["function"]["name"].as_str() {
                    slot.name.push_str(name);
                }
                if let Some(part) = call["function"]["arguments"].as_str() {
                    slot.arguments = json!(format!("{}{part}", slot.arguments.as_str().unwrap_or_default()));
                }
            }
        }
        if turn.tokens == 0 {
            turn.tokens = pieces;
        }
        turn.writing = first_at.map_or(0.0, |first| last_at.duration_since(first).as_secs_f64());
        Ok(turn)
    }

    fn assistant(&self, turn: &Turn) -> Value {
        let calls: Vec<Value> = turn
            .calls
            .iter()
            .enumerate()
            .map(|(index, call)| {
                let id = if call.id.is_empty() { format!("call_{index}") } else { call.id.clone() };
                let arguments = if call.arguments.as_str().is_some_and(|text| !text.is_empty()) { call.arguments.clone() } else { json!("{}") };
                json!({ "id": id, "type": "function", "function": { "name": call.name, "arguments": arguments } })
            })
            .collect();
        json!({ "role": "assistant", "content": turn.text, "tool_calls": calls })
    }

    fn tool_result(&self, call: &Call, word: &str) -> Value {
        let id = if call.id.is_empty() { String::from("call_0") } else { call.id.clone() };
        json!({ "role": "tool", "tool_call_id": id, "content": word })
    }

    fn granted(&self) -> Option<u64> {
        None
    }
}

/// LM Studio: the model is there, and loaded with room for `ask.context` if it can be. Gives the room it holds, or the outcome that stops the test.
fn studio_ready(ask: &Ask<'_>, at: Endpoint<'_>, deadline: Deadline) -> Result<u64, Outcome> {
    let stop = |trouble: Trouble| Outcome::of(trouble.verdict());
    let (status, list) = call_json(&Request::get(at, "/api/v1/models"), Waits::QUICK).map_err(|failure| stop(Trouble::Net(failure)))?;
    if status == 404 {
        return studio_ready_older(ask, at);
    }
    let found = list["models"].as_array().and_then(|models| models.iter().find(|model| model["key"] == ask.model)).ok_or(Outcome::of(Verdict::ModelMissing))?;
    let instances: Vec<&Value> = found["loaded_instances"].as_array().into_iter().flatten().collect();
    let held = instances.iter().filter_map(|instance| instance["config"]["context_length"].as_u64()).max();
    if let Some(held) = held.filter(|held| *held >= ask.context) {
        return Ok(held);
    }
    // Loaded with less room than asked (or not loaded): load it again with the room, or as much as the model can take.
    let wanted = found["max_context_length"].as_u64().map_or(ask.context, |max| max.min(ask.context));
    for instance in instances {
        let Some(id) = instance["id"].as_str() else { continue };
        let body = json!({ "instance_id": id }).to_string();
        let _ = call_json(&Request::post(at, "/api/v1/models/unload", body.as_bytes()), waits_for(deadline));
    }
    let body = json!({ "model": ask.model, "context_length": wanted, "echo_load_config": true }).to_string();
    match call_json(&Request::post(at, "/api/v1/models/load", body.as_bytes()), waits_for(deadline)) {
        Ok((200, loaded)) => Ok(loaded["load_config"]["context_length"].as_u64().unwrap_or(wanted)),
        Ok((404, _)) => Err(Outcome::of(Verdict::ModelMissing)),
        Ok(_) => Err(Outcome::of(Verdict::Failed)),
        Err(failure) => Err(stop(Trouble::Net(failure))),
    }
}

/// An LM Studio that only has the older list cannot be told to load a model with room: what it holds is what there is.
fn studio_ready_older(ask: &Ask<'_>, at: Endpoint<'_>) -> Result<u64, Outcome> {
    let (status, list) = call_json(&Request::get(at, "/api/v0/models"), Waits::QUICK).map_err(|failure| Outcome::of(Trouble::Net(failure).verdict()))?;
    let found = (status == 200).then(|| list["data"].as_array().and_then(|models| models.iter().find(|model| model["id"] == ask.model))).flatten();
    let found = found.ok_or(Outcome::of(Verdict::ModelMissing))?;
    match (found["state"].as_str(), found["loaded_context_length"].as_u64()) {
        (Some("loaded"), Some(held)) if held >= ask.context => Ok(held),
        (_, held) => Err(Outcome { context: held, ..Outcome::of(Verdict::ContextShort) }),
    }
}

/// The most text the room check sends, in words (about a token each): what a request this test can vouch for may hold.
const ROOM_CHECK_MOST: u64 = 131_072;
/// Room a reply and the framing take beside the filler.
const ROOM_SLACK: u64 = 2048;

/// An app that speaks the OpenAI format: is the model listed, does the room the app reports hold the chat, does it use a tool and read the answer, and where it
/// reports no room, does a request that fills it go through.
fn openai_test(ask: &Ask<'_>, word: &str, deadline: Deadline) -> Outcome {
    let at = ask.endpoint();
    let Some((report, _)) = probe::openai(at, quick()) else { return Outcome::of(Verdict::NotRunning) };
    let Some(listed) = report.models.iter().find(|model| model.id == ask.model) else { return Outcome::of(Verdict::ModelMissing) };
    let reported = listed.max_context;
    if let Some(room) = reported.filter(|room| *room < ask.context) {
        return Outcome { context: Some(room), ..Outcome::of(Verdict::ContextShort) };
    }
    let path = App::OpenAi.chat_path(&ask.target);
    let mut outcome = script(&Studio { at, path: path.clone(), model: ask.model }, word, ask.context, deadline);
    if outcome.verdict != Verdict::Passed {
        return outcome;
    }
    if let Some(room) = reported {
        outcome.context.get_or_insert(room);
        return outcome;
    }
    match room_check(at, &path, ask, deadline) {
        Ok(room) => outcome.context = Some(room),
        Err(stop) => {
            outcome.verdict = stop.verdict;
            outcome.context = stop.context;
        }
    }
    outcome
}

/// One call with about as much text as the chat will hold and one token asked back: the room it proves, or the verdict that ends the test.
fn room_check(at: Endpoint<'_>, path: &str, ask: &Ask<'_>, deadline: Deadline) -> Result<u64, Outcome> {
    const WORDS: [&str; 32] = [
        "the", "of", "and", "to", "in", "is", "it", "that", "for", "was", "on", "are", "with", "as", "his", "they", "be", "at", "one", "have", "this", "from",
        "or", "had", "by", "not", "but", "what", "all", "were", "we", "when",
    ];
    let proved = ask.context.min(ROOM_CHECK_MOST);
    let count = usize::try_from(proved.saturating_sub(ROOM_SLACK).max(512)).unwrap_or(512);
    let mut filler = String::with_capacity(count * 5);
    for index in 0..count {
        filler.push_str(WORDS[index % WORDS.len()]);
        filler.push(' ');
    }
    let body = json!({
        "model": ask.model,
        "messages": [{ "role": "user", "content": format!("{filler}\n\nSay ok.") }],
        "max_tokens": 1,
        "temperature": 0,
        "stream": false,
    })
    .to_string();
    let response =
        http::send(&Request::post(at, path, body.as_bytes()), waits_for(deadline)).map_err(|failure| Outcome::of(Trouble::Net(failure).verdict()))?;
    let status = response.status;
    let text = response.body.bytes_until(1024 * 1024, deadline).map_err(|error| Outcome::of(read_error(&error).verdict()))?;
    if status == 200 {
        // Short of the room asked for, which this check cannot reach, the room is only what it proved.
        return if proved < ask.context { Err(Outcome { context: Some(proved), ..Outcome::of(Verdict::ContextShort) }) } else { Ok(proved) };
    }
    let said = serde_json::from_slice::<Value>(&text).unwrap_or(Value::Null);
    let message = said["error"].as_str().or_else(|| said["error"]["message"].as_str()).or_else(|| said["message"].as_str()).unwrap_or_default().to_lowercase();
    let names_room = ["context", "n_ctx", "too many tokens", "too long", "exceeds", "token limit", "maximum input"].iter().any(|clue| message.contains(clue));
    if matches!(status, 400 | 413 | 422 | 500) && names_room {
        return Err(Outcome { context: said["error"]["n_ctx"].as_u64(), ..Outcome::of(Verdict::ContextShort) });
    }
    Err(Outcome::of(Verdict::Failed))
}

#[cfg(test)]
mod tests;
