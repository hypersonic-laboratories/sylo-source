//! A Codex rollout record to blocks (RS dropped Codex; the kinds are the same as Claude's). A rollout line is
//! `{"timestamp", "type": "response_item", "payload": {...}}`; of the payloads, messages, reasoning, function calls and their outputs are rows, and
//! everything else (turn context, token counts, events) is not. Ids are `<timestamp>#<call id or line>#<index>`, stable across reads.

use serde_json::{Map, Value, json};

use super::blocks::{Block, Kind, Tool, ToolResult};
use super::claude::order_key;

fn str_of<'a>(value: &'a Value, name: &str) -> &'a str {
    value.get(name).and_then(Value::as_str).unwrap_or_default()
}

pub fn blocks_from_record(line: &[u8], agent: Option<&str>) -> Vec<Block> {
    let Ok(Value::Object(record)) = serde_json::from_slice::<Value>(line) else { return Vec::new() };
    blocks_from_object(&record, agent)
}

fn blocks_from_object(record: &Map<String, Value>, agent: Option<&str>) -> Vec<Block> {
    let ts = record.get("timestamp").and_then(Value::as_str).unwrap_or_default();
    if record.get("type").and_then(Value::as_str) != Some("response_item") {
        return Vec::new();
    }
    let Some(payload) = record.get("payload") else { return Vec::new() };
    let make = |unique: &str, index: usize, role: &str, kind: Kind| {
        let mut block = Block::new(format!("{}#{index}", order_key(ts, unique, 0)), order_key(ts, unique, index), ts, role, kind);
        block.agent_id = agent.map(str::to_owned);
        block
    };
    match str_of(payload, "type") {
        "message" => {
            let role = match str_of(payload, "role") {
                "assistant" => "assistant",
                "user" => "user",
                _ => return Vec::new(),
            };
            let text: Vec<&str> = payload
                .get("content")
                .and_then(Value::as_array)
                .map(|parts| parts.iter().filter(|p| matches!(str_of(p, "type"), "input_text" | "output_text")).map(|p| str_of(p, "text")).collect())
                .unwrap_or_default();
            let text = text.join("\n");
            // The program's own context turns (environment, instructions) are plumbing in the user's seat.
            let plumbing = role == "user" && text.trim_start().starts_with('<');
            if text.trim().is_empty() {
                return Vec::new();
            }
            let mut block = make(&format!("m{}", text.len()), 0, role, if plumbing { Kind::Envelope } else { Kind::Text });
            block.text = if plumbing { String::new() } else { text };
            vec![block]
        }
        "reasoning" => {
            let text: Vec<&str> = payload.get("summary").and_then(Value::as_array).map(|s| s.iter().map(|p| str_of(p, "text")).collect()).unwrap_or_default();
            let text = text.join("\n");
            if text.trim().is_empty() {
                return Vec::new();
            }
            let mut block = make(&format!("r{}", text.len()), 0, "assistant", Kind::Thinking);
            block.text = text;
            vec![block]
        }
        "function_call" | "local_shell_call" | "custom_tool_call" => {
            let id = match str_of(payload, "call_id") {
                "" => str_of(payload, "id"),
                id => id,
            };
            let mut block = make(id, 0, "assistant", Kind::ToolUse);
            let input = payload
                .get("arguments")
                .and_then(Value::as_str)
                .and_then(|a| serde_json::from_str(a).ok())
                .or_else(|| payload.get("action").cloned())
                .unwrap_or_else(|| json!({}));
            let name = match str_of(payload, "name") {
                "" => "shell",
                name => name,
            };
            block.tool = Some(Tool { name: name.to_owned(), id: id.to_owned(), input });
            vec![block]
        }
        "function_call_output" | "custom_tool_call_output" => {
            let id = str_of(payload, "call_id");
            let output = payload.get("output");
            let summary = match output {
                Some(Value::String(text)) => text.clone(),
                Some(other) => other.get("content").and_then(Value::as_str).map_or_else(|| other.to_string(), str::to_owned),
                None => String::new(),
            };
            let mut block = make(id, 1, "user", Kind::ToolResult);
            block.result = Some(ToolResult { tool_use_id: id.to_owned(), summary, ..ToolResult::default() });
            vec![block]
        }
        _ => Vec::new(),
    }
}

/// The blocks of one rollout line.
pub fn blocks_from_object_pub(record: &Map<String, Value>, agent: Option<&str>) -> Vec<Block> {
    blocks_from_object(record, agent)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_calls_and_outputs_are_rows_and_events_are_not() {
        let user = br#"{"timestamp":"2026-01-01T00:00:00.000Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"fix it"}]}}"#;
        let call = br#"{"timestamp":"2026-01-01T00:00:01.000Z","type":"response_item","payload":{"type":"function_call","name":"shell","arguments":"{\"command\":[\"ls\"]}","call_id":"c1"}}"#;
        let out = br#"{"timestamp":"2026-01-01T00:00:02.000Z","type":"response_item","payload":{"type":"function_call_output","call_id":"c1","output":"a b"}}"#;
        let event = br#"{"timestamp":"2026-01-01T00:00:02.000Z","type":"event_msg","payload":{"type":"token_count"}}"#;
        assert_eq!(blocks_from_record(user, None)[0].text, "fix it");
        assert_eq!(blocks_from_record(call, None)[0].tool.as_ref().unwrap().input["command"][0], "ls");
        assert_eq!(blocks_from_record(out, None)[0].result.as_ref().unwrap().summary, "a b");
        assert!(blocks_from_record(event, None).is_empty());
        let a = blocks_from_record(user, None)[0].id.clone();
        assert_eq!(a, blocks_from_record(user, None)[0].id, "ids are stable");
    }
}
