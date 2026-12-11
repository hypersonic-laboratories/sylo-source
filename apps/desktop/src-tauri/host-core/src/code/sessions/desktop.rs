//! What the Claude desktop app knows of a session that the program's own files do not: the name the person gave it, and the permission mode its
//! picker is set to. The app keeps one record per session, `<workspace>/<profile>/local_<id>.json`, under `claude-code-sessions` in its own folder
//! (`Claude` and `Claude-3p` in `~/Library/Application Support`), and the record names the program's session by `cliSessionId` (and, for one that was
//! resumed, `priorCliSessionIds`). A vendor-internal file: every failure is soft, and a session without a record is named as it was before.
//!
//! This reader is the third named kind of file that [`Files`] opens, and holds its rules there and here:
//!
//! - **Only `*/*/local_*.json`** below the two folders, found by listing them (never by walking further), each folder on the way a real one of the
//!   person's, the file itself opened with `O_NOFOLLOW` and looked at again as the open file (a regular file of the person's with one name).
//! - **At most 64 KiB of a record is read**, and its members are read as a stream, so a record whose first members are the ones wanted gives them
//!   whatever it holds after (a record holds the app's whole state, hundreds of kilobytes of it): a member is kept only when it ends inside the
//!   first 64 KiB.
//! - **Six members are kept** and nothing else: `title`, `titleSource`, `cliSessionId`, `priorCliSessionIds`, `lastActivityAt`, `permissionMode`.
//! - **Never writes.**
//!
//! A scan is cached for five seconds, and a record whose size and time have not changed since the last scan is not read again.

use std::collections::HashMap;
use std::fmt;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant, UNIX_EPOCH};

use serde::de::{DeserializeSeed, IgnoredAny, MapAccess, Visitor};
use serde_json::Value;

#[cfg(unix)]
use super::open_private;
use super::{Files, Kind, MAX_RECORD, plain_folder};
use crate::{ops, redact};

/// How long a scan is reused.
pub(super) const TTL: Duration = Duration::from_secs(5);
/// The most folders of each level and records in all that a scan looks at: the app's own tree is small, and a bound keeps a strange one from
/// turning a listing into a crawl.
const FOLDERS: usize = 64;
const RECORDS: usize = 4_000;
/// The most prior ids of one record that are kept.
const PRIOR: usize = 64;
/// The longest title kept, in code points.
pub(super) const TITLE: usize = 80;

/// The six members of a record that are kept.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Fields {
    title: Option<String>,
    by_person: bool,
    session: Option<String>,
    prior: Vec<String>,
    active: u64,
    mode: Option<String>,
}

impl Fields {
    fn ids(&self) -> impl Iterator<Item = &String> {
        self.session.iter().chain(&self.prior)
    }
}

/// What the scan makes of the records: per program session, the title and the mode the app holds.
#[derive(Debug, Default)]
pub(super) struct Table {
    titles: HashMap<String, (String, bool, u64)>,
    modes: HashMap<String, (String, u64)>,
}

impl Table {
    /// The title the person sees in the app for a session, one line, and whether the person typed it (the app made it otherwise).
    pub(super) fn title(&self, session: &str) -> Option<(&str, bool)> {
        self.titles.get(session).map(|(title, by_person, _)| (title.as_str(), *by_person))
    }

    /// The permission mode the app holds for a session.
    pub(super) fn mode(&self, session: &str) -> Option<&str> {
        self.modes.get(session).map(|(mode, _)| mode.as_str())
    }

    fn add(&mut self, fields: &Fields) {
        for id in fields.ids().filter(|id| ops::is_session(id)) {
            if let Some(title) = &fields.title {
                // A title the person typed beats one the app made, and among equals the record last active wins (a session that was resumed
                // is named by more than one record).
                let wins = self.titles.get(id).is_none_or(|(_, by_person, active)| (fields.by_person, fields.active) > (*by_person, *active));
                if wins {
                    self.titles.insert(id.clone(), (title.clone(), fields.by_person, fields.active));
                }
            }
            if let Some(mode) = &fields.mode
                && self.modes.get(id).is_none_or(|(_, active)| fields.active > *active)
            {
                self.modes.insert(id.clone(), (mode.clone(), fields.active));
            }
        }
    }
}

/// The reader and its cache.
#[derive(Default)]
pub(super) struct Desktop {
    held: Mutex<Held>,
}

#[derive(Default)]
struct Held {
    table: Option<(Instant, std::sync::Arc<Table>)>,
    // Per record: its size and time when it was read, and what it gave.
    records: HashMap<PathBuf, ((u64, u128), Fields)>,
}

impl Desktop {
    /// Forgets the last scan, for the proof.
    #[cfg(any(test, feature = "test-support"))]
    pub(super) fn forget(&self) {
        self.held.lock().unwrap_or_else(PoisonError::into_inner).table = None;
    }

    /// What the app's records say, scanned again when the last scan is older than [`TTL`].
    pub(super) fn table(&self, files: &Files) -> std::sync::Arc<Table> {
        let mut held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((at, table)) = &held.table
            && at.elapsed() <= TTL
        {
            return table.clone();
        }
        let mut read: HashMap<PathBuf, ((u64, u128), Fields)> = HashMap::new();
        let mut table = Table::default();
        for path in records(files) {
            let Some(fields) = held_or_read(files, &path, &mut held.records, &mut read) else { continue };
            table.add(&fields);
        }
        held.records = read;
        let table = std::sync::Arc::new(table);
        held.table = Some((Instant::now(), table.clone()));
        table
    }
}

// What a record gave: the same as the last scan's when its size and time are the same, else read now.
fn held_or_read(
    files: &Files,
    path: &Path,
    before: &mut HashMap<PathBuf, ((u64, u128), Fields)>,
    now: &mut HashMap<PathBuf, ((u64, u128), Fields)>,
) -> Option<Fields> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.file_type().is_file() {
        return None;
    }
    let stamp = (metadata.len(), metadata.modified().ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok()).map_or(0, |since| since.as_nanos()));
    let fields = match before.remove(path) {
        Some((had, fields)) if had == stamp => fields,
        _ => {
            let file = files.open(path).ok()?;
            let mut bytes = Vec::new();
            file.take(MAX_RECORD).read_to_end(&mut bytes).ok()?;
            read_fields(&bytes)
        }
    };
    now.insert(path.to_owned(), (stamp, fields.clone()));
    Some(fields)
}

// The records below the app's folders, newest listing order not mattering: `<root>/<workspace>/<profile>/local_*.json`, found by listing each
// level. Each level is a real folder of the person's, not a link.
fn records(files: &Files) -> Vec<PathBuf> {
    let mut found = Vec::new();
    for root in &files.desktop {
        if !files.private_desktop(root) {
            continue;
        }
        for workspace in folders(root, files) {
            for profile in folders(&workspace, files) {
                let Ok(entries) = fs::read_dir(&profile) else { continue };
                let mut names: Vec<PathBuf> =
                    entries.filter_map(Result::ok).map(|entry| entry.path()).filter(|path| files.allowed(path) == Some(Kind::Desktop)).collect();
                names.sort();
                found.extend(names);
                if found.len() >= RECORDS {
                    found.truncate(RECORDS);
                    return found;
                }
            }
        }
    }
    found
}

// The folders directly in `parent` that are real folders of the person's, sorted by name.
fn folders(parent: &Path, files: &Files) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(parent) else { return Vec::new() };
    let mut found: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name().to_str().is_some_and(plain_folder))
        .map(|entry| entry.path())
        .filter(|path| files.private_desktop(path))
        .take(FOLDERS)
        .collect();
    found.sort();
    found
}

/// Whether `path` is `<root>/<workspace>/<profile>/local_<id>.json` for one of the app's two folders: a name and nothing more.
pub(super) fn is_record(root: &Path, path: &Path) -> bool {
    let (Some(name), Some(profile)) = (path.file_name().and_then(|name| name.to_str()), path.parent()) else { return false };
    let (Some(workspace), Some(profile_name)) = (profile.parent(), profile.file_name().and_then(|name| name.to_str())) else { return false };
    let (Some(parent), Some(workspace_name)) = (workspace.parent(), workspace.file_name().and_then(|name| name.to_str())) else { return false };
    let id = name.strip_prefix("local_").and_then(|rest| rest.strip_suffix(".json"));
    parent == root
        && plain_folder(workspace_name)
        && plain_folder(profile_name)
        && id.is_some_and(|id| !id.is_empty() && id.len() <= 80 && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'))
}

/// Opens one record the way every file of the program's is: see [`open_private`].
#[cfg(unix)]
pub(super) fn open(root: &Path, path: &Path, person: Option<u32>) -> std::io::Result<fs::File> {
    open_private(root, path, person)
}

/// The six members of a record, from the first bytes of it. The record is read as a stream of members, so a member that ends before the cut is
/// kept whatever follows, and a record cut inside a value gives the members before it.
pub(super) fn read_fields(bytes: &[u8]) -> Fields {
    let mut fields = Fields::default();
    let mut stream = serde_json::Deserializer::from_slice(bytes);
    // A cut record is an error at its end; what was kept before it stays.
    let _ = Members(&mut fields).deserialize(&mut stream);
    fields
}

struct Members<'a>(&'a mut Fields);

impl<'de> DeserializeSeed<'de> for Members<'_> {
    type Value = ();

    fn deserialize<D: serde::Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        deserializer.deserialize_map(self)
    }
}

impl<'de> Visitor<'de> for Members<'_> {
    type Value = ();

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("a record")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        let fields = self.0;
        while let Some(name) = map.next_key::<String>()? {
            match name.as_str() {
                "title" | "titleSource" | "cliSessionId" | "priorCliSessionIds" | "lastActivityAt" | "permissionMode" => {
                    let value: Value = map.next_value()?;
                    match (name.as_str(), value) {
                        ("title", Value::String(title)) => {
                            let title = redact::one_line(&title, TITLE);
                            fields.title = (!title.is_empty()).then_some(title);
                        }
                        ("titleSource", Value::String(source)) => fields.by_person = source == "user",
                        ("cliSessionId", Value::String(id)) => fields.session = Some(id.trim().to_owned()),
                        ("priorCliSessionIds", Value::Array(ids)) => {
                            fields.prior = ids.into_iter().filter_map(|id| id.as_str().map(|id| id.trim().to_owned())).take(PRIOR).collect();
                        }
                        ("lastActivityAt", Value::Number(at)) => fields.active = at.as_u64().unwrap_or(0),
                        ("permissionMode", Value::String(mode)) => fields.mode = Some(mode.trim().to_owned()).filter(|mode| !mode.is_empty()),
                        _ => {}
                    }
                }
                _ => {
                    map.next_value::<IgnoredAny>()?;
                }
            }
        }
        Ok(())
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::read_fields;

    #[test]
    fn six_members_are_kept_and_the_rest_is_passed_over_even_when_the_record_is_cut() {
        let head = r#"{"sessionId":"local_x","cliSessionId":"00000000-0000-4000-8000-000000000001","priorCliSessionIds":["00000000-0000-4000-8000-000000000002"],"lastActivityAt":1788394796123,"title":"Plan the week","titleSource":"user","permissionMode":"default","enabledMcpTools":{"a":1}"#;
        let whole = format!("{head},\"remoteMcpServersConfig\":[\"{}\"]}}", "x".repeat(2000));
        let cut = &whole.as_bytes()[..head.len() + 500];
        for bytes in [whole.as_bytes(), cut] {
            let fields = read_fields(bytes);
            assert_eq!(fields.title.as_deref(), Some("Plan the week"));
            assert!(fields.by_person);
            assert_eq!(fields.session.as_deref(), Some("00000000-0000-4000-8000-000000000001"));
            assert_eq!(fields.prior, ["00000000-0000-4000-8000-000000000002"]);
            assert_eq!((fields.active, fields.mode.as_deref()), (1_788_394_796_123, Some("default")));
        }
        // A member cut inside its value is not kept.
        let inside = br#"{"cliSessionId":"00000000-0000-4000-8000-000000000001","title":"Plan the we"#;
        let fields = read_fields(inside);
        assert_eq!((fields.session.is_some(), fields.title), (true, None));
        // Not a record at all: nothing.
        assert_eq!(read_fields(b"not json"), super::Fields::default());
        assert_eq!(read_fields(b"[1,2]"), super::Fields::default());
        // A member of the wrong kind is no member.
        let wrong = br#"{"title":7,"permissionMode":["x"],"cliSessionId":"00000000-0000-4000-8000-000000000001"}"#;
        let fields = read_fields(wrong);
        assert_eq!((fields.title, fields.mode), (None, None));
    }
}
