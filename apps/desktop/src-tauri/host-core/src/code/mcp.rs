//! The old helper's side of the socket, played in the proofs: the small MCP server that a run an earlier host started was given, which
//! this host's gate still answers for as long as such a run goes (nothing starts one any more, rule 43). It is the small MCP server of the host's own that the program was given (`--mcp-config`): two tools, over the program's standard input and output,
//! one line of JSON-RPC at each turn. `approve` is what the program asks permission of (`--permission-prompt-tool mcp__sylo__approve`), and the
//! model is never given it. `sylo` is the main loop's own tool, which the model calls with one command line. The server has no decision of its
//! own: every call goes to a `Decider`, and whatever goes wrong (a call that isn't well formed, an input that closes, a decider that fails) is a
//! refusal. Nothing here ever allows, and a `sylo` call never runs anything here: it is only brought to your Sylo, which decides.

use std::io::{self, BufRead, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;

use serde_json::{Map, Value, json};

pub use super::helper::{Call, Decider, Said, Verdict};

/// The server's name in the program's MCP configuration, which makes the tool's full name `mcp__sylo__approve`.
pub const SERVER: &str = "sylo";
/// The tool's name on the server.
pub const APPROVE: &str = "approve";
/// The main loop's own tool, as the model calls it (`mcp__sylo__sylo`). Its name, description and parameters are `SYLO_TOOL`'s in `packages/cli`,
/// and the fixture `docs/specs/commands/sylo-tool.json` holds them for both sides to be tested against.
pub const SYLO: &str = "sylo";
/// What `mcp__sylo__sylo` is called in the program's `--allowedTools`: your Sylo is that call's gate, so the program's own prompt for it would ask
/// the person twice.
pub const SYLO_FULL: &str = "mcp__sylo__sylo";
pub use super::permission::MAX_COMMAND;
const SYLO_DESCRIPTION: &str = "Run one sylo command line, such as sylo help. Quote values that hold spaces.";
/// What the model reads when a `sylo` call has no `command`, or when the tool can't be served here.
pub const BAD_COMMAND: &str = "The sylo tool takes one argument, command: the command line as a string.";
/// The guide, given to the program as the server's `instructions` so it reaches every run and every session: the same text as the skill the
/// setup writes (rule 110), so a program that has only one of them knows the same.
pub use super::setup::GUIDE;
/// The protocol versions this server speaks, newest last; a client that names another is answered with the newest.
const VERSIONS: [&str; 4] = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
/// The longest line read from the program: a tool's whole input is on it.
const MAX_LINE: u64 = 8 * 1024 * 1024;
/// Words for a call that can't be understood; the program sees them.
pub const MALFORMED: &str = "The request could not be read, so it was not allowed.";

/// Serves the program until its input closes.
pub fn serve<R: Read, W: Write + Send>(reader: R, writer: W, decider: &Arc<dyn Decider>) -> io::Result<()> {
    let writer = Mutex::new(writer);
    let calls: Mutex<Vec<(Value, Arc<AtomicBool>)>> = Mutex::default();
    let mut lines = io::BufReader::new(reader);
    thread::scope(|scope| {
        let result = (|| -> io::Result<()> {
            loop {
                let mut line = Vec::new();
                let read = lines.by_ref().take(MAX_LINE + 1).read_until(b'\n', &mut line)?;
                if read == 0 || line.len() as u64 > MAX_LINE {
                    return Ok(());
                }
                let Ok(Value::Object(message)) = serde_json::from_slice::<Value>(&line) else {
                    // A line that can't be read whole (a lone surrogate escape in a string, say) still has an id and a method: a call is
                    // refused under its id, so the program is never left waiting for an answer that will not come.
                    #[derive(serde::Deserialize)]
                    struct Named {
                        name: Option<String>,
                    }
                    #[derive(serde::Deserialize)]
                    struct Envelope {
                        id: Option<Value>,
                        method: Option<String>,
                        params: Option<Named>,
                    }
                    if let Ok(Envelope { id: Some(id), method: Some(method), params }) = serde_json::from_slice::<Envelope>(&line)
                        && method == "tools/call"
                    {
                        if params.and_then(|params| params.name).as_deref() == Some(SYLO) {
                            reply(&writer, &id, said(&Said::refused(BAD_COMMAND)))?;
                        } else {
                            let decision = json!({"behavior": "deny", "message": MALFORMED});
                            reply(&writer, &id, json!({"content": [{"type": "text", "text": decision.to_string()}]}))?;
                        }
                    }
                    continue;
                };
                let id = message.get("id").cloned();
                let method = message.get("method").and_then(Value::as_str).unwrap_or_default().to_owned();
                let params = message.get("params").cloned().unwrap_or(Value::Null);
                match (method.as_str(), id) {
                    ("notifications/cancelled", None) => {
                        // The program withdrew a call: the one that has the id it names stops waiting.
                        if let Some(target) = params.get("requestId") {
                            for (_, flag) in calls.lock().unwrap_or_else(PoisonError::into_inner).iter().filter(|(id, _)| id == target) {
                                flag.store(true, Ordering::SeqCst);
                            }
                        }
                    }
                    (_, None) => {}
                    ("initialize", Some(id)) => {
                        let asked = params.get("protocolVersion").and_then(Value::as_str).unwrap_or_default();
                        let version = VERSIONS.iter().find(|known| **known == asked).unwrap_or(&VERSIONS[VERSIONS.len() - 2]);
                        reply(
                            &writer,
                            &id,
                            json!({
                                "protocolVersion": version,
                                "capabilities": {"tools": {}},
                                "serverInfo": {"name": SERVER, "version": "1"},
                                "instructions": GUIDE
                            }),
                        )?;
                    }
                    ("ping", Some(id)) => reply(&writer, &id, json!({}))?,
                    ("tools/list", Some(id)) => {
                        reply(&writer, &id, json!({ "tools": [approve_tool(), sylo_tool()] }))?;
                    }
                    ("tools/call", Some(id)) => {
                        let cancelled = Arc::new(AtomicBool::new(false));
                        calls.lock().unwrap_or_else(PoisonError::into_inner).push((id.clone(), Arc::clone(&cancelled)));
                        let (writer, calls) = (&writer, &calls);
                        scope.spawn(move || {
                            if params.get("name").and_then(Value::as_str) == Some(SYLO) {
                                let heard = match command_of(&params) {
                                    Some(command) => decider.command(&command, &cancelled),
                                    None => Said::refused(BAD_COMMAND),
                                };
                                calls.lock().unwrap_or_else(PoisonError::into_inner).retain(|(called, _)| *called != id);
                                let _ = reply(writer, &id, said(&heard));
                                return;
                            }
                            let call = call_of(&params);
                            let verdict = match &call {
                                Some(call) => decider.decide(call, &cancelled),
                                None => Verdict::Deny(MALFORMED.to_owned()),
                            };
                            let decision = match (verdict, call) {
                                (Verdict::Allow, Some(call)) => json!({"behavior": "allow", "updatedInput": call.input}),
                                (Verdict::Deny(why), _) => json!({"behavior": "deny", "message": why}),
                                (Verdict::Allow, None) => json!({"behavior": "deny", "message": MALFORMED}),
                            };
                            calls.lock().unwrap_or_else(PoisonError::into_inner).retain(|(called, _)| *called != id);
                            let _ = reply(writer, &id, json!({"content": [{"type": "text", "text": decision.to_string()}]}));
                        });
                    }
                    (_, Some(id)) => fail(&writer, &id, -32601, "method not found")?,
                }
            }
        })();
        // The program's input closed or failed: nothing is waiting for an answer any more, so every call still open stops waiting.
        for (_, flag) in calls.lock().unwrap_or_else(PoisonError::into_inner).iter() {
            flag.store(true, Ordering::SeqCst);
        }
        result
    })
}

fn approve_tool() -> Value {
    json!({
        "name": APPROVE,
        "description": "Asks the person, on their own device, whether the program may use a tool.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tool_name": {"type": "string", "description": "The tool the program wants to use."},
                "input": {"type": "object", "description": "What it wants to use it on."},
                "tool_use_id": {"type": "string"}
            },
            "required": ["tool_name", "input"]
        }
    })
}

fn sylo_tool() -> Value {
    json!({
        "name": SYLO,
        "description": SYLO_DESCRIPTION,
        "inputSchema": {
            "type": "object",
            "properties": {"command": {"type": "string"}},
            "required": ["command"],
            "additionalProperties": false
        }
    })
}

// The command line a `sylo` call carries, or `None` when it has none or it isn't text.
fn command_of(params: &Value) -> Option<String> {
    params.get("arguments")?.as_object()?.get("command")?.as_str().map(str::to_owned)
}

// A `sylo` call's answer as the program reads a tool's: the words, and `isError` when the call did not run.
fn said(heard: &Said) -> Value {
    json!({"content": [{"type": "text", "text": heard.text}], "isError": heard.error})
}

// The call a `tools/call` carries, or `None` when it isn't the one tool or lacks a name or an input.
fn call_of(params: &Value) -> Option<Call> {
    if params.get("name")?.as_str()? != APPROVE {
        return None;
    }
    let arguments = params.get("arguments")?.as_object()?;
    let tool = arguments.get("tool_name")?.as_str()?.to_owned();
    let input = arguments.get("input")?.clone();
    if tool.is_empty() || !input.is_object() {
        return None;
    }
    Some(Call { tool, input, tool_use_id: arguments.get("tool_use_id").and_then(Value::as_str).map(str::to_owned) })
}

fn send<W: Write>(writer: &Mutex<W>, message: &Map<String, Value>) -> io::Result<()> {
    let mut line = Value::Object(message.clone()).to_string();
    line.push('\n');
    let mut writer = writer.lock().unwrap_or_else(PoisonError::into_inner);
    writer.write_all(line.as_bytes())?;
    writer.flush()
}

fn reply<W: Write>(writer: &Mutex<W>, id: &Value, result: Value) -> io::Result<()> {
    let mut message = Map::new();
    message.insert("jsonrpc".into(), json!("2.0"));
    message.insert("id".into(), id.clone());
    message.insert("result".into(), result);
    send(writer, &message)
}

fn fail<W: Write>(writer: &Mutex<W>, id: &Value, code: i64, words: &str) -> io::Result<()> {
    let mut message = Map::new();
    message.insert("jsonrpc".into(), json!("2.0"));
    message.insert("id".into(), id.clone());
    message.insert("error".into(), json!({"code": code, "message": words}));
    send(writer, &message)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Never;
    impl Decider for Never {
        fn decide(&self, _: &Call, _: &AtomicBool) -> Verdict {
            panic!("a call that could not be read must not reach the decider");
        }
    }

    #[test]
    fn a_call_that_cannot_be_read_is_refused_under_its_id() {
        // The input holds a lone surrogate escape, which JSON.stringify can emit and serde_json refuses.
        let input = b"{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"tools/call\",\"params\":{\"name\":\"approve\",\"arguments\":{\"tool_name\":\"Bash\",\"input\":{\"command\":\"\\ud800\"}}}}\n";
        let mut out = Vec::new();
        let decider: Arc<dyn Decider> = Arc::new(Never);
        serve(&input[..], &mut out, &decider).expect("served");
        let line: Value = serde_json::from_slice(out.split(|b| *b == b'\n').next().expect("a reply")).expect("json");
        assert_eq!(line["id"], 7);
        let decision: Value = serde_json::from_str(line["result"]["content"][0]["text"].as_str().expect("text")).expect("json");
        assert_eq!(decision, json!({"behavior": "deny", "message": MALFORMED}));
    }
}
