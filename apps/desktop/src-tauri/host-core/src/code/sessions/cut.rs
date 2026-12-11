//! Where a copy of a running session is cut (rule 109): at the last reply the program finished, so the copy does not carry a reply that is still being written or a
//! tool that has not answered. The point is read from the session's own transcript and is the `uuid` of one of its main-chain entries, never a value from a call.

use std::collections::HashSet;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};

use serde::Deserialize;

/// The longest line read; a transcript with a longer one is not cut (the copy is made whole, as before).
const MAX_LINE: usize = 16 * 1024 * 1024;
/// The end of a transcript the cut point is looked for in. The last finished reply of a running session is near the end, and a session of hundreds of megabytes (the
/// program writes every turn into one file) took seconds to read whole on every copy of it; one with no finished reply in this much is copied whole, as before.
const WINDOW: u64 = 16 * 1024 * 1024;

#[derive(Deserialize)]
struct Entry {
    #[serde(rename = "type")]
    kind: Option<String>,
    uuid: Option<String>,
    #[serde(rename = "isSidechain")]
    side: Option<bool>,
    message: Option<Message>,
}

#[derive(Deserialize)]
struct Message {
    stop_reason: Option<String>,
    content: Option<Content>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Content {
    Text(#[allow(dead_code)] String),
    Blocks(Vec<Block>),
}

#[derive(Deserialize)]
struct Block {
    #[serde(rename = "type")]
    kind: Option<String>,
    id: Option<String>,
    tool_use_id: Option<String>,
}

/// Whether `uuid` is the shape the program writes (lower-case hex and dashes, 36 characters): nothing else is ever put on a command line.
pub fn is_uuid(uuid: &str) -> bool {
    uuid.len() == 36
        && uuid
            .bytes()
            .enumerate()
            .all(|(at, byte)| if matches!(at, 8 | 13 | 18 | 23) { byte == b'-' } else { byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase() })
}

/// `last_finished_reply` of the end of a transcript file: the last `WINDOW` bytes of it, from the first whole line.
pub(super) fn last_finished_reply_of(file: &File) -> Option<String> {
    let length = file.metadata().ok()?.len();
    let mut reader = file;
    if length <= WINDOW {
        return last_finished_reply(reader);
    }
    reader.seek(SeekFrom::Start(length - WINDOW)).ok()?;
    let mut lines = BufReader::new(reader.take(WINDOW));
    // The window starts inside a line: that part is not a whole entry.
    lines.read_until(b'\n', &mut Vec::new()).ok()?;
    last_finished_reply(lines)
}

/// The `uuid` of the last main-chain reply of the transcript that ended its turn (`end_turn`) with every tool it called answered, when entries come after it
/// (a reply being written, a tool being run, words not yet answered). `None` when that reply is the last entry, when there is none, and when the transcript cannot be
/// read whole: the copy is then made as it always was.
pub(super) fn last_finished_reply(reader: impl Read) -> Option<String> {
    let mut lines = BufReader::new(reader);
    let mut open: HashSet<String> = HashSet::new();
    let mut finished: Option<String> = None;
    let mut last: Option<String> = None;
    let mut line = Vec::new();
    loop {
        line.clear();
        let read = lines.by_ref().take(MAX_LINE as u64 + 1).read_until(b'\n', &mut line).ok()?;
        if read == 0 {
            break;
        }
        if line.len() > MAX_LINE {
            return None;
        }
        let Ok(entry) = serde_json::from_slice::<Entry>(&line) else { continue };
        let (Some(kind), Some(uuid)) = (entry.kind.as_deref(), entry.uuid) else { continue };
        if entry.side == Some(true) || !(kind == "assistant" || kind == "user") || !is_uuid(&uuid) {
            continue;
        }
        let blocks = match entry.message.as_ref().and_then(|message| message.content.as_ref()) {
            Some(Content::Blocks(blocks)) => blocks.as_slice(),
            _ => &[],
        };
        if kind == "assistant" {
            open.extend(blocks.iter().filter(|block| block.kind.as_deref() == Some("tool_use")).filter_map(|block| block.id.clone()));
            if entry.message.as_ref().and_then(|message| message.stop_reason.as_deref()) == Some("end_turn") && open.is_empty() {
                finished = Some(uuid.clone());
            }
        } else {
            for block in blocks.iter().filter(|block| block.kind.as_deref() == Some("tool_result")) {
                if let Some(id) = &block.tool_use_id {
                    open.remove(id);
                }
            }
        }
        last = Some(uuid);
    }
    finished.filter(|finished| Some(finished) != last.as_ref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn id(number: u32) -> String {
        format!("00000000-0000-4000-8000-{number:012x}")
    }

    fn assistant(number: u32, stop: Option<&str>, blocks: Value) -> Value {
        json!({"type": "assistant", "uuid": id(number), "isSidechain": false, "message": {"role": "assistant", "stop_reason": stop, "content": blocks}})
    }

    fn user(number: u32, content: Value) -> Value {
        json!({"type": "user", "uuid": id(number), "isSidechain": false, "message": {"role": "user", "content": content}})
    }

    fn cut(lines: &[Value]) -> Option<String> {
        let text: String = lines.iter().map(|line| format!("{line}\n")).collect();
        last_finished_reply(text.as_bytes())
    }

    fn said(number: u32) -> Value {
        assistant(number, Some("end_turn"), json!([{"type": "text", "text": "done"}]))
    }

    fn asked(number: u32) -> Value {
        user(number, json!("go"))
    }

    #[test]
    fn an_idle_session_is_not_cut_and_a_reply_still_being_written_is_cut_before_it() {
        assert_eq!(cut(&[asked(1), said(2)]), None, "the last finished reply is the last entry: the whole session is the copy");
        assert_eq!(cut(&[asked(1), said(2), asked(3)]), Some(id(2)), "words not answered yet");
        let writing = assistant(4, None, json!([{"type": "text", "text": "partial"}]));
        assert_eq!(cut(&[asked(1), said(2), asked(3), writing]), Some(id(2)), "a reply with no stop yet");
        assert_eq!(cut(&[asked(1), writing_only()]), None, "nothing finished at all");
    }

    fn writing_only() -> Value {
        assistant(2, None, json!([{"type": "text", "text": "partial"}]))
    }

    #[test]
    fn a_reply_after_a_tool_that_has_not_answered_is_not_a_cut_point() {
        let call = assistant(4, Some("tool_use"), json!([{"type": "tool_use", "id": "toolu_1", "name": "Bash", "input": {}}]));
        let result = user(5, json!([{"type": "tool_result", "tool_use_id": "toolu_1", "content": "ok"}]));
        // mid-tool: the call has no result yet
        assert_eq!(cut(&[asked(1), said(2), asked(3), call.clone()]), Some(id(2)));
        // the result is in, the reply that follows it is not written yet
        assert_eq!(cut(&[asked(1), said(2), asked(3), call.clone(), result.clone()]), Some(id(2)));
        // the whole turn is done: that is the last entry
        assert_eq!(cut(&[asked(1), said(2), asked(3), call.clone(), result.clone(), said(6)]), None);
        // a reply that ends its turn while a tool it called has no answer is not finished
        assert_eq!(cut(&[asked(1), said(2), asked(3), call, said(6)]), Some(id(2)));
    }

    #[test]
    fn the_work_of_a_sub_agent_and_entries_that_are_no_messages_are_not_the_chain() {
        let side = json!({"type": "assistant", "uuid": id(9), "isSidechain": true, "message": {"stop_reason": "end_turn", "content": []}});
        let note = json!({"type": "system", "uuid": id(10), "message": {"stop_reason": "end_turn"}});
        let snapshot = json!({"type": "file-history-snapshot", "messageId": id(11)});
        assert_eq!(cut(&[asked(1), said(2), side.clone(), note.clone(), snapshot.clone()]), None, "noise after the last reply is not an entry of the chain");
        assert_eq!(cut(&[asked(1), said(2), asked(3), side, note, snapshot]), Some(id(2)));
        assert_eq!(cut(&[asked(1), said(2), json!("not json at all"), json!({"type": "assistant"})]), None);
    }

    #[test]
    fn only_a_uuid_the_transcript_holds_in_the_program_s_own_shape_is_ever_a_cut_point() {
        let mut odd = said(2);
        odd["uuid"] = json!("--resume");
        assert_eq!(cut(&[asked(1), odd, asked(3)]), None);
        let mut upper = said(2);
        upper["uuid"] = json!(id(0xabc).to_uppercase());
        assert_eq!(cut(&[asked(1), upper, asked(3)]), None);
        assert!(is_uuid(&id(7)) && !is_uuid("x") && !is_uuid(&format!("{}\n", id(7))));
    }

    #[test]
    fn a_long_transcript_is_cut_from_its_end_alone_and_as_the_whole_would_be() {
        use std::io::Write;
        let dir = crate::testing::TempDir::new("cut-window");
        let path = dir.path().join("long.jsonl");
        let mut file = File::create(&path).expect("file");
        // a long run of finished replies, so the window starts well inside it, then words not answered yet
        let filler = said(7).to_string();
        let mut written = 0_u64;
        writeln!(file, "{}", asked(1)).expect("line");
        while written < WINDOW + 4096 {
            writeln!(file, "{filler}").expect("line");
            written += filler.len() as u64 + 1;
        }
        writeln!(file, "{}", said(2)).expect("line");
        writeln!(file, "{}", asked(3)).expect("line");
        drop(file);
        let file = File::open(&path).expect("open");
        assert!(file.metadata().expect("size").len() > WINDOW);
        assert_eq!(last_finished_reply_of(&file), Some(id(2)));
        assert_eq!(last_finished_reply(File::open(&path).expect("open")), Some(id(2)), "the whole file says the same");
    }

    // Measured, not a guard: `cargo test -p sylo-host-core --lib cut_timing -- --ignored --nocapture`.
    #[test]
    #[ignore = "a timing, run by hand"]
    fn cut_timing_of_a_long_transcript_whole_and_from_its_end() {
        use std::io::Write;
        use std::time::Instant;
        let dir = crate::testing::TempDir::new("cut-timing");
        let path = dir.path().join("long.jsonl");
        let mut file = File::create(&path).expect("file");
        let filler = assistant(7, Some("end_turn"), json!([{"type": "text", "text": "x".repeat(2000)}])).to_string();
        for _ in 0..(200 * 1024 * 1024 / (filler.len() as u64 + 1)) {
            writeln!(file, "{filler}").expect("line");
        }
        writeln!(file, "{}", said(2)).expect("line");
        writeln!(file, "{}", asked(3)).expect("line");
        drop(file);
        let file = File::open(&path).expect("open");
        let at = Instant::now();
        let whole = last_finished_reply(&file);
        let whole_ms = at.elapsed().as_millis();
        let file = File::open(&path).expect("open");
        let at = Instant::now();
        let tail = last_finished_reply_of(&file);
        eprintln!("whole file: {whole_ms} ms, from the end: {} ms, same: {}", at.elapsed().as_millis(), whole == tail);
    }

    #[test]
    fn a_line_too_long_to_read_leaves_the_copy_whole() {
        let mut text = format!("{}\n{}\n{}\n", asked(1), said(2), asked(3)).into_bytes();
        assert_eq!(last_finished_reply(text.as_slice()), Some(id(2)));
        text.extend(std::iter::repeat_n(b'a', MAX_LINE + 8));
        assert_eq!(last_finished_reply(text.as_slice()), None);
    }
}
