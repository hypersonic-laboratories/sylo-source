//! A stat-only fingerprint of what a listing reads, so a host with nothing happening does not read it again (`Watcher::list_stamp`).
//!
//! It covers the registry's records (name, length, modified time), each project folder's modified time and the names in it (a new transcript changes both; the names catch what a coarse modified time misses), the transcript of each
//! session the last listing held, and the shared title index's folders. It opens no file and reads no byte of one. What it cannot see (a state that
//! passes with time, such as a run going quiet) is the caller's slow refresh.

use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::Path;
use std::time::SystemTime;

use super::{Files, Watcher};

fn mark(hasher: &mut impl Hasher, meta: &fs::Metadata) {
    meta.len().hash(hasher);
    meta.modified().ok().and_then(|at| at.duration_since(SystemTime::UNIX_EPOCH).ok()).map(|since| since.as_nanos()).hash(hasher);
}

// The modified time of `dir` and of each folder directly under it: a record written by rename changes its folder's.
fn folders_under(hasher: &mut impl Hasher, dir: &Path, depth: u8) {
    let Ok(meta) = fs::symlink_metadata(dir) else { return };
    mark(hasher, &meta);
    if depth == 0 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = entries.filter_map(Result::ok).collect();
    entries.sort_by_key(fs::DirEntry::file_name);
    for entry in entries {
        // Every name counts, not only the folders': a file added within the filesystem's modified-time step leaves the folder's time as it was.
        entry.file_name().hash(hasher);
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            folders_under(hasher, &entry.path(), depth - 1);
        }
    }
}

// The names in `dir`, without a stat: a file made or removed changes them even when the folder's modified time did not move (a coarse clock, two writes in one step).
fn names_in(hasher: &mut impl Hasher, dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut names: Vec<_> = entries.filter_map(Result::ok).map(|entry| entry.file_name()).collect();
    names.sort();
    names.hash(hasher);
}

impl Watcher {
    /// A number that changes when something a listing reads changes. `tracked` is the (session, folder) of each session the last listing held.
    pub fn list_stamp(&self, others: bool, tracked: &[(&str, &str)]) -> u64 {
        let mut hasher = DefaultHasher::new();
        let configs = self.files.folders(others);
        for config in &configs {
            let sessions = Files::sessions_of(config);
            if let Ok(entries) = fs::read_dir(&sessions) {
                let mut names: Vec<_> = entries.filter_map(Result::ok).collect();
                names.sort_by_key(fs::DirEntry::file_name);
                for entry in names {
                    entry.file_name().hash(&mut hasher);
                    if let Ok(meta) = entry.metadata() {
                        mark(&mut hasher, &meta);
                    }
                }
            }
            let projects = Files::projects_of(config);
            if let Ok(meta) = fs::symlink_metadata(&projects) {
                mark(&mut hasher, &meta);
                if let Ok(entries) = fs::read_dir(&projects) {
                    let mut names: Vec<_> = entries.filter_map(Result::ok).collect();
                    names.sort_by_key(fs::DirEntry::file_name);
                    for entry in names {
                        entry.file_name().hash(&mut hasher);
                        if let Ok(meta) = entry.metadata() {
                            mark(&mut hasher, &meta);
                        }
                        names_in(&mut hasher, &entry.path());
                    }
                }
            }
        }
        for (session, folder) in tracked {
            for config in &configs {
                if let Some(path) = Self::transcript_in(config, session, folder)
                    && let Ok(meta) = fs::symlink_metadata(&path)
                {
                    mark(&mut hasher, &meta);
                }
            }
        }
        for dir in &self.files.desktop {
            folders_under(&mut hasher, dir, 1);
        }
        if let Some(root) = &self.shared {
            folders_under(&mut hasher, root, 2);
        }
        hasher.finish()
    }
}
