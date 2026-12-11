//! Obsidian vaults on a PC as the Obsidian ops and the files ops' guard read them (device-host spec, "Obsidian vaults" in the Windows entry), over
//! the disk `pc_files` opens one place at a time, so the sequences are tested on every system. A vault is told from folders' listings alone, its
//! notes are walked through handles as `find_by_name` walks, a note is read only while it is still the file the walk found, and of a vault's
//! `.obsidian` one file is read, for rule 88's guard alone. The links of the vaults the person chose are walked the same way, `.obsidian` listed
//! for its links and no file opened. Every limit is the caller's, so a PC holds to a Mac's.

use std::collections::VecDeque;
use std::convert::Infallible;
use std::io;

use crate::pc_files::{
    Disk, Facts, Held, Limits, No, OBSIDIAN, OnTheWay, Open, Place, Reach, Record, below, found_contents, judged, on_the_way, place_of, text_of, the_judged,
};
use crate::{paths, pc_paths};

/// The folders from a vault to its Dataview settings file, each the module's own name and never a call's. They are behind a dot segment, which
/// `place_of` keeps every call out of, so the guard goes to them by these names alone.
const SETTINGS_WAY: [&str; 3] = [OBSIDIAN, "plugins", "dataview"];
/// The one file of `.obsidian` the host reads (rule 88).
const SETTINGS_FILE: &str = "data.json";
/// A folder a walk never enters: a vault that holds a program's tree is full of them.
const NODE_MODULES: &str = "node_modules";

/// Whether the judged folder `root` holds an `.obsidian` folder, as rule 86 reads one on a PC: an entry of that name in its listing, in any letter
/// case (`pc_paths::same_name`), that is a folder and no link, read from the listing alone and never opened, hidden or not. The root is walked
/// again and listed through a handle that is the folder judged. `Some(false)` for nothing there, a file, a folder kept off the disk (which is not
/// listed) and a listing without one; `None` when the disk would not say (a place that is not the one judged, or a listing that fails).
pub fn is_vault<D: Disk>(disk: &D, reach: &Reach, root: &str) -> Option<bool> {
    let mut contents = match vault_contents::<D, Infallible>(disk, reach, root) {
        Ok(contents) => contents,
        Err(No::NotFound | No::Unchangeable | No::NotDownloaded) => return Some(false),
        Err(_) => return None,
    };
    while let Some(records) = contents.more().ok()? {
        if records.iter().any(|record| pc_paths::same_name(&record.name, OBSIDIAN) && record.folder && !record.link) {
            return Some(true);
        }
    }
    Some(false)
}

/// The vaults whose words hold for a path on a PC (rule 88), from folders' listings alone.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Vaults {
    /// Each folder from the user folder down to the path, the path too when it is a folder, whose listing holds an entry named `.obsidian` of any
    /// kind, nearest first.
    pub found: Vec<String>,
    /// A folder on the way couldn't be listed whole, or the path is kept out, so a vault may be there unfound: the words are not known.
    pub unsure: bool,
}

/// The vaults at or above the judged `path`, as `pc_files::in_a_vault` looks for them: the user folder and each folder below it on the way to
/// `path`'s own folder, and `path` itself when that is a folder there, each opened for its entries alone, one at a time, and still that folder by
/// that name, no link and not hidden or system. A folder that can't be listed whole (it won't open, isn't that folder, its listing fails or passes
/// `Limits::scanned` entries) ends the walk `unsure`, as do a user folder the disk can't find and a `path` kept out, for which nothing is opened; a
/// part of the path that isn't there holds none, nor does anything below it.
pub fn vaults_of<D: Disk>(disk: &D, reach: &Reach, path: &str, limits: &Limits) -> Vaults {
    let mut vaults = Vaults::default();
    if reach.keeps_out(path) {
        vaults.unsure = true;
        return vaults;
    }
    let home = reach.home();
    let mut names = below(path, home).peekable();
    let mut folder = home.to_owned();
    loop {
        match on_the_way(disk, &folder, limits) {
            OnTheWay::Clear => {}
            OnTheWay::Vault => vaults.found.push(folder.clone()),
            // Nothing below is opened: the folder may be a link swapped in since, which an open of a path through it would follow.
            OnTheWay::NotWhole => {
                vaults.unsure = true;
                break;
            }
            // The user folder is there for any path judged in it: one the disk can't find is a disk that moved.
            OnTheWay::Gone => {
                vaults.unsure = folder == home;
                break;
            }
        }
        let Some(name) = names.next() else { break };
        folder = format!("{folder}/{name}");
        // `path` itself, looked in only when it is a folder: a file at it holds no vault, and is not opened for entries, which on a file is reading.
        if names.peek().is_none() {
            match disk.open(&folder, Open::Facts).and_then(|held| held.facts()) {
                Ok(facts) if !facts.folder && !facts.link => break,
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => break,
                Err(_) => {
                    vaults.unsure = true;
                    break;
                }
            }
        }
    }
    vaults.found.reverse();
    vaults
}

/// How far [`notes`] walks a vault, given by the caller so a PC holds to a Mac's limits.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NoteLimits {
    /// The most entries it looks at, notes and everything else.
    pub entries: usize,
    /// The most notes it keeps.
    pub notes: usize,
    /// How many folders deep below the vault it goes.
    pub depth: usize,
}

/// A note a walk found, as its folder's listing gives it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Note {
    /// Its canonical path, by the disk's names.
    pub path: String,
    /// Its path from the vault, with `/` between folders.
    pub rel: String,
    /// Its size in bytes.
    pub size: u64,
    /// When it last changed, in seconds since 1970; 0 where the listing gives none.
    pub changed: u64,
}

/// What a walk of a vault found.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Notes {
    /// The notes, in no order.
    pub notes: Vec<Note>,
    /// More was there than the walk looks at: only the first part is here.
    pub cut: bool,
    /// Notes a sync app keeps off the disk: counted, never opened.
    pub waiting: usize,
    /// Folders a sync app keeps off the disk: counted, never entered, as listing one could have the app fetch it.
    pub waiting_folders: usize,
}

/// Every note in the judged vault `root`, the twin of a Mac's walk: the root walked again and listed through a handle that is the folder judged,
/// each folder below entered as `find_by_name` enters one, breadth first, and names, kinds, sizes and times read from the listings alone, so no
/// note is opened. Never listed nor entered: a name starting with `.`, `node_modules`, a name `pc_paths::segment_ok` refuses, an entry marked
/// hidden or system, a link (to a file or a folder), what `Reach::keeps_out` names and what `keep` refuses. A note (`.md`, any case) or a folder
/// kept off the disk is counted and never opened; past `NoteLimits` the walk is `cut`. `stopped` is asked before each folder and every 256 entries.
///
/// # Errors
/// `NotFound`, `Unchangeable` for a file, `NotDownloaded` for a vault kept off the disk, `Failed` for a place that is not the one judged, and
/// `Stopped` when `stopped` says so.
pub fn notes<D: Disk, S>(
    disk: &D,
    reach: &Reach,
    root: &str,
    limits: &NoteLimits,
    keep: &dyn Fn(&str) -> bool,
    stopped: &dyn Fn() -> Option<S>,
) -> Result<Notes, No<S>> {
    let mut first = Some(vault_contents(disk, reach, root)?);
    let mut found = Notes::default();
    let mut looked = 0_usize;
    let mut folders: VecDeque<(String, String, usize)> = VecDeque::from([(root.to_owned(), String::new(), 0)]);
    while let Some((folder, rel, depth)) = folders.pop_front() {
        if let Some(stop) = stopped() {
            return Err(No::Stopped(stop));
        }
        let opened = if depth == 0 { first.take() } else { found_contents(disk, &folder) };
        let Some(mut contents) = opened else { continue };
        // Marked so since its folder was listed: its entries are not read, as reading them could have the sync app fetch them.
        if contents.facts().is_ok_and(|facts| facts.away) {
            found.waiting_folders += 1;
            continue;
        }
        // A listing that fails ends that folder, as a Mac's walk passes over a folder it can't read.
        while let Ok(Some(records)) = contents.more() {
            for record in records {
                if record.name == "." || record.name == ".." {
                    continue;
                }
                if looked.is_multiple_of(256)
                    && let Some(stop) = stopped()
                {
                    return Err(No::Stopped(stop));
                }
                looked += 1;
                if looked > limits.entries {
                    found.cut = true;
                    return Ok(found);
                }
                let path = format!("{folder}/{}", record.name);
                if left_out(&record, &path, reach, keep) {
                    continue;
                }
                let inside = if rel.is_empty() { record.name.clone() } else { format!("{rel}/{}", record.name) };
                if record.folder {
                    if record.away {
                        found.waiting_folders += 1;
                    } else if depth < limits.depth {
                        folders.push_back((path, inside, depth + 1));
                    } else {
                        found.cut = true;
                    }
                } else if is_note_name(&record.name) {
                    if record.away {
                        found.waiting += 1;
                    } else if found.notes.len() >= limits.notes {
                        found.cut = true;
                        return Ok(found);
                    } else {
                        found.notes.push(Note { path, rel: inside, size: record.size, changed: record.changed.unwrap_or(0) });
                    }
                }
            }
        }
    }
    Ok(found)
}

// The judged folder `root` walked again and opened for its entries through a handle that is that folder; one kept off the disk is not opened for
// them, as reading them could have the sync app fetch them.
fn vault_contents<D: Disk, S>(disk: &D, reach: &Reach, root: &str) -> Result<D::Held, No<S>> {
    let held = judged(disk, reach, root)?;
    let facts = held.facts().map_err(|_| No::Failed)?;
    if !facts.folder {
        return Err(No::Unchangeable);
    }
    if facts.away {
        return Err(No::NotDownloaded);
    }
    let contents = disk.open(root, Open::Contents).map_err(|_| No::Failed)?;
    match the_judged(&held, &contents, root) {
        Some(facts) if facts.away => Err(No::NotDownloaded),
        Some(facts) if facts.folder => Ok(contents),
        _ => Err(No::Failed),
    }
}

// What a walk leaves out by its listing's record alone, neither entering nor opening it: what `find_by_name` leaves out, links to files too, and
// `node_modules` and what `keep` refuses.
fn left_out(record: &Record, path: &str, reach: &Reach, keep: &dyn Fn(&str) -> bool) -> bool {
    record.name.starts_with('.')
        || pc_paths::same_name(&record.name, NODE_MODULES)
        || !pc_paths::segment_ok(&record.name)
        || record.hidden
        || record.system
        || record.link
        || reach.keeps_out(path)
        || !keep(path)
}

// A note as a Mac's walk takes one: a Markdown name in any letter case, with something before the `.md`, and not starting with `.`.
fn is_note_name(name: &str) -> bool {
    !name.starts_with('.') && name.len() > 3 && name.to_ascii_lowercase().ends_with(".md")
}

/// The text of the note at `path`, a canonical path a walk found, read for a search. Opened for its facts, it must be a file and no link, not
/// hidden or system, not kept off the disk, at most `max` bytes, and at that very path, so a folder on the way swapped for a link since is not
/// read; only then is it opened for its data without recall, through a handle that must be the same file at that path, and read. UTF-8 with or
/// without a byte-order mark and with no NUL (`pc_files::text_of`); `None` for anything else, and for a path kept out, for which nothing is opened.
pub fn note_text<D: Disk>(disk: &D, reach: &Reach, path: &str, max: u64) -> Option<String> {
    if reach.keeps_out(path) {
        return None;
    }
    let held = disk.open(path, Open::Facts).ok()?;
    if !readable(&held.facts().ok()?, max) || held.canonical().ok()? != path {
        return None;
    }
    let mut data = disk.open(path, Open::Data).ok()?;
    if !readable(&the_judged(&held, &data, path)?, max) {
        return None;
    }
    text_of(&read_most(&mut data, max)?)
}

// Whether a file's facts let its bytes be read: a file, no link, not hidden or system, on the disk, and within `max`.
const fn readable(facts: &Facts, max: u64) -> bool {
    !facts.folder && !facts.link && !facts.hidden && !facts.system && !facts.away && facts.size <= max
}

// The bytes of a file held for its data, or `None` when it holds more than `max` (it grew since its facts were read) or a read fails.
fn read_most<H: Held>(data: &mut H, max: u64) -> Option<Vec<u8>> {
    let most = max.saturating_add(1);
    let mut bytes = Vec::new();
    let mut chunk = vec![0_u8; 64 * 1024];
    while (bytes.len() as u64) < most {
        let want = usize::try_from(most - bytes.len() as u64).unwrap_or(usize::MAX).min(chunk.len());
        match data.read(chunk.get_mut(..want)?) {
            Ok(0) => break,
            Ok(read) => bytes.extend_from_slice(chunk.get(..read)?),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
    }
    (bytes.len() as u64 <= max).then_some(bytes)
}

/// What a vault's Dataview settings file gives rule 88's guard.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Settings {
    /// A name on the way to it, or the file, isn't there: it adds no words.
    Absent,
    /// It is there and can't be read as the guard reads it, so the vault's words are not known.
    Unknown,
    /// The file's bytes, for the guard alone and never shown.
    Read(Vec<u8>),
}

/// The one file of a vault's `.obsidian` the host reads, for rule 88's guard: `.obsidian/plugins/dataview/data.json`, gone to one name at a time
/// from the judged vault `vault`, each name the module's own, opened for its facts without following a link in it, and gone on from in the disk's
/// own spelling only when its handle is that name in the place reached. A name that isn't there is `Absent`. A link at any of the four names, an
/// item marked hidden or system or kept off the disk (never recalled), a folder on the way that is no folder, a file that is a folder or over
/// `max` bytes, a place not the one its name reached, and a read that fails are `Unknown`, as is a vault kept off the disk, whose names are not
/// looked up. The file is opened for its data without recall only after all that, through a handle that must still be the file reached.
pub fn settings<D: Disk>(disk: &D, reach: &Reach, vault: &str, max: u64) -> Settings {
    let Ok(held) = judged::<D, Infallible>(disk, reach, vault) else { return Settings::Unknown };
    if !held.facts().is_ok_and(|facts| facts.folder && !facts.away) {
        return Settings::Unknown;
    }
    let mut at = vault.to_owned();
    for name in SETTINGS_WAY {
        match named_in(disk, &at, name) {
            Ok((place, _, facts)) if facts.folder => at = place,
            Ok(_) => return Settings::Unknown,
            Err(settings) => return settings,
        }
    }
    let (file, held, facts) = match named_in(disk, &at, SETTINGS_FILE) {
        Ok(found) => found,
        Err(settings) => return settings,
    };
    if facts.folder || facts.size > max {
        return Settings::Unknown;
    }
    let Ok(mut data) = disk.open(&file, Open::Data) else { return Settings::Unknown };
    match the_judged(&held, &data, &file) {
        Some(facts) if !facts.folder && !facts.away && facts.size <= max => read_most(&mut data, max).map_or(Settings::Unknown, Settings::Read),
        _ => Settings::Unknown,
    }
}

// The place `name` names in the folder reached at `at`, held for its facts: `Absent` for no such name; `Unknown` for a link, an item marked hidden,
// system or kept off the disk, or a handle that is not that name there, as an open through a folder swapped for a link since gives.
fn named_in<D: Disk>(disk: &D, at: &str, name: &str) -> Result<(String, D::Held, Facts), Settings> {
    let held = match disk.open(&format!("{at}/{name}"), Open::Facts) {
        Ok(held) => held,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Err(Settings::Absent),
        Err(_) => return Err(Settings::Unknown),
    };
    let facts = held.facts().map_err(|_| Settings::Unknown)?;
    if facts.link || facts.hidden || facts.system || facts.away {
        return Err(Settings::Unknown);
    }
    let place = held.canonical().map_err(|_| Settings::Unknown)?;
    if !place.rsplit_once('/').is_some_and(|(folder, own)| folder == at && pc_paths::same_name(own, name)) {
        return Err(Settings::Unknown);
    }
    Ok((place, held, facts))
}

/// The links of the vaults the person chose, found once in a call (rule 88), the twin of a Mac's `Links`: Obsidian lists the notes of a folder a
/// vault links to as notes of the vault, and loads a plugin's code from where a link under its `.obsidian` leads. Each link is kept by its own
/// path and the real path it leads to, by the disk's names as `place_of` gives every path a files op judges, so a path is compared with them as
/// text. A vault the walk could not see whole is cut: what it left out may hold a link, so every chosen folder then counts as holding a vault
/// (`cut_holder`), with the words of each vault cut (`cut_vaults`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct VaultLinks {
    /// Each link's own path, then the real path it leads to.
    found: Vec<(String, String)>,
    /// The same for the links under a vault's `.obsidian`, an `.obsidian` that is itself a link among them.
    settings: Vec<(String, String)>,
    /// The chosen folders the walk was made for.
    roots: Vec<String>,
    /// The vaults whose walk was cut short, in the order met.
    cut: Vec<String>,
}

// A walk cut short: what it left out may hold a link.
#[derive(Debug)]
struct Cut;

/// The links of the vaults at and around the chosen folders `roots`, each vault walked once. For each root that isn't broad (the user folder, or
/// a folder holding it) or kept out, both left unopened: the vault it is (`is_vault`), else the innermost one it is inside (`vaults_of`, within
/// `limits`), never a broad one. Each is walked again from the vault as judged and entered folder by folder as [`notes`] enters one, within
/// `walk`'s entries and depth (it keeps no notes). A name starting with `.` is left out, but the vault's own `.obsidian`, entered as settings, and
/// so are the host's own folders; a folder kept off the disk is not entered. A link is opened for its facts at its own path and never followed
/// further: where it leads is walked by `place_of`, and a place there is a folder the vault links to (settings under `.obsidian`, and an
/// `.obsidian` that is a link is walked where it leads), while a place kept out, or nothing, adds nothing and nothing there is opened. A folder or
/// a link marked hidden or system, one that won't open or that no path could name, and a walk past its depth or its entries cut that vault short,
/// as does a chosen folder whose vault the disk won't tell. Nothing is opened for its data.
pub fn vault_links<D: Disk>(disk: &D, reach: &Reach, roots: &[String], limits: &Limits, walk: &NoteLimits) -> VaultLinks {
    let mut links = VaultLinks { roots: roots.to_vec(), ..VaultLinks::default() };
    let broad = |path: &str| paths::broad(path, reach.home()).is_some();
    let mut vaults: Vec<String> = Vec::new();
    for root in roots {
        if broad(root) || reach.keeps_out(root) {
            continue;
        }
        let vault = if is_vault(disk, reach, root) == Some(true) {
            Some(root.clone())
        } else {
            let around = vaults_of(disk, reach, root, limits);
            let innermost = around.found.into_iter().next().filter(|vault| !broad(vault));
            // A folder on the way that can't be listed whole may hide the vault the root is in, and so what that vault links to.
            if innermost.is_none() && around.unsure {
                links.cut_short(root);
            }
            innermost
        };
        if let Some(vault) = vault.filter(|vault| !vaults.contains(vault)) {
            vaults.push(vault);
        }
    }
    for vault in vaults {
        if links.walk_vault(disk, reach, &vault, walk).is_err() {
            links.cut_short(&vault);
        }
    }
    links
}

impl VaultLinks {
    /// Whether `path` is what a link under a vault's `.obsidian` leads to, or inside it: settings, whatever the chosen folders say. `path` is a real
    /// path as `place_of` gives it.
    pub fn in_settings(&self, path: &str) -> bool {
        self.settings.iter().any(|(_, target)| paths::within(path, target))
    }

    /// The paths a chosen vault shows `path` as: through each link that leads to it or to a folder above it, by the link's own path. Not `path`
    /// itself. `path` is a real path as `place_of` gives it, by the disk's names, so another spelling of it, or a link in it, is no way round.
    pub fn aliases(&self, path: &str) -> Vec<String> {
        let rest = |target: &str| path.get(target.len()..).unwrap_or_default().to_owned();
        self.found.iter().filter(|(_, target)| paths::within(path, target)).map(|(link, target)| format!("{link}{}", rest(target))).collect()
    }

    /// `path` first, then the paths a chosen vault shows it as: each is held to the vaults around it.
    pub fn seen_as(&self, path: &str) -> Vec<String> {
        let mut all = vec![path.to_owned()];
        all.extend(self.aliases(path));
        all
    }

    /// The folders holding the links a chosen vault shows `path` through, each once. The vaults at and above each (`vaults_of`) show `path`, and
    /// their words hold for it (rule 88): an alias is no path `vaults_of` can list through, as the link in it is entered by no walk.
    pub fn link_folders(&self, path: &str) -> Vec<String> {
        let mut folders: Vec<String> = Vec::new();
        for (link, target) in &self.found {
            if let Some((folder, _)) = link.rsplit_once('/')
                && paths::within(path, target)
                && !folders.iter().any(|held| held == folder)
            {
                folders.push(folder.to_owned());
            }
        }
        folders
    }

    /// The innermost chosen folder holding `path` while a vault's walk was cut short: `path` may then be in a vault through a link the walk left
    /// out.
    pub fn cut_holder(&self, path: &str) -> Option<&str> {
        if self.cut.is_empty() {
            return None;
        }
        self.roots.iter().filter(|root| paths::within(path, root)).max_by_key(|root| root.len()).map(String::as_str)
    }

    /// The vaults whose walk was cut short, in the order met: a path `cut_holder` gives a folder for is held to each one's own words too, read
    /// from its settings as any vault's are (rule 88).
    pub fn cut_vaults(&self) -> &[String] {
        &self.cut
    }

    fn cut_short(&mut self, vault: &str) {
        if !self.cut.iter().any(|held| held == vault) {
            self.cut.push(vault.to_owned());
        }
    }

    // The links in the judged `vault`, as `vault_links` walks one, breadth first. What it found before a cut is kept.
    fn walk_vault<D: Disk>(&mut self, disk: &D, reach: &Reach, vault: &str, walk: &NoteLimits) -> Result<(), Cut> {
        let mut first = match vault_contents::<D, Infallible>(disk, reach, vault) {
            Ok(contents) => Some(contents),
            // Gone since it was found, a file, or kept off the disk, which is not entered: it shows nothing.
            Err(No::NotFound | No::Unchangeable | No::NotDownloaded) => return Ok(()),
            Err(_) => return Err(Cut),
        };
        // The vault's own `.obsidian` reached by its name, under which every path is kept out by that dot alone.
        let mut own_settings: Option<String> = None;
        let mut looked = 0_usize;
        // Each folder with its depth below the vault and whether it is settings.
        let mut folders: VecDeque<(String, usize, bool)> = VecDeque::from([(vault.to_owned(), 0, false)]);
        while let Some((folder, depth, settings)) = folders.pop_front() {
            let mut contents = if depth == 0 { first.take() } else { found_contents(disk, &folder) }.ok_or(Cut)?;
            // Marked so since its folder was listed: its entries are not read, as reading them could have the sync app fetch them.
            if contents.facts().is_ok_and(|facts| facts.away) {
                continue;
            }
            while let Some(records) = contents.more().map_err(|_| Cut)? {
                for record in records {
                    if record.name == "." || record.name == ".." {
                        continue;
                    }
                    looked += 1;
                    if looked > walk.entries {
                        return Err(Cut);
                    }
                    let settings_root = depth == 0 && pc_paths::same_name(&record.name, OBSIDIAN);
                    // Obsidian lists no dot name but its settings, and a file that is no link leads nowhere.
                    if (record.name.starts_with('.') && !settings_root) || !(record.link || record.folder) {
                        continue;
                    }
                    if !pc_paths::segment_ok(&record.name) {
                        return Err(Cut);
                    }
                    let path = format!("{folder}/{}", record.name);
                    let in_own = settings_root || own_settings.as_deref().is_some_and(|own| paths::within(&path, own));
                    if !in_own && reach.keeps_out(&path) {
                        continue;
                    }
                    // A place the host never goes into: Obsidian may show what is in it, which the walk can't see.
                    if record.hidden || record.system {
                        return Err(Cut);
                    }
                    let settings = settings || settings_root;
                    // A link is read where it is and entered only as the vault's settings; a folder kept off the disk is not entered, as listing it
                    // could have the sync app fetch it.
                    if record.link {
                        if let Some(target) = self.link_at(disk, reach, &path, settings)?
                            && settings_root
                        {
                            folders.push_back((target, depth + 1, true));
                        }
                    } else if !record.away {
                        if depth >= walk.depth {
                            return Err(Cut);
                        }
                        if settings_root {
                            own_settings = Some(path.clone());
                        }
                        folders.push_back((path, depth + 1, settings));
                    }
                }
            }
        }
        Ok(())
    }

    // The link at `path`, as its folder's listing named it: opened for its facts alone, it must still be a link at that very path, not hidden or
    // system, and where it leads is walked by `place_of`. Kept when a place is there, which is given back when it is a folder; a target kept out,
    // or not there, is nothing. `Err` for a link that can't be read as it was listed.
    fn link_at<D: Disk>(&mut self, disk: &D, reach: &Reach, path: &str, settings: bool) -> Result<Option<String>, Cut> {
        let held = match disk.open(path, Open::Facts) {
            Ok(held) => held,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(Cut),
        };
        let facts = held.facts().map_err(|_| Cut)?;
        if !facts.link || facts.hidden || facts.system || held.canonical().map_err(|_| Cut)? != path {
            return Err(Cut);
        }
        let led = held.leads_to().map_err(|_| Cut)?;
        let Some(target) = pc_paths::of_target(&led, path) else { return Ok(None) };
        let Place::There(real, there) = place_of(disk, reach, &target) else { return Ok(None) };
        let folder = there.facts().is_ok_and(|facts| facts.folder);
        let kept = if settings { &mut self.settings } else { &mut self.found };
        kept.push((path.to_owned(), real.clone()));
        Ok(folder.then_some(real))
    }
}

#[cfg(test)]
mod tests {
    use std::io;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use super::{Note, NoteLimits, Notes, Settings, VaultLinks, Vaults, is_vault, note_text, notes, settings, vault_links, vaults_of};
    use crate::pc_files::{Disk, Facts, FileOps, Held, Identity, Limits, No, Open, Reach, Record};
    use crate::testing::{FakeDisk, FakeHeld};

    const HOME: &str = "/C:/Users/ana";
    const VAULT: &str = "Documents/Notes";

    // The person's Sylo kept in the Sylo folder, as a pick of the user folder puts it.
    fn reach() -> Reach {
        Reach::new(String::from(HOME), vec![format!("{HOME}/Sylo/home")])
    }

    // Limits small enough for files held in memory; the host's own are given by the caller the same way.
    const LIMITS: Limits = Limits { read: 1024, prefix: 64, scanned: 100_000, found: 500, depth: 12, entries: 200_000, time: Duration::from_secs(60) };
    const ROOMY: NoteLimits = NoteLimits { entries: 10_000, notes: 1_000, depth: 16 };
    /// The most of the settings file the guard reads, as the device-host spec gives it.
    const MAX_SETTINGS: u64 = 65_536;

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Stop {
        Paused,
    }

    fn never() -> Option<Stop> {
        None
    }

    fn everything(_: &str) -> bool {
        true
    }

    // What one row of a table of cases does to a disk set out alike for every row.
    type Change = fn(&FakeDisk);

    fn vault_at(disk: &FakeDisk, root: &str) -> Option<bool> {
        is_vault(disk, &reach(), &disk.at(root))
    }

    fn walk(disk: &FakeDisk, limits: &NoteLimits) -> Result<Notes, No<Stop>> {
        notes(disk, &reach(), &disk.at(VAULT), limits, &everything, &never)
    }

    fn rels(walked: &Notes) -> Vec<&str> {
        let mut rels: Vec<&str> = walked.notes.iter().map(|note| note.rel.as_str()).collect();
        rels.sort_unstable();
        rels
    }

    fn data_opened(disk: &FakeDisk) -> Vec<String> {
        disk.opened().into_iter().filter(|(_, how)| *how == Open::Data).map(|(path, _)| path).collect()
    }

    fn nothing_dotted_opened(disk: &FakeDisk) -> bool {
        disk.opened().iter().all(|(path, _)| !path.contains("/."))
    }

    #[test]
    fn an_obsidian_folder_in_any_case_and_with_any_mark_makes_a_vault_and_nothing_in_it_is_opened() {
        let makes: [(&str, Change); 7] = [
            ("a folder", |disk| disk.file("Documents/Notes/.obsidian/app.json", b"{}")),
            ("in another case", |disk| disk.folder("Documents/Notes/.Obsidian/plugins")),
            ("in capitals", |disk| disk.folder("Documents/Notes/.OBSIDIAN")),
            ("with a long s", |disk| disk.folder("Documents/Notes/.ob\u{17f}idian")),
            ("hidden", |disk| {
                disk.folder("Documents/Notes/.obsidian");
                disk.hide("Documents/Notes/.obsidian");
            }),
            ("marked system", |disk| {
                disk.folder("Documents/Notes/.obsidian");
                disk.mark_system("Documents/Notes/.obsidian");
            }),
            ("kept off the disk", |disk| {
                disk.folder("Documents/Notes/.obsidian");
                disk.keep_away("Documents/Notes/.obsidian");
            }),
        ];
        for (case, make) in makes {
            let disk = FakeDisk::new(HOME);
            disk.file("Documents/Notes/plan.md", b"plan");
            make(&disk);
            disk.forget_opened();
            assert_eq!(vault_at(&disk, VAULT), Some(true), "{case}");
            assert!(nothing_dotted_opened(&disk), "{case} {:?}", disk.opened());
        }
    }

    #[test]
    fn an_obsidian_entry_that_is_a_file_or_a_link_or_only_looks_like_one_makes_no_vault() {
        let not: [(&str, Change); 5] = [
            ("a file", |disk| disk.file("Documents/Notes/.obsidian", b"{}")),
            ("a link to a folder", |disk| disk.link("Documents/Notes/.obsidian", r"C:\Users\ana\Documents\Settings")),
            ("a link to a file", |disk| disk.file_link("Documents/Notes/.obsidian", r"C:\Users\ana\Documents\Settings\app.json")),
            ("names that only look like it", |disk| {
                for name in ["obsidian", ".obsidian.bak", ".obsidia", "Obsidian Vault"] {
                    disk.folder(&format!("Documents/Notes/{name}"));
                }
            }),
            ("none", |_| {}),
        ];
        for (case, make) in not {
            let disk = FakeDisk::new(HOME);
            disk.file("Documents/Notes/plan.md", b"plan");
            disk.file("Documents/Settings/app.json", b"{}");
            make(&disk);
            disk.forget_opened();
            assert_eq!(vault_at(&disk, VAULT), Some(false), "{case}");
            let opened = disk.opened();
            assert!(opened.iter().all(|(path, _)| !path.contains("/.") && !path.contains("Settings")), "{case} {opened:?}");
        }
    }

    // Listing a folder a sync app keeps off the disk could have the app fetch it, so it is never listed, and holds no vault until it is opened on
    // the PC.
    #[test]
    fn a_folder_kept_off_the_disk_is_no_vault_and_is_never_listed() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Documents/Notes/.obsidian");
        disk.keep_away(VAULT);
        disk.forget_opened();
        assert_eq!(vault_at(&disk, VAULT), Some(false));
        assert!(!disk.opened().iter().any(|(_, how)| *how == Open::Contents), "{:?}", disk.opened());
        let later = FakeDisk::new(HOME);
        later.folder("Documents/Notes/.obsidian");
        later.before(Open::Contents, VAULT, |disk| disk.keep_away(VAULT));
        assert_eq!(vault_at(&later, VAULT), Some(false), "marked so after it was judged");
    }

    #[test]
    fn a_root_the_disk_wont_list_as_judged_gives_no_answer_and_one_that_isnt_a_folder_is_no_vault() {
        let unknown: [(&str, &str, Change); 4] = [
            ("its listing refused", VAULT, |disk| disk.refuse_listing(VAULT)),
            ("swapped for a link once judged", VAULT, |disk| {
                disk.before(Open::Contents, VAULT, |disk| {
                    disk.rename(VAULT, "Documents/Moved");
                    disk.link(VAULT, r"C:\Users\ana\Documents\Moved");
                });
            }),
            ("a link to a vault", "Documents/Linked", |disk| disk.link("Documents/Linked", r"C:\Users\ana\Documents\Notes")),
            ("kept out", "AppData/Notes", |disk| disk.folder("AppData/Notes/.obsidian")),
        ];
        for (case, root, change) in unknown {
            let disk = FakeDisk::new(HOME);
            disk.folder("Documents/Notes/.obsidian");
            change(&disk);
            disk.forget_opened();
            assert_eq!(vault_at(&disk, root), None, "{case}");
            assert!(disk.opened().iter().all(|(path, _)| !path.contains("AppData")), "{case}: nothing kept out is opened");
        }
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/plan.md", b"plan");
        assert_eq!(vault_at(&disk, "Documents/None"), Some(false), "nothing there");
        assert_eq!(vault_at(&disk, "Documents/plan.md"), Some(false), "a file");
    }

    #[test]
    fn the_vaults_at_and_above_a_path_are_found_nearest_first() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Documents/.obsidian");
        disk.folder("Documents/Notes/.Obsidian");
        disk.file("Documents/Notes/Deep/.obsidian", b"{}");
        disk.folder("Documents/Notes/Deep/Sub");
        disk.folder("Projects/.obsidian");
        disk.folder("Documents/Notes/Deep/Sub/Below/.obsidian");
        disk.forget_opened();
        let of = |path: &str| vaults_of(&disk, &reach(), &disk.at(path), &LIMITS);
        let at = |paths: &[&str]| Vaults { found: paths.iter().map(|path| disk.at(path)).collect(), unsure: false };
        let around = ["Documents/Notes/Deep", "Documents/Notes", "Documents"];
        assert_eq!(of("Documents/Notes/Deep/Sub/plan.md"), at(&around), "of every kind, and none beside or below the way");
        assert_eq!(of("Documents/Notes/Deep/Sub/New/plan.md"), at(&around), "above a part that isn't there");
        assert_eq!(of("Documents/plan.md"), at(&["Documents"]));
        assert_eq!(of("Projects/Site/plan.md"), at(&["Projects"]));
        assert_eq!(of("Music/plan.md"), at(&[]));
        disk.folder("Documents/Notes/Deep/Sub/.obsidian");
        assert_eq!(
            of("Documents/Notes/Deep/Sub"),
            at(&["Documents/Notes/Deep/Sub", "Documents/Notes/Deep", "Documents/Notes", "Documents"]),
            "the path itself"
        );
        disk.folder(".obsidian");
        assert_eq!(of("Music/plan.md"), at(&[HOME]), "the user folder");
        assert!(nothing_dotted_opened(&disk), "{:?}", disk.opened());
    }

    // A folder on the way that can't be listed whole ends the walk: what was found above it stands, and nothing below it is opened, as a link swapped
    // in there would be followed by an open of a path through it.
    #[test]
    fn a_folder_on_the_way_that_cant_be_listed_whole_leaves_the_vaults_unsure_and_nothing_below_it_is_opened() {
        let changes: [(&str, Change); 3] = [
            ("its listing refused", |disk| disk.refuse_listing("Documents/Notes")),
            ("swapped for a link", |disk| {
                disk.before(Open::Contents, "Documents/Notes", |disk| disk.link("Documents/Notes", r"C:\Users\ana\Projects"));
            }),
            ("hidden since", |disk| disk.before(Open::Contents, "Documents/Notes", |disk| disk.hide("Documents/Notes"))),
        ];
        for (case, change) in changes {
            let disk = FakeDisk::new(HOME);
            disk.folder("Documents/.obsidian");
            disk.folder("Documents/Notes/Deep/.obsidian");
            disk.folder("Projects/Deep");
            change(&disk);
            disk.forget_opened();
            let vaults = vaults_of(&disk, &reach(), &disk.at("Documents/Notes/Deep/plan.md"), &LIMITS);
            assert_eq!(vaults, Vaults { found: vec![disk.at("Documents")], unsure: true }, "{case}");
            assert!(disk.opened().iter().all(|(path, _)| !path.contains("Deep")), "{case} {:?}", disk.opened());
        }
        let disk = FakeDisk::new(HOME);
        for path in ["Documents/a.md", "Documents/b.md", "Documents/c.md"] {
            disk.file(path, b"x");
        }
        let three = Limits { scanned: 3, ..LIMITS };
        assert!(!vaults_of(&disk, &reach(), &disk.at("Documents/new.md"), &three).unsure, "three are all looked at");
        disk.file("Documents/d.md", b"x");
        assert!(vaults_of(&disk, &reach(), &disk.at("Documents/new.md"), &three).unsure, "four are more than are looked at");
        let gone = FakeDisk::new(HOME);
        gone.remove(HOME);
        assert_eq!(vaults_of(&gone, &reach(), &format!("{HOME}/Documents/plan.md"), &LIMITS), Vaults { found: Vec::new(), unsure: true }, "no user folder");
    }

    #[test]
    fn a_path_kept_out_leaves_the_vaults_unsure_and_nothing_is_opened_for_it() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Documents/Notes/.obsidian");
        disk.forget_opened();
        for path in ["AppData/Roaming/a.md", "Documents/Notes/.obsidian/app.json", "Sylo/home/door", "/D:/Notes/a.md", "/C:/Users/a.md"] {
            assert_eq!(vaults_of(&disk, &reach(), &disk.at(path), &LIMITS), Vaults { found: Vec::new(), unsure: true }, "{path}");
        }
        assert_eq!(disk.opened(), []);
    }

    #[test]
    fn a_walk_lists_a_vaults_notes_from_the_listings_alone_and_opens_no_note() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/Notes/plan.md", b"plan");
        disk.file("Documents/Notes/Trips/Rome.MD", b"Rome!");
        disk.file("Documents/Notes/Trips/Deep/list.md", b"l");
        disk.file("Documents/Notes/photo.png", b"x");
        disk.file("Documents/Notes/notes.markdown", b"x");
        disk.file("Documents/Notes/md", b"x");
        disk.folder("Documents/Notes/Empty");
        disk.forget_opened();
        let walked = walk(&disk, &ROOMY).expect("a walk");
        let mut found = walked.notes.clone();
        found.sort_by(|a, b| a.rel.cmp(&b.rel));
        let note = |rel: &str, size: u64| Note { path: disk.at(&format!("{VAULT}/{rel}")), rel: rel.to_owned(), size, changed: 1_800_000_000 };
        assert_eq!(found, [note("Trips/Deep/list.md", 1), note("Trips/Rome.MD", 5), note("plan.md", 4)]);
        assert_eq!((walked.cut, walked.waiting, walked.waiting_folders), (false, 0, 0));
        assert_eq!(data_opened(&disk), Vec::<String>::new());
        assert_eq!(disk.read(), Vec::<String>::new());
        let listed: Vec<String> = disk.opened().into_iter().filter(|(_, how)| *how == Open::Contents).map(|(path, _)| path).collect();
        assert_eq!(listed, ["Documents/Notes", "Documents/Notes/Empty", "Documents/Notes/Trips", "Documents/Notes/Trips/Deep"].map(|path| disk.at(path)));
    }

    // Each kind a walk never shows holds a note that would be found, and nothing of it, nor anything in it, is opened: only the vault itself is,
    // walked to and listed.
    #[test]
    fn a_walk_leaves_out_every_kind_it_never_shows_and_opens_none_of_them() {
        let kinds: [(&str, Change); 15] = [
            ("a dot folder", |disk| disk.file("Documents/Notes/.trash/secret.md", b"x")),
            ("a dot note", |disk| disk.file("Documents/Notes/.secret.md", b"x")),
            ("node_modules", |disk| disk.file("Documents/Notes/node_modules/pkg/secret.md", b"x")),
            ("node_modules in another case", |disk| disk.file("Documents/Notes/Node_Modules/secret.md", b"x")),
            ("a name no path holds", |disk| disk.file("Documents/Notes/con.md", b"x")),
            ("a hidden folder", |disk| {
                disk.file("Documents/Notes/Private/secret.md", b"x");
                disk.hide("Documents/Notes/Private");
            }),
            ("a hidden note", |disk| {
                disk.file("Documents/Notes/secret.md", b"x");
                disk.hide("Documents/Notes/secret.md");
            }),
            ("a system folder", |disk| {
                disk.file("Documents/Notes/Private/secret.md", b"x");
                disk.mark_system("Documents/Notes/Private");
            }),
            ("a system note", |disk| {
                disk.file("Documents/Notes/desktop.md", b"x");
                disk.mark_system("Documents/Notes/desktop.md");
            }),
            ("a link to a folder", |disk| disk.link("Documents/Notes/Elsewhere", r"C:\Users\ana\Documents\Elsewhere")),
            ("a link to a note", |disk| disk.file_link("Documents/Notes/secret.md", r"C:\Users\ana\Documents\Elsewhere\secret.md")),
            ("a link to a folder named as a note", |disk| disk.link("Documents/Notes/secret.md", r"C:\Users\ana\Documents\Elsewhere")),
            ("a Sylo kept in the vault", |disk| disk.file("Documents/Notes/Sylo/secret.md", b"x")),
            ("a folder the person keeps from view", |disk| disk.file("Documents/Notes/Denied/secret.md", b"x")),
            ("a note the person keeps from view", |disk| disk.file("Documents/Notes/Denied.md", b"x")),
        ];
        let reach = Reach::new(String::from(HOME), vec![format!("{HOME}/Documents/Notes/Sylo")]);
        let keep = |path: &str| !path.contains("/Denied");
        let vault = format!("{HOME}/{VAULT}/");
        for (case, make) in kinds {
            let disk = FakeDisk::new(HOME);
            disk.file("Documents/Notes/plan.md", b"plan");
            disk.file("Documents/Elsewhere/secret.md", b"x");
            make(&disk);
            disk.forget_opened();
            let walked = notes(&disk, &reach, &disk.at(VAULT), &ROOMY, &keep, &never).expect(case);
            assert_eq!(rels(&walked), ["plan.md"], "{case}");
            assert_eq!((walked.cut, walked.waiting, walked.waiting_folders), (false, 0, 0), "{case}");
            let opened = disk.opened();
            assert!(opened.iter().all(|(path, _)| !path.starts_with(&vault) && !path.contains("Elsewhere")), "{case} {opened:?}");
        }
    }

    #[test]
    fn notes_and_folders_kept_off_the_disk_are_counted_and_never_opened() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/Notes/plan.md", b"plan");
        disk.file("Documents/Notes/far.md", b"far");
        disk.file("Documents/Notes/Trips/away.MD", b"away");
        disk.file("Documents/Notes/scan.pdf", b"x");
        disk.file("Documents/Notes/Cloud/inside.md", b"x");
        disk.folder("Documents/Notes/Cloud/Deeper");
        for path in ["Documents/Notes/far.md", "Documents/Notes/Trips/away.MD", "Documents/Notes/scan.pdf", "Documents/Notes/Cloud"] {
            disk.keep_away(path);
        }
        disk.forget_opened();
        let walked = walk(&disk, &ROOMY).expect("a walk");
        assert_eq!(rels(&walked), ["plan.md"]);
        assert_eq!((walked.waiting, walked.waiting_folders, walked.cut), (2, 1, false), "a file that is no note is not counted");
        let opened = disk.opened();
        assert!(opened.iter().all(|(path, _)| !path.contains("far.md") && !path.contains("away.MD") && !path.contains("Cloud")), "{opened:?}");
        assert_eq!(data_opened(&disk), Vec::<String>::new());
        // Marked so after its folder was listed: it is opened, as a walk enters a folder, and its entries are not read.
        let later = FakeDisk::new(HOME);
        later.file("Documents/Notes/Later/inside.md", b"x");
        later.before(Open::Contents, "Documents/Notes/Later", |disk| disk.keep_away("Documents/Notes/Later"));
        let walked = walk(&later, &ROOMY).expect("a walk");
        assert_eq!((rels(&walked), walked.waiting_folders), (Vec::<&str>::new(), 1));
    }

    // Six entries: `a.md`, `b.md` and `Sub` in the vault, `Deeper` and `c.md` in `Sub`, `d.md` in `Deeper`.
    #[test]
    fn a_walk_is_cut_at_each_of_its_limits() {
        let disk = FakeDisk::new(HOME);
        for path in ["Documents/Notes/a.md", "Documents/Notes/b.md", "Documents/Notes/Sub/c.md", "Documents/Notes/Sub/Deeper/d.md"] {
            disk.file(path, b"x");
        }
        let all = ["Sub/Deeper/d.md", "Sub/c.md", "a.md", "b.md"];
        let cases = [
            ("every limit met", ROOMY, &all[..], false),
            ("entries", NoteLimits { entries: 6, ..ROOMY }, &all[..], false),
            ("one entry fewer", NoteLimits { entries: 5, ..ROOMY }, &all[1..], true),
            ("notes", NoteLimits { notes: 4, ..ROOMY }, &all[..], false),
            ("one note fewer", NoteLimits { notes: 3, ..ROOMY }, &all[1..], true),
            ("depth", NoteLimits { depth: 2, ..ROOMY }, &all[..], false),
            ("one folder less deep", NoteLimits { depth: 1, ..ROOMY }, &all[1..], true),
        ];
        for (case, limits, found, cut) in cases {
            disk.forget_opened();
            let walked = walk(&disk, &limits).expect(case);
            assert_eq!((rels(&walked), walked.cut), (found.to_vec(), cut), "{case}");
        }
        disk.forget_opened();
        walk(&disk, &NoteLimits { depth: 1, ..ROOMY }).expect("a walk");
        assert!(disk.opened().iter().all(|(path, _)| !path.contains("Deeper")), "a folder past the depth is not entered");
    }

    #[test]
    fn a_walk_stops_when_the_call_says_so_before_each_folder_and_every_256_entries() {
        let stop = || Some(Stop::Paused);
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/Notes/plan.md", b"x");
        disk.file("Documents/Notes/Trips/rome.md", b"x");
        assert_eq!(notes(&disk, &reach(), &disk.at(VAULT), &ROOMY, &everything, &stop), Err(No::Stopped(Stop::Paused)));
        // Asked before the vault, at its first entry, and before `Trips`, where the third ask stops it.
        let asked = AtomicUsize::new(0);
        let third = || (asked.fetch_add(1, Ordering::Relaxed) >= 2).then_some(Stop::Paused);
        assert_eq!(notes(&disk, &reach(), &disk.at(VAULT), &ROOMY, &everything, &third), Err(No::Stopped(Stop::Paused)));
        // One folder of 300 notes: asked before it, at its first entry and at its 257th.
        let many = FakeDisk::new(HOME);
        for at in 0..300 {
            many.file(&format!("Documents/Notes/{at:03}.md"), b"x");
        }
        let asked = AtomicUsize::new(0);
        let third = || (asked.fetch_add(1, Ordering::Relaxed) >= 2).then_some(Stop::Paused);
        assert_eq!(notes(&many, &reach(), &many.at(VAULT), &ROOMY, &everything, &third), Err(No::Stopped(Stop::Paused)));
        assert_eq!(walk(&many, &ROOMY).map(|walked| walked.notes.len()), Ok(300));
    }

    #[test]
    fn a_vault_that_isnt_a_folder_there_as_judged_is_not_walked() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/plan.md", b"x");
        disk.file("Documents/Notes/plan.md", b"x");
        disk.file("AppData/Notes/plan.md", b"x");
        let at = |root: &str| notes(&disk, &reach(), &disk.at(root), &ROOMY, &everything, &never).map(|walked| rels(&walked).len());
        assert_eq!(at("AppData/Notes"), Err(No::Failed));
        assert_eq!(disk.opened(), [], "nothing kept out is opened");
        assert_eq!(at("Documents/None"), Err(No::NotFound));
        assert_eq!(at("Documents/plan.md"), Err(No::Unchangeable));
        disk.before(Open::Contents, VAULT, |disk| {
            disk.rename(VAULT, "Documents/Moved");
            disk.link(VAULT, r"C:\Users\ana\Documents\Moved");
        });
        assert_eq!(at(VAULT), Err(No::Failed), "swapped for a link once judged");
        disk.remove(VAULT);
        disk.file("Documents/Notes/plan.md", b"x");
        disk.keep_away(VAULT);
        disk.forget_opened();
        assert_eq!(at(VAULT), Err(No::NotDownloaded));
        assert!(!disk.opened().iter().any(|(_, how)| *how == Open::Contents), "kept off the disk, it is not listed");
    }

    const NOTE: &str = "Documents/Notes/Trips/rome.md";

    fn note_at(disk: &FakeDisk, path: &str, max: u64) -> Option<String> {
        note_text(disk, &reach(), &disk.at(path), max)
    }

    #[test]
    fn a_found_note_is_read_as_utf8_text_within_its_size() {
        let disk = FakeDisk::new(HOME);
        let texts: [(&str, &[u8], Option<&str>); 7] = [
            ("plan.md", b"Eggs", Some("Eggs")),
            ("bom.md", b"\xEF\xBB\xBFMilk", Some("Milk")),
            ("full.md", b"0123456789abcdef", Some("0123456789abcdef")),
            ("over.md", b"0123456789abcdefg", None),
            ("latin.md", b"caf\xE9", None),
            ("utf16.md", b"\xFF\xFEa\0", None),
            ("nul.md", b"a\0b", None),
        ];
        for (name, bytes, _) in texts {
            disk.file(&format!("{VAULT}/{name}"), bytes);
        }
        for (name, _, text) in texts {
            assert_eq!(note_at(&disk, &format!("{VAULT}/{name}"), 16).as_deref(), text, "{name}");
        }
        assert!(!data_opened(&disk).contains(&disk.at("Documents/Notes/over.md")), "over the size, it is refused from its facts");
    }

    #[test]
    fn a_note_that_is_a_link_kept_off_the_disk_marked_or_moved_is_never_opened_for_its_bytes() {
        let refused: [(&str, Change); 8] = [
            ("a link to a note", |disk| disk.file_link(NOTE, r"C:\Users\ana\Documents\Other\rome.md")),
            ("a link to a folder", |disk| disk.link(NOTE, r"C:\Users\ana\Documents\Other")),
            ("kept off the disk", |disk| disk.keep_away(NOTE)),
            ("hidden", |disk| disk.hide(NOTE)),
            ("marked system", |disk| disk.mark_system(NOTE)),
            ("a folder", |disk| {
                disk.remove(NOTE);
                disk.folder(NOTE);
            }),
            ("its folder swapped for a link", |disk| {
                disk.rename("Documents/Notes/Trips", "Documents/Moved");
                disk.link("Documents/Notes/Trips", r"C:\Users\ana\Documents\Moved");
            }),
            ("gone", |disk| disk.remove(NOTE)),
        ];
        for (case, change) in refused {
            let disk = FakeDisk::new(HOME);
            disk.file(NOTE, b"Rome");
            disk.file("Documents/Other/rome.md", b"Other");
            change(&disk);
            disk.forget_opened();
            assert_eq!(note_at(&disk, NOTE, 16), None, "{case}");
            assert_eq!(data_opened(&disk), Vec::<String>::new(), "{case}");
        }
    }

    #[test]
    fn a_note_no_longer_the_file_found_when_its_bytes_are_opened_is_not_read() {
        let refused: [(&str, Change); 3] = [
            ("held by a program that shares no reading", |disk| disk.lock_reading(NOTE)),
            ("another file put in its place", |disk| disk.before(Open::Data, NOTE, |disk| disk.file(NOTE, b"Other"))),
            ("its folder swapped for a link", |disk| {
                disk.before(Open::Data, NOTE, |disk| {
                    disk.rename("Documents/Notes/Trips", "Documents/Moved");
                    disk.link("Documents/Notes/Trips", r"C:\Users\ana\Documents\Moved");
                });
            }),
        ];
        for (case, change) in refused {
            let disk = FakeDisk::new(HOME);
            disk.file(NOTE, b"Rome");
            change(&disk);
            assert_eq!(note_at(&disk, NOTE, 16), None, "{case}");
            assert_eq!(disk.read(), Vec::<String>::new(), "{case}: no byte read");
        }
        let disk = FakeDisk::new(HOME);
        disk.file("AppData/Notes/a.md", b"x");
        disk.file("Documents/Notes/.obsidian/app.md", b"x");
        for path in ["AppData/Notes/a.md", "Documents/Notes/.obsidian/app.md"] {
            assert_eq!(note_at(&disk, path, 16), None, "{path}");
        }
        assert_eq!(disk.opened(), [], "nothing kept out is opened");
    }

    const AT_OBSIDIAN: &str = "Documents/Notes/.obsidian";
    const AT_PLUGINS: &str = "Documents/Notes/.obsidian/plugins";
    const AT_DATAVIEW: &str = "Documents/Notes/.obsidian/plugins/dataview";
    const AT_FILE: &str = "Documents/Notes/.obsidian/plugins/dataview/data.json";
    const DATAVIEW: &[u8] = br#"{"inlineJsQueryPrefix":"$>"}"#;

    // A vault with its Dataview settings in their place and the rest of `.obsidian` around them, and a copy elsewhere a link could lead to.
    fn with_settings() -> FakeDisk {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/Notes/plan.md", b"plan");
        disk.file("Documents/Notes/.obsidian/app.json", b"{}");
        disk.file("Documents/Notes/.obsidian/community-plugins.json", br#"["dataview"]"#);
        disk.file("Documents/Notes/.obsidian/plugins/dataview/main.js", b"code");
        disk.file("Documents/Notes/.obsidian/plugins/templater-obsidian/data.json", b"{}");
        disk.file(AT_FILE, DATAVIEW);
        disk.file("Documents/Elsewhere/plugins/dataview/data.json", br#"{"inlineJsQueryPrefix":"elsewhere"}"#);
        disk.forget_opened();
        disk
    }

    fn settings_of(disk: &FakeDisk) -> Settings {
        settings(disk, &reach(), &disk.at(VAULT), MAX_SETTINGS)
    }

    // Every open of a place in the vault's `.obsidian`, in any letter case, by the text asked for.
    fn under_obsidian(disk: &FakeDisk) -> Vec<(String, Open)> {
        let obsidian = disk.at(AT_OBSIDIAN).to_lowercase();
        disk.opened().into_iter().filter(|(path, _)| path.to_lowercase().starts_with(&obsidian)).collect()
    }

    // The opens of the first `facts` of the four places for their facts, and of the file for its data when `data` says so.
    fn the_way(disk: &FakeDisk, facts: usize, data: bool) -> Vec<(String, Open)> {
        let way = [AT_OBSIDIAN, AT_PLUGINS, AT_DATAVIEW, AT_FILE].map(|path| disk.at(path));
        let mut opens: Vec<(String, Open)> = way.iter().take(facts).map(|path| (path.clone(), Open::Facts)).collect();
        if data {
            opens.push((disk.at(AT_FILE), Open::Data));
        }
        opens
    }

    #[test]
    fn the_settings_file_is_read_one_name_at_a_time_and_nothing_else_in_obsidian_is_opened() {
        let disk = with_settings();
        assert_eq!(settings_of(&disk), Settings::Read(DATAVIEW.to_vec()));
        assert_eq!(under_obsidian(&disk), the_way(&disk, 4, true), "four places, the file twice");
        assert_eq!(disk.read(), [disk.at(AT_FILE)]);
        assert!(disk.opened().iter().all(|(path, _)| !path.contains("Elsewhere")));
        // The disk's own spelling is gone on from.
        disk.rename(AT_OBSIDIAN, "Documents/Notes/.Obsidian");
        disk.rename("Documents/Notes/.Obsidian/plugins", "Documents/Notes/.Obsidian/Plugins");
        disk.forget_opened();
        assert_eq!(settings_of(&disk), Settings::Read(DATAVIEW.to_vec()));
        let file = disk.at("Documents/Notes/.Obsidian/Plugins/dataview/data.json");
        let spelled = [
            (disk.at(AT_OBSIDIAN), Open::Facts),
            (disk.at("Documents/Notes/.Obsidian/plugins"), Open::Facts),
            (disk.at("Documents/Notes/.Obsidian/Plugins/dataview"), Open::Facts),
            (file.clone(), Open::Facts),
            (file, Open::Data),
        ];
        assert_eq!(under_obsidian(&disk), spelled);
    }

    #[test]
    fn a_name_that_isnt_there_on_the_way_or_at_the_file_adds_nothing() {
        for (at, path) in [AT_OBSIDIAN, AT_PLUGINS, AT_DATAVIEW, AT_FILE].into_iter().enumerate() {
            let disk = with_settings();
            disk.remove(path);
            disk.forget_opened();
            assert_eq!(settings_of(&disk), Settings::Absent, "{path}");
            assert_eq!(under_obsidian(&disk), the_way(&disk, at + 1, false), "{path}");
        }
    }

    // No link is followed on the way or at the file: the one a name holds is opened for its facts alone, and nothing past it, here or where it leads.
    #[test]
    fn a_link_at_any_of_the_four_names_leaves_the_words_unknown_and_nothing_past_it_is_opened() {
        let links: [(&str, usize, Change); 5] = [
            ("`.obsidian`", 1, |disk| disk.link(AT_OBSIDIAN, r"C:\Users\ana\Documents\Elsewhere")),
            ("`plugins`", 2, |disk| disk.link(AT_PLUGINS, r"C:\Users\ana\Documents\Elsewhere\plugins")),
            ("`dataview`", 3, |disk| disk.link(AT_DATAVIEW, r"C:\Users\ana\Documents\Elsewhere\plugins\dataview")),
            ("the file, to a file", 4, |disk| disk.file_link(AT_FILE, r"C:\Users\ana\Documents\Elsewhere\plugins\dataview\data.json")),
            ("the file, to a folder", 4, |disk| disk.link(AT_FILE, r"C:\Users\ana\Documents\Elsewhere\plugins\dataview")),
        ];
        for (case, facts, make) in links {
            let disk = with_settings();
            make(&disk);
            disk.forget_opened();
            assert_eq!(settings_of(&disk), Settings::Unknown, "{case}");
            assert_eq!(under_obsidian(&disk), the_way(&disk, facts, false), "{case}");
            assert!(disk.opened().iter().all(|(path, _)| !path.contains("Elsewhere")) && disk.read().is_empty(), "{case}");
        }
    }

    // Each row: how far the four places are opened for their facts, and whether the file is opened for its data before it is refused.
    #[test]
    fn a_settings_file_that_cant_be_read_as_it_is_leaves_the_words_unknown() {
        let rows: [(&str, usize, bool, Change); 20] = [
            ("`.obsidian` hidden", 1, false, |disk| disk.hide(AT_OBSIDIAN)),
            ("`plugins` hidden", 2, false, |disk| disk.hide(AT_PLUGINS)),
            ("`dataview` hidden", 3, false, |disk| disk.hide(AT_DATAVIEW)),
            ("the file hidden", 4, false, |disk| disk.hide(AT_FILE)),
            ("`.obsidian` marked system", 1, false, |disk| disk.mark_system(AT_OBSIDIAN)),
            ("the file marked system", 4, false, |disk| disk.mark_system(AT_FILE)),
            ("`.obsidian` kept off the disk", 1, false, |disk| disk.keep_away(AT_OBSIDIAN)),
            ("`dataview` kept off the disk", 3, false, |disk| disk.keep_away(AT_DATAVIEW)),
            ("the file kept off the disk", 4, false, |disk| disk.keep_away(AT_FILE)),
            ("`plugins` a file", 2, false, |disk| disk.file(AT_PLUGINS, b"{}")),
            ("the file a folder", 4, false, |disk| {
                disk.remove(AT_FILE);
                disk.folder(AT_FILE);
            }),
            ("the file over the size", 4, false, |disk| disk.file(AT_FILE, &[b' '; 65_537])),
            ("the file held by a program that shares no reading", 4, true, |disk| disk.lock_reading(AT_FILE)),
            ("another file put in its place", 4, true, |disk| disk.before(Open::Data, AT_FILE, |disk| disk.file(AT_FILE, b"{}"))),
            ("the file grown past the size", 4, true, |disk| disk.before(Open::Data, AT_FILE, |disk| disk.rewrite(AT_FILE, &[b' '; 65_537]))),
            ("`.obsidian` swapped for a link once reached", 2, false, |disk| {
                disk.before(Open::Facts, AT_PLUGINS, |disk| disk.link(AT_OBSIDIAN, r"C:\Users\ana\Documents\Elsewhere"));
            }),
            ("the vault kept off the disk", 0, false, |disk| disk.keep_away(VAULT)),
            ("the vault hidden", 0, false, |disk| disk.hide(VAULT)),
            ("the vault a link", 0, false, |disk| {
                disk.rename(VAULT, "Documents/Moved");
                disk.link(VAULT, r"C:\Users\ana\Documents\Moved");
            }),
            ("the vault gone", 0, false, |disk| disk.remove(VAULT)),
        ];
        for (case, facts, data, change) in rows {
            let disk = with_settings();
            change(&disk);
            disk.forget_opened();
            assert_eq!(settings_of(&disk), Settings::Unknown, "{case}");
            assert_eq!(under_obsidian(&disk), the_way(&disk, facts, data), "{case}");
            assert!(disk.read().is_empty(), "{case}: no byte read");
        }
    }

    #[test]
    fn a_settings_file_of_the_size_is_read_and_one_byte_more_is_not() {
        let disk = with_settings();
        disk.file(AT_FILE, &[b' '; 65_536]);
        assert_eq!(settings_of(&disk), Settings::Read(vec![b' '; 65_536]));
        disk.file(AT_FILE, &[b' '; 65_537]);
        disk.forget_opened();
        assert_eq!(settings_of(&disk), Settings::Unknown);
        assert_eq!(data_opened(&disk), Vec::<String>::new());
    }

    #[test]
    fn the_settings_file_is_read_within_the_size_the_device_host_spec_gives() {
        const SPEC: &str = include_str!("../../../../../docs/specs/device-host/v1.md");
        let words = SPEC.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(words.contains(&format!("a file over {MAX_SETTINGS} bytes")), "{MAX_SETTINGS}");
        assert!(words.contains(&format!("within {MAX_SETTINGS} bytes")), "{MAX_SETTINGS}");
    }

    /// The links walk's limits in each vault, as the device-host spec gives them; the caller passes them, as the host does.
    const WALK: NoteLimits = NoteLimits { entries: 40_000, notes: 5_000, depth: 16 };
    const EXT: &str = r"C:\Users\ana\Documents\Ext";

    fn links_of(disk: &FakeDisk, roots: &[&str]) -> VaultLinks {
        let roots: Vec<String> = roots.iter().map(|root| disk.at(root)).collect();
        vault_links(disk, &reach(), &roots, &LIMITS, &WALK)
    }

    fn uncut(links: &VaultLinks) -> bool {
        links.cut_vaults().is_empty()
    }

    // A chosen vault with a note and its settings, and folders beside it a link could lead to.
    fn linked() -> FakeDisk {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/Notes/plan.md", b"plan");
        disk.file("Documents/Notes/.obsidian/app.json", b"{}");
        disk.folder("Documents/Notes/.obsidian/plugins");
        disk.file("Documents/Ext/e.md", b"x");
        disk.file("Documents/External/x.md", b"x");
        disk
    }

    // However a link's target is written, the real folder it leads to, by the disk's names, is what the vault shows as its own.
    #[test]
    fn a_link_in_a_chosen_vault_shows_where_it_leads_as_the_vaults_own() {
        let targets = [
            ("a junction", r"\??\C:\Users\ana\Documents\Ext"),
            ("a symbolic link", EXT),
            ("relative to its folder", r"..\Ext"),
            ("in another letter case", r"c:\USERS\ANA\documents\EXT"),
            ("through a link to it", r"C:\Users\ana\Documents\Hop"),
        ];
        for (case, target) in targets {
            let disk = linked();
            disk.link("Documents/Hop", EXT);
            disk.link("Documents/Notes/Ext", target);
            let links = links_of(&disk, &[VAULT]);
            let (ext, shown) = (disk.at("Documents/Ext"), disk.at("Documents/Notes/Ext"));
            assert_eq!(links.aliases(&format!("{ext}/e.md")), [format!("{shown}/e.md")], "{case}");
            assert_eq!(links.aliases(&format!("{ext}/New/n.md")), [format!("{shown}/New/n.md")], "{case}: a place not made yet");
            assert_eq!(links.aliases(&ext), std::slice::from_ref(&shown), "{case}");
            assert_eq!(links.seen_as(&format!("{ext}/e.md")), [format!("{ext}/e.md"), format!("{shown}/e.md")], "{case}");
            assert_eq!(links.link_folders(&format!("{ext}/e.md")), [disk.at(VAULT)], "{case}");
            assert!(!links.in_settings(&format!("{ext}/e.md")) && uncut(&links), "{case}");
            for other in ["Documents/External/x.md", "Documents", "Documents/Notes/plan.md", "Documents/Notes/Ext/e.md"] {
                assert!(links.aliases(&disk.at(other)).is_empty() && links.link_folders(&disk.at(other)).is_empty(), "{case}: {other}");
            }
        }
        let disk = linked();
        disk.file_link("Documents/Notes/e.md", r"C:\Users\ana\Documents\Ext\e.md");
        let links = links_of(&disk, &[VAULT]);
        assert_eq!(links.aliases(&disk.at("Documents/Ext/e.md")), [disk.at("Documents/Notes/e.md")], "a link to a file shows that file");
        assert!(links.aliases(&disk.at("Documents/Ext/e.md.bak")).is_empty() && links.aliases(&disk.at("Documents/Ext")).is_empty(), "and nothing beside it");
    }

    // Obsidian loads a plugin's code from where a link under `.obsidian` leads, so that place is settings, and no note of the vault.
    #[test]
    fn a_link_under_obsidian_makes_where_it_leads_settings() {
        let disk = linked();
        disk.file("Documents/DevPlug/main.js", b"x");
        disk.file("Documents/cp.json", b"[]");
        disk.file("Documents/Notes/.obsidian/plugins/other/main.js", b"x");
        disk.link("Documents/Notes/.obsidian/plugins/devplug", r"C:\Users\ana\Documents\DevPlug");
        disk.file_link("Documents/Notes/.obsidian/community-plugins.json", r"C:\Users\ana\Documents\cp.json");
        disk.link("Documents/Notes/Ext", EXT);
        let links = links_of(&disk, &[VAULT]);
        for path in ["Documents/DevPlug", "Documents/DevPlug/main.js", "Documents/DevPlug/New/new.js", "Documents/cp.json"] {
            assert!(links.in_settings(&disk.at(path)) && links.aliases(&disk.at(path)).is_empty(), "{path}");
        }
        for path in ["Documents/DevPlugins/x.js", "Documents/cp.json.bak", "Documents/Ext/e.md", "Documents/Notes/.obsidian/plugins/other/main.js"] {
            assert!(!links.in_settings(&disk.at(path)), "{path}");
        }
        assert_eq!(links.aliases(&disk.at("Documents/Ext/e.md")), [disk.at("Documents/Notes/Ext/e.md")], "a note's link beside them");
        assert!(uncut(&links));
    }

    // A dotfile manager may keep a vault's settings elsewhere and link `.obsidian` there: Obsidian reads them through the link, and so does the walk.
    #[test]
    fn an_obsidian_that_is_a_link_is_walked_where_it_leads() {
        let disk = FakeDisk::new(HOME);
        disk.file("Documents/Notes/plan.md", b"plan");
        disk.file("Dotfiles/obsidian/app.json", b"{}");
        disk.file("Documents/DevPlug/main.js", b"x");
        disk.link("Dotfiles/obsidian/plugins/devplug", r"C:\Users\ana\Documents\DevPlug");
        disk.link("Documents/Notes/.obsidian", r"C:\Users\ana\Dotfiles\obsidian");
        let links = links_of(&disk, &[VAULT]);
        assert!(links.in_settings(&disk.at("Dotfiles/obsidian")) && links.in_settings(&disk.at("Dotfiles/obsidian/app.json")), "where it leads");
        assert!(links.in_settings(&disk.at("Documents/DevPlug/main.js")), "and where a link there leads");
        assert!(links.aliases(&disk.at("Documents/DevPlug/main.js")).is_empty() && uncut(&links));
    }

    // A target is judged as any path is: one the call's reach keeps out, or nothing, adds nothing, and nothing at or below it is opened, from a
    // vault's notes or from its settings.
    #[test]
    fn a_link_out_of_reach_or_to_nothing_adds_nothing_and_nothing_there_is_opened() {
        let targets = [
            ("into AppData", r"C:\Users\ana\AppData\Roaming\Notes", "AppData/Roaming/Notes"),
            ("into AppData by its short name", r"C:\Users\ana\APPDAT~1\Roaming\Notes", "AppData/Roaming/Notes"),
            ("onto another drive", r"D:\Notes", "/D:/Notes"),
            ("into the host's own folder", r"C:\Users\ana\Sylo\home", "Sylo/home"),
            ("to a hidden folder", r"C:\Users\ana\Documents\Private", "Documents/Private"),
            ("to nothing", r"C:\Users\ana\Documents\Gone\Deeper", "Documents/Gone/Deeper"),
        ];
        for (case, target, place) in targets {
            for link in ["Documents/Notes/Out", "Documents/Notes/.obsidian/plugins/out"] {
                let disk = linked();
                for path in ["AppData/Roaming/Notes/a.md", "/D:/Notes/a.md", "Sylo/home/door", "Documents/Private/a.md"] {
                    disk.file(path, b"x");
                }
                disk.hide("Documents/Private");
                disk.short_name("AppData", "APPDAT~1");
                disk.link(link, target);
                disk.forget_opened();
                let links = links_of(&disk, &[VAULT]);
                let place = disk.at(place);
                let inside = format!("{place}/a.md");
                assert!(links.aliases(&inside).is_empty() && !links.in_settings(&inside) && uncut(&links), "{case} at {link}");
                let opened = disk.opened();
                let below = format!("{place}/");
                assert!(opened.iter().all(|(path, how)| !path.starts_with(&below) && (*path != place || *how == Open::Facts)), "{case} at {link}: {opened:?}");
                let settings = disk.at(AT_OBSIDIAN);
                assert!(opened.iter().all(|(path, _)| !reach().keeps_out(path) || path.starts_with(&settings)), "{case} at {link}: {opened:?}");
            }
        }
    }

    // A link inside a folder a link leads to is not found: the walk never goes where a link leads, but for the vault's own settings.
    #[test]
    fn a_second_link_in_a_row_is_not_followed() {
        let disk = linked();
        disk.file("Documents/More/m.md", b"x");
        disk.link("Documents/Ext/More", r"C:\Users\ana\Documents\More");
        disk.link("Documents/Notes/Ext", EXT);
        disk.forget_opened();
        let links = links_of(&disk, &[VAULT]);
        assert!(links.aliases(&disk.at("Documents/More/m.md")).is_empty() && uncut(&links));
        assert_eq!(links.aliases(&disk.at("Documents/Ext/More")), [disk.at("Documents/Notes/Ext/More")], "the second is an entry the first shows");
        let opened = disk.opened();
        assert!(opened.iter().all(|(path, how)| !path.contains("More") && (*how != Open::Contents || !path.contains("Ext"))), "{opened:?}");
    }

    // Each row a vault the walk can't see whole, with whether `Trips` is opened for its entries before the cut: what the walk left out may hold a
    // link, so the vault is cut, and a path any chosen folder holds may then be in it.
    #[test]
    fn a_vault_the_walk_cant_see_whole_is_cut() {
        let rows: [(&str, bool, Change); 11] = [
            ("a hidden folder", false, |disk| disk.hide("Documents/Notes/Trips")),
            ("a folder marked system", false, |disk| disk.mark_system("Documents/Notes/Trips")),
            ("a hidden link", false, |disk| {
                disk.link("Documents/Notes/Out", EXT);
                disk.hide("Documents/Notes/Out");
            }),
            ("a link marked system", false, |disk| {
                disk.link("Documents/Notes/Out", EXT);
                disk.mark_system("Documents/Notes/Out");
            }),
            ("its `.obsidian` hidden", false, |disk| disk.hide(AT_OBSIDIAN)),
            ("a folder no path could name", false, |disk| disk.folder("Documents/Notes/con")),
            ("a folder whose listing fails", true, |disk| disk.refuse_listing("Documents/Notes/Trips")),
            ("a folder swapped for a link once listed", true, |disk| {
                disk.before(Open::Contents, "Documents/Notes/Trips", |disk| {
                    disk.rename("Documents/Notes/Trips", "Documents/Moved");
                    disk.link("Documents/Notes/Trips", r"C:\Users\ana\Documents\Moved");
                });
            }),
            ("a link whose folder was swapped once listed", true, |disk| {
                disk.before(Open::Facts, "Documents/Notes/Trips/Out", |disk| {
                    disk.rename("Documents/Notes/Trips", "Documents/Moved");
                    disk.link("Documents/Notes/Trips", r"C:\Users\ana\Documents\Moved");
                });
            }),
            ("a link that became a folder once listed", true, |disk| {
                disk.before(Open::Facts, "Documents/Notes/Trips/Out", |disk| {
                    disk.remove("Documents/Notes/Trips/Out");
                    disk.folder("Documents/Notes/Trips/Out");
                });
            }),
            ("the vault's own listing refused, so no vault is told", false, |disk| disk.refuse_listing(VAULT)),
        ];
        let base = || {
            let disk = linked();
            disk.file("Documents/Notes/Trips/rome.md", b"Rome");
            disk.link("Documents/Notes/Trips/Out", EXT);
            disk.folder("Sylo");
            disk
        };
        let whole = links_of(&base(), &[VAULT, "Sylo"]);
        assert!(uncut(&whole) && whole.cut_holder(&base().at("Sylo/new.md")).is_none(), "nothing cut");
        for (case, listed, change) in rows {
            let disk = base();
            change(&disk);
            disk.forget_opened();
            let links = links_of(&disk, &[VAULT, "Sylo"]);
            assert_eq!(links.cut_vaults(), [disk.at(VAULT)], "{case}");
            assert_eq!(links.cut_holder(&disk.at("Sylo/new.md")), Some(disk.at("Sylo").as_str()), "{case}");
            assert_eq!(links.cut_holder(&disk.at("Documents/Other/new.md")), None, "{case}: a path no chosen folder holds");
            assert_eq!(disk.opened().contains(&(disk.at("Documents/Notes/Trips"), Open::Contents)), listed, "{case}");
            assert_eq!(data_opened(&disk), Vec::<String>::new(), "{case}");
        }
    }

    // Sixteen folders below the vault are walked, a link in the deepest found; a folder in that one is past the walk's depth.
    #[test]
    fn a_walk_past_sixteen_folders_deep_is_cut() {
        for (levels, cut) in [(16, false), (17, true)] {
            let disk = linked();
            let names: Vec<String> = (1..=levels).map(|level| format!("d{level}")).collect();
            disk.folder(&format!("{VAULT}/{}", names.join("/")));
            let sixteenth = format!("{VAULT}/{}", names.iter().take(16).cloned().collect::<Vec<_>>().join("/"));
            disk.link(&format!("{sixteenth}/Out"), EXT);
            let links = links_of(&disk, &[VAULT]);
            assert_eq!(links.cut_vaults() == [disk.at(VAULT)], cut, "{levels} deep");
            if !cut {
                assert_eq!(links.aliases(&disk.at("Documents/Ext")), [disk.at(&format!("{sixteenth}/Out"))], "{levels} deep");
            }
        }
    }

    // A disk that lists `extra` more notes in the folder `folder` than it holds, so a walk can pass the most entries on a disk that holds a few.
    struct Crowded {
        disk: FakeDisk,
        folder: String,
        extra: usize,
    }

    #[derive(Debug)]
    struct CrowdedHeld {
        held: FakeHeld,
        extra: usize,
    }

    impl Disk for Crowded {
        type Held = CrowdedHeld;

        fn open(&self, path: &str, how: Open) -> io::Result<CrowdedHeld> {
            let extra = if how == Open::Contents && path == self.folder { self.extra } else { 0 };
            self.disk.open(path, how).map(|held| CrowdedHeld { held, extra })
        }
    }

    impl Held for CrowdedHeld {
        fn facts(&self) -> io::Result<Facts> {
            self.held.facts()
        }

        fn identity(&self) -> io::Result<Identity> {
            self.held.identity()
        }

        fn canonical(&self) -> io::Result<String> {
            self.held.canonical()
        }

        fn leads_to(&self) -> io::Result<String> {
            self.held.leads_to()
        }

        // The folder's own entries, then the extra notes, a thousand at a time.
        fn more(&mut self) -> io::Result<Option<Vec<Record>>> {
            if let Some(records) = self.held.more()? {
                return Ok(Some(records));
            }
            let count = self.extra.min(1_000);
            self.extra -= count;
            let note =
                |at: usize| Record { name: format!("{at}.md"), folder: false, link: false, hidden: false, system: false, away: false, size: 1, changed: None };
            Ok((count > 0).then(|| (0..count).map(note).collect()))
        }

        fn read(&mut self, into: &mut [u8]) -> io::Result<usize> {
            self.held.read(into)
        }
    }

    // The vault holds its `.obsidian`, which holds nothing, and the notes the disk lists beside it: 40000 entries in all are walked, 40001 are not.
    #[test]
    fn a_walk_past_40000_entries_is_cut() {
        for (extra, cut) in [(39_999, false), (40_000, true)] {
            let disk = FakeDisk::new(HOME);
            disk.folder(AT_OBSIDIAN);
            let folder = disk.at(VAULT);
            let crowded = Crowded { disk, folder: folder.clone(), extra };
            let links = vault_links(&crowded, &reach(), std::slice::from_ref(&folder), &LIMITS, &WALK);
            assert_eq!(links.cut_vaults() == [folder.clone()], cut, "{} entries", extra + 1);
        }
    }

    // Each vault has the walk's limits to itself, so a big one cut short hides no other's links; once one is cut, a path any chosen folder holds may
    // be in a vault through a link the walk left out.
    #[test]
    fn a_big_vault_cut_short_hides_no_other_vaults_links_and_makes_every_chosen_folder_hold_one() {
        let disk = FakeDisk::new(HOME);
        disk.folder("Documents/Big/.obsidian");
        for at in 0..8 {
            disk.file(&format!("Documents/Big/n{at}.md"), b"x");
        }
        disk.folder("Documents/Small/.obsidian");
        disk.file("Documents/Ext/e.md", b"x");
        disk.link("Documents/Small/Ext", EXT);
        disk.folder("Sylo/Inbox");
        let roots = ["Documents/Big", "Documents/Small", "Sylo", "Sylo/Inbox"].map(|root| disk.at(root));
        let links = vault_links(&disk, &reach(), &roots, &LIMITS, &NoteLimits { entries: 5, ..WALK });
        assert_eq!(links.cut_vaults(), [disk.at("Documents/Big")]);
        assert_eq!(links.aliases(&disk.at("Documents/Ext/e.md")), [disk.at("Documents/Small/Ext/e.md")], "the small vault's link is found");
        assert_eq!(links.cut_holder(&disk.at("Sylo/n.md")), Some(disk.at("Sylo").as_str()));
        assert_eq!(links.cut_holder(&disk.at("Sylo/Inbox/n.md")), Some(disk.at("Sylo/Inbox").as_str()), "the innermost");
        assert_eq!(links.cut_holder(&disk.at("Documents/Other/n.md")), None, "only a chosen folder");
        let whole = vault_links(&disk, &reach(), &roots, &LIMITS, &WALK);
        assert!(uncut(&whole) && whole.cut_holder(&disk.at("Sylo/n.md")).is_none(), "nothing cut");
    }

    #[test]
    fn a_folder_kept_off_the_disk_is_neither_entered_nor_cut() {
        let disk = linked();
        disk.link("Documents/Notes/Cloud/Ext", EXT);
        disk.keep_away("Documents/Notes/Cloud");
        disk.forget_opened();
        let links = links_of(&disk, &[VAULT]);
        assert!(links.aliases(&disk.at("Documents/Ext/e.md")).is_empty() && uncut(&links));
        assert!(disk.opened().iter().all(|(path, _)| !path.contains("Cloud")), "{:?}", disk.opened());
        // Marked so once its folder was listed: it is opened, as the walk enters a folder, and its entries are not read.
        let later = linked();
        later.link("Documents/Notes/Cloud/Ext", EXT);
        later.before(Open::Contents, "Documents/Notes/Cloud", |disk| disk.keep_away("Documents/Notes/Cloud"));
        let links = links_of(&later, &[VAULT]);
        assert!(links.aliases(&later.at("Documents/Ext/e.md")).is_empty() && uncut(&links));
        assert!(!later.opened().contains(&(later.at("Documents/Notes/Cloud/Ext"), Open::Facts)));
    }

    // The user folder, and a folder holding it, are broad: neither they nor a vault they would be is walked, as that would be a walk of everything.
    #[test]
    fn a_broad_root_is_not_walked() {
        let disk = linked();
        disk.folder(".obsidian");
        disk.folder("Documents/Other");
        disk.link("Ext", EXT);
        disk.forget_opened();
        for root in [HOME, "/C:/Users", "/C:"] {
            let links = links_of(&disk, &[root]);
            assert!(links.aliases(&disk.at("Documents/Ext/e.md")).is_empty() && uncut(&links), "{root}");
        }
        assert_eq!(disk.opened(), [], "nothing is opened for one");
        let links = links_of(&disk, &["Documents/Other"]);
        assert!(links.aliases(&disk.at("Documents/Ext/e.md")).is_empty() && uncut(&links), "a folder whose one vault is the user folder");
        assert!(disk.opened().iter().all(|(path, _)| *path != disk.at("Ext")), "{:?}", disk.opened());
    }

    #[test]
    fn a_root_inside_a_vault_walks_that_vault_once() {
        let disk = linked();
        disk.folder("Documents/Notes/Trips/Rome");
        disk.link("Documents/Notes/Ext", EXT);
        disk.forget_opened();
        let links = links_of(&disk, &["Documents/Notes/Trips/Rome", VAULT, "Documents/Notes/Trips"]);
        assert_eq!(links.aliases(&disk.at("Documents/Ext/e.md")), [disk.at("Documents/Notes/Ext/e.md")]);
        let link = (disk.at("Documents/Notes/Ext"), Open::Facts);
        assert_eq!(disk.opened().iter().filter(|opened| **opened == link).count(), 1, "the vault is walked once");
    }

    // As a Mac's walk, it leaves out every dot name but the vault's own `.obsidian`, and goes into `node_modules`, where a link is as any other; the
    // host's own folders, kept out of every walk, are left out and cut nothing.
    #[test]
    fn a_dot_name_and_the_hosts_own_folder_are_left_out_and_node_modules_is_not() {
        let disk = linked();
        disk.folder("Documents/DevPlug");
        disk.file("Documents/More/m.md", b"x");
        disk.link("Documents/Notes/.trash/Ext", EXT);
        disk.link("Documents/Notes/.ext", EXT);
        disk.link("Documents/Notes/Trips/.obsidian", r"C:\Users\ana\Documents\DevPlug");
        disk.link("Documents/Notes/Sylo/Ext", EXT);
        disk.link("Documents/Notes/node_modules/pkg", r"C:\Users\ana\Documents\More");
        let reach = Reach::new(String::from(HOME), vec![format!("{HOME}/Documents/Notes/Sylo")]);
        disk.forget_opened();
        let links = vault_links(&disk, &reach, &[disk.at(VAULT)], &LIMITS, &WALK);
        assert!(links.aliases(&disk.at("Documents/Ext/e.md")).is_empty() && !links.in_settings(&disk.at("Documents/DevPlug")) && uncut(&links));
        assert_eq!(links.aliases(&disk.at("Documents/More/m.md")), [disk.at("Documents/Notes/node_modules/pkg/m.md")]);
        let opened = disk.opened();
        let left_out = ["Notes/.trash", "Notes/.ext", "Trips/.obsidian", "Notes/Sylo"];
        assert!(opened.iter().all(|(path, _)| left_out.iter().all(|out| !path.contains(out))), "{opened:?}");
    }

    #[test]
    fn the_links_walk_opens_nothing_for_its_data() {
        let disk = linked();
        disk.file("Documents/DevPlug/main.js", b"x");
        disk.file("Documents/Notes/Trips/rome.md", b"Rome");
        disk.link("Documents/Notes/Ext", EXT);
        disk.file_link("Documents/Notes/e.md", r"C:\Users\ana\Documents\Ext\e.md");
        disk.link("Documents/Notes/.obsidian/plugins/devplug", r"C:\Users\ana\Documents\DevPlug");
        disk.file("Dotfiles/obsidian/plugins/dataview/data.json", b"{}");
        disk.file("Documents/Other/plan.md", b"x");
        disk.link("Documents/Other/.obsidian", r"C:\Users\ana\Dotfiles\obsidian");
        disk.forget_opened();
        let links = links_of(&disk, &[VAULT, "Documents/Other", "Sylo"]);
        assert_eq!(links.aliases(&disk.at("Documents/Ext/e.md")), [disk.at("Documents/Notes/Ext/e.md"), disk.at("Documents/Notes/e.md")]);
        assert!(links.in_settings(&disk.at("Documents/DevPlug")) && links.in_settings(&disk.at("Dotfiles/obsidian/plugins/dataview/data.json")));
        assert_eq!(data_opened(&disk), Vec::<String>::new());
        assert_eq!(disk.read(), Vec::<String>::new());
    }

    #[test]
    fn a_disk_hands_out_its_vaults_links_as_the_function_finds_them() {
        let disk = linked();
        disk.link("Documents/Notes/Ext", EXT);
        let ops: &dyn FileOps<Stop> = &disk;
        let roots = [disk.at(VAULT)];
        let links = ops.vault_links(&reach(), &roots, &LIMITS, &WALK);
        assert_eq!(links.aliases(&disk.at("Documents/Ext")), [disk.at("Documents/Notes/Ext")]);
        assert_eq!(links, vault_links(&disk, &reach(), &roots, &LIMITS, &WALK));
    }

    #[test]
    fn the_links_walk_goes_as_deep_and_as_far_as_the_device_host_spec_gives() {
        const SPEC: &str = include_str!("../../../../../docs/specs/device-host/v1.md");
        let words = SPEC.split_whitespace().collect::<Vec<_>>().join(" ");
        let limits = format!("at most {} folders deep and through at most {} entries in each vault", WALK.depth, WALK.entries);
        assert!(words.contains(&limits), "{limits}");
    }
}
