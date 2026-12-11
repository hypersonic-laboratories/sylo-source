//! The session record (rule 124, item 3): `s/<session>.json`, the one place Sylo RS and this app agree who writes a session and what it is called.
//!
//! It holds no words of a conversation: the owner, the folder and the title both programs already keep in plain text under the program's own folder. It is written whole to a
//! temporary file and renamed, and changed only while `s/<session>.json.flock` is held, so two programs renaming at once settle on one title (the newest `at`, a tie going to
//! the host word that sorts last), and a reader never sees half a record.

use std::fs;
use std::io::{self, Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::title::clean_title;
use super::{open_private, sessions_dir, sessions_dir_in};
use crate::ops::is_session;

/// The fixed words a host is named by.
pub const HOSTS: [&str; 4] = ["rs", "rs-dev", "remote", "remote-dev"];

/// A record is read up to this size; a larger file is not a record.
const MOST: u64 = 64 << 10;

/// Why the record was not read or written.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IndexError {
    /// The id is not a session's, the word is not a host's or the title is empty once cleaned.
    Invalid,
    /// The folder or a file is not the person's own private place, or could not be written.
    Failed,
}

/// A session's name as the record keeps it. `text` is the words a person wrote: this type prints as its length, so a log line holding it never carries them.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Title {
    pub text: String,
    pub at: u64,
    pub by: String,
}

impl std::fmt::Debug for Title {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(out, "Title {{ text: [{} chars], at: {}, by: {} }}", self.text.chars().count(), self.at, self.by)
    }
}

/// `s/<session>.json`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Record {
    #[serde(default)]
    pub v: u32,
    #[serde(default)]
    pub session: String,
    #[serde(default)]
    pub owner: String,
    #[serde(default)]
    pub folder: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<Title>,
    #[serde(default, rename = "updatedAt")]
    pub updated_at: u64,
}

fn record_file(folder: &Path, session: &str) -> PathBuf {
    folder.join(format!("{session}.json"))
}

fn read_file(path: &Path) -> Result<Option<Record>, IndexError> {
    let mut file = match open_private(path, false, false) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(IndexError::Failed),
    };
    let mut bytes = Vec::new();
    (&mut file).take(MOST + 1).read_to_end(&mut bytes).map_err(|_| IndexError::Failed)?;
    // A record this version cannot read is treated as absent, never fatal: the next write replaces it.
    Ok(serde_json::from_slice::<Record>(&bytes).ok().filter(|record| bytes.len() as u64 <= MOST && record.v == 1))
}

/// A session's record, or none: nothing is made by a read, and a folder that is not private reads as none. A name is never worth a failure.
pub fn read(root: &Path, config: &Path, session: &str) -> Option<Record> {
    if !is_session(session) {
        return None;
    }
    let folder = sessions_dir_in(root, config, false).ok()?;
    read_file(&record_file(&folder, session)).ok().flatten()
}

/// The title the record holds, or none.
pub fn title_of(root: &Path, config: &Path, session: &str) -> Option<String> {
    let title = read(root, config, session)?.title?;
    Some(clean_title(&title.text)).filter(|title| !title.is_empty())
}

// The one read-modify-write: under `<session>.json.flock` the record is read (or begun), `change` alters it and says whether it did, and the whole is written to a temporary file
// and renamed over it.
fn update(folder: &Path, session: &str, change: impl FnOnce(&mut Record) -> bool) -> Result<bool, IndexError> {
    if !is_session(session) {
        return Err(IndexError::Invalid);
    }
    let path = record_file(folder, session);
    let lock = open_private(&folder.join(format!("{session}.json.flock")), true, true).map_err(|_| IndexError::Failed)?;
    lock.lock().map_err(|_| IndexError::Failed)?;
    let mut record = read_file(&path)?.unwrap_or_default();
    if !change(&mut record) {
        return Ok(false);
    }
    record.v = 1;
    record.session = session.to_owned();
    record.updated_at = super::super::now_ms();
    let bytes = serde_json::to_vec(&record).map_err(|_| IndexError::Failed)?;
    let temporary = folder.join(format!("{session}.json.tmp.{}", std::process::id()));
    let written = (|| {
        let mut file = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(&temporary)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        fs::rename(&temporary, &path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
        return Err(IndexError::Failed);
    }
    Ok(true)
}

/// Records that `host` writes the session in place from `folder`. Only a [`super::lease::Lease`] calls it.
pub(super) fn set_owner(dir: &Path, session: &str, host: &str, folder: &str) -> Result<(), IndexError> {
    if !HOSTS.contains(&host) {
        return Err(IndexError::Invalid);
    }
    update(dir, session, |record| {
        if record.owner == host && (folder.is_empty() || record.folder == folder) {
            return false;
        }
        host.clone_into(&mut record.owner);
        if !folder.is_empty() {
            folder.clone_into(&mut record.folder);
        }
        true
    })
    .map(|_| ())
}

/// Gives the session the name `text` for `host` at `at` (milliseconds): the newest write wins, equal times going to the host word that sorts last, so every host settles on one
/// title. Nothing is written into a transcript. `Ok(false)` when a title that wins is already there.
pub fn set_title(root: &Path, config: &Path, session: &str, host: &str, text: &str, at: u64) -> Result<bool, IndexError> {
    if !HOSTS.contains(&host) || !is_session(session) {
        return Err(IndexError::Invalid);
    }
    let clean = clean_title(text);
    if clean.is_empty() {
        return Err(IndexError::Invalid);
    }
    let folder = sessions_dir(root, config).map_err(|_| IndexError::Failed)?;
    update(&folder, session, |record| {
        if record.title.as_ref().is_some_and(|held| held.at > at || (held.at == at && held.by.as_str() >= host)) {
            return false;
        }
        if record.owner.is_empty() {
            "claude-code".clone_into(&mut record.owner);
        }
        record.title = Some(Title { text: clean, at, by: host.to_owned() });
        true
    })
}

#[cfg(test)]
mod tests {
    use super::super::lease::acquire;
    use super::*;
    use crate::testing::TempDir;
    use std::os::unix::fs::PermissionsExt;
    use std::time::Duration;

    const A: &str = "11111111-2222-4333-8444-555555555555";

    fn rig() -> (TempDir, PathBuf, PathBuf) {
        let dir = TempDir::new("index");
        let root = dir.path().join("shared-sessions");
        let config = dir.path().join("claude");
        fs::create_dir_all(&config).unwrap();
        (dir, root, config)
    }

    #[test]
    fn a_title_is_kept_and_read_back_and_the_newest_wins() {
        let (_dir, root, config) = rig();
        assert_eq!(title_of(&root, &config, A), None, "nothing is made by a read");
        assert!(!root.exists());
        assert_eq!(set_title(&root, &config, A, "remote", "Plan the move", 100), Ok(true));
        assert_eq!(title_of(&root, &config, A).as_deref(), Some("Plan the move"));
        assert_eq!(set_title(&root, &config, A, "rs", "Older", 99), Ok(false), "an older write loses");
        // At one instant the host word that sorts last wins: remote < remote-dev < rs < rs-dev.
        assert_eq!(set_title(&root, &config, A, "rs-dev", "Same time, sorts last", 100), Ok(true));
        assert_eq!(set_title(&root, &config, A, "rs", "Same time, sorts before", 100), Ok(false));
        assert_eq!(set_title(&root, &config, A, "remote-dev", "Same time, sorts before", 100), Ok(false));
        assert_eq!(set_title(&root, &config, A, "rs", "Newer", 101), Ok(true));
        assert_eq!(title_of(&root, &config, A).as_deref(), Some("Newer"));
        let record = read(&root, &config, A).expect("a record");
        assert_eq!((record.v, record.owner.as_str()), (1, "claude-code"), "a title alone is no claim to write");
    }

    #[test]
    fn the_owner_is_written_only_with_the_lease_and_a_title_leaves_it_alone() {
        let (_dir, root, config) = rig();
        let lease = acquire(&root, &config, A, Duration::ZERO).unwrap();
        lease.set_owner("remote", "/work/a").unwrap();
        assert_eq!(set_title(&root, &config, A, "rs", "Name", 5), Ok(true));
        let record = read(&root, &config, A).unwrap();
        assert_eq!((record.owner.as_str(), record.folder.as_str()), ("remote", "/work/a"));
        assert_eq!(lease.set_owner("elsewhere", "/x"), Err(IndexError::Invalid), "a host is a fixed word");
        assert_eq!(read(&root, &config, A).unwrap().owner, "remote");
    }

    #[test]
    fn a_title_is_one_clean_line_of_at_most_eighty_code_points_and_the_record_is_private() {
        let (_dir, root, config) = rig();
        assert_eq!(clean_title("  a\n\tb \u{202e}c\u{0}  d\u{fffd}"), "a b c d");
        assert_eq!(clean_title(&"é".repeat(100)).chars().count(), 80);
        assert_eq!(set_title(&root, &config, A, "remote", " \n\u{200b} ", 1), Err(IndexError::Invalid));
        assert_eq!(set_title(&root, &config, "../x", "remote", "x", 1), Err(IndexError::Invalid));
        assert_eq!(set_title(&root, &config, A, "mac", "x", 1), Err(IndexError::Invalid));
        set_title(&root, &config, A, "remote", "x", 1).unwrap();
        let folder = sessions_dir(&root, &config).unwrap();
        let mode = |name: &str| fs::metadata(folder.join(name)).unwrap().permissions().mode() & 0o777;
        assert_eq!((mode(&format!("{A}.json")), mode(&format!("{A}.json.flock"))), (0o600, 0o600));
        fs::set_permissions(folder.join(format!("{A}.json")), fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(title_of(&root, &config, A), None, "a record open to anyone else is not read");
    }

    #[test]
    fn a_record_written_by_sylo_rs_reads_and_a_foreign_one_is_absent() {
        let (_dir, root, config) = rig();
        let folder = sessions_dir(&root, &config).unwrap();
        let path = folder.join(format!("{A}.json"));
        let write = |text: &str| {
            fs::write(&path, text).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        };
        write(&format!(r#"{{"v":1,"session":"{A}","owner":"rs","folder":"/work/a","title":{{"text":"From RS","at":7,"by":"rs"}},"updatedAt":9}}"#));
        assert_eq!(title_of(&root, &config, A).as_deref(), Some("From RS"));
        write(r#"{"v":2,"owner":"rs"}"#);
        assert_eq!(read(&root, &config, A), None);
        write("not json");
        assert_eq!(set_title(&root, &config, A, "remote", "Fresh", 3), Ok(true), "the next write replaces what cannot be read");
    }

    #[test]
    fn a_title_never_shows_in_a_debug_line() {
        let title = Title { text: "secret plans".into(), at: 1, by: "rs".into() };
        let shown = format!("{title:?} {:?}", Record { title: Some(title.clone()), ..Record::default() });
        assert!(!shown.contains("secret"), "{shown}");
        assert!(shown.contains("12 chars"));
    }

    /// Two programs renaming at once: each write is whole and the one that wins is the newest.
    #[test]
    fn concurrent_renames_settle_on_the_newest() {
        let (_dir, root, config) = rig();
        std::thread::scope(|scope| {
            for host in ["rs", "remote"] {
                let (root, config) = (&root, &config);
                scope.spawn(move || {
                    for at in 1..=40u64 {
                        let _ = set_title(root, config, A, host, &format!("{host} {at}"), at);
                    }
                });
            }
        });
        assert_eq!(title_of(&root, &config, A).as_deref(), Some("rs 40"), "rs sorts after remote");
    }
}
