//! History pages by block id (RS `history_page.go`): an index of where each line starts, built in one streaming pass and extended, not rebuilt, as
//! the file grows, and of where each record's `uuid` sits, so a page names the block it was just sent without a search. A page reads only the lines
//! it needs, by offset, in file order, and stops at 200 blocks (600 at most) or about 512 KiB, whichever is first.

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};

use super::backfill::{self, Line};
use super::blocks::Block;

pub const DEFAULT_LIMIT: usize = 200;
pub const MAX_LIMIT: usize = 600;
pub const BYTE_BUDGET: usize = 512 * 1024;

/// Which side of a block a page is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Before,
    After,
    Around,
}

/// A page, oldest first.
pub struct Page {
    pub blocks: Vec<Block>,
    pub more_before: bool,
    pub more_after: bool,
}

#[derive(Default)]
pub struct LineIndex {
    pub inode: u64,
    /// Where each whole line starts; `end` is just past the last of them.
    offsets: Vec<u64>,
    end: u64,
    uuids: HashMap<String, usize>,
}

/// The uuid a block id names: `uuid#n` for a part of a record, `ts#uuid#n#0` (and `#q`, `#s`) for the rest, or a bare uuid.
pub fn uuid_of(id: &str) -> &str {
    let parts: Vec<&str> = id.split('#').collect();
    match parts.len() {
        1 => parts[0],
        2 => parts[0],
        _ => parts[1],
    }
}

fn find_uuid(line: &[u8]) -> Option<String> {
    const NEEDLE: &[u8] = b"\"uuid\":\"";
    let at = line.windows(NEEDLE.len()).position(|w| w == NEEDLE)? + NEEDLE.len();
    let end = line[at..].iter().position(|b| *b == b'"')?;
    String::from_utf8(line[at..at + end].to_vec()).ok().filter(|uuid| uuid.len() <= 64)
}

impl LineIndex {
    pub fn lines(&self) -> usize {
        self.offsets.len()
    }

    /// Covers the file up to its present end: reads only what is past what was indexed. A shorter file or another inode starts over.
    pub fn extend(&mut self, file: &mut File, inode: u64) -> io::Result<()> {
        let size = file.metadata()?.len();
        if size < self.end || (self.inode != 0 && inode != 0 && self.inode != inode) {
            *self = Self::default();
        }
        self.inode = inode;
        let (lines, end) = backfill::read_lines_all(file, self.end)?;
        for (offset, uuid) in lines {
            if let Some(uuid) = uuid {
                self.uuids.entry(uuid).or_insert(self.offsets.len());
            }
            self.offsets.push(offset);
        }
        self.end = end;
        Ok(())
    }

    fn span(&self, line: usize) -> (u64, u64) {
        (self.offsets[line], self.offsets.get(line + 1).copied().unwrap_or(self.end))
    }

    fn read(&self, file: &mut File, line: usize) -> io::Result<Option<Line>> {
        let (start, end) = self.span(line);
        if end - start > backfill::LINE_MAX as u64 {
            return Ok(None);
        }
        file.seek(SeekFrom::Start(start))?;
        let mut bytes = vec![0; (end - start) as usize];
        file.read_exact(&mut bytes)?;
        Ok(Some(Line { offset: start, bytes }))
    }

    pub fn line_of(&self, id: &str) -> Option<usize> {
        match uuid_of(id) {
            // `ts##n#q`: the record had no uuid, so the block names its timestamp
            "" => self.uuids.get(&stamp_key(id.split('#').next().unwrap_or_default())).copied(),
            uuid => self.uuids.get(uuid).copied(),
        }
    }

    /// One page of blocks `side` of block `anchor`, `limit` of them at most; `None` when the anchor names no record.
    pub fn page(&self, file: &mut File, agent: Option<&str>, codex: bool, side: Side, anchor: &str, limit: usize) -> io::Result<Option<Page>> {
        let Some(at) = self.line_of(anchor) else { return Ok(None) };
        let limit = if limit == 0 { DEFAULT_LIMIT } else { limit.min(MAX_LIMIT) };
        let mut weight = 0usize;
        let mut take = |line: usize, out: &mut Vec<Block>, weight: &mut usize| -> io::Result<()> {
            if let Some(line) = self.read(file, line)? {
                for block in backfill::parse_line(&line, agent, codex) {
                    *weight += block.text.len() + block.media_weight() + 200;
                    out.push(block);
                }
            }
            Ok(())
        };
        let (mut before, mut after) = (Vec::new(), Vec::new());
        let (mut first, mut last) = (at, at);
        let (want_before, want_after) = match side {
            Side::Before => (limit, 0),
            Side::After => (0, limit),
            Side::Around => (limit / 2, limit - limit / 2),
        };
        while first > 0 && before.len() < want_before && weight < BYTE_BUDGET {
            first -= 1;
            let mut one = Vec::new();
            take(first, &mut one, &mut weight)?;
            one.append(&mut before);
            before = one;
        }
        if side == Side::Around {
            take(at, &mut after, &mut weight)?;
        }
        while last + 1 < self.offsets.len() && after.len() < want_after && weight < BYTE_BUDGET {
            last += 1;
            take(last, &mut after, &mut weight)?;
        }
        let mut blocks = before;
        blocks.append(&mut after);
        if side != Side::Around {
            // A page is strictly on one side of the anchor's record: before keeps the newest `limit`, after the oldest.
            if blocks.len() > limit {
                if side == Side::Before {
                    blocks.drain(..blocks.len() - limit);
                } else {
                    blocks.truncate(limit);
                }
            }
        }
        backfill::elide_tool_payloads(&mut blocks);
        let more_before = first > 0;
        let more_after = last + 1 < self.offsets.len();
        Ok(Some(Page { blocks, more_before, more_after }))
    }
}

/// The index key of a record that has no uuid: its timestamp, in a form no uuid can take.
pub(super) fn stamp_key(stamp: &str) -> String {
    format!("\u{1}{stamp}")
}

/// The first `"timestamp":"..."` of a line.
pub(super) fn index_stamp(line: &[u8]) -> Option<String> {
    const NEEDLE: &[u8] = b"\"timestamp\":\"";
    let at = line.windows(NEEDLE.len()).position(|w| w == NEEDLE)? + NEEDLE.len();
    let end = line[at..].iter().position(|b| *b == b'"')?;
    String::from_utf8(line[at..at + end].to_vec()).ok().filter(|stamp| stamp.len() <= 64)
}

/// Used by [`LineIndex::extend`].
pub(super) fn index_uuid(bytes: &[u8]) -> Option<String> {
    find_uuid(bytes)
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;
    use crate::testing::TempDir;

    fn record(i: usize) -> String {
        format!(
            r#"{{"type":"user","uuid":"u{i:04}","timestamp":"2026-01-01T00:00:{i:02}.000Z","message":{{"role":"user","content":"hello {i}"}},"origin":{{"kind":"human"}}}}"#
        )
    }

    #[test]
    fn pages_before_and_after_a_block_walk_the_file_without_gap_or_repeat() {
        let dir = TempDir::new("index");
        let path = dir.path().join("t.jsonl");
        let mut out = File::create(&path).unwrap();
        for i in 0..50 {
            writeln!(out, "{}", record(i)).unwrap();
        }
        let mut file = File::open(&path).unwrap();
        let mut index = LineIndex::default();
        index.extend(&mut file, 1).unwrap();
        assert_eq!(index.lines(), 50);
        let page = index.page(&mut file, None, false, Side::Before, "u0030#0", 10).unwrap().unwrap();
        let texts: Vec<_> = page.blocks.iter().map(|b| b.text.clone()).collect();
        assert_eq!(texts.first().unwrap(), "hello 20");
        assert_eq!(texts.last().unwrap(), "hello 29");
        assert!(page.more_before && page.more_after);
        let after = index.page(&mut file, None, false, Side::After, &page.blocks.last().unwrap().id, 5).unwrap().unwrap();
        assert_eq!(after.blocks.first().unwrap().text, "hello 30");
        assert!(index.page(&mut file, None, false, Side::Before, "nope#0", 5).unwrap().is_none());
        writeln!(OpenOptions_append(&path), "{}", record(50)).unwrap();
        index.extend(&mut file, 1).unwrap();
        assert_eq!(index.lines(), 51, "extended, not rebuilt");
    }

    #[test]
    fn a_queued_message_has_no_uuid_and_is_still_a_page_anchor_and_a_long_file_pages_back_to_line_one() {
        let dir = TempDir::new("index-queue");
        let path = dir.path().join("t.jsonl");
        let mut out = File::create(&path).unwrap();
        let stamp = |i: usize| format!("2026-01-01T00:{:02}:{:02}.000Z", i / 60, i % 60);
        for i in 0..120 {
            if i % 3 == 0 {
                writeln!(out, r#"{{"type":"queue-operation","operation":"enqueue","timestamp":"{}","content":"queued {i}"}}"#, stamp(i)).unwrap();
            } else {
                writeln!(
                    out,
                    r#"{{"type":"user","uuid":"u{i:04}","timestamp":"{}","message":{{"role":"user","content":"hello {i}"}},"origin":{{"kind":"human"}}}}"#,
                    stamp(i)
                )
                .unwrap();
            }
        }
        let mut file = File::open(&path).unwrap();
        let mut index = LineIndex::default();
        index.extend(&mut file, 1).unwrap();
        let queued = backfill::parse_line(
            &Line {
                offset: 0,
                bytes: format!(r#"{{"type":"queue-operation","operation":"enqueue","timestamp":"{}","content":"queued 60"}}"#, stamp(60)).into_bytes(),
            },
            None,
            false,
        );
        assert_eq!(queued[0].id, "2026-01-01T00:01:00.000Z##0#q");
        assert_eq!(index.line_of(&queued[0].id), Some(60), "a block with no uuid finds its line by timestamp");
        // page back from the newest block to line one, the anchor being the oldest block held each time (what the reader does)
        let mut held: Vec<Block> = index.page(&mut file, None, false, Side::Before, "u0119#0", 20).unwrap().unwrap().blocks;
        let mut pages = 0;
        loop {
            let first = held.iter().min_by(|a, b| a.order.cmp(&b.order)).unwrap().id.clone();
            let page = index.page(&mut file, None, false, Side::Before, &first, 20).unwrap().expect("every held block is an anchor");
            pages += 1;
            held.extend(page.blocks);
            if !page.more_before {
                break;
            }
            assert!(pages < 50, "paging does not move");
        }
        assert!(held.iter().any(|b| b.text == "queued 0"), "line one is reached");
    }

    #[allow(non_snake_case)]
    fn OpenOptions_append(path: &std::path::Path) -> File {
        std::fs::OpenOptions::new().append(true).open(path).unwrap()
    }
}
