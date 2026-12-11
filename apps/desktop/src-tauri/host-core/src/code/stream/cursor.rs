//! Durable byte-offset cursors (RS `store.go`), content-free: `stream-cursors.json` holds, for each streamed file, its identity (device, inode),
//! the offset the stream has read to, the file's size then, the epoch and the count of blocks sent in it (`seq`), and the last 15 positions
//! `(seq, offset)` so a client that held an earlier `(epoch, seq)` can be resumed from exactly there. Never a word of any transcript.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Positions kept for a resume, RS `keptPositions`.
pub const KEPT_POSITIONS: usize = 15;
/// The file is written at most this often while cursors move.
pub const DEBOUNCE_MS: u64 = 2_000;
/// The most files whose cursors are kept (the least recently moved go first).
const MAX_ENTRIES: usize = 512;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cursor {
    pub dev: u64,
    pub inode: u64,
    pub offset: u64,
    pub size: u64,
    pub epoch: u64,
    pub seq: u64,
    /// `(seq, offset)` at the end of each batch sent, newest first.
    #[serde(default)]
    pub positions: Vec<(u64, u64)>,
    #[serde(default)]
    pub touched_ms: u64,
}

/// What the file is now, against what the cursor remembers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fit {
    /// The cursor still describes this file: read on from its offset.
    Continues,
    /// The file shrank or is another file: the epoch is new and the reader starts over with a reset.
    Replaced,
}

impl Cursor {
    pub fn fresh(dev: u64, inode: u64, epoch: u64) -> Self {
        Self { dev, inode, epoch, ..Self::default() }
    }

    pub fn fit(&self, dev: u64, inode: u64, size: u64) -> Fit {
        if self.offset > size || (self.inode != 0 && inode != 0 && (self.inode != inode || self.dev != dev)) { Fit::Replaced } else { Fit::Continues }
    }

    /// Records a batch of `blocks` read up to `offset`.
    pub fn advance(&mut self, blocks: u64, offset: u64, size: u64, now_ms: u64) {
        self.seq += blocks;
        self.offset = offset;
        self.size = size;
        self.touched_ms = now_ms;
        if self.positions.first() != Some(&(self.seq, offset)) {
            self.positions.insert(0, (self.seq, offset));
            self.positions.truncate(KEPT_POSITIONS);
        }
    }

    /// Where a client that holds `(epoch, seq)` resumes from, when this cursor still covers it.
    pub fn resume_from(&self, epoch: u64, seq: u64) -> Option<u64> {
        if epoch != self.epoch {
            return None;
        }
        if seq == self.seq {
            return Some(self.offset);
        }
        self.positions.iter().find(|(held, _)| *held == seq).map(|(_, offset)| *offset)
    }
}

/// The cursors of one host, kept in `stream-cursors.json`.
pub struct Store {
    path: Option<PathBuf>,
    entries: HashMap<String, Cursor>,
    dirty_since: Option<u64>,
}

impl Store {
    pub fn memory() -> Self {
        Self { path: None, entries: HashMap::new(), dirty_since: None }
    }

    /// Opens `path`; a file that cannot be read is no cursors (every stream then backfills once), never an error.
    pub fn open(path: &Path) -> Self {
        let entries = std::fs::read(path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        Self { path: Some(path.to_owned()), entries, dirty_since: None }
    }

    pub fn get(&self, key: &str) -> Option<&Cursor> {
        self.entries.get(key)
    }

    pub fn put(&mut self, key: &str, cursor: Cursor, now_ms: u64) {
        self.entries.insert(key.to_owned(), cursor);
        if self.entries.len() > MAX_ENTRIES
            && let Some(oldest) = self.entries.iter().min_by_key(|(_, c)| c.touched_ms).map(|(k, _)| k.clone())
        {
            self.entries.remove(&oldest);
        }
        self.dirty_since.get_or_insert(now_ms);
    }

    pub fn forget(&mut self, key: &str, now_ms: u64) {
        if self.entries.remove(key).is_some() {
            self.dirty_since.get_or_insert(now_ms);
        }
    }

    /// Writes the file when changes have waited [`DEBOUNCE_MS`]; `force` writes now.
    pub fn flush(&mut self, now_ms: u64, force: bool) {
        let Some(since) = self.dirty_since else { return };
        if !force && now_ms.saturating_sub(since) < DEBOUNCE_MS {
            return;
        }
        if let Some(path) = &self.path
            && let Ok(text) = serde_json::to_vec(&self.entries)
        {
            let _ = crate::harness::write_atomic(path, &text);
        }
        self.dirty_since = None;
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::super::backfill;
    use super::*;
    use crate::testing::TempDir;

    fn record(i: usize) -> String {
        format!(
            r#"{{"type":"user","uuid":"u{i:04}","timestamp":"2026-01-01T00:00:{i:02}.000Z","message":{{"role":"user","content":"hello {i}"}},"origin":{{"kind":"human"}}}}"#
        )
    }

    /// What the stream does on a read: blocks since the cursor, the cursor advanced.
    fn read_on(path: &Path, cursor: &mut Cursor) -> usize {
        let mut file = std::fs::File::open(path).unwrap();
        let (lines, end) = backfill::read_lines(&mut file, cursor.offset, None).unwrap();
        let blocks: usize = lines.iter().map(|line| super::super::emit::blocks_of_line(&line.bytes, None, false).len()).sum();
        cursor.advance(blocks as u64, end, file.metadata().unwrap().len(), 1);
        blocks
    }

    #[test]
    fn three_appended_records_are_three_blocks_and_seq_plus_three() {
        let dir = TempDir::new("stream");
        let path = dir.path().join("t.jsonl");
        let mut file = std::fs::File::create(&path).unwrap();
        writeln!(file, "{}", record(0)).unwrap();
        let mut cursor = Cursor::fresh(1, 1, 5);
        assert_eq!(read_on(&path, &mut cursor), 1);
        let before = cursor.seq;
        for i in 1..=3 {
            writeln!(file, "{}", record(i)).unwrap();
        }
        assert_eq!(read_on(&path, &mut cursor), 3, "exactly the three appended");
        assert_eq!(cursor.seq, before + 3);
        assert_eq!(read_on(&path, &mut cursor), 0, "nothing again");
    }

    #[test]
    fn a_restart_reloads_the_cursor_and_sends_nothing_again() {
        let dir = TempDir::new("stream");
        let path = dir.path().join("t.jsonl");
        let store_path = dir.path().join("stream-cursors.json");
        let mut file = std::fs::File::create(&path).unwrap();
        for i in 0..4 {
            writeln!(file, "{}", record(i)).unwrap();
        }
        let mut cursor = Cursor::fresh(1, 1, 5);
        assert_eq!(read_on(&path, &mut cursor), 4);
        let mut store = Store::open(&store_path);
        store.put("s", cursor.clone(), 10);
        store.flush(10, true);
        let mut reloaded = Store::open(&store_path).get("s").cloned().expect("kept on disk");
        assert_eq!(reloaded, cursor);
        assert_eq!(read_on(&path, &mut reloaded), 0, "a restart re-sends nothing");
        assert_eq!(reloaded.resume_from(5, 4), Some(cursor.offset));
        let text = std::fs::read_to_string(&store_path).unwrap();
        assert!(!text.contains("hello"), "content-free");
    }

    #[test]
    fn a_shorter_file_or_another_inode_is_a_replacement() {
        let mut cursor = Cursor::fresh(1, 7, 5);
        cursor.advance(3, 900, 900, 1);
        assert_eq!(cursor.fit(1, 7, 1000), Fit::Continues);
        assert_eq!(cursor.fit(1, 7, 400), Fit::Replaced, "truncated");
        assert_eq!(cursor.fit(1, 8, 1000), Fit::Replaced, "another file");
        assert_eq!(cursor.resume_from(6, 3), None, "another epoch is no resume");
    }
}
