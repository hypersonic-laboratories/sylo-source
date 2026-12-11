//! Moving a running session to this host (`code_session_release`, then `code_session_resume` with `takeover`; device-host change `host-session-move`).
//!
//! A program that is ended takes its background work with it: its sub-agents, background shells and Monitors. So before a host ends a session's program for a move the
//! person chose, it writes a **manifest** of what was still going, read from the session's own transcript, and the host that resumes the session opens it with a
//! prompt that carries the manifest, so the new program restarts every unfinished task. This module is pure: it reads transcript lines and builds words, and it
//! writes one small file. It never signals a process.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

/// The longest a manifest is kept before a resume may use it: a move that was never finished is not carried out later.
pub const KEEP_MS: u64 = 2 * 60 * 60 * 1000;
/// The most items a manifest names, and the most characters of one item's brief or command.
const MAX_ITEMS: usize = 40;
const MAX_TEXT: usize = 4_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Agent,
    Shell,
    Monitor,
}

impl Kind {
    pub const fn word(self) -> &'static str {
        match self {
            Self::Agent => "agent",
            Self::Shell => "shell",
            Self::Monitor => "monitor",
        }
    }

    fn of(word: &str) -> Option<Self> {
        match word {
            "agent" => Some(Self::Agent),
            "shell" => Some(Self::Shell),
            "monitor" => Some(Self::Monitor),
            _ => None,
        }
    }
}

/// One task that was launched and had not finished.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Item {
    pub kind: Kind,
    /// A sub-agent's name or description, or a shell's description.
    pub name: String,
    /// A sub-agent's type.
    pub agent_type: String,
    /// A sub-agent's brief, or the command of a shell or a Monitor.
    pub text: String,
}

struct Launch {
    tool: String,
    kind: Kind,
    name: String,
    agent_type: String,
    text: String,
    task: Option<String>,
    ended: bool,
}

fn cut(text: &str) -> String {
    text.chars().take(MAX_TEXT).collect()
}

fn is_true(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::Bool(true))) || value.and_then(Value::as_str) == Some("true")
}

/// The tasks a transcript's lines say were launched and not ended, oldest first: a sub-agent started in the background, a shell started with `run_in_background`, and a
/// Monitor. A task is ended by the program's own notice of it (`<task-notification>` with its id); a line the person typed that looks like a notice ends nothing.
pub fn open_items<'a>(lines: impl IntoIterator<Item = &'a Value>) -> Vec<Item> {
    let mut launches: Vec<(String, Launch)> = Vec::new();
    for line in lines {
        if line.get("isSidechain") == Some(&Value::Bool(true)) {
            continue;
        }
        let message = line.get("message");
        match line.get("type").and_then(Value::as_str) {
            Some("assistant") => {
                for block in message.and_then(|m| m.get("content")).and_then(Value::as_array).into_iter().flatten() {
                    if block.get("type").and_then(Value::as_str) != Some("tool_use") {
                        continue;
                    }
                    let (Some(id), Some(tool)) = (block.get("id").and_then(Value::as_str), block.get("name").and_then(Value::as_str)) else { continue };
                    let input = block.get("input");
                    let field = |name: &str| input.and_then(|i| i.get(name)).and_then(Value::as_str).unwrap_or_default();
                    let background = is_true(input.and_then(|i| i.get("run_in_background")));
                    let launch = match tool {
                        "Agent" | "Task" if background => Launch {
                            tool: tool.to_owned(),
                            kind: Kind::Agent,
                            name: if field("name").is_empty() { field("description") } else { field("name") }.to_owned(),
                            agent_type: field("subagent_type").to_owned(),
                            text: cut(field("prompt")),
                            task: None,
                            ended: false,
                        },
                        "Bash" if background => Launch {
                            tool: tool.to_owned(),
                            kind: Kind::Shell,
                            name: field("description").to_owned(),
                            agent_type: String::new(),
                            text: cut(field("command")),
                            task: None,
                            ended: false,
                        },
                        "Monitor" => Launch {
                            tool: tool.to_owned(),
                            kind: Kind::Monitor,
                            name: field("description").to_owned(),
                            agent_type: String::new(),
                            text: cut(field("command")),
                            task: None,
                            ended: false,
                        },
                        _ => continue,
                    };
                    launches.push((id.to_owned(), launch));
                }
            }
            Some("user") => {
                let notice = line.get("origin").and_then(|o| o.get("kind")).and_then(Value::as_str) == Some("task-notification");
                if notice {
                    let body = message.and_then(|m| m.get("content")).and_then(Value::as_str).unwrap_or_default();
                    if let Some(task) = between(body, "<task-id>", "</task-id>") {
                        for (_, launch) in launches.iter_mut().filter(|(_, l)| l.task.as_deref() == Some(task)) {
                            launch.ended = true;
                        }
                    }
                    continue;
                }
                // The result of a launch names the task it made.
                let made = line.get("toolUseResult");
                let task =
                    ["backgroundTaskId", "agentId", "taskId", "monitorId"].iter().find_map(|name| made.and_then(|m| m.get(*name)).and_then(Value::as_str));
                let Some(task) = task else { continue };
                for block in message.and_then(|m| m.get("content")).and_then(Value::as_array).into_iter().flatten() {
                    if let Some(call) = block.get("tool_use_id").and_then(Value::as_str)
                        && let Some((_, launch)) = launches.iter_mut().find(|(id, _)| id == call)
                    {
                        launch.task = Some(task.to_owned());
                    }
                }
            }
            _ => {}
        }
    }
    launches
        .into_iter()
        .map(|(_, launch)| launch)
        // A launch that never answered with a task id did not start one the program can end: it is not carried over.
        .filter(|launch| !launch.ended && launch.task.is_some() && !launch.tool.is_empty())
        .take(MAX_ITEMS)
        .map(|launch| Item { kind: launch.kind, name: launch.name, agent_type: launch.agent_type, text: launch.text })
        .collect()
}

fn between<'a>(text: &'a str, open: &str, close: &str) -> Option<&'a str> {
    let from = text.find(open)? + open.len();
    let to = text[from..].find(close)? + from;
    Some(text[from..to].trim())
}

/// A manifest as the file keeps it.
pub fn manifest(session: &str, at_ms: u64, items: &[Item]) -> Value {
    json!({
        "v": 1,
        "session": session,
        "at": at_ms,
        "items": items.iter().map(|item| json!({"kind": item.kind.word(), "name": item.name, "type": item.agent_type, "text": item.text})).collect::<Vec<_>>(),
    })
}

fn file_of(dir: &Path, session: &str) -> PathBuf {
    dir.join(format!("{session}.json"))
}

/// Writes the manifest of `session` into `dir`, whole or not at all, readable by the person alone. A move ends the program only after this has returned `Ok`.
pub fn write(dir: &Path, session: &str, at_ms: u64, items: &[Item]) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let body = manifest(session, at_ms, items).to_string();
    let temp = dir.join(format!("{session}.json.tmp"));
    {
        #[cfg(unix)]
        let mut file = {
            use std::os::unix::fs::OpenOptionsExt;
            fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&temp)?
        };
        #[cfg(not(unix))]
        let mut file = fs::File::create(&temp)?;
        file.write_all(body.as_bytes())?;
        file.sync_all()?;
    }
    fs::rename(&temp, file_of(dir, session))
}

/// A manifest a release wrote for `session`: its time and its items. None when there is none, it is older than [`KEEP_MS`], or it is not the manifest of that session.
pub fn read(dir: &Path, session: &str, now_ms: u64) -> Option<(u64, Vec<Item>)> {
    let value: Value = serde_json::from_slice(&fs::read(file_of(dir, session)).ok()?).ok()?;
    if value.get("v")?.as_u64()? != 1 || value.get("session")?.as_str()? != session {
        return None;
    }
    let at = value.get("at")?.as_u64()?;
    if now_ms.saturating_sub(at) > KEEP_MS {
        return None;
    }
    let text = |item: &Value, name: &str| item.get(name).and_then(Value::as_str).unwrap_or_default().to_owned();
    let items = value
        .get("items")?
        .as_array()?
        .iter()
        .filter_map(|item| {
            Some(Item { kind: Kind::of(item.get("kind")?.as_str()?)?, name: text(item, "name"), agent_type: text(item, "type"), text: text(item, "text") })
        })
        .collect();
    Some((at, items))
}

/// Forgets the manifest once the resumed program has it.
pub fn forget(dir: &Path, session: &str) {
    let _ = fs::remove_file(file_of(dir, session));
}

/// The first input of the resumed program: where it came from and what the move stopped, then what to do about it. `from` is the program it was moved from and `when` the
/// time the person's device reads it in.
pub fn prompt(from: &str, when: &str, items: &[Item]) -> String {
    let mut out = format!("You were moved from {from} at {when}.");
    if items.is_empty() {
        out.push_str(" Nothing was running; continue where you left off. Do not redo work whose result is already in this transcript.");
        return out;
    }
    out.push_str(" These were running and were stopped by the move:\n");
    for (number, item) in items.iter().enumerate() {
        out.push_str(&format!("{}. {}", number + 1, item.kind.word()));
        if !item.name.is_empty() {
            out.push_str(&format!(" \"{}\"", item.name));
        }
        if !item.agent_type.is_empty() {
            out.push_str(&format!(" (type {})", item.agent_type));
        }
        out.push_str(&format!(": {}\n", item.text));
    }
    out.push_str(
        "Restart each exactly as it was (same brief, same command), re-arm the waits, then continue where you left off. Do not redo work whose result is already in this transcript.",
    );
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines() -> Vec<Value> {
        let launched = |tool_id: &str, task: &str| json!({"type": "user", "toolUseResult": {"backgroundTaskId": task}, "message": {"content": [{"type": "tool_result", "tool_use_id": tool_id, "content": "ok"}]}});
        let notice = |task: &str| json!({"type": "user", "origin": {"kind": "task-notification"}, "message": {"content": format!("<task-notification><task-id>{task}</task-id><status>completed</status></task-notification>")}});
        vec![
            json!({"type": "assistant", "message": {"content": [
                {"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "sleep 120", "description": "wait", "run_in_background": true}},
                {"type": "tool_use", "id": "t2", "name": "Bash", "input": {"command": "pnpm test", "run_in_background": true}},
                {"type": "tool_use", "id": "t3", "name": "Agent", "input": {"name": "Audit", "subagent_type": "reviewer", "prompt": "Audit the spec", "run_in_background": true}},
                {"type": "tool_use", "id": "t4", "name": "Monitor", "input": {"command": "tail -f log", "description": "log"}},
                {"type": "tool_use", "id": "t5", "name": "Bash", "input": {"command": "ls"}}
            ]}}),
            launched("t1", "b1"),
            launched("t2", "b2"),
            launched("t3", "a3"),
            launched("t4", "m4"),
            notice("b2"),
            // the person typing what a notice looks like ends nothing
            json!({"type": "user", "message": {"content": "<task-notification><task-id>b1</task-id></task-notification>"}}),
        ]
    }

    #[test]
    fn every_unfinished_task_is_named_and_a_finished_or_foreground_one_is_not() {
        let lines = lines();
        let items = open_items(&lines);
        let seen: Vec<_> = items.iter().map(|i| (i.kind.word(), i.text.as_str())).collect();
        assert_eq!(seen, [("shell", "sleep 120"), ("agent", "Audit the spec"), ("monitor", "tail -f log")]);
        assert_eq!(items[1].agent_type, "reviewer");
    }

    #[test]
    fn the_prompt_carries_each_item_and_a_manifest_survives_a_write_and_a_read() {
        let lines = lines();
        let items = open_items(&lines);
        let said = prompt("Remote", "10:00", &items);
        for item in &items {
            assert!(said.contains(&item.text), "{said}");
        }
        assert!(said.contains("Restart each exactly as it was"));
        let dir = std::env::temp_dir().join(format!("takeover-{}", std::process::id()));
        let session = "11111111-1111-4111-8111-111111111111";
        write(&dir, session, 1_000, &items).expect("written");
        assert_eq!(read(&dir, session, 2_000).map(|(_, items)| items), Some(items.clone()));
        assert_eq!(read(&dir, session, 1_000 + KEEP_MS + 1), None, "a stale manifest is not used");
        assert_eq!(read(&dir, "22222222-2222-4222-8222-222222222222", 2_000), None);
        forget(&dir, session);
        assert_eq!(read(&dir, session, 2_000), None);
        let _ = fs::remove_dir_all(&dir);
    }
}
