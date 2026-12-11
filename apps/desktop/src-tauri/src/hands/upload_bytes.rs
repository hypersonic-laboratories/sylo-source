//! A file's bytes for a page's file field (device-host rules 97 to 99): the file a call names is judged on its real path, opened once, and
//! handed out in parts from that open file. Nothing here asks, logs or masks: the single entry does the first two, never with a byte of the
//! file, and a part's bytes go into a result through `ResultText::bytes`.

use std::collections::HashMap;
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use sylo_host_core::pc_files::Bytes;

use super::code::attach::Keeper;
use super::code::preview::{self, Content};
use super::code::sessions::Media;
use super::ops::{Code, OpClass};
use super::paths::{self, Unresolved};
use super::policy::{Policy, Verdict};

/// The bytes in each part but the last (rule 97): 19000 characters of base64url.
pub const PART: u64 = 14_250;
/// The largest file handed out: 64 MiB, which is 4,710 parts (change `host-unpaced`; 10 MiB before it).
pub const MAX_BYTES: u64 = 67_108_864;
/// The largest file the data plane carries whole for a preview: 64 MiB, the same as a file handed out to be sent. The tool plane's `code_file_read` keeps
/// 4 MiB ([`preview::MAX_BYTES`]), since its parts are small and its answer would cross an edge that takes no more.
pub const WHOLE_MAX_BYTES: u64 = 67_108_864;
/// How long a held file waits for its next part before it is let go (rule 97).
pub const IDLE_MS: u64 = 120_000;
/// The most works that hold a file at once: past it the one idle longest is let go, which only makes its next part `not_found`.
const MAX_HELD: usize = 8;

/// A refusal of rule 98, with the detail it carries.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct No {
    pub code: Code,
    pub detail: Option<&'static str>,
}

pub const OUTSIDE_FOLDERS: No = No { code: Code::OutsideFolders, detail: None };
pub const NOT_FOUND: No = No { code: Code::NotFound, detail: None };
pub const NOT_A_FILE: No = No { code: Code::NotFound, detail: Some("not_a_file") };
pub const NOT_A_FOLDER: No = No { code: Code::NotFound, detail: Some("not_a_folder") };
pub const SECRET_STORE: No = No { code: Code::NotAllowed, detail: Some("secret_store") };
/// A file of a preview whose bytes are neither text, which the host masks, nor a picture, a PDF or an Office file the host could make a copy of for the
/// viewers to draw (a locked PDF, a damaged file, one that took more work to read than a file may) (rule 116).
pub const NOT_PREVIEWABLE: No = No { code: Code::NotAllowed, detail: Some("not_previewable") };
pub const FULL_DISK_ACCESS: No = No { code: Code::NeedsPermission, detail: Some("full_disk_access") };
pub const FOLDERS: No = No { code: Code::NeedsPermission, detail: Some("folders") };
pub const TOO_LARGE: No = No { code: Code::TooLarge, detail: None };
pub const FAILED: No = No { code: Code::Failed, detail: None };

/// What the host reads at the moment of the call to judge a path: the home folder, Full Disk Access, and the folders it keeps its own keys,
/// secrets and settings in.
#[derive(Clone, Copy, Debug)]
pub struct Place<'a> {
    pub home: &'a str,
    pub full_disk: bool,
    pub own: &'a [PathBuf],
}

// The disks fold case by Unicode's rules, so a name is compared folded: `.SSH` is `.ssh` to them.
fn fold(text: &str) -> String {
    text.to_uppercase().to_lowercase()
}

fn within(path: &str, root: &str) -> bool {
    path == root || path.strip_prefix(root).is_some_and(|rest| rest.starts_with('/'))
}

/// Whether a real path is one of the places rule 98 never hands out: those rule 23 protects, and the home folder's `.ssh`, `.gnupg`, `.aws`,
/// `.kube`, `.config/gcloud`, `Library/Keychains` and `.docker/config.json`, `/Library/Keychains`, the folders this host keeps its keys, secrets and settings in, and
/// any file whose name starts or ends with `.env`. The list is closed and is judged on the path after every link is followed, with the
/// segments compared ignoring case.
pub fn secret_store(real: &str, home: &str, own: &[PathBuf]) -> bool {
    secret_store_but(real, home, own, &[])
}

// `secret_store`, but a hidden segment named in `allowed` is not a reason by itself (only `judge_transcript_picture` names any): every other test holds.
fn secret_store_but(real: &str, home: &str, own: &[PathBuf], allowed: &[&str]) -> bool {
    const IN_HOME: [&str; 7] = [".ssh", ".gnupg", ".aws", ".kube", ".config/gcloud", "library/keychains", ".docker/config.json"];
    // Rule 23's protected places are never handed out either: any hidden segment, the whole of `Library`, and all that lies outside the home
    // folder and `/Volumes`.
    if paths::is_protected_but(real, home, allowed) {
        return true;
    }
    let (path, home) = (fold(real), fold(home));
    let name = path.rsplit('/').next().unwrap_or_default();
    name.starts_with(".env")
        || name.ends_with(".env")
        || within(&path, "/library/keychains")
        || IN_HOME.iter().any(|place| within(&path, &format!("{home}/{place}")))
        || own.iter().filter_map(|folder| folder.to_str()).any(|folder| within(&path, fold(folder).trim_end_matches('/')))
}

// What the system said about a path or a file, as rule 98 words it.
fn unreadable(error: &io::Error) -> No {
    match error.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => NOT_FOUND,
        io::ErrorKind::PermissionDenied => FOLDERS,
        _ => NOT_A_FILE,
    }
}

// The device and file number of an open or looked-at file, where the system has them.
#[cfg(unix)]
fn numbers(meta: &Metadata) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt;
    (meta.dev(), meta.ino())
}

#[cfg(not(unix))]
fn numbers(_: &Metadata) -> (u64, u64) {
    (0, 0)
}

/// Who a file is, as part 1 read it from the open file: its device and number, its size and when it last changed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Identity {
    device: u64,
    inode: u64,
    size: u64,
    modified: Option<SystemTime>,
}

impl Identity {
    fn of(meta: &Metadata) -> Self {
        let (device, inode) = numbers(meta);
        Self { device, inode, size: meta.len(), modified: meta.modified().ok() }
    }
}

// On the Mac the open neither follows a link put in the last place after the check nor waits on a pipe put there; the identity compared
// after it catches any other swap.
fn open(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "macos")]
    std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NOFOLLOW | libc::O_NONBLOCK);
    options.open(path)
}

/// A file judged and opened for a call (rule 98): the open file, who it is, and the names an Ask shows, read from the real path.
#[derive(Debug)]
pub struct Judged {
    /// The open file, for a file; none for bytes that came from a transcript's own line (a picture's block).
    file: Option<File>,
    identity: Identity,
    /// The real path's last segment.
    pub name: String,
    /// The real path's folder.
    pub folder: String,
    /// What is handed out: the file's size, or for a text the length of what the mask left (rule 116).
    pub size: u64,
    /// What the parts are cut from instead of the file, for a preview (rule 116): the file's bytes as read once and classified, a text masked. A
    /// file is never handed out in a form other than the one that was judged.
    content: Option<Vec<u8>>,
    /// What the name the parts are told under has after it (rule 116): `.txt` for a PDF whose page text is handed out in its place, since the viewer is
    /// chosen by the name.
    suffix: &'static str,
    /// The file of a PC, held by the disk it is on: it is read through this and checks itself, so `file` and `content` are none.
    pc: Option<Box<dyn Bytes>>,
}

impl Judged {
    /// The bytes of a picture of a session's transcript, served from memory under `name` (`picture-<n>.<ext>`): the copy `picture_content` made.
    fn of_bytes(name: String, content: Vec<u8>) -> Self {
        let size = content.len() as u64;
        Self {
            file: None,
            identity: Identity { device: 0, inode: 0, size, modified: None },
            name,
            folder: String::new(),
            size,
            content: Some(content),
            suffix: "",
            pc: None,
        }
    }

    /// A file of a PC, judged and held by `pc_files::bytes_of`: named by its real path and handed out as it is.
    pub fn of_pc(bytes: Box<dyn Bytes>) -> Self {
        let version = bytes.version();
        let (folder, name) = bytes.path().rsplit_once('/').unwrap_or_default();
        let (folder, name) = (folder.to_owned(), name.to_owned());
        let identity = Identity { device: 0, inode: 0, size: version.size, modified: None };
        Self { file: None, identity, name, folder, size: version.size, content: None, suffix: "", pc: Some(bytes) }
    }

    /// What an Ask named of the file, to be what is handed out: the executor compares it with what it holds.
    pub fn expected(&self) -> Value {
        if let Some(pc) = &self.pc {
            let version = pc.version();
            let (volume, file) = (version.identity.volume, version.identity.file.to_string());
            return json!({"volume": volume, "file": file, "size": version.size, "written": version.written.to_string()});
        }
        let modified = self.identity.modified.and_then(|at| at.duration_since(UNIX_EPOCH).ok()).map_or(0, |since| since.as_nanos());
        json!({"device": self.identity.device, "inode": self.identity.inode, "size": self.identity.size, "modified": modified.to_string()})
    }
}

/// Judges the file `path` names and opens it (rule 98), in the order the rule gives: no file, a secret store, a place macOS guards, a file the
/// system won't open, one too large, one empty. The path is resolved with every link followed and never reads inside a guarded place
/// without Full Disk Access; the open file's number is compared with the one looked at, so a file swapped in between is not opened.
pub fn judge(path: &str, place: &Place<'_>) -> Result<Judged, No> {
    judged(path, place, None)
}

/// As [`judge`] for a file of a preview (rule 116): its real path must lie in one of `roots`, key material by name is refused as a secret
/// store, a file over 4 MiB is too large, and a text is read whole and masked, the parts being cut from what the mask left.
///
/// `stop` says when the person's Pause or the call's budget has ended the work: reading a picture, a PDF or an Office file for what is sent of it is
/// asked to stop as it goes, and a file that was being read then is `failed`, which the caller reads as the stop it was (rule 116, item 3).
pub fn judge_in(path: &str, place: &Place<'_>, roots: &[String], stop: &dyn Fn() -> bool) -> Result<Judged, No> {
    judged_with(path, place, Some(roots), None, &|| (), &opened_at, stop, preview::MAX_BYTES)
}

/// As [`judge_in`] for a file the data plane carries whole (`remote_blob` with a `path:` ref): the same judgement of the path, the secret stores, the
/// mask and the open file, and a larger file, up to [`WHOLE_MAX_BYTES`], because its parts are 900 KiB and not 14,250 bytes.
pub fn judge_in_whole(path: &str, place: &Place<'_>, roots: &[String], stop: &dyn Fn() -> bool) -> Result<Judged, No> {
    judged_with(path, place, Some(roots), None, &|| (), &opened_at, stop, WHOLE_MAX_BYTES)
}

/// As [`judge_in`], and the one file whose real path is `named` is let through though it lies in none of `roots` (rule 116, item 1a): a file the
/// session's or run's own transcript names. Everything else of the judgement holds for it as for a file of the folders: a secret store, key material,
/// a place macOS guards, the open file's identity and where it is, the size, and the mask.
pub fn judge_named(path: &str, place: &Place<'_>, roots: &[String], named: &str, stop: &dyn Fn() -> bool) -> Result<Judged, No> {
    judged_with(path, place, Some(roots), Some(named), &|| (), &opened_at, stop, preview::MAX_BYTES)
}

/// As [`judge_named`], with the larger limit of [`judge_in_whole`].
pub fn judge_named_whole(path: &str, place: &Place<'_>, roots: &[String], named: &str, stop: &dyn Fn() -> bool) -> Result<Judged, No> {
    judged_with(path, place, Some(roots), Some(named), &|| (), &opened_at, stop, WHOLE_MAX_BYTES)
}

/// Whether the person set a folder around `real` to Deny for looking: the innermost chosen folder decides, and two at the same place must both allow.
pub fn denied_to_look(settings: &Policy, real: &str) -> bool {
    // Compared ignoring case, as a disk does: a miss here would open a folder that was set to Deny, so it must not be possible to miss by writing the folder in another case.
    let folder = fold(real.rsplit_once('/').map_or("/", |(folder, _)| if folder.is_empty() { "/" } else { folder }));
    let holders: Vec<_> = settings.folders.iter().filter(|chosen| paths::within(&folder, &fold(&chosen.root))).collect();
    let deepest = holders.iter().map(|chosen| chosen.root.len()).max();
    holders.iter().any(|chosen| Some(chosen.root.len()) == deepest && chosen.verdict(OpClass::See) == Verdict::Deny)
}

/// The real path of a file the person's own device asked to preview by `path` wherever it is (rule 116, item 1c): the whole, canonical path of a
/// regular file, a link at its last segment followed (the real path is what [`judge_named`] then judges, so a link cannot lead into a secret store).
/// Nothing is looked at in a place rule 16 leaves unread: a place macOS guards without Full Disk Access is `full_disk_access`, a hidden folder, `Library`
/// and the like are a secret store.
pub fn anywhere_file(path: &str, place: &Place<'_>) -> Result<String, No> {
    // `~/` is the home folder written short, as the app writes a path under it; it is made whole here and judged as written out.
    let whole;
    let path = match path.strip_prefix("~/") {
        Some(rest) => {
            whole = format!("{}/{rest}", place.home.trim_end_matches('/'));
            whole.as_str()
        }
        None => path,
    };
    if !paths::is_canonical(path) {
        return Err(OUTSIDE_FOLDERS);
    }
    if paths::unread(path, place.home, place.full_disk) {
        return Err(if !place.full_disk && paths::guarded_by_macos(path, place.home) { FULL_DISK_ACCESS } else { SECRET_STORE });
    }
    let meta = fs::metadata(path).map_err(|error| unreadable(&error))?;
    if !meta.file_type().is_file() {
        return Err(NOT_A_FILE);
    }
    let guarded = |reached: &str| !place.full_disk && paths::guarded_by_macos(reached, place.home);
    match paths::resolve_unless(path, Path::new(place.home), Some(&guarded)) {
        Ok(real) => Ok(real),
        Err(Unresolved::Guarded(_)) => Err(FULL_DISK_ACCESS),
        Err(Unresolved::Unreadable(error)) => Err(unreadable(&error)),
        Err(Unresolved::NotAPath | Unresolved::NotCanonical) => Err(NOT_A_FILE),
    }
}

/// The real path of the folder a listing names by `path` (rule 123), or why it is not one to list. The one boundary of a folder listing: the real path, every
/// link followed, must lie in one of `roots` (the folders the run or session works in as the host recorded them, never the call's), and no transcript's naming
/// of a path lets another through. A path that is not whole and canonical (an empty, `.` or `..` segment) is outside; a hidden, protected, `Library` or
/// secret-store place is `secret_store`, one macOS guards `full_disk_access`; what is not a folder is `not_found` with `not_a_folder`. A place outside the
/// folders is said to be outside whether or not it is there.
pub fn judge_folder_in(path: &str, place: &Place<'_>, roots: &[String]) -> Result<String, No> {
    let home = Path::new(place.home);
    let guarded = |reached: &str| !place.full_disk && paths::guarded_by_macos(reached, place.home);
    let outside = |real: &str| !preview::inside(real, roots);
    let refused = |real: &str| {
        if outside(real) {
            Some(OUTSIDE_FOLDERS)
        } else if secret_store(real, place.home, place.own) {
            Some(SECRET_STORE)
        } else if guarded(real) {
            Some(FULL_DISK_ACCESS)
        } else {
            None
        }
    };
    let Some(written) = paths::written(path, home).ok().and_then(|written| written.to_str().map(String::from)).filter(|written| paths::is_canonical(written))
    else {
        return Err(OUTSIDE_FOLDERS);
    };
    if paths::unread(&written, place.home, place.full_disk) {
        return Err(refused(&written).unwrap_or(SECRET_STORE));
    }
    let real = match paths::resolve_unless(path, home, Some(&guarded)) {
        Ok(real) => real,
        Err(Unresolved::Guarded(reached)) => return Err(refused(&reached).unwrap_or(FULL_DISK_ACCESS)),
        Err(Unresolved::Unreadable(error)) => {
            // As for a file: a link on the way that leaves the folders puts a path that lies in them, written, outside them, and what then is missing is still outside.
            let going = paths::reached_unless(path, home, &guarded);
            return Err(if outside(&written) || going.is_some_and(|going| outside(&going)) { OUTSIDE_FOLDERS } else { unreadable(&error) });
        }
        Err(Unresolved::NotAPath | Unresolved::NotCanonical) => return Err(OUTSIDE_FOLDERS),
    };
    if let Some(no) = refused(&real) {
        return Err(no);
    }
    match fs::symlink_metadata(&real) {
        Ok(meta) if meta.is_dir() => Ok(real),
        Ok(_) => Err(NOT_A_FOLDER),
        Err(error) => Err(unreadable(&error)),
    }
}

fn judged(path: &str, place: &Place<'_>, roots: Option<&[String]>) -> Result<Judged, No> {
    judged_after(path, place, roots, &|| ())
}

// `resolved` runs when the path has been judged on its real path and before the disk is looked at again: the moment another writer could change
// what lies on the way (a test makes it so).
fn judged_after(path: &str, place: &Place<'_>, roots: Option<&[String]>, resolved: &dyn Fn()) -> Result<Judged, No> {
    judged_with(path, place, roots, None, resolved, &opened_at, &|| false, preview::MAX_BYTES)
}

// `at` asks an open file where it is (the system's answer, which a test replaces).
#[expect(clippy::too_many_arguments, reason = "the judgement's one body, with the seams its tests replace and the size a reader may be handed")]
fn judged_with(
    path: &str,
    place: &Place<'_>,
    roots: Option<&[String]>,
    named: Option<&str>,
    resolved: &dyn Fn(),
    at: &dyn Fn(&File) -> Option<String>,
    stop: &dyn Fn() -> bool,
    preview_cap: u64,
) -> Result<Judged, No> {
    let guarded = |reached: &str| !place.full_disk && paths::guarded_by_macos(reached, place.home);
    // Outside the folders, but for the one file a transcript names (compared as the folders are, ignoring case): that real path alone.
    let outside = |real: &str| roots.is_some_and(|roots| !preview::inside(real, roots) && !named.is_some_and(|named| fold(named) == fold(real)));
    // What a real path is refused for, judged on the name alone: said first of a place outside the folders, then of a secret store, key material
    // by name, and a place macOS guards.
    let refused = |real: &str| {
        if outside(real) {
            Some(OUTSIDE_FOLDERS)
        } else if secret_store(real, place.home, place.own) || (roots.is_some() && preview::key_material(real.rsplit('/').next().unwrap_or_default())) {
            Some(SECRET_STORE)
        } else if guarded(real) {
            Some(FULL_DISK_ACCESS)
        } else {
            None
        }
    };
    let real = match paths::resolve_unless(path, Path::new(place.home), Some(&guarded)) {
        Ok(real) => real,
        // Not read, so only its name can be judged: a secret store is refused before a permission is asked for.
        Err(Unresolved::Guarded(reached)) => return Err(refused(&reached).unwrap_or(FULL_DISK_ACCESS)),
        // The disk will not say where the path leads. What lies outside the folders is said to be outside whether or not it is there, so a path
        // the folders do not hold cannot be probed for being there, or being a file where a folder should be, or not being let into.
        Err(Unresolved::Unreadable(error)) => {
            // Where the path was going, as far as the disk let it be followed: a link on the way that leads out of the folders puts a path that
            // lies in them, written, outside them, and what then is not there (a link to nothing, a missing name past it) is still outside.
            let written = paths::written(path, Path::new(place.home)).ok().and_then(|written| written.to_str().map(String::from));
            let going = paths::reached_unless(path, Path::new(place.home), &guarded);
            let leaves = |place: Option<String>| place.is_some_and(|place| outside(&place));
            return Err(if leaves(written) || leaves(going) { OUTSIDE_FOLDERS } else { unreadable(&error) });
        }
        Err(Unresolved::NotAPath | Unresolved::NotCanonical) => return Err(NOT_A_FILE),
    };
    // The folders come first: nothing but a refusal to look is said of a place the run or session does not work in.
    if outside(&real) {
        return Err(OUTSIDE_FOLDERS);
    }
    resolved();
    let looked = fs::symlink_metadata(&real).map_err(|error| unreadable(&error))?;
    if !looked.file_type().is_file() {
        return Err(NOT_A_FILE);
    }
    if let Some(no) = refused(&real) {
        return Err(no);
    }
    let file = open(Path::new(&real)).map_err(|error| unreadable(&error))?;
    let opened = file.metadata().map_err(|error| unreadable(&error))?;
    if !opened.file_type().is_file() || numbers(&opened) != numbers(&looked) {
        return Err(FAILED);
    }
    // `O_NOFOLLOW` covers the last segment only: a folder on the way swapped for a link after the path was judged would still open a file the
    // judgement never saw. So the open file says where it is. Where it cannot say, on the systems that can (a Mac, a Linux box), the file is not
    // vouched for: only a system with no way to ask is judged by the path it was reached by.
    let real = match at(&file) {
        Some(found) if found != real => {
            // The system gives one name of a file with several (a hard link, which package stores, local clones and the person's own links make), and not
            // always the one it was reached by. The file is judged by the path it was reached by when that path, walked again with the same resolver,
            // ends at itself with no link on the way and is, by device and number, the file that is open: then the open file is there, and it is that
            // place the judgement was made on. Otherwise (a folder on the way was swapped, a link appeared) what the system said is judged instead.
            if reaches_itself(&real, place, &guarded, numbers(&opened)) {
                real
            } else {
                if let Some(no) = refused(&found) {
                    return Err(no);
                }
                found
            }
        }
        Some(_) => real,
        None if cfg!(any(target_os = "macos", target_os = "linux")) => return Err(FAILED),
        None => real,
    };
    let (folder, name) = real.rsplit_once('/').unwrap_or_default();
    let cap = if roots.is_some() { preview_cap } else { MAX_BYTES };
    let size = match opened.len() {
        0 => return Err(FAILED),
        size if size > cap => return Err(TOO_LARGE),
        size => size,
    };
    let identity = Identity::of(&opened);
    let (folder, name) = (folder.to_owned(), name.to_owned());
    if roots.is_none() {
        return Ok(Judged { file: Some(file), identity, name, folder, size, content: None, suffix: "", pc: None });
    }
    // A preview is read whole from the open file once, and the file must be the one that was judged when it has been. What it is is decided from
    // those bytes (rule 116), and the parts are cut from them, so the file is never handed out as anything it was not judged to be.
    let mut bytes = Vec::with_capacity(usize::try_from(size).map_err(|_| FAILED)?);
    (&file).take(cap + 1).read_to_end(&mut bytes).map_err(|_| FAILED)?;
    if file.metadata().map(|meta| Identity::of(&meta)).ok() != Some(identity) || bytes.len() as u64 != size {
        return Err(FAILED);
    }
    let (content, suffix) = match preview::classify_until(&name, &bytes, stop) {
        Content::Refused => return Err(NOT_PREVIEWABLE),
        // Stopped before the file was known: not a verdict on the file.
        Content::Stopped => return Err(FAILED),
        Content::Drawn(sent) => (sent, ""),
        Content::Text(masked) => (masked, ""),
        Content::PageText(text) => (text, preview::TEXT_NAME),
    };
    match content.len() as u64 {
        0 => Err(FAILED),
        length if length > preview_cap => Err(TOO_LARGE),
        length => Ok(Judged { file: Some(file), identity, name, folder, size: length, content: Some(content), suffix, pc: None }),
    }
}

// Whether `real`, walked again from the start with the resolver that judged it, ends at `real` itself (so no link is on the way that was not before), and
// what lies there is the file that is open: the same device and number. The open file can then be reached at `real`, whatever name the system gives it.
fn reaches_itself(real: &str, place: &Place<'_>, guarded: &dyn Fn(&str) -> bool, open: (u64, u64)) -> bool {
    paths::resolve_unless(real, Path::new(place.home), Some(guarded)).is_ok_and(|again| again == real)
        && fs::symlink_metadata(real).is_ok_and(|meta| meta.file_type().is_file() && numbers(&meta) == open)
}

/// Which note named a picture of a session's transcript.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Named {
    /// The Sylo Pod's note: a path in its chat folder. Legacy: it goes, with its tests, when Sylo 3's relay is retired.
    Pod,
    /// This host's own note: a file the keeper wrote for this session.
    Kept,
    /// A `SendUserFile` call of the session: a file inside one of the session's own folders (no hidden segment anywhere in its path).
    Sent,
}

/// The two Pod stores of Sylo 3's `dev-setup.sh` (the development one and the installed one), in the home folder: the only hidden folders the Pod's shape
/// names. `.sylo-code`, `.sylo-attachments` and every other `.sylo*` are none of them.
const POD_STORES: [&str; 2] = [".sylo3-development", ".sylo"];
/// The hidden folder the keeper writes in, inside a session's working folder.
const KEPT_FOLDER: &str = ".sylo-attachments";

// The folder a picture's path must be in, and the one hidden segment that folder is let through for, when `path` has exactly the shape a note's picture of
// that kind has: `<home>/<store>/pod-data/drive/shared/chat/<conv>/<file>`, or `<root>/.sylo-attachments/<session>/<16 hex>-<name>` (a root of the session's
// own), the file a picture by its extension and neither segment hidden.
fn picture_shape(path: &str, named: Named, home: &str, roots: &[String], session: &str) -> Option<(String, Option<&'static str>)> {
    let picture = |file: &str| !file.is_empty() && !file.starts_with('.') && !file.contains('/') && Media::of_name(file).is_some();
    match named {
        Named::Pod => POD_STORES.iter().find_map(|store| {
            let folder = format!("{home}/{store}/pod-data/drive/shared/chat");
            let rest = path.strip_prefix(&folder)?.strip_prefix('/')?;
            let (conversation, file) = rest.split_once('/')?;
            (!conversation.is_empty() && !conversation.starts_with('.') && !conversation.contains('/') && picture(file)).then_some((folder, Some(*store)))
        }),
        Named::Kept => {
            if !super::ops::is_session(session) {
                return None;
            }
            roots.iter().find_map(|root| {
                let folder = format!("{}/{KEPT_FOLDER}/{session}", root.trim_end_matches('/'));
                let file = path.strip_prefix(&folder)?.strip_prefix('/')?;
                let (random, name) = file.split_once('-')?;
                let made = random.len() == 16 && random.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
                (made && picture(file) && picture(name)).then_some((folder, Some(KEPT_FOLDER)))
            })
        }
        // A file of the session's own folders, at any depth, by its extension, with no hidden segment in it: the shape lets no hidden segment through.
        Named::Sent => roots.iter().find_map(|root| {
            let folder = root.trim_end_matches('/');
            let rest = path.strip_prefix(folder)?.strip_prefix('/')?;
            let file = rest.rsplit('/').next().unwrap_or_default();
            (!folder.is_empty() && !rest.split('/').any(|segment| segment.is_empty() || segment.starts_with('.')) && picture(file))
                .then(|| (folder.to_owned(), None))
        }),
    }
}

/// This process's effective user.
#[cfg(unix)]
#[allow(unsafe_code, reason = "the process's own user is a C call")]
fn own_uid() -> u32 {
    // SAFETY: geteuid takes nothing and cannot fail.
    unsafe { libc::geteuid() }
}

/// Judges and reads a picture a transcript's note names (device-host rule 45, change `host-transcript-pictures`): the one exception to rule 23's hidden
/// folders, for the two exact shapes of [`picture_shape`], and for nothing else. A third shape, [`Named::Sent`] (a picture file inside one of the session's own
/// folders), is no exception: it is judged by the same steps with no hidden segment let through. `judged_with`, `judge` and `secret_store` are not changed and are not
/// reachable by it; this is a judge of its own that shares only their pieces. In order: the path as written has the shape (nothing of the disk is touched
/// yet), and for this host's own note the keeper's ledger lists exactly it, written less than a day before `now`; the path is resolved with a guard that
/// refuses every place reached that is neither on the way to the shape's folder nor inside it, so a link that leads out stops the walk and nothing outside is
/// read, even to be refused; the real path has the shape again; every test of `secret_store` but the one hidden segment, and key material by name; a
/// regular file, the host's own user's, with one name, from 1 byte to 4 MiB; an open that follows no link, the same file, where it says it is, read once.
pub fn judge_transcript_picture(
    path: &str,
    named: Named,
    place: &Place<'_>,
    roots: &[String],
    session: &str,
    keeper: Option<&Keeper>,
    now: SystemTime,
) -> Result<Vec<u8>, No> {
    transcript_picture_with(path, named, place, roots, session, keeper, now, &|| (), &opened_at)
}

#[allow(clippy::too_many_arguments)]
fn transcript_picture_with(
    path: &str,
    named: Named,
    place: &Place<'_>,
    roots: &[String],
    session: &str,
    keeper: Option<&Keeper>,
    now: SystemTime,
    resolved: &dyn Fn(),
    at: &dyn Fn(&File) -> Option<String>,
) -> Result<Vec<u8>, No> {
    // 1. The path as written (rule 16: no `..`, nothing relative or with a `~`), in the shape, before the disk is touched.
    let written = paths::written(path, Path::new(place.home)).map_err(|_| NOT_A_FILE)?;
    if written.to_str() != Some(path) {
        return Err(OUTSIDE_FOLDERS);
    }
    let (folder, hidden) = picture_shape(path, named, place.home, roots, session).ok_or(OUTSIDE_FOLDERS)?;
    if named == Named::Kept && !keeper.is_some_and(|keeper| keeper.kept(path, now)) {
        return Err(NOT_FOUND);
    }
    // 2. Resolved with a guard: a place that is neither on the way to the folder nor in it is never looked at, and a place macOS guards is not either
    // without Full Disk Access.
    let off = |reached: &str| !(within(reached, &folder) || folder.strip_prefix(reached).is_some_and(|rest| rest.starts_with('/')));
    let guarded = |reached: &str| off(reached) || (!place.full_disk && paths::guarded_by_macos(reached, place.home));
    let real = match paths::resolve_unless(path, Path::new(place.home), Some(&guarded)) {
        Ok(real) => real,
        Err(Unresolved::Guarded(reached)) => return Err(if off(&reached) { OUTSIDE_FOLDERS } else { FULL_DISK_ACCESS }),
        Err(Unresolved::Unreadable(error)) => return Err(unreadable(&error)),
        Err(Unresolved::NotAPath | Unresolved::NotCanonical) => return Err(NOT_A_FILE),
    };
    // 3. Where it really is has the shape, in the same folder.
    let same_place = |real: &str| picture_shape(real, named, place.home, roots, session).is_some_and(|(found, _)| found == folder);
    if !same_place(&real) {
        return Err(OUTSIDE_FOLDERS);
    }
    resolved();
    // 4. Every other test of the secret stores, on the real path; the guard of macOS too.
    let refused = |real: &str| {
        if secret_store_but(real, place.home, place.own, hidden.as_slice()) || preview::key_material(real.rsplit('/').next().unwrap_or_default()) {
            Some(SECRET_STORE)
        } else if !place.full_disk && paths::guarded_by_macos(real, place.home) {
            Some(FULL_DISK_ACCESS)
        } else {
            None
        }
    };
    if let Some(no) = refused(&real) {
        return Err(no);
    }
    // 5. A regular file of the host's own user, with one name, of a size a picture can have.
    let looked = fs::symlink_metadata(&real).map_err(|error| unreadable(&error))?;
    if !looked.file_type().is_file() {
        return Err(NOT_A_FILE);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if looked.uid() != own_uid() || looked.nlink() != 1 {
            return Err(OUTSIDE_FOLDERS);
        }
    }
    let cap = preview::MAX_BYTES;
    match looked.len() {
        0 => return Err(FAILED),
        size if size > cap => return Err(TOO_LARGE),
        _ => {}
    }
    // 6. The open follows no link in the last place; the file is the one looked at; it says where it is, and that is in the shape too.
    let file = open(Path::new(&real)).map_err(|error| unreadable(&error))?;
    let opened = file.metadata().map_err(|error| unreadable(&error))?;
    if !opened.file_type().is_file() || numbers(&opened) != numbers(&looked) {
        return Err(FAILED);
    }
    match at(&file) {
        Some(found) if found != real => {
            if !reaches_itself(&real, place, &guarded, numbers(&opened)) {
                // A folder on the way was swapped, or a link appeared: what the system says is judged, held to the same shape.
                if !same_place(&found) {
                    return Err(OUTSIDE_FOLDERS);
                }
                if let Some(no) = refused(&found) {
                    return Err(no);
                }
            }
        }
        Some(_) => {}
        None if cfg!(any(target_os = "macos", target_os = "linux")) => return Err(FAILED),
        None => {}
    }
    let identity = Identity::of(&opened);
    let mut bytes = Vec::with_capacity(usize::try_from(looked.len()).map_err(|_| FAILED)?);
    (&file).take(cap + 1).read_to_end(&mut bytes).map_err(|_| FAILED)?;
    if file.metadata().map(|meta| Identity::of(&meta)).ok() != Some(identity) || bytes.len() as u64 != identity.size {
        return Err(FAILED);
    }
    Ok(bytes)
}

/// Makes what is served of picture `n` (from 1) of a transcript from its `bytes`, whichever way they were found: they must be a picture of the kind the line
/// said (a PDF, an Office file, text, or another kind of picture is `not_previewable`), and only the stripped copy `preview` makes of it is held and served,
/// under the name `picture-<n>.<ext>` (no path segment ever leaves the host). `stop` is the person's Pause or the call's budget.
pub fn picture_content(n: u64, media: Media, bytes: &[u8], stop: &dyn Fn() -> bool) -> Result<Judged, No> {
    let name = format!("picture-{n}.{}", media.ext());
    if bytes.is_empty() || super::code::carried::kind_of(bytes, media.ext()).is_none() {
        return Err(NOT_PREVIEWABLE);
    }
    match preview::classify_until(&name, bytes, stop) {
        Content::Drawn(sent) => match sent.len() as u64 {
            0 => Err(FAILED),
            length if length > preview::MAX_BYTES => Err(TOO_LARGE),
            _ => Ok(Judged::of_bytes(name, sent)),
        },
        Content::Stopped => Err(FAILED),
        Content::Refused | Content::Text(_) | Content::PageText(_) => Err(NOT_PREVIEWABLE),
    }
}

/// The real path an open file is at, where the system says: asked of the file itself, so no link in the path can have moved it.
#[cfg(target_os = "macos")]
fn opened_at(file: &File) -> Option<String> {
    use std::os::fd::AsRawFd;
    let mut path = vec![0u8; libc::PATH_MAX as usize + 1];
    // SAFETY: `F_GETPATH` writes the file's path, ended by a NUL, into a buffer of at least `PATH_MAX` bytes, which `path` is.
    #[allow(unsafe_code)]
    let found = unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETPATH, path.as_mut_ptr()) };
    if found == -1 {
        return None;
    }
    let end = path.iter().position(|&byte| byte == 0)?;
    path.truncate(end);
    String::from_utf8(path).ok()
}

#[cfg(target_os = "linux")]
fn opened_at(file: &File) -> Option<String> {
    use std::os::fd::AsRawFd;
    fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd())).ok()?.to_str().map(String::from)
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn opened_at(_: &File) -> Option<String> {
    None
}

/// One part of a held file.
#[derive(Debug, PartialEq, Eq)]
pub struct Part {
    pub parts: u64,
    pub size: u64,
    pub bytes: Vec<u8>,
    /// What follows the file's name in the header of the part (rule 116): nothing, or `.txt`.
    pub suffix: &'static str,
    /// The name the held bytes go by: the real path's last segment for a file, `picture-<n>.<ext>` for a picture of a transcript.
    pub name: String,
}

#[derive(Debug)]
struct Held {
    path: String,
    /// What the parts of a held picture are named (`picture-<n>.<ext>`), or the real path's last segment of a file.
    name: String,
    file: Option<File>,
    identity: Identity,
    /// What the parts are cut from, for a preview; none for a file read from the file itself.
    content: Option<Vec<u8>>,
    /// What follows the name in the parts' header (see `Judged`).
    suffix: &'static str,
    /// A PC's file, read through its own handle (see `Judged`).
    pc: Option<Box<dyn Bytes>>,
    /// What is handed out, in bytes: the file's size, or the masked text's.
    size: u64,
    parts: u64,
    used_at: u64,
}

#[derive(Debug, Default)]
struct State {
    /// The file judged for the call that is running, until the call takes it or ends: calls run one at a time.
    staged: Option<(String, Judged)>,
    /// The file each work holds open, to read its later parts from.
    held: HashMap<String, Held>,
}

/// The files being handed out: the one judged for the running call, and the one each work holds open (rule 97). A file is let go after its
/// last part, after `IDLE_MS` without a call for it, when its work starts another, when the work ends and when the host is paused.
#[derive(Debug, Default)]
pub struct Uploads(Mutex<State>);

impl Uploads {
    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Keeps the file judged for the call, for its Ask to name and its part 1 to take.
    pub fn stage(&self, call_id: &str, judged: Judged) {
        self.lock().staged = Some((String::from(call_id), judged));
    }

    /// The names the Ask shows of the call's file, and what it is bound to.
    pub fn staged(&self, call_id: &str) -> Option<(String, String, u64, Value)> {
        let state = self.lock();
        let (_, judged) = state.staged.as_ref().filter(|(staged, _)| staged == call_id)?;
        Some((judged.name.clone(), judged.folder.clone(), judged.size, judged.expected()))
    }

    /// The file judged for the call, once: part 1 holds it from here.
    pub fn take(&self, call_id: &str) -> Option<Judged> {
        let mut state = self.lock();
        match state.staged.take() {
            Some((staged, judged)) if staged == call_id => Some(judged),
            other => {
                state.staged = other;
                None
            }
        }
    }

    /// Lets go of a file judged for a call that ended without taking it.
    pub fn forget(&self, call_id: &str) {
        let mut state = self.lock();
        if state.staged.as_ref().is_some_and(|(staged, _)| staged == call_id) {
            state.staged = None;
        }
    }

    /// Holds `judged` for the work, in place of any file it held, to read the parts of `path` from.
    pub fn hold(&self, work: &str, path: &str, judged: Judged, now: u64) {
        let mut state = self.lock();
        Self::prune(&mut state, now);
        if !state.held.contains_key(work)
            && state.held.len() >= MAX_HELD
            && let Some(oldest) = state.held.iter().min_by_key(|(_, held)| held.used_at).map(|(work, _)| work.clone())
        {
            state.held.remove(&oldest);
        }
        let held = Held {
            path: String::from(path),
            name: judged.name,
            file: judged.file,
            identity: judged.identity,
            content: judged.content,
            suffix: judged.suffix,
            pc: judged.pc,
            size: judged.size,
            parts: judged.size.div_ceil(PART),
            used_at: now,
        };
        state.held.insert(String::from(work), held);
    }

    /// Part number `part` (from 1) of the file the work holds, and of nothing else (rule 97): a work with none held, a different `path` or a
    /// part past the last is `not_found`, and a file whose size or time of last change moved is `failed`. The last part lets the file go.
    pub fn read(&self, work: &str, path: &str, part: u64, now: u64) -> Result<Part, No> {
        let mut state = self.lock();
        Self::prune(&mut state, now);
        let held = state.held.get_mut(work).filter(|held| held.path == path && (1..=held.parts).contains(&part)).ok_or(NOT_FOUND)?;
        let (parts, size, suffix, name) = (held.parts, held.size, held.suffix, held.name.clone());
        let unchanged = |file: &File, identity: &Identity| file.metadata().is_ok_and(|meta| Identity::of(&meta) == *identity);
        let offset = (part - 1) * PART;
        let mut bytes = vec![0; usize::try_from(PART.min(size - offset)).map_err(|_| FAILED)?];
        let file = held.file.as_ref();
        // A preview is served from memory, but its file is still looked at: one that changed since part 1 is not read from again. Bytes that came from a
        // transcript's line have no file. A PC's file checks itself at each read.
        let read = if let Some(pc) = held.pc.as_mut() {
            pc.read_at(offset, &mut bytes).is_ok()
        } else {
            file.is_none_or(|file| unchanged(file, &held.identity))
                && match (&held.content, file) {
                    (Some(content), _) => {
                        let from = usize::try_from(offset).map_err(|_| FAILED)?;
                        let to = from + bytes.len();
                        bytes.copy_from_slice(&content[from..to]);
                        true
                    }
                    (None, Some(mut file)) => file.seek(SeekFrom::Start(offset)).and_then(|_| file.read_exact(&mut bytes)).is_ok(),
                    (None, None) => false,
                }
        };
        // A file that moved under the reader is not read again.
        if !read || !file.is_none_or(|file| unchanged(file, &held.identity)) {
            state.held.remove(work);
            return Err(FAILED);
        }
        held.used_at = now;
        if part == parts {
            state.held.remove(work);
        }
        Ok(Part { parts, size, bytes, suffix, name })
    }

    /// The work ended: its file is let go.
    pub fn end_work(&self, work: &str) {
        self.lock().held.remove(work);
    }

    /// The host was paused: every file is let go, and so is the one judged for a call.
    pub fn clear(&self) {
        let mut state = self.lock();
        state.held.clear();
        state.staged = None;
    }

    /// Lets go of the files nobody has asked for in `IDLE_MS`.
    pub fn idle(&self, now: u64) {
        Self::prune(&mut self.lock(), now);
    }

    fn prune(state: &mut State, now: u64) {
        state.held.retain(|_, held| now.saturating_sub(held.used_at) < IDLE_MS);
    }

    /// How many works hold a file.
    #[cfg(test)]
    pub fn holding(&self) -> usize {
        self.lock().held.len()
    }
}

/// Whole files for the tests of this host: a picture and a PDF of exactly `len` bytes with nothing in them but a body of bytes that is no words, a PNG
/// whose pixel data is the padding and a PDF whose one object is an image of it.
#[cfg(all(test, unix))]
pub(crate) mod fixtures {
    pub(crate) fn png_of(len: usize) -> Vec<u8> {
        let chunk = |name: &[u8], data: &[u8]| [&u32::try_from(data.len()).expect("a size").to_be_bytes()[..], name, data, &[0; 4]].concat();
        let (head, end) = ([&b"\x89PNG\r\n\x1a\n"[..], &chunk(b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])].concat(), chunk(b"IEND", &[]));
        let pad: Vec<u8> = (0..len - head.len() - end.len() - 12).map(|at| u8::try_from(at.wrapping_mul(7) % 253).expect("a byte")).collect();
        [head, chunk(b"IDAT", &pad), end].concat()
    }

    /// A PDF of exactly `len` bytes that draws the words "hello" on one page in a standard font, as a producer writes it (a page tree, a font, a content
    /// stream), so that the host's PDF engine reads what it shows. The length is made up with spaces inside the content stream.
    pub(crate) fn pdf_of(len: usize) -> Vec<u8> {
        pdf_page("hello", len)
    }

    /// As [`pdf_of`], the page drawing `words`, in at least `len` bytes (or as few as it takes).
    pub(crate) fn pdf_page(words: &str, len: usize) -> Vec<u8> {
        let content = format!("BT /F1 12 Tf 72 700 Td ({words}) Tj ET");
        let build = |pad: usize| {
            let stream = format!("{content}{}", " ".repeat(pad));
            format!(
                "%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 3 0 R >>\nendobj\n3 0 obj\n<< /Type /Pages /Kids [4 0 R] /Count 1 >>\nendobj\n\
                 4 0 obj\n<< /Type /Page /Parent 3 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 2 0 R >>\nendobj\n\
                 5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n\
                 2 0 obj\n<< /Length {} >>\nstream\n{stream}\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
                stream.len()
            )
            .into_bytes()
        };
        // The length's digits are part of the file, so the padding is found by trying the few lengths that fit.
        let bare = build(0).len();
        let mut pad = len.saturating_sub(bare);
        while build(pad).len() > len && pad > 0 {
            pad -= 1;
        }
        build(pad)
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::fs;

    use super::fixtures;
    use std::os::unix::fs::symlink;

    use super::{
        FAILED, FOLDERS, FULL_DISK_ACCESS, IDLE_MS, MAX_BYTES, NOT_A_FILE, NOT_FOUND, NOT_PREVIEWABLE, OUTSIDE_FOLDERS, PART, Place, SECRET_STORE, TOO_LARGE,
        Uploads, WHOLE_MAX_BYTES, anywhere_file, judge, judge_in, judge_in_whole, judge_named, judged_after, judged_with, secret_store,
    };
    use super::{Named, picture_content, picture_shape, transcript_picture_with};
    use crate::hands::code::attach::{Attached, KEPT_FOR, Keeper, Kind};
    use crate::hands::code::sessions::Media;
    use crate::hands::testing::TempDir;

    const START: u64 = 1_800_000_000_000;

    fn place<'a>(home: &'a str, own: &'a [std::path::PathBuf]) -> Place<'a> {
        Place { home, full_disk: true, own }
    }

    // A file that begins as a PDF does, and one as a PNG does, each several parts long.
    fn files(home: &TempDir) -> (Vec<u8>, Vec<u8>) {
        let (pdf, png) = (fixtures::pdf_of(300_015), fixtures::png_of(300_016));
        fs::write(home.path().join("brief.pdf"), &pdf).expect("a file");
        fs::write(home.path().join("picture.png"), &png).expect("a file");
        (pdf, png)
    }

    fn all_parts(uploads: &Uploads, work: &str, path: &str, now: u64) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut part = 1;
        loop {
            let read = uploads.read(work, path, part, now).expect("a part");
            bytes.extend_from_slice(&read.bytes);
            if part == read.parts {
                return bytes;
            }
            part += 1;
        }
    }

    #[test]
    fn a_pdf_and_a_png_come_out_in_parts_that_join_to_the_file() {
        let home = TempDir::new("upload-parts");
        let root = home.canonical();
        let (pdf, png) = files(&home);
        let uploads = Uploads::default();
        for (name, expected) in [("brief.pdf", pdf), ("picture.png", png)] {
            let path = format!("~/{name}");
            let judged = judge(&path, &place(&root, &[])).expect("a file to hand out");
            assert_eq!((judged.name.as_str(), judged.folder.as_str(), judged.size), (name, root.as_str(), expected.len() as u64));
            uploads.hold("work-1", &path, judged, START);
            let joined = all_parts(&uploads, "work-1", &path, START);
            assert!(joined == expected, "{name} comes back byte for byte");
            assert!(expected.len() as u64 > 20 * PART);
            assert_eq!(uploads.holding(), 0, "the last part lets the file go");
            assert_eq!(uploads.read("work-1", &path, 1, START), Err(NOT_FOUND));
        }
    }

    #[test]
    fn a_part_is_14250_bytes_and_one_past_the_last_is_not_there() {
        let home = TempDir::new("upload-edges");
        let root = home.canonical();
        fs::write(home.path().join("two.bin"), vec![7_u8; 14_251]).expect("a file");
        let uploads = Uploads::default();
        uploads.hold("w", "~/two.bin", judge("~/two.bin", &place(&root, &[])).expect("a file"), START);
        assert_eq!(uploads.read("w", "~/two.bin", 3, START), Err(NOT_FOUND));
        assert_eq!(uploads.read("w", "~/two.bin", 0, START), Err(NOT_FOUND));
        let first = uploads.read("w", "~/two.bin", 1, START).expect("part 1");
        assert_eq!((first.parts, first.size, first.bytes.len() as u64), (2, 14_251, PART));
        assert_eq!(uploads.read("w", "~/two.bin", 2, START).expect("part 2").bytes, vec![7]);
        // A part may be asked for again before the last, and in any order, from the file held.
        uploads.hold("w", "~/two.bin", judge("~/two.bin", &place(&root, &[])).expect("a file"), START);
        assert_eq!(uploads.read("w", "~/two.bin", 2, START).expect("part 2 first").bytes, vec![7]);
    }

    #[test]
    fn a_later_part_reads_only_the_file_the_work_holds() {
        let home = TempDir::new("upload-held");
        let root = home.canonical();
        files(&home);
        let uploads = Uploads::default();
        // No file held for the work: asking for part 2 first cannot skip part 1's judgement.
        assert_eq!(uploads.read("w", "~/brief.pdf", 2, START), Err(NOT_FOUND));
        uploads.hold("w", "~/brief.pdf", judge("~/brief.pdf", &place(&root, &[])).expect("a file"), START);
        assert_eq!(uploads.read("w", "~/picture.png", 2, START), Err(NOT_FOUND), "another path");
        assert_eq!(uploads.read("other", "~/brief.pdf", 2, START), Err(NOT_FOUND), "another work");
        assert!(uploads.read("w", "~/brief.pdf", 2, START).is_ok());
        // The same work starting another file lets the first go.
        uploads.hold("w", "~/picture.png", judge("~/picture.png", &place(&root, &[])).expect("a file"), START);
        assert_eq!(uploads.read("w", "~/brief.pdf", 3, START), Err(NOT_FOUND));
        assert!(uploads.read("w", "~/picture.png", 3, START).is_ok());
        uploads.end_work("w");
        assert_eq!(uploads.read("w", "~/picture.png", 4, START), Err(NOT_FOUND));
        assert_eq!(uploads.holding(), 0);
    }

    #[test]
    fn a_file_is_let_go_when_idle_and_on_a_pause() {
        let home = TempDir::new("upload-idle");
        let root = home.canonical();
        files(&home);
        let uploads = Uploads::default();
        let hold = |work: &str| uploads.hold(work, "~/brief.pdf", judge("~/brief.pdf", &place(&root, &[])).expect("a file"), START);
        hold("w");
        assert!(uploads.read("w", "~/brief.pdf", 1, START + IDLE_MS - 1).is_ok(), "a part within the time keeps it");
        assert!(uploads.read("w", "~/brief.pdf", 2, START + 2 * IDLE_MS - 2).is_ok(), "and the time runs from that part");
        assert_eq!(uploads.read("w", "~/brief.pdf", 3, START + 3 * IDLE_MS), Err(NOT_FOUND));
        hold("w");
        uploads.idle(START + IDLE_MS);
        assert_eq!(uploads.holding(), 0);
        hold("a");
        hold("b");
        uploads.clear();
        assert_eq!(uploads.holding(), 0);
    }

    #[test]
    fn a_file_that_changes_between_parts_fails_and_is_not_read_again() {
        let home = TempDir::new("upload-changes");
        let root = home.canonical();
        files(&home);
        let uploads = Uploads::default();
        let path = home.path().join("brief.pdf");
        uploads.hold("w", "~/brief.pdf", judge("~/brief.pdf", &place(&root, &[])).expect("a file"), START);
        assert!(uploads.read("w", "~/brief.pdf", 1, START).is_ok());
        let mut grown = fs::read(&path).expect("the file");
        grown.push(0);
        fs::write(&path, grown).expect("a longer file");
        assert_eq!(uploads.read("w", "~/brief.pdf", 2, START), Err(FAILED));
        assert_eq!(uploads.read("w", "~/brief.pdf", 3, START), Err(NOT_FOUND), "nothing is held after it");
        // A rewrite of the same length is a change too, by the time it last changed.
        uploads.hold("w", "~/brief.pdf", judge("~/brief.pdf", &place(&root, &[])).expect("a file"), START);
        std::thread::sleep(std::time::Duration::from_millis(20));
        let same = fs::read(&path).expect("the file");
        fs::write(&path, same).expect("the same bytes");
        assert_eq!(uploads.read("w", "~/brief.pdf", 2, START), Err(FAILED));
    }

    #[test]
    fn what_is_not_a_regular_file_is_not_found_and_so_is_a_path_that_cannot_be_followed() {
        let home = TempDir::new("upload-kinds");
        let root = home.canonical();
        files(&home);
        home.make_dir("Folder");
        symlink(home.path().join("loop-b"), home.path().join("loop-a")).expect("a link");
        symlink(home.path().join("loop-a"), home.path().join("loop-b")).expect("a link");
        symlink(home.path().join("nowhere"), home.path().join("dangling")).expect("a link");
        let judged = |path: &str| judge(path, &place(&root, &[])).err();
        assert_eq!(judged("~/Folder"), Some(NOT_A_FILE));
        assert_eq!(judged("~"), Some(NOT_A_FILE));
        assert_eq!(judged("/dev/null"), Some(NOT_A_FILE));
        assert_eq!(judged("~/loop-a"), Some(NOT_A_FILE));
        assert_eq!(judged("~/nothing.pdf"), Some(NOT_FOUND));
        assert_eq!(judged("~/dangling"), Some(NOT_FOUND));
        assert_eq!(judged("~/brief.pdf/inside"), Some(NOT_FOUND));
        assert_eq!(judged(&format!("~/{}", "x".repeat(300))), Some(NOT_A_FILE));
        fs::write(home.path().join("empty"), b"").expect("an empty file");
        assert_eq!(judged("~/empty"), Some(FAILED));
        let big = fs::File::create(home.path().join("big")).expect("a file");
        big.set_len(MAX_BYTES + 1).expect("a sparse file");
        assert_eq!(judged("~/big"), Some(TOO_LARGE));
        let edge = fs::File::create(home.path().join("edge")).expect("a file");
        edge.set_len(MAX_BYTES).expect("a sparse file");
        assert_eq!(judge("~/edge", &place(&root, &[])).expect("a file at the cap").size, MAX_BYTES);
        assert_eq!(MAX_BYTES.div_ceil(PART), 4_710);
    }

    #[test]
    fn the_secret_stores_are_refused_by_where_they_really_are() {
        let home = TempDir::new("upload-secrets");
        let root = home.canonical();
        let own = home.path().join("Library/Application Support/im.sylo.desktop");
        fs::create_dir_all(own.join("home")).expect("the host's folder");
        fs::write(own.join("home/local.json"), "{}").expect("the per-boot secret");
        fs::write(own.join("settings.json"), "{}").expect("the settings");
        let own = vec![fs::canonicalize(&own).expect("canonical")];
        for place_in_home in [
            ".ssh/id_ed25519",
            ".ssh/keys/nested/id",
            ".gnupg/pubring.kbx",
            ".aws/credentials",
            ".kube/config",
            ".config/gcloud/credentials.db",
            "Library/Keychains/login.keychain-db",
            "LIBRARY/KEYCHAINS/login.keychain-db",
            ".SSH/id_rsa",
            ".docker/config.json",
            ".config/Gcloud/legacy",
        ] {
            let path = home.path().join(place_in_home);
            fs::create_dir_all(path.parent().expect("a folder")).expect("folders");
            fs::write(&path, "SECRET").expect("a file");
        }
        for name in [".env", "prod.env", ".ENV.local", ".envrc", "PROD.ENV", "x.Env"] {
            fs::write(home.path().join(name), "KEY=1").expect("a file");
        }
        for path in [
            "~/.ssh/id_ed25519",
            "~/.ssh/keys/nested/id",
            "~/.gnupg/pubring.kbx",
            "~/.aws/credentials",
            "~/.kube/config",
            "~/.config/gcloud/credentials.db",
            "~/Library/Keychains/login.keychain-db",
            "~/LIBRARY/KEYCHAINS/login.keychain-db",
            "~/.docker/config.json",
            "~/.env",
            "~/prod.env",
            "~/.ENV.local",
            "~/.envrc",
            "~/PROD.ENV",
            "~/x.Env",
            "~/Library/Application Support/im.sylo.desktop/home/local.json",
            "~/Library/Application Support/im.sylo.desktop/settings.json",
        ] {
            assert_eq!(judge(path, &place(&root, &own)).err(), Some(SECRET_STORE), "{path}");
        }
        // A name that only looks like a listed one is none of them.
        fs::write(home.path().join("environment.txt"), "x").expect("a file");
        files(&home);
        for path in ["~/environment.txt", "~/brief.pdf"] {
            assert!(judge(path, &place(&root, &own)).is_ok(), "{path}");
        }
        assert!(secret_store("/Library/Keychains/System.keychain", "/Users/ana", &[]));
        assert!(secret_store("/users/ANA/.Ssh/id", "/Users/ana", &[]));
        assert!(!secret_store("/Users/ana/Sylo/ssh/id", "/Users/ana", &[]));
    }

    // Rule 23's protected places are none to hand out: a hidden segment, the whole of Library, and all outside the home folder.
    #[test]
    fn the_places_rule_23_protects_are_never_handed_out_and_ordinary_folders_are() {
        let home = "/Users/ana";
        for path in [
            "/Users/ana/Library/Application Support/Google/Chrome/Default/Cookies",
            "/Users/ana/Library/Application Support/Google/Chrome/Default/Login Data",
            "/Users/ana/Library/Messages/chat.db",
            "/Users/ana/library/messages/chat.db",
            "/Users/ana/.netrc",
            "/Users/ana/.git-credentials",
            "/Users/ana/.config/gh/hosts.yml",
            "/Users/ana/.npmrc",
            "/Users/ana/.sylo3-development/x",
            "/Users/ana/Documents/.hidden/x.pdf",
            "/Users/anabel/Documents/cv.pdf",
            "/etc/hosts",
            "/private/etc/hosts",
        ] {
            assert!(secret_store(path, home, &[]), "{path}");
        }
        for path in ["/Users/ana/Documents/cv.pdf", "/Users/ana/Desktop/x.png", "/Users/ana/Sylo/ssh/id", "/Volumes/Work/a.pdf"] {
            assert!(!secret_store(path, home, &[]), "{path}");
        }
        // A home folder or path that is not canonical protects everything.
        assert!(secret_store("/Users/ana/Documents/../.netrc", home, &[]));
        assert!(secret_store("/Users/ana/Documents/cv.pdf", "/Users/ana/", &[]));
    }

    #[test]
    fn a_file_in_a_protected_place_of_a_home_folder_is_refused_even_without_full_disk_access() {
        let home = TempDir::new("upload-protected");
        let root = home.canonical();
        for folder in [".config/gh", "Library/Messages", "Library/Application Support/Google/Chrome/Default", "Documents", "Desktop"] {
            home.make_dir(folder);
        }
        for file in [
            ".netrc",
            ".git-credentials",
            ".config/gh/hosts.yml",
            "Library/Messages/chat.db",
            "Library/Application Support/Google/Chrome/Default/Cookies",
            "Documents/.hidden",
        ] {
            home.write(file, "SECRET");
        }
        home.write("Desktop/x.png", "png");
        for place in [place(&root, &[]), Place { home: &root, full_disk: false, own: &[] }] {
            for path in [
                "~/.netrc",
                "~/.git-credentials",
                "~/.config/gh/hosts.yml",
                "~/Library/Messages/chat.db",
                "~/Library/Application Support/Google/Chrome/Default/Cookies",
                "~/Documents/.hidden",
                "/etc/hosts",
            ] {
                assert_eq!(judge(path, &place).err(), Some(SECRET_STORE), "{path} with full disk access {}", place.full_disk);
            }
        }
        assert!(judge("~/Desktop/x.png", &place(&root, &[])).is_ok());
    }

    #[test]
    fn a_link_in_an_allowed_folder_is_judged_by_where_it_leads() {
        let home = TempDir::new("upload-links");
        let root = home.canonical();
        home.make_dir(".ssh");
        home.write(".ssh/id_ed25519", "PRIVATE");
        home.write(".env", "KEY=1");
        home.make_dir("Sylo");
        home.make_dir("Plain");
        home.write("Plain/ok.png", "png");
        symlink(home.path().join(".ssh/id_ed25519"), home.path().join("Sylo/cat.png")).expect("a link");
        symlink(home.path().join(".ssh"), home.path().join("Sylo/ssh")).expect("a link");
        symlink(home.path().join(".env"), home.path().join("Sylo/notes.txt")).expect("a link");
        symlink(home.path().join("Sylo/cat.png"), home.path().join("Sylo/twice.png")).expect("a link of a link");
        symlink(home.path().join("Plain/ok.png"), home.path().join("Sylo/fine.png")).expect("a link");
        for path in ["~/Sylo/cat.png", "~/Sylo/ssh/id_ed25519", "~/Sylo/notes.txt", "~/Sylo/twice.png", &format!("{root}/Sylo/cat.png")] {
            assert_eq!(judge(path, &place(&root, &[])).err(), Some(SECRET_STORE), "{path}");
        }
        let fine = judge("~/Sylo/fine.png", &place(&root, &[])).expect("a link to an ordinary file");
        assert_eq!((fine.name.as_str(), fine.folder.as_str()), ("ok.png", format!("{root}/Plain").as_str()), "named as the host read it");
    }

    #[test]
    fn a_place_macos_guards_needs_full_disk_access_unless_it_is_a_secret_store() {
        let home = TempDir::new("upload-guarded");
        let root = home.canonical();
        home.make_dir("Documents");
        home.write("Documents/a.pdf", "pdf");
        home.write("Documents/.env", "KEY=1");
        home.make_dir("Sylo");
        symlink(home.path().join("Documents/a.pdf"), home.path().join("Sylo/a.pdf")).expect("a link");
        symlink(home.path().join("Documents/.env"), home.path().join("Sylo/b.pdf")).expect("a link");
        let without = Place { home: &root, full_disk: false, own: &[] };
        for path in ["~/Documents/a.pdf", "~/Sylo/a.pdf", "~/Downloads/a.pdf", "/Volumes/Work/a.pdf"] {
            assert_eq!(judge(path, &without).err(), Some(FULL_DISK_ACCESS), "{path}");
        }
        assert_eq!(judge("~/Sylo/b.pdf", &without).err(), Some(SECRET_STORE), "a secret store is told as one, not as a missing permission");
        assert_eq!(judge("~/Documents/.env", &without).err(), Some(SECRET_STORE));
        assert!(judge("~/Documents/a.pdf", &place(&root, &[])).is_ok(), "with it, the file is read");
        assert!(judge("~/Sylo/a.pdf", &place(&root, &[])).is_ok());
    }

    #[test]
    fn a_file_the_system_will_not_open_needs_the_folders_permission() {
        use std::os::unix::fs::PermissionsExt;

        let home = TempDir::new("upload-denied");
        let root = home.canonical();
        home.write("locked.pdf", "pdf");
        fs::set_permissions(home.path().join("locked.pdf"), fs::Permissions::from_mode(0o000)).expect("no access");
        // A person who can read it anyway (root) has no refusal to see.
        if fs::File::open(home.path().join("locked.pdf")).is_err() {
            assert_eq!(judge("~/locked.pdf", &place(&root, &[])).err(), Some(FOLDERS));
        }
    }

    // The folders a run or session works in are `proj` and `extra`; `other` is a folder the person may have chosen that it does not work in.
    fn preview(home: &TempDir) -> (String, Vec<String>) {
        let root = home.canonical();
        for folder in ["proj/docs", "proj/.git", "extra", "other"] {
            home.make_dir(folder);
        }
        let roots = vec![format!("{root}/proj"), format!("{root}/extra")];
        (root, roots)
    }

    // Every part of a held file, joined.
    fn joined(uploads: &Uploads, path: &str) -> (Vec<u8>, u64) {
        let mut bytes = Vec::new();
        let mut part = 1;
        loop {
            let read = uploads.read("w", path, part, START).expect("a part");
            bytes.extend_from_slice(&read.bytes);
            if part == read.parts {
                return (bytes, read.size);
            }
            part += 1;
        }
    }

    #[test]
    fn a_preview_reads_bytes_whole_and_shows_a_text_as_written() {
        let home = TempDir::new("preview-parts");
        let (root, roots) = preview(&home);
        let token = "t".repeat(40);
        let note = format!("# Plan\n\nsecret: {token}\n{}", "a line of the plan\n".repeat(2000));
        home.write("proj/docs/plan.md", &note);
        let (pdf, png) = files(&home);
        fs::rename(home.path().join("brief.pdf"), home.path().join("extra/brief.pdf")).expect("a move");
        fs::rename(home.path().join("picture.png"), home.path().join("proj/docs/picture.png")).expect("a move");
        home.write("proj/Makefile", "all:\n\t# Your verification code is 482913.\n");
        fs::write(home.path().join("proj/blob"), [0xff_u8, 0xfe, 0x00, 0x01]).expect("a file");
        home.write("proj/app.conf", &format!("token = {token}\n"));
        let uploads = Uploads::default();
        let take = |path: &str| {
            let judged = judge_in(path, &place(&root, &[]), &roots, &|| false).expect("a file of the folders");
            uploads.hold("w", path, judged, START);
            joined(&uploads, path)
        };
        let (text, size) = take("~/proj/docs/plan.md");
        let text = String::from_utf8(text).expect("a text");
        assert!(text.starts_with(&format!("# Plan\n\nsecret: {token}\n")), "as written");
        assert_eq!(size, text.len() as u64, "the size is the text's");
        assert!(size > PART, "and it comes in more than one part");
        let (got, size) = take("~/extra/brief.pdf");
        assert!(got == pdf && size == pdf.len() as u64, "a pdf is bytes, never masked");
        let (got, _) = take(&format!("{root}/proj/docs/picture.png"));
        assert!(got == png, "a png too, by its absolute path");
        let (got, _) = take("~/proj/Makefile");
        assert_eq!(String::from_utf8(got).expect("text"), "all:\n\t# Your verification code is 482913.\n", "no extension and valid UTF-8 is text");
        let (got, _) = take("~/proj/app.conf");
        assert_eq!(String::from_utf8(got).expect("text"), format!("token = {token}\n"), "a name no list holds is as written");
        assert_eq!(
            judge_in("~/proj/blob", &place(&root, &[]), &roots, &|| false).err(),
            Some(NOT_PREVIEWABLE),
            "bytes that are no picture or PDF are not handed out"
        );
    }

    #[test]
    fn a_token_that_a_part_would_cut_is_shown_whole_as_written() {
        let home = TempDir::new("preview-cut");
        let (root, roots) = preview(&home);
        let token = "k".repeat(64);
        let mut text = "x".repeat(usize::try_from(PART).expect("a size") - 20);
        text.push(' ');
        text.push_str(&token);
        text.push_str(" and the rest of it\n");
        home.write("proj/a.txt", &text);
        let uploads = Uploads::default();
        uploads.hold("w", "~/proj/a.txt", judge_in("~/proj/a.txt", &place(&root, &[]), &roots, &|| false).expect("a file"), START);
        let (got, size) = joined(&uploads, "~/proj/a.txt");
        assert_eq!(String::from_utf8(got).expect("text"), text, "as written, whole across the parts");
        assert_eq!(size, text.len() as u64);
    }

    #[test]
    fn a_preview_refuses_what_lies_outside_the_folders_however_the_path_gets_there() {
        let home = TempDir::new("preview-outside");
        let (root, roots) = preview(&home);
        home.write("other/a.md", "# other");
        home.write("proj/docs/plan.md", "# plan");
        home.write("Top.md", "# top");
        symlink(home.path().join("other/a.md"), home.path().join("proj/out.md")).expect("a link out");
        symlink(home.path().join("other"), home.path().join("proj/folder")).expect("a folder link out");
        symlink(home.path().join("proj/docs/plan.md"), home.path().join("other/in.md")).expect("a link in");
        for path in ["~/other/a.md", "~/proj/out.md", "~/proj/folder/a.md", "~/Top.md", &format!("{root}/other/a.md"), "~/proj/folder", "~/other", "/etc/hosts"]
        {
            assert_eq!(judge_in(path, &place(&root, &[]), &roots, &|| false).err(), Some(OUTSIDE_FOLDERS), "{path}");
        }
        // A folder by name is no neighbour of a longer name, and the roots are compared by real path.
        home.make_dir("proj-two");
        home.write("proj-two/b.md", "# b");
        assert_eq!(judge_in("~/proj-two/b.md", &place(&root, &[]), &roots, &|| false).err(), Some(OUTSIDE_FOLDERS));
        // A link outside that leads in is the file it leads to, which is in the folders.
        assert!(judge_in("~/other/in.md", &place(&root, &[]), &roots, &|| false).is_ok());
        // Without any folder nothing is read.
        assert_eq!(judge_in("~/proj/docs/plan.md", &place(&root, &[]), &[], &|| false).err(), Some(OUTSIDE_FOLDERS));
        // Nothing is said of a file that is not there but that it is not: a path with no file in the folders, a file that is not one.
        assert_eq!(judge_in("~/proj/docs/none.md", &place(&root, &[]), &roots, &|| false).err(), Some(NOT_FOUND));
        assert_eq!(judge_in("~/proj/docs", &place(&root, &[]), &roots, &|| false).err(), Some(NOT_A_FILE));
    }

    // Rule 116, item 1c: the file the person's device asks for is let through the folders by its real path alone; the rest of the judgement is the folders' own.
    #[test]
    fn a_file_asked_for_by_path_opens_outside_the_folders_alone_as_written() {
        let home = TempDir::new("preview-named");
        let (root, roots) = preview(&home);
        let token = "t".repeat(40);
        home.write("other/a.md", &format!("# other\ntoken: {token}\n"));
        home.write("other/b.md", "# second");
        let judge_one = |path: &str, named: &str| judge_named(path, &place(&root, &[]), &roots, named, &|| false);
        let a = format!("{root}/other/a.md");
        let named = anywhere_file(&a, &place(&root, &[])).expect("a regular file");
        assert_eq!(named, a);
        let judged = judge_one(&a, &named).expect("the named file");
        let uploads = Uploads::default();
        uploads.hold("w", &a, judged, START);
        let first = uploads.read("w", &a, 1, START).expect("part 1");
        let text = String::from_utf8(first.bytes).expect("text");
        assert_eq!(text, format!("# other\ntoken: {token}\n"), "a named text is as written");
        // It lets the one file through: not its neighbour, not the same name in another folder, not the folder.
        let b = format!("{root}/other/b.md");
        assert_eq!(judge_one(&b, &named).err(), Some(OUTSIDE_FOLDERS), "its neighbour");
        assert_eq!(judge_one(&format!("{root}/other"), &named).err(), Some(OUTSIDE_FOLDERS), "its folder");
        assert_eq!(judge_one(&format!("{root}/Top.md"), &named).err(), Some(OUTSIDE_FOLDERS));
        // Without the name the same path is outside, as it was.
        assert_eq!(judge_in(&a, &place(&root, &[]), &roots, &|| false).err(), Some(OUTSIDE_FOLDERS));
        // A file swapped for a link to its neighbour after it was judged to be the named one opens nothing.
        fs::remove_file(home.path().join("other/a.md")).expect("remove");
        symlink(home.path().join("other/b.md"), home.path().join("other/a.md")).expect("a link");
        assert_eq!(judge_one(&a, &named).err(), Some(OUTSIDE_FOLDERS), "a link put where the named file was");
    }

    #[test]
    fn a_link_is_the_file_it_leads_to_and_a_path_must_be_whole_and_canonical() {
        let home = TempDir::new("preview-named-link");
        let (root, _) = preview(&home);
        home.write("other/real.md", "# real");
        symlink(home.path().join("other/real.md"), home.path().join("other/link.md")).expect("a link to a file nobody named");
        symlink(home.path().join("other"), home.path().join("folder-link")).expect("a link to a folder");
        let try_one = |path: &str| anywhere_file(path, &place(&root, &[]));
        assert_eq!(try_one(&format!("{root}/other/link.md")), Ok(format!("{root}/other/real.md")), "a link at the last segment is judged where it leads");
        assert_eq!(try_one(&format!("{root}/other/real.md")), Ok(format!("{root}/other/real.md")));
        // A link on the way to the named file is the person's own path to it, and the file is judged by where it really is.
        assert_eq!(try_one(&format!("{root}/folder-link/real.md")), Ok(format!("{root}/other/real.md")));
        assert_eq!(try_one("~/other/real.md"), Ok(format!("{root}/other/real.md")), "`~/` is the home folder written short");
        for path in ["~other/real.md", "other/real.md", &format!("{root}/other/../other/real.md"), &format!("{root}/other//real.md"), ""] {
            assert_eq!(try_one(path), Err(OUTSIDE_FOLDERS), "{path:?}");
        }
        assert_eq!(try_one(&format!("{root}/other")), Err(NOT_A_FILE));
        assert_eq!(try_one(&format!("{root}/other/none.md")), Err(NOT_FOUND));
    }

    #[test]
    fn a_named_credential_is_never_handed_out_whoever_names_it() {
        let home = TempDir::new("preview-named-secrets");
        let (root, roots) = preview(&home);
        for file in [
            ".ssh/id_ed25519",
            ".ssh/config",
            ".aws/credentials",
            ".gnupg/key.asc",
            ".kube/config",
            ".config/gcloud/credentials.db",
            ".docker/config.json",
            ".claude/1234.abcdef.key",
            ".claude/settings.json",
            "Library/Keychains/login.keychain-db",
            "other/.env",
            "other/prod.env",
            "other/.env.local",
            "other/id_rsa",
            "other/server.key",
            "other/1234.abcdef.key",
            "other/cert.pem",
            "other/store.p12",
            "other/vault.kdbx",
            "other/.hidden/notes.md",
        ] {
            home.make_dir(file.rsplit_once('/').map_or("", |(folder, _)| folder));
            home.write(file, "SECRET");
            let path = format!("{root}/{file}");
            let outcome = anywhere_file(&path, &place(&root, &[])).and_then(|named| judge_named(&path, &place(&root, &[]), &roots, &named, &|| false));
            assert_eq!(outcome.err(), Some(SECRET_STORE), "{file}");
        }
        // The folders the host keeps its own keys and settings in, too.
        home.make_dir("host");
        home.write("host/state.json", "{}");
        let own = [std::path::PathBuf::from(format!("{root}/host"))];
        let path = format!("{root}/host/state.json");
        let outcome = anywhere_file(&path, &place(&root, &own)).and_then(|named| judge_named(&path, &place(&root, &own), &roots, &named, &|| false));
        assert_eq!(outcome.err(), Some(SECRET_STORE), "the host's own folder");
        // A file outside the home folder is protected whatever names it.
        let outside = TempDir::new("preview-named-elsewhere");
        outside.write("a.md", "# a");
        let path = format!("{}/a.md", outside.canonical());
        let outcome = anywhere_file(&path, &place(&root, &[])).and_then(|named| judge_named(&path, &place(&root, &[]), &roots, &named, &|| false));
        assert_eq!(outcome.err(), Some(SECRET_STORE), "a place outside the home folder");
    }

    #[test]
    fn a_file_in_a_place_macos_guards_is_not_looked_at_without_full_disk_access() {
        let home = TempDir::new("preview-named-guarded");
        let (root, _) = preview(&home);
        home.make_dir("Documents");
        home.write("Documents/plan.md", "# plan");
        let guarded = Place { home: &root, full_disk: false, own: &[] };
        assert_eq!(anywhere_file(&format!("{root}/Documents/plan.md"), &guarded), Err(FULL_DISK_ACCESS));
        assert!(anywhere_file(&format!("{root}/Documents/plan.md"), &place(&root, &[])).is_ok(), "with the grant");
    }

    #[test]
    fn a_preview_never_hands_out_a_secret_or_key_material_inside_the_folders() {
        let home = TempDir::new("preview-secrets");
        let (root, roots) = preview(&home);
        for file in [
            "proj/.env",
            "proj/prod.env",
            "proj/id_rsa",
            "proj/ID_ED25519",
            "proj/id_ecdsa",
            "proj/id_dsa",
            "proj/x.pem",
            "proj/X.PEM",
            "proj/a.key",
            "proj/a.p12",
            "proj/a.pfx",
            "proj/a.jks",
            "proj/a.keystore",
            "proj/a.kdbx",
            "proj/a.asc",
            "proj/a.gpg",
            "proj/.git/config",
            "proj/docs/ok.md",
            "proj/id_rsa.pub",
        ] {
            home.write(file, "SECRET");
        }
        symlink(home.path().join("proj/id_rsa"), home.path().join("proj/docs/notes.md")).expect("a link to a key");
        symlink(home.path().join("proj/docs/ok.md"), home.path().join("proj/docs/x.pem")).expect("a link named like a key");
        for path in [
            "~/proj/.env",
            "~/proj/prod.env",
            "~/proj/id_rsa",
            "~/proj/ID_ED25519",
            "~/proj/id_ecdsa",
            "~/proj/id_dsa",
            "~/proj/x.pem",
            "~/proj/X.PEM",
            "~/proj/a.key",
            "~/proj/a.p12",
            "~/proj/a.pfx",
            "~/proj/a.jks",
            "~/proj/a.keystore",
            "~/proj/a.kdbx",
            "~/proj/a.asc",
            "~/proj/a.gpg",
            "~/proj/.git/config",
            "~/proj/docs/notes.md",
        ] {
            assert_eq!(judge_in(path, &place(&root, &[]), &roots, &|| false).err(), Some(SECRET_STORE), "{path}");
        }
        assert!(judge_in("~/proj/docs/ok.md", &place(&root, &[]), &roots, &|| false).is_ok());
        assert!(judge_in("~/proj/id_rsa.pub", &place(&root, &[]), &roots, &|| false).is_ok(), "a public key is no key material");
        assert!(judge_in("~/proj/docs/x.pem", &place(&root, &[]), &roots, &|| false).is_ok(), "a link is judged by the file it leads to");
        // The host's own folders stay refused where they lie inside the folders, whatever the name.
        home.make_dir("proj/state");
        home.write("proj/state/local.json", "{}");
        let own = [std::path::PathBuf::from(format!("{root}/proj/state"))];
        assert_eq!(judge_in("~/proj/state/local.json", &place(&root, &own), &roots, &|| false).err(), Some(SECRET_STORE));
    }

    #[test]
    fn a_preview_is_at_most_4_mib_and_never_empty() {
        let home = TempDir::new("preview-size");
        let (root, roots) = preview(&home);
        fs::write(home.path().join("proj/exact.txt"), "hello, world 99\n".repeat(262_144)).expect("a file");
        fs::write(home.path().join("proj/over.txt"), format!("{}a", "hello, world 99\n".repeat(262_144))).expect("a file");
        fs::write(home.path().join("proj/empty.bin"), []).expect("a file");
        fs::write(home.path().join("proj/empty.md"), []).expect("a file");
        // Shown as written, so a text that masking made longer stays as long as it is.
        home.write("proj/codes.txt", &"code 1234\n".repeat(400_000));
        let exact = judge_in("~/proj/exact.txt", &place(&root, &[]), &roots, &|| false).expect("the largest file");
        assert_eq!(exact.size.div_ceil(PART), 295);
        assert_eq!(judge_in("~/proj/over.txt", &place(&root, &[]), &roots, &|| false).err(), Some(TOO_LARGE));
        assert_eq!(judge_in("~/proj/empty.bin", &place(&root, &[]), &roots, &|| false).err(), Some(FAILED));
        assert_eq!(judge_in("~/proj/empty.md", &place(&root, &[]), &roots, &|| false).err(), Some(FAILED));
        assert_eq!(judge_in("~/proj/codes.txt", &place(&root, &[]), &roots, &|| false).expect("as written").size, 4_000_000, "the text is not made longer");
        // The other reader keeps its own, larger limit.
        assert!(judge("~/proj/over.txt", &place(&root, &[])).is_ok());
    }

    #[test]
    fn a_whole_file_of_the_data_plane_may_pass_4_mib_to_64_mib_and_no_further_through_the_same_judgement() {
        let home = TempDir::new("preview-whole");
        let (root, roots) = preview(&home);
        // 10 MiB of text, which the tool plane's read refuses
        home.write("proj/big.txt", &"hello, world 99\n".repeat(655_360));
        home.write("proj/huge.txt", &"x".repeat(WHOLE_MAX_BYTES as usize + 1));
        home.write("proj/id_rsa", &"hello, world 99\n".repeat(655_360));
        let stop = || false;
        assert_eq!(judge_in("~/proj/big.txt", &place(&root, &[]), &roots, &stop).err(), Some(TOO_LARGE));
        let whole = judge_in_whole("~/proj/big.txt", &place(&root, &[]), &roots, &stop).expect("a file under the whole-file limit");
        assert_eq!(whole.size, 10_485_760);
        assert_eq!(judge_in_whole("~/proj/huge.txt", &place(&root, &[]), &roots, &stop).err(), Some(TOO_LARGE));
        // the folders and the secret stores are judged as ever: a larger limit lets nothing else through
        assert_eq!(judge_in_whole("~/proj/id_rsa", &place(&root, &[]), &roots, &stop).err(), Some(SECRET_STORE));
        assert_eq!(judge_in_whole("~/proj/big.txt", &place(&root, &[]), &["/nowhere".to_owned()], &stop).err(), Some(OUTSIDE_FOLDERS));
    }

    #[test]
    fn a_masked_text_whose_file_changed_between_parts_is_not_read_on() {
        let home = TempDir::new("preview-changed");
        let (root, roots) = preview(&home);
        let note = "a line of the plan\n".repeat(2000);
        home.write("proj/plan.md", &note);
        fs::write(home.path().join("proj/pic.png"), fixtures::png_of(40_008)).expect("a file");
        let uploads = Uploads::default();
        for path in ["~/proj/plan.md", "~/proj/pic.png"] {
            uploads.hold("w", path, judge_in(path, &place(&root, &[]), &roots, &|| false).expect("a file"), START);
            assert!(uploads.read("w", path, 1, START).is_ok());
            let name = path.trim_start_matches("~/");
            let mut grown = fs::read(home.path().join(name)).expect("the file");
            grown.push(b'!');
            fs::write(home.path().join(name), grown).expect("a change");
            assert_eq!(uploads.read("w", path, 2, START), Err(FAILED), "{path}");
            assert_eq!(uploads.read("w", path, 2, START), Err(NOT_FOUND), "{path}: and then nothing is held");
        }
    }

    // Everything a preview hands out, joined, as text.
    fn handed_out(home: &TempDir, path: &str) -> Result<String, super::No> {
        let (root, roots) = preview(home);
        let uploads = Uploads::default();
        let judged = judge_in(path, &place(&root, &[]), &roots, &|| false)?;
        uploads.hold("w", path, judged, START);
        Ok(String::from_utf8_lossy(&joined(&uploads, path).0).into_owned())
    }

    #[test]
    fn a_file_with_a_name_no_list_holds_is_shown_as_written_when_it_is_text_and_refused_when_it_is_not() {
        let home = TempDir::new("preview-unlisted");
        preview(&home);
        let token = "a".repeat(40);
        let pem = &crate::hands::testing::fake_pem("");
        let ppk = format!("PuTTY-User-Key-File-3: ssh-rsa\nEncryption: none\nPrivate-Lines: 1\n{}\nPrivate-MAC: {}\n", "Q".repeat(64), "0f".repeat(16));
        let tfstate = format!("{{\"outputs\":{{\"db\":{{\"value\":\"{token}\"}}}}}}");
        for (name, body) in [
            ("proj/AuthKey_ABC123DEFG.p8", pem.to_owned()),
            ("proj/deploy.ppk", ppk),
            ("proj/client.ovpn", format!("client\n<key>\n{pem}</key>\n")),
            ("proj/terraform.tfstate", tfstate),
            ("proj/prod.tfvars", format!("password = \"{token}\"\n")),
            ("proj/app.properties", format!("db.secret={token}\n")),
            ("proj/app.conf", format!("token = {token}\n")),
            ("proj/Info.plist", format!("<plist><string>{token}</string></plist>")),
            ("proj/log.jsonl", format!("{{\"token\":\"{token}\"}}\n")),
            ("proj/App.vue", format!("<script>const t = '{token}'</script>")),
            ("proj/noext", format!("secret: {token}\n")),
        ] {
            home.write(name, &body);
            let path = format!("~/{name}");
            let out = handed_out(&home, &path).expect(name);
            assert_eq!(out, body, "{name}: as written");
        }
        // Bytes that are no picture or PDF are refused, whatever they are called: a key in DER, a keystore, an Office file, a binary.
        let der = [0x30_u8, 0x82, 0x04, 0xa4, 0x02, 0x01, 0x00, 0x02, 0x82, 0x01, 0x01, 0x00, 0xbb];
        for name in [
            "proj/key.der",
            "proj/AuthKey.p8",
            "proj/store.bin",
            "proj/report.docx",
            "proj/sheet.xlsx",
            "proj/deck.pptx",
            "proj/data.sqlite",
            "proj/readme.txt",
        ] {
            fs::write(home.path().join(name), der).expect("a file");
            assert_eq!(handed_out(&home, &format!("~/{name}")).err(), Some(NOT_PREVIEWABLE), "{name}");
        }
    }

    #[test]
    fn a_path_outside_the_folders_cannot_be_probed_for_what_the_disk_would_say_of_it() {
        use std::os::unix::fs::PermissionsExt;

        let home = TempDir::new("preview-probe");
        let (root, roots) = preview(&home);
        home.write("other/a.md", "# other");
        home.write("proj/docs/plan.md", "# plan");
        home.make_dir("other/locked");
        home.write("other/locked/b.md", "# b");
        fs::set_permissions(home.path().join("other/locked"), fs::Permissions::from_mode(0o000)).expect("no access");
        symlink(home.path().join("other/gone"), home.path().join("other/dead")).expect("a link to nothing");
        for path in ["~/other/a.md/x", "~/other/locked/b.md", "~/other/dead", "~/other/none.md", "~/nowhere/deep/x.md", "~/other/a.md"] {
            assert_eq!(
                judge_in(path, &place(&root, &[]), &roots, &|| false).err(),
                Some(OUTSIDE_FOLDERS),
                "{path}: what lies outside is one answer, there or not"
            );
        }
        fs::set_permissions(home.path().join("other/locked"), fs::Permissions::from_mode(0o700)).expect("access");
        // Inside the folders the disk's own words stay.
        assert_eq!(judge_in("~/proj/docs/plan.md/x", &place(&root, &[]), &roots, &|| false).err(), Some(NOT_FOUND));
        assert_eq!(judge_in("~/proj/docs/none.md", &place(&root, &[]), &roots, &|| false).err(), Some(NOT_FOUND));
    }

    #[test]
    fn a_folder_swapped_for_a_link_after_the_path_was_judged_opens_nothing_outside() {
        let home = TempDir::new("preview-swap");
        let (root, roots) = preview(&home);
        home.write("proj/docs/plan.md", "# plan");
        home.write("other/plan.md", "# not yours");
        home.write("other/id_rsa-note.md", "x");
        let swap = || {
            // After the path was judged: the folder on the way is put aside and a link to another folder put in its place.
            fs::rename(home.path().join("proj/docs"), home.path().join("proj/docs-kept")).expect("a move");
            symlink(home.path().join("other"), home.path().join("proj/docs")).expect("a link");
        };
        let denied = judged_after("~/proj/docs/plan.md", &place(&root, &[]), Some(&roots), &swap);
        assert_eq!(denied.err(), Some(OUTSIDE_FOLDERS), "the open file is where it is, not where the path said");
        // The same for a file that is another's read of a secret store.
        fs::remove_file(home.path().join("proj/docs")).expect("the link away");
        fs::rename(home.path().join("proj/docs-kept"), home.path().join("proj/docs")).expect("back");
        home.make_dir("proj/.hidden");
        home.write("proj/.hidden/plan.md", "# hidden");
        let swap = || {
            fs::rename(home.path().join("proj/docs"), home.path().join("proj/docs-kept")).expect("a move");
            symlink(home.path().join("proj/.hidden"), home.path().join("proj/docs")).expect("a link");
        };
        assert_eq!(judged_after("~/proj/docs/plan.md", &place(&root, &[]), Some(&roots), &swap).err(), Some(SECRET_STORE));
    }

    #[test]
    fn an_open_file_says_where_it_really_is() {
        let home = TempDir::new("preview-fd");
        home.make_dir("real");
        home.write("real/a.md", "# a");
        symlink(home.path().join("real"), home.path().join("link")).expect("a link");
        let file = fs::File::open(home.path().join("link/a.md")).expect("a file");
        let expected = fs::canonicalize(home.path().join("real/a.md")).expect("a path");
        assert_eq!(super::opened_at(&file).as_deref(), expected.to_str());
    }

    // The open file's own word on where it is is what the recheck stands on: where it cannot be had, on a system that has it, nothing is handed out.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn a_file_that_cannot_say_where_it_is_is_not_handed_out() {
        let home = TempDir::new("preview-no-fd-path");
        let (root, roots) = preview(&home);
        home.write("proj/docs/plan.md", "# plan");
        let none = |_: &fs::File| None;
        for roots in [Some(&roots[..]), None] {
            let denied = judged_with("~/proj/docs/plan.md", &place(&root, &[]), roots, None, &|| (), &none, &|| false, super::preview::MAX_BYTES);
            assert_eq!(denied.err(), Some(FAILED), "{roots:?}: the answer fails closed");
        }
        assert!(
            judged_with("~/proj/docs/plan.md", &place(&root, &[]), Some(&roots), None, &|| (), &super::opened_at, &|| false, super::preview::MAX_BYTES).is_ok()
        );
    }

    // A file with more than one name is not refused for it (package stores, local clones and the person's own links make them, and a copy has
    // no tell-tale count), and the system giving the other name of the open file does not move the judgement to that name when the name it was reached
    // by, walked again, ends at itself and is the file that is open. Where it does not (a folder on the way was swapped), what the system says is judged.
    #[test]
    fn a_file_with_more_than_one_name_is_judged_by_the_name_it_was_reached_by_while_that_name_is_the_open_file() {
        let home = TempDir::new("preview-hard-link");
        let (root, roots) = preview(&home);
        home.write("other/outside.md", "# not in the folders");
        home.write("proj/docs/plain.md", "# plain");
        fs::hard_link(home.path().join("other/outside.md"), home.path().join("proj/docs/inside.md")).expect("a hard link");
        fs::hard_link(home.path().join("proj/docs/plain.md"), home.path().join("proj/docs/again.md")).expect("a hard link");
        let (other, canonical) = (fs::canonicalize(home.path().join("other/outside.md")).expect("a path"), fs::canonicalize(home.path()).expect("a path"));
        let other = other.to_str().expect("text").to_owned();
        // The system answers with the other name whichever it is asked by, as `F_GETPATH` may.
        let says_other = |_: &fs::File| Some(other.clone());
        for path in ["~/proj/docs/inside.md", "~/proj/docs/again.md", "~/proj/docs/plain.md"] {
            let judged = judged_with(path, &place(&root, &[]), Some(&roots), None, &|| (), &says_other, &|| false, super::preview::MAX_BYTES).expect(path);
            assert_eq!(judged.folder, format!("{}/proj/docs", canonical.display()), "{path}: judged where it was reached");
            assert!(
                judge_in(path, &place(&root, &[]), &roots, &|| false).is_ok() && judge(path, &place(&root, &[])).is_ok(),
                "{path}: whichever name the system gives"
            );
        }
        // Outside the folders is said first, and the file reached by the name outside them is outside.
        assert_eq!(judge_in("~/other/outside.md", &place(&root, &[]), &roots, &|| false).err(), Some(OUTSIDE_FOLDERS));
        // A folder on the way swapped for a link after the path was judged: the walk again does not end where it began, so what the system says (a file
        // outside the folders) is what is judged.
        let swap = || {
            fs::rename(home.path().join("proj/docs"), home.path().join("proj/docs-was")).expect("a move");
            symlink(home.path().join("other"), home.path().join("proj/docs")).expect("a link");
        };
        home.write("other/plain.md", "# swapped in");
        let at_other = |_: &fs::File| Some(format!("{}/other/plain.md", canonical.display()));
        assert_eq!(
            judged_with("~/proj/docs/plain.md", &place(&root, &[]), Some(&roots), None, &swap, &at_other, &|| false, super::preview::MAX_BYTES).err(),
            Some(OUTSIDE_FOLDERS)
        );
    }

    // The residual oracle of review 1981: a path that lies in the folders as written, crosses a link there that leads out, and names what is not there.
    #[test]
    fn a_path_through_a_link_that_leads_out_is_outside_whether_or_not_it_is_there() {
        use std::os::unix::fs::PermissionsExt;

        let home = TempDir::new("preview-link-probe");
        let (root, roots) = preview(&home);
        home.write("other/a.md", "# other");
        home.make_dir("other/locked");
        fs::set_permissions(home.path().join("other/locked"), fs::Permissions::from_mode(0o000)).expect("no access");
        symlink(home.path().join("other"), home.path().join("proj/out")).expect("a link out");
        symlink(home.path().join("other/gone"), home.path().join("proj/dead")).expect("a link to nothing outside");
        symlink(home.path().join("other/locked"), home.path().join("proj/locked")).expect("a link to a folder not to be entered");
        home.write("proj/docs/plan.md", "# plan");
        symlink(home.path().join("proj/docs/gone"), home.path().join("proj/dead-in")).expect("a link to nothing inside");
        for path in [
            "~/proj/out/none.md",
            "~/proj/out/none/deeper.md",
            "~/proj/out/a.md/x",
            "~/proj/dead",
            "~/proj/dead/x.md",
            "~/proj/locked/b.md",
            "~/proj/out/locked/c.md",
        ] {
            assert_eq!(judge_in(path, &place(&root, &[]), &roots, &|| false).err(), Some(OUTSIDE_FOLDERS), "{path}");
        }
        fs::set_permissions(home.path().join("other/locked"), fs::Permissions::from_mode(0o700)).expect("access");
        // A link that stays inside keeps the disk's own words.
        assert_eq!(judge_in("~/proj/dead-in", &place(&root, &[]), &roots, &|| false).err(), Some(NOT_FOUND));
        assert_eq!(judge_in("~/proj/docs/plan.md/x", &place(&root, &[]), &roots, &|| false).err(), Some(NOT_FOUND));
    }

    fn png_with(text: &str) -> Vec<u8> {
        let chunk = |name: &[u8], data: &[u8]| [&u32::try_from(data.len()).expect("a size").to_be_bytes()[..], name, data, &[0; 4]].concat();
        [
            &b"\x89PNG\r\n\x1a\n"[..],
            &chunk(b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
            &chunk(b"tEXt", text.as_bytes()),
            &chunk(b"IDAT", &[0x78, 1, 1, 0, 0, 0xff, 0xff, 0, 0, 0, 0]),
            &chunk(b"IEND", b""),
        ]
        .concat()
    }

    // A picture is sent without what does not draw it, so what a text chunk says is not in what is handed out, and no picture is refused for it.
    #[test]
    fn a_picture_whose_words_hold_a_secret_is_handed_out_without_them() {
        let home = TempDir::new("preview-carries");
        let (root, roots) = preview(&home);
        let secret = "g".repeat(40);
        fs::write(home.path().join("proj/clean.png"), png_with("Software\0Preview")).expect("a file");
        fs::write(home.path().join("proj/marked.png"), png_with(&format!("Comment\0token {secret}"))).expect("a file");
        let clean = judge_in("~/proj/clean.png", &place(&root, &[]), &roots, &|| false).expect("a picture");
        let marked = judge_in("~/proj/marked.png", &place(&root, &[]), &roots, &|| false).expect("a picture is not refused for its words");
        let (uploads, bytes) = (Uploads::default(), png_with("Software\0Preview"));
        assert!(clean.size < bytes.len() as u64, "the text chunk of a clean one is not in it either");
        assert_eq!(marked.size, clean.size, "the same picture whatever its words said");
        uploads.hold("w", "~/proj/marked.png", marked, START);
        assert!(!String::from_utf8_lossy(&all_parts(&uploads, "w", "~/proj/marked.png", START)).contains(&secret));
        // The same bytes under the name of a document are not drawn, and are refused as no text.
        fs::copy(home.path().join("proj/marked.png"), home.path().join("proj/marked.docx")).expect("a copy");
        assert_eq!(judge_in("~/proj/marked.docx", &place(&root, &[]), &roots, &|| false).err(), Some(NOT_PREVIEWABLE));
    }

    // Change host-transcript-pictures: the one exception to rule 23's hidden folders, for exactly two shapes, and for nothing else.
    const CHAT: &str = ".sylo3-development/pod-data/drive/shared/chat";
    const KEPT_SESSION: &str = "11111111-2222-4333-8444-555555555555";

    fn pod_home(name: &str) -> (TempDir, String) {
        let home = TempDir::new(name);
        let root = home.canonical();
        home.make_dir(&format!("{CHAT}/conv1"));
        home.make_dir("other");
        (home, root)
    }

    fn pod_picture(home: &TempDir, relative: &str) -> Vec<u8> {
        let png = fixtures::png_of(5_000);
        fs::write(home.path().join(relative), &png).expect("a picture");
        png
    }

    fn from_pod(path: &str, root: &str) -> Result<Vec<u8>, super::No> {
        super::judge_transcript_picture(path, Named::Pod, &place(root, &[]), &[], KEPT_SESSION, None, std::time::SystemTime::now())
    }

    #[test]
    fn a_picture_in_the_pods_chat_folder_is_served_and_the_same_path_is_still_a_secret_store_for_every_other_op() {
        for store in [".sylo3-development", ".sylo"] {
            let home = TempDir::new("pod-served");
            let root = home.canonical();
            home.make_dir(&format!("{store}/pod-data/drive/shared/chat/conv1"));
            let png = pod_picture(&home, &format!("{store}/pod-data/drive/shared/chat/conv1/shot.png"));
            let path = format!("{root}/{store}/pod-data/drive/shared/chat/conv1/shot.png");
            assert_eq!(from_pod(&path, &root).expect("served"), png, "{store}");
            // `code_file_read` and `files_read_bytes` judge with `judge_in` and `judge`: both still refuse it.
            assert_eq!(judge(&path, &place(&root, &[])).err(), Some(SECRET_STORE), "{store}");
            let roots = vec![root.clone()];
            assert_eq!(judge_in(&path, &place(&root, &[]), &roots, &|| false).err(), Some(SECRET_STORE), "{store}");
        }
    }

    #[test]
    fn a_path_that_is_not_exactly_the_pods_shape_is_outside_the_folders() {
        let (home, root) = pod_home("pod-shape");
        for folder in [
            ".sylo-code/pod-data/drive/shared/chat/c",
            ".sylo4/pod-data/drive/shared/chat/c",
            ".sylo3-development/pod-data/drive/shared/files/c",
            ".sylo3-development/pod-data/drive/shared/chat/c/deeper",
            ".sylo3-development/pod-data/drive/shared/chat/.hidden",
        ] {
            home.make_dir(folder);
            pod_picture(&home, &format!("{folder}/a.png"));
            assert_eq!(from_pod(&format!("{root}/{folder}/a.png"), &root).err(), Some(OUTSIDE_FOLDERS), "{folder}");
        }
        // A file straight in the chat folder, a hidden file, a file that is no picture by its name, `..` in the path, a relative path.
        pod_picture(&home, &format!("{CHAT}/a.png"));
        pod_picture(&home, &format!("{CHAT}/conv1/.a.png"));
        fs::write(home.path().join(format!("{CHAT}/conv1/notes.txt")), "x").expect("a file");
        for path in [
            format!("{root}/{CHAT}/a.png"),
            format!("{root}/{CHAT}/conv1/.a.png"),
            format!("{root}/{CHAT}/conv1/notes.txt"),
            format!("{root}/{CHAT}/conv1/../conv1/a.png"),
            format!("{CHAT}/conv1/a.png"),
            format!("~/{CHAT}/conv1/a.png"),
        ] {
            assert!(from_pod(&path, &root).is_err(), "{path}");
        }
        assert_eq!(from_pod(&format!("{root}/{CHAT}/conv1/../conv1/a.png"), &root).err().map(|no| no == OUTSIDE_FOLDERS || no == NOT_A_FILE), Some(true));
        // A kind of shape asked for under the wrong name.
        assert_eq!(picture_shape(&format!("{root}/{CHAT}/conv1/a.png"), Named::Kept, &root, &[], KEPT_SESSION), None);
        assert!(picture_shape(&format!("{root}/{CHAT}/conv1/a.png"), Named::Pod, &root, &[], KEPT_SESSION).is_some());
    }

    #[test]
    fn a_link_hard_link_or_swapped_folder_in_the_pods_store_leads_nowhere() {
        let (home, root) = pod_home("pod-links");
        let png = pod_picture(&home, &format!("{CHAT}/conv1/real.png"));
        pod_picture(&home, "other/elsewhere.png");
        // A link in the chat folder to a picture outside it.
        symlink(home.path().join("other/elsewhere.png"), home.path().join(format!("{CHAT}/conv1/link.png"))).expect("a link");
        assert_eq!(from_pod(&format!("{root}/{CHAT}/conv1/link.png"), &root).err(), Some(OUTSIDE_FOLDERS));
        // A link to a picture inside the folder is where it leads, which is in the shape: served.
        symlink(format!("{root}/{CHAT}/conv1/real.png"), home.path().join(format!("{CHAT}/conv1/inner.png"))).expect("a link");
        assert_eq!(from_pod(&format!("{root}/{CHAT}/conv1/inner.png"), &root).expect("inside"), png);
        // A link in place of the conversation folder.
        home.make_dir("other/conv2");
        pod_picture(&home, "other/conv2/c.png");
        symlink(home.path().join("other/conv2"), home.path().join(format!("{CHAT}/conv2"))).expect("a link");
        assert_eq!(from_pod(&format!("{root}/{CHAT}/conv2/c.png"), &root).err(), Some(OUTSIDE_FOLDERS));
        // A link at `.sylo3-development` itself to another folder holding the same tree.
        let (other, other_root) = pod_home("pod-links-target");
        pod_picture(&other, &format!("{CHAT}/conv1/t.png"));
        let fresh = TempDir::new("pod-links-fresh");
        let fresh_root = fresh.canonical();
        symlink(other.path().join(".sylo3-development"), fresh.path().join(".sylo3-development")).expect("a link");
        let _ = other_root;
        assert_eq!(from_pod(&format!("{fresh_root}/{CHAT}/conv1/t.png"), &fresh_root).err(), Some(OUTSIDE_FOLDERS));
        // A file with a second name.
        fs::hard_link(home.path().join(format!("{CHAT}/conv1/real.png")), home.path().join(format!("{CHAT}/conv1/twin.png"))).expect("a hard link");
        assert_eq!(from_pod(&format!("{root}/{CHAT}/conv1/real.png"), &root).err(), Some(OUTSIDE_FOLDERS));
        assert_eq!(from_pod(&format!("{root}/{CHAT}/conv1/twin.png"), &root).err(), Some(OUTSIDE_FOLDERS));
        // Not there, and a folder where a file should be.
        assert_eq!(from_pod(&format!("{root}/{CHAT}/conv1/none.png"), &root).err(), Some(NOT_FOUND));
        home.make_dir(&format!("{CHAT}/conv1/dir.png"));
        assert_eq!(from_pod(&format!("{root}/{CHAT}/conv1/dir.png"), &root).err(), Some(NOT_A_FILE));
    }

    #[test]
    fn a_folder_swapped_for_a_link_after_the_pods_path_was_judged_serves_nothing_outside() {
        let (home, root) = pod_home("pod-swap");
        pod_picture(&home, &format!("{CHAT}/conv1/a.png"));
        home.make_dir("other/conv1");
        pod_picture(&home, "other/conv1/a.png");
        let swap = || {
            fs::rename(home.path().join(format!("{CHAT}/conv1")), home.path().join(format!("{CHAT}/gone"))).expect("a move");
            symlink(home.path().join("other/conv1"), home.path().join(format!("{CHAT}/conv1"))).expect("a link");
        };
        let path = format!("{root}/{CHAT}/conv1/a.png");
        let now = std::time::SystemTime::now();
        let got = transcript_picture_with(&path, Named::Pod, &place(&root, &[]), &[], KEPT_SESSION, None, now, &swap, &super::opened_at);
        assert_eq!(got.err(), Some(OUTSIDE_FOLDERS), "the open file is where it is, not where the path said");
    }

    #[test]
    fn what_a_picture_name_hides_is_not_served_as_a_picture() {
        let png = fixtures::png_of(5_000);
        let stop = || false;
        let got = picture_content(3, Media::Png, &png, &stop).expect("a picture");
        assert_eq!(got.name, "picture-3.png", "no path segment ever leaves the host");
        assert_eq!(picture_content(1, Media::Png, b"just some words", &stop).err(), Some(NOT_PREVIEWABLE), "text named a.png");
        assert_eq!(picture_content(1, Media::Png, &fixtures::pdf_of(3_000), &stop).err(), Some(NOT_PREVIEWABLE), "a PDF named a.png");
        assert_eq!(picture_content(1, Media::Jpeg, &png, &stop).err(), Some(NOT_PREVIEWABLE), "a PNG the line called a JPEG");
        assert_eq!(picture_content(1, Media::Png, &[], &stop).err(), Some(NOT_PREVIEWABLE));
    }

    fn kept_home(name: &str) -> (TempDir, String, Keeper, std::path::PathBuf, String) {
        let home = TempDir::new(name);
        let root = home.canonical();
        home.make_dir("ledger");
        home.make_dir("proj");
        let keeper = Keeper::open(home.path().join("ledger")).expect("a keeper");
        let png = Attached { kind: Kind::Image, name: "shot.png".to_owned(), media: Some("image/png"), bytes: fixtures::png_of(4_000) };
        let kept = keeper.write(std::path::Path::new(&format!("{root}/proj")), KEPT_SESSION, &[png], std::time::SystemTime::now()).expect("kept");
        let path = kept[0].path.to_str().expect("a path").to_owned();
        (home, root, keeper, kept[0].path.clone(), path)
    }

    fn kept_by(path: &str, root: &str, keeper: Option<&Keeper>, session: &str, now: std::time::SystemTime) -> Result<Vec<u8>, super::No> {
        let roots = vec![format!("{root}/proj")];
        super::judge_transcript_picture(path, Named::Kept, &place(root, &[]), &roots, session, keeper, now)
    }

    #[test]
    fn a_picture_this_host_kept_is_served_only_while_its_ledger_lists_it_for_its_own_session() {
        let (home, root, keeper, _, path) = kept_home("kept-served");
        let now = std::time::SystemTime::now();
        assert!(path.contains("/.sylo-attachments/"), "{path}");
        assert_eq!(kept_by(&path, &root, Some(&keeper), KEPT_SESSION, now).expect("served"), fixtures::png_of(4_000));
        // The same path is still hidden for every other op.
        let roots = vec![format!("{root}/proj")];
        assert_eq!(judge_in(&path, &place(&root, &[]), &roots, &|| false).err(), Some(SECRET_STORE));
        assert_eq!(judge(&path, &place(&root, &[])).err(), Some(SECRET_STORE));
        // Another session's folder; no keeper; a keeper that never wrote it; past the day.
        let other = "99999999-2222-4333-8444-555555555555";
        assert_eq!(kept_by(&path, &root, Some(&keeper), other, now).err(), Some(OUTSIDE_FOLDERS));
        assert_eq!(kept_by(&path, &root, None, KEPT_SESSION, now).err(), Some(NOT_FOUND));
        home.make_dir("ledger2");
        let stranger = Keeper::open(home.path().join("ledger2")).expect("a keeper");
        assert_eq!(kept_by(&path, &root, Some(&stranger), KEPT_SESSION, now).err(), Some(NOT_FOUND));
        let late = now + KEPT_FOR + std::time::Duration::from_secs(5);
        assert_eq!(kept_by(&path, &root, Some(&keeper), KEPT_SESSION, late).err(), Some(NOT_FOUND));
        // A file a person or a model put in that folder is not in the ledger.
        let folder = std::path::Path::new(&path).parent().expect("a folder").to_path_buf();
        fs::write(folder.join("0123456789abcdef-mine.png"), fixtures::png_of(2_000)).expect("a file");
        let mine = format!("{}/0123456789abcdef-mine.png", folder.display());
        assert_eq!(kept_by(&mine, &root, Some(&keeper), KEPT_SESSION, now).err(), Some(NOT_FOUND));
        // A name without the keeper's 16 hex digits, and a root that is not the session's own.
        fs::write(folder.join("mine.png"), fixtures::png_of(2_000)).expect("a file");
        assert_eq!(kept_by(&format!("{}/mine.png", folder.display()), &root, Some(&keeper), KEPT_SESSION, now).err(), Some(OUTSIDE_FOLDERS));
        let stray = Keeper::open(home.path().join("ledger")).expect("a keeper");
        let strange = vec![format!("{root}/elsewhere")];
        let got = super::judge_transcript_picture(&path, Named::Kept, &place(&root, &[]), &strange, KEPT_SESSION, Some(&stray), now);
        assert_eq!(got.err(), Some(OUTSIDE_FOLDERS));
    }

    #[test]
    fn a_link_in_the_kept_folder_leads_nowhere_even_when_the_ledger_lists_the_path() {
        let (home, root, keeper, kept_path, path) = kept_home("kept-link");
        let now = std::time::SystemTime::now();
        fs::write(home.path().join("other.png"), fixtures::png_of(2_000)).expect("a file");
        fs::remove_file(&kept_path).expect("away");
        symlink(home.path().join("other.png"), &kept_path).expect("a link");
        assert_eq!(kept_by(&path, &root, Some(&keeper), KEPT_SESSION, now).err(), Some(OUTSIDE_FOLDERS));
    }
    // Change host-transcript-pictures, a fifth source: the files a `SendUserFile` call of the session names, inside the session's own folders only.
    fn sent_home(name: &str) -> (TempDir, String, Vec<String>) {
        let home = TempDir::new(name);
        let root = home.canonical();
        home.make_dir("proj/shots");
        home.make_dir("proj/.git");
        home.make_dir("other");
        let roots = vec![format!("{root}/proj")];
        (home, root, roots)
    }

    fn sent_by(path: &str, root: &str, roots: &[String]) -> Result<Vec<u8>, super::No> {
        super::judge_transcript_picture(path, Named::Sent, &place(root, &[]), roots, KEPT_SESSION, None, std::time::SystemTime::now())
    }

    #[test]
    fn a_picture_file_inside_the_sessions_folder_is_served_at_any_depth() {
        let (home, root, roots) = sent_home("sent-served");
        let png = fixtures::png_of(5_000);
        fs::write(home.path().join("proj/a.png"), &png).expect("a picture");
        fs::write(home.path().join("proj/shots/b.PNG"), &png).expect("a picture");
        assert_eq!(sent_by(&format!("{root}/proj/a.png"), &root, &roots).expect("served"), png);
        assert_eq!(sent_by(&format!("{root}/proj/shots/b.PNG"), &root, &roots).expect("served"), png);
        // A root with a trailing slash is the same root.
        assert_eq!(sent_by(&format!("{root}/proj/a.png"), &root, &[format!("{root}/proj/")]).expect("served"), png);
    }

    #[test]
    fn a_path_outside_the_sessions_folders_or_not_exactly_in_one_is_outside_the_folders() {
        let (home, root, roots) = sent_home("sent-outside");
        let png = fixtures::png_of(5_000);
        fs::write(home.path().join("other/c.png"), &png).expect("a picture");
        fs::write(home.path().join("proj/a.png"), &png).expect("a picture");
        fs::write(home.path().join("projx.png"), &png).expect("a picture");
        for path in [
            format!("{root}/other/c.png"),
            format!("{root}/projx.png"),
            format!("{root}/proj"),
            format!("{root}/proj/"),
            format!("{root}/proj//a.png"),
            format!("{root}/proj/shots/../../other/c.png"),
            "proj/a.png".to_owned(),
            "~/proj/a.png".to_owned(),
        ] {
            assert!(sent_by(&path, &root, &roots).is_err(), "{path}");
        }
        assert_eq!(sent_by(&format!("{root}/other/c.png"), &root, &roots).err(), Some(OUTSIDE_FOLDERS));
        assert_eq!(sent_by(&format!("{root}/projx.png"), &root, &roots).err(), Some(OUTSIDE_FOLDERS));
        assert_eq!(sent_by(&format!("{root}/proj/a.png"), &root, &[]).err(), Some(OUTSIDE_FOLDERS), "a session with no folders reaches nothing");
        assert_eq!(sent_by(&format!("{root}/proj/shots/gone.png"), &root, &roots).err(), Some(NOT_FOUND));
    }

    #[test]
    fn a_hidden_segment_secret_file_or_non_picture_name_is_refused_even_inside_the_sessions_folder() {
        let (home, root, roots) = sent_home("sent-hidden");
        let png = fixtures::png_of(5_000);
        fs::write(home.path().join("proj/.git/x.png"), &png).expect("a picture");
        fs::write(home.path().join("proj/.hidden.png"), &png).expect("a picture");
        fs::write(home.path().join("proj/.env"), &png).expect("a file");
        fs::write(home.path().join("proj/shots/a.txt"), &png).expect("a file");
        fs::write(home.path().join("proj/shots/a.svg"), &png).expect("a file");
        for path in ["proj/.git/x.png", "proj/.hidden.png", "proj/.env", "proj/shots/a.txt", "proj/shots/a.svg"] {
            assert_eq!(sent_by(&format!("{root}/{path}"), &root, &roots).err(), Some(OUTSIDE_FOLDERS), "{path}");
        }
        // A session whose own folder is hidden reaches nothing by this: the hidden segments of rule 23 hold in the folder's own path too.
        home.make_dir(".work/shots");
        fs::write(home.path().join(".work/shots/a.png"), &png).expect("a picture");
        let hidden = vec![format!("{root}/.work")];
        assert_eq!(sent_by(&format!("{root}/.work/shots/a.png"), &root, &hidden).err(), Some(SECRET_STORE));
        // The Pod's and the keeper's folders are no way in either: their hidden segment is not let through for this shape.
        home.make_dir("proj/.sylo-attachments/s");
        fs::write(home.path().join("proj/.sylo-attachments/s/0123456789abcdef-a.png"), &png).expect("a picture");
        assert_eq!(sent_by(&format!("{root}/proj/.sylo-attachments/s/0123456789abcdef-a.png"), &root, &roots).err(), Some(OUTSIDE_FOLDERS));
    }

    #[test]
    fn a_link_hard_link_oversize_empty_or_other_kind_of_file_is_refused() {
        let (home, root, roots) = sent_home("sent-kinds");
        let png = fixtures::png_of(5_000);
        fs::write(home.path().join("other/out.png"), &png).expect("a picture");
        // A link to a file outside the session's folder, and a link to a folder outside it.
        symlink(home.path().join("other/out.png"), home.path().join("proj/link.png")).expect("a link");
        symlink(home.path().join("other"), home.path().join("proj/dir")).expect("a link");
        assert_eq!(sent_by(&format!("{root}/proj/link.png"), &root, &roots).err(), Some(OUTSIDE_FOLDERS));
        assert_eq!(sent_by(&format!("{root}/proj/dir/out.png"), &root, &roots).err(), Some(OUTSIDE_FOLDERS));
        // A second name for a file (in or out of the folder).
        fs::write(home.path().join("proj/real.png"), &png).expect("a picture");
        fs::hard_link(home.path().join("proj/real.png"), home.path().join("proj/twin.png")).expect("a hard link");
        fs::hard_link(home.path().join("other/out.png"), home.path().join("proj/stolen.png")).expect("a hard link");
        for name in ["real.png", "twin.png", "stolen.png"] {
            assert_eq!(sent_by(&format!("{root}/proj/{name}"), &root, &roots).err(), Some(OUTSIDE_FOLDERS), "{name}");
        }
        // Over 4 MiB, empty, a folder named like a picture.
        fs::write(home.path().join("proj/big.png"), vec![0_u8; 4_194_304 + 1]).expect("a big file");
        fs::write(home.path().join("proj/empty.png"), b"").expect("an empty file");
        home.make_dir("proj/folder.png");
        assert_eq!(sent_by(&format!("{root}/proj/big.png"), &root, &roots).err(), Some(TOO_LARGE));
        assert_eq!(sent_by(&format!("{root}/proj/empty.png"), &root, &roots).err(), Some(FAILED));
        assert_eq!(sent_by(&format!("{root}/proj/folder.png"), &root, &roots).err(), Some(NOT_A_FILE));
        // A file of the right size named like a picture that is no picture: the bytes are judged by the content step.
        let stop = || false;
        fs::write(home.path().join("proj/words.png"), b"just some words").expect("a file");
        let words = sent_by(&format!("{root}/proj/words.png"), &root, &roots).expect("read as a file");
        assert_eq!(picture_content(1, Media::Png, &words, &stop).err(), Some(NOT_PREVIEWABLE));
        fs::write(home.path().join("proj/pdf.png"), fixtures::pdf_of(3_000)).expect("a file");
        let pdf = sent_by(&format!("{root}/proj/pdf.png"), &root, &roots).expect("read as a file");
        assert_eq!(picture_content(1, Media::Png, &pdf, &stop).err(), Some(NOT_PREVIEWABLE));
    }
}

#[cfg(test)]
mod pc_tests {
    use serde_json::{Value, json};
    use sylo_host_core::pc_files::{self, Reach};

    use super::{FAILED, Identity, Judged, MAX_BYTES, NOT_FOUND, PART, Uploads};
    use crate::hands::testing::FakeDisk;

    const HOME: &str = "/C:/Users/ana";
    const START: u64 = 1_800_000_000_000;
    const PATH: &str = "~/Documents/statement.pdf";

    fn reach() -> Reach {
        Reach::new(String::from(HOME), vec![format!("{HOME}/Sylo/home")])
    }

    // Three parts, the last of 100 bytes, each byte telling its place.
    fn content() -> Vec<u8> {
        (0..2 * PART + 100).map(|at| u8::try_from(at.wrapping_mul(31) % 251).expect("a byte")).collect()
    }

    fn disk() -> FakeDisk {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/statement.pdf", &content());
        disk
    }

    fn judged(disk: &FakeDisk) -> Judged {
        Judged::of_pc(Box::new(pc_files::bytes_of(disk, &reach(), &disk.at("Documents/statement.pdf"), MAX_BYTES).expect("a file to hand out")))
    }

    #[test]
    fn a_pc_file_is_named_by_its_real_path_and_staged_taken_and_held() {
        let disk = disk();
        let uploads = Uploads::default();
        uploads.stage("call", judged(&disk));
        let (name, folder, size, expected) = uploads.staged("call").expect("staged");
        assert_eq!((name.as_str(), folder.as_str(), size), ("statement.pdf", "/C:/Users/ana/Documents", content().len() as u64));
        assert_eq!(expected.get("size").and_then(Value::as_u64), Some(size));
        assert!(uploads.staged("other").is_none());
        assert!(uploads.take("other").is_none());
        let taken = uploads.take("call").expect("taken once");
        assert!(uploads.take("call").is_none());
        uploads.hold("w", PATH, taken, START);
        assert_eq!(uploads.holding(), 1);
        let first = uploads.read("w", PATH, 1, START).expect("part 1");
        assert_eq!((first.parts, first.size, first.name.as_str(), first.suffix), (3, size, "statement.pdf", ""));
    }

    #[test]
    fn every_part_of_a_pc_file_reads_byte_for_byte_and_the_last_lets_go() {
        let disk = disk();
        let uploads = Uploads::default();
        uploads.hold("w", PATH, judged(&disk), START);
        let mut joined = Vec::new();
        for part in 1..=3 {
            let read = uploads.read("w", PATH, part, START).expect("a part");
            assert_eq!(read.bytes.len() as u64, if part == 3 { 100 } else { PART });
            joined.extend_from_slice(&read.bytes);
        }
        assert!(joined == content(), "the parts join to the file");
        assert_eq!(uploads.holding(), 0, "the last part lets the file go");
        assert_eq!(uploads.read("w", PATH, 1, START), Err(NOT_FOUND));
    }

    #[test]
    fn a_repeat_of_an_older_part_of_a_pc_file_reads_it_again() {
        let disk = disk();
        let uploads = Uploads::default();
        uploads.hold("w", PATH, judged(&disk), START);
        let want = |part: u64| {
            let from = usize::try_from((part - 1) * PART).expect("an offset");
            content()[from..from + usize::try_from(PART).expect("a size")].to_vec()
        };
        assert!(uploads.read("w", PATH, 2, START).expect("part 2").bytes == want(2));
        assert!(uploads.read("w", PATH, 1, START).expect("part 1 after 2").bytes == want(1));
        assert!(uploads.read("w", PATH, 2, START).expect("part 2 again").bytes == want(2));
        assert_eq!(uploads.holding(), 1);
    }

    #[test]
    fn a_failed_read_of_a_pc_file_lets_it_go() {
        let disk = disk();
        let uploads = Uploads::default();
        uploads.hold("w", PATH, judged(&disk), START);
        assert!(uploads.read("w", PATH, 1, START).is_ok());
        disk.touch("Documents/statement.pdf");
        assert_eq!(uploads.read("w", PATH, 2, START), Err(FAILED));
        assert_eq!(uploads.holding(), 0);
        assert_eq!(uploads.read("w", PATH, 3, START), Err(NOT_FOUND), "the next part finds nothing held");
    }

    #[test]
    fn what_an_ask_is_bound_to_for_a_pc_file_changes_with_the_file() {
        let disk = disk();
        let before = judged(&disk).expected();
        assert_eq!(judged(&disk).expected(), before, "the same file is bound the same");
        for key in ["volume", "file", "size", "written"] {
            assert!(before.get(key).is_some(), "{key}");
        }
        assert!(before.get("file").is_some_and(Value::is_string) && before.get("written").is_some_and(Value::is_string));
        disk.touch("Documents/statement.pdf");
        let touched = judged(&disk).expected();
        assert_ne!(touched, before, "a touch moves it");
        assert_eq!(touched.get("size"), before.get("size"));
        disk.rewrite("Documents/statement.pdf", &[7; 5]);
        assert_ne!(judged(&disk).expected(), touched, "a rewrite moves it");
    }

    #[test]
    fn a_macs_judged_keeps_its_own_fields_and_binding() {
        let judged = Judged::of_bytes(String::from("picture-1.png"), vec![1, 2, 3]);
        assert!(judged.pc.is_none() && judged.file.is_none());
        assert_eq!((judged.name.as_str(), judged.folder.as_str(), judged.size), ("picture-1.png", "", 3));
        assert_eq!(judged.expected(), json!({"device": 0, "inode": 0, "size": 3, "modified": "0"}));
        let identity = Identity { device: 4, inode: 5, size: 6, modified: None };
        let mac = Judged { identity, ..Judged::of_bytes(String::new(), vec![0]) };
        assert_eq!(mac.expected(), json!({"device": 4, "inode": 5, "size": 6, "modified": "0"}));
    }
}
