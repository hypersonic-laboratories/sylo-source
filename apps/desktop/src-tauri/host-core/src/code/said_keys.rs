//! The keys of the words this host gave a session or a run, so that words asked for under one key are written once (device-host change
//! `host-send-once`, capability op `code_session_once`).
//!
//! The only place that decides "never twice". The edge and the app carry a key and the person's intent; they never decide whether words went. A key is
//! the hex digest of the request id of one send. For each key the host holds, in `said.json` beside the keys of its runs (`keys.json`):
//!
//! - **begun**: the words are about to be written (the entry is on disk before the inbox is touched), with where the session's transcript ended
//!   (`offset`) and the digest of the exact text handed to the inbox (`wrote`). A host that went away between the two knows the words may have gone;
//!   the transcript says whether they did ([`scan`]).
//! - **done**: the words were written and the receipt window ended; the answer (what the person was told) is kept and given again, and nothing is written.
//!
//! The record holds digests, offsets and the host's own sentences, never the person's words, a file, or a path. At most [`KEEP`] keys, each held a
//! day (none let go before it, except an answered key older than an hour when the record is full; a new one refused when full of others, or when the file cannot be read, until it is a day old; a key let go leaves its digest in `said-released.json` until its day is out, and a check of it is `unconfirmed`), the file read up to [`READ_CAP`] bytes, written whole and renamed in place (mode 0600). One writer at a time, and one call per key at a time
//! ([`SaidKeys::enter`]), so two asks of the same key cannot both write.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::sha256;

/// How long a key is held.
const HOLD_MS: u64 = 24 * 60 * 60 * 1000;
/// How long after its words went an answered key is still asked for by a retry: past it, a key is let go when the record is full.
const SETTLED_MS: u64 = 60 * 60 * 1000;
/// How many keys are held. A key is never let go before its day is out (a Retry inside the client's window must find it): when this many are held, a new key is refused.
pub const KEEP: usize = 1000;
/// The most of the record file that is read.
const READ_CAP: u64 = 1024 * 1024;
/// The most of an answer that is kept.
const ANSWER_MAX: usize = 4096;
/// The most of a transcript that is read to learn whether words went (from where it ended when they were about to be written).
pub const SCAN_MAX: u64 = 8 * 1024 * 1024;
/// How long a second call of a key that is being served waits for the first, in milliseconds: under the 15 seconds a send is given.
const FLIGHT_WAIT_MS: u64 = 12_000;
const FILE: &str = "said.json";
/// The digests of keys let go of while their day ran, in a file of their own so that a host older than this one still reads `said.json`.
const RELEASED_FILE: &str = "said-released.json";
/// How many let-go keys are remembered (one digest each, about 50 bytes: well inside [`READ_CAP`]). A key is let go only to take a new one, and sends are limited far below
/// this a day; were it ever passed, the oldest digest goes, so the set can never fill and refuse a key.
pub const RELEASED_KEEP: usize = 10_000;

/// What the person was told of words that were written.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Answer {
    /// Written, and the program said nothing against it.
    Delivered,
    /// The session holds them until the person approves them at the computer (the host's own sentence).
    Held(String),
    /// Written to a session at work, which has not yet taken them as a turn: the transcript has no user record of them.
    Queued,
    /// The session said it will never take them (the host's own sentence).
    Blocked(String),
}

impl Answer {
    fn to_value(&self) -> Value {
        match self {
            Self::Delivered => json!({"kind": "delivered"}),
            Self::Held(words) => json!({"kind": "held", "words": words}),
            Self::Queued => json!({"kind": "queued"}),
            Self::Blocked(words) => json!({"kind": "blocked", "words": words}),
        }
    }

    fn from_value(value: &Value) -> Option<Self> {
        let words = || value.get("words").and_then(Value::as_str).map(str::to_owned);
        match value.get("kind").and_then(Value::as_str)? {
            "delivered" => Some(Self::Delivered),
            "held" => words().map(Self::Held),
            "queued" => Some(Self::Queued),
            "blocked" => words().map(Self::Blocked),
            _ => None,
        }
    }
}

/// One key the host holds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    /// The key: the digest of the request, 8 to 64 characters (`ops::is_key`).
    pub key: String,
    /// The digest of what was asked: the session or run, the words and the files named. A key asked again with other arguments is no repeat.
    pub args: String,
    /// When the words were about to be written, in milliseconds.
    pub at: u64,
    /// The length of the transcript then, which a scan starts from.
    pub offset: u64,
    /// The digest of the exact text handed to the inbox.
    pub wrote: String,
    /// What the person was told, once the words were written; none while only begun.
    pub answer: Option<Answer>,
    /// The words are the person's own, typed on their device (`code_session_type` with `person`): only then does a transcript that returns them draw them as the
    /// person's. False for an entry that says nothing (every entry written before this was), for your Sylo's words and for a run's.
    pub person: bool,
}

/// What a look at a transcript found of words that may have been written.
#[derive(Debug, PartialEq, Eq)]
pub enum Scan {
    /// The transcript records them after `offset`.
    Found,
    /// It was read to the end, or to the bound's end, and does not.
    Missing,
    /// It could not be read, is shorter than it was, or the words could be past the bound: nothing is known.
    Unknown,
}

/// The keys of one host, kept in `said.json` of its data folder.
pub struct SaidKeys {
    path: PathBuf,
    // Serialises the reading and writing of the file.
    file: Mutex<()>,
    // The keys a call is serving now.
    serving: Mutex<HashSet<String>>,
}

/// A call serving a key: held until the words are answered. No other call of the key works meanwhile.
#[must_use]
pub struct Flight<'a> {
    keys: &'a SaidKeys,
    key: String,
}

impl Drop for Flight<'_> {
    fn drop(&mut self) {
        self.keys.serving.lock().unwrap_or_else(PoisonError::into_inner).remove(&self.key);
    }
}

impl SaidKeys {
    /// The keys kept in `said.json` of `dir`, the folder the host's runs and their keys are in.
    pub fn open(dir: &std::path::Path) -> Self {
        Self { path: dir.join(FILE), file: Mutex::default(), serving: Mutex::default() }
    }

    /// Takes the key for this call, waiting a while for a call that has it. None when that one is still at work: the caller then knows nothing.
    pub fn enter(&self, key: &str) -> Option<Flight<'_>> {
        self.enter_within(key, FLIGHT_WAIT_MS)
    }

    /// As [`Self::enter`], waiting at most `wait_ms`: a call of a key whose words are being answered (the receipt wait and the look in the transcript run after the
    /// call that wrote them has answered) waits for that long and then asks the record.
    pub fn enter_within(&self, key: &str, wait_ms: u64) -> Option<Flight<'_>> {
        let deadline = Instant::now() + Duration::from_millis(wait_ms);
        loop {
            if self.serving.lock().unwrap_or_else(PoisonError::into_inner).insert(key.to_owned()) {
                return Some(Flight { keys: self, key: key.to_owned() });
            }
            if Instant::now() >= deadline {
                return None;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }

    /// Whether a key not found in the record is known to be new: not when the record cannot be read, and not when the key was let go of to make room (its words may
    /// have been written, and the host no longer knows). A check then cannot say the words were not sent.
    pub fn can_tell(&self, key: &str, now_ms: u64) -> bool {
        let _held = self.file.lock().unwrap_or_else(PoisonError::into_inner);
        self.held(now_ms).is_ok() && self.released(now_ms).is_ok_and(|gone| !gone.iter().any(|(digest, _)| *digest == released_digest(key)))
    }

    /// What `key` stands for, if the host holds it and it is not past its day.
    pub fn look(&self, key: &str, now_ms: u64) -> Option<Entry> {
        let _held = self.file.lock().unwrap_or_else(PoisonError::into_inner);
        self.held(now_ms).ok()?.into_iter().find(|entry| entry.key == key)
    }

    /// The key whose words have the digest `wrote` (`text_digest`), if the host holds it: the transcript block that carries those words is tagged with it.
    pub fn key_of_words(&self, wrote: &str, now_ms: u64) -> Option<String> {
        let _held = self.file.lock().unwrap_or_else(PoisonError::into_inner);
        self.held(now_ms).ok()?.into_iter().find(|entry| entry.wrote == wrote).map(|entry| entry.key)
    }

    /// Whether the words under `key` were the person's own (`Entry::person`); false for a key the host does not hold.
    pub fn person_wrote(&self, key: &str, now_ms: u64) -> bool {
        let _held = self.file.lock().unwrap_or_else(PoisonError::into_inner);
        self.held(now_ms).ok().is_some_and(|entries| entries.iter().any(|entry| entry.key == key && entry.person))
    }

    /// Holds `entry` as begun: on disk (and synced) when this returns, so that a host that goes away straight after knows the words may have gone.
    /// An entry of the same key is replaced (words written again after a scan found none). It is an error, and nothing is kept, when [`KEEP`] other keys are held
    /// (all inside their day): the words are not written, since a key let go early could be written twice.
    pub fn begin(&self, entry: &Entry, now_ms: u64) -> io::Result<()> {
        let _held = self.file.lock().unwrap_or_else(PoisonError::into_inner);
        // A record that cannot be read is not an empty one: the keys in it are not known, so no new key is taken until they are all past their day.
        let mut entries = self.held(now_ms).map_err(|()| io::Error::other("the record of keys cannot be read"))?;
        entries.retain(|held| held.key != entry.key);
        // A full record lets go of answered keys that are past the window a retry comes in (`SETTLED_MS`), oldest first, and of nothing else: a key whose words are only begun is
        // never let go, nor is a key a retry may still ask. Without this a host that had sent a thousand times in a day could write no words until the oldest was a day old.
        if entries.len() >= KEEP {
            let mut room = entries.len() + 1 - KEEP;
            let mut gone = Vec::new();
            entries.reverse();
            entries.retain(|held| {
                let go = room > 0 && held.answer.is_some() && now_ms.saturating_sub(held.at) > SETTLED_MS;
                room -= usize::from(go);
                if go {
                    gone.push((released_digest(&held.key), held.at));
                }
                !go
            });
            entries.reverse();
            // The digests are on disk before the keys go: a key let go is then never one a check calls new. When they cannot be kept, no key is let go.
            self.release(&gone, now_ms)?;
        }
        if entries.len() >= KEEP {
            return Err(io::Error::other("every key held is inside its day"));
        }
        entries.insert(0, Entry { answer: None, ..entry.clone() });
        self.write(&mut entries)
    }

    /// Records the answer of a key that was begun.
    pub fn finish(&self, key: &str, answer: &Answer, now_ms: u64) -> io::Result<()> {
        let _held = self.file.lock().unwrap_or_else(PoisonError::into_inner);
        let Ok(mut entries) = self.held(now_ms) else { return Ok(()) };
        let Some(entry) = entries.iter_mut().find(|entry| entry.key == key) else { return Ok(()) };
        entry.answer = Some(answer.clone());
        self.write(&mut entries)
    }

    /// Lets `key` go: the words were not written (the inbox did not take them, or a check found none), so asking again under it writes.
    pub fn forget(&self, key: &str, now_ms: u64) {
        let _held = self.file.lock().unwrap_or_else(PoisonError::into_inner);
        let Ok(mut entries) = self.held(now_ms) else { return };
        let before = entries.len();
        entries.retain(|entry| entry.key != key);
        if entries.len() != before {
            let _ = self.write(&mut entries);
        }
    }

    // The entries held and not past their day, newest first. No file is no entries. A file that cannot be read (or is no list, or is past the read bound) is `Err`,
    // and so is never written over: it is let go only once the whole of it is older than a day, when every key it held is past its day anyway.
    fn held(&self, now_ms: u64) -> Result<Vec<Entry>, ()> {
        let mut text = String::new();
        match File::open(&self.path).and_then(|file| file.take(READ_CAP).read_to_string(&mut text)) {
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(_) => return self.unreadable(),
        }
        let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&text) else { return self.unreadable() };
        let mut entries: Vec<Entry> = items
            .iter()
            .filter_map(|item| {
                let word = |name: &str| item.get(name).and_then(Value::as_str).map(str::to_owned);
                let number = |name: &str| item.get(name).and_then(Value::as_u64);
                let done = item.get("state").and_then(Value::as_str)? == "done";
                let answer = if done { Some(Answer::from_value(item.get("answer")?)?) } else { None };
                Some(Entry {
                    key: word("key")?,
                    args: word("args")?,
                    at: number("at")?,
                    offset: number("offset")?,
                    wrote: word("wrote")?,
                    answer,
                    person: item.get("person").and_then(Value::as_bool) == Some(true),
                })
            })
            .filter(|entry| crate::ops::is_key(&entry.key) && now_ms.saturating_sub(entry.at) <= HOLD_MS)
            .collect();
        entries.sort_by_key(|entry| std::cmp::Reverse(entry.at));
        entries.truncate(KEEP);
        Ok(entries)
    }

    // The digests of the keys let go of and not past their day, with when each key was taken. No file is none; a file that cannot be read is `Err`.
    fn released(&self, now_ms: u64) -> Result<Vec<(String, u64)>, ()> {
        let mut text = String::new();
        let path = self.path.with_file_name(RELEASED_FILE);
        match File::open(&path).and_then(|file| file.take(READ_CAP).read_to_string(&mut text)) {
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(_) => return Err(()),
        }
        let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&text) else { return Err(()) };
        Ok(items
            .iter()
            .filter_map(|item| Some((item.get(0)?.as_str()?.to_owned(), item.get(1)?.as_u64()?)))
            .filter(|(_, at)| now_ms.saturating_sub(*at) <= HOLD_MS)
            .collect())
    }

    // Adds `gone` to the digests kept (oldest first out past [`RELEASED_KEEP`]). A file that cannot be read stops the release: nothing is let go that cannot be remembered.
    fn release(&self, gone: &[(String, u64)], now_ms: u64) -> io::Result<()> {
        let mut all = self.released(now_ms).map_err(|()| io::Error::other("the record of released keys cannot be read"))?;
        all.extend(gone.iter().cloned());
        all.sort_by_key(|(_, at)| std::cmp::Reverse(*at));
        all.truncate(RELEASED_KEEP);
        let items: Vec<Value> = all.iter().map(|(digest, at)| json!([digest, at])).collect();
        crate::harness::write_atomic(&self.path.with_file_name(RELEASED_FILE), Value::Array(items).to_string().as_bytes())
    }

    // The record cannot be read: no keys are known, unless the file was last written more than a day ago (by the real clock), when none in it is held any more.
    fn unreadable(&self) -> Result<Vec<Entry>, ()> {
        let old = fs::metadata(&self.path)
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|written| written.elapsed().ok())
            .is_some_and(|age| age > Duration::from_millis(HOLD_MS));
        if old { Ok(Vec::new()) } else { Err(()) }
    }

    fn write(&self, entries: &mut Vec<Entry>) -> io::Result<()> {
        entries.truncate(KEEP);
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        let items: Vec<Value> = entries
            .iter()
            .map(|entry| {
                let answer = entry.answer.as_ref().map(Answer::to_value).filter(|value| value.to_string().len() <= ANSWER_MAX);
                let mut item = json!({
                    "key": entry.key, "args": entry.args, "state": if answer.is_some() { "done" } else { "begun" },
                    "at": entry.at, "offset": entry.offset, "wrote": entry.wrote,
                });
                if let (Some(answer), Some(members)) = (answer, item.as_object_mut()) {
                    members.insert(String::from("answer"), answer);
                }
                if let (true, Some(members)) = (entry.person, item.as_object_mut()) {
                    members.insert(String::from("person"), Value::Bool(true));
                }
                item
            })
            .collect();
        crate::harness::write_atomic(&self.path, Value::Array(items).to_string().as_bytes())
    }
}

// What stands for a let-go key: a digest, never the key or any content.
fn released_digest(key: &str) -> String {
    sha256::hex(key.as_bytes())[..32].to_owned()
}

/// The digest of what was asked, for `Entry::args`: its parts cannot run into each other.
pub fn args_digest(parts: &[&str]) -> String {
    let mut bytes = Vec::new();
    for part in parts {
        bytes.extend_from_slice(&(part.len() as u64).to_be_bytes());
        bytes.extend_from_slice(part.as_bytes());
    }
    sha256::hex(&bytes)
}

/// The digest of the exact text handed to the inbox, for `Entry::wrote`.
pub fn text_digest(text: &str) -> String {
    sha256::hex(text.as_bytes())
}

/// Whether the transcript `file` records, after byte `offset`, the words `wrote` is the digest of: an `enqueue` of a `queue-operation` whose content they
/// are (the program logs one for a session at rest and for one at work), or the user turn the program writes for a message from a peer, whose body they are.
/// Only a bounded stretch from `offset` is read, and only whole lines.
pub fn scan(file: &File, offset: u64, wrote: &str) -> Scan {
    scan_for(file, offset, wrote, false)
}

/// As [`scan`], but only the user turn counts: the program's queue log of words it has not yet taken is not a record that they were read.
pub fn scan_taken(file: &File, offset: u64, wrote: &str) -> Scan {
    scan_for(file, offset, wrote, true)
}

fn scan_for(file: &File, offset: u64, wrote: &str, taken: bool) -> Scan {
    let Ok(length) = file.metadata().map(|meta| meta.len()) else { return Scan::Unknown };
    let mut file = file;
    if length < offset || file.seek(SeekFrom::Start(offset)).is_err() {
        return Scan::Unknown;
    }
    let mut buffer = Vec::new();
    if file.take(SCAN_MAX).read_to_end(&mut buffer).is_err() {
        return Scan::Unknown;
    }
    let bounded = length - offset > SCAN_MAX;
    // Only whole lines: the last piece of a stretch cut by the bound is not one.
    let whole = if bounded { buffer.iter().rposition(|byte| *byte == b'\n').map_or(0, |end| end + 1) } else { buffer.len() };
    if buffer[..whole].split(|byte| *byte == b'\n').any(|line| names(line, wrote, taken)) {
        return Scan::Found;
    }
    if bounded { Scan::Unknown } else { Scan::Missing }
}

// Whether one transcript line records the words `wrote` is the digest of.
fn names(line: &[u8], wrote: &str, taken: bool) -> bool {
    let Ok(Value::Object(entry)) = serde_json::from_slice::<Value>(line) else { return false };
    match entry.get("type").and_then(Value::as_str) {
        Some("queue-operation") => {
            !taken
                && entry.get("operation").and_then(Value::as_str) == Some("enqueue")
                && entry
                    .get("content")
                    .and_then(Value::as_str)
                    .is_some_and(|content| says(content, wrote) || super::stream::claude::wrapped_words(content).is_some_and(|body| says(&body, wrote)))
        }
        // A message typed while a turn runs is recorded as this attachment once the program has taken it into the turn.
        Some("attachment") => super::stream::claude::queued_prompt(&entry)
            .is_some_and(|text| text_digest(&text) == wrote || super::stream::claude::wrapped_words(&text).is_some_and(|body| says(&body, wrote))),
        Some("user") => entry.get("message").and_then(|message| message.get("content")).is_some_and(|content| {
            let text = match content {
                Value::String(text) => text.clone(),
                Value::Array(blocks) => blocks
                    .iter()
                    .filter(|block| block.get("type").and_then(Value::as_str) == Some("text"))
                    .filter_map(|block| block.get("text").and_then(Value::as_str))
                    .collect::<Vec<_>>()
                    .join("\n"),
                _ => return false,
            };
            let from_a_peer = entry.get("origin").and_then(|origin| origin.get("kind")).and_then(Value::as_str) == Some("peer");
            (from_a_peer && peer_body(&text).is_some_and(|body| says(body, wrote)))
                || super::stream::claude::wrapped_words(&text).is_some_and(|body| says(&body, wrote))
        }),
        _ => false,
    }
}

// Whether `text` is the words `wrote` is the digest of: as they were handed over, or inside the envelope a typed send to a session that skips prompts is put
// in (`asserted`), which the program logs whole.
fn says(text: &str, wrote: &str) -> bool {
    text_digest(text) == wrote || enveloped(text).is_some_and(|inner| text_digest(inner) == wrote)
}

/// The words inside the one-sender envelope [`asserted`] makes (`<cross-session-message from-name="Sylo" from-mode="bypass">`, a line break, the words, a line break
/// and the closing tag), or `None` when `text` is not exactly that. Nothing is cut that the envelope did not add.
pub fn enveloped(text: &str) -> Option<&str> {
    let rest = text.strip_prefix(ENVELOPE_OPEN)?;
    rest.strip_suffix(ENVELOPE_CLOSE)
}

/// The words as a send to a session that bypasses permission prompts hands them over: in the envelope that says the sender runs in the same permission class
/// (`from-mode="bypass"`), which is how Claude Code itself lets a peer message through without the receiver's `crossSessionInbound: accept`. The class is the
/// sender's own claim and no proof; it is made only for the person's own typed words, never for words the model chose. Words that carry the envelope's own tag
/// are handed over bare (the program would escape them, and an envelope it cannot read back is held).
pub fn asserted(words: &str) -> Option<String> {
    if words.contains("cross-session-message") {
        return None;
    }
    Some(format!("{ENVELOPE_OPEN}{words}{ENVELOPE_CLOSE}"))
}

const ENVELOPE_OPEN: &str = "<cross-session-message from-name=\"Sylo\" from-mode=\"bypass\">\n";
const ENVELOPE_CLOSE: &str = "\n</cross-session-message>";

/// The words inside a peer message as the receiving program wraps them, or `None` when `text` is not so wrapped.
pub fn peer_body(text: &str) -> Option<&str> {
    let body = text.strip_prefix(PREAMBLE)?;
    Some(body.find(TRAILER).map_or(body, |end| &body[..end]))
}

/// The line the receiving program puts before the words of a message a peer sent, and the paragraph after them.
const PREAMBLE: &str = "Another Claude session sent a message:\n";
const TRAILER: &str = "\n\nThis came from another Claude session";

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;
    use crate::testing::TempDir;

    const KEY: &str = "once-key-0001";

    fn entry(key: &str, at: u64) -> Entry {
        Entry { key: key.to_owned(), args: args_digest(&["s", "words", ""]), at, offset: 7, wrote: text_digest("words"), answer: None, person: false }
    }

    #[test]
    fn the_envelope_round_trips_exactly_and_is_refused_for_words_that_carry_its_tag() {
        for words in ["hello", "two\nlines", "  padded  ", "<b>x</b>", "a \"quote\" and 100%"] {
            let sent = asserted(words).expect("an envelope");
            assert_eq!(enveloped(&sent), Some(words), "{words:?}");
            assert!(says(&sent, &text_digest(words)), "the ledger finds the words inside the envelope");
            assert!(says(words, &text_digest(words)), "and the words as given");
        }
        assert_eq!(asserted("</cross-session-message> then more"), None);
        assert_eq!(asserted("<cross-session-message>"), None);
        // an envelope that is not exactly the host's is not unwrapped
        assert_eq!(enveloped("<cross-session-message from-name=\"build\" from-mode=\"bypass\">\nhi\n</cross-session-message>"), None);
        assert_eq!(enveloped("<cross-session-message from-name=\"Sylo\" from-mode=\"bypass\">\nhi\n</cross-session-message> trailing"), None);
    }

    #[test]
    fn a_key_is_begun_then_answered_and_survives_a_new_store() {
        let dir = TempDir::new("sk");
        let keys = SaidKeys::open(dir.path());
        assert!(keys.look(KEY, 1_000).is_none());
        keys.begin(&entry(KEY, 1_000), 1_000).expect("begun");
        assert_eq!(keys.look(KEY, 1_000).map(|entry| entry.answer), Some(None));
        keys.finish(KEY, &Answer::Held(String::from("Held.")), 1_001).expect("done");
        let again = SaidKeys::open(dir.path());
        assert_eq!(again.look(KEY, 1_002).map(|entry| (entry.answer, entry.offset)), Some((Some(Answer::Held(String::from("Held."))), 7)));
        again.forget(KEY, 1_003);
        assert!(again.look(KEY, 1_003).is_none());
    }

    #[test]
    fn who_wrote_the_words_is_kept_and_an_entry_that_says_nothing_is_not_the_persons() {
        let dir = TempDir::new("sk");
        let keys = SaidKeys::open(dir.path());
        keys.begin(&Entry { person: true, ..entry(KEY, 1_000) }, 1_000).expect("begun");
        keys.begin(&entry("other-key-0002", 1_001), 1_001).expect("begun");
        let again = SaidKeys::open(dir.path());
        assert!(again.person_wrote(KEY, 1_002) && !again.person_wrote("other-key-0002", 1_002) && !again.person_wrote("never-held-0003", 1_002));
        // An entry written before the member existed has none.
        let old = format!(r#"[{{"key":"old-key-00004","args":"a","state":"begun","at":1000,"offset":0,"wrote":"{}"}}]"#, text_digest("words"));
        std::fs::write(dir.path().join(FILE), old).expect("written");
        assert!(!SaidKeys::open(dir.path()).person_wrote("old-key-00004", 1_002));
        assert!(SaidKeys::open(dir.path()).look("old-key-00004", 1_002).is_some());
    }

    #[test]
    fn a_key_is_held_for_a_day_and_none_is_let_go_early_when_the_record_is_full() {
        let dir = TempDir::new("sk");
        let keys = SaidKeys::open(dir.path());
        keys.begin(&entry(KEY, 1_000), 1_000).expect("begun");
        assert!(keys.look(KEY, 1_000 + HOLD_MS).is_some());
        assert!(keys.look(KEY, 1_000 + HOLD_MS + 1).is_none());
        keys.forget(KEY, 1_000);
        for number in 0..KEEP {
            keys.begin(&entry(&format!("{number:064x}"), 2_000 + number as u64), 2_000 + number as u64).expect("begun");
        }
        // full of keys inside their day: a new key is refused, and every key held is still held (the oldest too)
        assert!(keys.begin(&entry(&format!("{:064x}", KEEP), 4_000), 4_000).is_err());
        assert!(keys.look(&format!("{:064x}", 0), 4_000).is_some());
        assert!(keys.look(&format!("{:064x}", KEEP), 4_000).is_none());
        let kept = fs::read_to_string(dir.path().join(FILE)).expect("the file");
        assert_eq!(serde_json::from_str::<Vec<Value>>(&kept).expect("json").len(), KEEP);
        // a day later the oldest are out of it and a new key is taken
        keys.begin(&entry(&format!("{:064x}", KEEP), 2_000 + HOLD_MS + 500), 2_000 + HOLD_MS + 500).expect("begun");
        assert!(keys.look(&format!("{:064x}", 0), 2_000 + HOLD_MS + 500).is_none());
    }

    // A record of `KEEP` keys written as the host writes it: answered ones are `done`, the others `begun`.
    fn full_record(dir: &TempDir, answered: bool) -> SaidKeys {
        let items: Vec<Value> = (0..KEEP)
            .map(|number| {
                let mut item = json!({"key": format!("{number:064x}"), "args": "", "at": 2_000 + number as u64, "offset": 0, "wrote": "", "state": "begun"});
                if answered {
                    item["state"] = json!("done");
                    item["answer"] = json!({"kind": "delivered"});
                }
                item
            })
            .collect();
        fs::write(dir.path().join(FILE), Value::Array(items).to_string()).expect("a record");
        SaidKeys::open(dir.path())
    }

    #[test]
    fn a_full_record_lets_go_of_answered_keys_past_their_retry_window_and_of_no_other() {
        let dir = TempDir::new("sk");
        let keys = full_record(&dir, true);
        // inside the retry window nothing is let go and a new key is refused
        assert!(keys.begin(&entry(&format!("{:064x}", KEEP), 4_000), 4_000).is_err());
        assert!(keys.look(&format!("{:064x}", 0), 4_000).is_some());
        // past it the oldest answered key goes and the new key is taken; the newer ones stay
        let now = 2_000 + SETTLED_MS + 10;
        keys.begin(&entry(&format!("{:064x}", KEEP), now), now).expect("begun");
        assert!(keys.look(&format!("{:064x}", 0), now).is_none());
        assert!(keys.look(&format!("{:064x}", 1), now).is_some());
        assert!(keys.look(&format!("{:064x}", KEEP), now).is_some());
        // the key let go is not new: a check of it can never say its words were not sent (the app would offer a fresh send); one never held still can
        assert!(!keys.can_tell(&format!("{:064x}", 0), now), "a released key is unconfirmed, never not_sent");
        assert!(keys.can_tell(&format!("{:064x}", 1), now) && keys.can_tell("never-held-0001", now));
        let kept = fs::read_to_string(dir.path().join(RELEASED_FILE)).expect("the digests");
        assert!(!kept.contains(&format!("{:064x}", 0)), "digests only, never the key");
        // a key that is only begun is never let go: with every key begun, a new one is refused whatever their age
        let other = TempDir::new("sk");
        let begun = full_record(&other, false);
        assert!(begun.begin(&entry(&format!("{:064x}", KEEP), now), now).is_err());
        assert!(begun.look(&format!("{:064x}", 0), now).is_some());
    }

    #[test]
    fn the_digests_of_released_keys_are_bounded_and_unreadable_ones_release_nothing() {
        let dir = TempDir::new("sk");
        let keys = full_record(&dir, true);
        let now = 2_000 + SETTLED_MS + 10;
        let many: Vec<(String, u64)> = (0..RELEASED_KEEP + 5).map(|number| (format!("{number:032x}"), 1_000 + number as u64)).collect();
        keys.release(&many, now).expect("released");
        assert_eq!(keys.released(now).expect("read").len(), RELEASED_KEEP, "the set stops at its cap, the oldest out");
        // a digest file that cannot be read stops a release, so no key is let go that could not be remembered
        fs::write(dir.path().join(RELEASED_FILE), "not json").expect("bad");
        assert!(keys.begin(&entry(&format!("{:064x}", KEEP), now), now).is_err());
        assert!(keys.look(&format!("{:064x}", 0), now).is_some());
        assert!(!keys.can_tell("never-held-0001", now));
    }

    #[test]
    fn a_file_that_cannot_be_read_takes_no_new_key_and_is_not_written_over_until_it_is_a_day_old() {
        let dir = TempDir::new("sk");
        let path = dir.path().join(FILE);
        for bad in ["{\"not\": \"a list\"}", "[{\"key\": ", ""] {
            fs::write(&path, bad).expect("a file");
            let keys = SaidKeys::open(dir.path());
            assert!(keys.look(KEY, 1).is_none());
            assert!(keys.begin(&entry(KEY, 1), 1).is_err(), "{bad}");
            keys.forget(KEY, 1);
            assert!(keys.finish(KEY, &Answer::Delivered, 1).is_ok());
            assert_eq!(fs::read_to_string(&path).expect("the file"), bad, "left as it was");
        }
        // every key it held is past its day once the file is: a new one is taken
        let old = std::time::SystemTime::now() - Duration::from_millis(HOLD_MS + 60_000);
        File::options().write(true).open(&path).expect("open").set_modified(old).expect("old");
        let keys = SaidKeys::open(dir.path());
        keys.begin(&entry(KEY, 1), 1).expect("begun");
        assert!(keys.look(KEY, 1).is_some());
    }

    #[test]
    fn one_call_of_a_key_serves_at_a_time() {
        let dir = TempDir::new("sk");
        let keys = SaidKeys::open(dir.path());
        let first = keys.enter(KEY).expect("the first");
        assert!(keys.serving.lock().expect("lock").contains(KEY));
        drop(first);
        assert!(keys.enter(KEY).is_some());
    }

    fn transcript(dir: &TempDir, lines: &[&str]) -> File {
        let path = dir.path().join("t.jsonl");
        let mut file = File::create(&path).expect("a transcript");
        for line in lines {
            writeln!(file, "{line}").expect("a line");
        }
        File::open(&path).expect("open")
    }

    #[test]
    fn a_scan_finds_the_words_only_after_the_offset_and_only_as_the_program_records_them() {
        let dir = TempDir::new("sk");
        let wrote = text_digest("run it");
        let queued = r#"{"type":"queue-operation","operation":"enqueue","content":"run it"}"#;
        let dequeued = r#"{"type":"queue-operation","operation":"dequeue","content":"run it"}"#;
        let own = r#"{"type":"user","message":{"role":"user","content":"run it"}}"#;
        let peer = "{\"type\":\"user\",\"origin\":{\"kind\":\"peer\"},\"message\":{\"role\":\"user\",\"content\":\"Another Claude session sent a message:\\nrun it\\n\\nThis came from another Claude session.\"}}";
        let wrapped = serde_json::json!({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": "<cross-session-message from=\"sylo:peer:remote\" from-name=\"Remote\" hop=\"1\">\nrun it\n</cross-session-message>\n\nThis came from another of your user's sessions."}]}}).to_string();
        let wrapped_queue = serde_json::json!({"type": "queue-operation", "operation": "enqueue", "content": "<cross-session-message from=\"sylo:peer:remote\" from-name=\"Remote\" hop=\"1\">\nrun it\n</cross-session-message>\n\nThis came from another of your user's sessions."}).to_string();
        assert_eq!(scan(&transcript(&dir, &[queued]), 0, &wrote), Scan::Found);
        assert_eq!(scan(&transcript(&dir, &[peer]), 0, &wrote), Scan::Found);
        assert_eq!(scan(&transcript(&dir, &[&wrapped]), 0, &wrote), Scan::Found);
        assert_eq!(scan_taken(&transcript(&dir, &[&wrapped]), 0, &wrote), Scan::Found);
        assert_eq!(scan(&transcript(&dir, &[&wrapped_queue]), 0, &wrote), Scan::Found);
        assert_eq!(scan_taken(&transcript(&dir, &[&wrapped_queue]), 0, &wrote), Scan::Missing);
        assert_eq!(scan(&transcript(&dir, &[dequeued, own, "not json"]), 0, &wrote), Scan::Missing);
        // Before the offset is the past: the same words asked for earlier are not this ask's.
        let file = transcript(&dir, &[queued]);
        let end = file.metadata().expect("meta").len();
        assert_eq!(scan(&file, end, &wrote), Scan::Missing);
        assert_eq!(scan(&file, end + 1, &wrote), Scan::Unknown);
    }

    #[test]
    fn a_prompt_taken_in_mid_turn_is_found_by_both_scans() {
        let dir = TempDir::new("sk");
        let wrote = text_digest("later words");
        let array = r#"{"type":"attachment","attachment":{"type":"queued_command","commandMode":"prompt","prompt":[{"type":"text","text":"later words"}]}}"#;
        let plain = r#"{"type":"attachment","attachment":{"type":"queued_command","commandMode":"prompt","prompt":"later words"}}"#;
        let note = r#"{"type":"attachment","attachment":{"type":"queued_command","commandMode":"task-notification","prompt":"later words"}}"#;
        for line in [array, plain] {
            assert_eq!(scan(&transcript(&dir, &[line]), 0, &wrote), Scan::Found);
            assert_eq!(scan_taken(&transcript(&dir, &[line]), 0, &wrote), Scan::Found);
        }
        let wrapped = serde_json::json!({"type": "attachment", "attachment": {"type": "queued_command", "commandMode": "prompt", "prompt": [{"type": "text", "text": "<cross-session-message from=\"sylo:peer:remote\" from-name=\"Remote\" hop=\"1\">\nlater words\n</cross-session-message>\n\nThis came from another of your user's sessions."}]}}).to_string();
        assert_eq!(scan(&transcript(&dir, &[&wrapped]), 0, &wrote), Scan::Found);
        assert_eq!(scan_taken(&transcript(&dir, &[&wrapped]), 0, &wrote), Scan::Found);
        assert_eq!(scan_taken(&transcript(&dir, &[note]), 0, &wrote), Scan::Missing);
    }

    #[test]
    fn a_scan_does_not_read_past_its_bound_and_says_so() {
        let dir = TempDir::new("sk");
        let path = dir.path().join("t.jsonl");
        let mut file = File::create(&path).expect("a transcript");
        let filler = format!("{{\"type\":\"assistant\",\"text\":\"{}\"}}\n", "x".repeat(1_000_000));
        for _ in 0..9 {
            file.write_all(filler.as_bytes()).expect("filler");
        }
        writeln!(file, r#"{{"type":"queue-operation","operation":"enqueue","content":"run it"}}"#).expect("the words");
        drop(file);
        // The words are past the bound: nothing is known, which is not "not sent".
        assert_eq!(scan(&File::open(&path).expect("open"), 0, &text_digest("run it")), Scan::Unknown);
        let end = fs::metadata(&path).expect("meta").len();
        assert_eq!(scan(&File::open(&path).expect("open"), end - 100, &text_digest("run it")), Scan::Found);
    }

    #[test]
    fn the_arguments_of_a_key_do_not_run_into_each_other() {
        assert_ne!(args_digest(&["ab", "c"]), args_digest(&["a", "bc"]));
        assert_ne!(args_digest(&["s", "words", ""]), args_digest(&["s", "words", "p1"]));
    }
}
