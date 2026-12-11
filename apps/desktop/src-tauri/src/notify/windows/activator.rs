//! The toasts' activator: how a click on one of the app's toasts reaches it, whether the app runs or quit. Windows' own way for an app outside
//! the Store: the Start menu shortcut that carries the app's AppUserModelID also names a COM class (`System.AppUserModel.ToastActivatorCLSID`),
//! registered for this person alone with this program as its local server. A click while the app runs reaches the class object this run
//! registered; after it quit, Windows starts the program (adding `-Embedding`, which the app runs as any launch), waits for it to register
//! the class object, and calls it. Either way the call names the toast's AppUserModelID and its `launch`, which for Sylo's toasts is a kind's
//! name and nothing else: only that is taken, so no click can open an address, a file or anything but the app's own window.
//!
//! The class is a name-based UUID of the build's identifier (`class_of`), so staging, production and a developer's build each have their own,
//! and none takes another's clicks. As it starts, the app points the class at this program and gives the class to its shortcuts, writing
//! each only when it says something else (a fresh install makes the shortcut anew; an update or a move gives the program another path), and
//! only where a shortcut at the top of the person's Start menu carries its identifier: a build with no shortcut shows no toast, so it
//! registers nothing.
//!
//! COM: the class object is registered from a thread of its own in the process's multithreaded apartment, where that thread stays for the
//! run, so Windows' calls arrive on COM's own threads whatever the window's thread is doing. The two objects are made once and never freed,
//! so they keep no count of references, and each function below is reached only through its own object's table, which is why it may read
//! the object it is called on as that object.

#![allow(unsafe_code)]

use std::ffi::{OsStr, OsString, c_void};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use windows::Win32::Foundation::{CLASS_E_NOAGGREGATION, E_NOINTERFACE, E_POINTER, ERROR_SUCCESS, S_OK};
use windows::Win32::Storage::EnhancedStorage::{PKEY_AppUserModel_ID, PKEY_AppUserModel_ToastActivatorCLSID};
use windows::Win32::System::Com::StructuredStorage::{InitPropVariantFromCLSID, PropVariantToGUID};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoRegisterClassObject, CoTaskMemFree, CoUninitialize,
    IClassFactory, IClassFactory_Vtbl, IPersistFile, REGCLS_MULTIPLEUSE, STGM, STGM_READ, STGM_READWRITE,
};
use windows::Win32::System::Registry::{HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ, RegDeleteKeyW, RegGetValueW, RegSetKeyValueW};
use windows::Win32::UI::Notifications::{INotificationActivationCallback, INotificationActivationCallback_Vtbl, NOTIFICATION_USER_INPUT_DATA};
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{
    FOLDERID_Programs, IShellLinkW, KF_FLAG_DEFAULT, SHCNE_UPDATEITEM, SHCNF_PATHW, SHChangeNotify, SHGetKnownFolderPath, ShellLink,
};
use windows::core::{BOOL, BSTR, GUID, HRESULT, HSTRING, IUnknown, IUnknown_Vtbl, Interface, PCWSTR};

use crate::hands::log;
use crate::notify::Kind;

/// The namespace of the classes this app names. Fixed: another would give every build a new class, which its shortcuts would take at the
/// next start, leaving the old class's key behind.
const NAMESPACE: GUID = GUID::from_values(0xf5f0_166f, 0x4ae0, 0x400d, [0xbd, 0xbf, 0x28, 0x2e, 0x0c, 0xda, 0xac, 0x85]);
/// Where Windows finds a class's program for this person (HKCU, which needs no administrator).
const CLASSES: &str = r"Software\Classes\CLSID";
/// The longest `launch` read, in UTF-16 units: a kind's name is a short word, and anything longer is refused without being read further.
const LAUNCH_MOST: usize = 16;

/// RFC 9562's name-based UUID (version 5, SHA-1) of `name` in `namespace`.
fn name_based(namespace: GUID, name: &[u8]) -> GUID {
    let mut input = namespace.to_u128().to_be_bytes().to_vec();
    input.extend_from_slice(name);
    let hash = ring::digest::digest(&ring::digest::SHA1_FOR_LEGACY_USE_ONLY, &input);
    let mut bytes = [0_u8; 16];
    bytes.copy_from_slice(&hash.as_ref()[..16]);
    // The version, 5, in the high four bits of byte 6, and the RFC's variant, 0b10, in the high two of byte 8.
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    GUID::from_u128(u128::from_be_bytes(bytes))
}

/// The class of the build whose identifier is `identifier`.
pub fn class_of(identifier: &str) -> GUID {
    name_based(NAMESPACE, identifier.as_bytes())
}

/// Where a click waits for the page: until the page first asks a notification command, which it does as its listener for clicks comes up,
/// the newest click is held.
#[derive(Debug, Default)]
struct Clicks {
    listening: bool,
    held: Option<Kind>,
}

impl Clicks {
    /// A click of `kind`: the kind to tell the page now, or none while it is held for the page.
    fn clicked(&mut self, kind: Kind) -> Option<Kind> {
        if self.listening {
            return Some(kind);
        }
        self.held = Some(kind);
        None
    }

    /// The page asked: the click held for it, once.
    fn page_asked(&mut self) -> Option<Kind> {
        self.listening = true;
        self.held.take()
    }
}

/// The app's side of the clicks on its toasts.
pub struct Activator {
    identifier: String,
    clicks: Mutex<Clicks>,
    in_place: AtomicBool,
    tell: Box<dyn Fn(Kind) + Send + Sync>,
}

impl Activator {
    /// The activator of the build `identifier`, which hands each click it takes to `tell`.
    pub fn new(identifier: &str, tell: impl Fn(Kind) + Send + Sync + 'static) -> Self {
        Self { identifier: identifier.to_owned(), clicks: Mutex::new(Clicks::default()), in_place: AtomicBool::new(false), tell: Box::new(tell) }
    }

    /// Whether Windows brings a click here: the class object registered in this run, and a shortcut naming the class.
    pub fn in_place(&self) -> bool {
        self.in_place.load(Ordering::Acquire)
    }

    /// The page asked a notification command, so its listener for clicks is up: a click held for it is told now.
    pub fn page_asked(&self) {
        let held = self.clicks.lock().unwrap_or_else(PoisonError::into_inner).page_asked();
        if let Some(kind) = held {
            log::event_words("notify.click_told", &[("kind", kind.name())], &[]);
            (self.tell)(kind);
        }
    }

    /// A call from Windows, with the toast's AppUserModelID and its `launch` as read (none where too long to be Sylo's).
    fn activated(&self, aumid: Option<&str>, launch: Option<&str>) {
        let Some(kind) = click_of(&self.identifier, aumid, launch) else {
            log::event("notify.click_refused", &[]);
            return;
        };
        let now = self.clicks.lock().unwrap_or_else(PoisonError::into_inner).clicked(kind);
        log::event_words("notify.clicked", &[("kind", kind.name())], &[("held", u64::from(now.is_none()))]);
        if let Some(kind) = now {
            (self.tell)(kind);
        }
    }
}

/// The kind a click names, when it is on one of this build's toasts: its AppUserModelID is the identifier, and its `launch` a kind's name.
fn click_of(identifier: &str, aumid: Option<&str>, launch: Option<&str>) -> Option<Kind> {
    if aumid? != identifier {
        return None;
    }
    Kind::read(launch?)
}

/// The text at `text` when it ends within `most` UTF-16 units; none when it is null, longer, or not text. No unit past its end or past
/// `most` is read, so a long one costs nothing.
///
/// The caller's promise: `text` is null or text that ends in 0, as COM marshals a string argument.
unsafe fn bounded(text: PCWSTR, most: usize) -> Option<String> {
    if text.is_null() {
        return None;
    }
    let mut units = Vec::new();
    for at in 0..=most {
        // SAFETY: the text ends in 0 and the loop stops at its first 0, so `at` never passes its end.
        let unit = unsafe { *text.0.add(at) };
        if unit == 0 {
            return String::from_utf16(&units).ok();
        }
        units.push(unit);
    }
    None
}

/// The class object Windows asks for an activator. Its table comes first, as COM reads it.
#[repr(C)]
struct Factory {
    table: &'static IClassFactory_Vtbl,
    callback: &'static Callback,
}

/// The activator Windows calls: one, which every `CreateInstance` gives.
#[repr(C)]
struct Callback {
    table: &'static INotificationActivationCallback_Vtbl,
    activator: Arc<Activator>,
}

static FACTORY_TABLE: IClassFactory_Vtbl = IClassFactory_Vtbl {
    base__: IUnknown_Vtbl { QueryInterface: factory_query, AddRef: kept, Release: kept },
    CreateInstance: create_instance,
    LockServer: lock_server,
};

static CALLBACK_TABLE: INotificationActivationCallback_Vtbl =
    INotificationActivationCallback_Vtbl { base__: IUnknown_Vtbl { QueryInterface: callback_query, AddRef: kept, Release: kept }, Activate: activate };

/// `AddRef` and `Release`: the objects live as long as the process, so a count would change nothing.
extern "system" fn kept(_: *mut c_void) -> u32 {
    1
}

/// `QueryInterface` of an object that is `answers` (and IUnknown) and nothing else.
///
/// The caller's promise: `asked` is an interface's id or null, and `out` a place for a pointer or null.
unsafe fn answer(this: *mut c_void, asked: *const GUID, answers: &GUID, out: *mut *mut c_void) -> HRESULT {
    if out.is_null() {
        return E_POINTER;
    }
    // SAFETY: an id or null, as the caller promised.
    let known = unsafe { asked.as_ref() }.is_some_and(|asked| asked == answers || *asked == IUnknown::IID);
    // SAFETY: a place for a pointer, not null; it is null after a refusal, as COM asks.
    unsafe { *out = if known { this } else { ptr::null_mut() } };
    if known { S_OK } else { E_NOINTERFACE }
}

unsafe extern "system" fn factory_query(this: *mut c_void, asked: *const GUID, out: *mut *mut c_void) -> HRESULT {
    // SAFETY: COM's own arguments, as `answer` asks.
    unsafe { answer(this, asked, &IClassFactory::IID, out) }
}

unsafe extern "system" fn callback_query(this: *mut c_void, asked: *const GUID, out: *mut *mut c_void) -> HRESULT {
    // SAFETY: COM's own arguments, as `answer` asks.
    unsafe { answer(this, asked, &INotificationActivationCallback::IID, out) }
}

unsafe extern "system" fn create_instance(this: *mut c_void, outer: *mut c_void, asked: *const GUID, out: *mut *mut c_void) -> HRESULT {
    if out.is_null() {
        return E_POINTER;
    }
    if !outer.is_null() {
        // SAFETY: a place for a pointer, not null.
        unsafe { *out = ptr::null_mut() };
        return CLASS_E_NOAGGREGATION;
    }
    // SAFETY: `this` is the factory whose table this function is in, which is never freed.
    let factory = unsafe { &*this.cast::<Factory>() };
    let callback = ptr::from_ref(factory.callback).cast_mut().cast::<c_void>();
    // SAFETY: the callback is never freed, and `asked` and `out` are COM's own arguments.
    unsafe { callback_query(callback, asked, out) }
}

extern "system" fn lock_server(_: *mut c_void, _: BOOL) -> HRESULT {
    S_OK
}

unsafe extern "system" fn activate(this: *mut c_void, aumid: PCWSTR, launch: PCWSTR, _: *const NOTIFICATION_USER_INPUT_DATA, _: u32) -> HRESULT {
    // SAFETY: `this` is the callback whose table this function is in, which is never freed.
    let callback = unsafe { &*this.cast::<Callback>() };
    let activator = &callback.activator;
    // SAFETY: COM passes both as text that ends in 0, or null; what a person typed into a toast (the data) is never read, as Sylo's have no field.
    let (aumid, launch) = unsafe { (bounded(aumid, activator.identifier.encode_utf16().count()), bounded(launch, LAUNCH_MOST)) };
    activator.activated(aumid.as_deref(), launch.as_deref());
    S_OK
}

/// The class object for `activator`, made once: never freed, as COM keeps it for the run.
fn factory(activator: Arc<Activator>) -> *mut c_void {
    let callback: &'static Callback = Box::leak(Box::new(Callback { table: &CALLBACK_TABLE, activator }));
    let factory: &'static Factory = Box::leak(Box::new(Factory { table: &FACTORY_TABLE, callback }));
    ptr::from_ref(factory).cast_mut().cast()
}

/// Registers `activator`'s class object for `clsid` in this thread's apartment, so Windows calls it for a click (and a launch it started waits on it).
fn register(activator: Arc<Activator>, clsid: &GUID) -> windows::core::Result<()> {
    let object = factory(activator);
    // SAFETY: an object whose table comes first and which is never freed, so the borrowed interface stays valid for as long as COM keeps it.
    let Some(unknown) = (unsafe { IUnknown::from_raw_borrowed(&object) }) else {
        return Err(E_POINTER.into());
    };
    // SAFETY: the class's id lives through the call. The cookie isn't kept: the class stays registered until the process ends.
    unsafe { CoRegisterClassObject(clsid, unknown, CLSCTX_LOCAL_SERVER, REGCLS_MULTIPLEUSE) }.map(|_| ())
}

fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain([0]).collect()
}

fn class_key(root: &str, clsid: &GUID) -> String {
    format!(r"{root}\{{{clsid:?}}}")
}

fn server_key(root: &str, clsid: &GUID) -> Vec<u16> {
    wide(OsStr::new(&format!(r"{}\LocalServer32", class_key(root, clsid))))
}

/// The command line Windows starts the class's program with: the program alone, quoted. Windows adds `-Embedding`.
fn server_of(exe: &Path) -> OsString {
    let mut line = OsString::from("\"");
    line.push(exe.as_os_str());
    line.push("\"");
    line
}

/// Two command lines compared as Windows compares paths, without regard to case.
fn same(have: &OsStr, want: &OsStr) -> bool {
    have.to_string_lossy().to_lowercase() == want.to_string_lossy().to_lowercase()
}

/// The class's program under `root`, as written, through the registry's own API as wide text.
fn server(root: &str, clsid: &GUID) -> Option<OsString> {
    let key = server_key(root, clsid);
    let mut bytes = 0_u32;
    // SAFETY: a key name that ends in 0 and lives through the call; asking for the size takes no buffer, and the default value is no name.
    let found = unsafe { RegGetValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR::null(), RRF_RT_REG_SZ, None, None, Some(&mut bytes)) };
    if found != ERROR_SUCCESS || bytes < 2 {
        return None;
    }
    let mut text = vec![0_u16; (bytes as usize).div_ceil(2)];
    let mut size = u32::try_from(text.len() * 2).ok()?;
    // SAFETY: the buffer holds `size` bytes, which the call writes no more than and says how many it wrote; the key is as above.
    let read =
        unsafe { RegGetValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR::null(), RRF_RT_REG_SZ, None, Some(text.as_mut_ptr().cast()), Some(&mut size)) };
    if read != ERROR_SUCCESS {
        return None;
    }
    // The size counts the end of the text.
    let units = &text[..(size as usize / 2).min(text.len())];
    let end = units.iter().position(|unit| *unit == 0).unwrap_or(units.len());
    Some(OsString::from_wide(&units[..end]))
}

/// Points the class under `root` at `exe`, unless it already names it: whether it was written now, or `None` when it couldn't be.
fn point(root: &str, clsid: &GUID, exe: &Path) -> Option<bool> {
    let line = server_of(exe);
    if server(root, clsid).is_some_and(|have| same(&have, &line)) {
        return Some(false);
    }
    let (key, value) = (server_key(root, clsid), wide(&line));
    let bytes = u32::try_from(value.len() * 2).ok()?;
    // SAFETY: the key and the value are text that ends in 0 and lives through the call, `bytes` is the value's size with its end, and the
    // keys are made where they aren't there.
    let set = unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR::null(), REG_SZ.0, Some(value.as_ptr().cast()), bytes) };
    (set == ERROR_SUCCESS).then_some(true)
}

/// Removes the class under `root` when it names `exe`, so another install's stays: true once no class there names `exe`, as when none did.
fn forget_at(root: &str, clsid: &GUID, exe: &Path) -> bool {
    if !server(root, clsid).is_some_and(|have| same(&have, &server_of(exe))) {
        return true;
    }
    let (server, class) = (server_key(root, clsid), wide(OsStr::new(&class_key(root, clsid))));
    // SAFETY: key names that end in 0 and live through the calls; the program's key goes first, so the class's holds no subkey when it goes.
    unsafe {
        RegDeleteKeyW(HKEY_CURRENT_USER, PCWSTR(server.as_ptr())) == ERROR_SUCCESS && RegDeleteKeyW(HKEY_CURRENT_USER, PCWSTR(class.as_ptr())) == ERROR_SUCCESS
    }
}

/// For an uninstaller (an update keeps it): removes the class of the build `identifier` when it names this program. True once none names it.
pub fn forget(identifier: &str) -> bool {
    std::env::current_exe().is_ok_and(|exe| forget_at(CLASSES, &class_of(identifier), &exe))
}

/// The person's own Start menu programs folder, where the setup makes the app's shortcut.
fn programs() -> Option<PathBuf> {
    // SAFETY: a known folder's id, no flags and no token (this person's own); the path the system gives is freed below.
    let path = unsafe { SHGetKnownFolderPath(&FOLDERID_Programs, KF_FLAG_DEFAULT, None) }.ok()?;
    // SAFETY: the system's text, which ends in 0, copied before it is freed.
    let folder = PathBuf::from(OsString::from_wide(unsafe { path.as_wide() }));
    // SAFETY: the system's allocation, freed once.
    unsafe { CoTaskMemFree(Some(path.0.cast_const().cast())) };
    Some(folder)
}

/// The shortcut at `path` as Windows reads it, with its properties, which are read only unless it is loaded `mode` read and write. Nothing
/// holds the file open afterwards.
fn load(path: &Path, mode: STGM) -> windows::core::Result<(IPersistFile, IPropertyStore)> {
    // SAFETY: the system's own class, made in this thread's apartment.
    let link: IShellLinkW = unsafe { CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER) }?;
    let file: IPersistFile = link.cast()?;
    // SAFETY: a path that lives through the call.
    unsafe { file.Load(&HSTRING::from(path.as_os_str()), mode) }?;
    Ok((file, link.cast()?))
}

/// Whether a shortcut's properties carry `aumid`, and then whether they name `clsid` already.
fn carries(store: &IPropertyStore, aumid: &str, clsid: &GUID) -> Option<bool> {
    // SAFETY: the system's own key; the value is a copy, cleared when it drops.
    let id = unsafe { store.GetValue(&PKEY_AppUserModel_ID) }.ok()?;
    if aumid != BSTR::try_from(&id).ok()? {
        return None;
    }
    // SAFETY: as above. A shortcut with no class gives an empty value, which no GUID is read from.
    let class = unsafe { store.GetValue(&PKEY_AppUserModel_ToastActivatorCLSID) }.ok();
    // SAFETY: a value the store gave, read as a GUID where it is one.
    Some(class.is_some_and(|class| unsafe { PropVariantToGUID(&class) }.is_ok_and(|have| have == *clsid)))
}

/// The shortcuts at the top of `folder`, where the setup makes them, that carry `aumid`: each with whether it names `clsid` already.
fn shortcuts(folder: &Path, aumid: &str, clsid: &GUID) -> Vec<(PathBuf, bool)> {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("lnk")))
        .filter_map(|path| {
            let (_, store) = load(&path, STGM_READ).ok()?;
            carries(&store, aumid, clsid).map(|named| (path, named))
        })
        .collect()
}

/// Gives the shortcut at `path` the class, leaving the rest of it as it was, and tells the shell, whose list of apps the class is read from.
fn stamp(path: &Path, clsid: &GUID) -> windows::core::Result<()> {
    let (file, store) = load(path, STGM_READWRITE)?;
    // SAFETY: the class's id lives through the call; the value made is cleared when it drops.
    let value = unsafe { InitPropVariantFromCLSID(clsid) }?;
    // SAFETY: the system's own key and the value above, the store's own commit, and the shortcut written back where it was read.
    unsafe {
        store.SetValue(&PKEY_AppUserModel_ToastActivatorCLSID, &value)?;
        store.Commit()?;
        file.Save(&HSTRING::from(path.as_os_str()), true)?;
    }
    let path = wide(path.as_os_str());
    // SAFETY: a path that ends in 0 and lives through the call, which reads it and returns.
    unsafe { SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW, Some(path.as_ptr().cast()), None) };
    Ok(())
}

/// What putting the activator in place did.
#[derive(Debug, Default, PartialEq, Eq)]
struct Placed {
    /// The shortcuts that carry the identifier.
    shortcuts: usize,
    /// Whether the class's program was written now.
    pointed: bool,
    /// The shortcuts given the class now.
    stamped: usize,
    /// The shortcuts that name the class after.
    naming: usize,
}

/// Points the class under `root` at `exe` and gives it to each shortcut of `folder` that carries `aumid`, writing nothing when no shortcut does.
fn put_in_place(root: &str, folder: &Path, aumid: &str, clsid: &GUID, exe: &Path) -> Placed {
    let found = shortcuts(folder, aumid, clsid);
    if found.is_empty() {
        return Placed::default();
    }
    let named = found.iter().filter(|(_, named)| *named).count();
    // A shortcut given a class whose program isn't written would send a click after a quit nowhere, so none is given it then.
    let Some(pointed) = point(root, clsid, exe) else {
        return Placed { shortcuts: found.len(), naming: named, ..Placed::default() };
    };
    let stamped = found.iter().filter(|(path, named)| !named && stamp(path, clsid).is_ok()).count();
    Placed { shortcuts: found.len(), pointed, stamped, naming: named + stamped }
}

/// Starts `activator` on a thread of its own: its class object registered first, so a launch Windows started for a click is answered at
/// once, then its program and shortcuts.
pub fn start(activator: &Arc<Activator>) {
    let activator = Arc::clone(activator);
    let started = std::thread::Builder::new().name(String::from("sylo-toast-activator")).spawn(move || serve(&activator));
    if started.is_err() {
        log::event("notify.activator_unstarted", &[]);
    }
}

fn serve(activator: &Arc<Activator>) {
    // SAFETY: no reserved pointer, on this thread, which has no apartment yet.
    if unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_err() {
        log::event("notify.activator", &[("registered", 0)]);
        return;
    }
    let clsid = class_of(&activator.identifier);
    if register(Arc::clone(activator), &clsid).is_err() {
        log::event("notify.activator", &[("registered", 0)]);
        // SAFETY: the one balancing call, with nothing of COM's held by this thread.
        unsafe { CoUninitialize() };
        return;
    }
    let placed = match (programs(), std::env::current_exe()) {
        (Some(folder), Ok(exe)) => put_in_place(CLASSES, &folder, &activator.identifier, &clsid, &exe),
        _ => Placed::default(),
    };
    activator.in_place.store(placed.naming > 0, Ordering::Release);
    log::event(
        "notify.activator",
        &[
            ("registered", 1),
            ("shortcuts", placed.shortcuts as u64),
            ("pointed", u64::from(placed.pointed)),
            ("stamped", placed.stamped as u64),
            ("in_place", u64::from(placed.naming > 0)),
        ],
    );
    // The class object is served in this apartment, which lasts while a thread is in it: this one stays, doing nothing, for the run.
    loop {
        std::thread::park();
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::{OsStr, c_void};
    use std::fs;
    use std::path::Path;
    use std::ptr;
    use std::sync::{Arc, Mutex, PoisonError};

    use windows::Win32::Foundation::{CLASS_E_NOAGGREGATION, E_ACCESSDENIED, E_NOINTERFACE, E_POINTER, ERROR_SUCCESS};
    use windows::Win32::Storage::EnhancedStorage::PKEY_AppUserModel_ID;
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, IClassFactory, IPersistFile,
    };
    use windows::Win32::System::Registry::{HKEY, HKEY_CURRENT_USER, KEY_READ, RegCloseKey, RegDeleteTreeW, RegOpenKeyExW};
    use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows::Win32::System::Threading::GetCurrentProcessId;
    use windows::Win32::UI::Notifications::INotificationActivationCallback;
    use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
    use windows::core::{GUID, HSTRING, IUnknown, Interface, PCWSTR};

    use super::{
        Activator, LAUNCH_MOST, Placed, bounded, class_key, class_of, click_of, create_instance, factory, factory_query, forget_at, name_based, put_in_place,
        register, server, server_of, shortcuts, wide,
    };
    use crate::hands::testing::TempDir;
    use crate::notify::Kind;

    const ME: &str = "im.sylo.desktop.test";

    fn recording(identifier: &str) -> (Arc<Activator>, Arc<Mutex<Vec<Kind>>>) {
        let told = Arc::new(Mutex::new(Vec::new()));
        let into = Arc::clone(&told);
        let activator = Activator::new(identifier, move |kind| into.lock().unwrap_or_else(PoisonError::into_inner).push(kind));
        (Arc::new(activator), told)
    }

    fn told(told: &Mutex<Vec<Kind>>) -> Vec<Kind> {
        told.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// Runs `work` on a thread of its own in COM's multithreaded apartment, as the app's activator thread is.
    fn in_apartment<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> T {
        std::thread::spawn(move || {
            // SAFETY: no reserved pointer, on this new thread with no apartment; the apartment ends with the thread.
            assert!(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok(), "an apartment");
            work()
        })
        .join()
        .expect("the work ran")
    }

    /// Whether this process runs in session 0, the services' own, where nobody is signed in and there is no desktop for a toast or its click.
    fn in_session_zero() -> bool {
        let mut session = u32::MAX;
        // SAFETY: this process's own id, and a place for one number.
        unsafe { ProcessIdToSessionId(GetCurrentProcessId(), &mut session) }.is_ok() && session == 0
    }

    /// A key under the person's own hive for one test, taken away whole when it drops.
    struct TestRoot(String);

    impl TestRoot {
        fn new(identifier: &str) -> Self {
            Self(format!(r"Software\{identifier}"))
        }

        fn has(&self, key: &str) -> bool {
            let name = wide(OsStr::new(key));
            let mut opened = HKEY::default();
            // SAFETY: a key name that ends in 0 and lives through the call, and a place for the key, closed below when it opened.
            let found = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, PCWSTR(name.as_ptr()), None, KEY_READ, &mut opened) } == ERROR_SUCCESS;
            if found {
                // SAFETY: the key just opened, closed once.
                let _ = unsafe { RegCloseKey(opened) };
            }
            found
        }
    }

    impl Drop for TestRoot {
        fn drop(&mut self) {
            let key = wide(OsStr::new(&self.0));
            // SAFETY: a key name that ends in 0 and lives through the call; the key is this test's own, and goes with all it holds.
            let _ = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr())) };
        }
    }

    #[test]
    fn each_build_has_a_class_of_its_own() {
        let dns = GUID::from_values(0x6ba7_b810, 0x9dad, 0x11d1, [0x80, 0xb4, 0x00, 0xc0, 0x4f, 0xd4, 0x30, 0xc8]);
        assert_eq!(format!("{:?}", name_based(dns, b"www.example.com")), "2ED6657D-E927-568B-95E1-2665A8AEA6A2", "RFC 9562's own example");
        // Pinned: a build that derives another class leaves its toasts' clicks with the old one until its next start.
        for (identifier, class) in [
            ("im.sylo.desktop", "CC41D9AC-35BF-5F6D-8F4A-8BEEC0D73547"),
            ("im.sylo.desktop.staging", "4CC3DAE9-3570-5475-982B-92E30D65B14A"),
            ("im.sylo.desktop.dev", "5ECCA4F6-9DBF-57E9-9074-8BC16DC099ED"),
        ] {
            assert_eq!(format!("{:?}", class_of(identifier)), class, "{identifier}");
        }
    }

    #[test]
    fn only_a_kind_on_this_builds_toast_is_taken() {
        for (launch, kind) in [("message", Kind::Message), ("card", Kind::Card), ("task", Kind::Task)] {
            assert_eq!(click_of(ME, Some(ME), Some(launch)), Some(kind));
            assert!(launch.len() <= LAUNCH_MOST, "every kind's name is read whole");
        }
        assert_eq!(click_of(ME, Some("im.sylo.desktop.staging"), Some("message")), None, "another build's toast");
        assert_eq!(click_of(ME, None, Some("message")), None);
        assert_eq!(click_of(ME, Some(ME), None), None);
        for launch in [
            "",
            "Message",
            " message",
            "message ",
            "message&chat=main",
            "https://example.com/",
            "file:///C:/Windows/System32/calc.exe",
            "sylo://localhost/chat",
            "--remove-local-data",
        ] {
            assert_eq!(click_of(ME, Some(ME), Some(launch)), None, "{launch}");
        }
    }

    #[test]
    fn what_windows_passes_is_read_no_further_than_a_kind() {
        let text = |text: &str| wide(OsStr::new(text));
        let (message, long, exact, unpaired) = (text("message"), text(&"a".repeat(4096)), text(&"a".repeat(LAUNCH_MOST)), [0xd800_u16, 0]);
        // SAFETY: each is text that ends in 0, or null.
        unsafe {
            assert_eq!(bounded(PCWSTR(message.as_ptr()), LAUNCH_MOST).as_deref(), Some("message"));
            assert_eq!(bounded(PCWSTR::null(), LAUNCH_MOST), None);
            assert_eq!(bounded(PCWSTR(long.as_ptr()), LAUNCH_MOST), None, "longer than any kind's name");
            assert_eq!(bounded(PCWSTR(exact.as_ptr()), LAUNCH_MOST).map(|read| read.len()), Some(LAUNCH_MOST));
            assert_eq!(bounded(PCWSTR(unpaired.as_ptr()), LAUNCH_MOST), None, "not text");
        }
        let unended = [u16::from(b'a'); LAUNCH_MOST + 1];
        // SAFETY: this buffer has no end, and holds exactly the units the reader may read before it refuses: none past it is read.
        assert_eq!(unsafe { bounded(PCWSTR(unended.as_ptr()), LAUNCH_MOST) }, None);
    }

    #[test]
    fn a_click_waits_for_the_page_to_listen() {
        let (activator, heard) = recording(ME);
        activator.activated(Some(ME), Some("task"));
        activator.activated(Some(ME), Some("card"));
        assert!(told(&heard).is_empty(), "the page isn't listening yet");
        activator.page_asked();
        assert_eq!(told(&heard), [Kind::Card], "the newest click, once the page asks");
        activator.page_asked();
        assert_eq!(told(&heard), [Kind::Card], "told once");
        activator.activated(Some(ME), Some("message"));
        assert_eq!(told(&heard), [Kind::Card, Kind::Message], "at once from then on");
        activator.activated(Some(ME), Some("https://example.com/"));
        activator.activated(Some("im.sylo.desktop.staging"), Some("message"));
        assert_eq!(told(&heard).len(), 2, "nothing else is told");
    }

    #[test]
    fn the_class_object_answers_as_com_asks() {
        let (activator, heard) = recording(ME);
        activator.page_asked();
        let object = factory(activator);
        // SAFETY: the factory just made, never freed; every call below goes through its own tables, as COM's would.
        unsafe {
            let factory = IClassFactory::from_raw_borrowed(&object).expect("a factory");
            let callback: INotificationActivationCallback = factory.CreateInstance(None::<&IUnknown>).expect("an activator");
            let me = HSTRING::from(ME);
            callback.Activate(&me, &HSTRING::from("card"), &[]).expect("activated");
            callback.Activate(&me, &HSTRING::from("file:///C:/Windows/System32/calc.exe"), &[]).expect("answered, and refused");
            assert!(callback.cast::<IPersistFile>().is_err(), "it is nothing else");
            let outer: IUnknown = callback.cast().expect("itself");
            let aggregated = factory.CreateInstance::<_, INotificationActivationCallback>(&outer).err().map(|refused| refused.code());
            assert_eq!(aggregated, Some(CLASS_E_NOAGGREGATION));
        }
        assert_eq!(told(&heard), [Kind::Card]);
    }

    // What COM does with the class object before and around a click, asked of it directly: what it is, a lock, a call with no place for its
    // answer, and a click that names no toast of this build or no kind. No activation routes these, so they hold where COM brings none.
    #[test]
    fn the_class_object_is_a_factory_alone_and_a_call_with_no_toast_or_no_kind_tells_nothing() {
        let (activator, heard) = recording(ME);
        activator.page_asked();
        let object = factory(activator);
        // SAFETY: the factory just made, never freed; each call goes through its own tables, or is a table's function given what COM may give it.
        unsafe {
            let factory = IClassFactory::from_raw_borrowed(&object).expect("a factory");
            assert!(factory.cast::<IUnknown>().is_ok() && factory.cast::<IClassFactory>().is_ok(), "itself");
            assert!(factory.cast::<INotificationActivationCallback>().is_err(), "the factory is not the activator");
            factory.LockServer(true).expect("a lock changes nothing");
            assert_eq!(factory_query(object, &IClassFactory::IID, ptr::null_mut()), E_POINTER, "no place for the answer");
            assert_eq!(create_instance(object, ptr::null_mut(), &INotificationActivationCallback::IID, ptr::null_mut()), E_POINTER);
            let mut answered = ptr::dangling_mut::<c_void>();
            assert_eq!(factory_query(object, ptr::null(), &mut answered), E_NOINTERFACE, "no interface named");
            assert!(answered.is_null(), "and nothing given");
            let callback: INotificationActivationCallback = factory.CreateInstance(None::<&IUnknown>).expect("an activator");
            callback.Activate(PCWSTR::null(), &HSTRING::from("card"), &[]).expect("answered, and refused");
            callback.Activate(&HSTRING::from(ME), PCWSTR::null(), &[]).expect("answered, and refused");
            callback.Activate(&HSTRING::from("im.sylo.desktop.staging"), &HSTRING::from("card"), &[]).expect("answered, and refused");
        }
        assert!(told(&heard).is_empty(), "nothing was told");
    }

    #[test]
    fn com_reaches_the_class_this_process_registered() {
        let identifier = format!("{ME}-register-{}", std::process::id());
        let (activator, heard) = recording(&identifier);
        activator.page_asked();
        let reached = in_apartment(move || {
            let clsid = class_of(&identifier);
            register(activator, &clsid).expect("registered");
            // SAFETY: the class just registered in this process, asked for through COM's own activation.
            let activated: windows::core::Result<INotificationActivationCallback> = unsafe { CoCreateInstance(&clsid, None, CLSCTX_LOCAL_SERVER) };
            // COM refuses to activate a local server for a process in the services' session (a runner that is a service). That refusal alone, and
            // only there, is a skip, printed, and never a pass: registering is still held above, and the class object's own answers by the direct tests.
            if in_session_zero() && activated.as_ref().is_err_and(|refused| refused.code() == E_ACCESSDENIED) {
                eprintln!("SKIPPED com_reaches_the_class_this_process_registered: session 0 has no desktop, and COM refused the activation (0x80070005)");
                return false;
            }
            // SAFETY: text that lives through the call, and no data.
            unsafe { activated.expect("activated").Activate(&HSTRING::from(identifier.as_str()), &HSTRING::from("message"), &[]) }.expect("called");
            true
        });
        assert_eq!(told(&heard), if reached { vec![Kind::Message] } else { Vec::new() });
    }

    /// A shortcut at `path` to `target`, carrying `aumid` when given (as the setup writes it, a BSTR).
    fn shortcut(path: &Path, target: &Path, aumid: Option<&str>) {
        // SAFETY: the system's own class and calls, with text that lives through each.
        unsafe {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).expect("a link");
            link.SetPath(&HSTRING::from(target.as_os_str())).expect("its target");
            if let Some(aumid) = aumid {
                let store: IPropertyStore = link.cast().expect("its properties");
                store.SetValue(&PKEY_AppUserModel_ID, &aumid.into()).expect("its id");
                store.Commit().expect("kept");
            }
            link.cast::<IPersistFile>().expect("a file").Save(&HSTRING::from(path.as_os_str()), true).expect("saved");
        }
    }

    #[test]
    fn the_shortcuts_carrying_the_identifier_name_the_class_and_the_class_this_program() {
        let identifier = format!("{ME}-shortcut-{}", std::process::id());
        let root = TestRoot::new(&identifier);
        let dir = TempDir::new("toast-activator");
        let folder = dir.path().join("Programs");
        let elsewhere = dir.path().join("Sylo Old").join("sylo-desktop.exe");
        let exe = std::env::current_exe().expect("this program");
        let clsid = class_of(&identifier);
        let (key, inner, me, program) = (root.0.clone(), folder.clone(), identifier.clone(), exe.clone());
        in_apartment(move || {
            fs::create_dir_all(inner.join("Sylo")).expect("a folder");
            assert_eq!(put_in_place(&key, &inner, &me, &clsid, &program), Placed::default(), "no shortcut, so nothing written");
            assert_eq!(server(&key, &clsid), None);
            shortcut(&inner.join("Sylo.lnk"), &program, Some(&me));
            shortcut(&inner.join("Sylo Old.lnk"), &program, Some(&me));
            shortcut(&inner.join("Elsewhere.lnk"), &program, Some("im.sylo.desktop.elsewhere"));
            shortcut(&inner.join("Plain.lnk"), &program, None);
            shortcut(&inner.join("Sylo").join("Sylo.lnk"), &program, Some(&me));
            fs::write(inner.join("broken.lnk"), "not a shortcut").expect("written");
            let others = ["Elsewhere.lnk", "Plain.lnk", "broken.lnk"].map(|name| (name, fs::read(inner.join(name)).expect("read")));

            let placed = put_in_place(&key, &inner, &me, &clsid, &program);
            assert_eq!(placed, Placed { shortcuts: 2, pointed: true, stamped: 2, naming: 2 }, "both of this build's at the top of the folder");
            let mut named = shortcuts(&inner, &me, &clsid);
            named.sort();
            assert_eq!(named, [(inner.join("Sylo Old.lnk"), true), (inner.join("Sylo.lnk"), true)]);
            assert_eq!(shortcuts(&inner.join("Sylo"), &me, &clsid), [(inner.join("Sylo").join("Sylo.lnk"), false)], "a folder below is left alone");
            for (name, bytes) in others {
                assert_eq!(fs::read(inner.join(name)).expect("read"), bytes, "{name} untouched");
            }
            assert_eq!(server(&key, &clsid), Some(server_of(&program)), "the program, quoted");
            let again = put_in_place(&key, &inner, &me, &clsid, &program);
            assert_eq!(again, Placed { shortcuts: 2, pointed: false, stamped: 0, naming: 2 }, "nothing written again");

            // A key name past the registry's limit of 255 characters can't be written: no new shortcut is given the class then.
            let unwritable = format!(r"{key}\{}", "x".repeat(300));
            shortcut(&inner.join("Sylo New.lnk"), &program, Some(&me));
            let refused = put_in_place(&unwritable, &inner, &me, &clsid, &program);
            assert_eq!(refused, Placed { shortcuts: 3, pointed: false, stamped: 0, naming: 2 }, "the two that name it already still do");
            assert!(shortcuts(&inner, &me, &clsid).contains(&(inner.join("Sylo New.lnk"), false)));
        });
        assert!(forget_at(&root.0, &clsid, &elsewhere), "another install's class names nothing of this program's");
        assert_eq!(server(&root.0, &clsid), Some(server_of(&exe)), "and stays");
        assert!(forget_at(&root.0, &clsid, &exe), "this program's class goes");
        assert_eq!(server(&root.0, &clsid), None);
        assert!(!root.has(&class_key(&root.0, &clsid)), "with its own key");
        assert!(root.has(&root.0));
        assert!(forget_at(&root.0, &clsid, &exe), "a class already gone is no failure");
    }
}
