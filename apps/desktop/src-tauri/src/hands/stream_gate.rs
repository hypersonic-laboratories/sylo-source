//! The data plane's read check (device-host rule 120, change `host-sessions-are-claudes`): the one a read of a session goes through, called directly at each
//! `data_open` and never widened by what a frame says. A session is admitted and located by the resolver `code_session_read` uses (`Watcher::locate`): every
//! folder of the program, a session with no live record, Remote on and the host not paused, and nothing macOS guards without Full Disk Access. The person's
//! folder settings bound what the model reads and writes (`code_session_read`, the send guard), never what the person reads on their own device, and a run of
//! this host is a session like any other. A session this host just started, before its transcript exists, is admitted as `starting`. A file a block names
//! by `path:` is judged as `code_file_read` judges it (rule 116), any file on the computer included.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use super::code::RunState;
use super::code::sessions::{Exclude, Resolved, Scope, SessionError, Watcher};
use super::code::stream::registry::Entry;
use super::code::stream::streams::{Admitted, Gate, MAX_LIST_ROWS, STARTING};
use super::harness::Harness;
use super::ops::Code;
use super::paths;
use super::policy::Policy;
use super::upload_bytes::{self, Uploads};

/// A list whose inputs a stat-only look says are unchanged is still read again this often: what passes with time (a run going quiet) leaves no file change.
const LIST_IDLE_MS: u64 = 30_000;

/// What the gate reads of the host, as closures: the settings as they are now (none while unlinked or paused), whether Full Disk Access is held and the
/// app's own folders.
pub struct ReadGate {
    pub watcher: Arc<Watcher>,
    pub harness: Arc<Harness>,
    pub home: String,
    pub settings: Arc<dyn Fn() -> Option<Policy> + Send + Sync>,
    pub full_disk: Arc<dyn Fn() -> bool + Send + Sync>,
    pub own: Arc<dyn Fn() -> Vec<PathBuf> + Send + Sync>,
    pub now: Arc<dyn Fn() -> u64 + Send + Sync>,
    pub uploads: Uploads,
    /// The last list of sessions and when it was read.
    pub listed: Mutex<Option<(u64, u64, Vec<Entry>)>>,
}

impl ReadGate {
    // The person's own devices read every folder: no setting of a folder is asked here (it is the model's bound, not the person's), and nothing is filtered by one.
    #[allow(clippy::unused_self)]
    fn holds(&self, _settings: &Policy, _folder: &str) -> bool {
        true
    }

    fn with_scope<T>(&self, settings: &Policy, then: impl FnOnce(Scope<'_>) -> T) -> T {
        let full_disk = (self.full_disk)();
        let unread = |path: &str| paths::unread_by_person(path, &self.home, full_disk);
        let holds = |folder: &str| self.holds(settings, folder);
        then(Scope { unread: &unread, holds: &holds, others: settings.remote })
    }

    // The folders a session works in, as the read of it gives them: none for a session the settings do not put within reach.
    fn folders(&self, settings: &Policy, session: &str) -> Result<Vec<String>, SessionError> {
        let holds = |folder: &str| self.holds(settings, folder);
        self.with_scope(settings, |scope| self.watcher.folders_in(session, scope, &holds, &Exclude::default(), (self.now)()))
    }

    // Where a session is read from, as `code_session_read` finds it.
    fn resolve(&self, settings: &Policy, session: &str, task: Option<&str>) -> Result<Resolved, &'static str> {
        let exclude = Exclude::default();
        let now = (self.now)();
        match self.with_scope(settings, |scope| self.watcher.locate(session, scope, &exclude, task, now)) {
            Ok(found) => Ok(found),
            Err(SessionError::NotFound) => Err(self.why_not(settings, session, task, &exclude, now)),
            Err(_) => Err("failed"),
        }
    }

    // Why a session is not read: it is the person's own and not within reach (a folder the settings do not allow, or one macOS guards), or it is none of
    // the host's, or it is a session of theirs with no such task.
    fn why_not(&self, settings: &Policy, session: &str, task: Option<&str>, exclude: &Exclude, now: u64) -> &'static str {
        if task.is_some() && self.with_scope(settings, |scope| self.watcher.locate(session, scope, exclude, None, now)).is_ok() {
            return "not_found";
        }
        let full_disk = (self.full_disk)();
        let unread = |path: &str| paths::unread_by_person(path, &self.home, full_disk);
        if let Some(folder) = self.watcher.folder_of(session, &unread, settings.remote, exclude, now) {
            // A folder whose transcript the program has not written yet (a session just started: its registry record comes first) is a read to make again.
            let _ = folder;
            "failed"
        } else if self.watcher.unread_folder_of(session, &unread, settings.remote, exclude).is_some() {
            "denied"
        } else {
            "not_found"
        }
    }

    // Whether a run of this host that is still going writes the session: its program is alive, so the session is not over, whatever its registry record can
    // prove of the process.
    fn in_live_run(&self, session: &str) -> bool {
        self.harness.run_of_session(session).is_some_and(|run| run.running)
    }

    // A session the registry reads as ended is idle, not ended, while a live run of this host writes it.
    fn judged(&self, session: &str, state: RunState) -> RunState {
        if state == RunState::Ended && self.in_live_run(session) { RunState::Waiting } else { state }
    }

    // The transcript a session this host started will be written to, before it is: the program's folder (the default one, or the one the run was given) and the
    // project folder of the run's working folder. A session no run of this host names has none.
    fn expected(&self, session: &str) -> Option<PathBuf> {
        let run = self.harness.run_of_session(session)?;
        let config = run.config.map_or_else(|| PathBuf::from(&self.home).join(".claude"), PathBuf::from);
        Some(config.join("projects").join(super::code::stream::registry::slug(&run.folder)).join(format!("{session}.jsonl")))
    }

    fn settings(&self) -> Result<Policy, &'static str> {
        // Paused, unlinked or Remote off: nothing is read.
        (self.settings)().filter(|settings| !settings.paused && settings.remote).ok_or("denied")
    }
}

/// The plane's word for where a session is.
const fn state_word(state: RunState) -> &'static str {
    match state {
        RunState::Running => "working",
        RunState::Asking | RunState::NeedsComputer => "needs_you",
        RunState::Waiting => "idle",
        RunState::Ended => "ended",
    }
}

/// The status a registry record would carry for a state, for a row of the list.
const fn status_of(state: RunState) -> &'static str {
    match state {
        RunState::Running => "busy",
        RunState::Asking | RunState::NeedsComputer => "waiting",
        RunState::Waiting => "idle",
        RunState::Ended => "ended",
    }
}

const fn refusal(code: Code) -> &'static str {
    match code {
        Code::OutsideFolders => "outside_folders",
        Code::TooLarge => "too_large",
        Code::NotFound => "not_found",
        Code::Locked => "locked",
        Code::Failed | Code::Cancelled => "failed",
        _ => "denied",
    }
}

/// The one whole-file read of a preview that may be under way on this host.
static WHOLE_READING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

struct WholeRead;

impl WholeRead {
    fn take() -> Option<Self> {
        WHOLE_READING.compare_exchange(false, true, std::sync::atomic::Ordering::AcqRel, std::sync::atomic::Ordering::Acquire).ok().map(|_| Self)
    }
}

impl Drop for WholeRead {
    fn drop(&mut self) {
        WHOLE_READING.store(false, std::sync::atomic::Ordering::Release);
    }
}

/// The media type of what the judge handed out: a picture or a PDF by its first bytes, and any other UTF-8 is words (the judge hands out nothing else
/// that is not a document, and a document is not UTF-8). A video or a piece of audio is the empty type: the blob's answer then names none (the wire's types are closed, and the
/// device draws a video by its name), which an older device reads as it reads any answer that names none.
fn media_of(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        [b'%', b'P', b'D', b'F', ..] => Some("application/pdf"),
        [0, 0, _, _, b'f', b't', b'y', b'p', ..] | [0x1a, 0x45, 0xdf, 0xa3, ..] => Some(""),
        // audio is the empty type too (a WAV, MP3, AAC, Ogg or FLAC; an M4A is the `ftyp` above)
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'A', b'V', b'E', ..]
        | [b'I', b'D', b'3', ..]
        | [b'O', b'g', b'g', b'S', ..]
        | [b'f', b'L', b'a', b'C', ..] => Some(""),
        [0xff, second, ..] if second & 0xe0 == 0xe0 => Some(""),
        _ if std::str::from_utf8(bytes).is_ok() => Some("text/plain"),
        _ => None,
    }
}

impl Gate for ReadGate {
    fn admit(&self, session: &str, task: Option<&str>) -> Result<Admitted, &'static str> {
        let settings = self.settings()?;
        let found = match self.resolve(&settings, session, task) {
            Ok(found) => found,
            // A session this host started whose transcript the program has not written yet is `starting`, never `not_found` or a refused folder.
            Err(_) if task.is_none() && self.expected(session).is_some() && self.in_live_run(session) => {
                let path = self.expected(session).ok_or("not_found")?;
                return Ok(Admitted { path, codex: false, title: String::new(), state: STARTING.to_owned(), model: None });
            }
            Err(no) => return Err(no),
        };
        let now = (self.now)();
        let exclude = Exclude::default();
        let title = self.watcher.title(session, &found.folder);
        let model = self.with_scope(&settings, |scope| self.watcher.model(session, scope, &exclude, now)).ok().flatten();
        let title = if title.is_empty() { if found.name.is_empty() { found.folder.clone() } else { found.name.clone() } } else { title };
        Ok(Admitted { path: found.path, codex: false, title, state: state_word(self.judged(session, found.state)).to_owned(), model })
    }

    fn serving(&self) -> bool {
        self.settings().is_ok()
    }

    fn open(&self, path: &std::path::Path) -> std::io::Result<std::fs::File> {
        self.watcher.open_located(path)
    }

    // `code_session_attach`'s opening checks, made once for an `attach_put` (device-host change `host-attach-put`). The data plane serves the person's own devices alone (the
    // origin is theirs), a pause or Remote off is `denied` as it is for every read, and a session outside the approved folder is `outside_folders`.
    fn attach_check(&self, session: &str, folder: &str) -> Result<String, &'static str> {
        let settings = self.settings()?;
        let (now, full_disk) = ((self.now)(), (self.full_disk)());
        let unread = |path: &str| paths::unread_by_person(path, &self.home, full_disk);
        let approved = paths::resolve(folder, std::path::Path::new(&self.home)).map_err(|_| "outside_folders")?;
        // A session a run of this host writes is the person's to attach to, as it is to type to.
        let own = self.harness.own_run_of(session).map(|own| own.folder);
        // `locate` first: it learns the program's other config folders, which `folder_of` alone does not, and a session with a record and no transcript yet is `folder_of`'s.
        let located = || {
            let exclude = Exclude::default();
            let found = self.with_scope(&settings, |scope| self.watcher.locate(session, scope, &exclude, None, now)).ok().map(|resolved| resolved.folder);
            found.or_else(|| self.watcher.folder_of(session, &unread, settings.remote, &exclude, now))
        };
        let found = match own.or_else(located) {
            Some(found) if paths::is_canonical(&approved) && paths::within(&found, &approved) => found,
            Some(_) => return Err("outside_folders"),
            None => return Err("not_found"),
        };
        if self.watcher.keeper().is_none() {
            return Err("unsupported");
        }
        Ok(found)
    }

    fn permits(&self, session: &str, task: Option<&str>) -> bool {
        self.settings().is_ok_and(|settings| {
            self.resolve(&settings, session, task).is_ok() || (task.is_none() && self.in_live_run(session) && self.expected(session).is_some())
        })
    }

    fn state_of(&self, session: &str) -> Option<String> {
        let settings = self.settings().ok()?;
        let exclude = Exclude::default();
        let now = (self.now)();
        let state = self.with_scope(&settings, |scope| self.watcher.state_of(session, scope, &exclude, now));
        Some(state_word(self.judged(session, state)).to_owned())
    }

    fn listing(&self) -> Option<Vec<Entry>> {
        let settings = self.settings().ok()?;
        let now = (self.now)();
        let mut kept = self.listed.lock().unwrap_or_else(PoisonError::into_inner);
        // Read again only when a stat-only look at what the list reads has changed, and at the longest every `LIST_IDLE_MS`; judged again against the settings
        // as they are now, so a folder set to Deny is gone from it at once. The look is taken before the read, so a change made during it is read again.
        let of = |entries: &[Entry]| -> Vec<(String, String)> { entries.iter().map(|entry| (entry.session.clone(), entry.cwd.clone())).collect() };
        let stamp_of = |tracked: &[(String, String)]| {
            let tracked: Vec<(&str, &str)> = tracked.iter().map(|(session, folder)| (session.as_str(), folder.as_str())).collect();
            self.watcher.list_stamp(settings.remote, &tracked)
        };
        let tracked = kept.as_ref().map_or_else(Vec::new, |(_, _, entries)| of(entries));
        let stamp = stamp_of(&tracked);
        if let Some((at, was, entries)) = kept.as_ref()
            && now.saturating_sub(*at) < LIST_IDLE_MS
            && *was == stamp
        {
            return Some(entries.iter().filter(|entry| self.holds(&settings, &entry.cwd)).cloned().collect());
        }
        let rows = self.with_scope(&settings, |scope| self.watcher.list_all(scope, None, &Exclude::default(), now, MAX_LIST_ROWS));
        let entries: Vec<Entry> = rows
            .into_iter()
            .filter(|row| row.readable)
            .map(|row| Entry {
                writer: if self.in_live_run(&row.info.session) {
                    "host"
                } else if row.deliver {
                    "peer"
                } else {
                    ""
                }
                .to_owned(),
                session: row.info.session,
                cwd: row.info.folder,
                name: row.title,
                status: status_of(row.info.state).to_owned(),
                pid: row.info.pid,
                started_ms: row.info.started_ms,
                updated_ms: row.info.last_ms,
            })
            .collect();
        // The look taken before the read stands when the sessions it tracked are the ones listed; else it is taken again, so the next one is not a change.
        let after = of(&entries);
        let stamp = if after == tracked { stamp } else { stamp_of(&after) };
        *kept = Some((now, stamp, entries.clone()));
        Some(entries)
    }

    fn listable(&self, entry: &Entry) -> bool {
        (self.settings)().is_some_and(|settings| !settings.paused && settings.remote && self.holds(&settings, &entry.cwd))
    }

    fn session_folders(&self, session: &str) -> Vec<String> {
        self.settings().ok().and_then(|settings| self.folders(&settings, session).ok()).unwrap_or_default()
    }

    fn open_path(&self, session: &str, path: &str) -> Result<(Vec<u8>, String), &'static str> {
        let settings = (self.settings)().filter(|settings| !settings.paused && settings.remote).ok_or("denied")?;
        let folders = self.folders(&settings, session).map_err(|_| "outside_folders")?;
        // a whole file of up to 64 MiB is held in memory several times over while it is judged and cut: one at a time, so a few opens cannot add up
        let _reading = WholeRead::take().ok_or("busy")?;
        let path = match path.strip_prefix("~/") {
            Some(rest) => format!("{}/{rest}", self.home.trim_end_matches('/')),
            None => path.to_owned(),
        };
        let now = (self.now)();
        let mut own = (self.own)();
        own.shrink_to_fit();
        let place = upload_bytes::Place { home: &self.home, full_disk: (self.full_disk)(), own: &own };
        let stop = || false;
        let judged = match upload_bytes::judge_in_whole(&path, &place, &folders, &stop) {
            // Any file on the computer, for the person's own device (rule 116, item 1c).
            Err(no) if no == upload_bytes::OUTSIDE_FOLDERS => {
                let real = upload_bytes::anywhere_file(&path, &place).map_err(|no| refusal(no.code))?;
                if upload_bytes::denied_to_look(&settings, &real) {
                    return Err("outside_folders");
                }
                upload_bytes::judge_named_whole(&path, &place, &folders, &real, &stop)
            }
            other => other,
        }
        .map_err(|no| refusal(no.code))?;
        let work = format!("stream:{session}");
        self.uploads.hold(&work, &path, judged, now);
        let mut out = Vec::new();
        let mut part = 1;
        loop {
            let read = self.uploads.read(&work, &path, part, now).map_err(|no| refusal(no.code))?;
            out.extend_from_slice(&read.bytes);
            if part >= read.parts {
                break;
            }
            part += 1;
        }
        let media = media_of(&out).ok_or("unavailable")?;
        Ok((out, media.to_owned()))
    }
}

/// The send keys of words the host wrote, as the harness keeps them.
pub struct HarnessKeys(pub Arc<Harness>);

impl super::code::stream::emit::KeyOf for HarnessKeys {
    fn key_of_words(&self, wrote: &str) -> Option<String> {
        self.0.said().key_of_words(wrote, super::code::now_ms())
    }

    fn person_wrote(&self, key: &str) -> bool {
        self.0.said().person_wrote(key, super::code::now_ms())
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::fs;
    use std::os::unix::fs::MetadataExt;
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command, Stdio};
    use std::sync::Mutex;

    use serde_json::json;

    use super::*;
    use crate::hands::policy::{self, Verdict};
    use crate::hands::testing::TempDir;

    #[test]
    fn a_video_is_handed_out_with_no_media_type_and_words_with_the_one_that_names_them() {
        assert_eq!(media_of(b"\0\0\0\x18ftypisom\0\0\x02\0"), Some(""));
        assert_eq!(media_of(b"\x1a\x45\xdf\xa3\x9fB\x86\x81"), Some(""));
        assert_eq!(media_of(b"abcdftypwords of a note"), Some("text/plain"));
        assert_eq!(media_of(b"\x89PNG\r\n"), Some("image/png"));
        assert_eq!(media_of(b"RIFF\x24\0\0\0WAVEfmt "), Some(""));
        assert_eq!(media_of(b"ID3\x04\0\0"), Some(""));
        assert_eq!(media_of(b"OggS\0\x02"), Some(""));
        assert_eq!(media_of(b"fLaC\0\0"), Some(""));
        assert_eq!(media_of(b"\xff\xfb\x90\x64"), Some(""));
        assert_eq!(media_of(b"RIFF\x16\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(media_of(b"\xc3\x28\xfd"), None);
    }

    fn id(number: u64) -> String {
        format!("00000000-0000-4000-8000-{number:012x}")
    }

    fn slug(folder: &str) -> String {
        folder.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
    }

    struct Rig {
        _dir: TempDir,
        home: String,
        work: String,
        claude: PathBuf,
        other: PathBuf,
        child: Child,
        gate: ReadGate,
        settings: std::sync::Arc<Mutex<Option<Policy>>>,
    }

    impl Drop for Rig {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    fn rig() -> Rig {
        rig_keeping(true)
    }

    fn rig_keeping(keeps: bool) -> Rig {
        let dir = TempDir::new("read-gate");
        let home = fs::canonicalize(dir.path()).expect("home").to_str().expect("utf8").to_owned();
        let work = format!("{home}/work");
        fs::create_dir_all(&work).expect("a folder");
        let claude = PathBuf::from(&home).join(".claude");
        let other = PathBuf::from(&home).join(".cfg-b");
        for config in [&claude, &other] {
            fs::create_dir_all(config.join("sessions")).expect("sessions");
            fs::create_dir_all(config.join("projects")).expect("projects");
        }
        let child = Command::new("/bin/sleep").arg("60").stdin(Stdio::null()).spawn().expect("a process of the test's own");
        let person = fs::metadata(&home).ok().map(|metadata| metadata.uid());
        let pid = child.id();
        let sighted = other.clone();
        let watcher = Watcher::new(claude.clone(), Vec::new(), person).sighting(move || vec![(pid, sighted.clone())]);
        let watcher = if keeps { watcher.keeping(PathBuf::from(&home).join("kept")) } else { watcher };
        let harness = Arc::new(Harness::open(PathBuf::from(&home).join("host")));
        let settings = Arc::new(Mutex::new(Some(Policy { remote: true, ..Policy::default() })));
        let looking = Arc::clone(&settings);
        let gate = ReadGate {
            watcher: Arc::new(watcher),
            harness,
            home: home.clone(),
            settings: Arc::new(move || looking.lock().expect("lock").clone()),
            full_disk: Arc::new(|| true),
            own: Arc::new(Vec::new),
            now: Arc::new(crate::hands::code::now_ms),
            uploads: Uploads::default(),
            listed: Mutex::default(),
        };
        Rig { _dir: dir, home, work, claude, other, child, gate, settings }
    }

    const RUN: &str = "r0123456789abcdef";

    // A run of this host, as its folder on disk has it, that writes `session` and whose program is the test's own process.
    fn started(rig: &Rig, session: String, cwd: &str, program: bool) {
        let dir = PathBuf::from(&rig.home).join("host").join(RUN);
        fs::create_dir_all(&dir).expect("a run folder");
        let token = if program { crate::hands::harness::start_token(rig.child.id()).expect("it runs") } else { String::from("t") };
        let meta = json!({"id": RUN, "session": session, "folder": cwd, "startedMs": crate::hands::code::now_ms(), "pid": rig.child.id(), "token": token});
        fs::write(dir.join("meta.json"), meta.to_string()).expect("meta");
    }

    fn transcript(config: &Path, number: u64, cwd: &str) -> PathBuf {
        let dir = config.join("projects").join(slug(cwd));
        fs::create_dir_all(&dir).expect("a project");
        let path = dir.join(format!("{}.jsonl", id(number)));
        let line = json!({"type": "user", "cwd": cwd, "timestamp": "2026-11-10T10:00:00Z", "message": {"role": "user", "content": "a zebra crossing"}});
        fs::write(&path, format!("{line}\n")).expect("a transcript");
        path
    }

    fn record(rig: &Rig, config: &Path, number: u64, cwd: &str) {
        let now = crate::hands::code::now_ms();
        let record = json!({
            "pid": rig.child.id(), "sessionId": id(number), "cwd": cwd, "startedAt": now - 60_000, "name": format!("rig-{number}"), "status": "idle",
            "updatedAt": now, "procStart": crate::hands::harness::start_token(rig.child.id()).expect("it runs"),
        });
        fs::write(config.join("sessions").join(format!("{}.json", rig.child.id())), record.to_string()).expect("a record");
    }

    #[test]
    fn a_session_under_another_folder_of_the_program_is_admitted_located_and_listed_as_a_read_finds_it() {
        let rig = rig();
        let path = transcript(&rig.other, 1, &rig.work);
        record(&rig, &rig.other, 1, &rig.work);
        let admitted = rig.gate.admit(&id(1), None).expect("admitted");
        assert_eq!(admitted.path, path);
        assert!(rig.gate.permits(&id(1), None));
        assert_eq!(rig.gate.state_of(&id(1)).as_deref(), Some("idle"));
        let listed = rig.gate.listing().expect("the gate lists");
        assert!(listed.iter().any(|entry| entry.session == id(1) && entry.cwd == rig.work), "{listed:?}");
    }

    // Rule 120 and change `host-every-session`: what the person's device lists and opens is every session of theirs, one in a hidden folder (where Sylo RS starts its
    // own) and one whose folder has been removed under it among them.
    #[test]
    fn a_session_in_a_hidden_folder_or_a_removed_one_is_listed_and_admitted() {
        let rig = rig();
        let hidden = format!("{}/.sylo3-development/claude-bridge/Auto", rig.home);
        let removed = format!("{}/work/task", rig.home);
        for (number, folder) in [(1, &hidden), (2, &removed)] {
            fs::create_dir_all(folder).expect("a folder");
            transcript(&rig.claude, number, folder);
        }
        record(&rig, &rig.claude, 2, &removed);
        fs::remove_dir_all(&removed).expect("removed");
        let listed = rig.gate.listing().expect("lists");
        for (number, folder, state) in [(1, &hidden, "ended"), (2, &removed, "idle")] {
            assert!(listed.iter().any(|entry| entry.session == id(number) && entry.cwd == *folder && entry.status == state), "{number}: {listed:?}");
            assert_eq!(rig.gate.admit(&id(number), None).expect("admitted").state, state);
        }
        // The Library is still never looked at.
        let library = format!("{}/Library/x", rig.home);
        fs::create_dir_all(&library).expect("a folder");
        transcript(&rig.claude, 3, &library);
        assert_eq!(rig.gate.admit(&id(3), None).err(), Some("denied"));
    }

    // The plane asks for the list each second; a clock the test moves stands for the minutes.
    fn clocked(rig: &mut Rig) -> std::sync::Arc<std::sync::atomic::AtomicU64> {
        let clock = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(crate::hands::code::now_ms()));
        let read = std::sync::Arc::clone(&clock);
        rig.gate.now = Arc::new(move || read.load(std::sync::atomic::Ordering::Relaxed));
        clock
    }

    #[test]
    fn an_idle_minute_of_the_planes_seconds_scans_the_sessions_twice_at_most_not_every_five_seconds() {
        let mut rig = rig();
        transcript(&rig.claude, 1, &rig.work);
        transcript(&rig.other, 2, &rig.work);
        record(&rig, &rig.other, 2, &rig.work);
        let clock = clocked(&mut rig);
        let began = std::time::Instant::now();
        for _ in 0..60 {
            let listed = rig.gate.listing().expect("lists");
            assert_eq!(listed.len(), 2, "{listed:?}");
            clock.fetch_add(1_000, std::sync::atomic::Ordering::Relaxed);
        }
        let scans = rig.gate.watcher.scans();
        eprintln!("idle minute: {scans} scans, {} ms in listing", began.elapsed().as_millis());
        // The first, and the slow refresh for what passes with time; before, one every five seconds (twelve).
        assert!(scans <= 3, "{scans} scans in an idle minute");
    }

    #[test]
    fn a_session_started_or_renamed_shows_in_the_next_second_without_waiting_for_the_slow_refresh() {
        let mut rig = rig();
        let path = transcript(&rig.claude, 1, &rig.work);
        let clock = clocked(&mut rig);
        for _ in 0..3 {
            assert_eq!(rig.gate.listing().expect("lists").len(), 1);
            clock.fetch_add(1_000, std::sync::atomic::Ordering::Relaxed);
        }
        // A coarse filesystem clock leaves the folder's modified time as it was when two writes land in one step: put it back to stand for that.
        let folder = path.parent().expect("project folder");
        let before = fs::metadata(folder).and_then(|meta| meta.modified()).expect("modified");
        transcript(&rig.claude, 2, &rig.work);
        fs::File::open(folder).and_then(|dir| dir.set_modified(before)).expect("restore the folder's time");
        let listed = rig.gate.listing().expect("lists");
        assert!(listed.iter().any(|entry| entry.session == id(2)), "a new session shows at the next look: {listed:?}");
        clock.fetch_add(1_000, std::sync::atomic::Ordering::Relaxed);
        let title = json!({"type": "custom-title", "customTitle": "Renamed on the Mac", "sessionId": id(1)});
        let mut file = fs::OpenOptions::new().append(true).open(&path).expect("open");
        std::io::Write::write_all(&mut file, format!("{title}\n").as_bytes()).expect("append");
        let listed = rig.gate.listing().expect("lists");
        let named = listed.iter().find(|entry| entry.session == id(1)).expect("listed");
        assert_eq!(named.name, "Renamed on the Mac", "a rename shows at the next look: {listed:?}");
    }

    #[test]
    fn a_session_in_the_default_folder_with_no_live_record_is_admitted_and_one_that_is_nowhere_is_not_found() {
        let rig = rig();
        let path = transcript(&rig.claude, 2, &rig.work);
        let admitted = rig.gate.admit(&id(2), None).expect("admitted");
        assert_eq!(admitted.path, path);
        assert_eq!(admitted.state, "ended");
        assert_eq!(rig.gate.admit(&id(9), None).err(), Some("not_found"));
        assert_eq!(rig.gate.admit("not-a-session", None).err(), Some("not_found"));
        assert!(rig.gate.listing().expect("lists").iter().any(|entry| entry.session == id(2)));
    }

    #[test]
    fn nothing_a_read_would_refuse_is_admitted() {
        let rig = rig();
        transcript(&rig.other, 1, &rig.work);
        record(&rig, &rig.other, 1, &rig.work);
        // The home folder itself is a place sessions are read in, though nothing is started there.
        transcript(&rig.claude, 3, &rig.home);
        assert!(rig.gate.admit(&id(3), None).is_ok());
        assert!(rig.gate.admit(&id(1), None).is_ok());
        // Remote off, then paused: nothing is read, and nothing is listed.
        *rig.settings.lock().expect("lock") = Some(Policy { remote: false, ..Policy::default() });
        assert_eq!(rig.gate.admit(&id(1), None).err(), Some("denied"));
        assert!(!rig.gate.permits(&id(1), None));
        assert!(rig.gate.listing().is_none());
        *rig.settings.lock().expect("lock") = Some(Policy { remote: true, paused: true, ..Policy::default() });
        assert_eq!(rig.gate.admit(&id(1), None).err(), Some("denied"));
        *rig.settings.lock().expect("lock") = None;
        assert_eq!(rig.gate.admit(&id(1), None).err(), Some("denied"));
    }

    // Device-host rule 120: the person's own devices read every folder, so a folder set to Deny is still listed and admitted (it bounds only the model: the same
    // folder is none the model's `Scope` holds; a `path:` read of a file outside the session's folders alone keeps a Deny folder closed, rule 116 item 1c), and Remote off or a pause still stops everything.
    #[test]
    fn data_plane_admits_without_folders_model_does_not() {
        let rig = rig();
        let path = transcript(&rig.claude, 2, &rig.work);
        assert!(rig.gate.serving());
        assert!(rig.gate.listing().expect("lists").iter().any(|entry| entry.session == id(2)));
        let mut deny = policy::FolderSetting::added(&rig.work);
        deny.see = Verdict::Deny;
        *rig.settings.lock().expect("lock") = Some(Policy { remote: true, folders: vec![deny], ..Policy::default() });
        *rig.gate.listed.lock().expect("lock") = None;
        assert!(rig.gate.listing().expect("lists").iter().any(|entry| entry.session == id(2)), "a folder set to Deny is listed for the person's own device");
        assert_eq!(rig.gate.admit(&id(2), None).expect("admitted").path, path);
        assert!(rig.gate.permits(&id(2), None));
        // the model's read of the same session, under the folders the settings put within reach, is not found
        let none = |_: &str| false;
        let unread = |_: &str| false;
        let scope = Scope { unread: &unread, holds: &none, others: true };
        assert!(
            rig.gate.watcher.locate(&id(2), scope, &Exclude::default(), None, crate::hands::code::now_ms()).is_err(),
            "the model reaches nothing no folder holds"
        );
        *rig.settings.lock().expect("lock") = Some(Policy { remote: true, paused: true, ..Policy::default() });
        assert!(!rig.gate.serving());
        *rig.settings.lock().expect("lock") = Some(Policy { remote: false, ..Policy::default() });
        assert!(!rig.gate.serving());
    }

    #[test]
    fn the_gate_opens_a_transcript_as_a_read_does_and_a_link_in_its_place_is_none() {
        let rig = rig();
        let path = transcript(&rig.claude, 2, &rig.work);
        assert!(rig.gate.open(&path).is_ok());
        let link = path.with_file_name(format!("{}.jsonl", id(7)));
        std::os::unix::fs::symlink(&path, &link).expect("a link");
        assert!(rig.gate.open(&link).is_err(), "a link in a transcript's place");
        assert_eq!(rig.gate.admit(&id(7), None).err(), Some("not_found"));
    }

    // A place macOS guards without Full Disk Access is never looked into, and the refusal says so as a read's does.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_guarded_place_without_full_disk_access_is_refused_denied() {
        let mut rig = rig();
        rig.gate.full_disk = Arc::new(|| false);
        let docs = format!("{}/Documents/proj", rig.home);
        record(&rig, &rig.claude, 4, &docs);
        assert_eq!(rig.gate.admit(&id(4), None).err(), Some("denied"));
        assert!(rig.gate.listing().expect("lists").iter().all(|entry| entry.session != id(4)));
    }

    // A session this host started is a session like any other: read and listed by its id, with no member that names the run.
    #[test]
    fn a_session_the_hosts_own_run_started_is_admitted_and_listed_as_a_session() {
        let rig = rig();
        let path = transcript(&rig.claude, 5, &rig.work);
        record(&rig, &rig.claude, 5, &rig.work);
        started(&rig, id(5), &rig.work, true);
        assert_eq!(rig.gate.admit(&id(5), None).expect("the run's session is read").path, path);
        let listed = rig.gate.listing().expect("lists");
        assert!(listed.iter().any(|entry| entry.session == id(5)), "{listed:?}");
    }

    // Before the program writes its first line a session this host started is `starting`: admitted with no blocks, the path it will be written at, never
    // `not_found` and never a refused folder, including after a restart of the host (the run's folder on disk is all it has).
    #[test]
    fn open_of_a_session_just_started_is_starting() {
        let rig = rig();
        started(&rig, id(11), &rig.work, true);
        let admitted = rig.gate.admit(&id(11), None).expect("admitted as starting");
        assert_eq!(admitted.state, "starting");
        assert_eq!(admitted.path, rig.claude.join("projects").join(slug(&rig.work)).join(format!("{}.jsonl", id(11))));
        assert!(rig.gate.permits(&id(11), None));
        // a host rebuilt from the same disk says the same
        let again = Harness::open(PathBuf::from(&rig.home).join("host"));
        assert!(again.run_of_session(&id(11)).is_some_and(|run| run.running));
        // the run's program ends before it wrote anything: no longer a session anyone has
        fs::write(PathBuf::from(&rig.home).join("host").join(RUN).join("exit"), "0").expect("exit");
        assert_eq!(rig.gate.admit(&id(11), None).err(), Some("not_found"));
        // one no run names
        assert_eq!(rig.gate.admit(&id(12), None).err(), Some("not_found"));
    }

    // A session the host started is in the list after the host object is dropped and rebuilt from disk, and what writes it is found again.
    #[test]
    fn a_live_session_started_by_this_host_is_listed_after_a_restart() {
        let mut rig = rig();
        transcript(&rig.claude, 13, &rig.work);
        record(&rig, &rig.claude, 13, &rig.work);
        started(&rig, id(13), &rig.work, true);
        rig.gate.harness = Arc::new(Harness::open(PathBuf::from(&rig.home).join("host")));
        *rig.gate.listed.lock().expect("lock") = None;
        let listed = rig.gate.listing().expect("lists");
        assert!(listed.iter().any(|entry| entry.session == id(13)), "{listed:?}");
        assert!(rig.gate.admit(&id(13), None).is_ok());
        assert_eq!(rig.gate.state_of(&id(13)).as_deref(), Some("idle"));
    }

    // A session just started has its registry record before its transcript: the read is asked to be made again (`failed`, which the device retries), and is never
    // refused as a folder Remote does not share.
    #[test]
    fn a_session_with_a_record_and_no_transcript_yet_is_a_read_to_repeat_not_a_refused_folder() {
        let rig = rig();
        record(&rig, &rig.claude, 7, &rig.work);
        assert_eq!(rig.gate.admit(&id(7), None).err(), Some("failed"));
        let path = transcript(&rig.claude, 7, &rig.work);
        assert_eq!(rig.gate.admit(&id(7), None).expect("read once written").path, path);
    }

    // A session whose registry record can't prove its process is idle, not ended, while the host's own run that writes it goes; after the run's program is gone,
    // and for one no run writes, it reads ended.
    #[test]
    fn a_session_a_live_run_writes_is_never_ended_while_the_run_goes() {
        let rig = rig();
        transcript(&rig.claude, 5, &rig.work);
        transcript(&rig.claude, 6, &rig.work);
        started(&rig, id(5), &rig.work, true);
        assert_eq!(rig.gate.state_of(&id(6)).as_deref(), Some("ended"), "no run writes it");
        assert_eq!(rig.gate.state_of(&id(5)).as_deref(), Some("idle"));
        assert_eq!(rig.gate.admit(&id(5), None).expect("admitted").state, "idle");
        fs::write(PathBuf::from(&rig.home).join("host").join(RUN).join("exit"), "0").expect("exit");
        assert_eq!(rig.gate.state_of(&id(5)).as_deref(), Some("ended"), "the run is over");
    }

    // Remote off or a pause still stops every read of a session a run wrote, and one no run wrote and no folder holds is not found.
    #[test]
    fn a_session_a_run_wrote_is_still_refused_with_remote_off_and_an_unwritten_one_is_not_found() {
        let rig = rig();
        transcript(&rig.claude, 5, &rig.work);
        transcript(&rig.claude, 8, &rig.home);
        started(&rig, id(5), &rig.work, true);
        assert!(rig.gate.admit(&id(5), None).is_ok());
        assert!(rig.gate.admit(&id(8), None).is_ok(), "the home folder is reached for a read");
        *rig.settings.lock().expect("lock") = Some(Policy { remote: false, ..Policy::default() });
        assert_eq!(rig.gate.admit(&id(5), None).err(), Some("denied"));
        *rig.settings.lock().expect("lock") = Some(Policy { remote: true, ..Policy::default() });
        assert_eq!(rig.gate.admit(&id(9), None).err(), Some("not_found"));
    }

    // Device-host change `host-attach-put`: the opening checks of `code_session_attach`, made once at the open of an `attach_put`.
    #[test]
    fn an_attach_put_is_checked_as_the_opening_part_of_code_session_attach_is() {
        let rig = rig();
        transcript(&rig.other, 1, &rig.work);
        record(&rig, &rig.other, 1, &rig.work);
        assert_eq!(rig.gate.attach_check(&id(1), &rig.work), Ok(rig.work.clone()));
        assert_eq!(rig.gate.attach_check(&id(1), "~/work"), Ok(rig.work.clone()), "the folder the person approved may be written from home");
        assert_eq!(rig.gate.attach_check(&id(1), &format!("{}/elsewhere", rig.home)), Err("outside_folders"), "the session works in another folder");
        assert_eq!(rig.gate.attach_check(&id(9), &rig.work), Err("not_found"), "no such session of the person's");
        assert_eq!(rig.gate.attach_check("not-a-session", &rig.work), Err("not_found"));
        // A session this host started is the person's to attach to.
        started(&rig, id(5), &rig.work, true);
        assert_eq!(rig.gate.attach_check(&id(5), &rig.work), Ok(rig.work.clone()));
        *rig.settings.lock().expect("lock") = Some(Policy { remote: false, ..Policy::default() });
        assert_eq!(rig.gate.attach_check(&id(1), &rig.work), Err("denied"), "Remote off");
        *rig.settings.lock().expect("lock") = Some(Policy { remote: true, paused: true, ..Policy::default() });
        assert_eq!(rig.gate.attach_check(&id(1), &rig.work), Err("denied"), "paused");
        let bare = rig_keeping(false);
        transcript(&bare.other, 1, &bare.work);
        record(&bare, &bare.other, 1, &bare.work);
        assert_eq!(bare.gate.attach_check(&id(1), &bare.work), Err("unsupported"), "no place to keep the files of a message");
    }

    struct Quiet;

    impl super::super::code::stream::streams::Port for Quiet {
        fn up(&self) -> bool {
            true
        }
        fn text(&self, _: String) {}
        fn binary(&self, _: Vec<u8>) {}
    }

    // The whole path of one file: the data plane holds it, and a send that names its id takes it as it takes parts; an id no longer held is `not_found` with `attach`
    // (`AttachedGone`), a list a send cannot take at all stays `Attached`.
    #[test]
    fn a_file_put_on_the_data_plane_is_taken_by_the_send_that_names_it() {
        use super::super::code::stream::streams::{Config, Plane};
        use super::super::wire::DataOpen;
        let rig = rig();
        transcript(&rig.other, 1, &rig.work);
        record(&rig, &rig.other, 1, &rig.work);
        let session = id(1);
        let gate = Arc::new(ReadGate {
            watcher: Arc::clone(&rig.gate.watcher),
            harness: Arc::clone(&rig.gate.harness),
            home: rig.home.clone(),
            settings: Arc::clone(&rig.gate.settings),
            full_disk: Arc::new(|| true),
            own: Arc::new(Vec::new),
            now: Arc::new(crate::hands::code::now_ms),
            uploads: Uploads::default(),
            listed: Mutex::default(),
        });
        let registry = Arc::new(super::super::code::stream::registry::Registry::new(PathBuf::from(&rig.home).join(".claude")));
        let plane = Plane::new(Config { port: Arc::new(Quiet), gate, registry, keys: None, cursors: None, tick_ms: 10_000, timer: false });
        let bytes = [&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a][..], &[3; 4000]].concat();
        let now = crate::hands::code::now_ms();
        // Every connection that opens frees the files of an earlier one, and the tests of this process open thousands: the store is kept still from the put
        // to the take.
        let still = super::super::code::attach::still();
        let open: DataOpen = serde_json::from_value(json!({
            "chan": 4, "kind": "attach_put", "session": session, "folder": rig.work, "attach": "put-take-1", "what": "image", "name": "shot.png", "total": bytes.len(), "credit": 0
        }))
        .expect("an open");
        assert_eq!(plane.open(&open, now), "ok");
        let mut message = vec![1, 1, 0, 0];
        message.extend_from_slice(&4_u32.to_be_bytes());
        message.extend_from_slice(&1_u32.to_be_bytes());
        message.extend_from_slice(&bytes);
        assert_eq!(plane.part(&message, now), "ok");
        let kept = rig.gate.watcher.note_attached(&session, &rig.work, "put-take-1", now).expect("the send takes the file");
        drop(still);
        assert!(kept.words.contains("shot"), "the words name the file: {}", kept.words);
        // It is gone once taken, and a file never held is gone the same way: `not_found` with `attach`, before anything is written.
        assert!(matches!(rig.gate.watcher.note_attached(&session, &rig.work, "put-take-1", now), Err(SessionError::AttachedGone)));
        assert!(matches!(rig.gate.watcher.note_attached(&session, &rig.work, "never-held", now), Err(SessionError::AttachedGone)));
        assert!(
            matches!(rig.gate.watcher.note_attached(&session, &rig.work, "a,a", now), Err(SessionError::Attached)),
            "a list a send cannot take stays invalid"
        );
    }
}
