//! The move back's package (home spec, rules 45 and 66): a sealed copy of your Sylo at the backend, made once its runtime holds for the move to the cloud.
//! A computer keeps no backups, a Mac no more than a PC: nothing here runs on a timer, at a stop or before a move, and the files go up with the package.
//!
//! **How one is made.** The agent asks the runtime for the move's package on its loopback socket (`POST /package`, `purpose` `move`, with the agent's
//! secret). The runtime writes it while it holds no key: the parts sealed to `core`'s public key and the file list naming each blob it keeps, which it
//! sends to the backend through the keeper; the keeper records each one's length and SHA-256 as the backend takes it (`keeper::Sent`). The
//! agent then uploads, from the store's own folder, each file the backend doesn't hold yet, checked by the crypto core against its entry,
//! signs the manifest itself with the home device's background key, listing exactly what its keeper sent and nothing the runtime merely
//! says, and stores it last. Nothing here opens a package or holds a scope key: a file is a blob's envelope exactly as the store keeps it.
//!
//! **The plan's storage.** A blob refused `quota_exceeded` stops the package: what was stored of it goes, and the leave stops there.
//!
//! What the agent keeps of it is `backup.json` in the home's folder (0600): the count of manifests it signed, so each package is newer than one an
//! earlier leave left behind (crypto objects spec, rule 283). An earlier build's record, which held a Mac's backups too, reads as that count alone.

use std::collections::BTreeSet;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sylo_crypto_wasm::tape::Tape;

use super::keeper::Sent;
use super::keeper::core::{Core, int, map};
use super::logs::Sink;
pub use super::notice::{Loopback, Unanswered};
use crate::hands::b64u;

/// The agent's record of the manifests it signed, in the home's folder.
pub const FILE: &str = "backup.json";
/// What an earlier build's window wrote to turn a Mac's backups on or off. Nothing reads it now; a restored folder's goes (`restore`).
#[cfg(target_os = "macos")]
pub const SWITCH: &str = "backup-switch.json";
/// The most pages of a listing the agent reads at once: 1000 blobs a page.
const MAX_PAGES: usize = 1024;
/// The most a record holds.
const MAX_RECORD: u64 = 16 * 1024;

/// The agent's record. Members an earlier build wrote beside `seq` (a Mac's backups' state) are read past and dropped at the next write.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Record {
    /// How many manifests the agent signed for the account: the next one's `seq` is one more (crypto objects spec, rule 283).
    pub seq: u64,
}

/// Reads a small JSON file of the person's own, readable by nobody else, never through a link.
pub fn read_private<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let found = super::private::look(path).ok()?;
    if !found.file || !found.own || !found.private {
        return None;
    }
    let mut text = Vec::new();
    super::private::read_file(path).ok()?.take(MAX_RECORD + 1).read_to_end(&mut text).ok()?;
    if u64::try_from(text.len()).ok()? > MAX_RECORD {
        return None;
    }
    serde_json::from_slice(&text).ok()
}

/// Writes `bytes` to a new private file beside `path` and renames it over, so a reader never finds half of it (`keeper::write_private`).
///
/// # Errors
/// The system's.
pub fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    super::keeper::write_private(path, bytes)
}

/// The record at `path`; a missing or unreadable one is a new home's, which signed nothing yet.
pub fn read(path: &Path) -> Record {
    read_private(path).unwrap_or_default()
}

/// The backend, as the agent reaches it: its own host requests, signed by the keeper (`Keeper::own_request`), what the keeper sent for the
/// runtime, and the manifest's signature.
pub trait Host: Send + Sync {
    /// One host request: its status and body. `Err` when the backend wasn't reached or the device can't sign.
    ///
    /// # Errors
    /// As above.
    fn request(&self, method: &str, target: &str, body: &[u8]) -> Result<(u16, Vec<u8>), String>;
    /// What the backend took of `package` through the keeper.
    fn sent(&self, package: &[u8; 16]) -> Option<Sent>;
    /// The package the keeper last began sending, and what the backend took of it so far.
    fn newest_sent(&self) -> Option<([u8; 16], Sent)>;
    /// A manifest of `members`, signed with the home device's background key.
    ///
    /// # Errors
    /// The core's code.
    fn sign_manifest(&self, members: Tape) -> Result<Vec<u8>, String>;
    /// The account the home hosts.
    fn account(&self) -> [u8; 32];
    /// The crypto environment, for the core's checks.
    fn environment(&self) -> String;
}

impl Host for super::keeper::Keeper {
    fn request(&self, method: &str, target: &str, body: &[u8]) -> Result<(u16, Vec<u8>), String> {
        self.own_request(method, target, body)
    }

    fn sent(&self, package: &[u8; 16]) -> Option<Sent> {
        Self::sent(self, package)
    }

    fn newest_sent(&self) -> Option<([u8; 16], Sent)> {
        Self::newest_sent(self)
    }

    fn sign_manifest(&self, members: Tape) -> Result<Vec<u8>, String> {
        Self::sign_manifest(self, members)
    }

    fn account(&self) -> [u8; 32] {
        *Self::account(self)
    }

    fn environment(&self) -> String {
        String::from(Self::environment(self))
    }
}

/// The runtime's routes for the agent (rules 45 and 66): `POST /package` and `POST /package/stored`. `Err` when it isn't listening or didn't answer.
pub trait Runtime: Send + Sync {
    /// The move's package: `purpose` `move` and the leave's statement id.
    ///
    /// # Errors
    /// As above.
    fn package_move(&self, account: &str, statement: &[u8; 32]) -> Result<(u16, Vec<u8>), Unanswered>;
    /// # Errors
    /// As above.
    fn stored(&self, account: &str, manifest: &[u8]) -> Result<u16, Unanswered>;
}

/// What came of one attempt at the move's package, for the leave and the tests.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    Stored {
        package: [u8; 16],
    },
    /// At the plan's storage: what was stored of it went.
    Full,
    /// The attempt failed by `reason` (a number for the log); the leave's next turn tries again.
    Failed(u64),
}

/// What the move's package has sent so far, written beside the leave's record as it goes for the window to show (`leave::shown`): counts and
/// bytes, and the statement it is for, nothing of the person's. `of` and `size` are known once the runtime answered with its parts and files.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Upload {
    /// The leave's statement id (base64url): a count left from an earlier leave is never shown for another.
    pub statement: String,
    /// The parts the runtime sent through the keeper, and the files and box pieces the agent uploaded.
    pub parts: u64,
    pub files: u64,
    /// How many files and box pieces the backend lacked, all to upload.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub of: Option<u64>,
    /// The bytes sent, parts and files together, and all there is to send.
    pub sent: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

impl Upload {
    /// One more file or box piece of `bytes` uploaded.
    fn uploaded(&mut self, bytes: usize) {
        self.files = self.files.saturating_add(1);
        self.sent = self.sent.saturating_add(u64::try_from(bytes).unwrap_or(u64::MAX));
    }
}

/// How often the count is written while it changes, and how often the keeper's is read while the runtime writes its parts.
const UPLOAD_EVERY: std::time::Duration = std::time::Duration::from_secs(1);

/// The count of what the move's package sent, written to its file at most once an `UPLOAD_EVERY` but at each stage's end and as the attempt
/// ends however it ends; nowhere without a file.
struct Uploading<'a> {
    path: Option<&'a Path>,
    state: std::sync::Mutex<Counted>,
}

/// The count, when it was last written, and whether it changed since.
struct Counted {
    upload: Upload,
    written: Option<std::time::Instant>,
    changed: bool,
}

impl<'a> Uploading<'a> {
    fn new(path: Option<&'a Path>, statement: &[u8; 32]) -> Self {
        let upload = Upload { statement: b64u::encode(statement), ..Upload::default() };
        let uploading = Self { path, state: std::sync::Mutex::new(Counted { upload, written: None, changed: true }) };
        uploading.note(|_| {}, true);
        uploading
    }

    fn note(&self, change: impl FnOnce(&mut Upload), now: bool) {
        let Some(path) = self.path else { return };
        let mut state = self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let before = state.upload.clone();
        change(&mut state.upload);
        state.changed |= state.upload != before;
        if state.changed && (now || state.written.is_none_or(|at| at.elapsed() >= UPLOAD_EVERY)) {
            // Only the window reads it, to show: a write that fails shows the last count a little longer.
            let _ = serde_json::to_vec(&state.upload).map(|text| write_private(path, &text));
            state.written = Some(std::time::Instant::now());
            state.changed = false;
        }
    }
}

impl Drop for Uploading<'_> {
    fn drop(&mut self) {
        self.note(|_| {}, true);
    }
}

/// The parts and file list the keeper sent, as the count says them: how many parts, and their bytes with the list's.
fn sent_so_far(sent: &Sent) -> (u64, u64) {
    let bytes = sent.parts.values().map(|(size, _)| *size).chain(sent.list.map(|(size, _)| size)).fold(0_u64, u64::saturating_add);
    (u64::try_from(sent.parts.len()).unwrap_or(u64::MAX), bytes)
}

/// The draft the runtime answers `/package` with.
struct Draft {
    package: [u8; 16],
    storage: u64,
    bundle: [u8; 32],
    parts: Vec<(u64, [u8; 32])>,
    files: Option<(u64, u64, [u8; 32])>,
    blobs: Vec<(String, [u8; 32], u64)>,
    /// The box's saved home (home spec, rule 69): its backup's id and each piece's file in the store's `mv` folder and hash.
    box_pieces: Option<BoxPieces>,
}

/// A box's saved home as a package names it: its backup's id (base64url), and each piece's file name and SHA-256.
type BoxPieces = (String, Vec<(String, [u8; 32])>);

fn array<const N: usize>(value: &Value) -> Option<[u8; N]> {
    value.as_str().and_then(|text| b64u::decode(text).ok()).and_then(|bytes| bytes.try_into().ok())
}

impl Draft {
    fn read(body: &[u8]) -> Option<Self> {
        let json: Value = serde_json::from_slice(body).ok()?;
        let parts = json["parts"].as_array()?.iter().map(|part| Some((part["size"].as_u64()?, array(&part["hash"])?))).collect::<Option<Vec<_>>>()?;
        let files = match json.get("files") {
            None => None,
            Some(files) => Some((files["count"].as_u64()?, files["size"].as_u64()?, array(&files["hash"])?)),
        };
        let blobs = match json.get("blobs") {
            None => Vec::new(),
            Some(blobs) => blobs
                .as_array()?
                .iter()
                .map(|blob| Some((String::from(blob["id"].as_str()?), array(&blob["hash"])?, blob["size"].as_u64()?)))
                .collect::<Option<_>>()?,
        };
        if parts.is_empty() || files.is_some() == blobs.is_empty() {
            return None;
        }
        let box_pieces = match json.get("box") {
            None => None,
            Some(held) => {
                let backup = String::from(held["backup"].as_str()?);
                let pieces = held["pieces"]
                    .as_array()?
                    .iter()
                    .map(|piece| Some((String::from(piece["file"].as_str()?), array(&piece["hash"])?)))
                    .collect::<Option<Vec<_>>>()?;
                (b64u::decode(&backup).ok()?.len() == 16 && !pieces.is_empty()).then_some((backup, pieces))
            }
        };
        Some(Self { package: array(&json["package"])?, storage: json["storage"].as_u64()?, bundle: array(&json["bundle"])?, parts, files, blobs, box_pieces })
    }
}

/// A package's own blob's id, as the backend lists them (backend API spec, rule 162): its files (`pkf-`) and box pieces (`pkb-`) are shared, and
/// never a package's to delete.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Listed {
    Part([u8; 16]),
    Manifest([u8; 16]),
    List([u8; 16]),
}

fn listed(id: &str) -> Option<Listed> {
    let rest = id.strip_prefix("pkg-")?;
    let (package, part) = rest.split_at_checked(22)?;
    let package: [u8; 16] = b64u::decode(package).ok().and_then(|bytes| bytes.try_into().ok())?;
    match part.strip_prefix('-')? {
        "m" => Some(Listed::Manifest(package)),
        "f" => Some(Listed::List(package)),
        index if !index.is_empty() && index.bytes().all(|byte| byte.is_ascii_digit()) => Some(Listed::Part(package)),
        _ => None,
    }
}

/// One blob the backend lists, by its id.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Stored {
    id: String,
}

fn package_id(package: &[u8; 16], part: &str) -> String {
    format!("pkg-{}-{part}", b64u::encode(package))
}

fn file_id(hash: &[u8; 32]) -> String {
    format!("pkf-{}", b64u::encode(hash))
}

/// The move's package of one home.
pub struct Packages<'a> {
    pub host: &'a dyn Host,
    pub runtime: &'a dyn Runtime,
    /// The store's blob folder (`Places::blobs`).
    pub blobs: PathBuf,
    /// `backup.json`.
    pub record: PathBuf,
    /// Where the move's package keeps its count of what it sent for the window (`Upload`), if anywhere.
    pub upload: Option<PathBuf>,
    pub log: &'a dyn Sink,
}

impl Packages<'_> {
    fn account(&self) -> String {
        b64u::encode(&self.host.account())
    }

    fn save(&self, record: &Record) {
        let written = serde_json::to_vec(record).ok().is_some_and(|text| write_private(&self.record, &text).is_ok());
        if !written {
            self.log.event("home.backup.not_recorded", &[]);
        }
    }

    /// Every package blob the backend holds for the account, every page of it. `None` when a page couldn't be read.
    fn listing(&self) -> Option<Vec<Stored>> {
        let mut all = Vec::new();
        let mut after: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let target = after.as_ref().map_or_else(|| String::from("/v1/packages"), |after| format!("/v1/packages?after={after}"));
            let Ok((200, body)) = self.host.request("GET", &target, &[]) else { return None };
            let page: Value = serde_json::from_slice(&body).ok()?;
            for blob in page["stored"].as_array()? {
                all.push(Stored { id: String::from(blob["id"].as_str()?) });
            }
            match page.get("next").and_then(Value::as_str) {
                Some(next) => after = Some(String::from(next)),
                None => return Some(all),
            }
        }
        None
    }

    fn delete(&self, id: &str) -> bool {
        let mut idem = [0_u8; 16];
        if super::keeper::fill_random(&mut idem).is_err() {
            return false;
        }
        matches!(self.host.request("DELETE", &format!("/v1/blobs/{id}?idem={}", b64u::encode(&idem)), &[]), Ok((200, _)))
    }

    /// The move back's package (home spec, rule 66), under the leave's statement `statement`: its manifest's `purpose` `move` naming the statement, and
    /// no package deleted for it. The record counts its `seq`.
    pub fn package_move(&self, now: u64, statement: &[u8; 32]) -> Outcome {
        let mut record = read(&self.record);
        let uploading = Uploading::new(self.upload.as_deref(), statement);
        let Ok((status, body)) = self.sealing(statement, &uploading) else { return self.failed(1) };
        match status {
            200 => {}
            507 => return self.full(),
            _ => return self.failed(2),
        }
        let Some(draft) = Draft::read(&body) else { return self.failed(3) };
        // The manifest lists what the keeper sent the backend, and only that; the runtime's word for it must agree.
        let Some(sent) = self.host.sent(&draft.package) else { return self.failed(4) };
        let sent_parts: Vec<(u64, [u8; 32])> = sent.parts.values().copied().collect();
        let contiguous = sent.parts.keys().copied().eq(0..u64::try_from(sent.parts.len()).unwrap_or(u64::MAX));
        let list_agrees = match (draft.files, sent.list) {
            (None, None) => true,
            (Some((_, _, hash)), Some((_, sent_hash))) => hash == sent_hash,
            _ => false,
        };
        if !contiguous || sent_parts != draft.parts || !list_agrees {
            return self.failed(5);
        }
        let Some(listing) = self.listing() else { return self.failed(6) };
        let held: BTreeSet<&str> = listing.iter().map(|blob| blob.id.as_str()).collect();
        let Ok(core) = Core::open(&self.host.environment()) else { return self.failed(7) };
        self.to_upload(&draft, &held, &sent, &uploading);
        for (id, hash, size) in &draft.blobs {
            if held.contains(file_id(hash).as_str()) {
                continue;
            }
            let Some(bytes) = self.file(id) else { return self.failed(8) };
            let checked = core.call("package.check_file", vec![("hash", Tape::bytes(hash)), ("size", int(*size)), ("bytes", Tape::bytes(&bytes))]);
            if checked.is_err() {
                return self.failed(9);
            }
            match self.host.request("PUT", &format!("/v1/blobs/{}", file_id(hash)), &bytes) {
                Ok((200, _)) => uploading.note(|upload| upload.uploaded(bytes.len()), false),
                Ok((403, body)) if is_quota(&body) => return self.full(),
                _ => return self.failed(10),
            }
        }
        core.end();
        self.upload_box(&draft, &held, &uploading);
        uploading.note(|_| {}, true);
        let seq = record.seq + 1;
        let mut members = vec![
            ("account", Tape::bytes(&self.host.account())),
            ("bundle", Tape::bytes(&draft.bundle)),
            ("package", Tape::bytes(&draft.package)),
            ("purpose", Tape::text("move")),
            ("seq", int(seq)),
            ("storage", int(draft.storage)),
            (
                "parts",
                Tape::Array(
                    draft
                        .parts
                        .iter()
                        .enumerate()
                        .map(|(i, (size, hash))| map(vec![("i", int(i as u64)), ("size", int(*size)), ("hash", Tape::bytes(hash))]))
                        .collect(),
                ),
            ),
            ("at", int(now)),
        ];
        if let Some((count, size, hash)) = draft.files {
            members.push(("files", map(vec![("count", int(count)), ("size", int(size)), ("hash", Tape::bytes(&hash))])));
        }
        members.push(("move", Tape::bytes(statement)));
        let Ok(manifest) = self.host.sign_manifest(map(members)) else { return self.failed(11) };
        record.seq = seq;
        self.save(&record);
        match self.host.request("PUT", &format!("/v1/blobs/{}", package_id(&draft.package, "m")), &manifest) {
            Ok((200, _)) => {}
            Ok((403, body)) if is_quota(&body) => return self.full(),
            _ => return self.failed(12),
        }
        let told = self.runtime.stored(&self.account(), &manifest);
        // The move's package is the cloud's to take and delete (home spec, rule 66).
        self.log.event("home.backup.move_stored", &[("parts", draft.parts.len() as u64), ("files", draft.blobs.len() as u64)]);
        if matches!(told, Ok(200)) { Outcome::Stored { package: draft.package } } else { self.failed(13) }
    }

    /// The runtime's `/package` for the move, while the keeper's count of the parts it sends is read for the window every `UPLOAD_EVERY`: of the
    /// package it began sending after this was asked, never an earlier one's.
    fn sealing(&self, statement: &[u8; 32], uploading: &Uploading<'_>) -> Result<(u16, Vec<u8>), Unanswered> {
        let host = self.host;
        let before = host.newest_sent().map(|(package, _)| package);
        std::thread::scope(|scope| {
            let (done, ended) = std::sync::mpsc::channel::<()>();
            scope.spawn(move || {
                let mut told = (0, 0);
                while matches!(ended.recv_timeout(UPLOAD_EVERY), Err(std::sync::mpsc::RecvTimeoutError::Timeout)) {
                    let Some((_, sent)) = host.newest_sent().filter(|(package, _)| Some(*package) != before) else { continue };
                    let (parts, bytes) = sent_so_far(&sent);
                    if (parts, bytes) != told {
                        told = (parts, bytes);
                        uploading.note(|upload| (upload.parts, upload.sent) = (parts, bytes), true);
                    }
                }
            });
            let answered = self.runtime.package_move(&self.account(), statement);
            drop(done);
            answered
        })
    }

    /// What there is to upload once the runtime answered: the parts and list it sent, and every file and box piece the backend lacks.
    fn to_upload(&self, draft: &Draft, held: &BTreeSet<&str>, sent: &Sent, uploading: &Uploading<'_>) {
        let (parts, bytes) = sent_so_far(sent);
        let files = draft.blobs.iter().filter(|(_, hash, _)| !held.contains(file_id(hash).as_str())).map(|(_, _, size)| *size);
        let pieces = draft.box_pieces.iter().flat_map(|(backup, pieces)| {
            pieces
                .iter()
                .enumerate()
                .filter(move |(index, _)| !held.contains(format!("pkb-{backup}-{index}").as_str()))
                .map(|(_, (file, _))| self.move_file_found(file).map_or(0, |(_, len)| len))
        });
        let sizes: Vec<u64> = files.chain(pieces).collect();
        let of = u64::try_from(sizes.len()).unwrap_or(u64::MAX);
        let size = sizes.into_iter().fold(bytes, u64::saturating_add);
        self.log.event("home.backup.move_to_send", &[("parts", parts), ("files", of), ("bytes", size)]);
        uploading.note(|upload| *upload = Upload { parts, files: 0, of: Some(of), sent: bytes, size: Some(size), ..upload.clone() }, true);
    }

    /// Deletes every blob of `package` the backend holds, its manifest first: a leave the person stayed from (home spec, rule 66).
    pub fn delete_package(&self, package: &[u8; 16]) {
        let Some(listing) = self.listing() else { return };
        let (manifests, rest): (Vec<&Stored>, Vec<&Stored>) = listing
            .iter()
            .filter(|blob| matches!(listed(&blob.id), Some(Listed::Manifest(of) | Listed::Part(of) | Listed::List(of)) if of == *package))
            .partition(|blob| matches!(listed(&blob.id), Some(Listed::Manifest(_))));
        for blob in manifests.into_iter().chain(rest) {
            let _ = self.delete(&blob.id);
        }
    }

    /// The box's pieces the backend doesn't hold yet, uploaded from the store's `mv` folder after each is checked against its hash (home spec,
    /// rule 69). A piece the backend refuses leaves the package without the box: its importer finds the pieces missing and restores none.
    fn upload_box(&self, draft: &Draft, held: &BTreeSet<&str>, uploading: &Uploading<'_>) {
        let Some((backup, pieces)) = draft.box_pieces.as_ref() else { return };
        let Ok(core) = Core::open(&self.host.environment()) else { return };
        let mut uploaded = 0_u64;
        for (index, (file, hash)) in pieces.iter().enumerate() {
            let id = format!("pkb-{backup}-{index}");
            if held.contains(id.as_str()) {
                continue;
            }
            let Some(bytes) = self.move_file(file) else { break };
            let size = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
            if core.call("package.check_file", vec![("hash", Tape::bytes(hash)), ("size", int(size)), ("bytes", Tape::bytes(&bytes))]).is_err() {
                break;
            }
            if !matches!(self.host.request("PUT", &format!("/v1/blobs/{id}"), &bytes), Ok((200, _))) {
                self.log.event("home.backup.box_refused", &[("piece", index as u64)]);
                break;
            }
            uploading.note(|upload| upload.uploaded(bytes.len()), false);
            uploaded += 1;
        }
        core.end();
        if uploaded > 0 {
            self.log.event("home.backup.box", &[("pieces", uploaded)]);
        }
    }

    /// A file of the store's `mv` folder (the box's saved home, home spec, rule 54), by its plain name, never through a link.
    fn move_file(&self, name: &str) -> Option<Vec<u8>> {
        let (path, _) = self.move_file_found(name)?;
        fs::read(&path).ok()
    }

    /// A file of the store's `mv` folder by its plain name, and its length: never through a link, nor past a piece's 32 MiB.
    fn move_file_found(&self, name: &str) -> Option<(PathBuf, u64)> {
        let plain = !name.is_empty() && name.len() <= 96 && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
        if !plain {
            return None;
        }
        let path = self.blobs.join("mv").join(name);
        let found = fs::symlink_metadata(&path).ok()?;
        if !found.file_type().is_file() || found.len() > 33_554_432 {
            return None;
        }
        Some((path, found.len()))
    }

    /// A file of the store's folder, by its blob's id: under a folder of the id's first two characters, as the runtime writes it.
    fn file(&self, id: &str) -> Option<Vec<u8>> {
        let plain = id.len() <= 64 && id.len() >= 2 && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
        if !plain {
            return None;
        }
        let path = self.blobs.join(&id[..2]).join(id);
        let found = fs::symlink_metadata(&path).ok()?;
        if !found.file_type().is_file() || found.len() > 67_108_864 {
            return None;
        }
        fs::read(&path).ok()
    }

    /// The plan's storage refused the move's package: only what was stored of it goes, and the leave stops there (home spec, rule 66).
    fn full(&self) -> Outcome {
        let swept = self.sweep_incomplete();
        self.log.event("home.backup.move_full", &[("swept", swept as u64)]);
        Outcome::Full
    }

    /// Deletes every package that has no manifest.
    fn sweep_incomplete(&self) -> usize {
        let Some(listing) = self.listing() else { return 0 };
        let whole: BTreeSet<[u8; 16]> = listing
            .iter()
            .filter_map(|blob| match listed(&blob.id) {
                Some(Listed::Manifest(package)) => Some(package),
                _ => None,
            })
            .collect();
        listing
            .iter()
            .filter(|blob| matches!(listed(&blob.id), Some(Listed::Part(package) | Listed::List(package)) if !whole.contains(&package)))
            .filter(|blob| self.delete(&blob.id))
            .count()
    }

    fn failed(&self, reason: u64) -> Outcome {
        self.log.event("home.backup.failed", &[("reason", reason)]);
        Outcome::Failed(reason)
    }
}

fn is_quota(body: &[u8]) -> bool {
    serde_json::from_slice::<Value>(body).ok().is_some_and(|json| json["error"] == json!("quota_exceeded"))
}

/// How long a package may take to make: a large storage is read, sealed and sent in one go, each part given up to 10 minutes on a slow link
/// (`net::upload_timeout`), so the wait is long; a stop of the agent ends it at once, as the runtime's socket closes.
const PACKAGE_WAIT: std::time::Duration = std::time::Duration::from_secs(12 * 3600);

impl Loopback<'_> {
    fn post(&self, path: &str, body: &Value) -> Result<(u16, Vec<u8>), Unanswered> {
        self.post_within(path, body, PACKAGE_WAIT)
    }
}

impl Runtime for Loopback<'_> {
    fn package_move(&self, account: &str, statement: &[u8; 32]) -> Result<(u16, Vec<u8>), Unanswered> {
        self.post("/package", &json!({ "account": account, "purpose": "move", "move": b64u::encode(statement) }))
    }

    fn stored(&self, account: &str, manifest: &[u8]) -> Result<u16, Unanswered> {
        self.post("/package/stored", &json!({ "account": account, "manifest": b64u::encode(manifest) })).map(|(status, _)| status)
    }
}

#[cfg(test)]
pub(crate) mod tests;
