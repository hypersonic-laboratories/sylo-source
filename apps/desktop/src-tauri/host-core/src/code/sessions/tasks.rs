//! A session's background tasks (spec 1.53, rules 45 and 63): the sub-agents and teammates the program runs in the background, as its own records
//! of them say, and one task's own lines. A command the program runs in the background is none of these (rule 45).
//!
//! - **The program's records drive it.** A task starts with the result of the call that started it (a user line whose `toolUseResult` names an
//!   `agentId`, of an `isAsync` launch or of a `teammate_spawned` one). It ends however the program records its end, and only in these four shapes,
//!   all read by [`Ledger::fold`]: the program's notification as a user line (`origin.kind` `task-notification`), as a `queued_command` attachment
//!   (the same origin), as the text of a `queue-operation` (`enqueue` or `remove`; for many endings the only record of them), and the result of the
//!   call that stopped it (`Successfully stopped task`). A task a sweep or an ending settled runs again when the program's result of its
//!   `SendMessage` names it as revived (`revivedAgentId`, or `resumedAgentId`): the program resumes an agent that way, whether it ended or a restart
//!   swept it, and a message to an agent that is still running (queued for it) names none. A notice that ended it before is not read again as an
//!   ending of it, however many times the queue records it. A user line the person typed is none, however it reads (a full envelope typed by hand while
//!   the program is busy is queued like the program's own, cannot be told from it, and is accepted: it is the person's own session). Nothing is
//!   taken from a tool's name.
//! - **A teammate is never finished by a notice.** It reports idle after each turn (a peer message of type `idle_notification`), and can be given more
//!   work: it is running while its own transcript is newer than its last idle note, and, once its note is older than [`IDLE_HOLD_MS`], finished at that
//!   note's time. A shorter idle gap is no end of it: it stays running through the gaps between its turns.
//! - **A sweep is a guess.** The envelope a resuming process writes for every task the last one left outstanding settles only a task that has no
//!   ending yet; it never turns a watched ending into another.
//! - **Bounded.** The newest 16 MiB of a transcript are read once, then only what it grows by; at most 200 tasks are held and 24 given.
//! - **What a task cost.** Each task carries its [`Facts`]: when the program's records say it started and ended, and the model that served it, the
//!   tokens it spent and the tools it used, summed from its own transcript as it grows (never read again from its start). The first message to it,
//!   its brief, is the first line of its own lines (`you said: ...`).
//! - **The same gates.** The tasks of a session are asked through the session's own checks, and of a run through the run's. A task's lines are read
//!   by the id the program's records name: its transcript beside the session's, cut and masked as any page is.

use std::hash::{Hash, Hasher};

use super::*;

/// The most tasks one answer names.
pub const MAX_TASKS: usize = 24;
const HELD: usize = 200;
const USES: usize = 64;
const WINDOW: u64 = 16 * 1024 * 1024;
const CHUNK: usize = 1024 * 1024;
const TEXT: usize = 120;
// The most of one sub-agent's transcript added up in one answer (the rest on the next), and the longest line of it that is read.
const SPEND_BYTES: u64 = 16 * 1024 * 1024;
const SPEND_LINE: usize = 8 * 1024 * 1024;
/// A teammate is reported finished only once it has been idle this long: it reports idle after every turn and is given more work within seconds, and a
/// task that is finished one moment and running the next is a circle that flickers on the person's screen.
pub const IDLE_HOLD_MS: u64 = 30_000;

/// What a task is. Only what the program runs as an agent is one (a sub-agent, or a teammate): a command it runs in the background is not listed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskKind {
    Agent,
}

impl TaskKind {
    pub const fn word(self) -> &'static str {
        "agent"
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskState {
    Running,
    Finished,
    Failed,
    Stopped,
}

impl TaskState {
    pub const fn word(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Finished => "finished",
            Self::Failed => "failed",
            Self::Stopped => "stopped",
        }
    }
}

/// What a task cost and when, as the program's own records say: each absent or zero when they do not say it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Facts {
    /// The model that served a sub-agent, from its last assistant line (the harness's own `<synthetic>` is none).
    pub model: Option<String>,
    /// When the program recorded the start and the end of the task, in milliseconds since 1970.
    pub started_ms: Option<u64>,
    pub ended_ms: Option<u64>,
    /// A sub-agent's tokens spent (input, cache creation and output of every assistant line; cache reads are the same prompt read again, not spent).
    pub tokens: u64,
    /// The tools a sub-agent used.
    pub uses: u32,
}

/// One background task: what the program called it, in one line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Task {
    pub id: String,
    pub kind: TaskKind,
    pub state: TaskState,
    pub text: String,
    pub facts: Facts,
    // Whether an ending of it has been recorded (a sweep settles only a task none has).
    settled: bool,
    // The text of the last notification that settled it, as a number: the same notification recorded again moves nothing.
    note: Option<u64>,
    // The notices that ended it before the program resumed it: recorded again (the queue records one twice), they end nothing.
    retired: Vec<u64>,
    // A teammate: its name, and when it last said it was idle (the program's own peer message, `idle_notification`).
    teammate: Option<String>,
    idle_ms: Option<u64>,
}

/// The program's ids for a task: letters and digits, with `_` and `-` after the first.
pub fn is_task_id(id: &str) -> bool {
    id.len() <= 64
        && id.chars().next().is_some_and(|first| first.is_ascii_alphanumeric())
        && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

// What one sub-agent's own transcript adds up to, read from where the last read stopped.
#[derive(Default)]
struct Spent {
    offset: u64,
    tokens: u64,
    uses: u32,
    model: Option<String>,
    first_ms: Option<u64>,
    last_ms: Option<u64>,
}

#[derive(Default)]
pub(super) struct Ledger {
    // The byte offset after the last whole line read.
    offset: u64,
    // What each sub-agent's transcript adds up to, by task.
    spent: HashMap<String, Spent>,
    // What the call of an agent that was given a name said it was for, by the call's id.
    calls: Vec<(String, String)>,
    tasks: Vec<Task>,
    // The model of the session's own last assistant answer (the harness's `<synthetic>` is none), so a composer can say what answers.
    model: Option<String>,
}

// The state the program's word for an ending means; any other word changes nothing.
fn ending(word: &str) -> Option<TaskState> {
    match word.trim().to_ascii_lowercase().as_str() {
        "completed" | "complete" | "success" | "succeeded" => Some(TaskState::Finished),
        "failed" | "error" | "errored" => Some(TaskState::Failed),
        "killed" | "stopped" | "cancelled" | "canceled" | "aborted" => Some(TaskState::Stopped),
        _ => None,
    }
}

// The text of a message of the session: a string, or the text blocks joined.
fn message_text(entry: &serde_json::Map<String, Value>) -> Option<String> {
    match entry.get("message").and_then(|message| message.get("content"))? {
        Value::String(said) => Some(said.clone()),
        Value::Array(parts) => Some(parts.iter().filter_map(|part| part.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join(" ")),
        _ => None,
    }
}

// What one notification names: the tasks, the state it gives them, whether it is a resuming process's sweep and the summary. The header only: what
// an agent reported (`<result>`) is its words, never read for a tag.
struct Notice {
    ids: Vec<String>,
    state: TaskState,
    sweep: bool,
    summary: String,
    key: u64,
}

impl Notice {
    fn read(said: &str) -> Option<Self> {
        let said = said.trim_start();
        if !said.starts_with("<task-notification>") {
            return None;
        }
        let head = said.split("<result>").next().unwrap_or(said);
        let state = ending(&tagged(head, "status")?)?;
        let mut ids: Vec<String> = Vec::new();
        for id in tagged_all(head, "task-id").into_iter().filter(|id| is_task_id(id)) {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
        // Two signs of a sweep, either alone circumstantial: it names more than two ids (a report of one ending names a task and the call that made
        // it), and its summary says so in prose.
        let named = tagged_all(head, "task-id").len() + tagged_all(head, "tool-use-id").len();
        let sweep = head.contains("No completion record was found") || named > 2;
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        said.hash(&mut hasher);
        Some(Self { ids, state, sweep, summary: tagged(head, "summary").unwrap_or_default(), key: hasher.finish() })
    }
}

impl Ledger {
    fn task(&mut self, id: &str, text: &str, stamp: Option<u64>) -> &mut Task {
        if let Some(at) = self.tasks.iter().position(|task| task.id == id) {
            let task = &mut self.tasks[at];
            if task.text.is_empty() {
                task.text = text.to_owned();
            }
            task.facts.started_ms = task.facts.started_ms.or(stamp);
            return &mut self.tasks[at];
        }
        if self.tasks.len() >= HELD {
            self.tasks.remove(0);
        }
        let facts = Facts { started_ms: stamp, ..Facts::default() };
        self.tasks.push(Task {
            id: id.to_owned(),
            kind: TaskKind::Agent,
            state: TaskState::Running,
            text: text.to_owned(),
            facts,
            settled: false,
            note: None,
            retired: Vec::new(),
            teammate: None,
            idle_ms: None,
        });
        let last = self.tasks.len() - 1;
        &mut self.tasks[last]
    }

    // One line of the transcript. A task's state is the latest of what the program recorded of it, from any of the records that say so.
    fn fold(&mut self, line: &str) {
        if !(line.contains("toolUseResult")
            || (line.contains("\"model\"") && line.contains("\"assistant\""))
            || line.contains("task-notification")
            || line.contains("idle_notification")
            || line.contains("\"Agent\""))
        {
            return;
        }
        let Ok(Value::Object(entry)) = serde_json::from_str::<Value>(line) else { return };
        if entry.get("isSidechain") == Some(&Value::Bool(true)) {
            return;
        }
        let at = entry.get("timestamp").and_then(Value::as_str).and_then(parse_ms);
        let origin = entry.get("origin").and_then(|origin| origin.get("kind")).and_then(Value::as_str);
        match entry.get("type").and_then(Value::as_str) {
            Some("assistant") => {
                if let Some(model) = entry.get("message").and_then(|message| message.get("model")).and_then(Value::as_str).filter(|model| model_name(model)) {
                    self.model = Some(model.to_owned());
                }
                self.note_calls(&entry);
            }
            // What the program queued to say to itself: its notice of an ending is the text of an `enqueue` (and again of the `remove` or the
            // `dequeue` that follows), and in many records it is the only record of it. A full envelope typed by hand while the program is busy is
            // queued the same way and cannot be told from it; it is the person's own session, and that is accepted.
            Some("queue-operation") => {
                if matches!(entry.get("operation").and_then(Value::as_str), Some("enqueue" | "remove"))
                    && let Some(said) = entry.get("content").and_then(Value::as_str)
                {
                    self.settle(said, at, true);
                }
            }
            // The delivery of such a message to the model: the program's own origin is what tells a notice from the person's words.
            Some("attachment") => {
                if let Some(attachment) = entry.get("attachment").filter(|attachment| attachment.get("type").and_then(Value::as_str) == Some("queued_command"))
                    && attachment.get("origin").and_then(|origin| origin.get("kind")).and_then(Value::as_str) == Some("task-notification")
                    && let Some(said) = attachment.get("prompt").and_then(Value::as_str)
                {
                    self.settle(said, at, true);
                }
            }
            Some("user") => {
                let notified = origin == Some("task-notification") || entry.get("turnOrigin").and_then(Value::as_str) == Some("task_notification");
                if notified {
                    if let Some(said) = message_text(&entry) {
                        self.settle(&said, at, false);
                    }
                } else if let Some(Value::Object(result)) = entry.get("toolUseResult") {
                    if !self.stopped(result, at) {
                        self.started(&entry, result, at);
                    }
                } else if entry.get("permissionMode").is_none()
                    && entry.get("turnOrigin").and_then(Value::as_str) != Some("human")
                    && matches!(origin, None | Some("peer"))
                {
                    self.idle(&entry, at);
                }
            }
            _ => {}
        }
    }

    // A call of an agent that is given a name (a teammate): what it says it is for, for the task its result names.
    fn note_calls(&mut self, entry: &serde_json::Map<String, Value>) {
        let blocks = entry.get("message").and_then(|message| message.get("content")).and_then(Value::as_array);
        for block in blocks.into_iter().flatten() {
            let Some(input) = block
                .get("input")
                .filter(|_| block.get("type").and_then(Value::as_str) == Some("tool_use") && block.get("name").and_then(Value::as_str) == Some("Agent"))
            else {
                continue;
            };
            let (Some(id), Some(said)) = (
                block.get("id").and_then(Value::as_str),
                ["description", "name"].iter().find_map(|name| input.get(*name).and_then(Value::as_str).filter(|text| !text.trim().is_empty())),
            ) else {
                continue;
            };
            if self.calls.len() >= USES {
                self.calls.remove(0);
            }
            self.calls.push((id.to_owned(), harness::clip(said, TEXT)));
        }
    }

    fn started(&mut self, entry: &serde_json::Map<String, Value>, result: &serde_json::Map<String, Value>, at: Option<u64>) {
        if self.revived(result, at) {
            return;
        }
        let Some(id) = result.get("agentId").and_then(Value::as_str).filter(|id| is_task_id(id)) else { return };
        if result.get("isAsync") == Some(&Value::Bool(true)) {
            let text = result.get("description").and_then(Value::as_str).map(|text| harness::clip(text, TEXT)).unwrap_or_default();
            self.task(id, &text, at);
            return;
        }
        // A teammate, an agent given a name: the program's result says so, and it is called what its call said it was for, else its name.
        let (Some("teammate_spawned"), Some(name)) =
            (result.get("status").and_then(Value::as_str), result.get("name").and_then(Value::as_str).filter(|name| !name.is_empty()))
        else {
            return;
        };
        let blocks = entry.get("message").and_then(|message| message.get("content")).and_then(Value::as_array);
        let called = blocks
            .into_iter()
            .flatten()
            .filter(|block| block.get("type").and_then(Value::as_str) == Some("tool_result"))
            .find_map(|block| block.get("tool_use_id").and_then(Value::as_str))
            .and_then(|call| self.calls.iter().find(|(made, _)| made == call))
            .map(|(_, text)| text.clone());
        let text = called.unwrap_or_else(|| harness::clip(name, TEXT));
        let task = self.task(id, &text, at);
        task.teammate = Some(name.to_owned());
    }

    // The result of the call that resumes an agent (`SendMessage` to one that ended or was swept): it runs again, keeping its text and its start. A message
    // to a running agent names no revived one and changes nothing. An agent this ledger never saw start (before the window read) is taken as running, from
    // the program's own word for it (`Resuming agent <name>`): its result is the only record of it.
    fn revived(&mut self, result: &serde_json::Map<String, Value>, at: Option<u64>) -> bool {
        let Some(id) = ["revivedAgentId", "resumedAgentId"].iter().find_map(|name| result.get(*name).and_then(Value::as_str)).filter(|id| is_task_id(id))
        else {
            return false;
        };
        let name = result.get("message").and_then(Value::as_str).and_then(|said| said.strip_prefix("Resuming agent ")).unwrap_or_default();
        let known = self.tasks.iter().any(|task| task.id == id);
        let task = self.task(id, &harness::clip(name, TEXT), if known { None } else { at });
        if let Some(note) = task.note.take()
            && !task.retired.contains(&note)
        {
            if task.retired.len() >= USES {
                task.retired.remove(0);
            }
            task.retired.push(note);
        }
        task.state = TaskState::Running;
        task.settled = false;
        task.idle_ms = None;
        task.facts.ended_ms = None;
        true
    }

    // The result of the call that stops a task (`TaskStop`): the task is stopped at that line's time. A task that is not known starts nothing.
    fn stopped(&mut self, result: &serde_json::Map<String, Value>, at: Option<u64>) -> bool {
        if !result.get("message").and_then(Value::as_str).is_some_and(|said| said.starts_with("Successfully stopped task")) {
            return false;
        }
        if let Some(id) = result.get("task_id").and_then(Value::as_str)
            && let Some(task) = self.tasks.iter_mut().find(|task| task.id == id)
        {
            task.state = TaskState::Stopped;
            task.settled = true;
            task.note = None;
            task.facts.ended_ms = at;
        }
        true
    }

    // The program's notice of an ending, whichever record carries it: it ends the task at the time of the first record of it. `queued` is a record
    // that words the person typed share (the queue's): it can end a task the program started, and never starts or names one.
    fn settle(&mut self, said: &str, at: Option<u64>, queued: bool) {
        let Some(notice) = Notice::read(said) else { return };
        for id in &notice.ids {
            // The program words the end of an agent `Agent "<description>" finished`.
            let named = notice.summary.strip_prefix("Agent \"").map(|rest| harness::clip(rest.rsplit_once('"').map_or(rest, |(text, _)| text), TEXT));
            let known = self.tasks.iter().any(|task| task.id == *id);
            // A notice read from a record the person's own queued words share (`queued`) ends a task the program's launch started; it never starts one
            // or names one.
            if !known && (queued || notice.sweep || named.is_none()) {
                continue;
            }
            let task = self.task(id, &named.filter(|_| !queued).unwrap_or_default(), None);
            // A guess does not overwrite an ending that was watched, and the same notice recorded twice moves nothing.
            if (notice.sweep && task.settled) || task.note == Some(notice.key) || task.retired.contains(&notice.key) {
                continue;
            }
            task.state = notice.state;
            task.settled = true;
            task.note = Some(notice.key);
            task.facts.ended_ms = at;
        }
    }

    // A message from a teammate to the one that leads, saying it is idle: a user line the program wrote for a peer's message, never one the person
    // typed (those carry the mode they were typed in).
    fn idle(&mut self, entry: &serde_json::Map<String, Value>, at: Option<u64>) {
        let Some(said) = message_text(entry) else { return };
        let Some(rest) = said.strip_prefix("Another Claude session sent a message:\n<teammate-message teammate_id=\"") else { return };
        let Some((name, rest)) = rest.split_once('"') else { return };
        let Some(body) = rest.split_once('>').and_then(|(_, body)| body.split_once("</teammate-message>")).map(|(body, _)| body.trim()) else { return };
        let Ok(Value::Object(note)) = serde_json::from_str::<Value>(body) else { return };
        if note.get("type").and_then(Value::as_str) != Some("idle_notification") || note.get("from").and_then(Value::as_str) != Some(name) {
            return;
        }
        // The time the note says, never later than the line that carries it.
        let said_at = note.get("timestamp").and_then(Value::as_str).and_then(parse_ms);
        let Some(when) = said_at.map(|said| at.map_or(said, |line| said.min(line))).or(at) else { return };
        if let Some(task) = self.tasks.iter_mut().rev().find(|task| task.teammate.as_deref() == Some(name)) {
            task.idle_ms = task.idle_ms.max(Some(when));
        }
    }

    // Adds up what a sub-agent's own transcript says, from where the last read stopped: its tokens (as the program's desktop panel counts them: input,
    // cache creation and output, never the cache reads), its tool calls, the model of its last answer and when its first and last lines were written.
    // At most `SPEND_BYTES` a call, so a transcript of a long run is added up over a few answers, and the figures only ever grow.
    fn measure(&mut self, files: &Files, dir: &Path, id: &str) {
        let spent = self.spent.entry(id.to_owned()).or_default();
        let Ok(mut file) = files.open(&dir.join(format!("agent-{id}.jsonl"))) else { return };
        let Ok(length) = file.metadata().map(|meta| meta.len()) else { return };
        if length < spent.offset {
            *spent = Spent::default();
        }
        if spent.offset >= length || file.seek(SeekFrom::Start(spent.offset)).is_err() {
            return;
        }
        let mut pending: Vec<u8> = Vec::new();
        let mut chunk = vec![0; CHUNK];
        let (mut read_total, mut skipping) = (0u64, false);
        while read_total < SPEND_BYTES {
            let read = match file.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(read) => read,
            };
            read_total += read as u64;
            pending.extend_from_slice(&chunk[..read]);
            while let Some(end) = pending.iter().position(|byte| *byte == b'\n') {
                let line: Vec<u8> = pending.drain(..=end).collect();
                spent.offset += line.len() as u64;
                if skipping {
                    skipping = false;
                } else if line.len() <= SPEND_LINE {
                    spent.add(&line);
                }
            }
            // a line longer than any a record is: its bytes are none of the program's records, and the offset moves past it once it ends
            if pending.len() > SPEND_LINE {
                spent.offset += pending.len() as u64;
                pending.clear();
                skipping = true;
            }
        }
    }

    // Reads the transcript from where the last read stopped (from its last 16 MiB, the first time).
    fn scan(&mut self, file: &mut File, length: u64) {
        if length < self.offset {
            *self = Self::default();
        }
        let mut at = self.offset;
        let mut skip = false;
        if at == 0 && length > WINDOW {
            at = length - WINDOW;
            skip = true;
        }
        if file.seek(SeekFrom::Start(at)).is_err() {
            return;
        }
        let mut pending: Vec<u8> = Vec::new();
        let mut chunk = vec![0; CHUNK];
        loop {
            let read = match file.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(read) => read,
            };
            pending.extend_from_slice(&chunk[..read]);
            let Some(end) = pending.iter().rposition(|byte| *byte == b'\n') else {
                // A line longer than the pending bytes allow is none of the program's records.
                if pending.len() > 4 * MAX_LINE * 16 {
                    pending.clear();
                }
                continue;
            };
            let whole: Vec<u8> = pending.drain(..=end).collect();
            let mut lines = whole.split(|byte| *byte == b'\n');
            if skip {
                lines.next();
                skip = false;
            }
            for line in lines {
                if !line.is_empty() {
                    self.fold(&String::from_utf8_lossy(line));
                }
            }
            at += whole.len() as u64;
        }
        self.offset = at;
    }
}

impl Spent {
    // One line of a sub-agent's transcript.
    fn add(&mut self, line: &[u8]) {
        let Ok(Value::Object(entry)) = serde_json::from_slice::<Value>(line) else { return };
        if let Some(at) = entry.get("timestamp").and_then(Value::as_str).and_then(parse_ms) {
            self.first_ms = self.first_ms.or(Some(at));
            self.last_ms = Some(at);
        }
        if entry.get("type").and_then(Value::as_str) != Some("assistant") {
            return;
        }
        let Some(message) = entry.get("message") else { return };
        if let Some(usage) = message.get("usage") {
            let count = |name: &str| usage.get(name).and_then(Value::as_u64).unwrap_or(0);
            self.tokens =
                self.tokens.saturating_add(count("input_tokens")).saturating_add(count("cache_creation_input_tokens")).saturating_add(count("output_tokens"));
        }
        if let Some(model) = message.get("model").and_then(Value::as_str).filter(|model| model_name(model)) {
            self.model = Some(model.to_owned());
        }
        let calls = message
            .get("content")
            .and_then(Value::as_array)
            .map_or(0, |blocks| blocks.iter().filter(|block| block.get("type").and_then(Value::as_str) == Some("tool_use")).count());
        self.uses = self.uses.saturating_add(u32::try_from(calls).unwrap_or(u32::MAX));
    }
}

// A model as the program names it (`claude-opus-5-5`, `claude-sonnet-5-5[1m]`): a short word of the plain characters those use. The program's own
// `<synthetic>` stands for no model.
fn model_name(model: &str) -> bool {
    !model.is_empty() && model.len() <= 64 && model.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._:/[]-".contains(&byte))
}

// A time as the program writes it (`2026-11-07T01:02:03.456Z`, in UTC), in milliseconds since 1970.
pub(super) fn parse_ms(stamp: &str) -> Option<u64> {
    let bytes = stamp.as_bytes();
    if bytes.len() < 20 || bytes[4] != b'-' || bytes[7] != b'-' || bytes[10] != b'T' || bytes[13] != b':' || bytes[16] != b':' {
        return None;
    }
    let part = |from: usize, to: usize| stamp.get(from..to)?.parse::<i64>().ok();
    let (year, month, day, hour, minute, second) = (part(0, 4)?, part(5, 7)?, part(8, 10)?, part(11, 13)?, part(14, 16)?, part(17, 19)?);
    if !(1970..=9999).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let mut at = 19;
    let mut millis = 0;
    if bytes[at] == b'.' {
        let digits = bytes[at + 1..].iter().take_while(|byte| byte.is_ascii_digit()).count();
        millis = format!("{:0<3}", &stamp[at + 1..at + 1 + digits.min(3)]).parse::<i64>().ok()?;
        at += 1 + digits;
    }
    if stamp.get(at..)? != "Z" {
        return None;
    }
    // days since 1970 of a civil date (Howard Hinnant's algorithm)
    let shifted = if month <= 2 { year - 1 } else { year };
    let era = shifted / 400;
    let year_of_era = shifted - era * 400;
    let day_of_year = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    let days = era * 146_097 + day_of_era - 719_468;
    u64::try_from(((days * 24 + hour) * 60 + minute) * 60_000 + second * 1000 + millis).ok()
}

// The text between `<name>` and `</name>`.
fn tagged(text: &str, name: &str) -> Option<String> {
    tagged_all(text, name).into_iter().next()
}

// The text of every pair of `<name>` and `</name>`, in order.
fn tagged_all(text: &str, name: &str) -> Vec<String> {
    let (open, close) = (format!("<{name}>"), format!("</{name}>"));
    let mut found = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find(&open) {
        rest = &rest[start + open.len()..];
        let Some(end) = rest.find(&close) else { break };
        found.push(rest[..end].trim().to_owned());
        rest = &rest[end + close.len()..];
    }
    found
}

/// The session a run's program printed first (its `init` event), read from the head of the run's own spool.
pub fn session_of_run(events: &Path) -> Option<String> {
    let mut head = Vec::new();
    File::open(events).ok()?.take(64 * 1024).read_to_end(&mut head).ok()?;
    String::from_utf8_lossy(&head).lines().filter_map(|line| serde_json::from_str::<Value>(line).ok()).find_map(|event| {
        let init = event.get("type").and_then(Value::as_str) == Some("system") && event.get("subtype").and_then(Value::as_str) == Some("init");
        event.get("session_id").and_then(Value::as_str).filter(|session| init && ops::is_session(session)).map(str::to_owned)
    })
}

// A line of a sub-agent's own transcript, in the host's words: as a run's output is described, and what was said to it as a message to it (`you said:`,
// the first line of its transcript being its brief). What the program's own notices and reminders say to it is none of that.
fn agent_line(line: &str) -> Option<String> {
    harness::describe(line).or_else(|| said_to_agent(line))
}

fn said_to_agent(line: &str) -> Option<String> {
    let Value::Object(entry) = serde_json::from_str::<Value>(line).ok()? else { return None };
    if entry.get("type").and_then(Value::as_str) != Some("user")
        || entry.get("isMeta") == Some(&Value::Bool(true))
        || entry.get("origin").and_then(|origin| origin.get("kind")).and_then(Value::as_str).is_some_and(|kind| kind != "user")
    {
        return None;
    }
    let said = match entry.get("message")?.get("content")? {
        Value::String(said) => said.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|part| part.get("text").and_then(Value::as_str).filter(|_| part.get("type").and_then(Value::as_str) == Some("text")))
            .collect::<Vec<_>>()
            .join("\n\n"),
        _ => return None,
    };
    let said = said.trim();
    (!said.is_empty() && !said.starts_with('<')).then(|| format!("you said: {}", harness::prose(said, harness::PROSE)))
}

impl Watcher {
    /// The background tasks of a session the person started, newest first, running ones before the rest: the session is found as `read` finds it.
    pub fn tasks(&self, session: &str, scope: Scope<'_>, exclude: &Exclude, now_ms: u64) -> Result<Vec<Task>, SessionError> {
        let (_, info) = self.find(session, scope, exclude, now_ms)?;
        Ok(self.tasks_at(session, &info.folder, info.state != RunState::Ended, now_ms))
    }

    /// The model of the session's own last assistant answer, from the program's records: none when it has not answered, or the records say none. The session is
    /// found and checked as for any read of it.
    pub fn model(&self, session: &str, scope: Scope<'_>, exclude: &Exclude, now_ms: u64) -> Result<Option<String>, SessionError> {
        let (_, info) = self.find(session, scope, exclude, now_ms)?;
        let Some(path) = self.transcript_of(session, &info.folder) else { return Ok(None) };
        Ok(self.ledger(&path, |ledger| ledger.model.clone()).flatten())
    }

    /// The background tasks of the session the transcript in `folder` is: those a program that goes on may still be running (`live`), and none that
    /// is, otherwise. For a run the caller has decided the folder may be read.
    pub fn tasks_at(&self, session: &str, folder: &str, live: bool, now_ms: u64) -> Vec<Task> {
        let Some(path) = self.transcript_of(session, folder) else { return Vec::new() };
        let dir = path.with_extension("").join("subagents");
        let files = &self.files;
        let Some(mut tasks) = self.ledger(&path, |ledger| {
            let mut tasks = ledger.tasks.clone();
            for task in &mut tasks {
                ledger.measure(files, &dir, &task.id);
                let Some(spent) = ledger.spent.get(&task.id) else { continue };
                task.facts.model.clone_from(&spent.model);
                task.facts.tokens = spent.tokens;
                task.facts.uses = spent.uses;
                task.facts.started_ms = task.facts.started_ms.or(spent.first_ms);
                // a teammate is not finished by a notice: it is idle from its last note until its own transcript grows, and finished once it has been idle for a while
                if let Some(idle) = task.idle_ms.filter(|idle| {
                    task.teammate.is_some()
                        && task.state == TaskState::Running
                        && spent.last_ms.is_none_or(|last| last <= *idle)
                        && (!live || now_ms >= idle.saturating_add(IDLE_HOLD_MS))
                }) {
                    task.state = TaskState::Finished;
                    task.facts.ended_ms = Some(idle);
                }
                // a task that ended with no notice of its end ended at its last line
                if task.state != TaskState::Running && task.facts.ended_ms.is_none() {
                    task.facts.ended_ms = spent.last_ms;
                }
            }
            tasks
        }) else {
            return Vec::new();
        };
        for task in &mut tasks {
            if !live && task.state == TaskState::Running {
                task.state = TaskState::Stopped;
            }
        }
        tasks.reverse();
        let (mut running, rest): (Vec<Task>, Vec<Task>) = tasks.into_iter().partition(|task| task.state == TaskState::Running);
        running.extend(rest);
        running.truncate(MAX_TASKS);
        running
    }

    fn ledger<T>(&self, path: &Path, then: impl FnOnce(&mut Ledger) -> T) -> Option<T> {
        let mut file = self.files.open(path).ok()?;
        let length = file.metadata().ok()?.len();
        let mut ledgers = self.ledgers.lock().unwrap_or_else(PoisonError::into_inner);
        if ledgers.len() > 64 && !ledgers.contains_key(path) {
            ledgers.clear();
        }
        let ledger = ledgers.entry(path.to_owned()).or_default();
        ledger.scan(&mut file, length);
        Some(then(ledger))
    }

    /// Where the transcript of a session is (or of one of its tasks), found and checked exactly as `read_in` and `read_task` find it: the same
    /// registry records in every folder of the program, the same transcript for a session no record names any more, the same scope, and a task
    /// only when the program's own records name it. For the data plane, which tails the file itself; a file that is a link is none.
    pub fn locate(&self, session: &str, scope: Scope<'_>, exclude: &Exclude, task: Option<&str>, now_ms: u64) -> Result<Resolved, SessionError> {
        // The program's other folders are learned here as a listing learns them (at most every ten seconds), so a read does not wait for one.
        if scope.others {
            self.program.learn(&self.files, now_ms);
        }
        let (record, info) = self.find(session, scope, exclude, now_ms)?;
        let transcript = self.transcript(&record, &info.folder).ok_or(SessionError::NotFound)?;
        let path = match task {
            None => transcript,
            Some(task) => {
                if !is_task_id(task) || !self.ledger(&transcript, |ledger| ledger.tasks.iter().any(|each| each.id == task)).unwrap_or(false) {
                    return Err(SessionError::NotFound);
                }
                transcript.with_extension("").join("subagents").join(format!("agent-{task}.jsonl"))
            }
        };
        // Refused as a read of it is (a link on the way, a file that is not the person's own with one name): the plane opens the same way (`open_located`).
        self.open_located(&path).map_err(|_| SessionError::NotFound)?;
        Ok(Resolved { path, folder: info.folder, state: info.state, name: info.name, started_ms: info.started_ms, last_ms: info.last_ms, pid: info.pid })
    }

    /// Opens a transcript, or a task's file, that `locate` named, as a read of it opens one (never through a link, only a regular file of the person's with one
    /// name): the data plane opens it again at each change, and the open is not noted.
    pub fn open_located(&self, path: &Path) -> io::Result<File> {
        if !matches!(self.files.allowed(path), Some(Kind::Transcript | Kind::Subagent)) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "not a transcript this host reads"));
        }
        self.files.open_unnoted(path)
    }

    /// One task's own lines, as `read` gives a session's (rule 63): the session is found and checked as for any read of it.
    #[allow(clippy::too_many_arguments)]
    pub fn read_task(
        &self,
        session: &str,
        scope: Scope<'_>,
        exclude: &Exclude,
        task: &str,
        after: Option<u64>,
        before: Option<u64>,
        now_ms: u64,
    ) -> Result<Page, SessionError> {
        let (_, info) = self.find(session, scope, exclude, now_ms)?;
        self.read_task_at(session, &info.folder, task, info.state, after, before)
    }

    /// As [`Self::read_task`], for the session a run printed: the caller has decided the folder may be read, and `state` is the run's.
    pub fn read_task_at(
        &self,
        session: &str,
        folder: &str,
        task: &str,
        state: RunState,
        after: Option<u64>,
        before: Option<u64>,
    ) -> Result<Page, SessionError> {
        let path = self.transcript_of(session, folder).ok_or(SessionError::NotFound)?;
        // Only a task the program's own records name is read, and the file is the one the program keeps for it.
        if !self.ledger(&path, |ledger| ledger.tasks.iter().any(|each| each.id == task)).unwrap_or(false) {
            return Err(SessionError::NotFound);
        }
        let file = path.with_extension("").join("subagents").join(format!("agent-{task}.jsonl"));
        let place = before.map_or_else(|| after.map_or(Place::Last, Place::After), Place::Before);
        self.read_file(&format!("{session}#{task}"), &file, state, place, &|_, line| agent_line(line))
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::fs;
    use std::os::unix::fs::MetadataExt;

    use serde_json::{Value, json};

    use super::*;
    use crate::testing::TempDir;

    // Lines of a real transcript of Claude Code 2.1.319 (`/private/tmp/remote-bench/.../e891bf76-def7-48eb-867f-f2265355bbe3.jsonl`, the line numbers
    // in the notes): ids and times kept, long words cut.
    const NOTICE_AC883: &str = "<task-notification>\n<task-id>ac883e58024ae160c</task-id>\n<tool-use-id>toolu_bdrk_01KFUbn9KQEMJeVL6dN4hTA9</tool-use-id>\n<output-file>/tmp/c/tasks/ac883e58024ae160c.output</output-file>\n<status>completed</status>\n<summary>Agent \"Read part1.txt first line\" finished</summary>\n<result>The first line of part1.txt is</result>\n<usage><subagent_tokens>26540</subagent_tokens><tool_uses>1</tool_uses><duration_ms>4305</duration_ms></usage>\n</task-notification>";
    const NOTICE_A874: &str = "<task-notification>\n<task-id>a874bc0a76bc17441</task-id>\n<tool-use-id>toolu_bdrk_019RHvHr6ZV4rUcbGUbWSP6V</tool-use-id>\n<output-file>/tmp/c/tasks/a874bc0a76bc17441.output</output-file>\n<status>completed</status>\n<summary>Agent \"Notes-auditor\" finished</summary>\n<result>No anomalies detected.</result>\n<usage><subagent_tokens>63151</subagent_tokens><tool_uses>12</tool_uses><duration_ms>156088</duration_ms></usage>\n</task-notification>";
    // line 165, as an agent's (the real one is a command's): the id and the summary changed
    const NOTICE_FAILED: &str = "<task-notification>\n<task-id>a15e1d126cb18ccf6</task-id>\n<tool-use-id>toolu_bdrk_01GFmmfeeHqa1GNPBoBeYwc1</tool-use-id>\n<status>failed</status>\n<summary>Agent \"Flip-watcher\" failed</summary>\n</task-notification>";
    // the sweep of a resumed process, as it wrote it for one task (a session of 2.1.308)
    const SWEEP: &str = "<task-notification>\n<task-id>ID</task-id>\n<tool-use-id>toolu_01H8mLDUD7nahpERDPDy3wzU</tool-use-id>\n<status>stopped</status>\n<summary>Background shell command didn't finish before the previous session ended</summary>\n<note>No completion record was found for it in the previous session. It may have been stopped.</note>\n</task-notification>";

    const SESSION: &str = "e891bf76-def7-48eb-867f-f2265355bbe3";

    fn at(stamp: &str) -> u64 {
        parse_ms(stamp).expect("a time")
    }

    // Line 26 and line 116: the result of a launch of an agent that goes on in the background.
    fn launched(agent: &str, description: &str, stamp: &str) -> Value {
        json!({"type": "user", "isSidechain": false, "timestamp": stamp,
            "message": {"role": "user", "content": [{"tool_use_id": "toolu_bdrk_x", "type": "tool_result", "content": [{"type": "text", "text": "Async agent launched successfully."}]}]},
            "toolUseResult": {"isAsync": true, "status": "async_launched", "agentId": agent, "description": description}})
    }

    // Line 39 and 45: the queue's records of a notice (`enqueue`, `remove`).
    fn queued(operation: &str, stamp: &str, content: &str) -> Value {
        json!({"type": "queue-operation", "operation": operation, "timestamp": stamp, "sessionId": SESSION, "content": content})
    }

    // Line 137: the queue's `dequeue`, which carries nothing.
    fn dequeued(stamp: &str) -> Value {
        json!({"type": "queue-operation", "operation": "dequeue", "timestamp": stamp, "sessionId": SESSION})
    }

    // Line 46: the notice handed to the model between two of its calls.
    fn attached(stamp: &str, content: &str) -> Value {
        json!({"type": "attachment", "timestamp": stamp, "sessionId": SESSION, "attachment": {"type": "queued_command", "prompt": content, "commandMode": "task-notification",
            "origin": {"kind": "task-notification", "producer": "session-task"}}})
    }

    // Line 141: the notice as a turn of its own.
    fn delivered(stamp: &str, content: &str) -> Value {
        json!({"type": "user", "timestamp": stamp, "permissionMode": "bypassPermissions", "turnOrigin": "task_notification",
            "origin": {"kind": "task-notification", "producer": "session-task"}, "message": {"role": "user", "content": content}})
    }

    // Line 176, with the task of the real one in `big` (`task_type: local_agent`) in place of the command's.
    fn stop_result(task: &str, stamp: &str) -> Value {
        json!({"type": "user", "isSidechain": false, "timestamp": stamp,
            "message": {"role": "user", "content": [{"tool_use_id": "toolu_x", "type": "tool_result", "content": "{}"}]},
            "toolUseResult": {"message": format!("Successfully stopped task: {task} (Owner-proxy round 3: waitlist)"), "task_id": task, "task_type": "local_agent", "command": "Owner-proxy round 3: waitlist"}})
    }

    // Lines 29 and 30: a call that names the agent it starts, and its result.
    fn teammate_calls() -> [Value; 2] {
        [
            json!({"type": "assistant", "isSidechain": false, "timestamp": "2026-11-07T21:52:24.775Z", "message": {"role": "assistant", "content": [{"type": "tool_use",
                "id": "toolu_bdrk_01HBQ5djQG9HphDTTcZ38z9Z", "name": "Agent", "input": {"name": "Counter", "description": "Ten rounds of sleep and grep", "prompt": "Do ten rounds", "run_in_background": "true"}}]}}),
            json!({"type": "user", "isSidechain": false, "timestamp": "2026-11-07T21:52:24.803Z",
                "message": {"role": "user", "content": [{"tool_use_id": "toolu_bdrk_01HBQ5djQG9HphDTTcZ38z9Z", "type": "tool_result", "content": [{"type": "text", "text": "Spawned successfully."}]}]},
                "toolUseResult": {"status": "teammate_spawned", "prompt": "Do ten rounds", "agentId": "aCounter-97024cfdf5ef15c2", "teammate_id": "Counter@session-e891bf76", "name": "Counter", "color": "blue",
                    "team_name": "session-e891bf76"}}),
        ]
    }

    // Line 123: a teammate tells the one that leads it that it is idle. The program writes it with no origin and no mode.
    fn idle_note(name: &str, said: &str, line: &str) -> Value {
        let note = json!({"type": "idle_notification", "from": name, "timestamp": said, "idleReason": "available"});
        json!({"type": "user", "isSidechain": false, "timestamp": line,
            "message": {"role": "user", "content": format!("Another Claude session sent a message:\n<teammate-message teammate_id=\"{name}\" color=\"blue\">\n{note}\n</teammate-message>")}})
    }

    fn folded(lines: &[Value]) -> Ledger {
        let mut ledger = Ledger::default();
        for line in lines {
            ledger.fold(&line.to_string());
        }
        ledger
    }

    fn state_of(ledger: &Ledger, id: &str) -> Option<(&'static str, Option<u64>)> {
        ledger.tasks.iter().find(|task| task.id == id).map(|task| (task.state.word(), task.facts.ended_ms))
    }

    #[test]
    fn a_notice_that_came_between_two_calls_ends_the_task_at_its_first_record() {
        // lines 26, 39, 45, 46: queued, taken out, handed over as an attachment
        let ledger = folded(&[
            launched("ac883e58024ae160c", "Read part1.txt first line", "2026-11-07T21:52:21.715Z"),
            queued("enqueue", "2026-11-07T21:52:26.001Z", NOTICE_AC883),
            queued("remove", "2026-11-07T21:52:28.516Z", NOTICE_AC883),
            attached("2026-11-07T21:52:26.000Z", NOTICE_AC883),
        ]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c"), Some(("finished", Some(at("2026-11-07T21:52:26.001Z")))));
        // lines 116, 136, 137, 141: queued, dequeued (which says nothing), then the notice as a turn
        let ledger = folded(&[
            launched("a874bc0a76bc17441", "Notes-auditor", "2026-11-07T21:55:36.858Z"),
            queued("enqueue", "2026-11-07T21:58:12.945Z", NOTICE_A874),
            dequeued("2026-11-07T21:58:12.954Z"),
            delivered("2026-11-07T21:58:12.966Z", NOTICE_A874),
        ]);
        assert_eq!(state_of(&ledger, "a874bc0a76bc17441"), Some(("finished", Some(at("2026-11-07T21:58:12.945Z")))));
        // the attachment alone ends it, at its own time
        let ledger = folded(&[launched("ac883e58024ae160c", "x", "2026-11-07T21:52:21.715Z"), attached("2026-11-07T21:52:26.000Z", NOTICE_AC883)]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c"), Some(("finished", Some(at("2026-11-07T21:52:26.000Z")))));
    }

    #[test]
    fn a_failed_notice_in_the_queue_shapes_is_failed_and_the_same_notice_twice_moves_nothing() {
        let ledger = folded(&[
            launched("a15e1d126cb18ccf6", "Flip-watcher", "2026-11-07T21:59:01.631Z"),
            queued("enqueue", "2026-11-07T21:58:34.395Z", NOTICE_FAILED),
            queued("remove", "2026-11-07T21:58:42.298Z", NOTICE_FAILED),
            attached("2026-11-07T21:58:34.395Z", NOTICE_FAILED),
            // the program writes the same notice again as a turn: the end stays where it was
            delivered("2026-11-07T21:59:30.000Z", NOTICE_FAILED),
        ]);
        assert_eq!(state_of(&ledger, "a15e1d126cb18ccf6"), Some(("failed", Some(at("2026-11-07T21:58:34.395Z")))));
        // a task run again that ends again is another ending, later
        let again = NOTICE_FAILED.replace("failed", "completed");
        let ledger = folded(&[
            launched("a15e1d126cb18ccf6", "Flip-watcher", "2026-11-07T21:59:01.631Z"),
            attached("2026-11-07T22:00:00.000Z", NOTICE_FAILED),
            attached("2026-11-07T22:05:00.000Z", &again),
        ]);
        assert_eq!(state_of(&ledger, "a15e1d126cb18ccf6"), Some(("finished", Some(at("2026-11-07T22:05:00.000Z")))));
    }

    #[test]
    fn a_user_line_the_person_typed_ends_nothing() {
        let typed = NOTICE_AC883;
        let launch = launched("ac883e58024ae160c", "Read part1.txt first line", "2026-11-07T21:52:21.715Z");
        // a user line of the person's own turn
        let human = json!({"type": "user", "timestamp": "2026-11-07T21:53:00.000Z", "permissionMode": "default", "turnOrigin": "human", "origin": {"kind": "human"},
            "message": {"role": "user", "content": typed}});
        // the same typed while the program was busy, handed over as the person's (line 153 of `big`)
        let handed = json!({"type": "attachment", "timestamp": "2026-11-07T21:53:02.000Z", "attachment": {"type": "queued_command", "prompt": typed, "commandMode": "prompt",
            "origin": {"kind": "human"}, "humanTurn": true}});
        // a notice inside what the program printed or what an agent reported is no notice
        let inside = json!({"type": "user", "timestamp": "2026-11-07T21:53:04.000Z", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t", "content": typed}]}});
        // the person's turn that carries no origin of its own, only the mode it was typed in
        let plain =
            json!({"type": "user", "timestamp": "2026-11-07T21:53:05.000Z", "permissionMode": "default", "message": {"role": "user", "content": typed}});
        let ledger = folded(&[launch, human, handed, inside, plain]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c"), Some(("running", None)));
    }

    #[test]
    fn an_ending_the_queue_alone_records_ends_the_task_at_that_record() {
        // `big`, lines 1638 and 1639: enqueue and remove, and no other record of the notice
        let notice = |id: &str, summary: &str| {
            format!(
                "<task-notification>\n<task-id>{id}</task-id>\n<tool-use-id>toolu_015owvLCH3UofEFaYXpaHjxJ</tool-use-id>\n<status>completed</status>\n<summary>Agent \"{summary}\" finished</summary>\n<result>cut</result>\n</task-notification>"
            )
        };
        let first = notice("a97c7db085c79c2b4", "Sylo 3 and sylo-app connectors");
        let ledger = folded(&[
            launched("a97c7db085c79c2b4", "Sylo 3 and sylo-app connectors", "2026-10-16T03:00:00.000Z"),
            queued("enqueue", "2026-10-16T03:08:34.711Z", &first),
            queued("remove", "2026-10-16T03:08:36.964Z", &first),
        ]);
        assert_eq!(state_of(&ledger, "a97c7db085c79c2b4"), Some(("finished", Some(at("2026-10-16T03:08:34.711Z")))));
        // `big`, lines 23358 and 23359: enqueue and a dequeue that carries nothing
        let second = notice("a4b756b4ee2f58e58", "Owner acceptance of chat flicker fix");
        let ledger = folded(&[
            launched("a4b756b4ee2f58e58", "Owner acceptance of chat flicker fix", "2026-10-21T02:00:00.000Z"),
            queued("enqueue", "2026-10-21T02:16:49.948Z", &second),
            dequeued("2026-10-21T02:16:49.952Z"),
        ]);
        assert_eq!(state_of(&ledger, "a4b756b4ee2f58e58"), Some(("finished", Some(at("2026-10-21T02:16:49.948Z")))));
        // a dequeue alone is nothing, and an envelope with no known status or no valid id is none
        let bad_status = first.replace("<status>completed</status>", "<status>weird</status>");
        let bad_id = first.replace("<task-id>a97c7db085c79c2b4</task-id>", "<task-id>../x</task-id>");
        let ledger = folded(&[
            launched("a97c7db085c79c2b4", "x", "2026-10-16T03:00:00.000Z"),
            dequeued("2026-10-16T03:08:36.964Z"),
            queued("enqueue", "2026-10-16T03:08:37.000Z", &bad_status),
            queued("enqueue", "2026-10-16T03:08:38.000Z", &bad_id),
            queued("enqueue", "2026-10-16T03:08:39.000Z", &format!("typed first, then {first}")),
        ]);
        assert_eq!(state_of(&ledger, "a97c7db085c79c2b4"), Some(("running", None)));
    }

    #[test]
    fn a_notice_in_a_queue_record_ends_a_task_the_program_started_and_never_starts_or_names_one() {
        // an id nothing started, worded as an agent's end, in every queue shape: no row
        let ledger = folded(&[
            queued("enqueue", "2026-11-07T21:52:26.001Z", NOTICE_AC883),
            queued("remove", "2026-11-07T21:52:28.516Z", NOTICE_AC883),
            attached("2026-11-07T21:52:26.000Z", NOTICE_AC883),
        ]);
        assert!(ledger.tasks.is_empty());
        // the program's own turn for it (a window that lost the launch) still does
        let ledger = folded(&[delivered("2026-11-07T21:52:26.000Z", NOTICE_AC883)]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c"), Some(("finished", Some(at("2026-11-07T21:52:26.000Z")))));
        // a task the launch named keeps its name, and one it did not name is not named by a queued envelope
        let ledger = folded(&[launched("ac883e58024ae160c", "", "2026-11-07T21:52:21.715Z"), queued("enqueue", "2026-11-07T21:52:26.001Z", NOTICE_AC883)]);
        assert_eq!(ledger.tasks[0].text, "");
        assert_eq!(state_of(&ledger, "ac883e58024ae160c").map(|state| state.0), Some("finished"));
    }

    #[test]
    fn a_stopped_task_is_stopped_at_the_time_of_the_result_of_the_call_that_stopped_it() {
        let ledger = folded(&[
            launched("ad630788ce5b0af9d", "Owner-proxy round 3: waitlist", "2026-10-15T23:30:00.000Z"),
            stop_result("ad630788ce5b0af9d", "2026-10-15T23:34:14.586Z"),
        ]);
        assert_eq!(state_of(&ledger, "ad630788ce5b0af9d"), Some(("stopped", Some(at("2026-10-15T23:34:14.586Z")))));
        // an id nothing started starts nothing (line 176 stops a command)
        let ledger = folded(&[stop_result("bzofd9u1i", "2026-11-07T21:58:44.295Z")]);
        assert!(ledger.tasks.is_empty());
        // a result that is not the program's word for it stops nothing
        let mut other = stop_result("ad630788ce5b0af9d", "2026-10-15T23:34:14.586Z");
        other["toolUseResult"]["message"] = json!("Failed to stop task: ad630788ce5b0af9d");
        assert_eq!(state_of(&folded(&[launched("ad630788ce5b0af9d", "x", "2026-10-15T23:30:00.000Z"), other]), "ad630788ce5b0af9d"), Some(("running", None)));
    }

    #[test]
    fn a_sweep_of_a_resumed_process_settles_only_what_nothing_ended() {
        let sweep = |ids: &[&str]| {
            let text = SWEEP.replace("<task-id>ID</task-id>", &ids.iter().map(|id| format!("<task-id>{id}</task-id>")).collect::<String>());
            attached("2026-11-08T09:00:00.000Z", &text)
        };
        let launch = |id: &str| launched(id, "x", "2026-11-07T21:52:21.715Z");
        // three ids named, after a watched ending: it keeps its ending, and the one with none is stopped
        let ledger = folded(&[
            launch("ac883e58024ae160c"),
            launch("a874bc0a76bc17441"),
            launch("a15e1d126cb18ccf6"),
            attached("2026-11-07T21:52:26.000Z", NOTICE_AC883),
            sweep(&["ac883e58024ae160c", "a874bc0a76bc17441", "a15e1d126cb18ccf6"]),
        ]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c"), Some(("finished", Some(at("2026-11-07T21:52:26.000Z")))));
        assert_eq!(state_of(&ledger, "a874bc0a76bc17441"), Some(("stopped", Some(at("2026-11-08T09:00:00.000Z")))));
        assert_eq!(state_of(&ledger, "a15e1d126cb18ccf6").map(|state| state.0), Some("stopped"));
        // one id named, with the program's own words for it, is a sweep as well; a sweep names no task it does not know
        let ledger =
            folded(&[launch("ac883e58024ae160c"), attached("2026-11-07T21:52:26.000Z", NOTICE_AC883), sweep(&["ac883e58024ae160c"]), sweep(&["bnotknown1"])]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c").map(|state| state.0), Some("finished"));
        assert_eq!(ledger.tasks.len(), 1);
        // not even one worded as an agent's end: a sweep starts nothing
        let worded = SWEEP
            .replace("<task-id>ID</task-id>", "<task-id>bnotknown2</task-id>")
            .replace("Background shell command didn't finish", "Agent \"Ghost\" didn't finish");
        let ledger = folded(&[attached("2026-11-08T09:00:00.000Z", &worded)]);
        assert!(ledger.tasks.is_empty());
        // a task that is stopped and then watched to finish is finished: the latest watched ending wins
        let ledger = folded(&[launch("ac883e58024ae160c"), sweep(&["ac883e58024ae160c"]), attached("2026-11-08T09:30:00.000Z", NOTICE_AC883)]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c").map(|state| state.0), Some("finished"));
    }

    // The result of the call that resumes an agent that ended (`SendMessage`): the program names it revived, and resumed as well in most records.
    fn resumed(agent: &str, name: &str, stamp: &str, both: bool) -> Value {
        let mut result = json!({"success": true, "message": format!("Resuming agent {name}"), "revivedAgentId": agent, "pin": {"id": agent, "name": agent, "ref": "a377ac"}});
        if both {
            result["resumedAgentId"] = json!(agent);
        }
        json!({"type": "user", "isSidechain": false, "timestamp": stamp,
            "message": {"role": "user", "content": [{"tool_use_id": "toolu_x", "type": "tool_result", "content": "{}"}]}, "toolUseResult": result})
    }

    fn swept(ids: &[&str], stamp: &str) -> Value {
        let text = SWEEP.replace("<task-id>ID</task-id>", &ids.iter().map(|id| format!("<task-id>{id}</task-id>")).collect::<String>());
        attached(stamp, &text)
    }

    #[test]
    fn an_agent_the_program_resumes_after_a_sweep_runs_again() {
        let ledger = folded(&[
            launched("ac883e58024ae160c", "Read part1.txt first line", "2026-11-07T21:52:21.715Z"),
            swept(&["ac883e58024ae160c"], "2026-11-08T09:00:00.000Z"),
            resumed("ac883e58024ae160c", "capabilities-3", "2026-11-08T09:01:00.000Z", true),
        ]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c"), Some(("running", None)));
        let task = &ledger.tasks[0];
        assert!(!task.settled && task.note.is_none());
        assert_eq!((task.text.as_str(), task.facts.started_ms), ("Read part1.txt first line", Some(at("2026-11-07T21:52:21.715Z"))));
        // `revivedAgentId` alone is the same word
        let ledger = folded(&[
            launched("a9ae7a7a74d1fcfda", "x", "2026-11-07T21:52:21.715Z"),
            swept(&["a9ae7a7a74d1fcfda"], "2026-11-08T09:00:00.000Z"),
            resumed("a9ae7a7a74d1fcfda", "sm6-builder", "2026-11-08T09:01:00.000Z", false),
        ]);
        assert_eq!(state_of(&ledger, "a9ae7a7a74d1fcfda"), Some(("running", None)));
        // a task that finished by its notice runs again as well, and a later sweep settles it again, as it is unsettled
        let ledger = folded(&[
            launched("ac883e58024ae160c", "x", "2026-11-07T21:52:21.715Z"),
            attached("2026-11-07T21:52:26.000Z", NOTICE_AC883),
            resumed("ac883e58024ae160c", "x", "2026-11-08T09:01:00.000Z", true),
        ]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c"), Some(("running", None)));
        let ledger = folded(&[
            launched("ac883e58024ae160c", "x", "2026-11-07T21:52:21.715Z"),
            swept(&["ac883e58024ae160c"], "2026-11-08T09:00:00.000Z"),
            resumed("ac883e58024ae160c", "x", "2026-11-08T09:01:00.000Z", true),
            swept(&["ac883e58024ae160c", "a874bc0a76bc17441", "a15e1d126cb18ccf6"], "2026-11-09T09:00:00.000Z"),
        ]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c"), Some(("stopped", Some(at("2026-11-09T09:00:00.000Z")))));
    }

    #[test]
    fn a_resumed_agent_ends_again_by_a_real_ending() {
        let ledger = folded(&[
            launched("ac883e58024ae160c", "x", "2026-11-07T21:52:21.715Z"),
            swept(&["ac883e58024ae160c"], "2026-11-08T09:00:00.000Z"),
            resumed("ac883e58024ae160c", "x", "2026-11-08T09:01:00.000Z", true),
            attached("2026-11-08T09:05:00.000Z", NOTICE_AC883),
        ]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c"), Some(("finished", Some(at("2026-11-08T09:05:00.000Z")))));
        let ledger = folded(&[
            launched("ac883e58024ae160c", "x", "2026-11-07T21:52:21.715Z"),
            resumed("ac883e58024ae160c", "x", "2026-11-08T09:01:00.000Z", true),
            stop_result("ac883e58024ae160c", "2026-11-08T09:06:00.000Z"),
        ]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c"), Some(("stopped", Some(at("2026-11-08T09:06:00.000Z")))));
    }

    #[test]
    fn a_message_to_an_agent_that_is_running_changes_nothing() {
        let queued_message = json!({"type": "user", "isSidechain": false, "timestamp": "2026-11-08T09:01:00.000Z",
            "message": {"role": "user", "content": [{"tool_use_id": "toolu_x", "type": "tool_result", "content": "{}"}]},
            "toolUseResult": {"success": true, "message": "Message queued for delivery to capabilities-3 at its next tool round. If it finishes first, it is resumed with this message."}});
        let ledger = folded(&[launched("ac883e58024ae160c", "x", "2026-11-07T21:52:21.715Z"), queued_message.clone()]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c"), Some(("running", None)));
        // and it does not bring back one that ended
        let ledger =
            folded(&[launched("ac883e58024ae160c", "x", "2026-11-07T21:52:21.715Z"), attached("2026-11-07T21:52:26.000Z", NOTICE_AC883), queued_message]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c"), Some(("finished", Some(at("2026-11-07T21:52:26.000Z")))));
    }

    #[test]
    fn a_notice_that_ended_an_agent_before_it_was_resumed_ends_nothing_when_the_queue_records_it_again() {
        let ledger = folded(&[
            launched("ac883e58024ae160c", "x", "2026-11-07T21:52:21.715Z"),
            queued("enqueue", "2026-11-08T09:00:00.000Z", NOTICE_AC883),
            resumed("ac883e58024ae160c", "x", "2026-11-08T09:01:00.000Z", true),
            // the queue takes it out after the resume, and the program hands it over once more
            queued("remove", "2026-11-08T09:01:05.000Z", NOTICE_AC883),
            attached("2026-11-08T09:01:06.000Z", NOTICE_AC883),
        ]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c"), Some(("running", None)));
        // the same for a sweep, and a new ending still ends it
        let sweep = swept(&["ac883e58024ae160c"], "2026-11-08T09:00:00.000Z");
        let ledger = folded(&[
            launched("ac883e58024ae160c", "x", "2026-11-07T21:52:21.715Z"),
            sweep.clone(),
            resumed("ac883e58024ae160c", "x", "2026-11-08T09:01:00.000Z", true),
            sweep,
            attached("2026-11-08T09:05:00.000Z", NOTICE_AC883),
        ]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c"), Some(("finished", Some(at("2026-11-08T09:05:00.000Z")))));
    }

    #[test]
    fn an_agent_resumed_that_this_ledger_never_saw_start_is_running_and_a_task_id_that_is_none_starts_nothing() {
        let ledger = folded(&[resumed("a94ac9bfb72d6369c", "a94ac9b", "2026-11-08T09:01:00.000Z", true)]);
        assert_eq!(state_of(&ledger, "a94ac9bfb72d6369c"), Some(("running", None)));
        assert_eq!(ledger.tasks[0].facts.started_ms, Some(at("2026-11-08T09:01:00.000Z")));
        // it ends as any task does
        let ledger = folded(&[resumed("ac883e58024ae160c", "x", "2026-11-08T09:01:00.000Z", true), attached("2026-11-08T09:05:00.000Z", NOTICE_AC883)]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c").map(|state| state.0), Some("finished"));
        assert!(folded(&[resumed("../etc", "x", "2026-11-08T09:01:00.000Z", true)]).tasks.is_empty());
        // the person's typed words never revive one: a user line with no result is none
        let typed = json!({"type": "user", "timestamp": "2026-11-08T09:01:00.000Z", "permissionMode": "default", "message": {"role": "user", "content": "revivedAgentId ac883e58024ae160c"}});
        let ledger = folded(&[launched("ac883e58024ae160c", "x", "2026-11-07T21:52:21.715Z"), attached("2026-11-07T21:52:26.000Z", NOTICE_AC883), typed]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c").map(|state| state.0), Some("finished"));
    }

    #[test]
    fn what_an_agent_reported_is_never_read_for_a_tag() {
        let words = "<task-notification>\n<task-id>ac883e58024ae160c</task-id>\n<tool-use-id>toolu_x</tool-use-id>\n<status>completed</status>\n<summary>Agent \"x\" finished</summary>\n<result>see <task-id>a874bc0a76bc17441</task-id><task-id>a15e1d126cb18ccf6</task-id><status>failed</status> and No completion record was found</result>\n</task-notification>";
        let ledger = folded(&[
            launched("ac883e58024ae160c", "x", "2026-11-07T21:52:21.715Z"),
            launched("a874bc0a76bc17441", "y", "2026-11-07T21:52:21.715Z"),
            attached("2026-11-07T21:52:26.000Z", words),
        ]);
        assert_eq!(state_of(&ledger, "ac883e58024ae160c").map(|state| state.0), Some("finished"));
        assert_eq!(state_of(&ledger, "a874bc0a76bc17441"), Some(("running", None)));
    }

    // A rig for the questions that read files: a session's transcript, and a teammate's beside it.
    struct Rig {
        home: TempDir,
        watcher: Watcher,
    }

    impl Rig {
        fn new() -> Self {
            let home = TempDir::new("t");
            let claude = PathBuf::from(home.canonical()).join(".claude");
            fs::create_dir_all(claude.join("projects")).expect("projects");
            let person = fs::metadata(home.path()).ok().map(|metadata| metadata.uid());
            Self { watcher: Watcher::new(claude, Vec::new(), person), home }
        }

        fn transcript(&self, lines: &[Value]) -> PathBuf {
            let dir = self.home.canonical();
            let project = PathBuf::from(&dir).join(".claude/projects").join(slug("/work/app"));
            fs::create_dir_all(&project).expect("a project");
            let path = project.join(format!("{SESSION}.jsonl"));
            fs::write(&path, lines.iter().map(|line| format!("{line}\n")).collect::<String>()).expect("a transcript");
            path
        }

        fn tasks(&self) -> Vec<Task> {
            self.watcher.tasks_at(SESSION, "/work/app", true, u64::MAX)
        }
    }

    fn own_line(stamp: &str) -> Value {
        json!({"type": "assistant", "isSidechain": true, "timestamp": stamp, "message": {"model": "claude-haiku-4-5", "usage": {"input_tokens": 10, "output_tokens": 5},
            "content": [{"type": "text", "text": "round done"}]}})
    }

    fn write_own(path: &Path, lines: &[Value]) {
        let agents = path.with_extension("").join("subagents");
        fs::create_dir_all(&agents).expect("subagents");
        fs::write(agents.join("agent-aCounter-97024cfdf5ef15c2.jsonl"), lines.iter().map(|line| format!("{line}\n")).collect::<String>())
            .expect("its own lines");
    }

    #[test]
    fn a_teammate_is_a_task_that_runs_until_it_says_it_is_idle_and_again_when_it_goes_on() {
        let rig = Rig::new();
        let mut lines = teammate_calls().to_vec();
        let path = rig.transcript(&lines);
        write_own(&path, &[own_line("2026-11-07T21:55:30.000Z")]);
        // named for the call's description, going
        let found = rig.tasks();
        assert_eq!(found.len(), 1);
        assert_eq!(
            (found[0].id.as_str(), found[0].kind.word(), found[0].state.word(), found[0].text.as_str()),
            ("aCounter-97024cfdf5ef15c2", "agent", "running", "Ten rounds of sleep and grep")
        );
        assert_eq!(found[0].facts.started_ms, Some(at("2026-11-07T21:52:24.803Z")));
        // its last line is older than its note (line 123): finished at the note's time
        lines.push(idle_note("Counter", "2026-11-07T21:55:37.827Z", "2026-11-07T21:55:39.605Z"));
        let path = rig.transcript(&lines);
        write_own(&path, &[own_line("2026-11-07T21:55:30.000Z"), own_line("2026-11-07T21:55:37.774Z")]);
        let found = rig.tasks();
        assert_eq!((found[0].state.word(), found[0].facts.ended_ms), ("finished", Some(at("2026-11-07T21:55:37.827Z"))));
        assert_eq!(found[0].facts.tokens, 30, "what it cost is read from its own lines as for any agent");
        // its own transcript grows after the note: it was given more work
        write_own(&path, &[own_line("2026-11-07T21:55:30.000Z"), own_line("2026-11-07T21:55:37.774Z"), own_line("2026-11-07T21:56:10.000Z")]);
        let found = rig.tasks();
        assert_eq!((found[0].state.word(), found[0].facts.ended_ms), ("running", None));
        // and idle again at a later note; a program that is gone leaves it finished, not stopped
        lines.push(idle_note("Counter", "2026-11-07T21:56:20.000Z", "2026-11-07T21:56:21.000Z"));
        rig.transcript(&lines);
        assert_eq!(rig.tasks()[0].state.word(), "finished");
        assert_eq!(rig.watcher.tasks_at(SESSION, "/work/app", false, u64::MAX)[0].state.word(), "finished");
        // its lines are readable by its id, as an agent's
        write_own(&path, &[json!({"type": "user", "isSidechain": true, "message": {"content": "do ten rounds"}})]);
        let page = rig.watcher.read_task_at(SESSION, "/work/app", "aCounter-97024cfdf5ef15c2", crate::code::RunState::Running, None, None).expect("its lines");
        assert_eq!(page.lines.first().map(|(_, line)| line.as_str()), Some("you said: do ten rounds"));
    }

    #[test]
    fn a_teammate_idle_for_a_short_gap_is_still_running_and_finished_once_the_gap_is_long() {
        let rig = Rig::new();
        let mut lines = teammate_calls().to_vec();
        lines.push(idle_note("Counter", "2026-11-07T21:55:37.827Z", "2026-11-07T21:55:39.605Z"));
        let path = rig.transcript(&lines);
        write_own(&path, &[own_line("2026-11-07T21:55:30.000Z")]);
        let idle = at("2026-11-07T21:55:37.827Z");
        let state = |now: u64| rig.watcher.tasks_at(SESSION, "/work/app", true, now)[0].state.word();
        // the gaps between its turns are no end of it: the circle on the person's screen does not turn off and on
        assert_eq!(state(idle + 2_000), "running");
        assert_eq!(state(idle + IDLE_HOLD_MS - 1), "running");
        assert_eq!(state(idle + IDLE_HOLD_MS), "finished");
        let finished = rig.watcher.tasks_at(SESSION, "/work/app", true, idle + IDLE_HOLD_MS);
        assert_eq!(finished[0].facts.ended_ms, Some(idle), "it ended when it said it was idle, not when the hold ran out");
        // a session whose program is gone has nothing running and is owed no hold: the teammate is finished at once, as it was, and not stopped for a moment first
        let gone = rig.watcher.tasks_at(SESSION, "/work/app", false, idle + 2_000);
        assert_eq!((gone[0].state.word(), gone[0].facts.ended_ms), ("finished", Some(idle)));
    }

    #[test]
    fn a_task_reads_what_it_said_between_its_tool_calls_in_order_and_pages_upwards_from_its_newest_lines() {
        let rig = Rig::new();
        let path = rig.transcript(&teammate_calls());
        let own = [
            json!({"type": "user", "isSidechain": true, "message": {"content": "do ten rounds"}}),
            json!({"type": "assistant", "isSidechain": true, "timestamp": "2026-11-07T21:55:30.000Z", "message": {"role": "assistant", "content": [
                {"type": "text", "text": "Now wait on CI for all three on one script"}, {"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "sleep 5"}}]}}),
            json!({"type": "user", "isSidechain": true, "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]}}),
            json!({"type": "assistant", "isSidechain": true, "timestamp": "2026-11-07T21:55:40.000Z", "message": {"role": "assistant", "content": [{"type": "text", "text": "CI is green"}]}}),
        ];
        write_own(&path, &own);
        let task = "aCounter-97024cfdf5ef15c2";
        let read = |after: Option<u64>, before: Option<u64>| {
            rig.watcher.read_task_at(SESSION, "/work/app", task, crate::code::RunState::Running, after, before).expect("its lines")
        };
        // the newest lines come first, with the worker's own words in the order they were written among its calls
        let newest = read(None, None);
        let words: Vec<&str> = newest.lines.iter().map(|(_, line)| line.as_str()).collect();
        assert_eq!(words[0], "you said: do ten rounds");
        assert_eq!(words[1], "says: Now wait on CI for all three on one script\nuses Bash: sleep 5");
        assert!(words[2].starts_with("tool returned: ok"), "{words:?}");
        assert_eq!(words[3], "says: CI is green");
        // the page above a line and the lines after one work for a task as for a session; the brief is the first line, read from the start
        let above = read(None, Some(newest.lines[3].0));
        assert!(above.lines.iter().all(|(number, _)| *number < newest.lines[3].0) && !above.lines.is_empty());
        let from_start = read(Some(0), None);
        assert_eq!(from_start.lines.first().map(|(_, line)| line.as_str()), Some("you said: do ten rounds"));
    }

    #[test]
    fn a_teammate_is_idle_only_by_a_note_the_program_wrote_from_that_teammate() {
        let rig = Rig::new();
        let mut lines = teammate_calls().to_vec();
        // typed by the person: the mode they typed in is on the line
        let mut typed = idle_note("Counter", "2026-11-07T21:55:37.827Z", "2026-11-07T21:55:39.605Z");
        typed["permissionMode"] = json!("default");
        lines.push(typed);
        let mut human = idle_note("Counter", "2026-11-07T21:55:37.827Z", "2026-11-07T21:55:39.605Z");
        human["origin"] = json!({"kind": "human"});
        lines.push(human);
        // a note that says it is from another teammate than the tag does, and a note of a task that is no teammate
        lines.push(
            idle_note("Counter", "2026-11-07T21:55:37.827Z", "2026-11-07T21:55:39.605Z")
                .to_string()
                .replace("\\\"from\\\":\\\"Counter\\\"", "\\\"from\\\":\\\"Other\\\"")
                .parse()
                .expect("json"),
        );
        lines.push(idle_note("Nobody", "2026-11-07T21:55:37.827Z", "2026-11-07T21:55:39.605Z"));
        // a note carried by a tool's result
        lines.push(json!({"type": "user", "toolUseResult": {"stdout": idle_note("Counter", "2026-11-07T21:55:37.827Z", "2026-11-07T21:55:39.605Z").to_string()}, "message": {"content": []}}));
        let path = rig.transcript(&lines);
        write_own(&path, &[own_line("2026-11-07T21:55:30.000Z")]);
        assert_eq!(rig.tasks()[0].state.word(), "running");
        // a note that says a time after the line that carries it is not read as later than the line
        lines.push(idle_note("Counter", "2030-01-01T00:00:00.000Z", "2026-11-07T21:55:40.000Z"));
        let path = rig.transcript(&lines);
        write_own(&path, &[own_line("2026-11-07T21:55:30.000Z"), own_line("2026-11-07T21:56:00.000Z")]);
        assert_eq!(rig.tasks()[0].state.word(), "running", "its own lines are newer than the line that carried the note");
    }

    #[test]
    fn a_command_run_in_the_background_is_no_task() {
        let rig = Rig::new();
        // lines 150, 151: the call and its result, then the program's notice of its end, and the stop of another (lines 165 to 168, 176)
        let call = json!({"type": "assistant", "isSidechain": false, "timestamp": "2026-11-07T21:58:29.361Z", "message": {"role": "assistant", "content": [{"type": "tool_use",
            "id": "toolu_bdrk_01GFmmfeeHqa1GNPBoBeYwc1", "name": "Bash", "input": {"command": "sleep 5; echo checking; exit 7", "description": "Check command with exit code 7", "run_in_background": true}}]}});
        let result = json!({"type": "user", "isSidechain": false, "timestamp": "2026-11-07T21:58:29.372Z", "message": {"role": "user", "content": [{"tool_use_id": "toolu_bdrk_01GFmmfeeHqa1GNPBoBeYwc1",
            "type": "tool_result", "content": "Command running in background with ID: b8tdef4f8. Output is being written to: /tmp/c/tasks/b8tdef4f8.output.", "is_error": false}],},
            "toolUseResult": {"stdout": "", "stderr": "", "interrupted": false, "isImage": false, "noOutputExpected": false, "backgroundTaskId": "b8tdef4f8"}});
        let notice = "<task-notification>\n<task-id>b8tdef4f8</task-id>\n<tool-use-id>toolu_bdrk_01GFmmfeeHqa1GNPBoBeYwc1</tool-use-id>\n<output-file>/tmp/c/tasks/b8tdef4f8.output</output-file>\n<status>failed</status>\n<summary>Background command \"Check command with exit code 7\" failed with exit code 7</summary>\n</task-notification>";
        let lines = [
            call,
            result,
            queued("enqueue", "2026-11-07T21:58:34.395Z", notice),
            attached("2026-11-07T21:58:34.395Z", notice),
            stop_result("bzofd9u1i", "2026-11-07T21:58:44.295Z"),
        ];
        let path = rig.transcript(&lines);
        assert!(rig.tasks().is_empty());
        // its id is not found, and no output file is opened for it
        let output = PathBuf::from(rig.home.canonical()).join("tmp/claude-1/x/y/tasks/b8tdef4f8.output");
        fs::create_dir_all(output.parent().expect("a folder")).expect("folder");
        fs::write(&output, "checking\n").expect("output");
        let read = rig.watcher.read_task_at(SESSION, "/work/app", "b8tdef4f8", crate::code::RunState::Running, None, None);
        assert!(matches!(read, Err(SessionError::NotFound)), "{read:?}");
        let _ = path;
    }
}
