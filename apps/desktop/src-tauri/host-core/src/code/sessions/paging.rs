//! Reading a transcript a page at a time without reading it from its first byte each time.
//!
//! A transcript of a long session is hundreds of megabytes, and the numbers a reader sees are line numbers, so the first read of one must count
//! its lines. It does that once. What it learns is kept per transcript (a [`Track`], keyed by the session and the file's identity: device and
//! inode):
//!
//! - **A sparse index.** A checkpoint (a line start and the number of lines before it) about every four megabytes, and the point up to which the
//!   file has been counted. A file that grew is counted from that point, not from the start; a read after a line, or before one the last page did
//!   not stop at, starts from the nearest checkpoint at or before the line it needs.
//! - **Where the last reads stopped.** The cursor of a read from the end or after a line, and where the page above the last page begins.
//!
//! A track is dropped when the file shrinks or is another file (a new inode). At most [`TRACKS`] are kept, the least recently used going first.
//!
//! A page from the end, or before a line, fills up to `MAX_LINES` described lines (and `MAX_CHARS` characters) by walking windows of
//! [`WINDOW`] bytes backwards from where it starts, inside one call, up to [`BUDGET`] bytes read.
//!
//! **Lean lines.** A line is parsed whole up to [`PARSE`] bytes *after* [`Lean`] has taken the long base64 runs (a picture's `data`) out of it, so a
//! turn of several megabytes of pictures is described by its words and its pictures, not skipped, and no describer ever holds a picture's bytes. A raw
//! line is streamed through [`Lean`] up to [`LONGEST`] bytes; a longer one, or one still over `PARSE` when lean, is counted and skipped as one. A line is
//! given whole from its start or not at all.

use std::collections::HashMap;
use std::io::{Cursor, Read, Seek, SeekFrom};

use super::{MAX_CHARS, MAX_LINES};
use crate::harness;

/// What puts a line in words: given the line's raw number and its lean text.
pub(super) type Describer = dyn Fn(u64, &str) -> Option<String>;

/// The bytes of one window of a walk backwards.
pub(super) const WINDOW: u64 = 256 * 1024;
/// The bytes one read of the cold count asks for (a call over the wire costs more than the bytes: a transcript of hundreds of megabytes is
/// counted in about as many reads as it has times this).
const CHUNK: usize = 2 * 1024 * 1024;
/// The bytes one read of a page after a line asks for: such a read stops at the lines it needs, so it asks for less than the count does.
const FORWARD: usize = 512 * 1024;
/// A transcript this size or smaller, not counted before, is read once, whole, and counted and paged from memory.
const WHOLE: u64 = CHUNK as u64;
/// About how far apart the checkpoints of the index are.
const STEP: u64 = 4 * 1024 * 1024;
/// The longest line that is read whole.
pub(super) const PARSE: u64 = 8 * 1024 * 1024;
/// The longest raw line that is streamed through [`Lean`]: a turn of a few pictures of the API's largest size, with room.
pub(super) const LONGEST: u64 = 64 * 1024 * 1024;
/// The most bytes one call reads walking backwards.
pub(super) const BUDGET: u64 = 32 * 1024 * 1024;
/// The most text a forward read holds at once.
const HELD: usize = 16 * 1024 * 1024;
/// The most transcripts whose index is kept.
pub(super) const TRACKS: usize = 64;

/// Everything kept about one transcript.
#[derive(Clone, Debug, Default)]
pub(super) struct Track {
    dev: u64,
    ino: u64,
    // Checkpoints: a line start, and the number of lines before it. Ascending in both.
    marks: Vec<(u64, u64)>,
    // The bytes before this offset have been counted, how many line breaks they hold, and where the last whole line ends.
    seen: u64,
    lines: u64,
    whole: u64,
    /// The number of the last line of the last read from the end or after a line, and the byte offset after it.
    pub(super) cursor: Option<(u64, u64)>,
    /// The first line of the last page from the end or before a line, and the byte offset it begins at.
    pub(super) page: Option<(u64, u64)>,
    used: u64,
}

impl Track {
    pub(super) fn new(dev: u64, ino: u64) -> Self {
        Self { dev, ino, ..Self::default() }
    }

    /// Whether this is the index of that file, which has not shrunk since.
    pub(super) const fn is_of(&self, dev: u64, ino: u64, length: u64) -> bool {
        self.dev == dev && self.ino == ino && self.seen <= length
    }

    /// The nearest line start at or before the start of line `lines + 1`, as (lines before it, its offset).
    pub(super) fn near(&self, lines: u64) -> (u64, u64) {
        let at = self.marks.partition_point(|(_, before)| *before <= lines);
        let mark = at.checked_sub(1).map_or((0, 0), |at| (self.marks[at].1, self.marks[at].0));
        // The end of the last whole line is a line start too.
        if self.lines <= lines && self.whole > mark.1 { (self.lines, self.whole) } else { mark }
    }

    // Counts what has been written since the last count.
    fn extend<R: Read + Seek>(&mut self, file: &mut R, length: u64) -> Option<()> {
        if self.seen >= length {
            return Some(());
        }
        let mut chunk = vec![0; usize::try_from((length - self.seen).min(CHUNK as u64)).ok()?];
        file.seek(SeekFrom::Start(self.seen)).ok()?;
        while self.seen < length {
            let want = usize::try_from((length - self.seen).min(CHUNK as u64)).ok()?;
            let read = fill(file, &mut chunk[..want])?;
            if read == 0 {
                break;
            }
            let slice = &chunk[..read];
            self.lines += count(slice);
            if let Some(at) = slice.iter().rposition(|byte| *byte == b'\n') {
                self.whole = self.seen + at as u64 + 1;
                if self.whole - self.marks.last().map_or(0, |(at, _)| *at) >= STEP - STEP / 16 {
                    self.marks.push((self.whole, self.lines));
                }
            }
            self.seen += read as u64;
            if read < want {
                break;
            }
        }
        Some(())
    }

    // The byte offset at which line `number` begins (counting from 1) and the number of the line before it; or the end of the last whole line
    // and its number when the file has fewer whole lines than that.
    fn locate<R: Read + Seek>(&mut self, file: &mut R, length: u64, number: u64) -> Option<(u64, u64)> {
        if number <= 1 {
            return Some((0, 0));
        }
        self.extend(file, length)?;
        let want = number - 1;
        if want >= self.lines {
            return Some((self.whole, self.lines));
        }
        let (mut seen, mut offset) = self.near(want);
        // A checkpoint that is the line itself is the answer.
        if seen == want {
            return Some((offset, want));
        }
        let mut chunk = vec![0; usize::try_from((self.whole - offset).min(CHUNK as u64)).ok()?];
        while offset < self.whole {
            let size = usize::try_from((self.whole - offset).min(CHUNK as u64)).ok()?;
            file.seek(SeekFrom::Start(offset)).ok()?;
            let read = fill(file, &mut chunk[..size])?;
            if read == 0 {
                break;
            }
            let here = count(&chunk[..read]);
            if seen + here >= want {
                for (at, byte) in chunk[..read].iter().enumerate() {
                    if *byte == b'\n' {
                        seen += 1;
                        if seen == want {
                            return Some((offset + at as u64 + 1, want));
                        }
                    }
                }
            }
            seen += here;
            offset += read as u64;
        }
        Some((self.whole, self.lines))
    }
}

/// The tracks kept, least recently used out first.
#[derive(Default)]
pub(super) struct Tracks {
    held: HashMap<String, Track>,
    tick: u64,
}

impl Tracks {
    /// The track of `key` when it is of that file, else a new one.
    pub(super) fn take(&mut self, key: &str, dev: u64, ino: u64, length: u64) -> Track {
        match self.held.remove(key) {
            Some(track) if track.is_of(dev, ino, length) => track,
            _ => Track::new(dev, ino),
        }
    }

    pub(super) fn keep(&mut self, key: &str, mut track: Track) {
        self.tick += 1;
        track.used = self.tick;
        self.held.insert(key.to_owned(), track);
        while self.held.len() > TRACKS {
            let Some(oldest) = self.held.iter().min_by_key(|(_, track)| track.used).map(|(key, _)| key.clone()) else { break };
            self.held.remove(&oldest);
        }
    }

    #[cfg(any(test, feature = "test-support"))]
    pub(super) fn len(&self) -> usize {
        self.held.len()
    }

    #[cfg(test)]
    pub(super) fn has(&self, key: &str) -> bool {
        self.held.contains_key(key)
    }
}

fn count(bytes: &[u8]) -> u64 {
    bytes.iter().filter(|byte| **byte == b'\n').count() as u64
}

// Fills `buffer` as far as the file goes.
fn fill<R: Read>(file: &mut R, buffer: &mut [u8]) -> Option<usize> {
    let mut filled = 0;
    while filled < buffer.len() {
        match file.read(&mut buffer[filled..]) {
            Ok(0) => break,
            Ok(read) => filled += read,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
    }
    Some(filled)
}

// The bytes from `start` to `stop`, in as many reads as the file takes to give them: one, for a file that gives what is asked.
fn range<R: Read + Seek>(file: &mut R, start: u64, stop: u64) -> Option<Vec<u8>> {
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = vec![0; usize::try_from(stop - start).ok()?];
    let filled = fill(file, &mut bytes)?;
    bytes.truncate(filled);
    Some(bytes)
}

/// A run of base64 text that [`Lean`] took out of a line: where it was (the byte offset in the raw line), how long, and whether a quote closed it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Run {
    pub(super) at: u64,
    pub(super) len: u64,
    pub(super) closed: bool,
}

/// A line with its long base64 runs taken out.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Leaned {
    pub(super) text: Vec<u8>,
    pub(super) runs: Vec<Run>,
}

const NEEDLE: &[u8; 8] = b"\"data\":\"";
/// A run this long or longer is taken out (the same number `pictures` reads data under).
const RUN: usize = super::pictures::RUN;

enum Mode {
    // How many bytes of `"data":"` the last bytes were.
    Seek(usize),
    // Inside the text after one: the start of it in the raw line, how long it is so far, and its first bytes while it is still short enough to keep.
    Inside { at: u64, len: u64, held: Vec<u8>, taken: bool },
}

/// The filter that takes a picture's bytes out of a line: after the exact bytes `"data":"`, a run of only `[A-Za-z0-9+/=]` closed by `"` and at least
/// [`RUN`] bytes long becomes `#<k>` (`k` counts such runs in the line from 0); a shorter run, or one with any other byte in it, is copied as it is.
/// Sound because those eight bytes cannot be inside a JSON string (every quote in one is escaped). It has state that survives the edge of a chunk,
/// and holds at most `RUN` bytes of a run.
pub(super) struct Lean {
    out: Leaned,
    mode: Mode,
    pos: u64,
}

impl Lean {
    pub(super) fn new() -> Self {
        Self { out: Leaned::default(), mode: Mode::Seek(0), pos: 0 }
    }

    /// The bytes of the lean line so far.
    pub(super) fn size(&self) -> usize {
        self.out.text.len()
    }

    pub(super) fn feed(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            match &mut self.mode {
                Mode::Seek(matched) => {
                    self.out.text.push(byte);
                    *matched = if byte == NEEDLE[*matched] { *matched + 1 } else { usize::from(byte == b'"') };
                    if *matched == NEEDLE.len() {
                        self.mode = Mode::Inside { at: self.pos + 1, len: 0, held: Vec::new(), taken: false };
                    }
                }
                Mode::Inside { at, len, held, taken } => {
                    if byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'=') {
                        *len += 1;
                        if *taken {
                            if let Some(run) = self.out.runs.last_mut() {
                                run.len = *len;
                            }
                        } else {
                            held.push(byte);
                            if held.len() >= RUN {
                                let k = self.out.runs.len();
                                self.out.runs.push(Run { at: *at, len: *len, closed: false });
                                self.out.text.extend_from_slice(format!("#{k}").as_bytes());
                                held.clear();
                                *taken = true;
                            }
                        }
                    } else {
                        if !*taken {
                            self.out.text.extend_from_slice(held);
                        }
                        self.out.text.push(byte);
                        let closed = byte == b'"';
                        if *taken
                            && closed
                            && let Some(run) = self.out.runs.last_mut()
                        {
                            run.closed = true;
                        }
                        // The quote that ends a run may begin the next `"data":"`.
                        self.mode = Mode::Seek(usize::from(closed));
                    }
                }
            }
            self.pos += 1;
        }
    }

    /// The line, after its last byte (a line that ends inside a run keeps the run's start as it was read).
    pub(super) fn finish(mut self) -> Leaned {
        if let Mode::Inside { held, taken: false, .. } = &self.mode {
            self.out.text.extend_from_slice(held);
        }
        self.out
    }
}

/// The lean form of a line held whole.
pub(super) fn lean_line(line: &[u8]) -> Leaned {
    let mut lean = Lean::new();
    lean.feed(line);
    lean.finish()
}

// The lean form of the bytes from `from` to `to` of the file, read a window at a time (the bytes read are spent from the call's share); `None` when
// the lean line is longer than `PARSE`.
fn leaned<R: Read + Seek>(file: &mut R, from: u64, to: u64, spent: &mut u64) -> Option<Option<Leaned>> {
    let mut lean = Lean::new();
    let mut at = from;
    file.seek(SeekFrom::Start(from)).ok()?;
    let mut chunk = vec![0; usize::try_from(WINDOW).ok()?];
    while at < to {
        let want = usize::try_from((to - at).min(WINDOW)).ok()?;
        let read = fill(file, &mut chunk[..want])?;
        if read == 0 {
            return None;
        }
        *spent += read as u64;
        lean.feed(&chunk[..read]);
        if lean.size() as u64 > PARSE {
            return Some(None);
        }
        at += read as u64;
    }
    Some(Some(lean.finish()))
}

/// What a page from the end, or before a line, found.
#[derive(Debug)]
pub(super) struct Found {
    /// The lines to show, oldest first, described and cut but not yet masked.
    pub(super) shown: Vec<(u64, String)>,
    /// When those of them whose record says so were said, by line number, oldest first (`sessions::line_time`).
    pub(super) times: Vec<(u64, u64)>,
    /// The number of the page's first line, and the byte offset it begins at when that is known.
    pub(super) first: u64,
    pub(super) at: Option<u64>,
    /// The number of the last line the page covers, and the byte offset after it.
    pub(super) end: u64,
    pub(super) next: u64,
}

// The lines a walk backwards has described so far, newest first.
struct Pick<'a> {
    describer: &'a Describer,
    shown: Vec<(u64, String)>,
    times: Vec<(u64, u64)>,
    chars: usize,
    full: bool,
    // The oldest line looked at that is above the page's last: its number and where it begins, when that is known.
    oldest: Option<(u64, Option<u64>)>,
}

impl Pick<'_> {
    // Looks at one line; false when the page is full and the line is not on it.
    fn push(&mut self, number: u64, at: u64, line: &[u8]) -> bool {
        if let Some(said) = (self.describer)(number, &String::from_utf8_lossy(line)) {
            let said = harness::cut(&said, MAX_CHARS);
            let size = said.chars().count();
            if self.shown.len() >= MAX_LINES || self.chars + size > MAX_CHARS {
                self.full = true;
                return false;
            }
            self.chars += size;
            self.shown.push((number, said));
            if let Some(when) = super::line_time(&String::from_utf8_lossy(line)) {
                self.times.push((number, when));
            }
        }
        self.oldest = Some((number, Some(at)));
        true
    }
}

/// A file that has not been counted and is at most [`WHOLE`] bytes, read once, whole: what a page from it is made of in memory, so a first look at a
/// small transcript is one read, not one for the count and more for each window of the walk.
fn whole<R: Read + Seek>(file: &mut R, length: u64, track: &Track) -> Option<Vec<u8>> {
    if track.seen > 0 || length == 0 || length > WHOLE {
        return None;
    }
    file.seek(SeekFrom::Start(0)).ok()?;
    let mut bytes = vec![0; usize::try_from(length).ok()?];
    // A file shorter than it was said to be gives what it has: the count and the walk see the length they were given, so the rest is not read.
    let filled = fill(file, &mut bytes)?;
    bytes.truncate(filled);
    Some(bytes)
}

/// The newest page of a file of `length` bytes.
pub(super) fn last<R: Read + Seek>(file: &mut R, length: u64, track: &mut Track, describer: &Describer) -> Option<Found> {
    match whole(file, length, track) {
        Some(bytes) => {
            let length = bytes.len() as u64;
            newest(&mut Cursor::new(bytes), length, track, describer)
        }
        None => newest(file, length, track, describer),
    }
}

fn newest<R: Read + Seek>(file: &mut R, length: u64, track: &mut Track, describer: &Describer) -> Option<Found> {
    track.extend(file, length)?;
    let (end, next) = (track.lines, track.whole);
    let mut pick = Pick { describer, shown: Vec::new(), times: Vec::new(), chars: 0, full: false, oldest: None };
    let top = walk(file, next, end, &mut pick)?;
    Some(found(pick, top, end, next, end + 1))
}

/// The page that ends just before line `before`.
pub(super) fn before<R: Read + Seek>(file: &mut R, length: u64, track: &mut Track, before: u64, describer: &Describer) -> Option<Found> {
    match whole(file, length, track) {
        Some(bytes) => {
            let length = bytes.len() as u64;
            above(&mut Cursor::new(bytes), length, track, before, describer)
        }
        None => above(file, length, track, before, describer),
    }
}

fn above<R: Read + Seek>(file: &mut R, length: u64, track: &mut Track, before: u64, describer: &Describer) -> Option<Found> {
    // Where line `before` begins: the page above the one just given began there, which was kept, or is found from the nearest checkpoint.
    let (stop, last) = match track.page.filter(|(number, offset)| *number == before && *offset <= length) {
        Some((number, offset)) => (offset, number - 1),
        None => track.locate(file, length, before)?,
    };
    let mut pick = Pick { describer, shown: Vec::new(), times: Vec::new(), chars: 0, full: false, oldest: None };
    let top = walk(file, stop, last, &mut pick)?;
    Some(found(pick, top, last, stop, last + 1))
}

fn found(pick: Pick<'_>, top: bool, end: u64, next: u64, above: u64) -> Found {
    let mut shown = pick.shown;
    shown.reverse();
    let mut times = pick.times;
    times.reverse();
    let (first, at) = if top {
        (1, Some(0))
    } else {
        match pick.oldest {
            Some((number, at)) => (number, at),
            None => (above, None),
        }
    };
    Found { shown, times, first, at, end, next }
}

// Walks windows backwards from byte `stop`, which is the start of a line, whose predecessor is line `last`, giving each line to `pick` newest first,
// until the page is full, the file's start is reached, or the call has read its share. Gives whether the start was reached.
fn walk<R: Read + Seek>(file: &mut R, mut stop: u64, mut last: u64, pick: &mut Pick<'_>) -> Option<bool> {
    let mut spent = 0_u64;
    'windows: while stop > 0 && last > 0 {
        if spent >= BUDGET {
            return Some(false);
        }
        let mut span = WINDOW;
        // What this window's search for a line start has read: not the call's share when the search ends in a line that has to be described whole.
        let mut searched = 0_u64;
        let (start, bytes, first) = loop {
            let start = stop.saturating_sub(span);
            let bytes = range(file, start, stop)?;
            spent += bytes.len() as u64;
            searched += bytes.len() as u64;
            // A line start in the window: after a line break that is not its last byte (the last byte is the break that ends the newest line).
            let body = &bytes[..bytes.len().saturating_sub(1)];
            let first = if start == 0 { Some(0) } else { body.iter().position(|byte| *byte == b'\n').map(|at| at + 1) };
            if let Some(first) = first {
                break (start, bytes, first);
            }
            // The newest line of the window begins above it. Read more of it, up to the longest line that is read whole; a longer one is counted
            // and passed over, which needs its start.
            if span < PARSE {
                span = (span * 2).min(PARSE);
                continue;
            }
            // A line that passes the share is still described whole (and then the page ends): the share is checked after it, at the top of the loop.
            spent -= searched;
            pick.oldest = Some((last, None));
            let Some(at) = begin_of(file, start, stop - 1, &mut spent)? else { return Some(false) };
            pick.oldest = Some((last, Some(at)));
            // The line is `at` to just before its break at `stop - 1`: streamed through `Lean` when it is not longer than the longest, and described
            // whole; a longer one, or one still too long when lean, is counted and passed over.
            if stop - 1 - at <= LONGEST
                && let Some(lean) = leaned(file, at, stop - 1, &mut spent)?
                && !pick.push(last, at, &lean.text)
            {
                return Some(false);
            }
            stop = at;
            last -= 1;
            continue 'windows;
        };
        let body = &bytes[first..];
        let mut lines: Vec<(usize, usize)> = Vec::new();
        let mut from = 0;
        for (at, byte) in body.iter().enumerate() {
            if *byte == b'\n' {
                lines.push((from, at));
                from = at + 1;
            }
        }
        let held = lines.len() as u64;
        if held > last {
            return None;
        }
        for (index, (from, to)) in lines.iter().enumerate().rev() {
            let number = last - (held - 1 - index as u64);
            let lean = lean_line(&body[*from..*to]);
            let at = start + (first + from) as u64;
            if lean.text.len() as u64 > PARSE {
                // Counted and passed over: the page goes on above it.
                pick.oldest = Some((number, Some(at)));
                continue;
            }
            if !pick.push(number, at, &lean.text) {
                return Some(false);
            }
        }
        stop = start + first as u64;
        last -= held;
    }
    Some(true)
}

// Where the line that has `start` inside it and ends at `end` begins: after the line break before it, looking back window by window, however much of the
// call's share that takes (a line that is read whole is read whole); `None` when it is longer than the longest raw line, which is counted and passed
// over by the walk only when its start is known, so the page ends there.
fn begin_of<R: Read + Seek>(file: &mut R, start: u64, end_of_line: u64, spent: &mut u64) -> Option<Option<u64>> {
    let mut end = start;
    loop {
        if end == 0 {
            return Some(Some(0));
        }
        if end_of_line.saturating_sub(end) > LONGEST + WINDOW {
            return Some(None);
        }
        let from = end.saturating_sub(WINDOW);
        let bytes = range(file, from, end)?;
        *spent += bytes.len() as u64;
        if let Some(at) = bytes.iter().rposition(|byte| *byte == b'\n') {
            return Some(Some(from + at as u64 + 1));
        }
        end = from;
    }
}

/// The lines after line `after`, from where `from` (a line count and the byte offset after that many lines) says to start: up to
/// `MAX_LINES * 4` whole lines, as text, with the number of the last and the byte offset after it.
pub(super) type Slice = (Vec<(u64, String)>, u64, u64);

/// Where a read of the lines after line `after` starts: where the last read stopped when it applies; else the nearest line start the index knows
/// at or before the line, the index having been counted first (once, and then only what has been written since), so a reader whose pages are cut
/// does not start again from the first byte on every read.
pub(super) fn start_after<R: Read + Seek>(file: &mut R, length: u64, track: &mut Track, after: u64) -> Option<(u64, u64)> {
    if let Some(from) = track.cursor.filter(|(number, offset)| *number <= after && *offset <= length) {
        return Some(from);
    }
    track.extend(file, length)?;
    Some(track.near(after))
}

/// One line the forward scan gave: its number, the byte offset it begins at, and its lean form.
struct Scanned {
    number: u64,
    at: u64,
    lean: Leaned,
}

/// The whole lines after line `after`, from `from` (the number of the lines before the byte offset, and the offset, which is a line start), at most
/// `most` lines and `HELD` bytes of text, each through [`Lean`]. A line is given whole from its start or not at all: one longer than [`LONGEST`], or
/// still over [`PARSE`] when lean, is counted and given to nobody, as is a last line that has no break yet. Gives the lines, the number of the last whole
/// line passed and the byte offset after it.
fn scan<R: Read + Seek>(file: &mut R, length: u64, from: (u64, u64), after: u64, most: usize) -> Option<(Vec<Scanned>, u64, u64)> {
    struct Current {
        // None when the line is not wanted (it is at or before `after`) or is to be passed over.
        lean: Option<Lean>,
        raw: u64,
        at: u64,
    }
    let (mut number, start) = from;
    let mut lines: Vec<Scanned> = Vec::new();
    let mut held = 0_usize;
    let mut next = start;
    let mut read_at = start;
    let mut cur = Current { lean: (number + 1 > after).then(Lean::new), raw: 0, at: start };
    let mut chunk = vec![0; FORWARD];
    while read_at < length {
        let want = usize::try_from((length - read_at).min(FORWARD as u64)).ok()?;
        file.seek(SeekFrom::Start(read_at)).ok()?;
        let filled = fill(file, &mut chunk[..want])?;
        if filled == 0 {
            break;
        }
        let mut begin = 0;
        for (at, _) in chunk[..filled].iter().enumerate().filter(|(_, byte)| **byte == b'\n') {
            number += 1;
            // The rest of the line is `chunk[begin..at]`.
            if let Some(lean) = cur.lean.as_mut() {
                lean.feed(&chunk[begin..at]);
            }
            cur.raw += (at - begin) as u64;
            let end = read_at + at as u64 + 1;
            if let Some(lean) = cur.lean.take()
                && cur.raw <= LONGEST
                && lean.size() as u64 <= PARSE
            {
                let lean = lean.finish();
                held += lean.text.len();
                lines.push(Scanned { number, at: cur.at, lean });
            }
            next = end;
            cur = Current { lean: (number + 1 > after).then(Lean::new), raw: 0, at: end };
            begin = at + 1;
            if lines.len() >= most || held >= HELD {
                return Some((lines, number, next));
            }
        }
        // What is left of the chunk is the start, or the middle, of a line: through the filter, unless the line is already too long to be given.
        cur.raw += (filled - begin) as u64;
        if let Some(lean) = cur.lean.as_mut() {
            if cur.raw > LONGEST || lean.size() as u64 > PARSE {
                cur.lean = None;
            } else {
                lean.feed(&chunk[begin..filled]);
            }
        }
        read_at += filled as u64;
        if filled < want {
            break;
        }
    }
    Some((lines, number, next))
}

pub(super) fn forward<R: Read + Seek>(file: &mut R, length: u64, from: (u64, u64), after: u64) -> Option<Slice> {
    let (scanned, number, offset) = scan(file, length, from, after, MAX_LINES * 4)?;
    let lines = scanned.into_iter().map(|line| (line.number, String::from_utf8_lossy(&line.lean.text).into_owned())).collect();
    Some((lines, number, offset))
}

/// One raw line, lean: where it begins in the file and the line without its long runs.
#[derive(Debug)]
pub(super) struct Line {
    pub(super) at: u64,
    pub(super) lean: Leaned,
}

/// Line number `line` (from 1) of the file, lean; `None` when the file has no whole line of that number or it is too long to be given. The index
/// is the track's, so a transcript already read is not counted again.
pub(super) fn one<R: Read + Seek>(file: &mut R, length: u64, track: &mut Track, line: u64) -> Option<Option<Line>> {
    let from = start_after(file, length, track, line - 1)?;
    let (mut scanned, _, _) = scan(file, length, from, line - 1, 1)?;
    Some(scanned.pop().filter(|found| found.number == line).map(|found| Line { at: found.at, lean: found.lean }))
}

#[cfg(test)]
mod tests {
    use std::io::{Cursor, Read, Seek, SeekFrom};

    use serde_json::json;

    use super::{BUDGET, LONGEST, Lean, Leaned, PARSE, TRACKS, Track, Tracks, WINDOW, before, forward, last, lean_line, one, start_after};
    use crate::code::sessions::{MAX_LINES, describe_at as describe};

    // A reader that counts the bytes asked of the file, as the system's `read` would.
    struct Counting {
        inner: Cursor<Vec<u8>>,
        bytes: u64,
        // How many times the file was asked for bytes, as the system's `read` is called.
        calls: u64,
    }

    impl Counting {
        fn new(bytes: Vec<u8>) -> Self {
            Self { inner: Cursor::new(bytes), bytes: 0, calls: 0 }
        }

        fn length(&self) -> u64 {
            self.inner.get_ref().len() as u64
        }

        // The bytes read since the last time it was asked.
        fn spent(&mut self) -> u64 {
            std::mem::take(&mut self.bytes)
        }

        // The calls of `read` since the last time it was asked.
        fn called(&mut self) -> u64 {
            std::mem::take(&mut self.calls)
        }
    }

    impl Read for Counting {
        fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
            let read = self.inner.read(buffer)?;
            self.bytes += read as u64;
            self.calls += 1;
            Ok(read)
        }
    }

    impl Seek for Counting {
        fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
            self.inner.seek(to)
        }
    }

    // A transcript of about `size` bytes: every `every`th line is something the program said, a short line, the rest are lines that say nothing
    // (a snapshot) of about `width` bytes. The number of its last line.
    fn transcript(size: usize, every: usize, width: usize, from: u64) -> (Vec<u8>, u64) {
        let mut bytes = Vec::with_capacity(size + width * 2);
        let mut number = from;
        while bytes.len() < size {
            number += 1;
            let line = if (number as usize).is_multiple_of(every) {
                json!({"type": "assistant", "message": {"content": [{"type": "text", "text": format!("line {number} {}", "w".repeat(40))}]}})
            } else {
                json!({"type": "file-history-snapshot", "pad": "s".repeat(width)})
            };
            bytes.extend_from_slice(line.to_string().as_bytes());
            bytes.push(b'\n');
        }
        (bytes, number)
    }

    fn numbers(found: &super::Found) -> Vec<u64> {
        found.shown.iter().map(|(number, _)| *number).collect()
    }

    #[test]
    fn a_second_read_of_the_end_and_every_page_above_read_a_little_of_a_50_mb_transcript() {
        let (bytes, total) = transcript(50 * 1024 * 1024, 4, 700, 0);
        let mut file = Counting::new(bytes);
        let length = file.length();
        let mut track = Track::new(1, 1);
        // The first read counts the lines of the file, once: that is the whole file, and the index it leaves is one checkpoint in about four megabytes.
        let first = last(&mut file, length, &mut track, &describe).expect("the newest page");
        assert!(file.spent() >= length, "the first count reads the file");
        assert!(track.marks.len() >= 10, "{} checkpoints", track.marks.len());
        assert_eq!((first.end, numbers(&first).len()), (total, MAX_LINES));
        // The second read, with nothing new, and one after the file grew, read what their windows hold.
        let again = last(&mut file, length, &mut track, &describe).expect("the newest page again");
        let spent = file.spent();
        assert!(spent < 2 * 1024 * 1024, "a second read of the end read {spent} bytes");
        assert_eq!(numbers(&again), numbers(&first));
        let mut grown = file.inner.get_ref().clone();
        let (more, now) = transcript(100 * 1024, 4, 700, total);
        grown.extend_from_slice(&more);
        let mut file = Counting::new(grown);
        let length = file.length();
        let newer = last(&mut file, length, &mut track, &describe).expect("the newest page after growth");
        let spent = file.spent();
        assert!(spent < 2 * 1024 * 1024, "a read after growth read {spent} bytes");
        assert_eq!(newer.end, now);
        // Each page above, from the line the last began at, reads a window or two, and the pages together are every line once.
        let mut seen = numbers(&newer);
        let mut page = newer;
        for _ in 0..30 {
            track.page = page.at.map(|at| (page.first, at));
            let above = before(&mut file, length, &mut track, page.first, &describe).expect("a page above");
            let spent = file.spent();
            assert!(spent < 2 * 1024 * 1024, "a page above read {spent} bytes");
            assert_eq!(numbers(&above).len(), MAX_LINES);
            assert_eq!(
                above.shown.last().map(|(number, _)| *number).zip(seen.first().copied()).map(|(top, bottom)| bottom - top),
                Some(4),
                "no line is skipped"
            );
            seen.splice(0..0, numbers(&above));
            page = above;
        }
        assert!(seen.windows(2).all(|pair| pair[1] == pair[0] + 4));
        // A page above a line the walk did not stop at is found from the nearest checkpoint, not from the start of the file.
        let mut cold = Track::new(1, 1);
        let _ = last(&mut file, length, &mut cold, &describe).expect("counted");
        file.spent();
        cold.page = None;
        let far = before(&mut file, length, &mut cold, total / 2, &describe).expect("a page above the middle");
        let spent = file.spent();
        assert!(spent < 6 * 1024 * 1024, "a page above a line not stopped at read {spent} bytes");
        assert_eq!(far.shown.last().map(|(number, _)| *number), Some((total / 2 - 1) / 4 * 4));
    }

    // Every call of `read` costs a trip to the system, and over a network drive or a busy disk a good deal more: the cold count asks for 2 MiB at a time.
    #[test]
    fn a_cold_last_read_of_a_50_mb_transcript_makes_at_most_25_reads_and_those_of_its_windows() {
        let (bytes, total) = transcript(50 * 1000 * 1000, 4, 700, 0);
        let mut file = Counting::new(bytes);
        let length = file.length();
        let mut track = Track::new(1, 1);
        let found = last(&mut file, length, &mut track, &describe).expect("the newest page");
        let calls = file.called();
        assert_eq!((found.end, numbers(&found).len()), (total, MAX_LINES));
        // The count is 24 reads of 2 MiB; the page walks a window or two, each one read.
        assert!(calls <= 25 + 2, "{calls} reads for a cold last read of {length} bytes");
    }

    // A transcript the size of the small ones in the bench is one read, whole, whatever the walk needs: the count and every window are of memory.
    #[test]
    fn a_transcript_of_at_most_2_mib_is_read_once_whole_and_counted_and_paged_from_memory() {
        // One line in thirty says anything, so the page takes several windows of memory.
        let (bytes, total) = transcript(1_200_000, 30, 600, 0);
        let mut file = Counting::new(bytes.clone());
        let length = file.length();
        let mut track = Track::new(1, 1);
        let found = last(&mut file, length, &mut track, &describe).expect("the newest page");
        let calls = file.called();
        assert!(calls <= 2, "{calls} reads for a 1.2 MB transcript");
        assert_eq!((found.end, found.next, numbers(&found).len()), (total, length, MAX_LINES));
        assert_eq!(file.spent(), length, "the file is read once");
        // The count is kept, and the page is the same.
        let again = last(&mut file, length, &mut track, &describe).expect("again");
        assert_eq!(numbers(&again), numbers(&found));
    }

    #[test]
    fn a_page_above_in_a_small_transcript_is_one_read_and_the_same_lines_as_by_windows() {
        let (bytes, _) = transcript(1_500_000, 4, 300, 0);
        let mut small = Counting::new(bytes.clone());
        let length = small.length();
        let mut cold = Track::new(1, 1);
        let above = before(&mut small, length, &mut cold, 2_000, &describe).expect("a page above");
        assert!(small.called() <= 2);
        // The same file counted first, then asked: the same page.
        let mut warm = Counting::new(bytes);
        let mut track = Track::new(1, 1);
        track.extend(&mut warm, length).expect("counted");
        let by_windows = before(&mut warm, length, &mut track, 2_000, &describe).expect("a page above");
        assert_eq!((numbers(&above), above.first, above.end, above.at), (numbers(&by_windows), by_windows.first, by_windows.end, by_windows.at));
    }

    #[test]
    fn a_line_that_begins_at_a_checkpoint_is_found_there_and_a_page_above_it_is_the_right_one() {
        let (bytes, total) = transcript(20 * 1024 * 1024, 4, 700, 0);
        let mut file = Counting::new(bytes);
        let length = file.length();
        let mut track = Track::new(1, 1);
        track.extend(&mut file, length).expect("counted");
        assert!(track.marks.len() >= 3);
        for mark in [track.marks[1], track.marks[track.marks.len() - 1]] {
            file.spent();
            // The line after the checkpoint's lines begins at the checkpoint: no more of the file is read to find it.
            assert_eq!(track.locate(&mut file, length, mark.1 + 1), Some((mark.0, mark.1)));
            assert_eq!(file.spent(), 0, "the checkpoint is the answer, nothing was read");
            // A page above that line, with nothing remembered of where pages began, is the lines just before it, numbered as they are.
            track.page = None;
            let above = before(&mut file, length, &mut track, mark.1 + 1, &describe).expect("a page above");
            let shown = numbers(&above);
            assert_eq!(shown.len(), MAX_LINES);
            assert_eq!(shown.last().copied(), Some(mark.1 / 4 * 4), "the page ends at the line before the one asked for");
            assert!(above.end <= total && above.first <= mark.1, "not the newest page: {} {}", above.first, above.end);
        }
    }

    #[test]
    fn a_read_after_a_line_on_a_cold_index_counts_the_file_once_and_its_next_read_reads_a_little() {
        let (bytes, total) = transcript(50 * 1024 * 1024, 4, 700, 0);
        let mut file = Counting::new(bytes);
        let length = file.length();
        // A cold index, as after the host started, and the reader is asking after a line far in: its page is cut, so it is asked for again from the
        // line the page ended at, and no cursor is kept.
        let mut track = Track::new(1, 1);
        let after = total / 2;
        let from = start_after(&mut file, length, &mut track, after).expect("a place");
        assert!(file.spent() >= length, "the first read counts the file once");
        let (lines, end, _) = forward(&mut file, length, from, after).expect("a page");
        assert!(file.spent() < 6 * 1024 * 1024);
        assert!(!lines.is_empty() && end > after);
        let from = start_after(&mut file, length, &mut track, end).expect("a place");
        let (more, _, _) = forward(&mut file, length, from, end).expect("the next page");
        let spent = file.spent();
        assert!(spent < 6 * 1024 * 1024, "the second read after a line read {spent} bytes");
        assert_eq!(more.first().map(|(number, _)| *number), Some(end + 1));
    }

    #[test]
    fn a_page_above_fills_its_lines_across_windows_when_each_holds_few() {
        // One line in thirty says anything, and about 380 lines fit a window, so a page of sixty lines is five windows or so.
        let (bytes, total) = transcript(40 * 1024 * 1024, 30, 600, 0);
        let mut file = Counting::new(bytes);
        let length = file.length();
        let mut track = Track::new(1, 1);
        let newest = last(&mut file, length, &mut track, &describe).expect("the newest page");
        file.spent();
        assert_eq!(numbers(&newest).len(), MAX_LINES, "a page that fills");
        assert_eq!(newest.shown.last().map(|(number, _)| *number), Some(total / 30 * 30));
        track.page = newest.at.map(|at| (newest.first, at));
        let above = before(&mut file, length, &mut track, newest.first, &describe).expect("the page above");
        let spent = file.spent();
        assert_eq!(numbers(&above).len(), MAX_LINES);
        assert!(spent > WINDOW * 3 && spent < BUDGET, "{spent} bytes: several windows, within the share of one call");
        assert!(above.shown.iter().zip(above.shown.iter().skip(1)).all(|(a, b)| b.0 == a.0 + 30), "every line that says anything, in order");
        assert_eq!(above.shown.last().map(|(number, _)| *number), Some(newest.shown[0].0 - 30));
    }

    #[test]
    fn a_page_of_a_sparse_transcript_ends_at_the_start_when_the_share_of_a_call_is_spent_or_the_file_is() {
        // A page is not full when nothing more says anything: it reaches the file's start, where nothing is above it.
        let (bytes, _) = transcript(300 * 1024, 1_000_000, 200, 0);
        let mut file = Counting::new(bytes);
        let length = file.length();
        let mut track = Track::new(1, 1);
        let page = last(&mut file, length, &mut track, &describe).expect("a page");
        assert!(page.shown.is_empty() && page.first == 1, "{} {}", page.shown.len(), page.first);
        // The share of one call is the most that is read: the page says where the next begins, and nothing is skipped.
        let (bytes, total) = transcript(80 * 1024 * 1024, 1_000_000_000, 900, 0);
        let mut file = Counting::new(bytes);
        let length = file.length();
        let mut track = Track::new(1, 1);
        let page = last(&mut file, length, &mut track, &describe).expect("a page");
        let spent = file.spent();
        assert!(page.shown.is_empty() && page.first > 1 && page.first < total, "{} {}", page.shown.len(), page.first);
        assert!(spent <= length + BUDGET + 8 * 1024 * 1024 && spent >= BUDGET, "{spent}");
    }

    #[test]
    fn a_line_is_read_whole_up_to_eight_megabytes_and_a_longer_one_is_counted_and_passed_over() {
        let line = |text: &str| json!({"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}}).to_string();
        let mut bytes = Vec::new();
        for text in [
            String::from("one"),
            "x".repeat(200 * 1024),
            String::from("three"),
            "y".repeat(PARSE as usize / 2),
            String::from("five"),
            "z".repeat(PARSE as usize + 100),
            String::from("seven"),
        ] {
            bytes.extend_from_slice(line(&text).as_bytes());
            bytes.push(b'\n');
        }
        let mut file = Counting::new(bytes);
        let length = file.length();
        let mut track = Track::new(1, 1);
        let found = last(&mut file, length, &mut track, &describe).expect("a page");
        // Line 6 is longer than any that is read whole; 2 (200 KiB) and 4 (4 MiB) are described, cut for the page.
        assert_eq!(numbers(&found), [1, 2, 3, 4, 5, 7]);
        assert_eq!((found.first, found.end), (1, 7));
        // Forward, the same lines are the same words.
        let (lines, end, _) = forward(&mut file, length, (0, 0), 0).expect("forward");
        assert_eq!(end, 7);
        let said: Vec<u64> = lines.iter().filter(|(number, text)| describe(*number, text).is_some()).map(|(number, _)| *number).collect();
        assert_eq!(said, [1, 2, 3, 4, 5, 7]);
    }

    #[test]
    fn an_index_is_dropped_when_the_file_shrinks_or_is_another_and_no_more_than_64_are_kept() {
        let (bytes, _) = transcript(6 * 1024 * 1024, 4, 300, 0);
        let mut file = Counting::new(bytes);
        let length = file.length();
        let mut track = Track::new(7, 9);
        last(&mut file, length, &mut track, &describe).expect("a page");
        assert!(!track.marks.is_empty());
        let mut tracks = Tracks::default();
        tracks.keep("a", track);
        // The same file, grown: kept. A shorter file, or another inode on the same name: a new index.
        assert!(!tracks.take("a", 7, 9, length + 10).marks.is_empty());
        let track = {
            let mut again = Track::new(7, 9);
            file.seek(SeekFrom::Start(0)).expect("seek");
            last(&mut file, length, &mut again, &describe).expect("a page");
            again
        };
        tracks.keep("a", track.clone());
        assert!(tracks.take("a", 7, 9, length - 1).marks.is_empty(), "shrunk");
        tracks.keep("a", track.clone());
        assert!(tracks.take("a", 7, 10, length).marks.is_empty(), "another inode");
        tracks.keep("a", track);
        assert!(tracks.take("a", 8, 9, length).marks.is_empty(), "another device");
        // The least recently used goes first.
        let mut tracks = Tracks::default();
        for index in 0..TRACKS + 6 {
            tracks.keep(&format!("s{index}"), Track::new(1, index as u64));
            if index == 10 {
                // Used again, so it is not the oldest.
                let again = tracks.take("s0", 1, 0, 0);
                tracks.keep("s0", again);
            }
        }
        assert_eq!(tracks.len(), TRACKS);
        assert!(tracks.has("s0") && !tracks.has("s1") && !tracks.has("s6") && tracks.has("s7") && tracks.has(&format!("s{}", TRACKS + 5)));
    }

    // A person's turn: some words and pictures whose base64 is `len` bytes each.
    fn turn(words: &str, pictures: &[(&str, usize)]) -> String {
        let mut content: Vec<serde_json::Value> =
            pictures.iter().map(|(mime, len)| json!({"type": "image", "source": {"type": "base64", "media_type": mime, "data": "A".repeat(*len)}})).collect();
        content.push(json!({"type": "text", "text": words}));
        json!({"type": "user", "message": {"role": "user", "content": content}}).to_string()
    }

    fn lines_of(lines: &[String]) -> Vec<u8> {
        let mut bytes = Vec::new();
        for line in lines {
            bytes.extend_from_slice(line.as_bytes());
            bytes.push(b'\n');
        }
        bytes
    }

    fn said(text: &str) -> String {
        json!({"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}}).to_string()
    }

    #[test]
    fn lean_takes_a_long_base64_run_out_of_a_line_whatever_the_chunks_and_keeps_every_other() {
        let run = |n: usize| "Ab+/".repeat(n / 4 + 1)[..n].to_owned();
        let line = format!(
            r#"{{"a":{{"data":"{}"}},"b":{{"data":"{}"}},"c":{{"data":"{} x"}},"d":"data\":\"{}","e":{{"data":"{}"}}}}"#,
            run(1024),
            run(1023),
            run(40),
            run(2000),
            run(1500)
        );
        let whole = lean_line(line.as_bytes());
        let text = String::from_utf8(whole.text.clone()).expect("text");
        let value: serde_json::Value = serde_json::from_str(&text).expect("a lean line is still JSON");
        // 1024 is taken out, 1023 is kept, a short run with a bad byte is kept, a quote that is escaped begins nothing, 1500 is taken out.
        assert_eq!(value["a"]["data"], "#0");
        assert_eq!(value["b"]["data"], run(1023));
        assert_eq!(value["c"]["data"], format!("{} x", run(40)));
        assert_eq!(value["e"]["data"], "#1");
        assert_eq!(whole.runs.len(), 2);
        let raw = line.as_bytes();
        for (found, want) in whole.runs.iter().zip([1024, 1500]) {
            assert!(found.closed && found.len == want as u64);
            assert_eq!(&raw[found.at as usize..(found.at + found.len) as usize], run(want).as_bytes());
        }
        // Every split into two chunks gives the same line and the same runs.
        for cut in 0..=raw.len() {
            let mut lean = Lean::new();
            lean.feed(&raw[..cut]);
            lean.feed(&raw[cut..]);
            assert_eq!(lean.finish(), whole, "cut at {cut}");
        }
        // A byte at a time too.
        let mut lean = Lean::new();
        raw.iter().for_each(|byte| lean.feed(std::slice::from_ref(byte)));
        assert_eq!(lean.finish(), whole);
    }

    #[test]
    fn lean_marks_a_long_run_that_is_not_base64_to_its_end_and_a_line_that_ends_inside_a_run() {
        let long = "A".repeat(1500);
        let odd = lean_line(format!(r#"{{"data":"{long} not base64"}}"#).as_bytes());
        let value: serde_json::Value = serde_json::from_slice(&odd.text).expect("still JSON");
        assert_eq!(value["data"], "#0 not base64");
        assert_eq!(odd.runs.len(), 1);
        assert!(!odd.runs[0].closed);
        let open = lean_line(format!(r#"{{"data":"{long}"#).as_bytes());
        assert_eq!((open.runs.len(), open.runs[0].closed), (1, false));
        let short = lean_line(br#"{"data":"AAAA"#);
        assert_eq!((short.text, short.runs), (br#"{"data":"AAAA"#.to_vec(), Vec::new()));
    }

    const WORDS: &str = "what is this?";

    #[test]
    fn a_person_turn_of_two_5_mb_pictures_is_described_by_its_words_and_pictures_backward_and_forward() {
        let big = turn(WORDS, &[("image/png", 5_000_000), ("image/jpeg", 5_000_000)]);
        assert!(big.len() as u64 > PARSE);
        let lines = [said("before"), big, said("after")];
        let bytes = lines_of(&lines);
        let expected = format!("you said: [picture] [picture] {WORDS}\npicture: 2 1 image/png picture.png\npicture: 2 2 image/jpeg picture.jpg");
        let mut file = Counting::new(bytes);
        let length = file.length();
        let mut track = Track::new(1, 1);
        let found = last(&mut file, length, &mut track, &describe).expect("a page");
        assert_eq!(numbers(&found), [1, 2, 3]);
        assert_eq!(found.shown[1].1, expected);
        assert!(!found.shown.iter().any(|(_, text)| text.contains("AAAA")));
        // Above the newest line.
        let above = before(&mut file, length, &mut track, 3, &describe).expect("a page above");
        assert_eq!(numbers(&above), [1, 2]);
        assert_eq!(above.shown[1].1, expected);
        // Forward.
        let (lines, end, _) = forward(&mut file, length, (0, 0), 0).expect("forward");
        assert_eq!(end, 3);
        assert_eq!(lines.iter().map(|(number, _)| *number).collect::<Vec<_>>(), [1, 2, 3]);
        assert!(lines.iter().all(|(_, text)| text.len() < 4096), "no line holds a picture's bytes");
        assert_eq!(describe(2, &lines[1].1).as_deref(), Some(expected.as_str()));
    }

    // Spec section 2: a line that passes the share of a call is still described whole, then the page ends with more above it. A turn of three 10 MB
    // pictures is 30 MB, more than the walk's search for its start used to be given.
    #[test]
    fn a_turn_of_three_10_mb_pictures_is_described_whole_as_the_newest_line_and_as_a_line_between_two_others() {
        let three = || turn(WORDS, &[("image/png", 10_000_000), ("image/jpeg", 10_000_000), ("image/gif", 10_000_000)]);
        let shown = "you said: [picture] [picture] [picture] what is this?\npicture: 2 1 image/png picture.png\npicture: 2 2 image/jpeg picture.jpg\npicture: 2 3 image/gif picture.gif";
        // Newest.
        let mut file = Counting::new(lines_of(&[said("one"), said("two"), three()]));
        let length = file.length();
        let mut track = Track::new(1, 1);
        let found = last(&mut file, length, &mut track, &describe).expect("a page");
        assert_eq!(numbers(&found).last(), Some(&3), "the newest line is on the page: {:?}", numbers(&found));
        assert!(found.shown.last().is_some_and(|(_, text)| text.starts_with("you said: [picture] [picture] [picture]")), "{:?}", found.shown.last());
        // Between two others, backward from the end and above the newest.
        let mut file = Counting::new(lines_of(&[said("one"), three(), said("three")]));
        let length = file.length();
        let mut track = Track::new(1, 1);
        let found = last(&mut file, length, &mut track, &describe).expect("a page");
        assert_eq!(numbers(&found), [2, 3], "line 2 is described, and nothing is skipped below it");
        assert_eq!(found.shown[0].1, shown);
        assert_eq!(found.first, 2);
        let mut track = Track::new(1, 1);
        let above = before(&mut file, length, &mut track, 3, &describe).expect("a page above");
        assert_eq!(numbers(&above), [2], "the page ends after the line that passed the share: {:?}", numbers(&above));
        assert_eq!((above.first, above.at.is_some()), (2, true));
        // The next page up goes on from it.
        let mut track = Track::new(1, 1);
        track.page = above.at.map(|at| (above.first, at));
        let top = before(&mut file, length, &mut track, 2, &describe).expect("the page above that");
        assert_eq!(numbers(&top), [1]);
        // Forward gives it whole too.
        let (lines, end, _) = forward(&mut file, length, (0, 0), 0).expect("forward");
        assert_eq!((lines.iter().map(|(number, _)| *number).collect::<Vec<_>>(), end), (vec![1, 2, 3], 3));
        // A turn of three 19 MB pictures (about 57 MB, under the longest) is the same.
        let big = turn(WORDS, &[("image/png", 19_000_000), ("image/jpeg", 19_000_000), ("image/gif", 19_000_000)]);
        let mut file = Counting::new(lines_of(&[said("one"), big, said("three")]));
        let length = file.length();
        let mut track = Track::new(1, 1);
        let found = last(&mut file, length, &mut track, &describe).expect("a page");
        assert_eq!(numbers(&found), [2, 3]);
    }

    #[test]
    fn a_line_over_the_longest_is_counted_and_passed_over_and_forward_never_gives_a_piece_of_it() {
        let mut bytes = lines_of(&[said("one")]);
        bytes.extend_from_slice(turn("huge", &[("image/png", LONGEST as usize + 1024)]).as_bytes());
        bytes.push(b'\n');
        bytes.extend_from_slice(lines_of(&[said("three"), said("four")]).as_slice());
        let mut file = Counting::new(bytes);
        let length = file.length();
        let (lines, end, next) = forward(&mut file, length, (0, 0), 0).expect("forward");
        assert_eq!(lines.iter().map(|(number, _)| *number).collect::<Vec<_>>(), [1, 3, 4]);
        assert_eq!((end, next), (4, length));
        // A read after line 1 never starts in the middle of it either.
        let (rest, _, _) = forward(&mut file, length, (0, 0), 1).expect("forward");
        assert_eq!(rest.iter().map(|(number, _)| *number).collect::<Vec<_>>(), [3, 4]);
    }

    #[test]
    fn a_page_from_the_end_reads_the_lean_form_of_a_line_longer_than_the_window_and_the_share_counts_what_was_streamed() {
        let lines = [said("one"), turn(WORDS, &[("image/gif", 3_000_000)]), said("three")];
        let mut file = Counting::new(lines_of(&lines));
        let length = file.length();
        let mut track = Track::new(1, 1);
        let found = last(&mut file, length, &mut track, &describe).expect("a page");
        assert_eq!(numbers(&found), [1, 2, 3]);
        assert!(file.spent() >= 3_000_000 && file.spent() <= BUDGET);
    }

    #[test]
    fn one_gives_the_lean_line_and_where_its_runs_are_in_the_file() {
        let lines = [said("one"), turn(WORDS, &[("image/png", 2000), ("image/png", 3000)]), said("three")];
        let bytes = lines_of(&lines);
        let mut file = Counting::new(bytes.clone());
        let length = file.length();
        let mut track = Track::new(1, 1);
        let line = one(&mut file, length, &mut track, 2).expect("read").expect("line 2");
        assert_eq!(line.at as usize, lines[0].len() + 1);
        let Leaned { text, runs } = line.lean;
        assert_eq!(runs.len(), 2);
        assert!(String::from_utf8(text).expect("text").contains(r##""data":"#0""##));
        for (run, len) in runs.iter().zip([2000, 3000]) {
            let at = (line.at + run.at) as usize;
            assert!(bytes[at..at + len].iter().all(|byte| *byte == b'A') && bytes[at + len] == b'"' && run.closed);
        }
        assert!(one(&mut file, length, &mut track, 4).expect("read").is_none(), "no line 4");
        assert!(one(&mut file, length, &mut track, 1).expect("read").is_some());
    }
}
