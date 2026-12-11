//! A search of the person's own Claude Code transcripts (`code_search`, and `code_session_read`'s `at`; device-host spec 1.30, rule 113).
//!
//! The index lives in this program's memory, built from the transcripts the person's coding program keeps (`projects/<folder>/<session>.jsonl`),
//! and holds only what finds a line again: the words of each line and where the line is. It keeps no text. A hit's excerpt is read from the
//! transcript at the moment it is asked for, so it is the transcript's own words, masked as every result is (rule 13), and nothing of a
//! transcript is stored anywhere else: not in a file of this app's, and not at your Sylo, which gets only the hits a search returns.
//!
//! - **Only a folder the person chose.** A project folder of the program's is opened only when its name could belong to a chosen folder (its
//!   name is the working folder with every character that is not a letter or a digit made a dash, so a folder inside a chosen one begins with
//!   the chosen one's), and a transcript is read past its first working folder only when that folder, canonical, is one the settings let
//!   coding sessions be read in. A folder whose setting is turned off or withdrawn drops out of the index and every answer at once.
//! - **No credential.** The one way to open a file is `sessions::open_private` for a name `Files::allowed` takes for a transcript, which
//!   refuses a key, a setting or a sign-in by name, a link, and anything that is not the person's own regular file.
//! - **Masked before it is kept and before it is shown.** The words of a line are taken from its text after masking, so a key or a card
//!   number pasted into a session is not a word of the index; a long run of letters and digits is not one either.
//! - **Built a little at a time.** Newest transcripts first, in steps of a bounded size and time, again each time the host looks at the
//!   sessions (at most once in 20 seconds, once in 2 while there is more to read), and a transcript that grew is read from where it was.
//!   The number of words kept is bounded in memory: when it is reached the oldest transcripts give way (their words are dropped) to newer
//!   lines and newer sessions, so that what is recent is always found, and a search says older ones are not all read.
//! - **Never writes** to a transcript.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde_json::Value;

use super::RunState;
#[cfg(unix)]
use super::sessions::open_private;
use super::sessions::said::said_by_person;
use super::sessions::{Exclude, Files, Kind, Page, Scope, SessionError, Watcher, shape};
use crate::{paths, redact};

/// A line's byte offset is kept for every this many lines, so a line is found without reading from the start.
const MARK_EVERY: u64 = 256;
/// A place is a transcript's number (high half) and a line's number (low half).
const LINE_MASK: u64 = 0xFFFF_FFFF;
/// The most of one transcript line that is read: a longer line counts as a line and says nothing.
const MAX_LINE_BYTES: usize = 2 * 1024 * 1024;
/// The most text of one line (once masked) whose words are kept, and so the most of any one piece (a message, a tool call or what a tool
/// returned) that is taken: a line gives every word of its pieces up to this many bytes, found and shown in a hit alike.
const MAX_LINE_TEXT: usize = 24 * 1024;
/// The most places (a word on a line) kept, about 128 MB of memory; past it the oldest transcripts give way to newer lines.
const MAX_POSTINGS: usize = 16_000_000;
/// What a session asked for by its id may read at once, ahead of its turn: bytes, and time.
const ADMIT_BYTES: u64 = 256 * 1024 * 1024;
const ADMIT_TIME: Duration = Duration::from_secs(5);
/// What one step of building reads at most, and for how long.
const STEP_BYTES: u64 = 48 * 1024 * 1024;
const STEP_TIME: Duration = Duration::from_millis(700);
/// How long before the host looks again for new lines, and how long while a step left more to read.
const EVERY_MS: u64 = 20_000;
const BACKLOG_MS: u64 = 2_000;
/// How much of the start of a transcript is looked at for its working folder.
const HEAD: usize = 256 * 1024;
/// The words of an excerpt: about this many characters around the first word that matched.
const EXCERPT: usize = 240;
/// The lines a read around a line gives: before it, and from it on.
const BEFORE: u64 = 6;
const AFTER: u64 = 20;
/// The hits that one session may give, and how many candidate lines are read to find the hits.
const PER_SESSION: usize = 2;
const CANDIDATES: usize = 120;

/// Who said a line a hit is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    /// The person's own words.
    You,
    /// The program's words.
    Claude,
    /// A tool the program called, and what it was called with.
    Tool,
    /// What a tool returned.
    Result,
}

impl Role {
    pub const fn word(self) -> &'static str {
        match self {
            Self::You => "you",
            Self::Claude => "claude",
            Self::Tool => "tool",
            Self::Result => "result",
        }
    }
}

/// One line of a transcript that a search found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Hit {
    pub session: String,
    /// The line's number, counting from 1, as `code_session_read` numbers it.
    pub line: u64,
    pub role: Role,
    /// When the line was written, in milliseconds since the epoch (the transcript's own timestamp).
    pub ms: u64,
    /// The session's working folder, canonical.
    pub folder: String,
    /// The line's own words around the first word that matched, on one line and masked.
    pub excerpt: String,
}

/// What a search answers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    /// How many sessions the answer looked through.
    pub searched: usize,
    /// Whether older transcripts are still waiting to be read.
    pub behind: bool,
    pub hits: Vec<Hit>,
}

/// Why a search didn't happen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SearchError {
    /// The query holds no word worth looking for.
    NoWords,
}

struct Doc {
    session: String,
    path: PathBuf,
    /// The working folder, canonical.
    folder: String,
    /// How many bytes of the transcript are indexed: up to the end of a whole line.
    indexed_to: u64,
    /// How many whole lines are indexed.
    lines: u64,
    /// `marks[k]` is where line `k * MARK_EVERY + 1` begins.
    marks: Vec<u64>,
    first_ms: u64,
    last_ms: u64,
    live: bool,
    /// When the transcript last changed (the file's own time): the order in which transcripts give way to newer ones.
    modified: u64,
    /// How many places of the index are this transcript's.
    postings: usize,
    /// Lines up to this number are no longer in the index (the newest session gave up its oldest lines to take newer ones).
    floor: u64,
    /// Given up: its places are gone (or wait for the next sweep) and it is no longer found by path.
    dropped: bool,
}

// What is known of a transcript's working folder, so that it is looked for once.
struct Head {
    // None until a line names one.
    cwd: Option<String>,
    size: u64,
}

struct State {
    docs: Vec<Doc>,
    by_path: HashMap<PathBuf, usize>,
    dict: HashMap<Box<str>, u32>,
    postings: Vec<Vec<u64>>,
    /// The places that belong to a transcript that is held.
    count: usize,
    /// The places of transcripts given up, still in memory until the next sweep.
    garbage: usize,
    heads: HashMap<PathBuf, Head>,
    refreshed_ms: Option<u64>,
    /// The folders the last look was made for, so that a session asked for by its id can be found under them.
    roots: Vec<String>,
    /// Whether the last step left something to read.
    backlog: bool,
    /// Whether the last look left out transcripts, or lines, that the bound has no room for.
    capped: bool,
}

/// The index of the transcripts the person's folders hold.
pub struct Index {
    state: Mutex<State>,
    /// One look at a time: a search never waits for the poll's step to end.
    looking: Mutex<()>,
    /// The most places kept.
    cap: usize,
    /// Every file this index opened: the proof of what was read.
    #[cfg(any(test, feature = "test-support"))]
    opened: Mutex<Vec<PathBuf>>,
}

impl Default for Index {
    fn default() -> Self {
        Self::bounded(MAX_POSTINGS)
    }
}

// A candidate transcript: where it is, whose it is, how big it is and when it changed.
struct Candidate {
    path: PathBuf,
    session: String,
    size: u64,
    modified: u64,
}

// One line read from a transcript, as the index keeps it: where it begins and ends, when it was written, and its distinct words.
struct Parsed {
    start: u64,
    end: u64,
    ms: Option<u64>,
    terms: Vec<String>,
}

// Where to read one transcript's lines from, copied out of the index so that no file is read while the index is held.
struct Span {
    path: PathBuf,
    /// How many lines the index holds of it.
    lines: u64,
    /// The offset of the nearest mark before the line wanted, and how many lines come before that offset.
    from: u64,
    skip: u64,
}

// What a hit needs of its transcript, copied out of the index.
struct Snap {
    session: String,
    folder: String,
    last_ms: u64,
    span: Span,
}

impl Index {
    /// An index that keeps at most `cap` places.
    pub fn bounded(cap: usize) -> Self {
        Self {
            state: Mutex::new(State {
                docs: Vec::new(),
                by_path: HashMap::new(),
                dict: HashMap::new(),
                postings: Vec::new(),
                count: 0,
                garbage: 0,
                heads: HashMap::new(),
                refreshed_ms: None,
                roots: Vec::new(),
                backlog: false,
                capped: false,
            }),
            looking: Mutex::new(()),
            cap: cap.max(8),
            #[cfg(any(test, feature = "test-support"))]
            opened: Mutex::default(),
        }
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn opened(&self) -> Vec<PathBuf> {
        self.opened.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    #[cfg(any(test, feature = "test-support"))]
    fn note(&self, path: &Path) {
        self.opened.lock().unwrap_or_else(PoisonError::into_inner).push(path.to_owned());
    }

    #[cfg(not(any(test, feature = "test-support")))]
    #[allow(clippy::unused_self)]
    const fn note(&self, _: &Path) {}

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Looks for new transcripts and new lines in the ones known, unless it did so lately (`force` says to anyway), and reads some of them.
    /// `roots` are the folders whose coding sessions the settings let be read: only a project folder that could be inside one is opened.
    /// The index is held only to look at it and to add what was read, never while a file is read or a line is taken apart, and a look that
    /// finds another one going on leaves it to that one.
    pub fn refresh(&self, files: &Files, roots: &[String], scope: Scope<'_>, exclude: &Exclude, now: u64, force: bool) {
        let _turn = match self.looking.try_lock() {
            Ok(turn) => turn,
            Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => return,
        };
        {
            let mut state = self.lock();
            state.roots = roots.to_vec();
            if roots.is_empty() {
                state.withdraw();
                return;
            }
            let wait = if state.backlog { BACKLOG_MS } else { EVERY_MS };
            if !force && state.refreshed_ms.is_some_and(|at| now.saturating_sub(at) < wait) {
                return;
            }
            state.refreshed_ms = Some(now);
        }
        let found = self.candidates(files, roots, scope.others);
        let present: HashSet<&Path> = found.iter().map(|candidate| candidate.path.as_path()).collect();
        {
            // What is gone, or no longer within reach, is out of every answer at once.
            let mut state = self.lock();
            for doc in &mut state.docs {
                if doc.live && (!present.contains(doc.path.as_path()) || exclude.sessions.contains(&doc.session) || !reaches(scope, &doc.folder)) {
                    doc.live = false;
                }
            }
            state.capped = false;
        }
        let started = Instant::now();
        let mut bytes = STEP_BYTES;
        let mut behind = false;
        for candidate in &found {
            if exclude.sessions.contains(&candidate.session) {
                continue;
            }
            if started.elapsed() >= STEP_TIME || bytes == 0 {
                behind = behind || self.pending(candidate, scope);
                continue;
            }
            self.take(files, candidate, scope, candidate.modified, &mut bytes, started, STEP_TIME);
        }
        self.lock().backlog = behind;
    }

    // The transcripts of the folders the program keeps for the chosen ones, in each of the program's folders that are read (`others`: the default
    // and the others), newest first.
    fn candidates(&self, files: &Files, roots: &[String], others: bool) -> Vec<Candidate> {
        let wanted: Vec<String> = roots.iter().map(|root| slug(root)).collect();
        let mut found = Vec::new();
        for config in files.folders(others) {
            let Ok(folders) = fs::read_dir(Files::projects_of(&config)) else { continue };
            for folder in folders.filter_map(Result::ok) {
                let Some(name) = folder.file_name().to_str().map(str::to_owned) else { continue };
                if !wanted.iter().any(|slug| name.starts_with(slug.as_str())) || !folder.file_type().is_ok_and(|kind| kind.is_dir()) {
                    continue;
                }
                let Ok(entries) = fs::read_dir(folder.path()) else { continue };
                for entry in entries.filter_map(Result::ok) {
                    let path = entry.path();
                    if files.allowed(&path) != Some(Kind::Transcript) {
                        continue;
                    }
                    let Ok(metadata) = fs::symlink_metadata(&path) else { continue };
                    if !metadata.file_type().is_file() {
                        continue;
                    }
                    let session = path.file_stem().and_then(|stem| stem.to_str()).unwrap_or_default().to_owned();
                    let modified = metadata
                        .modified()
                        .ok()
                        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                        .map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(0));
                    found.push(Candidate { path, session, size: metadata.len(), modified });
                }
            }
        }
        found.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.path.cmp(&b.path)));
        found
    }

    // Whether the candidate has lines the index doesn't, and is one the index would hold.
    fn pending(&self, candidate: &Candidate, scope: Scope<'_>) -> bool {
        let state = self.lock();
        if let Some(head) = state.heads.get(&candidate.path)
            && head.size == candidate.size
            && head.cwd.as_deref().is_none_or(|cwd| !reaches(scope, cwd))
        {
            return false;
        }
        state.by_path.get(&candidate.path).is_none_or(|at| state.docs[*at].indexed_to < candidate.size)
    }

    // The first working folder of a transcript, canonical: looked at once, and again when the transcript has been rewritten shorter or has
    // grown without one. The file is read without the index held.
    #[cfg(unix)]
    fn folder_for(&self, files: &Files, candidate: &Candidate, scope: Scope<'_>) -> Option<String> {
        let known = self.lock().heads.get(&candidate.path).map(|head| (head.cwd.clone(), head.size));
        match known {
            Some((Some(cwd), size)) if size <= candidate.size => Some(cwd),
            Some((None, size)) if size == candidate.size => None,
            _ => {
                let cwd = self.head_of(files, &candidate.path).and_then(|raw| canonical_cwd(&raw, scope));
                self.lock().heads.insert(candidate.path.clone(), Head { cwd: cwd.clone(), size: candidate.size });
                cwd
            }
        }
    }

    // Reads what is new of one transcript, if it is within reach and there is room for it: `rank` is how new it counts, and only what is
    // older than that gives way for it. Lines are taken apart with the index free, and added a chunk at a time.
    #[cfg(unix)]
    #[allow(clippy::too_many_arguments)]
    fn take(&self, files: &Files, candidate: &Candidate, scope: Scope<'_>, rank: u64, bytes: &mut u64, started: Instant, limit: Duration) {
        let Some(folder) = self.folder_for(files, candidate, scope) else { return };
        if !reaches(scope, &folder) {
            return;
        }
        let (at, from) = {
            let mut state = self.lock();
            let mut existing = state.by_path.get(&candidate.path).copied();
            if let Some(old) = existing
                && state.docs[old].indexed_to > candidate.size
            {
                // A transcript that got shorter is another one: its words are dropped, and it is read again from its start.
                state.drop_doc(old);
                existing = None;
            }
            let at = match existing {
                Some(at) => {
                    if state.count >= self.cap && !state.room_for(Some(at), rank, false, self.cap) {
                        state.capped |= state.docs[at].indexed_to < candidate.size;
                        return;
                    }
                    state.docs[at].live = true;
                    state.docs[at].folder = folder;
                    state.docs[at].modified = candidate.modified;
                    at
                }
                None => {
                    // A transcript the index has none of takes a place from an older one, or from what the bound leaves free.
                    if !state.room_for(None, rank, true, self.cap) {
                        state.capped = true;
                        return;
                    }
                    state.docs.push(Doc {
                        session: candidate.session.clone(),
                        path: candidate.path.clone(),
                        folder,
                        indexed_to: 0,
                        lines: 0,
                        marks: vec![0],
                        first_ms: 0,
                        last_ms: 0,
                        live: true,
                        modified: candidate.modified,
                        postings: 0,
                        floor: 0,
                        dropped: false,
                    });
                    let at = state.docs.len() - 1;
                    state.by_path.insert(candidate.path.clone(), at);
                    at
                }
            };
            (at, state.docs[at].indexed_to)
        };
        if from >= candidate.size {
            return;
        }
        self.note(&candidate.path);
        let Some(base) = files.base_of(&candidate.path) else { return };
        let Ok(mut file) = open_private(&base, &candidate.path, files.person()) else { return };
        if file.seek(SeekFrom::Start(from)).is_err() {
            return;
        }
        let mut chunk = vec![0_u8; 1024 * 1024];
        let mut line: Vec<u8> = Vec::new();
        let mut skipping = false;
        let mut base = from;
        let mut start = from;
        loop {
            if started.elapsed() >= limit || *bytes == 0 {
                break;
            }
            let Ok(read) = file.read(&mut chunk) else { break };
            if read == 0 {
                break;
            }
            *bytes = bytes.saturating_sub(read as u64);
            let mut batch: Vec<Parsed> = Vec::new();
            let mut from = 0;
            while let Some(rel) = chunk[from..read].iter().position(|byte| *byte == b'\n') {
                let end = from + rel;
                let (ms, terms) = if skipping {
                    (None, Vec::new())
                } else {
                    line.extend_from_slice(&chunk[from..end]);
                    if line.len() > MAX_LINE_BYTES { (None, Vec::new()) } else { words_of(&line) }
                };
                line.clear();
                skipping = false;
                let next = base + end as u64 + 1;
                batch.push(Parsed { start, end: next, ms, terms });
                start = next;
                from = end + 1;
            }
            if !skipping {
                line.extend_from_slice(&chunk[from..read]);
                if line.len() > MAX_LINE_BYTES {
                    skipping = true;
                    line.clear();
                }
            }
            base += read as u64;
            if !self.apply(at, rank, batch) {
                break;
            }
        }
    }

    #[cfg(not(unix))]
    #[allow(clippy::too_many_arguments)]
    fn take(&self, _: &Files, _: &Candidate, _: Scope<'_>, _: u64, _: &mut u64, _: Instant, _: Duration) {}

    // Adds lines read from one transcript, stopping, with `false`, at the first the bound has no room for: what is older than `rank` gives way.
    fn apply(&self, at: usize, rank: u64, batch: Vec<Parsed>) -> bool {
        let mut state = self.lock();
        for parsed in batch {
            if state.physical() >= self.cap && !state.make_room(at, rank, self.cap) {
                state.capped = true;
                return false;
            }
            state.add(at, parsed);
        }
        true
    }

    // The first working folder a transcript names, as written.
    #[cfg(unix)]
    fn head_of(&self, files: &Files, path: &Path) -> Option<String> {
        self.note(path);
        let file = open_private(&files.base_of(path)?, path, files.person()).ok()?;
        let mut head = Vec::new();
        file.take(HEAD as u64).read_to_end(&mut head).ok()?;
        for line in head.split(|byte| *byte == b'\n') {
            if let Ok(Value::Object(entry)) = serde_json::from_slice::<Value>(line)
                && let Some(Value::String(cwd)) = entry.get("cwd")
            {
                return Some(cwd.clone());
            }
        }
        None
    }

    /// The sessions in the folders given that match the words of `query`: the lines that hold the most of the words first, the best match
    /// before the weaker, and a newer session before an older one when they match alike. `within` limits them to one folder, `range` to lines
    /// written in it (milliseconds, the end excluded).
    #[allow(clippy::too_many_arguments)]
    pub fn search(
        &self,
        files: &Files,
        query: &str,
        within: Option<&str>,
        range: (Option<u64>, Option<u64>),
        limit: usize,
        scope: Scope<'_>,
        exclude: &Exclude,
    ) -> Result<Found, SearchError> {
        let mut words: Vec<String> = Vec::new();
        for token in tokens(&redact::mask(query)) {
            if !words.contains(&token.term) {
                words.push(token.term);
            }
        }
        if words.is_empty() {
            return Err(SearchError::NoWords);
        }
        // Everything the index tells is taken here; the transcripts are read after it is let go.
        let (searched, behind, ranked) = {
            let state = self.lock();
            let in_reach: Vec<bool> = state
                .docs
                .iter()
                .map(|doc| {
                    doc.live
                        && !exclude.sessions.contains(&doc.session)
                        && reaches(scope, &doc.folder)
                        && within.is_none_or(|root| paths::within(&doc.folder, root))
                        && range.0.is_none_or(|from| doc.last_ms == 0 || doc.last_ms >= from)
                        && range.1.is_none_or(|to| doc.first_ms == 0 || doc.first_ms < to)
                })
                .collect();
            let searched = in_reach.iter().filter(|held| **held).count();
            let total: f64 =
                state.docs.iter().zip(&in_reach).filter(|(_, held)| **held).map(|(doc, _)| doc.lines.saturating_sub(doc.floor) as f64).sum::<f64>().max(1.0);
            // Every line that holds any of the words, with how many of them and how much they weigh.
            let mut lines: HashMap<u64, (usize, f64)> = HashMap::new();
            for word in &words {
                let Some(places) = state.dict.get(word.as_str()).and_then(|id| state.postings.get(*id as usize)) else { continue };
                let weight = (1.0 + total / (1.0 + places.len() as f64)).ln();
                for place in places {
                    let at = (place >> 32) as usize;
                    if in_reach.get(at).copied().unwrap_or(false) && (place & LINE_MASK) > state.docs[at].floor {
                        let entry = lines.entry(*place).or_insert((0, 0.0));
                        entry.0 += 1;
                        entry.1 += weight;
                    }
                }
            }
            let best = lines.values().map(|(count, _)| *count).max().unwrap_or(0);
            let mut ranked: Vec<(u64, f64)> = lines.into_iter().filter(|(_, (count, _))| *count == best).map(|(place, (_, weight))| (place, weight)).collect();
            // The best match first; among lines that match alike, the newer session, then the earlier line.
            ranked.sort_by(|a, b| {
                b.1.partial_cmp(&a.1)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| state.docs[(b.0 >> 32) as usize].last_ms.cmp(&state.docs[(a.0 >> 32) as usize].last_ms))
                    .then_with(|| a.0.cmp(&b.0))
            });
            ranked.truncate(CANDIDATES);
            let ranked: Vec<(u64, Snap)> = ranked
                .into_iter()
                .filter_map(|(place, _)| {
                    let doc = &state.docs[(place >> 32) as usize];
                    let span = span_of(doc, place & LINE_MASK)?;
                    Some((place, Snap { session: doc.session.clone(), folder: doc.folder.clone(), last_ms: doc.last_ms, span }))
                })
                .collect();
            (searched, state.backlog || state.capped, ranked)
        };
        let mut hits: Vec<Hit> = Vec::new();
        let mut per: HashMap<u64, usize> = HashMap::new();
        for (place, snap) in ranked {
            if hits.len() >= limit {
                break;
            }
            let (at, number) = (place >> 32, place & LINE_MASK);
            if per.get(&at).copied().unwrap_or(0) >= PER_SESSION {
                continue;
            }
            self.note(&snap.span.path);
            let Some(bytes) = line_at(files, &snap.span, number) else { continue };
            let Some(hit) = hit_of(&snap, number, &bytes, &words, range) else { continue };
            *per.entry(at).or_insert(0) += 1;
            hits.push(hit);
        }
        Ok(Found { searched, behind, hits })
    }

    /// The lines around line `at` of a session in reach, in the host's short words, and the page's cursor. A session the index doesn't hold yet,
    /// one that is asked for by its id, is read in under `roots` first.
    #[allow(clippy::too_many_arguments)]
    pub fn around(
        &self,
        files: &Files,
        session: &str,
        at: u64,
        roots: &[String],
        scope: Scope<'_>,
        exclude: &Exclude,
        state: RunState,
    ) -> Result<Page, SessionError> {
        let held = |index: &Self| {
            let index = index.lock();
            let first = at.saturating_sub(BEFORE).max(1);
            index
                .docs
                .iter()
                .filter(|doc| doc.live && doc.session == session && !exclude.sessions.contains(&doc.session) && reaches(scope, &doc.folder))
                .max_by_key(|doc| doc.last_ms)
                .map(|doc| (span_of(doc, first), doc.lines))
        };
        let mut found = held(self);
        if found.is_none() {
            self.admit(files, roots, session, scope, exclude);
            found = held(self);
        }
        let Some((span, total)) = found else { return Err(SessionError::NotFound) };
        let first = at.saturating_sub(BEFORE).max(1);
        let last = at.saturating_add(AFTER);
        let lines = match &span {
            Some(span) => {
                self.note(&span.path);
                lines_between(files, span, first, last).ok_or(SessionError::Failed)?
            }
            None => Vec::new(),
        };
        let end = lines.last().map_or_else(|| total.min(at), |(number, _)| *number);
        let more = end < total;
        let (shown, cursor, cut) = shape(&lines, end, false, &super::sessions::describe_at);
        Ok(Page { lines: shown, times: Vec::new(), cursor, more: more || cut, state, first: 0, earlier: false })
    }

    // Reads the transcript of one session under the folders chosen into the index at once, ahead of its turn: a session asked for by its id
    // is read now, from the start, and takes room from any other transcript if the bound has none.
    fn admit(&self, files: &Files, roots: &[String], session: &str, scope: Scope<'_>, exclude: &Exclude) {
        if roots.is_empty() || exclude.sessions.iter().any(|own| own == session) {
            return;
        }
        let _turn = self.looking.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(candidate) = self.candidates(files, roots, scope.others).into_iter().find(|candidate| candidate.session == session) else { return };
        let mut bytes = ADMIT_BYTES;
        self.take(files, &candidate, scope, u64::MAX, &mut bytes, Instant::now(), ADMIT_TIME);
    }

    /// The canonical working folder of a session that is indexed and in reach.
    pub fn folder_of(&self, session: &str, scope: Scope<'_>, exclude: &Exclude) -> Option<String> {
        let state = self.lock();
        state
            .docs
            .iter()
            .filter(|doc| doc.live && doc.session == session && !exclude.sessions.contains(&doc.session) && reaches(scope, &doc.folder))
            .max_by_key(|doc| doc.last_ms)
            .map(|doc| doc.folder.clone())
    }

    /// No folder has its coding sessions to be read: nothing is found, nothing of the program's folder is looked at, and no session is found by
    /// its id until a folder has it on again.
    pub fn withdraw(&self) {
        self.lock().withdraw();
    }

    /// The working folder of a session found by its id: from the index, and for one it has not read yet (after the app was restarted, or
    /// before its turn) from the head of its transcript, looked for only under the folders the last look was made for.
    #[cfg(unix)]
    pub fn folder_named(&self, files: &Files, session: &str, scope: Scope<'_>, exclude: &Exclude) -> Option<String> {
        if let Some(folder) = self.folder_of(session, scope, exclude) {
            return Some(folder);
        }
        if exclude.sessions.iter().any(|own| own == session) {
            return None;
        }
        let roots = self.lock().roots.clone();
        if roots.is_empty() {
            return None;
        }
        let candidate = self.candidates(files, &roots, scope.others).into_iter().find(|candidate| candidate.session == session)?;
        let folder = self.folder_for(files, &candidate, scope)?;
        (!(scope.unread)(&folder)).then_some(folder)
    }

    #[cfg(not(unix))]
    #[allow(clippy::unused_self)]
    pub fn folder_named(&self, _: &Files, session: &str, scope: Scope<'_>, exclude: &Exclude) -> Option<String> {
        self.folder_of(session, scope, exclude)
    }

    /// How many sessions are indexed (for the proof).
    pub fn sessions(&self) -> usize {
        self.lock().docs.iter().filter(|doc| doc.live).count()
    }

    /// Whether the index holds a word (for the proof): the word as a search takes it, so `Migrations` is `migration`.
    #[cfg(any(test, feature = "test-support"))]
    pub fn knows(&self, word: &str) -> bool {
        let state = self.lock();
        tokens(word)
            .iter()
            .any(|token| state.dict.get(token.term.as_str()).is_some_and(|id| state.postings.get(*id as usize).is_some_and(|places| !places.is_empty())))
    }

    /// How many places the index holds, and how many it may (for the proof).
    #[cfg(any(test, feature = "test-support"))]
    pub fn places(&self) -> (usize, usize) {
        let state = self.lock();
        (state.physical(), self.cap)
    }
}

impl State {
    fn withdraw(&mut self) {
        self.roots.clear();
        for doc in &mut self.docs {
            doc.live = false;
        }
        self.backlog = false;
        self.capped = false;
    }

    // The places in memory: those of transcripts held, and those of transcripts given up that no sweep has taken yet.
    const fn physical(&self) -> usize {
        self.count + self.garbage
    }

    // The transcripts that may give way to one that counts as `rank` new: those no answer reaches, and those older than it. Not `keep`.
    fn evictable(&self, keep: Option<usize>, rank: u64) -> impl Iterator<Item = usize> + '_ {
        self.docs
            .iter()
            .enumerate()
            .filter(move |(at, doc)| !doc.dropped && doc.postings > 0 && Some(*at) != keep && (!doc.live || doc.modified < rank))
            .map(|(at, _)| at)
    }

    // Whether there is room to take lines of a transcript that counts as `rank` new: for a transcript the index has none of, a quarter of the
    // bound is left free for the growth of those it has, so that one that gave way is not read in again at once.
    fn room_for(&self, keep: Option<usize>, rank: u64, new: bool, cap: usize) -> bool {
        let limit = if new { cap - cap / 4 } else { cap };
        self.count < limit || self.evictable(keep, rank).next().is_some()
    }

    // Makes room by dropping the places of the transcripts that no answer reaches, then the oldest ones older than `rank`, down to an eighth
    // under the bound so that it is not done for every line; false when there is nothing to give way.
    fn make_room(&mut self, keep: usize, rank: u64, cap: usize) -> bool {
        if self.garbage > 0 {
            self.sweep();
            if self.physical() < cap {
                return true;
            }
        }
        let mut order: Vec<usize> = self.evictable(Some(keep), rank).collect();
        order.sort_by_key(|at| (self.docs[*at].live, self.docs[*at].modified));
        let target = cap - cap / 8;
        for at in order {
            if self.count <= target {
                break;
            }
            self.drop_doc(at);
        }
        if self.count > target {
            self.trim_own(keep, rank, cap);
        } else {
            self.sweep();
        }
        self.physical() < cap
    }

    // When nothing older is left to give way, the newest transcript gives up its own oldest lines to take newer ones: its places for the
    // first lines go, in the share the bound is over by, and those lines are still read from the transcript, only no longer found by words.
    fn trim_own(&mut self, keep: usize, rank: u64, cap: usize) {
        let newest = !self.docs.iter().any(|doc| !doc.dropped && doc.live && doc.modified > rank);
        let doc = &self.docs[keep];
        if newest && doc.postings > 0 && doc.lines > doc.floor {
            let need = self.physical().saturating_sub(cap - cap / 8);
            let share = (need as f64 / doc.postings as f64).min(1.0);
            let span = doc.lines - doc.floor;
            let lines = ((span as f64 * share).ceil() as u64).clamp(1, span);
            self.docs[keep].floor += lines;
        }
        self.sweep();
    }

    // Gives up a transcript: it is no longer found, and its places go at the next sweep.
    fn drop_doc(&mut self, at: usize) {
        let doc = &mut self.docs[at];
        if doc.dropped {
            return;
        }
        doc.dropped = true;
        doc.live = false;
        self.garbage += doc.postings;
        self.count -= doc.postings;
        doc.postings = 0;
        doc.floor = 0;
        doc.marks = Vec::new();
        doc.indexed_to = 0;
        doc.lines = 0;
        let path = std::mem::take(&mut doc.path);
        if self.by_path.get(&path) == Some(&at) {
            self.by_path.remove(&path);
        }
        self.heads.remove(&path);
    }

    // Takes the places of the transcripts given up, and of the lines transcripts gave up, out of memory, and the words that nothing holds any
    // more with them; counts what is left of each transcript again.
    fn sweep(&mut self) {
        let held: Vec<(bool, u64)> = self.docs.iter().map(|doc| (!doc.dropped, doc.floor)).collect();
        let mut per = vec![0_usize; held.len()];
        let mut postings = std::mem::take(&mut self.postings);
        for places in &mut postings {
            places.retain(|place| {
                let at = (place >> 32) as usize;
                let kept = held.get(at).is_some_and(|(held, floor)| *held && (place & LINE_MASK) > *floor);
                if kept {
                    per[at] += 1;
                }
                kept
            });
        }
        let old = std::mem::take(&mut self.dict);
        let mut dict = HashMap::with_capacity(old.len());
        let mut kept: Vec<Vec<u64>> = Vec::with_capacity(old.len());
        for (term, id) in old {
            let mut places = std::mem::take(&mut postings[id as usize]);
            if places.is_empty() {
                continue;
            }
            if places.capacity() > places.len() * 2 {
                places.shrink_to_fit();
            }
            dict.insert(term, u32::try_from(kept.len()).unwrap_or(u32::MAX));
            kept.push(places);
        }
        self.dict = dict;
        self.postings = kept;
        self.garbage = 0;
        self.count = per.iter().sum();
        for (doc, held) in self.docs.iter_mut().zip(per) {
            doc.postings = held;
        }
    }

    // Adds one whole line of a transcript: its number, and its words.
    fn add(&mut self, at: usize, parsed: Parsed) {
        let number = {
            let doc = &mut self.docs[at];
            doc.lines += 1;
            if doc.lines % MARK_EVERY == 1 && doc.lines > 1 {
                doc.marks.push(parsed.start);
            }
            doc.indexed_to = parsed.end;
            if let Some(ms) = parsed.ms {
                doc.first_ms = if doc.first_ms == 0 { ms } else { doc.first_ms.min(ms) };
                doc.last_ms = doc.last_ms.max(ms);
            }
            doc.lines
        };
        let key = ((at as u64) << 32) | (number & LINE_MASK);
        let mut added = 0;
        for term in parsed.terms {
            let id = match self.dict.get(term.as_str()) {
                Some(id) => *id,
                None => {
                    let id = u32::try_from(self.postings.len()).unwrap_or(u32::MAX);
                    if id == u32::MAX {
                        continue;
                    }
                    self.dict.insert(term.into_boxed_str(), id);
                    self.postings.push(Vec::new());
                    id
                }
            };
            self.postings[id as usize].push(key);
            added += 1;
        }
        self.count += added;
        self.docs[at].postings += added;
    }
}

// The distinct words of one transcript line, once masked, and the time it was written: of every piece of its text, up to a bound on how much
// text one line may give. Taken apart without the index held.
fn words_of(line: &[u8]) -> (Option<u64>, Vec<String>) {
    if line.is_empty() {
        return (None, Vec::new());
    }
    let Ok(Value::Object(entry)) = serde_json::from_slice::<Value>(line) else { return (None, Vec::new()) };
    let ms = entry.get("timestamp").and_then(Value::as_str).and_then(timestamp_ms);
    let mut room = MAX_LINE_TEXT;
    let mut terms: Vec<String> = Vec::new();
    for (_, text) in texts_of(&entry) {
        if room == 0 {
            break;
        }
        let text = masked(&text);
        for token in tokens(&text) {
            if token.to > room {
                break;
            }
            terms.push(token.term);
        }
        room = room.saturating_sub(text.len());
    }
    terms.sort_unstable();
    terms.dedup();
    (ms, terms)
}

// Where the lines from the one wanted on are read from, copied out of the index.
fn span_of(doc: &Doc, first: u64) -> Option<Span> {
    if first == 0 || first > doc.lines {
        return None;
    }
    let mark = usize::try_from((first - 1) / MARK_EVERY).ok()?;
    Some(Span { path: doc.path.clone(), lines: doc.lines, from: *doc.marks.get(mark)?, skip: u64::try_from(mark).ok()? * MARK_EVERY })
}

// Whether the folder is one whose coding sessions may be read: not a place that is never read, and within a chosen folder that allows it.
fn reaches(scope: Scope<'_>, folder: &str) -> bool {
    !(scope.unread)(folder) && (scope.holds)(folder)
}

// The program's name for the project folder of a working folder: every character that is not a letter or a digit becomes a dash.
fn slug(folder: &str) -> String {
    folder.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

// A working folder as the transcript wrote it, made canonical when it still exists; one that is gone stays as written when it is a canonical
// path, so that the sessions of a folder the person has since deleted are still theirs to search.
fn canonical_cwd(raw: &str, scope: Scope<'_>) -> Option<String> {
    if !paths::is_canonical(raw) || (scope.unread)(raw) {
        return None;
    }
    match fs::canonicalize(raw) {
        Ok(real) => real.to_str().map(str::to_owned),
        Err(_) => Some(raw.to_owned()),
    }
}

/// A word of a text: its form for the index, and where it is in the text (bytes).
#[derive(Debug, PartialEq, Eq)]
pub struct Token {
    pub term: String,
    pub from: usize,
    pub to: usize,
}

const STOP: &[&str] = &[
    "of", "to", "in", "on", "is", "it", "as", "at", "by", "be", "or", "an", "if", "so", "do", "we", "my", "me", "no", "up", "us", "he", "the", "and", "for",
    "with", "that", "this", "from", "you", "your", "are", "was", "were", "not", "but", "can", "will", "has", "have", "had", "does", "did", "his", "her", "its",
    "our", "out", "any", "all", "about", "there", "their", "them", "then", "than", "into", "just", "also", "what", "when", "which", "who", "how", "why", "yes",
    "let",
];

/// The words of a text, lowercase, in the form the index keeps them in: split at anything that is not a letter or a digit and between a
/// lowercase and an upper-case letter, with a short list of small words left out, a long run that mixes letters and digits (a hash, an id)
/// left out, and an ending taken off an English word so that "migrations" and "migrating" meet "migration".
pub fn tokens(text: &str) -> Vec<Token> {
    let mut found = Vec::new();
    let mut start: Option<usize> = None;
    let mut before: Option<char> = None;
    for (at, c) in text.char_indices().chain(std::iter::once((text.len(), ' '))) {
        let word = c.is_alphanumeric();
        if let Some(from) = start {
            if !word || (before.is_some_and(char::is_lowercase) && c.is_uppercase()) {
                keep(&text[from..at], from, at, &mut found);
                start = word.then_some(at);
            }
        } else if word {
            start = Some(at);
        }
        before = Some(c);
    }
    // The marks masking leaves are not words of the text.
    let spans: Vec<(usize, usize)> =
        ["[secret]", "[card number]", "[code]"].iter().flat_map(|mark| text.match_indices(mark).map(|(at, _)| (at, at + mark.len()))).collect();
    found.retain(|token| !spans.iter().any(|(from, to)| token.from >= *from && token.to <= *to));
    found
}

fn keep(raw: &str, from: usize, to: usize, found: &mut Vec<Token>) {
    let length = raw.chars().count();
    if !(2..=40).contains(&length) {
        return;
    }
    let lower = raw.to_lowercase();
    let digits = lower.chars().any(|c| c.is_ascii_digit());
    let letters = lower.chars().any(char::is_alphabetic);
    // A hash, an id or a key: long, and letters with digits.
    if (length >= 20 && digits && letters) || (length >= 12 && lower.chars().all(|c| c.is_ascii_hexdigit()) && digits) {
        return;
    }
    if STOP.contains(&lower.as_str()) {
        return;
    }
    found.push(Token { term: stem(&lower), from, to });
}

fn stem(word: &str) -> String {
    if !word.is_ascii() {
        return word.to_owned();
    }
    let mut stem = word;
    if stem.len() > 3 && stem.ends_with('s') && !stem.ends_with("ss") {
        stem = &stem[..stem.len() - 1];
    }
    for ending in ["ion", "ing", "ed"] {
        if stem.len() >= ending.len() + 4 && stem.ends_with(ending) {
            stem = &stem[..stem.len() - ending.len()];
            break;
        }
    }
    if stem.len() > 4 && stem.ends_with('e') {
        stem = &stem[..stem.len() - 1];
    }
    stem.to_owned()
}

// The text up to `cap` characters, cut where a word ends, so that masking, which comes after, never sees half a secret.
fn head(text: &str, cap: usize) -> &str {
    if text.chars().count() <= cap {
        return text;
    }
    let end = text.char_indices().nth(cap).map_or(text.len(), |(at, _)| at);
    let cut = text[..end].rfind(char::is_whitespace).unwrap_or(0);
    &text[..cut]
}

// A piece of a line's text as the index and an excerpt take it: cut where a word ends, then masked.
fn masked(text: &str) -> String {
    redact::mask(head(text, MAX_LINE_TEXT))
}

// What a transcript line says, as pieces of text with who said each: the person's words, the program's, a tool call and what it returned.
// A helper agent's lines and the program's own notes are left out, as `describe` leaves them; what the person said is what `said_by_person`
// says (typed, or relayed to the session by a peer), the one classifier of it.
fn texts_of(entry: &serde_json::Map<String, Value>) -> Vec<(Role, String)> {
    if entry.get("isSidechain") == Some(&Value::Bool(true)) {
        return Vec::new();
    }
    let kind = entry.get("type").and_then(Value::as_str);
    let mut found = Vec::new();
    if let Some(said) = said_by_person(entry) {
        // A file the person handed over is found by its name, not by its words.
        found.extend(said.markers.into_iter().filter(|marker| marker.starts_with("[file: ")).map(|marker| (Role::You, marker)));
        if !said.words.trim().is_empty() {
            found.push((Role::You, said.words));
        }
    }
    if entry.get("isMeta") == Some(&Value::Bool(true)) {
        return found;
    }
    let Some(content) = entry.get("message").and_then(|message| message.get("content")) else { return found };
    if let (Some("user" | "assistant"), Value::Array(blocks)) = (kind, content) {
        for block in blocks {
            let Value::Object(block) = block else { continue };
            let text = |name: &str| block.get(name).and_then(Value::as_str);
            match (kind, block.get("type").and_then(Value::as_str)) {
                (Some("assistant"), Some("text")) => {
                    if let Some(said) = text("text").filter(|said| !said.trim().is_empty()) {
                        found.push((Role::Claude, said.to_owned()));
                    }
                }
                (Some("assistant"), Some("tool_use")) => {
                    let name = text("name").unwrap_or_default();
                    let mut said = String::from(name);
                    if let Some(Value::Object(input)) = block.get("input") {
                        for key in ["description", "command", "file_path", "path", "pattern", "query", "url", "prompt"] {
                            if let Some(Value::String(value)) = input.get(key) {
                                said.push(' ');
                                said.push_str(value);
                            }
                        }
                    }
                    found.push((Role::Tool, said));
                }
                (Some("user"), Some("tool_result")) => {
                    let returned = match block.get("content") {
                        Some(Value::String(text)) => text.clone(),
                        Some(Value::Array(items)) => items.iter().filter_map(|item| item.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join(" "),
                        _ => String::new(),
                    };
                    if !returned.trim().is_empty() {
                        found.push((Role::Result, returned));
                    }
                }
                _ => {}
            }
        }
    }
    found
}

// The bytes of one line of a transcript, by its number, found from the nearest mark before it.
#[cfg(unix)]
fn line_at(files: &Files, span: &Span, number: u64) -> Option<Vec<u8>> {
    let mut found = lines_raw(files, span, number, number)?;
    found.pop().map(|(_, bytes)| bytes)
}

#[cfg(not(unix))]
fn line_at(_: &Files, _: &Span, _: u64) -> Option<Vec<u8>> {
    None
}

// The lines first..=last (numbers from 1) of a transcript, as read, for lines of the indexed part only; `span` was taken for `first`.
#[cfg(unix)]
fn lines_raw(files: &Files, span: &Span, first: u64, last: u64) -> Option<Vec<(u64, Vec<u8>)>> {
    if first == 0 || first > span.lines {
        return Some(Vec::new());
    }
    let mut file = open_private(&files.base_of(&span.path)?, &span.path, files.person()).ok()?;
    file.seek(SeekFrom::Start(span.from)).ok()?;
    let mut reader = BufReader::new(file);
    let mut number = span.skip;
    let last = last.min(span.lines);
    let mut found = Vec::new();
    let mut buffer = Vec::new();
    while number < last {
        buffer.clear();
        // A line is read whole up to the most this reads; the rest of a longer one is passed over.
        let mut limited = (&mut reader).take(MAX_LINE_BYTES as u64 + 1);
        let read = limited.read_until(b'\n', &mut buffer).ok()?;
        if read == 0 {
            break;
        }
        if buffer.last() != Some(&b'\n') {
            if buffer.len() > MAX_LINE_BYTES {
                let mut skipped = Vec::new();
                reader.read_until(b'\n', &mut skipped).ok()?;
                buffer.clear();
            } else {
                // The end of the file without a line break: not a whole line.
                break;
            }
        } else {
            buffer.pop();
        }
        number += 1;
        if number >= first {
            found.push((number, if buffer.len() > MAX_LINE_BYTES { Vec::new() } else { buffer.clone() }));
        }
    }
    Some(found)
}

#[cfg(not(unix))]
fn lines_raw(_: &Files, _: &Span, _: u64, _: u64) -> Option<Vec<(u64, Vec<u8>)>> {
    None
}

// The lines first..=last as text, as a read of a session gives them: cut to the most of a line a read takes, and still to be described.
fn lines_between(files: &Files, span: &Span, first: u64, last: u64) -> Option<Vec<(u64, String)>> {
    let raw = lines_raw(files, span, first, last)?;
    Some(raw.into_iter().map(|(number, bytes)| (number, String::from_utf8_lossy(&bytes).chars().take(64 * 1024).collect())).collect())
}

// The hit a line makes for the words, when it holds them: the piece of the line that holds the most, and the words around the first.
fn hit_of(doc: &Snap, number: u64, line: &[u8], words: &[String], range: (Option<u64>, Option<u64>)) -> Option<Hit> {
    let Ok(Value::Object(entry)) = serde_json::from_slice::<Value>(line) else { return None };
    let ms = entry.get("timestamp").and_then(Value::as_str).and_then(timestamp_ms).unwrap_or(doc.last_ms);
    if range.0.is_some_and(|from| ms < from) || range.1.is_some_and(|to| ms >= to) {
        return None;
    }
    let mut best: Option<(usize, Role, String, usize)> = None;
    for (role, text) in texts_of(&entry) {
        let text = masked(&text);
        let found = tokens(&text);
        let matched = words.iter().filter(|word| found.iter().any(|token| &token.term == *word)).count();
        let first = found.iter().find(|token| words.contains(&token.term)).map(|token| token.from);
        if let Some(first) = first
            && best.as_ref().is_none_or(|(most, ..)| matched > *most)
        {
            best = Some((matched, role, text, first));
        }
    }
    let (_, role, text, first) = best?;
    Some(Hit { session: doc.session.clone(), line: number, role, ms, folder: doc.folder.clone(), excerpt: excerpt(&text, first) })
}

// About `EXCERPT` characters of the text around byte `first`, on one line, with an ellipsis where the text goes on.
fn excerpt(text: &str, first: usize) -> String {
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let at = chars.iter().position(|(byte, _)| *byte >= first).unwrap_or(0);
    let start = at.saturating_sub(EXCERPT / 3);
    let end = (start + EXCERPT).min(chars.len());
    let from = chars.get(start).map_or(0, |(byte, _)| *byte);
    let to = chars.get(end).map_or(text.len(), |(byte, _)| *byte);
    let flat = redact::one_line(&text[from..to], EXCERPT);
    format!("{}{flat}{}", if start > 0 { "…" } else { "" }, if end < chars.len() { "…" } else { "" })
}

/// Milliseconds since the epoch of a timestamp as the program writes it (`2026-11-04T09:12:33.123Z`), or none for one that is not.
pub fn timestamp_ms(text: &str) -> Option<u64> {
    let (day, time) = text.split_once('T')?;
    let start = day_ms(day)?;
    let time = time.trim_end_matches('Z');
    let mut parts = time.split(':');
    let hours: u64 = parts.next()?.parse().ok()?;
    let minutes: u64 = parts.next()?.parse().ok()?;
    let seconds = parts.next().unwrap_or("0");
    let (whole, fraction) = seconds.split_once('.').unwrap_or((seconds, "0"));
    let whole: u64 = whole.parse().ok()?;
    let millis: u64 = format!("{fraction:0<3}")[..3].parse().ok()?;
    (hours < 24 && minutes < 60 && whole < 62).then_some(start + ((hours * 60 + minutes) * 60 + whole) * 1000 + millis)
}

/// Milliseconds since the epoch at the start (UTC) of a day written `YYYY-MM-DD`.
pub fn day_ms(day: &str) -> Option<u64> {
    let mut parts = day.split('-');
    let year: i64 = parts.next()?.parse().ok()?;
    let month: i64 = parts.next()?.parse().ok()?;
    let date: i64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&date) || !(1970..=9999).contains(&year) {
        return None;
    }
    // Days from the civil date (Howard Hinnant's algorithm).
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let of_year = year.rem_euclid(400);
    let of_day = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + date - 1;
    let of_era = of_year * 365 + of_year / 4 - of_year / 100 + of_day;
    let days = era * 146_097 + of_era - 719_468;
    u64::try_from(days).ok().map(|days| days * 86_400_000)
}

/// The day (UTC) `YYYY-MM-DD` and the minute `HH:MM` of a time in milliseconds, as a hit shows it.
pub fn clock(ms: u64) -> String {
    let seconds = ms / 1000;
    let days = i64::try_from(seconds / 86_400).unwrap_or(0);
    let of_day = seconds % 86_400;
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let of_era = shifted.rem_euclid(146_097);
    let year_of_era = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let day_of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let date = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 { shifted_month + 3 } else { shifted_month - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{date:02} {:02}:{:02}", of_day / 3600, of_day % 3600 / 60)
}

impl Watcher {
    /// Says no folder has its coding sessions to be read (see [`Index::withdraw`]).
    pub fn withdraw_search(&self) {
        self.index().withdraw();
        // Remote is off: the program's other folders are let go, and held again at the next listing with Remote on.
        self.program_release();
    }

    /// Looks through the transcripts of the chosen folders a little further (see [`Index::refresh`]).
    pub fn refresh_in(&self, roots: &[String], scope: Scope<'_>, exclude: &Exclude, now: u64) {
        self.index().refresh(self.files(), roots, scope, exclude, now, false);
    }

    /// The sessions whose transcripts hold the words of `query`, in the folders a scope reaches, with a line of each as the transcript has it.
    #[allow(clippy::too_many_arguments)]
    pub fn search_in(
        &self,
        query: &str,
        roots: &[String],
        within: Option<&str>,
        range: (Option<u64>, Option<u64>),
        limit: usize,
        scope: Scope<'_>,
        exclude: &Exclude,
        now: u64,
    ) -> Result<Found, SearchError> {
        // What was written since the last look is found too.
        self.index().refresh(self.files(), roots, scope, exclude, now, true);
        self.index().search(self.files(), query, within, range, limit, scope, exclude)
    }

    /// The lines around line `at` of a session, from its transcript (any session in a folder in reach, ended long ago or not): in the host's
    /// short words, masked, with the cursor to read on from.
    #[allow(clippy::too_many_arguments)]
    pub fn read_around_in(
        &self,
        session: &str,
        at: u64,
        roots: &[String],
        scope: Scope<'_>,
        exclude: &Exclude,
        state: RunState,
        now: u64,
    ) -> Result<Page, SessionError> {
        self.index().refresh(self.files(), roots, scope, exclude, now, true);
        self.index().around(self.files(), session, at, roots, scope, exclude, state)
    }

    /// The working folder of a session whose transcript the index holds, or sits under the folders the last look was made for (so it is found
    /// after the app was restarted, before the index has read it), whatever folders are chosen now, for the host to decide a call on (rule 36,
    /// step 7) when the registry no longer lists the session: `None` for any other. The folder is the host's reading of the transcript, never
    /// the call's.
    pub fn indexed_folder_of(&self, session: &str, unread: &dyn Fn(&str) -> bool, others: bool, exclude: &Exclude) -> Option<String> {
        let everywhere = |_: &str| true;
        self.index().folder_named(self.files(), session, Scope { unread, holds: &everywhere, others }, exclude)
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::fs;
    use std::io::Write;
    use std::os::unix::fs::MetadataExt;
    use std::path::PathBuf;

    use serde_json::json;

    use super::{Role, SearchError, clock, day_ms, timestamp_ms, tokens};
    use crate::code::RunState;
    use crate::code::sessions::{Exclude, Scope, SessionError, Watcher};
    use crate::testing::TempDir;

    fn id(number: u64) -> String {
        format!("00000000-0000-4000-8000-{number:012x}")
    }

    fn slug(folder: &str) -> String {
        folder.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
    }

    struct Rig {
        home: TempDir,
        claude: PathBuf,
        watcher: Watcher,
    }

    impl Rig {
        fn new() -> Self {
            Self::capped(None)
        }

        // A rig whose index keeps at most `cap` places, when one is given.
        fn capped(cap: Option<usize>) -> Self {
            let home = TempDir::new("search");
            let claude = PathBuf::from(home.canonical()).join(".claude");
            fs::create_dir_all(claude.join("projects")).expect("projects");
            let person = fs::metadata(home.path()).ok().map(|metadata| metadata.uid());
            let watcher = Watcher::new(claude.clone(), Vec::new(), person);
            Self { watcher: cap.map_or(watcher, |cap| Watcher::new(claude.clone(), Vec::new(), person).index_bounded(cap)), home, claude }
        }

        // Says a transcript was last changed `seconds` after the epoch, so that the order of transcripts is the test's.
        fn touch(path: &PathBuf, seconds: u64) {
            let file = fs::OpenOptions::new().write(true).open(path).expect("open");
            file.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(seconds)).expect("a time");
        }

        fn folder(&self, name: &str) -> String {
            let path = PathBuf::from(self.home.canonical()).join(name);
            fs::create_dir_all(&path).expect("a folder");
            path.to_str().expect("utf8").to_owned()
        }

        // A transcript of a session working in `folder`, with the lines given.
        fn write(&self, folder: &str, session: u64, lines: &[serde_json::Value]) -> PathBuf {
            let dir = self.claude.join("projects").join(slug(folder));
            fs::create_dir_all(&dir).expect("a project folder");
            let path = dir.join(format!("{}.jsonl", id(session)));
            let mut text = String::new();
            for line in lines {
                text.push_str(&line.to_string());
                text.push('\n');
            }
            fs::write(&path, text).expect("a transcript");
            path
        }

        fn append(&self, path: &PathBuf, line: &serde_json::Value) {
            let mut file = fs::OpenOptions::new().append(true).open(path).expect("open");
            writeln!(file, "{line}").expect("append");
        }

        fn search(&self, roots: &[String], query: &str) -> super::Found {
            self.search_in(roots, query, None, (None, None))
        }

        fn search_in(&self, roots: &[String], query: &str, within: Option<&str>, range: (Option<u64>, Option<u64>)) -> super::Found {
            let scope = Scope::of(roots);
            scope.with(|scope| self.watcher.search_in(query, roots, within, range, 10, scope, &Exclude::default(), 1).expect("a search"))
        }
    }

    fn user(folder: &str, at: &str, text: &str) -> serde_json::Value {
        json!({"type": "user", "cwd": folder, "timestamp": at, "message": {"role": "user", "content": text}})
    }

    fn said(folder: &str, at: &str, text: &str) -> serde_json::Value {
        json!({"type": "assistant", "cwd": folder, "timestamp": at, "message": {"role": "assistant", "content": [{"type": "text", "text": text}]}})
    }

    #[test]
    fn a_hit_names_the_line_and_its_excerpt_is_the_transcripts_own_words() {
        let rig = Rig::new();
        let app = rig.folder("app");
        let path = rig.write(
            &app,
            1,
            &[
                user(&app, "2026-11-03T09:00:00.000Z", "please fix the login bug"),
                said(&app, "2026-11-03T09:01:00.000Z", "The migration for the users table was missing a column, so I added it."),
                said(&app, "2026-11-03T09:02:00.000Z", "Tests pass now."),
            ],
        );
        let found = rig.search(std::slice::from_ref(&app), "migrations users");
        assert_eq!(found.hits.len(), 1, "{found:?}");
        let hit = &found.hits[0];
        assert_eq!((hit.session.as_str(), hit.line, hit.role), (id(1).as_str(), 2, Role::Claude));
        assert_eq!(hit.folder, app);
        assert_eq!(clock(hit.ms), "2026-11-03 09:01");
        // The excerpt is a piece of the line's text in the transcript.
        let text = fs::read_to_string(path).expect("the transcript");
        let line: serde_json::Value = serde_json::from_str(text.lines().nth(1).expect("line 2")).expect("json");
        let spoken = line["message"]["content"][0]["text"].as_str().expect("text");
        assert!(spoken.contains(hit.excerpt.trim_matches('…')), "{} / {spoken}", hit.excerpt);
        assert_eq!(found.searched, 1);
    }

    #[test]
    fn a_file_the_person_handed_over_is_found_by_its_name_and_never_by_its_words_or_bytes() {
        let rig = Rig::new();
        let app = rig.folder("app");
        let handed = json!({"type": "user", "cwd": app, "timestamp": "2026-11-03T09:00:00.000Z", "message": {"role": "user", "content": [
            {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "QUJD".repeat(2000)}},
            {"type": "text", "text": "[attached file: budget.csv]\nnarwhal,12\nplatypus,34"},
            {"type": "text", "text": "please total the budget"}
        ]}});
        rig.write(&app, 1, &[handed]);
        let by_name = rig.search(std::slice::from_ref(&app), "budget.csv");
        assert_eq!(by_name.hits.len(), 1, "{by_name:?}");
        assert!(by_name.hits[0].excerpt.contains("[file: budget.csv]") && !by_name.hits[0].excerpt.contains("narwhal"), "{:?}", by_name.hits[0]);
        assert!(rig.search(std::slice::from_ref(&app), "platypus").hits.is_empty(), "the words of the file are not searched");
        assert!(rig.search(std::slice::from_ref(&app), "QUJDQUJD").hits.is_empty(), "nor are the bytes of a picture");
    }

    #[test]
    fn what_the_person_said_through_a_peer_is_found_and_another_sessions_envelope_is_not() {
        let rig = Rig::new();
        let app = rig.folder("app");
        let peer = |at: &str, body: &str| {
            json!({"type": "user", "isMeta": true, "cwd": app, "timestamp": at, "origin": {"kind": "peer", "from": "uds:sylo-pod:cc-msg-0"},
                "message": {"role": "user", "content": format!("Another Claude session sent a message:\n{body}\n\nThis came from another Claude session \u{2014} not typed by your user.")}})
        };
        rig.write(
            &app,
            1,
            &[
                peer("2026-11-03T09:00:00.000Z", "look into the pangolin report"),
                peer("2026-11-03T09:01:00.000Z", "<agent-message from=\"x\">the narwhal plan</agent-message>"),
                json!({"type": "user", "isMeta": true, "cwd": app, "timestamp": "2026-11-03T09:02:00.000Z", "message": {"content": "a platypus reminder"}}),
            ],
        );
        let found = rig.search(std::slice::from_ref(&app), "pangolin");
        assert_eq!(found.hits.len(), 1, "{found:?}");
        assert_eq!((found.hits[0].line, found.hits[0].role), (1, Role::You));
        assert!(!found.hits[0].excerpt.contains("another Claude session"), "{}", found.hits[0].excerpt);
        assert!(rig.search(std::slice::from_ref(&app), "narwhal").hits.is_empty(), "another session's envelope is not the person's");
        assert!(rig.search(std::slice::from_ref(&app), "platypus").hits.is_empty(), "nor is a note the program wrote");
    }

    #[test]
    fn a_folder_that_was_not_chosen_is_never_opened_or_indexed() {
        let rig = Rig::new();
        let app = rig.folder("app");
        let other = rig.folder("other");
        // A name that begins with the chosen folder's, but is another folder.
        let sibling = rig.folder("app-private");
        rig.write(&app, 1, &[user(&app, "2026-11-03T09:00:00.000Z", "the shared word zebra")]);
        let secret = rig.write(&other, 2, &[user(&other, "2026-11-03T09:00:00.000Z", "zebra in the other folder")]);
        let near = rig.write(&sibling, 3, &[user(&sibling, "2026-11-03T09:00:00.000Z", "zebra in the sibling folder")]);
        let found = rig.search(std::slice::from_ref(&app), "zebra");
        assert_eq!(found.hits.iter().map(|hit| hit.session.clone()).collect::<Vec<_>>(), vec![id(1)]);
        let opened = rig.watcher.index().opened();
        assert!(!opened.contains(&secret), "a transcript of a folder that was not chosen was opened");
        let _ = near;
        // The sibling's transcript may have been looked at for its folder, and none of its words are in the index.
        assert_eq!(rig.watcher.index().sessions(), 1);
        // A folder that is chosen later is found without anything before it being kept.
        let found = rig.search(&[app.clone(), other.clone()], "zebra");
        assert_eq!(found.hits.len(), 2);
    }

    #[test]
    fn a_folder_that_is_withdrawn_leaves_every_answer_at_once() {
        let rig = Rig::new();
        let app = rig.folder("app");
        rig.write(&app, 1, &[user(&app, "2026-11-03T09:00:00.000Z", "remember the walrus")]);
        assert_eq!(rig.search(std::slice::from_ref(&app), "walrus").hits.len(), 1);
        let none: Vec<String> = Vec::new();
        assert!(rig.search(&none, "walrus").hits.is_empty());
        assert_eq!(rig.search(&[app], "walrus").hits.len(), 1, "and back again, with nothing read twice");
    }

    #[test]
    fn a_credential_file_beside_the_transcripts_is_never_opened() {
        let rig = Rig::new();
        let app = rig.folder("app");
        rig.write(&app, 1, &[user(&app, "2026-11-03T09:00:00.000Z", "hello hippo")]);
        let dir = rig.claude.join("projects").join(slug(&app));
        for name in [".credentials.json", "settings.json", "auth.json", "a.key", "notes.jsonl"] {
            fs::write(dir.join(name), "{\"cwd\": \"x\", \"message\": {\"content\": \"hippo token\"}}\n").expect("a file");
        }
        fs::write(rig.claude.join(".credentials.json"), "hippo").expect("a credential");
        let found = rig.search(&[app], "hippo");
        assert_eq!(found.hits.len(), 1);
        assert!(
            rig.watcher
                .index()
                .opened()
                .iter()
                .all(|path| path.extension().is_some_and(|e| e == "jsonl") && path.file_name().is_some_and(|n| n != "notes.jsonl"))
        );
    }

    #[test]
    fn what_a_person_pasted_is_masked_in_the_excerpt_and_is_not_a_word_of_the_index() {
        let rig = Rig::new();
        let app = rig.folder("app");
        let key = "sk-abcdefghijklmnopqrstuvwxyz0123456789ABCDEF";
        rig.write(&app, 1, &[user(&app, "2026-11-03T09:00:00.000Z", &format!("deploy with the key {key} and my card 4242 4242 4242 4242 for lemur"))]);
        let found = rig.search(std::slice::from_ref(&app), "lemur");
        assert_eq!(found.hits.len(), 1);
        let shown = &found.hits[0].excerpt;
        assert!(!shown.contains("abcdefghijkl") && !shown.contains("4242"), "{shown}");
        // The key is no word of the index, and asking for it asks for nothing.
        let asked = Scope::of(std::slice::from_ref(&app))
            .with(|scope| rig.watcher.search_in(key, std::slice::from_ref(&app), None, (None, None), 5, scope, &Exclude::default(), 1));
        assert_eq!(asked, Err(SearchError::NoWords));
        // Nor are the pieces of the key or of the card: the index holds none of them, though it holds the words around them. A search cannot show
        // this (a hit is checked again when it is read), so the index is asked; it fails if the words of a line were taken before masking.
        for piece in ["sk", "4242", "ABCDEF"] {
            assert!(!rig.watcher.index().knows(piece), "{piece} is a word of the index");
        }
        assert!(rig.watcher.index().knows("lemur") && rig.watcher.index().knows("deploy"));
    }

    #[test]
    fn every_word_of_a_long_line_is_found_not_only_its_first_few() {
        let rig = Rig::new();
        let app = rig.folder("app");
        let long: Vec<String> = (0..400).map(|n| format!("zz{n}")).collect();
        rig.write(&app, 1, &[said(&app, "2026-11-03T09:00:00.000Z", &long.join(" "))]);
        for word in ["zz0", "zz47", "zz48", "zz399"] {
            assert_eq!(rig.search(std::slice::from_ref(&app), word).hits.len(), 1, "{word}");
        }
    }

    #[test]
    fn a_word_far_into_a_long_reply_or_a_tool_result_is_found_and_shown_in_its_excerpt() {
        let rig = Rig::new();
        let app = rig.folder("app");
        let words = |count: usize, tag: &str| (0..count).map(|n| format!("{tag}{n}")).collect::<Vec<_>>().join(" ");
        // A reply of about 6 KB and one of about 22 KB (inside the 24 KiB a line is kept to), each ending in a word nothing else has.
        let reply = format!("{} pelican", words(1_200, "zz"));
        let big = format!("{} walrus", words(3_300, "yy"));
        // A tool's result of about 4 KB, ending in a word of its own.
        let result = format!("{} heron", words(800, "xx"));
        assert!(reply.len() > 5_000 && big.len() > 20_000 && big.len() < 24 * 1024 && result.len() > 3_500, "{} {} {}", reply.len(), big.len(), result.len());
        rig.write(
            &app,
            1,
            &[
                said(&app, "2026-11-03T09:00:00.000Z", &reply),
                said(&app, "2026-11-03T09:01:00.000Z", &big),
                json!({"type": "user", "cwd": app, "timestamp": "2026-11-03T09:02:00.000Z",
                    "message": {"role": "user", "content": [{"type": "tool_result", "content": result}]}}),
            ],
        );
        let roots = [app.clone()];
        for (word, line, role) in [
            ("zz1199", 1, Role::Claude),
            ("pelican", 1, Role::Claude),
            ("yy3299", 2, Role::Claude),
            ("walrus", 2, Role::Claude),
            ("xx799", 3, Role::Result),
            ("heron", 3, Role::Result),
        ] {
            let found = rig.search(&roots, word);
            assert_eq!(found.hits.len(), 1, "{word} is not found");
            let hit = &found.hits[0];
            assert_eq!((hit.line, hit.role), (line, role), "{word}");
            assert!(hit.excerpt.contains(word), "the excerpt of {word} is {}", hit.excerpt);
            assert!(hit.excerpt.starts_with('…'), "{word}: the excerpt is the words around it, not the start of the line: {}", hit.excerpt);
        }
    }

    // Lines of `words` distinct words each, none shared with another session's.
    fn lines_of(app: &str, session: u64, count: u64) -> Vec<serde_json::Value> {
        (0..count).map(|n| said(app, "2026-11-03T09:00:00.000Z", &format!("kiwi{session}a{n} kiwi{session}b{n} kiwi{session}c{n}"))).collect()
    }

    #[test]
    fn past_its_bound_the_index_gives_up_the_oldest_and_still_takes_new_lines_and_sessions() {
        // Three places a line: 100 places hold some 30 lines.
        let rig = Rig::capped(Some(100));
        let app = rig.folder("app");
        let roots = [app.clone()];
        let mut paths = Vec::new();
        for session in 1..=5_u64 {
            let path = rig.write(&app, session, &lines_of(&app, session, 10));
            Rig::touch(&path, 1_000 + session);
            paths.push(path);
        }
        // The newest are read first, and the oldest wait: the bound is not a stop, and it is said.
        let first = rig.search(&roots, "kiwi5a0");
        assert_eq!(first.hits.len(), 1);
        assert!(first.behind, "the oldest have not been read");
        assert!(rig.search(&roots, "kiwi1a0").hits.is_empty());
        let (held, cap) = rig.watcher.index().places();
        assert!(held <= cap, "{held} places over {cap}");
        // A line of the newest session written after the bound was reached is found, and the oldest session read to make room is gone.
        for n in 100..140_u64 {
            rig.append(&paths[4], &said(&app, "2026-11-03T10:00:00.000Z", &format!("late{n} kiwi5z{n} kiwi5y{n}")));
        }
        assert_eq!(rig.search(&roots, "kiwi5z139").hits.len(), 1, "a line added after the bound is found");
        // Alone it is over the bound: it gave up its own first lines to take the newest, which is the order the bound keeps.
        assert!(rig.search(&roots, "kiwi5a0").hits.is_empty());
        assert!(rig.search(&roots, "kiwi3a0").hits.is_empty(), "an older session gave way");
        let (held, cap) = rig.watcher.index().places();
        assert!(held <= cap + 8, "{held} places over {cap}");
        // A session that starts after the bound was reached is found too, and the places stay within the bound.
        let fresh = rig.write(&app, 9, &lines_of(&app, 9, 10));
        Rig::touch(&fresh, 4_100_000_000);
        assert_eq!(rig.search(&roots, "kiwi9b9").hits.len(), 1, "a new session is found");
        assert!(rig.search(&roots, "kiwi5z139").hits.len() <= 1);
        let (held, cap) = rig.watcher.index().places();
        assert!(held <= cap + 8, "{held} places over {cap}");
        // What gave way is not read in again at every look.
        assert!(rig.search(&roots, "kiwi1a0").hits.is_empty());
    }

    #[test]
    fn a_session_asked_for_by_its_id_is_found_and_read_though_the_index_has_not_read_it() {
        let rig = Rig::capped(Some(60));
        let app = rig.folder("app");
        let roots = [app.clone()];
        for session in 1..=4_u64 {
            let path = rig.write(&app, session, &lines_of(&app, session, 6));
            Rig::touch(&path, 1_000 + session);
        }
        // The first look is the one a restarted app makes: newest first, to the bound.
        assert!(rig.search(&roots, "kiwi4a0").behind);
        assert!(rig.search(&roots, "kiwi1a0").hits.is_empty(), "the oldest is not in the index");
        let unread = |_: &str| false;
        let folder = rig.watcher.indexed_folder_of(&id(1), &unread, false, &Exclude::default());
        assert_eq!(folder.as_deref(), Some(app.as_str()), "its folder is found from its transcript");
        let page = Scope::of(&roots)
            .with(|scope| rig.watcher.read_around_in(&id(1), 3, &roots, scope, &Exclude::default(), RunState::Ended, 1))
            .expect("a page, not not_found");
        assert!(page.lines.iter().any(|(number, text)| *number == 3 && text.contains("says")), "{page:?}");
        // A session of no chosen folder is still not theirs.
        let other = rig.folder("other");
        rig.write(&other, 7, &lines_of(&other, 7, 3));
        assert_eq!(rig.watcher.indexed_folder_of(&id(7), &unread, false, &Exclude::default()), None);
        let none = Scope::of(&roots).with(|scope| rig.watcher.read_around_in(&id(7), 1, &roots, scope, &Exclude::default(), RunState::Ended, 1));
        assert_eq!(none, Err(SessionError::NotFound));
    }

    #[test]
    fn lines_added_later_are_found_and_a_truncated_transcript_is_read_again() {
        let rig = Rig::new();
        let app = rig.folder("app");
        let path = rig.write(&app, 1, &[user(&app, "2026-11-03T09:00:00.000Z", "start")]);
        assert!(rig.search(std::slice::from_ref(&app), "giraffe").hits.is_empty());
        rig.append(&path, &said(&app, "2026-11-03T10:00:00.000Z", "found the giraffe"));
        let found = rig.search(std::slice::from_ref(&app), "giraffe");
        assert_eq!((found.hits.len(), found.hits[0].line), (1, 2));
        rig.write(&app, 1, &[user(&app, "2026-11-04T09:00:00.000Z", "only an okapi now")]);
        assert!(rig.search(std::slice::from_ref(&app), "giraffe").hits.is_empty());
        assert_eq!(rig.search(&[app], "okapi").hits[0].line, 1);
    }

    #[test]
    fn a_range_and_a_folder_narrow_the_hits() {
        let rig = Rig::new();
        let app = rig.folder("app");
        let lib = rig.folder("lib");
        rig.write(&app, 1, &[user(&app, "2026-11-01T09:00:00.000Z", "yak one")]);
        rig.write(&lib, 2, &[user(&lib, "2026-11-03T09:00:00.000Z", "yak two")]);
        let roots = [app.clone(), lib.clone()];
        let both = rig.search(&roots, "yak");
        assert_eq!(both.hits.len(), 2);
        assert_eq!(both.hits[0].session, id(2), "lines that match alike come newest first");
        let day = |text: &str| day_ms(text);
        let late = rig.search_in(&roots, "yak", None, (day("2026-11-02"), day("2026-11-04")));
        assert_eq!(late.hits.iter().map(|hit| hit.session.clone()).collect::<Vec<_>>(), vec![id(2)]);
        let only = rig.search_in(&roots, "yak", Some(&app), (None, None));
        assert_eq!(only.hits.iter().map(|hit| hit.session.clone()).collect::<Vec<_>>(), vec![id(1)]);
    }

    #[test]
    fn the_best_match_comes_first_and_recency_only_breaks_a_tie() {
        let rig = Rig::new();
        let app = rig.folder("app");
        // `gnu` is rare and `yak` is not: with no line holding both, the line with the rarer word is the better match, newer or not.
        let oldest = rig.write(&app, 1, &[user(&app, "2026-11-01T09:00:00.000Z", "a gnu was here")]);
        let newer = rig.write(&app, 2, &[user(&app, "2026-11-02T09:00:00.000Z", "a yak was here")]);
        let newest = rig.write(&app, 3, &[user(&app, "2026-11-03T09:00:00.000Z", "another yak was here")]);
        for (path, seconds) in [(&oldest, 1_001), (&newer, 1_002), (&newest, 1_003)] {
            Rig::touch(path, seconds);
        }
        let found = rig.search(std::slice::from_ref(&app), "yak gnu");
        assert_eq!(found.hits.iter().map(|hit| hit.session.clone()).collect::<Vec<_>>(), vec![id(1), id(3), id(2)]);
    }

    #[test]
    fn a_read_around_a_hit_gives_the_lines_with_their_tool_calls_and_results() {
        let rig = Rig::new();
        let app = rig.folder("app");
        let mut lines = vec![user(&app, "2026-11-03T09:00:00.000Z", "run the tests")];
        lines.push(json!({"type": "assistant", "cwd": app, "timestamp": "2026-11-03T09:00:05.000Z",
            "message": {"role": "assistant", "content": [{"type": "tool_use", "name": "Bash", "input": {"command": "cargo test narwhal"}}]}}));
        lines.push(json!({"type": "user", "cwd": app, "timestamp": "2026-11-03T09:00:09.000Z",
            "message": {"role": "user", "content": [{"type": "tool_result", "content": "test narwhal ... ok"}]}}));
        lines.push(said(&app, "2026-11-03T09:00:12.000Z", "All green."));
        rig.write(&app, 1, &lines);
        let roots = [app.clone()];
        let found = rig.search(&roots, "narwhal");
        assert_eq!(found.hits.iter().map(|hit| (hit.line, hit.role)).collect::<Vec<_>>().len(), 2);
        let scope = Scope::of(&roots);
        let page = scope.with(|scope| rig.watcher.read_around_in(&id(1), 3, &roots, scope, &Exclude::default(), RunState::Ended, 1)).expect("a page");
        let words: Vec<String> = page.lines.iter().map(|(number, text)| format!("{number}:{text}")).collect();
        assert!(words.iter().any(|line| line.starts_with("1:you said")), "{words:?}");
        assert!(words.iter().any(|line| line.starts_with("2:uses Bash")), "{words:?}");
        assert!(words.iter().any(|line| line.starts_with("3:tool returned")), "{words:?}");
        assert_eq!((page.cursor, page.more), (4, false));
        let outside = [rig.folder("elsewhere")];
        let none = Scope::of(&outside).with(|scope| rig.watcher.read_around_in(&id(1), 3, &outside, scope, &Exclude::default(), RunState::Ended, 1));
        assert_eq!(none, Err(SessionError::NotFound));
    }

    #[test]
    fn words_are_matched_across_endings_and_a_query_of_small_words_is_refused() {
        let found: Vec<String> = tokens("Migrations were migrating; migrated the userProfile table 42").into_iter().map(|token| token.term).collect();
        assert_eq!(found[..3], ["migrat", "migrat", "migrat"]);
        assert!(found.contains(&String::from("user")) && found.contains(&String::from("profil")) && found.contains(&String::from("42")));
        let rig = Rig::new();
        let app = rig.folder("app");
        let scope = Scope::of(std::slice::from_ref(&app));
        let refused = scope.with(|scope| rig.watcher.search_in("the and of", std::slice::from_ref(&app), None, (None, None), 5, scope, &Exclude::default(), 1));
        assert_eq!(refused, Err(SearchError::NoWords));
    }

    // By hand, for the numbers in the notes: `cargo test -p sylo-host-core --release -- --ignored --nocapture a_large_history`.
    #[test]
    #[ignore = "a measurement, not a check"]
    fn a_large_history_is_read_in_steps_and_answers_in_time() {
        let rig = Rig::new();
        let app = rig.folder("app");
        let filler = "the quick brown fox jumps over the lazy dog while compiling modules and refactoring handlers ".repeat(6);
        for session in 1..=60_u64 {
            let lines: Vec<serde_json::Value> = (0..2_000_u64)
                .map(|n| {
                    let word = if session == 41 && n == 1_234 { " needle" } else { "" };
                    said(&app, "2026-11-03T09:00:00.000Z", &format!("{filler} step {n} of {session}{word}"))
                })
                .collect();
            rig.write(&app, session, &lines);
        }
        let started = std::time::Instant::now();
        let mut steps = 0;
        let roots = [app.clone()];
        loop {
            steps += 1;
            let scope = Scope::of(&roots);
            let found = scope.with(|scope| rig.watcher.search_in("needle", &roots, None, (None, None), 5, scope, &Exclude::default(), steps));
            let found = found.expect("a search");
            if !found.behind {
                println!("{} steps, {:?}, {} hit(s), {} sessions", steps, started.elapsed(), found.hits.len(), found.searched);
                assert_eq!(found.hits[0].line, 1_235);
                break;
            }
        }
        let again = std::time::Instant::now();
        let scope = Scope::of(&roots);
        scope.with(|scope| rig.watcher.search_in("needle", &roots, None, (None, None), 5, scope, &Exclude::default(), 99)).expect("a search");
        println!("a search once built: {:?}", again.elapsed());
    }

    #[test]
    fn dates_and_times_are_read_and_shown_as_the_program_writes_them() {
        assert_eq!(day_ms("1970-01-02"), Some(86_400_000));
        assert_eq!(timestamp_ms("2026-11-04T09:12:33.123Z").map(clock).as_deref(), Some("2026-11-04 09:12"));
        assert_eq!(timestamp_ms("2026-11-04T00:00:00.5Z"), day_ms("2026-11-04").map(|start| start + 500));
        assert_eq!(timestamp_ms("not a time"), None);
        assert_eq!(day_ms("2026-13-01"), None);
        assert_eq!(clock(day_ms("2024-02-29").expect("a day")), "2024-02-29 00:00");
    }
}
