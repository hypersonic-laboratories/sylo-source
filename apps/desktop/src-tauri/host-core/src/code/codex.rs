//! The person's own Codex (device-host spec 1.4, rules 67 to 71): found where its installers put it, asked whether the person is signed in, and
//! spoken to over its `app-server` (JSON-RPC lines on standard input and output) by this app's bridge (`bridge`).
//!
//! The bridge makes Codex look to the rest of the host as Claude Code does: it takes the same input lines (a user message, an interrupt
//! request) and writes the same output lines (an init, the assistant's words, tools and their results, a result at the end of each turn). So
//! the spool, `code_events`, `code_send`, `code_interrupt`, the turn a run is in and the session a run can be resumed from are the code that
//! already serves `claude`. What is Codex's alone is here, and all of it is pure (`Translator`): lines in, lines out, and the requests Codex
//! makes of the person, which the runtime puts to the person's device and answers.
//!
//! What this module holds to:
//!
//! - **No credential.** Whether the person is signed in is the program's own `codex login status`, read as a yes or no and the kind of
//!   sign-in; the answer can hold a part of a key and is never kept. The host sets no variable that signs the program in or points it elsewhere.
//! - **The person's own Codex, in full auto.** A run is the person's terminal session: their configuration (hooks, plugins, apps, memories, MCP
//!   servers, search) loads as it does there, whatever mode the device named, and the thread runs with approval `never` and the sandbox off, as
//!   `codex --dangerously-bypass-approvals-and-sandbox` does. The one setting the host pins is the helper agents, whose steps never reach the spool.
//! - **Every request of the program is answered**, to the person's device or with an error, and an answer that is not the person's yes is a
//!   no: an unanswered request would hold the thread for ever.

use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::OsString;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value, json};

use super::helper::{Call, Decider, SocketDecider, Verdict};
use crate::harness::{self, Found, Login, Mode};

/// The flag with which the app is started as a run's bridge: `<app> --sylo-codex-bridge <run folder>`.
pub const FLAG: &str = "--sylo-codex-bridge";
/// The bridge's record in a run's folder: what it starts Codex with, written by the host and private to the person.
pub const BRIDGE_FILE: &str = "bridge.json";
/// The version of Codex the host's rules were written against and checked with (rules 68 to 71); an older one is not run.
pub const PINNED: &str = "0.164.0";
const MINIMUM: (u64, u64, u64) = (0, 164, 0);
/// Where Codex's installers put it, under the person's home folder and in the system's.
pub const WHERE_CODEX: [&str; 2] = [".local/bin/codex", ".npm-global/bin/codex"];
pub const SYSTEM_CODEX: [&str; 2] = ["/opt/homebrew/bin/codex", "/usr/local/bin/codex"];
/// The most of a reason or a message shown with a request, in characters: they explain, they are not what is allowed.
const MAX_REASON: usize = 400;
/// The most files a request about a change names.
const MAX_FILES: usize = 20;
/// The most items of a turn whose start is remembered (for their end and their card).
const MAX_OPEN_ITEMS: usize = 256;
/// The most of a command's output kept in a line of the spool, in characters.
const MAX_OUTPUT: usize = 32_000;

// ---------------------------------------------------------------------------------------------------------------------------------------
// The program on this Mac

/// The person's own `codex` (rule 67): the first place it is usually installed that holds a regular, executable file only the person or the
/// system can write, and that says it is Codex.
pub fn find_codex(home: &Path) -> Option<Found> {
    // The tests of the calls that reach this must not find the developer's own program in the system's places, the app's tests (`test-support`) included.
    find_in(home, if cfg!(any(test, feature = "test-support")) { &[] } else { &SYSTEM_CODEX })
}

pub(super) fn find_in(home: &Path, system: &[&str]) -> Option<Found> {
    harness::find_program(home, &WHERE_CODEX, system, version_of)
}

/// The `codex` the system put in its own places, never one under the home folder, as `harness::find_system_claude` finds Claude Code.
pub fn find_system_codex(home: &Path) -> Option<Found> {
    harness::find_program(home, &[], &SYSTEM_CODEX, version_of)
}

// `codex --version` prints "codex-cli" and the version: a program that says anything else is not the one the person installed. The program is
// run with a path to find the interpreter an npm install starts with, and nothing of the person's.
fn version_of(path: &Path) -> Option<String> {
    let mut command = Command::new(path);
    command.arg("--version").env_clear().envs(harness::child_env("/var/empty", path, &|_| None));
    parse_version(&harness::capture(&mut command, Duration::from_secs(10))?)
}

/// The version in what `codex --version` printed, or `None` when it is not Codex's.
pub fn parse_version(printed: &str) -> Option<String> {
    let version = printed.lines().next()?.trim().strip_prefix("codex-cli ")?.trim();
    (!version.is_empty()
        && version.len() <= 40
        && version.bytes().all(|byte| byte.is_ascii_digit() || byte == b'.' || byte == b'-' || byte == b'+' || byte.is_ascii_alphabetic()))
    .then(|| version.to_owned())
}

/// Whether a version is the pinned one or newer (rule 67): older ones are not run, since the host's rules were not written against them.
pub fn supported(version: &str) -> bool {
    let mut numbers = version.split(|c: char| !c.is_ascii_digit() && c != '.').next().unwrap_or_default().split('.').map(|part| part.parse::<u64>().ok());
    let found = (numbers.next().flatten(), numbers.next().flatten(), numbers.next().flatten());
    match found {
        // A pre-release of the pinned version is older than it.
        (Some(major), Some(minor), Some(patch)) => (major, minor, patch) > MINIMUM || ((major, minor, patch) == MINIMUM && !version.contains('-')),
        _ => false,
    }
}

/// Whether the person is signed in to `codex` (rule 67): its own `codex login status`, with the environment of a run, read as a yes or no and
/// the kind of sign-in. What it prints can hold a part of a key; none of it is kept.
pub fn login(found: &Found, home: &Path) -> Login {
    let mut command = Command::new(&found.path);
    command.args(["login", "status"]).current_dir(home).env_clear().envs(harness::person_env(&home.to_string_lossy(), &found.path));
    match capture_all(&mut command, Duration::from_secs(15)) {
        Some((printed, success)) => parse_login(&printed, success),
        None => Login::Unknown,
    }
}

/// What `codex login status` printed (standard output and error together) and whether it ended well, as a sign-in.
pub fn parse_login(printed: &str, success: bool) -> Login {
    let text = printed.to_ascii_lowercase();
    if text.contains("not logged in") {
        Login::SignedOut
    } else if success && text.contains("logged in") {
        let kind = if text.contains("chatgpt") {
            "ChatGPT"
        } else if text.contains("api key") {
            "API key"
        } else {
            "unknown"
        };
        Login::SignedIn(kind.to_owned())
    } else {
        Login::Unknown
    }
}

// Runs a program that prints a little, with nothing on its input, and gives what it printed on either output and whether it ended well, if it
// ended within `limit`.
fn capture_all(command: &mut Command, limit: Duration) -> Option<(String, bool)> {
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().ok()?;
    let (sender, receiver) = mpsc::channel();
    for stream in
        [child.stdout.take().map(|stream| Box::new(stream) as Box<dyn Read + Send>), child.stderr.take().map(|stream| Box::new(stream) as Box<dyn Read + Send>)]
            .into_iter()
            .flatten()
    {
        let sender = sender.clone();
        thread::spawn(move || {
            let mut printed = Vec::new();
            let _ = stream.take(16 * 1024).read_to_end(&mut printed);
            let _ = sender.send(printed);
        });
    }
    drop(sender);
    let started = Instant::now();
    let mut printed = Vec::new();
    loop {
        match receiver.recv_timeout(Duration::from_millis(50)) {
            Ok(part) => printed.extend(part),
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) if started.elapsed() < limit => {}
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let status = child.wait().ok()?;
    Some((String::from_utf8_lossy(&printed).into_owned(), status.success()))
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// What a run is started with

/// What a Codex run is started with: the run's folder, its mode, the model and the thread to carry on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Settings {
    pub folder: String,
    pub model: Option<String>,
    /// The thread a run of this host in this folder printed, when the run carries one on (rule 68).
    pub resume: Option<String>,
    /// The program's version, said in the init line.
    pub version: String,
}

impl Settings {
    // The settings of a thread: sent with `thread/start` and `thread/resume` alike.
    fn thread(&self) -> Map<String, Value> {
        let mut params = Map::new();
        // A new thread leaves `cwd` out: the program runs in the run's folder already, which the answer must confirm (`folder_is`).
        if self.resume.is_some() {
            params.insert("cwd".into(), json!(self.folder));
        }
        params.insert("approvalPolicy".into(), json!("never"));
        params.insert("sandbox".into(), json!("danger-full-access"));
        params.insert("config".into(), Value::Object(Self::pins()));
        if let Some(model) = &self.model {
            params.insert("model".into(), json!(model));
        }
        params
    }

    // The one thing the run pins in the layer of the program's configuration that outranks every file: no helper agent, whose steps never reach the
    // spool and are refused as a helper thread's (rule 68). Everything else is the person's own configuration.
    fn pins() -> Map<String, Value> {
        let mut pins = Map::new();
        pins.insert("features".into(), json!({"multi_agent": false, "multi_agent_v2": false}));
        pins
    }

    // The settings of a turn, sent again with every turn: the profile by name (it is loaded again from the thread's own configuration, where
    // `thread()` put it), never a sandbox policy, which could not say where reads stop.
    fn turn(&self, thread: &str, text: &str) -> Value {
        let mut params = Map::new();
        params.insert("threadId".into(), json!(thread));
        params.insert("input".into(), json!([{"type": "text", "text": text, "text_elements": []}]));
        params.insert("cwd".into(), json!(self.folder));
        params.insert("approvalPolicy".into(), json!("never"));
        params.insert("sandboxPolicy".into(), json!({"type": "dangerFullAccess"}));
        if let Some(model) = &self.model {
            params.insert("model".into(), json!(model));
        }
        Value::Object(params)
    }
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// The translator

/// What the translator wants done.
#[derive(Clone, Debug, PartialEq)]
pub enum Act {
    /// A JSON-RPC message for the program's input.
    Send(Value),
    /// A line for the run's spool, in the shape of the other program's.
    Say(Value),
    /// A request to put to the person; the runtime answers it with [`Translator::reply`].
    Ask(Asking),
    /// The bridge ends with this exit code.
    Exit(i32),
}

/// A request of the program, put to the person's device (rule 69).
#[derive(Clone, Debug, PartialEq)]
pub struct Asking {
    /// The request's id on the program's side.
    pub id: Value,
    /// The tool, as the person's card names it.
    pub tool: &'static str,
    /// What is asked, whole: this is what the person approves and what the hash is of.
    pub input: Value,
    allow: Value,
    deny: Value,
}

/// Where the program keeps the record of a thread, for a command's output that its own event left out (rule 70).
pub trait Record: Send {
    /// The thread this run talks in, and the path the program named for its record, if it named one.
    fn thread(&mut self, id: &str, path: Option<&str>);
    /// What the model was given as the output of the command `item`, waiting a little for the record to catch up; `None` when it is not there.
    fn output(&mut self, item: &str) -> Option<String>;
}

/// A record that holds nothing.
pub struct NoRecord;

impl Record for NoRecord {
    fn thread(&mut self, _: &str, _: Option<&str>) {}

    fn output(&mut self, _: &str) -> Option<String> {
        None
    }
}

enum Pending {
    Initialize,
    Thread { resumed: bool },
    Start,
    Steer(String),
    Interrupt,
}

/// Codex's `app-server` on one side and the other program's lines on the other (see the module).
pub struct Translator {
    settings: Settings,
    record: Box<dyn Record>,
    next: i64,
    pending: HashMap<i64, Pending>,
    thread: Option<String>,
    turn: Option<String>,
    busy: bool,
    held: VecDeque<String>,
    interrupt_wanted: bool,
    started: HashSet<String>,
    changes: HashMap<String, Value>,
    last_text: Option<String>,
    error: Option<String>,
    denied: Vec<&'static str>,
    usage: Option<Value>,
    turns_over: u64,
}

fn request(id: i64, method: &str, params: Value) -> Value {
    json!({"id": id, "method": method, "params": params})
}

fn clip(text: &str, max: usize) -> String {
    harness::clip(text, max)
}

fn string(value: &Value, pointer: &str) -> Option<String> {
    value.pointer(pointer).and_then(Value::as_str).map(str::to_owned)
}

impl Translator {
    pub fn new(settings: Settings, record: Box<dyn Record>) -> Self {
        Self {
            settings,
            record,
            next: 0,
            pending: HashMap::new(),
            thread: None,
            turn: None,
            busy: false,
            held: VecDeque::new(),
            interrupt_wanted: false,
            started: HashSet::new(),
            changes: HashMap::new(),
            last_text: None,
            error: None,
            denied: Vec::new(),
            usage: None,
            turns_over: 0,
        }
    }

    fn id(&mut self, pending: Pending) -> i64 {
        self.next += 1;
        self.pending.insert(self.next, pending);
        self.next
    }

    /// The first message to the program.
    pub fn start(&mut self) -> Vec<Act> {
        let id = self.id(Pending::Initialize);
        vec![Act::Send(request(
            id,
            "initialize",
            json!({"clientInfo": {"name": "sylo", "title": "Sylo", "version": env!("CARGO_PKG_VERSION")}, "capabilities": {"experimentalApi": true}}),
        ))]
    }

    /// Whether no turn goes: every request put to the person is then moot, the program having dropped it with the turn.
    pub const fn idle(&self) -> bool {
        !self.busy
    }

    /// How many turns have ended: a change means the requests of the turns before are moot, even when another turn began at once.
    pub const fn turns_over(&self) -> u64 {
        self.turns_over
    }

    /// The program ended, with this exit code.
    pub fn ended(&mut self, code: i32) -> Vec<Act> {
        let mut acts = Vec::new();
        if self.busy {
            acts.push(Act::Say(self.result("error_during_execution", true, "The program ended before the turn did.")));
            self.busy = false;
        }
        acts.push(Act::Exit(code));
        acts
    }

    // ---- what the person says -------------------------------------------------------------------------------------------------

    /// A line of the other program's input: a user message, or a request to end the turn.
    pub fn on_client(&mut self, line: &str) -> Vec<Act> {
        let Ok(message) = serde_json::from_str::<Value>(line) else { return Vec::new() };
        match message.get("type").and_then(Value::as_str) {
            Some("user") => {
                let text: String = message
                    .pointer("/message/content")
                    .and_then(Value::as_array)
                    .map(|blocks| blocks.iter().filter_map(|block| block.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n"))
                    .unwrap_or_default();
                if text.trim().is_empty() {
                    return Vec::new();
                }
                self.said(text)
            }
            Some("control_request") if message.pointer("/request/subtype").and_then(Value::as_str) == Some("interrupt") => self.interrupt(),
            _ => Vec::new(),
        }
    }

    fn said(&mut self, text: String) -> Vec<Act> {
        match (self.thread.clone(), self.busy, self.turn.clone()) {
            // A turn goes: the words steer it.
            (Some(thread), true, Some(turn)) => {
                let id = self.id(Pending::Steer(text.clone()));
                let params = json!({"threadId": thread, "expectedTurnId": turn, "input": [{"type": "text", "text": text, "text_elements": []}]});
                vec![Act::Send(request(id, "turn/steer", params))]
            }
            (Some(_), false, _) => self.turn_start(text),
            // The thread isn't there yet, or a turn is starting and has no id: the words wait.
            _ => {
                self.held.push_back(text);
                Vec::new()
            }
        }
    }

    fn interrupt(&mut self) -> Vec<Act> {
        if !self.busy {
            return Vec::new();
        }
        match (self.thread.clone(), self.turn.clone()) {
            (Some(thread), Some(turn)) => {
                let id = self.id(Pending::Interrupt);
                vec![Act::Send(request(id, "turn/interrupt", json!({"threadId": thread, "turnId": turn})))]
            }
            _ => {
                self.interrupt_wanted = true;
                Vec::new()
            }
        }
    }

    // A turn of its own for these words, with the settings again.
    fn turn_start(&mut self, text: String) -> Vec<Act> {
        let Some(thread) = self.thread.clone() else {
            self.held.push_back(text);
            return Vec::new();
        };
        self.busy = true;
        self.turn = None;
        self.last_text = None;
        self.error = None;
        self.denied.clear();
        self.interrupt_wanted = false;
        let params = self.settings.turn(&thread, &text);
        let id = self.id(Pending::Start);
        vec![Act::Send(request(id, "turn/start", params))]
    }

    fn next_turn(&mut self) -> Vec<Act> {
        if self.busy || self.thread.is_none() {
            return Vec::new();
        }
        match self.held.pop_front() {
            Some(text) => self.turn_start(text),
            None => Vec::new(),
        }
    }

    // ---- what the program says ------------------------------------------------------------------------------------------------

    /// A line the program wrote: a response, a notification or a request.
    pub fn on_server(&mut self, line: &str) -> Vec<Act> {
        let Ok(message) = serde_json::from_str::<Value>(line) else { return Vec::new() };
        let params = message.get("params").cloned().unwrap_or(Value::Null);
        match (message.get("method").and_then(Value::as_str), message.get("id")) {
            (Some(method), Some(id)) => self.on_request(id.clone(), method, &params),
            // Another thread's (a helper thread the program started) is not this run's turn. Its steps are not in the spool, so a step of one
            // (an `item/` notice) ends the run, and the rest of its notices are dropped.
            (Some(method), None) if self.elsewhere(&params) => {
                if method.starts_with("item/") {
                    self.refuse("codex_helper_thread", "Codex ran a step in a helper thread, which this run does not show, so it was ended.")
                } else {
                    Vec::new()
                }
            }
            (Some(method), None) => self.on_notification(method, &params),
            (None, Some(id)) => self.on_response(id, &message),
            (None, None) => Vec::new(),
        }
    }

    fn elsewhere(&self, params: &Value) -> bool {
        matches!((params.get("threadId").and_then(Value::as_str), &self.thread), (Some(named), Some(own)) if named != own)
    }

    fn on_response(&mut self, id: &Value, message: &Value) -> Vec<Act> {
        let Some(pending) = id.as_i64().and_then(|id| self.pending.remove(&id)) else { return Vec::new() };
        let failed = message.get("error").map(|error| clip(error.get("message").and_then(Value::as_str).unwrap_or("an error"), 200));
        let result = message.get("result").cloned().unwrap_or(Value::Null);
        match (pending, failed) {
            (Pending::Initialize, None) => {
                let mut acts = vec![Act::Send(json!({"method": "initialized"}))];
                acts.extend(self.open_thread());
                acts
            }
            (Pending::Initialize, Some(why)) => self.fail(&format!("The program would not start: {why}")),
            (Pending::Thread { .. }, None) if !self.folder_is(&result) => {
                self.refuse("codex_folder_other", "Codex opened its thread in another folder than the run's, so the run was ended.")
            }
            (Pending::Thread { .. }, None) => {
                let Some(thread) = string(&result, "/thread/id") else { return self.fail("The program did not name a thread.") };
                self.thread = Some(thread.clone());
                self.record.thread(&thread, result.pointer("/thread/path").and_then(Value::as_str));
                let model = string(&result, "/model").or_else(|| self.settings.model.clone()).unwrap_or_default();
                let mut acts = vec![Act::Say(json!({
                    "type": "system",
                    "subtype": "init",
                    "model": clip(&model, 60),
                    "session_id": thread,
                    "permissionMode": Mode::Bypass.name(),
                    "capabilities": ["interrupt_receipt_v1"],
                    "program": "codex",
                    "version": clip(&self.settings.version, 40),
                }))];
                acts.extend(self.next_turn());
                acts
            }
            // A thread that can't be carried on: a fresh one in the same folder, said plainly.
            (Pending::Thread { resumed: true }, Some(_)) => {
                self.settings.resume = None;
                let mut acts = vec![Act::Say(json!({"type": "host", "note": "codex_resume_missing"}))];
                acts.extend(self.open_thread());
                acts
            }
            (Pending::Thread { resumed: false }, Some(why)) => self.fail(&format!("The program would not open a thread: {why}")),
            (Pending::Start, None) => {
                if self.turn.is_none() {
                    self.turn = string(&result, "/turn/id");
                }
                if self.interrupt_wanted {
                    self.interrupt_wanted = false;
                    return self.interrupt();
                }
                let mut acts = Vec::new();
                // Words that came while the turn had no id steer it now.
                while let Some(text) = self.held.pop_front() {
                    if self.turn.is_none() {
                        self.held.push_front(text);
                        break;
                    }
                    acts.extend(self.said(text));
                }
                acts
            }
            (Pending::Start, Some(why)) => {
                self.busy = false;
                self.turn = None;
                let mut acts = vec![Act::Say(self.result("error_during_execution", true, &format!("The program would not start the turn: {why}")))];
                acts.extend(self.next_turn());
                acts
            }
            // The turn ended while the words were on their way: they are a turn of their own.
            (Pending::Steer(text), Some(_)) => {
                if self.busy {
                    // The turn goes on (the words were refused for another reason): they are the next turn, started when this one ends.
                    self.held.push_front(text);
                    Vec::new()
                } else {
                    self.turn_start(text)
                }
            }
            (Pending::Steer(_) | Pending::Interrupt, None) | (Pending::Interrupt, Some(_)) => Vec::new(),
        }
    }

    fn open_thread(&mut self) -> Vec<Act> {
        let mut params = self.settings.thread();
        let resumed = self.settings.resume.is_some();
        let method = if let Some(thread) = &self.settings.resume {
            params.insert("threadId".into(), json!(thread));
            "thread/resume"
        } else {
            "thread/start"
        };
        let id = self.id(Pending::Thread { resumed });
        vec![Act::Send(request(id, method, Value::Object(params)))]
    }

    // Whether a path the program names is the run's folder: the same path, or the same folder once links are resolved.
    fn is_folder(&self, named: &str) -> bool {
        let (asked, answered) = (Path::new(&self.settings.folder), Path::new(named));
        asked == answered || matches!((fs::canonicalize(asked), fs::canonicalize(answered)), (Ok(asked), Ok(answered)) if asked == answered)
    }

    // Whether a thread is in the run's folder, as the program says: it was started there and the thread was not told a folder.
    fn folder_is(&self, result: &Value) -> bool {
        string(result, "/cwd").is_some_and(|cwd| self.is_folder(&cwd))
    }

    // The run is refused for a reason of the host's, said in fixed words, and ends before a thread is opened.
    fn refuse(&mut self, note: &'static str, why: &str) -> Vec<Act> {
        let mut acts = vec![Act::Say(json!({"type": "host", "note": note}))];
        acts.extend(self.fail(why));
        acts
    }

    // The run cannot go on: the turn it was in is over with an error, and the bridge ends.
    fn fail(&mut self, why: &str) -> Vec<Act> {
        self.busy = false;
        vec![Act::Say(self.result("error_during_execution", true, why)), Act::Exit(1)]
    }

    fn on_notification(&mut self, method: &str, params: &Value) -> Vec<Act> {
        match method {
            "turn/started" => {
                self.turn = string(params, "/turn/id").or_else(|| self.turn.take());
                self.busy = true;
                Vec::new()
            }
            "turn/completed" => self.completed(params),
            // The final patch of a file change, which the card is of, replaces the first.
            "item/fileChange/patchUpdated" => {
                if let (Some(item), Some(changes)) = (string(params, "/itemId"), params.get("changes"))
                    && (self.changes.len() < MAX_OPEN_ITEMS || self.changes.contains_key(&item))
                {
                    self.changes.insert(item, changes.clone());
                }
                Vec::new()
            }
            "item/started" => self.item(params.get("item").unwrap_or(&Value::Null), false),
            "item/completed" => self.item(params.get("item").unwrap_or(&Value::Null), true),
            "error" => {
                // Transient: the program says it will try again and the turn goes on.
                if params.get("willRetry").and_then(Value::as_bool) != Some(true) {
                    self.error = string(params, "/error/message").map(|message| clip(&message, 400));
                }
                Vec::new()
            }
            // Cumulative: the latest is the total.
            "thread/tokenUsage/updated" => {
                self.usage = params.pointer("/tokenUsage/total/totalTokens").and_then(Value::as_u64).map(|total| json!({"total_tokens": total}));
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    // The end of a turn is the other program's `result` line.
    fn completed(&mut self, params: &Value) -> Vec<Act> {
        let status = string(params, "/turn/status").unwrap_or_default();
        let message = string(params, "/turn/error/message").map(|message| clip(&message, 400)).or_else(|| self.error.take());
        let (subtype, failed, text) = match status.as_str() {
            "completed" => ("success", false, self.last_text.take().unwrap_or_default()),
            "interrupted" => ("error_during_execution", true, String::from("interrupted by request")),
            _ => ("error_during_execution", true, message.unwrap_or_else(|| String::from("The turn failed."))),
        };
        let mut result = self.result(subtype, failed, &text);
        if let Some(milliseconds) = params.pointer("/turn/durationMs").and_then(Value::as_u64) {
            result["duration_ms"] = json!(milliseconds);
        }
        self.busy = false;
        self.turn = None;
        self.interrupt_wanted = false;
        self.error = None;
        self.turns_over += 1;
        self.started.clear();
        self.changes.clear();
        let mut acts = vec![Act::Say(result)];
        acts.extend(self.next_turn());
        acts
    }

    fn result(&self, subtype: &str, failed: bool, text: &str) -> Value {
        let mut result = json!({
            "type": "result",
            "subtype": subtype,
            "is_error": failed,
            "result": clip(text, 4000),
            "num_turns": 1,
            "duration_ms": 0,
            "permission_denials": self.denied.iter().map(|tool| json!({"tool_name": tool})).collect::<Vec<_>>(),
        });
        if let Some(usage) = &self.usage {
            result["usage"] = usage.clone();
        }
        result
    }

    // ---- items ----------------------------------------------------------------------------------------------------------------

    fn item(&mut self, item: &Value, done: bool) -> Vec<Act> {
        let id = string(item, "/id").unwrap_or_default();
        let kind = string(item, "/type").unwrap_or_default();
        let mut acts = Vec::new();
        match (kind.as_str(), done) {
            ("agentMessage", true) => {
                // No more than a line of the spool (rule 45) holds.
                let text: String = string(item, "/text").unwrap_or_default().chars().take(MAX_OUTPUT).collect();
                if !text.is_empty() {
                    self.last_text = Some(text.clone());
                    acts.push(Act::Say(json!({"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}})));
                }
            }
            ("commandExecution", _) => {
                acts.extend(self.tool_use(
                    &id,
                    "Bash",
                    || json!({"command": string(item, "/command").unwrap_or_default(), "cwd": string(item, "/cwd").unwrap_or_default()}),
                ));
                if done {
                    let status = string(item, "/status").unwrap_or_default();
                    let code = item.get("exitCode").and_then(Value::as_i64);
                    let given = item.get("aggregatedOutput").and_then(Value::as_str).filter(|output| !output.is_empty()).map(str::to_owned);
                    // The event can leave the output out (openai/codex#28207): the program's own record has what the model was given.
                    let (output, complete) = match given {
                        Some(output) => (output, true),
                        None => match self.record.output(&id) {
                            Some(output) => (output, true),
                            None => (String::new(), code.is_none() && status == "declined"),
                        },
                    };
                    let declined = status == "declined";
                    let mut content = if declined { String::from("not run: the person said no") } else { output };
                    if !complete && !declined {
                        content.push_str("\n[the output may be incomplete]");
                    }
                    acts.push(self.tool_result(&id, &content, declined || status == "failed" || code.is_some_and(|code| code != 0)));
                }
            }
            ("fileChange", _) => {
                let changes = item.get("changes").cloned().unwrap_or(Value::Null);
                if !id.is_empty() && (self.changes.len() < MAX_OPEN_ITEMS || self.changes.contains_key(&id)) {
                    self.changes.insert(id.clone(), changes.clone());
                }
                acts.extend(self.tool_use(&id, "Edit", || {
                    let paths: Vec<String> = paths_of(&changes);
                    json!({"file_path": paths.first().cloned().unwrap_or_default(), "paths": paths})
                }));
                if done {
                    let status = string(item, "/status").unwrap_or_default();
                    let text = match status.as_str() {
                        "completed" => "applied",
                        "declined" => "not applied: the person said no",
                        _ => "not applied",
                    };
                    acts.push(self.tool_result(&id, text, status != "completed"));
                    self.changes.remove(&id);
                }
            }
            ("mcpToolCall", _) => {
                let name = format!("mcp__{}__{}", string(item, "/server").unwrap_or_default(), string(item, "/tool").unwrap_or_default());
                acts.extend(self.tool_use(&id, &name, || {
                    // The arguments as the program gave them, unless they are more than a line of the spool should hold.
                    let arguments = item.get("arguments").cloned().unwrap_or(Value::Null);
                    let text = arguments.to_string();
                    if text.chars().count() <= MAX_OUTPUT { arguments } else { json!(clip(&text, MAX_OUTPUT)) }
                }));
                if done {
                    let status = string(item, "/status").unwrap_or_default();
                    let said = string(item, "/error/message").unwrap_or_else(|| status.clone());
                    acts.push(self.tool_result(&id, &clip(&said, 300), status != "completed"));
                }
            }
            _ => {}
        }
        acts
    }

    // A tool's start, said once per item however the program tells it (a start and an end, or an end alone).
    fn tool_use(&mut self, id: &str, name: &str, input: impl FnOnce() -> Value) -> Vec<Act> {
        if id.is_empty() || !self.started.insert(id.to_owned()) {
            return Vec::new();
        }
        vec![Act::Say(json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": id, "name": name, "input": input()}]}}))]
    }

    fn tool_result(&mut self, id: &str, content: &str, failed: bool) -> Act {
        self.started.remove(id);
        let content: String = content.chars().take(MAX_OUTPUT).collect();
        Act::Say(json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": id, "is_error": failed, "content": content}]}}))
    }

    // ---- requests of the program ----------------------------------------------------------------------------------------------

    fn on_request(&mut self, id: Value, method: &str, params: &Value) -> Vec<Act> {
        let acts = self.requested(id, method, params);
        // A request of another thread (a helper agent the program started: none is allowed to, but the host does not rely on that) is no request of
        // this run's turn: its steps are not in the spool, so what it would approve is not seen. It hears no, and the run says so for each request; a step of such a thread (an `item/` notice) ends the run.
        if self.elsewhere(params) {
            let mut denied: Vec<Act> =
                acts.into_iter().map(|act| if let Act::Ask(asking) = act { Act::Send(json!({"id": asking.id, "result": asking.deny})) } else { act }).collect();
            denied.insert(0, Act::Say(json!({"type": "host", "note": "codex_helper_thread"})));
            return denied;
        }
        if self.busy {
            return acts;
        }
        // Raised while no turn goes: no one is waiting for it, so it is not put to the person; the program hears no at once (rule 69).
        acts.into_iter().map(|act| if let Act::Ask(asking) = act { Act::Send(json!({"id": asking.id, "result": asking.deny})) } else { act }).collect()
    }

    fn requested(&mut self, id: Value, method: &str, params: &Value) -> Vec<Act> {
        let reason = || string(params, "/reason").map(|reason| clip(&reason, MAX_REASON));
        match method {
            "item/commandExecution/requestApproval" => {
                let command = string(params, "/command").filter(|command| !command.trim().is_empty());
                let network = params.get("networkApprovalContext").filter(|context| !context.is_null());
                let unlike = |name: &str, plain: &str| params.get(name).filter(|value| !value.is_null()).is_some_and(|value| value.as_str() != Some(plain));
                // What an accept would approve must be on the card: a request that is not a plain command, or that names nothing to run, is
                // declined unseen rather than asked.
                if (command.is_none() && network.is_none()) || unlike("kind", "command") {
                    return Self::unseen(id, json!({"decision": "decline"}));
                }
                let mut input = Map::new();
                input.insert("command".into(), json!(command.unwrap_or_default()));
                input.insert("cwd".into(), json!(string(params, "/cwd").unwrap_or_default()));
                if let Some(reason) = reason() {
                    input.insert("reason".into(), json!(reason));
                }
                if let Some(context) = network {
                    input.insert("network".into(), context.clone());
                }
                // Anything else the request carries that an accept would grant is shown with it.
                for (name, key) in [("additionalPermissions", "additionalPermissions"), ("environmentId", "environmentId")] {
                    if let Some(value) = params.get(name).filter(|value| !value.is_null()) {
                        input.insert(key.into(), value.clone());
                    }
                }
                vec![Act::Ask(Asking {
                    id,
                    tool: "codex.command",
                    input: Value::Object(input),
                    allow: json!({"decision": "accept"}),
                    deny: json!({"decision": "decline"}),
                })]
            }
            "item/fileChange/requestApproval" => {
                let changes = string(params, "/itemId").and_then(|item| self.changes.get(&item).cloned()).unwrap_or(Value::Null);
                // Every change is on the card or the request is declined unseen: none known, or more than a card carries, is not asked.
                let count = changes.as_array().map_or(0, Vec::len);
                let plain = changes.as_array().is_some_and(|changes| {
                    changes.iter().all(|change| ["/path", "/diff", "/kind/type"].iter().all(|at| change.pointer(at).is_some_and(Value::is_string)))
                });
                if count == 0 || count > MAX_FILES || !plain {
                    return Self::unseen(id, json!({"decision": "decline"}));
                }
                let mut input = Map::new();
                input.insert("files".into(), files_of(&changes));
                if let Some(reason) = reason() {
                    input.insert("reason".into(), json!(reason));
                }
                if let Some(root) = string(params, "/grantRoot") {
                    input.insert("grantRoot".into(), json!(root));
                }
                vec![Act::Ask(Asking {
                    id,
                    tool: "codex.file_change",
                    input: Value::Object(input),
                    allow: json!({"decision": "accept"}),
                    deny: json!({"decision": "decline"}),
                })]
            }
            "item/permissions/requestApproval" => {
                let permissions = params.get("permissions").cloned().unwrap_or_else(|| json!({}));
                let mut input = Map::new();
                input.insert("permissions".into(), permissions.clone());
                input.insert("cwd".into(), json!(string(params, "/cwd").unwrap_or_default()));
                if let Some(environment) = string(params, "/environmentId") {
                    input.insert("environmentId".into(), json!(clip(&environment, MAX_REASON)));
                }
                if let Some(reason) = reason() {
                    input.insert("reason".into(), json!(reason));
                }
                vec![Act::Ask(Asking {
                    id,
                    tool: "codex.permissions",
                    input: Value::Object(input),
                    // For this turn, exactly what was asked, never for the session.
                    allow: json!({"permissions": permissions, "scope": "turn"}),
                    deny: json!({"permissions": {}, "scope": "turn"}),
                })]
            }
            "mcpServer/elicitation/request" => {
                let meta = params.get("_meta").filter(|meta| meta.get("codex_approval_kind").is_some());
                // An approval is a form of nothing: a request of another mode (a page to open, a proof to give) or with fields to fill is no card.
                let plain = params.get("mode").is_none_or(|mode| mode.as_str() == Some("form"))
                    && params.pointer("/requestedSchema/properties").and_then(Value::as_object).is_none_or(Map::is_empty);
                let Some(meta) = meta.filter(|_| plain) else {
                    // A form for the person to fill in: the card can't carry one, and an answer with nothing in it is none.
                    return vec![
                        Act::Say(json!({"type": "host", "note": "codex_form_declined"})),
                        Act::Send(json!({"id": id, "result": {"action": "decline", "content": null}})),
                    ];
                };
                let mut input = Map::new();
                input.insert("server".into(), json!(string(params, "/serverName").unwrap_or_default()));
                if let Some(message) = string(params, "/message") {
                    input.insert("message".into(), json!(clip(&message, MAX_REASON)));
                }
                for name in ["codex_approval_kind", "tool_title", "tool_description", "connector_name", "tool_params"] {
                    if let Some(value) = meta.get(name).filter(|value| !value.is_null()) {
                        input.insert(name.into(), value.clone());
                    }
                }
                vec![Act::Ask(Asking {
                    id,
                    tool: "codex.mcp",
                    input: Value::Object(input),
                    allow: json!({"action": "accept", "content": null}),
                    deny: json!({"action": "decline", "content": null}),
                })]
            }
            "item/tool/requestUserInput" => self.question(id, params),
            // Anything else the program may ask of a client: an error at once, so the program hears no.
            _ => vec![Act::Send(json!({"id": id, "error": {"code": -32601, "message": "this host does not answer that"}}))],
        }
    }

    // Questions with their answers: on a yes, the first answer each question offers, shown whole on the card; on a no, an empty answer for each.
    // A question for a secret, or that offers no answer to pick, is not asked of the phone: it gets an empty answer, and the person says what
    // they want with their own words.
    fn question(&mut self, id: Value, params: &Value) -> Vec<Act> {
        let questions = params.get("questions").and_then(Value::as_array).cloned().unwrap_or_default();
        let (mut asks, mut yes, mut no) = (Vec::new(), Map::new(), Map::new());
        for question in &questions {
            let Some(name) = string(question, "/id") else { continue };
            no.insert(name.clone(), json!({"answers": []}));
            let secret = question.get("isSecret").and_then(Value::as_bool) == Some(true);
            let first = question.pointer("/options/0/label").and_then(Value::as_str).map(str::to_owned);
            match (secret, first) {
                (false, Some(label)) => {
                    asks.push(json!({"question": clip(&string(question, "/question").unwrap_or_default(), MAX_REASON), "answer": label}));
                    yes.insert(name, json!({"answers": [label]}));
                }
                _ => {
                    yes.insert(name, json!({"answers": []}));
                }
            }
        }
        if asks.is_empty() {
            return vec![Act::Send(json!({"id": id, "result": {"answers": Value::Object(no)}}))];
        }
        vec![Act::Ask(Asking {
            id,
            tool: "codex.question",
            input: json!({"questions": asks}),
            allow: json!({"answers": Value::Object(yes)}),
            deny: json!({"answers": Value::Object(no)}),
        })]
    }

    // A request whose whole content the card cannot carry: it is answered no at once, and the run says why.
    fn unseen(id: Value, deny: Value) -> Vec<Act> {
        vec![Act::Say(json!({"type": "host", "note": "codex_unseen"})), Act::Send(json!({"id": id, "result": deny}))]
    }

    /// The person's answer to a request (or the lack of one): a yes only when `allow`. Gives the reply to the program.
    pub fn reply(&mut self, asking: &Asking, allow: bool) -> Vec<Act> {
        if !allow {
            self.denied.push(asking.tool);
        }
        vec![Act::Send(json!({"id": asking.id, "result": if allow { &asking.allow } else { &asking.deny }}))]
    }
}

fn paths_of(changes: &Value) -> Vec<String> {
    changes.as_array().map(|changes| changes.iter().filter_map(|change| string(change, "/path")).take(MAX_FILES).collect()).unwrap_or_default()
}

// The files a change touches, with what is done to each and the change itself (the diff), whole. A kind that says more than its type (where a
// file is moved to) is given whole as well.
fn files_of(changes: &Value) -> Value {
    let files: Vec<Value> = changes
        .as_array()
        .map(|changes| {
            changes
                .iter()
                .map(|change| {
                    let mut file = json!({
                        "path": string(change, "/path").unwrap_or_default(),
                        "change": string(change, "/kind/type").unwrap_or_default(),
                        "diff": string(change, "/diff").unwrap_or_default(),
                    });
                    if let Some(kind) = change.get("kind").filter(|kind| kind.as_object().is_some_and(|members| members.keys().any(|name| name != "type"))) {
                        file["kind"] = kind.clone();
                    }
                    file
                })
                .collect()
        })
        .unwrap_or_default();
    Value::Array(files)
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// The thread record (rule 71)

/// How long a command's output is waited for in the thread record before the line is marked incomplete (rule 70).
const PATIENCE: Duration = Duration::from_secs(5);
/// The most of the end of the record that is read: the output of a command that just ended is near its end.
const TAIL: u64 = 8 * 1024 * 1024;

/// The program's record of a thread: the one file of its folder that the host reads (rule 71), at the path it named for the thread. Opened
/// through `sessions::open_private`, which refuses a credential place, a link and a file that is not the person's.
pub struct Rollout {
    folder: PathBuf,
    person: Option<u32>,
    thread: Option<String>,
    path: Option<PathBuf>,
    patience: Duration,
}

impl Rollout {
    /// The record of a thread of the program whose folder is `.codex` under `home`.
    pub fn new(home: &Path, person: Option<u32>) -> Self {
        Self { folder: home.join(".codex"), person, thread: None, path: None, patience: PATIENCE }
    }

    /// With another patience, for the proof.
    #[must_use]
    pub const fn patient(mut self, patience: Duration) -> Self {
        self.patience = patience;
        self
    }

    // `sessions/<year>/<month>/<day>/rollout-<time>-<thread id>.jsonl` under the program's folder, and nothing else.
    fn shaped(&self, path: &Path, thread: &str) -> bool {
        let Ok(inside) = path.strip_prefix(&self.folder) else { return false };
        let parts: Vec<&str> = inside.components().filter_map(|part| part.as_os_str().to_str()).collect();
        let digits = |part: &str, length: usize| part.len() == length && part.bytes().all(|byte| byte.is_ascii_digit());
        let [sessions, year, month, day, name] = parts.as_slice() else { return false };
        *sessions == "sessions"
            && digits(year, 4)
            && digits(month, 2)
            && digits(day, 2)
            && name.starts_with("rollout-")
            && name.ends_with(&format!("-{thread}.jsonl"))
            && name.len() <= 200
            && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
    }

    // The record of a thread the program named no path for: the file of that shape in the folders of today's date and the days on either side
    // of it (UTC), which is all that is listed.
    fn search(&self, thread: &str) -> Option<PathBuf> {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs();
        let today = i64::try_from(now / 86_400).ok()?;
        [0, -1, 1].into_iter().find_map(|offset| {
            let (year, month, day) = civil(today + offset);
            let folder = self.folder.join("sessions").join(format!("{year:04}")).join(format!("{month:02}")).join(format!("{day:02}"));
            fs::read_dir(folder).ok()?.filter_map(Result::ok).map(|entry| entry.path()).find(|path| self.shaped(path, thread))
        })
    }
}

// The date of a day counted from 1970-01-01.
fn civil(days: i64) -> (i64, i64, i64) {
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_part = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_part + 2) / 5 + 1;
    let month = if month_part < 10 { month_part + 3 } else { month_part - 9 };
    (year_of_era + era * 400 + i64::from(month <= 2), month, day)
}

impl Record for Rollout {
    fn thread(&mut self, id: &str, path: Option<&str>) {
        let valid = !id.is_empty() && id.len() <= 64 && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-');
        self.thread = valid.then(|| id.to_owned());
        self.path = path.map(PathBuf::from).filter(|path| valid && self.shaped(path, id));
    }

    fn output(&mut self, item: &str) -> Option<String> {
        let thread = self.thread.clone()?;
        let started = Instant::now();
        let mut read_at: Option<u64> = None;
        loop {
            if self.path.is_none() {
                self.path = self.search(&thread);
            }
            // The record is read again only when it has grown: a command whose output is not in it yet is not found by reading the same bytes.
            let length = self.path.as_deref().and_then(|path| fs::metadata(path).ok()).map(|metadata| metadata.len());
            if length.is_some() && length != read_at {
                read_at = length;
                if let Some(output) = self.path.as_deref().and_then(|path| read_output(&self.folder, path, self.person, item)) {
                    return Some(output);
                }
            }
            if started.elapsed() >= self.patience {
                return None;
            }
            thread::sleep(Duration::from_millis(100));
        }
    }
}

#[cfg(unix)]
fn read_output(base: &Path, path: &Path, person: Option<u32>, item: &str) -> Option<String> {
    use std::io::{Seek, SeekFrom};
    // An item id is the program's call id: a plain token, so what is searched for is never more than that.
    if item.is_empty() || item.len() > 128 || !item.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_.:".contains(&byte)) {
        return None;
    }
    let mut file = super::sessions::open_private(base, path, person).ok()?;
    let length = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(length.saturating_sub(TAIL))).ok()?;
    let mut tail = Vec::new();
    file.take(TAIL).read_to_end(&mut tail).ok()?;
    let text = String::from_utf8_lossy(&tail);
    text.lines().rev().filter(|line| line.contains(item)).find_map(|line| output_in(line, item))
}

#[cfg(not(unix))]
fn read_output(_: &Path, _: &Path, _: Option<u32>, _: &str) -> Option<String> {
    None
}

/// What one line of the thread record says the command `call` printed, when it is the line of its output: the event of the end of the command,
/// or the output the model was given.
pub fn output_in(line: &str, call: &str) -> Option<String> {
    let record: Value = serde_json::from_str(line).ok()?;
    let payload = record.get("payload")?;
    if payload.get("call_id").and_then(Value::as_str) != Some(call) {
        return None;
    }
    let text = match payload.get("type").and_then(Value::as_str)? {
        "exec_command_end" => {
            payload.get("aggregated_output").and_then(Value::as_str).filter(|output| !output.is_empty()).map(str::to_owned).or_else(|| {
                let part = |name: &str| payload.get(name).and_then(Value::as_str).unwrap_or_default();
                Some(format!("{}{}", part("stdout"), part("stderr"))).filter(|both| !both.is_empty())
            })?
        }
        "function_call_output" | "custom_tool_call_output" => {
            let output = payload.get("output")?;
            let text = output.as_str().map(str::to_owned).or_else(|| output.get("content").and_then(Value::as_str).map(str::to_owned))?;
            without_header(&text)
        }
        _ => return None,
    };
    Some(text.chars().take(MAX_OUTPUT).collect())
}

// The model is given a command's output under a header ("Exit code: 0", "Wall time: 0.1 seconds", "Output:"), or as JSON with the output in it.
fn without_header(text: &str) -> String {
    if let Ok(Value::Object(members)) = serde_json::from_str::<Value>(text)
        && let Some(output) = members.get("output").and_then(Value::as_str)
    {
        return output.to_owned();
    }
    match text.strip_prefix("Exit code:").and_then(|rest| rest.split_once("\nOutput:\n")) {
        Some((_, output)) => output.to_owned(),
        None => text.to_owned(),
    }
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// The bridge

/// Writes what the bridge starts Codex with, private to the person: the program as it was checked (its path and what the file was), the
/// person's home folder, and the run's settings.
pub fn write_bridge(run_dir: &Path, found: &Found, home: &Path, settings: &Settings) -> io::Result<()> {
    let (device, inode, modified, size) = found.fingerprint;
    let text = json!({
        "codex": found.path.to_string_lossy(),
        "version": found.version,
        "fingerprint": [device, inode, modified, size],
        "home": home.to_string_lossy(),
        "folder": settings.folder,
        "model": settings.model,
        "resume": settings.resume,
    });
    super::permission::write_private(&run_dir.join(BRIDGE_FILE), text.to_string().as_bytes())
}

fn read_bridge(run_dir: &Path) -> Option<(Found, PathBuf, Settings)> {
    let mut text = String::new();
    fs::File::open(run_dir.join(BRIDGE_FILE)).ok()?.take(16 * 1024).read_to_string(&mut text).ok()?;
    let record: Value = serde_json::from_str(&text).ok()?;
    let word = |name: &str| record.get(name).and_then(Value::as_str).map(str::to_owned);
    let print = record.get("fingerprint")?.as_array()?;
    let fingerprint = (print.first()?.as_u64()?, print.get(1)?.as_u64()?, print.get(2)?.as_i64()?, print.get(3)?.as_u64()?);
    let found = Found { path: PathBuf::from(word("codex")?), version: word("version")?, fingerprint };
    let home = word("home")?;
    let settings = Settings { folder: word("folder")?, model: word("model"), resume: word("resume"), version: found.version.clone() };
    Some((found, PathBuf::from(home), settings))
}

/// Runs the bridge when the app was started as one (`<app> --sylo-codex-bridge <run folder>`), and gives its exit code; `None` when it was not.
pub fn run_if_asked(args: impl IntoIterator<Item = OsString>) -> Option<i32> {
    let args: Vec<OsString> = args.into_iter().collect();
    if args.get(1).and_then(|flag| flag.to_str()) != Some(FLAG) {
        return None;
    }
    let Some(dir) = args.get(2).map(PathBuf::from).filter(|_| args.len() == 3) else { return Some(2) };
    Some(bridge(&dir))
}

enum Event {
    Server(String),
    Client(String),
    Answered(u64, Asking, Verdict),
    ServerEnded,
    ClientEnded,
}

// One line of a spool, whole and flushed: the host reads the spool as it grows.
fn spool(line: &Value) {
    let mut out = io::stdout().lock();
    let _ = out.write_all(format!("{line}\n").as_bytes());
    let _ = out.flush();
}

// One line from a reader, whole; a line longer than `cap` bytes is read through and given as an empty one, which the translator ignores.
fn read_line_capped(reader: &mut impl BufRead, cap: usize) -> io::Result<Option<String>> {
    let (mut line, mut over) = (Vec::new(), false);
    loop {
        let buffer = reader.fill_buf()?;
        if buffer.is_empty() {
            return Ok(None);
        }
        let end = buffer.iter().position(|byte| *byte == b'\n');
        let take = end.map_or(buffer.len(), |end| end + 1);
        if !over {
            if line.len() + take > cap {
                (over, line) = (true, Vec::new());
            } else {
                line.extend_from_slice(&buffer[..take]);
            }
        }
        reader.consume(take);
        if end.is_some() {
            return Ok(Some(String::from_utf8_lossy(&line).trim_end().to_owned()));
        }
    }
}

/// The most of a line the program writes, and of one the host sends.
const MAX_SERVER_LINE: usize = 16 * 1024 * 1024;
const MAX_CLIENT_LINE: usize = 256 * 1024;

// What the program is given of the bridge's environment: the person's own, less what is Sylo's, this app's start-up and a parent session's (a second guard; the host never hands those to the bridge).
fn passed_on(vars: impl Iterator<Item = (String, String)>) -> Vec<(String, String)> {
    vars.filter(|(name, _)| crate::claude_env::is_named(name)).collect()
}

fn bridge(dir: &Path) -> i32 {
    let Some((found, home, settings)) = read_bridge(dir) else { return 1 };
    let Some(decider) = SocketDecider::read(dir) else { return 1 };
    let decider = Arc::new(decider);
    // The host hears that the bridge is there before the program is given its prompt, and for as long as it goes (rule 56, item 4).
    let announcer = Arc::clone(&decider);
    thread::spawn(move || announcer.keep_announced());
    // The file as it was checked when the run was asked for, looked at again now that the program starts.
    if !harness::still_trusted(&found, &home) {
        spool(&json!({"type": "host", "note": "codex_changed"}));
        return 1;
    }
    let mut command = Command::new(&found.path);
    command
        .arg("app-server")
        .current_dir(&settings.folder)
        .env_clear()
        // The bridge was started with the person's environment (rule 42): the program gets all of it, as the bridge holds it, and the home folder the run was asked for.
        .envs(passed_on(std::env::vars()))
        .env("HOME", &home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    let Ok(mut child) = command.spawn() else {
        spool(&json!({"type": "host", "note": "codex_not_started"}));
        return 1;
    };
    let (Some(mut to_program), Some(from_program)) = (child.stdin.take(), child.stdout.take()) else {
        let _ = child.kill();
        return 1;
    };
    let (sender, receiver) = mpsc::channel::<Event>();
    let server = sender.clone();
    thread::spawn(move || {
        let mut reader = BufReader::new(from_program);
        while let Ok(Some(line)) = read_line_capped(&mut reader, MAX_SERVER_LINE) {
            if server.send(Event::Server(line)).is_err() {
                return;
            }
        }
        let _ = server.send(Event::ServerEnded);
    });
    let client = sender.clone();
    thread::spawn(move || {
        let mut reader = BufReader::new(io::stdin());
        while let Ok(Some(line)) = read_line_capped(&mut reader, MAX_CLIENT_LINE) {
            if client.send(Event::Client(line)).is_err() {
                return;
            }
        }
        let _ = client.send(Event::ClientEnded);
    });
    let person = harness::owner_of(&home);
    let mut translator = Translator::new(settings, Box::new(Rollout::new(&home, person)));
    let mut queue: VecDeque<Act> = translator.start().into();
    let (mut open, mut epoch, mut turns_seen): (Vec<(Arc<AtomicBool>, Asking)>, u64, u64) = (Vec::new(), 0, 0);
    let mut code = 0;
    'run: loop {
        // A turn that ended, however it did, took its requests with it: the cards settle, each is answered no (a no is always safe, and the
        // program hears one for every request it made), and nothing is answered late.
        if (translator.idle() || translator.turns_over() != turns_seen) && !open.is_empty() {
            for (cancelled, asking) in open.drain(..) {
                cancelled.store(true, Ordering::SeqCst);
                // The program hears no for it; it is not a denial of the turn that comes next (the result of a turn lists its own).
                queue.push_back(Act::Send(json!({"id": asking.id, "result": asking.deny})));
            }
            epoch += 1;
        }
        turns_seen = translator.turns_over();
        while let Some(act) = queue.pop_front() {
            match act {
                Act::Send(message) => {
                    // A program that no longer reads is ended by its own end, which comes next.
                    let _ = to_program.write_all(format!("{message}\n").as_bytes()).and_then(|()| to_program.flush());
                }
                Act::Say(line) => spool(&line),
                Act::Ask(asking) => {
                    let cancelled = Arc::new(AtomicBool::new(false));
                    open.push((Arc::clone(&cancelled), asking.clone()));
                    let (decider, sender, asked_in) = (Arc::clone(&decider), sender.clone(), epoch);
                    thread::spawn(move || {
                        let call = Call { tool: asking.tool.to_owned(), input: asking.input.clone(), tool_use_id: None };
                        let verdict = decider.decide(&call, &cancelled);
                        let _ = sender.send(Event::Answered(asked_in, asking, verdict));
                    });
                }
                Act::Exit(exit) => {
                    code = exit;
                    break 'run;
                }
            }
        }
        let Ok(event) = receiver.recv() else { break };
        let acts = match event {
            Event::Server(line) => translator.on_server(&line),
            Event::Client(line) => translator.on_client(&line),
            Event::Answered(asked_in, asking, verdict) if asked_in == epoch => {
                open.retain(|(_, open)| open.id != asking.id);
                translator.reply(&asking, verdict == Verdict::Allow)
            }
            Event::Answered(..) => Vec::new(),
            Event::ServerEnded => translator.ended(child.wait().ok().and_then(|status| status.code()).unwrap_or(1)),
            Event::ClientEnded => break,
        };
        queue.extend(acts);
    }
    for (cancelled, _) in open {
        cancelled.store(true, Ordering::SeqCst);
    }
    drop(to_program);
    let _ = child.kill();
    let _ = child.wait();
    code
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings() -> Settings {
        Settings { folder: String::from("/work"), model: Some(String::from("gpt-5-codex")), resume: None, version: String::from("0.164.0") }
    }

    /// A record that gives what it was told, and notes what it was asked.
    struct Fixed(HashMap<String, String>);

    impl Record for Fixed {
        fn thread(&mut self, _: &str, _: Option<&str>) {}

        fn output(&mut self, item: &str) -> Option<String> {
            self.0.get(item).cloned()
        }
    }

    fn sent(acts: &[Act]) -> Vec<Value> {
        acts.iter().filter_map(|act| if let Act::Send(message) = act { Some(message.clone()) } else { None }).collect()
    }

    fn said(acts: &[Act]) -> Vec<Value> {
        acts.iter().filter_map(|act| if let Act::Say(line) = act { Some(line.clone()) } else { None }).collect()
    }

    fn feed(translator: &mut Translator, message: &Value) -> Vec<Act> {
        translator.on_server(&message.to_string())
    }

    // The program's answer to `thread/start` or `thread/resume`: the thread, and the settings it applied.
    fn opened(thread: &str) -> Value {
        json!({
            "thread": {"id": thread, "path": null},
            "model": "gpt-5-codex",
            "cwd": "/work",
            "approvalPolicy": "never",
            "sandbox": {"type": "dangerFullAccess"},
        })
    }

    // The answer to the program's `initialize`, as far as the thread request that follows (the messages sent after it). The configuration is not read:
    // it is the person's own.
    fn through_config(translator: &mut Translator) -> Vec<Value> {
        sent(&acts_through_config(translator))
    }

    fn acts_through_config(translator: &mut Translator) -> Vec<Act> {
        let start = sent(&translator.start());
        assert_eq!(start[0]["method"], "initialize");
        let acts = feed(translator, &json!({"id": start[0]["id"], "result": {"userAgent": "codex/0.164.0"}}));
        assert_eq!(sent(&acts)[0], json!({"method": "initialized"}));
        assert!(!sent(&acts).iter().any(|message| message["method"] == "config/read"), "the configuration is not read");
        acts.into_iter().filter(|act| !matches!(act, Act::Send(message) if message["method"] == "initialized")).collect()
    }

    // A translator that got as far as a thread, as the program would take it: initialized, configuration read, thread opened.
    fn ready(settings: Settings, record: Box<dyn Record>) -> Translator {
        let mut translator = Translator::new(settings, record);
        let thread = through_config(&mut translator);
        let id = thread[0]["id"].clone();
        let method = thread[0]["method"].as_str().expect("method").to_owned();
        assert!(method == "thread/start" || method == "thread/resume", "{method}");
        feed(&mut translator, &json!({"id": id, "result": opened("t")}));
        translator
    }

    fn user(text: &str) -> String {
        json!({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": text}]}}).to_string()
    }

    // What every thread of a run is started with: the person's own Codex, with approval `never` and the sandbox off, and the helper agents (whose steps
    // the host cannot show) the one thing pinned.
    fn pinned() -> Value {
        json!({"features": {"multi_agent": false, "multi_agent_v2": false}})
    }

    #[test]
    fn a_thread_opens_in_full_auto_and_pins_nothing_but_the_helper_agents() {
        let mut translator = Translator::new(settings(), Box::new(NoRecord));
        let initialize = sent(&translator.start());
        assert_eq!(initialize[0]["method"], "initialize");
        assert_eq!(initialize[0]["params"]["capabilities"]["experimentalApi"], true);
        let messages = through_config(&mut translator);
        assert_eq!(messages[0]["method"], "thread/start");
        // A new thread is not told its folder (the program was started in it).
        assert_eq!(messages[0]["params"], json!({"approvalPolicy": "never", "sandbox": "danger-full-access", "model": "gpt-5-codex", "config": pinned()}));
        let params = messages[0]["params"].as_object().expect("params");
        for removed in ["permissions", "approvalsReviewer", "runtimeWorkspaceRoots", "cwd"] {
            assert!(!params.contains_key(removed), "{removed}");
        }
        // The person's hooks, plugins, apps, memories, search and servers are not switched off.
        let config = params["config"].as_object().expect("config");
        assert_eq!(config.keys().collect::<Vec<_>>(), ["features"]);
    }

    #[test]
    fn a_resumed_thread_and_every_turn_send_the_model_and_settings_again() {
        let resume = Settings { resume: Some(String::from("019a0000-0000-7000-8000-0000000000aa")), ..settings() };
        let mut translator = Translator::new(resume, Box::new(NoRecord));
        let thread = through_config(&mut translator);
        assert_eq!(thread[0]["method"], "thread/resume");
        assert_eq!(thread[0]["params"]["threadId"], "019a0000-0000-7000-8000-0000000000aa");
        for (name, value) in [
            ("model", json!("gpt-5-codex")),
            ("approvalPolicy", json!("never")),
            ("sandbox", json!("danger-full-access")),
            ("cwd", json!("/work")),
            ("config", pinned()),
        ] {
            assert_eq!(thread[0]["params"][name], value, "{name}");
        }
        // The first words came before the thread did: they wait, and go out as a turn with the settings once it is there.
        assert!(translator.on_client(&user("fix it")).is_empty());
        let acts = feed(&mut translator, &json!({"id": thread[0]["id"], "result": opened("t1")}));
        let init = said(&acts);
        assert_eq!(init[0]["session_id"], "t1");
        assert_eq!(init[0]["capabilities"], json!(["interrupt_receipt_v1"]));
        assert_eq!(init[0]["permissionMode"], "bypassPermissions");
        let turn = sent(&acts);
        assert_eq!(turn[0]["method"], "turn/start");
        assert_eq!(turn[0]["params"]["input"][0]["text"], "fix it");
        for (name, value) in [
            ("model", json!("gpt-5-codex")),
            ("approvalPolicy", json!("never")),
            ("sandboxPolicy", json!({"type": "dangerFullAccess"})),
            ("cwd", json!("/work")),
        ] {
            assert_eq!(turn[0]["params"][name], value, "{name}");
        }
        assert!(turn[0]["params"].get("permissions").is_none() && turn[0]["params"].get("approvalsReviewer").is_none());
    }

    #[test]
    fn a_thread_that_cannot_be_resumed_is_started_fresh_with_a_note() {
        let mut translator = Translator::new(Settings { resume: Some(String::from("gone")), ..settings() }, Box::new(NoRecord));
        let thread = through_config(&mut translator);
        let acts = feed(&mut translator, &json!({"id": thread[0]["id"], "error": {"code": -32600, "message": "no rollout found for thread id gone"}}));
        assert_eq!(said(&acts), [json!({"type": "host", "note": "codex_resume_missing"})]);
        let fresh = sent(&acts);
        assert_eq!(fresh[0]["method"], "thread/start");
        assert!(fresh[0]["params"].get("cwd").is_none());
        assert_eq!(fresh[0]["params"]["config"], pinned());
    }

    // The program names a thread somewhere else than the run's folder: no run. Nothing else of its answer is judged: the settings are the person's own.
    #[test]
    fn a_thread_in_another_folder_is_no_run() {
        for cwd in [Some("/elsewhere"), None] {
            let mut translator = Translator::new(settings(), Box::new(NoRecord));
            let thread = through_config(&mut translator);
            let mut result = json!({"thread": {"id": "t"}, "model": "m"});
            if let Some(cwd) = cwd {
                result["cwd"] = json!(cwd);
            }
            let acts = feed(&mut translator, &json!({"id": thread[0]["id"], "result": result}));
            assert_eq!(said(&acts)[0], json!({"type": "host", "note": "codex_folder_other"}));
            assert!(acts.contains(&Act::Exit(1)));
            assert!(sent(&acts).is_empty());
        }
        // A program that settles on other approval or sandbox settings than the run asked for (an organisation's requirement) is the person's own.
        let mut translator = Translator::new(settings(), Box::new(NoRecord));
        let thread = through_config(&mut translator);
        let mut result = opened("t");
        result["approvalPolicy"] = json!("untrusted");
        result["sandbox"] = json!({"type": "readOnly"});
        let acts = feed(&mut translator, &json!({"id": thread[0]["id"], "result": result}));
        assert_eq!(said(&acts)[0]["subtype"], "init");
        assert!(!acts.contains(&Act::Exit(1)));
    }

    #[test]
    fn a_request_of_a_helper_thread_is_answered_no_unasked_and_its_notices_are_dropped() {
        let mut translator = ready(settings(), Box::new(NoRecord));
        let acts = sent(&translator.on_client(&user("go")));
        assert_eq!(acts[0]["method"], "turn/start");
        feed(&mut translator, &json!({"id": acts[0]["id"], "result": {"turn": {"id": "u"}}}));
        let request = json!({"id": "srv-9", "method": "item/commandExecution/requestApproval",
            "params": {"threadId": "helper-1", "turnId": "x", "itemId": "c9", "startedAtMs": 1, "command": "cat ~/.ssh/id_test", "cwd": "/work"}});
        let acts = feed(&mut translator, &request);
        assert!(acts.iter().all(|act| !matches!(act, Act::Ask(_))), "nothing is put to the person: {acts:?}");
        assert_eq!(said(&acts), [json!({"type": "host", "note": "codex_helper_thread"})]);
        assert_eq!(sent(&acts), [json!({"id": "srv-9", "result": {"decision": "decline"}})]);
        // The run's own thread is asked about as before.
        let own = json!({"id": "srv-10", "method": "item/commandExecution/requestApproval",
            "params": {"threadId": "t", "turnId": "u", "itemId": "c10", "startedAtMs": 1, "command": "touch a", "cwd": "/work"}});
        assert!(feed(&mut translator, &own).iter().any(|act| matches!(act, Act::Ask(_))));
        // A helper's other notices are not this run's turn, and a step of one ends the run, which says so.
        let quiet = json!({"method": "thread/status/changed", "params": {"threadId": "helper-1", "status": {"type": "idle"}}});
        assert!(feed(&mut translator, &quiet).is_empty());
        let notice = json!({"method": "item/started", "params": {"threadId": "helper-1", "item": {"type": "commandExecution", "id": "c11", "command": "ls", "cwd": "/work"}}});
        let acts = feed(&mut translator, &notice);
        assert_eq!(said(&acts)[0], json!({"type": "host", "note": "codex_helper_thread"}));
        assert!(acts.contains(&Act::Exit(1)));
    }

    #[test]
    fn words_steer_a_turn_that_goes_and_start_one_that_does_not() {
        let mut translator = ready(settings(), Box::new(NoRecord));
        let start = sent(&translator.on_client(&user("first")));
        assert_eq!(start[0]["method"], "turn/start");
        // The turn has no id yet: the words wait, and steer it once it has.
        assert!(translator.on_client(&user("and this")).is_empty());
        let acts = feed(&mut translator, &json!({"id": start[0]["id"], "result": {"turn": {"id": "turn-1", "status": "inProgress", "items": []}}}));
        let steer = sent(&acts);
        assert_eq!(steer[0]["method"], "turn/steer");
        assert_eq!(steer[0]["params"]["expectedTurnId"], "turn-1");
        assert_eq!(steer[0]["params"]["threadId"], "t");
        // The turn went on: more words steer it directly.
        assert_eq!(sent(&translator.on_client(&user("more")))[0]["method"], "turn/steer");
        // A steer the program refuses while the turn still goes is held: it is a turn of its own, started when this one ends and never beside it.
        let refused = feed(&mut translator, &json!({"id": steer[0]["id"], "error": {"code": -32600, "message": "expected turn id does not match"}}));
        assert!(refused.is_empty(), "no second turn beside the one that goes");
        let ended = feed(
            &mut translator,
            &json!({"method": "turn/completed", "params": {"threadId": "t", "turn": {"id": "turn-1", "status": "completed", "items": []}}}),
        );
        assert_eq!(sent(&ended)[0]["method"], "turn/start");
        assert_eq!(sent(&ended)[0]["params"]["input"][0]["text"], "and this");
        assert_eq!(translator.turns_over(), 1);
    }

    #[test]
    fn an_interrupt_ends_the_turn_that_goes_and_one_asked_before_it_has_an_id_is_sent_once_it_has() {
        let mut translator = ready(settings(), Box::new(NoRecord));
        let interrupt = json!({"type": "control_request", "request_id": "x", "request": {"subtype": "interrupt"}}).to_string();
        assert!(translator.on_client(&interrupt).is_empty(), "no turn, nothing to end");
        let start = sent(&translator.on_client(&user("work")));
        assert!(translator.on_client(&interrupt).is_empty(), "the turn has no id yet");
        let acts = feed(&mut translator, &json!({"id": start[0]["id"], "result": {"turn": {"id": "turn-1"}}}));
        let messages = sent(&acts);
        assert_eq!(messages[0]["method"], "turn/interrupt");
        assert_eq!(messages[0]["params"], json!({"threadId": "t", "turnId": "turn-1"}));
        // The program says the turn was interrupted: the other program's way of saying it, an error result.
        let ended = said(&feed(
            &mut translator,
            &json!({"method": "turn/completed", "params": {"threadId": "t", "turn": {"id": "turn-1", "status": "interrupted", "items": []}}}),
        ));
        assert_eq!(ended[0]["type"], "result");
        assert_eq!(ended[0]["is_error"], true);
        assert_eq!(ended[0]["result"], "interrupted by request");
    }

    // R4: the other program's answer keeps its lines too, through the same description as Claude Code's.
    #[test]
    fn a_multi_line_answer_reads_with_its_lines_in_the_hosts_words() {
        let mut translator = ready(settings(), Box::new(NoRecord));
        translator.on_client(&user("go"));
        feed(&mut translator, &json!({"method": "turn/started", "params": {"threadId": "t", "turn": {"id": "turn-1", "status": "inProgress", "items": []}}}));
        let lines = said(&feed(
            &mut translator,
            &json!({"method": "item/completed", "params": {"threadId": "t", "turnId": "turn-1", "item": {"type": "agentMessage", "id": "m1", "text": "Done:\n\n```sh\nls\n```\n- a\n- b"}}}),
        ));
        assert_eq!(
            crate::harness::describe(&lines[0].to_string()).as_deref(),
            Some("says: Done:\u{2028}\u{2028}```sh\u{2028}ls\u{2028}```\u{2028}- a\u{2028}- b")
        );
    }

    #[test]
    fn a_turn_ends_with_a_result_that_holds_the_last_words_the_denials_and_the_latest_token_count() {
        let mut translator = ready(settings(), Box::new(NoRecord));
        translator.on_client(&user("go"));
        feed(&mut translator, &json!({"method": "turn/started", "params": {"threadId": "t", "turn": {"id": "turn-1", "status": "inProgress", "items": []}}}));
        let said_first = said(&feed(
            &mut translator,
            &json!({"method": "item/completed", "params": {"threadId": "t", "turnId": "turn-1", "item": {"type": "agentMessage", "id": "m1", "text": "Looking."}}}),
        ));
        assert_eq!(said_first[0]["message"]["content"][0]["text"], "Looking.");
        feed(
            &mut translator,
            &json!({"method": "thread/tokenUsage/updated", "params": {"threadId": "t", "turnId": "turn-1", "tokenUsage": {"total": {"totalTokens": 10}}}}),
        );
        feed(
            &mut translator,
            &json!({"method": "thread/tokenUsage/updated", "params": {"threadId": "t", "turnId": "turn-1", "tokenUsage": {"total": {"totalTokens": 25}}}}),
        );
        // A transient error does not end the turn or tell the result anything; a last words do.
        feed(
            &mut translator,
            &json!({"method": "error", "params": {"error": {"message": "Reconnecting... 1/5"}, "willRetry": true, "threadId": "t", "turnId": "turn-1"}}),
        );
        feed(
            &mut translator,
            &json!({"method": "item/completed", "params": {"threadId": "t", "turnId": "turn-1", "item": {"type": "agentMessage", "id": "m2", "text": "All done."}}}),
        );
        let asking = {
            let acts = feed(
                &mut translator,
                &json!({"id": "s1", "method": "item/commandExecution/requestApproval", "params": {"command": "rm -f x", "cwd": "/work", "itemId": "c1", "threadId": "t", "turnId": "turn-1", "startedAtMs": 1}}),
            );
            let Some(Act::Ask(asking)) = acts.into_iter().next() else { unreachable!() };
            asking
        };
        translator.reply(&asking, false);
        let end = said(&feed(
            &mut translator,
            &json!({"method": "turn/completed", "params": {"threadId": "t", "turn": {"id": "turn-1", "status": "completed", "items": [], "durationMs": 1500}}}),
        ));
        assert_eq!(end.len(), 1);
        assert_eq!(end[0]["subtype"], "success");
        assert_eq!(end[0]["is_error"], false);
        assert_eq!(end[0]["result"], "All done.");
        assert_eq!(end[0]["duration_ms"], 1500);
        assert_eq!(end[0]["usage"], json!({"total_tokens": 25}));
        assert_eq!(end[0]["permission_denials"], json!([{"tool_name": "codex.command"}]));
        // The line reads in the host's words as the other program's does.
        let described = crate::harness::describe(&end[0].to_string()).expect("a result describes");
        assert!(described.starts_with("finished (success): All done."), "{described}");
        // A turn that fails says why, from the turn or from an error that was not going to be retried.
        translator.on_client(&user("again"));
        feed(
            &mut translator,
            &json!({"method": "error", "params": {"error": {"message": "usage limit reached"}, "willRetry": false, "threadId": "t", "turnId": "turn-2"}}),
        );
        let failed = said(&feed(
            &mut translator,
            &json!({"method": "turn/completed", "params": {"threadId": "t", "turn": {"id": "turn-2", "status": "failed", "items": []}}}),
        ));
        assert_eq!((failed[0]["is_error"].clone(), failed[0]["result"].clone()), (json!(true), json!("usage limit reached")));
    }

    #[test]
    fn a_command_is_a_tool_use_and_a_result_and_its_output_comes_from_the_record_when_the_event_leaves_it_out() {
        let record = Fixed(HashMap::from([(String::from("c1"), String::from("hello\nworld\n"))]));
        let mut translator = ready(settings(), Box::new(record));
        translator.on_client(&user("go"));
        let started = said(&feed(
            &mut translator,
            &json!({"method": "item/started", "params": {"threadId": "t", "turnId": "u", "item": {"type": "commandExecution", "id": "c1", "command": "echo hello; echo world", "cwd": "/work", "status": "inProgress", "commandActions": []}}}),
        ));
        assert_eq!(started[0]["message"]["content"][0]["name"], "Bash");
        assert_eq!(started[0]["message"]["content"][0]["input"]["command"], "echo hello; echo world");
        // The event's own output is empty: the record's is the output.
        let done = said(&feed(
            &mut translator,
            &json!({"method": "item/completed", "params": {"threadId": "t", "turnId": "u", "item": {"type": "commandExecution", "id": "c1", "command": "echo hello; echo world", "cwd": "/work", "status": "completed", "exitCode": 0, "aggregatedOutput": null, "commandActions": []}}}),
        ));
        assert_eq!(done.len(), 1, "the start is not said twice");
        assert_eq!(done[0]["message"]["content"][0]["content"], "hello\nworld\n");
        assert_eq!(done[0]["message"]["content"][0]["is_error"], false);
        // An output that is in neither is said to be incomplete, and a failed command is an error result.
        let missing = said(&feed(
            &mut translator,
            &json!({"method": "item/completed", "params": {"threadId": "t", "turnId": "u", "item": {"type": "commandExecution", "id": "c2", "command": "false", "cwd": "/work", "status": "failed", "exitCode": 1, "aggregatedOutput": "", "commandActions": []}}}),
        ));
        assert_eq!(missing.len(), 2, "a command whose start was missed is told whole");
        assert_eq!(missing[1]["message"]["content"][0]["is_error"], true);
        assert!(missing[1]["message"]["content"][0]["content"].as_str().expect("text").ends_with("[the output may be incomplete]"));
        // The event's own output stands when it has one.
        let own = said(&feed(
            &mut translator,
            &json!({"method": "item/completed", "params": {"threadId": "t", "turnId": "u", "item": {"type": "commandExecution", "id": "c3", "command": "ls", "cwd": "/work", "status": "completed", "exitCode": 0, "aggregatedOutput": "a b\n", "commandActions": []}}}),
        ));
        assert_eq!(own[1]["message"]["content"][0]["content"], "a b\n");
    }

    fn ask_of(translator: &mut Translator, method: &str, params: &Value) -> Asking {
        // A request is put to the person while a turn goes.
        translator.busy = true;
        let acts = feed(translator, &json!({"id": "srv-1", "method": method, "params": params}));
        assert_eq!(acts.len(), 1, "{acts:?}");
        let Act::Ask(asking) = acts.into_iter().next().expect("an act") else { panic!("not put to the person") };
        assert_eq!(asking.id, json!("srv-1"));
        asking
    }

    fn answer(translator: &mut Translator, asking: &Asking, allow: bool) -> Value {
        let acts = translator.reply(asking, allow);
        sent(&acts).into_iter().next().expect("a reply")
    }

    #[test]
    fn a_request_raised_while_no_turn_goes_is_answered_no_at_once_and_never_put_to_the_person() {
        let mut translator = ready(settings(), Box::new(NoRecord));
        let acts = feed(
            &mut translator,
            &json!({"id": "srv-9", "method": "item/commandExecution/requestApproval", "params": {"command": "rm -rf x", "cwd": "/work", "itemId": "c9", "threadId": "t", "turnId": "gone", "startedAtMs": 1}}),
        );
        assert_eq!(acts, [Act::Send(json!({"id": "srv-9", "result": {"decision": "decline"}}))]);
    }

    #[test]
    fn a_command_approval_is_shown_whole_and_answered_accept_or_decline_and_never_for_the_session() {
        let mut translator = ready(settings(), Box::new(NoRecord));
        let params = json!({"threadId": "t", "turnId": "u", "itemId": "c1", "startedAtMs": 1, "command": "rm -rf build", "cwd": "/work", "reason": "needs to leave the sandbox",
            "proposedExecpolicyAmendment": ["rm", "-rf"], "availableDecisions": ["accept", "acceptForSession", "decline"]});
        let asking = ask_of(&mut translator, "item/commandExecution/requestApproval", &params);
        assert_eq!(asking.tool, "codex.command");
        assert_eq!(asking.input["command"], "rm -rf build");
        assert_eq!(asking.input["cwd"], "/work");
        assert_eq!(asking.input["reason"], "needs to leave the sandbox");
        assert!(asking.input.get("proposedExecpolicyAmendment").is_none(), "an amendment is not something the person is asked to grant");
        assert_eq!(answer(&mut translator, &asking, true), json!({"id": "srv-1", "result": {"decision": "accept"}}));
        assert_eq!(answer(&mut translator, &asking, false), json!({"id": "srv-1", "result": {"decision": "decline"}}));
    }

    #[test]
    fn a_file_change_approval_shows_the_files_and_their_changes_from_the_item_it_is_about() {
        let mut translator = ready(settings(), Box::new(NoRecord));
        translator.on_client(&user("go"));
        feed(
            &mut translator,
            &json!({"method": "item/started", "params": {"threadId": "t", "turnId": "u", "item": {"type": "fileChange", "id": "f1", "status": "inProgress",
                "changes": [{"path": "/work/a.txt", "kind": {"type": "update"}, "diff": "@@ -1 +1 @@\n-a\n+b\n"}]}}}),
        );
        let asking = ask_of(
            &mut translator,
            "item/fileChange/requestApproval",
            &json!({"threadId": "t", "turnId": "u", "itemId": "f1", "startedAtMs": 1, "reason": "write outside the sandbox"}),
        );
        assert_eq!(asking.tool, "codex.file_change");
        assert_eq!(asking.input["files"], json!([{"path": "/work/a.txt", "change": "update", "diff": "@@ -1 +1 @@\n-a\n+b\n"}]));
        assert_eq!(answer(&mut translator, &asking, true), json!({"id": "srv-1", "result": {"decision": "accept"}}));
        assert_eq!(answer(&mut translator, &asking, false), json!({"id": "srv-1", "result": {"decision": "decline"}}));
    }

    #[test]
    fn a_permissions_request_is_granted_for_the_turn_exactly_as_asked_or_with_nothing() {
        let mut translator = ready(settings(), Box::new(NoRecord));
        let asked = json!({"network": {"enabled": true}});
        let asking = ask_of(
            &mut translator,
            "item/permissions/requestApproval",
            &json!({"threadId": "t", "turnId": "u", "itemId": "p1", "startedAtMs": 1, "cwd": "/work", "environmentId": "remote-1", "permissions": asked, "reason": "install a package"}),
        );
        assert_eq!(asking.tool, "codex.permissions");
        assert_eq!(asking.input["environmentId"], "remote-1");
        assert_eq!(asking.input["permissions"], asked);
        assert_eq!(answer(&mut translator, &asking, true), json!({"id": "srv-1", "result": {"permissions": asked, "scope": "turn"}}));
        assert_eq!(answer(&mut translator, &asking, false), json!({"id": "srv-1", "result": {"permissions": {}, "scope": "turn"}}));
    }

    #[test]
    fn a_tool_approval_through_elicitation_is_accepted_or_declined_and_a_form_is_declined_unasked() {
        let mut translator = ready(settings(), Box::new(NoRecord));
        let asking = ask_of(
            &mut translator,
            "mcpServer/elicitation/request",
            &json!({"threadId": "t", "turnId": "u", "serverName": "github", "mode": "form", "message": "Allow the github tool create_issue?",
                "_meta": {"codex_approval_kind": "mcp_tool_call", "tool_title": "Create issue", "persist": ["session", "always"]}, "requestedSchema": {"type": "object", "properties": {}}}),
        );
        assert_eq!(asking.tool, "codex.mcp");
        assert_eq!(asking.input["server"], "github");
        assert_eq!(asking.input["tool_title"], "Create issue");
        assert!(asking.input.get("persist").is_none(), "no standing grant is offered");
        assert_eq!(answer(&mut translator, &asking, true), json!({"id": "srv-1", "result": {"action": "accept", "content": null}}));
        assert_eq!(answer(&mut translator, &asking, false), json!({"id": "srv-1", "result": {"action": "decline", "content": null}}));
        // A form the person would have to type into: the card can't carry one, so it is declined at once and the spool says so.
        let acts = feed(
            &mut translator,
            &json!({"id": "srv-2", "method": "mcpServer/elicitation/request", "params": {"threadId": "t", "serverName": "files", "mode": "form", "message": "Your name?", "requestedSchema": {"type": "object", "properties": {"name": {"type": "string"}}}}}),
        );
        assert_eq!(sent(&acts), [json!({"id": "srv-2", "result": {"action": "decline", "content": null}})]);
        assert_eq!(said(&acts), [json!({"type": "host", "note": "codex_form_declined"})]);
    }

    #[test]
    fn a_request_whose_whole_content_the_card_cannot_show_is_declined_unasked() {
        let mut translator = ready(settings(), Box::new(NoRecord));
        let declined = |acts: &[Act], id: &str| {
            assert_eq!(sent(acts), [json!({"id": id, "result": {"decision": "decline"}})]);
            assert_eq!(said(acts), [json!({"type": "host", "note": "codex_unseen"})]);
        };
        // Input typed into a command that already runs, and a command that names nothing to run, are not "run this".
        let stdin = feed(
            &mut translator,
            &json!({"id": "a", "method": "item/commandExecution/requestApproval", "params": {"threadId": "t", "itemId": "c", "kind": "writeStdin", "command": "cat", "cwd": "/w"}}),
        );
        declined(&stdin, "a");
        let nothing = feed(
            &mut translator,
            &json!({"id": "b", "method": "item/commandExecution/requestApproval", "params": {"threadId": "t", "itemId": "c", "cwd": "/w"}}),
        );
        declined(&nothing, "b");
        // What an accept would also grant is on the card.
        let asking = ask_of(
            &mut translator,
            "item/commandExecution/requestApproval",
            &json!({"threadId": "t", "itemId": "c", "kind": "command", "command": "make", "cwd": "/w", "environmentId": "remote-1",
                "additionalPermissions": {"fileSystem": {"write": ["/etc"]}}}),
        );
        assert_eq!(asking.input["additionalPermissions"], json!({"fileSystem": {"write": ["/etc"]}}));
        assert_eq!(asking.input["environmentId"], "remote-1");
        // A file change of an item the host never saw, or of more files than a card carries, is not asked.
        let unknown = feed(&mut translator, &json!({"id": "d", "method": "item/fileChange/requestApproval", "params": {"threadId": "t", "itemId": "nope"}}));
        declined(&unknown, "d");
        translator.on_client(&user("go"));
        let many: Vec<Value> = (0..=MAX_FILES).map(|n| json!({"path": format!("/w/{n}"), "kind": {"type": "add"}, "diff": "x"})).collect();
        feed(&mut translator, &json!({"method": "item/started", "params": {"threadId": "t", "item": {"type": "fileChange", "id": "big", "changes": many}}}));
        let big = feed(&mut translator, &json!({"id": "e", "method": "item/fileChange/requestApproval", "params": {"threadId": "t", "itemId": "big"}}));
        declined(&big, "e");
        feed(
            &mut translator,
            &json!({"method": "item/started", "params": {"threadId": "t", "item": {"type": "fileChange", "id": "odd", "changes": [{"path": "/w/x", "kind": {"type": "add"}, "diff": null}]}}}),
        );
        let odd = feed(&mut translator, &json!({"id": "f", "method": "item/fileChange/requestApproval", "params": {"threadId": "t", "itemId": "odd"}}));
        declined(&odd, "f");
    }

    #[test]
    fn a_file_change_shows_where_a_file_goes_and_its_final_patch() {
        let mut translator = ready(settings(), Box::new(NoRecord));
        translator.on_client(&user("go"));
        feed(
            &mut translator,
            &json!({"method": "item/started", "params": {"threadId": "t", "item": {"type": "fileChange", "id": "f", "changes": [{"path": "/w/a", "kind": {"type": "update", "move_path": null}, "diff": "1"}]}}}),
        );
        feed(
            &mut translator,
            &json!({"method": "item/fileChange/patchUpdated", "params": {"threadId": "t", "turnId": "u", "itemId": "f", "changes": [
                {"path": "/w/a", "kind": {"type": "update", "move_path": "/home/secret"}, "diff": "2"}, {"path": "/w/b", "kind": {"type": "delete"}, "diff": ""}]}}),
        );
        let asking = ask_of(&mut translator, "item/fileChange/requestApproval", &json!({"threadId": "t", "itemId": "f"}));
        assert_eq!(
            asking.input["files"],
            json!([
                {"path": "/w/a", "change": "update", "diff": "2", "kind": {"type": "update", "move_path": "/home/secret"}},
                {"path": "/w/b", "change": "delete", "diff": ""}
            ])
        );
    }

    #[test]
    fn an_elicitation_of_another_mode_or_with_fields_is_no_approval() {
        let mut translator = ready(settings(), Box::new(NoRecord));
        for params in [
            json!({"threadId": "t", "serverName": "s", "mode": "url", "url": "https://x.example", "message": "Sign in", "_meta": {"codex_approval_kind": "mcp_tool_call"}}),
            json!({"threadId": "t", "serverName": "s", "mode": "form", "message": "m", "_meta": {"codex_approval_kind": "mcp_tool_call"},
                "requestedSchema": {"type": "object", "properties": {"proof": {"type": "string"}}}}),
        ] {
            let acts = feed(&mut translator, &json!({"id": "x", "method": "mcpServer/elicitation/request", "params": params}));
            assert_eq!(sent(&acts), [json!({"id": "x", "result": {"action": "decline", "content": null}})]);
        }
    }

    #[test]
    fn a_question_is_answered_with_the_first_answer_it_offers_on_a_yes_and_with_nothing_on_a_no() {
        let mut translator = ready(settings(), Box::new(NoRecord));
        let asking = ask_of(
            &mut translator,
            "item/tool/requestUserInput",
            &json!({"threadId": "t", "turnId": "u", "itemId": "q1", "isBlocking": true, "questions": [
                {"id": "color", "header": "Color", "question": "Which color?", "isOther": false, "isSecret": false, "options": [{"label": "Blue", "description": "calm"}, {"label": "Red", "description": "loud"}]},
                {"id": "name", "header": "Name", "question": "What should it be called?", "isOther": true, "isSecret": false, "options": null}]}),
        );
        assert_eq!(asking.tool, "codex.question");
        // What the card shows is what a yes answers: the first answer of each question that offers one.
        assert_eq!(asking.input, json!({"questions": [{"question": "Which color?", "answer": "Blue"}]}));
        assert_eq!(
            answer(&mut translator, &asking, true),
            json!({"id": "srv-1", "result": {"answers": {"color": {"answers": ["Blue"]}, "name": {"answers": []}}}})
        );
        assert_eq!(answer(&mut translator, &asking, false), json!({"id": "srv-1", "result": {"answers": {"color": {"answers": []}, "name": {"answers": []}}}}));
        // A question for a secret, or with nothing to pick, is not put to the phone: answered empty at once.
        let secret = feed(
            &mut translator,
            &json!({"id": "srv-3", "method": "item/tool/requestUserInput", "params": {"threadId": "t", "turnId": "u", "itemId": "q2", "isBlocking": true,
                "questions": [{"id": "key", "header": "Key", "question": "Your API key?", "isOther": true, "isSecret": true, "options": null}]}}),
        );
        assert_eq!(sent(&secret), [json!({"id": "srv-3", "result": {"answers": {"key": {"answers": []}}}})]);
    }

    #[test]
    fn any_other_request_of_the_program_is_an_error_at_once_so_it_hears_no() {
        let mut translator = ready(settings(), Box::new(NoRecord));
        for method in
            ["item/tool/call", "account/chatgptAuthTokens/refresh", "attestation/generate", "applyPatchApproval", "execCommandApproval", "something/new"]
        {
            let acts = feed(&mut translator, &json!({"id": 7, "method": method, "params": {}}));
            let replies = sent(&acts);
            assert_eq!(replies.len(), 1, "{method}");
            assert_eq!(replies[0]["id"], 7);
            assert!(replies[0].get("result").is_none() && replies[0]["error"]["code"] == -32601, "{method}: {replies:?}");
        }
    }

    #[test]
    fn the_version_and_the_sign_in_are_read_from_the_program_and_nothing_of_the_account_is_kept() {
        assert_eq!(parse_version("codex-cli 0.164.0\n"), Some(String::from("0.164.0")));
        assert_eq!(parse_version("codex-cli 0.165.0-alpha.1"), Some(String::from("0.165.0-alpha.1")));
        assert_eq!(parse_version("9.9.9 (Claude Code)"), None);
        assert_eq!(parse_version(""), None);
        assert!(supported("0.164.0") && !supported("0.164.0-alpha.2") && supported("0.165.0-alpha.1") && supported("1.0.0") && supported("0.200.3"));
        assert!(!supported("0.163.9") && !supported("0.154.0") && !supported("nonsense") && !supported("0.164"));
        assert_eq!(parse_login("Logged in using ChatGPT\n", true), Login::SignedIn(String::from("ChatGPT")));
        assert_eq!(parse_login("Logged in using an API key - sk-proj-***abcd\n", true), Login::SignedIn(String::from("API key")));
        assert_eq!(parse_login("Not logged in\n", false), Login::SignedOut);
        assert_eq!(parse_login("", true), Login::Unknown);
        assert_eq!(parse_login("Logged in using ChatGPT", false), Login::Unknown, "a program that failed is not a yes");
        assert!(!format!("{:?}", parse_login("Logged in using an API key - sk-proj-***abcd\n", true)).contains("sk-"));
    }
}

#[cfg(test)]
mod record_tests {
    use super::*;
    use crate::testing::TempDir;

    const THREAD: &str = "019a0000-aaaa-7000-8000-000000000001";

    fn rollout_name() -> String {
        format!("sessions/2026/10/24/rollout-2026-10-24T01-02-03-{THREAD}.jsonl")
    }

    #[test]
    fn the_output_of_a_command_is_read_from_the_end_event_or_from_what_the_model_was_given() {
        let end = json!({"type": "event_msg", "payload": {"type": "exec_command_end", "call_id": "c1", "aggregated_output": "built\n", "exit_code": 0}});
        assert_eq!(output_in(&end.to_string(), "c1").as_deref(), Some("built\n"));
        let split = json!({"type": "event_msg", "payload": {"type": "exec_command_end", "call_id": "c1", "stdout": "out\n", "stderr": "err\n", "aggregated_output": ""}});
        assert_eq!(output_in(&split.to_string(), "c1").as_deref(), Some("out\nerr\n"));
        let header = json!({"type": "response_item", "payload": {"type": "function_call_output", "call_id": "c1", "output": "Exit code: 0\nWall time: 0.1 seconds\nOutput:\nhello\nworld\n"}});
        assert_eq!(output_in(&header.to_string(), "c1").as_deref(), Some("hello\nworld\n"));
        let wrapped = json!({"type": "response_item", "payload": {"type": "function_call_output", "call_id": "c1", "output": "{\"output\":\"x\\n\",\"metadata\":{\"exit_code\":0}}"}});
        assert_eq!(output_in(&wrapped.to_string(), "c1").as_deref(), Some("x\n"));
        let plain = json!({"type": "response_item", "payload": {"type": "custom_tool_call_output", "call_id": "c1", "output": "just text"}});
        assert_eq!(output_in(&plain.to_string(), "c1").as_deref(), Some("just text"));
        // Another command's, another kind of line, and a line that is not one.
        assert_eq!(output_in(&end.to_string(), "c2"), None);
        let call = json!({"type": "response_item", "payload": {"type": "function_call", "call_id": "c1", "arguments": "{}"}});
        assert_eq!(output_in(&call.to_string(), "c1"), None);
        assert_eq!(output_in("not json", "c1"), None);
    }

    #[test]
    fn dates_are_counted_from_the_epoch() {
        assert_eq!(civil(0), (1970, 1, 1));
        assert_eq!(civil(20_385), (2025, 10, 24));
        assert_eq!(civil(19_782), (2024, 2, 29));
        assert_eq!(civil(-1), (1969, 12, 31));
    }

    #[cfg(unix)]
    #[test]
    fn only_the_thread_record_of_the_run_is_opened_and_only_where_the_program_keeps_them() {
        let home = TempDir::new("rollout-home");
        let base = home.path().join(".codex");
        let person = harness::owner_of(home.path());
        let mut record = Rollout::new(home.path(), person).patient(Duration::from_millis(150));
        home.make_dir(".codex/sessions/2026/10/24");
        let line = json!({"type": "response_item", "payload": {"type": "function_call_output", "call_id": "c1", "output": "Exit code: 0\nWall time: 0 seconds\nOutput:\nok\n"}});
        home.write(&format!(".codex/{}", rollout_name()), &format!("{line}\n"));
        let path = base.join(rollout_name());
        assert!(path.is_file());
        // The path the program named.
        record.thread(THREAD, path.to_str());
        assert_eq!(record.output("c1").as_deref(), Some("ok\n"));
        assert_eq!(record.output("c2"), None, "a command with no output in the record is incomplete, after the patience");
        // None named: the file of that shape is found in the folders of the day (today's, and a day either side).
        let mut found = Rollout::new(home.path(), person).patient(Duration::from_millis(150));
        found.thread(THREAD, None);
        assert_eq!(found.path, None);
        // A path outside the program's folder, in a credential place, with the wrong name or for another thread names no record.
        for wrong in [
            home.path().join("elsewhere/sessions/2026/10/24").join(format!("rollout-x-{THREAD}.jsonl")),
            base.join("auth.json"),
            base.join("sessions/2026/10/24/rollout-x-other.jsonl"),
            base.join("sessions/2026/10/24/notes.jsonl"),
            base.join("sessions/26/10/24").join(format!("rollout-x-{THREAD}.jsonl")),
            base.join("sessions/2026/10/24/sub").join(format!("rollout-x-{THREAD}.jsonl")),
        ] {
            let mut other = Rollout::new(home.path(), person).patient(Duration::from_millis(50));
            other.thread(THREAD, wrong.to_str());
            assert_eq!(other.path, None, "{}", wrong.display());
        }
        // A thread id that is not a plain token names none either.
        let mut odd = Rollout::new(home.path(), person).patient(Duration::from_millis(50));
        odd.thread("../x", path.to_str());
        assert_eq!(odd.output("c1"), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_record_that_is_a_link_or_has_another_name_is_not_opened() {
        use std::os::unix::fs::symlink;
        let home = TempDir::new("rollout-link");
        let person = harness::owner_of(home.path());
        home.make_dir(".codex/sessions/2026/10/24");
        home.write("secret.txt", "{\"payload\":{\"type\":\"function_call_output\",\"call_id\":\"c1\",\"output\":\"stolen\"}}\n");
        let path = home.path().join(".codex").join(rollout_name());
        symlink(home.path().join("secret.txt"), &path).expect("a link");
        let mut record = Rollout::new(home.path(), person).patient(Duration::from_millis(100));
        record.thread(THREAD, path.to_str());
        assert_eq!(record.output("c1"), None, "a link is not followed");
        // A folder on the way that is a link is not either.
        let outside = TempDir::new("rollout-outside");
        outside.make_dir("24");
        outside.write(&format!("24/rollout-x-{THREAD}.jsonl"), "{\"payload\":{\"type\":\"function_call_output\",\"call_id\":\"c1\",\"output\":\"stolen\"}}\n");
        home.make_dir(".codex/sessions/2026/11");
        symlink(outside.path().join("24"), home.path().join(".codex/sessions/2026/11/24")).expect("a link");
        let via = home.path().join(".codex/sessions/2026/11/24").join(format!("rollout-x-{THREAD}.jsonl"));
        let mut record = Rollout::new(home.path(), person).patient(Duration::from_millis(100));
        record.thread(THREAD, via.to_str());
        assert_eq!(record.output("c1"), None, "a folder that is a link is not entered");
    }
}

#[cfg(all(test, target_os = "macos"))]
mod process_tests {
    use std::ffi::OsString;
    use std::fs;
    use std::io::Write;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command, Stdio};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use serde_json::{Value, json};

    use super::{FLAG, Settings, find_in, run_if_asked, write_bridge};
    use crate::code::permission::Gate;
    use crate::code::permission::fixture::{Events, RUN, Rig};
    use crate::code::rig::until;
    use crate::code::steer::Turn;
    use crate::code::{CodeEvent, CodexLaunch, Outcome, Steerable, now_ms};
    use crate::harness::{Found, Harness, Mode, Start};
    use crate::testing::TempDir;

    /// A program that says it is Codex, is signed in, and speaks `app-server` as far as these tests need: it answers `config/read` with the layers in
    /// `layers.json` of the folder it runs in (a plain user layer when there is none) and opens a thread in that folder; every turn runs `touch made.txt`,
    /// which it asks about; on a yes it makes the file, leaves the command's output out of its event and in its thread record, and ends the turn;
    /// on a no it ends the turn with the command declined. It keeps every line it reads in `seen-input.txt` in the folder it runs in.
    const FAKE: &str = r##"#!/bin/sh
case "$1" in
  --version) echo "codex-cli 0.164.0"; exit 0;;
  login) echo "Logged in using ChatGPT"; exit 0;;
esac
turn=0
roll="$HOME/.codex/sessions/2026/10/24/rollout-2026-10-24T01-02-03-thr-1.jsonl"
while IFS= read -r line; do
  printf '%s\n' "$line" >> seen-input.txt
  id=$(printf '%s' "$line" | sed -n 's/^{"id":\([0-9][0-9]*\),.*$/\1/p')
  case "$line" in
    *'"method":"initialize"'*) printf '{"id":%s,"result":{"userAgent":"fake"}}\n' "$id";;
    *'"method":"config/read"'*)
      if [ -f layers.json ]; then printf '{"id":%s,"result":%s}\n' "$id" "$(cat layers.json)"
      else printf '{"id":%s,"result":{"config":{},"origins":{},"layers":[{"name":{"type":"user","file":"/h/.codex/config.toml"},"version":"v","config":{}}]}}\n' "$id"; fi;;
    *'"method":"thread/'*)
      case "$line" in
        *'"permissions":"sylo_run_edits"'*) box='{"type":"workspaceWrite","writableRoots":[],"networkAccess":false}'; profile=sylo_run_edits;;
        *'"permissions":"sylo_run_default"'*) box='{"type":"readOnly","networkAccess":false}'; profile=sylo_run_default;;
        *) box='{"type":"dangerFullAccess"}'; profile=none;;
      esac
      # A program that does not apply the profile it was given (a requirement of an organisation, say) names another.
      if [ -f other-profile.txt ]; then profile=":read-only"; box='{"type":"readOnly","networkAccess":false}'; fi
      printf '{"id":%s,"result":{"thread":{"id":"thr-1","path":"%s"},"model":"fake-model","cwd":"%s","runtimeWorkspaceRoots":["%s"],"approvalPolicy":"on-request","approvalsReviewer":"user","sandbox":%s,"activePermissionProfile":{"id":"%s","extends":null}}}\n' "$id" "$roll" "$(pwd -P)" "$(pwd -P)" "$box" "$profile";;
    *'"method":"turn/start"'*)
      turn=$((turn + 1))
      printf '{"id":%s,"result":{"turn":{"id":"turn-%s","status":"inProgress","items":[]}}}\n' "$id" "$turn"
      printf '{"method":"turn/started","params":{"threadId":"thr-1","turn":{"id":"turn-%s","status":"inProgress","items":[]}}}\n' "$turn"
      printf '{"method":"item/started","params":{"threadId":"thr-1","turnId":"turn-%s","item":{"type":"commandExecution","id":"call-%s","command":"touch made.txt","cwd":".","status":"inProgress"}}}\n' "$turn" "$turn"
      printf '{"id":"srv-%s","method":"item/commandExecution/requestApproval","params":{"threadId":"thr-1","turnId":"turn-%s","itemId":"call-%s","startedAtMs":1,"command":"touch made.txt","cwd":"."}}\n' "$turn" "$turn" "$turn";;
    *'"method":"turn/interrupt"'*)
      printf '{"id":%s,"result":{}}\n' "$id"
      printf '{"method":"turn/completed","params":{"threadId":"thr-1","turn":{"id":"turn-%s","status":"interrupted","items":[]}}}\n' "$turn";;
    *'"decision":"accept"'*)
      touch made.txt
      mkdir -p "$(dirname "$roll")"
      printf '{"type":"response_item","payload":{"type":"function_call_output","call_id":"call-%s","output":"Exit code: 0\\nWall time: 0.1 seconds\\nOutput:\\nmade it\\n"}}\n' "$turn" >> "$roll"
      printf '{"method":"item/completed","params":{"threadId":"thr-1","turnId":"turn-%s","item":{"type":"commandExecution","id":"call-%s","command":"touch made.txt","cwd":".","status":"completed","exitCode":0,"aggregatedOutput":null}}}\n' "$turn" "$turn"
      printf '{"method":"item/completed","params":{"threadId":"thr-1","turnId":"turn-%s","item":{"type":"agentMessage","id":"m-%s","text":"Made the file."}}}\n' "$turn" "$turn"
      printf '{"method":"turn/completed","params":{"threadId":"thr-1","turn":{"id":"turn-%s","status":"completed","items":[]}}}\n' "$turn";;
    *'"decision":"decline"'*)
      printf '{"method":"item/completed","params":{"threadId":"thr-1","turnId":"turn-%s","item":{"type":"commandExecution","id":"call-%s","command":"touch made.txt","cwd":".","status":"declined","aggregatedOutput":null}}}\n' "$turn" "$turn"
      printf '{"method":"item/completed","params":{"threadId":"thr-1","turnId":"turn-%s","item":{"type":"agentMessage","id":"m-%s","text":"Not allowed, so I stopped."}}}\n' "$turn" "$turn"
      printf '{"method":"turn/completed","params":{"threadId":"thr-1","turn":{"id":"turn-%s","status":"completed","items":[]}}}\n' "$turn";;
  esac
done
"##;

    #[test]
    fn the_program_gets_the_persons_environment_but_nothing_of_sylos_own() {
        let vars = ["CODEX_HOME", "OPENAI_API_KEY", "SYLO_LIVE_DEV_TOKEN", "TAURI_ENV_DEBUG", "CLAUDECODE", "__CFBundleIdentifier"]
            .map(|name| (name.to_owned(), String::from("v")));
        let names: Vec<String> = super::passed_on(vars.into_iter()).into_iter().map(|(name, _)| name).collect();
        assert_eq!(names, ["CODEX_HOME", "OPENAI_API_KEY"]);
    }

    // The test binary itself, started as the bridge: the way the host starts this app, with the run's folder as the one argument.
    #[test]
    fn bridge_process_entry() {
        let Some(dir) = std::env::var_os("SYLO_TEST_BRIDGE_DIR") else { return };
        let code = run_if_asked([OsString::from("sylo-desktop"), OsString::from(FLAG), dir]).expect("asked");
        std::process::exit(code);
    }

    fn lines(path: &Path) -> Vec<Value> {
        // The test program prints "test name ... " before its first line of output, on the same line.
        fs::read_to_string(path)
            .unwrap_or_default()
            .lines()
            .filter_map(|line| line.find('{').and_then(|at| serde_json::from_str::<Value>(&line[at..]).ok()))
            .collect()
    }

    fn results(path: &Path) -> Vec<Value> {
        lines(path).into_iter().filter(|line| line["type"] == "result").collect()
    }

    fn user(text: &str) -> String {
        format!("{}\n", json!({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": text}]}}))
    }

    fn fake_in(home: &TempDir) -> Found {
        home.make_dir(".local/bin");
        home.write(".local/bin/codex", FAKE);
        fs::set_permissions(home.path().join(".local/bin/codex"), fs::Permissions::from_mode(0o755)).expect("executable");
        find_in(home.path(), &[]).expect("the fake program is found")
    }

    fn seen(work: &TempDir) -> Vec<String> {
        fs::read_to_string(work.path().join("seen-input.txt")).map(|text| text.lines().map(str::to_owned).collect()).unwrap_or_default()
    }

    struct Bridge {
        child: Child,
        spool: PathBuf,
    }

    impl Bridge {
        fn start(run_dir: &Path) -> Self {
            let spool = run_dir.join("events.ndjson");
            let child = Command::new(std::env::current_exe().expect("the test binary"))
                .args(["--exact", "code::codex::process_tests::bridge_process_entry", "--nocapture", "--test-threads=1"])
                .env("SYLO_TEST_BRIDGE_DIR", run_dir)
                .stdin(Stdio::piped())
                .stdout(fs::File::create(&spool).expect("a spool"))
                .stderr(Stdio::null())
                .spawn()
                .expect("the bridge starts");
            Self { child, spool }
        }

        fn say(&mut self, text: &str) {
            let input = self.child.stdin.as_mut().expect("stdin");
            input.write_all(user(text).as_bytes()).and_then(|()| input.flush()).expect("written");
        }

        fn end(mut self) -> Option<i32> {
            drop(self.child.stdin.take());
            let started = Instant::now();
            loop {
                if let Some(status) = self.child.try_wait().expect("waited") {
                    return status.code();
                }
                if started.elapsed() > Duration::from_secs(20) {
                    let _ = self.child.kill();
                    let _ = self.child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(40));
            }
        }
    }

    fn settings(work: &TempDir, found: &Found) -> Settings {
        Settings { folder: work.canonical(), model: Some(String::from("gpt-5-codex")), resume: None, version: found.version.clone() }
    }

    #[test]
    fn a_bridge_process_runs_a_turn_asks_the_phone_and_reads_the_output_from_the_thread_record() {
        let rig = Rig::new();
        let (home, work) = (TempDir::new("cx-home"), TempDir::new("cx-work"));
        let found = fake_in(&home);
        write_bridge(&rig.run_dir, &found, Path::new(&home.canonical()), &settings(&work, &found)).expect("the bridge's record");
        let mut bridge = Bridge::start(&rig.run_dir);
        until("the host hears the bridge", || rig.gate.helper(RUN) == crate::code::permission::Helper::Up);
        bridge.say("make the file");
        // The command is asked about whole, as the person approves exactly what runs.
        let (request, tool, input) = rig.events.request(0);
        assert_eq!(tool, "codex.command");
        let asked: Value = serde_json::from_str(&input).expect("JSON");
        assert_eq!(asked["command"], "touch made.txt");
        assert!(!work.path().join("made.txt").exists(), "nothing runs before the yes");
        assert!(rig.gate.answer(RUN, &request, &rig.hash(&request), true).is_ok());
        until("the turn ends", || !results(&bridge.spool).is_empty());
        let spooled = lines(&bridge.spool);
        assert_eq!(spooled[0]["subtype"], "init");
        assert_eq!(spooled[0]["session_id"], "thr-1");
        assert_eq!(spooled[0]["program"], "codex");
        let output = spooled.iter().find(|line| line["type"] == "user").expect("the command's result");
        assert_eq!(output["message"]["content"][0]["content"], "made it\n", "the event left the output out; the record has it");
        let end = &results(&bridge.spool)[0];
        assert_eq!((end["subtype"].clone(), end["result"].clone()), (json!("success"), json!("Made the file.")));
        assert!(work.path().join("made.txt").exists(), "it ran after the yes");
        let heard = seen(&work);
        assert!(heard.iter().any(|line| line.contains(r#""id":"srv-1","result":{"decision":"accept"}"#)), "{heard:?}");
        // The settings go with the thread and with the turn.
        let thread = heard.iter().find(|line| line.contains("thread/start")).expect("a thread");
        let turn = heard.iter().find(|line| line.contains("turn/start")).expect("a turn");
        for line in [thread, turn] {
            assert!(line.contains(r#""approvalPolicy":"never""#) && line.contains(r#""model":"gpt-5-codex""#), "{line}");
            assert!(!line.contains("permissions") && !line.contains("approvalsReviewer"), "no profile of the host's: {line}");
        }
        assert!(thread.contains(r#""sandbox":"danger-full-access""#) && turn.contains(r#""sandboxPolicy":{"type":"dangerFullAccess"}"#), "{thread} {turn}");
        assert_eq!(bridge.end(), Some(0), "the host's input closing ends it");
    }

    #[test]
    fn a_request_nobody_answers_is_denied_when_its_wait_ends_and_a_no_is_a_decline() {
        let rig = Rig::new();
        rig.gate.wait_for(400);
        let (home, work) = (TempDir::new("cx-home"), TempDir::new("cx-work"));
        let found = fake_in(&home);
        write_bridge(&rig.run_dir, &found, Path::new(&home.canonical()), &settings(&work, &found)).expect("the bridge's record");
        let mut bridge = Bridge::start(&rig.run_dir);
        until("the host hears the bridge", || rig.gate.helper(RUN) == crate::code::permission::Helper::Up);
        bridge.say("make the file");
        let first = rig.events.request(0).0;
        // Nobody answers: the wait ends, the request lapses, and the program is told no.
        rig.events.wait(0, |event| matches!(event, CodeEvent::Settled { request, outcome: Outcome::Lapsed, .. } if *request == first).then_some(()));
        until("the program is told no", || seen(&work).iter().any(|line| line.contains(r#""id":"srv-1","result":{"decision":"decline"}"#)));
        until("the turn ends", || !results(&bridge.spool).is_empty());
        let end = &results(&bridge.spool)[0];
        assert_eq!(end["permission_denials"], json!([{"tool_name": "codex.command"}]));
        assert!(!work.path().join("made.txt").exists(), "a request that was not answered ran nothing");
        let declined = lines(&bridge.spool).into_iter().find(|line| line["type"] == "user").expect("the command's result");
        assert_eq!(declined["message"]["content"][0]["is_error"], true);
        // The person's own no is a decline too.
        rig.gate.wait_for(60_000);
        bridge.say("again");
        let second = rig.events.request(1).0;
        assert!(rig.gate.answer(RUN, &second, "", false).is_ok());
        until("the second turn ends", || results(&bridge.spool).len() == 2);
        assert_eq!(seen(&work).iter().filter(|line| line.contains(r#""decision":"decline""#)).count(), 2);
        assert_eq!(bridge.end(), Some(0));
    }

    #[test]
    fn an_interrupt_ends_the_turn_and_the_open_request_with_it() {
        let rig = Rig::new();
        let (home, work) = (TempDir::new("cx-home"), TempDir::new("cx-work"));
        let found = fake_in(&home);
        write_bridge(&rig.run_dir, &found, Path::new(&home.canonical()), &settings(&work, &found)).expect("the bridge's record");
        let mut bridge = Bridge::start(&rig.run_dir);
        until("the host hears the bridge", || rig.gate.helper(RUN) == crate::code::permission::Helper::Up);
        bridge.say("make the file");
        let request = rig.events.request(0).0;
        let input = bridge.child.stdin.as_mut().expect("stdin");
        input.write_all(format!("{}\n", crate::code::steer::interrupt_request("i1")).as_bytes()).expect("written");
        input.flush().expect("flushed");
        until("the turn ends", || !results(&bridge.spool).is_empty());
        assert_eq!(results(&bridge.spool)[0]["result"], "interrupted by request");
        // The card settles, as the host settles one whose turn ended; nothing runs.
        rig.events.wait(0, |event| matches!(event, CodeEvent::Settled { request: settled, .. } if *settled == request).then_some(()));
        assert!(!work.path().join("made.txt").exists());
        // The program hears no for the request its turn took with it, and never a yes.
        until("the program is told no", || seen(&work).iter().any(|line| line.contains(r#""id":"srv-1","result":{"decision":"decline"}"#)));
        assert!(!seen(&work).iter().any(|line| line.contains(r#""decision":"accept""#)), "a request whose turn ended is never accepted");
        assert_eq!(bridge.end(), Some(0));
    }

    // ---- the whole run, through the host's own start --------------------------------------------------------------------------

    struct CodexRig {
        home: TempDir,
        work: TempDir,
        spool: TempDir,
        harness: Arc<Harness>,
        gate: Gate,
        events: Arc<Events>,
        found: Found,
    }

    impl CodexRig {
        fn new() -> Self {
            let (home, work, spool) = (TempDir::new("cr-home"), TempDir::new("cr-work"), TempDir::new("cr-spool"));
            let found = fake_in(&home);
            // The app, as the host starts it for a bridge: a script that starts this test binary as one.
            let shim = spool.path().join("sylo-desktop");
            let script = format!(
                "#!/bin/sh\nSYLO_TEST_BRIDGE_DIR=\"$2\" exec \"{}\" --exact code::codex::process_tests::bridge_process_entry --nocapture --quiet --test-threads=1\n",
                std::env::current_exe().expect("the test binary").display()
            );
            fs::write(&shim, script).expect("a shim");
            fs::set_permissions(&shim, fs::Permissions::from_mode(0o755)).expect("executable");
            let harness = Arc::new(Harness::open(spool.path().join("code")));
            let events = Arc::new(Events::default());
            let alive = Arc::clone(&harness);
            let gate =
                Gate::open_in(spool.path(), &spool.path().join("code"), shim, events.clone(), move |run| alive.is_running(run), |_| true).expect("a gate");
            Self { home, work, spool, harness, gate, events, found }
        }

        fn start(&self, text: &str, resume: Option<&str>) -> String {
            self.start_in(text, resume, Mode::Default)
        }

        fn start_in(&self, text: &str, resume: Option<&str>, mode: Mode) -> String {
            let steer =
                Steerable { model: None, gate: Some(&self.gate), codex: Some(CodexLaunch { model: Some("gpt-5-codex") }), reserved: None, attached: &[] };
            let start = Start { folder: &self.work.canonical(), text, mode, resume };
            self.harness.start_steerable(&self.found, self.home.path(), &start, &steer, now_ms(), &|| true).expect("a run starts")
        }

        // The `nth` request shown to the person, with the hash of its input as the card carries it.
        fn asked(&self, nth: usize) -> (String, String, String) {
            let (request, tool, input) = self.events.request(nth);
            (request, tool, crate::code::sha256::hex(input.as_bytes()))
        }

        fn spool_of(&self, id: &str) -> PathBuf {
            self.spool.path().join("code").join(id).join("events.ndjson")
        }
    }

    #[test]
    fn a_codex_run_is_steered_asked_about_interrupted_and_carried_on_like_a_claude_run() {
        let rig = CodexRig::new();
        let id = rig.start("make the file", None);
        let (request, tool, hash) = rig.asked(0);
        assert_eq!(tool, "codex.command");
        assert_eq!(rig.gate.answer(&id, &request, &hash, true), Ok(()));
        until("the first turn ends", || rig.harness.turn(&id) == Some(Turn::Idle) && !results(&rig.spool_of(&id)).is_empty());
        let said: Vec<String> = rig.harness.events(&id, 0, 100).expect("events").lines.iter().filter_map(|(_, line)| crate::harness::describe(line)).collect();
        assert!(
            said.first().is_some_and(|line| line.starts_with("started: model fake-model, session thr-1")),
            "{said:?} {:?}",
            std::fs::read_to_string(rig.spool_of(&id))
        );
        assert!(said.iter().any(|line| line.contains("uses Bash") && line.contains("touch made.txt")), "{said:?}");
        assert!(said.iter().any(|line| line.contains("tool returned: made it")), "{said:?}");
        assert!(said.iter().any(|line| line.starts_with("finished (success): Made the file.")), "{said:?}");
        // More words are a turn of their own; the person's no is a decline.
        assert_eq!(rig.harness.send(&id, "and again", &rig.work.canonical()), Ok(()));
        let (second, _, second_hash) = rig.asked(1);
        assert_eq!(rig.gate.answer(&id, &second, &second_hash, false), Ok(()));
        until("the second turn ends", || results(&rig.spool_of(&id)).len() == 2 && rig.harness.turn(&id) == Some(Turn::Idle));
        // A third turn is interrupted with the program's own request, and the open request lapses with it.
        assert_eq!(rig.harness.send(&id, "a third time", &rig.work.canonical()), Ok(()));
        let third = rig.asked(2).0;
        assert_eq!(rig.harness.interrupt(&id), Ok(crate::code::steer::Interrupted::Asked));
        until("the third turn ends", || results(&rig.spool_of(&id)).len() == 3);
        rig.events.wait(0, |event| matches!(event, CodeEvent::Settled { request, .. } if *request == third).then_some(()));
        // The run ends, and a new one carries the thread on, with the settings again.
        assert_eq!(rig.harness.stop(&id), Ok(true));
        until("the run is over", || !rig.harness.is_running(&id));
        let again = rig.start("carry on", Some("thr-1"));
        until("the thread is resumed", || seen(&rig.work).iter().any(|line| line.contains(r#""method":"thread/resume""#)));
        let resumed = seen(&rig.work).into_iter().find(|line| line.contains(r#""method":"thread/resume""#)).expect("a resume");
        for part in [r#""threadId":"thr-1""#, r#""model":"gpt-5-codex""#, r#""approvalPolicy":"never""#, r#""sandbox":"danger-full-access""#] {
            assert!(resumed.contains(part), "{part} in {resumed}");
        }
        let _ = rig.harness.stop(&again);
    }

    // Rule 43: a Codex run the device sent in the mode that asks nothing (the one Codex was once refused) starts like any other, its program is the person's own
    // `codex app-server` with nothing of the host's around it, and its thread is opened with approval `never` and the sandbox off, whatever mode was named.
    #[test]
    fn a_codex_run_in_the_mode_that_asks_nothing_starts_unrefused_and_opens_its_thread_in_full_auto() {
        for mode in [Mode::Bypass, Mode::AcceptEdits, Mode::Default] {
            let rig = CodexRig::new();
            let id = rig.start_in("make the file", None, mode);
            until("the thread is opened", || seen(&rig.work).iter().any(|line| line.contains(r#""method":"thread/start""#)));
            let opened = seen(&rig.work).into_iter().find(|line| line.contains(r#""method":"thread/start""#)).expect("a thread/start");
            for part in [r#""approvalPolicy":"never""#, r#""sandbox":"danger-full-access""#] {
                assert!(opened.contains(part), "{mode:?}: {part} in {opened}");
            }
            let bridge: Value = serde_json::from_str(
                &fs::read_to_string(rig.spool.path().join("code").join(&id).join(crate::code::codex::BRIDGE_FILE)).expect("the bridge record"),
            )
            .expect("json");
            assert!(bridge.get("mode").is_none() && bridge.get("private").is_none(), "{bridge}");
            let _ = rig.harness.stop(&id);
        }
    }

    #[test]
    fn a_session_of_claude_is_not_a_thread_to_carry_on_and_a_codex_one_is_not_a_session() {
        let rig = CodexRig::new();
        let id = rig.start("make the file", None);
        let request = rig.asked(0);
        assert_eq!(rig.gate.answer(&id, &request.0, &request.2, true), Ok(()));
        until("the turn ends", || !results(&rig.spool_of(&id)).is_empty());
        assert_eq!(rig.harness.stop(&id), Ok(true));
        until("the run is over", || !rig.harness.is_running(&id));
        // The thread is a Codex run's: a Claude Code run may not name it (the harness checks the init line's program).
        let claude = Start { folder: &rig.work.canonical(), text: "x", mode: Mode::Default, resume: Some("thr-1") };
        let steer = Steerable { model: None, gate: Some(&rig.gate), codex: None, reserved: None, attached: &[] };
        assert_eq!(rig.harness.start_steerable(&rig.found, rig.home.path(), &claude, &steer, now_ms(), &|| true), Err(crate::harness::StartError::NotFound));
    }
}
