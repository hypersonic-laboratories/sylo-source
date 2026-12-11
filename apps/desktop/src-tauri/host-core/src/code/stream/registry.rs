//! The program's session registry (`~/.claude/sessions/*.json`), read once and kept (RS `registry.go`): the folder is listed on every ask (one
//! `read_dir`), and a record is parsed again only when its file's modification time or length changed. Resolving a session costs a lookup, not
//! a read of every record, which was the host's measured floor on every call.
//!
//! Also where a session's transcript is: named by the record's folder first, and found by a stat in each project folder otherwise (a session the
//! registry no longer has). The full scope check (rule 36) is the caller's, once per stream open.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use serde_json::Value;

/// A record the program wrote for a live session, as much of it as the stream tells.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub session: String,
    pub cwd: String,
    pub name: String,
    pub status: String,
    pub pid: u32,
    pub started_ms: u64,
    pub updated_ms: u64,
    /// Who writes the session now: `host` (a run of this host), `peer` (another program of Sylo) or empty (a program of the person's own, or none).
    pub writer: String,
}

struct Kept {
    stamp: (SystemTime, u64),
    entry: Option<Entry>,
}

#[derive(Default)]
struct State {
    files: HashMap<PathBuf, Kept>,
    parsed: usize,
}

pub struct Registry {
    claude: PathBuf,
    state: Mutex<State>,
}

/// The project folder name of a working folder: every character that is not a letter or a digit becomes a dash.
pub fn slug(folder: &str) -> String {
    folder.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

fn parse(bytes: &[u8]) -> Option<Entry> {
    let Value::Object(record) = serde_json::from_slice(bytes).ok()? else { return None };
    let word = |name: &str| record.get(name).and_then(Value::as_str).map(str::to_owned);
    let number = |name: &str| record.get(name).and_then(Value::as_u64);
    let session = word("sessionId").filter(|session| crate::ops::is_session(session))?;
    Some(Entry {
        session,
        cwd: word("cwd")?,
        name: word("name").unwrap_or_default(),
        status: word("status").unwrap_or_default(),
        pid: u32::try_from(number("pid")?).ok()?,
        started_ms: number("startedAt").unwrap_or(0),
        updated_ms: number("updatedAt").unwrap_or(0).max(number("statusUpdatedAt").unwrap_or(0)),
        writer: String::new(),
    })
}

impl Registry {
    /// `claude` is the program's folder (`~/.claude`).
    pub fn new(claude: PathBuf) -> Self {
        Self { claude, state: Mutex::default() }
    }

    pub fn sessions_dir(&self) -> PathBuf {
        self.claude.join("sessions")
    }

    pub fn projects_dir(&self) -> PathBuf {
        self.claude.join("projects")
    }

    /// How many record files were parsed in all: a second look at an unchanged registry adds none.
    pub fn parsed(&self) -> usize {
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner).parsed
    }

    /// Every record, parsing only the files that changed since the last look.
    pub fn entries(&self) -> Vec<Entry> {
        let mut state = self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let Ok(read) = fs::read_dir(self.sessions_dir()) else {
            state.files.clear();
            return Vec::new();
        };
        let mut seen = Vec::new();
        let mut parsed = 0;
        for item in read.flatten() {
            let path = item.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Ok(meta) = item.metadata() else { continue };
            if !meta.is_file() {
                continue;
            }
            let stamp = (meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), meta.len());
            let same = state.files.get(&path).is_some_and(|kept| kept.stamp == stamp);
            if !same {
                let entry = fs::read(&path).ok().and_then(|bytes| parse(&bytes));
                parsed += 1;
                state.files.insert(path.clone(), Kept { stamp, entry });
            }
            seen.push(path);
        }
        state.parsed += parsed;
        state.files.retain(|path, _| seen.contains(path));
        let mut entries: Vec<Entry> = state.files.values().filter_map(|kept| kept.entry.clone()).collect();
        entries.sort_by(|a, b| b.updated_ms.cmp(&a.updated_ms).then_with(|| a.session.cmp(&b.session)));
        entries
    }

    /// The record of a live session.
    pub fn find(&self, session: &str) -> Option<Entry> {
        self.entries().into_iter().find(|entry| entry.session == session)
    }

    /// The transcript of a session: under its record's folder, else in whichever project folder has one.
    pub fn transcript(&self, session: &str, entry: Option<&Entry>) -> Option<PathBuf> {
        let name = format!("{session}.jsonl");
        if let Some(entry) = entry {
            let path = self.projects_dir().join(slug(&entry.cwd)).join(&name);
            if path.is_file() {
                return Some(path);
            }
        }
        fs::read_dir(self.projects_dir()).ok()?.flatten().map(|folder| folder.path().join(&name)).find(|path| path.is_file())
    }

    /// The transcripts of sessions with no record that were written within `within_ms` of `now_ms`: `(session, folder name, modified ms)`.
    pub fn recent_unregistered(&self, known: &[Entry], now_ms: u64, within_ms: u64, most: usize) -> Vec<(String, PathBuf, u64)> {
        let mut found = Vec::new();
        let Ok(folders) = fs::read_dir(self.projects_dir()) else { return found };
        for folder in folders.flatten() {
            let Ok(files) = fs::read_dir(folder.path()) else { continue };
            for file in files.flatten() {
                let path = file.path();
                let Some(session) = path.file_name().and_then(|n| n.to_str()).and_then(|n| n.strip_suffix(".jsonl")).map(str::to_owned) else { continue };
                if !crate::ops::is_session(&session) || known.iter().any(|entry| entry.session == session) {
                    continue;
                }
                let modified = file
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
                    .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(0));
                if now_ms.saturating_sub(modified) <= within_ms {
                    found.push((session, path, modified));
                }
            }
        }
        found.sort_by_key(|f| std::cmp::Reverse(f.2));
        found.truncate(most);
        found
    }
}

/// The folder a transcript path stands in, as the registry names project folders (for a session the registry no longer has, its folder is not
/// known, only this dashed name).
pub fn folder_name(path: &Path) -> String {
    path.parent().and_then(Path::file_name).and_then(|n| n.to_str()).unwrap_or_default().to_owned()
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use super::*;
    use crate::testing::TempDir;

    fn session_id(n: usize) -> String {
        format!("{n:08x}-0000-4000-8000-{n:012x}")
    }

    /// 50 registry records and 150 project folders, each folder holding the transcripts of a few sessions.
    fn fixture() -> (TempDir, Registry) {
        let dir = TempDir::new("registry");
        let claude = dir.path().join(".claude");
        fs::create_dir_all(claude.join("sessions")).unwrap();
        for n in 0..50 {
            let record = serde_json::json!({"pid": 1000 + n, "sessionId": session_id(n), "cwd": format!("/work/p{n}"), "startedAt": 1, "name": format!("s{n}"), "status": "idle", "updatedAt": 5 + n});
            fs::write(claude.join("sessions").join(format!("{}.json", 1000 + n)), record.to_string()).unwrap();
        }
        for folder in 0..150 {
            let name = if folder < 50 { slug(&format!("/work/p{folder}")) } else { format!("-old-{folder}") };
            fs::create_dir_all(claude.join("projects").join(&name)).unwrap();
            for k in 0..3 {
                let id = if folder < 50 && k == 0 { session_id(folder) } else { session_id(1000 + folder * 3 + k) };
                fs::write(claude.join("projects").join(&name).join(format!("{id}.jsonl")), "{}\n").unwrap();
            }
        }
        let registry = Registry::new(claude);
        (dir, registry)
    }

    #[test]
    fn timed_a_session_resolves_in_25_ms_a_list_in_200_and_a_second_look_reads_no_record() {
        let (_dir, registry) = fixture();
        let started = Instant::now();
        let entry = registry.find(&session_id(7)).expect("a live session");
        let transcript = registry.transcript(&entry.session, Some(&entry)).expect("its transcript");
        let open = started.elapsed();
        assert!(transcript.ends_with(format!("{}.jsonl", session_id(7))));
        assert!(open.as_millis() <= 25, "open took {open:?}");
        assert_eq!(registry.parsed(), 50, "each record parsed once");

        let started = Instant::now();
        let entries = registry.entries();
        let recent = registry.recent_unregistered(&entries, crate::code::now_ms(), 7 * 86_400_000, 150);
        let list = started.elapsed();
        assert_eq!(entries.len(), 50);
        assert!(!recent.is_empty());
        assert!(list.as_millis() <= 200, "list took {list:?}");
        assert_eq!(registry.parsed(), 50, "a second open with no mtime change reads no record");

        // A record that changed is parsed again, and only that one.
        let path = registry.sessions_dir().join("1007.json");
        fs::write(
            &path,
            serde_json::json!({"pid": 1007, "sessionId": session_id(7), "cwd": "/work/p7", "name": "renamed", "status": "busy", "updatedAt": 99}).to_string(),
        )
        .unwrap();
        assert_eq!(registry.find(&session_id(7)).unwrap().name, "renamed");
        assert_eq!(registry.parsed(), 51);
    }

    #[test]
    fn a_session_the_registry_lost_is_found_by_its_transcript() {
        let (_dir, registry) = fixture();
        let id = session_id(1000 + 80 * 3 + 1);
        assert!(registry.find(&id).is_none());
        assert!(registry.transcript(&id, None).is_some());
    }
}
