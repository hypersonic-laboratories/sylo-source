//! Opening a stream tail-first (RS `backfill.go`, with its numbers): walk back from the end of the file in growing windows until the 40th line of
//! the conversation is in hand, cap at 32 MiB and 2,500 blocks, elide tool payloads to 512 bytes, and make a picture past 512 KiB a reference.
//!
//! Also the one line reader of the module: whole lines only, a line past [`LINE_MAX`] stepped over without being held, a partial last line left
//! for the next read.

use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};

use serde_json::{Value, json};

use super::blocks::{Block, INLINE_MAX, Kind, Media};

/// The conversation lines a first read wants, RS `minBackfillConversation`.
pub const WANT: usize = 40;
/// The farthest back a first read looks, RS `maxBackfillBytes`.
pub const MAX_BYTES: u64 = 32 << 20;
/// The most blocks a first read keeps, RS `maxBackfillBlocks`.
pub const MAX_BLOCKS: usize = 2500;
/// A tool's input, result text or thinking is cut to this in a backfill or a page, RS `toolPreviewBytes`.
pub const PREVIEW: usize = 512;
/// A record longer than this is not parsed, as RS's scanner (`8 << 20`).
pub const LINE_MAX: usize = 8 << 20;
const FIRST_WINDOW: u64 = 2 << 20;

/// A line of the file and where it starts.
pub struct Line {
    pub offset: u64,
    pub bytes: Vec<u8>,
}

/// Reads whole lines from `from` to the end of the file, or until `limit` bytes were consumed. Returns the lines (a line past [`LINE_MAX`] is
/// stepped over and not returned) and the offset just past the last whole line: the next read starts there.
pub fn read_lines(file: &mut File, from: u64, limit: Option<u64>) -> io::Result<(Vec<Line>, u64)> {
    file.seek(SeekFrom::Start(from))?;
    let mut reader = BufReader::with_capacity(256 * 1024, file.take(limit.unwrap_or(u64::MAX)));
    let (mut lines, mut consumed, mut pos) = (Vec::new(), from, from);
    loop {
        let (start, mut bytes, mut too_long, mut whole) = (pos, Vec::new(), false, false);
        loop {
            let chunk = reader.fill_buf()?;
            if chunk.is_empty() {
                break;
            }
            let (used, found) = chunk.iter().position(|b| *b == b'\n').map_or((chunk.len(), false), |end| (end + 1, true));
            if !too_long {
                if bytes.len() + used > LINE_MAX + 1 {
                    too_long = true;
                    bytes = Vec::new();
                } else {
                    bytes.extend_from_slice(&chunk[..used]);
                }
            }
            reader.consume(used);
            pos += used as u64;
            if found {
                whole = true;
                break;
            }
        }
        // A partial last line has not arrived yet: it is not consumed, and the next read starts at its first byte.
        if !whole {
            return Ok((lines, consumed));
        }
        consumed = pos;
        if !too_long {
            lines.push(Line { offset: start, bytes });
        }
    }
}

/// Every whole line from `from` to the end: its start and its record's uuid, holding no line (the index pass of a file of any size).
/// A line start and its record's uuid.
pub type Indexed = (u64, Option<String>);

pub fn read_lines_all(file: &mut File, from: u64) -> io::Result<(Vec<Indexed>, u64)> {
    file.seek(SeekFrom::Start(from))?;
    let mut reader = BufReader::with_capacity(256 * 1024, &mut *file);
    let (mut out, mut consumed, mut pos) = (Vec::new(), from, from);
    loop {
        let (start, mut uuid, mut stamp, mut whole, mut tail) = (pos, None, None, false, Vec::new());
        loop {
            let chunk = reader.fill_buf()?;
            if chunk.is_empty() {
                break;
            }
            let (used, found) = chunk.iter().position(|b| *b == b'\n').map_or((chunk.len(), false), |end| (end + 1, true));
            if uuid.is_none() {
                // A uuid is found in the line's pieces, with the end of the last piece joined so one cut across a read is not missed.
                tail.extend_from_slice(&chunk[..used]);
                uuid = super::index::index_uuid(&tail);
                if uuid.is_none() && stamp.is_none() {
                    stamp = super::index::index_stamp(&tail);
                }
                if tail.len() > 512 {
                    tail.drain(..tail.len() - 64);
                }
            }
            reader.consume(used);
            pos += used as u64;
            if found {
                whole = true;
                break;
            }
        }
        if !whole {
            return Ok((out, consumed));
        }
        consumed = pos;
        // A record with no uuid (a queued message) is known by its timestamp: its block's id carries that and no uuid.
        out.push((start, uuid.or_else(|| stamp.map(|at| super::index::stamp_key(&at)))));
    }
}

/// The text cut to [`PREVIEW`] bytes at a character boundary, with RS's note.
pub fn clip(text: &str) -> String {
    if text.len() <= PREVIEW {
        return text.to_owned();
    }
    let mut end = PREVIEW;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n… (trimmed \u{2014} open the session to see all of it)", &text[..end])
}

/// RS `elideToolPayloads`: a historical tool input past 512 bytes, a result's text and thinking are cut. Pictures are not touched here.
pub fn elide_tool_payloads(blocks: &mut [Block]) {
    for block in blocks {
        if let Some(tool) = &mut block.tool {
            let input = tool.input.to_string();
            if input.len() > PREVIEW && !tool.input.is_null() {
                let mut end = PREVIEW;
                while !input.is_char_boundary(end) {
                    end -= 1;
                }
                tool.input = json!({ "_trimmed": &input[..end] });
            }
        }
        if let Some(result) = &mut block.result {
            result.summary = clip(&result.summary);
            result.stdout = clip(&result.stdout);
            result.stderr = clip(&result.stderr);
        }
        if matches!(block.kind, Kind::ToolResult | Kind::Thinking) {
            block.text = clip(&block.text);
        }
    }
}

/// Makes every picture or file past [`INLINE_MAX`] a reference `file.offset.index.slot`, with its byte count.
pub fn refer_large(blocks: &mut [Block], file_key: &str, offset: u64) {
    for (index, block) in blocks.iter_mut().enumerate() {
        let make = |media: &mut Media, slot: String| {
            if media.weight() > INLINE_MAX {
                media.bytes = Some(media.weight() as u64);
                media.data_url = None;
                media.reference = Some(format!("{file_key}.{offset}.{index}.{slot}"));
            }
        };
        if let Some(media) = &mut block.image {
            make(media, String::from("image"));
        }
        if let Some(media) = &mut block.file {
            make(media, String::from("file"));
        }
        if let Some(result) = &mut block.result {
            for (n, media) in result.images.iter_mut().enumerate() {
                make(media, format!("r{n}"));
            }
        }
    }
}

/// The one parse of a transcript line, for the live tail, a reset open and a page alike: large pictures made references, and every block stamped with its record's own
/// position (`at`: file key, offset, index), which is what makes a host note's chips sendable and what `read_ref` reads back.
pub fn parse_line(line: &Line, agent: Option<&str>, codex: bool) -> Vec<Block> {
    let mut blocks = super::emit::blocks_of_line(&line.bytes, agent, codex);
    let key = agent.unwrap_or("m");
    refer_large(&mut blocks, key, line.offset);
    for (index, block) in blocks.iter_mut().enumerate() {
        block.at = Some((key.to_owned(), line.offset, index));
    }
    blocks
}

/// RS `dropRepeatedBlocks`: a compaction writes the kept tail again under the same ids, and a read across it meets each twice.
pub fn drop_repeated(blocks: Vec<Block>) -> Vec<Block> {
    let mut seen = std::collections::HashSet::new();
    blocks.into_iter().filter(|b| seen.insert((b.id.clone(), b.text.clone(), b.kind))).collect()
}

/// What a first read found.
pub struct Opened {
    pub blocks: Vec<Block>,
    /// Where the next read starts: just past the last whole line.
    pub end: u64,
    /// Whether the file has records before the first block returned.
    pub more_before: bool,
}

/// RS `conversationCut`: the index of the `want`th conversation block from the end, or of the earliest there is.
fn conversation_cut(blocks: &[Block], want: usize) -> usize {
    let (mut seen, mut earliest) = (0, blocks.len());
    for (i, block) in blocks.iter().enumerate().rev() {
        if !block.is_conversation() {
            continue;
        }
        seen += 1;
        earliest = i;
        if seen == want {
            return i;
        }
    }
    earliest
}

/// The tail of the file: the newest `want` conversation blocks and what lies between them and the end.
pub fn open_tail(file: &mut File, agent: Option<&str>, codex: bool, want: usize) -> io::Result<Opened> {
    let size = file.metadata()?.len();
    let mut window = FIRST_WINDOW;
    loop {
        let mut start = size.saturating_sub(window);
        if start > 0 {
            // Landed mid-line, almost certainly: begin at the next whole line.
            let (_, skip_to) = skip_partial(file, start)?;
            start = skip_to;
        }
        let (lines, end) = read_lines(file, start, None)?;
        let mut blocks: Vec<Block> = lines.iter().flat_map(|line| parse_line(line, agent, codex)).collect();
        blocks.sort_by(|a, b| a.order.cmp(&b.order));
        let mut blocks = drop_repeated(blocks);
        let whole_file = start == 0;
        let conversation = blocks.iter().filter(|b| b.is_conversation()).count();
        if conversation >= want || whole_file || window >= MAX_BYTES {
            let mut more_before = !whole_file;
            if blocks.len() > MAX_BLOCKS || conversation > want {
                let mut cut = conversation_cut(&blocks, want);
                if blocks.len() - cut > MAX_BLOCKS {
                    cut = blocks.len() - MAX_BLOCKS;
                }
                if cut > 0 {
                    blocks.drain(..cut);
                    more_before = true;
                }
            }
            elide_tool_payloads(&mut blocks);
            return Ok(Opened { blocks, end, more_before });
        }
        window = (window * 4).min(MAX_BYTES);
    }
}

// The offset of the first whole line at or after `at`.
fn skip_partial(file: &mut File, at: u64) -> io::Result<((), u64)> {
    file.seek(SeekFrom::Start(at))?;
    let mut reader = BufReader::new(&mut *file);
    let mut skipped = 0u64;
    loop {
        let chunk = reader.fill_buf()?;
        if chunk.is_empty() {
            return Ok(((), at + skipped));
        }
        if let Some(end) = chunk.iter().position(|b| *b == b'\n') {
            return Ok(((), at + skipped + end as u64 + 1));
        }
        let all = chunk.len();
        reader.consume(all);
        skipped += all as u64;
    }
}

/// Kept for the tests of the module: a value's JSON text.
#[allow(dead_code)]
pub(super) fn text(value: &Value) -> String {
    value.to_string()
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;

    fn user(i: usize) -> String {
        format!(
            r#"{{"type":"user","uuid":"u{i:04}","timestamp":"2026-01-01T00:{:02}:{:02}.000Z","message":{{"role":"user","content":"hello {i}"}},"origin":{{"kind":"human"}}}}"#,
            i / 60,
            i % 60
        )
    }

    /// Every path that draws a record (live, a reset open, a page) takes it through `parse_line`, which stamps each block with its record's own place: a note's chips are
    /// sendable only by it, and a reference built from it is read back at the same record and index.
    #[test]
    fn every_block_of_a_line_carries_its_records_position() {
        let record = serde_json::json!({"type": "user", "uuid": "u1", "timestamp": "2026-11-15T10:00:00.000Z", "message": {"role": "user", "content": [
            {"type": "text", "text": "look"},
            {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "AAAA"}},
            {"type": "text", "text": "[attached file: note.txt]\nfruit: kiwi\n\n"}]}});
        let line = Line { offset: 4096, bytes: record.to_string().into_bytes() };
        let blocks = parse_line(&line, None, false);
        assert_eq!(blocks.len(), 3, "{blocks:?}");
        for (i, block) in blocks.iter().enumerate() {
            assert_eq!(block.at, Some((String::from("m"), 4096, i)), "block {i}");
        }
        let task = parse_line(&line, Some("t1"), false);
        assert_eq!(task.len(), 3);
        for (i, block) in task.iter().enumerate() {
            assert_eq!(block.at, Some((String::from("t1"), 4096, i)), "block {i} of a task");
        }
    }

    #[test]
    fn a_first_read_takes_the_newest_forty_conversation_blocks_and_the_cursor_is_the_end() {
        let dir = crate::testing::TempDir::new("stream");
        let path = dir.path().join("t.jsonl");
        let mut file = File::create(&path).unwrap();
        for i in 0..100 {
            writeln!(file, "{}", user(i)).unwrap();
        }
        write!(file, "{{\"type\":\"user\",\"uuid\":\"partial").unwrap();
        let mut file = File::open(&path).unwrap();
        let opened = open_tail(&mut file, None, false, WANT).unwrap();
        assert_eq!(opened.blocks.len(), 40, "forty conversation blocks");
        assert_eq!(opened.blocks.first().unwrap().text, "hello 60");
        assert_eq!(opened.blocks.last().unwrap().text, "hello 99");
        assert!(opened.more_before);
        let whole: u64 = (0..100).map(|i| user(i).len() as u64 + 1).sum();
        assert_eq!(opened.end, whole, "the partial last line is not consumed");
    }

    #[test]
    fn tool_payloads_and_thinking_are_cut_to_512_bytes_at_a_character_boundary() {
        let long = "\u{e9}".repeat(400);
        assert!(clip(&long).starts_with(&"\u{e9}".repeat(256)));
        assert!(clip(&long).contains("(trimmed"));
        assert_eq!(clip("short"), "short");
    }
}
