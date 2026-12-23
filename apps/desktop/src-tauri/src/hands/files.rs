//! Files (device-host rules 12, 16, 23, 24, 39 and 54): what the `files_` ops do once the single entry let a call through, in the home
//! folder. The roots are the home folder, which every `files_` op reaches (`policy::reaches_home`), and the Sylo folder (`~/Sylo`) and any
//! folder the person set apart, kept as canonical paths in the settings, whose own settings win inside them; the rules' denylist holds
//! whatever the setting says: hidden files and folders, the home folder's `Library`
//! (keychains, other apps' data and this app's own folders among it), and, without Full Disk Access, the places macOS guards with a prompt
//! of its own. A path names one place: `..` never passes the spec's own check, links are followed when the path is resolved, and a path that
//! resolves outside the roots is refused before any setting is read.
//!
//! What this module does to the disk, and nothing more:
//! - lists a folder, never inside a place it may not read;
//! - finds files with Spotlight (`mdfind -onlyin`), and keeps only what lies in the folder and may be read; when Spotlight has nothing (it is off,
//!   or has not indexed yet) it looks through names in the folder instead, or in Desktop, Documents and Downloads for the home folder, within a
//!   limit of depth, entries and time;
//! - reads a text file whole, and a rich file through `textutil` (a PDF goes through the host's own PDFKit script), up to 1 MiB of file;
//! - writes text atomically: a new hidden file beside the target, written and flushed, then renamed onto the target at the op's one commit
//!   point. Without `replace` the rename never takes the place of a file that is there, so a write leaves either the old file or the new
//!   one, never part of either;
//! - moves an item, never onto one that is there, and never to another disk (a copy and a delete is not a move);
//! - makes one folder.
//!
//! There is no delete. Moving to the Trash is the system's own (`commands::Native::trash`), and the only `remove_file` here takes away the
//! hidden file a write made, when the write did not go through: `drop_temp`, which a test checks is the module's only removal.

use std::collections::VecDeque;
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Map, Value};

use super::code::sessions::{Exclude, Watcher};
use super::harness::Harness;
use super::obsidian;
use super::ops::Op;
use super::paths;
use super::policy::{FolderSetting, Verdict};
use super::queue::Stop;

/// The largest file `files_read` reads (rule 12): one over it is `too_large`, whatever it holds. 64 MiB since change `host-unpaced` (1 MiB before it); only the
/// first `READ_PREFIX` bytes of a text file are read, as the answer shows 20,000 characters at most.
pub const MAX_READ: u64 = 67_108_864;
/// The bytes of a text file `files_read` reads: far more than the answer can show.
pub(crate) const READ_PREFIX: u64 = 4_194_304;
/// The most paths `files_find` gives (rule 12).
pub const MAX_FOUND: usize = 500;
/// The most of a folder `files_list` looks through: a folder holding more is listed from what was read, and says so.
pub(crate) const MAX_SCANNED: usize = 100_000;
/// The most Spotlight's answer, and a rich file's text, may hold before it is cut off.
const MAX_FOUND_BYTES: usize = 512 * 1024;
const MAX_CONVERTED: usize = 2 * 1024 * 1024;
/// How far the by-name walk of `files_find` goes when Spotlight has nothing: folders deep, entries looked at, and seconds. It stops at the first
/// of them and gives what it found, so a call is never held up by it (the call's own budget is 20 seconds).
pub(crate) const WALK_DEPTH: usize = 12;
pub(crate) const WALK_ENTRIES: usize = 200_000;
pub(crate) const WALK_TIME: Duration = Duration::from_secs(15);
/// The places the home folder's by-name walk looks in.
const WALK_FOLDERS: [&str; 3] = ["Desktop", "Documents", "Downloads"];
/// The system's own tools, at their fixed places.
const MDFIND: &str = "/usr/bin/mdfind";
const TEXTUTIL: &str = "/usr/bin/textutil";
/// The kinds of file `textutil` turns into text (its `-convert` formats, without the packages that are folders).
const RICH: [&str; 8] = ["rtf", "doc", "docx", "odt", "html", "htm", "webarchive", "wordml"];

static NEXT: AtomicU64 = AtomicU64::new(0);

/// The call's own wait for a process the op started, which ends it when the call is stopped or out of time.
pub type Wait<'a> = &'a dyn Fn(&mut Child) -> Result<ExitStatus, Stop>;
/// The call's own commit point: a yes lets the op change the disk, and anything else leaves it as it was.
pub type Commit<'a> = &'a dyn Fn() -> Result<(), Stop>;
/// A rename that never takes the place of something there (on macOS `renamex_np` with `RENAME_EXCL`), where the system has one.
pub type Exclusive = fn(&Path, &Path) -> io::Result<()>;

/// Why an op did nothing, or stopped. Every one but `Stopped` and `Failed` is found before anything changed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum No {
    /// Nothing is at the path, or the folder a new item goes in isn't there.
    NotFound,
    /// Something is at the path already.
    Exists,
    /// A file over `MAX_READ`.
    TooLarge,
    /// A file that isn't text, or a kind this host can't turn into text.
    NotText,
    /// An item that takes no changes here: a folder for a file, a folder the person chose (or one holding one), the inside of an app,
    /// or a move to another disk.
    Unchangeable,
    Stopped(Stop),
    Failed,
}

/// What a folder holds, as `files_list` says it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub name: String,
    pub kind: Kind,
    /// A file's size in bytes.
    pub size: Option<u64>,
    /// When it last changed, in seconds since 1970.
    pub changed: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Folder,
    File,
    Link,
    Other,
    /// A place macOS guards, inside a folder the person chose, while the host has no Full Disk Access: listed by its name alone.
    Guarded,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Listing {
    pub entries: Vec<Entry>,
    /// How many more there were than the limit let through.
    pub more: usize,
    /// The folder held more than `MAX_SCANNED` entries, and only those were looked at.
    pub cut: bool,
}

/// How a file is read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Readable {
    Text,
    /// Through `textutil`.
    Rich,
    /// Through the host's own PDFKit script.
    Pdf,
}

/// The canonical paths a call's path arguments name (rule 16), every one or none. A call that names a run or a session of the person's gets the folder this host holds for it, never
/// one the call names; the Mac's `paths` and the tests' bench both resolve through this one function.
pub fn call_paths(op: &Op, args: &Map<String, Value>, home: &str, full_disk: bool, harness: &Harness, watcher: &Watcher, now: u64) -> Vec<String> {
    // The folder of a run the host started is the one it recorded, not one the call names (rules 57 and 59); the call's `folder` is checked
    // against it when the words go (`moved`). A run the host doesn't know has no folder: the call gets none, and the pipeline refuses it.
    if matches!(op.name, "code_send" | "code_attach" | "code_answer") && op.folder_paths(args) == 1 {
        let run = args.get("run").and_then(Value::as_str);
        return run.and_then(|run| harness.allowed_folder_of(run)).into_iter().collect();
    }
    // The person's own words and reads reach a session a run of this host writes by its id (change `host-runs-by-session`): its folder is the run's recorded one. A rename is the
    // person's own typed act too, so it reaches such a session as a send does (the registry below leaves the host's runs out, which made a rename `not_found`), and so do the
    // files that go with the words. `Op::reaches_own_runs` is the one rule (the executors ask it too). The model's `code_session_send` and the rest never take a run of this host
    // for a session of the person's own, so they go on to the registry below.
    if op.reaches_own_runs()
        && let Some(own) = args.get("session").and_then(Value::as_str).and_then(|session| harness.own_run_of(session))
    {
        return vec![own.folder];
    }
    // A later part of an attachment that an earlier part opened for this session and folder on this connection: the session's folder is the one that part found, so the registry
    // is read once per attachment, not once per part (a hundred parts of a picture, each a scan of it).
    if op.name == "code_session_attach"
        && let (Some(session), Some(attach), Some(folder), Some(part)) = (
            args.get("session").and_then(Value::as_str),
            args.get("attach").and_then(Value::as_str),
            args.get("folder").and_then(Value::as_str),
            args.get("part").and_then(Value::as_u64),
        )
        && part != 1
        && let Some(canonical) = super::code::attach::opened_folder(
            &format!("session:{session}"),
            attach,
            &super::code::attach::Opened { folder, link: super::code::attach::link() },
            now,
        )
    {
        return vec![canonical];
    }
    // The folder of a session of the person's is the one the host reads in the program's own registry; the call's `folder` is checked
    // against it when the words go (`moved`). One that is not among their sessions has none, and the pipeline refuses the call.
    if matches!(
        op.name,
        "code_session_read"
            | "code_session_send"
            | "code_session_type"
            | "code_session_name"
            | "code_session_release"
            | "code_session_title"
            | "code_session_follow"
            | "code_session_picture"
    ) || (matches!(op.name, "code_file_read" | "code_folder_list" | "code_file_find" | "code_session_attach") && args.contains_key("session"))
    {
        let session = args.get("session").and_then(Value::as_str);
        // Asked only while Remote is on (the pipeline reads a session call's facts for no other case), so the program's other folders are looked in.
        let own = op.on_own_session(args);
        let unread = |path: &str| paths::unread_session(own, path, home, full_disk);
        let exclude = Exclude::of(harness);
        let listed = session.and_then(|session| watcher.folder_of(session, &unread, true, &exclude, now));
        // A session the registry no longer lists, read around a line of its transcript (rule 113): the folder the transcript says it
        // worked in, from the index, which holds only transcripts of folders the person let be read.
        let indexed = || {
            session
                .filter(|_| op.name == "code_session_read" && args.contains_key("at"))
                .and_then(|session| watcher.indexed_folder_of(session, &unread, true, &exclude))
        };
        // A session in a place macOS guards, with no Full Disk Access: its folder as the program's record writes it, for the call to be told
        // which place needs the grant (rule 62). Nothing is looked at there; the call is refused on the text.
        let guarded = || session.and_then(|session| watcher.unread_folder_of(session, &unread, true, &exclude));
        return listed.or_else(indexed).or_else(guarded).into_iter().collect();
    }
    // The file a preview names is judged by the op against the folders of the run or session, not here: it is no folder of a setting's.
    if matches!(op.name, "code_file_read" | "code_folder_list" | "code_file_find") {
        return Vec::new();
    }
    paths_of(op, args, home, full_disk)
}

/// The paths a call's path arguments name (rule 16), every one or none, as `policy::Facts::paths` holds them: a path that doesn't resolve
/// is outside the folders. `files_list` and `files_find` without `folder` look in the Sylo folder, `~/Sylo`. Without Full Disk Access a path
/// that leads into a place macOS guards is given as far as it was followed, and nothing there is read; with or without it nothing in the
/// home folder's Library or behind a dot segment is read either.
pub fn paths_of(op: &Op, args: &Map<String, Value>, home: &str, full_disk: bool) -> Vec<String> {
    let guard = |path: &str| paths::unread_on_the_way(path, home, full_disk);
    let guard: Option<&dyn Fn(&str) -> bool> = Some(&guard);
    let resolve = |path: &str| match paths::resolve_unless(path, Path::new(home), guard) {
        Ok(resolved) => Some(resolved),
        Err(paths::Unresolved::Guarded(reached)) => Some(reached),
        Err(_) => None,
    };
    if matches!(op.name, "files_list" | "files_find") && !args.contains_key("folder") {
        return resolve("~/Sylo").or_else(|| resolve("~")).into_iter().collect();
    }
    let resolved: Option<Vec<String>> = op.path_args().map(|name| resolve(args.get(name).and_then(Value::as_str)?)).collect();
    resolved.unwrap_or_default()
}

/// Whether `files_write` would replace a file (the fact `exists`, rule 26.7), read from the path the resolver already followed. A path the
/// host may not read counts as one that exists, which asks rather than allows; the call is refused before then anyway.
pub fn exists(op: &Op, paths: &[String], home: &str, full_disk: bool) -> bool {
    match (op.name, paths.first()) {
        ("files_write", Some(path)) if !paths::unread(path, home, full_disk) => fs::symlink_metadata(path).is_ok(),
        ("files_write", _) => true,
        _ => false,
    }
}

/// The links of the vaults around and at the chosen folders (see `obsidian::Links`), looked at once for a call.
pub fn vault_links(folders: &[FolderSetting], home: &str, full_disk: bool) -> obsidian::Links {
    let roots: Vec<String> = folders.iter().map(|folder| folder.root.clone()).collect();
    obsidian::Links::of_vaults(&roots, home, full_disk)
}

/// Whether a `files_write` or `files_move` would add a script file (`.js`, `.mjs`, `.cjs`, `.ts`, `.jsx`, `.tsx`) to an Obsidian vault, or a
/// folder holding one, or would move a folder holding an `.obsidian` entry (which brings a vault's settings and plugins, or makes a vault): the
/// fact `script`, rule 26.9. A vault holds a path by its own path or through a link in it (`links`). A script that is moved about inside its
/// own vault is not new. A path the host may not read is looked at for nothing and counts as no (the call is refused before it runs).
pub fn script_into_vault(op: &Op, paths: &[String], home: &str, full_disk: bool, links: &obsidian::Links) -> bool {
    let name = |path: &str| path.rsplit('/').next().unwrap_or_default().to_owned();
    match (op.name, paths) {
        ("files_write", [path, ..]) => !paths::unread(path, home, full_disk) && obsidian::is_script_name(&name(path)) && !links.vaults(path).is_empty(),
        ("files_move", [from, to]) => {
            if paths::unread(to, home, full_disk) || paths::unread(from, home, full_disk) {
                return false;
            }
            let meta = fs::symlink_metadata(from);
            if meta.as_ref().is_ok_and(|meta| meta.is_dir()) && obsidian::folder_has_config(from) {
                return true;
            }
            let into = links.vaults(to);
            if into.is_empty() {
                return false;
            }
            let own = links.vaults(from) == into;
            match meta {
                Ok(meta) if meta.is_dir() => !own && obsidian::folder_has_script(from),
                Ok(_) => obsidian::is_script_name(&name(to)) && !(own && obsidian::is_script_name(&name(from))),
                Err(_) => false,
            }
        }
        _ => false,
    }
}

/// Whether a path found in `root` may be shown: canonical, inside the root, not protected (rule 23), not in a place the host may not read
/// now (rule 54), and in a folder whose looking is allowed, or in the call's own folder, whose verdict let the call run.
pub fn visible(path: &str, root: &str, home: &str, full_disk: bool, folders: &[FolderSetting]) -> bool {
    if !paths::is_canonical(path) || !paths::within(path, root) || paths::is_protected(path, home) || paths::unread(path, home, full_disk) {
        return false;
    }
    let holder = folders.iter().filter(|folder| paths::within(path, &folder.root)).max_by_key(|folder| folder.root.len());
    let own = folders.iter().filter(|folder| paths::within(root, &folder.root)).max_by_key(|folder| folder.root.len());
    match (holder, own) {
        (Some(holder), Some(own)) => holder.root == own.root || holder.see == Verdict::Allow,
        _ => false,
    }
}

/// Whether a canonical path is one of the secret stores no op of the host reads (rule 23): any hidden segment (`~/.ssh`, `~/.gnupg`, `~/.aws`,
/// `~/.config`, `~/.kube`, `.env` files), the home folder's `Library` (Keychains, browser profiles, the host's own key stores) and anything
/// outside the home folder and `/Volumes`. The one check for any op that reads a file by path, so none keeps a narrower list of its own.
pub fn is_secret_path(path: &str, home: &str) -> bool {
    paths::is_protected(path, home)
}

/// The folders a `files_` op reaches: the chosen ones, and the home folder besides unless the person chose it themselves
/// (`policy::reaches_home`).
pub fn reached(folders: &[FolderSetting], home: &str) -> Vec<FolderSetting> {
    folders.iter().cloned().chain(super::policy::home_unless_chosen(folders, home)).collect()
}

/// Whether a path is, or is inside, an app (a segment ending in `.app`): a program's own files, which no op changes, the host's own app
/// wherever it is installed included.
pub fn in_app_bundle(path: &str) -> bool {
    path.split('/').any(|segment| segment.len() > 4 && segment.to_lowercase().ends_with(".app"))
}

/// Whether a path is a chosen folder, or holds one: moving or trashing it would take a folder out from under the person's settings.
pub fn holds_a_root(path: &str, folders: &[FolderSetting]) -> bool {
    folders.iter().any(|folder| paths::within(&folder.root, path))
}

/// The same, with `Sylo` in the home folder always counted as a root, kept as a folder setting or not: a host whose settings could not be read
/// still never moves or trashes the Sylo folder itself, nor a folder holding it.
pub fn holds_a_root_or_the_sylo_folder(path: &str, folders: &[FolderSetting], home: &str) -> bool {
    holds_a_root(path, folders) || paths::within(&format!("{home}/Sylo"), path)
}

/// How `files_read` reads the file at `path`, by its extension, ignoring case.
pub fn readable(path: &str) -> Readable {
    let extension = Path::new(path).extension().and_then(|extension| extension.to_str()).map(str::to_lowercase).unwrap_or_default();
    if extension == "pdf" {
        Readable::Pdf
    } else if RICH.contains(&extension.as_str()) {
        Readable::Rich
    } else {
        Readable::Text
    }
}

/// The host's file work, with the system's tools it runs from their fixed places.
pub struct Files {
    mdfind: PathBuf,
    textutil: PathBuf,
    home: PathBuf,
    exclusive: Option<Exclusive>,
    /// The most entries the by-name walk looks at and the longest it runs.
    walk: (usize, Duration),
}

impl Files {
    /// The host's, with the system's own tools and the system's rename that never replaces, where there is one.
    pub fn new(home: PathBuf, exclusive: Option<Exclusive>) -> Self {
        Self { mdfind: PathBuf::from(MDFIND), textutil: PathBuf::from(TEXTUTIL), home, exclusive, walk: (WALK_ENTRIES, WALK_TIME) }
    }

    /// The same, with stand-ins for the tools, for tests.
    #[cfg(test)]
    pub fn with_tools(home: PathBuf, mdfind: PathBuf, textutil: PathBuf) -> Self {
        Self { mdfind, textutil, home, exclusive: None, walk: (WALK_ENTRIES, WALK_TIME) }
    }

    /// The same, with the by-name walk held to fewer entries or less time, for tests.
    #[cfg(test)]
    pub fn walking(mut self, entries: usize, time: Duration) -> Self {
        self.walk = (entries, time);
        self
    }

    /// The entries of the folder at `folder`, folders first, then by name ignoring case: at most `limit`, the rest counted. Hidden entries
    /// and the home folder's `Library` are left out (rule 23); a guarded place, while there is no Full Disk Access, is given by its name and
    /// never looked at (rule 54).
    pub fn list(&self, folder: &str, home: &str, full_disk: bool, limit: usize, stopped: &dyn Fn() -> Option<Stop>) -> Result<Listing, No> {
        list_folder(folder, home, full_disk, limit, &|_, _| false, stopped)
    }

    /// The paths Spotlight finds for `query` in the folder at `root`, as it gives them, before `visible` keeps those that may be shown. The
    /// query starts with a space, so no word of it is ever read as one of `mdfind`'s own options.
    pub fn find(&self, root: &str, query: &str, wait: Wait<'_>) -> Result<Vec<String>, No> {
        let mut command = self.tool(&self.mdfind);
        command.arg("-0").arg("-onlyin").arg(root).arg(format!(" {query}"));
        let printed = captured(command, MAX_FOUND_BYTES, wait)?;
        Ok(printed.split(|byte| *byte == 0).filter(|path| !path.is_empty()).filter_map(|path| std::str::from_utf8(path).ok()).map(String::from).collect())
    }

    /// Where the by-name walk looks for `root`: the home folder's Desktop, Documents and Downloads (those that are folders), since walking
    /// the whole home folder would be a search of everything; any other folder is looked through itself.
    pub fn name_roots(root: &str, home: &str) -> Vec<String> {
        if root != home {
            return vec![String::from(root)];
        }
        WALK_FOLDERS.iter().map(|folder| format!("{home}/{folder}")).filter(|folder| fs::symlink_metadata(folder).is_ok_and(|meta| meta.is_dir())).collect()
    }

    /// The paths in `roots`, and the folders in them, whose names hold every word of `query` (any case), nearest first and at most
    /// `MAX_FOUND + 1` of them, so the caller can say there are more. For when Spotlight finds nothing. It never goes into a hidden folder, a
    /// link, an app, a place `paths::unread` says is not read (the home folder's `Library`, and without Full Disk Access every place macOS
    /// guards), a folder `skip` says is not for looking at (one the person's settings do not let the work see), or deeper than `WALK_DEPTH`;
    /// and it gives what it has when it has looked at `WALK_ENTRIES` entries or run for `WALK_TIME`, which are checked before each folder is
    /// read and while it is read, so one huge or slow folder is not read whole. What it finds is shown only through `visible`, as what
    /// Spotlight finds is.
    pub fn find_by_name(
        &self,
        roots: &[String],
        home: &str,
        query: &str,
        full_disk: bool,
        skip: &dyn Fn(&str) -> bool,
        stopped: &dyn Fn() -> Option<Stop>,
    ) -> Result<Vec<String>, No> {
        let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
        if words.is_empty() {
            return Ok(Vec::new());
        }
        let (most, longest) = self.walk;
        let started = Instant::now();
        let mut looked = 0usize;
        let mut found = Vec::new();
        let mut folders: VecDeque<(String, usize)> = roots.iter().map(|root| (root.clone(), 0)).collect();
        while let Some((folder, depth)) = folders.pop_front() {
            if let Some(stop) = stopped() {
                return Err(No::Stopped(stop));
            }
            if looked >= most || started.elapsed() > longest {
                return Ok(found);
            }
            if paths::is_protected(&folder, home) || paths::unread(&folder, home, full_disk) || skip(&folder) {
                continue;
            }
            let Ok(read) = fs::read_dir(&folder) else { continue };
            // Only as many entries as are left to look at are taken, and the time and the call's stop are looked at while they are read.
            let mut entries: Vec<(String, bool)> = Vec::new();
            for (at, entry) in read.enumerate() {
                if at.is_multiple_of(64) {
                    if let Some(stop) = stopped() {
                        return Err(No::Stopped(stop));
                    }
                    if started.elapsed() > longest {
                        return Ok(found);
                    }
                }
                if looked + entries.len() >= most {
                    break;
                }
                let Ok(entry) = entry else { continue };
                let (Ok(kind), Ok(name)) = (entry.file_type(), entry.file_name().into_string()) else { continue };
                if !kind.is_symlink() && !name.starts_with('.') {
                    entries.push((name, kind.is_dir()));
                }
            }
            entries.sort();
            for (name, is_folder) in entries {
                looked += 1;
                if looked.is_multiple_of(64)
                    && let Some(stop) = stopped()
                {
                    return Err(No::Stopped(stop));
                }
                let path = format!("{folder}/{name}");
                let lower = name.to_lowercase();
                if words.iter().all(|word| lower.contains(word.as_str())) {
                    found.push(path.clone());
                    if found.len() > MAX_FOUND {
                        return Ok(found);
                    }
                }
                if is_folder && depth < WALK_DEPTH && !in_app_bundle(&path) {
                    folders.push_back((path, depth + 1));
                }
            }
        }
        Ok(found)
    }

    /// The size of the regular file at `path`, which `files_read` may read: `too_large` past `MAX_READ`, and a folder or anything but a file
    /// is not one to read.
    pub fn readable_file(&self, path: &str) -> Result<u64, No> {
        let meta = fs::symlink_metadata(path).map_err(|error| not_there(&error))?;
        if !meta.is_file() {
            return Err(No::Unchangeable);
        }
        if meta.len() > MAX_READ { Err(No::TooLarge) } else { Ok(meta.len()) }
    }

    /// The text of the file at `path`: a text file as it is, in UTF-8; a rich file as `textutil` makes it. A PDF is read by the caller,
    /// through the host's own script.
    pub fn read(&self, path: &str, wait: Wait<'_>) -> Result<String, No> {
        let size = self.readable_file(path)?;
        let bytes = match readable(path) {
            Readable::Text => read_whole(path, size)?,
            Readable::Rich => {
                let mut command = self.tool(&self.textutil);
                command.args(["-convert", "txt", "-encoding", "UTF-8", "-stdout"]).arg(path);
                captured(command, MAX_CONVERTED, wait)?
            }
            Readable::Pdf => return Err(No::NotText),
        };
        text_of(&bytes).ok_or(No::NotText)
    }

    /// Writes `text` to the file at `path` atomically (rule 39): a new hidden file beside it, written and flushed to the disk, then renamed
    /// onto `path` at the commit point. Without `replace` a path that is taken is `exists`, and the rename itself never takes the place of
    /// one; with it only a regular file is replaced, keeping its permissions. Says whether a file was replaced.
    pub fn write(&self, path: &str, text: &str, replace: bool, commit: Commit<'_>) -> Result<bool, No> {
        let target = Path::new(path);
        let folder = target.parent().ok_or(No::NotFound)?;
        match fs::symlink_metadata(folder) {
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => return Err(No::NotFound),
            Err(error) => return Err(not_there(&error)),
        }
        let existing = match fs::symlink_metadata(target) {
            Ok(_) if !replace => return Err(No::Exists),
            Ok(meta) if !meta.is_file() => return Err(No::Unchangeable),
            Ok(meta) => Some(meta),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(_) => return Err(No::Failed),
        };
        let temp = folder.join(format!(".sylo-write-{}-{}.partial", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        if let Err(no) = fill(&temp, text, existing.as_ref()) {
            drop_temp(&temp);
            return Err(no);
        }
        if let Err(stop) = commit() {
            drop_temp(&temp);
            return Err(No::Stopped(stop));
        }
        let renamed = if existing.is_some() { fs::rename(&temp, target).map_err(|_| No::Failed) } else { self.place_new(&temp, target) };
        if renamed.is_err() {
            drop_temp(&temp);
        }
        renamed.map(|()| existing.is_some())
    }

    /// Moves the item at `from` to `to` (rule 39): never onto something there, into itself, or to another disk.
    pub fn move_item(&self, from: &str, to: &str, commit: Commit<'_>) -> Result<(), No> {
        let source = fs::symlink_metadata(from).map_err(|error| not_there(&error))?;
        if paths::within(to, from) {
            return Err(No::Unchangeable);
        }
        let destination = Path::new(to);
        let folder = destination.parent().ok_or(No::NotFound)?;
        let holder = match fs::symlink_metadata(folder) {
            Ok(meta) if meta.is_dir() => meta,
            Ok(_) => return Err(No::NotFound),
            Err(error) => return Err(not_there(&error)),
        };
        match fs::symlink_metadata(destination) {
            Ok(_) => return Err(No::Exists),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(No::Failed),
        }
        if device(&source) != device(&holder) {
            return Err(No::Unchangeable);
        }
        commit().map_err(No::Stopped)?;
        self.rename_new(Path::new(from), destination)
    }

    /// Makes the one folder at `path`, inside a folder that is there.
    pub fn make_folder(&self, path: &str, commit: Commit<'_>) -> Result<(), No> {
        let target = Path::new(path);
        match fs::symlink_metadata(target) {
            Ok(_) => return Err(No::Exists),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(No::Failed),
        }
        match target.parent().map(fs::symlink_metadata) {
            Some(Ok(meta)) if meta.is_dir() => {}
            _ => return Err(No::NotFound),
        }
        commit().map_err(No::Stopped)?;
        fs::create_dir(target).map_err(|error| if error.kind() == io::ErrorKind::AlreadyExists { No::Exists } else { No::Failed })
    }

    // A file written beside its place goes there only if nothing has taken the name: through the system's exclusive rename, or as a second
    // name for the same file (which fails when the name is taken), after which the hidden name goes. A disk that has neither (some
    // external volumes) gets a check and a rename, the one place a file made in between by someone else could be replaced.
    fn place_new(&self, temp: &Path, target: &Path) -> Result<(), No> {
        if let Some(exclusive) = self.exclusive {
            match exclusive(temp, target) {
                Ok(()) => return Ok(()),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => return Err(No::Exists),
                Err(_) => {}
            }
        }
        match fs::hard_link(temp, target) {
            Ok(()) => {
                drop_temp(temp);
                Ok(())
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Err(No::Exists),
            Err(_) if fs::symlink_metadata(target).is_ok() => Err(No::Exists),
            Err(_) => fs::rename(temp, target).map_err(|_| No::Failed),
        }
    }

    // A move that never takes the place of something there: the system's exclusive rename, or, on a disk that has none, a check and a
    // rename. A second name and a removal of the first would be a move too, but a removal is what this module never does to the person's files.
    fn rename_new(&self, from: &Path, to: &Path) -> Result<(), No> {
        if let Some(exclusive) = self.exclusive {
            match exclusive(from, to) {
                Ok(()) => return Ok(()),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => return Err(No::Exists),
                Err(_) => {}
            }
        }
        checked_rename(from, to)
    }

    fn tool(&self, program: &Path) -> Command {
        let mut command = Command::new(program);
        command.env_clear().env("PATH", "/usr/bin:/bin").env("HOME", &self.home).current_dir("/");
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        command
    }
}

fn checked_rename(from: &Path, to: &Path) -> Result<(), No> {
    if fs::symlink_metadata(to).is_ok() {
        return Err(No::Exists);
    }
    fs::rename(from, to).map_err(|_| No::Failed)
}

/// Takes away the hidden file a write made, when the write did not go through. The only removal in this module.
fn drop_temp(temp: &Path) {
    let _ = fs::remove_file(temp);
}

// The new hidden file, made only if nothing has that name (so a link put there is never followed), written whole and flushed to the disk,
// with the permissions of the file it replaces.
fn fill(temp: &Path, text: &str, replaces: Option<&Metadata>) -> Result<(), No> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(temp).map_err(|_| No::Failed)?;
    file.write_all(text.as_bytes()).map_err(|_| No::Failed)?;
    file.sync_all().map_err(|_| No::Failed)?;
    if let Some(replaced) = replaces {
        fs::set_permissions(temp, replaced.permissions()).map_err(|_| No::Failed)?;
    }
    Ok(())
}

// Reads a regular file of `size` bytes whole, and only the file that was looked at: one put in its place since is not read.
fn read_whole(path: &str, size: u64) -> Result<Vec<u8>, No> {
    let looked = fs::symlink_metadata(path).map_err(|error| not_there(&error))?;
    let mut file = File::open(path).map_err(|error| not_there(&error))?;
    let opened = file.metadata().map_err(|_| No::Failed)?;
    if !opened.is_file() || !same_file(&looked, &opened) {
        return Err(No::Failed);
    }
    let mut bytes = Vec::with_capacity(usize::try_from(size.min(READ_PREFIX)).unwrap_or(0));
    (&mut file).take(READ_PREFIX).read_to_end(&mut bytes).map_err(|_| No::Failed)?;
    // A cut inside a character is not a reason to call a text no text; bytes that are not UTF-8 anywhere else are, as before.
    if bytes.len() as u64 == READ_PREFIX
        && size > READ_PREFIX
        && let Err(error) = std::str::from_utf8(&bytes)
        && error.error_len().is_none()
    {
        bytes.truncate(error.valid_up_to());
    }
    Ok(bytes)
}

// Text in UTF-8, without a byte-order mark: anything else, or text that holds a NUL, is not text this host reads.
fn text_of(bytes: &[u8]) -> Option<String> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    if bytes.contains(&0) {
        return None;
    }
    String::from_utf8(bytes.to_vec()).ok()
}

// What a tool printed, up to `most` bytes, read beside the call's wait so a tool that prints without end can't hold the call past its time.
fn captured(mut command: Command, most: usize, wait: Wait<'_>) -> Result<Vec<u8>, No> {
    let mut child = command.spawn().map_err(|_| No::Failed)?;
    let reader = child.stdout.take().map(|mut stdout| {
        thread::spawn(move || {
            let mut printed = Vec::new();
            let read = (&mut stdout).take(most as u64 + 1).read_to_end(&mut printed);
            let _ = io::copy(&mut stdout, &mut io::sink());
            read.map(|_| printed)
        })
    });
    let status = wait(&mut child).map_err(No::Stopped)?;
    let printed = reader.and_then(|reader| reader.join().ok()).and_then(Result::ok).ok_or(No::Failed)?;
    if !status.success() {
        return Err(No::NotText);
    }
    let mut printed = printed;
    printed.truncate(most);
    Ok(printed)
}

/// `Files::list`, with `skip` asked of each name and its path: an entry it says yes to is left out and counted nowhere (a listing for a person's own
/// device leaves out what the host would not hand out). It needs no `Files`: the folder is read as it is.
pub fn list_folder(
    folder: &str,
    home: &str,
    full_disk: bool,
    limit: usize,
    skip: &dyn Fn(&str, &str) -> bool,
    stopped: &dyn Fn() -> Option<Stop>,
) -> Result<Listing, No> {
    match fs::symlink_metadata(folder) {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => return Err(No::Unchangeable),
        Err(error) => return Err(not_there(&error)),
    }
    let mut entries = Vec::new();
    let mut cut = false;
    for (seen, entry) in fs::read_dir(folder).map_err(|error| not_there(&error))?.enumerate() {
        if seen % 256 == 0
            && let Some(stop) = stopped()
        {
            return Err(No::Stopped(stop));
        }
        if seen >= MAX_SCANNED {
            cut = true;
            break;
        }
        let Ok(entry) = entry else { continue };
        // A name that isn't Unicode can't be named back by any op, so it isn't listed.
        let Some(name) = entry.file_name().to_str().map(String::from) else { continue };
        let path = format!("{folder}/{name}");
        if name.starts_with('.') || paths::in_library(&path, home) || paths::is_protected(&path, home) || skip(&name, &path) {
            continue;
        }
        if !full_disk && paths::guarded_by_macos(&path, home) {
            entries.push(Entry { name, kind: Kind::Guarded, size: None, changed: None });
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else { continue };
        let kind = kind_of(&meta);
        let size = (kind == Kind::File).then_some(meta.len());
        entries.push(Entry { name, kind, size, changed: changed(&meta) });
    }
    entries.sort_by_key(|entry| (!matches!(entry.kind, Kind::Folder | Kind::Guarded), entry.name.to_lowercase()));
    let more = entries.len().saturating_sub(limit);
    entries.truncate(limit);
    Ok(Listing { entries, more, cut })
}

/// How far `find_named` looks (rule 125): folders deep below each root, directory entries looked at in all, and the time the walk may take. It stops at the first of them.
#[derive(Clone, Copy, Debug)]
pub struct FindLimits {
    pub depth: usize,
    pub entries: usize,
    pub time: Duration,
}

/// The limits of `code_file_find`.
pub const FIND_LIMITS: FindLimits = FindLimits { depth: 6, entries: 20_000, time: Duration::from_secs(3) };

/// The folders a by-name walk never enters besides hidden ones: what a build or a package manager fills.
const FIND_SKIPPED: [&str; 3] = ["node_modules", "target", "dist"];

/// What a by-name walk found: the paths of the regular files of that name, with when each last changed (seconds since 1970), and whether a limit ended the walk.
#[derive(Debug, Default)]
pub struct Found {
    pub files: Vec<(String, u64)>,
    pub cut: bool,
}

/// The regular files named exactly `name` below each of `roots` (rule 125), walked breadth first, never through a link (one is not entered, and one that
/// matches is no match), not into a hidden folder, `node_modules`, `target` or `dist`, nor into a place rule 23 leaves unread or macOS guards without Full
/// Disk Access. This only finds names: nothing it returns has been judged. `stopped` ends the walk early, which says it was cut.
pub fn find_named(roots: &[String], name: &str, home: &str, full_disk: bool, limits: &FindLimits, stopped: &dyn Fn() -> bool) -> Found {
    let started = Instant::now();
    let mut found = Found::default();
    let mut seen = 0usize;
    let mut queue: VecDeque<(String, usize)> = roots.iter().map(|root| (root.trim_end_matches('/').to_owned(), 0)).collect();
    let mut walked: std::collections::HashSet<String> = std::collections::HashSet::new();
    while let Some((folder, depth)) = queue.pop_front() {
        if !walked.insert(folder.clone()) {
            continue;
        }
        if !full_disk && paths::guarded_by_macos(&folder, home) {
            continue;
        }
        let Ok(entries) = fs::read_dir(&folder) else { continue };
        for entry in entries {
            if seen >= limits.entries || started.elapsed() >= limits.time || (seen.is_multiple_of(64) && stopped()) {
                found.cut = true;
                return found;
            }
            seen += 1;
            let Ok(entry) = entry else { continue };
            let Ok(kind) = entry.file_type() else { continue };
            let Some(entry_name) = entry.file_name().to_str().map(String::from) else { continue };
            let path = format!("{folder}/{entry_name}");
            if kind.is_dir() {
                let skipped = entry_name.starts_with('.') || FIND_SKIPPED.contains(&entry_name.as_str());
                if depth < limits.depth && !skipped && !paths::in_library(&path, home) && !paths::is_protected(&path, home) {
                    queue.push_back((path, depth + 1));
                }
            } else if kind.is_file() && entry_name == name {
                let Ok(meta) = entry.metadata() else { continue };
                found.files.push((path, changed(&meta).unwrap_or(0)));
            }
        }
    }
    found
}

fn not_there(error: &io::Error) -> No {
    if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) { No::NotFound } else { No::Failed }
}

fn kind_of(meta: &Metadata) -> Kind {
    let kind = meta.file_type();
    if kind.is_symlink() {
        Kind::Link
    } else if kind.is_dir() {
        Kind::Folder
    } else if kind.is_file() {
        Kind::File
    } else {
        Kind::Other
    }
}

fn changed(meta: &Metadata) -> Option<u64> {
    meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok().map(|since| since.as_secs())
}

#[cfg(unix)]
fn same_file(a: &Metadata, b: &Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    a.dev() == b.dev() && a.ino() == b.ino()
}

#[cfg(not(unix))]
fn same_file(_: &Metadata, _: &Metadata) -> bool {
    false
}

#[cfg(unix)]
fn device(meta: &Metadata) -> u64 {
    std::os::unix::fs::MetadataExt::dev(meta)
}

#[cfg(not(unix))]
fn device(_: &Metadata) -> u64 {
    u64::MAX
}

/// A size in the host's own words: bytes, then kilobytes and megabytes of a thousand, to one decimal.
pub fn size_words(bytes: u64) -> String {
    match bytes {
        1 => String::from("1 byte"),
        0..1000 => format!("{bytes} bytes"),
        1000..1_000_000 => format!("{}.{} KB", bytes / 1000, bytes % 1000 / 100),
        _ => format!("{}.{} MB", bytes / 1_000_000, bytes % 1_000_000 / 100_000),
    }
}

/// A time in seconds since 1970 as `YYYY-MM-DD HH:MM UTC`.
pub fn minute_words(seconds: u64) -> String {
    let (days, rest) = (seconds / 86_400, seconds % 86_400);
    let (year, month, day) = civil(days);
    format!("{year:04}-{month:02}-{day:02} {:02}:{:02} UTC", rest / 3600, rest % 3600 / 60)
}

// The day of the Gregorian calendar `days` after 1970-01-01 (Howard Hinnant's `civil_from_days`, for days on or after the epoch).
pub(crate) fn civil(days: u64) -> (u64, u64, u64) {
    let z = days + 719_468;
    let era = z / 146_097;
    let of_era = z % 146_097;
    let year_of_era = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted = (5 * of_year + 2) / 153;
    let day = of_year - (153 * shifted + 2) / 5 + 1;
    let month = if shifted < 10 { shifted + 3 } else { shifted - 9 };
    let year = year_of_era + era * 400 + u64::from(month <= 2);
    (year, month, day)
}

#[cfg(unix)]
#[cfg(test)]
mod tests {
    // Rule 125's walk: how deep, how many entries, how long, and what it never enters.
    #[test]
    fn a_by_name_walk_goes_six_folders_deep_never_through_a_link_and_ends_at_its_limits() {
        use super::{FIND_LIMITS, FindLimits, find_named};
        use std::os::unix::fs::symlink;
        let dir = TempDir::new("files-find-named");
        let root = dir.canonical();
        let put = |relative: &str| {
            let path = format!("{root}/{relative}");
            fs::create_dir_all(path.rsplit_once('/').map_or("", |(folder, _)| folder)).expect("a folder");
            fs::write(path, b"x").expect("a file");
        };
        for relative in [
            "a.md",
            "x/a.md",
            "1/2/3/4/5/6/a.md",
            "1/2/3/4/5/6/7/a.md",
            ".hidden/a.md",
            "node_modules/a.md",
            "target/a.md",
            "dist/a.md",
            "b/a.md.bak",
            "c/A.md",
        ] {
            put(relative);
        }
        symlink(format!("{root}/x"), format!("{root}/ln")).expect("a link to a folder");
        symlink(format!("{root}/a.md"), format!("{root}/b/a.md")).expect("a link to a file");
        let names = |found: &super::Found| {
            let mut paths: Vec<String> = found.files.iter().map(|(path, _)| path.trim_start_matches(root.as_str()).to_owned()).collect();
            paths.sort();
            paths
        };
        let home = root.as_str();
        let never = || false;
        let found = find_named(std::slice::from_ref(&root), "a.md", home, true, &FIND_LIMITS, &never);
        assert_eq!((names(&found), found.cut), (vec!["/1/2/3/4/5/6/a.md".to_owned(), "/a.md".to_owned(), "/x/a.md".to_owned()], false));
        assert!(found.files.iter().all(|(_, changed)| *changed > 1_000_000_000), "each has the time it changed");
        let shallow = find_named(std::slice::from_ref(&root), "a.md", home, true, &FindLimits { depth: 1, ..FIND_LIMITS }, &never);
        assert_eq!(names(&shallow), ["/a.md", "/x/a.md"], "one folder down is the limit");
        // The same folder given twice, or inside another, is walked once.
        let twice = find_named(&[root.clone(), format!("{root}/x"), root.clone()], "a.md", home, true, &FIND_LIMITS, &never);
        assert_eq!(names(&twice), names(&found), "a folder is walked once");
        // The entry limit and the time limit each end the walk, and say so; so does a stop.
        let few = find_named(std::slice::from_ref(&root), "a.md", home, true, &FindLimits { entries: 3, ..FIND_LIMITS }, &never);
        assert!(few.cut && few.files.len() < 3, "{few:?}");
        let late = find_named(std::slice::from_ref(&root), "a.md", home, true, &FindLimits { time: Duration::ZERO, ..FIND_LIMITS }, &never);
        assert!(late.cut && late.files.is_empty(), "{late:?}");
        let stopped = find_named(std::slice::from_ref(&root), "a.md", home, true, &FIND_LIMITS, &|| true);
        assert!(stopped.cut && stopped.files.is_empty(), "{stopped:?}");
    }

    #[test]
    fn the_secret_path_check_is_the_one_of_rule_23() {
        let home = "/Users/ana";
        for path in [
            "/Users/ana/.ssh/id_ed25519",
            "/Users/ana/.gnupg/private-keys-v1.d/a.key",
            "/Users/ana/.aws/credentials",
            "/Users/ana/.config/gcloud/credentials.db",
            "/Users/ana/.kube/config",
            "/Users/ana/Projects/site/.env",
            "/Users/ana/Library/Keychains/login.keychain-db",
            "/Users/ana/Library/Application Support/im.sylo.desktop/keys",
            "/etc/hosts",
        ] {
            assert!(is_secret_path(path, home), "{path}");
        }
        for path in ["/Users/ana/Documents/a.txt", "/Users/ana/Sylo/a.txt", "/Volumes/Work/a.txt"] {
            assert!(!is_secret_path(path, home), "{path}");
        }
    }

    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::process::{Child, ExitStatus};
    use std::time::{Duration, Instant};

    use serde_json::{Value, json};

    use super::{
        Files, Kind, MAX_FOUND, MAX_READ, No, Readable, WALK_TIME, exists, holds_a_root, in_app_bundle, is_secret_path, minute_words, paths_of, readable,
        size_words, visible,
    };
    use crate::hands::ops;
    use crate::hands::policy::{FolderSetting, Verdict};
    use crate::hands::queue::Stop;
    use crate::hands::testing::TempDir;

    fn waits(child: &mut Child) -> Result<ExitStatus, Stop> {
        let until = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(status) = child.try_wait().map_err(|_| Stop::Cancelled)? {
                return Ok(status);
            }
            if Instant::now() > until {
                let _ = child.kill();
                let _ = child.wait();
                return Err(Stop::Budget);
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    fn yes() -> Result<(), Stop> {
        Ok(())
    }

    fn no() -> Result<(), Stop> {
        Err(Stop::Cancelled)
    }

    fn never() -> Option<Stop> {
        None
    }

    // A home folder with the Sylo folder in it, and stand-ins for the system's tools: `mdfind` prints what `found` holds, and `textutil`
    // prints a rich file's words.
    struct Home {
        dir: TempDir,
        _tools: TempDir,
        files: Files,
    }

    impl Home {
        fn new(name: &str) -> Self {
            let (dir, tools) = (TempDir::new(name), TempDir::new(&format!("{name}-tools")));
            dir.make_dir("Sylo");
            tools.write("mdfind", "#!/bin/sh\n[ \"$1\" = -0 ] && [ \"$2\" = -onlyin ] || exit 3\ncase \"$4\" in \" \"*) ;; *) exit 4 ;; esac\ncat \"$HOME/../found\" 2>/dev/null\n");
            tools.write("textutil", "#!/bin/sh\n[ \"$1\" = -convert ] || exit 3\nfor last; do :; done\nsed 's/<[^>]*>//g' \"$last\"\n");
            for name in ["mdfind", "textutil"] {
                fs::set_permissions(tools.path().join(name), fs::Permissions::from_mode(0o755)).expect("executable");
            }
            let files = Files::with_tools(dir.path().join("Sylo"), tools.path().join("mdfind"), tools.path().join("textutil"));
            Self { dir, _tools: tools, files }
        }

        fn root(&self) -> String {
            self.dir.canonical()
        }

        fn sylo(&self) -> String {
            format!("{}/Sylo", self.root())
        }

        fn found(&self, paths: &[String]) {
            // The stand-in reads its answer beside the tools' HOME, which is the Sylo folder.
            let mut printed = Vec::new();
            for path in paths {
                printed.extend_from_slice(path.as_bytes());
                printed.push(0);
            }
            fs::write(self.dir.path().join("found"), printed).expect("an answer");
        }

        fn names_in(&self, folder: &str) -> Vec<String> {
            let mut names: Vec<String> = fs::read_dir(self.dir.path().join(folder))
                .expect("a folder")
                .map(|entry| entry.expect("an entry").file_name().into_string().expect("a name"))
                .collect();
            names.sort();
            names
        }
    }

    fn args(value: &Value) -> serde_json::Map<String, Value> {
        value.as_object().cloned().unwrap_or_default()
    }

    #[test]
    fn list_and_find_look_in_the_sylo_folder_without_a_folder() {
        let home = Home::new("files-default");
        let root = home.root();
        let list = ops::find("files_list").expect("files_list");
        assert_eq!(paths_of(list, &args(&json!({"limit": 5})), &root, false), [home.sylo()]);
        let find = ops::find("files_find").expect("files_find");
        assert_eq!(paths_of(find, &args(&json!({"query": "plan"})), &root, false), [home.sylo()]);
        assert_eq!(paths_of(find, &args(&json!({"query": "plan", "folder": "~/Sylo/notes"})), &root, false), [format!("{}/notes", home.sylo())]);
        // A path the grammar refuses resolves to nothing, which is outside every folder.
        let read = ops::find("files_read").expect("files_read");
        assert!(paths_of(read, &args(&json!({"path": "~/Sylo/../.ssh/id_ed25519"})), &root, true).is_empty());
        let moved = ops::find("files_move").expect("files_move");
        assert!(paths_of(moved, &args(&json!({"from": "~/Sylo/a", "to": "~/Sylo/./b"})), &root, true).is_empty(), "every path or none");
    }

    #[test]
    fn a_write_replaces_only_a_file_that_is_there() {
        let home = Home::new("files-exists");
        let root = home.root();
        home.dir.write("Sylo/a.txt", "a");
        let write = ops::find("files_write").expect("files_write");
        assert!(exists(write, &[format!("{}/a.txt", home.sylo())], &root, false));
        assert!(!exists(write, &[format!("{}/b.txt", home.sylo())], &root, false));
        // A place the host may not read counts as one that exists: it asks rather than allows, and is refused before then.
        assert!(exists(write, &[format!("{root}/Documents/a.txt")], &root, false));
        assert!(exists(write, &[], &root, true));
        assert!(!exists(ops::find("files_read").expect("files_read"), &[format!("{}/a.txt", home.sylo())], &root, false));
    }

    #[test]
    fn a_folder_lists_folders_first_and_never_what_is_hidden_or_guarded() {
        let home = Home::new("files-list");
        let root = home.root();
        home.dir.make_dir("Sylo/Notes");
        home.dir.write("Sylo/b.txt", "bee");
        home.dir.write("Sylo/A.txt", "a");
        home.dir.write("Sylo/.env", "SECRET=1");
        let listing = home.files.list(&home.sylo(), &root, false, 10, &never).expect("a listing");
        let names: Vec<(&str, Kind, Option<u64>)> = listing.entries.iter().map(|entry| (entry.name.as_str(), entry.kind, entry.size)).collect();
        assert_eq!(names, [("Notes", Kind::Folder, None), ("A.txt", Kind::File, Some(1)), ("b.txt", Kind::File, Some(3))]);
        assert_eq!((listing.more, listing.cut), (0, false));
        let few = home.files.list(&home.sylo(), &root, false, 1, &never).expect("a listing");
        assert_eq!((few.entries.len(), few.more), (1, 2));
        // The home folder, chosen as a whole: its Library and hidden folders are left out, and Documents, without Full Disk Access, is
        // named and never looked at.
        home.dir.make_dir("Library/Keychains");
        home.dir.make_dir(".ssh");
        home.dir.make_dir("Documents");
        let listing = home.files.list(&root, &root, false, 10, &never).expect("a listing");
        let names: Vec<(&str, Kind)> = listing.entries.iter().map(|entry| (entry.name.as_str(), entry.kind)).collect();
        assert_eq!(names, [("Documents", Kind::Guarded), ("Sylo", Kind::Folder)], "{names:?}");
        let with_access = home.files.list(&root, &root, true, 10, &never).expect("a listing");
        assert!(with_access.entries.iter().any(|entry| entry.name == "Documents" && entry.kind == Kind::Folder));
        assert_eq!(home.files.list(&format!("{}/b.txt", home.sylo()), &root, true, 10, &never), Err(No::Unchangeable));
        assert_eq!(home.files.list(&format!("{}/none", home.sylo()), &root, true, 10, &never), Err(No::NotFound));
        assert_eq!(home.files.list(&home.sylo(), &root, true, 10, &|| Some(Stop::Paused)), Err(No::Stopped(Stop::Paused)));
    }

    #[test]
    fn find_asks_spotlight_in_the_one_folder_and_keeps_what_may_be_read() {
        let home = Home::new("files-find");
        let root = home.root();
        let sylo = home.sylo();
        home.dir.make_dir("Sylo/Private");
        let shown = [
            format!("{sylo}/plan.txt"),
            format!("{sylo}/Private/key.txt"),
            format!("{sylo}/.git/config"),
            format!("{root}/Library/a"),
            String::from("/etc/hosts"),
        ];
        home.found(&shown);
        let found = home.files.find(&sylo, "-onlyin /", &waits).expect("found");
        assert_eq!(found, shown, "the query never reaches mdfind as an option");
        let folders = [
            FolderSetting::sylo_folder(&sylo),
            FolderSetting { see: Verdict::Deny, change: Verdict::Deny, ..FolderSetting::added(&format!("{sylo}/Private")) },
        ];
        let kept: Vec<&String> = found.iter().filter(|path| visible(path, &sylo, &root, true, &folders)).collect();
        assert_eq!(kept, [&format!("{sylo}/plan.txt")], "not hidden, not Library, not outside, not in a folder set to Deny");
        // In the folder the call was let into, a path is shown whatever that folder's own looking says: its verdict let the call run.
        let private = format!("{sylo}/Private");
        assert!(visible(&format!("{private}/key.txt"), &private, &root, true, &folders));
        // Without Full Disk Access nothing in a guarded place is shown, even inside a chosen folder that holds one.
        let whole = [FolderSetting::added(&root)];
        assert!(!visible(&format!("{root}/Documents/a.txt"), &root, &root, false, &whole));
        assert!(visible(&format!("{root}/Documents/a.txt"), &root, &root, true, &whole));
    }

    #[test]
    fn find_by_name_looks_through_names_nearest_first_and_stays_out_of_hidden_links_apps_and_library() {
        use std::os::unix::fs::symlink;

        let home = Home::new("files-name-walk");
        let root = home.root();
        home.dir.make_dir("Documents/QA/deep");
        home.dir.write("Documents/QA/Project-Falcon-notes-7731.txt", "x");
        home.dir.write("Documents/falcon notes.md", "x");
        home.dir.write("Documents/QA/deep/FALCON-NOTES-old.txt", "x");
        home.dir.write("Documents/falcon-budget.txt", "x");
        home.dir.make_dir("Documents/.hidden");
        home.dir.write("Documents/.hidden/falcon-notes.txt", "x");
        home.dir.make_dir("Documents/Falcon notes.app/Contents");
        home.dir.write("Documents/Falcon notes.app/Contents/falcon-notes.plist", "x");
        home.dir.make_dir("Library/Documents");
        home.dir.write("Library/Documents/falcon-notes.txt", "x");
        symlink(format!("{root}/Library"), home.dir.path().join("Documents/falcon-notes-link")).expect("a link");
        let documents = vec![format!("{root}/Documents")];
        let found = home.files.find_by_name(&documents, &root, "falcon  NOTES", true, &|_| false, &never).expect("a walk");
        // Words in any case and any order of letters inside a name; the shallow ones before the deep one; the app itself, but nothing in it.
        assert_eq!(
            found,
            [
                format!("{root}/Documents/Falcon notes.app"),
                format!("{root}/Documents/falcon notes.md"),
                format!("{root}/Documents/QA/Project-Falcon-notes-7731.txt"),
                format!("{root}/Documents/QA/deep/FALCON-NOTES-old.txt"),
            ]
        );
        // Without Full Disk Access a place macOS guards is never looked in, not even to be told it holds nothing.
        assert_eq!(home.files.find_by_name(&documents, &root, "falcon", false, &|_| false, &never), Ok(Vec::new()));
        // A query of no words finds nothing, and a folder that isn't there is nothing to look through.
        assert_eq!(home.files.find_by_name(&documents, &root, "   ", true, &|_| false, &never), Ok(Vec::new()));
        assert_eq!(home.files.find_by_name(&[format!("{root}/Nowhere")], &root, "falcon", true, &|_| false, &never), Ok(Vec::new()));
    }

    #[test]
    fn find_by_name_goes_only_so_deep_gives_at_most_one_past_the_most_and_stops_when_the_call_does() {
        let home = Home::new("files-name-walk-limits");
        let root = home.root();
        let mut deep = String::from("Downloads");
        for level in 0..15 {
            deep.push_str(&format!("/d{level}"));
            home.dir.make_dir(&deep);
            home.dir.write(&format!("{deep}/needle-{level}.txt"), "x");
        }
        let found = home.files.find_by_name(&[format!("{root}/Downloads")], &root, "needle", true, &|_| false, &never).expect("a walk");
        let names: Vec<&str> = found.iter().filter_map(|path| path.rsplit('/').next()).collect();
        let twelve: Vec<String> = (0..12).map(|level| format!("needle-{level}.txt")).collect();
        assert_eq!(names, twelve.iter().map(String::as_str).collect::<Vec<_>>(), "twelve folders down, and no deeper");
        home.dir.make_dir("Desktop");
        for number in 0..MAX_FOUND + 10 {
            home.dir.write(&format!("Desktop/needle-{number:03}.txt"), "x");
        }
        let many = home.files.find_by_name(&[format!("{root}/Desktop")], &root, "needle", true, &|_| false, &never).expect("a walk");
        assert_eq!(many.len(), MAX_FOUND + 1, "one more than the most, so the caller can say there are more");
        // The walk asks whether the call has stopped every 64 entries: 70 names that sort first are looked at before any match.
        for number in 0..70 {
            home.dir.write(&format!("Desktop/n{number}.txt"), "x");
        }
        assert_eq!(
            home.files.find_by_name(&[format!("{root}/Desktop")], &root, "needle", true, &|_| false, &|| Some(Stop::Cancelled)),
            Err(No::Stopped(Stop::Cancelled))
        );
    }

    #[test]
    fn find_by_name_reads_only_as_many_entries_as_are_left_and_gives_what_it_has_when_the_time_is_out() {
        let home = Home::new("files-name-budget");
        let root = home.root();
        home.dir.make_dir("Desktop");
        for number in 0..40 {
            home.dir.write(&format!("Desktop/needle-{number:02}.txt"), "x");
        }
        let tools = TempDir::new("files-name-budget-tools");
        let walking =
            |entries, time| Files::with_tools(home.dir.path().join("Sylo"), tools.path().join("mdfind"), tools.path().join("textutil")).walking(entries, time);
        let desktop = [format!("{root}/Desktop")];
        // Only ten of the forty entries of the one folder are taken, however many it holds.
        let few = walking(10, WALK_TIME).find_by_name(&desktop, &root, "needle", true, &|_| false, &never).expect("a walk");
        assert_eq!(few.len(), 10);
        // Once the entries are spent a second folder is not read: the 41 of the first are all it looks at.
        home.dir.make_dir("Desktop/aaa");
        home.dir.write("Desktop/aaa/needle-deep.txt", "x");
        let spent = walking(41, WALK_TIME).find_by_name(&desktop, &root, "needle", true, &|_| false, &never).expect("a walk");
        assert!(spent.len() == 40 && spent.iter().all(|path| !path.contains("/aaa/")), "{spent:?}");
        // A walk that has run past its time gives what it has: here nothing, before the first folder is read, since the call's stop check is slow.
        let slow = || {
            std::thread::sleep(Duration::from_millis(20));
            None
        };
        let late = walking(1000, Duration::from_millis(1)).find_by_name(&desktop, &root, "needle", true, &|_| false, &slow).expect("a walk, not an error");
        assert_eq!(late, Vec::<String>::new());
        // With time to spare the same walk finds them.
        let timely = walking(1000, Duration::from_secs(60)).find_by_name(&desktop, &root, "needle", true, &|_| false, &slow).expect("a walk");
        assert_eq!(timely.len(), 41);
    }

    #[test]
    fn find_by_name_does_not_enter_a_folder_it_is_told_to_skip() {
        let home = Home::new("files-name-skip");
        let root = home.root();
        home.dir.make_dir("Desktop/Private");
        home.dir.write("Desktop/Private/needle-tax.txt", "x");
        home.dir.write("Desktop/needle-open.txt", "x");
        let skip = |folder: &str| folder.ends_with("/Private");
        let found = home.files.find_by_name(&[format!("{root}/Desktop")], &root, "needle", true, &skip, &never).expect("a walk");
        assert_eq!(found, [format!("{root}/Desktop/needle-open.txt")]);
        // A root that is itself skipped is not read at all.
        let all = |_: &str| true;
        assert_eq!(home.files.find_by_name(&[format!("{root}/Desktop")], &root, "needle", true, &all, &never), Ok(Vec::new()));
    }

    #[test]
    fn find_by_name_looks_in_desktop_documents_and_downloads_for_the_home_folder_and_in_itself_for_any_other() {
        let home = Home::new("files-name-roots");
        let root = home.root();
        assert_eq!(Files::name_roots(&root, &root), Vec::<String>::new(), "none of the three is there");
        home.dir.make_dir("Documents");
        home.dir.make_dir("Downloads");
        home.dir.make_dir("Pictures");
        assert_eq!(Files::name_roots(&root, &root), [format!("{root}/Documents"), format!("{root}/Downloads")]);
        assert_eq!(Files::name_roots(&format!("{root}/Documents/QA"), &root), [format!("{root}/Documents/QA")]);
    }

    #[test]
    fn a_file_is_read_whole_as_text_and_a_rich_one_through_textutil() {
        let home = Home::new("files-read");
        let sylo = home.sylo();
        home.dir.write("Sylo/plan.txt", "\u{feff}Eggs\nOat milk\n");
        assert_eq!(home.files.read(&format!("{sylo}/plan.txt"), &waits), Ok(String::from("Eggs\nOat milk\n")));
        home.dir.write("Sylo/page.html", "<p>Hello <b>there</b></p>\n");
        assert_eq!(readable(&format!("{sylo}/page.HTML")), Readable::Rich);
        assert_eq!(home.files.read(&format!("{sylo}/page.html"), &waits), Ok(String::from("Hello there\n")));
        assert_eq!(readable(&format!("{sylo}/scan.Pdf")), Readable::Pdf);
        assert_eq!(home.files.read(&format!("{sylo}/scan.pdf"), &waits), Err(No::NotFound));
        fs::write(home.dir.path().join("Sylo/photo.jpg"), [0xff, 0xd8, 0, 1]).expect("a picture");
        assert_eq!(home.files.read(&format!("{sylo}/photo.jpg"), &waits), Err(No::NotText));
        fs::write(home.dir.path().join("Sylo/latin1.txt"), [b'c', b'a', b'f', 0xe9]).expect("a file");
        assert_eq!(home.files.read(&format!("{sylo}/latin1.txt"), &waits), Err(No::NotText));
        // Change `host-unpaced`: 64 MiB is the limit, and a text file past the old 1 MiB is read, its first 4 MiB, whole characters only.
        fs::File::create(home.dir.path().join("Sylo/big.txt")).expect("a big file").set_len(MAX_READ + 1).expect("a sparse file");
        assert_eq!(home.files.read(&format!("{sylo}/big.txt"), &waits), Err(No::TooLarge));
        fs::File::create(home.dir.path().join("Sylo/edge.bin")).expect("a file").set_len(MAX_READ).expect("a sparse file");
        assert_eq!(home.files.readable_file(&format!("{sylo}/edge.bin")), Ok(MAX_READ), "a file of exactly the limit is not too large");
        fs::write(home.dir.path().join("Sylo/five.txt"), "é".repeat(2_621_440)).expect("a file of 5 MiB");
        let five = home.files.read(&format!("{sylo}/five.txt"), &waits).expect("a text file past the old limit is read");
        assert_eq!((five.len(), five.chars().all(|c| c == 'é')), (4_194_304, true), "the first 4 MiB, cut between characters");
        let mut latin = vec![b'a'; 5_000_000];
        latin[1_000_000] = 0xe9;
        fs::write(home.dir.path().join("Sylo/big-latin1.txt"), latin).expect("a big file that is no UTF-8");
        assert_eq!(home.files.read(&format!("{sylo}/big-latin1.txt"), &waits), Err(No::NotText), "a bad byte inside the first 4 MiB is still no text");
        fs::write(home.dir.path().join("Sylo/edge.txt"), vec![b'a'; 1_048_577]).expect("a file past the old limit");
        assert_eq!(home.files.read(&format!("{sylo}/edge.txt"), &waits).map(|text| text.len()), Ok(1_048_577));
        assert_eq!(home.files.read(&sylo, &waits), Err(No::Unchangeable), "a folder is listed, not read");
        assert_eq!(home.files.read(&format!("{sylo}/none.txt"), &waits), Err(No::NotFound));
    }

    #[test]
    fn an_atomic_write_leaves_no_partial_file() {
        let home = Home::new("files-write");
        let sylo = home.sylo();
        let plan = format!("{sylo}/plan.txt");
        // Stopped at the commit point: no file, and no hidden one left beside it.
        assert_eq!(home.files.write(&plan, "eggs", false, &no), Err(No::Stopped(Stop::Cancelled)));
        assert!(home.names_in("Sylo").is_empty(), "{:?}", home.names_in("Sylo"));
        // At the commit point the new text is whole beside the target, and the target isn't there yet: the rename makes it appear at once.
        let whole = || {
            let names = home.names_in("Sylo");
            assert_eq!(names.len(), 1, "only the hidden file: {names:?}");
            assert!(names[0].starts_with(".sylo-write-") && names[0].ends_with(".partial"));
            assert_eq!(fs::read_to_string(home.dir.path().join("Sylo").join(&names[0])).expect("the hidden file"), "eggs\nmilk");
            Ok(())
        };
        assert_eq!(home.files.write(&plan, "eggs\nmilk", false, &whole), Ok(false));
        assert_eq!(fs::read_to_string(&plan).expect("the file"), "eggs\nmilk");
        assert_eq!(home.names_in("Sylo"), ["plan.txt"]);
        // Without replace a file that is there is left as it was.
        assert_eq!(home.files.write(&plan, "other", false, &yes), Err(No::Exists));
        assert_eq!(fs::read_to_string(&plan).expect("the file"), "eggs\nmilk");
        // With replace, the old text stays whole until the rename, and the file keeps its permissions.
        fs::set_permissions(&plan, fs::Permissions::from_mode(0o600)).expect("permissions");
        let old_until_then = || {
            assert_eq!(fs::read_to_string(&plan).expect("the file"), "eggs\nmilk");
            Ok(())
        };
        assert_eq!(home.files.write(&plan, "bread", true, &old_until_then), Ok(true));
        assert_eq!(fs::read_to_string(&plan).expect("the file"), "bread");
        assert_eq!(fs::metadata(&plan).expect("the file").permissions().mode() & 0o777, 0o600);
        assert_eq!(home.names_in("Sylo"), ["plan.txt"]);
        // A replace that is stopped leaves the old file whole.
        assert_eq!(home.files.write(&plan, "never", true, &no), Err(No::Stopped(Stop::Cancelled)));
        assert_eq!(fs::read_to_string(&plan).expect("the file"), "bread");
        assert_eq!(home.names_in("Sylo"), ["plan.txt"]);
        // A folder isn't a file to replace, and a file goes only in a folder that is there.
        home.dir.make_dir("Sylo/Notes");
        assert_eq!(home.files.write(&format!("{sylo}/Notes"), "x", true, &yes), Err(No::Unchangeable));
        assert_eq!(home.files.write(&format!("{sylo}/none/a.txt"), "x", false, &yes), Err(No::NotFound));
        assert_eq!(home.files.write(&format!("{sylo}/plan.txt/a.txt"), "x", false, &yes), Err(No::NotFound));
    }

    #[test]
    fn a_write_onto_a_name_taken_after_the_check_replaces_nothing() {
        let home = Home::new("files-race");
        let plan = format!("{}/plan.txt", home.sylo());
        // Someone else makes the file between the check and the rename: the new text doesn't take its place.
        let made_meanwhile = || {
            fs::write(&plan, "theirs").expect("their file");
            Ok(())
        };
        assert_eq!(home.files.write(&plan, "ours", false, &made_meanwhile), Err(No::Exists));
        assert_eq!(fs::read_to_string(&plan).expect("their file"), "theirs");
        assert_eq!(home.names_in("Sylo"), ["plan.txt"], "no hidden file left");
    }

    #[test]
    fn a_move_onto_a_name_taken_after_the_check_replaces_nothing() {
        let home = Home::new("files-move-race");
        let sylo = home.sylo();
        home.dir.write("Sylo/a.txt", "ours");
        let target = format!("{sylo}/b.txt");
        // On a disk with no exclusive rename, someone else makes the file between the check and the rename: it keeps its text, and ours stays.
        let made_meanwhile = || {
            fs::write(&target, "theirs").expect("their file");
            Ok(())
        };
        assert_eq!(home.files.move_item(&format!("{sylo}/a.txt"), &target, &made_meanwhile), Err(No::Exists));
        assert_eq!(fs::read_to_string(&target).expect("their file"), "theirs");
        assert_eq!(fs::read_to_string(home.dir.path().join("Sylo/a.txt")).expect("ours"), "ours");
    }

    #[test]
    fn a_move_never_lands_on_something_there() {
        let home = Home::new("files-move");
        let sylo = home.sylo();
        home.dir.write("Sylo/a.txt", "a");
        home.dir.write("Sylo/b.txt", "b");
        home.dir.make_dir("Sylo/Old");
        assert_eq!(home.files.move_item(&format!("{sylo}/a.txt"), &format!("{sylo}/b.txt"), &yes), Err(No::Exists));
        assert_eq!(home.files.move_item(&format!("{sylo}/a.txt"), &format!("{sylo}/none/a.txt"), &yes), Err(No::NotFound));
        assert_eq!(home.files.move_item(&format!("{sylo}/gone.txt"), &format!("{sylo}/c.txt"), &yes), Err(No::NotFound));
        assert_eq!(home.files.move_item(&format!("{sylo}/Old"), &format!("{sylo}/Old/Older"), &yes), Err(No::Unchangeable), "into itself");
        assert_eq!(home.files.move_item(&format!("{sylo}/a.txt"), &format!("{sylo}/c.txt"), &no), Err(No::Stopped(Stop::Cancelled)));
        assert_eq!(home.names_in("Sylo"), ["Old", "a.txt", "b.txt"], "nothing moved");
        assert_eq!(home.files.move_item(&format!("{sylo}/a.txt"), &format!("{sylo}/Old/a.txt"), &yes), Ok(()));
        assert_eq!(home.files.move_item(&format!("{sylo}/Old"), &format!("{sylo}/Archive"), &yes), Ok(()));
        assert_eq!(home.names_in("Sylo"), ["Archive", "b.txt"]);
        assert_eq!(fs::read_to_string(home.dir.path().join("Sylo/Archive/a.txt")).expect("moved"), "a");
    }

    #[test]
    fn a_folder_is_made_once_in_a_folder_that_is_there() {
        let home = Home::new("files-folder");
        let sylo = home.sylo();
        assert_eq!(home.files.make_folder(&format!("{sylo}/Trips"), &no), Err(No::Stopped(Stop::Cancelled)));
        assert!(home.names_in("Sylo").is_empty());
        assert_eq!(home.files.make_folder(&format!("{sylo}/Trips"), &yes), Ok(()));
        assert_eq!(home.files.make_folder(&format!("{sylo}/Trips"), &yes), Err(No::Exists));
        assert_eq!(home.files.make_folder(&format!("{sylo}/a/b"), &yes), Err(No::NotFound), "one folder at a time");
        assert!(fs::metadata(home.dir.path().join("Sylo/Trips")).expect("made").is_dir());
    }

    #[test]
    fn apps_and_chosen_folders_take_no_changes() {
        for inside in ["/Users/ana/Applications/Sylo.app", "/Users/ana/Sylo/Tool.APP/Contents/MacOS/tool", "/Users/ana/Downloads/x.app"] {
            assert!(in_app_bundle(inside), "{inside}");
        }
        for plain in ["/Users/ana/Sylo/.app", "/Users/ana/Sylo/apps/plan.txt", "/Users/ana/Sylo/plan.app.txt", "/Users/ana/Sylo/happ"] {
            assert!(!in_app_bundle(plain), "{plain}");
        }
        let folders = [FolderSetting::sylo_folder("/Users/ana/Sylo"), FolderSetting::added("/Users/ana/Projects/site")];
        assert!(holds_a_root("/Users/ana/Sylo", &folders));
        assert!(holds_a_root("/Users/ana/Projects", &folders));
        assert!(!holds_a_root("/Users/ana/Sylo/a.txt", &folders));
        assert!(!holds_a_root("/Users/ana/Projects/site-old", &folders));
    }

    #[test]
    fn sizes_and_times_in_the_hosts_words() {
        assert_eq!(
            [size_words(0), size_words(1), size_words(999), size_words(1000), size_words(2150), size_words(1_048_576)],
            ["0 bytes", "1 byte", "999 bytes", "1.0 KB", "2.1 KB", "1.0 MB"]
        );
        assert_eq!(minute_words(0), "1970-01-01 00:00 UTC");
        assert_eq!(minute_words(951_782_400), "2000-02-29 00:00 UTC");
        assert_eq!(minute_words(1_792_765_500), "2026-10-23 14:25 UTC");
    }

    // Nothing in the files ops deletes for good: no removal of a file or a folder, and no NSFileManager removal, anywhere in their code but
    // the one that takes away the hidden file a write made (`drop_temp`). The Trash is the system's own.
    #[test]
    fn nothing_deletes_for_good() {
        const REMOVALS: [&str; 7] = ["remove_file(", "remove_dir", "removeItem", "unlink", "rmdir", "emptyTrash", "trash_empty"];
        let module = include_str!("files.rs");
        let code = module.split("#[cfg(unix)]\n#[cfg(test)]\nmod tests").next().expect("the module's code");
        let (before, rest) = code.split_once("fn drop_temp(").expect("drop_temp");
        let (drop_temp, after) = rest.split_once("\n}\n").expect("drop_temp's end");
        assert_eq!(drop_temp.matches("fs::remove_file(").count(), 1, "drop_temp takes away one file");
        for removal in REMOVALS {
            assert!(!before.contains(removal) && !after.contains(removal), "{removal} outside drop_temp");
        }
        // The Mac's own part: the Trash and an exclusive rename.
        let trash = include_str!("macos/trash.rs").split("#[cfg(test)]").next().expect("its code");
        // The executors of the files ops, in the single entry.
        let exec = include_str!("exec.rs");
        let executors =
            exec.split("// The files ops (rules 12, 39 and 54).").nth(1).and_then(|rest| rest.split("\nstruct Pending").next()).expect("the executors");
        for removal in REMOVALS {
            assert!(!trash.contains(removal), "{removal} in macos/trash.rs");
            assert!(!executors.contains(removal), "{removal} in the files executors");
        }
    }
}
