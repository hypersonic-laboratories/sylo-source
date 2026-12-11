//! What a listing keeps of each transcript it has read, so that a host with nothing happening reads none (`Watcher::written_name`,
//! `Watcher::head_of`). A listing is asked for every fifteen seconds by the app, and each time it needs the name a transcript gives itself and the
//! first words in it; reading the first and the last 256 KiB of every transcript for that was the whole of an idle host's disk work.
//!
//! - **Only what was already listed.** An entry is a title of at most 80 characters, or the folders a transcript's head names, its first
//!   words and when it was written: what a listing gives the person, and nothing else of the file.
//! - **No new way to open.** Every read is still `Files::open`. This module only looks at a file's name in its folder (a `lstat`, never an
//!   open) to learn whether the file is the one that was read, and opens nothing.
//! - **The same file, unchanged.** An entry stands for one file by device and inode and holds while its length and modified time are what they
//!   were when it was read. A new inode, a shrink or a touch reads again. The head of a file that was already `TAIL` bytes long is the one
//!   exception, since a transcript only grows: its head stands while the file does not shrink.
//! - **Bounded.** At most [`CAP`] entries of each kind; the oldest kept goes first.
//! - **Mode and added folders.** What `Watcher::written_mode` and `Watcher::snapshot_dirs` found, under the same rule of the same file unchanged.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::SystemTime;

use super::{Files, Head, TAIL, identity};

/// The most transcripts kept of each kind.
const CAP: usize = 256;

/// Who a file was when it was read: which file, how long, and last written when.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Stamp {
    who: (u64, u64),
    length: u64,
    modified: SystemTime,
}

impl Stamp {
    /// The stamp of an open file (as `fstat` tells it) or of a name looked at; `None` for what is not a regular file or has no modified time.
    pub(super) fn of(metadata: &fs::Metadata) -> Option<Self> {
        (metadata.file_type().is_file()).then_some(())?;
        Some(Self { who: identity(metadata), length: metadata.len(), modified: metadata.modified().ok()? })
    }

    fn at(path: &Path) -> Option<Self> {
        Self::of(&fs::symlink_metadata(path).ok()?)
    }

    pub(super) fn modified_ms(&self) -> u64 {
        self.modified.duration_since(SystemTime::UNIX_EPOCH).ok().map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(0))
    }
}

struct Bounded<V> {
    entries: HashMap<PathBuf, (Stamp, V)>,
    order: VecDeque<PathBuf>,
}

impl<V> Default for Bounded<V> {
    fn default() -> Self {
        Self { entries: HashMap::new(), order: VecDeque::new() }
    }
}

impl<V> Bounded<V> {
    fn put(&mut self, path: &Path, stamp: Stamp, value: V) {
        if self.entries.insert(path.to_owned(), (stamp, value)).is_none() {
            self.order.push_back(path.to_owned());
            while self.order.len() > CAP {
                if let Some(oldest) = self.order.pop_front() {
                    self.entries.remove(&oldest);
                }
            }
        }
    }
}

/// What a scan of a transcript before its window found: the offset it went to and the newest `custom-title` in it.
#[derive(Clone)]
pub(super) struct Early {
    pub(super) upto: u64,
    pub(super) custom: Option<String>,
}

#[derive(Default)]
pub(super) struct Kept {
    titles: Mutex<Bounded<Option<(String, bool)>>>,
    heads: Mutex<Bounded<Head>>,
    // The newest `custom-title` found before the last 256 KiB of a transcript, and how far in the file that was looked: a transcript only grows,
    // so what a later listing has to look at is what lies between there and its window.
    earlier: Mutex<Bounded<Early>>,
    // What a transcript's last 256 KiB say of its permission mode, and what its newest snapshot of the environment says of the folders added to
    // its session: the two things a listing that marks the sessions that take only typed words reads of each live session.
    modes: Mutex<Bounded<Option<Option<String>>>>,
    snapshots: Mutex<Bounded<Option<Vec<String>>>>,
}

impl Kept {
    /// What `written_name` found (the name, and whether it is the transcript's `custom-title`) when the file was last as it is now, if it has been read so.
    pub(super) fn title(&self, files: &Files, path: &Path) -> Option<Option<(String, bool)>> {
        files.allowed(path)?;
        let now = Stamp::at(path)?;
        let titles = self.titles.lock().unwrap_or_else(PoisonError::into_inner);
        titles.entries.get(path).filter(|(was, _)| *was == now).map(|(_, title)| title.clone())
    }

    pub(super) fn keep_title(&self, path: &Path, stamp: Stamp, title: &Option<(String, bool)>) {
        self.titles.lock().unwrap_or_else(PoisonError::into_inner).put(path, stamp, title.clone());
    }

    /// What was found before the window of the same file, unchanged or only grown (a transcript only grows; a new inode or a shrink starts over).
    pub(super) fn earlier(&self, files: &Files, path: &Path, now: &Stamp) -> Option<Early> {
        files.allowed(path)?;
        let earlier = self.earlier.lock().unwrap_or_else(PoisonError::into_inner);
        let (was, early) = earlier.entries.get(path)?;
        (was.who == now.who && now.length >= was.length).then(|| early.clone())
    }

    pub(super) fn keep_earlier(&self, path: &Path, stamp: Stamp, upto: u64, custom: &Option<String>) {
        self.earlier.lock().unwrap_or_else(PoisonError::into_inner).put(path, stamp, Early { upto, custom: custom.clone() });
    }

    /// What `head_of` found: of the same file unchanged, or of one that has only grown past the 256 KiB the head is taken from.
    pub(super) fn head(&self, files: &Files, path: &Path) -> Option<Head> {
        files.allowed(path)?;
        let now = Stamp::at(path)?;
        let heads = self.heads.lock().unwrap_or_else(PoisonError::into_inner);
        let (was, head) = heads.entries.get(path)?;
        let same = *was == now;
        let grown = was.who == now.who && was.length >= TAIL && now.length >= was.length;
        (same || grown).then(|| Head { written_ms: now.modified_ms(), ..head.clone() })
    }

    pub(super) fn keep_head(&self, path: &Path, stamp: Stamp, head: &Head) {
        self.heads.lock().unwrap_or_else(PoisonError::into_inner).put(path, stamp, head.clone());
    }

    /// What `written_mode` found when the file was last as it is now, if it has been read so.
    pub(super) fn mode(&self, files: &Files, path: &Path) -> Option<Option<Option<String>>> {
        files.allowed(path)?;
        let now = Stamp::at(path)?;
        let modes = self.modes.lock().unwrap_or_else(PoisonError::into_inner);
        modes.entries.get(path).filter(|(was, _)| *was == now).map(|(_, mode)| mode.clone())
    }

    pub(super) fn keep_mode(&self, path: &Path, stamp: Stamp, mode: &Option<Option<String>>) {
        self.modes.lock().unwrap_or_else(PoisonError::into_inner).put(path, stamp, mode.clone());
    }

    /// What `snapshot_dirs` found when the file was last as it is now, if it has been read so.
    pub(super) fn snapshot(&self, files: &Files, path: &Path) -> Option<Option<Vec<String>>> {
        files.allowed(path)?;
        let now = Stamp::at(path)?;
        let snapshots = self.snapshots.lock().unwrap_or_else(PoisonError::into_inner);
        snapshots.entries.get(path).filter(|(was, _)| *was == now).map(|(_, dirs)| dirs.clone())
    }

    pub(super) fn keep_snapshot(&self, path: &Path, stamp: Stamp, dirs: &Option<Vec<String>>) {
        self.snapshots.lock().unwrap_or_else(PoisonError::into_inner).put(path, stamp, dirs.clone());
    }

    /// How many are kept of each kind, for the proof of the bound.
    #[cfg(all(test, target_os = "macos"))]
    pub(super) fn counts(&self) -> (usize, usize) {
        (self.titles.lock().unwrap_or_else(PoisonError::into_inner).entries.len(), self.heads.lock().unwrap_or_else(PoisonError::into_inner).entries.len())
    }
}
