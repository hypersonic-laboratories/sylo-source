//! The Recycle Bin on a PC: an item moved there by the system's own file operation (`IFileOperation`), as Explorer moves one, showing the person
//! nothing, taking no item linked to it and running no other program's copy hooks. It never deletes for good: a progress sink of the host's own,
//! told of each item just before it goes, stops the operation where the system would delete the item outright (the bin is off for its drive,
//! the item is too large for it, its volume has none), and where the item at the path is no longer the one judged, or is a link.
//!
//! COM: the operation runs on a thread of its own in a single-threaded apartment, as the shell's objects ask, joined before the call returns. The
//! sink is an object with a hand-built table that counts its references as COM asks and is freed when the last one goes, so a reference the
//! shell keeps past the operation never reaches freed memory; each function in the table is reached only through it, which is why it may read
//! the object it is called on as a sink.
//!
//! Every call below is the `windows` crate's binding of the Win32 function or COM method of that name, with the arguments its declaration takes.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::io;
use std::ptr;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, PoisonError};
use std::thread;

use sylo_host_core::pc_files::{Held as _, Identity, Open, Unrecycled};
use sylo_host_core::pc_paths;
use windows::Win32::Foundation::{E_ABORT, E_INVALIDARG, E_NOINTERFACE, E_POINTER, E_UNEXPECTED, S_OK};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
};
use windows::Win32::UI::Shell::{
    FILEOPERATION_FLAGS, FOF_NO_CONNECTED_ELEMENTS, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOFX_EARLYFAILURE, FOFX_NOCOPYHOOKS, FOFX_RECYCLEONDELETE,
    FileOperation, IFileOperation, IFileOperationProgressSink, IFileOperationProgressSink_Vtbl, IShellItem, SHCreateItemFromParsingName, SIGDN_FILESYSPATH,
    TSF_DELETE_RECYCLE_IF_POSSIBLE,
};
use windows::core::{GUID, HRESULT, HSTRING, IUnknown, IUnknown_Vtbl, Interface, PCWSTR};

use super::files::{open_as, text_of_system};

/// What the operation is told: no confirmation, progress or error window (and so, with `FOFX_EARLYFAILURE`, a stop at the first failure); a
/// delete to the Recycle Bin, the flag of Windows 8 on; no item linked to it, such as a saved page's `_files` folder; and no copy hook run.
const FLAGS: FILEOPERATION_FLAGS = FILEOPERATION_FLAGS(
    FOF_NOCONFIRMATION.0 | FOF_SILENT.0 | FOF_NOERRORUI.0 | FOFX_RECYCLEONDELETE.0 | FOFX_EARLYFAILURE.0 | FOF_NO_CONNECTED_ELEMENTS.0 | FOFX_NOCOPYHOOKS.0,
);

/// The prefix of a path in the extended-length form, which the shell refuses to parse (`E_INVALIDARG`, as a test keeps).
const EXTENDED: &str = r"\\?\";

/// What the sink was told and answered, for the call to judge once the operation is over.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Seen {
    /// How many items the shell asked about just before deleting them.
    asked: u32,
    /// The judged item, asked about, was still the one judged and no link.
    checked: bool,
    /// The system reported the judged item deleted, with the item it made for it in the bin.
    moved: bool,
    /// Where that item is, as the system writes its path, when it gives one.
    binned: Option<String>,
    /// An item the system would have deleted for good.
    would_delete: bool,
    /// The item at the path was another than the one judged, or a link.
    changed: bool,
    /// Anything else stopped or failed: an item the shell gave no path for, one outside the judged item, a delete the system failed.
    failed: bool,
}

/// What one run of the operation came to.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Attempt {
    seen: Seen,
    /// The failure of a call before the operation ran (the shell's parse of the path among them), when one failed.
    refused: Option<HRESULT>,
    /// What `PerformOperations` answered, and `GetAnyOperationsAborted` after it (an unanswered one counted as stopped). The second says no
    /// after the sink's own `E_ABORT`, which the first answers instead (the tests show both), so each is read.
    performed: Option<HRESULT>,
    aborted: Option<bool>,
}

/// Moves the item at the canonical `path` to the Recycle Bin of its drive, as `pc_files::Disk::recycle` asks: only when, just before it goes, it
/// is still the file `judged` and no link, and only where the bin keeps it to be put back.
///
/// # Errors
/// `WouldDelete` where the system would have deleted it for good, `Changed` for another item or a link at the path, each only with nothing
/// moved; `Failed` for anything else, a move that came with either among them.
pub(super) fn recycle(path: &str, judged: Identity) -> Result<(), Unrecycled> {
    outcome(&ran(path, judged)).map(|_| ())
}

/// What the call answers for what ran: where in the bin the item is, only when the judged item was checked just before it went, the system
/// reported it moved there, and nothing failed or was stopped. Once it moved, anything else is `Failed`, never a refusal: the disk changed.
fn outcome(ran: &Attempt) -> Result<Option<String>, Unrecycled> {
    let seen = &ran.seen;
    if !seen.moved && seen.would_delete {
        return Err(Unrecycled::WouldDelete);
    }
    if !seen.moved && seen.changed {
        return Err(Unrecycled::Changed);
    }
    let clean = ran.refused.is_none() && ran.performed.is_some_and(HRESULT::is_ok) && ran.aborted == Some(false);
    let agreed = clean && seen.checked && seen.moved && !seen.failed && !seen.would_delete && !seen.changed;
    if agreed { Ok(seen.binned.clone()) } else { Err(Unrecycled::Failed) }
}

/// Runs the operation on a thread of its own, joined here: one that can't start, or ends in a panic, ran nothing the call can trust.
fn ran(path: &str, judged: Identity) -> Attempt {
    let path = path.to_owned();
    let worker = thread::Builder::new().name(String::from("sylo-recycle")).spawn(move || in_apartment(&path, judged));
    worker.ok().and_then(|worker| worker.join().ok()).unwrap_or_default()
}

fn in_apartment(path: &str, judged: Identity) -> Attempt {
    // SAFETY: no reserved pointer, on this new thread that has no apartment yet.
    let joined = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
    if joined.is_err() {
        return Attempt { refused: Some(joined), ..Attempt::default() };
    }
    let ran = operated(path, judged);
    // SAFETY: the one balancing call, with the operation, its item and this side's reference on the sink released by now.
    unsafe { CoUninitialize() };
    ran
}

fn operated(path: &str, judged: Identity) -> Attempt {
    let sink = Sink::made(path, judged);
    let performed = perform(path, &sink);
    let seen = Sink::seen(&sink);
    match performed {
        Ok((performed, aborted)) => Attempt { seen, refused: None, performed: Some(performed), aborted: Some(aborted) },
        Err(error) => Attempt { seen, refused: Some(error.code()), performed: None, aborted: None },
    }
}

/// Asks the system's file operation for the one delete, of the item at `path` to the bin, telling `sink`: what `PerformOperations` answered and
/// whether anything was stopped.
///
/// # Errors
/// A call that failed before the operation ran: `E_INVALIDARG` for a path the shell isn't given, `E_UNEXPECTED` for one it took as another item.
fn perform(path: &str, sink: &IFileOperationProgressSink) -> windows::core::Result<(HRESULT, bool)> {
    let given = for_the_shell(path).ok_or(E_INVALIDARG)?;
    // SAFETY: a wide path alive for the call, and no bind context.
    let item: IShellItem = unsafe { SHCreateItemFromParsingName(&HSTRING::from(given), None) }?;
    // The shell took the path as that very item of the file system, and no other: one it read into another namespace (into an archive, say)
    // is deleted by that namespace's own code, which may tell no sink, so it is never handed the delete.
    if item_path(&item).as_deref() != Some(path) {
        return Err(E_UNEXPECTED.into());
    }
    // SAFETY: the system's own class, in this thread's apartment.
    let operation: IFileOperation = unsafe { CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER) }?;
    // SAFETY: the operation just made, a plain value of flags, and the item and the sink, which it holds references to while it needs them.
    // It runs here, on this thread, telling the sink as it goes.
    unsafe {
        operation.SetOperationFlags(FLAGS)?;
        operation.DeleteItem(&item, sink)?;
        let performed = operation.PerformOperations().map_or_else(|error| error.code(), |()| S_OK);
        let aborted = operation.GetAnyOperationsAborted().map_or(true, |aborted| aborted.as_bool());
        Ok((performed, aborted))
    }
}

/// The path the shell is given for the canonical `path`: the plain form, `C:\Users\ana\x`, as it takes no extended one. A canonical path holds
/// no name Win32 would read another way in the plain form (`segment_ok`), so both name the one item.
fn for_the_shell(path: &str) -> Option<String> {
    pc_paths::on_disk(path)?.strip_prefix(EXTENDED).map(str::to_owned)
}

/// The path of the file system the shell gives for `item`, as the system writes it; `None` for an item it gives none for (one inside an
/// archive, one of a namespace of its own).
fn system_path(item: &IShellItem) -> Option<String> {
    // SAFETY: an item the shell gave or made.
    let name = unsafe { item.GetDisplayName(SIGDN_FILESYSPATH) }.ok()?;
    // SAFETY: the text just given, which ends in 0, copied before it is freed once, as the call's contract says.
    unsafe {
        let text = name.to_string().ok();
        CoTaskMemFree(Some(name.0.cast_const().cast::<c_void>()));
        text
    }
}

/// The canonical text of the shell's `item`, read from the path it gives, as written: nothing is asked of the disk.
fn item_path(item: &IShellItem) -> Option<String> {
    text_of_system(&system_path(item)?)
}

/// The progress sink the delete is given. Its table comes first, as COM reads it.
#[repr(C)]
struct Sink {
    table: &'static IFileOperationProgressSink_Vtbl,
    references: AtomicU32,
    /// The canonical path of the judged item, and which file it was.
    path: String,
    judged: Identity,
    seen: Mutex<Seen>,
}

impl Sink {
    /// A sink for the item judged at `path`, holding the one reference the interface given takes over.
    fn made(path: &str, judged: Identity) -> IFileOperationProgressSink {
        let sink = Self { table: &TABLE, references: AtomicU32::new(1), path: path.to_owned(), judged, seen: Mutex::default() };
        let raw = Box::into_raw(Box::new(sink)).cast::<c_void>();
        // SAFETY: an object whose table comes first, with the one reference counted, which the interface releases as it drops.
        unsafe { IFileOperationProgressSink::from_raw(raw) }
    }

    /// What the sink `made` gave was told.
    fn seen(sink: &IFileOperationProgressSink) -> Seen {
        // SAFETY: an interface `made` gave, so a `Sink`, kept alive by the reference `sink` holds.
        let sink = unsafe { &*sink.as_raw().cast::<Self>() };
        sink.seen.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// Whether the item to delete may go, told just before it does: only one the system would recycle, and of those the judged item only when it
    /// is still that file and no link, and any other only when it lies inside the judged item.
    fn before(&self, flags: u32, item: Option<&IShellItem>) -> HRESULT {
        let mut seen = self.seen.lock().unwrap_or_else(PoisonError::into_inner);
        seen.asked = seen.asked.saturating_add(1);
        // Without the flag the system would delete the item for good. `E_ABORT` is the answer that stops the whole operation, as the tests show.
        if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0.cast_unsigned() == 0 {
            seen.would_delete = true;
            return E_ABORT;
        }
        let Some(at) = item.and_then(item_path) else {
            seen.failed = true;
            return E_ABORT;
        };
        if at == self.path {
            return match self.still_judged(&at) {
                Ok(true) => {
                    seen.checked = true;
                    S_OK
                }
                Ok(false) => {
                    seen.changed = true;
                    E_ABORT
                }
                Err(_) => {
                    seen.failed = true;
                    E_ABORT
                }
            };
        }
        if pc_paths::under_home(&at, &self.path).is_some_and(|under| under != self.path) {
            return S_OK;
        }
        seen.failed = true;
        E_ABORT
    }

    // The item at the canonical `at` held for its facts alone, never following a link in its name: whether it is the judged file and no link.
    fn still_judged(&self, at: &str) -> io::Result<bool> {
        let held = open_as(at, Open::Facts)?;
        Ok(!held.facts()?.link && held.identity()? == self.judged)
    }

    /// What the system says of a delete just done: the judged item went only when it succeeded and made an item in the bin. What lies inside
    /// it goes with it, so only its failure counts.
    fn after(&self, item: Option<&IShellItem>, deleted: HRESULT, made: Option<&IShellItem>) {
        let mut seen = self.seen.lock().unwrap_or_else(PoisonError::into_inner);
        if item.and_then(item_path).as_deref() != Some(self.path.as_str()) {
            seen.failed |= deleted.is_err();
            return;
        }
        match made {
            Some(made) if deleted.is_ok() => {
                seen.moved = true;
                seen.binned = system_path(made);
            }
            _ => seen.failed = true,
        }
    }
}

static TABLE: IFileOperationProgressSink_Vtbl = IFileOperationProgressSink_Vtbl {
    base__: IUnknown_Vtbl { QueryInterface: query, AddRef: add_ref, Release: release },
    StartOperations: carry_on,
    FinishOperations: finished,
    PreRenameItem: not_a_delete,
    PostRenameItem: renamed,
    PreMoveItem: not_a_delete_into,
    PostMoveItem: carried,
    PreCopyItem: not_a_delete_into,
    PostCopyItem: carried,
    PreDeleteItem: pre_delete_item,
    PostDeleteItem: post_delete_item,
    PreNewItem: not_a_delete,
    PostNewItem: made_new,
    UpdateProgress: progressed,
    ResetTimer: carry_on,
    PauseTimer: carry_on,
    ResumeTimer: carry_on,
};

/// `QueryInterface`: the sink is an `IFileOperationProgressSink` (and an `IUnknown`) and nothing else, and each reference given out is counted.
///
/// The caller's promise: `this` is a sink `made` gave, `asked` an interface's id or null, and `out` a place for a pointer or null.
unsafe extern "system" fn query(this: *mut c_void, asked: *const GUID, out: *mut *mut c_void) -> HRESULT {
    if out.is_null() {
        return E_POINTER;
    }
    // SAFETY: an id or null, as the caller promised.
    let known = unsafe { asked.as_ref() }.is_some_and(|asked| *asked == IFileOperationProgressSink::IID || *asked == IUnknown::IID);
    if !known {
        // SAFETY: a place for a pointer, not null; it is null after a refusal, as COM asks.
        unsafe { *out = ptr::null_mut() };
        return E_NOINTERFACE;
    }
    // SAFETY: the sink, alive while its caller holds a reference, and the place above.
    unsafe {
        add_ref(this);
        *out = this;
    }
    S_OK
}

unsafe extern "system" fn add_ref(this: *mut c_void) -> u32 {
    // SAFETY: `this` is a sink `made` gave, alive while its caller holds the reference it adds to.
    let sink = unsafe { &*this.cast::<Sink>() };
    sink.references.fetch_add(1, Ordering::Relaxed).saturating_add(1)
}

unsafe extern "system" fn release(this: *mut c_void) -> u32 {
    // SAFETY: `this` is a sink `made` gave, alive until the caller's reference, given up here, is the last.
    let before = unsafe { &*this.cast::<Sink>() }.references.fetch_sub(1, Ordering::AcqRel);
    if before == 1 {
        // SAFETY: the last reference is gone, so nothing reaches the sink again, and `made` boxed it.
        drop(unsafe { Box::from_raw(this.cast::<Sink>()) });
    }
    before.saturating_sub(1)
}

extern "system" fn carry_on(_: *mut c_void) -> HRESULT {
    S_OK
}

extern "system" fn finished(_: *mut c_void, _: HRESULT) -> HRESULT {
    S_OK
}

extern "system" fn progressed(_: *mut c_void, _: u32, _: u32) -> HRESULT {
    S_OK
}

/// A rename or a new item, and below a move or a copy: never part of a delete, so the operation stops before any.
extern "system" fn not_a_delete(_: *mut c_void, _: u32, _: *mut c_void, _: PCWSTR) -> HRESULT {
    E_ABORT
}

extern "system" fn not_a_delete_into(_: *mut c_void, _: u32, _: *mut c_void, _: *mut c_void, _: PCWSTR) -> HRESULT {
    E_ABORT
}

extern "system" fn renamed(_: *mut c_void, _: u32, _: *mut c_void, _: PCWSTR, _: HRESULT, _: *mut c_void) -> HRESULT {
    S_OK
}

extern "system" fn carried(_: *mut c_void, _: u32, _: *mut c_void, _: *mut c_void, _: PCWSTR, _: HRESULT, _: *mut c_void) -> HRESULT {
    S_OK
}

extern "system" fn made_new(_: *mut c_void, _: u32, _: *mut c_void, _: PCWSTR, _: PCWSTR, _: u32, _: HRESULT, _: *mut c_void) -> HRESULT {
    S_OK
}

unsafe extern "system" fn pre_delete_item(this: *mut c_void, flags: u32, item: *mut c_void) -> HRESULT {
    // SAFETY: `this` is a sink `made` gave, kept alive by the operation's reference; the item is the shell's, or null, borrowed for the call.
    let (sink, item) = unsafe { (&*this.cast::<Sink>(), IShellItem::from_raw_borrowed(&item)) };
    sink.before(flags, item)
}

unsafe extern "system" fn post_delete_item(this: *mut c_void, _: u32, item: *mut c_void, deleted: HRESULT, made: *mut c_void) -> HRESULT {
    // SAFETY: as in `pre_delete_item`; the item made in the bin is the shell's too, or null.
    let (sink, item, made) = unsafe { (&*this.cast::<Sink>(), IShellItem::from_raw_borrowed(&item), IShellItem::from_raw_borrowed(&made)) };
    sink.after(item, deleted, made);
    S_OK
}

#[cfg(test)]
mod tests {
    use std::ffi::OsStr;
    use std::fs;
    use std::os::windows::ffi::OsStrExt as _;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicU32, Ordering};

    use sylo_host_core::pc_files::{Held as _, Identity, Open, Unrecycled};
    use sylo_host_core::pc_paths;
    use windows::Win32::Foundation::{E_ABORT, E_FAIL, E_INVALIDARG, ERROR_SUCCESS, S_OK};
    use windows::Win32::Storage::FileSystem::{GetVolumeNameForVolumeMountPointW, GetVolumePathNameW};
    use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize};
    use windows::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_READ, REG_DWORD, REG_VALUE_TYPE, RRF_RT_ANY, RegCloseKey, RegDeleteKeyValueW, RegDeleteKeyW, RegGetValueW, RegOpenKeyExW,
        RegSetKeyValueW,
    };
    use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows::Win32::System::Threading::GetCurrentProcessId;
    use windows::Win32::UI::Shell::{
        FOF_ALLOWUNDO, FOF_NO_CONNECTED_ELEMENTS, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOF_WANTNUKEWARNING, FOFX_EARLYFAILURE, FOFX_NOCOPYHOOKS,
        FOFX_RECYCLEONDELETE, IShellItem, SHCreateItemFromParsingName, TSF_DELETE_RECYCLE_IF_POSSIBLE,
    };
    use windows::core::{HSTRING, IUnknown, Interface as _, PCWSTR, w};

    use super::super::files::{open_as, text_of_system};
    use super::{Attempt, FLAGS, Seen, Sink, TABLE, for_the_shell, outcome, ran, system_path};
    use crate::hands::testing::TempDir;

    // The next three are `files`' own test helpers, copied, as that module keeps its tests private: its scan of its own code splits at them.

    /// The canonical path of `path` as the standard library finds it, apart from the code under test.
    fn canonical_of(path: &Path) -> String {
        let found = fs::canonicalize(path).expect("there");
        pc_paths::of_final(found.to_str().expect("a Unicode path")).expect("on a drive letter")
    }

    /// A junction at `link` to the folder `target`: no privilege needed, unlike a symbolic link.
    fn junction(target: &Path, link: &Path) {
        let made = Command::new("cmd").arg("/C").arg("mklink").arg("/J").arg(link).arg(target).output().expect("cmd runs");
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
    }

    /// The names in the folder at `path` as the standard library lists them, apart from the code under test, in order.
    fn names_in(path: &Path) -> Vec<String> {
        let mut names: Vec<String> =
            fs::read_dir(path).expect("a folder").map(|entry| entry.expect("an entry").file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    fn identity(path: &str) -> Identity {
        open_as(path, Open::Facts).expect("opened").identity().expect("its identity")
    }

    /// Whether this process runs in session 0, the services' own, where nobody is signed in and there is no desktop.
    fn in_session_zero() -> bool {
        let mut session = u32::MAX;
        // SAFETY: this process's own id, and a place for one number.
        unsafe { ProcessIdToSessionId(GetCurrentProcessId(), &mut session) }.is_ok() && session == 0
    }

    /// Runs `work` on a thread of its own in a single-threaded apartment, as the operation's thread is.
    fn in_apartment<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> T {
        std::thread::spawn(move || {
            // SAFETY: no reserved pointer, on this new thread that has no apartment yet.
            assert!(unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }.is_ok(), "an apartment");
            let done = work();
            // SAFETY: the one balancing call, with what `work` made released as it returned.
            unsafe { CoUninitialize() };
            done
        })
        .join()
        .expect("the work ran")
    }

    /// The test's own item in the bin, at the path the system gave for it, taken out when it drops with the record the bin keeps of it beside it
    /// (`$I` for `$R`), so no run leaves the bin littered, a failing one included.
    struct InTheBin(PathBuf);

    impl InTheBin {
        fn new(at: Option<String>) -> Self {
            let at = PathBuf::from(at.expect("where in the bin it went"));
            let name = at.file_name().and_then(OsStr::to_str).unwrap_or_default().to_owned();
            assert!(at.to_string_lossy().to_lowercase().contains(r"\$recycle.bin\") && name.starts_with("$R"), "{}", at.display());
            Self(at)
        }

        fn record(&self) -> PathBuf {
            let name = self.0.file_name().and_then(OsStr::to_str).unwrap_or_default();
            self.0.with_file_name(name.replacen("$R", "$I", 1))
        }
    }

    impl Drop for InTheBin {
        fn drop(&mut self) {
            let item = if self.0.is_dir() { fs::remove_dir_all(&self.0) } else { fs::remove_file(&self.0) };
            let record = fs::remove_file(self.record());
            println!("taken out of the bin: {} {item:?}, its record {record:?}", self.0.display());
        }
    }

    // A file goes to the bin of its drive: gone from its folder, the file beside it left, and in the bin the very file, its id kept, with its bytes.
    #[test]
    fn a_file_goes_to_the_bin_and_only_it_leaves_its_folder() {
        let dir = TempDir::new("recycle-file");
        fs::write(dir.path().join("a.txt"), b"eggs").expect("a file");
        fs::write(dir.path().join("b.txt"), b"milk").expect("a file");
        let path = canonical_of(&dir.path().join("a.txt"));
        let judged = identity(&path);
        let ran = ran(&path, judged);
        println!("a file to the bin: {ran:?}");
        let binned = InTheBin::new(outcome(&ran).expect("in the bin"));
        assert_eq!(names_in(dir.path()), ["b.txt"]);
        assert_eq!(fs::read(&binned.0).ok().as_deref(), Some(&b"eggs"[..]));
        let there = text_of_system(binned.0.to_str().expect("a Unicode path")).expect("canonical");
        assert_eq!(identity(&there), judged, "the very file");
        assert_eq!((ran.seen.asked, ran.seen.checked, ran.seen.moved), (1, true, true));
    }

    // A folder goes whole, with what it holds, as one item: the shell asks about the folder alone, and nothing of it is left behind.
    #[test]
    fn a_folder_goes_to_the_bin_with_what_it_holds() {
        let dir = TempDir::new("recycle-folder");
        fs::create_dir_all(dir.path().join("Trip").join("Days")).expect("folders");
        fs::write(dir.path().join("Trip").join("plan.txt"), b"plan").expect("a file");
        fs::write(dir.path().join("Trip").join("Days").join("one.txt"), b"one").expect("a file");
        let path = canonical_of(&dir.path().join("Trip"));
        let ran = ran(&path, identity(&path));
        println!("a folder to the bin: {ran:?}");
        let binned = InTheBin::new(outcome(&ran).expect("in the bin"));
        assert!(names_in(dir.path()).is_empty());
        assert_eq!(names_in(&binned.0), ["Days", "plan.txt"]);
        assert_eq!(fs::read(binned.0.join("Days").join("one.txt")).ok().as_deref(), Some(&b"one"[..]));
    }

    // Another file than the one judged, or the one judged swapped for another since, is never moved.
    #[test]
    fn another_file_at_the_path_than_the_one_judged_stays() {
        let dir = TempDir::new("recycle-changed");
        fs::write(dir.path().join("a.txt"), b"a").expect("a file");
        fs::write(dir.path().join("b.txt"), b"b").expect("a file");
        let (a, b) = (canonical_of(&dir.path().join("a.txt")), canonical_of(&dir.path().join("b.txt")));
        let other = ran(&a, identity(&b));
        println!("judged as another file: {other:?}");
        assert_eq!(outcome(&other), Err(Unrecycled::Changed));
        let judged = identity(&a);
        fs::rename(dir.path().join("a.txt"), dir.path().join("c.txt")).expect("moved");
        fs::write(dir.path().join("a.txt"), b"new").expect("another file in its place");
        let swapped = ran(&a, judged);
        println!("swapped after it was judged: {swapped:?}");
        assert_eq!(outcome(&swapped), Err(Unrecycled::Changed));
        assert_eq!(names_in(dir.path()), ["a.txt", "b.txt", "c.txt"]);
        assert_eq!(fs::read(dir.path().join("a.txt")).ok().as_deref(), Some(&b"new"[..]));
    }

    // A junction at the path is a link, never followed: judged as itself or as the folder it leads to, it stays, and so does its target.
    #[test]
    fn a_junction_at_the_path_stays_and_so_does_its_target() {
        let dir = TempDir::new("recycle-junction");
        let (target, link) = (dir.path().join("Target"), dir.path().join("Linked"));
        fs::create_dir(&target).expect("a folder");
        fs::write(target.join("a.txt"), b"a").expect("a file");
        junction(&target, &link);
        let base = canonical_of(dir.path());
        let path = format!("{base}/Linked");
        for judged in [identity(&path), identity(&format!("{base}/Target"))] {
            let ran = ran(&path, judged);
            println!("a junction: {ran:?}");
            // In a service's session the shell asks about a junction without the recycle flag, so the sink refuses it one check earlier, as an
            // item that would be deleted for good. Either way it is refused and nothing moves, which is what the lines below hold.
            if in_session_zero() && outcome(&ran) == Err(Unrecycled::WouldDelete) {
                eprintln!("SKIPPED which refusal a junction gets: session 0 has no desktop, and the shell offered it no bin (WouldDelete, not Changed)");
                continue;
            }
            assert_eq!(outcome(&ran), Err(Unrecycled::Changed));
        }
        assert!(fs::symlink_metadata(&link).is_ok_and(|link| link.is_symlink()), "the junction is there");
        assert_eq!(names_in(dir.path()), ["Linked", "Target"]);
        assert_eq!(names_in(&target), ["a.txt"]);
        fs::remove_dir(&link).expect("the junction itself taken away, its target kept");
    }

    // A saved page goes alone: the folder of its files beside it, which Explorer moves with it, stays.
    #[test]
    fn a_saved_page_goes_without_the_folder_of_its_files() {
        let dir = TempDir::new("recycle-page");
        fs::write(dir.path().join("page.htm"), b"<html></html>").expect("a page");
        fs::create_dir(dir.path().join("page_files")).expect("its folder");
        fs::write(dir.path().join("page_files").join("style.css"), b"p {}").expect("a file");
        let path = canonical_of(&dir.path().join("page.htm"));
        let ran = ran(&path, identity(&path));
        println!("a saved page: {ran:?}");
        let _binned = InTheBin::new(outcome(&ran).expect("in the bin"));
        assert_eq!(names_in(dir.path()), ["page_files"]);
        assert_eq!(names_in(&dir.path().join("page_files")), ["style.css"]);
    }

    // Nothing at the path is `Failed`, as the shell can't make an item of it, and nothing else in its folder is touched.
    #[test]
    fn a_path_with_nothing_at_it_is_failed() {
        let dir = TempDir::new("recycle-missing");
        fs::write(dir.path().join("a.txt"), b"a").expect("a file");
        let path = format!("{}/none.txt", canonical_of(dir.path()));
        let ran = ran(&path, identity(&canonical_of(&dir.path().join("a.txt"))));
        println!("nothing at the path: {ran:?}");
        assert_eq!(outcome(&ran), Err(Unrecycled::Failed));
        assert_eq!(ran.seen, Seen::default(), "nothing asked");
        assert_eq!(names_in(dir.path()), ["a.txt"]);
        assert_eq!(super::ran("/C:/Users/ana/x:y", identity(&canonical_of(dir.path()))).refused, Some(E_INVALIDARG), "not canonical");
    }

    // What the shell makes of a path in the extended form, kept as the record of why it is given the plain one; and the plain one it is given.
    #[test]
    fn what_the_shell_makes_of_a_path_in_the_extended_form() {
        let dir = TempDir::new("recycle-extended");
        fs::write(dir.path().join("a.txt"), b"a").expect("a file");
        let path = canonical_of(&dir.path().join("a.txt"));
        let (extended, plain) = (pc_paths::on_disk(&path).expect("on the disk"), for_the_shell(&path).expect("the plain form"));
        assert_eq!(format!(r"\\?\{plain}"), extended);
        let answers = in_apartment(move || {
            [extended, plain].map(|given| {
                // SAFETY: a wide path alive for the call, and no bind context.
                let item: windows::core::Result<IShellItem> = unsafe { SHCreateItemFromParsingName(&HSTRING::from(given.as_str()), None) };
                (given, item.map(|item| system_path(&item)).map_err(|error| error.code()))
            })
        });
        for (given, answer) in &answers {
            println!("the shell given {given}: {answer:?}");
        }
        assert_eq!(answers[1].1, Ok(Some(answers[1].0.clone())), "the plain form is the item itself");
    }

    // A path longer than the plain form's 259 characters: whatever the shell makes of it (kept here as the record), it is gone to the bin or still
    // where it was, never deleted.
    #[test]
    fn a_path_longer_than_the_plain_form_takes_is_moved_or_left() {
        let dir = TempDir::new("recycle-long");
        let mut folder = dir.path().to_path_buf();
        while folder.as_os_str().len() < 260 {
            folder.push("a-long-folder-name-for-the-test");
        }
        fs::create_dir_all(&folder).expect("folders");
        fs::write(folder.join("deep.txt"), b"deep").expect("a file");
        let path = canonical_of(&folder.join("deep.txt"));
        let plain = for_the_shell(&path).expect("the plain form");
        let length = plain.encode_utf16().count();
        let parsed = in_apartment(move || {
            // SAFETY: a wide path alive for the call, and no bind context.
            let item: windows::core::Result<IShellItem> = unsafe { SHCreateItemFromParsingName(&HSTRING::from(plain.as_str()), None) };
            item.map(|item| system_path(&item)).map_err(|error| error.code())
        });
        println!("the shell given a path of {length} characters: {parsed:?}");
        let ran = ran(&path, identity(&path));
        println!("a long path: {ran:?}");
        match outcome(&ran) {
            Ok(at) => {
                let _binned = InTheBin::new(at);
                assert!(names_in(&folder).is_empty());
            }
            Err(unrecycled) => {
                assert_eq!(unrecycled, Unrecycled::Failed);
                assert_eq!(names_in(&folder), ["deep.txt"]);
            }
        }
    }

    /// The shell's item for the canonical `path`, as the operation makes it.
    fn shell_item(path: &str) -> IShellItem {
        // SAFETY: a wide path alive for the call, and no bind context.
        unsafe { SHCreateItemFromParsingName(&HSTRING::from(for_the_shell(path).expect("the plain form")), None) }.expect("an item")
    }

    // The sink lets an item go only to the bin, and then the judged item only while it is that file, and any other only inside it; the shell
    // asks about the judged item alone (the tests above), so the rest is told it here, with real items of the shell.
    #[test]
    fn the_sink_lets_an_item_go_only_to_the_bin_and_only_the_judged_one_or_one_inside_it() {
        let dir = TempDir::new("recycle-sink");
        fs::create_dir(dir.path().join("Trip")).expect("a folder");
        for name in ["Trip/plan.txt", "other.txt", "gone.txt"] {
            fs::write(dir.path().join(name), name).expect("a file");
        }
        let base = canonical_of(dir.path());
        let gone = dir.path().join("gone.txt");
        in_apartment(move || {
            let (trip, plan, other) = (format!("{base}/Trip"), format!("{base}/Trip/plan.txt"), format!("{base}/other.txt"));
            let (judged, recycle) = (identity(&trip), TSF_DELETE_RECYCLE_IF_POSSIBLE.0.cast_unsigned());
            let sink = |path: &str, judged| Sink { table: &TABLE, references: AtomicU32::new(1), path: path.to_owned(), judged, seen: Mutex::default() };
            let seen = |sink: &Sink| sink.seen.lock().expect("unpoisoned").clone();
            let (trip_item, plan_item, other_item) = (shell_item(&trip), shell_item(&plan), shell_item(&other));

            let told = sink(&trip, judged);
            assert_eq!(told.before(0, Some(&trip_item)), E_ABORT, "the system would delete it for good");
            assert_eq!(seen(&told), Seen { asked: 1, would_delete: true, ..Seen::default() });
            assert_eq!(told.before(recycle | 1, Some(&trip_item)), S_OK);
            assert_eq!(told.before(recycle, Some(&plan_item)), S_OK, "inside the judged folder");
            assert_eq!(seen(&told), Seen { asked: 3, checked: true, would_delete: true, ..Seen::default() });

            for (item, why) in [(None, "no item"), (Some(&other_item), "outside the judged folder")] {
                let told = sink(&trip, judged);
                assert_eq!(told.before(recycle, item), E_ABORT, "{why}");
                assert_eq!(seen(&told), Seen { asked: 1, failed: true, ..Seen::default() }, "{why}");
            }
            let another = sink(&trip, identity(&other));
            assert_eq!(another.before(recycle, Some(&trip_item)), E_ABORT);
            assert_eq!(seen(&another), Seen { asked: 1, changed: true, ..Seen::default() });
            let gone_path = canonical_of(&gone);
            let (gone_item, gone_identity) = (shell_item(&gone_path), identity(&gone_path));
            fs::remove_file(&gone).expect("taken away after it was judged");
            let missing = sink(&gone_path, gone_identity);
            assert_eq!(missing.before(recycle, Some(&gone_item)), E_ABORT, "nothing there to open");
            assert_eq!(seen(&missing), Seen { asked: 1, failed: true, ..Seen::default() });

            let after = |deleted, made: Option<&IShellItem>, item: &IShellItem| {
                let told = sink(&trip, judged);
                told.after(Some(item), deleted, made);
                seen(&told)
            };
            let moved = Seen { moved: true, binned: for_the_shell(&other), ..Seen::default() };
            assert_eq!(after(S_OK, Some(&other_item), &trip_item), moved);
            assert_eq!(after(E_FAIL, Some(&other_item), &trip_item), Seen { failed: true, ..Seen::default() }, "a failed delete");
            assert_eq!(after(S_OK, None, &trip_item), Seen { failed: true, ..Seen::default() }, "nothing made in the bin");
            assert_eq!(after(S_OK, None, &plan_item), Seen::default(), "what lies inside goes with it");
            assert_eq!(after(E_FAIL, None, &plan_item), Seen { failed: true, ..Seen::default() });
        });
    }

    // The sink answers COM as an `IFileOperationProgressSink` and nothing else, counts each reference, and through its table stops anything but a
    // delete before it starts while letting every report after one pass.
    #[test]
    fn the_sink_answers_as_com_asks_and_stops_anything_but_a_delete() {
        let sink = Sink::made("/C:/Users/ana/a.txt", Identity { volume: 1, file: 1 });
        // SAFETY: an interface `made` gave, so a `Sink`, kept alive by the reference `sink` holds.
        let references = || unsafe { &*sink.as_raw().cast::<Sink>() }.references.load(Ordering::Acquire);
        let unknown: IUnknown = sink.cast().expect("itself");
        assert_eq!(references(), 2);
        assert!(sink.cast::<IShellItem>().is_err(), "nothing else");
        drop(unknown);
        assert_eq!(references(), 1);
        let none = None::<&IShellItem>;
        // SAFETY: the sink's own methods, through its table, with no item and a name that lives through each call.
        unsafe {
            sink.StartOperations().expect("on");
            assert_eq!(sink.PreRenameItem(0, none, w!("b.txt")).map_err(|error| error.code()), Err(E_ABORT));
            assert_eq!(sink.PreMoveItem(0, none, none, w!("b.txt")).map_err(|error| error.code()), Err(E_ABORT));
            assert_eq!(sink.PreCopyItem(0, none, none, w!("b.txt")).map_err(|error| error.code()), Err(E_ABORT));
            assert_eq!(sink.PreNewItem(0, none, w!("b.txt")).map_err(|error| error.code()), Err(E_ABORT));
            sink.PostRenameItem(0, none, w!("b.txt"), S_OK, none).expect("passes");
            sink.PostMoveItem(0, none, none, w!("b.txt"), S_OK, none).expect("passes");
            sink.PostCopyItem(0, none, none, w!("b.txt"), S_OK, none).expect("passes");
            sink.PostNewItem(0, none, w!("b.txt"), w!(""), 0, S_OK, none).expect("passes");
            sink.UpdateProgress(2, 1).expect("passes");
            sink.ResetTimer().expect("passes");
            sink.PauseTimer().expect("passes");
            sink.ResumeTimer().expect("passes");
            sink.FinishOperations(S_OK).expect("passes");
            assert_eq!(sink.PreDeleteItem(0, none).map_err(|error| error.code()), Err(E_ABORT), "the system would delete it for good");
            sink.PostDeleteItem(0, none, S_OK, none).expect("passes");
        }
        let seen = Sink::seen(&sink);
        assert_eq!(seen, Seen { asked: 1, would_delete: true, ..Seen::default() });
    }

    // The answer is the bin's place only when everything agreed; the system's word that it would delete for good comes first, then a change,
    // and neither is answered once the item moved: the disk changed, so the call fails and is never refused.
    #[test]
    fn the_call_answers_moved_only_when_everything_agreed() {
        let seen = Seen { asked: 1, checked: true, moved: true, binned: Some(String::from(r"C:\$Recycle.Bin\S-1\$Rabc.txt")), ..Seen::default() };
        let good = Attempt { seen, refused: None, performed: Some(S_OK), aborted: Some(false) };
        assert_eq!(outcome(&good), Ok(Some(String::from(r"C:\$Recycle.Bin\S-1\$Rabc.txt"))));
        let unnamed = Attempt { seen: Seen { binned: None, ..good.seen.clone() }, ..good.clone() };
        assert_eq!(outcome(&unnamed), Ok(None), "moved, where the bin gives no path");
        let failed = [
            Attempt::default(),
            Attempt { refused: Some(E_INVALIDARG), ..good.clone() },
            Attempt { performed: None, ..good.clone() },
            Attempt { performed: Some(E_ABORT), ..good.clone() },
            Attempt { aborted: None, ..good.clone() },
            Attempt { aborted: Some(true), ..good.clone() },
            Attempt { seen: Seen { checked: false, ..good.seen.clone() }, ..good.clone() },
            Attempt { seen: Seen { moved: false, ..good.seen.clone() }, ..good.clone() },
            Attempt { seen: Seen { failed: true, ..good.seen.clone() }, ..good.clone() },
        ];
        for ran in failed {
            assert_eq!(outcome(&ran), Err(Unrecycled::Failed), "{ran:?}");
        }
        let unmoved = Seen { moved: false, binned: None, ..good.seen.clone() };
        let changed = Attempt { seen: Seen { changed: true, ..unmoved.clone() }, ..good.clone() };
        assert_eq!(outcome(&changed), Err(Unrecycled::Changed));
        let both = Attempt { seen: Seen { would_delete: true, changed: true, ..unmoved }, ..good.clone() };
        assert_eq!(outcome(&both), Err(Unrecycled::WouldDelete));
        assert_eq!(outcome(&Attempt { seen: Seen { would_delete: true, ..Seen::default() }, ..Attempt::default() }), Err(Unrecycled::WouldDelete));
        for (would_delete, changed) in [(true, false), (false, true), (true, true)] {
            let moved = Attempt { seen: Seen { would_delete, changed, ..good.seen.clone() }, ..good.clone() };
            assert_eq!(outcome(&moved), Err(Unrecycled::Failed), "{moved:?}");
        }
    }

    // The operation shows and asks nothing (a window asking whether to delete for good among them), recycles, and takes nothing linked.
    #[test]
    fn the_operation_recycles_and_shows_nothing() {
        for flag in [FOF_NOCONFIRMATION, FOF_SILENT, FOF_NOERRORUI, FOFX_RECYCLEONDELETE, FOFX_EARLYFAILURE, FOF_NO_CONNECTED_ELEMENTS, FOFX_NOCOPYHOOKS] {
            assert_eq!(FLAGS.0 & flag.0, flag.0, "{flag:?}");
        }
        assert_eq!(FLAGS.0 & FOF_WANTNUKEWARNING.0, 0, "no window");
        assert_eq!(FLAGS.0 & FOF_ALLOWUNDO.0, 0, "the older flag, which recycling does without");
    }

    // Nothing here deletes for good: no call removes a file or a folder, the file operation is asked one delete, to the bin, and the sink stops
    // what the system would delete outright.
    #[test]
    fn nothing_deletes_for_good() {
        const REMOVALS: [&str; 10] = [
            "remove_file",
            "remove_dir",
            "DeleteFile",
            "RemoveDirectory",
            "FILE_DELETE_ON_CLOSE",
            "FileDisposition",
            "FILE_DISPOSITION",
            "NtDeleteFile",
            "SHFileOperation",
            "MOVEFILE_DELAY_UNTIL_REBOOT",
        ];
        let code = include_str!("recycle.rs").split("#[cfg(test)]\nmod tests").next().expect("the module's code");
        for removal in REMOVALS {
            assert!(!code.contains(removal), "{removal} in recycle.rs");
        }
        assert_eq!(code.matches(".DeleteItem(").count(), 1, "one delete asked");
        assert!(!code.contains("DeleteItems") && !code.contains("FOF_WANTNUKEWARNING"));
        let flags = code.split_once("const FLAGS").and_then(|(_, rest)| rest.split_once(");\n")).map(|(flags, _)| flags).expect("the flags");
        assert!(flags.contains("FOFX_RECYCLEONDELETE.0"), "to the bin");
        let before = code.split_once("    fn before(").and_then(|(_, rest)| rest.split_once("\n    }\n")).map(|(body, _)| body).expect("the check");
        let flag = before.find("TSF_DELETE_RECYCLE_IF_POSSIBLE").expect("the recycle flag checked");
        assert!(before.find("item_path").is_some_and(|read| flag < read), "before anything else is read");
        assert!(before.get(flag..).is_some_and(|rest| rest.contains("would_delete = true;\n            return E_ABORT;")), "and stopped without it");
    }

    /// The current user's `NukeOnDelete` for one volume's bin as the registry holds it: whether its key is there, and the value's type and bytes.
    #[derive(Clone, Debug, PartialEq, Eq)]
    struct Setting {
        key: bool,
        value: Option<(u32, Vec<u8>)>,
    }

    fn wide(text: &str) -> Vec<u16> {
        OsStr::new(text).encode_wide().chain([0]).collect()
    }

    /// The key of the current user's bin settings for the volume `path` is on.
    fn bin_key(path: &Path) -> String {
        let mut root = vec![0_u16; 261];
        // SAFETY: a wide path alive for the call, and a buffer the call is told the length of.
        unsafe { GetVolumePathNameW(&HSTRING::from(path.as_os_str()), &mut root) }.expect("its volume's root");
        let mut volume = vec![0_u16; 64];
        // SAFETY: the root just read, which ends in 0, and a buffer the call is told the length of.
        unsafe { GetVolumeNameForVolumeMountPointW(PCWSTR(root.as_ptr()), &mut volume) }.expect("its volume");
        let end = volume.iter().position(|unit| *unit == 0).unwrap_or(volume.len());
        let volume = String::from_utf16(&volume[..end]).expect("a name");
        let id = volume.strip_prefix(r"\\?\Volume").and_then(|rest| rest.strip_suffix('\\')).expect("a volume's name");
        format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\{id}")
    }

    fn setting(key: &[u16]) -> Setting {
        let name = wide("NukeOnDelete");
        let mut opened = HKEY::default();
        // SAFETY: a key name that ends in 0 and lives through the call, and a place for the key, closed below when it opened.
        let there = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), None, KEY_READ, &raw mut opened) } == ERROR_SUCCESS;
        if there {
            // SAFETY: the key just opened, closed once.
            let _ = unsafe { RegCloseKey(opened) };
        }
        let (mut kind, mut size) = (REG_VALUE_TYPE::default(), 0_u32);
        // SAFETY: names that end in 0 and live through the call; asking for the size takes no buffer.
        let found =
            unsafe { RegGetValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name.as_ptr()), RRF_RT_ANY, Some(&raw mut kind), None, Some(&raw mut size)) };
        if found != ERROR_SUCCESS {
            return Setting { key: there, value: None };
        }
        let mut bytes = vec![0_u8; size as usize];
        // SAFETY: as above, with a buffer of `size` bytes, which the call writes no more than and says how many it wrote.
        let read = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                PCWSTR(key.as_ptr()),
                PCWSTR(name.as_ptr()),
                RRF_RT_ANY,
                Some(&raw mut kind),
                Some(bytes.as_mut_ptr().cast()),
                Some(&raw mut size),
            )
        };
        assert_eq!(read, ERROR_SUCCESS, "read");
        bytes.truncate(size as usize);
        Setting { key: there, value: Some((kind.0, bytes)) }
    }

    /// `NukeOnDelete` set to 1 under a volume's key, and put back exactly as it was when dropped: the old value, or no value, and no key where
    /// there was none.
    struct Nuking {
        key: Vec<u16>,
        before: Setting,
    }

    impl Nuking {
        fn set(key: &[u16], before: Setting) -> Self {
            let (name, one) = (wide("NukeOnDelete"), 1_u32.to_ne_bytes());
            let nuking = Self { key: key.to_vec(), before };
            // SAFETY: names that end in 0 and live through the call, and the value's four bytes, the size the call is told.
            let set = unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR(name.as_ptr()), REG_DWORD.0, Some(one.as_ptr().cast()), 4) };
            assert_eq!(set, ERROR_SUCCESS, "set");
            nuking
        }
    }

    impl Drop for Nuking {
        fn drop(&mut self) {
            let name = wide("NukeOnDelete");
            let key = PCWSTR(self.key.as_ptr());
            // SAFETY: names that end in 0 and live through each call, and the old value's bytes, the size the call is told.
            let put = unsafe {
                match &self.before.value {
                    Some((kind, bytes)) => {
                        RegSetKeyValueW(HKEY_CURRENT_USER, key, PCWSTR(name.as_ptr()), *kind, Some(bytes.as_ptr().cast()), bytes.len() as u32)
                    }
                    None => RegDeleteKeyValueW(HKEY_CURRENT_USER, key, PCWSTR(name.as_ptr())),
                }
            };
            if !self.before.key {
                // SAFETY: a key name that ends in 0 and lives through the call; the key holds only the value set here, taken away above.
                let _ = unsafe { RegDeleteKeyW(HKEY_CURRENT_USER, key) };
            }
            let now = setting(&self.key);
            println!("NukeOnDelete after: {now:?} (put back: {put:?})");
            if now != self.before {
                eprintln!("NukeOnDelete NOT PUT BACK: it is {now:?}, it was {:?}", self.before);
            }
        }
    }

    // By hand, alone (`--ignored --exact`): with the current user's bin set to delete for good on the temporary folder's volume, nothing goes and
    // the call says so. The setting is put back as it was, first of all on a panic; while it is set, what the person deletes on that drive skips
    // the bin, so the window is kept to the one call.
    #[test]
    #[ignore = "changes the current user's Recycle Bin setting for a drive for a moment: run alone, by hand"]
    fn where_the_bin_would_delete_for_good_nothing_goes() {
        let dir = TempDir::new("recycle-nuke");
        fs::write(dir.path().join("a.txt"), b"a").expect("a file");
        let path = canonical_of(&dir.path().join("a.txt"));
        let judged = identity(&path);
        let key = wide(&bin_key(dir.path()));
        let before = setting(&key);
        println!("NukeOnDelete before: {before:?}");
        let nuking = Nuking::set(&key, before.clone());
        let ran = ran(&path, judged);
        drop(nuking);
        assert_eq!(setting(&key), before, "put back as it was");
        println!("with the bin set to delete for good: {ran:?}");
        let _binned = outcome(&ran).ok().map(InTheBin::new);
        assert_eq!(outcome(&ran), Err(Unrecycled::WouldDelete));
        assert_eq!(names_in(dir.path()), ["a.txt"]);
        assert_eq!(fs::read(dir.path().join("a.txt")).ok().as_deref(), Some(&b"a"[..]));
    }
}
