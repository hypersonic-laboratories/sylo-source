//! Files on a PC as the `files_` ops reach them, over a disk that opens one place at a time (`Disk`, `Held`), so the sequences are tested on
//! every system and the Windows host gives only the Win32 calls. A path is judged by its text (`pc_paths`), then walked from the user folder one
//! name at a time, each place opened by itself without following a link in its last name: what is hidden or system, a link out of the user
//! folder and the host's own folders are never gone into, and a short or differently cased name is judged again as the disk holds it. What is
//! listed or read goes through a handle checked to be the place that was judged, and what is made is made through a handle on a folder checked so.

use std::collections::VecDeque;
use std::convert::Infallible;
use std::fmt;
use std::io;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde_json::{Map, Value};

use crate::ops::Op;
use crate::pc_paths;
use crate::pc_vaults::{self, NoteLimits, Notes, Settings, Vaults};

/// The most links one walk follows.
const LINKS: usize = 40;
/// The folders `find_by_name` looks in for the user folder, as walking all of it would be a search of everything.
const NAME_ROOTS: [&str; 3] = ["Desktop", "Documents", "Downloads"];
/// The entry that makes the folder holding it an Obsidian vault: its settings and plugins, of which a PC opens only what `pc_vaults::settings`
/// names.
pub(crate) const OBSIDIAN: &str = ".obsidian";
/// The number of this process's next write, in its temporary file's name, so two writes at once never share one.
static NEXT: AtomicU64 = AtomicU64::new(0);
/// How many more names a write tries for its temporary file when the one it chose is taken.
const TEMP_TRIES: u32 = 3;

/// Which file a place is: the same pair is the same file, by whichever name or link it was reached.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Identity {
    /// The volume's serial number.
    pub volume: u64,
    /// The file's ID on that volume.
    pub file: u128,
}

/// What a place is, read from its handle.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Facts {
    pub folder: bool,
    /// A name that stands for another place: a symbolic link, a junction or a mount point. No other reparse point is one.
    pub link: bool,
    pub hidden: bool,
    pub system: bool,
    /// Its bytes are not on this disk (offline, or recalled when opened or read): reading it would bring them down.
    pub away: bool,
    /// Marked read-only, so a file is not replaced. On a folder Windows means another thing by it (one the shell shows its own way), so it
    /// refuses nothing there.
    pub read_only: bool,
    /// How many names (hard links) the file has.
    pub names: u32,
    pub size: u64,
    /// When its contents last changed, in seconds since the Unix epoch.
    pub changed: Option<u64>,
    /// When its contents last changed, in the disk's own ticks (100 ns since 1601 on Windows), 0 where it keeps none. Only compared, never shown.
    pub written: u64,
}

/// How a place is opened. None of them follows a link in the place's last name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Open {
    /// For its facts alone, with no access to its data, so a file kept in the cloud is not brought down by it.
    Facts,
    /// A folder, for its entries.
    Contents,
    /// A file, for its bytes, without recalling them from the cloud.
    Data,
    /// A folder, to make a name in or bring one into (`Held::create`, `Held::rename`). Nothing is written through it.
    Into,
    /// An item, to give it another name or folder (`Held::rename`).
    Move,
}

/// What `Held::create` makes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum New {
    File,
    Folder,
}

/// What `Held::rename` may take the place of, when the name is taken.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Replace {
    /// Nothing: a name taken is `AlreadyExists`.
    Never,
    /// A plain file not marked read-only, and nothing else: never a folder or a link.
    File,
}

/// Why `Disk::recycle` moved nothing to the Recycle Bin.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unrecycled {
    /// The bin would have deleted it for good: the bin is off for its drive, it is too large for it, or its volume has none.
    WouldDelete,
    /// What is at the path is not the place judged, or is a link.
    Changed,
    /// The system refused, or the disk has no Recycle Bin.
    Failed,
}

/// One entry of a folder as the folder's listing gives it, read without opening the entry.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Record {
    pub name: String,
    pub folder: bool,
    /// As `Facts::link`.
    pub link: bool,
    pub hidden: bool,
    pub system: bool,
    pub away: bool,
    pub size: u64,
    pub changed: Option<u64>,
}

/// A place held open.
pub trait Held {
    /// What it is.
    ///
    /// # Errors
    /// The system's.
    fn facts(&self) -> io::Result<Facts>;

    /// Which file it is.
    ///
    /// # Errors
    /// The system's.
    fn identity(&self) -> io::Result<Identity>;

    /// Where it is, as canonical text by the names the disk holds, with every link before its last name followed.
    ///
    /// # Errors
    /// The system's, or one for a place on no drive letter or a name `pc_paths` refuses.
    fn canonical(&self) -> io::Result<String>;

    /// Where the link it is leads, as Windows reports the link's target.
    ///
    /// # Errors
    /// The system's, or one for a place that is no link.
    fn leads_to(&self) -> io::Result<String>;

    /// The next entries of a folder held for its contents, in the disk's order, and `None` once there are no more. `.` and `..` may be among
    /// them; a name that isn't Unicode is left out.
    ///
    /// # Errors
    /// The system's, or one for a place not held for its contents.
    fn more(&mut self) -> io::Result<Option<Vec<Record>>>;

    /// Reads the bytes of a file held for its data, as `io::Read::read` does.
    ///
    /// # Errors
    /// The system's, or one for a place not held for its data.
    fn read(&mut self, into: &mut [u8]) -> io::Result<usize>;

    /// Reads bytes of a file held for its data from `offset`, as `std::os::windows::fs::FileExt::seek_read` does, wherever any earlier read left
    /// off, and answers how many it read.
    ///
    /// # Errors
    /// The system's, or one for a place not held for its data, or `Unsupported` on a disk that cannot.
    fn read_at(&mut self, _offset: u64, _into: &mut [u8]) -> io::Result<usize> {
        Err(io::ErrorKind::Unsupported.into())
    }

    // What a files op changes goes through the methods below, each acting on held places and never on a path, so a folder moved or swapped for a
    // link since it was judged is acted on as it is now. Each answers `Unsupported` on a disk that changes nothing.

    /// Makes a new file or folder named `name` in the folder held to bring names in (`Open::Into`), relative to this handle, so a folder moved
    /// since it was opened still gets it, and holds what it made. A name taken, in another letter case or as a short name, is not made again.
    ///
    /// # Errors
    /// `AlreadyExists` for a name taken, `InvalidInput` for a name `pc_paths::segment_ok` refuses, the system's otherwise.
    fn create(&self, _name: &str, _new: New) -> io::Result<Self>
    where
        Self: Sized,
    {
        Err(io::ErrorKind::Unsupported.into())
    }

    /// Writes all of `bytes` to a file `create` made through this handle, then flushes them to the disk.
    ///
    /// # Errors
    /// The system's, or one for a place `create` did not give.
    fn write(&mut self, _bytes: &[u8]) -> io::Result<()> {
        Err(io::ErrorKind::Unsupported.into())
    }

    /// Gives what this handle holds (opened to move it, or made by `create`) the name `name` in the folder `into` holds to bring names in, by
    /// the two handles: what has that name already is taken the place of only as `replace` says.
    ///
    /// # Errors
    /// `AlreadyExists` for a name taken and not replaced, `CrossesDevices` for a folder on another volume, `InvalidInput` for a name refused, the
    /// system's otherwise (another program holding the item open among them).
    fn rename(&self, _into: &Self, _name: &str, _replace: Replace) -> io::Result<()>
    where
        Self: Sized,
    {
        Err(io::ErrorKind::Unsupported.into())
    }

    /// Deletes what `create` made through this handle (a file, or a folder still empty), and nothing else: besides the Recycle Bin, the only
    /// removal a files op makes on a PC.
    ///
    /// # Errors
    /// The system's, or one for a place `create` did not give.
    fn discard(self) -> io::Result<()>
    where
        Self: Sized,
    {
        Err(io::ErrorKind::Unsupported.into())
    }
}

/// The disk the places are opened on.
pub trait Disk {
    type Held: Held + Send + fmt::Debug + 'static;

    /// Opens the place at the canonical `path` as `how` says, never following a link in its last name.
    ///
    /// # Errors
    /// `NotFound` for a place that is not there, the system's otherwise.
    fn open(&self, path: &str, how: Open) -> io::Result<Self::Held>;

    /// Moves the item at the canonical `path` to the Recycle Bin, when it is still the place `judged` and no link, and only where the bin keeps
    /// it to be put back: nothing is deleted for good. A disk with no bin moves nothing (`Failed`).
    ///
    /// # Errors
    /// As [`Unrecycled`] says.
    fn recycle(&self, _path: &str, _judged: Identity) -> Result<(), Unrecycled> {
        Err(Unrecycled::Failed)
    }
}

/// What a PC's files ops may reach: the user folder, but for what `pc_paths::is_protected` names and the folders the host keeps its own data or
/// the person's Sylo in.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reach {
    home: String,
    own: Vec<String>,
}

impl Reach {
    /// The user folder `home`, canonical, and the host's own folders, each canonical; one that isn't names no place in the user folder.
    pub const fn new(home: String, own: Vec<String>) -> Self {
        Self { home, own }
    }

    pub fn home(&self) -> &str {
        &self.home
    }

    /// Whether nothing at the canonical `text` may be opened, read from the text alone: protected, or one of the host's own folders or inside
    /// one, in any letter case.
    pub fn keeps_out(&self, text: &str) -> bool {
        pc_paths::is_protected(text, &self.home) || self.own.iter().any(|own| pc_paths::under_home(text, own).is_some())
    }
}

/// Where a walk got to.
#[derive(Debug)]
pub enum Place<H> {
    /// There, at this canonical path by the disk's own names, held for its facts.
    There(String, H),
    /// Not there: the deepest part that is, by the disk's names, and the rest as written.
    Missing(String),
    /// The text, or the disk's name or mark for a place on the way, is kept out; nothing in it was opened.
    KeptOut,
    /// The disk would not say: a link to nothing, too many links, a file where a folder should be, or a refusal.
    Unreadable,
}

impl<H> Place<H> {
    /// The path the walk gives, as `policy::Facts::paths` holds it: only a place that is there, or one not made yet.
    pub fn into_path(self) -> Option<String> {
        match self {
            Self::There(path, _) | Self::Missing(path) => Some(path),
            Self::KeptOut | Self::Unreadable => None,
        }
    }
}

/// Where the canonical `text` leads on the disk, walked from the user folder one name at a time. Each name is judged as text before it is
/// opened, opened for its facts without following a link in it, kept out when hidden or system (before it is taken for a link, so the
/// profile's old hidden junctions are never followed), and judged again by the name the handle gives, which must be one name below the place
/// reached. A link's target is judged before anything there is opened, and the walk starts again through it when it is in the user folder.
pub fn place_of<D: Disk>(disk: &D, reach: &Reach, text: &str) -> Place<D::Held> {
    let home = reach.home();
    let Some(text) = pc_paths::under_home(text, home) else { return Place::KeptOut };
    if reach.keeps_out(&text) {
        return Place::KeptOut;
    }
    // Each name still to go, with whether it came from a link's target: one of those that is not there makes the link one to nothing.
    let mut pending: VecDeque<(String, bool)> = below(&text, home).map(|name| (name.to_owned(), false)).collect();
    let Some(mut held) = home_of(disk, home) else { return Place::Unreadable };
    let mut done = home.to_owned();
    let mut links = 0;
    while let Some((name, from_link)) = pending.pop_front() {
        let next = format!("{done}/{name}");
        if reach.keeps_out(&next) {
            return Place::KeptOut;
        }
        let opened = match disk.open(&next, Open::Facts) {
            Ok(opened) => opened,
            Err(error) if error.kind() == io::ErrorKind::NotFound && !from_link => {
                let path = pending.iter().fold(next, |path, (name, _)| format!("{path}/{name}"));
                return if reach.keeps_out(&path) { Place::KeptOut } else { Place::Missing(path) };
            }
            Err(_) => return Place::Unreadable,
        };
        let Ok(facts) = opened.facts() else { return Place::Unreadable };
        if facts.hidden || facts.system {
            return Place::KeptOut;
        }
        let Ok(place) = opened.canonical() else { return Place::Unreadable };
        if place.rsplit_once('/').is_none_or(|(parent, _)| parent != done) {
            return Place::Unreadable;
        }
        if reach.keeps_out(&place) {
            return Place::KeptOut;
        }
        if facts.link {
            links += 1;
            if links > LINKS {
                return Place::Unreadable;
            }
            let Ok(target) = opened.leads_to() else { return Place::Unreadable };
            let Some(target) = pc_paths::of_target(&target, &place).and_then(|target| pc_paths::under_home(&target, home)) else {
                return Place::KeptOut;
            };
            if reach.keeps_out(&target) {
                return Place::KeptOut;
            }
            for name in below(&target, home).rev() {
                pending.push_front((name.to_owned(), true));
            }
            let Some(again) = home_of(disk, home) else { return Place::Unreadable };
            (done, held) = (home.to_owned(), again);
            continue;
        }
        if !pending.is_empty() && !facts.folder {
            return Place::Unreadable;
        }
        (done, held) = (place, opened);
    }
    Place::There(done, held)
}

// The user folder held for its facts, at its own canonical text: the host made that text from the disk, so any other answer is a disk that moved.
fn home_of<D: Disk>(disk: &D, home: &str) -> Option<D::Held> {
    let held = disk.open(home, Open::Facts).ok()?;
    (held.canonical().is_ok_and(|place| place == home) && held.facts().is_ok_and(|facts| facts.folder)).then_some(held)
}

// The names of `path` below `home`, which it is or is inside.
pub(crate) fn below<'a>(path: &'a str, home: &str) -> impl DoubleEndedIterator<Item = &'a str> {
    path.get(home.len()..).and_then(|rest| rest.strip_prefix('/')).unwrap_or_default().split('/').filter(|name| !name.is_empty())
}

/// The canonical paths a call's path arguments name on a PC, every one or none, as `policy::Facts::paths` holds them: each walked by
/// [`place_of`], and one kept out or that the disk would not say is no path, which is outside the folders. `files_list` and `files_find` without
/// `folder` look in the Sylo folder, `~/Sylo`.
pub fn paths_of<D: Disk>(disk: &D, reach: &Reach, op: &Op, args: &Map<String, Value>) -> Vec<String> {
    let path = |argument: &str| pc_paths::of_argument(argument, reach.home()).and_then(|text| place_of(disk, reach, &text).into_path());
    if matches!(op.name, "files_list" | "files_find") && !args.contains_key("folder") {
        return path("~/Sylo").or_else(|| path("~")).into_iter().collect();
    }
    let paths: Option<Vec<String>> = op.path_args().map(|name| path(args.get(name).and_then(Value::as_str)?)).collect();
    paths.unwrap_or_default()
}

/// How far the file ops go, given by the caller so a PC holds to the same limits as a Mac.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    /// The largest file `read` reads.
    pub read: u64,
    /// The bytes of a text file `read` takes.
    pub prefix: u64,
    /// The most entries of a folder `list` looks through, and `in_a_vault` in each folder on the way.
    pub scanned: usize,
    /// The most paths `find_by_name` gives; it gives one more when there are more.
    pub found: usize,
    /// How many folders deep `find_by_name` goes, how many entries it looks at and for how long.
    pub depth: usize,
    pub entries: usize,
    pub time: Duration,
}

/// Why an op did nothing, or stopped, with the call's own reason for a stop.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum No<S = Infallible> {
    /// Nothing is at the path.
    NotFound,
    /// A file whose bytes are not on this disk, which reading would bring down.
    NotDownloaded,
    /// A file over the limit.
    TooLarge,
    /// A file that isn't text in UTF-8.
    NotText,
    /// A folder where a file is read, or a file where a folder is listed; for an op that changes things, a place it is never done to (what isn't
    /// a file for a replace, a move into itself or to another volume, a folder a walk can't see through whole).
    Unchangeable,
    Stopped(S),
    /// The place is not the one that was judged, or the system refused.
    Failed,
    /// Something has the name already, in any letter case or as a short name.
    Exists,
    /// A name Windows would run or open as a shortcut (`pc_paths::runs_when_opened`), refused before anything was opened.
    Runnable,
    /// A file marked read-only, which is not replaced.
    ReadOnly,
    /// The Recycle Bin would have deleted it for good, so it was left where it is.
    NoBin,
    /// A place the host keeps to itself, which nothing there is opened for: outside the user folder, protected, or by its name.
    KeptOut,
    /// A path that is no file to read: a folder, a link that leads nowhere, or a name no place holds.
    NotAFile,
    /// A file with more than one name (hard link), which is not handed out by any one of them.
    OtherNames,
}

/// A file as a read of its bytes found it: the same file, as long as these stay what they were.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Version {
    pub identity: Identity,
    pub size: u64,
    /// As `Facts::written`.
    pub written: u64,
}

/// A file held across calls for its bytes, read part by part.
pub trait Bytes: Send + fmt::Debug {
    /// Where the file was, as canonical text, when it was held.
    fn path(&self) -> &str;

    /// The file as it was when it was held.
    fn version(&self) -> Version;

    /// Fills `into` with the bytes from `offset`.
    ///
    /// # Errors
    /// `Failed` when the file is no longer as `version` says or the system refuses.
    fn read_at(&mut self, offset: u64, into: &mut [u8]) -> Result<(), No>;
}

/// What a folder holds, as `list` gives it.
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
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Listing {
    pub entries: Vec<Entry>,
    /// How many more there were than the limit let through.
    pub more: usize,
    /// The folder held more than `Limits::scanned` entries, and only those were looked at.
    pub cut: bool,
}

/// The entries of the folder at the judged `folder`, folders first, then by name ignoring case: at most `limit`, the rest counted. It is walked
/// again and must be there at that path; its entries are read through a handle on its contents that is the same folder, and no entry is
/// opened. Left out: a name `pc_paths::segment_ok` refuses or that starts with `.`, an entry marked hidden or system, and what `Reach::keeps_out`
/// names. A link is listed as a link.
///
/// # Errors
/// `NotFound`, `Unchangeable` for a file, `Stopped` when `stopped` says so, `Failed` for a place that is not the one judged.
pub fn list<D: Disk, S>(disk: &D, reach: &Reach, folder: &str, limit: usize, limits: &Limits, stopped: &dyn Fn() -> Option<S>) -> Result<Listing, No<S>> {
    let held = judged(disk, reach, folder)?;
    if !held.facts().map_err(|_| No::Failed)?.folder {
        return Err(No::Unchangeable);
    }
    let mut contents = disk.open(folder, Open::Contents).map_err(|error| not_there(&error))?;
    if !the_judged(&held, &contents, folder).is_some_and(|facts| facts.folder) {
        return Err(No::Failed);
    }
    let mut entries = Vec::new();
    let mut cut = false;
    let mut seen = 0_usize;
    'read: while let Some(records) = contents.more().map_err(|_| No::Failed)? {
        for record in records {
            if seen.is_multiple_of(256)
                && let Some(stop) = stopped()
            {
                return Err(No::Stopped(stop));
            }
            if seen >= limits.scanned {
                cut = true;
                break 'read;
            }
            seen += 1;
            let path = format!("{folder}/{}", record.name);
            if !pc_paths::segment_ok(&record.name) || record.name.starts_with('.') || record.hidden || record.system || reach.keeps_out(&path) {
                continue;
            }
            let kind = if record.link {
                Kind::Link
            } else if record.folder {
                Kind::Folder
            } else {
                Kind::File
            };
            entries.push(Entry { name: record.name, kind, size: (kind == Kind::File).then_some(record.size), changed: record.changed });
        }
    }
    entries.sort_by_key(|entry| (entry.kind != Kind::Folder, entry.name.to_lowercase()));
    let more = entries.len().saturating_sub(limit);
    entries.truncate(limit);
    Ok(Listing { entries, more, cut })
}

/// The user folder's Desktop, Documents and Downloads by their usual names, for a caller that can't say where the system keeps them.
pub fn usual_name_roots(home: &str) -> Vec<String> {
    NAME_ROOTS.iter().map(|name| format!("{home}/{name}")).collect()
}

/// Where `find_by_name` looks for the judged `root`: for the user folder, each of `candidates` (canonical texts of the person's Desktop,
/// Documents and Downloads, where the system keeps them, or [`usual_name_roots`]) walked and kept where it leads when that is a folder that may
/// be reached, so one kept on another drive or a network place drops out; any other folder is looked through itself.
pub fn name_roots<D: Disk>(disk: &D, reach: &Reach, root: &str, candidates: &[String]) -> Vec<String> {
    if root != reach.home() {
        return vec![root.to_owned()];
    }
    let mut roots = Vec::new();
    for candidate in candidates {
        if let Place::There(path, held) = place_of(disk, reach, candidate)
            && held.facts().is_ok_and(|facts| facts.folder)
            && !roots.contains(&path)
        {
            roots.push(path);
        }
    }
    roots
}

/// The paths in `roots`, and the folders in them, whose names hold every word of `query` (any case), nearest first and at most one more than
/// `Limits::found`, so the caller can say there are more. Names only: no file is opened. It never goes into a link, a folder marked hidden or
/// system, a dot folder, what `Reach::keeps_out` names or a folder `skip` names, nor deeper than `Limits::depth`, and a link is never found. A
/// root is walked again as it was judged; a folder found on the way is entered only through a handle on its contents that is that folder, still
/// no link and not hidden or system. It gives what it has once it has looked at `Limits::entries` entries or run for `Limits::time`.
///
/// # Errors
/// `Stopped` when `stopped` says so.
pub fn find_by_name<D: Disk, S>(
    disk: &D,
    reach: &Reach,
    roots: &[String],
    query: &str,
    limits: &Limits,
    skip: &dyn Fn(&str) -> bool,
    stopped: &dyn Fn() -> Option<S>,
) -> Result<Vec<String>, No<S>> {
    let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    if words.is_empty() {
        return Ok(Vec::new());
    }
    let started = Instant::now();
    let mut looked = 0_usize;
    let mut found = Vec::new();
    let mut folders: VecDeque<(String, usize)> = roots.iter().map(|root| (root.clone(), 0)).collect();
    while let Some((folder, depth)) = folders.pop_front() {
        if let Some(stop) = stopped() {
            return Err(No::Stopped(stop));
        }
        if looked >= limits.entries || started.elapsed() > limits.time {
            return Ok(found);
        }
        if reach.keeps_out(&folder) || skip(&folder) {
            continue;
        }
        let contents = if depth == 0 { root_contents(disk, reach, &folder) } else { found_contents(disk, &folder) };
        let Some(mut contents) = contents else { continue };
        // Only as many entries as are left to look at are taken, and the time and the call's stop are looked at while they are read.
        let mut entries: Vec<(String, bool)> = Vec::new();
        let mut at = 0_usize;
        'read: while let Ok(Some(records)) = contents.more() {
            for record in records {
                if at.is_multiple_of(64) {
                    if let Some(stop) = stopped() {
                        return Err(No::Stopped(stop));
                    }
                    if started.elapsed() > limits.time {
                        return Ok(found);
                    }
                }
                at += 1;
                if looked + entries.len() >= limits.entries {
                    break 'read;
                }
                let kept = record.link || record.hidden || record.system || record.name.starts_with('.') || !pc_paths::segment_ok(&record.name);
                if !kept && !reach.keeps_out(&format!("{folder}/{}", record.name)) {
                    entries.push((record.name, record.folder));
                }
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
                if found.len() > limits.found {
                    return Ok(found);
                }
            }
            if is_folder && depth < limits.depth {
                folders.push_back((path, depth + 1));
            }
        }
    }
    Ok(found)
}

// A root's contents: walked again as it was judged, then opened for its contents and checked to be that same folder.
fn root_contents<D: Disk>(disk: &D, reach: &Reach, root: &str) -> Option<D::Held> {
    let held = judged::<D, Infallible>(disk, reach, root).ok()?;
    let contents = disk.open(root, Open::Contents).ok()?;
    the_judged(&held, &contents, root).is_some_and(|facts| facts.folder).then_some(contents)
}

// A folder the walk found in one it holds: opened for its contents by the path the listing gave, which must still be that folder by that name, no
// link (one put in its place since is not entered), and not hidden or system.
pub(crate) fn found_contents<D: Disk>(disk: &D, folder: &str) -> Option<D::Held> {
    disk.open(folder, Open::Contents).ok().filter(|contents| is_found(contents, folder))
}

// Whether `contents`, opened by `folder`, is still a folder by that name, no link and not hidden or system.
pub(crate) fn is_found<H: Held>(contents: &H, folder: &str) -> bool {
    contents.facts().is_ok_and(|facts| facts.folder && !facts.link && !facts.hidden && !facts.system) && contents.canonical().is_ok_and(|place| place == folder)
}

/// The text of the file at the judged `path`, as it is: UTF-8 without a byte-order mark and with no NUL, up to `Limits::prefix` bytes (cut
/// between characters). It is walked again and must be there at that path; on the handle that gives for its facts, a folder is `Unchangeable`, a
/// file whose bytes are away `NotDownloaded`, one over `Limits::read` `TooLarge`, and a PDF no text. Only then is it opened for its data, without
/// recall, and that handle must be the same file at the same path, still not away and within the limit, before any byte is read from it.
///
/// # Errors
/// As above; `NotFound` for nothing there, `NotText` for bytes that aren't text, `Failed` for a place that is not the one judged.
pub fn read<D: Disk>(disk: &D, reach: &Reach, path: &str, limits: &Limits) -> Result<String, No> {
    read_sized(disk, reach, path, limits).map(|(text, _)| text)
}

/// As [`read`], with the file's size in bytes as the handle its bytes were read through gives it, for an answer to say.
///
/// # Errors
/// As [`read`].
pub fn read_sized<D: Disk>(disk: &D, reach: &Reach, path: &str, limits: &Limits) -> Result<(String, u64), No> {
    let held = judged(disk, reach, path)?;
    let facts = held.facts().map_err(|_| No::Failed)?;
    refused(&facts, limits)?;
    if is_pdf(path) {
        return Err(No::NotText);
    }
    let mut data = disk.open(path, Open::Data).map_err(|error| not_there(&error))?;
    let facts = the_judged(&held, &data, path).ok_or(No::Failed)?;
    refused(&facts, limits).map_err(|no| if no == No::Unchangeable { No::Failed } else { no })?;
    let mut bytes = Vec::with_capacity(usize::try_from(facts.size.min(limits.prefix)).unwrap_or(0));
    let mut chunk = vec![0_u8; 64 * 1024];
    while (bytes.len() as u64) < limits.prefix {
        let want = usize::try_from(limits.prefix - bytes.len() as u64).unwrap_or(usize::MAX).min(chunk.len());
        match data.read(chunk.get_mut(..want).unwrap_or_default()) {
            Ok(0) => break,
            Ok(read) => bytes.extend_from_slice(chunk.get(..read).ok_or(No::Failed)?),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => return Err(No::Failed),
        }
    }
    // A cut inside a character is not a reason to call a text no text; bytes that are not UTF-8 anywhere else are.
    if bytes.len() as u64 == limits.prefix
        && facts.size > limits.prefix
        && let Err(error) = std::str::from_utf8(&bytes)
        && error.error_len().is_none()
    {
        bytes.truncate(error.valid_up_to());
    }
    text_of(&bytes).map(|text| (text, facts.size)).ok_or(No::NotText)
}

/// The file at the judged `path` as it is now, read from a handle held for its facts alone, so a file kept off the disk is not brought down: which
/// file it is, its size and its last write in the disk's own ticks, and the rest of its facts for the caller to refuse it by.
///
/// # Errors
/// `NotFound` for nothing there, `Failed` for a place that is not the one judged or whose facts the system would not give.
pub fn version_of<D: Disk>(disk: &D, reach: &Reach, path: &str) -> Result<(Version, Facts), No> {
    let held = judged(disk, reach, path)?;
    let facts = held.facts().map_err(|_| No::Failed)?;
    let identity = held.identity().map_err(|_| No::Failed)?;
    Ok((Version { identity, size: facts.size, written: facts.written }, facts))
}

/// Holds the file at `path` for its bytes to leave the computer: walked by [`place_of`], and nothing a place keeps out is opened, so those are
/// `KeptOut` and a link or a path that leads nowhere `NotAFile`. From the facts handle, in this order and before any data handle is opened: a
/// folder is `NotAFile`; a name `pc_paths::kept_by_name` keeps is `KeptOut`; a file whose bytes are away `NotDownloaded`; one with more than one
/// name `OtherNames`; one over `max` `TooLarge`, and an empty one `Failed`. Only then is it opened for its data, without recall, and that handle
/// must be the same file at the same path and pass the same refusals (a folder now is `Failed`) before the file is returned.
///
/// # Errors
/// As above; `NotFound` for nothing there, `Failed` for a place that is not the one judged or that the system would not open.
pub fn bytes_of<D: Disk>(disk: &D, reach: &Reach, path: &str, max: u64) -> Result<HeldBytes<D::Held>, No> {
    let (real, held) = match place_of(disk, reach, path) {
        Place::There(real, held) => (real, held),
        Place::Missing(_) => return Err(No::NotFound),
        Place::KeptOut => return Err(No::KeptOut),
        Place::Unreadable => return Err(No::NotAFile),
    };
    withheld(&held.facts().map_err(|_| No::Failed)?, &real, max)?;
    let data = disk.open(&real, Open::Data).map_err(|error| not_there(&error))?;
    let facts = the_judged(&held, &data, &real).ok_or(No::Failed)?;
    withheld(&facts, &real, max).map_err(|no| if no == No::NotAFile { No::Failed } else { no })?;
    let identity = data.identity().map_err(|_| No::Failed)?;
    Ok(HeldBytes { path: real, held: data, version: Version { identity, size: facts.size, written: facts.written } })
}

// What a file's facts refuse handing its bytes out for, before any data handle is opened or any byte is read.
fn withheld(facts: &Facts, path: &str, max: u64) -> Result<(), No> {
    let name = path.rsplit_once('/').map_or(path, |(_, name)| name);
    if facts.folder {
        Err(No::NotAFile)
    } else if pc_paths::kept_by_name(name) {
        Err(No::KeptOut)
    } else if facts.away {
        Err(No::NotDownloaded)
    } else if facts.names > 1 {
        Err(No::OtherNames)
    } else if facts.size > max {
        Err(No::TooLarge)
    } else if facts.size == 0 {
        Err(No::Failed)
    } else {
        Ok(())
    }
}

/// A file held open for its data, as [`bytes_of`] judged it, read part by part.
#[derive(Debug)]
pub struct HeldBytes<H> {
    path: String,
    held: H,
    version: Version,
}

impl<H: Held> HeldBytes<H> {
    // The handle's own facts must still show what was judged, and the bytes still on this disk.
    fn unchanged(&self) -> Result<(), No> {
        let facts = self.held.facts().map_err(|_| No::Failed)?;
        if facts.size != self.version.size || facts.written != self.version.written || facts.away { Err(No::Failed) } else { Ok(()) }
    }
}

impl<H: Held + Send + fmt::Debug> Bytes for HeldBytes<H> {
    fn path(&self) -> &str {
        &self.path
    }

    fn version(&self) -> Version {
        self.version
    }

    // A range that reaches past the end of the file is `Failed`, as is a read of nothing before the end: the file is not the one judged.
    fn read_at(&mut self, offset: u64, into: &mut [u8]) -> Result<(), No> {
        self.unchanged()?;
        let end = offset.checked_add(into.len() as u64).ok_or(No::Failed)?;
        if end > self.version.size {
            return Err(No::Failed);
        }
        let mut filled = 0;
        while filled < into.len() {
            match self.held.read_at(offset + filled as u64, into.get_mut(filled..).ok_or(No::Failed)?) {
                Ok(0) => return Err(No::Failed),
                Ok(read) => filled += read,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                Err(_) => return Err(No::Failed),
            }
        }
        self.unchanged()
    }
}

/// Writes `text` to the file at the judged `path` atomically, the old file or the new one there and never half of either: a file of its own,
/// named with a `.` so no op lists or reaches it, is made through a handle on `path`'s folder, written, flushed and looked at again, then given
/// `path`'s name past the commit point, taking the place of nothing but a plain file that was there, and that only with `Replace::File`.
/// Refused before anything is made, in the device-host spec's order: `Runnable`, with nothing opened yet; `NotFound` for no folder to be in; then
/// `Exists` without a replace, or with one `NotDownloaded`, `Unchangeable` for what is no file, and `ReadOnly`. Says whether a file was replaced.
///
/// # Errors
/// As above; `Exists` for a name taken at the rename, `Stopped` when `commit` says so, `Failed` for a place that is not the one judged, a new
/// file that is not where it was made, or a change the system refused. The new file is removed again on each of these three.
pub fn write<D: Disk, S>(disk: &D, reach: &Reach, path: &str, text: &str, replace: Replace, commit: &dyn Fn() -> Result<(), S>) -> Result<bool, No<S>> {
    let (folder, name) = path.rsplit_once('/').ok_or(No::Failed)?;
    if pc_paths::runs_when_opened(name) {
        return Err(No::Runnable);
    }
    // The path is walked before its folder: what is there has its folder there, so the answers still come in the spec's order, and the user
    // folder itself, whose own folder is out of reach, answers as any folder at the path does.
    let onto = match place_of(disk, reach, path) {
        Place::Missing(_) => Replace::Never,
        Place::There(..) if replace == Replace::Never => return Err(No::Exists),
        Place::There(place, held) if place == path => {
            let facts = held.facts().map_err(|_| No::Failed)?;
            if facts.away {
                return Err(No::NotDownloaded);
            }
            if facts.folder || facts.link {
                return Err(No::Unchangeable);
            }
            if facts.read_only {
                return Err(No::ReadOnly);
            }
            Replace::File
        }
        Place::There(..) | Place::KeptOut | Place::Unreadable => return Err(No::Failed),
    };
    let into = into_judged(disk, reach, folder)?;
    let mut tries = 0;
    let (temp, mut made) = loop {
        let temp = format!(".sylo-write-{}-{}.partial", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
        match into.create(&temp, New::File) {
            Ok(made) => break (temp, made),
            // A run that ended before it could take its own file away left the name to a later process the system gave the same id.
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists && tries < TEMP_TRIES => tries += 1,
            Err(_) => return Err(No::Failed),
        }
    };
    // The create went where the folder is now, wherever that is: one moved since it was held (into AppData, say) has the file somewhere else.
    if made.write(text.as_bytes()).is_err() || !made.canonical().is_ok_and(|place| place == format!("{folder}/{temp}")) {
        return Err(unmade(made, No::Failed));
    }
    if let Err(stop) = commit() {
        return Err(unmade(made, No::Stopped(stop)));
    }
    match made.rename(&into, name, onto) {
        Ok(()) => Ok(onto == Replace::File),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Err(unmade(made, No::Exists)),
        Err(_) => Err(unmade(made, No::Failed)),
    }
}

/// Makes the one folder at the judged `path`, through a handle on the folder it is to be in, past the commit point. Refused before anything is
/// made, in the order the device-host spec gives: a name Windows runs (`Runnable`), before anything is opened; anything at the path (`Exists`), a
/// file kept off the disk too, as it is never opened to see; a folder to be in that isn't there (`NotFound`).
///
/// # Errors
/// As above; `Exists` for a name taken at the create, `Stopped` when `commit` says so, `Failed` for a place that is not the one judged, a change
/// the system refused, or a new folder that is not at `path`, which is removed again.
pub fn make_folder<D: Disk, S>(disk: &D, reach: &Reach, path: &str, commit: &dyn Fn() -> Result<(), S>) -> Result<(), No<S>> {
    let (folder, name) = path.rsplit_once('/').ok_or(No::Failed)?;
    if pc_paths::runs_when_opened(name) {
        return Err(No::Runnable);
    }
    match place_of(disk, reach, path) {
        Place::Missing(_) => {}
        Place::There(..) => return Err(No::Exists),
        Place::KeptOut | Place::Unreadable => return Err(No::Failed),
    }
    let into = into_judged(disk, reach, folder)?;
    commit().map_err(No::Stopped)?;
    let made = into.create(name, New::Folder).map_err(|error| if error.kind() == io::ErrorKind::AlreadyExists { No::Exists } else { No::Failed })?;
    if !made.canonical().is_ok_and(|place| place == path) {
        return Err(unmade(made, No::Failed));
    }
    Ok(())
}

// The folder at the judged `folder` held to make names in or bring them into: walked again, a folder must be there (`NotFound` otherwise), and
// the handle must be that same folder at that path, still no link. So a path not there needs no check that its folders are still as judged.
fn into_judged<D: Disk, S>(disk: &D, reach: &Reach, folder: &str) -> Result<D::Held, No<S>> {
    let held = judged(disk, reach, folder)?;
    if !held.facts().map_err(|_| No::Failed)?.folder {
        return Err(No::NotFound);
    }
    let into = disk.open(folder, Open::Into).map_err(|error| not_there(&error))?;
    if the_judged(&held, &into, folder).is_none() {
        return Err(No::Failed);
    }
    Ok(into)
}

// `no`, once what `create` made through `made` is removed again, as far as the system lets it be: the call has nothing else to undo.
fn unmade<H: Held, S>(made: H, no: No<S>) -> No<S> {
    let _ = made.discard();
    no
}

/// How far [`holds`] looks: how many folders deep below the folder it walks, how many entries in all, and for how long.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Walk {
    pub depth: usize,
    pub entries: usize,
    pub time: Duration,
}

/// The walk the device-host spec gives before a folder is moved or trashed: 12 folders deep, 20000 entries, 3 seconds.
pub const WALK: Walk = Walk { depth: 12, entries: 20_000, time: Duration::from_secs(3) };

/// What [`holds`] found in a folder. A hit is the answer wherever the rest could not be seen, as the spec puts `not_downloaded` first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Holds {
    /// Something in it is kept off the disk: a file, or a folder (which is not entered), as its folder's listing or its own handle marks it.
    Away,
    /// Nothing kept off the disk where it looked, but it could not look everywhere: a folder it may not enter or could not open, a vault's
    /// `.obsidian` of any kind, or a limit passed.
    NotWhole,
    /// Nothing in it is kept off the disk, and it saw all of it.
    Clear,
}

/// Whether anything in the judged `folder` is kept off the disk, looking through everything in it as the device-host spec says before a folder is
/// moved or trashed: the folder walked again and opened for its entries through a handle that is the folder judged, and each folder below opened
/// for its entries alone as `find_by_name` enters one (still that folder by that name, no link, not hidden or system), down to `Walk::depth`,
/// through `Walk::entries` entries and for `Walk::time`. No file is opened, and a folder its listing marks as kept off the disk is not entered. It
/// enters no link, which goes with the folder as one, and no folder marked hidden or system, no dot folder, nothing `Reach::keeps_out` names and
/// no name `pc_paths::segment_ok` refuses; it goes on past each of those, and past a folder it cannot open, so a file kept off the disk further
/// on is still found. An entry named `.obsidian` (`pc_paths::same_name`), a file or a link too, is a vault's settings, which a PC never reads, so
/// the folder holding it is not seen whole. A folder that is itself kept off the disk is `Away`, unopened; one that isn't there or isn't the one
/// judged, and a file, are not seen whole.
pub fn holds<D: Disk>(disk: &D, reach: &Reach, folder: &str, limits: &Walk) -> Holds {
    let Ok(held) = judged::<D, Infallible>(disk, reach, folder) else { return Holds::NotWhole };
    match held.facts() {
        Ok(facts) if facts.away => Holds::Away,
        Ok(facts) if facts.folder => walk(disk, reach, folder, &held, limits),
        _ => Holds::NotWhole,
    }
}

// `holds` from `held`, the folder at `folder` walked to and held for its facts. It holds one folder at a time and none once it returns: NTFS moves
// no folder, nor sends it to the bin, while anything inside it is held open, by this process too.
fn walk<D: Disk>(disk: &D, reach: &Reach, folder: &str, held: &D::Held, limits: &Walk) -> Holds {
    let started = Instant::now();
    let mut whole = true;
    let mut seen = 0_usize;
    let mut folders: VecDeque<(String, usize)> = VecDeque::from([(folder.to_owned(), 0)]);
    while let Some((at, depth)) = folders.pop_front() {
        let opened = if depth == 0 {
            disk.open(&at, Open::Contents).ok().filter(|contents| the_judged(held, contents, &at).is_some_and(|facts| facts.folder))
        } else {
            found_contents(disk, &at)
        };
        let Some(mut contents) = opened else {
            whole = false;
            continue;
        };
        // Marked so since it was listed or judged: its entries are not read either, as reading them could have the sync app fetch them.
        if contents.facts().is_ok_and(|facts| facts.away) {
            return Holds::Away;
        }
        loop {
            // Looked at before each read of entries, the one call here that can take long.
            if started.elapsed() >= limits.time {
                return Holds::NotWhole;
            }
            let records = match contents.more() {
                Ok(Some(records)) => records,
                Ok(None) => break,
                Err(_) => {
                    whole = false;
                    break;
                }
            };
            for record in records {
                if record.name == "." || record.name == ".." {
                    continue;
                }
                seen += 1;
                if seen > limits.entries {
                    return Holds::NotWhole;
                }
                if record.away {
                    return Holds::Away;
                }
                // A vault's settings of any kind, a file or a link too: a PC reads none of them, so the folder is never seen whole.
                if pc_paths::same_name(&record.name, OBSIDIAN) {
                    whole = false;
                    continue;
                }
                if record.link || !record.folder {
                    continue;
                }
                let path = format!("{at}/{}", record.name);
                let kept = !pc_paths::segment_ok(&record.name) || record.name.starts_with('.') || record.hidden || record.system || reach.keeps_out(&path);
                if kept || depth >= limits.depth {
                    whole = false;
                } else {
                    folders.push_back((path, depth + 1));
                }
            }
        }
    }
    if whole { Holds::Clear } else { Holds::NotWhole }
}

// What a move or a trash of the item `held`, at `path`, would bring down from the cloud: the item itself kept off the disk, or a folder holding
// something that is (`NotDownloaded`); and a folder the walk can't see through whole (`Unchangeable`).
fn all_on_the_disk<D: Disk, S>(disk: &D, reach: &Reach, path: &str, held: &D::Held) -> Result<(), No<S>> {
    let facts = held.facts().map_err(|_| No::Failed)?;
    if facts.away {
        return Err(No::NotDownloaded);
    }
    if !facts.folder {
        return Ok(());
    }
    match walk(disk, reach, path, held, &WALK) {
        Holds::Away => Err(No::NotDownloaded),
        Holds::NotWhole => Err(No::Unchangeable),
        Holds::Clear => Ok(()),
    }
}

/// Moves the item at the judged `from` to the judged `to` past the commit point, through a handle holding the item to rename it, which must be
/// the item judged and no link, into a handle on `to`'s folder held as `write` holds one, by `to`'s last name, and never onto anything. Refused
/// before anything changes, in the device-host spec's order, after the executor's places never moved and vaults: `to` the same as `from` or
/// inside it, which a change of letter case alone is, as both are judged to the one item (`Unchangeable`); a name Windows runs, unless it is the
/// item's own (`Runnable`), both before anything is opened; nothing at `from` (`NotFound`); an item kept off the disk or a folder holding one
/// (`NotDownloaded`), or a folder [`holds`] can't see through whole (`Unchangeable`); anything at `to`, in any letter case or as a short name
/// (`Exists`); a folder to be in that isn't there (`NotFound`); and another volume (`Unchangeable`).
///
/// # Errors
/// As above; `Exists` for a name taken at the rename, `Stopped` when `commit` says so, `Failed` for a place that is not the one judged, an item
/// another program holds open, or a change the system refused.
pub fn move_item<D: Disk, S>(disk: &D, reach: &Reach, from: &str, to: &str, commit: &dyn Fn() -> Result<(), S>) -> Result<(), No<S>> {
    if crate::paths::within(to, from) {
        return Err(No::Unchangeable);
    }
    let (folder, name) = to.rsplit_once('/').ok_or(No::Failed)?;
    let keeps_its_name = from.rsplit_once('/').is_some_and(|(_, own)| pc_paths::same_name(own, name));
    if !keeps_its_name && pc_paths::runs_when_opened(name) {
        return Err(No::Runnable);
    }
    let held = judged(disk, reach, from)?;
    all_on_the_disk(disk, reach, from, &held)?;
    match place_of(disk, reach, to) {
        Place::Missing(_) => {}
        Place::There(..) => return Err(No::Exists),
        Place::KeptOut | Place::Unreadable => return Err(No::Failed),
    }
    let into = into_judged(disk, reach, folder)?;
    if held.identity().map_err(|_| No::Failed)?.volume != into.identity().map_err(|_| No::Failed)?.volume {
        return Err(No::Unchangeable);
    }
    let mover = disk.open(from, Open::Move).map_err(|error| not_there(&error))?;
    if the_judged(&held, &mover, from).is_none() {
        return Err(No::Failed);
    }
    // At the rename only the mover holds the item: NTFS refuses to move a folder some handles hold.
    drop(held);
    commit().map_err(No::Stopped)?;
    // Nothing is looked at again after it, as a write's new file is: the item is the person's and is never removed, so a folder moved since it
    // was held takes the item along, as on a Mac.
    mover.rename(&into, name, Replace::Never).map_err(|error| match error.kind() {
        io::ErrorKind::AlreadyExists => No::Exists,
        io::ErrorKind::CrossesDevices => No::Unchangeable,
        _ => No::Failed,
    })
}

/// Moves the item at the judged `path` to the Recycle Bin past the commit point, as [`Disk::recycle`] does: only while it is still the item
/// judged, and never so it is deleted for good. Refused before anything changes, in the device-host spec's order, after the executor's check that
/// something is at the path and its places never trashed: nothing there (`NotFound`); the user folder itself (`Unchangeable`), whatever the
/// executor checked; an item kept off the disk or a folder holding one (`NotDownloaded`), or a folder [`holds`] can't see through whole
/// (`Unchangeable`).
///
/// # Errors
/// As above; `NoBin` where the bin would have deleted it for good, `Stopped` when `commit` says so, `Failed` for a place that is not the one
/// judged or a change the system refused.
pub fn trash<D: Disk, S>(disk: &D, reach: &Reach, path: &str, commit: &dyn Fn() -> Result<(), S>) -> Result<(), No<S>> {
    let held = judged(disk, reach, path)?;
    if path == reach.home() {
        return Err(No::Unchangeable);
    }
    all_on_the_disk(disk, reach, path, &held)?;
    let identity = held.identity().map_err(|_| No::Failed)?;
    // Nothing of this call holds the item while the system moves it.
    drop(held);
    commit().map_err(No::Stopped)?;
    disk.recycle(path, identity).map_err(|unrecycled| match unrecycled {
        Unrecycled::WouldDelete => No::NoBin,
        Unrecycled::Changed | Unrecycled::Failed => No::Failed,
    })
}

/// Whether an Obsidian vault is at or above the judged `path`, as the device-host spec reads one on a PC: a folder, from the user folder down,
/// whose listing holds an entry named `.obsidian` of any kind (`pc_paths::same_name`), read by its name and never opened. It looks at the user
/// folder and each folder below it on the way to `path`'s own folder, and at `path` itself when that is a folder there, never at a folder beside
/// them; each is opened for its entries alone, one at a time, and must still be that folder by that name, no link and not hidden or system. One
/// that can't be listed whole (it won't open, isn't that folder, its listing fails or passes `Limits::scanned` entries) counts as a vault, and so
/// do a `path` kept out, which nothing is opened for, and a user folder the disk can't find; a part of the path below the user folder that isn't
/// there holds none, nor does anything below it.
pub fn in_a_vault<D: Disk>(disk: &D, reach: &Reach, path: &str, limits: &Limits) -> bool {
    // A path below a place kept out is kept out itself, so no folder on the way to one that isn't can be.
    if reach.keeps_out(path) {
        return true;
    }
    let vaults = pc_vaults::vaults_of(disk, reach, path, limits);
    !vaults.found.is_empty() || vaults.unsure
}

pub(crate) enum OnTheWay {
    // Listed whole, with no `.obsidian` in it.
    Clear,
    // It holds an `.obsidian` of any kind.
    Vault,
    // It can't be listed whole: it won't open, isn't that folder, or its listing fails or passes the most entries looked through.
    NotWhole,
    // It isn't there, so nothing below it is either.
    Gone,
}

// What the folder at `folder`, on the way to a judged path, says of vaults, from its listing alone; the handle on it is closed as it returns.
pub(crate) fn on_the_way<D: Disk>(disk: &D, folder: &str, limits: &Limits) -> OnTheWay {
    let mut contents = match disk.open(folder, Open::Contents) {
        Ok(contents) => contents,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return OnTheWay::Gone,
        Err(_) => return OnTheWay::NotWhole,
    };
    if !is_found(&contents, folder) {
        return OnTheWay::NotWhole;
    }
    let mut seen = 0_usize;
    loop {
        let records = match contents.more() {
            Ok(Some(records)) => records,
            Ok(None) => return OnTheWay::Clear,
            Err(_) => return OnTheWay::NotWhole,
        };
        for record in records {
            if record.name == "." || record.name == ".." {
                continue;
            }
            if pc_paths::same_name(&record.name, OBSIDIAN) {
                return OnTheWay::Vault;
            }
            seen += 1;
            if seen > limits.scanned {
                return OnTheWay::NotWhole;
            }
        }
    }
}

/// The facts of rule 26 a PC reads on its disk for a call, by the walks of this module and never from a vault's own words.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PolicyFacts {
    /// As [`paths_of`] gives them, which `policy::Facts::paths` holds.
    pub paths: Vec<String>,
    /// `policy::Facts::exists` (rule 26.7): `files_write`'s path has anything at all at it, or the call has no path.
    pub exists: bool,
    /// `policy::Facts::script` (rule 26.9) as a PC reads it: `files_move` of a folder whose walk can't see all of it, which an `.obsidian` at any
    /// depth makes it, or of a `from` that can't be walked to. Nothing goes into a vault on a PC (`in_a_vault`), so no script is added to one.
    pub script: bool,
}

/// The facts the policy reads for a call on a PC, each counting as yes where the disk would not say, as a Mac's do, so the call is held rather
/// than let through: `paths` as [`paths_of`] gives them; `exists` for `files_write` alone, and `script` for `files_move` alone (see
/// [`PolicyFacts`]). A file kept off the disk is opened for its facts alone, and nothing it opened is still held once it returns.
pub fn policy_facts<D: Disk>(disk: &D, reach: &Reach, op: &Op, args: &Map<String, Value>) -> PolicyFacts {
    let paths = paths_of(disk, reach, op, args);
    let exists = op.name == "files_write" && paths.first().is_none_or(|path| !matches!(place_of(disk, reach, path), Place::Missing(_)));
    let script = op.name == "files_move" && paths.first().is_none_or(|from| moves_a_vault(disk, reach, from));
    PolicyFacts { paths, exists, script }
}

// Whether a move of the judged `from` could take a vault's settings with it: a folder its walk can't see through whole, or one kept off the disk,
// which is not entered, or a place no longer as it was judged. A file takes none, and with nothing there nothing moves (it is `not_found`).
fn moves_a_vault<D: Disk>(disk: &D, reach: &Reach, from: &str) -> bool {
    let held = match judged::<D, Infallible>(disk, reach, from) {
        Ok(held) => held,
        Err(No::NotFound) => return false,
        Err(_) => return true,
    };
    match held.facts() {
        Ok(facts) if facts.folder => facts.away || walk(disk, reach, from, &held, &WALK) != Holds::Clear,
        Ok(_) => false,
        Err(_) => true,
    }
}

/// Why a PC has no Sylo folder to keep.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SyloFolder {
    /// `~/Sylo` is kept out: marked hidden or system, or a link to a place out of reach (into AppData, onto another drive).
    Protected,
    /// Something else is there: a file, a link to nothing or to a file, or a place the disk would not say.
    Unavailable,
}

/// The Sylo folder, `~/Sylo` walked as [`place_of`] walks a path, as canonical text by the disk's names: the folder there, or where a link there
/// leads when that is a folder; with nothing there, the path it would be made at.
///
/// # Errors
/// As [`SyloFolder`] says.
pub fn sylo_folder<D: Disk>(disk: &D, reach: &Reach) -> Result<String, SyloFolder> {
    let path = format!("{}/Sylo", reach.home());
    match place_of(disk, reach, &path) {
        Place::There(place, held) if held.facts().is_ok_and(|facts| facts.folder) => Ok(place),
        Place::Missing(_) => Ok(path),
        Place::KeptOut => Err(SyloFolder::Protected),
        Place::There(..) | Place::Unreadable => Err(SyloFolder::Unavailable),
    }
}

/// The files ops' work on one disk, as an object a host can hand out whatever its disk is (`Disk` names a type of its own, so it is none): each
/// method is the function of its name over that disk. `S` is the call's own reason for a stop.
pub trait FileOps<S> {
    /// As [`list`].
    ///
    /// # Errors
    /// As [`list`].
    fn list(&self, reach: &Reach, folder: &str, limit: usize, limits: &Limits, stopped: &dyn Fn() -> Option<S>) -> Result<Listing, No<S>>;

    /// As [`name_roots`].
    fn name_roots(&self, reach: &Reach, root: &str, candidates: &[String]) -> Vec<String>;

    /// As [`find_by_name`].
    ///
    /// # Errors
    /// As [`find_by_name`].
    fn find_by_name(
        &self,
        reach: &Reach,
        roots: &[String],
        query: &str,
        limits: &Limits,
        skip: &dyn Fn(&str) -> bool,
        stopped: &dyn Fn() -> Option<S>,
    ) -> Result<Vec<String>, No<S>>;

    /// As [`read_sized`].
    ///
    /// # Errors
    /// As [`read_sized`].
    fn read_text(&self, reach: &Reach, path: &str, limits: &Limits) -> Result<(String, u64), No>;

    /// As [`write`].
    ///
    /// # Errors
    /// As [`write`].
    fn write_text(&self, reach: &Reach, path: &str, text: &str, replace: Replace, commit: &dyn Fn() -> Result<(), S>) -> Result<bool, No<S>>;

    /// As [`make_folder`].
    ///
    /// # Errors
    /// As [`make_folder`].
    fn make_folder(&self, reach: &Reach, path: &str, commit: &dyn Fn() -> Result<(), S>) -> Result<(), No<S>>;

    /// As [`move_item`].
    ///
    /// # Errors
    /// As [`move_item`].
    fn move_item(&self, reach: &Reach, from: &str, to: &str, commit: &dyn Fn() -> Result<(), S>) -> Result<(), No<S>>;

    /// As [`trash`].
    ///
    /// # Errors
    /// As [`trash`].
    fn trash(&self, reach: &Reach, path: &str, commit: &dyn Fn() -> Result<(), S>) -> Result<(), No<S>>;

    /// As [`in_a_vault`].
    fn in_a_vault(&self, reach: &Reach, path: &str, limits: &Limits) -> bool;

    /// Whether anything is at `path` as [`place_of`] walks it, with nothing held once it answers.
    fn is_there(&self, reach: &Reach, path: &str) -> bool;

    /// As [`bytes_of`], the file held behind [`Bytes`].
    ///
    /// # Errors
    /// As [`bytes_of`].
    fn bytes_of(&self, reach: &Reach, path: &str, max: u64) -> Result<Box<dyn Bytes>, No>;

    /// As [`pc_vaults::is_vault`].
    fn is_vault(&self, reach: &Reach, root: &str) -> Option<bool>;

    /// As [`pc_vaults::vaults_of`].
    fn vaults_of(&self, reach: &Reach, path: &str, limits: &Limits) -> Vaults;

    /// As [`pc_vaults::notes`].
    ///
    /// # Errors
    /// As [`pc_vaults::notes`].
    fn notes(&self, reach: &Reach, root: &str, limits: &NoteLimits, keep: &dyn Fn(&str) -> bool, stopped: &dyn Fn() -> Option<S>) -> Result<Notes, No<S>>;

    /// As [`pc_vaults::note_text`].
    fn note_text(&self, reach: &Reach, path: &str, max: u64) -> Option<String>;

    /// As [`pc_vaults::settings`].
    fn vault_settings(&self, reach: &Reach, vault: &str, max: u64) -> Settings;

    /// As [`pc_vaults::vault_links`].
    fn vault_links(&self, reach: &Reach, roots: &[String], limits: &Limits, walk: &NoteLimits) -> pc_vaults::VaultLinks;

    /// As [`version_of`].
    ///
    /// # Errors
    /// As [`version_of`].
    fn version_of(&self, reach: &Reach, path: &str) -> Result<(Version, Facts), No>;
}

impl<D: Disk, S> FileOps<S> for D {
    fn list(&self, reach: &Reach, folder: &str, limit: usize, limits: &Limits, stopped: &dyn Fn() -> Option<S>) -> Result<Listing, No<S>> {
        list(self, reach, folder, limit, limits, stopped)
    }

    fn name_roots(&self, reach: &Reach, root: &str, candidates: &[String]) -> Vec<String> {
        name_roots(self, reach, root, candidates)
    }

    fn find_by_name(
        &self,
        reach: &Reach,
        roots: &[String],
        query: &str,
        limits: &Limits,
        skip: &dyn Fn(&str) -> bool,
        stopped: &dyn Fn() -> Option<S>,
    ) -> Result<Vec<String>, No<S>> {
        find_by_name(self, reach, roots, query, limits, skip, stopped)
    }

    fn read_text(&self, reach: &Reach, path: &str, limits: &Limits) -> Result<(String, u64), No> {
        read_sized(self, reach, path, limits)
    }

    fn write_text(&self, reach: &Reach, path: &str, text: &str, replace: Replace, commit: &dyn Fn() -> Result<(), S>) -> Result<bool, No<S>> {
        write(self, reach, path, text, replace, commit)
    }

    fn make_folder(&self, reach: &Reach, path: &str, commit: &dyn Fn() -> Result<(), S>) -> Result<(), No<S>> {
        make_folder(self, reach, path, commit)
    }

    fn move_item(&self, reach: &Reach, from: &str, to: &str, commit: &dyn Fn() -> Result<(), S>) -> Result<(), No<S>> {
        move_item(self, reach, from, to, commit)
    }

    fn trash(&self, reach: &Reach, path: &str, commit: &dyn Fn() -> Result<(), S>) -> Result<(), No<S>> {
        trash(self, reach, path, commit)
    }

    fn in_a_vault(&self, reach: &Reach, path: &str, limits: &Limits) -> bool {
        in_a_vault(self, reach, path, limits)
    }

    fn is_there(&self, reach: &Reach, path: &str) -> bool {
        !matches!(place_of(self, reach, path), Place::Missing(_))
    }

    fn bytes_of(&self, reach: &Reach, path: &str, max: u64) -> Result<Box<dyn Bytes>, No> {
        bytes_of(self, reach, path, max).map(|held| Box::new(held) as Box<dyn Bytes>)
    }

    fn is_vault(&self, reach: &Reach, root: &str) -> Option<bool> {
        pc_vaults::is_vault(self, reach, root)
    }

    fn vaults_of(&self, reach: &Reach, path: &str, limits: &Limits) -> Vaults {
        pc_vaults::vaults_of(self, reach, path, limits)
    }

    fn notes(&self, reach: &Reach, root: &str, limits: &NoteLimits, keep: &dyn Fn(&str) -> bool, stopped: &dyn Fn() -> Option<S>) -> Result<Notes, No<S>> {
        pc_vaults::notes(self, reach, root, limits, keep, stopped)
    }

    fn note_text(&self, reach: &Reach, path: &str, max: u64) -> Option<String> {
        pc_vaults::note_text(self, reach, path, max)
    }

    fn vault_settings(&self, reach: &Reach, vault: &str, max: u64) -> Settings {
        pc_vaults::settings(self, reach, vault, max)
    }

    fn vault_links(&self, reach: &Reach, roots: &[String], limits: &Limits, walk: &NoteLimits) -> pc_vaults::VaultLinks {
        pc_vaults::vault_links(self, reach, roots, limits, walk)
    }

    fn version_of(&self, reach: &Reach, path: &str) -> Result<(Version, Facts), No> {
        version_of(self, reach, path)
    }
}

// What a file's facts refuse a read for, before any byte is read.
fn refused(facts: &Facts, limits: &Limits) -> Result<(), No> {
    if facts.folder {
        Err(No::Unchangeable)
    } else if facts.away {
        Err(No::NotDownloaded)
    } else if facts.size > limits.read {
        Err(No::TooLarge)
    } else {
        Ok(())
    }
}

// A PDF's text is drawn on its pages, not held in its bytes as written; a PC turns nothing into text.
fn is_pdf(path: &str) -> bool {
    path.rsplit_once('/').map_or(path, |(_, name)| name).rsplit_once('.').is_some_and(|(_, extension)| extension.eq_ignore_ascii_case("pdf"))
}

/// Text in UTF-8, without a byte-order mark: anything else, or text that holds a NUL, is not text the host reads.
pub fn text_of(bytes: &[u8]) -> Option<String> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    if bytes.contains(&0) {
        return None;
    }
    String::from_utf8(bytes.to_vec()).ok()
}

// The place at `path`, walked again as it was judged, held for its facts at that same path.
pub(crate) fn judged<D: Disk, S>(disk: &D, reach: &Reach, path: &str) -> Result<D::Held, No<S>> {
    match place_of(disk, reach, path) {
        Place::There(place, held) if place == path => Ok(held),
        Place::Missing(_) => Err(No::NotFound),
        Place::There(..) | Place::KeptOut | Place::Unreadable => Err(No::Failed),
    }
}

// The facts of `opened`, a place opened again by `path` after `judged` was walked to there, when it is the same file at that same path, and still
// no link and not hidden or system.
pub(crate) fn the_judged<H: Held>(judged: &H, opened: &H, path: &str) -> Option<Facts> {
    let facts = opened.facts().ok()?;
    let same = opened.identity().ok()? == judged.identity().ok()? && opened.canonical().ok()? == path;
    (same && !facts.link && !facts.hidden && !facts.system).then_some(facts)
}

fn not_there<S>(error: &io::Error) -> No<S> {
    if error.kind() == io::ErrorKind::NotFound { No::NotFound } else { No::Failed }
}

#[cfg(test)]
mod tests {
    use std::io;
    use std::sync::atomic::Ordering;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use serde_json::{Map, Value, json};

    use super::{
        Bytes, Disk, Facts, FileOps, Held, HeldBytes, Holds, Identity, Kind, Limits, NEXT, New, No, Open, Place, PolicyFacts, Reach, Record, Replace,
        SyloFolder, TEMP_TRIES, Unrecycled, Version, WALK, Walk, bytes_of, find_by_name, holds, in_a_vault, list, make_folder, move_item, name_roots, paths_of,
        place_of, policy_facts, read, sylo_folder, text_of, trash, usual_name_roots, version_of, write,
    };
    use crate::pc_vaults::{NoteLimits, Settings, Vaults};
    use crate::testing::{FakeDisk, FakeHeld};
    use crate::{ops, pc_paths};

    const HOME: &str = "/C:/Users/ana";

    // The person's Sylo kept in the Sylo folder, as a pick of the user folder puts it.
    fn reach() -> Reach {
        Reach::new(String::from(HOME), vec![format!("{HOME}/Sylo/home")])
    }

    fn args(value: &Value) -> Map<String, Value> {
        value.as_object().cloned().unwrap_or_default()
    }

    fn read_paths(disk: &FakeDisk, path: &str) -> Vec<String> {
        paths_of(disk, &reach(), ops::find("files_read").expect("files_read"), &args(&json!({ "path": path })))
    }

    fn kept_out(disk: &FakeDisk, reach: &Reach, path: &str) -> bool {
        matches!(place_of(disk, reach, &disk.at(path)), Place::KeptOut)
    }

    #[test]
    fn list_and_find_look_in_the_sylo_folder_without_a_folder() {
        let disk = FakeDisk::new(HOME);
        let sylo = disk.at("Sylo");
        let list = ops::find("files_list").expect("files_list");
        assert_eq!(paths_of(&disk, &reach(), list, &args(&json!({"limit": 5}))), [sylo.as_str()], "the place it will be made");
        disk.folder("Sylo");
        assert_eq!(paths_of(&disk, &reach(), list, &args(&json!({"limit": 5}))), [sylo.as_str()]);
        let find = ops::find("files_find").expect("files_find");
        assert_eq!(paths_of(&disk, &reach(), find, &args(&json!({"query": "plan"}))), [sylo.as_str()]);
        assert_eq!(paths_of(&disk, &reach(), find, &args(&json!({"query": "plan", "folder": "~/Sylo/notes"}))), [format!("{sylo}/notes")]);
        // A path the grammar refuses names nothing, which is outside every folder, and a call gets every path or none.
        assert!(read_paths(&disk, "~/Sylo/../.ssh/id_ed25519").is_empty());
        let moved = ops::find("files_move").expect("files_move");
        assert!(paths_of(&disk, &reach(), moved, &args(&json!({"from": "~/Sylo/a", "to": "~/Sylo/./b"}))).is_empty());
        assert!(paths_of(&disk, &reach(), moved, &args(&json!({"from": "~/Sylo/a", "to": "~/AppData/b"}))).is_empty());
        assert_eq!(paths_of(&disk, &reach(), moved, &args(&json!({"from": "~/Sylo/a", "to": "~/Sylo/b"}))), [format!("{sylo}/a"), format!("{sylo}/b")]);
    }

    #[test]
    fn a_path_is_given_by_the_names_the_disk_holds() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/Notes/Plan.txt", b"x");
        let plan = disk.at("Documents/Notes/Plan.txt");
        assert_eq!(read_paths(&disk, "~/documents/NOTES/plan.TXT"), [plan.as_str()]);
        assert_eq!(read_paths(&disk, "/c:/USERS/ANA/Documents/Notes/Plan.txt"), [plan.as_str()]);
        // A short name is the long one the disk holds.
        disk.file("Long folder name/a.txt", b"x");
        disk.short_name("Long folder name", "LONGFO~1");
        assert_eq!(read_paths(&disk, "~/LONGFO~1/a.txt"), [disk.at("Long folder name/a.txt")]);
        // What the walk hands back is held: the place itself, for its facts.
        let Place::There(path, held) = place_of(&disk, &reach(), &plan) else { panic!("there") };
        assert_eq!(path, plan);
        assert!(held.facts().is_ok_and(|facts| !facts.folder && facts.size == 1));
    }

    #[test]
    fn a_short_name_for_appdata_is_judged_as_the_disk_names_it_and_nothing_in_it_is_opened() {
        let disk = FakeDisk::new(HOME);
        disk.file("AppData/Roaming/key.txt", b"secret");
        disk.short_name("AppData", "APPDAT~1");
        disk.forget_opened();
        assert!(read_paths(&disk, "~/APPDAT~1/Roaming/key.txt").is_empty());
        assert!(kept_out(&disk, &reach(), "APPDAT~1"));
        let opened = disk.opened();
        assert!(opened.iter().all(|(path, _)| !path.contains("Roaming") && !path.contains("/AppData")), "{opened:?}");
    }

    #[test]
    fn nothing_kept_out_is_ever_opened() {
        let disk = FakeDisk::new(HOME);
        for path in ["AppData/Local/x", "Projects/.env", ".ssh/id_ed25519", "Sylo/home/door", "/D:/notes.txt", "/C:/Windows/win.ini", "/C:/Users/bob/a.txt"] {
            disk.file(path, b"x");
        }
        disk.forget_opened();
        for argument in [
            "~/AppData/Local/x",
            "~/appdata/Local/x",
            "~/APPDATA",
            "~/Projects/.env",
            "~/.ssh/id_ed25519",
            "~/Sylo/home",
            "~/Sylo/home/door",
            "~/sylo/HOME/door",
            "/D:/notes.txt",
            "/d:/notes.txt",
            "/C:/Windows/win.ini",
            "/C:/Users/bob/a.txt",
            "/C:/Users",
            "/C:",
            "~/nul.txt",
            "~/a.txt:secret",
            "~/Sylo/../AppData",
            "C:\\Users\\ana\\a.txt",
        ] {
            assert!(read_paths(&disk, argument).is_empty(), "{argument}");
        }
        assert_eq!(disk.opened(), [], "nothing was opened, not even the home");
    }

    #[test]
    fn a_link_in_the_home_is_followed_to_where_it_leads() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/a.txt", b"x");
        disk.folder("Projects/site");
        disk.link("Sylo/docs", r"C:\Users\ana\Documents");
        disk.link("Sylo/projects", r"..\Projects");
        disk.link("Sylo/site", r"\??\C:\Users\ana\Projects\site");
        disk.link("Sylo/me", r"\\?\C:\Users\ana");
        assert_eq!(read_paths(&disk, "~/Sylo/docs/a.txt"), [disk.at("Documents/a.txt")]);
        assert_eq!(read_paths(&disk, "~/Sylo/docs/new.txt"), [disk.at("Documents/new.txt")], "a new file beyond a link that leads somewhere");
        assert_eq!(read_paths(&disk, "~/Sylo/projects/site"), [disk.at("Projects/site")]);
        assert_eq!(read_paths(&disk, "~/Sylo/site"), [disk.at("Projects/site")]);
        assert_eq!(read_paths(&disk, "~/Sylo/me"), [String::from(HOME)]);
        assert_eq!(read_paths(&disk, "~/Sylo/me/Documents/a.txt"), [disk.at("Documents/a.txt")]);
        // Forty links one after another are followed, and the forty-first is not; a link to itself goes nowhere.
        for number in 0..41 {
            disk.link(&format!("Sylo/l{number}"), &format!("l{}", number + 1));
        }
        disk.link("Sylo/l41", r"..\Documents");
        assert_eq!(read_paths(&disk, "~/Sylo/l2/a.txt"), [disk.at("Documents/a.txt")]);
        assert!(read_paths(&disk, "~/Sylo/l1/a.txt").is_empty());
        disk.link("Sylo/loop", "loop");
        assert!(matches!(place_of(&disk, &reach(), &disk.at("Sylo/loop")), Place::Unreadable));
    }

    #[test]
    fn a_link_out_of_the_home_to_a_network_place_or_to_nothing_gives_no_path_and_nothing_where_it_leads_is_opened() {
        let disk = FakeDisk::new(HOME);
        disk.file("AppData/Roaming/key.txt", b"secret");
        disk.file("/D:/Data/a.txt", b"x");
        disk.file("/C:/Users/bob/a.txt", b"x");
        disk.file("Sylo/home/door", b"x");
        for (name, target) in [
            ("roaming", r"C:\Users\ana\AppData\Roaming"),
            ("up", r"..\AppData"),
            ("data", r"D:\Data"),
            ("bob", r"\??\C:\Users\bob"),
            ("share", r"\\server\share"),
            ("unc", r"\??\UNC\server\share\x"),
            ("volume", r"\??\Volume{0c2a6b43-0000-0000-0000-100000000000}\"),
            ("rooted", r"\Users\ana\Documents"),
            ("door", r"home\door"),
            ("dot", r"..\.ssh"),
        ] {
            disk.link(&format!("Sylo/{name}"), target);
        }
        disk.forget_opened();
        for name in ["roaming", "up", "data", "bob", "share", "unc", "volume", "rooted", "door", "dot"] {
            assert!(kept_out(&disk, &reach(), &format!("Sylo/{name}/a.txt")), "{name}");
            assert!(kept_out(&disk, &reach(), &format!("Sylo/{name}")), "{name}");
        }
        let sylo = disk.at("Sylo");
        let opened = disk.opened();
        assert!(opened.iter().all(|(path, _)| path == HOME || path.strip_prefix(&sylo).is_some_and(|rest| rest.is_empty() || rest.matches('/').count() == 1)));
        assert!(opened.iter().all(|(path, _)| !reach().keeps_out(path)), "{opened:?}");
        // A link to nothing could be made to lead anywhere later: no path, through it or at it.
        disk.link("Sylo/gone", r"C:\Users\ana\Gone");
        assert!(matches!(place_of(&disk, &reach(), &disk.at("Sylo/gone")), Place::Unreadable));
        assert!(read_paths(&disk, "~/Sylo/gone/new.txt").is_empty());
    }

    #[test]
    fn a_hidden_or_system_place_is_kept_out_before_a_link_in_it_is_followed() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/a.txt", b"x");
        disk.link("My Documents", r"C:\Users\ana\Documents");
        disk.hide("My Documents");
        disk.mark_system("My Documents");
        disk.file("Private/a.txt", b"x");
        disk.hide("Private");
        disk.file("Sylo/desktop.ini", b"x");
        disk.mark_system("Sylo/desktop.ini");
        disk.forget_opened();
        for path in ["My Documents/a.txt", "My Documents", "Private", "Private/a.txt", "Sylo/desktop.ini"] {
            assert!(kept_out(&disk, &reach(), path), "{path}");
        }
        let opened = disk.opened();
        assert!(opened.iter().all(|(path, _)| !path.contains("/Documents") && !path.ends_with("Private/a.txt")), "{opened:?}");
    }

    #[test]
    fn the_hosts_own_folders_are_kept_out_by_any_name() {
        let own = Reach::new(String::from(HOME), vec![format!("{HOME}/Sylo/My Sylo")]);
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/My Sylo/runtime.pid", b"1");
        disk.short_name("Sylo/My Sylo", "MYSYLO~1");
        disk.file("Sylo/My Sylo 2/a.txt", b"x");
        disk.link("Sylo/door", r"My Sylo\runtime.pid");
        disk.forget_opened();
        for path in ["Sylo/My Sylo", "Sylo/My Sylo/runtime.pid", "sylo/my sylo/runtime.pid", "Sylo/MYSYLO~1/runtime.pid", "Sylo/door"] {
            assert!(kept_out(&disk, &own, path), "{path}");
        }
        assert!(disk.opened().iter().all(|(path, _)| !path.ends_with("runtime.pid")));
        assert_eq!(place_of(&disk, &own, &disk.at("Sylo/My Sylo 2/a.txt")).into_path(), Some(disk.at("Sylo/My Sylo 2/a.txt")));
    }

    // Win32 follows a link before a path's last name: a folder on the way swapped for one shows in where the handle is, and the walk stops.
    #[test]
    fn a_folder_on_the_way_swapped_for_a_link_is_caught_by_where_the_handle_is() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/Notes/a.txt", b"x");
        disk.file("Projects/a.txt", b"x");
        disk.before(Open::Facts, "Sylo/Notes/a.txt", |disk| disk.link("Sylo/Notes", r"C:\Users\ana\Projects"));
        assert!(matches!(place_of(&disk, &reach(), &disk.at("Sylo/Notes/a.txt")), Place::Unreadable));
    }

    #[test]
    fn a_path_not_there_is_the_deepest_part_that_is_and_the_rest_as_written() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Documents");
        disk.file("Sylo/a.txt", b"x");
        assert_eq!(read_paths(&disk, "~/documents/New/b.txt"), [disk.at("Documents/New/b.txt")]);
        assert!(matches!(place_of(&disk, &reach(), &disk.at("Documents/New")), Place::Missing(path) if path == disk.at("Documents/New")));
        assert!(read_paths(&disk, "~/Sylo/a.txt/x").is_empty(), "a file where a folder should be");
        // A user folder the disk does not hold gives no path at all.
        assert!(read_paths(&FakeDisk::new("/C:/Users/bob"), "~/a.txt").is_empty());
    }

    // Limits small enough for files held in memory; the host's own are given by the caller the same way.
    const LIMITS: Limits = Limits { read: 1024, prefix: 64, scanned: 100_000, found: 500, depth: 12, entries: 200_000, time: Duration::from_secs(60) };

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Stop {
        Paused,
        Cancelled,
    }

    fn never() -> Option<Stop> {
        None
    }

    fn nothing(_: &str) -> bool {
        false
    }

    fn find(disk: &FakeDisk, roots: &[String], query: &str, limits: &Limits) -> Result<Vec<String>, No<Stop>> {
        find_by_name(disk, &reach(), roots, query, limits, &nothing, &never)
    }

    #[test]
    fn a_folder_lists_folders_first_and_never_what_is_hidden_dotted_or_kept_out() {
        let disk = FakeDisk::new(HOME);
        let sylo = disk.at("Sylo");
        disk.folder("Sylo/Notes");
        disk.file("Sylo/b.txt", b"bee");
        disk.file("Sylo/A.txt", b"a");
        disk.file("Sylo/.env", b"SECRET=1");
        disk.file("Sylo/desktop.ini", b"x");
        disk.hide("Sylo/desktop.ini");
        disk.mark_system("Sylo/desktop.ini");
        disk.file("Sylo/home/runtime.pid", b"1");
        disk.file("Sylo/trimmed.", b"x");
        let listing = list(&disk, &reach(), &sylo, 10, &LIMITS, &never).expect("a listing");
        let names: Vec<(&str, Kind, Option<u64>)> = listing.entries.iter().map(|entry| (entry.name.as_str(), entry.kind, entry.size)).collect();
        assert_eq!(names, [("Notes", Kind::Folder, None), ("A.txt", Kind::File, Some(1)), ("b.txt", Kind::File, Some(3))]);
        assert_eq!((listing.more, listing.cut), (0, false));
        assert!(listing.entries.iter().all(|entry| entry.changed.is_some()));
        let few = list(&disk, &reach(), &sylo, 1, &LIMITS, &never).expect("a listing");
        assert_eq!((few.entries.len(), few.more), (1, 2));
        // The user folder: AppData (by its name, marked or not), dot folders, what is hidden or system and the old hidden junctions are left out,
        // and a link is listed as one.
        disk.folder("AppData/Local");
        disk.folder(".ssh");
        disk.file("NTUSER.DAT", b"x");
        disk.hide("NTUSER.DAT");
        disk.mark_system("NTUSER.DAT");
        disk.folder("Documents");
        disk.link("My Documents", r"C:\Users\ana\Documents");
        disk.hide("My Documents");
        disk.mark_system("My Documents");
        disk.link("Projects", r"D:\Projects");
        let listing = list(&disk, &reach(), HOME, 10, &LIMITS, &never).expect("a listing");
        let names: Vec<(&str, Kind)> = listing.entries.iter().map(|entry| (entry.name.as_str(), entry.kind)).collect();
        assert_eq!(names, [("Documents", Kind::Folder), ("Sylo", Kind::Folder), ("Projects", Kind::Link)]);
        assert_eq!(list(&disk, &reach(), &format!("{sylo}/b.txt"), 10, &LIMITS, &never), Err(No::Unchangeable));
        assert_eq!(list(&disk, &reach(), &format!("{sylo}/none"), 10, &LIMITS, &never), Err(No::NotFound));
        assert_eq!(list(&disk, &reach(), &sylo, 10, &LIMITS, &|| Some(Stop::Paused)), Err(No::Stopped(Stop::Paused)));
        let cut = list(&disk, &reach(), &sylo, 10, &Limits { scanned: 4, ..LIMITS }, &never).expect("a listing");
        assert!(cut.cut && cut.entries.len() <= 2, "{cut:?}");
        // Nothing listed was opened: only the folder itself, on the way and for its contents.
        assert!(disk.opened().iter().all(|(path, how)| *how != Open::Data && !path.contains("AppData") && !path.contains(".ssh")));
    }

    #[test]
    fn a_folder_swapped_for_a_link_is_not_listed() {
        let disk = FakeDisk::new(HOME);
        let notes = disk.at("Sylo/Notes");
        disk.file("AppData/Roaming/key.txt", b"secret");
        disk.file("Projects/b.txt", b"x");
        // Swapped before the call runs: walked again, it leads out of the user folder, or to another place than the one judged.
        disk.link("Sylo/Notes", r"C:\Users\ana\AppData\Roaming");
        assert_eq!(list(&disk, &reach(), &notes, 10, &LIMITS, &never), Err(No::Failed));
        disk.link("Sylo/Notes", r"C:\Users\ana\Projects");
        assert_eq!(list(&disk, &reach(), &notes, 10, &LIMITS, &never), Err(No::Failed));
        // Swapped between the walk and the open of its contents: that handle is the link, or another folder, not the folder judged.
        disk.remove("Sylo/Notes");
        disk.file("Sylo/Notes/a.txt", b"x");
        disk.before(Open::Contents, "Sylo/Notes", |disk| disk.link("Sylo/Notes", r"C:\Users\ana\AppData\Roaming"));
        assert_eq!(list(&disk, &reach(), &notes, 10, &LIMITS, &never), Err(No::Failed));
        disk.remove("Sylo/Notes");
        disk.file("Sylo/Notes/a.txt", b"x");
        disk.before(Open::Contents, "Sylo/Notes", |disk| {
            disk.remove("Sylo/Notes");
            disk.folder("Sylo/Notes");
        });
        assert_eq!(list(&disk, &reach(), &notes, 10, &LIMITS, &never), Err(No::Failed));
        assert_eq!(list(&disk, &reach(), &notes, 10, &LIMITS, &never).map(|listing| listing.entries.len()), Ok(0), "the new folder, judged itself");
        // The same folder moved into AppData, a link left where it was: the handle on its contents is that folder, at another place.
        disk.before(Open::Contents, "Sylo/Notes", |disk| {
            disk.rename("Sylo", "AppData/Sylo");
            disk.link("Sylo", r"C:\Users\ana\AppData\Sylo");
        });
        assert_eq!(list(&disk, &reach(), &notes, 10, &LIMITS, &never), Err(No::Failed));
        assert!(disk.opened().iter().all(|(path, _)| !path.contains("AppData")));
    }

    #[test]
    fn find_by_name_looks_through_names_nearest_first_and_stays_out_of_dots_links_hidden_folders_and_appdata() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Documents/QA/deep");
        disk.file("Documents/QA/Project-Falcon-notes-7731.txt", b"x");
        disk.file("Documents/falcon notes.md", b"x");
        disk.file("Documents/QA/deep/FALCON-NOTES-old.txt", b"x");
        disk.file("Documents/falcon-budget.txt", b"x");
        disk.file("Documents/.hidden/falcon-notes.txt", b"x");
        disk.file("Documents/Hidden folder/falcon-notes.txt", b"x");
        disk.hide("Documents/Hidden folder");
        disk.file("Documents/falcon-notes.ini", b"x");
        disk.mark_system("Documents/falcon-notes.ini");
        disk.file("AppData/Local/falcon-notes.txt", b"x");
        disk.link("Documents/falcon-notes-link", r"C:\Users\ana\AppData\Local");
        let documents = vec![disk.at("Documents")];
        let found = find(&disk, &documents, "falcon  NOTES", &LIMITS).expect("a walk");
        // Words in any case and any order of letters inside a name; the shallow ones before the deep one; never a link, nor what is behind it.
        assert_eq!(
            found,
            [disk.at("Documents/falcon notes.md"), disk.at("Documents/QA/Project-Falcon-notes-7731.txt"), disk.at("Documents/QA/deep/FALCON-NOTES-old.txt")]
        );
        // No file is opened, and nothing behind the link or in AppData is.
        assert!(disk.opened().iter().all(|(path, how)| *how != Open::Data && !path.contains("AppData") && !path.contains("link")));
        // A query of no words finds nothing, and a folder that isn't there, or is kept out, is nothing to look through.
        assert_eq!(find(&disk, &documents, "   ", &LIMITS), Ok(Vec::new()));
        assert_eq!(find(&disk, &[disk.at("Nowhere")], "falcon", &LIMITS), Ok(Vec::new()));
        assert_eq!(find(&disk, &[disk.at("AppData/Local")], "falcon", &LIMITS), Ok(Vec::new()));
    }

    #[test]
    fn find_by_name_goes_only_so_deep_gives_at_most_one_past_the_most_and_stops_when_the_call_does() {
        let disk = FakeDisk::new(HOME);
        let mut deep = String::from("Downloads");
        for level in 0..15 {
            deep.push_str(&format!("/d{level}"));
            disk.file(&format!("{deep}/needle-{level}.txt"), b"x");
        }
        let found = find(&disk, &[disk.at("Downloads")], "needle", &LIMITS).expect("a walk");
        let names: Vec<&str> = found.iter().filter_map(|path| path.rsplit('/').next()).collect();
        let twelve: Vec<String> = (0..12).map(|level| format!("needle-{level}.txt")).collect();
        assert_eq!(names, twelve.iter().map(String::as_str).collect::<Vec<_>>(), "twelve folders down, and no deeper");
        for number in 0..30 {
            disk.file(&format!("Desktop/needle-{number:03}.txt"), b"x");
        }
        let many = find(&disk, &[disk.at("Desktop")], "needle", &Limits { found: 20, ..LIMITS }).expect("a walk");
        assert_eq!(many.len(), 21, "one more than the most, so the caller can say there are more");
        for number in 0..70 {
            disk.file(&format!("Desktop/n{number}.txt"), b"x");
        }
        let stopped = find_by_name(&disk, &reach(), &[disk.at("Desktop")], "needle", &LIMITS, &nothing, &|| Some(Stop::Cancelled));
        assert_eq!(stopped, Err(No::Stopped(Stop::Cancelled)));
    }

    #[test]
    fn find_by_name_reads_only_as_many_entries_as_are_left_and_gives_what_it_has_when_the_time_is_out() {
        let disk = FakeDisk::new(HOME);
        for number in 0..40 {
            disk.file(&format!("Desktop/needle-{number:02}.txt"), b"x");
        }
        let desktop = [disk.at("Desktop")];
        let few = find(&disk, &desktop, "needle", &Limits { entries: 10, ..LIMITS }).expect("a walk");
        assert_eq!(few.len(), 10);
        // Once the entries are spent a second folder is not read: the 41 of the first are all it looks at.
        disk.file("Desktop/aaa/needle-deep.txt", b"x");
        let spent = find(&disk, &desktop, "needle", &Limits { entries: 41, ..LIMITS }).expect("a walk");
        assert!(spent.len() == 40 && spent.iter().all(|path| !path.contains("/aaa/")), "{spent:?}");
        // A walk that has run past its time gives what it has: here nothing, before the first folder is read, since the call's stop check is slow.
        let slow = || -> Option<Stop> {
            std::thread::sleep(Duration::from_millis(20));
            None
        };
        let late = find_by_name(&disk, &reach(), &desktop, "needle", &Limits { time: Duration::from_millis(1), ..LIMITS }, &nothing, &slow);
        assert_eq!(late, Ok(Vec::new()));
        let timely = find_by_name(&disk, &reach(), &desktop, "needle", &LIMITS, &nothing, &slow).expect("a walk");
        assert_eq!(timely.len(), 41);
    }

    #[test]
    fn find_by_name_does_not_enter_a_folder_it_is_told_to_skip() {
        let disk = FakeDisk::new(HOME);
        disk.file("Desktop/Private/needle-tax.txt", b"x");
        disk.file("Desktop/needle-open.txt", b"x");
        let desktop = [disk.at("Desktop")];
        let skip = |folder: &str| folder.ends_with("/Private");
        assert_eq!(find_by_name(&disk, &reach(), &desktop, "needle", &LIMITS, &skip, &never), Ok(vec![disk.at("Desktop/needle-open.txt")]));
        // A root that is itself skipped is not read at all.
        disk.forget_opened();
        assert_eq!(find_by_name(&disk, &reach(), &desktop, "needle", &LIMITS, &|_: &str| true, &never), Ok(Vec::new()));
        assert_eq!(disk.opened(), []);
    }

    #[test]
    fn a_folder_that_became_a_link_is_not_entered() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/falcon-QA/falcon-1.txt", b"x");
        disk.file("AppData/Roaming/falcon-key.txt", b"secret");
        disk.before(Open::Contents, "Documents/falcon-QA", |disk| disk.link("Documents/falcon-QA", r"C:\Users\ana\AppData\Roaming"));
        let found = find(&disk, &[disk.at("Documents")], "falcon", &LIMITS).expect("a walk");
        assert_eq!(found, [disk.at("Documents/falcon-QA")], "its name was found as a folder's; nothing in it once it was a link");
        // A folder on the way moved into AppData, a link left where it was: the folder below it is that folder, at another place, and is not entered.
        disk.file("Documents/QA/deep/falcon-2.txt", b"x");
        disk.before(Open::Contents, "Documents/QA/deep", |disk| {
            disk.rename("Documents/QA", "AppData/QA");
            disk.link("Documents/QA", r"C:\Users\ana\AppData\QA");
        });
        assert_eq!(find(&disk, &[disk.at("Documents")], "falcon", &LIMITS), Ok(Vec::new()), "the old one is a link now, and is not found");
        // A root swapped for a link after it was judged is walked again, and leads out.
        disk.link("Documents", r"C:\Users\ana\AppData\Roaming");
        assert_eq!(find(&disk, &[disk.at("Documents")], "falcon", &LIMITS), Ok(Vec::new()));
        assert!(disk.opened().iter().all(|(path, _)| !path.contains("AppData")));
    }

    #[test]
    fn find_by_name_looks_in_desktop_documents_and_downloads_for_the_home_folder_and_in_itself_for_any_other() {
        let disk = FakeDisk::new(HOME);
        let usual = usual_name_roots(HOME);
        assert_eq!(usual, [disk.at("Desktop"), disk.at("Documents"), disk.at("Downloads")]);
        assert_eq!(name_roots(&disk, &reach(), HOME, &usual), Vec::<String>::new(), "none of the three is there");
        disk.folder("Documents");
        disk.folder("Downloads");
        disk.folder("Pictures");
        assert_eq!(name_roots(&disk, &reach(), HOME, &usual), [disk.at("Documents"), disk.at("Downloads")]);
        assert_eq!(name_roots(&disk, &reach(), &disk.at("Documents/QA"), &usual), [disk.at("Documents/QA")]);
        // Where Windows keeps one elsewhere in the user folder, the walk looks there; one that leads out of it, or is a file, is not looked in.
        disk.folder("OneDrive/Desktop");
        disk.link("Desktop", r"C:\Users\ana\OneDrive\Desktop");
        disk.link("Downloads", r"D:\Downloads");
        disk.remove("Documents");
        disk.file("Documents", b"x");
        assert_eq!(name_roots(&disk, &reach(), HOME, &usual), [disk.at("OneDrive/Desktop")]);
    }

    // OneDrive's folder backup moves the three into its own folder and leaves nothing at the old names: the walk looks where the system says they
    // are, by the disk's names, and drops one the system keeps on another drive, a network place or anywhere kept out.
    #[test]
    fn find_by_name_looks_where_the_system_keeps_the_folders_when_they_were_moved() {
        let disk = FakeDisk::new(HOME);
        disk.folder("OneDrive/Desktop");
        disk.folder("OneDrive/Documents");
        disk.folder("/D:/Downloads");
        disk.folder("AppData/Local/Downloads");
        let moved = [String::from("/C:/USERS/ANA/onedrive/desktop"), disk.at("OneDrive/Documents"), String::from("/D:/Downloads")];
        assert_eq!(name_roots(&disk, &reach(), HOME, &moved), [disk.at("OneDrive/Desktop"), disk.at("OneDrive/Documents")]);
        assert_eq!(name_roots(&disk, &reach(), HOME, &usual_name_roots(HOME)), Vec::<String>::new(), "nothing at the usual names");
        disk.forget_opened();
        let kept_out = [disk.at("AppData/Local/Downloads"), disk.at(".hidden/Desktop"), String::from("/C:/Users/bob/Desktop")];
        assert_eq!(name_roots(&disk, &reach(), HOME, &kept_out), Vec::<String>::new());
        assert_eq!(disk.opened(), [], "nothing kept out is opened");
        // The same folder named twice is looked in once.
        let twice = [disk.at("OneDrive/Desktop"), disk.at("onedrive/DESKTOP")];
        assert_eq!(name_roots(&disk, &reach(), HOME, &twice), [disk.at("OneDrive/Desktop")]);
    }

    #[test]
    fn a_file_is_read_as_the_text_it_holds_and_nothing_is_converted() {
        let disk = FakeDisk::new(HOME);
        let at = |name: &str| disk.at(&format!("Sylo/{name}"));
        let text = |name: &str| read(&disk, &reach(), &at(name), &LIMITS);
        disk.file("Sylo/plan.txt", "\u{feff}Eggs\nOat milk\n".as_bytes());
        assert_eq!(text("plan.txt"), Ok(String::from("Eggs\nOat milk\n")));
        disk.file("Sylo/page.html", b"<p>Hello <b>there</b></p>\n");
        assert_eq!(text("page.html"), Ok(String::from("<p>Hello <b>there</b></p>\n")));
        disk.file("Sylo/photo.jpg", &[0xff, 0xd8, 0, 1]);
        assert_eq!(text("photo.jpg"), Err(No::NotText));
        disk.file("Sylo/latin1.txt", b"caf\xe9");
        assert_eq!(text("latin1.txt"), Err(No::NotText));
        disk.file("Sylo/big.txt", &vec![b'a'; 1025]);
        assert_eq!(text("big.txt"), Err(No::TooLarge));
        disk.file("Sylo/edge.txt", &vec![b'a'; 1024]);
        assert_eq!(text("edge.txt").map(|text| text.len()), Ok(64), "a file of exactly the limit is read, its first bytes");
        let mut cut = vec![b'a'];
        cut.extend("é".repeat(100).as_bytes());
        disk.file("Sylo/cut.txt", &cut);
        let cut_text = text("cut.txt").expect("text cut between characters");
        assert_eq!((cut_text.len(), cut_text.chars().skip(1).all(|character| character == 'é')), (63, true));
        let mut bad = vec![b'a'; 200];
        bad[10] = 0xe9;
        disk.file("Sylo/bad.txt", &bad);
        assert_eq!(text("bad.txt"), Err(No::NotText), "a bad byte inside the first bytes is still no text");
        disk.folder("Sylo/Notes");
        assert_eq!(text("Notes"), Err(No::Unchangeable), "a folder is listed, not read");
        assert_eq!(text("none.txt"), Err(No::NotFound));
        assert_eq!(text("../a.txt"), Err(No::Failed), "a path that isn't canonical is no place judged");
    }

    #[test]
    fn a_pdf_is_no_text_and_its_bytes_are_not_read() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/scan.PDF", b"%PDF-1.4 plain words");
        assert_eq!(read(&disk, &reach(), &disk.at("Sylo/scan.PDF"), &LIMITS), Err(No::NotText));
        assert_eq!(read(&disk, &reach(), &disk.at("Sylo/none.pdf"), &LIMITS), Err(No::NotFound));
        assert!(disk.opened().iter().all(|(_, how)| *how != Open::Data) && disk.read().is_empty());
    }

    #[test]
    fn a_file_kept_off_the_disk_is_listed_and_found_but_never_opened_for_its_bytes() {
        let disk = FakeDisk::new(HOME);
        let sylo = disk.at("Sylo");
        let report = disk.at("Sylo/report.txt");
        disk.file("Sylo/report.txt", b"far away");
        disk.keep_away("Sylo/report.txt");
        let listing = list(&disk, &reach(), &sylo, 10, &LIMITS, &never).expect("a listing");
        assert_eq!(
            listing.entries.iter().map(|entry| (entry.name.as_str(), entry.kind, entry.size)).collect::<Vec<_>>(),
            [("report.txt", Kind::File, Some(8))]
        );
        assert_eq!(find(&disk, &[sylo], "report", &LIMITS), Ok(vec![report.clone()]));
        assert_eq!(read(&disk, &reach(), &report, &LIMITS), Err(No::NotDownloaded));
        assert!(disk.opened().iter().all(|(_, how)| *how != Open::Data), "{:?}", disk.opened());
        // Sent away between the two opens: refused on the data handle, before a byte is read.
        disk.file("Sylo/here.txt", b"here");
        disk.before(Open::Data, "Sylo/here.txt", |disk| disk.keep_away("Sylo/here.txt"));
        assert_eq!(read(&disk, &reach(), &disk.at("Sylo/here.txt"), &LIMITS), Err(No::NotDownloaded));
        assert_eq!(disk.read(), Vec::<String>::new());
    }

    #[test]
    fn a_file_replaced_after_it_was_judged_is_not_read() {
        let disk = FakeDisk::new(HOME);
        let plan = disk.at("Sylo/plan.txt");
        disk.file("Sylo/plan.txt", b"ours");
        disk.file("AppData/Roaming/key.txt", b"secret");
        disk.before(Open::Data, "Sylo/plan.txt", |disk| disk.file("Sylo/plan.txt", b"theirs"));
        assert_eq!(read(&disk, &reach(), &plan, &LIMITS), Err(No::Failed));
        disk.file("Sylo/plan.txt", b"ours");
        disk.before(Open::Data, "Sylo/plan.txt", |disk| disk.link("Sylo/plan.txt", r"C:\Users\ana\AppData\Roaming\key.txt"));
        assert_eq!(read(&disk, &reach(), &plan, &LIMITS), Err(No::Failed));
        // The same file moved into AppData, a link left in the place of its folder: the data handle is that file, at another place.
        disk.file("Sylo/Notes/plan.txt", b"ours");
        disk.before(Open::Data, "Sylo/Notes/plan.txt", |disk| {
            disk.rename("Sylo/Notes", "AppData/Notes");
            disk.link("Sylo/Notes", r"C:\Users\ana\AppData\Notes");
        });
        assert_eq!(read(&disk, &reach(), &disk.at("Sylo/Notes/plan.txt"), &LIMITS), Err(No::Failed));
        assert_eq!(disk.read(), Vec::<String>::new(), "no byte of any of them was read");
        // Left as it was, the same file is read, through the one handle.
        disk.file("Sylo/plan.txt", b"ours");
        assert_eq!(read(&disk, &reach(), &plan, &LIMITS), Ok(String::from("ours")));
        assert_eq!(disk.read(), [plan]);
    }

    // A host hands its disk out as one object, whatever its disk is, from a host shared between threads; each method does what its function does.
    #[test]
    fn a_disk_is_handed_out_as_one_object_that_does_what_the_functions_do() {
        fn shared<T: Send + Sync>(_: &T) {}
        let disk = FakeDisk::new(HOME);
        shared(&disk);
        disk.file("Sylo/plan.txt", b"Eggs");
        disk.file("Sylo/long.txt", &[b'a'; 200]);
        disk.folder("Documents");
        let ops: &dyn FileOps<Stop> = &disk;
        assert_eq!(ops.read_text(&reach(), &disk.at("Sylo/plan.txt"), &LIMITS), Ok((String::from("Eggs"), 4)));
        assert_eq!(ops.read_text(&reach(), &disk.at("Sylo/long.txt"), &LIMITS).map(|(text, size)| (text.len(), size)), Ok((64, 200)), "the file's size");
        assert_eq!(ops.read_text(&reach(), &disk.at("Sylo/none.txt"), &LIMITS), Err(No::NotFound));
        let listing = ops.list(&reach(), &disk.at("Sylo"), 10, &LIMITS, &never).expect("a listing");
        assert_eq!(listing.entries.iter().map(|entry| entry.name.as_str()).collect::<Vec<_>>(), ["long.txt", "plan.txt"]);
        assert_eq!(ops.list(&reach(), &disk.at("Sylo"), 10, &LIMITS, &|| Some(Stop::Paused)), Err(No::Stopped(Stop::Paused)));
        assert_eq!(ops.name_roots(&reach(), HOME, &usual_name_roots(HOME)), [disk.at("Documents")]);
        assert_eq!(ops.find_by_name(&reach(), &[disk.at("Sylo")], "plan", &LIMITS, &nothing, &never), Ok(vec![disk.at("Sylo/plan.txt")]));
        assert_eq!(ops.write_text(&reach(), &disk.at("Sylo/plan.txt"), "Oat milk", Replace::Never, &go), Err(No::Exists));
        assert_eq!(ops.write_text(&reach(), &disk.at("Sylo/plan.txt"), "Oat milk", Replace::File, &go), Ok(true));
        assert_eq!(ops.read_text(&reach(), &disk.at("Sylo/plan.txt"), &LIMITS), Ok((String::from("Oat milk"), 8)));
        assert_eq!(ops.make_folder(&reach(), &disk.at("Sylo/Trips"), &|| Err(Stop::Paused)), Err(No::Stopped(Stop::Paused)));
        assert_eq!(ops.make_folder(&reach(), &disk.at("Sylo/Trips"), &go), Ok(()));
        assert_eq!(disk.made(), [disk.at("Sylo/plan.txt"), disk.at("Sylo/Trips")]);
        let (long, moved) = (disk.at("Sylo/long.txt"), disk.at("Sylo/Trips/long.txt"));
        assert_eq!(ops.move_item(&reach(), &long, &moved, &|| Err(Stop::Paused)), Err(No::Stopped(Stop::Paused)));
        assert_eq!(ops.move_item(&reach(), &long, &moved, &go), Ok(()));
        assert!(there(&disk, "Sylo/Trips/long.txt") && !there(&disk, "Sylo/long.txt"));
        assert_eq!(ops.trash(&reach(), &disk.at("Sylo/Trips"), &|| Err(Stop::Paused)), Err(No::Stopped(Stop::Paused)));
        assert_eq!(ops.trash(&reach(), &disk.at("Sylo/Trips"), &go), Ok(()));
        assert_eq!(disk.binned(), [disk.at("Sylo/Trips")]);
        assert!(!ops.in_a_vault(&reach(), &disk.at("Sylo/new.md"), &LIMITS));
        disk.folder("Sylo/.obsidian");
        assert!(ops.in_a_vault(&reach(), &disk.at("Sylo/new.md"), &LIMITS));
    }

    fn go() -> Result<(), Stop> {
        Ok(())
    }

    // A commit point that stops the call: a refusal that is the answer with it came before the commit point.
    fn halt() -> Result<(), Stop> {
        Err(Stop::Cancelled)
    }

    fn write_at(disk: &FakeDisk, path: &str, text: &str, replace: Replace, commit: &dyn Fn() -> Result<(), Stop>) -> Result<bool, No<Stop>> {
        write(disk, &reach(), &disk.at(path), text, replace, commit)
    }

    fn folder_at(disk: &FakeDisk, path: &str, commit: &dyn Fn() -> Result<(), Stop>) -> Result<(), No<Stop>> {
        make_folder(disk, &reach(), &disk.at(path), commit)
    }

    fn text_at(disk: &FakeDisk, path: &str) -> Option<String> {
        read(disk, &reach(), &disk.at(path), &LIMITS).ok()
    }

    fn identity_at(disk: &FakeDisk, path: &str) -> Identity {
        disk.open(&disk.at(path), Open::Facts).and_then(|held| held.identity()).expect("its identity")
    }

    fn is_link(disk: &FakeDisk, path: &str) -> bool {
        disk.open(&disk.at(path), Open::Facts).and_then(|held| held.facts()).is_ok_and(|facts| facts.link)
    }

    // Whether all that was removed is one write's file of its own, in `folder`, and it went.
    fn a_temp_went_from(disk: &FakeDisk, folder: &str) -> bool {
        let folder = disk.at(folder);
        let temp = |path: &str| path.rsplit_once('/').is_some_and(|(at, name)| at == folder && name.starts_with(".sylo-write-") && name.ends_with(".partial"));
        matches!(disk.discarded().as_slice(), [(path, true)] if temp(path))
    }

    #[test]
    fn a_new_file_and_a_replace_leave_exactly_the_new_bytes_at_the_path() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Sylo");
        assert_eq!(write_at(&disk, "Sylo/plan.txt", "Eggs\nOat milk\n", Replace::Never, &go), Ok(false));
        assert_eq!(text_at(&disk, "Sylo/plan.txt").as_deref(), Some("Eggs\nOat milk\n"));
        disk.file("Sylo/old.txt", b"the old words");
        let old = identity_at(&disk, "Sylo/old.txt");
        assert_eq!(write_at(&disk, "Sylo/old.txt", "new", Replace::File, &go), Ok(true));
        assert_eq!(text_at(&disk, "Sylo/old.txt").as_deref(), Some("new"));
        assert_ne!(identity_at(&disk, "Sylo/old.txt"), old, "a new file in the old one's place");
        // Told it may replace, a path with nothing at it gets a new file, and nothing was replaced; no text is a file of no bytes.
        assert_eq!(write_at(&disk, "Sylo/fresh.txt", "", Replace::File, &go), Ok(false));
        assert_eq!(text_at(&disk, "Sylo/fresh.txt").as_deref(), Some(""));
        // What was made is the three files, each at its path: no file of a write's own is left, and nothing had to be removed.
        let mut made = disk.made();
        made.sort();
        assert_eq!(made, [disk.at("Sylo/fresh.txt"), disk.at("Sylo/old.txt"), disk.at("Sylo/plan.txt")]);
        assert_eq!(disk.discarded(), []);
    }

    // The rename that gives a new file its name never takes the place of what has it now, made just before the write's own file or at the commit
    // point, in any letter case, even in a call that may replace: nothing was there to replace when the path was looked at.
    #[test]
    fn a_name_taken_between_the_check_and_the_rename_is_exists_and_what_took_it_is_left_as_it_is() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Sylo");
        disk.before_create("Sylo", |disk| disk.file("Sylo/plan.txt", b"theirs"));
        assert_eq!(write_at(&disk, "Sylo/plan.txt", "ours", Replace::Never, &go), Err(No::Exists));
        assert_eq!(text_at(&disk, "Sylo/plan.txt").as_deref(), Some("theirs"));
        assert!(a_temp_went_from(&disk, "Sylo"), "{:?}", disk.discarded());
        assert_eq!(disk.made(), Vec::<String>::new(), "no file of the write's own is left");
        for replace in [Replace::Never, Replace::File] {
            let disk = FakeDisk::new(HOME);
            disk.folder("Sylo");
            let taken = || {
                disk.file("Sylo/NOTES.TXT", b"theirs");
                Ok(())
            };
            assert_eq!(write_at(&disk, "Sylo/notes.txt", "ours", replace, &taken), Err(No::Exists), "{replace:?}");
            assert_eq!(text_at(&disk, "Sylo/NOTES.TXT").as_deref(), Some("theirs"), "{replace:?}");
            assert!(a_temp_went_from(&disk, "Sylo") && disk.made().is_empty(), "{replace:?}");
        }
    }

    // The folder is judged again on the handle held to make names in: a link put in its place just before (out to AppData, or to another folder
    // of the user folder) is not it, and nothing is made through it, not even for a moment.
    #[test]
    fn a_folder_swapped_for_a_link_before_it_is_held_gets_nothing_made_in_it_or_where_the_link_leads() {
        for leads_to in [r"C:\Users\ana\AppData\Roaming", r"C:\Users\ana\Projects"] {
            let fresh = || {
                let disk = FakeDisk::new(HOME);
                disk.folder("Sylo/Notes");
                disk.folder("AppData/Roaming");
                disk.folder("Projects");
                disk.before(Open::Into, "Sylo/Notes", move |disk| disk.link("Sylo/Notes", leads_to));
                disk
            };
            let disk = fresh();
            assert_eq!(write_at(&disk, "Sylo/Notes/plan.txt", "ours", Replace::Never, &go), Err(No::Failed), "{leads_to}");
            assert!(disk.made().is_empty() && disk.discarded().is_empty(), "{leads_to}");
            let disk = fresh();
            assert_eq!(folder_at(&disk, "Sylo/Notes/Trips", &go), Err(No::Failed), "{leads_to}");
            assert!(disk.made().is_empty() && disk.discarded().is_empty(), "{leads_to}");
        }
    }

    // A create goes where the folder is when it is made, by its handle: a folder moved after it was held and judged (into AppData here) has the new
    // item somewhere else, which is removed again, and nothing is left at the path or where the folder went.
    #[test]
    fn a_folder_moved_after_it_was_held_has_the_new_item_removed_again() {
        let fresh = || {
            let disk = FakeDisk::new(HOME);
            disk.folder("Sylo/Notes");
            disk.before_create("Sylo/Notes", |disk| disk.rename("Sylo/Notes", "AppData/Notes"));
            disk
        };
        let disk = fresh();
        assert_eq!(write_at(&disk, "Sylo/Notes/plan.txt", "ours", Replace::Never, &go), Err(No::Failed));
        assert!(a_temp_went_from(&disk, "AppData/Notes"), "{:?}", disk.discarded());
        assert!(disk.made().is_empty());
        let disk = fresh();
        assert_eq!(folder_at(&disk, "Sylo/Notes/Trips", &go), Err(No::Failed));
        assert_eq!(disk.discarded(), [(disk.at("AppData/Notes/Trips"), true)]);
        assert!(disk.made().is_empty());
    }

    #[test]
    fn a_stop_at_the_commit_point_leaves_the_disk_as_it_was() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Sylo");
        assert_eq!(write_at(&disk, "Sylo/plan.txt", "ours", Replace::Never, &halt), Err(No::Stopped(Stop::Cancelled)));
        assert!(a_temp_went_from(&disk, "Sylo") && disk.made().is_empty());
        assert_eq!(text_at(&disk, "Sylo/plan.txt"), None);
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/plan.txt", b"old");
        assert_eq!(write_at(&disk, "Sylo/plan.txt", "new", Replace::File, &|| Err(Stop::Paused)), Err(No::Stopped(Stop::Paused)));
        assert_eq!(text_at(&disk, "Sylo/plan.txt").as_deref(), Some("old"));
        assert!(a_temp_went_from(&disk, "Sylo") && disk.made().is_empty());
        // A folder is made only past the commit point, so a stop there has nothing to remove.
        assert_eq!(folder_at(&disk, "Sylo/Trips", &halt), Err(No::Stopped(Stop::Cancelled)));
        assert!(matches!(place_of(&disk, &reach(), &disk.at("Sylo/Trips")), Place::Missing(_)));
        assert!(a_temp_went_from(&disk, "Sylo") && disk.made().is_empty());
    }

    // Each is refused before anything is made (the commit point here would stop the call), and nothing is held to make names in or opened for
    // its bytes. A link at the path is judged where it leads, so the link's own path is no place judged, and a link put in a file's place at
    // the commit point is not replaced by the rename.
    #[test]
    fn a_replace_never_takes_the_place_of_a_folder_a_link_a_file_kept_off_the_disk_or_a_read_only_file() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Sylo/Notes");
        disk.file("Sylo/far.txt", b"far away");
        disk.keep_away("Sylo/far.txt");
        disk.file("Sylo/kept.txt", b"kept");
        disk.mark_read_only("Sylo/kept.txt");
        disk.file("Documents/b.txt", b"theirs");
        disk.link("Sylo/b.txt", r"C:\Users\ana\Documents\b.txt");
        disk.forget_opened();
        assert_eq!(write_at(&disk, "Sylo/Notes", "x", Replace::File, &halt), Err(No::Unchangeable));
        assert_eq!(write_at(&disk, "Sylo/far.txt", "x", Replace::File, &halt), Err(No::NotDownloaded));
        assert_eq!(write_at(&disk, "Sylo/kept.txt", "x", Replace::File, &halt), Err(No::ReadOnly));
        assert_eq!(write_at(&disk, "Sylo/b.txt", "x", Replace::File, &halt), Err(No::Failed));
        assert!(disk.opened().iter().all(|(_, how)| *how == Open::Facts), "{:?}", disk.opened());
        assert_eq!(text_at(&disk, "Sylo/kept.txt").as_deref(), Some("kept"));
        assert!(disk.made().is_empty() && disk.discarded().is_empty());
        disk.file("Sylo/plan.txt", b"ours");
        let swapped = || {
            disk.link("Sylo/plan.txt", r"C:\Users\ana\Documents\b.txt");
            Ok(())
        };
        assert_eq!(write_at(&disk, "Sylo/plan.txt", "x", Replace::File, &swapped), Err(No::Failed));
        assert!(is_link(&disk, "Sylo/plan.txt") && is_link(&disk, "Sylo/b.txt"));
        assert_eq!(text_at(&disk, "Documents/b.txt").as_deref(), Some("theirs"));
        assert!(a_temp_went_from(&disk, "Sylo") && disk.made().is_empty());
    }

    #[test]
    fn a_name_windows_runs_is_refused_before_anything_is_opened() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/setup.exe", b"MZ");
        disk.forget_opened();
        for name in ["run.exe", "REPORT.EXE", "notes.batch", "desktop.ini", "Desktop.INI", "a.{645FF040-5081-101B-9F08-00AA002F954E}", "setup.exe"] {
            for replace in [Replace::Never, Replace::File] {
                assert_eq!(write_at(&disk, &format!("Sylo/{name}"), "x", replace, &go), Err(No::Runnable), "{name} {replace:?}");
            }
            assert_eq!(folder_at(&disk, &format!("Sylo/{name}"), &go), Err(No::Runnable), "{name}");
        }
        assert_eq!(disk.opened(), [], "not even the user folder");
        assert!(disk.made().is_empty());
    }

    // A write's own file is named with a `.`, so no op lists or reaches it, and by no name Windows runs (`.tmp` would be one), one of its own
    // for each write in the process.
    #[test]
    fn a_writes_own_file_is_named_with_a_dot_and_by_no_name_windows_runs() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Sylo");
        for name in ["a.txt", "b.txt"] {
            assert_eq!(write_at(&disk, &format!("Sylo/{name}"), "x", Replace::Never, &halt), Err(No::Stopped(Stop::Cancelled)));
        }
        let names: Vec<String> = disk.discarded().into_iter().filter_map(|(path, _)| path.rsplit_once('/').map(|(_, name)| name.to_owned())).collect();
        assert!(names.len() == 2 && names.first() != names.last(), "{names:?}");
        let ours = format!(".sylo-write-{}-", std::process::id());
        for name in &names {
            assert!(name.starts_with(&ours) && pc_paths::segment_ok(name) && !pc_paths::runs_when_opened(name), "{name}");
        }
        assert!(pc_paths::runs_when_opened("x.tmp"));
    }

    // A file a run that ended early left behind, under the name this process would give its next write's own file, is passed over and kept.
    #[test]
    fn a_write_passes_over_a_taken_name_for_its_own_file() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Sylo");
        let next = NEXT.load(Ordering::Relaxed);
        let left: Vec<String> = (next..next + u64::from(TEMP_TRIES)).map(|at| format!("Sylo/.sylo-write-{}-{at}.partial", std::process::id())).collect();
        for path in &left {
            disk.file(path, b"left");
        }
        assert_eq!(write_at(&disk, "Sylo/plan.txt", "plan", Replace::Never, &go), Ok(false));
        assert_eq!(text_at(&disk, "Sylo/plan.txt").as_deref(), Some("plan"));
        let discarded = disk.discarded();
        assert!(left.iter().all(|path| discarded.iter().all(|(gone, _)| *gone != disk.at(path))), "{discarded:?}");
    }

    #[test]
    fn a_folder_to_be_in_that_isnt_there_is_not_found() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Sylo");
        for replace in [Replace::Never, Replace::File] {
            assert_eq!(write_at(&disk, "Sylo/None/plan.txt", "x", replace, &halt), Err(No::NotFound), "{replace:?}");
        }
        assert_eq!(folder_at(&disk, "Sylo/None/Trips", &halt), Err(No::NotFound));
        assert_eq!(folder_at(&disk, "None/Deeper/Trips", &halt), Err(No::NotFound));
        // One made a file once the path was walked, or gone just before it is held, is not there either.
        disk.folder("Sylo/Notes");
        disk.before(Open::Facts, "Sylo/Notes/plan.txt", |disk| disk.file("Sylo/Notes", b"x"));
        assert_eq!(write_at(&disk, "Sylo/Notes/plan.txt", "x", Replace::Never, &halt), Err(No::NotFound));
        disk.folder("Sylo/Drafts");
        disk.before(Open::Facts, "Sylo/Drafts/Trips", |disk| disk.file("Sylo/Drafts", b"x"));
        assert_eq!(folder_at(&disk, "Sylo/Drafts/Trips", &halt), Err(No::NotFound));
        disk.folder("Sylo/Old");
        disk.before(Open::Into, "Sylo/Old", |disk| disk.remove("Sylo/Old"));
        assert_eq!(write_at(&disk, "Sylo/Old/plan.txt", "x", Replace::Never, &halt), Err(No::NotFound));
        assert!(disk.made().is_empty() && disk.discarded().is_empty());
    }

    // The device-host spec's order. `files_write`: `runnable`, a folder to be in that isn't there, then what is at the path (`exists` without a
    // replace; with one `not_downloaded`, what is no file, then `read_only`). `files_folder`: `runnable`, anything at the path, a folder to be in
    // that isn't there. A path where something is has its folder there, so those two never apply together. Every one comes before the commit point.
    #[test]
    fn when_two_refusals_apply_the_first_the_spec_names_is_the_answer() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/setup.exe", b"MZ");
        disk.file("Sylo/far.exe", b"MZ");
        disk.keep_away("Sylo/far.exe");
        disk.folder("Sylo/Tools.exe");
        disk.file("Sylo/far.txt", b"far");
        disk.keep_away("Sylo/far.txt");
        disk.mark_read_only("Sylo/far.txt");
        disk.folder("Sylo/Away");
        disk.keep_away("Sylo/Away");
        disk.file("Sylo/kept.txt", b"kept");
        disk.mark_read_only("Sylo/kept.txt");
        disk.folder("Sylo/Customized");
        disk.mark_read_only("Sylo/Customized");
        let writes = [
            ("runnable over no folder to be in", "Sylo/None/run.exe", Replace::Never, No::Runnable),
            ("runnable over something there", "Sylo/setup.exe", Replace::Never, No::Runnable),
            ("runnable over a file kept off the disk", "Sylo/far.exe", Replace::File, No::Runnable),
            ("runnable over a folder", "Sylo/Tools.exe", Replace::File, No::Runnable),
            ("exists over kept off the disk and read-only", "Sylo/far.txt", Replace::Never, No::Exists),
            ("exists over read-only", "Sylo/kept.txt", Replace::Never, No::Exists),
            ("exists over a folder kept off the disk", "Sylo/Away", Replace::Never, No::Exists),
            ("kept off the disk over read-only", "Sylo/far.txt", Replace::File, No::NotDownloaded),
            ("kept off the disk over no file", "Sylo/Away", Replace::File, No::NotDownloaded),
            ("no file over read-only", "Sylo/Customized", Replace::File, No::Unchangeable),
        ];
        for (pair, path, replace, first) in writes {
            assert_eq!(write_at(&disk, path, "x", replace, &halt), Err(first), "{pair}");
        }
        let folders = [
            ("runnable over something there", "Sylo/Tools.exe", No::Runnable),
            ("runnable over a file kept off the disk", "Sylo/far.exe", No::Runnable),
            ("runnable over no folder to be in", "Sylo/None/Tools.exe", No::Runnable),
            ("exists over kept off the disk", "Sylo/far.txt", No::Exists),
        ];
        for (pair, path, first) in folders {
            assert_eq!(folder_at(&disk, path, &halt), Err(first), "{pair}");
        }
        assert!(disk.made().is_empty() && disk.discarded().is_empty());
    }

    #[test]
    fn a_new_file_or_folder_in_a_folder_a_sync_app_keeps_off_the_disk_is_made_and_nothing_is_fetched() {
        let disk = FakeDisk::new(HOME);
        disk.folder("OneDrive/Notes");
        disk.keep_away("OneDrive/Notes");
        assert_eq!(write_at(&disk, "OneDrive/Notes/plan.txt", "Eggs", Replace::Never, &go), Ok(false));
        assert_eq!(folder_at(&disk, "OneDrive/Notes/Trips", &go), Ok(()));
        assert!(disk.opened().iter().all(|(_, how)| *how != Open::Data), "{:?}", disk.opened());
        assert_eq!(disk.made(), [disk.at("OneDrive/Notes/plan.txt"), disk.at("OneDrive/Notes/Trips")]);
    }

    // A full disk, or a folder the system guards against ransomware: the write's own file is removed again, and the old file stays.
    #[test]
    fn a_write_the_system_refuses_fails_and_changes_nothing() {
        for (path, replace) in [("Sylo/plan.txt", Replace::File), ("Sylo/new.txt", Replace::Never)] {
            let disk = FakeDisk::new(HOME);
            disk.file("Sylo/plan.txt", b"old");
            disk.refuse_writes("Sylo");
            assert_eq!(write_at(&disk, path, "new", replace, &go), Err(No::Failed), "{path}");
            assert_eq!(text_at(&disk, "Sylo/plan.txt").as_deref(), Some("old"), "{path}");
            assert!(a_temp_went_from(&disk, "Sylo") && disk.made().is_empty(), "{path}");
        }
    }

    #[test]
    fn a_replace_of_a_file_another_program_holds_open_fails_and_changes_nothing() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/plan.txt", b"old");
        disk.held_open("Sylo/plan.txt");
        assert_eq!(write_at(&disk, "Sylo/plan.txt", "new", Replace::File, &go), Err(No::Failed));
        assert_eq!(text_at(&disk, "Sylo/plan.txt").as_deref(), Some("old"));
        assert!(a_temp_went_from(&disk, "Sylo") && disk.made().is_empty());
    }

    // Its own folder is out of reach, so it is answered as any folder at the path is, from its walk alone.
    #[test]
    fn the_user_folder_itself_is_never_written_or_made() {
        let disk = FakeDisk::new(HOME);
        assert_eq!(write(&disk, &reach(), HOME, "x", Replace::Never, &halt), Err(No::Exists));
        assert_eq!(write(&disk, &reach(), HOME, "x", Replace::File, &halt), Err(No::Unchangeable));
        assert_eq!(make_folder(&disk, &reach(), HOME, &halt), Err(No::Exists));
        assert!(disk.opened().iter().all(|(path, how)| path == HOME && *how == Open::Facts), "{:?}", disk.opened());
    }

    // A file at the path by another name than the one judged (here its letter case changed since) is not the place judged, and is not replaced.
    #[test]
    fn a_file_at_the_path_by_another_name_than_the_one_judged_is_not_replaced() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/Plan.txt", b"theirs");
        assert_eq!(write_at(&disk, "Sylo/plan.txt", "ours", Replace::File, &go), Err(No::Failed));
        assert_eq!(write_at(&disk, "Sylo/plan.txt", "ours", Replace::Never, &go), Err(No::Exists));
        assert_eq!(text_at(&disk, "Sylo/Plan.txt").as_deref(), Some("theirs"));
        assert!(disk.made().is_empty() && disk.discarded().is_empty());
    }

    // At judging such a path has no path at all; one that leads to nothing, or out of reach, since then is no place judged, and nothing is made.
    #[test]
    fn a_path_that_leads_to_nothing_or_out_of_reach_since_it_was_judged_is_failed() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Sylo");
        disk.folder("AppData/Roaming");
        disk.link("Sylo/gone", r"C:\Users\ana\Gone");
        disk.link("Sylo/door", r"C:\Users\ana\AppData\Roaming\door");
        for path in ["Sylo/gone", "Sylo/door", "Sylo/door/Inside"] {
            for replace in [Replace::Never, Replace::File] {
                assert_eq!(write_at(&disk, path, "x", replace, &halt), Err(No::Failed), "{path} {replace:?}");
            }
            assert_eq!(folder_at(&disk, path, &halt), Err(No::Failed), "{path}");
        }
        assert!(disk.made().is_empty() && disk.discarded().is_empty());
    }

    #[test]
    fn a_folder_is_made_only_where_nothing_has_its_name() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Sylo");
        assert_eq!(folder_at(&disk, "Sylo/Trips", &go), Ok(()));
        assert!(disk.open(&disk.at("Sylo/Trips"), Open::Facts).and_then(|held| held.facts()).is_ok_and(|facts| facts.folder && !facts.link));
        // Anything at the path, in any letter case or as a short name, is `exists`, and so is a name taken at the commit point, left as it is.
        disk.file("Sylo/plan.txt", b"x");
        disk.folder("Sylo/A long folder name");
        disk.short_name("Sylo/A long folder name", "ALONGF~1");
        for path in ["Sylo/Trips", "Sylo/TRIPS", "Sylo/plan.txt", "Sylo/ALONGF~1"] {
            assert_eq!(folder_at(&disk, path, &halt), Err(No::Exists), "{path}");
        }
        let taken = || {
            disk.file("Sylo/Later", b"theirs");
            Ok(())
        };
        assert_eq!(folder_at(&disk, "Sylo/later", &taken), Err(No::Exists));
        assert_eq!(text_at(&disk, "Sylo/Later").as_deref(), Some("theirs"));
        assert_eq!(disk.made(), [disk.at("Sylo/Trips")]);
        assert_eq!(disk.discarded(), []);
    }

    fn move_at(disk: &FakeDisk, from: &str, to: &str, commit: &dyn Fn() -> Result<(), Stop>) -> Result<(), No<Stop>> {
        move_item(disk, &reach(), &disk.at(from), &disk.at(to), commit)
    }

    fn trash_at(disk: &FakeDisk, path: &str, commit: &dyn Fn() -> Result<(), Stop>) -> Result<(), No<Stop>> {
        trash(disk, &reach(), &disk.at(path), commit)
    }

    fn holds_at(disk: &FakeDisk, folder: &str, limits: &Walk) -> Holds {
        holds(disk, &reach(), &disk.at(folder), limits)
    }

    // Whether something is at `path` by that very name, in its letter case.
    fn there(disk: &FakeDisk, path: &str) -> bool {
        disk.open(&disk.at(path), Open::Facts).and_then(|held| held.canonical()).is_ok_and(|place| place == disk.at(path))
    }

    // Whether anything at `path` or in it was opened so far, any way.
    fn opened_in(disk: &FakeDisk, path: &str) -> bool {
        let path = disk.at(path);
        disk.opened().iter().any(|(opened, _)| crate::paths::within(opened, &path))
    }

    // The spec's limits but the time, which is long enough here for a machine that is busy.
    const ROOMY: Walk = Walk { time: Duration::from_secs(60), ..WALK };

    #[test]
    fn a_file_or_a_folder_is_moved_by_its_handles_and_stays_the_same_item() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/plan.txt", b"Eggs");
        disk.file("Sylo/Trips/Rome/day1.txt", b"Colosseum");
        disk.folder("Documents");
        let (plan, trips) = (identity_at(&disk, "Sylo/plan.txt"), identity_at(&disk, "Sylo/Trips"));
        assert_eq!(move_at(&disk, "Sylo/plan.txt", "Documents/plan.txt", &go), Ok(()));
        assert_eq!(move_at(&disk, "Sylo/Trips", "Documents/Trips 2024", &go), Ok(()));
        assert_eq!(move_at(&disk, "Documents/plan.txt", "Documents/Plan for Saturday.txt", &go), Ok(()), "a rename in its own folder");
        assert!(!there(&disk, "Sylo/plan.txt") && !there(&disk, "Sylo/Trips") && !there(&disk, "Documents/plan.txt"));
        assert_eq!(text_at(&disk, "Documents/Plan for Saturday.txt").as_deref(), Some("Eggs"));
        assert_eq!(text_at(&disk, "Documents/Trips 2024/Rome/day1.txt").as_deref(), Some("Colosseum"));
        assert_eq!((identity_at(&disk, "Documents/Plan for Saturday.txt"), identity_at(&disk, "Documents/Trips 2024")), (plan, trips));
        assert!(disk.made().is_empty() && disk.discarded().is_empty() && disk.binned().is_empty());
    }

    // A move that keeps the item's own name, in any letter case, keeps a program the person downloaded; one that gives a name Windows runs is
    // refused before anything is opened, not even the user folder.
    #[test]
    fn a_move_may_keep_a_name_windows_runs_but_never_give_one() {
        let disk = FakeDisk::new(HOME);
        disk.file("Downloads/setup.exe", b"MZ");
        disk.file("Downloads/tool.exe", b"MZ");
        disk.folder("Sylo/Apps");
        assert_eq!(move_at(&disk, "Downloads/setup.exe", "Sylo/Apps/setup.exe", &go), Ok(()));
        assert_eq!(move_at(&disk, "Downloads/tool.exe", "Sylo/Apps/TOOL.EXE", &go), Ok(()));
        assert!(there(&disk, "Sylo/Apps/setup.exe") && there(&disk, "Sylo/Apps/TOOL.EXE"));
        disk.file("Sylo/notes.txt", b"x");
        disk.folder("Sylo/Tools");
        disk.forget_opened();
        for (from, to) in [
            ("Sylo/notes.txt", "Sylo/notes.exe"),
            ("Sylo/notes.txt", "Sylo/REPORT.EXE"),
            ("Sylo/notes.txt", "Sylo/x.ſcr"),
            ("Sylo/notes.txt", "Sylo/notes.batch"),
            ("Sylo/notes.txt", "Sylo/desktop.ini"),
            ("Sylo/Tools", "Sylo/Tools.exe"),
            ("Sylo/Apps/setup.exe", "Sylo/Apps/setup2.exe"),
            ("Sylo/Apps/setup.exe", "Documents/install.msi"),
        ] {
            assert_eq!(move_at(&disk, from, to, &go), Err(No::Runnable), "{from} {to}");
        }
        assert_eq!(disk.opened(), []);
        assert!(there(&disk, "Sylo/notes.txt") && there(&disk, "Sylo/Tools") && there(&disk, "Sylo/Apps/setup.exe"));
    }

    // Read from the two paths alone, so nothing is opened for it. A rename that changes letter case alone judges both paths to the one item.
    #[test]
    fn a_move_into_itself_is_refused_and_a_change_of_letter_case_alone_is_one() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/Notes/a.txt", b"x");
        disk.file("Sylo/plan.txt", b"x");
        let moved = ops::find("files_move").expect("files_move");
        let judged = paths_of(&disk, &reach(), moved, &args(&json!({"from": "~/Sylo/plan.txt", "to": "~/SYLO/Plan.TXT"})));
        assert_eq!(judged, [disk.at("Sylo/plan.txt"), disk.at("Sylo/plan.txt")]);
        disk.forget_opened();
        assert_eq!(move_item(&disk, &reach(), &judged[0], &judged[1], &go), Err(No::Unchangeable));
        for to in ["Sylo/Notes", "Sylo/Notes/Inside", "Sylo/Notes/Deeper/Notes"] {
            assert_eq!(move_at(&disk, "Sylo/Notes", to, &go), Err(No::Unchangeable), "{to}");
        }
        assert_eq!(move_item(&disk, &reach(), HOME, &disk.at("Sylo/ana"), &go), Err(No::Unchangeable), "the user folder itself");
        assert_eq!(disk.opened(), []);
        assert!(there(&disk, "Sylo/plan.txt") && there(&disk, "Sylo/Notes/a.txt"));
    }

    #[test]
    fn a_move_to_or_from_another_volume_is_refused_and_nothing_moves() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/a.txt", b"x");
        disk.file("Sylo/Drive/b.txt", b"y");
        disk.other_volume("Sylo/Drive");
        assert_eq!(move_at(&disk, "Sylo/a.txt", "Sylo/Drive/a.txt", &halt), Err(No::Unchangeable));
        assert_eq!(move_at(&disk, "Sylo/Drive/b.txt", "Sylo/b.txt", &halt), Err(No::Unchangeable));
        // A folder mounted from another volume once it was held: the rename crosses devices, the same refusal.
        disk.folder("Sylo/Target");
        let mounted = || {
            disk.other_volume("Sylo/Target");
            Ok(())
        };
        assert_eq!(move_at(&disk, "Sylo/a.txt", "Sylo/Target/a.txt", &mounted), Err(No::Unchangeable));
        assert!(there(&disk, "Sylo/a.txt") && there(&disk, "Sylo/Drive/b.txt"));
        assert!(!there(&disk, "Sylo/Drive/a.txt") && !there(&disk, "Sylo/b.txt") && !there(&disk, "Sylo/Target/a.txt"));
    }

    // The item is held to be moved and judged again on that handle: a link or another file put in its place just before is not it, and nothing is
    // moved, not even where the link leads. One another program holds open, or a folder holding one, is not moved either, nor one gone.
    #[test]
    fn an_item_swapped_held_open_or_gone_before_it_is_held_to_move_is_not_moved() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/b.txt", b"theirs");
        disk.folder("Sylo/Moved");
        disk.file("Sylo/plan.txt", b"ours");
        disk.before(Open::Move, "Sylo/plan.txt", |disk| disk.link("Sylo/plan.txt", r"C:\Users\ana\Documents\b.txt"));
        assert_eq!(move_at(&disk, "Sylo/plan.txt", "Sylo/Moved/plan.txt", &go), Err(No::Failed));
        assert!(is_link(&disk, "Sylo/plan.txt") && there(&disk, "Documents/b.txt"));
        disk.file("Sylo/plan.txt", b"ours");
        disk.before(Open::Move, "Sylo/plan.txt", |disk| disk.file("Sylo/plan.txt", b"another"));
        assert_eq!(move_at(&disk, "Sylo/plan.txt", "Sylo/Moved/plan.txt", &go), Err(No::Failed));
        assert_eq!(text_at(&disk, "Sylo/plan.txt").as_deref(), Some("another"));
        disk.held_open("Sylo/plan.txt");
        assert_eq!(move_at(&disk, "Sylo/plan.txt", "Sylo/Moved/plan.txt", &go), Err(No::Failed));
        disk.file("Sylo/Notes/draft.txt", b"draft");
        disk.held_open("Sylo/Notes/draft.txt");
        assert_eq!(move_at(&disk, "Sylo/Notes", "Sylo/Moved/Notes", &go), Err(No::Failed));
        disk.file("Sylo/gone.txt", b"x");
        disk.before(Open::Move, "Sylo/gone.txt", |disk| disk.remove("Sylo/gone.txt"));
        assert_eq!(move_at(&disk, "Sylo/gone.txt", "Sylo/Moved/gone.txt", &go), Err(No::NotFound));
        assert!(there(&disk, "Sylo/plan.txt") && there(&disk, "Sylo/Notes/draft.txt") && there(&disk, "Documents/b.txt"));
        assert_eq!(list(&disk, &reach(), &disk.at("Sylo/Moved"), 10, &LIMITS, &never).map(|listing| listing.entries.len()), Ok(0));
    }

    // Moving one out of its sync folder would bring it down, and the Recycle Bin may not keep it: a file kept off the disk, a folder holding one
    // at any depth, a folder holding one marked so and one marked so itself, neither of which is entered. Each is refused before the commit point.
    #[test]
    fn a_file_kept_off_the_disk_or_a_folder_holding_one_is_neither_moved_nor_trashed() {
        let disk = FakeDisk::new(HOME);
        disk.file("OneDrive/far.txt", b"far");
        disk.keep_away("OneDrive/far.txt");
        disk.file("OneDrive/Deep/a/b/c/far.txt", b"far");
        disk.keep_away("OneDrive/Deep/a/b/c/far.txt");
        disk.file("OneDrive/Shared/Online/a.txt", b"far");
        disk.keep_away("OneDrive/Shared/Online");
        disk.file("OneDrive/Cloud/a.txt", b"far");
        disk.keep_away("OneDrive/Cloud");
        disk.folder("Documents");
        for (path, to) in [
            ("OneDrive/far.txt", "Documents/far.txt"),
            ("OneDrive/Deep", "Documents/Deep"),
            ("OneDrive/Shared", "Documents/Shared"),
            ("OneDrive/Cloud", "Documents/Cloud"),
        ] {
            assert_eq!(move_at(&disk, path, to, &halt), Err(No::NotDownloaded), "{path}");
            assert_eq!(trash_at(&disk, path, &halt), Err(No::NotDownloaded), "{path}");
        }
        let opened = disk.opened();
        assert!(opened.iter().all(|(_, how)| matches!(how, Open::Facts | Open::Contents)), "{opened:?}");
        assert!(!opened.iter().any(|(path, how)| *how == Open::Contents && (path.contains("Online") || path.contains("Cloud"))), "{opened:?}");
        assert!(there(&disk, "OneDrive/Deep/a/b/c/far.txt") && there(&disk, "OneDrive/Cloud/a.txt") && disk.binned().is_empty());
    }

    // A folder holding one the walk may not enter can't be seen whole: a dot folder (a repository's `.git`, a vault's `.obsidian`), one marked
    // hidden or system, the host's own and one no path could name. Neither it nor anything in it is opened.
    #[test]
    fn a_folder_holding_one_the_walk_may_not_enter_is_neither_moved_nor_trashed() {
        let own = Reach::new(String::from(HOME), vec![format!("{HOME}/Projects/Keep/My Sylo")]);
        let disk = FakeDisk::new(HOME);
        disk.folder("Documents");
        let kept = [
            "Projects/Site/.git",
            "Projects/Vault/.obsidian",
            "Projects/Hidden/Inner",
            "Projects/System/Inner",
            "Projects/Keep/My Sylo",
            "Projects/Odd/trimmed.",
        ];
        for folder in kept {
            disk.file(&format!("{folder}/a.txt"), b"x");
        }
        disk.hide("Projects/Hidden/Inner");
        disk.mark_system("Projects/System/Inner");
        disk.forget_opened();
        for folder in ["Site", "Vault", "Hidden", "System", "Keep", "Odd"] {
            let (from, to) = (disk.at(&format!("Projects/{folder}")), disk.at(&format!("Documents/{folder}")));
            assert_eq!(move_item(&disk, &own, &from, &to, &halt), Err(No::Unchangeable), "{folder}");
            assert_eq!(trash(&disk, &own, &from, &halt), Err(No::Unchangeable), "{folder}");
        }
        assert!(kept.iter().all(|folder| !opened_in(&disk, folder)), "{:?}", disk.opened());
        // A dot file, or a file marked hidden and system as a customized folder's `desktop.ini` is, goes with its folder: only folders are entered.
        disk.file("Projects/Plain/.gitignore", b"x");
        disk.file("Projects/Plain/desktop.ini", b"x");
        disk.hide("Projects/Plain/desktop.ini");
        disk.mark_system("Projects/Plain/desktop.ini");
        disk.file("Projects/Plain/trimmed.", b"x");
        assert_eq!(move_item(&disk, &own, &disk.at("Projects/Plain"), &disk.at("Documents/Plain"), &go), Ok(()));
        assert!(there(&disk, "Documents/Plain/desktop.ini") && there(&disk, "Documents/Plain/.gitignore"));
        assert_eq!(trash(&disk, &own, &disk.at("Documents/Plain"), &go), Ok(()));
        assert_eq!(disk.binned(), [disk.at("Documents/Plain")]);
    }

    #[test]
    fn a_walk_past_any_of_its_limits_does_not_see_the_folder_whole() {
        let disk = FakeDisk::new(HOME);
        disk.file("Top/a/b/x.txt", b"x");
        disk.file("Top/y.txt", b"x");
        assert_eq!(holds_at(&disk, "Top", &Walk { depth: 1, ..ROOMY }), Holds::NotWhole);
        assert_eq!(holds_at(&disk, "Top", &Walk { depth: 2, ..ROOMY }), Holds::Clear);
        // Four entries in all, `a`, `y.txt`, `b` and `x.txt`: each folder's `.` and `..` are none of them.
        assert_eq!(holds_at(&disk, "Top", &Walk { entries: 4, ..ROOMY }), Holds::Clear);
        assert_eq!(holds_at(&disk, "Top", &Walk { entries: 3, ..ROOMY }), Holds::NotWhole);
        assert_eq!(holds_at(&disk, "Top", &Walk { time: Duration::ZERO, ..ROOMY }), Holds::NotWhole);
        // Out of time once a slow folder below was opened, before its entries are read.
        disk.before(Open::Contents, "Top/a", |_| std::thread::sleep(Duration::from_millis(30)));
        assert_eq!(holds_at(&disk, "Top", &Walk { time: Duration::from_millis(10), ..ROOMY }), Holds::NotWhole);
        assert_eq!(holds_at(&disk, "Top", &ROOMY), Holds::Clear);
    }

    #[test]
    fn a_folder_is_moved_or_trashed_only_when_its_walk_goes_no_deeper_than_twelve_folders() {
        let disk = FakeDisk::new(HOME);
        let twelve = (1..=12).map(|level| format!("d{level}")).collect::<Vec<_>>().join("/");
        disk.file(&format!("Sylo/Deep/{twelve}/a.txt"), b"x");
        disk.folder(&format!("Sylo/Deep/{twelve}/d13"));
        disk.folder("Documents");
        assert_eq!(move_at(&disk, "Sylo/Deep", "Documents/Deep", &go), Err(No::Unchangeable));
        assert_eq!(trash_at(&disk, "Sylo/Deep", &go), Err(No::Unchangeable));
        disk.remove(&format!("Sylo/Deep/{twelve}/d13"));
        assert_eq!(move_at(&disk, "Sylo/Deep", "Documents/Deep", &go), Ok(()));
        assert_eq!(trash_at(&disk, "Documents/Deep", &go), Ok(()));
        assert_eq!(disk.binned(), [disk.at("Documents/Deep")]);
    }

    #[test]
    fn the_walk_goes_as_far_as_the_device_host_spec_says() {
        const SPEC: &str = include_str!("../../../../../docs/specs/device-host/v1.md");
        let paragraph = SPEC.split("\n\n").find(|paragraph| paragraph.contains("Before a folder is moved or trashed")).expect("the paragraph on the walk");
        let words = paragraph.split_whitespace().collect::<Vec<_>>().join(" ");
        let limits = format!("at most {} folders deep, through at most {} entries and for at most {} seconds", WALK.depth, WALK.entries, WALK.time.as_secs());
        assert!(words.contains(&limits), "{limits}");
        assert_eq!(WALK.time.subsec_nanos(), 0);
    }

    // Kept off the disk ranks above can't be seen whole, so the walk goes on past a folder it may not enter or can't open, and past one too deep.
    #[test]
    fn something_kept_off_the_disk_past_a_folder_the_walk_cant_enter_is_still_found() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Projects/Site/.git/objects");
        disk.file("Projects/Site/src/far.txt", b"far");
        disk.keep_away("Projects/Site/src/far.txt");
        disk.folder("Documents");
        assert_eq!(move_at(&disk, "Projects/Site", "Documents/Site", &halt), Err(No::NotDownloaded));
        assert_eq!(trash_at(&disk, "Projects/Site", &halt), Err(No::NotDownloaded));
        disk.file("Notes/A Hidden/a.txt", b"x");
        disk.hide("Notes/A Hidden");
        disk.folder("Notes/B Gone");
        disk.before(Open::Contents, "Notes/B Gone", |disk| disk.remove("Notes/B Gone"));
        disk.folder("Notes/C Deep/deeper");
        disk.file("Notes/D Far/far.txt", b"far");
        disk.keep_away("Notes/D Far/far.txt");
        assert_eq!(holds_at(&disk, "Notes", &Walk { depth: 1, ..ROOMY }), Holds::Away);
    }

    // A link in a folder goes with it as a link, wherever it leads (into AppData here, where a file is kept off the disk): it is not entered.
    #[test]
    fn a_link_in_a_folder_goes_with_it_as_a_link_and_is_not_entered() {
        let disk = FakeDisk::new(HOME);
        disk.file("AppData/Roaming/far.txt", b"far");
        disk.keep_away("AppData/Roaming/far.txt");
        disk.folder("Documents");
        disk.file("Sylo/Notes/a.txt", b"x");
        disk.link("Sylo/Notes/roaming", r"C:\Users\ana\AppData\Roaming");
        disk.link("Sylo/Notes/docs", r"C:\Users\ana\Documents");
        disk.folder("Projects");
        disk.forget_opened();
        assert_eq!(move_at(&disk, "Sylo/Notes", "Projects/Notes", &go), Ok(()));
        assert_eq!(trash_at(&disk, "Projects/Notes", &halt), Err(No::Stopped(Stop::Cancelled)));
        let opened = disk.opened();
        assert!(!opened_in(&disk, "AppData") && !opened_in(&disk, "Documents"), "{opened:?}");
        assert!(!opened.iter().any(|(path, how)| *how == Open::Contents && (path.ends_with("/roaming") || path.ends_with("/docs"))), "{opened:?}");
        assert!(is_link(&disk, "Projects/Notes/roaming") && is_link(&disk, "Projects/Notes/docs"));
        assert_eq!(trash_at(&disk, "Projects/Notes", &go), Ok(()));
        assert_eq!(disk.binned(), [disk.at("Projects/Notes")]);
        assert!(there(&disk, "AppData/Roaming/far.txt") && there(&disk, "Documents"));
    }

    #[test]
    fn the_walk_opens_each_folder_for_its_entries_and_no_file() {
        let disk = FakeDisk::new(HOME);
        let files = ["Sylo/Trips/plan.txt", "Sylo/Trips/Rome/day1.txt", "Sylo/Trips/Rome/Food/list.txt", "Sylo/Trips/.gitignore"].map(|file| disk.at(file));
        for file in &files {
            disk.file(file, b"x");
        }
        disk.folder("Documents");
        disk.forget_opened();
        assert_eq!(holds_at(&disk, "Sylo/Trips", &ROOMY), Holds::Clear);
        let contents: Vec<String> = disk.opened().into_iter().filter(|(_, how)| *how == Open::Contents).map(|(path, _)| path).collect();
        assert_eq!(contents, [disk.at("Sylo/Trips"), disk.at("Sylo/Trips/Rome"), disk.at("Sylo/Trips/Rome/Food")]);
        assert!(disk.opened().iter().all(|(path, how)| matches!(how, Open::Facts | Open::Contents) && !files.contains(path)));
        // Moved, the item is opened to move it and its new folder to bring it in, and nothing else is.
        disk.forget_opened();
        assert_eq!(move_at(&disk, "Sylo/Trips", "Documents/Trips", &go), Ok(()));
        let opened = disk.opened();
        let only = |(path, how): &(String, Open)| match how {
            Open::Facts | Open::Contents => !files.contains(path),
            Open::Into => *path == disk.at("Documents"),
            Open::Move => *path == disk.at("Sylo/Trips"),
            Open::Data => false,
        };
        assert!(opened.iter().all(only), "{opened:?}");
        assert!(opened.contains(&(disk.at("Documents"), Open::Into)) && opened.contains(&(disk.at("Sylo/Trips"), Open::Move)));
    }

    // The folder is opened for its entries through a handle that is the folder judged, and each one below only while it is still that folder by
    // that name and no link: one swapped for a link (into AppData here, to a file kept off the disk) or gone is not seen, so not all is.
    #[test]
    fn a_folder_swapped_or_gone_while_it_is_walked_is_not_seen_whole() {
        let fresh = || {
            let disk = FakeDisk::new(HOME);
            disk.file("Sylo/Notes/Sub/a.txt", b"x");
            disk.file("AppData/Notes/far.txt", b"far");
            disk.keep_away("AppData/Notes/far.txt");
            disk
        };
        for folder in ["Sylo/Notes", "Sylo/Notes/Sub"] {
            let disk = fresh();
            disk.before(Open::Contents, folder, move |disk| disk.link(folder, r"C:\Users\ana\AppData\Notes"));
            assert_eq!(holds_at(&disk, "Sylo/Notes", &ROOMY), Holds::NotWhole, "{folder}");
            assert!(!opened_in(&disk, "AppData"), "{folder}");
            let disk = fresh();
            disk.before(Open::Contents, folder, move |disk| disk.remove(folder));
            assert_eq!(holds_at(&disk, "Sylo/Notes", &ROOMY), Holds::NotWhole, "{folder}");
        }
        // Marked as kept off the disk once its folder was listed: its own handle says so, before its entries are read.
        let disk = fresh();
        disk.before(Open::Contents, "Sylo/Notes/Sub", |disk| disk.keep_away("Sylo/Notes/Sub"));
        assert_eq!(holds_at(&disk, "Sylo/Notes", &ROOMY), Holds::Away);
        let disk = fresh();
        disk.before(Open::Contents, "Sylo/Notes", |disk| disk.link("Sylo/Notes", r"C:\Users\ana\AppData\Notes"));
        assert_eq!(move_at(&disk, "Sylo/Notes", "Sylo/Old", &go), Err(No::Unchangeable));
        assert!(there(&disk, "AppData/Notes/far.txt") && !there(&disk, "Sylo/Old"));
        // No folder judged: nothing there, or a file, which is not opened for entries; a folder kept off the disk isn't either.
        let disk = fresh();
        assert_eq!(holds_at(&disk, "Sylo/None", &ROOMY), Holds::NotWhole);
        assert_eq!(holds_at(&disk, "Sylo/Notes/Sub/a.txt", &ROOMY), Holds::NotWhole);
        disk.keep_away("Sylo/Notes");
        assert_eq!(holds_at(&disk, "Sylo/Notes", &ROOMY), Holds::Away);
        assert!(disk.opened().iter().all(|(_, how)| *how == Open::Facts), "{:?}", disk.opened());
    }

    // A folder whose entries the system won't give is not seen; the walk goes on past it, as past one it may not enter.
    #[test]
    fn a_folder_the_system_wont_list_is_not_seen_whole() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/Notes/Locked/a.txt", b"x");
        disk.file("Sylo/Notes/a.txt", b"x");
        disk.refuse_listing("Sylo/Notes/Locked");
        assert_eq!(holds_at(&disk, "Sylo/Notes", &ROOMY), Holds::NotWhole);
        assert_eq!(move_at(&disk, "Sylo/Notes", "Sylo/Old", &halt), Err(No::Unchangeable));
        assert_eq!(trash_at(&disk, "Sylo/Notes", &halt), Err(No::Unchangeable));
        disk.file("Sylo/Notes/Zed/far.txt", b"far");
        disk.keep_away("Sylo/Notes/Zed/far.txt");
        assert_eq!(holds_at(&disk, "Sylo/Notes", &ROOMY), Holds::Away);
    }

    #[test]
    fn a_file_or_a_folder_goes_to_the_bin_and_one_the_bin_would_delete_for_good_stays() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/old.txt", b"x");
        disk.file("Sylo/Old/a.txt", b"x");
        disk.file("Sylo/huge.bin", b"x");
        disk.bin_refuses("Sylo/huge.bin");
        disk.file("Sylo/Huge/a.txt", b"x");
        disk.bin_refuses("Sylo/Huge");
        assert_eq!(trash_at(&disk, "Sylo/old.txt", &go), Ok(()));
        assert_eq!(trash_at(&disk, "Sylo/Old", &go), Ok(()));
        for path in ["Sylo/huge.bin", "Sylo/Huge"] {
            assert_eq!(trash_at(&disk, path, &go), Err(No::NoBin), "{path}");
        }
        assert_eq!(trash_at(&disk, "Sylo/none.txt", &go), Err(No::NotFound));
        assert!(there(&disk, "Sylo/huge.bin") && there(&disk, "Sylo/Huge/a.txt") && !there(&disk, "Sylo/old.txt") && !there(&disk, "Sylo/Old/a.txt"));
        assert_eq!(disk.binned(), [disk.at("Sylo/old.txt"), disk.at("Sylo/Old")]);
    }

    // The bin takes the item only while it is the one judged and no link: one swapped just before is left where it is, as is what took its place.
    #[test]
    fn an_item_swapped_or_held_open_just_before_it_goes_to_the_bin_is_left_where_it_is() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/b.txt", b"theirs");
        disk.file("Sylo/plan.txt", b"ours");
        disk.before_recycle("Sylo/plan.txt", |disk| disk.file("Sylo/plan.txt", b"another"));
        assert_eq!(trash_at(&disk, "Sylo/plan.txt", &go), Err(No::Failed));
        assert_eq!(text_at(&disk, "Sylo/plan.txt").as_deref(), Some("another"));
        disk.before_recycle("Sylo/plan.txt", |disk| disk.link("Sylo/plan.txt", r"C:\Users\ana\Documents\b.txt"));
        assert_eq!(trash_at(&disk, "Sylo/plan.txt", &go), Err(No::Failed));
        assert!(is_link(&disk, "Sylo/plan.txt") && text_at(&disk, "Documents/b.txt").as_deref() == Some("theirs"));
        disk.file("Sylo/draft.txt", b"draft");
        disk.held_open("Sylo/draft.txt");
        assert_eq!(trash_at(&disk, "Sylo/draft.txt", &go), Err(No::Failed));
        assert!(there(&disk, "Sylo/draft.txt") && disk.binned().is_empty());
    }

    // Anything at `to`, in any letter case, as a short name, a folder or a link, is `exists`, and so is a name taken at the commit point: the rename
    // never takes the place of anything, and what has the name is left as it is.
    #[test]
    fn a_move_onto_anything_is_exists_and_what_has_the_name_is_left_as_it_is() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/a.txt", b"ours");
        disk.file("Sylo/B.TXT", b"theirs");
        disk.folder("Sylo/A long folder name");
        disk.short_name("Sylo/A long folder name", "ALONGF~1");
        disk.folder("Documents/Inside");
        disk.link("Sylo/docs", r"C:\Users\ana\Documents");
        for to in ["Sylo/b.txt", "Sylo/ALONGF~1", "Sylo/A long folder name", "Sylo/docs"] {
            assert_eq!(move_at(&disk, "Sylo/a.txt", to, &halt), Err(No::Exists), "{to}");
        }
        let taken = || {
            disk.file("Sylo/C.TXT", b"theirs");
            Ok(())
        };
        assert_eq!(move_at(&disk, "Sylo/a.txt", "Sylo/c.txt", &taken), Err(No::Exists));
        assert_eq!(text_at(&disk, "Sylo/a.txt").as_deref(), Some("ours"));
        assert_eq!((text_at(&disk, "Sylo/B.TXT").as_deref(), text_at(&disk, "Sylo/C.TXT").as_deref()), (Some("theirs"), Some("theirs")));
        assert!(is_link(&disk, "Sylo/docs") && there(&disk, "Documents/Inside"));
        // A `to` that leads to nothing, or out of reach, since it was judged is no place judged.
        disk.link("Sylo/gone", r"C:\Users\ana\Gone");
        disk.folder("AppData/Roaming");
        disk.link("Sylo/roaming", r"C:\Users\ana\AppData\Roaming");
        for to in ["Sylo/gone", "Sylo/roaming", "Sylo/roaming/a.txt"] {
            assert_eq!(move_at(&disk, "Sylo/a.txt", to, &halt), Err(No::Failed), "{to}");
        }
        assert!(there(&disk, "Sylo/a.txt"));
    }

    #[test]
    fn a_move_into_a_folder_that_isnt_there_is_not_found() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/a.txt", b"x");
        assert_eq!(move_at(&disk, "Sylo/a.txt", "Sylo/None/a.txt", &halt), Err(No::NotFound));
        assert_eq!(move_at(&disk, "Sylo/a.txt", "None/Deeper/a.txt", &halt), Err(No::NotFound));
        disk.folder("Sylo/Notes");
        disk.before(Open::Facts, "Sylo/Notes/a.txt", |disk| disk.file("Sylo/Notes", b"x"));
        assert_eq!(move_at(&disk, "Sylo/a.txt", "Sylo/Notes/a.txt", &halt), Err(No::NotFound), "made a file once the path was walked");
        disk.folder("Sylo/Old");
        disk.before(Open::Into, "Sylo/Old", |disk| disk.remove("Sylo/Old"));
        assert_eq!(move_at(&disk, "Sylo/a.txt", "Sylo/Old/a.txt", &halt), Err(No::NotFound), "gone just before it is held");
        assert!(there(&disk, "Sylo/a.txt"));
    }

    // The folder to be in is judged again on the handle held to bring the item in: a link put in its place just before (out to AppData, or to
    // another folder of the user folder) is not it, and nothing is moved through it.
    #[test]
    fn a_folder_to_be_in_swapped_for_a_link_before_it_is_held_gets_nothing_moved_into_it() {
        for leads_to in [r"C:\Users\ana\AppData\Roaming", r"C:\Users\ana\Projects"] {
            let disk = FakeDisk::new(HOME);
            disk.file("Sylo/a.txt", b"x");
            disk.folder("Sylo/Notes");
            disk.folder("AppData/Roaming");
            disk.folder("Projects");
            disk.before(Open::Into, "Sylo/Notes", move |disk| disk.link("Sylo/Notes", leads_to));
            assert_eq!(move_at(&disk, "Sylo/a.txt", "Sylo/Notes/a.txt", &go), Err(No::Failed), "{leads_to}");
            assert!(there(&disk, "Sylo/a.txt") && !there(&disk, "AppData/Roaming/a.txt") && !there(&disk, "Projects/a.txt"), "{leads_to}");
        }
    }

    #[test]
    fn a_stop_at_the_commit_point_leaves_the_disk_as_it_was_for_a_move_and_a_trash() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/plan.txt", b"ours");
        disk.file("Sylo/Notes/a.txt", b"x");
        for from in ["Sylo/plan.txt", "Sylo/Notes"] {
            assert_eq!(move_at(&disk, from, "Sylo/Moved", &halt), Err(No::Stopped(Stop::Cancelled)), "{from}");
            assert_eq!(trash_at(&disk, from, &|| Err(Stop::Paused)), Err(No::Stopped(Stop::Paused)), "{from}");
            assert!(there(&disk, from) && !there(&disk, "Sylo/Moved"), "{from}");
        }
        assert!(there(&disk, "Sylo/Notes/a.txt") && disk.binned().is_empty() && disk.made().is_empty() && disk.discarded().is_empty());
    }

    // The device-host spec's order. `files_move`, after the executor's places never moved and vaults: into itself, `runnable`, what is at `from`
    // (`not_found`, `not_downloaded`, then the walk's `not_downloaded` and `not_allowed`), anything at `to`, a folder to be in that isn't there,
    // another volume. `files_trash`, after nothing at the path and the places never trashed: `not_downloaded`, the walk's, then the bin's. All but
    // the bin's come before the commit point.
    #[test]
    fn when_two_refusals_apply_to_a_move_or_a_trash_the_first_the_spec_names_is_the_answer() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/Notes/a.txt", b"x");
        disk.file("Sylo/setup.exe", b"MZ");
        disk.file("Sylo/taken.txt", b"x");
        disk.file("Sylo/far.txt", b"far");
        disk.keep_away("Sylo/far.txt");
        disk.bin_refuses("Sylo/far.txt");
        disk.folder("Sylo/Repo/.git");
        disk.file("Sylo/Repo/src/far.txt", b"far");
        disk.keep_away("Sylo/Repo/src/far.txt");
        disk.folder("Sylo/Git/.git");
        disk.bin_refuses("Sylo/Git");
        disk.folder("Sylo/Cloud/.git");
        disk.keep_away("Sylo/Cloud");
        disk.file("Sylo/Drive/taken.txt", b"x");
        disk.other_volume("Sylo/Drive");
        let moves = [
            ("into itself over runnable", "Sylo/Notes", "Sylo/Notes/run.exe", No::Unchangeable),
            ("into itself over nothing at from", "Sylo/None", "Sylo/None/a.txt", No::Unchangeable),
            ("runnable over nothing at from", "Sylo/none.txt", "Sylo/run.exe", No::Runnable),
            ("runnable over kept off the disk and anything at to", "Sylo/far.txt", "Sylo/setup.exe", No::Runnable),
            ("nothing at from over anything at to", "Sylo/none.txt", "Sylo/taken.txt", No::NotFound),
            ("kept off the disk over anything at to", "Sylo/far.txt", "Sylo/taken.txt", No::NotDownloaded),
            ("kept off the disk over another volume", "Sylo/far.txt", "Sylo/Drive/far.txt", No::NotDownloaded),
            ("kept off the disk over the walk", "Sylo/Cloud", "Sylo/Elsewhere", No::NotDownloaded),
            ("the walk's kept off the disk over its not whole", "Sylo/Repo", "Sylo/Elsewhere", No::NotDownloaded),
            ("the walk's not whole over anything at to", "Sylo/Git", "Sylo/taken.txt", No::Unchangeable),
            ("the walk's not whole over no folder to be in", "Sylo/Git", "Sylo/None/Git", No::Unchangeable),
            ("anything at to over another volume", "Sylo/Notes", "Sylo/Drive/taken.txt", No::Exists),
            ("no folder to be in over another volume", "Sylo/Notes", "Sylo/Drive/None/Notes", No::NotFound),
        ];
        for (pair, from, to, first) in moves {
            assert_eq!(move_at(&disk, from, to, &halt), Err(first), "{pair}");
        }
        let trashes = [
            ("kept off the disk over the bin's refusal", "Sylo/far.txt", No::NotDownloaded),
            ("kept off the disk over the walk", "Sylo/Cloud", No::NotDownloaded),
            ("the walk's kept off the disk over its not whole", "Sylo/Repo", No::NotDownloaded),
            ("the walk's not whole over the bin's refusal", "Sylo/Git", No::Unchangeable),
        ];
        for (pair, path, first) in trashes {
            assert_eq!(trash_at(&disk, path, &halt), Err(first), "{pair}");
        }
        assert_eq!(trash(&disk, &reach(), HOME, &halt), Err(No::Unchangeable), "the user folder over what is kept off the disk in it");
        assert!(disk.binned().is_empty());
    }

    // NTFS moves no folder while anything inside it is held open, this process's own handles too: the walk has closed each folder it opened
    // before the item is moved or sent to the bin.
    #[test]
    fn nothing_the_walk_opened_inside_a_folder_is_still_held_when_it_moves_or_goes_to_the_bin() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/Trips/Rome/Food/list.txt", b"x");
        disk.folder("Documents");
        assert_eq!(move_at(&disk, "Sylo/Trips", "Documents/Trips", &go), Ok(()));
        assert_eq!(trash_at(&disk, "Documents/Trips", &go), Ok(()));
        let walked: Vec<String> = disk.opened().into_iter().filter(|(_, how)| *how == Open::Contents).map(|(path, _)| path).collect();
        assert!(walked.contains(&disk.at("Sylo/Trips/Rome/Food")) && walked.contains(&disk.at("Documents/Trips/Rome/Food")), "{walked:?}");
        assert_eq!(disk.binned(), [disk.at("Documents/Trips")]);
    }

    // Whatever the executor checked, the user folder itself is never trashed or moved, and nothing in it is opened to see.
    #[test]
    fn the_user_folder_itself_is_never_trashed_or_moved() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/a.txt", b"x");
        assert_eq!(trash(&disk, &reach(), HOME, &go), Err(No::Unchangeable));
        assert_eq!(move_item(&disk, &reach(), HOME, &disk.at("Documents/ana"), &go), Err(No::Unchangeable));
        assert!(disk.opened().iter().all(|(path, how)| path == HOME && *how == Open::Facts), "{:?}", disk.opened());
        assert!(disk.binned().is_empty() && there(&disk, "Documents/a.txt"));
    }

    // A vault's `.obsidian`, a file or a link as much as a folder and in any letter case, goes with no folder: a PC can't read what it holds.
    #[test]
    fn a_folder_holding_obsidian_of_any_kind_is_neither_moved_nor_trashed() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Documents/Settings");
        disk.file("Projects/File/.obsidian", b"{}");
        disk.file("Projects/Upper/Notes/.OBSIDIAN", b"{}");
        disk.link("Projects/Link/.obsidian", r"C:\Users\ana\Documents\Settings");
        disk.file("Projects/Far/.obsidian", b"{}");
        disk.keep_away("Projects/Far/.obsidian");
        for folder in ["File", "Upper", "Link"] {
            let from = format!("Projects/{folder}");
            assert_eq!(holds_at(&disk, &from, &ROOMY), Holds::NotWhole, "{folder}");
            assert_eq!(move_at(&disk, &from, &format!("Documents/{folder}"), &go), Err(No::Unchangeable), "{folder}");
            assert_eq!(trash_at(&disk, &from, &go), Err(No::Unchangeable), "{folder}");
        }
        // Kept off the disk still ranks above it.
        assert_eq!(move_at(&disk, "Projects/Far", "Documents/Far", &go), Err(No::NotDownloaded));
        assert_eq!(trash_at(&disk, "Projects/Far", &go), Err(No::NotDownloaded));
        // A name that only looks like it goes with its folder.
        disk.file("Projects/Near/obsidian", b"x");
        disk.file("Projects/Near/.obsidian.bak", b"x");
        assert_eq!(move_at(&disk, "Projects/Near", "Documents/Near", &go), Ok(()));
        assert!(disk.opened().iter().all(|(path, _)| !path.contains("/.") && !path.contains("Settings")), "{:?}", disk.opened());
        assert!(disk.binned().is_empty() && there(&disk, "Projects/File/.obsidian"));
    }

    // What one row of a table of cases does to a disk set out alike for every row.
    type Change = fn(&FakeDisk);

    fn vault_at(disk: &FakeDisk, path: &str) -> bool {
        in_a_vault(disk, &reach(), &disk.at(path), &LIMITS)
    }

    fn contents_opened(disk: &FakeDisk) -> Vec<String> {
        disk.opened().into_iter().filter(|(_, how)| *how == Open::Contents).map(|(path, _)| path).collect()
    }

    // A vault is a folder from the user folder down to the path's own, or the path itself when it is a folder; one beside the way, or below the
    // path, is none of its own. Only the folders on the way are opened for their entries.
    #[test]
    fn a_vault_at_or_above_the_path_is_found_and_one_beside_or_below_it_is_not() {
        let fresh = |vault: &str| {
            let disk = FakeDisk::new(HOME);
            disk.folder("Sylo/Notes/Deep");
            disk.folder("Documents");
            disk.folder(vault);
            disk
        };
        let found = [
            ("in the user folder", ".obsidian", "Sylo/plan.md"),
            ("in the path's own folder", "Sylo/Notes/.obsidian", "Sylo/Notes/plan.md"),
            ("one folder above its own", "Sylo/Notes/.obsidian", "Sylo/Notes/Deep/plan.md"),
            ("two folders above its own", "Sylo/.obsidian", "Sylo/Notes/Deep/plan.md"),
            ("three folders above its own", ".obsidian", "Sylo/Notes/Deep/plan.md"),
            ("above a part that isn't there", "Sylo/Notes/Deep/.obsidian", "Sylo/Notes/Deep/New/plan.md"),
            ("at the path itself, a folder", "Sylo/Notes/Deep/.obsidian", "Sylo/Notes/Deep"),
        ];
        for (case, vault, path) in found {
            assert!(vault_at(&fresh(vault), path), "{case}");
        }
        assert!(in_a_vault(&fresh(".obsidian"), &reach(), HOME, &LIMITS), "the user folder itself");
        let not = [
            ("beside the path's own folder", "Documents/.obsidian", "Sylo/Notes/plan.md"),
            ("beside it in a folder on the way", "Sylo/Other/.obsidian", "Sylo/Notes/plan.md"),
            ("below the path's own folder", "Sylo/Notes/Deep/.obsidian", "Sylo/Notes/plan.md"),
            ("below the path, a folder", "Sylo/Notes/Deep/.obsidian", "Sylo/Notes"),
        ];
        for (case, vault, path) in not {
            assert!(!vault_at(&fresh(vault), path), "{case}");
        }
        assert!(!in_a_vault(&fresh("Sylo/.obsidian"), &reach(), HOME, &LIMITS), "below the user folder itself");
        let disk = fresh("Documents/.obsidian");
        disk.forget_opened();
        assert!(!vault_at(&disk, "Sylo/Notes/Deep/plan.md"));
        let way = vec![String::from(HOME), disk.at("Sylo"), disk.at("Sylo/Notes"), disk.at("Sylo/Notes/Deep")];
        assert_eq!(contents_opened(&disk), way);
        disk.forget_opened();
        assert!(!vault_at(&disk, "Sylo/Notes/Deep"));
        assert_eq!(contents_opened(&disk), way, "the path itself, a folder, is listed too");
    }

    // A file at the path is opened for its facts alone, as entries of a file are its bytes, and one kept off the disk is not brought down.
    #[test]
    fn a_file_at_the_path_holds_no_vault_and_is_opened_for_its_facts_alone() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/plan.md", b"x");
        disk.file("Sylo/far.md", b"far");
        disk.keep_away("Sylo/far.md");
        disk.forget_opened();
        for path in ["Sylo/plan.md", "Sylo/far.md", "Sylo/new.md"] {
            assert!(!vault_at(&disk, path), "{path}");
        }
        let sylo = disk.at("Sylo");
        let opened = disk.opened();
        assert!(opened.iter().all(|(path, how)| *how == Open::Facts || (*how == Open::Contents && (path == HOME || *path == sylo))), "{opened:?}");
    }

    // An entry named `.obsidian` of any kind makes a vault, compared as the disk compares names, and nothing in it or where it leads is opened.
    #[test]
    fn an_obsidian_entry_of_any_kind_in_any_case_makes_a_vault_and_nothing_in_it_is_opened() {
        let kinds: [(&str, Change); 5] = [
            ("a folder", |disk| disk.file("Sylo/Vault/.obsidian/plugins/x/main.js", b"x")),
            ("in capitals", |disk| disk.folder("Sylo/Vault/.OBSIDIAN/plugins")),
            ("with a long s", |disk| disk.folder("Sylo/Vault/.ob\u{17f}idian")),
            ("a file", |disk| disk.file("Sylo/Vault/.obsidian", b"{}")),
            ("a link", |disk| disk.link("Sylo/Vault/.obsidian", r"C:\Users\ana\Documents\Settings")),
        ];
        for (kind, make) in kinds {
            let disk = FakeDisk::new(HOME);
            disk.folder("Sylo/Vault/Notes");
            disk.folder("Documents/Settings");
            make(&disk);
            disk.forget_opened();
            for path in ["Sylo/Vault", "Sylo/Vault/plan.md", "Sylo/Vault/Notes/plan.md", "Sylo/Vault/Notes/New/plan.md", "Sylo/Vault/.obsidian/app.json"] {
                assert!(vault_at(&disk, path), "{kind} {path}");
            }
            let opened = disk.opened();
            assert!(opened.iter().all(|(path, _)| !path.contains("/.") && !path.contains("Settings")), "{kind} {opened:?}");
        }
        let disk = FakeDisk::new(HOME);
        for name in ["obsidian", ".obsidian.bak", ".obsidia", "Obsidian Vault"] {
            disk.folder(&format!("Sylo/{name}"));
        }
        assert!(!vault_at(&disk, "Sylo/plan.md"), "names that only look like it");
    }

    // A folder on the way that can't be listed whole counts as a vault: its listing refused, it won't open, or it was swapped for a link, moved,
    // hidden or marked system since the path was judged; so does a path whose own facts won't come, or that became a link.
    #[test]
    fn a_folder_on_the_way_that_cant_be_listed_whole_counts_as_a_vault() {
        let changes: [(&str, &str, Change); 9] = [
            ("the user folder won't list", "Sylo/Notes/b.md", |disk| disk.refuse_listing(HOME)),
            ("a folder won't list", "Sylo/Notes/b.md", |disk| disk.refuse_listing("Sylo/Notes")),
            ("a folder won't open", "Sylo/Notes/b.md", |disk| disk.before(Open::Contents, "Sylo/Notes", |disk| disk.link("Sylo", "Sylo"))),
            ("swapped for a link", "Sylo/Notes/b.md", |disk| {
                disk.before(Open::Contents, "Sylo/Notes", |disk| disk.link("Sylo/Notes", r"C:\Users\ana\Projects"))
            }),
            ("moved, a link left on the way", "Sylo/Notes/b.md", |disk| {
                disk.before(Open::Contents, "Sylo/Notes", |disk| {
                    disk.rename("Sylo", "Projects/Sylo");
                    disk.link("Sylo", r"C:\Users\ana\Projects\Sylo");
                });
            }),
            ("hidden since", "Sylo/Notes/b.md", |disk| disk.before(Open::Contents, "Sylo/Notes", |disk| disk.hide("Sylo/Notes"))),
            ("marked system since", "Sylo/Notes/b.md", |disk| disk.before(Open::Contents, "Sylo/Notes", |disk| disk.mark_system("Sylo/Notes"))),
            ("the path's facts won't come", "Sylo/Notes/b.md", |disk| disk.before(Open::Facts, "Sylo/Notes/b.md", |disk| disk.link("Sylo", "Sylo"))),
            ("the path a link since", "Sylo/Notes", |disk| disk.before(Open::Facts, "Sylo/Notes", |disk| disk.link("Sylo/Notes", r"C:\Users\ana\Projects"))),
        ];
        for (case, path, change) in changes {
            let disk = FakeDisk::new(HOME);
            disk.file("Sylo/Notes/a.md", b"x");
            disk.folder("Projects");
            assert!(!vault_at(&disk, path), "{case}: no vault before the change");
            change(&disk);
            assert!(vault_at(&disk, path), "{case}");
        }
        // A user folder the disk doesn't hold can't be listed either.
        let gone = FakeDisk::new(HOME);
        gone.remove(HOME);
        assert!(in_a_vault(&gone, &reach(), &format!("{HOME}/Sylo/plan.md"), &LIMITS));
    }

    // Each folder on the way is looked through up to the most entries a listing looks at, `.` and `..` none of them; one with more counts as one.
    #[test]
    fn a_folder_on_the_way_with_more_entries_than_are_looked_through_counts_as_a_vault() {
        let disk = FakeDisk::new(HOME);
        for path in ["Sylo/a.md", "Sylo/b.md", "Sylo/c.md", "Documents", "Music"] {
            disk.file(path, b"x");
        }
        let three = Limits { scanned: 3, ..LIMITS };
        let vault = |path: &str| in_a_vault(&disk, &reach(), &disk.at(path), &three);
        assert!(!vault("Sylo/new.md"), "three in each folder are all looked at");
        disk.file("Sylo/d.md", b"x");
        assert!(vault("Sylo/new.md"), "four in the path's own folder");
        disk.remove("Sylo/d.md");
        disk.folder("Videos");
        assert!(vault("Sylo/new.md"), "four in the user folder");
    }

    // A part of the path that isn't there holds no vault, nor does anything below it, which is not opened; one above it still counts.
    #[test]
    fn a_part_of_the_path_that_isnt_there_holds_no_vault_and_nothing_below_it_is_opened() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Sylo");
        disk.folder("Documents/.obsidian");
        disk.forget_opened();
        assert!(!vault_at(&disk, "Sylo/New/Deeper/plan.md"));
        assert!(!vault_at(&disk, "Sylo/New"));
        assert!(!vault_at(&disk, "New/plan.md"));
        let opened = disk.opened();
        assert!(opened.iter().all(|(path, _)| !path.contains("Deeper") && !path.contains("Documents")), "{opened:?}");
        disk.folder("Sylo/.obsidian");
        assert!(vault_at(&disk, "Sylo/New/Deeper/plan.md"));
    }

    // Nothing is opened for a path kept out, nor one not judged in the user folder (another drive, beside the user folder, the home in another
    // letter case), and each counts as one: nothing is written or moved there anyway.
    #[test]
    fn a_path_kept_out_counts_as_in_a_vault_and_nothing_is_opened_for_it() {
        let disk = FakeDisk::new(HOME);
        disk.file("AppData/Roaming/a.md", b"x");
        disk.file("Sylo/.env", b"x");
        disk.file("Sylo/home/door", b"x");
        disk.forget_opened();
        for path in [
            "AppData/Roaming/a.md",
            "Sylo/.env",
            "Sylo/.obsidian/app.json",
            "Sylo/home/door",
            "/D:/Notes/a.md",
            "/C:/Users/a.md",
            "/C:/Windows/notes.md",
            "/C:/USERS/ANA/Sylo/a.md",
        ] {
            assert!(vault_at(&disk, path), "{path}");
        }
        assert_eq!(disk.opened(), []);
    }

    fn facts_for(disk: &FakeDisk, op: &str, arguments: &Value) -> PolicyFacts {
        policy_facts(disk, &reach(), ops::find(op).expect("an op"), &args(arguments))
    }

    // `exists` (rule 26.7) is anything at all at `files_write`'s path, read on the disk: a folder, a file kept off it (opened for its facts alone),
    // a link to nothing put there since it was judged. A call with no path counts as one, so a replace is held, not let through; no other op has it.
    #[test]
    fn a_write_onto_anything_there_or_with_no_path_has_the_fact_exists_and_no_other_op_does() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/plan.txt", b"x");
        disk.folder("Documents/Trips");
        disk.file("OneDrive/far.txt", b"far");
        disk.keep_away("OneDrive/far.txt");
        disk.link("Sylo/docs", r"C:\Users\ana\Documents");
        disk.forget_opened();
        let write = |path: &str| facts_for(&disk, "files_write", &json!({"path": path, "text": "x"}));
        for path in ["~/Documents/plan.txt", "~/documents/PLAN.TXT", "~/Documents/Trips", "~/OneDrive/far.txt", "~/Sylo/docs/plan.txt", "~"] {
            assert!(write(path).exists, "{path}");
        }
        assert!(disk.opened().iter().all(|(_, how)| *how == Open::Facts), "{:?}", disk.opened());
        assert_eq!(write("~/Documents/new.txt"), PolicyFacts { paths: vec![disk.at("Documents/new.txt")], exists: false, script: false });
        for path in ["~/AppData/x.txt", "~/.ssh/config", "/D:/x.txt", "~/Sylo/home/door"] {
            let none = write(path);
            assert!(none.paths.is_empty() && none.exists, "{path}");
        }
        // Not there when it was judged, a link to nothing by the time it is looked at again.
        disk.before(Open::Facts, "Documents/late.txt", |disk| {
            disk.before(Open::Facts, "Documents/late.txt", |disk| disk.link("Documents/late.txt", r"C:\Users\ana\Gone"));
        });
        let late = write("~/Documents/late.txt");
        assert!(late.exists && late.paths == [disk.at("Documents/late.txt")], "{late:?}");
        let others = [
            ("files_folder", json!({"path": "~/Documents/Trips"})),
            ("files_trash", json!({"path": "~/Documents/plan.txt"})),
            ("files_trash", json!({"path": "~/AppData/x.txt"})),
            ("files_read", json!({"path": "~/Documents/plan.txt"})),
            ("files_move", json!({"from": "~/Documents/plan.txt", "to": "~/Documents/Trips/plan.txt"})),
            ("files_move", json!({"from": "~/Documents/plan.txt", "to": "~/Documents/Trips"})),
        ];
        for (op, arguments) in others {
            assert!(!facts_for(&disk, op, &arguments).exists, "{op} {arguments}");
        }
    }

    // `script` (rule 26.9) is read by a move's walk: a folder holding `.obsidian` at any depth, of any kind, or else not seen whole, one kept off
    // the disk (not entered), a `from` that can't be walked to. A file, a plain folder, nothing there and other ops have none; no dot folder is opened.
    #[test]
    fn a_move_of_a_folder_the_walk_cant_see_whole_has_the_fact_script_and_a_file_or_a_plain_folder_has_not() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Projects/Vault/Notes/Daily/.obsidian/plugins");
        disk.file("Projects/Settings/.obsidian", b"{}");
        disk.folder("Projects/Site/.git/objects");
        let thirteen = (1..=13).map(|level| format!("d{level}")).collect::<Vec<_>>().join("/");
        disk.folder(&format!("Projects/Deep/{thirteen}"));
        disk.folder("Projects/Cloud/Notes");
        disk.keep_away("Projects/Cloud");
        disk.file("Projects/Plain/Notes/plan.md", b"x");
        disk.file("Projects/Plain/.gitignore", b"x");
        disk.file("Projects/plan.md", b"x");
        disk.file("Projects/far.md", b"far");
        disk.keep_away("Projects/far.md");
        disk.folder("Documents");
        let moved = |from: &str| facts_for(&disk, "files_move", &json!({"from": format!("~/Projects/{from}"), "to": "~/Documents/Moved"}));
        for from in ["Vault", "Settings", "Site", "Deep", "Cloud"] {
            let facts = moved(from);
            assert!(facts.script && !facts.exists && facts.paths == [disk.at(&format!("Projects/{from}")), disk.at("Documents/Moved")], "{from}");
        }
        for from in ["Plain", "Plain/Notes", "plan.md", "far.md", "None"] {
            assert!(!moved(from).script, "{from}");
        }
        let opened = disk.opened();
        assert!(opened.iter().all(|(path, how)| matches!(how, Open::Facts | Open::Contents) && !path.contains("/.")), "{opened:?}");
        assert!(!contents_opened(&disk).iter().any(|path| path.contains("Cloud")), "{opened:?}");
        // No path, kept out or out of reach, counts as one; so does a `from` swapped for a link once it was judged, to a plain folder here.
        for (from, to) in [("~/AppData/Local", "~/Documents/Local"), ("~/Projects/Plain", "~/AppData/Plain"), ("/D:/Plain", "~/Documents/Plain")] {
            let none = facts_for(&disk, "files_move", &json!({"from": from, "to": to}));
            assert!(none.paths.is_empty() && none.script, "{from} {to}");
        }
        disk.before(Open::Facts, "Documents/Moved", |disk| disk.link("Projects/Plain", r"C:\Users\ana\Documents"));
        assert!(moved("Plain").script);
        for op in ["files_write", "files_trash", "files_folder", "files_list"] {
            assert!(!facts_for(&disk, op, &json!({"path": "~/Projects/Vault", "folder": "~/Projects/Vault", "text": "x"})).script, "{op}");
        }
    }

    // `~/Sylo` walked: the folder there by the disk's own name, where a link there leads when that is a folder, and with nothing there the path
    // it would be made at.
    #[test]
    fn the_sylo_folder_is_the_folder_there_or_where_a_link_there_leads_and_with_nothing_there_where_it_would_be_made() {
        let disk = FakeDisk::new(HOME);
        assert_eq!(sylo_folder(&disk, &reach()), Ok(disk.at("Sylo")), "nothing there yet");
        disk.folder("sylo/Notes");
        assert_eq!(sylo_folder(&disk, &reach()), Ok(disk.at("sylo")), "by the disk's own name");
        disk.remove("sylo");
        disk.folder("Documents/Notes");
        disk.link("Sylo", r"C:\Users\ana\Documents");
        assert_eq!(sylo_folder(&disk, &reach()), Ok(disk.at("Documents")));
        disk.link("Sylo", r"..\ana\Documents\Notes");
        assert_eq!(sylo_folder(&disk, &reach()), Ok(disk.at("Documents/Notes")));
        assert!(disk.opened().iter().all(|(_, how)| *how == Open::Facts), "{:?}", disk.opened());
    }

    // Kept out (marked hidden or system, a link out of reach or to a hidden place) is `Protected`; anything else there but a folder, or a disk
    // that won't say, is `Unavailable`.
    #[test]
    fn a_sylo_folder_kept_out_is_protected_and_anything_but_a_folder_is_unavailable() {
        let cases: [(&str, Change, SyloFolder); 9] = [
            ("hidden", |disk| disk.hide("Sylo"), SyloFolder::Protected),
            ("marked system", |disk| disk.mark_system("Sylo"), SyloFolder::Protected),
            ("a link into AppData", |disk| disk.link("Sylo", r"C:\Users\ana\AppData\Roaming"), SyloFolder::Protected),
            ("a link to another drive", |disk| disk.link("Sylo", r"D:\Sylo"), SyloFolder::Protected),
            ("a link to a hidden folder", |disk| disk.link("Sylo", r"C:\Users\ana\Private"), SyloFolder::Protected),
            ("a file", |disk| disk.file("Sylo", b"x"), SyloFolder::Unavailable),
            ("a link to nothing", |disk| disk.link("Sylo", r"C:\Users\ana\Gone"), SyloFolder::Unavailable),
            ("a link to a file", |disk| disk.link("Sylo", r"C:\Users\ana\Documents\plan.txt"), SyloFolder::Unavailable),
            ("a link to itself", |disk| disk.link("Sylo", "Sylo"), SyloFolder::Unavailable),
        ];
        for (case, make, answer) in cases {
            let disk = FakeDisk::new(HOME);
            disk.folder("Sylo/Notes");
            disk.folder("AppData/Roaming");
            disk.folder("/D:/Sylo");
            disk.folder("Private");
            disk.hide("Private");
            disk.file("Documents/plan.txt", b"x");
            make(&disk);
            assert_eq!(sylo_folder(&disk, &reach()), Err(answer), "{case}");
        }
        let gone = FakeDisk::new(HOME);
        gone.remove(HOME);
        assert_eq!(sylo_folder(&gone, &reach()), Err(SyloFolder::Unavailable), "a user folder the disk doesn't hold");
    }

    // A disk that only reads, giving none of the methods that change things: the user folder, always there.
    struct ReadingDisk;

    #[derive(Debug)]
    struct ReadingHeld;

    impl Held for ReadingHeld {
        fn facts(&self) -> io::Result<Facts> {
            Ok(Facts { folder: true, link: false, hidden: false, system: false, away: false, read_only: false, names: 1, size: 0, changed: None, written: 0 })
        }

        fn identity(&self) -> io::Result<Identity> {
            Ok(Identity { volume: 1, file: 1 })
        }

        fn canonical(&self) -> io::Result<String> {
            Ok(String::from(HOME))
        }

        fn leads_to(&self) -> io::Result<String> {
            Err(io::ErrorKind::InvalidInput.into())
        }

        fn more(&mut self) -> io::Result<Option<Vec<Record>>> {
            Ok(None)
        }

        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            Ok(0)
        }
    }

    impl Disk for ReadingDisk {
        type Held = ReadingHeld;

        fn open(&self, _: &str, _: Open) -> io::Result<ReadingHeld> {
            Ok(ReadingHeld)
        }
    }

    #[test]
    fn a_disk_that_only_reads_answers_unsupported_to_every_change_and_moves_nothing_to_the_bin() {
        let kind = |result: io::Result<()>| result.map_err(|error| error.kind());
        let unsupported = Err(io::ErrorKind::Unsupported);
        let disk = ReadingDisk;
        assert!(matches!(place_of(&disk, &reach(), HOME), Place::There(path, _) if path == HOME), "it reads as it did");
        let into = disk.open(HOME, Open::Into).expect("opened");
        for new in [New::File, New::Folder] {
            assert_eq!(kind(into.create("a.txt", new).map(|_| ())), unsupported, "{new:?}");
        }
        let mut item = disk.open(&format!("{HOME}/a.txt"), Open::Move).expect("opened");
        assert_eq!(kind(item.write(b"x")), unsupported);
        for replace in [Replace::Never, Replace::File] {
            assert_eq!(kind(item.rename(&into, "b.txt", replace)), unsupported, "{replace:?}");
        }
        assert_eq!(kind(item.discard()), unsupported);
        assert_eq!(disk.recycle(&format!("{HOME}/a.txt"), Identity { volume: 1, file: 1 }), Err(Unrecycled::Failed));
    }

    #[test]
    fn text_is_utf8_without_a_mark_or_a_nul() {
        assert_eq!(text_of(b"\xEF\xBB\xBFhello").as_deref(), Some("hello"));
        assert_eq!(text_of(b"").as_deref(), Some(""));
        assert_eq!(text_of(b"a\0b"), None);
        assert_eq!(text_of(b"\xff\xfeh\0i\0"), None, "UTF-16 is not read as text");
    }

    fn held(disk: &FakeDisk, path: &str, max: u64) -> Result<HeldBytes<FakeHeld>, No> {
        bytes_of(disk, &reach(), &disk.at(path), max)
    }

    fn no_data(disk: &FakeDisk) -> bool {
        disk.opened().iter().all(|(_, how)| *how != Open::Data)
    }

    // The answer for `path`, with no data handle opened to give it.
    fn refused_early(disk: &FakeDisk, path: &str, max: u64) -> Option<No> {
        disk.forget_opened();
        let answer = held(disk, path, max).err();
        assert!(no_data(disk), "{path}: {:?}", disk.opened());
        answer
    }

    fn whole(file: &mut HeldBytes<FakeHeld>) -> Vec<u8> {
        let mut bytes = vec![0; usize::try_from(file.version().size).expect("small")];
        file.read_at(0, &mut bytes).expect("read");
        bytes
    }

    #[test]
    fn bytes_of_opens_nothing_under_a_place_that_is_kept_out() {
        let disk = FakeDisk::new(HOME);
        for path in [
            "AppData/Local/x",
            ".ssh/id_ed25519",
            "/D:/x.txt",
            "Sylo/home/door",
            "Documents/hidden.txt",
            "Documents/prod.env",
            "Documents/_netrc",
            "Documents/mail.pst",
            "Documents/x.OST",
        ] {
            disk.file(path, b"secret");
        }
        disk.hide("Documents/hidden.txt");
        disk.link("Sylo/cat.png", r"C:\Users\ana\AppData\Local\x");
        let cases = [
            ("AppData/Local/x", "/AppData"),
            ("appdata/LOCAL/x", "/AppData"),
            (".ssh/id_ed25519", "/.ssh"),
            ("/D:/x.txt", "/D:"),
            ("Sylo/home/door", "Sylo/home"),
            ("Sylo/cat.png", "/AppData"),
            ("Documents/hidden.txt", ""),
            ("Documents/prod.env", ""),
            ("Documents/PROD.ENV", ""),
            ("Documents/_netrc", ""),
            ("Documents/mail.pst", ""),
            ("Documents/x.OST", ""),
        ];
        for (path, under) in cases {
            assert_eq!(refused_early(&disk, path, 100), Some(No::KeptOut), "{path}");
            assert!(disk.opened().iter().all(|(opened, _)| under.is_empty() || !opened.contains(under)), "{path}: {:?}", disk.opened());
        }
        disk.file("Documents/environment.txt", b"fine");
        assert!(held(&disk, "Documents/environment.txt", 100).is_ok(), "a name that only holds env is not kept");
    }

    #[test]
    fn bytes_of_answers_a_missing_place_a_folder_and_a_path_that_leads_nowhere() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Documents/Notes");
        disk.folder("Documents/x.env");
        disk.file("Documents/plan.txt", b"x");
        disk.link("Documents/gone", r"C:\Users\ana\Gone");
        let cases = [
            ("Documents/missing.txt", No::NotFound),
            ("Documents/Notes/missing.txt", No::NotFound),
            ("Documents/Notes", No::NotAFile),
            ("Documents/x.env", No::NotAFile),
            ("Documents/gone", No::NotAFile),
            ("Documents/plan.txt/b", No::NotAFile),
        ];
        for (path, answer) in cases {
            assert_eq!(refused_early(&disk, path, 100), Some(answer), "{path}");
        }
    }

    #[test]
    fn bytes_of_refuses_away_hard_links_too_large_and_empty_before_a_data_handle_is_opened_and_in_the_specs_order() {
        let disk = FakeDisk::new(HOME);
        for (path, bytes) in [
            ("Documents/away.txt", &b"hello"[..]),
            ("Documents/.env", b"hello"),
            ("Documents/linked.txt", b"hello"),
            ("Documents/away-linked.txt", b"hello"),
            ("Documents/big-linked.txt", b"hello"),
            ("Documents/empty-linked.txt", b""),
            ("Documents/big.txt", b"hello"),
            ("Documents/empty.txt", b""),
        ] {
            disk.file(path, bytes);
        }
        disk.keep_away("Documents/away.txt");
        disk.keep_away("Documents/.env");
        disk.hard_link("Documents/linked.txt");
        disk.keep_away("Documents/away-linked.txt");
        disk.hard_link("Documents/away-linked.txt");
        disk.hard_link("Documents/big-linked.txt");
        disk.hard_link("Documents/empty-linked.txt");
        let cases = [
            ("Documents/away.txt", 5, No::NotDownloaded),
            ("Documents/.env", 5, No::KeptOut),
            ("Documents/linked.txt", 5, No::OtherNames),
            ("Documents/away-linked.txt", 5, No::NotDownloaded),
            ("Documents/big-linked.txt", 4, No::OtherNames),
            ("Documents/empty-linked.txt", 4, No::OtherNames),
            ("Documents/big.txt", 4, No::TooLarge),
            ("Documents/empty.txt", 4, No::Failed),
        ];
        for (path, max, answer) in cases {
            assert_eq!(refused_early(&disk, path, max), Some(answer), "{path}");
        }
    }

    #[test]
    fn bytes_of_holds_a_file_of_exactly_max_and_refuses_one_byte_more() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/edge.bin", &[7; 8]);
        disk.file("Documents/over.bin", &[7; 9]);
        let edge = held(&disk, "Documents/edge.bin", 8).expect("exactly max is held");
        assert_eq!(edge.version().size, 8);
        assert_eq!(refused_early(&disk, "Documents/over.bin", 8), Some(No::TooLarge));
    }

    #[test]
    fn a_held_file_reads_any_part_at_any_offset_and_again_and_nothing_past_its_end() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/a.txt", b"0123456789");
        let mut file = held(&disk, "Documents/a.txt", 100).expect("held");
        assert_eq!(file.path(), disk.at("Documents/a.txt"));
        assert_eq!(file.version().size, 10);
        assert_eq!(whole(&mut file), b"0123456789");
        let mut part = [0_u8; 4];
        file.read_at(3, &mut part).expect("part");
        assert_eq!(&part, b"3456");
        file.read_at(0, &mut part).expect("an older part again");
        assert_eq!(&part, b"0123");
        file.read_at(6, &mut part).expect("the last part");
        assert_eq!(&part, b"6789");
        file.read_at(10, &mut []).expect("nothing at the end");
        assert_eq!(file.read_at(7, &mut part), Err(No::Failed), "a range past the end");
        assert_eq!(file.read_at(u64::MAX, &mut part), Err(No::Failed), "an offset that overflows");
    }

    #[test]
    fn bytes_of_gives_the_path_by_the_names_the_disk_holds_and_opens_that_one() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/Notes/Plan.txt", b"x");
        disk.file("Long folder name/a.txt", b"x");
        disk.short_name("Long folder name", "LONGFO~1");
        for (given, real) in [
            ("/c:/USERS/ANA/Documents/Notes/Plan.txt", "Documents/Notes/Plan.txt"),
            ("~/documents/NOTES/plan.TXT", "Documents/Notes/Plan.txt"),
            ("~/LONGFO~1/a.txt", "Long folder name/a.txt"),
        ] {
            disk.forget_opened();
            let text = pc_paths::of_argument(given, HOME).expect("a path");
            let file = bytes_of(&disk, &reach(), &text, 10).expect("held");
            assert_eq!(file.path(), disk.at(real), "{given}");
            assert!(disk.opened().contains(&(disk.at(real), Open::Data)), "{given}: {:?}", disk.opened());
            assert!(disk.opened().iter().all(|(path, how)| *how != Open::Data || *path == disk.at(real)), "{given}: {:?}", disk.opened());
        }
    }

    #[test]
    fn a_file_swapped_for_another_before_the_data_open_is_not_held() {
        let swaps: [(&str, Change); 3] = [
            ("another file", |disk| disk.file("Documents/a.txt", b"HELLO")),
            ("a link to one", |disk| disk.link("Documents/a.txt", r"C:\Users\ana\Documents\other.txt")),
            ("a folder", |disk| {
                disk.remove("Documents/a.txt");
                disk.folder("Documents/a.txt");
            }),
        ];
        for (case, swap) in swaps {
            let disk = FakeDisk::new(HOME);
            disk.file("Documents/a.txt", b"hello");
            disk.file("Documents/other.txt", b"hello");
            disk.before(Open::Data, &disk.at("Documents/a.txt"), swap);
            assert_eq!(held(&disk, "Documents/a.txt", 100).err(), Some(No::Failed), "{case}");
        }
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/a.txt", b"hello");
        disk.before(Open::Data, &disk.at("Documents/a.txt"), |disk| disk.remove("Documents/a.txt"));
        assert_eq!(held(&disk, "Documents/a.txt", 100).err(), Some(No::NotFound), "taken away before the data open");
    }

    #[test]
    fn a_folder_on_the_way_swapped_for_a_link_before_the_data_open_is_not_held() {
        let disk = FakeDisk::new(HOME);
        disk.file("Sylo/Notes/a.txt", b"hello");
        disk.file("Projects/a.txt", b"hello");
        disk.before(Open::Data, &disk.at("Sylo/Notes/a.txt"), |disk| disk.link("Sylo/Notes", r"C:\Users\ana\Projects"));
        assert_eq!(held(&disk, "Sylo/Notes/a.txt", 100).err(), Some(No::Failed));
    }

    #[test]
    fn a_file_another_program_does_not_share_for_reading_is_failed() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/a.txt", b"hello");
        disk.lock_reading("Documents/a.txt");
        assert_eq!(held(&disk, "Documents/a.txt", 100).err(), Some(No::Failed));
        assert!(disk.opened().contains(&(disk.at("Documents/a.txt"), Open::Data)), "the data open was tried and refused");
    }

    #[test]
    fn a_held_file_is_failed_once_it_changes_or_goes_away_and_is_not_read_when_it_already_has() {
        let changes: [(&str, Change); 4] = [
            ("rewritten, same size", |disk| disk.rewrite("Documents/a.txt", b"HELLO")),
            ("rewritten, longer", |disk| disk.rewrite("Documents/a.txt", b"hello world")),
            ("touched", |disk| disk.touch("Documents/a.txt")),
            ("kept off the disk", |disk| disk.keep_away("Documents/a.txt")),
        ];
        for (case, change) in changes {
            let disk = FakeDisk::new(HOME);
            disk.file("Documents/a.txt", b"hello");
            let mut file = held(&disk, "Documents/a.txt", 100).expect("held");
            let mut into = [0_u8; 5];
            file.read_at(0, &mut into).expect("as judged");
            let reads = disk.read().len();
            change(&disk);
            assert_eq!(file.read_at(0, &mut into), Err(No::Failed), "{case}");
            assert_eq!(disk.read().len(), reads, "{case}: nothing was read from a file that had changed");
        }
    }

    #[test]
    fn a_change_made_while_the_bytes_are_read_is_caught_after_the_read() {
        let changes: [(&str, Change); 3] = [
            ("rewritten", |disk| disk.rewrite("Documents/a.txt", b"HELLO")),
            ("touched", |disk| disk.touch("Documents/a.txt")),
            ("kept off the disk", |disk| disk.keep_away("Documents/a.txt")),
        ];
        for (case, change) in changes {
            let disk = FakeDisk::new(HOME);
            disk.file("Documents/a.txt", b"hello");
            let mut file = held(&disk, "Documents/a.txt", 100).expect("held");
            disk.while_reading("Documents/a.txt", change);
            let mut into = [0_u8; 5];
            assert_eq!(file.read_at(0, &mut into), Err(No::Failed), "{case}");
            assert_eq!(disk.read().len(), 1, "{case}: the bytes were read, and the check after them refused");
        }
    }

    #[test]
    fn a_held_file_that_is_renamed_or_taken_away_still_reads() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/a.txt", b"hello");
        let mut file = held(&disk, "Documents/a.txt", 100).expect("held");
        disk.rename("Documents/a.txt", "Moved/b.txt");
        assert_eq!(whole(&mut file), b"hello", "renamed");
        disk.remove("Moved/b.txt");
        assert_eq!(whole(&mut file), b"hello", "taken away");
    }

    // A held file whose facts and reads a test scripts, to change what the fake disk cannot change one at a time.
    #[derive(Debug)]
    struct Scripted {
        facts: Arc<Mutex<Facts>>,
        bytes: Vec<u8>,
        per_read: usize,
        stall_at: usize,
        after: Option<Facts>,
        reads: Arc<Mutex<usize>>,
    }

    impl Held for Scripted {
        fn facts(&self) -> io::Result<Facts> {
            Ok(*self.facts.lock().expect("lock"))
        }

        fn identity(&self) -> io::Result<Identity> {
            Ok(Identity { volume: 1, file: 1 })
        }

        fn canonical(&self) -> io::Result<String> {
            Ok(String::from("/C:/Users/ana/a.txt"))
        }

        fn leads_to(&self) -> io::Result<String> {
            Err(io::ErrorKind::InvalidInput.into())
        }

        fn more(&mut self) -> io::Result<Option<Vec<Record>>> {
            Ok(None)
        }

        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            Ok(0)
        }

        fn read_at(&mut self, offset: u64, into: &mut [u8]) -> io::Result<usize> {
            *self.reads.lock().expect("lock") += 1;
            let offset = usize::try_from(offset).expect("small");
            let end = self.bytes.len().min(self.stall_at);
            let count = end.saturating_sub(offset).min(self.per_read).min(into.len());
            into.get_mut(..count).unwrap_or_default().copy_from_slice(self.bytes.get(offset..offset + count).unwrap_or_default());
            if let Some(after) = self.after.take() {
                *self.facts.lock().expect("lock") = after;
            }
            Ok(count)
        }
    }

    // What one row of a table of cases does to the facts a held file reads.
    type FactsChange = fn(&mut Facts);

    type Script = (HeldBytes<Scripted>, Arc<Mutex<Facts>>, Arc<Mutex<usize>>);

    fn scripted(bytes: &[u8]) -> Script {
        let facts = Facts {
            folder: false,
            link: false,
            hidden: false,
            system: false,
            away: false,
            read_only: false,
            names: 1,
            size: bytes.len() as u64,
            changed: None,
            written: 7,
        };
        let (shared, reads) = (Arc::new(Mutex::new(facts)), Arc::new(Mutex::new(0)));
        let held =
            Scripted { facts: Arc::clone(&shared), bytes: bytes.to_vec(), per_read: usize::MAX, stall_at: usize::MAX, after: None, reads: Arc::clone(&reads) };
        let version = Version { identity: Identity { volume: 1, file: 1 }, size: facts.size, written: facts.written };
        (HeldBytes { path: String::from("/C:/Users/ana/a.txt"), held, version }, shared, reads)
    }

    #[test]
    fn a_read_that_comes_up_short_is_read_on_and_one_of_nothing_before_the_end_is_failed() {
        let (mut file, _, reads) = scripted(b"0123456789");
        file.held.per_read = 3;
        let mut into = [0_u8; 10];
        file.read_at(0, &mut into).expect("read on");
        assert_eq!(&into, b"0123456789");
        assert_eq!(*reads.lock().expect("lock"), 4, "3, 3, 3 and 1 bytes");
        let (mut file, _, _) = scripted(b"0123456789");
        file.held.stall_at = 4;
        assert_eq!(file.read_at(0, &mut into), Err(No::Failed), "the disk stopped giving bytes before the end");
    }

    #[test]
    fn no_byte_past_the_size_judged_is_handed_out_even_when_the_disk_has_more() {
        let (mut file, facts, _) = scripted(b"0123456789");
        file.version.size = 5;
        facts.lock().expect("lock").size = 5;
        file.read_at(0, &mut [0; 5]).expect("the judged size");
        assert_eq!(file.read_at(0, &mut [0; 6]), Err(No::Failed));
    }

    #[test]
    fn the_data_handle_is_judged_again_on_its_own_facts_and_the_version_is_its() {
        let changes: [(&str, Change, No); 4] = [
            ("kept off the disk", |disk| disk.keep_away("Documents/a.txt"), No::NotDownloaded),
            ("given another name", |disk| disk.hard_link("Documents/a.txt"), No::OtherNames),
            ("grown past max", |disk| disk.rewrite("Documents/a.txt", b"hello world"), No::TooLarge),
            ("emptied", |disk| disk.rewrite("Documents/a.txt", b""), No::Failed),
        ];
        for (case, change, answer) in changes {
            let disk = FakeDisk::new(HOME);
            disk.file("Documents/a.txt", b"hello");
            disk.before(Open::Data, &disk.at("Documents/a.txt"), change);
            assert_eq!(held(&disk, "Documents/a.txt", 8).err(), Some(answer), "{case}");
        }
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/a.txt", b"hello");
        disk.before(Open::Data, &disk.at("Documents/a.txt"), |disk| disk.rewrite("Documents/a.txt", b"hello!"));
        let file = held(&disk, "Documents/a.txt", 8).expect("held");
        assert_eq!(file.version().size, 6, "the size the data handle shows, not the facts handle's");
    }

    #[test]
    fn each_of_size_last_write_and_away_is_checked_before_and_after_a_read() {
        let changes: [(&str, FactsChange); 3] =
            [("size", |facts| facts.size += 1), ("last write", |facts| facts.written += 1), ("away", |facts| facts.away = true)];
        for (case, change) in changes {
            let (mut file, facts, reads) = scripted(b"hello");
            change(&mut facts.lock().expect("lock"));
            assert_eq!(file.read_at(0, &mut [0; 5]), Err(No::Failed), "{case} before");
            assert_eq!(*reads.lock().expect("lock"), 0, "{case}: nothing was read");
            let (mut file, facts, reads) = scripted(b"hello");
            let mut after = *facts.lock().expect("lock");
            change(&mut after);
            file.held.after = Some(after);
            assert_eq!(file.read_at(0, &mut [0; 5]), Err(No::Failed), "{case} after");
            assert_eq!(*reads.lock().expect("lock"), 1, "{case}: read, then refused");
        }
        let (mut file, _, _) = scripted(b"hello");
        assert_eq!(file.read_at(0, &mut [0; 5]), Ok(()), "nothing changed");
    }

    #[test]
    fn the_file_ops_of_a_disk_hold_a_file_for_its_bytes() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/a.txt", b"hello");
        let ops: &dyn FileOps<()> = &disk;
        let mut file = ops.bytes_of(&reach(), &disk.at("Documents/a.txt"), 100).expect("held");
        let mut into = [0_u8; 5];
        file.read_at(0, &mut into).expect("read");
        assert_eq!((&into, file.path(), file.version().size), (b"hello", disk.at("Documents/a.txt").as_str(), 5));
        assert_eq!(ops.bytes_of(&reach(), &disk.at(".ssh/id"), 100).err(), Some(No::KeptOut));
    }

    // What an append compares before its commit: a file's version changes with its bytes, and with its last write alone, and is read from a handle
    // on its facts, so a file kept off the disk is not brought down by it.
    #[test]
    fn a_files_version_changes_with_its_bytes_or_its_last_write_and_is_read_from_its_facts_alone() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/plan.md", b"Eggs");
        let plan = disk.at("Documents/plan.md");
        let (first, facts) = version_of(&disk, &reach(), &plan).expect("a version");
        assert_eq!((first.size, facts.size, facts.written), (4, 4, first.written));
        disk.rewrite("Documents/plan.md", b"Eggs and milk");
        let (rewritten, _) = version_of(&disk, &reach(), &plan).expect("a version");
        assert_eq!(rewritten.identity, first.identity);
        assert!(rewritten.size == 13 && rewritten.written != first.written, "{rewritten:?}");
        disk.touch("Documents/plan.md");
        let (touched, _) = version_of(&disk, &reach(), &plan).expect("a version");
        assert!(touched.size == rewritten.size && touched.written != rewritten.written, "{touched:?}");
        disk.file("Documents/far.md", b"far");
        disk.keep_away("Documents/far.md");
        assert!(version_of(&disk, &reach(), &disk.at("Documents/far.md")).is_ok_and(|(_, facts)| facts.away));
        assert!(disk.opened().iter().all(|(_, how)| *how == Open::Facts), "{:?}", disk.opened());
        assert_eq!(version_of(&disk, &reach(), &disk.at("Documents/none.md")), Err(No::NotFound));
        assert_eq!(version_of(&disk, &reach(), &disk.at("AppData/plan.md")), Err(No::Failed));
        disk.link("Documents/link.md", r"C:\Users\ana\Documents\plan.md");
        assert_eq!(version_of(&disk, &reach(), &disk.at("Documents/link.md")), Err(No::Failed), "a link");
    }

    #[test]
    fn a_disks_vault_reads_are_handed_out_on_the_same_object() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/Notes/plan.md", b"Eggs");
        disk.file("Documents/Notes/.obsidian/plugins/dataview/data.json", b"{}");
        let ops: &dyn FileOps<Stop> = &disk;
        let (vault, plan) = (disk.at("Documents/Notes"), disk.at("Documents/Notes/plan.md"));
        let everything = |_: &str| true;
        let limits = NoteLimits { entries: 100, notes: 10, depth: 4 };
        assert_eq!(ops.is_vault(&reach(), &vault), Some(true));
        assert_eq!(ops.vaults_of(&reach(), &plan, &LIMITS), Vaults { found: vec![vault.clone()], unsure: false });
        let walked = ops.notes(&reach(), &vault, &limits, &everything, &never).expect("a walk");
        assert_eq!(walked.notes.iter().map(|note| note.path.as_str()).collect::<Vec<_>>(), [plan.as_str()]);
        assert_eq!(ops.notes(&reach(), &vault, &limits, &everything, &|| Some(Stop::Paused)).map(|_| ()), Err(No::Stopped(Stop::Paused)));
        assert_eq!(ops.note_text(&reach(), &plan, 16).as_deref(), Some("Eggs"));
        assert_eq!(ops.vault_settings(&reach(), &vault, 16), Settings::Read(b"{}".to_vec()));
        assert_eq!(ops.version_of(&reach(), &plan).map(|(version, _)| version.size), Ok(4));
    }
}
