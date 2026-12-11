//! The apps a PC lists (the device-host spec, "Its apps" in the Windows entry), read from what Windows itself lists and judged by host-core's
//! `pc_apps`, where every rule is tested on every system: the Start menu's shortcuts, the person's and every user's (`start_menu`), App Paths in
//! the machine's two views and in the person's own hive (`app_paths`), the packaged apps of the shell's Apps folder and File Explorer
//! (`apps_folder`). `Apps` keeps the catalogue they make, and each package's apps as its manifest lists them (`Packages`); `level_of` reads
//! what a program's manifest asks to run as. None of it runs code of a program: a shortcut is read from its own bytes, a program's manifest
//! and a package's are read as data, and the only modules mapped are the system's own string tables in the Windows folder.
//!
//! Beside the catalogue, the start of an app the catalogue gives (`start`): a program by its path, a packaged app by the system's activation,
//! each as the person, never elevated and with no argument; then the wait for a window of it (`wait`).
//!
//! Every call below is the `windows` crate's binding of the Win32 function of that name, with the arguments its declaration takes.

#![allow(unsafe_code)]

use std::collections::{HashMap, VecDeque};
use std::ffi::c_void;
use std::os::windows::io::{AsRawHandle as _, FromRawHandle as _, OwnedHandle};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use sylo_host_core::pc_apps::{self, Entry, Level, Link, Listed, Places, Program, Target};
use sylo_host_core::pc_files::{Held as _, Open};
use sylo_host_core::pc_paths;
use windows::Data::Xml::Dom::{XmlDocument, XmlElement};
use windows::Foundation::PropertyValue;
use windows::Win32::Foundation::{
    ERROR_ACCESS_DENIED, ERROR_ELEVATION_REQUIRED, ERROR_INSUFFICIENT_BUFFER, ERROR_MORE_DATA, ERROR_SUCCESS, FreeLibrary, HANDLE, HMODULE, WAIT_OBJECT_0,
    WAIT_TIMEOUT, WIN32_ERROR,
};
use windows::Win32::Security::{TOKEN_DUPLICATE, TOKEN_QUERY};
use windows::Win32::Storage::FileSystem::GetDriveTypeW;
use windows::Win32::Storage::Packaging::Appx::{
    AppxFactory, GetPackagePathByFullName, GetPackagesByPackageFamily, IAppxFactory, PackageFamilyNameFromFullName,
};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoCreateInstance, CoIncrementMTAUsage, CoInitializeEx,
    CoTaskMemFree, CoUninitialize, IBindCtx,
};
use windows::Win32::System::Environment::{CreateEnvironmentBlock, DestroyEnvironmentBlock};
use windows::Win32::System::LibraryLoader::{
    FindResourceW, LOAD_LIBRARY_AS_DATAFILE_EXCLUSIVE, LOAD_LIBRARY_AS_IMAGE_RESOURCE, LoadLibraryExW, LoadResource, LockResource, SizeofResource,
};
use windows::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY, REG_SAM_FLAGS, RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    RegCloseKey, RegEnumKeyExW, RegGetValueW, RegOpenKeyExW,
};
use windows::Win32::System::Threading::{
    CREATE_BREAKAWAY_FROM_JOB, CREATE_DEFAULT_ERROR_MODE, CREATE_UNICODE_ENVIRONMENT, CreateProcessW, GetCurrentProcess, GetExitCodeProcess, OpenProcess,
    OpenProcessToken, PROCESS_CREATION_FLAGS, PROCESS_INFORMATION, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, STARTUPINFOW, WaitForSingleObject,
};
use windows::Win32::UI::Shell::{
    AO_NOERRORUI, ApplicationActivationManager, BHID_EnumItems, FOLDERID_AppsFolder, FOLDERID_CommonStartMenu, FOLDERID_StartMenu, FOLDERID_Windows,
    IApplicationActivationManager, IEnumShellItems, IShellItem, KF_FLAG_DEFAULT, SHCreateMemStream, SHGetKnownFolderItem, SHGetKnownFolderPath,
    SHLoadIndirectString, SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING,
};
use windows::Win32::UI::WindowsAndMessaging::{CREATEPROCESS_MANIFEST_RESOURCE_ID, RT_MANIFEST};
use windows::core::{Error, GUID, HSTRING, Interface as _, PCWSTR, PWSTR};

use super::super::input::NotActed;
use super::super::ops::Code;
use super::super::queue::Stop;
use super::files::{self, Held, Links};

/// How long a catalogue stands before a call builds it again.
const KEEP: Duration = Duration::from_secs(60);
/// How old a catalogue must be for a name that finds nothing in it to be looked for once more, in one built then: an app installed a moment
/// ago is found, and a name that is no app costs at most one build every few seconds.
const FRESH: Duration = Duration::from_secs(5);
/// How far a Start menu tree is walked: folders below its root, and the entries met in all of it. What lies past them is no app.
const START: Walk = Walk { depth: 8, entries: 4000 };
/// The largest shortcut read, in bytes: one is a few KiB, and a larger file is no app.
const MOST_LINK: u64 = 64 * 1024;
/// The largest `desktop.ini` read. Provisional, not measured: the shortcut's own limit, as one lists a few names for its folder.
const MOST_INI: u64 = MOST_LINK;
/// The longest text read from the system here, in UTF-16 units: the longest path Win32 answers.
const LONGEST_TEXT: usize = 32_768;
/// The registry's longest key name, 255 characters, and its end.
const KEY_NAME: usize = 256;
/// The file a folder names its items in for the shell.
const DESKTOP_INI: &str = "desktop.ini";
/// The parsing name of File Explorer's item in the Apps folder: a shell folder, not a package, whose program is the Windows folder's.
const EXPLORER: &str = "Microsoft.Windows.Explorer";
/// Where App Paths are, in the machine's hive and in the person's.
const APP_PATHS: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths";
/// The `EntryPoint` of a packaged app that is a desktop program, and the `uap10:RuntimeBehavior` values of one: each draws its own windows.
const FULL_TRUST: &str = "Windows.FullTrustApplication";
const OWN_BEHAVIOURS: [&str; 2] = ["packagedClassicApp", "win32App"];
/// The namespaces of a package manifest's own elements, and of `RuntimeBehavior`.
const FOUNDATION: &str = "http://schemas.microsoft.com/appx/manifest/foundation/windows10";
const UAP10: &str = "http://schemas.microsoft.com/appx/manifest/uap/windows10/10";
/// The largest package manifest read, in bytes. Provisional: about three times the largest of the 136 installed on the PC it was measured on
/// (308 KiB, 25 KiB on average); a package with a larger one lists no app.
const MOST_PACKAGE_MANIFEST: u64 = 1024 * 1024;
/// How a program is started: with the person's environment block, which is UTF-16; in the system's default error mode, not Sylo's; and out of
/// Sylo's own job where that job lets it go, so the app outlives the host and none of the job's limits bind it.
const FLAGS: PROCESS_CREATION_FLAGS = PROCESS_CREATION_FLAGS(CREATE_UNICODE_ENVIRONMENT.0 | CREATE_DEFAULT_ERROR_MODE.0 | CREATE_BREAKAWAY_FROM_JOB.0);
/// The detail of a start refused as the system would raise the program (rule 41).
const ELEVATED: &str = "elevated";
/// How often the wait after a start looks, as `wait_running` does.
const ROUND: Duration = Duration::from_millis(150);
/// The type `GetDriveTypeW` gives a fixed disk (WinBase.h), defined here as the crate's `Win32_System_WindowsProgramming`, which has it, isn't
/// built.
const DRIVE_FIXED: u32 = 3;

/// The apps this PC lists, as built at one moment, each by a name it is listed by: what `pc_apps::resolve` finds a call's app among. An entry's
/// program is what starts it: `Exe` by its canonical path, `Packaged` by its app user model id, whose facts `Apps::facts` reads.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Catalogue {
    pub(super) entries: Vec<Entry>,
}

impl Catalogue {
    /// The apps this PC lists now, each target judged against `places`, read on a thread of its own in a single-threaded apartment, as the
    /// shell's objects ask; a package's apps are read through `packages`, which keeps them. Empty when no apartment could be had.
    pub(super) fn build(places: &Places, packages: &Packages) -> Self {
        in_apartment(|| Self::of(&Sources::this_pc(), places, packages)).unwrap_or_default()
    }

    // What `sources` list, in the apartment: the Start menu first, then App Paths, then the Apps folder, whose packaged apps take the facts the
    // others read on the way. An entry listed twice is kept once.
    fn of(sources: &Sources, places: &Places, packages: &Packages) -> Self {
        // With no environment of the person's, no variable expands, so only a target written without one is listed: never by Sylo's own.
        let environment = Environment::of_person().unwrap_or_default();
        let mut entries = Vec::new();
        for root in &sources.start {
            entries.extend(start_menu(root, START, places, &environment, packages));
        }
        for view in &sources.app_paths {
            entries.extend(app_paths(*view, places, &environment, packages));
        }
        if sources.apps_folder {
            entries.extend(apps_folder(places, packages));
        }
        let mut kept: Vec<Entry> = Vec::with_capacity(entries.len());
        for entry in entries {
            if !kept.contains(&entry) {
                kept.push(entry);
            }
        }
        Self { entries: kept }
    }
}

// Where a catalogue is read from: the Start menu trees by their canonical roots, the views App Paths are read in, and whether the Apps folder is.
struct Sources {
    start: Vec<String>,
    app_paths: Vec<View>,
    apps_folder: bool,
}

impl Sources {
    // This PC's: the person's Start menu and every user's, App Paths in each view, and the Apps folder.
    fn this_pc() -> Self {
        let start = [FOLDERID_StartMenu, FOLDERID_CommonStartMenu].iter().filter_map(known_folder).collect();
        Self { start, app_paths: VIEWS.to_vec(), apps_folder: true }
    }
}

/// The catalogue as last built, kept for `KEEP`, and each package's apps as read, kept for the run: where the host resolves a call's app.
#[derive(Default)]
pub(super) struct Apps {
    held: Mutex<Option<Kept>>,
    packages: Packages,
}

// A catalogue, with when it was built and the places its targets were judged against.
struct Kept {
    built: Instant,
    places: Places,
    catalogue: Arc<Catalogue>,
}

impl Apps {
    /// What `found` finds in the catalogue of `places`: the one kept while it is younger than `KEEP`, else one built now; and when it finds
    /// nothing in one older than `FRESH`, what it finds in one built again, once.
    pub(super) fn find<T>(&self, places: &Places, found: impl Fn(&[Entry]) -> Option<T>) -> Option<T> {
        self.find_at(Instant::now(), places, || Catalogue::build(places, &self.packages), found)
    }

    /// A packaged app's facts from its package's manifest (`Packages::facts`), for an entry a name resolved to.
    pub(super) fn facts(&self, aumid: &str) -> Option<Facts> {
        self.packages.facts(aumid)
    }

    fn find_at<T>(&self, now: Instant, places: &Places, build: impl Fn() -> Catalogue, found: impl Fn(&[Entry]) -> Option<T>) -> Option<T> {
        let (built, catalogue) = self.younger_than(KEEP, now, places, &build);
        if let Some(answer) = found(&catalogue.entries) {
            return Some(answer);
        }
        if now.saturating_duration_since(built) <= FRESH {
            return None;
        }
        let (_, catalogue) = self.younger_than(FRESH, now, places, &build);
        found(&catalogue.entries)
    }

    // The catalogue kept while it is younger than `age` and of these places, else one built now and kept. The lock is held while one builds, so
    // two calls at once build once.
    fn younger_than(&self, age: Duration, now: Instant, places: &Places, build: &impl Fn() -> Catalogue) -> (Instant, Arc<Catalogue>) {
        let mut held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(kept) = held.as_ref().filter(|kept| now.saturating_duration_since(kept.built) < age && kept.places == *places) {
            return (kept.built, Arc::clone(&kept.catalogue));
        }
        let catalogue = Arc::new(build());
        *held = Some(Kept { built: now, places: places.clone(), catalogue: Arc::clone(&catalogue) });
        (now, catalogue)
    }
}

/// What `work` gives, run on a thread of its own in a single-threaded COM apartment, as the shell's objects ask and the caller's thread may be in
/// another or in none; `None` when no apartment could be had or the work panicked.
fn in_apartment<T: Send>(work: impl FnOnce() -> T + Send) -> Option<T> {
    if !com_held() {
        return None;
    }
    std::thread::scope(|scope| {
        scope
            .spawn(|| {
                // SAFETY: no reserved pointer, on this thread that has no apartment yet.
                if unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }.is_err() {
                    return None;
                }
                let done = work();
                // SAFETY: the one balancing call, with the work's objects released by now.
                unsafe { CoUninitialize() };
                Some(done)
            })
            .join()
            .ok()
            .flatten()
    })
}

/// Whether COM is held up for the rest of the run. windows-rs keeps each WinRT factory it makes (the XML parser's) for the run, and COM unloads
/// its code when the process's last apartment ends, which would leave the next call into a factory freed: so this process's multithreaded
/// apartment is held, never let go, as the crate holds it itself for a thread with none.
pub(super) fn com_held() -> bool {
    static HELD: OnceLock<bool> = OnceLock::new();
    // SAFETY: a call that takes nothing and gives a cookie, which is never given back.
    *HELD.get_or_init(|| unsafe { CoIncrementMTAUsage() }.is_ok())
}

/// The person's environment as the system builds it for their sign-in, from this process's token with nothing of this process's own, so a
/// `%VAR%` in a shortcut, an App Paths value or a `desktop.ini` expands as it would for them, never by what Sylo or whatever started it set.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Environment(Vec<(String, String)>);

impl Environment {
    /// The person's, or `None` when the system won't build it.
    pub(super) fn of_person() -> Option<Self> {
        Some(Self::of_block(&Block::of_person()?.units()))
    }

    /// The value of `name`, names compared ignoring case as Windows compares them.
    pub(super) fn get(&self, name: &str) -> Option<String> {
        self.0.iter().find(|(own, _)| pc_paths::same_name(own, name)).map(|(_, value)| value.clone())
    }

    // The variables of an environment block: `NAME=value` strings, each ended by a NUL, up to an empty one. A drive's current folder (`=C:=C:\x`)
    // and a string that isn't Unicode are no variable.
    fn of_block(units: &[u16]) -> Self {
        let variables = units
            .split(|&unit| unit == 0)
            .take_while(|text| !text.is_empty())
            .filter_map(|text| {
                let text = String::from_utf16(text).ok()?;
                let (name, value) = text.split_once('=')?;
                (!name.is_empty()).then(|| (name.to_owned(), value.to_owned()))
            })
            .collect();
        Self(variables)
    }
}

/// The person's environment block as `CreateEnvironmentBlock` builds it from this process's token, nothing of this process's inherited: what
/// `Environment` reads, and what a program is started with, so both are the one block. Destroyed when it drops.
struct Block(*mut c_void);

impl Block {
    fn of_person() -> Option<Self> {
        let mut token = HANDLE::default();
        // SAFETY: this process's pseudo-handle, a constant access and room for the token handle, which the `OwnedHandle` below closes.
        unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE, &raw mut token) }.ok()?;
        // SAFETY: the token handle just opened, which nothing else owns.
        let token = unsafe { OwnedHandle::from_raw_handle(token.0) };
        let mut block: *mut c_void = std::ptr::null_mut();
        // SAFETY: room for the block's address, and an open token with the access the call needs; nothing of this process's is inherited.
        unsafe { CreateEnvironmentBlock(&raw mut block, Some(HANDLE(token.as_raw_handle())), false) }.ok()?;
        (!block.is_null()).then_some(Self(block))
    }

    // Its UTF-16 units: strings each ended by a NUL, up to and with the empty one that ends the block.
    fn units(&self) -> Vec<u16> {
        let start = self.0.cast::<u16>().cast_const();
        let mut units = Vec::new();
        loop {
            // SAFETY: the block is UTF-16 strings each ended by a NUL, the last one empty, as the call's contract says; the reads stop there.
            let unit = unsafe { *start.add(units.len()) };
            let ended = unit == 0 && units.last().is_none_or(|&before| before == 0);
            units.push(unit);
            if ended {
                break;
            }
        }
        units
    }

    fn as_ptr(&self) -> *const c_void {
        self.0.cast_const()
    }
}

impl Drop for Block {
    fn drop(&mut self) {
        // SAFETY: the block `of_person` made, destroyed once, after its last use.
        let _ = unsafe { DestroyEnvironmentBlock(self.0) };
    }
}

/// The Windows folder as canonical text by the names the disk holds, from the system and never from the environment: what `Places::windows` is.
pub(super) fn windows_folder() -> Option<String> {
    known_folder(&FOLDERID_Windows)
}

// The canonical path of a known folder of the person's, by the disk's names, from the path the system gives for it.
fn known_folder(id: &GUID) -> Option<String> {
    // SAFETY: a known folder's id that lives through the call, and no token, which is this process's own.
    let path = unsafe { SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None) }.ok()?;
    let text = taken(path)?;
    files::resolve(&files::text_of_system(&text)?).ok()
}

// Text the system allocated with COM's allocator, copied, then freed once.
fn taken(text: PWSTR) -> Option<String> {
    if text.is_null() {
        return None;
    }
    // SAFETY: the NUL-terminated text a call just gave, read before it is freed.
    let read = unsafe { text.to_string() }.ok();
    // SAFETY: that call's allocation, freed once as its contract says.
    unsafe { CoTaskMemFree(Some(text.0.cast_const().cast::<c_void>())) };
    read
}

// The canonical path of the regular file at the canonical `path`, opened as starting it would open it, links followed, by the disk's names.
fn regular_file(path: &str) -> Option<String> {
    let held = Held::open(path, Links::Follow).ok()?;
    let facts = held.facts().ok()?;
    if facts.folder || facts.link {
        return None;
    }
    held.canonical().ok()
}

// The program a listed target is: the file it names opened, judged again by the path the system gives, and kept only as a regular file on a
// fixed drive; one in the packages' folder only as its package's app.
fn program_of(target: &Target, places: &Places, packages: &Packages) -> Option<Program> {
    let opened = regular_file(target.path())?;
    if !on_a_fixed_drive(&opened) {
        return None;
    }
    let judged = pc_apps::program_at(&opened, places).ok()?;
    // A `SysWOW64` program is judged as its `System32` namesake, the one started, so that one must be a regular file there too.
    if !pc_paths::same_name(judged.path(), &opened) && !regular_file(judged.path()).is_some_and(|there| pc_paths::same_name(&there, judged.path())) {
        return None;
    }
    match judged {
        Target::Exe(path) => Some(Program::Exe(path)),
        Target::Packaged(path) => packages.holding(&path),
    }
}

// Whether the canonical `path` lies on a fixed disk, as the system says of its drive's root: a removable or network drive, a disc, a RAM disk
// and a drive the system can't name hold no app.
fn on_a_fixed_drive(path: &str) -> bool {
    let drive = path.strip_prefix('/').and_then(|rest| rest.split('/').next()).filter(|drive| pc_paths::is_canonical(&format!("/{drive}")));
    let Some(drive) = drive else { return false };
    // SAFETY: a drive's root path that lives through the call, which only reads.
    fixed(unsafe { GetDriveTypeW(&HSTRING::from(format!("{drive}\\"))) })
}

// Whether the type `GetDriveTypeW` gave is a fixed disk's, the only drive an app is started from.
fn fixed(drive_type: u32) -> bool {
    drive_type == DRIVE_FIXED
}

// Whether the canonical `path` is `folder` or inside it, names compared as the disk compares them.
fn within(path: &str, folder: &str) -> bool {
    let mut names = path.split('/');
    folder.split('/').all(|own| names.next().is_some_and(|name| pc_paths::same_name(name, own)))
}

// The bytes of the file at the canonical `path`, held without following a link in its name or bringing its bytes down from the cloud; `None`
// for a folder, a link, a file kept away and one larger than `most`.
fn read_whole(path: &str, most: u64) -> Option<Vec<u8>> {
    let mut held = files::open_as(path, Open::Data).ok()?;
    let facts = held.facts().ok()?;
    if facts.folder || facts.link || facts.away || facts.size > most {
        return None;
    }
    // One byte more than the most, so a file that grew since its facts were read is seen to be too large.
    let mut bytes = vec![0_u8; usize::try_from(most).ok()?.checked_add(1)?];
    let mut length = 0;
    while length < bytes.len() {
        let read = held.read(&mut bytes[length..]).ok()?;
        if read == 0 {
            break;
        }
        length += read;
    }
    if u64::try_from(length).ok()? > most {
        return None;
    }
    bytes.truncate(length);
    Some(bytes)
}

/// How far a walk of a Start menu tree goes: how many folders below its root, and how many entries it meets in all.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Walk {
    depth: usize,
    entries: usize,
}

// A shortcut met in a Start menu tree: where it is, its file's name without `.lnk`, and the name Start shows for it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Found {
    path: String,
    file: String,
    name: String,
}

// The apps a Start menu tree lists: each shortcut that names a program, by the name Start shows for it, and none that names an uninstaller by
// that name or by its file's.
fn start_menu(root: &str, walk: Walk, places: &Places, environment: &Environment, packages: &Packages) -> Vec<Entry> {
    let expand = |name: &str| environment.get(name);
    shortcuts(root, walk, places, environment)
        .into_iter()
        .filter(|found| !pc_apps::names_an_uninstaller(&found.name) && !pc_apps::names_an_uninstaller(&found.file))
        .filter_map(|found| {
            let link = Link::read(&read_whole(&found.path, MOST_LINK)?)?;
            let program = program_of(&link.program(places, &expand).ok()?, places, packages)?;
            Some(Entry { listed: Listed::Start(found.name), program })
        })
        .collect()
}

// The shortcuts of the tree at the canonical `root`, breadth first, as far as `walk` goes: no link is entered, the root included, nor a folder
// kept away or one that won't open. Every other kind of file (`.url`, `.appref-ms`, `.pif`) is no app.
fn shortcuts(root: &str, walk: Walk, places: &Places, environment: &Environment) -> Vec<Found> {
    let mut found = Vec::new();
    let mut folders = VecDeque::from([(root.to_owned(), 0_usize)]);
    let mut met = 0_usize;
    while let Some((folder, depth)) = folders.pop_front() {
        if met == walk.entries {
            break;
        }
        let Some(mut held) = files::open_as(&folder, Open::Contents).ok().filter(|held| held.facts().is_ok_and(|facts| facts.folder && !facts.link)) else {
            continue;
        };
        let (mut links, mut names) = (Vec::new(), Vec::new());
        while met < walk.entries {
            let Ok(Some(records)) = held.more() else { break };
            for record in records.into_iter().filter(|record| record.name != "." && record.name != "..") {
                if met == walk.entries {
                    break;
                }
                met += 1;
                if record.link || record.away || !pc_paths::segment_ok(&record.name) {
                    continue;
                }
                let path = format!("{folder}/{}", record.name);
                if record.folder {
                    if depth < walk.depth {
                        folders.push_back((path, depth + 1));
                    }
                } else if pc_paths::same_name(&record.name, DESKTOP_INI) {
                    names = localized(&path, places, environment);
                } else if let Some((stem, _)) = record.name.rsplit_once('.').filter(|(stem, kind)| !stem.is_empty() && kind.eq_ignore_ascii_case("lnk")) {
                    links.push((path, record.name.clone(), stem.to_owned()));
                }
            }
        }
        for (path, file_name, file) in links {
            let shown = names.iter().find(|(named, _)| pc_paths::same_name(named, &file_name)).map(|(_, shown)| shown.clone());
            found.push(Found { path, name: shown.unwrap_or_else(|| file.clone()), file });
        }
    }
    found
}

// The names a folder's `desktop.ini` gives its shortcuts under `[LocalizedFileNames]`, each read with `SHLoadIndirectString`, only for a reference
// into a module in the Windows folder (the system's own shortcuts are the localised ones); any other value names nothing.
fn localized(path: &str, places: &Places, environment: &Environment) -> Vec<(String, String)> {
    let Some(text) = read_whole(path, MOST_INI).as_deref().and_then(ini_text) else { return Vec::new() };
    localized_names(&text).into_iter().filter_map(|(file, value)| Some((file, shown_name(&value, places, environment)?))).collect()
}

// A `desktop.ini`'s text: UTF-16 behind its byte order mark, as the system writes one, UTF-8 behind its own, else ASCII alone, as the code page an
// ANSI one was written in is not known here.
fn ini_text(bytes: &[u8]) -> Option<String> {
    if let Some(wide) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        let (pairs, rest) = wide.as_chunks::<2>();
        let units: Vec<u16> = pairs.iter().map(|&pair| u16::from_le_bytes(pair)).collect();
        return rest.is_empty().then(|| String::from_utf16(&units).ok()).flatten();
    }
    let text = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).map_or_else(|| bytes.is_ascii().then_some(bytes), Some)?;
    String::from_utf8(text.to_vec()).ok()
}

// The `name=value` lines of the `[LocalizedFileNames]` section, each trimmed; the section's name in any case, as the system reads it.
fn localized_names(text: &str) -> Vec<(String, String)> {
    let mut inside = false;
    let mut names = Vec::new();
    for line in text.lines().map(str::trim) {
        if let Some(section) = line.strip_prefix('[').and_then(|rest| rest.strip_suffix(']')) {
            inside = section.trim().eq_ignore_ascii_case("LocalizedFileNames");
        } else if inside
            && !line.starts_with(';')
            && let Some((name, value)) = line.split_once('=')
        {
            names.push((name.trim().to_owned(), value.trim().to_owned()));
        }
    }
    names
}

// The text a reference names (`@%SystemRoot%\system32\shell32.dll,-21788`), only when its module, its variables expanded from the person's
// environment, is in the Windows folder as written and as the regular file the system opens. The system is given that opened path, so nothing of
// this process's environment picks the module.
fn shown_name(value: &str, places: &Places, environment: &Environment) -> Option<String> {
    let (written, number) = reference(value, &|name| environment.get(name))?;
    if !within(&written, &places.windows) {
        return None;
    }
    let module = regular_file(&written).filter(|module| within(module, &places.windows))?;
    let source = HSTRING::from(format!("@{},-{number}", system_form(&module)));
    let mut text = vec![0_u16; LONGEST_TEXT];
    // SAFETY: text that lives through the call, a buffer it is told the length of and writes no further than, and no reserved pointer.
    unsafe { SHLoadIndirectString(&source, &mut text, None) }.ok()?;
    let end = text.iter().position(|&unit| unit == 0).unwrap_or(text.len());
    let name = String::from_utf16(&text[..end]).ok()?;
    let name = name.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

// A reference's module, as canonical text, and its resource's number: `@<module>,-<number>` and nothing else.
fn reference(value: &str, expand: &dyn Fn(&str) -> Option<String>) -> Option<(String, u32)> {
    let (module, number) = value.trim().strip_prefix('@')?.rsplit_once(',')?;
    let number = number.strip_prefix('-').filter(|digits| !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit()))?;
    // A module is a path written with variables and maybe quotes, as an App Paths value is.
    let module = files::text_of_system(&pc_apps::app_path(module, expand)?)?;
    Some((module, number.parse().ok()?))
}

/// A canonical path as the system writes it: `/C:/Windows/x.dll` is `C:\Windows\x.dll`.
pub(super) fn system_form(canonical: &str) -> String {
    canonical.trim_start_matches('/').replace('/', "\\")
}

/// Where App Paths are read: the machine's key in its 64-bit view and in its 32-bit one, and the person's own.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum View {
    Machine64,
    Machine32,
    Person,
}

/// Every view App Paths are read in.
const VIEWS: [View; 3] = [View::Machine64, View::Machine32, View::Person];

impl View {
    // Its hive, and the view its key is opened in; the person's hive has one.
    fn key(self) -> (HKEY, REG_SAM_FLAGS) {
        match self {
            View::Machine64 => (HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY),
            View::Machine32 => (HKEY_LOCAL_MACHINE, KEY_WOW64_32KEY),
            View::Person => (HKEY_CURRENT_USER, REG_SAM_FLAGS(0)),
        }
    }
}

// The apps App Paths lists in `view`.
fn app_paths(view: View, places: &Places, environment: &Environment, packages: &Packages) -> Vec<Entry> {
    let (hive, sam) = view.key();
    registered(hive, APP_PATHS, sam, places, environment, packages)
}

// The apps listed under the key `path` of `hive` in the view `sam` names: each `<name>.exe` key whose default value names a program, listed by
// that key's name. The value `Path`, which `ShellExecute` adds to an app's `PATH`, is never read: a program is started by its full path.
fn registered(hive: HKEY, path: &str, sam: REG_SAM_FLAGS, places: &Places, environment: &Environment, packages: &Packages) -> Vec<Entry> {
    let Some(key) = Key::open(hive, path, sam) else { return Vec::new() };
    let expand = |name: &str| environment.get(name);
    key.subkeys()
        .into_iter()
        .filter(|name| name.rsplit_once('.').is_some_and(|(stem, kind)| !stem.is_empty() && kind.eq_ignore_ascii_case("exe")))
        .filter_map(|name| {
            let target = pc_apps::program_at(&pc_apps::app_path(&key.default_of(&name)?, &expand)?, places).ok()?;
            Some(Entry { program: program_of(&target, places, packages)?, listed: Listed::AppPaths(name) })
        })
        .collect()
}

// An open registry key, closed when it drops.
struct Key(HKEY);

impl Key {
    fn open(hive: HKEY, path: &str, sam: REG_SAM_FLAGS) -> Option<Self> {
        let mut key = HKEY::default();
        // SAFETY: a key name that lives through the call and room for the key, which the `Key` closes when it drops.
        let opened = unsafe { RegOpenKeyExW(hive, &HSTRING::from(path), None, KEY_READ | sam, &raw mut key) };
        (opened == ERROR_SUCCESS).then_some(Self(key))
    }

    // The names of its subkeys, as the registry gives them; one that isn't Unicode is left out.
    fn subkeys(&self) -> Vec<String> {
        let mut names = Vec::new();
        for index in 0_u32.. {
            let mut name = [0_u16; KEY_NAME];
            let mut length = KEY_NAME as u32;
            // SAFETY: an open key, a buffer the call is told the length of and writes no further than, and no class or time asked for.
            match unsafe { RegEnumKeyExW(self.0, index, Some(PWSTR(name.as_mut_ptr())), &raw mut length, None, None, None, None) } {
                ERROR_SUCCESS => names.extend(name.get(..length as usize).and_then(|units| String::from_utf16(units).ok())),
                ERROR_MORE_DATA => {}
                _ => break,
            }
        }
        names
    }

    // The default value of its subkey `name` as written, `REG_SZ` or `REG_EXPAND_SZ`, never expanded here: the system would expand it with this
    // process's environment, and the caller expands it with the person's.
    fn default_of(&self, name: &str) -> Option<String> {
        let subkey = HSTRING::from(name);
        let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND;
        let mut bytes = 0_u32;
        // SAFETY: an open key, a subkey name that lives through the call, the default value (no name), and no buffer, so only its size is said.
        let sized = unsafe { RegGetValueW(self.0, &subkey, PCWSTR::null(), flags, None, None, Some(&raw mut bytes)) };
        if sized != ERROR_SUCCESS || bytes < 2 || bytes as usize > LONGEST_TEXT * 2 {
            return None;
        }
        let mut text = vec![0_u16; (bytes as usize).div_ceil(2)];
        let mut size = u32::try_from(text.len() * 2).ok()?;
        // SAFETY: as above, with a buffer of `size` bytes, which the call writes no more than and says how many it wrote.
        let read = unsafe { RegGetValueW(self.0, &subkey, PCWSTR::null(), flags, None, Some(text.as_mut_ptr().cast::<c_void>()), Some(&raw mut size)) };
        if read != ERROR_SUCCESS {
            return None;
        }
        let units = &text[..(size as usize / 2).min(text.len())];
        let end = units.iter().position(|&unit| unit == 0).unwrap_or(units.len());
        String::from_utf16(&units[..end]).ok()
    }
}

impl Drop for Key {
    fn drop(&mut self) {
        // SAFETY: the key `open` opened, closed once.
        let _ = unsafe { RegCloseKey(self.0) };
    }
}

// The shell's Apps folder's packaged apps, each by the name Start shows, and File Explorer.
fn apps_folder(places: &Places, packages: &Packages) -> Vec<Entry> {
    apps_folder_items().iter().filter_map(|(parsing, shown)| item(parsing, shown, places, &installed, packages)).collect()
}

// The parsing name and the display name of each item of the shell's Apps folder, which lists what Start lists.
fn apps_folder_items() -> Vec<(String, String)> {
    // SAFETY: a known folder's id that lives through the call, no flags, and no token, so the person's own.
    let Ok(folder) = (unsafe { SHGetKnownFolderItem::<IShellItem>(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None) }) else { return Vec::new() };
    // SAFETY: the folder's item, no bind context, and the handler's id, which lives through the call.
    let Ok(items) = (unsafe { folder.BindToHandler::<_, IEnumShellItems>(None::<&IBindCtx>, &BHID_EnumItems) }) else { return Vec::new() };
    let mut found = Vec::new();
    loop {
        let mut item = [None];
        let mut fetched = 0_u32;
        // SAFETY: room for one item and for its count; at the list's end the call answers `S_FALSE`, a success, with none.
        if unsafe { items.Next(&mut item, Some(&raw mut fetched)) }.is_err() || fetched == 0 {
            break;
        }
        let Some(item) = item[0].take() else { break };
        // SAFETY: an item the list gave; each name is the system's allocation, which `taken` frees.
        let (parsing, shown) = unsafe { (item.GetDisplayName(SIGDN_PARENTRELATIVEPARSING), item.GetDisplayName(SIGDN_NORMALDISPLAY)) };
        if let (Some(parsing), Some(shown)) = (parsing.ok().and_then(taken), shown.ok().and_then(taken)) {
            found.push((parsing, shown));
        }
    }
    found
}

// The entry an Apps folder item is: a packaged app, when its parsing name is an app user model id (`<family>!<app>`) of a family the person has a
// package of (`installed`), as a shortcut's item may carry any such id; File Explorer, as the Windows folder's program; else none, as the shell
// lists other apps by their shortcuts, which the Start menu's walk reads.
fn item(parsing: &str, shown: &str, places: &Places, installed: &dyn Fn(&str) -> Vec<String>, packages: &Packages) -> Option<Entry> {
    let listed = Listed::Start(Some(shown.trim()).filter(|shown| !shown.is_empty())?.to_owned());
    if parsing == EXPLORER {
        let program = program_of(&Target::Exe(format!("{}/explorer.exe", places.windows)), places, packages)?;
        return Some(Entry { listed, program });
    }
    let (family, id) = parsing.split_once('!').filter(|(family, id)| !family.is_empty() && !id.is_empty() && !id.contains('!'))?;
    if parsing.contains(['\\', '/']) {
        return None;
    }
    let full_names = installed(family);
    if full_names.is_empty() {
        return None;
    }
    // A packaged app is matched by its program's file name only once its facts are known, so no build reads every package's manifest.
    let known = packages.kept(&full_names, id);
    let (exe, own_windows) = known.map_or((None, false), |app| (app.file(), app.own_windows));
    Some(Entry { listed, program: Program::Packaged { aumid: parsing.to_owned(), exe, own_windows } })
}

/// What a packaged app's manifest says of it, as a launch and the policy need it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Facts {
    /// Its program's file name (`WindowsTerminal.exe`), where its manifest names one.
    pub(super) exe: Option<String>,
    /// That program's canonical path in its package's folder, for what its manifest asks to run as (`level_of`).
    pub(super) program: Option<String>,
    /// It draws its own windows rather than in the frame the system draws packaged apps in.
    pub(super) own_windows: bool,
}

impl Facts {
    /// The app `aumid` as these facts make it.
    pub(super) fn packaged(&self, aumid: &str) -> Program {
        Program::Packaged { aumid: aumid.to_owned(), exe: self.exe.clone(), own_windows: self.own_windows }
    }
}

/// Each package's apps as its manifest lists them, read once a package is asked about and kept by its full name, which each version changes.
#[derive(Default)]
pub(super) struct Packages(Mutex<HashMap<String, Arc<Package>>>);

impl Packages {
    /// A packaged app's facts from its package's manifest, read on a thread of its own in an apartment: `None` for an id that is no app of a
    /// package the person has installed, or a manifest that can't be read.
    pub(super) fn facts(&self, aumid: &str) -> Option<Facts> {
        let (family, id) = aumid.split_once('!')?;
        in_apartment(|| installed(family).iter().find_map(|full_name| self.package(full_name)?.facts(id))).flatten()
    }

    // The package `full_name`, read once and kept, in the caller's apartment. Only a manifest read whole is kept, so one unreadable now is read
    // again when next asked about.
    fn package(&self, full_name: &str) -> Option<Arc<Package>> {
        if let Some(package) = self.0.lock().unwrap_or_else(PoisonError::into_inner).get(full_name) {
            return Some(Arc::clone(package));
        }
        let package = Arc::new(Package::read(full_name)?);
        self.0.lock().unwrap_or_else(PoisonError::into_inner).insert(full_name.to_owned(), Arc::clone(&package));
        Some(package)
    }

    // The app `id` of the first of `full_names` already read, read no further.
    fn kept(&self, full_names: &[String], id: &str) -> Option<App> {
        let kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        full_names.iter().find_map(|full_name| kept.get(full_name)?.app(id).cloned())
    }

    // The app of the installed package that holds the canonical `path` in its folder and whose manifest names `path` as that app's program: a
    // package's folder in `WindowsApps` is named by its full name. None when no package, or more than one of its apps, is that program.
    fn holding(&self, path: &str) -> Option<Program> {
        let mut names = path.split('/');
        names.find(|name| pc_paths::same_name(name, "WindowsApps"))?;
        let full_name = names.next()?;
        let family = family_of(full_name)?;
        if !installed(&family).iter().any(|installed| pc_paths::same_name(installed, full_name)) {
            return None;
        }
        let package = self.package(full_name)?;
        let mut apps = package.apps.iter().filter(|app| app.program(&package.folder).is_some_and(|program| pc_paths::same_name(&program, path)));
        match (apps.next(), apps.next()) {
            (Some(app), None) => Some(Program::Packaged { aumid: format!("{family}!{}", app.id), exe: app.file(), own_windows: app.own_windows }),
            _ => None,
        }
    }
}

/// A package's apps as its manifest lists them, and the canonical folder it is installed in.
#[derive(Debug, PartialEq, Eq)]
struct Package {
    folder: String,
    apps: Vec<App>,
}

impl Package {
    // `full_name`'s folder, as the system says, and the apps of the manifest there, read by the system's own reader of a package's manifest.
    fn read(full_name: &str) -> Option<Self> {
        let folder = files::text_of_system(&package_folder(full_name)?)?;
        let apps = manifest_apps(&format!("{folder}/AppxManifest.xml"))?;
        Some(Self { folder, apps })
    }

    // Its app `id`, which Windows compares ignoring case.
    fn app(&self, id: &str) -> Option<&App> {
        self.apps.iter().find(|app| app.id.eq_ignore_ascii_case(id))
    }

    fn facts(&self, id: &str) -> Option<Facts> {
        let app = self.app(id)?;
        Some(Facts { exe: app.file(), program: app.program(&self.folder), own_windows: app.own_windows })
    }
}

/// One app of a package's manifest: its `Id`, its `Executable` as written (relative to the package's folder), and whether it draws its own windows.
#[derive(Clone, Debug, PartialEq, Eq)]
struct App {
    id: String,
    executable: Option<String>,
    own_windows: bool,
}

impl App {
    // Its program's file name.
    fn file(&self) -> Option<String> {
        self.executable.as_deref()?.rsplit(['\\', '/']).next().filter(|file| !file.is_empty()).map(str::to_owned)
    }

    // Its program's canonical path in the package's canonical `folder`; none for a name a canonical path can't hold (`..` among them).
    fn program(&self, folder: &str) -> Option<String> {
        let path = format!("{folder}/{}", self.executable.as_deref()?.replace('\\', "/"));
        pc_paths::is_canonical(&path).then_some(path)
    }
}

// Whether an app draws its own windows, from its `EntryPoint` and its `uap10:RuntimeBehavior`: a desktop program does; anything else is drawn in
// the system's frame for packaged apps.
fn own_windows(entry_point: Option<&str>, behaviour: Option<&str>) -> bool {
    entry_point == Some(FULL_TRUST) || behaviour.is_some_and(|behaviour| OWN_BEHAVIOURS.contains(&behaviour))
}

// The apps the package manifest at the canonical `path` lists, read through the system's reader, which checks the manifest against its schema
// as it reads it. It answers no attribute of a later schema (`uap10:RuntimeBehavior` is refused as an argument), so that one is read from the
// same bytes by the system's XML parser (`behaviours`).
fn manifest_apps(path: &str) -> Option<Vec<App>> {
    let bytes = read_whole(path, MOST_PACKAGE_MANIFEST)?;
    // SAFETY: bytes that live through the call, which the stream copies.
    let stream = unsafe { SHCreateMemStream(Some(&bytes)) }?;
    // SAFETY: the system's own class, made in this thread's apartment.
    let factory: IAppxFactory = unsafe { CoCreateInstance(&AppxFactory, None, CLSCTX_INPROC_SERVER) }.ok()?;
    // SAFETY: the factory just made, and the stream above.
    let listed = unsafe { factory.CreateManifestReader(&stream).and_then(|reader| reader.GetApplications()) }.ok()?;
    let behaviours = behaviours(&manifest_text(&bytes))?;
    let mut apps = Vec::new();
    // SAFETY: the reader's own list, read in its order; each value is the system's allocation, which `taken` frees.
    unsafe {
        let mut more = listed.GetHasCurrent().ok()?.as_bool();
        while more {
            let app = listed.GetCurrent().ok()?;
            let value = |name: &str| app.GetStringValue(&HSTRING::from(name)).ok().and_then(taken);
            let id = value("Id")?;
            let behaviour = behaviours.iter().find(|(own, _)| own.eq_ignore_ascii_case(&id)).map(|(_, behaviour)| behaviour.as_str());
            apps.push(App { own_windows: own_windows(value("EntryPoint").as_deref(), behaviour), executable: value("Executable"), id });
            more = listed.MoveNext().ok()?.as_bool();
        }
    }
    Some(apps)
}

// Each app's `Id` and `uap10:RuntimeBehavior` (empty where it has none) in a manifest's text, by the system's XML parser, the namespace resolved
// as the manifest declares it whatever its prefix. A document type, which no package manifest has, is refused.
fn behaviours(text: &str) -> Option<Vec<(String, String)>> {
    let document = XmlDocument::new().ok()?;
    document.LoadXml(&HSTRING::from(text)).ok()?;
    let namespaces = PropertyValue::CreateString(&HSTRING::from(format!("xmlns:m='{FOUNDATION}'"))).ok()?;
    let listed = document.SelectNodesNS(&HSTRING::from("/m:Package/m:Applications/m:Application"), &namespaces).ok()?;
    let later = PropertyValue::CreateString(&HSTRING::from(UAP10)).ok()?;
    let mut found = Vec::new();
    for at in 0..listed.Length().ok()? {
        let element = listed.Item(at).ok()?.cast::<XmlElement>().ok()?;
        let behaviour = element.GetAttributeNS(&later, &HSTRING::from("RuntimeBehavior")).ok()?.to_string();
        found.push((element.GetAttribute(&HSTRING::from("Id")).ok()?.to_string(), behaviour));
    }
    Some(found)
}

// Text a packaging call writes into a buffer it is told the length of, asked once for that length and once for the text.
fn sized_text(call: impl Fn(&mut u32, Option<PWSTR>) -> WIN32_ERROR) -> Option<String> {
    let mut length = 0_u32;
    if call(&mut length, None) != ERROR_INSUFFICIENT_BUFFER || length == 0 || length as usize > LONGEST_TEXT {
        return None;
    }
    let mut buffer = vec![0_u16; length as usize];
    if call(&mut length, Some(PWSTR(buffer.as_mut_ptr()))) != ERROR_SUCCESS {
        return None;
    }
    let end = buffer.iter().position(|&unit| unit == 0).unwrap_or(buffer.len());
    String::from_utf16(&buffer[..end]).ok()
}

// The folder the package `full_name` is installed in, as the system writes it.
fn package_folder(full_name: &str) -> Option<String> {
    let name = HSTRING::from(full_name);
    sized_text(|length, buffer| {
        // SAFETY: a name that lives through the call, room for the length, and a buffer of that length or none, which it writes no further than.
        unsafe { GetPackagePathByFullName(&name, length, buffer) }
    })
}

// The family of the package `full_name` (`<name>_<publisher id>`); none for a name that is no package's full name.
fn family_of(full_name: &str) -> Option<String> {
    let name = HSTRING::from(full_name);
    sized_text(|length, buffer| {
        // SAFETY: as `package_folder`'s.
        unsafe { PackageFamilyNameFromFullName(&name, length, buffer) }
    })
}

// The full names of the packages of `family` the person has installed; none for a family they have none of, or a name that is no family.
fn installed(family: &str) -> Vec<String> {
    let name = HSTRING::from(family);
    let (mut count, mut length) = (0_u32, 0_u32);
    // SAFETY: a name that lives through the call and room for the two counts; with no buffers, the call only says their sizes.
    let sized = unsafe { GetPackagesByPackageFamily(&name, &raw mut count, None, &raw mut length, None) };
    if sized != ERROR_INSUFFICIENT_BUFFER || count == 0 || length as usize > LONGEST_TEXT {
        return Vec::new();
    }
    let mut names = vec![PWSTR::null(); count as usize];
    let mut buffer = vec![0_u16; length as usize];
    // SAFETY: room for `count` pointers and a buffer of `length` units, the sizes the call just gave, which it writes no further than.
    let read = unsafe { GetPackagesByPackageFamily(&name, &raw mut count, Some(names.as_mut_ptr()), &raw mut length, Some(PWSTR(buffer.as_mut_ptr()))) };
    if read != ERROR_SUCCESS {
        return Vec::new();
    }
    // The names are the buffer's NUL-ended strings, in order: read from it, never through the pointers into it.
    buffer.split(|&unit| unit == 0).filter(|name| !name.is_empty()).take(count as usize).filter_map(|name| String::from_utf16(name).ok()).collect()
}

/// What the program at the canonical `path` asks to run as, from the manifest the system reads as it starts one (`RT_MANIFEST`, number 1): the
/// file is mapped for its resources alone, so none of its code runs, and let go after. `Unknown` for one that won't map so or carries none.
pub(super) fn level_of(path: &str) -> Level {
    manifest_of(path).map_or(Level::Unknown, |text| pc_apps::level(&text))
}

fn manifest_of(path: &str) -> Option<String> {
    let path = HSTRING::from(pc_paths::on_disk(path)?);
    // SAFETY: a path that lives through the call; the flags map the file as data and as an image's resources, which runs none of its code.
    let module = unsafe { LoadLibraryExW(&path, None, LOAD_LIBRARY_AS_DATAFILE_EXCLUSIVE | LOAD_LIBRARY_AS_IMAGE_RESOURCE) }.ok()?;
    let bytes = manifest_bytes(module);
    // SAFETY: the module just mapped, let go once, after its resource was copied.
    let _ = unsafe { FreeLibrary(module) };
    Some(manifest_text(&bytes?))
}

/// The most of a program's manifest resource copied, in bytes: twice the text `pc_apps::level` reads (64 KiB), so a UTF-16 manifest reaches it
/// whole, and the size a resource's entry claims never makes the copy larger.
const MOST_MANIFEST_RESOURCE: usize = 128 * 1024;

// The bytes of the process manifest of a module mapped as data, copied while it is mapped, as far as `MOST_MANIFEST_RESOURCE`.
fn manifest_bytes(module: HMODULE) -> Option<Vec<u8>> {
    let number = PCWSTR(std::ptr::without_provenance(CREATEPROCESS_MANIFEST_RESOURCE_ID as usize));
    // SAFETY: a mapped module, and a resource named by its number and its type, as the call takes them.
    let found = unsafe { FindResourceW(Some(module), number, RT_MANIFEST) };
    if found.is_invalid() {
        return None;
    }
    // SAFETY: the mapped module and the resource just found in it.
    let (size, loaded) = unsafe { (SizeofResource(Some(module), found) as usize, LoadResource(Some(module), found)) };
    // SAFETY: the resource just loaded, which stays mapped with its module.
    let start = unsafe { LockResource(loaded.ok()?) };
    if start.is_null() || size == 0 {
        return None;
    }
    let kept = size.min(MOST_MANIFEST_RESOURCE);
    // SAFETY: the first `kept` of the resource's `size` bytes at `start`, mapped until the module is let go, after this copy.
    Some(unsafe { std::slice::from_raw_parts(start.cast::<u8>(), kept) }.to_vec())
}

// A manifest's text: UTF-16 behind its byte order mark, else UTF-8 with or without its own; a byte that doesn't decode is replaced, and none of
// the words `pc_apps::level` looks for is made or unmade by that.
fn manifest_text(bytes: &[u8]) -> String {
    if let Some(wide) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        let units: Vec<u16> = wide.as_chunks::<2>().0.iter().map(|&pair| u16::from_le_bytes(pair)).collect();
        return String::from_utf16_lossy(&units);
    }
    String::from_utf8_lossy(bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes)).into_owned()
}

/// A start the system refused, with nothing started: the code and detail the call is refused with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Refused {
    pub(super) code: Code,
    pub(super) detail: Option<&'static str>,
}

impl Refused {
    const FAILED: Self = Self { code: Code::Failed, detail: None };
    /// A program that would run above the person's standing, as its manifest asks or the system says: what a launch refuses before it starts.
    pub(super) const ELEVATED: Self = Self { code: Code::ProtectedApp, detail: Some(ELEVATED) };

    // The system's refusal to start a program without raising it (`ERROR_ELEVATION_REQUIRED`) is `protected_app` `elevated`; any other `failed`.
    fn of(error: WIN32_ERROR) -> Self {
        if error == ERROR_ELEVATION_REQUIRED { Self::ELEVATED } else { Self::FAILED }
    }

    // As `of`, for the error a call gave; one that carries no system error code is `failed`.
    fn of_error(error: &Error) -> Self {
        WIN32_ERROR::from_error(error).map_or(Self::FAILED, Self::of)
    }
}

impl From<Refused> for NotActed {
    fn from(refused: Refused) -> Self {
        Self { code: refused.code, detail: refused.detail, started: false }
    }
}

/// A process a start made, held for the wait: its id, which a window of it carries, and its handle, where one could be held.
#[derive(Debug)]
pub(super) struct Process {
    id: u32,
    handle: Option<OwnedHandle>,
}

impl Process {
    /// Its id, for the caller's check for a window of it.
    pub(super) fn id(&self) -> u32 {
        self.id
    }

    // The process `id` an activation named, opened to be waited on and read; one that won't open, ended already, is held by its id alone.
    fn opened(id: u32) -> Self {
        // SAFETY: a process id of any value and a constant access; the call gives a handle or an error.
        let Ok(handle) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE, false, id) }) else {
            return Self { id, handle: None };
        };
        // SAFETY: the handle just opened, which nothing else owns.
        Self { id, handle: Some(unsafe { OwnedHandle::from_raw_handle(handle.0) }) }
    }

    // Whether it runs, or what it ended with: `Ended(None)` for one never held, or whose end the system won't say.
    fn state(&self) -> State {
        let Some(held) = &self.handle else { return State::Ended(None) };
        let handle = HANDLE(held.as_raw_handle());
        // SAFETY: a handle this process holds, with the access to wait on it; a wait of no time only reads.
        match unsafe { WaitForSingleObject(handle, 0) } {
            WAIT_TIMEOUT => State::Running,
            WAIT_OBJECT_0 => {
                let mut code = 0_u32;
                // SAFETY: the same handle, with the access to read its exit code, and room for it.
                State::Ended(unsafe { GetExitCodeProcess(handle, &raw mut code) }.ok().map(|()| code))
            }
            _ => State::Ended(None),
        }
    }
}

/// A started process's state: it runs, or it ended, with its exit code where the system says it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    Running,
    Ended(Option<u32>),
}

/// Starts `program` as the person, never elevated, with no argument: a program file by its path (`start_program`), a packaged app by the
/// system's activation (`activate`). A start refused started nothing.
pub(super) fn start(program: &Program) -> Result<Process, Refused> {
    match program {
        Program::Exe(path) => start_program(path),
        Program::Packaged { aumid, .. } => activate(aumid),
    }
}

// The program at the canonical `path`, started as its plan says: refused `failed` without the person's environment, never started with Sylo's.
fn start_program(path: &str) -> Result<Process, Refused> {
    let plan = Plan::of(path, Block::of_person())?;
    started(&plan).map_err(|error| Refused::of_error(&error))
}

/// Starts this app's own program at the canonical `path` as a launch at login starts it, so it comes up hidden in the notification area: as
/// the person, never elevated, with the person's environment and no handle. The one start that carries an argument, and it is a constant.
pub(super) fn start_own(path: &str) -> Result<Process, Refused> {
    let plan = Plan::of(path, Block::of_person())?.at_login();
    started(&plan).map_err(|error| Refused::of_error(&error))
}

// Everything a program is started with, made apart from the call so it is read whole. Paths go in the plain form: a canonical path's names read the
// same without `\\?\`, and a program started by that form sees it as its own path, which some mishandle; one too long for it the system refuses.
struct Plan {
    /// The program's full path, as the application: nothing is searched for, and the current folder plays no part.
    application: String,
    /// The quoted path alone: never an argument, but for this app's own start at login (`at_login`).
    command_line: String,
    /// The program's own folder, as its current one.
    folder: String,
    flags: PROCESS_CREATION_FLAGS,
    /// The person's environment, never Sylo's.
    environment: Block,
}

impl Plan {
    // The plan for the program at the canonical `path`, with the person's `environment`: refused for a path that is no canonical file's, and
    // without the block.
    fn of(path: &str, environment: Option<Block>) -> Result<Self, Refused> {
        let folder = folder_of(path).ok_or(Refused::FAILED)?;
        let environment = environment.ok_or(Refused::FAILED)?;
        let application = system_form(path);
        Ok(Self { command_line: format!("\"{application}\""), application, folder, flags: FLAGS, environment })
    }

    // The same plan with the one argument a launch at login carries: a constant, for this app's own program alone.
    fn at_login(mut self) -> Self {
        self.command_line = format!("\"{}\" {}", self.application, crate::hands::login::AT_LOGIN);
        self
    }
}

// The folder of the program at the canonical `path`, as the system writes it; a drive's root keeps its `\`, as `C:` alone names the drive's
// current folder.
fn folder_of(path: &str) -> Option<String> {
    let (folder, _) = path.rsplit_once('/').filter(|(folder, file)| pc_paths::is_canonical(path) && !folder.is_empty() && !file.is_empty())?;
    let written = system_form(folder);
    Some(if folder.rfind('/') == Some(0) { format!("{written}\\") } else { written })
}

// What a program is told as it starts: nothing of a window and no handle, so it opens as it chooses and holds nothing of the host's.
fn startup_info() -> STARTUPINFOW {
    STARTUPINFOW { cb: size_of::<STARTUPINFOW>() as u32, ..Default::default() }
}

// The process `plan` starts, out of Sylo's job first, and inside it where that job refuses to let it go, as a developer's terminal's does.
fn started(plan: &Plan) -> Result<Process, Error> {
    with_breakaway(plan.flags, |flags| create(plan, flags))
}

// What `create` gives with `flags`, tried once more without the breakaway where Sylo's job refuses it (access denied); any other answer stands.
fn with_breakaway<T>(flags: PROCESS_CREATION_FLAGS, mut create: impl FnMut(PROCESS_CREATION_FLAGS) -> Result<T, Error>) -> Result<T, Error> {
    match create(flags) {
        Err(error) if flags.contains(CREATE_BREAKAWAY_FROM_JOB) && WIN32_ERROR::from_error(&error) == Some(ERROR_ACCESS_DENIED) => {
            create(flags & !CREATE_BREAKAWAY_FROM_JOB)
        }
        made => made,
    }
}

// The one start of a program, as `plan` says, with `flags`. The thread's handle is let go at once; the process's is held for the wait.
fn create(plan: &Plan, flags: PROCESS_CREATION_FLAGS) -> Result<Process, Error> {
    let (application, folder) = (HSTRING::from(plan.application.as_str()), HSTRING::from(plan.folder.as_str()));
    // The call may write into its command line, so it gets a buffer of its own.
    let mut line: Vec<u16> = plan.command_line.encode_utf16().chain([0]).collect();
    let startup = startup_info();
    let mut made = PROCESS_INFORMATION::default();
    // SAFETY: texts that live through the call, each NUL-ended, and a command line it may write; the person's block, alive and UTF-16 as the flags
    // say; a startup record of the size it gives, and room for the answer. No handle of this process is inherited.
    unsafe {
        CreateProcessW(
            &application,
            Some(PWSTR(line.as_mut_ptr())),
            None,
            None,
            false,
            flags,
            Some(plan.environment.as_ptr()),
            &folder,
            &raw const startup,
            &raw mut made,
        )
    }?;
    // SAFETY: the two handles the call just gave, which nothing else owns.
    let (process, thread) = unsafe { (OwnedHandle::from_raw_handle(made.hProcess.0), OwnedHandle::from_raw_handle(made.hThread.0)) };
    drop(thread);
    Ok(Process { id: made.dwProcessId, handle: Some(process) })
}

// The packaged app `aumid`, started by the system's activation with no argument and no error window of the system's, and the process it names
// opened for the wait. A refused activation started nothing.
fn activate(aumid: &str) -> Result<Process, Refused> {
    let id = activated(aumid).ok_or(Refused::FAILED)?.map_err(|error| Refused::of_error(&error))?;
    Ok(Process::opened(id))
}

// The id of the process the system's activation of `aumid` started, or handed it to, in a single-threaded apartment of its own; `None` where
// none could be had.
fn activated(aumid: &str) -> Option<Result<u32, Error>> {
    in_apartment(|| -> Result<u32, Error> {
        // SAFETY: the system's own class, made in this thread's apartment.
        let manager: IApplicationActivationManager = unsafe { CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_LOCAL_SERVER) }?;
        // SAFETY: an id that lives through the call, no arguments, and a constant option.
        unsafe { manager.ActivateApplication(&HSTRING::from(aumid), PCWSTR::null(), AO_NOERRORUI) }
    })
}

/// What the wait after a start came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Waited {
    /// A window of the program shows: the caller brings it to the front.
    Window,
    /// None showed by the limit, and the process started still runs or ended with exit code 0, as one that handed over to itself already running
    /// or keeps to the notification area does: done, nothing brought.
    Done,
    /// None showed by the limit, and the process ended with another code, or one the system won't say.
    Failed,
    /// The call was stopped.
    Stopped(Stop),
}

/// Waits up to `limit` after a start for a window of the program (`window`, the caller's check), reading `stopped` first in each round and no
/// window once it stops, and says what came of it; the started process's state decides only at the limit.
pub(super) fn wait(process: &Process, limit: Duration, stopped: impl Fn() -> Option<Stop>, window: impl Fn() -> bool) -> Waited {
    let until = Instant::now() + limit;
    let seen = || {
        let stop = stopped();
        let shows = stop.is_none() && window();
        Round { stop, window: shows, process: process.state(), out: Instant::now() >= until }
    };
    waited(seen, || std::thread::sleep(ROUND))
}

/// What one round of the wait saw.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Round {
    stop: Option<Stop>,
    window: bool,
    process: State,
    /// The limit is reached.
    out: bool,
}

// The answer of the first round that decides one, with a pause after each that doesn't.
fn waited(mut seen: impl FnMut() -> Round, mut pause: impl FnMut()) -> Waited {
    loop {
        if let Some(answer) = decided(seen()) {
            return answer;
        }
        pause();
    }
}

// What a round decides, or `None` to wait on: a stop first, then a window, and the process's state only at the limit, as one that ended may have
// handed over to itself already running, whose window may show yet.
fn decided(round: Round) -> Option<Waited> {
    if let Some(stop) = round.stop {
        return Some(Waited::Stopped(stop));
    }
    if round.window {
        return Some(Waited::Window);
    }
    if !round.out {
        return None;
    }
    Some(match round.process {
        State::Running | State::Ended(Some(0)) => Waited::Done,
        State::Ended(_) => Waited::Failed,
    })
}

/// Whether this process runs in session 0, the services' own, where nobody is signed in and there is no desktop (tests skip what needs one).
#[cfg(test)]
pub(super) fn in_session_zero() -> bool {
    use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows::Win32::System::Threading::GetCurrentProcessId;
    let mut session = u32::MAX;
    // SAFETY: this process's own id, and a place for one number.
    unsafe { ProcessIdToSessionId(GetCurrentProcessId(), &mut session) }.is_ok() && session == 0
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::ffi::c_void;
    use std::fs::{self, OpenOptions};
    use std::os::windows::fs::OpenOptionsExt as _;
    use std::os::windows::io::{AsRawHandle as _, FromRawHandle as _, OwnedHandle};
    use std::path::Path;
    use std::time::{Duration, Instant};

    use sylo_host_core::pc_apps::{self, Entry, Level, Link, Listed, Places, Program};
    use sylo_host_core::pc_paths;
    use windows::Win32::Foundation::{
        E_FAIL, ERROR_ACCESS_DENIED, ERROR_BAD_EXE_FORMAT, ERROR_ELEVATION_REQUIRED, ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, ERROR_SUCCESS, HANDLE,
        WAIT_OBJECT_0, WIN32_ERROR,
    };
    use windows::Win32::Storage::FileSystem::{FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT};
    use windows::Win32::System::Com::{
        APTTYPE, APTTYPE_MAINSTA, APTTYPE_STA, APTTYPEQUALIFIER, CLSCTX_INPROC_SERVER, CoCreateInstance, CoGetApartmentType, IPersistFile,
    };
    use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS};
    use windows::Win32::System::IO::DeviceIoControl;
    use windows::Win32::System::JobObjects::{
        IsProcessInJob, JOB_OBJECT_LIMIT_BREAKAWAY_OK, JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JobObjectExtendedLimitInformation, QueryInformationJobObject,
    };
    use windows::Win32::System::Registry::{
        HKEY_CURRENT_USER, KEY_WOW64_32KEY, REG_DWORD, REG_EXPAND_SZ, REG_SAM_FLAGS, REG_SZ, REG_VALUE_TYPE, RegDeleteTreeW, RegSetKeyValueW,
    };
    use windows::Win32::System::Threading::{
        CREATE_BREAKAWAY_FROM_JOB, CREATE_DEFAULT_ERROR_MODE, CREATE_UNICODE_ENVIRONMENT, GetCurrentProcess, STARTUPINFOW, STARTUPINFOW_FLAGS,
        TerminateProcess, WaitForSingleObject,
    };
    use windows::Win32::UI::Shell::{IShellLinkW, SHLoadIndirectString, ShellLink};
    use windows::core::{BOOL, Error, HSTRING, Interface as _, PCWSTR};

    use super::{
        App, Apps, Block, Catalogue, DRIVE_FIXED, EXPLORER, Environment, FLAGS, FRESH, KEEP, MOST_LINK, MOST_MANIFEST_RESOURCE, MOST_PACKAGE_MANIFEST,
        Packages, Plan, Process, Refused, Round, START, Sources, State, VIEWS, View, Waited, Walk, activated, app_paths, apps_folder, behaviours, com_held,
        decided, fixed, folder_of, in_apartment, ini_text, installed, item, level_of, localized_names, manifest_apps, manifest_text, on_a_fixed_drive,
        own_windows, reference, registered, regular_file, shortcuts, start_menu, start_program, started, startup_info, system_form, wait, waited,
        windows_folder, with_breakaway, within,
    };
    use crate::hands::input::NotActed;
    use crate::hands::ops::Code;
    use crate::hands::queue::Stop;
    use crate::hands::testing::TempDir;
    use crate::hands::windows::{files, system};

    const CALCULATOR: &str = "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App";
    const TERMINAL: &str = "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App";
    const NOTEPAD: &str = "Microsoft.WindowsNotepad_8wekyb3d8bbwe";
    /// The control code that sets a reparse point's data (winioctl.h), defined here as the crate's `Win32_System_Ioctl` isn't built.
    const FSCTL_SET_REPARSE_POINT: u32 = 0x0009_00A4;
    const MOUNT_POINT: u32 = 0xA000_0003;

    /// The canonical path of `path` as the standard library finds it, apart from the code under test.
    fn canonical_of(path: &Path) -> String {
        let found = fs::canonicalize(path).expect("there");
        pc_paths::of_final(found.to_str().expect("a Unicode path")).expect("on a drive letter")
    }

    /// A user folder of the test's own, in a temporary folder, with this PC's Windows folder and a folder of Sylo's in its `AppData`: what a test
    /// writes into that `AppData` may be an app, and what it writes anywhere else in it may not, as on a PC.
    fn fixture_places(dir: &TempDir) -> Places {
        let home = canonical_of(dir.path());
        Places { own: vec![format!("{home}/AppData/Sylo")], home, windows: windows_folder().expect("the Windows folder") }
    }

    /// This PC's own places: the user folder Sylo runs in, the Windows folder, and no folder of Sylo's.
    fn this_pc() -> Places {
        Places { home: files::home().expect("a user folder"), windows: windows_folder().expect("the Windows folder"), own: Vec::new() }
    }

    /// A file at `path` that stands for a program: only ever judged, never started, so it holds no program.
    fn program(path: &Path) -> String {
        fs::create_dir_all(path.parent().expect("a folder")).expect("its folder");
        fs::write(path, b"not a program").expect("written");
        canonical_of(path)
    }

    /// A shortcut at `path` to `target`, with `arguments` where given, written by the shell's own `IShellLinkW` in this thread's apartment.
    fn shortcut(path: &Path, target: &str, arguments: Option<&str>) {
        fs::create_dir_all(path.parent().expect("a folder")).expect("its folder");
        // SAFETY: the system's own class and calls, in this thread's apartment, with text that lives through each.
        unsafe {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).expect("a link");
            link.SetPath(&HSTRING::from(target)).expect("its target");
            if let Some(arguments) = arguments {
                link.SetArguments(&HSTRING::from(arguments)).expect("its arguments");
            }
            link.cast::<IPersistFile>().expect("a file").Save(&HSTRING::from(path.as_os_str()), true).expect("saved");
        }
    }

    /// A junction at `link` to the folder `target`, set through the file system's own control code: no privilege needed, and nothing started.
    fn junction(target: &Path, link: &Path) {
        fs::create_dir_all(link).expect("the junction's folder");
        let substitute: Vec<u16> = format!(r"\??\{}", target.display()).encode_utf16().collect();
        let print: Vec<u16> = target.display().to_string().encode_utf16().collect();
        let bytes = |units: usize| u16::try_from(units * 2).expect("a short path");
        // REPARSE_DATA_BUFFER's mount point form: tag, data length, reserved, then the two names' offsets and lengths, then both names ended.
        let mut data = MOUNT_POINT.to_le_bytes().to_vec();
        for field in [bytes(substitute.len() + print.len() + 2) + 8, 0, 0, bytes(substitute.len()), bytes(substitute.len() + 1), bytes(print.len())] {
            data.extend(field.to_le_bytes());
        }
        for unit in substitute.iter().chain(&[0]).chain(&print).chain(&[0]) {
            data.extend(unit.to_le_bytes());
        }
        let folder = OpenOptions::new()
            .write(true)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(link)
            .expect("the junction's folder held");
        let mut returned = 0_u32;
        // SAFETY: an open handle, an input buffer of the size the call is told, no output, and room for the count it returns.
        unsafe {
            DeviceIoControl(
                HANDLE(folder.as_raw_handle()),
                FSCTL_SET_REPARSE_POINT,
                Some(data.as_ptr().cast::<c_void>()),
                u32::try_from(data.len()).expect("a short buffer"),
                None,
                0,
                Some(&raw mut returned),
                None,
            )
        }
        .expect("a junction");
    }

    /// `work`, run in a single-threaded apartment of its own as the catalogue is read; the test fails where the work did.
    fn apartment<T: Send>(work: impl FnOnce() -> T + Send) -> T {
        in_apartment(work).expect("the work ran in an apartment")
    }

    /// The names a list holds by Start's names, sorted.
    fn start_names(entries: &[Entry]) -> Vec<String> {
        let mut names: Vec<String> = entries
            .iter()
            .filter_map(|entry| match &entry.listed {
                Listed::Start(name) => Some(name.clone()),
                Listed::AppPaths(_) => None,
            })
            .collect();
        names.sort();
        names
    }

    fn start(name: &str, program: &str) -> Entry {
        Entry { listed: Listed::Start(name.to_owned()), program: Program::Exe(program.to_owned()) }
    }

    fn sorted(mut entries: Vec<Entry>) -> Vec<Entry> {
        entries.sort_by(|one, other| format!("{one:?}").cmp(&format!("{other:?}")));
        entries
    }

    fn person() -> Environment {
        Environment::of_person().expect("the person's environment")
    }

    // Shortcuts the shell writes read the same from their bytes, and each that names a program is listed by its name: a shortcut's arguments
    // keep out only a program whose app they make, an uninstaller is none, and a target is judged as written and again as the file opened.
    #[test]
    fn shortcuts_the_shell_writes_read_the_same_and_land_in_the_catalogue_by_name() {
        let dir = TempDir::new("apps-start");
        let places = fixture_places(&dir);
        let root = dir.path().join("Start Menu");
        let programs = dir.path().join("AppData").join("Programs");
        let app = program(&programs.join("App").join("app.exe"));
        let python = program(&programs.join("Python").join("python.exe"));
        program(&programs.join("App").join("unins000.exe"));
        program(&dir.path().join("Downloads").join("app.exe"));
        program(&dir.path().join("AppData").join("Sylo").join("sylo.exe"));
        fs::create_dir_all(programs.join("Folder.exe")).expect("a folder named as a program");
        junction(&dir.path().join("Downloads"), &programs.join("Linked"));
        // Through the junction the target is a program in `AppData` as written, and one in Downloads as the file opened.
        let linked = regular_file(&format!("{}/Linked/app.exe", canonical_of(&programs)));
        assert_eq!(linked, Some(format!("{}/Downloads/app.exe", places.home)));
        let system = |name: &str| format!(r"{}\System32\{name}", system_form(&places.windows));
        let wow = format!(r"{}\SysWOW64\charmap.exe", system_form(&places.windows));
        let in_dir = |path: &str| dir.path().join(path).display().to_string();
        let written = [
            ("App.lnk", system_form(&app), None),
            ("Flagged.lnk", system_form(&app), Some("--source-shortcut-location=start-menu")),
            ("Shell.lnk", system("cmd.exe"), Some("/k echo")),
            ("Python.lnk", system_form(&python), Some("-m idlelib")),
            ("Python Bare.lnk", system_form(&python), None),
            (r"Tools\Deep.lnk", system_form(&app), None),
            ("Uninstall App.lnk", system_form(&app), None),
            ("Remover.lnk", in_dir(r"AppData\Programs\App\unins000.exe"), None),
            ("Downloaded.lnk", in_dir(r"Downloads\app.exe"), None),
            ("Own.lnk", in_dir(r"AppData\Sylo\sylo.exe"), None),
            ("Folder.lnk", in_dir(r"AppData\Programs\Folder.exe"), None),
            ("Linked.lnk", in_dir(r"AppData\Programs\Linked\app.exe"), None),
            ("Missing.lnk", in_dir(r"AppData\Programs\App\missing.exe"), None),
            ("Written.lnk", r"%SystemRoot%\System32\cmd.exe".to_owned(), None),
            ("Wow.lnk", wow.clone(), None),
        ];
        fs::create_dir_all(&root).expect("a Start menu");
        let roots = vec![canonical_of(&root)];
        let (inner, read_places) = (root.clone(), places.clone());
        let catalogue = apartment(move || {
            for (name, target, arguments) in &written {
                shortcut(&inner.join(name), target, *arguments);
            }
            fs::write(inner.join("Site.url"), "[InternetShortcut]\r\nURL=https://example.com/\r\n").expect("an address");
            fs::write(inner.join("broken.lnk"), b"not a shortcut").expect("a broken shortcut");
            // Read from their bytes as the shell wrote them: the target as written, and the arguments as given.
            for (name, target, arguments) in written.iter().filter(|(name, ..)| ["App.lnk", "Flagged.lnk", "Shell.lnk", "Python.lnk"].contains(name)) {
                let link = Link::read(&fs::read(inner.join(name)).expect("read")).expect("read whole");
                assert!(link.target.as_deref().is_some_and(|read| pc_paths::same_name(read, target)), "{name}: {link:?}");
                assert_eq!(link.arguments.as_deref(), *arguments, "{name}");
                assert!(!link.darwin, "{name}");
            }
            let written = Link::read(&fs::read(inner.join("Written.lnk")).expect("read")).expect("read whole");
            assert_eq!(written.target_env.as_deref(), Some(r"%SystemRoot%\System32\cmd.exe"), "{written:?}");
            // Two trees listing the same shortcuts list each app once.
            Catalogue::of(&Sources { start: [roots.clone(), roots].concat(), app_paths: Vec::new(), apps_folder: false }, &read_places, &Packages::default())
        });
        // A system program by the disk's own names, as the file opened gives them.
        let on_disk = |path: &str| regular_file(&format!("{}/{path}", places.windows));
        let mut expected = vec![
            start("App", &app),
            start("Flagged", &app),
            start("Python Bare", &python),
            start("Deep", &app),
            start("Written", &on_disk("System32/cmd.exe").expect("cmd.exe")),
        ];
        if on_disk("SysWOW64/charmap.exe").is_some() {
            expected.push(start("Wow", &on_disk("System32/charmap.exe").expect("its namesake")));
        }
        assert_eq!(sorted(catalogue.entries), sorted(expected));
    }

    /// `text` as the system writes a `desktop.ini`: UTF-16 behind its byte order mark.
    fn utf16_file(text: &str) -> Vec<u8> {
        [0xFF, 0xFE].into_iter().chain(text.encode_utf16().flat_map(u16::to_le_bytes)).collect()
    }

    // The name its folder's `desktop.ini` gives a shortcut is the one Start shows, read only from a module the reference names in the Windows
    // folder as written; one written elsewhere, even through a link into that folder, and any other value leave the file's name.
    #[test]
    fn a_shortcuts_name_from_its_folders_desktop_ini_is_read_only_from_a_module_in_the_windows_folder() {
        let dir = TempDir::new("apps-names");
        let places = fixture_places(&dir);
        let root = dir.path().join("Start Menu");
        let app = system_form(&program(&dir.path().join("AppData").join("Programs").join("app.exe")));
        junction(Path::new(&format!(r"{}\System32", system_form(&places.windows))), &dir.path().join("AppData").join("System"));
        let reference = r"@%SystemRoot%\system32\shell32.dll,-21788";
        let through = format!(r"@{}\AppData\System\shell32.dll,-21788", dir.path().display());
        let lines = [
            "[.ShellClassInfo]".to_owned(),
            format!("LocalizedResourceName={reference}"),
            String::new(),
            "[LocalizedFileNames]".to_owned(),
            format!("Local.lnk={reference}"),
            format!("Through.lnk={through}"),
            r"Unknown.lnk=@%NoSuchVariable%\system32\shell32.dll,-21788".to_owned(),
            "Plain.lnk=Plain words".to_owned(),
            r"Numberless.lnk=@%SystemRoot%\system32\shell32.dll".to_owned(),
        ];
        let source = HSTRING::from(format!(r"@{}\system32\shell32.dll,-21788", system_form(&places.windows)));
        let (inner, read_places) = (root.clone(), places.clone());
        let (entries, shown) = apartment(move || {
            for name in ["Local", "Through", "Unknown", "Plain", "Numberless"] {
                shortcut(&inner.join(format!("{name}.lnk")), &app, None);
            }
            fs::write(inner.join("desktop.ini"), utf16_file(&(lines.join("\r\n") + "\r\n"))).expect("written");
            let mut text = vec![0_u16; 1024];
            // SAFETY: text that lives through the call, a buffer it is told the length of, and no reserved pointer.
            unsafe { SHLoadIndirectString(&source, &mut text, None) }.expect("the system's own name");
            let shown = String::from_utf16(&text[..text.iter().position(|&unit| unit == 0).expect("ended")]).expect("text");
            (start_menu(&canonical_of(&inner), START, &read_places, &person(), &Packages::default()), shown)
        });
        assert!(!shown.is_empty() && shown != "Local", "{shown}");
        let mut expected: Vec<String> = ["Numberless", "Plain", "Through", "Unknown"].map(String::from).into_iter().chain([shown.trim().to_owned()]).collect();
        expected.sort();
        assert_eq!(start_names(&entries), expected);
    }

    // A junction in a Start menu tree is never entered, and a tree whose root is one lists nothing, so a link can't bring in what lies elsewhere.
    #[test]
    fn a_junction_in_a_start_menu_tree_is_not_entered_and_a_root_that_is_one_lists_nothing() {
        let dir = TempDir::new("apps-junction");
        let places = fixture_places(&dir);
        let root = dir.path().join("Start Menu");
        let elsewhere = dir.path().join("Elsewhere");
        let app = system_form(&program(&dir.path().join("AppData").join("Programs").join("app.exe")));
        let (inner, outer) = (root.clone(), elsewhere.clone());
        apartment(move || {
            shortcut(&inner.join("Plain").join("Seen.lnk"), &app, None);
            shortcut(&outer.join("Hidden.lnk"), &app, None);
        });
        junction(&elsewhere, &root.join("Linked"));
        junction(&root, &dir.path().join("Root Link"));
        for link in [format!("{}/Linked", canonical_of(&root)), format!("{}/Root Link", canonical_of(dir.path()))] {
            let held = files::Held::open(&link, files::Links::Stay).expect("the junction");
            assert!(sylo_host_core::pc_files::Held::facts(&held).expect("its facts").link, "{link} is a junction");
        }
        // Each tree by its own path, not where a link leads.
        let tree = |name: &str| apartment(|| start_menu(&format!("{}/{name}", canonical_of(dir.path())), START, &places, &person(), &Packages::default()));
        assert_eq!(start_names(&tree("Start Menu")), ["Seen"]);
        assert_eq!(start_names(&tree("Root Link")), Vec::<String>::new());
    }

    // A walk goes only as deep and as far as its limits, the design's for Start (8 folders below its root, 4,000 entries); a shortcut is read only
    // up to its own limit, and no other kind of file is one.
    #[test]
    fn a_walk_goes_only_as_deep_and_as_far_as_its_limits_and_a_shortcut_is_read_only_as_large_as_its_own() {
        assert_eq!((START, MOST_LINK), (Walk { depth: 8, entries: 4000 }, 64 * 1024));
        let dir = TempDir::new("apps-limits");
        let places = fixture_places(&dir);
        let (deep, flat, sizes) = (dir.path().join("Deep"), dir.path().join("Flat"), dir.path().join("Sizes"));
        let app = system_form(&program(&dir.path().join("AppData").join("Programs").join("app.exe")));
        let (inner_deep, inner_flat, inner_sizes) = (deep.clone(), flat.clone(), sizes.clone());
        apartment(move || {
            for (folder, name) in [("", "A"), (r"1", "B"), (r"1\2", "C"), (r"1\2\3", "D")] {
                shortcut(&inner_deep.join(folder).join(format!("{name}.lnk")), &app, None);
            }
            for name in ["E1", "E2", "E3", "E4", "E5"] {
                shortcut(&inner_flat.join(format!("{name}.lnk")), &app, None);
            }
            shortcut(&inner_sizes.join("Plain.lnk"), &app, None);
        });
        let found = |root: &Path, walk: Walk| -> Vec<String> {
            let mut names: Vec<String> = shortcuts(&canonical_of(root), walk, &places, &person()).into_iter().map(|found| found.name).collect();
            names.sort();
            names
        };
        assert_eq!(found(&deep, Walk { depth: 2, entries: 100 }), ["A", "B", "C"]);
        assert_eq!(found(&deep, Walk { depth: 8, entries: 100 }), ["A", "B", "C", "D"]);
        assert_eq!(found(&flat, Walk { depth: 8, entries: 3 }).len(), 3);
        assert_eq!(found(&deep, Walk { depth: 8, entries: 2 }), ["A"], "the root's shortcut and its folder are the two entries met");
        // A shortcut padded to the most read is read; one byte more is no app. A file of any other kind never is one.
        let plain = fs::read(sizes.join("Plain.lnk")).expect("read");
        let padded = |length: u64| -> Vec<u8> { plain.iter().copied().chain(std::iter::repeat(0)).take(usize::try_from(length).expect("a size")).collect() };
        fs::write(sizes.join("Largest.lnk"), padded(MOST_LINK)).expect("written");
        fs::write(sizes.join("Larger.lnk"), padded(MOST_LINK + 1)).expect("written");
        fs::write(sizes.join("broken.lnk"), b"not a shortcut").expect("written");
        fs::write(sizes.join("Plain.url"), "[InternetShortcut]\r\nURL=https://example.com/\r\n").expect("written");
        fs::copy(sizes.join("Plain.lnk"), sizes.join("Plain.pif")).expect("copied");
        fs::copy(sizes.join("Plain.lnk"), sizes.join(".lnk")).expect("copied");
        let listed = apartment(|| start_menu(&canonical_of(&sizes), START, &places, &person(), &Packages::default()));
        assert_eq!(start_names(&listed), ["Largest", "Plain"]);
    }

    // A `desktop.ini` is read as the system writes one, and only its `[LocalizedFileNames]`; a reference is only `@<module>,-<number>`, its module
    // a path on a drive letter once the person's variables are expanded.
    #[test]
    fn a_desktop_ini_is_read_as_the_system_writes_it_and_a_reference_only_in_its_one_form() {
        assert_eq!(ini_text(&utf16_file("[LocalizedFileNames]\r\nA.lnk=@x,-1\r\n")).as_deref(), Some("[LocalizedFileNames]\r\nA.lnk=@x,-1\r\n"));
        assert_eq!(ini_text(&[0xFF, 0xFE, 0x41]), None, "half a unit");
        assert_eq!(ini_text(&[0xEF, 0xBB, 0xBF, 0x43, 0x61, 0x66, 0xC3, 0xA9]).as_deref(), Some("Café"));
        assert_eq!(ini_text(b"Caf\xE9"), None, "an ANSI page, which is not known");
        assert_eq!(ini_text(b"plain").as_deref(), Some("plain"));
        let text = "[.ShellClassInfo]\nX.lnk=@x,-1\n[localizedfilenames]\n  A.lnk = @a,-1  \r\n;B.lnk=@b,-2\nno value\n[Other]\nC.lnk=@c,-3\n";
        assert_eq!(localized_names(text), [("A.lnk".to_owned(), "@a,-1".to_owned())]);
        let expand = |name: &str| name.eq_ignore_ascii_case("SystemRoot").then(|| r"C:\Windows".to_owned());
        assert_eq!(reference(r"@%SystemRoot%\system32\shell32.dll,-21788", &expand), Some(("/C:/Windows/system32/shell32.dll".to_owned(), 21788)));
        assert_eq!(reference(r#" @"%systemroot%\system32\shell32.dll",-7 "#, &expand), Some(("/C:/Windows/system32/shell32.dll".to_owned(), 7)));
        for value in [
            r"@shell32.dll,-1",
            r"@C:\Windows\x.dll,1",
            r"@C:\Windows\x.dll,-",
            r"@C:\Windows\x.dll,-1a",
            r"C:\Windows\x.dll,-1",
            r"@\\server\share\x.dll,-1",
            r"@%Nowhere%\x.dll,-1",
            r"@C:\Windows\..\Users\x.dll,-1",
            r"@C:\Windows\x.dll,-99999999999",
            "Plain words",
        ] {
            assert_eq!(reference(value, &expand), None, "{value}");
        }
        assert_eq!(system_form("/C:/Windows/System32/shell32.dll"), r"C:\Windows\System32\shell32.dll");
        assert!(within("/C:/Windows/System32/x.dll", "/C:/WINDOWS") && within("/C:/Windows", "/C:/Windows"));
        assert!(!within("/C:/WindowsApps/x.dll", "/C:/Windows") && !within("/D:/Windows/x.dll", "/C:/Windows"));
    }

    /// A key under the person's own hive for one test, taken away whole when it drops.
    struct TestKey(String);

    impl TestKey {
        fn new(name: &str) -> Self {
            Self(format!(r"Software\im.sylo.desktop.test-{name}-{}", std::process::id()))
        }

        // The value `name` (the default for `None`) of the subkey `subkey`, of `kind` holding `data`.
        fn set(&self, subkey: &str, name: Option<&str>, kind: REG_VALUE_TYPE, data: &[u8]) {
            let (key, name) = (HSTRING::from(format!(r"{}\{subkey}", self.0)), name.map(HSTRING::from));
            let name = name.as_ref().map_or(PCWSTR::null(), |name| PCWSTR(name.as_ptr()));
            let size = u32::try_from(data.len()).expect("a short value");
            // SAFETY: a key name and a value name or none that live through the call, and data of the size it is told; the keys are made.
            let set = unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, &key, name, kind.0, Some(data.as_ptr().cast::<c_void>()), size) };
            assert_eq!(set, ERROR_SUCCESS, "{subkey}");
        }

        fn text(&self, subkey: &str, name: Option<&str>, kind: REG_VALUE_TYPE, text: &str) {
            let data: Vec<u8> = text.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect();
            self.set(subkey, name, kind, &data);
        }
    }

    impl Drop for TestKey {
        fn drop(&mut self) {
            // SAFETY: a key name that lives through the call; the key is this test's own, and goes with all it holds.
            let _ = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, &HSTRING::from(self.0.as_str())) };
        }
    }

    // An App Paths key lists the program its default value names, by the key's name, `%VAR%` expanded from the person's environment and never
    // this process's; a key not named for a program, a value of another kind and a target where no app may be name nothing.
    #[test]
    fn an_app_paths_key_lists_the_program_its_default_value_names_by_its_own_name() {
        let dir = TempDir::new("apps-app-paths");
        let places = fixture_places(&dir);
        let app = program(&dir.path().join("AppData").join("Programs").join("app.exe"));
        program(&dir.path().join("Downloads").join("app.exe"));
        let key = TestKey::new("app-paths");
        key.text("App.exe", None, REG_SZ, &format!("\"{}\"", system_form(&app)));
        key.text("Written.exe", None, REG_EXPAND_SZ, r"%SystemRoot%\System32\cmd.exe");
        key.text("Path.exe", None, REG_SZ, &system_form(&app));
        key.text("Path.exe", Some("Path"), REG_SZ, r"C:\Elsewhere");
        key.text("NoDefault.exe", Some("Path"), REG_SZ, &system_form(&app));
        key.set("Number.exe", None, REG_DWORD, &1_u32.to_le_bytes());
        key.text("Empty.exe", None, REG_SZ, "");
        key.text("library.dll", None, REG_SZ, &system_form(&app));
        key.text(".exe", None, REG_SZ, &system_form(&app));
        key.text("Downloads.exe", None, REG_SZ, &format!(r"{}\Downloads\app.exe", dir.path().display()));
        // A variable only this process has (cargo's own path, which the person's sign-in never sets) expands to nothing here.
        let process_only = std::env::var("CARGO").ok().filter(|_| person().get("CARGO").is_none());
        if process_only.is_some() {
            key.text("Process.exe", None, REG_EXPAND_SZ, "%CARGO%");
        }
        let listed = apartment(|| registered(HKEY_CURRENT_USER, &key.0, REG_SAM_FLAGS(0), &places, &person(), &Packages::default()));
        let cmd = listed.iter().find_map(|entry| match (&entry.listed, &entry.program) {
            (Listed::AppPaths(name), Program::Exe(path)) if name == "Written.exe" => Some(path.clone()),
            _ => None,
        });
        assert!(cmd.as_deref().is_some_and(|cmd| pc_paths::same_name(cmd, &format!("{}/System32/cmd.exe", places.windows))), "{cmd:?}");
        let by_key = |name: &str, path: &str| Entry { listed: Listed::AppPaths(name.to_owned()), program: Program::Exe(path.to_owned()) };
        let expected = vec![by_key("App.exe", &app), by_key("Path.exe", &app), by_key("Written.exe", cmd.as_deref().expect("cmd"))];
        assert_eq!(sorted(listed), sorted(expected));
        if process_only.is_none() {
            println!("CARGO is not set only in this process: the process's own environment is not checked");
        }
    }

    // App Paths are read in both views of the machine's hive and in the person's: Windows PowerShell, which every Windows 11 registers, is listed
    // in each of the machine's views as the program in `System32`.
    #[test]
    fn app_paths_are_read_in_both_views_of_the_machines_hive_and_in_the_persons() {
        assert_eq!(VIEWS, [View::Machine64, View::Machine32, View::Person]);
        assert_eq!(View::Machine32.key().1, KEY_WOW64_32KEY);
        assert_eq!(Sources::this_pc().app_paths, VIEWS.to_vec());
        let places = this_pc();
        let powershell = format!("{}/System32/WindowsPowerShell/v1.0/powershell.exe", places.windows);
        if regular_file(&powershell).is_none() {
            println!("no Windows PowerShell on this PC: nothing to check");
            return;
        }
        let (environment, packages) = (person(), Packages::default());
        let views: Vec<(View, Vec<Entry>)> = VIEWS.iter().map(|&view| (view, apartment(|| app_paths(view, &places, &environment, &packages)))).collect();
        for (view, entries) in &views {
            println!("{view:?}: {} programs listed", entries.len());
            if *view == View::Person {
                continue;
            }
            let found = entries.iter().find(|entry| matches!(&entry.listed, Listed::AppPaths(key) if key.eq_ignore_ascii_case("PowerShell.exe")));
            assert!(matches!(found.map(|entry| &entry.program), Some(Program::Exe(path)) if pc_paths::same_name(path, &powershell)), "{view:?}: {found:?}");
        }
        println!("the machine's two views list the same programs: {}", sorted(views[0].1.clone()) == sorted(views[1].1.clone()));
    }

    // The shell's Apps folder lists packaged apps by their ids, `<family>!<app>` of a family the person has installed, each with the name Start
    // shows; a package's manifest says which draw their own windows: Calculator is drawn in the system's frame, Windows Terminal draws its own.
    #[test]
    fn the_apps_folder_lists_packaged_apps_by_id_and_name_and_their_manifests_say_which_draw_their_own_windows() {
        let places = this_pc();
        let packages = Packages::default();
        let entries = apartment(|| apps_folder(&places, &packages));
        let packaged: Vec<(String, String)> = entries
            .iter()
            .filter_map(|entry| match (&entry.listed, &entry.program) {
                (Listed::Start(name), Program::Packaged { aumid, .. }) => Some((aumid.clone(), name.clone())),
                _ => None,
            })
            .collect();
        println!("{} packaged apps listed", packaged.len());
        assert!(!packaged.is_empty());
        for (aumid, name) in &packaged {
            let (family, app) = aumid.split_once('!').expect("an app user model id");
            assert!(!family.is_empty() && !app.is_empty() && !name.trim().is_empty(), "{aumid}");
            assert!(!installed(family).is_empty(), "{aumid}: of a family the person has a package of");
        }
        for (aumid, exe, own) in [(CALCULATOR, "CalculatorApp.exe", false), (TERMINAL, "WindowsTerminal.exe", true)] {
            let Some((_, name)) = packaged.iter().find(|(id, _)| id.eq_ignore_ascii_case(aumid)) else {
                println!("{aumid} is not installed here: not checked");
                continue;
            };
            let facts = packages.facts(aumid).expect("its manifest read");
            assert_eq!((facts.exe.as_deref(), facts.own_windows), (Some(exe), own), "{aumid}");
            assert!(facts.program.as_deref().is_some_and(|program| program.ends_with(exe) && regular_file(program).is_some()), "{facts:?}");
            assert_eq!(pc_apps::policy_exe(&facts.packaged(aumid)), if own { "windowsterminal" } else { "applicationframehost" });
            println!("{aumid}: {name}, own windows {own}");
        }
        // Once a package is read, its app is listed with its facts, so its program's file name finds it too.
        let again = apartment(|| apps_folder(&places, &packages));
        if let Some(terminal) = again.iter().find(|entry| matches!(&entry.program, Program::Packaged { aumid, .. } if aumid.eq_ignore_ascii_case(TERMINAL))) {
            assert!(matches!(&terminal.program, Program::Packaged { exe: Some(exe), own_windows: true, .. } if exe == "WindowsTerminal.exe"), "{terminal:?}");
        }
    }

    // An Apps folder item is a packaged app only when its parsing name is an app user model id of a family the person has a package of, as a
    // shortcut's item may carry any id; File Explorer, which is no package, is the Windows folder's program.
    #[test]
    fn an_apps_folder_item_is_an_app_only_for_a_family_the_person_has_installed() {
        let places = this_pc();
        let packages = Packages::default();
        let none = |_: &str| Vec::<String>::new();
        let one = |family: &str| -> Vec<String> {
            (family == "Example.Fixture_8wekyb3d8bbwe").then(|| "Example.Fixture_1.0.0.0_x64__8wekyb3d8bbwe".to_owned()).into_iter().collect()
        };
        let id = "Example.Fixture_8wekyb3d8bbwe!App";
        assert_eq!(item(id, "Fixture", &places, &none, &packages), None, "no package of that family");
        let packaged =
            Entry { listed: Listed::Start("Fixture".to_owned()), program: Program::Packaged { aumid: id.to_owned(), exe: None, own_windows: false } };
        assert_eq!(item(id, " Fixture ", &places, &one, &packages), Some(packaged));
        for parsing in [
            "Chrome",
            "Microsoft.AutoGenerated.{0A1B2C3D-0000-0000-0000-000000000000}",
            r"{6D809377-6AF0-444B-8957-A3773F02200E}\Example\app.exe",
            "Example.Fixture_8wekyb3d8bbwe!App!More",
            "!App",
            "Example.Fixture_8wekyb3d8bbwe!",
            r"Example.Fixture_8wekyb3d8bbwe!App\x",
        ] {
            assert_eq!(item(parsing, "Fixture", &places, &one, &packages), None, "{parsing}");
        }
        assert_eq!(item(id, "  ", &places, &one, &packages), None, "no name");
        let explorer = item(EXPLORER, "File Explorer", &places, &none, &packages).expect("File Explorer");
        assert_eq!(explorer.listed, Listed::Start("File Explorer".to_owned()));
        assert!(matches!(&explorer.program, Program::Exe(path) if pc_paths::same_name(path, &format!("{}/explorer.exe", places.windows))), "{explorer:?}");
    }

    // File Explorer, whose Start entry is a shell folder and no file, is listed by its name as the Windows folder's `explorer.exe`.
    #[test]
    fn file_explorer_is_listed_as_the_windows_folders_explorer() {
        let places = this_pc();
        let entries = apartment(|| apps_folder(&places, &Packages::default()));
        let explorer = format!("{}/explorer.exe", places.windows);
        let found: Vec<&Entry> = entries.iter().filter(|entry| matches!(&entry.program, Program::Exe(path) if pc_paths::same_name(path, &explorer))).collect();
        if found.is_empty() && super::in_session_zero() {
            eprintln!("SKIPPED File Explorer in the Start menu's apps: session 0 has no desktop, and the apps folder does not list it there");
        } else {
            assert_eq!(found.len(), 1, "{found:?}");
            assert!(matches!(&found[0].listed, Listed::Start(name) if !name.trim().is_empty()));
            println!("File Explorer is listed as {:?}", found[0].listed);
        }
        assert!(!entries.iter().any(|entry| matches!(&entry.program, Program::Packaged { aumid, .. } if aumid.starts_with(EXPLORER))));
    }

    // A listed program is an app only on a fixed disk, as the system says of its drive's root: the system's own programs are on one, and a
    // removable or network drive, a disc, a RAM disk, a drive the system can't name and a letter with no volume hold no app.
    #[test]
    fn a_listed_program_is_an_app_only_on_a_fixed_drive() {
        // The other drive types of WinBase.h, by name.
        let others = [("DRIVE_UNKNOWN", 0), ("DRIVE_NO_ROOT_DIR", 1), ("DRIVE_REMOVABLE", 2), ("DRIVE_REMOTE", 4), ("DRIVE_CDROM", 5), ("DRIVE_RAMDISK", 6)];
        for (name, drive_type) in others {
            assert!(!fixed(drive_type), "{name}");
        }
        assert!(DRIVE_FIXED == 3 && fixed(DRIVE_FIXED));
        let cmd = format!("{}/System32/cmd.exe", windows_folder().expect("the Windows folder"));
        assert!(on_a_fixed_drive(&cmd), "{cmd}");
        for not_canonical in ["", "C:/Windows/System32/cmd.exe", "/c:/Windows/System32/cmd.exe", r"\\server\share\app.exe"] {
            assert!(!on_a_fixed_drive(not_canonical), "{not_canonical}");
        }
        let unused = ('D'..='Z').rev().find(|letter| !Path::new(&format!("{letter}:\\")).exists());
        if let Some(letter) = unused {
            assert!(!on_a_fixed_drive(&format!("/{letter}:/Apps/app.exe")), "{letter}: has no volume");
        }
    }

    // A listed program in the packages' folder is the app of the installed package whose manifest names it, as App Paths' `notepad.exe` is
    // Notepad's package; one no installed package's app is, and one not in a package's folder, are none.
    #[test]
    fn a_listed_program_in_the_packages_folder_is_its_packages_app_or_none() {
        let places = this_pc();
        let packages = Packages::default();
        let listed = apartment(|| app_paths(View::Person, &places, &person(), &packages));
        let notepad = listed.iter().find(|entry| matches!(&entry.listed, Listed::AppPaths(key) if key.eq_ignore_ascii_case("notepad.exe")));
        let full_names = installed(NOTEPAD);
        match (notepad, full_names.first()) {
            (Some(notepad), Some(_)) => {
                let expected = Program::Packaged { aumid: format!("{NOTEPAD}!App"), exe: Some("Notepad.exe".to_owned()), own_windows: true };
                assert_eq!(notepad.program, expected);
            }
            _ => println!("no Notepad package registered under App Paths here: not checked"),
        }
        let home = places.home.clone();
        apartment(|| {
            for path in [
                "/C:/Program Files/WindowsApps/Example.Fixture_1.0.0.0_x64__8wekyb3d8bbwe/app.exe".to_owned(),
                "/C:/Program Files/WindowsApps/app.exe".to_owned(),
                format!("{home}/AppData/Local/Microsoft/WindowsApps/notepad.exe"),
            ] {
                assert_eq!(packages.holding(&path), None, "{path}");
            }
            if let Some(full_name) = full_names.first() {
                let folder = packages.package(full_name).expect("Notepad's package").folder.clone();
                assert_eq!(packages.holding(&format!("{folder}/Notepad/Other.exe")), None, "no app's program");
            }
        });
    }

    /// A package manifest the system's reader takes, listing one app for each of `applications`' attributes.
    fn package_manifest(applications: &[&str]) -> String {
        let visuals = concat!(
            r#"<uap:VisualElements DisplayName="Fixture" Description="Fixture" BackgroundColor="transparent""#,
            r#" Square150x150Logo="a.png" Square44x44Logo="b.png" />"#,
        );
        let head = [
            r#"<?xml version="1.0" encoding="utf-8"?>"#,
            r#"<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10""#,
            r#"  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10""#,
            r#"  xmlns:uap10="http://schemas.microsoft.com/appx/manifest/uap/windows10/10""#,
            r#"  xmlns:later="http://schemas.microsoft.com/appx/manifest/uap/windows10/10""#,
            r#"  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities""#,
            r#"  IgnorableNamespaces="uap uap10 rescap">"#,
            r#"  <Identity Name="Example.Fixture" Publisher="CN=Example" Version="1.0.0.0" ProcessorArchitecture="x64" />"#,
            "  <Properties><DisplayName>Fixture</DisplayName><PublisherDisplayName>Example</PublisherDisplayName><Logo>logo.png</Logo></Properties>",
            r#"  <Dependencies><TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.26100.0" /></Dependencies>"#,
            r#"  <Resources><Resource Language="en-us" /></Resources>"#,
            "  <Applications>",
        ];
        let tail = ["  </Applications>", r#"  <Capabilities><rescap:Capability Name="runFullTrust" /></Capabilities>"#, "</Package>"];
        let applications = applications.iter().map(|attributes| format!("    <Application {attributes}>\n      {visuals}\n    </Application>"));
        head.into_iter().map(str::to_owned).chain(applications).chain(tail.into_iter().map(str::to_owned)).collect::<Vec<_>>().join("\n")
    }

    // A package's manifest says which of its apps draw their own windows: a desktop program by its entry point or its runtime behaviour, under
    // whatever prefix the manifest binds that one's namespace to; any other app is drawn in the system's frame.
    #[test]
    fn a_packages_manifest_says_which_of_its_apps_draw_their_own_windows() {
        assert!(own_windows(Some("Windows.FullTrustApplication"), None));
        assert!(own_windows(Some("Windows.PartialTrustApplication"), Some("packagedClassicApp")));
        assert!(own_windows(None, Some("win32App")));
        for (entry_point, behaviour) in
            [(Some("App.App"), None), (Some("App.App"), Some("windowsApp")), (None, Some("")), (Some("windows.fulltrustapplication"), None)]
        {
            assert!(!own_windows(entry_point, behaviour), "{entry_point:?} {behaviour:?}");
        }
        let dir = TempDir::new("apps-manifest");
        let path = dir.path().join("AppxManifest.xml");
        let manifest = package_manifest(&[
            r#"Id="Desktop" Executable="Desktop\desktop.exe" EntryPoint="Windows.FullTrustApplication""#,
            concat!(
                r#"Id="Classic" Executable="classic.exe" EntryPoint="Windows.PartialTrustApplication""#,
                r#" uap10:RuntimeBehavior="packagedClassicApp" uap10:TrustLevel="appContainer""#,
            ),
            r#"Id="Plain" Executable="plain.exe" later:RuntimeBehavior="win32App" later:TrustLevel="mediumIL""#,
            r#"Id="Framed" Executable="framed.exe" EntryPoint="Framed.App""#,
            r#"Id="Windowed" Executable="windowed.exe" EntryPoint="Windowed.App" uap10:RuntimeBehavior="windowsApp""#,
            r#"Id="Page" StartPage="index.html""#,
        ]);
        fs::write(&path, &manifest).expect("written");
        let canonical = canonical_of(&path);
        let read = apartment(|| manifest_apps(&canonical)).expect("the manifest read");
        let app = |id: &str, executable: Option<&str>, own_windows: bool| App { id: id.to_owned(), executable: executable.map(str::to_owned), own_windows };
        assert_eq!(
            read,
            [
                app("Desktop", Some(r"Desktop\desktop.exe"), true),
                app("Classic", Some("classic.exe"), true),
                app("Plain", Some("plain.exe"), true),
                app("Framed", Some("framed.exe"), false),
                app("Windowed", Some("windowed.exe"), false),
                app("Page", None, false),
            ]
        );
        assert_eq!(read[0].file().as_deref(), Some("desktop.exe"));
        assert_eq!(read[0].program("/C:/Program Files/WindowsApps/Example").as_deref(), Some("/C:/Program Files/WindowsApps/Example/Desktop/desktop.exe"));
        assert_eq!(app("Up", Some(r"..\up.exe"), true).program("/C:/Program Files/WindowsApps/Example"), None);
        assert_eq!((read[5].file(), read[5].program("/C:/x")), (None, None));
        // What the schema refuses, a document type, and a manifest past the most read list no app.
        let refused = |text: &[u8]| {
            fs::write(&path, text).expect("written");
            apartment(|| manifest_apps(&canonical))
        };
        assert_eq!(refused(b"<Package />"), None, "a manifest the schema refuses");
        let typed = manifest.replacen("<Package ", "<!DOCTYPE Package [<!ENTITY more \"x\">]>\n<Package ", 1);
        assert_eq!(refused(typed.as_bytes()), None, "a document type");
        let padding = usize::try_from(MOST_PACKAGE_MANIFEST).expect("a size") + 1 - manifest.len();
        assert_eq!(refused(format!("{manifest}<!--{}-->", " ".repeat(padding)).as_bytes()), None, "larger than the most read");
        let within_most = format!("{manifest}<!--{}-->", " ".repeat(padding - 8));
        assert_eq!(refused(within_most.as_bytes()).map(|apps| apps.len()), Some(6), "as large as the most read");
        let pairs = |pairs: &[(&str, &str)]| pairs.iter().map(|&(id, behaviour)| (id.to_owned(), behaviour.to_owned())).collect::<Vec<_>>();
        let expected =
            pairs(&[("Desktop", ""), ("Classic", "packagedClassicApp"), ("Plain", "win32App"), ("Framed", ""), ("Windowed", "windowsApp"), ("Page", "")]);
        assert_eq!(apartment(|| behaviours(&manifest)), Some(expected), "by its namespace, under either prefix");
        let elsewhere = manifest.replace("foundation/windows10\"", "foundation/elsewhere\"");
        assert_eq!(apartment(|| behaviours(&elsewhere)), Some(Vec::new()), "no app in a package's own namespace");
    }

    // What a program's manifest asks to run as, read as data: Notepad asks for the person's standing or says nothing, never more, and the
    // System Configuration tool asks for an administrator's.
    #[test]
    fn notepad_asks_for_the_persons_standing_or_says_nothing_and_msconfig_for_an_administrators() {
        let windows = windows_folder().expect("the Windows folder");
        let msconfig = format!("{windows}/System32/msconfig.exe");
        match regular_file(&msconfig) {
            Some(msconfig) => assert_eq!(level_of(&msconfig), Level::Elevated),
            None => println!("no msconfig.exe on this PC: its level is not checked"),
        }
        let packaged = Packages::default().facts(&format!("{NOTEPAD}!App")).and_then(|facts| facts.program);
        let classic = [format!("{windows}/System32/notepad.exe"), format!("{windows}/notepad.exe")].into_iter().filter_map(|path| regular_file(&path));
        let notepads: Vec<String> = packaged.into_iter().chain(classic).collect();
        assert!(!notepads.is_empty(), "a Notepad of some kind");
        for notepad in &notepads {
            let level = level_of(notepad);
            assert!(matches!(level, Level::Invoker | Level::Unknown), "{notepad}: {level:?}");
            println!("{notepad}: {level:?}");
        }
        let dir = TempDir::new("apps-level");
        let fake = program(&dir.path().join("fake.exe"));
        assert_eq!(level_of(&fake), Level::Unknown, "no program");
        assert_eq!(level_of(&format!("{}/missing.exe", canonical_of(dir.path()))), Level::Unknown);
        assert_eq!(level_of(r"C:\Windows\System32\msconfig.exe"), Level::Unknown, "not canonical");
        let elevated = r#"<assembly><trustInfo><security><requestedPrivileges><requestedExecutionLevel level="requireAdministrator"/>"#;
        let wide: Vec<u8> = [0xFF, 0xFE].into_iter().chain(elevated.encode_utf16().flat_map(u16::to_le_bytes)).collect();
        assert_eq!(manifest_text(&wide), elevated);
        assert_eq!(manifest_text(&[[0xEF, 0xBB, 0xBF].as_slice(), elevated.as_bytes()].concat()), elevated);
        assert_eq!(pc_apps::level(&manifest_text(&[elevated.as_bytes(), &[0xFF, 0xC0]].concat())), Level::Elevated, "a byte that doesn't decode");
    }

    // A program's manifest resource is copied only as far as `MOST_MANIFEST_RESOURCE`, whatever size its entry claims, which still holds all the
    // text `pc_apps::level` reads of a UTF-16 one: an administrator's level near the end of that text is found in what is copied.
    #[test]
    fn a_manifest_resource_is_copied_only_as_far_as_its_level_is_read() {
        let code = include_str!("apps.rs").split("#[cfg(test)]").next().expect("the module's code");
        let copy = code.split("fn manifest_bytes(").nth(1).and_then(|rest| rest.split("\n}\n").next()).expect("manifest_bytes");
        assert!(copy.contains("let kept = size.min(MOST_MANIFEST_RESOURCE);") && copy.contains("from_raw_parts(start.cast::<u8>(), kept)"), "{copy}");
        let elevated = r#"<trustInfo><security><requestedPrivileges><requestedExecutionLevel level="requireAdministrator"/>"#;
        let text = format!("<assembly><!--{}-->{elevated}<!--{}--></assembly>", "x".repeat(60 * 1024), "y".repeat(10 * 1024));
        let wide: Vec<u8> = [0xFF, 0xFE].into_iter().chain(text.encode_utf16().flat_map(u16::to_le_bytes)).collect();
        assert!(wide.len() > MOST_MANIFEST_RESOURCE, "{}", wide.len());
        assert_eq!(pc_apps::level(&manifest_text(&wide[..MOST_MANIFEST_RESOURCE])), Level::Elevated);
    }

    // The environment `%VAR%` expands from is the one the system builds for the person's sign-in: nothing only this process has, and the user
    // folder of the person's profile; names are compared ignoring case.
    #[test]
    fn the_persons_environment_is_their_sign_ins_and_not_this_processs() {
        let environment = person();
        let profile = environment.get("USERPROFILE").expect("the profile");
        assert_eq!(environment.get("userprofile").as_deref(), Some(profile.as_str()));
        assert_eq!(files::text_of_system(&profile).and_then(|text| files::resolve(&text).ok()), files::home(), "{profile}");
        match std::env::var("CARGO_MANIFEST_DIR") {
            Ok(_) => assert_eq!(environment.get("CARGO_MANIFEST_DIR"), None, "set only in this process"),
            Err(_) => println!("CARGO_MANIFEST_DIR is not set in this process: nothing only it has is checked"),
        }
        let block: Vec<u16> = "=C:=C:\\x\0Path=C:\\Windows\0windir=C:\\Windows\0\0Later=no\0\0".encode_utf16().collect();
        let read = Environment::of_block(&block);
        assert_eq!(read, Environment(vec![("Path".to_owned(), r"C:\Windows".to_owned()), ("windir".to_owned(), r"C:\Windows".to_owned())]));
        assert_eq!(read.get("WINDIR").as_deref(), Some(r"C:\Windows"));
        assert_eq!(read.get("Later"), None, "past the block's end");
        assert_eq!(Environment::of_block(&[0, 0]), Environment::default());
    }

    fn version(catalogue: &Catalogue) -> Option<String> {
        catalogue.entries.first().map(|entry| format!("{:?}", entry.listed))
    }

    // A catalogue stands for a minute, and a name that finds nothing in one older than five seconds is looked for in one built again, once; a
    // catalogue of other places is never the one asked for.
    #[test]
    fn a_catalogue_is_kept_a_minute_and_built_again_once_for_a_name_found_nowhere_in_one_older_than_five_seconds() {
        assert_eq!((KEEP, FRESH), (Duration::from_secs(60), Duration::from_secs(5)));
        let apps = Apps::default();
        let builds = Cell::new(0_usize);
        let build = || {
            builds.set(builds.get() + 1);
            Catalogue { entries: vec![Entry { listed: Listed::Start(format!("build {}", builds.get())), program: Program::Exe("/C:/a.exe".to_owned()) }] }
        };
        let places = Places { home: "/C:/Users/ana".to_owned(), windows: "/C:/Windows".to_owned(), own: Vec::new() };
        let start = Instant::now();
        let at = |seconds: u64| start + Duration::from_secs(seconds);
        let any = |entries: &[Entry]| Some(version(&Catalogue { entries: entries.to_vec() }).expect("an entry"));
        let nothing = |_: &[Entry]| None::<String>;
        let found = |seconds: u64, find: &dyn Fn(&[Entry]) -> Option<String>| apps.find_at(at(seconds), &places, build, find);
        assert_eq!(found(0, &any).as_deref(), Some(r#"Start("build 1")"#));
        assert_eq!(found(59, &any).as_deref(), Some(r#"Start("build 1")"#), "kept for a minute");
        assert_eq!(found(60, &any).as_deref(), Some(r#"Start("build 2")"#), "built again after one");
        assert_eq!((found(65, &nothing), builds.get()), (None, 2), "five seconds old: nothing is built for a name that finds nothing");
        assert_eq!((found(66, &nothing), builds.get()), (None, 3), "older: built again once, and still nothing");
        assert_eq!(found(66, &any).as_deref(), Some(r#"Start("build 3")"#), "the one built again is kept");
        let later = |entries: &[Entry]| version(&Catalogue { entries: entries.to_vec() }).filter(|version| version != r#"Start("build 3")"#);
        assert_eq!(found(72, &later).as_deref(), Some(r#"Start("build 4")"#), "a name found only in the one built again");
        let other = Places { home: "/C:/Users/bea".to_owned(), ..places.clone() };
        assert_eq!(apps.find_at(at(72), &other, build, any).as_deref(), Some(r#"Start("build 5")"#), "other places");
    }

    // The catalogue is read on a thread of its own in a single-threaded apartment, as the shell's objects ask.
    #[test]
    fn the_catalogue_is_read_in_a_single_threaded_apartment_of_its_own() {
        let caller = std::thread::current().id();
        let (kind, thread) = apartment(|| {
            let (mut kind, mut qualifier) = (APTTYPE::default(), APTTYPEQUALIFIER::default());
            // SAFETY: room for the two values the call writes.
            unsafe { CoGetApartmentType(&raw mut kind, &raw mut qualifier) }.expect("an apartment");
            (kind, std::thread::current().id())
        });
        // The process's first such apartment is its main one, single-threaded all the same.
        assert!(kind == APTTYPE_STA || kind == APTTYPE_MAINSTA, "{kind:?}");
        assert_ne!(thread, caller);
    }

    // COM is held up before this file makes any apartment, so the XML parser's factory, which windows-rs keeps for the run, still has its code
    // when one apartment comes after another that was the process's last: run alone, a second use of it crashed without the hold.
    #[test]
    fn com_is_held_before_any_apartment_so_a_kept_factory_outlives_each() {
        let code = include_str!("apps.rs").split("#[cfg(test)]").next().expect("the module's code");
        let made = code.split("fn in_apartment<").nth(1).and_then(|rest| rest.split("\n}\n").next()).expect("in_apartment");
        assert!(made.find("com_held()").is_some_and(|held| made.find("std::thread::scope").is_some_and(|scope| held < scope)), "{made}");
        assert_eq!(code.matches("CoInitializeEx(").count(), 1, "one place makes an apartment");
        assert!(com_held());
        let text =
            r#"<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"><Applications><Application Id="A" /></Applications></Package>"#;
        for round in ["first", "second", "third"] {
            assert_eq!(apartment(|| behaviours(text)), Some(vec![("A".to_owned(), String::new())]), "{round}");
        }
    }

    #[test]
    #[ignore = "a timing on this PC, run by hand"]
    fn the_whole_catalogue_builds_on_this_pc() {
        let places = this_pc();
        // Each part first, while nothing of it is warm, then the whole twice.
        let parts = apartment(|| {
            let (environment, packages) = (person(), Packages::default());
            let timed = |part: &dyn Fn() -> usize| {
                let since = Instant::now();
                (part(), since.elapsed())
            };
            let sources = Sources::this_pc();
            let start = timed(&|| sources.start.iter().map(|root| start_menu(root, START, &places, &environment, &packages).len()).sum());
            let registered = timed(&|| VIEWS.iter().map(|&view| app_paths(view, &places, &environment, &packages).len()).sum());
            let folder = timed(&|| apps_folder(&places, &packages).len());
            [("Start", start), ("App Paths", registered), ("the Apps folder", folder)]
        });
        for (part, (listed, took)) in parts {
            println!("{part} alone, cold: {took:?}, {listed} listed");
        }
        let packages = Packages::default();
        for round in ["first", "second"] {
            let since = Instant::now();
            let catalogue = Catalogue::build(&places, &packages);
            let took = since.elapsed();
            let count = |kind: fn(&Entry) -> bool| catalogue.entries.iter().filter(|entry| kind(entry)).count();
            let shortcuts = count(|entry| matches!((&entry.listed, &entry.program), (Listed::Start(_), Program::Exe(_))));
            let registered = count(|entry| matches!(entry.listed, Listed::AppPaths(_)));
            let packaged = count(|entry| matches!((&entry.listed, &entry.program), (Listed::Start(_), Program::Packaged { .. })));
            println!(
                "{round} build: {took:?}, {} entries: {shortcuts} by Start to programs, {registered} from App Paths, {packaged} packaged",
                catalogue.entries.len()
            );
            assert!(!catalogue.entries.is_empty());
        }
    }

    /// An app user model id no package has.
    const MISSING: &str = "Example.Fixture_8wekyb3d8bbwe!App";

    fn elevated() -> Refused {
        Refused { code: Code::ProtectedApp, detail: Some("elevated") }
    }

    // A program is started by its full path as the application, its quoted path alone as the command line and its own folder as the current one,
    // with the flags the start names, the person's environment block and no handle; with no block, or no canonical path, nothing is planned.
    #[test]
    fn a_programs_start_is_planned_by_its_path_alone_in_its_own_folder_with_the_persons_environment_and_no_handle() {
        let dir = TempDir::new("apps-plan");
        let path = program(&dir.path().join("Program Files").join("App").join("app.exe"));
        let written = system_form(&path);
        let plan = Plan::of(&path, Block::of_person()).expect("a plan");
        assert_eq!(plan.application, written);
        assert_eq!(plan.command_line, format!("\"{written}\""), "the quoted path alone");
        assert_eq!(plan.folder, system_form(&canonical_of(&dir.path().join("Program Files").join("App"))));
        assert_eq!(plan.flags, CREATE_UNICODE_ENVIRONMENT | CREATE_DEFAULT_ERROR_MODE | CREATE_BREAKAWAY_FROM_JOB);
        assert_eq!(FLAGS, plan.flags);
        let startup = startup_info();
        assert_eq!(startup.cb as usize, size_of::<STARTUPINFOW>());
        assert_eq!(startup.dwFlags, STARTUPINFOW_FLAGS(0), "no handle and nothing of a window given");
        assert!([startup.hStdInput, startup.hStdOutput, startup.hStdError].iter().all(|handle| *handle == HANDLE::default()));
        // The block the system built for the person's sign-in, as `CreateEnvironmentBlock` gave it.
        let units = plan.environment.units();
        assert!(units.ends_with(&[0, 0]), "a whole block");
        let environment = Environment::of_block(&units);
        let profile = environment.get("USERPROFILE").expect("the profile");
        assert_eq!(files::text_of_system(&profile).and_then(|text| files::resolve(&text).ok()), files::home(), "{profile}");
        match std::env::var("CARGO_MANIFEST_DIR") {
            Ok(_) => assert_eq!(environment.get("CARGO_MANIFEST_DIR"), None, "set only in this process"),
            Err(_) => println!("CARGO_MANIFEST_DIR is not set in this process: nothing only it has is checked"),
        }
        assert_eq!(Plan::of(&path, None).err(), Some(Refused::FAILED), "never Sylo's environment in its place");
        assert_eq!(folder_of("/C:/app.exe").as_deref(), Some(r"C:\"), "a drive's root, not its current folder");
        assert_eq!(folder_of("/D:/Apps/App/app.exe").as_deref(), Some(r"D:\Apps\App"));
        for path in ["/C:", r"C:\Apps\app.exe", "/C:/Apps/../app.exe", "/c:/app.exe", "/C:/Apps/app.exe/", "/C:/nul/app.exe", "/C:/Apps /app.exe"] {
            assert_eq!(folder_of(path), None, "{path}");
            assert_eq!(Plan::of(path, Block::of_person()).err(), Some(Refused::FAILED), "{path}");
        }
    }

    // This app's own start carries the argument of a launch at login and nothing else differs; any other program still gets its path alone.
    #[test]
    fn the_apps_own_start_carries_the_login_argument_alone() {
        let dir = TempDir::new("apps-own");
        let path = program(&dir.path().join("Sylo").join("sylo-desktop.exe"));
        let written = system_form(&path);
        let plain = Plan::of(&path, Block::of_person()).expect("a plan");
        let own = Plan::of(&path, Block::of_person()).expect("a plan").at_login();
        assert_eq!(plain.command_line, format!("\"{written}\""), "a program a call names: its quoted path alone");
        assert_eq!(own.command_line, format!("\"{written}\" --login"));
        assert_eq!((&own.application, &own.folder, own.flags), (&plain.application, &plain.folder, plain.flags));
        assert_eq!(own.environment.units(), plain.environment.units(), "the person's block");
        // What is no program starts nothing.
        let missing = format!("{}/gone.exe", canonical_of(dir.path()));
        assert!(super::start_own(&missing).is_err(), "no such file");
        assert!(super::start_own(r"C:\Sylo\sylo-desktop.exe").is_err(), "not a canonical path");
    }

    /// The arguments of a call, from the text just after its `(`: each trimmed, split at the commas outside brackets.
    fn arguments_of(text: &str) -> Vec<String> {
        let (mut depth, mut arguments, mut current) = (0_usize, Vec::new(), String::new());
        for character in text.chars() {
            match character {
                ')' | ']' | '}' if depth == 0 => break,
                '(' | '[' | '{' => depth += 1,
                ')' | ']' | '}' => depth -= 1,
                ',' if depth == 0 => {
                    arguments.push(current.trim().to_owned());
                    current.clear();
                    continue;
                }
                _ => {}
            }
            current.push(character);
        }
        arguments.extend(Some(current.trim().to_owned()).filter(|last| !last.is_empty()));
        arguments
    }

    // The one start of a program inherits no handle of the host's, names the plan's path as the application, so nothing is searched for, and gives
    // the person's environment, never none, which would be Sylo's own; nothing in this file starts a program another way.
    #[test]
    fn the_one_start_of_a_program_inherits_nothing_names_its_path_and_gives_the_persons_environment() {
        let source = include_str!("apps.rs").split("#[cfg(test)]").next().expect("the module's code");
        let code = source.lines().filter(|line| !line.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
        assert_eq!(code.matches("CreateProcessW(").count(), 1, "one start of a program");
        let arguments = arguments_of(code.split("CreateProcessW(").nth(1).expect("the call"));
        let at = |index: usize| arguments.get(index).map_or("", String::as_str);
        let wrong: Vec<&str> = [
            (arguments.len() == 10, "ten arguments"),
            (at(0) == "&application" && code.contains("HSTRING::from(plan.application.as_str())"), "the plan's path as the application"),
            (at(1) == "Some(PWSTR(line.as_mut_ptr()))" && code.contains("plan.command_line.encode_utf16()"), "the plan's command line"),
            (at(4) == "false", "no handle inherited"),
            (at(5) == "flags", "the plan's flags"),
            (at(6) == "Some(plan.environment.as_ptr())", "the person's environment"),
            (at(7) == "&folder" && code.contains("HSTRING::from(plan.folder.as_str())"), "the program's folder"),
        ]
        .into_iter()
        .filter_map(|(holds, what)| (!holds).then_some(what))
        .collect();
        assert!(wrong.is_empty(), "{wrong:?}: {arguments:?}");
        for other in ["Command::new", "process::Command", "cmd.exe", "ShellExecute", "WinExec"] {
            assert!(!code.contains(other), "{other}");
        }
    }

    // The system's refusal to start a program without raising it is `protected_app` with `elevated`, and any other refusal `failed`, from a code
    // or from the error a call gives; both say nothing started.
    #[test]
    fn the_systems_refusal_to_raise_a_program_is_protected_app_elevated_and_any_other_failed_both_with_nothing_started() {
        assert_eq!(ERROR_ELEVATION_REQUIRED, WIN32_ERROR(740));
        assert_eq!(Refused::of(ERROR_ELEVATION_REQUIRED), elevated());
        assert_eq!(Refused::of_error(&ERROR_ELEVATION_REQUIRED.into()), elevated(), "as a call gives it");
        for other in [ERROR_ACCESS_DENIED, ERROR_FILE_NOT_FOUND, ERROR_BAD_EXE_FORMAT, WIN32_ERROR(741)] {
            assert_eq!(Refused::of(other), Refused::FAILED, "{other:?}");
            assert_eq!(Refused::of_error(&other.into()), Refused::FAILED, "{other:?}");
        }
        assert_eq!(Refused::of_error(&E_FAIL.into()), Refused::FAILED, "no system error code");
        assert_eq!(NotActed::from(elevated()), NotActed { code: Code::ProtectedApp, detail: Some("elevated"), started: false });
        assert_eq!(NotActed::from(Refused::FAILED), NotActed::before_anything(Code::Failed));
    }

    // A start leaves Sylo's job, and is tried once more inside it only where the job refuses to let it go: never for another refusal, never twice.
    #[test]
    fn a_start_leaves_sylos_job_and_is_tried_once_more_inside_it_only_where_the_job_refuses() {
        let inside = FLAGS & !CREATE_BREAKAWAY_FROM_JOB;
        let tried = |flags, answers: Vec<Result<(), Error>>| {
            let mut answers = answers.into_iter();
            let mut asked = Vec::new();
            let made = with_breakaway(flags, |flags| {
                asked.push(flags);
                answers.next().expect("an answer")
            });
            (made.map_err(|error| WIN32_ERROR::from_error(&error)), asked)
        };
        let denied = || -> Result<(), Error> { Err(ERROR_ACCESS_DENIED.into()) };
        assert_eq!(tried(FLAGS, vec![Ok(())]), (Ok(()), vec![FLAGS]));
        assert_eq!(tried(FLAGS, vec![denied(), Ok(())]), (Ok(()), vec![FLAGS, inside]));
        assert_eq!(tried(FLAGS, vec![denied(), denied()]), (Err(Some(ERROR_ACCESS_DENIED)), vec![FLAGS, inside]), "once more only");
        for other in [ERROR_ELEVATION_REQUIRED, ERROR_FILE_NOT_FOUND] {
            assert_eq!(tried(FLAGS, vec![Err(other.into())]), (Err(Some(other)), vec![FLAGS]), "{other:?}");
        }
        assert_eq!(tried(inside, vec![denied()]), (Err(Some(ERROR_ACCESS_DENIED)), vec![inside]), "nothing to leave");
    }

    // A start the system refuses is refused `failed`, nothing started: a file that holds no program, which its plain path reaches; one not there;
    // and one at a path too long for the plain form.
    #[test]
    fn a_start_the_system_refuses_is_refused_failed_with_nothing_started() {
        let dir = TempDir::new("apps-refused");
        let short = program(&dir.path().join("sylo-start-probe.exe"));
        let error = started(&Plan::of(&short, Block::of_person()).expect("a plan")).expect_err("no program");
        println!("a file that holds no program: {:?}", WIN32_ERROR::from_error(&error));
        let reached = WIN32_ERROR::from_error(&error).is_some_and(|code| code != ERROR_FILE_NOT_FOUND && code != ERROR_PATH_NOT_FOUND);
        assert!(reached, "{error:?}: the plain path reaches the file");
        assert_eq!(start_program(&short).err(), Some(Refused::FAILED));
        assert_eq!(start_program(&format!("{}/sylo-start-missing.exe", canonical_of(dir.path()))).err(), Some(Refused::FAILED));
        let mut deep = dir.path().to_path_buf();
        for _ in 0..3 {
            deep = deep.join("a".repeat(90));
        }
        let long = program(&deep.join("sylo-start-probe.exe"));
        let length = system_form(&long).encode_utf16().count();
        assert!(length > 260, "{length}");
        let error = started(&Plan::of(&long, Block::of_person()).expect("a plan")).expect_err("too long");
        println!("a path of {length} units: {:?}", WIN32_ERROR::from_error(&error));
        assert_eq!(Refused::of_error(&error), Refused::FAILED);
    }

    // An activation of an id no package has is refused `failed`; with no error window of the system's the call returns rather than waiting on one.
    #[test]
    fn an_activation_of_an_id_no_package_has_is_refused_failed_and_shows_no_window() {
        let since = Instant::now();
        let error = activated(MISSING).expect("an apartment").expect_err("no package has it");
        let took = since.elapsed();
        println!("an activation of {MISSING}: {:#010x}, in {took:?}", error.code().0);
        assert_eq!(Refused::of_error(&error), Refused::FAILED);
        assert!(took < Duration::from_secs(10), "{took:?}: a call held by a window");
        let packaged = Program::Packaged { aumid: MISSING.to_owned(), exe: None, own_windows: true };
        assert_eq!(super::start(&packaged).err(), Some(Refused::FAILED));
    }

    /// A round of the wait.
    fn round(stop: Option<Stop>, window: bool, process: State, out: bool) -> Round {
        Round { stop, window, process, out }
    }

    // The wait ends at a stop first, then at a window, and at its limit by how the started process stands: running or ended with 0 is done, any
    // other end failed; before the limit an ended process decides nothing, as its window may show yet.
    #[test]
    fn the_wait_after_a_start_ends_at_a_stop_then_a_window_and_at_its_limit_by_how_the_process_stands() {
        let (running, handed, crashed, unread) = (State::Running, State::Ended(Some(0)), State::Ended(Some(1)), State::Ended(None));
        for process in [running, handed, crashed, unread] {
            assert_eq!(decided(round(None, false, process, false)), None, "{process:?}");
            assert_eq!(decided(round(None, true, process, false)), Some(Waited::Window), "{process:?}");
            assert_eq!(decided(round(None, true, process, true)), Some(Waited::Window), "{process:?}: a window at the limit");
            assert_eq!(decided(round(Some(Stop::Cancelled), true, process, true)), Some(Waited::Stopped(Stop::Cancelled)), "{process:?}");
        }
        assert_eq!(decided(round(None, false, running, true)), Some(Waited::Done));
        assert_eq!(decided(round(None, false, handed, true)), Some(Waited::Done));
        for process in [crashed, State::Ended(Some(0xC000_0135)), unread] {
            assert_eq!(decided(round(None, false, process, true)), Some(Waited::Failed), "{process:?}");
        }
        // Over rounds: the first that decides, with a pause after each before it.
        let run = |rounds: &[Round]| {
            let mut next = rounds.iter().copied();
            let mut pauses = 0;
            let answer = waited(|| next.next().expect("a round"), || pauses += 1);
            (answer, pauses)
        };
        let waiting = round(None, false, running, false);
        assert_eq!(run(&[round(Some(Stop::Paused), false, running, false)]), (Waited::Stopped(Stop::Paused), 0), "a stop at the first round");
        assert_eq!(run(&[waiting, waiting, round(Some(Stop::Budget), false, running, false)]), (Waited::Stopped(Stop::Budget), 2), "mid-way");
        assert_eq!(run(&[waiting, waiting, round(None, true, running, false)]), (Waited::Window, 2));
        assert_eq!(run(&[waiting, round(None, false, handed, false), round(None, true, handed, false)]), (Waited::Window, 2), "handed over, then shown");
        assert_eq!(run(&[waiting, waiting, round(None, false, running, true)]), (Waited::Done, 2), "running at the limit");
        assert_eq!(run(&[round(None, false, handed, false), round(None, false, handed, true)]), (Waited::Done, 1), "ended with 0");
        assert_eq!(run(&[round(None, false, crashed, false), round(None, false, crashed, true)]), (Waited::Failed, 1), "judged at the limit");
    }

    // The wait reads the stop first and nothing more once it stops, its limit by the clock, and the state of the process it holds: this process
    // runs, and one never held decides as one whose end the system won't say.
    #[test]
    fn the_wait_reads_the_stop_first_its_limit_by_the_clock_and_the_process_it_holds() {
        let this = Process::opened(std::process::id());
        assert_eq!((this.id(), this.state()), (std::process::id(), State::Running));
        let never_held = Process { id: 0, handle: None };
        assert_eq!(never_held.state(), State::Ended(None));
        let never_looked = || -> bool { panic!("no window is looked for once stopped") };
        let since = Instant::now();
        assert_eq!(wait(&this, Duration::from_secs(10), || Some(Stop::Paused), never_looked), Waited::Stopped(Stop::Paused));
        assert_eq!(wait(&this, Duration::from_secs(10), || None, || true), Waited::Window);
        assert!(since.elapsed() < Duration::from_secs(1), "at once");
        let since = Instant::now();
        assert_eq!(wait(&this, Duration::from_millis(400), || None, || false), Waited::Done, "running at the limit");
        assert!(since.elapsed() >= Duration::from_millis(400));
        assert_eq!(wait(&never_held, Duration::ZERO, || None, || false), Waited::Failed);
    }

    /// A program in the Windows folder's `System32`, by its canonical path as the disk names it.
    fn system_program(name: &str) -> String {
        let windows = windows_folder().expect("the Windows folder");
        regular_file(&format!("{windows}/System32/{name}")).unwrap_or_else(|| panic!("no {name}"))
    }

    /// Ends the one process a start in a test returned, by the handle it gave, and says whether it ended.
    fn end(process: &Process) -> bool {
        let Some(held) = &process.handle else { return false };
        let handle = HANDLE(held.as_raw_handle());
        // SAFETY: the handle the start returned, of the one process it started.
        let ended = unsafe { TerminateProcess(handle, 1) }.is_ok();
        // SAFETY: the same handle, waited on for five seconds at most.
        ended && unsafe { WaitForSingleObject(handle, 5000) } == WAIT_OBJECT_0
    }

    /// The ids of the processes running the program file `name`; nothing else of the system's list is kept.
    fn running_named(name: &str) -> Vec<u32> {
        // SAFETY: a constant flag and no process id, which with it means every process; the handle is owned below.
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }.expect("a snapshot");
        // SAFETY: the handle just made, which nothing else owns.
        let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot.0) };
        let mut entry = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut ids = Vec::new();
        // SAFETY: the snapshot, and an entry of the size it says, which the call fills.
        let mut more = unsafe { Process32FirstW(HANDLE(snapshot.as_raw_handle()), &raw mut entry) }.is_ok();
        while more {
            let end = entry.szExeFile.iter().position(|&unit| unit == 0).unwrap_or(entry.szExeFile.len());
            if String::from_utf16_lossy(&entry.szExeFile[..end]).eq_ignore_ascii_case(name) {
                ids.push(entry.th32ProcessID);
            }
            // SAFETY: as above.
            more = unsafe { Process32NextW(HANDLE(snapshot.as_raw_handle()), &raw mut entry) }.is_ok();
        }
        ids
    }

    /// Whether `process` is in a job.
    fn in_a_job(process: HANDLE) -> bool {
        let mut inside = BOOL::default();
        // SAFETY: a process handle alive through the call, any job, and room for the answer.
        unsafe { IsProcessInJob(process, None, &raw mut inside) }.expect("asked");
        inside.as_bool()
    }

    /// Whether the job this process is in lets a process it starts leave, when asked or on its own.
    fn job_lets_go() -> bool {
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        let size = size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32;
        // SAFETY: no job handle, which names this process's own job, and room of the size given for its limits.
        unsafe { QueryInformationJobObject(None, JobObjectExtendedLimitInformation, (&raw mut limits).cast::<c_void>(), size, None) }.expect("its limits");
        let flags = limits.BasicLimitInformation.LimitFlags;
        flags.contains(JOB_OBJECT_LIMIT_BREAKAWAY_OK) || flags.contains(JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK)
    }

    // The System Configuration tool, whose manifest asks for an administrator's standing, is refused `protected_app` with `elevated` by the system
    // itself, which starts nothing of it. Skipped, starting nothing, where this process runs elevated, as the system would start it then.
    #[test]
    #[ignore = "starts a program on this PC, run by hand"]
    fn msconfig_is_refused_protected_app_elevated_by_the_system_itself_and_nothing_of_it_runs() {
        if system::own_standing().elevated != Some(false) {
            println!("this process runs elevated, or its standing can't be read: nothing is started");
            return;
        }
        let msconfig = system_program("msconfig.exe");
        let before = running_named("msconfig.exe");
        let answer = super::start(&Program::Exe(msconfig));
        let after = running_named("msconfig.exe");
        let ended = answer.as_ref().ok().map(end);
        println!("msconfig.exe processes before: {}, after: {}; refused: {:?}", before.len(), after.len(), answer.as_ref().err());
        assert_eq!(ended, None, "a start that ran, ended by its handle");
        assert_eq!(answer.err(), Some(elevated()));
        assert!(after.iter().all(|id| before.contains(id)), "no msconfig.exe started");
    }

    // Character Map, one process per start with nothing of the person's in it, starts by its path as the person and shows a window of the process
    // its start returned, which is then ended by that handle. Where this process's job lets nothing leave (cargo's), the start is its retry inside.
    #[test]
    #[ignore = "starts a program on this PC, run by hand"]
    fn character_map_starts_shows_a_window_of_its_own_process_and_ends_by_the_handle_its_start_gave() {
        let charmap = system_program("charmap.exe");
        // SAFETY: this process's pseudo-handle, which needs no closing.
        let inside = in_a_job(unsafe { GetCurrentProcess() });
        let lets_go = inside && job_lets_go();
        let since = Instant::now();
        let process = super::start(&Program::Exe(charmap)).expect("started");
        let id = process.id();
        let answer = wait(&process, super::super::START_WAIT, || None, || system::top_windows().iter().any(|window| window.pid == id));
        let took = since.elapsed();
        let in_front = system::foreground().is_some_and(|(_, front)| front == id);
        let child_inside = in_a_job(HANDLE(process.handle.as_ref().expect("held").as_raw_handle()));
        let ended = end(&process);
        println!("{answer:?} in {took:?}; in front: {in_front}; ended: {ended}");
        println!("this process in a job: {inside}, which lets go: {lets_go}; the started one in a job: {child_inside}");
        assert_eq!(answer, Waited::Window);
        assert!(ended, "ended by its handle");
        assert_eq!(process.state(), State::Ended(Some(1)));
        if inside && !lets_go {
            assert!(child_inside, "started inside the job that refused to let it go");
        }
    }
}
