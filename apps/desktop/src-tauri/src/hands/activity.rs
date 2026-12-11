//! The activity log (rule 40): one line of JSON for every call, refusals included, kept on the device. It is only ever appended to, rotated
//! at 5 MB into one older file, and read newest first through a cursor; entries older than 30 days are left out of reads, and dropped with
//! their file once all of it is that old. A label is built from a short allowlist of each op's arguments, so the log never holds a message's
//! body, typed text, a query or a file's contents.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};

use super::copy;
use super::ops::{self, Code, Op};
use super::policy::Grant;
use super::redact;

/// The log, and the older one it rotates into.
pub const FILE: &str = "activity.jsonl";
pub const OLDER: &str = "activity.1.jsonl";
/// The size at which the log rotates.
pub const MAX_BYTES: u64 = 5 * 1024 * 1024;
/// How long an entry is kept.
pub const KEEP_MS: u64 = 30 * 24 * 60 * 60 * 1000;
/// The most entries one read returns.
pub const MAX_READ: usize = 100;
// Ids your Sylo sends are short; anything longer is cut, so no line grows without bound.
const MAX_ID: usize = 128;

/// How a call ended, as the activity panel says it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The person's setting or a task grant let it run.
    Allowed,
    /// The person said yes in its Ask.
    YouAllowed,
    YouSaidNo,
    NoAnswer,
    /// Refused before anything ran.
    NotAllowed,
    /// Cancelled or paused.
    Stopped,
    /// It started and went wrong.
    Failed,
    /// Held in the chat for the person's word: nothing ran, and nothing was refused for good (rule 26.13).
    Held,
}

impl Outcome {
    const ALL: [Self; 8] = [Self::Allowed, Self::YouAllowed, Self::YouSaidNo, Self::NoAnswer, Self::NotAllowed, Self::Stopped, Self::Failed, Self::Held];

    pub const fn token(self) -> &'static str {
        match self {
            Self::Allowed => "allowed",
            Self::YouAllowed => "you_allowed",
            Self::YouSaidNo => "you_said_no",
            Self::NoAnswer => "no_answer",
            Self::NotAllowed => "not_allowed",
            Self::Stopped => "stopped",
            Self::Failed => "failed",
            Self::Held => "held",
        }
    }

    fn from_token(token: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|outcome| outcome.token() == token)
    }

    /// The outcome of a call that ran, with the grant that let it.
    pub const fn ran(grant: Grant) -> Self {
        match grant {
            Grant::Policy | Grant::Task => Self::Allowed,
            Grant::Asked => Self::YouAllowed,
        }
    }

    /// The outcome of a call answered with `code`, refused (nothing ran) or failed (the op started).
    pub const fn ended(code: Code, failed: bool) -> Self {
        match code {
            Code::Declined => Self::YouSaidNo,
            Code::AskExpired => Self::NoAnswer,
            Code::Cancelled | Code::Paused => Self::Stopped,
            Code::Held => Self::Held,
            _ if failed => Self::Failed,
            _ => Self::NotAllowed,
        }
    }

    /// The words the activity panel shows.
    pub fn words(self) -> &'static str {
        copy::template(OUTCOME_KEYS[self as usize])
    }
}

const OUTCOME_KEYS: [&str; 8] = [
    "activity.outcome.allowed",
    "activity.outcome.you_allowed",
    "activity.outcome.you_said_no",
    "activity.outcome.no_answer",
    "activity.outcome.not_allowed",
    "activity.outcome.stopped",
    "activity.outcome.failed",
    "activity.outcome.held",
];

/// The arguments each op's label may draw on, and nothing else: never a body, typed text, a query, a note, or a file's contents. `type`'s
/// label counts its text's characters without reading them.
const LABEL_ARGS: [(&str, &[&str]); 88] = [
    ("status", &[]),
    ("look", &[]),
    ("click", &[]),
    ("type", &[]),
    ("key", &["keys"]),
    ("scroll", &[]),
    ("open", &["url"]),
    ("menu", &["path"]),
    ("notes_search", &[]),
    ("notes_read", &[]),
    ("notes_add", &["title"]),
    ("notes_append", &[]),
    ("notes_delete", &[]),
    ("calendar_list", &[]),
    ("calendar_add", &["title"]),
    ("calendar_change", &[]),
    ("calendar_delete", &[]),
    ("mail_search", &[]),
    ("mail_read", &[]),
    ("mail_draft", &["to"]),
    ("mail_send", &["to"]),
    ("messages_chats", &[]),
    ("messages_read", &[]),
    ("messages_open", &[]),
    ("messages_send", &["to"]),
    ("contacts_find", &["name"]),
    ("contacts_export", &[]),
    ("whatsapp_open", &["chat", "phone"]),
    ("whatsapp_send", &["chat", "phone"]),
    ("files_list", &[]),
    ("files_find", &[]),
    ("files_read", &["path"]),
    ("files_read_bytes", &["path"]),
    ("files_write", &["path"]),
    ("files_move", &["from"]),
    ("files_folder", &["path"]),
    ("files_trash", &["path"]),
    ("obsidian_vaults", &[]),
    ("obsidian_search", &["folder"]),
    ("obsidian_read", &["path"]),
    ("obsidian_write", &["path"]),
    ("tabs_list", &[]),
    ("tabs_read", &[]),
    ("tabs_open", &["url"]),
    ("tabs_show", &[]),
    ("tabs_close", &[]),
    ("code_status", &[]),
    ("code_start", &["folder"]),
    ("code_events", &[]),
    ("code_stop", &[]),
    ("code_run", &["folder"]),
    ("code_send", &[]),
    ("code_interrupt", &[]),
    ("code_ask", &[]),
    ("code_answer", &[]),
    ("code_sessions", &[]),
    ("code_session_read", &[]),
    ("code_session_send", &[]),
    ("code_file_read", &["path"]),
    ("code_folder_list", &["path"]),
    ("app_launch", &[]),
    ("software_check", &["name"]),
    ("software_install", &["name"]),
    ("software_install_file", &["path"]),
    ("code_exec", &[]),
    ("code_command_result", &[]),
    ("code_search", &[]),
    ("code_models", &[]),
    ("code_setup", &[]),
    ("code_folders", &[]),
    ("code_attach", &[]),
    ("code_session_follow", &[]),
    ("code_session_type", &[]),
    ("code_session_attach", &[]),
    ("code_attach_eight", &[]),
    ("code_session_once", &[]),
    ("code_session_first", &[]),
    ("code_peer_allow", &[]),
    ("code_session_fork", &["folder"]),
    ("code_session_resume", &["folder"]),
    ("code_session_name", &[]),
    ("code_session_release", &[]),
    ("code_session_runs", &[]),
    ("code_session_title", &[]),
    ("code_attach_window", &[]),
    ("code_attach_wide", &[]),
    ("code_file_find", &["name"]),
    ("code_session_picture", &[]),
];

fn label_key(op: &Op, args: &Map<String, Value>) -> String {
    if op.name == "open" && args.contains_key("url") {
        return String::from("activity.open.url");
    }
    // `code_setup` has no Ask, so this line is the person's only trace of what was done to their coding program (rule 114): one wording for each act.
    if let ("code_setup", Some(act @ ("look" | "enable" | "disable" | "sign_in"))) = (op.name, args.get("do").and_then(Value::as_str)) {
        return format!("activity.code_setup.{act}");
    }
    format!("activity.{}", op.name)
}

/// A call's label: what was asked, in the person's words, built from the op's allowed arguments and `app`, the target's name as the system
/// shows it. Masked as a result is, so a title can't carry a code or a card number into the log.
pub fn label(op: &Op, args: &Map<String, Value>, app: &str) -> String {
    let allowed = LABEL_ARGS.iter().find(|(name, _)| *name == op.name).map_or(&[][..], |(_, allowed)| *allowed);
    let arg = |name: &str| if allowed.contains(&name) { args.get(name) } else { None };
    let text = |name: &str| arg(name).and_then(Value::as_str);
    let last_segment = |name: &str| text(name).and_then(|path| path.rsplit('/').next()).unwrap_or_default().to_owned();
    let to = match arg("to") {
        Some(Value::Array(addresses)) => addresses.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "),
        _ => text("to").or_else(|| text("chat")).or_else(|| text("phone")).unwrap_or_default().to_owned(),
    };
    let count = if op.name == "type" { args.get("text").and_then(Value::as_str).map_or(0, |typed| typed.chars().count()) } else { 0 };
    let values = [
        ("app", app.to_owned()),
        ("count", count.to_string()),
        ("keys", text("keys").unwrap_or_default().to_owned()),
        ("path", text("path").unwrap_or_default().to_owned()),
        ("host", text("url").and_then(ops::url_host).unwrap_or_default()),
        ("title", text("title").unwrap_or_default().to_owned()),
        ("to", to),
        (
            "name",
            if matches!(op.name, "contacts_find" | "software_check" | "software_install" | "code_file_find") {
                text("name").unwrap_or_default().to_owned()
            } else {
                last_segment(match op.name {
                    "files_move" => "from",
                    "code_start" | "code_run" | "code_session_fork" | "code_session_resume" | "obsidian_search" => "folder",
                    _ => "path",
                })
            },
        ),
    ];
    let values: Vec<(&str, &str)> = values.iter().map(|(name, value)| (*name, value.as_str())).collect();
    redact::mask(&copy::fill(&label_key(op, args), &values))
}

/// What the host records about a call. The log builds the entry's label itself, so nothing but an op's allowed arguments reaches it.
#[derive(Clone, Copy, Debug)]
pub struct Record<'a> {
    pub call_id: &'a str,
    pub work: &'a str,
    /// The app's bundle id or the folder's path; empty for `status`.
    pub target: &'a str,
    /// The op, or `None` for one this host doesn't run, whose name came from the wire and isn't kept.
    pub op: Option<&'static Op>,
    /// The call's arguments as they came: a label draws on them only when they check.
    pub args: &'a Value,
    /// The target's name as the system shows it.
    pub app: &'a str,
    pub outcome: Outcome,
    pub code: Option<Code>,
    pub ms: u64,
}

/// One entry of the log, as a read returns it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub seq: u64,
    pub at: u64,
    pub call_id: String,
    pub work: String,
    pub target: String,
    pub op: String,
    pub outcome: Outcome,
    /// The code's name; a code a later version adds reads as it was written.
    pub code: Option<String>,
    pub ms: u64,
    pub label: String,
}

fn clipped(text: &str) -> String {
    text.chars().take(MAX_ID).collect()
}

// An op this host doesn't run, or arguments that don't check, give a label with no text from the call at all.
fn label_of(record: &Record<'_>) -> String {
    match record.op.map(|op| ops::check_args(op.name, record.args)) {
        Some(Ok((op, args))) => label(op, args, record.app),
        Some(Err(_)) => copy::fill("activity.invalid", &[]),
        None => copy::fill("activity.unsupported", &[]),
    }
}

fn line_of(seq: u64, at: u64, record: &Record<'_>) -> String {
    let entry = json!({
        "seq": seq,
        "at": at,
        "callId": clipped(record.call_id),
        "work": clipped(record.work),
        "target": record.target,
        "op": record.op.map_or("", |op| op.name),
        "outcome": record.outcome.token(),
        "code": record.code.map(Code::name),
        "ms": record.ms,
        "label": label_of(record),
    });
    format!("{entry}\n")
}

// A line that isn't a whole entry, such as one cut off when the app stopped mid-write, is skipped.
fn entry_of(line: &str) -> Option<Entry> {
    let value: Value = serde_json::from_str(line).ok()?;
    let members = super::policy::exact_members(&value, &["seq", "at", "callId", "work", "target", "op", "outcome", "code", "ms", "label"])?;
    let text = |name: &str| members.get(name).and_then(Value::as_str).map(String::from);
    Some(Entry {
        seq: members.get("seq")?.as_u64()?,
        at: members.get("at")?.as_u64()?,
        call_id: text("callId")?,
        work: text("work")?,
        target: text("target")?,
        op: text("op")?,
        outcome: Outcome::from_token(members.get("outcome")?.as_str()?)?,
        code: match members.get("code")? {
            Value::Null => None,
            Value::String(code) => Some(code.clone()),
            _ => return None,
        },
        ms: members.get("ms")?.as_u64()?,
        label: text("label")?,
    })
}

fn entries(path: &Path) -> io::Result<(Vec<Entry>, bool)> {
    match fs::read(path) {
        Ok(bytes) => {
            let whole = bytes.last().is_none_or(|last| *last == b'\n');
            let text = String::from_utf8_lossy(&bytes);
            Ok((text.lines().filter_map(entry_of).collect(), whole))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok((Vec::new(), true)),
        Err(error) => Err(error),
    }
}

fn append_to(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.append(true).create(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

/// The log in one folder, which the caller makes and passes in.
#[derive(Debug)]
pub struct ActivityLog {
    dir: PathBuf,
    max_bytes: u64,
    keep_ms: u64,
    next_seq: u64,
    size: u64,
    first_at: Option<u64>,
    older_last_at: Option<u64>,
    torn: bool,
}

impl ActivityLog {
    /// Opens the log in `dir`, reading where its numbering and its files stand.
    pub fn open(dir: &Path) -> io::Result<Self> {
        Self::with_limits(dir, MAX_BYTES, KEEP_MS)
    }

    fn with_limits(dir: &Path, max_bytes: u64, keep_ms: u64) -> io::Result<Self> {
        let (current, whole) = entries(&dir.join(FILE))?;
        let (older, _) = entries(&dir.join(OLDER))?;
        let size = match fs::metadata(dir.join(FILE)) {
            Ok(metadata) => metadata.len(),
            Err(error) if error.kind() == io::ErrorKind::NotFound => 0,
            Err(error) => return Err(error),
        };
        let next_seq = current.iter().chain(&older).map(|entry| entry.seq).max().map_or(1, |seq| seq.saturating_add(1));
        Ok(Self {
            dir: dir.to_path_buf(),
            max_bytes,
            keep_ms,
            next_seq,
            size,
            first_at: current.first().map(|entry| entry.at),
            older_last_at: older.iter().map(|entry| entry.at).max(),
            torn: !whole,
        })
    }

    /// Appends one entry at `now`, rotating first when the log is full or its oldest entry is past keeping. Gives the entry's number.
    pub fn append(&mut self, record: &Record<'_>, now: u64) -> io::Result<u64> {
        let seq = self.next_seq;
        let line = line_of(seq, now, record);
        let stale = self.first_at.is_some_and(|first| now.saturating_sub(first) >= self.keep_ms);
        if self.size > 0 && (self.size.saturating_add(line.len() as u64) > self.max_bytes || stale) {
            self.rotate()?;
        }
        if self.older_last_at.is_some_and(|last| now.saturating_sub(last) >= self.keep_ms) {
            remove_if_there(&self.dir.join(OLDER))?;
            self.older_last_at = None;
        }
        let mut file = append_to(&self.dir.join(FILE))?;
        // A line cut off by a crash stays alone on its line, and is skipped when read.
        let line = if self.torn { format!("\n{line}") } else { line };
        file.write_all(line.as_bytes())?;
        self.torn = false;
        self.size = self.size.saturating_add(line.len() as u64);
        self.first_at.get_or_insert(now);
        self.next_seq = seq.saturating_add(1);
        Ok(seq)
    }

    /// Whether an entry could be added now: the log's file opens for adding to, and is made when it isn't there yet.
    pub fn writable(&self) -> bool {
        append_to(&self.dir.join(FILE)).is_ok()
    }

    fn rotate(&mut self) -> io::Result<()> {
        let (current, _) = entries(&self.dir.join(FILE))?;
        fs::rename(self.dir.join(FILE), self.dir.join(OLDER))?;
        self.older_last_at = current.iter().map(|entry| entry.at).max();
        self.size = 0;
        self.first_at = None;
        self.torn = false;
        Ok(())
    }

    /// Up to `limit` entries (at most `MAX_READ`) numbered below `before`, newest first, leaving out those past keeping at `now`.
    pub fn read(&self, before: Option<u64>, limit: usize, now: u64) -> io::Result<Vec<Entry>> {
        let (mut all, _) = entries(&self.dir.join(OLDER))?;
        all.extend(entries(&self.dir.join(FILE))?.0);
        all.retain(|entry| before.is_none_or(|before| entry.seq < before) && now.saturating_sub(entry.at) < self.keep_ms);
        all.sort_by_key(|entry| std::cmp::Reverse(entry.seq));
        all.truncate(limit.min(MAX_READ));
        Ok(all)
    }
}

fn remove_if_there(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// The copy keys this module shows, with the placeholders it fills in each.
#[cfg(test)]
pub(crate) fn copy_keys() -> Vec<(String, Vec<&'static str>)> {
    let all = vec!["app", "count", "keys", "path", "host", "title", "to", "name"];
    let mut keys: Vec<(String, Vec<&'static str>)> = ops::OPS.iter().map(|op| (format!("activity.{}", op.name), all.clone())).collect();
    keys.push((String::from("activity.open.url"), all));
    keys.extend(["look", "enable", "disable", "sign_in"].map(|act| (format!("activity.code_setup.{act}"), Vec::new())));
    keys.push((String::from("activity.unsupported"), Vec::new()));
    keys.push((String::from("activity.invalid"), Vec::new()));
    keys.extend(OUTCOME_KEYS.iter().map(|key| (String::from(*key), Vec::new())));
    keys
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::sync::LazyLock;

    use serde_json::{Value, json};

    use super::{ActivityLog, FILE, LABEL_ARGS, OLDER, Outcome, Record, label};
    use crate::hands::ops::{Code, OPS, find};
    use crate::hands::policy::Grant;
    use crate::hands::testing::TempDir;
    use crate::hands::vectors::sample_args;

    static ADD: LazyLock<Value> = LazyLock::new(|| json!({"title": "Groceries", "text": "eggs"}));

    fn record(n: u64) -> Record<'static> {
        Record {
            call_id: "call-1",
            work: "work-1",
            target: "com.apple.Notes",
            op: find("notes_add"),
            args: &ADD,
            app: "Notes",
            outcome: Outcome::ran(Grant::Policy),
            code: None,
            ms: n % 10,
        }
    }

    #[test]
    fn append_only_and_rotates() {
        let dir = TempDir::new("activity-rotates");
        let line = super::line_of(1, 1001, &record(1)).len() as u64;
        let mut log = ActivityLog::with_limits(dir.path(), line * 3, super::KEEP_MS).expect("a log");
        let mut before = Vec::new();
        for n in 1..=3 {
            assert_eq!(log.append(&record(n), 1000 + n).expect("an entry"), n);
            let now = fs::read(dir.path().join(FILE)).expect("the log");
            assert!(now.starts_with(&before), "only ever appended to");
            before = now;
        }
        assert!(!dir.path().join(OLDER).exists());
        log.append(&record(4), 1004).expect("an entry");
        assert_eq!(fs::read(dir.path().join(OLDER)).expect("the older log"), before, "the full log moved whole");
        for n in 5..=7 {
            log.append(&record(n), 1000 + n).expect("an entry");
        }
        let seqs: Vec<u64> = log.read(None, 100, 2000).expect("a read").iter().map(|entry| entry.seq).collect();
        assert_eq!(seqs, [7, 6, 5, 4], "the oldest file was dropped at the second rotation");
        assert_eq!(log.read(Some(6), 1, 2000).expect("a read")[0].seq, 5, "a cursor reads on from where it stopped");
        assert_eq!(log.read(Some(6), 1000, 2000).expect("a read").len(), 2);
        let reopened = ActivityLog::with_limits(dir.path(), line * 3, super::KEEP_MS).expect("the log again");
        assert_eq!(reopened.next_seq, 8, "numbering carries on after a restart");
    }

    #[test]
    fn says_whether_an_entry_could_be_added() {
        let dir = TempDir::new("activity-writable");
        let log = ActivityLog::open(dir.path()).expect("a log");
        assert!(log.writable());
        assert!(log.read(None, 10, 100).expect("a read").is_empty(), "asking adds no entry");
        fs::remove_file(dir.path().join(FILE)).expect("the empty log");
        fs::create_dir(dir.path().join(FILE)).expect("a folder in the log's place");
        assert!(!log.writable());
        assert!(ActivityLog::open(dir.path()).is_err());
    }

    #[test]
    fn entries_past_keeping_are_dropped() {
        let dir = TempDir::new("activity-keeps");
        let mut log = ActivityLog::with_limits(dir.path(), u64::MAX, 1000).expect("a log");
        log.append(&record(1), 0).expect("an entry");
        log.append(&record(2), 500).expect("an entry");
        assert_eq!(log.read(None, 10, 999).expect("a read").len(), 2);
        assert_eq!(log.read(None, 10, 1000).expect("a read").len(), 1);
        log.append(&record(3), 1000).expect("an entry");
        assert!(dir.path().join(OLDER).exists(), "a log whose first entry is past keeping rotates");
        log.append(&record(4), 2500).expect("an entry");
        assert!(!dir.path().join(OLDER).exists(), "an older log past keeping is removed");
        assert_eq!(log.read(None, 10, 2500).expect("a read").iter().map(|entry| entry.seq).collect::<Vec<_>>(), [4]);
    }

    #[test]
    fn torn_last_line_skipped() {
        let dir = TempDir::new("activity-torn");
        let whole = super::line_of(1, 10, &record(1)) + &super::line_of(2, 20, &record(2));
        fs::write(dir.path().join(FILE), format!("{whole}{{\"seq\":3,\"at\":30,\"callId\":\"cal")).expect("a log cut off mid-line");
        let mut log = ActivityLog::open(dir.path()).expect("a log");
        assert_eq!(log.read(None, 10, 100).expect("a read").len(), 2);
        assert_eq!(log.append(&record(3), 40).expect("an entry"), 3);
        let seqs: Vec<u64> = log.read(None, 10, 100).expect("a read").iter().map(|entry| entry.seq).collect();
        assert_eq!(seqs, [3, 2, 1]);
        let text = fs::read_to_string(dir.path().join(FILE)).expect("the log");
        assert!(text.ends_with('\n') && text.lines().count() == 4);
        fs::write(dir.path().join(FILE), "not json\n{\"seq\":\"1\"}\n").expect("a broken log");
        assert!(ActivityLog::open(dir.path()).expect("a log").read(None, 10, 100).expect("a read").is_empty());
    }

    // `code_setup` has no Ask, so its log line says which act was done (rule 114).
    #[test]
    fn a_setup_is_logged_with_its_own_words_for_each_act() {
        let op = super::ops::find("code_setup").expect("the op");
        let said = |act: &str| label(op, json!({ "do": act }).as_object().expect("arguments"), "");
        let words = ["look", "enable", "disable", "sign_in"].map(said);
        assert_eq!(
            words,
            ["Check how Sylo is set up in Claude Code", "Set up Sylo in Claude Code", "Take Sylo out of Claude Code", "Open Claude Code's sign-in"]
        );
        assert_eq!(said("anything else"), "Change how Sylo works with Claude Code");
    }

    #[test]
    fn labels_never_include_bodies() {
        const MARKER: &str = "MARKERzzz";
        for op in &OPS {
            let mut args = sample_args(op.name);
            let allowed = LABEL_ARGS.iter().find(|(name, _)| *name == op.name).expect("a row for every op").1;
            for (name, value) in args.as_object_mut().expect("arguments") {
                if allowed.contains(&name.as_str()) {
                    continue;
                }
                match value {
                    Value::String(text) => *text = format!("{MARKER} {text}"),
                    Value::Array(items) => items.iter_mut().for_each(|item| *item = Value::String(String::from(MARKER))),
                    _ => {}
                }
            }
            let shown = label(op, args.as_object().expect("arguments"), "Notes");
            assert!(!shown.contains(MARKER), "{}: {shown}", op.name);
            assert!(!shown.contains('{'), "{}: every placeholder filled in {shown}", op.name);
        }
        let notes_add = find("notes_add").expect("notes_add");
        let args = serde_json::json!({"title": "Groceries", "text": "eggs, oat milk, and the door code 4821"});
        assert_eq!(label(notes_add, args.as_object().expect("arguments"), "Notes"), "Add the note “Groceries”");
        let typed = serde_json::json!({"app": "Notes", "text": "my password is hunter2"});
        assert_eq!(label(find("type").expect("type"), typed.as_object().expect("arguments"), "Notes"), "Type 22 characters in Notes");
        let send = serde_json::json!({"to": "+351912345678", "text": "the PIN is 4821"});
        assert_eq!(
            label(find("messages_send").expect("messages_send"), send.as_object().expect("arguments"), "Messages"),
            "Send a message to +351912345678 in Messages"
        );
        let open = serde_json::json!({"url": "https://Example.com:8443/reset?token=abcdef"});
        assert_eq!(label(find("open").expect("open"), open.as_object().expect("arguments"), "Safari"), "Open example.com in Safari");
        let titled = serde_json::json!({"title": "Card 4111 1111 1111 1111", "text": "x"});
        assert_eq!(label(notes_add, titled.as_object().expect("arguments"), "Notes"), "Add the note “Card [card number]”");
        let moved = serde_json::json!({"from": "~/Sylo/plan.txt", "to": "~/Documents/plan-final.txt"});
        assert_eq!(label(find("files_move").expect("files_move"), moved.as_object().expect("arguments"), ""), "Move plan.txt");
        // A file handed out is logged by its name as written, never the site it goes to or a byte of it.
        let bytes = serde_json::json!({"path": "~/Downloads/brief.pdf", "part": 3, "to": "example.com"});
        assert_eq!(label(find("files_read_bytes").expect("files_read_bytes"), bytes.as_object().expect("arguments"), ""), "Read brief.pdf to attach it");
        // A file shown from a coding folder is logged by its name as written, never the run or session it came from or a byte of it.
        let shown = serde_json::json!({"session": "0b6f1c9e-4f5a-4e3b-9a52-3f7d2a6c8e10", "path": "~/proj/docs/plan.md", "part": 2});
        assert_eq!(label(find("code_file_read").expect("code_file_read"), shown.as_object().expect("arguments"), ""), "Show plan.md from a Claude Code folder");
    }

    #[test]
    fn a_refused_call_s_entry_holds_no_text_from_the_call() {
        let dir = TempDir::new("activity-refused");
        let mut log = ActivityLog::open(dir.path()).expect("a log");
        let long = json!({"title": "x".repeat(300), "text": "the body"});
        let refused = Record { args: &long, outcome: Outcome::ended(Code::InvalidArgs, false), code: Some(Code::InvalidArgs), ..record(1) };
        log.append(&refused, 10).expect("an entry");
        let unknown = json!({"script": "rm -rf ~"});
        let unsupported = Record { op: None, args: &unknown, outcome: Outcome::ended(Code::Unsupported, false), code: Some(Code::Unsupported), ..record(2) };
        log.append(&unsupported, 20).expect("an entry");
        let entries = log.read(None, 10, 30).expect("a read");
        assert_eq!(
            (entries[0].op.as_str(), entries[0].label.as_str(), entries[0].code.as_deref()),
            ("", "Ask for something this device doesn't do", Some("unsupported"))
        );
        assert_eq!((entries[1].op.as_str(), entries[1].label.as_str()), ("notes_add", "Ask for something this device couldn't read"));
        let text = fs::read_to_string(dir.path().join(FILE)).expect("the log");
        assert!(!text.contains("xxx") && !text.contains("the body") && !text.contains("rm -rf"), "{text}");
    }

    #[test]
    fn outcomes_in_the_panel_s_words() {
        assert_eq!(Outcome::ran(Grant::Asked).words(), "you allowed");
        assert_eq!(Outcome::ran(Grant::Task).words(), "allowed");
        assert_eq!(Outcome::ended(Code::Declined, false).words(), "you said no");
        assert_eq!(Outcome::ended(Code::AskExpired, false).words(), "didn't answer");
        assert_eq!(Outcome::ended(Code::ProtectedApp, false).words(), "not allowed");
        assert_eq!(Outcome::ended(Code::PersonActive, true).words(), "failed");
        assert_eq!(Outcome::ended(Code::Paused, true), Outcome::Stopped);
        // A call held for the person's word in the chat is waiting, not refused (rule 26.13).
        assert_eq!(Outcome::ended(Code::Held, false), Outcome::Held);
        assert_eq!(Outcome::Held.words(), "waiting for you");
        assert_eq!(Outcome::Held.token(), "held");
    }
}
