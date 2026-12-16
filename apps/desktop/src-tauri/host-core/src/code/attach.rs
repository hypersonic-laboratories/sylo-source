//! Pictures and files for a coding run (`code_attach`, then `code_send` with `attached`): the person's phone hands a file over in parts, the host
//! holds the parts in memory, and the next `code_send` that names the file takes it and gives it to the program as a content block of the same
//! user message as the words.
//!
//! What this module holds to:
//! - Nothing a run is handed is written to a disk. A file lives in memory until a send takes it or ten minutes pass, so there is no path to name, to
//!   follow or to traverse, and nothing is left behind when the host ends. The one exception is a message to a session of the person's own (`Keeper`):
//!   its inbox takes words only, so the files are written to a hidden folder of Sylo's inside the session's own working folder (where the person's Claude
//!   Code reads without asking anyone at the computer) and the words name them, see below.
//! - A file is what its bytes say it is: the host counts the bytes it really decoded, never the lengths the call gave, and on the last part it
//!   reads the file's first bytes and refuses a file that is not the kind the call named (a picture, a PDF, or text).
//! - Limits that no call can raise: 8 files (4 before change `host-attach-eight`) and 8 MiB for a run, 24 MiB for the host in all (runs, sessions and starts together), 2 MiB for a picture,
//!   4 MiB for a PDF and 1 MiB for text.
//! - A file belongs to the run it was handed over for: another run cannot take it.
//! - The bytes never enter a log, an error, a result or a line of what a run did.

use std::collections::HashMap;
use std::fmt;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, SystemTime};

use serde_json::{Value, json};

use crate::b64u;
use crate::ops::Code;

/// The bytes one part holds, but for the last: 19000 characters of base64url.
pub const PART_BYTES: usize = 14_250;
/// The wider part a host that lists `code_attach_wide` takes when the call says `each`: 87382 characters of base64url, which with the rest of a `host_call` stays under a frame.
pub const WIDE_PART_BYTES: usize = 65_536;
/// The most files a run holds at once: the most one send names (change `host-attach-eight`; 4 before it).
pub const MAX_PER_RUN: usize = 8;
/// The most bytes a run holds at once, and the host in all.
pub const MAX_RUN_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_HOST_BYTES: usize = 24 * 1024 * 1024;
/// How long a file waits for its parts, or for the send that takes it.
pub const KEEP_MS: u64 = 10 * 60 * 1000;

/// What kind of file the call says it is, and so what its bytes must be.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Image,
    Pdf,
    Text,
}

impl Kind {
    pub fn of(name: &str) -> Option<Self> {
        match name {
            "image" => Some(Self::Image),
            "pdf" => Some(Self::Pdf),
            "text" => Some(Self::Text),
            _ => None,
        }
    }

    /// The most bytes a file of this kind holds.
    pub const fn max_bytes(self) -> usize {
        match self {
            Self::Image => 2 * 1024 * 1024,
            Self::Pdf => 4 * 1024 * 1024,
            Self::Text => 1024 * 1024,
        }
    }
}

/// Why a part or a take was refused. The words never hold a byte of the file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The part, or the file it belongs to, is not what a call may carry: out of order, the wrong size, not base64url, a file named by another run.
    Invalid,
    /// The bytes are not the kind the call named.
    Type,
    /// A limit is reached.
    TooLarge,
    /// A file a take names is not held whole (never held, taken, freed or timed out): the sender holds it again and asks again.
    Missing,
}

impl Refusal {
    pub const fn code(self) -> Code {
        match self {
            Self::Invalid | Self::Type => Code::InvalidArgs,
            Self::TooLarge => Code::TooLarge,
            Self::Missing => Code::NotFound,
        }
    }

    pub const fn detail(self) -> Option<&'static str> {
        match self {
            Self::Type => Some("type"),
            Self::Missing => Some("attach"),
            Self::Invalid | Self::TooLarge => None,
        }
    }
}

/// One part of a file, as the call carries it.
#[derive(Clone, Copy, Debug)]
pub struct Part<'a> {
    pub attach: &'a str,
    pub kind: &'a str,
    pub name: &'a str,
    pub part: u32,
    pub parts: u32,
    pub total: usize,
    /// The bytes in every part but the last: [`PART_BYTES`] or [`WIDE_PART_BYTES`], the same for every part of one file.
    pub each: usize,
    pub data: &'a str,
}

/// How far a file is after a part.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Held {
    pub part: u32,
    pub parts: u32,
    pub complete: bool,
}

/// A whole file, taken for a message.
#[derive(Clone, PartialEq, Eq)]
pub struct Attached {
    pub kind: Kind,
    /// A name of one line, as the call named it.
    pub name: String,
    /// The picture's media type; none for the other kinds.
    pub media: Option<&'static str>,
    pub bytes: Vec<u8>,
}

impl fmt::Debug for Attached {
    // The bytes are never printed: a size says all a log needs.
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("Attached").field("kind", &self.kind).field("size", &self.bytes.len()).finish_non_exhaustive()
    }
}

impl Attached {
    /// The content block of the user message the program reads: a picture or a PDF as base64 with its media type, a text file as text whose
    /// first line names it.
    pub fn block(&self) -> Value {
        match self.kind {
            Kind::Image => json!({"type": "image", "source": {"type": "base64", "media_type": self.media.unwrap_or("image/png"), "data": base64(&self.bytes)}}),
            Kind::Pdf => json!({"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": base64(&self.bytes)}}),
            // the line break that ends the file keeps its last word from running into the person's words that follow in the next part (`attached_file_body` takes it off again)
            Kind::Text => json!({"type": "text", "text": format!("[attached file: {}]\n{}\n", self.name, String::from_utf8_lossy(&self.bytes))}),
        }
    }
}

/// Standard base64 with padding, which the program's message takes (base64url without padding is `b64u`).
pub fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for group in bytes.chunks(3) {
        let bits = group.iter().enumerate().fold(0u32, |bits, (at, byte)| bits | (u32::from(*byte) << (16 - 8 * at)));
        for at in 0..4 {
            if at <= group.len() {
                text.push(char::from(ALPHABET[((bits >> (18 - 6 * at)) & 63) as usize]));
            } else {
                text.push('=');
            }
        }
    }
    text
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct Key {
    runs: PathBuf,
    run: String,
    attach: String,
}

struct Entry {
    kind: Kind,
    name: String,
    parts: u32,
    total: usize,
    /// The bytes in every part but the last, as the first part said.
    each: usize,
    /// The parts held, by their index from the first (parts arrive in any order); the file is whole when every one is.
    pieces: Vec<Option<Vec<u8>>>,
    /// The whole file, put together when the last piece arrived.
    bytes: Vec<u8>,
    media: Option<&'static str>,
    since_ms: u64,
}

impl Entry {
    fn complete(&self) -> bool {
        self.pieces.iter().all(Option::is_some)
    }

    fn held(&self) -> usize {
        self.bytes.len() + self.pieces.iter().flatten().map(Vec::len).sum::<usize>()
    }
}

/// What an attachment was opened for, by the part that made every check: the part of the same `attach` that follows checks only this.
#[derive(Clone, PartialEq, Eq)]
pub struct Opened<'a> {
    pub folder: &'a str,
    /// The connection of the host to your Sylo that opened it: a later one is not it.
    pub link: u64,
}

struct Open {
    folder: String,
    /// The session's own folder as the part that opened it found it (the registry's, canonical): what the policy facts of a later part read, so the registry is searched once.
    canonical: String,
    link: u64,
    since_ms: u64,
}

/// The files held, by the runs folder, the run and the file.
#[derive(Default)]
pub struct Stage {
    entries: HashMap<Key, Entry>,
    opens: HashMap<Key, Open>,
}

// The files held for runs, sessions and starts: one stage, so the host's cap is one cap. A scope (`hold`, `claim`) has a runs folder no run has
// (`SCOPED`), so the two never meet.
static HELD: Mutex<Option<Stage>> = Mutex::new(None);
const SCOPED: &str = "<scope>";

/// Holds a part of a file in the host's own stage: the files of every run of this process.
pub fn stage(runs: &Path, run: &str, part: &Part<'_>, now_ms: u64) -> Result<Held, Refusal> {
    let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    held.get_or_insert_default().stage(runs, run, part, now_ms)
}

/// Holds a part of a file for a session of the person's own, or for a start (`code_session_attach`). The scope is `session:<id>` or `key:<key>`, so the two
/// can never be taken for each other, and neither is a run's (a run's files are filed under its runs folder, a scope's under none), while all of them
/// count against the same limits.
pub fn hold(scope: &str, part: &Part<'_>, now_ms: u64) -> Result<Held, Refusal> {
    let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    held.get_or_insert_default().stage(Path::new(SCOPED), scope, part, now_ms)
}

/// Whether `attach` was opened for `scope` with this `folder` by this connection (`open`), and is still held.
pub fn opened(scope: &str, attach: &str, by: &Opened<'_>, now_ms: u64) -> bool {
    let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    held.get_or_insert_default().opened(Path::new(SCOPED), scope, attach, by, now_ms)
}

/// The session's folder as the opening part found it, when `attach` was opened for `scope` with this `folder` by this connection and is still held.
pub fn opened_folder(scope: &str, attach: &str, by: &Opened<'_>, now_ms: u64) -> Option<String> {
    let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    held.get_or_insert_default().opened_canonical(Path::new(SCOPED), scope, attach, by, now_ms)
}

/// Records that `attach` was opened for `scope` by a call that made every check, which found the session's own folder to be `canonical`.
pub fn open(scope: &str, attach: &str, by: &Opened<'_>, canonical: &str, now_ms: u64) {
    let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    held.get_or_insert_default().open(Path::new(SCOPED), scope, attach, by, canonical, now_ms);
}

/// Holds a whole file for a session of the person's own (device-host change `host-attach-put`), in memory only, under the same limits as its parts.
pub fn hold_whole(scope: &str, attach: &str, kind: Kind, name: &str, bytes: Vec<u8>, now_ms: u64) -> Result<Held, Refusal> {
    let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    held.get_or_insert_default().stage_whole(Path::new(SCOPED), scope, attach, kind, name, bytes, now_ms)
}

/// Whether a file of `total` bytes fits for `scope` beside what is held and `inflight`, the bytes other transfers still have coming.
pub fn fits_whole(scope: &str, attach: &str, total: usize, inflight: Inflight, now_ms: u64) -> Result<(), Refusal> {
    let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    held.get_or_insert_default().fits_whole(Path::new(SCOPED), scope, attach, total, inflight, now_ms)
}

/// Bytes that transfers not yet held have still to bring, for the host in all and for one scope.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Inflight {
    pub host: usize,
    pub run: usize,
}

/// Frees whatever is held under `attach` for `scope` (a chip the person removed).
pub fn drop_held(scope: &str, attach: &str) {
    let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    held.get_or_insert_default().forget(Path::new(SCOPED), scope, attach);
}

static LINK: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// The connection of the host to your Sylo that is open now, as a number.
pub fn link() -> u64 {
    LINK.load(std::sync::atomic::Ordering::Relaxed)
}

/// A new connection opened: what an earlier one opened is freed, and its parts are not another's to finish. Returns the new connection's number.
pub fn next_link() -> u64 {
    #[cfg(any(test, feature = "test-support"))]
    let _opening = STILL.read().unwrap_or_else(PoisonError::into_inner);
    let link = LINK.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
    let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    held.get_or_insert_default().forget_before(link);
    link
}

// The tests of one process share the store and the connection's number, and some open thousands of connections: one that holds a file across a wait
// keeps the store still (`still`), and a connection that opens meanwhile waits for it. No build that ships has it.
#[cfg(any(test, feature = "test-support"))]
static STILL: std::sync::RwLock<()> = std::sync::RwLock::new(());

/// For tests: what is held stays held until the guard drops, as a connection that opens elsewhere in the process waits for it. The test holding it
/// opens no connection (`next_link`) itself, which would wait for ever.
#[cfg(any(test, feature = "test-support"))]
pub fn still() -> std::sync::RwLockWriteGuard<'static, ()> {
    STILL.write().unwrap_or_else(PoisonError::into_inner)
}

/// Takes the whole files `ids` name for a message to `scope`: every one or none, each once.
pub fn claim(scope: &str, ids: &[&str], now_ms: u64) -> Result<Vec<Attached>, Refusal> {
    let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    held.get_or_insert_default().take(Path::new(SCOPED), scope, ids, now_ms)
}

/// Puts back the files `claim` took for `scope`, under the ids they were held by, for words that were not given: asking again with the same ids takes
/// them. A file held under one of those ids since is the newer one and stays. They count as held from `now_ms`.
pub fn restore(scope: &str, ids: &[&str], files: Vec<Attached>, now_ms: u64) {
    let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    held.get_or_insert_default().restore(Path::new(SCOPED), scope, ids, files, now_ms);
}

/// Takes the files `ids` names, in that order, for a message to `run`: every one or none.
pub fn take(runs: &Path, run: &str, ids: &[&str], now_ms: u64) -> Result<Vec<Attached>, Refusal> {
    let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    held.get_or_insert_default().take(runs, run, ids, now_ms)
}

impl Stage {
    /// Holds a part. Parts arrive in order from the first, which starts the file again; the same part twice in a row is held once.
    pub fn stage(&mut self, runs: &Path, run: &str, part: &Part<'_>, now_ms: u64) -> Result<Held, Refusal> {
        self.purge(now_ms);
        let kind = Kind::of(part.kind).ok_or(Refusal::Invalid)?;
        let parts = usize::try_from(part.parts).map_err(|_| Refusal::Invalid)?;
        // The number of parts is the one the size makes: the host never trusts one for the other.
        let each = part.each;
        if (each != PART_BYTES && each != WIDE_PART_BYTES)
            || part.total == 0
            || parts == 0
            || parts != part.total.div_ceil(each)
            || part.part == 0
            || part.part > part.parts
            || part.name.is_empty()
        {
            return Err(Refusal::Invalid);
        }
        if part.total > kind.max_bytes() {
            return Err(Refusal::TooLarge);
        }
        let key = Key { runs: runs.to_owned(), run: run.to_owned(), attach: part.attach.to_owned() };
        let expected = if part.part < part.parts { each } else { part.total - (parts - 1) * each };
        let bytes = b64u::decode(part.data).map_err(|_| Refusal::Invalid)?;
        if bytes.len() != expected {
            return Err(Refusal::Invalid);
        }
        let at = part.part as usize - 1;
        // A first part that differs from the one held begins the file again, replacing what was half done.
        let begins = part.part == 1
            && self.entries.get(&key).is_some_and(|entry| {
                let same = entry.kind == kind
                    && entry.name == part.name
                    && entry.parts == part.parts
                    && entry.total == part.total
                    && (entry.pieces.is_empty() || entry.each == each);
                let first = if entry.pieces.is_empty() { entry.bytes.get(..bytes.len()).map(<[u8]>::to_vec) } else { entry.pieces[0].clone() };
                !same || first.is_some_and(|held| held != bytes)
            });
        if begins || !self.entries.contains_key(&key) {
            self.entries.remove(&key);
            self.room(&key, part.total)?;
            let entry = Entry {
                kind,
                name: part.name.to_owned(),
                parts: part.parts,
                total: part.total,
                each,
                pieces: vec![None; parts],
                bytes: Vec::new(),
                media: None,
                since_ms: now_ms,
            };
            self.entries.insert(key.clone(), entry);
        }
        let entry = self.entries.get_mut(&key).ok_or(Refusal::Invalid)?;
        // One file's parts all name the same width: a part that names another is not of this file.
        if entry.kind != kind
            || entry.name != part.name
            || entry.parts != part.parts
            || entry.total != part.total
            || (!entry.pieces.is_empty() && entry.each != each)
        {
            return Err(Refusal::Invalid);
        }
        if entry.pieces.is_empty() {
            // The file is whole already: a part again (a retry whose answer was lost) is held once, if it is the same bytes.
            let from = at * each;
            return if entry.bytes.get(from..from + bytes.len()) == Some(bytes.as_slice()) {
                Ok(Held { part: part.part, parts: part.parts, complete: true })
            } else {
                Err(Refusal::Invalid)
            };
        }
        match &entry.pieces[at] {
            // The part again (a retry whose answer was lost): held once, and only if it is the same bytes.
            Some(held) if *held != bytes => return Err(Refusal::Invalid),
            Some(_) => return Ok(Held { part: part.part, parts: part.parts, complete: entry.complete() }),
            None => entry.pieces[at] = Some(bytes),
        }
        if !entry.complete() {
            return Ok(Held { part: part.part, parts: part.parts, complete: false });
        }
        // The last part: the file is put together and read for what it is, and one that is not what the call said is dropped.
        let Some(mut entry) = self.entries.remove(&key) else { return Err(Refusal::Invalid) };
        entry.bytes = entry.pieces.drain(..).flatten().flatten().collect();
        entry.pieces = Vec::new();
        self.finish(key, entry, part)
    }

    // A whole file has been put together in `entry`: it is sniffed and kept.
    fn finish(&mut self, key: Key, mut entry: Entry, part: &Part<'_>) -> Result<Held, Refusal> {
        match sniff(entry.kind, &entry.bytes) {
            Some(media) => entry.media = media,
            None => return Err(Refusal::Type),
        }
        let held = Held { part: part.part, parts: part.parts, complete: true };
        self.entries.insert(key, entry);
        Ok(held)
    }

    /// Holds a whole file that arrived in one piece (device-host change `host-attach-put`): it is measured and sniffed as parts that make it are, and taken by
    /// [`Self::take`] exactly as those are. A file held under the same id is replaced.
    // The id, the kind, the name and the bytes are one file's own: a struct for them would only be named at its two callers.
    #[allow(clippy::too_many_arguments)]
    pub fn stage_whole(&mut self, runs: &Path, run: &str, attach: &str, kind: Kind, name: &str, bytes: Vec<u8>, now_ms: u64) -> Result<Held, Refusal> {
        self.purge(now_ms);
        if bytes.is_empty() || name.is_empty() {
            return Err(Refusal::Invalid);
        }
        if bytes.len() > kind.max_bytes() {
            return Err(Refusal::TooLarge);
        }
        let key = Key { runs: runs.to_owned(), run: run.to_owned(), attach: attach.to_owned() };
        self.entries.remove(&key);
        self.room(&key, bytes.len())?;
        let media = sniff(kind, &bytes).ok_or(Refusal::Type)?;
        let (total, parts) = (bytes.len(), u32::try_from(bytes.len().div_ceil(PART_BYTES)).unwrap_or(u32::MAX));
        self.entries.insert(key, Entry { kind, name: name.to_owned(), parts, total, each: PART_BYTES, pieces: Vec::new(), bytes, media, since_ms: now_ms });
        Ok(Held { part: parts, parts, complete: true })
    }

    /// Whether a file of `total` bytes under `attach` fits beside what is held and what `inflight` still has coming for the host and for this scope. Asked at the open
    /// of a transfer, so a host that has no room says so before any bytes are sent.
    pub fn fits_whole(&mut self, runs: &Path, run: &str, attach: &str, total: usize, inflight: Inflight, now_ms: u64) -> Result<(), Refusal> {
        self.purge(now_ms);
        let key = Key { runs: runs.to_owned(), run: run.to_owned(), attach: attach.to_owned() };
        // The file this one replaces is not counted against it.
        let replaced = self.entries.get(&key).map_or(0, |entry| entry.total);
        let (mut files, mut run_bytes, mut host_bytes) = (0, 0, 0);
        for (other, entry) in &self.entries {
            host_bytes += entry.total;
            if other.runs == key.runs && other.run == key.run {
                files += 1;
                run_bytes += entry.total;
            }
        }
        let files = files - usize::from(replaced > 0);
        if files >= MAX_PER_RUN || run_bytes - replaced + inflight.run + total > MAX_RUN_BYTES || host_bytes - replaced + inflight.host + total > MAX_HOST_BYTES
        {
            Err(Refusal::TooLarge)
        } else {
            Ok(())
        }
    }

    fn opened(&mut self, runs: &Path, run: &str, attach: &str, by: &Opened<'_>, now_ms: u64) -> bool {
        self.purge(now_ms);
        let key = Key { runs: runs.to_owned(), run: run.to_owned(), attach: attach.to_owned() };
        self.opens.get(&key).is_some_and(|open| open.folder == by.folder && open.link == by.link)
    }

    fn opened_canonical(&mut self, runs: &Path, run: &str, attach: &str, by: &Opened<'_>, now_ms: u64) -> Option<String> {
        self.purge(now_ms);
        let key = Key { runs: runs.to_owned(), run: run.to_owned(), attach: attach.to_owned() };
        self.opens.get(&key).filter(|open| open.folder == by.folder && open.link == by.link).map(|open| open.canonical.clone())
    }

    fn open(&mut self, runs: &Path, run: &str, attach: &str, by: &Opened<'_>, canonical: &str, now_ms: u64) {
        self.opens.insert(
            Key { runs: runs.to_owned(), run: run.to_owned(), attach: attach.to_owned() },
            Open { folder: by.folder.to_owned(), canonical: canonical.to_owned(), link: by.link, since_ms: now_ms },
        );
    }

    fn forget(&mut self, runs: &Path, run: &str, attach: &str) {
        let key = Key { runs: runs.to_owned(), run: run.to_owned(), attach: attach.to_owned() };
        self.entries.remove(&key);
        self.opens.remove(&key);
    }

    fn forget_before(&mut self, link: u64) {
        let gone: Vec<Key> = self.opens.iter().filter(|(_, open)| open.link != link).map(|(key, _)| key.clone()).collect();
        for key in gone {
            self.entries.remove(&key);
            self.opens.remove(&key);
        }
    }

    // Whether a file of `total` bytes fits beside what is held (before it is held).
    fn room(&self, key: &Key, total: usize) -> Result<(), Refusal> {
        let (mut files, mut run_bytes, mut host_bytes) = (0, 0, 0);
        for (other, entry) in &self.entries {
            host_bytes += entry.total;
            if other.runs == key.runs && other.run == key.run {
                files += 1;
                run_bytes += entry.total;
            }
        }
        if files >= MAX_PER_RUN || run_bytes + total > MAX_RUN_BYTES || host_bytes + total > MAX_HOST_BYTES { Err(Refusal::TooLarge) } else { Ok(()) }
    }

    /// Takes the whole files `ids` name for `run`, in the order named. If any is missing, not whole, named twice or held for another run, none is
    /// taken.
    pub fn take(&mut self, runs: &Path, run: &str, ids: &[&str], now_ms: u64) -> Result<Vec<Attached>, Refusal> {
        self.purge(now_ms);
        let keys: Vec<Key> = ids.iter().map(|attach| Key { runs: runs.to_owned(), run: run.to_owned(), attach: (*attach).to_owned() }).collect();
        if keys.is_empty() || keys.iter().enumerate().any(|(at, key)| keys[..at].contains(key)) {
            return Err(Refusal::Invalid);
        }
        if !keys.iter().all(|key| self.entries.get(key).is_some_and(Entry::complete)) {
            return Err(Refusal::Missing);
        }
        for key in &keys {
            self.opens.remove(key);
        }
        Ok(keys
            .iter()
            .filter_map(|key| self.entries.remove(key))
            .map(|entry| Attached { kind: entry.kind, name: entry.name, media: entry.media, bytes: entry.bytes })
            .collect())
    }

    /// Puts whole files back under the ids `take` took them by (`restore`). They were inside the limits when they were held, so they are not measured again.
    pub fn restore(&mut self, runs: &Path, run: &str, ids: &[&str], files: Vec<Attached>, now_ms: u64) {
        for (attach, file) in ids.iter().zip(files) {
            let key = Key { runs: runs.to_owned(), run: run.to_owned(), attach: (*attach).to_owned() };
            let total = file.bytes.len();
            let parts = u32::try_from(total.div_ceil(PART_BYTES)).unwrap_or(u32::MAX);
            self.entries.entry(key).or_insert(Entry {
                kind: file.kind,
                name: file.name,
                parts,
                total,
                each: PART_BYTES,
                pieces: Vec::new(),
                bytes: file.bytes,
                media: file.media,
                since_ms: now_ms,
            });
        }
    }

    // A file that was not finished or taken in time goes.
    fn purge(&mut self, now_ms: u64) {
        self.entries.retain(|_, entry| now_ms.saturating_sub(entry.since_ms) < KEEP_MS);
        self.opens.retain(|_, open| now_ms.saturating_sub(open.since_ms) < KEEP_MS);
    }

    /// How many bytes are held, for the proof of the limits.
    pub fn held_bytes(&self) -> usize {
        self.entries.values().map(Entry::held).sum()
    }
}

// What the first bytes of a whole file say it is, as the kind the call named: the media type of a picture (`Some(Some(..))`), nothing for the
// other kinds (`Some(None)`), or `None` for a file that is not that kind.
fn sniff(kind: Kind, bytes: &[u8]) -> Option<Option<&'static str>> {
    match kind {
        Kind::Image => {
            let media = if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
                "image/png"
            } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
                "image/jpeg"
            } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
                "image/gif"
            } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
                "image/webp"
            } else {
                return None;
            };
            Some(Some(media))
        }
        Kind::Pdf => bytes.starts_with(b"%PDF-").then_some(None),
        Kind::Text => {
            let text = std::str::from_utf8(bytes).ok()?;
            (!text.contains('\0') && !text.trim().is_empty()).then_some(None)
        }
    }
}

/// How long a file written for a session stays on the disk, counted from the moment Sylo wrote it.
pub const KEPT_FOR: Duration = Duration::from_secs(24 * 60 * 60);
/// How often a running host looks for files past `KEPT_FOR` (`Watcher::sweep_kept`).
pub const SWEEP_EVERY: Duration = Duration::from_secs(10 * 60);
/// The folder of Sylo's inside a session's working folder that the files are written to. Its name is used by nothing else of Sylo's (`.sylo` is the
/// maintainers' folder of tokens and keys, `.sylo-code` and the rest are the host's own), so a session working in the home folder gets no file in any of
/// them, and the folder is only ever one that Sylo made for this.
const HIDDEN: &str = ".sylo-attachments";
/// What the `.gitignore` in that folder holds. Sylo removes a `.gitignore` only when it holds exactly this, so a file of the person's is never removed.
pub(crate) const IGNORE: &str = "# Made by Sylo: pictures and files sent to a session, removed after a day.\n*\n";
/// The list of what the keeper wrote and when, in the keeper's own folder.
const LEDGER: &str = "ledger";

/// The place for the pictures and files a message to a session of the person's own carries (`code_session_send` with `attached`). The session's inbox
/// takes words only, so the files are written and the words name them. They are written inside the session's own working folder, in
/// `<folder>/.sylo-attachments/<session>/`, because the person's Claude Code reads a file inside its working folder without asking, and a question it
/// asked at the computer before reading a file elsewhere is one nobody on the phone could answer (measured, see the change's notes). The keeper's own
/// folder holds only the ledger of what was written and when.
///
/// What it holds to:
/// - Every file is written inside `<folder>/.sylo-attachments/<session>/`: the folder is the session's own (the host checked it), the session is a UUID
///   the host checked, the file's name is `<16 random hex>-<name made safe>`, and no part of the person's words or of the file's own name chooses a
///   folder: a name is cut to its last piece and keeps only letters, digits, `_` and `-`.
/// - The folders Sylo makes are `0700` and the files `0600`, made new (`create_new`, `O_NOFOLLOW`): a file or a link that is already there is never
///   written through. Each folder on the way must be a real folder of the person's own (not a link, not somebody else's) or nothing is written; one that
///   was there already is left as it is (its mode is changed only on a folder this write made).
/// - `.sylo-attachments` holds a `.gitignore` of `*`, so none of it is ever committed; it is the only `.gitignore` Sylo makes or removes, and only
///   when it holds exactly what Sylo wrote (an undone write also takes out the start of it, which a disk that stopped part-way leaves).
/// - A write that is refused or fails leaves nothing of its own behind: the folders and the ignore file it made are taken out (only those, only when
///   empty or still Sylo's), and the file it kept before the failure.
/// - Each folder is checked by its path and then used by its path, not walked with folder handles (`openat`): the crate holds no unsafe code
///   (`unsafe_code = "deny"`), and a process that could swap a folder for a link is the person's own user, who can write the folder directly.
/// - A file is removed 24 hours after Sylo wrote it (the time in the ledger, not the file's own times, which a session that edits it would renew), by the
///   host's timer while it runs, by a write, and when the host starts. Only a file of exactly this shape, in folders that are not links, is removed.
#[derive(Debug)]
pub struct Keeper {
    dir: PathBuf,
    /// Who owns `dir`: the folders on the way must be that person's too.
    owner: u32,
    swept: Mutex<Option<SystemTime>>,
    /// Held while the ledger is read or written.
    ledger: Mutex<()>,
    /// Held for the length of a write (`write`), of a removal (`remove`) and of a sweep (`sweep_at`, `sweep_due`, `open`): every call that makes or takes out
    /// a folder or the ignore file. It is not reentrant, so `write` calls the `_unlocked` forms. Taken before `swept` and `ledger`, never after.
    /// It serializes within this host only: two hosts on one computer (a dev build and the installed app) each have their own `Keeper`, and the ignore-file race is
    /// still open between them. An advisory `flock` on `.sylo-attachments`, held for the same spans, would close it; that is a later change.
    writing: Mutex<()>,
}

/// What one `Keeper::write` made, so a write that is refused or fails takes out those and nothing that was there before.
#[derive(Default)]
struct Made {
    /// `<folder>/.sylo-attachments`.
    hidden: bool,
    /// Its `.gitignore`.
    ignore: bool,
    /// `<session>` inside it.
    place: bool,
}

impl Made {
    // Takes out, innermost first, what the write made. A folder goes only when it is empty (`remove_dir`), and the ignore file only when it still holds
    // what Sylo wrote or the start of it (a write the disk stopped part-way), so a thing the person put there since stays. A file kept was taken out
    // already (`Keeper::remove`).
    fn undo(&self, hidden: &Path, session: &str) {
        if self.place {
            let _ = fs::remove_dir(hidden.join(session));
        }
        let ignore = hidden.join(".gitignore");
        if self.ignore && is_part_of_sylos_ignore(&ignore) {
            let _ = fs::remove_file(&ignore);
        }
        if self.hidden {
            let _ = fs::remove_dir(hidden);
        }
    }
}

/// One file a `Keeper` wrote.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Kept {
    pub path: PathBuf,
    pub kind: Kind,
}

/// Why a file was not kept. Nothing the call carried is in it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeepError {
    /// The session is no UUID, or a folder on the way is not a real folder.
    Folder,
    /// The disk did not take a file.
    Write,
}

impl Keeper {
    /// The keeper of `dir`, made (`0700`) if it is not there, with what is past `KEPT_FOR` taken out at once. `None` when `dir` exists and is a link or
    /// not a folder, or cannot be made private (a folder of somebody else's cannot).
    #[cfg(unix)]
    pub fn open(dir: PathBuf) -> Option<Self> {
        use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
        if fs::symlink_metadata(&dir).is_err() {
            fs::DirBuilder::new().recursive(true).mode(0o700).create(&dir).ok()?;
        }
        if !is_real_folder(&dir) {
            return None;
        }
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).ok()?;
        let owner = fs::symlink_metadata(&dir).ok()?.uid();
        let keeper = Self { dir, owner, swept: Mutex::new(None), ledger: Mutex::new(()), writing: Mutex::new(()) };
        keeper.sweep_at(SystemTime::now());
        Some(keeper)
    }

    #[cfg(not(unix))]
    pub fn open(_: PathBuf) -> Option<Self> {
        None
    }

    /// The keeper's own folder (the ledger is in it).
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Writes `files` for `session`, which works in `folder`, and gives their places, in the order of `files`. Either every file is written or none
    /// stays: a write that is refused or fails also takes out the folders and the ignore file it made, and only those (a folder or file that was there
    /// before is not touched).
    #[cfg(unix)]
    pub fn write(&self, folder: &Path, session: &str, files: &[Attached], now: SystemTime) -> Result<Vec<Kept>, KeepError> {
        if !crate::ops::is_session(session) || !folder.is_absolute() || !is_real_folder(&self.dir) || !self.is_own_folder(folder) {
            return Err(KeepError::Folder);
        }
        // One write at a time, so the undo of one never takes the folder or the ignore file out from under another that found them there.
        let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
        self.sweep_if_due_unlocked(now);
        let mut made = Made::default();
        let hidden = folder.join(HIDDEN);
        let written = self.write_in(&hidden, session, files, now, &mut made);
        if written.is_err() {
            made.undo(&hidden, session);
        }
        written
    }

    // `write`, noting in `made` each thing it makes.
    #[cfg(unix)]
    fn write_in(&self, hidden: &Path, session: &str, files: &[Attached], now: SystemTime, made: &mut Made) -> Result<Vec<Kept>, KeepError> {
        use std::os::unix::fs::OpenOptionsExt;
        self.private_folder(hidden, &mut made.hidden)?;
        let ignore = hidden.join(".gitignore");
        match fs::OpenOptions::new().write(true).create_new(true).mode(0o600).custom_flags(super::flags::NOFOLLOW).open(&ignore) {
            Ok(mut out) => {
                made.ignore = true;
                out.write_all(IGNORE.as_bytes()).map_err(|_| KeepError::Write)?;
            }
            // Already there: it must be the file Sylo made, not a link and not a file of the person's that might not keep the files out of a commit.
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                if !is_sylos_ignore(&ignore) {
                    return Err(KeepError::Folder);
                }
            }
            Err(_) => return Err(KeepError::Write),
        }
        let place = hidden.join(session);
        self.private_folder(&place, &mut made.place)?;
        let mut kept: Vec<Kept> = Vec::with_capacity(files.len());
        for file in files {
            let written = random_hex().ok_or(KeepError::Write).and_then(|random| {
                let path = place.join(format!("{random}-{}", safe_name(file)));
                let mut out = fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .mode(0o600)
                    .custom_flags(super::flags::NOFOLLOW)
                    .open(&path)
                    .map_err(|_| KeepError::Write)?;
                kept.push(Kept { path, kind: file.kind });
                out.write_all(&file.bytes).and_then(|()| out.flush()).map_err(|_| KeepError::Write)
            });
            if let Err(error) = written {
                self.remove_unlocked(&kept);
                return Err(error);
            }
        }
        // Without a line in the ledger a file would never be swept: it is not kept.
        if self.record(&kept, now).is_err() {
            self.remove_unlocked(&kept);
            return Err(KeepError::Write);
        }
        Ok(kept)
    }

    #[cfg(not(unix))]
    pub fn write(&self, _: &Path, _: &str, _: &[Attached], _: SystemTime) -> Result<Vec<Kept>, KeepError> {
        Err(KeepError::Folder)
    }

    // Whether `path` is a real folder (not a link) of the person this keeper is for.
    #[cfg(unix)]
    fn is_own_folder(&self, path: &Path) -> bool {
        use std::os::unix::fs::MetadataExt;
        fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir() && meta.uid() == self.owner)
    }

    // A folder of the person's own at `path`: made `0700` if it is not there, refused if it is a link, somebody else's or no folder, and left exactly as
    // it is when it was there already.
    #[cfg(unix)]
    fn private_folder(&self, path: &Path, made: &mut bool) -> Result<(), KeepError> {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        match fs::DirBuilder::new().mode(0o700).create(path) {
            Ok(()) => *made = true,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err(KeepError::Write),
        }
        if !self.is_own_folder(path) {
            return Err(KeepError::Folder);
        }
        if *made {
            fs::set_permissions(path, fs::Permissions::from_mode(0o700)).map_err(|_| KeepError::Write)?;
        }
        Ok(())
    }

    /// Takes the files `kept` out (a message that was not delivered). Waits for a write in hand, so the ignore file never goes while a write has made
    /// its folder.
    pub fn remove(&self, kept: &[Kept]) {
        let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
        self.remove_unlocked(kept);
    }

    // `remove` for a caller that holds `writing`.
    fn remove_unlocked(&self, kept: &[Kept]) {
        for file in kept {
            remove_kept(&file.path);
        }
    }

    // The ledger: a line of JSON for each file, when Sylo wrote it (seconds) and where.
    #[cfg(unix)]
    fn record(&self, kept: &[Kept], now: SystemTime) -> io::Result<()> {
        use std::os::unix::fs::OpenOptionsExt;
        let at = now.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |since| since.as_secs());
        let _lock = self.ledger.lock().unwrap_or_else(PoisonError::into_inner);
        let mut out = fs::OpenOptions::new().append(true).create(true).mode(0o600).custom_flags(super::flags::NOFOLLOW).open(self.dir.join(LEDGER))?;
        let mut lines = String::new();
        for file in kept {
            let path = file.path.to_str().ok_or_else(|| io::Error::from(io::ErrorKind::InvalidData))?;
            lines.push_str(&json!({"at": at, "path": path}).to_string());
            lines.push('\n');
        }
        out.write_all(lines.as_bytes()).and_then(|()| out.flush())
    }

    /// Whether this keeper wrote exactly the file at `path`, less than `KEPT_FOR` before `now` (by the ledger's time, not the file's): the one thing that
    /// makes a path a note names a file the host serves back (`code_session_picture`). A path no line of the ledger names, or one named only by a line past
    /// its day, is none of the keeper's, whatever a message, a peer or a model says.
    pub fn kept(&self, path: &str, now: SystemTime) -> bool {
        let now_secs = now.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |since| since.as_secs());
        let _lock = self.ledger.lock().unwrap_or_else(PoisonError::into_inner);
        let Ok(text) = fs::read_to_string(self.dir.join(LEDGER)) else { return false };
        text.lines().filter_map(|line| serde_json::from_str::<Value>(line).ok()).any(|entry| {
            entry.get("path").and_then(Value::as_str) == Some(path)
                && entry.get("at").and_then(Value::as_u64).is_some_and(|at| now_secs.saturating_sub(at) < KEPT_FOR.as_secs())
        })
    }

    /// Removes every file Sylo wrote more than `KEPT_FOR` before `now` (by the ledger's time, not the file's), and the folders that are left empty. A
    /// link is never followed and a name that is not a file of the shape the keeper writes is left alone.
    pub fn sweep_at(&self, now: SystemTime) {
        let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
        self.sweep_unlocked(now);
    }

    // `sweep_at` for a caller that holds `writing`.
    fn sweep_unlocked(&self, now: SystemTime) {
        *self.swept.lock().unwrap_or_else(PoisonError::into_inner) = Some(now);
        let _lock = self.ledger.lock().unwrap_or_else(PoisonError::into_inner);
        let ledger = self.dir.join(LEDGER);
        let Ok(text) = fs::read_to_string(&ledger) else { return };
        let now_secs = now.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |since| since.as_secs());
        let (mut keep, mut changed) = (String::new(), false);
        for line in text.lines() {
            let entry = serde_json::from_str::<Value>(line).ok().and_then(|v| Some((v.get("at")?.as_u64()?, PathBuf::from(v.get("path")?.as_str()?))));
            match entry {
                Some((at, path)) if now_secs.saturating_sub(at) >= KEPT_FOR.as_secs() => {
                    remove_kept(&path);
                    changed = true;
                }
                Some(_) => {
                    keep.push_str(line);
                    keep.push('\n');
                }
                None => changed = true,
            }
        }
        if changed {
            self.rewrite(&ledger, &keep);
        }
    }

    // The ledger as `text`, through a file made new and renamed over it.
    #[cfg(unix)]
    fn rewrite(&self, ledger: &Path, text: &str) {
        use std::os::unix::fs::OpenOptionsExt;
        if text.is_empty() {
            let _ = fs::remove_file(ledger);
            return;
        }
        let tmp = self.dir.join(format!("{LEDGER}.new"));
        let _ = fs::remove_file(&tmp);
        let written = fs::OpenOptions::new().write(true).create_new(true).mode(0o600).custom_flags(super::flags::NOFOLLOW).open(&tmp).and_then(|mut out| {
            out.write_all(text.as_bytes())?;
            out.flush()
        });
        if written.is_ok() && fs::rename(&tmp, ledger).is_err() {
            let _ = fs::remove_file(&tmp);
        }
    }

    #[cfg(not(unix))]
    fn rewrite(&self, _: &Path, _: &str) {}

    /// Looks for what is past `KEPT_FOR` if `SWEEP_EVERY` has passed since the last look.
    pub fn sweep_due(&self, now: SystemTime) {
        let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
        self.sweep_if_due_unlocked(now);
    }

    // `sweep_due` for a caller that holds `writing`.
    fn sweep_if_due_unlocked(&self, now: SystemTime) {
        let last = *self.swept.lock().unwrap_or_else(PoisonError::into_inner);
        if last.is_none_or(|last| now.duration_since(last).is_ok_and(|since| since >= SWEEP_EVERY)) {
            self.sweep_unlocked(now);
        }
    }
}

// Removes the file at `path` if it is one the keeper wrote: `<folder>/.sylo-attachments/<session>/<16 hex>-<name>`, a regular file, in folders that
// are not links; then the folders that are left empty, and the `.gitignore` Sylo made once nothing else is in `.sylo-attachments`.
fn remove_kept(path: &Path) {
    let Some(session) = path.parent() else { return };
    let Some(hidden) = session.parent() else { return };
    let file_name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default();
    let made = file_name.split_once('-').is_some_and(|(random, rest)| random.len() == 16 && random.bytes().all(|b| b.is_ascii_hexdigit()) && !rest.is_empty());
    let shaped = made
        && session.file_name().and_then(|name| name.to_str()).is_some_and(crate::ops::is_session)
        && hidden.file_name().and_then(|name| name.to_str()) == Some(HIDDEN)
        && [session, hidden].iter().all(|folder| is_real_folder(folder));
    if !shaped {
        return;
    }
    if fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file()) {
        let _ = fs::remove_file(path);
    }
    // Each fails while something is left, which is the point.
    if fs::remove_dir(session).is_ok() {
        let ignore = hidden.join(".gitignore");
        let alone = fs::read_dir(hidden).is_ok_and(|entries| entries.flatten().all(|entry| entry.file_name() == ".gitignore"));
        // Only the file Sylo made: a `.gitignore` of the person's stays, and so does the folder it is in.
        if alone && is_sylos_ignore(&ignore) {
            let _ = fs::remove_file(&ignore);
        }
        let _ = fs::remove_dir(hidden);
    }
}

// Whether `path` is a regular file (not a link) that holds exactly what Sylo writes as its `.gitignore`.
fn is_sylos_ignore(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file()) && fs::read_to_string(path).is_ok_and(|text| text == IGNORE)
}

// Whether `path` is a regular file (not a link) that holds exactly what Sylo writes as its `.gitignore`, or the start of it: a write the disk stopped
// part-way leaves that, and only Sylo writes it.
fn is_part_of_sylos_ignore(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file()) && fs::read_to_string(path).is_ok_and(|text| IGNORE.starts_with(&text))
}

/// Whether `path` is a real folder, not a link.
fn is_real_folder(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
}

fn random_hex() -> Option<String> {
    let mut random = [0_u8; 8];
    File::open("/dev/urandom").and_then(|mut file| file.read_exact(&mut random)).ok()?;
    Some(random.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// The name a file is written under, made from the name it came with and what its bytes are: letters, digits, `_` and `-` only in the name, no
/// separator, no dot at its start, at most 60 characters of name and a short extension that its kind decides (a picture's from its bytes, a PDF's
/// `pdf`, a file of words keeps its own short extension or gets `txt`).
pub fn safe_name(file: &Attached) -> String {
    // The last piece of a path written in either style: nothing before a separator counts.
    let base = file.name.rsplit(['/', '\\']).next().unwrap_or_default();
    let (stem, ext) = match base.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, ext),
        _ => (base, ""),
    };
    let stem: String =
        stem.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' }).take(60).collect::<String>().trim_matches('_').to_owned();
    let stem = if stem.is_empty() {
        match file.kind {
            Kind::Image => "picture",
            Kind::Pdf => "document",
            Kind::Text => "file",
        }
        .to_owned()
    } else {
        stem
    };
    let ext = match file.kind {
        Kind::Image => match file.media {
            Some("image/jpeg") => "jpg",
            Some("image/gif") => "gif",
            Some("image/webp") => "webp",
            _ => "png",
        }
        .to_owned(),
        Kind::Pdf => "pdf".to_owned(),
        Kind::Text => {
            let kept: String = ext.chars().filter(char::is_ascii_alphanumeric).take(8).collect();
            if kept.is_empty() { String::from("txt") } else { kept.to_ascii_lowercase() }
        }
    };
    format!("{stem}.{ext}")
}

/// The sentence that opens the note after a message's own words (see [`words`]).
const NOTE_LEAD: &str = "\n\nThe person attached these in Sylo. They are saved on this computer, so read them if they help:";

/// The words that follow a message's own, naming the files written for it, one to a line.
pub fn words(kept: &[Kept]) -> String {
    let mut text = String::from(NOTE_LEAD);
    for file in kept {
        let what = match file.kind {
            Kind::Image => "picture",
            Kind::Pdf => "PDF",
            Kind::Text => "file",
        };
        text.push_str(&format!("\n- {} ({what})", file.path.display()));
    }
    text
}

/// A message's own words without the note [`words`] put after them, how many pictures and how many other files the note named, and the path of each
/// picture line (which `pictures::list` lists). The note is
/// said to the receiving program, not by the person, and holds this computer's paths: from its first sentence to the end it is cut, even when a
/// line of it is not exactly the form `words` writes (a name with a line break in it), and then it counts only the lines that are. Text that has
/// no such sentence at its start or after a blank line is returned as it is.
pub(super) fn without_note(text: &str) -> (&str, usize, usize, Vec<String>) {
    // After a blank line, or at the very start (the words before it were trimmed away or were none).
    let lead = NOTE_LEAD.trim_start();
    let (at, after) = match (text.find(NOTE_LEAD), text.starts_with(lead)) {
        (Some(at), _) => (at, at + NOTE_LEAD.len()),
        (None, true) => (0, lead.len()),
        (None, false) => return (text, 0, 0, Vec::new()),
    };
    let (mut pictures, mut files, mut paths) = (0, 0, Vec::new());
    for line in text[after..].lines() {
        let Some(item) = line.strip_prefix("- ") else { continue };
        if let Some(path) = item.strip_suffix(" (picture)") {
            pictures += 1;
            if path.starts_with('/') {
                paths.push(path.to_owned());
            }
        } else if item.ends_with(" (PDF)") || item.ends_with(" (file)") {
            files += 1;
        }
    }
    (text[..at].trim(), pictures, files, paths)
}

/// The paths a message's note lists with `suffix` (`- <path> (file)`), in order, each one a keeper's file: absolute, no `.` or `..` part, of the shape
/// `<folder>/.sylo-attachments/<session>/<16 hex>-<name>`. Nothing else is named: a line of the person's words that looks like one is not a file of the keeper's.
fn note_listed(text: &str, suffix: &str) -> Vec<String> {
    let lead = NOTE_LEAD.trim_start();
    let after = match (text.find(NOTE_LEAD), text.starts_with(lead)) {
        (Some(at), _) => at + NOTE_LEAD.len(),
        (None, true) => lead.len(),
        (None, false) => return Vec::new(),
    };
    text[after..]
        .lines()
        .filter_map(|line| line.strip_prefix("- ")?.strip_suffix(suffix))
        .filter(|path| kept_shape(path).is_some())
        .map(str::to_owned)
        .collect()
}

/// The text files a message's note lists, in order.
pub(super) fn note_files(text: &str) -> Vec<String> {
    note_listed(text, " (file)")
}

/// The pictures a message's note lists, in order.
pub(crate) fn note_pictures(text: &str) -> Vec<String> {
    note_listed(text, " (picture)")
}

/// The folder, session and file name when `path` is where the keeper writes a file: `<folder>/.sylo-attachments/<session>/<16 hex>-<name>`.
pub(crate) fn kept_shape(path: &str) -> Option<(&str, &str, &str)> {
    if !path.starts_with('/') || path.contains('\0') || path.split('/').skip(1).any(|part| part.is_empty() || part == "." || part == "..") {
        return None;
    }
    let (rest, name) = path.rsplit_once('/')?;
    let (rest, session) = rest.rsplit_once('/')?;
    let folder = rest.strip_suffix(&format!("/{HIDDEN}"))?;
    let (random, shown) = name.split_once('-')?;
    let ok = random.len() == 16 && random.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) && !shown.is_empty();
    (ok && crate::ops::is_session(session)).then_some((folder, session, name))
}

/// The name a kept file is drawn under: its name without the random front.
pub(crate) fn kept_title(name: &str) -> &str {
    name.split_once('-').map_or(name, |(_, shown)| shown)
}

#[cfg(test)]
mod tests {
    use super::{
        Attached, Held, Inflight, KEEP_MS, KEPT_FOR, KeepError, Keeper, Kept, Kind, MAX_HOST_BYTES, MAX_PER_RUN, MAX_RUN_BYTES, Opened, PART_BYTES, Part,
        Refusal, SCOPED, Stage, WIDE_PART_BYTES, base64, claim, hold, restore, safe_name, words,
    };
    use crate::b64u;
    use std::path::Path;

    const RUNS: &str = "/runs";
    const A: &str = "r0000000000000001";
    const B: &str = "r0000000000000002";

    fn png(size: usize) -> Vec<u8> {
        let mut bytes = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
        bytes.resize(size, 7);
        bytes
    }

    // The parts of `bytes` as a call carries them: (part, data).
    fn pieces(bytes: &[u8]) -> Vec<String> {
        bytes.chunks(PART_BYTES).map(b64u::encode).collect()
    }

    fn part<'a>(attach: &'a str, kind: &'a str, name: &'a str, at: u32, total: usize, data: &'a str) -> Part<'a> {
        Part { attach, kind, name, part: at, parts: total.div_ceil(PART_BYTES) as u32, total, each: PART_BYTES, data }
    }

    // All the parts of a file of `kind`, in order; the answer of the last.
    fn put(stage: &mut Stage, run: &str, attach: &str, kind: &str, name: &str, bytes: &[u8], now: u64) -> Result<Held, Refusal> {
        let data = pieces(bytes);
        let mut last = Err(Refusal::Invalid);
        for (at, piece) in data.iter().enumerate() {
            last = stage.stage(Path::new(RUNS), run, &part(attach, kind, name, at as u32 + 1, bytes.len(), piece), now);
            last?;
        }
        last
    }

    // `wide_parts_assemble`: 2 MiB in 65536-byte parts, in any order, is the same bytes; one file names one width; the count and the length of a part are the width's.
    #[test]
    fn wide_parts_assemble() {
        let bytes = png(2 * 1024 * 1024);
        fn wide(at: u32, data: &str, total: usize, each: usize) -> Part<'_> {
            Part { attach: "w1", kind: "image", name: "w.png", part: at, parts: total.div_ceil(each) as u32, total, each, data }
        }
        let data: Vec<String> = bytes.chunks(WIDE_PART_BYTES).map(b64u::encode).collect();
        assert_eq!(data.len(), 32);
        assert!(data.iter().all(|piece| piece.len() <= 87_382), "a part is at most 87382 characters, so a call stays under a frame");
        let mut stage = Stage::default();
        let order: Vec<usize> = (0..32).rev().collect();
        let mut done = None;
        for at in order {
            done = Some(stage.stage(Path::new(RUNS), A, &wide(at as u32 + 1, &data[at], bytes.len(), WIDE_PART_BYTES), 1).expect("a part is held"));
        }
        assert!(done.is_some_and(|held| held.complete));
        let taken = stage.take(Path::new(RUNS), A, &["w1"], 2).expect("the file");
        assert!(taken[0].bytes == bytes, "the same bytes, whatever order the parts came in");
        // one file, one width: a part of another width is refused, in either order
        let small = [png(WIDE_PART_BYTES + 10), png(WIDE_PART_BYTES + 10)];
        let (wide_first, narrow_after) = (b64u::encode(&small[0][..WIDE_PART_BYTES]), b64u::encode(&small[1][..PART_BYTES]));
        let mut stage = Stage::default();
        stage.stage(Path::new(RUNS), A, &wide(1, &wide_first, small[0].len(), WIDE_PART_BYTES), 1).expect("the first part");
        let mixed = Part { each: PART_BYTES, data: &narrow_after, part: 2, parts: 2, total: small[0].len(), ..wide(2, "", 0, 1) };
        assert_eq!(stage.stage(Path::new(RUNS), A, &mixed, 1), Err(Refusal::Invalid), "a part that names the other width");
        // a width that is neither, a count that is not the width's, and a part longer than the width
        let odd = [1_000, 32_768, 65_537, 0];
        for each in odd {
            let call = Part { each, ..wide(1, &wide_first, small[0].len(), WIDE_PART_BYTES) };
            assert_eq!(Stage::default().stage(Path::new(RUNS), B, &call, 1), Err(Refusal::Invalid), "each {each}");
        }
        let wrong_count = Part { parts: 3, ..wide(1, &wide_first, small[0].len(), WIDE_PART_BYTES) };
        assert_eq!(Stage::default().stage(Path::new(RUNS), B, &wrong_count, 1), Err(Refusal::Invalid), "parts is the total over the width");
        let long = b64u::encode(&small[0][..WIDE_PART_BYTES + 1]);
        assert_eq!(
            Stage::default().stage(Path::new(RUNS), B, &wide(1, &long, small[0].len(), WIDE_PART_BYTES), 1),
            Err(Refusal::Invalid),
            "a part longer than the width is refused by its decoded length"
        );
    }

    #[test]
    fn standard_base64_pads_like_the_reference() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foob"), "Zm9vYg==");
        assert_eq!(base64(&[0xfb, 0xff, 0xfe]), "+//+", "the standard alphabet, not the url one");
    }

    #[test]
    fn parts_in_order_make_a_file_that_a_take_removes() {
        let mut stage = Stage::default();
        let bytes = png(PART_BYTES * 2 + 100);
        let held = put(&mut stage, A, "pic1", "image", "a.png", &bytes, 1).expect("whole");
        assert_eq!(held, Held { part: 3, parts: 3, complete: true });
        let taken = stage.take(Path::new(RUNS), A, &["pic1"], 2).expect("taken");
        assert_eq!(taken.len(), 1);
        assert_eq!((taken[0].kind, taken[0].media, taken[0].name.as_str()), (Kind::Image, Some("image/png"), "a.png"));
        assert_eq!(taken[0].bytes, bytes, "every byte, in order");
        assert_eq!(stage.held_bytes(), 0, "a take removes the file");
        assert!(stage.take(Path::new(RUNS), A, &["pic1"], 3).is_err(), "and it is taken once");
    }

    #[test]
    fn parts_come_in_any_order_and_the_file_is_whole_when_every_one_is_held() {
        let mut stage = Stage::default();
        let bytes = png(PART_BYTES * 3);
        let data = pieces(&bytes);
        let call = |stage: &mut Stage, at: usize| stage.stage(Path::new(RUNS), A, &part("p", "image", "a.png", at as u32, bytes.len(), &data[at - 1]), 1);
        assert_eq!(call(&mut stage, 2), Ok(Held { part: 2, parts: 3, complete: false }), "no first part yet");
        assert_eq!(call(&mut stage, 3), Ok(Held { part: 3, parts: 3, complete: false }), "a part skipped");
        assert_eq!(stage.take(Path::new(RUNS), A, &["p"], 1), Err(Refusal::Missing), "not whole");
        assert_eq!(call(&mut stage, 1), Ok(Held { part: 1, parts: 3, complete: true }));
        assert_eq!(stage.take(Path::new(RUNS), A, &["p"], 1).expect("taken")[0].bytes, bytes, "put together in order");
        // A part held again with other bytes is refused.
        assert!(call(&mut stage, 2).is_ok());
        let other = pieces(&png(PART_BYTES * 3).iter().map(|byte| byte ^ 1).collect::<Vec<u8>>());
        assert_eq!(stage.stage(Path::new(RUNS), A, &part("p", "image", "a.png", 2, bytes.len(), &other[1]), 1), Err(Refusal::Invalid));
        // A part 0, or past the parts, is no part.
        assert_eq!(stage.stage(Path::new(RUNS), A, &part("q", "image", "a.png", 0, bytes.len(), &data[0]), 1), Err(Refusal::Invalid));
        let mut over = part("q", "image", "a.png", 4, bytes.len(), &data[0]);
        over.part = 4;
        assert_eq!(stage.stage(Path::new(RUNS), A, &over, 1), Err(Refusal::Invalid));
    }

    #[test]
    fn a_part_of_the_wrong_size_or_bad_base64url_is_refused_by_the_bytes_it_decodes_to() {
        let mut stage = Stage::default();
        let bytes = png(PART_BYTES * 2 + 10);
        let data = pieces(&bytes);
        // A part that decodes to less, or more, than 14250 bytes in the middle.
        let short = b64u::encode(&bytes[..PART_BYTES - 3]);
        assert_eq!(stage.stage(Path::new(RUNS), A, &part("p", "image", "a.png", 1, bytes.len(), &short), 1), Err(Refusal::Invalid));
        let long = b64u::encode(&bytes[..PART_BYTES + 3]);
        assert_eq!(stage.stage(Path::new(RUNS), A, &part("p", "image", "a.png", 1, bytes.len(), &long), 1), Err(Refusal::Invalid));
        // Characters that are not base64url, padding, and a last character with bits that should be zero.
        for bad in ["AAAA====", "AA+/", "AA AA", "A", "AAB"] {
            assert_eq!(stage.stage(Path::new(RUNS), A, &part("p", "image", "a.png", 1, bytes.len(), bad), 1), Err(Refusal::Invalid), "{bad}");
        }
        assert!(stage.stage(Path::new(RUNS), A, &part("p", "image", "a.png", 1, bytes.len(), &data[0]), 1).is_ok());
        assert!(stage.stage(Path::new(RUNS), A, &part("p", "image", "a.png", 2, bytes.len(), &data[1]), 1).is_ok());
        // The last part decodes to what is left, not to a full part.
        let full = b64u::encode(&bytes[..PART_BYTES]);
        assert_eq!(stage.stage(Path::new(RUNS), A, &part("p", "image", "a.png", 3, bytes.len(), &full), 1), Err(Refusal::Invalid));
        assert!(stage.stage(Path::new(RUNS), A, &part("p", "image", "a.png", 3, bytes.len(), &data[2]), 1).is_ok());
    }

    #[test]
    fn parts_must_be_the_number_the_total_makes_and_the_same_in_every_part() {
        let mut stage = Stage::default();
        let bytes = png(PART_BYTES * 2);
        let data = pieces(&bytes);
        let mut lying = part("p", "image", "a.png", 1, bytes.len(), &data[0]);
        lying.parts = 3;
        assert_eq!(stage.stage(Path::new(RUNS), A, &lying, 1), Err(Refusal::Invalid), "3 parts of 28500 bytes");
        lying.parts = 1;
        assert_eq!(stage.stage(Path::new(RUNS), A, &lying, 1), Err(Refusal::Invalid), "1 part of 28500 bytes");
        assert!(stage.stage(Path::new(RUNS), A, &part("p", "image", "a.png", 1, bytes.len(), &data[0]), 1).is_ok());
        for (kind, name, total) in [("pdf", "a.png", bytes.len()), ("image", "b.png", bytes.len()), ("image", "a.png", bytes.len() - 1)] {
            let mut next = part("p", kind, name, 2, total, &data[1]);
            next.parts = 2;
            assert_eq!(stage.stage(Path::new(RUNS), A, &next, 1), Err(Refusal::Invalid), "{kind} {name} {total}");
        }
        assert!(stage.stage(Path::new(RUNS), A, &part("p", "image", "a.png", 2, bytes.len(), &data[1]), 1).is_ok());
    }

    #[test]
    fn the_first_part_starts_again_and_the_same_part_twice_is_held_once() {
        let mut stage = Stage::default();
        let first = png(PART_BYTES * 2);
        let mut second = png(PART_BYTES * 2);
        second[10..].fill(9);
        let data = pieces(&first);
        assert!(stage.stage(Path::new(RUNS), A, &part("p", "image", "a.png", 1, first.len(), &data[0]), 1).is_ok());
        let again = stage.stage(Path::new(RUNS), A, &part("p", "image", "a.png", 1, first.len(), &data[0]), 1);
        assert_eq!(again, Ok(Held { part: 1, parts: 2, complete: false }), "the part just taken, again, is held once");
        assert_eq!(stage.held_bytes(), PART_BYTES);
        // A different file under the same id, begun again, replaces the half-done one.
        put(&mut stage, A, "p", "image", "b.png", &second, 1).expect("whole");
        assert_eq!(stage.held_bytes(), second.len());
        let taken = stage.take(Path::new(RUNS), A, &["p"], 2).expect("taken");
        assert_eq!((taken[0].name.as_str(), &taken[0].bytes), ("b.png", &second));
        // A retry of the last part after the file is whole is held once too, and a different part 2 is not.
        put(&mut stage, A, "q", "image", "a.png", &first, 3).expect("whole");
        let retry = stage.stage(Path::new(RUNS), A, &part("q", "image", "a.png", 2, first.len(), &data[1]), 3);
        assert_eq!(retry, Ok(Held { part: 2, parts: 2, complete: true }));
        let other = pieces(&second);
        assert_eq!(stage.stage(Path::new(RUNS), A, &part("q", "image", "a.png", 2, first.len(), &other[1]), 3), Err(Refusal::Invalid));
    }

    #[test]
    fn each_kind_is_read_for_what_it_is_and_a_mismatch_drops_the_file() {
        let mut stage = Stage::default();
        let jpeg = [&[0xff, 0xd8, 0xff, 0xe0][..], &[1; 40][..]].concat();
        let gif87 = [&b"GIF87a"[..], &[1; 40][..]].concat();
        let gif89 = [&b"GIF89a"[..], &[1; 40][..]].concat();
        let webp = [&b"RIFF"[..], &[1, 2, 3, 4][..], &b"WEBP"[..], &[1; 40][..]].concat();
        for (bytes, media) in [(png(60), "image/png"), (jpeg, "image/jpeg"), (gif87, "image/gif"), (gif89, "image/gif"), (webp, "image/webp")] {
            put(&mut stage, A, "i", "image", "a", &bytes, 1).expect("a picture");
            let taken = stage.take(Path::new(RUNS), A, &["i"], 1).expect("taken");
            assert_eq!(taken[0].media, Some(media));
        }
        let pdf = [&b"%PDF-1.7\n"[..], &[b'x'; 30][..]].concat();
        put(&mut stage, A, "d", "pdf", "a.pdf", &pdf, 1).expect("a pdf");
        assert_eq!(stage.take(Path::new(RUNS), A, &["d"], 1).expect("taken")[0].media, None);
        put(&mut stage, A, "t", "text", "a.txt", "hello \u{e9}\n".as_bytes(), 1).expect("text");
        assert!(stage.take(Path::new(RUNS), A, &["t"], 1).is_ok());
        // Each kind refuses what the others are, and what none is, with `type` and nothing held.
        let wrong: [(&str, Vec<u8>); 12] = [
            ("image", pdf.clone()),
            ("image", b"hello".to_vec()),
            ("image", b"RIFF\0\0\0\0WAVE12345".to_vec()),
            ("image", vec![0x89, b'P', b'N', b'G']),
            ("image", b"GIF90a123".to_vec()),
            ("pdf", png(60)),
            ("pdf", b"%PDF".to_vec()),
            ("pdf", b"hello %PDF-".to_vec()),
            ("text", vec![0xff, 0xfe, 0xfd]),
            ("text", b"a\0b".to_vec()),
            ("text", b" \n\t ".to_vec()),
            ("text", b"\xe2\x82".to_vec()),
        ];
        for (kind, bytes) in wrong {
            assert_eq!(put(&mut stage, A, "w", kind, "a", &bytes, 1), Err(Refusal::Type), "{kind} {bytes:?}");
            assert_eq!(stage.held_bytes(), 0, "a file that is not what it says is dropped");
        }
        assert_eq!(Refusal::Type.detail(), Some("type"));
        assert_eq!(Refusal::Type.code(), crate::ops::Code::InvalidArgs);
    }

    #[test]
    fn a_file_over_its_kinds_limit_is_too_large_before_a_byte_is_held() {
        let mut stage = Stage::default();
        for (kind, limit) in [("image", 2usize * 1024 * 1024), ("pdf", 4 * 1024 * 1024), ("text", 1024 * 1024)] {
            let over = limit + 1;
            let first = b64u::encode(&vec![0u8; PART_BYTES]);
            let call = Part { attach: "big", kind, name: "a", part: 1, parts: over.div_ceil(PART_BYTES) as u32, total: over, each: PART_BYTES, data: &first };
            assert_eq!(stage.stage(Path::new(RUNS), A, &call, 1), Err(Refusal::TooLarge), "{kind}");
            assert_eq!(stage.held_bytes(), 0);
        }
        // At the limit it goes ahead.
        let at: usize = 1024 * 1024;
        let first = b64u::encode(&vec![b'a'; PART_BYTES]);
        let call = Part { attach: "ok", kind: "text", name: "a", part: 1, parts: at.div_ceil(PART_BYTES) as u32, total: at, each: PART_BYTES, data: &first };
        assert!(stage.stage(Path::new(RUNS), A, &call, 1).is_ok());
    }

    #[test]
    fn a_run_holds_eight_files_and_eight_mib_and_the_host_twenty_four() {
        let mut stage = Stage::default();
        let small = png(100);
        for attach in ["a", "b", "c", "d", "e", "f", "g", "h"] {
            put(&mut stage, A, attach, "image", "x", &small, 1).expect("held");
        }
        assert_eq!(MAX_PER_RUN, 8);
        assert_eq!(put(&mut stage, A, "i", "image", "x", &small, 1), Err(Refusal::TooLarge), "a ninth file");
        put(&mut stage, A, "a", "image", "y", &small, 1).expect("a file begun again is not a ninth");
        put(&mut stage, B, "a", "image", "x", &small, 1).expect("another run has its own eight");
        // Eight MiB for a run, by the bytes alone: two PDFs of 4 MiB are 8 MiB, and a third file of a few bytes is over.
        let mut stage = Stage::default();
        let pdf = |size: usize| {
            let mut bytes = b"%PDF-1.4\n".to_vec();
            bytes.resize(size, b'x');
            bytes
        };
        put(&mut stage, A, "a", "pdf", "x", &pdf(4 * 1024 * 1024), 1).expect("held");
        put(&mut stage, A, "b", "pdf", "x", &pdf(4 * 1024 * 1024), 1).expect("held");
        assert_eq!(stage.held_bytes(), MAX_RUN_BYTES);
        assert_eq!(put(&mut stage, A, "c", "pdf", "x", &pdf(20), 1), Err(Refusal::TooLarge), "past 8 MiB for the run");
        put(&mut stage, B, "c", "pdf", "x", &pdf(20), 1).expect("another run is not the run");
        stage.take(Path::new(RUNS), A, &["b"], 1).expect("taken");
        put(&mut stage, A, "c", "pdf", "x", &pdf(20), 1).expect("room again");
        let big = png(2 * 1024 * 1024);
        // The host: three runs of 8 MiB are 24 MiB, and a fourth run has no room for a byte.
        let mut stage = Stage::default();
        let runs = ["r0000000000000011", "r0000000000000012", "r0000000000000013", "r0000000000000014"];
        for run in &runs[..3] {
            for attach in ["a", "b", "c", "d"] {
                put(&mut stage, run, attach, "image", "x", &big, 1).expect("held");
            }
        }
        assert_eq!(stage.held_bytes(), MAX_HOST_BYTES);
        assert_eq!(put(&mut stage, runs[3], "a", "image", "x", &small, 1), Err(Refusal::TooLarge), "past 24 MiB for the host");
        // A file that is taken gives its room back.
        stage.take(Path::new(RUNS), runs[0], &["a"], 2).expect("taken");
        put(&mut stage, runs[3], "a", "image", "x", &small, 3).expect("room again");
    }

    #[test]
    fn a_file_not_whole_or_taken_in_ten_minutes_is_dropped_by_the_next_call() {
        let mut stage = Stage::default();
        let bytes = png(PART_BYTES * 2);
        let data = pieces(&bytes);
        stage.stage(Path::new(RUNS), A, &part("half", "image", "a", 1, bytes.len(), &data[0]), 1_000).expect("held");
        put(&mut stage, A, "whole", "image", "a", &png(100), 1_000).expect("held");
        // Just inside the time, both are there; the next part of the half one goes in.
        assert!(stage.stage(Path::new(RUNS), A, &part("half", "image", "a", 2, bytes.len(), &data[1]), 1_000 + KEEP_MS - 1).is_ok());
        put(&mut stage, A, "late", "image", "a", &png(100), 1_000 + KEEP_MS - 1).expect("held");
        // A moment later the two of the first call are gone, whether whole or not, and the later one is not.
        let gone = stage.take(Path::new(RUNS), A, &["half", "whole"], 1_000 + KEEP_MS);
        assert_eq!(gone, Err(Refusal::Missing));
        assert_eq!(stage.take(Path::new(RUNS), A, &["half"], 1_000 + KEEP_MS), Err(Refusal::Missing));
        assert_eq!(stage.held_bytes(), 100, "only the later file is held");
        assert!(stage.take(Path::new(RUNS), A, &["late"], 1_000 + KEEP_MS).is_ok());
        // An expired half file is not continued: the part that comes late begins a file of its own, which is never whole.
        stage.stage(Path::new(RUNS), A, &part("h2", "image", "a", 1, bytes.len(), &data[0]), 0).expect("held");
        assert_eq!(
            stage.stage(Path::new(RUNS), A, &part("h2", "image", "a", 2, bytes.len(), &data[1]), KEEP_MS),
            Ok(Held { part: 2, parts: 2, complete: false })
        );
    }

    #[test]
    fn a_take_is_all_or_none_and_in_the_order_named() {
        let mut stage = Stage::default();
        let bytes = png(PART_BYTES * 2);
        let data = pieces(&bytes);
        put(&mut stage, A, "one", "image", "1.png", &png(50), 1).expect("held");
        put(&mut stage, A, "two", "text", "2.txt", b"two", 1).expect("held");
        stage.stage(Path::new(RUNS), A, &part("half", "image", "3.png", 1, bytes.len(), &data[0]), 1).expect("held");
        for ids in [&["one", "missing"][..], &["one", "half"]] {
            assert_eq!(stage.take(Path::new(RUNS), A, ids, 2), Err(Refusal::Missing), "{ids:?}");
        }
        for ids in [&["one", "one"][..], &[]] {
            assert_eq!(stage.take(Path::new(RUNS), A, ids, 2), Err(Refusal::Invalid), "{ids:?}");
        }
        assert_eq!(stage.take(Path::new(RUNS), A, &["one", "two"], 3).map(|taken| taken.len()), Ok(2), "nothing was consumed by the refusals");
        put(&mut stage, A, "one", "image", "1.png", &png(50), 4).expect("held");
        put(&mut stage, A, "two", "text", "2.txt", b"two", 4).expect("held");
        let taken = stage.take(Path::new(RUNS), A, &["two", "one"], 5).expect("taken");
        assert_eq!(taken.iter().map(|file| file.name.as_str()).collect::<Vec<_>>(), ["2.txt", "1.png"], "in the order named");
    }

    #[test]
    fn a_file_is_taken_by_its_own_run_and_runs_folder_alone() {
        let mut stage = Stage::default();
        put(&mut stage, A, "mine", "text", "a.txt", b"mine", 1).expect("held");
        assert_eq!(stage.take(Path::new(RUNS), B, &["mine"], 2), Err(Refusal::Missing), "another run");
        assert_eq!(stage.take(Path::new("/elsewhere"), A, &["mine"], 2), Err(Refusal::Missing), "another runs folder");
        assert!(stage.stage(Path::new(RUNS), B, &part("mine", "text", "a.txt", 2, PART_BYTES * 2, "AAAA"), 2).is_err(), "nor continued by another run");
        assert!(stage.take(Path::new(RUNS), A, &["mine"], 3).is_ok());
    }

    #[test]
    fn the_blocks_have_the_shape_the_program_reads() {
        let image = Attached { kind: Kind::Image, name: "a.png".into(), media: Some("image/png"), bytes: vec![0x89, b'P', b'N', b'G', 0, 1] };
        assert_eq!(
            image.block(),
            serde_json::json!({"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "iVBORwAB"}}),
            "six bytes: no padding needed"
        );
        let pdf = Attached { kind: Kind::Pdf, name: "a.pdf".into(), media: None, bytes: b"%PDF-1".to_vec() };
        assert_eq!(pdf.block(), serde_json::json!({"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": "JVBERi0x"}}));
        let padded = Attached { kind: Kind::Pdf, name: "a.pdf".into(), media: None, bytes: b"%PDF-".to_vec() };
        assert_eq!(padded.block()["source"]["data"], "JVBERi0=", "standard base64 pads");
        let text = Attached { kind: Kind::Text, name: "notes.md".into(), media: None, bytes: "line one\nline two".as_bytes().to_vec() };
        assert_eq!(text.block(), serde_json::json!({"type": "text", "text": "[attached file: notes.md]\nline one\nline two\n"}));
        assert!(!format!("{image:?}").contains("iVBOR") && !format!("{image:?}").contains("137"), "no byte in a debug line: {image:?}");
    }

    fn file(kind: Kind, name: &str, media: Option<&'static str>, bytes: &[u8]) -> Attached {
        Attached { kind, name: name.to_owned(), media, bytes: bytes.to_vec() }
    }

    const SESSION: &str = "11111111-2222-4333-8444-555555555555";

    fn folder(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("sylo-keeper-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn a_name_is_made_safe_whatever_it_holds() {
        let png = |name: &str| safe_name(&file(Kind::Image, name, Some("image/png"), b""));
        assert_eq!(png("shot.png"), "shot.png");
        assert_eq!(png("../../etc/passwd"), "passwd.png", "only the last piece of a path");
        assert_eq!(png("..\\..\\windows\\system32\\x.exe"), "x.png", "a backslash is a separator too, and a picture is named for what its bytes are");
        assert_eq!(png(".hidden"), ".hidden".trim_start_matches('.').to_owned() + ".png", "no dot at the start");
        assert_eq!(png("a b\tc\nd;rm -rf $HOME.png"), "a_b_c_d_rm_-rf__HOME.png");
        assert_eq!(png(""), "picture.png");
        assert_eq!(png("..."), "picture.png");
        assert_eq!(png(&"x".repeat(500)).len(), 64, "a long name is cut");
        assert_eq!(safe_name(&file(Kind::Image, "p", Some("image/jpeg"), b"")), "p.jpg");
        assert_eq!(safe_name(&file(Kind::Pdf, "report.docx", None, b"")), "report.pdf", "the kind decides the extension of a PDF");
        assert_eq!(safe_name(&file(Kind::Text, "notes.MD", None, b"")), "notes.md");
        assert_eq!(safe_name(&file(Kind::Text, "run.sh; rm", None, b"")), "run.shrm", "an extension keeps its letters and digits only");
        assert_eq!(safe_name(&file(Kind::Text, "Makefile", None, b"")), "Makefile.txt");
        for name in ["/", "\\", "../..", "\0\0", "é.png", "con:aux"] {
            let made = safe_name(&file(Kind::Text, name, None, b""));
            assert!(
                made.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-')) && !made.starts_with('.') && !made.contains(".."),
                "{name:?} -> {made}"
            );
        }
    }

    // A keeper over a folder of its own, and a working folder for the session beside it.
    #[cfg(unix)]
    fn keeper_and_work(name: &str) -> (Keeper, std::path::PathBuf, std::path::PathBuf) {
        let dir = folder(name);
        let work = folder(&format!("{name}-work"));
        std::fs::create_dir_all(&work).expect("a working folder");
        (Keeper::open(dir.clone()).expect("a keeper"), dir, work)
    }

    // The wire is text: the client strips this note off a transcript line by its shape (packages/protocol/src/client/remote-said.ts `withoutNote`, which has a
    // test that reads this function), so the exact string is pinned here and changing it takes the client's reader with it.
    #[test]
    fn the_note_about_files_is_these_exact_words_and_one_line_for_each_file() {
        let kept = [
            Kept { path: Path::new("/work/.sylo-attachments/s/photo.webp").to_path_buf(), kind: Kind::Image },
            Kept { path: Path::new("/work/.sylo-attachments/s/report.pdf").to_path_buf(), kind: Kind::Pdf },
            Kept { path: Path::new("/work/.sylo-attachments/s/notes.md").to_path_buf(), kind: Kind::Text },
        ];
        assert_eq!(
            words(&kept[..1]),
            "\n\nThe person attached these in Sylo. They are saved on this computer, so read them if they help:\n- /work/.sylo-attachments/s/photo.webp (picture)"
        );
        assert_eq!(
            words(&kept),
            "\n\nThe person attached these in Sylo. They are saved on this computer, so read them if they help:\n- /work/.sylo-attachments/s/photo.webp (picture)\n- /work/.sylo-attachments/s/report.pdf (PDF)\n- /work/.sylo-attachments/s/notes.md (file)"
        );
    }

    #[cfg(unix)]
    #[test]
    fn files_are_written_private_and_new_inside_the_working_folder_under_the_session_and_nowhere_else() {
        use std::os::unix::fs::PermissionsExt;
        let (keeper, dir, work) = keeper_and_work("write");
        let mode = |path: &std::path::Path| std::fs::metadata(path).expect("meta").permissions().mode() & 0o777;
        assert_eq!(mode(&dir), 0o700);
        let now = std::time::SystemTime::now();
        let kept = keeper
            .write(&work, SESSION, &[file(Kind::Image, "../../x.png", Some("image/png"), b"png"), file(Kind::Text, "n.txt", None, b"words")], now)
            .expect("kept");
        assert_eq!(kept.len(), 2);
        let place = work.join(".sylo-attachments").join(SESSION);
        for each in &kept {
            assert_eq!(each.path.parent(), Some(place.as_path()), "{:?}", each.path);
            assert_eq!(mode(&each.path), 0o600);
        }
        for folder in [work.join(".sylo-attachments"), place.clone()] {
            assert_eq!(mode(&folder), 0o700, "{folder:?}");
        }
        assert_eq!(std::fs::read_to_string(work.join(".sylo-attachments/.gitignore")).expect("an ignore file"), super::IGNORE, "none of it is ever committed");
        assert!(super::IGNORE.lines().any(|line| line == "*"));
        assert_eq!(mode(&work.join(".sylo-attachments/.gitignore")), 0o600);
        assert_eq!(std::fs::read(&kept[1].path).expect("read"), b"words");
        assert!(words(&kept).contains(&format!("- {} (picture)", kept[0].path.display())));
        assert!(words(&kept).contains(&format!("- {} (file)", kept[1].path.display())));
        // Two files of one name are two files.
        let again = keeper.write(&work, SESSION, &[file(Kind::Text, "n.txt", None, b"more")], now).expect("kept");
        assert_ne!(again[0].path, kept[1].path);
        // A session that is no UUID names no folder.
        for bad in ["..", "../x", "", "11111111-2222-4333-8444-55555555555/", "x/../.."] {
            assert_eq!(keeper.write(&work, bad, &[file(Kind::Text, "n.txt", None, b"x")], now), Err(KeepError::Folder), "{bad:?}");
        }
        // Nor does a working folder that is not a full path.
        assert_eq!(keeper.write(Path::new("work"), SESSION, &[file(Kind::Text, "n.txt", None, b"x")], now), Err(KeepError::Folder));
        assert_eq!(std::fs::read_dir(&work).expect("the folder").flatten().count(), 1, "only .sylo-attachments was added to the working folder");
        assert_eq!(std::fs::read_dir(&place).expect("the folder").flatten().count(), 3);
        assert!(!dir.join(SESSION).exists(), "and nothing in the keeper's own folder but its ledger");
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&work);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_where_a_folder_on_the_way_or_a_file_should_be_is_never_written_through() {
        let (keeper, dir, work) = keeper_and_work("link");
        let away = folder("away");
        std::fs::create_dir_all(&away).expect("away");
        let now = std::time::SystemTime::now();
        let one = [file(Kind::Text, "n.txt", None, b"x")];
        // Each folder on the way made a link to somewhere else: `.sylo-attachments`, then the session's.
        let hidden = work.join(".sylo-attachments");
        std::os::unix::fs::symlink(&away, &hidden).expect("a link");
        assert_eq!(keeper.write(&work, SESSION, &one, now), Err(KeepError::Folder));
        std::fs::remove_file(&hidden).expect("gone");
        std::fs::create_dir_all(&hidden).expect("hidden");
        std::os::unix::fs::symlink(&away, hidden.join(SESSION)).expect("a link");
        assert_eq!(keeper.write(&work, SESSION, &one, now), Err(KeepError::Folder));
        // A `.gitignore` that is a link is not written through either.
        std::fs::remove_file(hidden.join(SESSION)).expect("gone");
        let target = away.join("target");
        let _ = std::fs::remove_file(hidden.join(".gitignore"));
        std::os::unix::fs::symlink(&target, hidden.join(".gitignore")).expect("a link");
        assert_eq!(keeper.write(&work, SESSION, &one, now), Err(KeepError::Folder));
        assert!(!target.exists(), "the link was not written through");
        assert_eq!(std::fs::read_dir(&away).expect("away").count(), 0, "nothing went through any link");
        // The working folder itself, a link: nothing is written.
        let linked = folder("linked");
        std::os::unix::fs::symlink(&work, &linked).expect("a link");
        assert_eq!(keeper.write(&linked, SESSION, &one, now), Err(KeepError::Folder));
        // The keeper's folder, a link: no keeper.
        let linked_keeper = folder("linked-keeper");
        std::os::unix::fs::symlink(&away, &linked_keeper).expect("a link");
        assert!(Keeper::open(linked_keeper.clone()).is_none());
        // The keeper's folder swapped for a link after it opened.
        std::fs::remove_dir_all(&dir).expect("gone");
        std::os::unix::fs::symlink(&away, &dir).expect("a link");
        assert_eq!(keeper.write(&work, SESSION, &one, now), Err(KeepError::Folder));
        assert_eq!(std::fs::read_dir(&away).expect("away").count(), 0);
        for link in [&dir, &linked, &linked_keeper] {
            let _ = std::fs::remove_file(link);
        }
        let _ = std::fs::remove_dir_all(&away);
        let _ = std::fs::remove_dir_all(&work);
    }

    #[cfg(unix)]
    #[test]
    fn files_go_24_hours_after_sylo_wrote_them_whatever_their_own_times_say_and_what_is_not_a_kept_file_is_left_alone() {
        let (keeper, dir, work) = keeper_and_work("sweep");
        let hour = std::time::Duration::from_secs(3600);
        let now = std::time::SystemTime::now();
        let kept = keeper.write(&work, SESSION, &[file(Kind::Text, "n.txt", None, b"x")], now).expect("kept");
        let other = "99999999-2222-4333-8444-555555555555";
        let second = keeper.write(&work, other, &[file(Kind::Text, "m.txt", None, b"y")], now).expect("kept");
        // A link of a person's in the folder, to a file that is not Sylo's, is not followed and not removed through; nor is a file of theirs.
        let outside = folder("outside");
        std::fs::write(&outside, "mine").expect("outside");
        let place = work.join(".sylo-attachments").join(SESSION);
        std::os::unix::fs::symlink(&outside, place.join("link")).expect("a link");
        std::fs::write(place.join("theirs.txt"), "theirs").expect("their file");
        keeper.sweep_at(now + hour * 23);
        assert!(kept[0].path.exists() && second[0].path.exists(), "23 hours is not enough");
        // The session edits the file: its own time is new, and it still goes at 24 hours from when Sylo wrote it.
        let edited = std::fs::File::options().write(true).open(&kept[0].path).expect("open");
        edited.set_modified(now + hour * 24).expect("renewed");
        drop(edited);
        keeper.sweep_at(now + KEPT_FOR + std::time::Duration::from_secs(1));
        assert!(!kept[0].path.exists() && !second[0].path.exists(), "past 24 hours from the write they go, an edit renews nothing");
        assert!(!work.join(".sylo-attachments").join(other).exists(), "and a session folder left empty");
        assert!(place.join("theirs.txt").exists(), "a file that is not Sylo's is not touched");
        assert_eq!(std::fs::read_to_string(&outside).expect("outside"), "mine", "nothing outside was touched");
        // The ledger lists nothing now.
        assert!(!dir.join("ledger").exists() || std::fs::read_to_string(dir.join("ledger")).expect("ledger").is_empty());
        // At start: a keeper opened over files that Sylo wrote long ago.
        let long_ago = now - KEPT_FOR - hour;
        let old = keeper.write(&work, SESSION, &[file(Kind::Text, "f.txt", None, b"z")], long_ago).expect("kept");
        let young = keeper.write(&work, SESSION, &[file(Kind::Text, "g.txt", None, b"z")], now).expect("kept");
        drop(Keeper::open(dir.clone()).expect("a keeper at start"));
        assert!(!old[0].path.exists() && young[0].path.exists(), "the host's start removes what is old and keeps what is not");
        // A write sweeps too, once ten minutes have passed since the last look.
        let older = keeper.write(&work, SESSION, &[file(Kind::Text, "h.txt", None, b"z")], now - KEPT_FOR - hour).expect("kept");
        keeper.write(&work, SESSION, &[file(Kind::Text, "i.txt", None, b"z")], now + KEPT_FOR * 2).expect("kept");
        assert!(!older[0].path.exists(), "swept by the next write");
        // A file that is no keeper's shape is never removed, whatever the ledger says.
        let stray = work.join("stray.txt");
        std::fs::write(&stray, "mine").expect("stray");
        keeper.record(&[super::Kept { path: stray.clone(), kind: Kind::Text }], long_ago).expect("recorded");
        keeper.sweep_at(now + KEPT_FOR * 3);
        assert!(stray.exists(), "a ledger line names a place; only a kept file's shape is removed");
        // When the last file goes, so does .sylo-attachments (the person's own files and the link they left are theirs: those stay, and so does their folder).
        assert!(place.join("theirs.txt").exists() && work.join(".sylo-attachments").exists());
        std::fs::remove_file(place.join("theirs.txt")).expect("theirs");
        std::fs::remove_file(place.join("link")).expect("link");
        let last = keeper.write(&work, SESSION, &[file(Kind::Text, "z.txt", None, b"z")], now).expect("kept");
        keeper.sweep_at(now + KEPT_FOR * 5);
        assert!(!last[0].path.exists());
        assert!(!work.join(".sylo-attachments").exists() && !place.exists(), "nothing is left behind");
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&work);
        let _ = std::fs::remove_file(&outside);
    }

    // A person's own `.gitignore`, folders and modes are never removed, rewritten or changed, and Sylo's own `.sylo` folder is never written to.
    #[cfg(unix)]
    #[test]
    fn nothing_that_is_the_persons_is_removed_rewritten_or_changed() {
        use std::os::unix::fs::PermissionsExt;
        let (keeper, dir, work) = keeper_and_work("theirs");
        let mode = |path: &std::path::Path| std::fs::metadata(path).expect("meta").permissions().mode() & 0o777;
        let now = std::time::SystemTime::now();
        let one = [file(Kind::Text, "n.txt", None, b"x")];
        // A session working in the home folder: `.sylo` there is the maintainers' folder of tokens and keys, and a `.gitignore` is the person's.
        let sylo = work.join(".sylo");
        std::fs::create_dir_all(&sylo).expect("sylo");
        std::fs::set_permissions(&sylo, std::fs::Permissions::from_mode(0o755)).expect("mode");
        std::fs::write(sylo.join("dev-tokens-local.json"), "secret").expect("token");
        std::fs::write(sylo.join(".gitignore"), "target\n").expect("theirs");
        std::fs::write(work.join(".gitignore"), "node_modules\n").expect("theirs");
        // A folder of the person's that is where Sylo's goes, with its own mode: it is used as it is.
        let hidden = work.join(".sylo-attachments");
        std::fs::create_dir_all(&hidden).expect("hidden");
        std::fs::set_permissions(&hidden, std::fs::Permissions::from_mode(0o755)).expect("mode");
        let kept = keeper.write(&work, SESSION, &one, now).expect("kept");
        assert!(kept[0].path.starts_with(&hidden) && !kept[0].path.starts_with(&sylo), "nothing is written under .sylo");
        assert_eq!(mode(&hidden), 0o755, "a folder Sylo did not just make keeps its mode");
        assert_eq!(mode(&hidden.join(SESSION)), 0o700, "and the one this write made is private");
        assert_eq!(std::fs::read_dir(&sylo).expect("sylo").count(), 2);
        assert_eq!(mode(&sylo), 0o755);
        assert_eq!(std::fs::read_to_string(work.join(".gitignore")).expect("theirs"), "node_modules\n");
        // The sweep removes the file and the ignore file Sylo made, and nothing else.
        keeper.sweep_at(now + KEPT_FOR + std::time::Duration::from_secs(1));
        assert!(!kept[0].path.exists() && !hidden.exists());
        assert_eq!(std::fs::read_to_string(sylo.join(".gitignore")).expect("theirs"), "target\n");
        assert_eq!(std::fs::read_to_string(sylo.join("dev-tokens-local.json")).expect("token"), "secret");
        assert_eq!(std::fs::read_to_string(work.join(".gitignore")).expect("theirs"), "node_modules\n");
        // A `.gitignore` in Sylo's folder that Sylo did not write (changed, or a person's own) is not written beside and is not removed.
        let kept = keeper.write(&work, SESSION, &one, now).expect("kept");
        let ignore = hidden.join(".gitignore");
        std::fs::write(&ignore, "keep-me\n").expect("theirs");
        keeper.sweep_at(now + KEPT_FOR * 2);
        assert!(!kept[0].path.exists());
        assert_eq!(std::fs::read_to_string(&ignore).expect("theirs"), "keep-me\n", "an ignore file Sylo did not make stays");
        assert!(hidden.exists(), "and so does the folder it is in");
        assert_eq!(keeper.write(&work, SESSION, &one, now), Err(KeepError::Folder), "no file is written where the ignore file is not Sylo's");
        assert!(!hidden.join(SESSION).exists());
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&work);
    }

    #[cfg(unix)]
    #[test]
    fn a_file_the_ledger_cannot_list_is_not_kept() {
        let (keeper, dir, work) = keeper_and_work("noledger");
        // The ledger's place taken by a folder: nothing could list the file for a sweep, so none stays.
        std::fs::create_dir_all(dir.join("ledger")).expect("in the way");
        let now = std::time::SystemTime::now();
        assert_eq!(keeper.write(&work, SESSION, &[file(Kind::Text, "n.txt", None, b"x")], now), Err(KeepError::Write));
        assert_eq!(std::fs::read_dir(&work).expect("work").count(), 0, "the folders and the ignore file this write made are gone, with the file");
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&work);
    }

    // A write that is refused or fails takes out what it made and only that: the person's own folder, files and modes stay as they were.
    #[cfg(unix)]
    #[test]
    fn a_refused_write_removes_what_it_made_and_nothing_that_was_there() {
        use std::os::unix::fs::PermissionsExt;
        let (keeper, dir, work) = keeper_and_work("undo");
        let away = folder("undo-away");
        std::fs::create_dir_all(&away).expect("away");
        let now = std::time::SystemTime::now();
        let one = [file(Kind::Text, "n.txt", None, b"x")];
        let hidden = work.join(".sylo-attachments");
        // The person's folder is there already (with a file of theirs and its own mode) and the session's is a link: the ignore file this write made
        // goes, and the folder, its file and its mode stay.
        std::fs::create_dir_all(&hidden).expect("hidden");
        std::fs::set_permissions(&hidden, std::fs::Permissions::from_mode(0o755)).expect("mode");
        std::fs::write(hidden.join("theirs.txt"), "mine").expect("theirs");
        std::os::unix::fs::symlink(&away, hidden.join(SESSION)).expect("a link");
        assert_eq!(keeper.write(&work, SESSION, &one, now), Err(KeepError::Folder));
        assert!(!hidden.join(".gitignore").exists(), "the ignore file this write made is gone");
        assert_eq!(std::fs::read_to_string(hidden.join("theirs.txt")).expect("theirs"), "mine");
        assert_eq!(std::fs::metadata(&hidden).expect("meta").permissions().mode() & 0o777, 0o755);
        assert_eq!(std::fs::read_dir(&away).expect("away").count(), 0);
        // An ignore file that was there already, Sylo's own, stays when a later write is refused.
        std::fs::remove_file(hidden.join(SESSION)).expect("gone");
        let kept = keeper.write(&work, SESSION, &one, now).expect("kept");
        let other = "0a1b2c3d-0000-4000-8000-0000000000ff";
        std::os::unix::fs::symlink(&away, hidden.join(other)).expect("a link");
        assert_eq!(keeper.write(&work, other, &one, now), Err(KeepError::Folder));
        assert!(hidden.join(".gitignore").exists() && kept[0].path.exists(), "what an earlier write made is not this write's to remove");
        let _ = std::fs::remove_dir_all(&dir);
        for each in [&work, &away] {
            let _ = std::fs::remove_dir_all(each);
        }
    }

    // The ignore file a write made is also taken out when the disk stopped part-way through it (the text is a start of Sylo's), and never when it holds
    // anything else.
    #[cfg(unix)]
    #[test]
    fn an_undone_write_takes_out_a_part_written_ignore_file_and_not_one_with_other_text() {
        let (keeper, dir, work) = keeper_and_work("partial");
        let hidden = work.join(".sylo-attachments");
        let ignore = hidden.join(".gitignore");
        for part in ["", "# Made by", super::IGNORE] {
            std::fs::create_dir_all(&hidden).expect("hidden");
            std::fs::write(&ignore, part).expect("part");
            let made = super::Made { hidden: true, ignore: true, place: false };
            made.undo(&hidden, SESSION);
            assert!(!ignore.exists() && !hidden.exists(), "{part:?} is Sylo's own start, so it and its folder go");
        }
        // Text that is no start of Sylo's, or a file this write did not make, stays.
        std::fs::create_dir_all(&hidden).expect("hidden");
        std::fs::write(&ignore, "*.log\n").expect("theirs");
        super::Made { hidden: true, ignore: true, place: false }.undo(&hidden, SESSION);
        assert_eq!(std::fs::read_to_string(&ignore).expect("theirs"), "*.log\n");
        std::fs::write(&ignore, "# Made by").expect("part");
        super::Made { hidden: false, ignore: false, place: false }.undo(&hidden, SESSION);
        assert!(ignore.exists(), "not this write's file");
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&work);
        drop(keeper);
    }

    // The sweep, a removal and `open` wait for a write in hand: none can take the ignore file out between a write's check of it and its files.
    #[cfg(unix)]
    #[test]
    fn a_sweep_or_removal_waits_for_the_write_in_hand() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let (keeper, dir, work) = keeper_and_work("racing");
        let now = std::time::SystemTime::now();
        let kept = keeper.write(&work, SESSION, &[file(Kind::Text, "n.txt", None, b"x")], now).expect("kept");
        let done = AtomicUsize::new(0);
        let guard = keeper.writing.lock().expect("the write in hand");
        std::thread::scope(|scope| {
            scope.spawn(|| {
                keeper.remove(&kept);
                done.fetch_add(1, Ordering::SeqCst);
            });
            scope.spawn(|| {
                keeper.sweep_at(now + KEPT_FOR * 2);
                done.fetch_add(1, Ordering::SeqCst);
            });
            scope.spawn(|| {
                keeper.sweep_due(now + KEPT_FOR * 3);
                done.fetch_add(1, Ordering::SeqCst);
            });
            std::thread::sleep(std::time::Duration::from_millis(300));
            assert_eq!(done.load(Ordering::SeqCst), 0, "none of them ran while the write held the lock");
            assert!(kept[0].path.exists() && work.join(".sylo-attachments/.gitignore").exists());
            drop(guard);
        });
        assert_eq!(done.load(Ordering::SeqCst), 3);
        assert!(!work.join(".sylo-attachments").exists(), "and then they ran");
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&work);
    }

    // Writes racing removals and sweeps never leave a file in `.sylo-attachments` without its ignore file.
    #[cfg(unix)]
    #[test]
    fn writes_racing_removals_and_sweeps_never_leave_files_without_the_ignore_file() {
        let (keeper, dir, work) = keeper_and_work("stress");
        let now = std::time::SystemTime::now();
        let sessions: Vec<String> = (0..4).map(|n| format!("0a1b2c3d-0000-4000-8000-00000000010{n}")).collect();
        let hidden = work.join(".sylo-attachments");
        std::thread::scope(|scope| {
            for session in &sessions {
                let (keeper, work, hidden) = (&keeper, &work, &hidden);
                scope.spawn(move || {
                    for _ in 0..40 {
                        if let Ok(kept) = keeper.write(work, session, &[file(Kind::Text, "n.txt", None, b"x")], now) {
                            // A sweep takes a file out before its ignore file, so an ignore file missing first and the file there after is a file
                            // with nothing to keep it out of a commit.
                            let ignored = hidden.join(".gitignore").exists();
                            assert!(ignored || !kept[0].path.exists(), "a kept file without its ignore file");
                            keeper.remove(&kept);
                        }
                    }
                });
            }
            let keeper = &keeper;
            scope.spawn(move || {
                for step in 0..200 {
                    keeper.sweep_at(now + KEPT_FOR * 2 + std::time::Duration::from_secs(step));
                }
            });
        });
        assert!(!hidden.exists(), "every file was taken out, so the folder and its ignore file went with the last of them");
        // The invariant is checked by the writers above, after each of their own writes. This last write checks only that, once the race is over, a write still keeps its file and makes the ignore file.
        let kept = keeper.write(&work, SESSION, &[file(Kind::Text, "n.txt", None, b"x")], now).expect("kept");
        assert!(hidden.join(".gitignore").exists() && kept[0].path.exists());
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&work);
    }

    #[test]
    fn what_is_held_for_a_session_is_taken_by_that_session_alone_and_once() {
        let png: Vec<u8> = [&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a][..], &[7; 100]].concat();
        let data = crate::b64u::encode(&png);
        let part = Part { attach: "p1", kind: "image", name: "a.png", part: 1, parts: 1, total: png.len(), each: PART_BYTES, data: &data };
        let mine = format!("session:{SESSION}-held-test");
        assert_eq!(hold(&mine, &part, 1), Ok(Held { part: 1, parts: 1, complete: true }));
        let other = format!("session:{SESSION}-other-test");
        assert!(claim(&other, &["p1"], 2).is_err(), "another session's scope takes nothing");
        assert!(claim("key:start-key-0001", &["p1"], 2).is_err(), "nor a start");
        let taken = claim(&mine, &["p1"], 2).expect("taken");
        assert_eq!((taken.len(), taken[0].bytes.as_slice()), (1, png.as_slice()));
        assert!(claim(&mine, &["p1"], 3).is_err(), "once");
        // A run's files are not a scope's: the same names in the runs' stage do not meet.
        assert!(super::take(std::path::Path::new(""), &mine, &["p1"], 3).is_err());
    }

    // Files taken for words that were not given are put back under their ids, whole, for the same scope alone; a file held under one of those ids since stays.
    #[test]
    fn files_put_back_are_taken_again_by_the_same_ids_and_a_newer_file_stays() {
        let png: Vec<u8> = [&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a][..], &[7; 100]].concat();
        let data = crate::b64u::encode(&png);
        let newer: Vec<u8> = [&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a][..], &[9; 40]].concat();
        let newer_data = crate::b64u::encode(&newer);
        let mine = format!("session:{SESSION}-restore-test");
        hold(&mine, &Part { attach: "r1", kind: "image", name: "a.png", part: 1, parts: 1, total: png.len(), each: PART_BYTES, data: &data }, 1).expect("held");
        hold(&mine, &Part { attach: "r2", kind: "image", name: "b.png", part: 1, parts: 1, total: png.len(), each: PART_BYTES, data: &data }, 1).expect("held");
        let taken = claim(&mine, &["r1", "r2"], 2).expect("taken");
        // While the words were out, the phone held a new file under r2.
        hold(&mine, &Part { attach: "r2", kind: "image", name: "c.png", part: 1, parts: 1, total: newer.len(), each: PART_BYTES, data: &newer_data }, 3)
            .expect("held");
        restore(&mine, &["r1", "r2"], taken, 4);
        assert!(claim(&format!("session:{SESSION}-other-restore-test"), &["r1"], 5).is_err(), "another scope takes nothing");
        let again = claim(&mine, &["r1", "r2"], 5).expect("taken again");
        assert_eq!((again[0].name.as_str(), again[0].bytes.as_slice(), again[0].media), ("a.png", png.as_slice(), Some("image/png")));
        assert_eq!((again[1].name.as_str(), again[1].bytes.as_slice()), ("c.png", newer.as_slice()), "the newer file stayed");
        // Put back counts from then: it is kept for the usual time from the moment it came back.
        restore(&mine, &["r1"], vec![again[0].clone()], 10);
        assert!(claim(&mine, &["r1"], 10 + KEEP_MS).is_err(), "gone after its time");
    }

    #[test]
    fn the_host_cap_is_one_cap_for_runs_sessions_and_starts_together() {
        // Scopes' files and a run's are filed in one stage, so the 24 MiB are counted across them (each file at the picture limit, a scope of its own so
        // that no per-run limit is the one that refuses).
        let big = png(super::Kind::Image.max_bytes());
        let mut stage = Stage::default();
        let mut held = 0;
        let mut scope = 0;
        while held + big.len() <= MAX_HOST_BYTES {
            let name = format!("session:{SESSION}-{scope}");
            for (at, piece) in pieces(&big).iter().enumerate() {
                let part = part("pic", "image", "a.png", at as u32 + 1, big.len(), piece);
                stage.stage(Path::new(super::SCOPED), &name, &part, 1).expect("fits");
            }
            held += big.len();
            scope += 1;
        }
        assert_eq!(held, MAX_HOST_BYTES, "the scopes' files fill the host's cap");
        let run = put(&mut stage, A, "pic1", "image", "a.png", &png(1000), 1);
        assert_eq!(run, Err(Refusal::TooLarge), "a small run's file does not fit beside the scopes' files");
        assert!(put(&mut Stage::default(), A, "pic1", "image", "a.png", &png(1000), 1).is_ok(), "and it fits on its own");
        // The real holders file them all in the one stage.
        let tiny = png(100);
        let data = crate::b64u::encode(&tiny);
        let name = format!("session:{SESSION}-shared-stage-test");
        hold(&name, &Part { attach: "q1", kind: "image", name: "a.png", part: 1, parts: 1, total: tiny.len(), each: PART_BYTES, data: &data }, 1)
            .expect("held");
        let in_stage = super::HELD.lock().unwrap_or_else(std::sync::PoisonError::into_inner).as_ref().map_or(0, Stage::held_bytes);
        assert!(in_stage >= tiny.len(), "`hold` files its parts in the stage the runs use");
        let _ = claim(&name, &["q1"], 2);
    }

    #[test]
    fn only_a_path_the_keeper_could_have_written_is_a_listed_text_file() {
        let session = "0a1b2c3d-0000-4000-8000-000000000001";
        let ok = format!("/Users/p/work/.sylo-attachments/{session}/0123456789abcdef-note.txt");
        let note = format!(
            "look{}\n- {ok} (file)\n- /etc/passwd (file)\n- /Users/p/work/.sylo-attachments/{session}/../x/0123456789abcdef-n.txt (file)\n- /tmp/.sylo-attachments/{session}/ZZZZ-n.txt (file)",
            super::NOTE_LEAD
        );
        assert_eq!(super::note_files(&note), std::slice::from_ref(&ok));
        assert!(super::note_files(&format!("my words\n- {ok} (file)")).is_empty(), "no note, no list");
        assert_eq!(super::kept_title("0123456789abcdef-note.txt"), "note.txt");
        for no in [
            "/x/.sylo-attachments/nope/0123456789abcdef-n.txt",
            "/x/other/{s}/0123456789abcdef-n.txt",
            "rel/.sylo-attachments/{s}/0123456789abcdef-n.txt",
            "/x/.sylo-attachments/{s}/0123456789ABCDEF-n.txt",
        ] {
            assert!(super::kept_shape(&no.replace("{s}", session)).is_none(), "{no}");
        }
    }

    #[test]
    fn a_whole_file_is_taken_as_its_parts_are_and_a_later_connection_loses_it() {
        let mut stage = Stage::default();
        let scope = "session:s1";
        let bytes = png(3_000);
        let held = stage.stage_whole(Path::new(SCOPED), scope, "w", Kind::Image, "w.png", bytes.clone(), 5).expect("held");
        assert!(held.complete);
        stage.open(Path::new(SCOPED), scope, "w", &Opened { folder: "~/a", link: 3 }, "/a", 5);
        assert_eq!(stage.held_bytes(), 3_000);
        // A file that is not what its kind says is refused whole, and what it replaced is gone too.
        assert_eq!(stage.stage_whole(Path::new(SCOPED), scope, "w", Kind::Image, "w.png", vec![b'a'; 50], 6), Err(Refusal::Type));
        assert_eq!(stage.stage_whole(Path::new(SCOPED), scope, "e", Kind::Image, "e.png", Vec::new(), 6), Err(Refusal::Invalid));
        assert_eq!(stage.stage_whole(Path::new(SCOPED), scope, "e", Kind::Image, "e.png", png(Kind::Image.max_bytes() + 1), 6), Err(Refusal::TooLarge));
        assert_eq!(stage.take(Path::new(SCOPED), scope, &["w"], 7), Err(Refusal::Missing));
        // A file held again is taken once, whole, with its picture type.
        stage.stage_whole(Path::new(SCOPED), scope, "w", Kind::Image, "w.png", bytes.clone(), 8).expect("held");
        let taken = stage.take(Path::new(SCOPED), scope, &["w"], 9).expect("taken");
        assert!(taken[0].bytes == bytes && taken[0].media == Some("image/png") && taken[0].name == "w.png");
        assert_eq!(stage.take(Path::new(SCOPED), scope, &["w"], 9), Err(Refusal::Missing));
        assert_eq!(stage.take(Path::new(SCOPED), scope, &[], 9), Err(Refusal::Invalid), "an empty list is not a missing file");
        // The connection that held it is the only one that keeps it.
        stage.stage_whole(Path::new(SCOPED), scope, "w", Kind::Image, "w.png", bytes, 10).expect("held");
        stage.open(Path::new(SCOPED), scope, "w", &Opened { folder: "~/a", link: 3 }, "/a", 10);
        stage.forget_before(4);
        assert_eq!(stage.take(Path::new(SCOPED), scope, &["w"], 11), Err(Refusal::Missing));
        assert_eq!(stage.held_bytes(), 0);
    }

    #[test]
    fn a_transfer_that_does_not_fit_is_known_at_its_open() {
        let mut stage = Stage::default();
        let scope = "session:s2";
        let none = Inflight::default();
        assert_eq!(stage.fits_whole(Path::new(SCOPED), scope, "a", MAX_RUN_BYTES, none, 1), Ok(()));
        assert_eq!(stage.fits_whole(Path::new(SCOPED), scope, "a", MAX_RUN_BYTES + 1, none, 1), Err(Refusal::TooLarge));
        assert_eq!(stage.fits_whole(Path::new(SCOPED), scope, "a", 10, Inflight { host: MAX_HOST_BYTES, run: 0 }, 1), Err(Refusal::TooLarge));
        assert_eq!(stage.fits_whole(Path::new(SCOPED), scope, "a", 10, Inflight { host: 0, run: MAX_RUN_BYTES }, 1), Err(Refusal::TooLarge));
        // The file an id already holds is replaced, so it does not count against its own successor.
        stage.stage_whole(Path::new(SCOPED), scope, "a", Kind::Pdf, "a.pdf", [b"%PDF-".as_slice(), &vec![0; 4 * 1024 * 1024 - 5]].concat(), 1).expect("held");
        stage.stage_whole(Path::new(SCOPED), scope, "b", Kind::Pdf, "b.pdf", [b"%PDF-".as_slice(), &vec![0; 4 * 1024 * 1024 - 5]].concat(), 1).expect("held");
        assert_eq!(stage.fits_whole(Path::new(SCOPED), scope, "c", 1, none, 1), Err(Refusal::TooLarge), "the run holds its most");
        assert_eq!(stage.fits_whole(Path::new(SCOPED), scope, "a", 4 * 1024 * 1024, none, 1), Ok(()));
    }
}
