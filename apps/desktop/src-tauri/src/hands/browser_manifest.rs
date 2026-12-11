//! The native messaging host manifest Chrome reads to start the app's program for the Sylo extension (`native_host`): a file in the
//! browser's user data folder naming the program and the extensions it may be started for. Chrome starts a host only for an origin its
//! manifest names, with no wildcard, and an extension loaded unpacked has an id of its own, so the manifest names the ids of the Sylo
//! extensions found in that browser's profiles that are also on the pinned list (`pinned_ids`), so an extension that is only called "Sylo" is
//! never named: an extension, in a profile's `Preferences` or `Secure Preferences`, named "Sylo", "Sylo Staging" or "Sylo Dev" (the
//! names `apps/extension/build.mjs` gives a production, a staging and a local build, so that no two debugging extensions share a name)
//! that asks for `debugger` and `nativeMessaging`, as the Sylo extension's manifest does (the folder an unpacked one loads from is read
//! for its `manifest.json`). The app reads nothing else of a profile and writes no other file there. With none found there is no
//! manifest, and a browser then says no machine, as before.

use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use serde_json::{Value, json};

/// The host's name, as the extension asks Chrome for it, and its manifest's file name without `.json`.
pub const NAME: &str = "im.sylo.machine";
/// The names a Sylo extension build carries (`extensionName` in `apps/extension/build.mjs`: a production build, a staging build, a local build), and the
/// two permissions that say it is the one that works in the person's browser. The name only narrows the scan; the pinned ids are the gate.
const EXTENSION_NAMES: [&str; 3] = ["Sylo", "Sylo Staging", "Sylo Dev"];
const PERMISSIONS: [&str; 2] = ["debugger", "nativeMessaging"];
// A profile's preferences run to megabytes; a manifest is a few lines.
const MAX_PREFERENCES: u64 = 16 * 1024 * 1024;
const MAX_MANIFEST: u64 = 64 * 1024;
// A person has a handful of profiles, and a handful of Sylo extensions at most (a staging one and a development one).
const MAX_PROFILES: usize = 32;
const MAX_IDS: usize = 8;

/// The ids of the Sylo extension the app's host may be started for, and no other: Chrome starts the host for an origin the manifest names, so
/// this list is who may ask the app for the computer's name and hand it a pairing code. An extension named "Sylo" in a profile whose id is not
/// here is left out however it looks.
///
/// An unpacked extension has the id Chrome derives from the folder it is loaded from (the manifest has no `key`), so the first is the id of the
/// staging copy's folder on a maintainer's Mac only (`docs/ops/extension-release.md`, "The staging copy"); any other folder is named with
/// `SYLO_EXTENSION_IDS`, below, until the extension has a key and one id everywhere.
/// The second is the id of the folder the app keeps current itself (`extension_folder`), whose manifest carries a key, so it is the same
/// wherever the folder is and on every Mac.
const UNPACKED_IDS: [&str; 2] = ["khgebgfolhinopddmeebjhelblflnkil", super::extension_folder::ID];

/// Each environment's Chrome Web Store item id (32 letters, `a` to `p`), copies of `packages/protocol/src/extension-store.ts` that a test
/// holds to it: an extension installed from the store has this id in every profile, so the host is startable for it as well as for the
/// unpacked ones above. Staging's is its own unlisted item, "Sylo Staging"; production's the public item, "Sylo". `pinned_ids_are_exact` fails
/// for an empty list, a wildcard, a repeat or an id that is not 32 letters from `a` to `p`.
const STAGING_STORE_ID: Option<&str> = Some("ibjjkpklpgadghnpbgffdbbhclipigfl");
const PRODUCTION_STORE_ID: Option<&str> = Some("jlbpfmfleabadilfbkchjbcnpmpmikco");

/// The store item a build compiled for the release channel `channel` may be started for: its own environment's and no other's, as an item's
/// build pairs with one environment. A developer's build names no channel and takes staging's, as the edge it links to is staging's or this
/// machine's; a channel not named here takes none.
fn web_store_id(channel: Option<&str>) -> Option<&'static str> {
    match channel {
        None | Some("staging") => STAGING_STORE_ID,
        Some("production") => PRODUCTION_STORE_ID,
        Some(_) => None,
    }
}

/// More ids for a development or staging build tried beside the person's own (the way `SYLO_CHROME_DIR` names another browser): a comma
/// separated list of extension ids, each exactly 32 letters from `a` to `p`. A wildcard, or anything else, is dropped.
const EXTRA_IDS: &str = "SYLO_EXTENSION_IDS";

/// Set once by the dev build (identity `im.sylo.desktop.dev`) at start: it alone also names the dev extension's folder and takes the host's name from another Sylo app.
static DEV_BUILD: AtomicBool = AtomicBool::new(false);

/// Marks this run as the dev build's.
pub fn mark_dev_build() {
    DEV_BUILD.store(true, Ordering::Relaxed);
}

/// Where the dev environment's unpacked extension is loaded from, under `home` (the dev deployer keeps it current there).
fn dev_extension_folder(home: &Path) -> PathBuf {
    home.join(".sylo").join("extension-dev")
}

/// The id Chrome gives an unpacked extension without a `key`: the first 16 bytes of the SHA-256 of its folder's path, each nibble as `a` to `p`.
fn unpacked_id(folder: &Path) -> Option<String> {
    let digest = ring::digest::digest(&ring::digest::SHA256, &path_bytes(folder)?);
    Some(digest.as_ref().iter().take(16).flat_map(|byte| [byte >> 4, byte & 15]).map(|nibble| char::from(b'a' + nibble)).collect())
}

/// The path as Chrome hashes it: its bytes as the system keeps them (`GenerateIdForPath` in Chromium's `crx_file/id_util.cc`).
#[cfg(not(windows))]
fn path_bytes(folder: &Path) -> Option<Vec<u8>> {
    Some(folder.to_str()?.as_bytes().to_vec())
}

/// On Windows Chrome keeps a path as UTF-16 and hashes its code units little-endian, after raising a lower-case drive letter.
#[cfg(windows)]
fn path_bytes(folder: &Path) -> Option<Vec<u8>> {
    use std::os::windows::ffi::OsStrExt;
    let mut units: Vec<u16> = folder.as_os_str().encode_wide().collect();
    if let [drive, colon, ..] = units.as_mut_slice()
        && (u16::from(b'a')..=u16::from(b'z')).contains(drive)
        && *colon == u16::from(b':')
    {
        *drive -= u16::from(b'a' - b'A');
    }
    Some(units.into_iter().flat_map(u16::to_le_bytes).collect())
}

/// Every id the host may be started for: the pinned ones, this build's Web Store item's, the ones the environment adds, and (dev build only) the dev folder's.
fn pinned_ids() -> Vec<String> {
    pinned_ids_for(DEV_BUILD.load(Ordering::Relaxed), user_home().as_deref(), std::env::var(EXTRA_IDS).ok().as_deref())
}

fn pinned_ids_for(dev: bool, home: Option<&Path>, extra: Option<&str>) -> Vec<String> {
    let mut extra = extra.unwrap_or_default().to_owned();
    if dev && let Some(id) = home.and_then(|home| unpacked_id(&dev_extension_folder(home))) {
        extra = format!("{extra},{id}");
    }
    pinned_from(Some(&extra))
}

/// Whether this run takes the manifest from another Sylo app whose program is there: the dev build does; every other build yields to it.
fn takes_over(dev: bool, other: Option<&Path>, exe: &Path) -> bool {
    dev || !other.is_some_and(|other| !same_program(other, exe) && other.exists())
}

/// Whether two paths name one program: as written, and on Windows without regard to case, as Windows compares paths.
fn same_program(one: &Path, other: &Path) -> bool {
    if cfg!(target_os = "windows") { one.to_string_lossy().to_lowercase() == other.to_string_lossy().to_lowercase() } else { one == other }
}

fn pinned_from(extra: Option<&str>) -> Vec<String> {
    pinned_for(crate::updates::channel::compiled(), extra)
}

fn pinned_for(channel: Option<&str>, extra: Option<&str>) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    let listed = UNPACKED_IDS.into_iter().chain(web_store_id(channel)).chain(extra.into_iter().flat_map(|list| list.split(',')).map(str::trim));
    for id in listed {
        if is_extension_id(id) && !ids.iter().any(|have| have == id) {
            ids.push(String::from(id));
        }
    }
    ids
}

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

/// The ids of the Sylo extensions in the browser whose user data folder is `chrome` that are among the pinned ids, sorted.
pub fn extension_ids(chrome: &Path) -> Vec<String> {
    extension_ids_among(chrome, &pinned_ids())
}

fn extension_ids_among(chrome: &Path, pinned: &[String]) -> Vec<String> {
    ids_among(chrome, pinned, false)
}

/// Whether the profile's entry for an extension has it turned on: Chrome notes why it is off in `disable_reasons` (or, in older profiles, `state` 0).
fn enabled(entry: &Value) -> bool {
    let reasons = entry.get("disable_reasons");
    let off_by_reason = match reasons {
        Some(Value::Array(list)) => !list.is_empty(),
        Some(Value::Number(bits)) => bits.as_u64().is_some_and(|bits| bits != 0),
        _ => false,
    };
    !off_by_reason && entry.get("state").and_then(Value::as_u64) != Some(0)
}

fn ids_among(chrome: &Path, pinned: &[String], only_enabled: bool) -> Vec<String> {
    let mut ids = Vec::new();
    let Ok(entries) = fs::read_dir(chrome) else {
        return ids;
    };
    let mut profiles: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .filter(|entry| {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            name == "Default" || name.strip_prefix("Profile ").is_some_and(|number| !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()))
        })
        .map(|entry| entry.path())
        .collect();
    profiles.sort();
    profiles.truncate(MAX_PROFILES);
    for profile in profiles {
        for file in ["Preferences", "Secure Preferences"] {
            let Some(Value::Object(root)) = read_json(&profile.join(file), MAX_PREFERENCES) else {
                continue;
            };
            let Some(Value::Object(settings)) = root.get("extensions").and_then(|extensions| extensions.get("settings")) else {
                continue;
            };
            for (id, entry) in settings {
                if is_extension_id(id) && pinned.iter().any(|each| each == id) && is_sylo(entry) && (!only_enabled || enabled(entry)) && !ids.contains(id) {
                    ids.push(id.clone());
                }
            }
        }
    }
    ids.sort();
    ids.truncate(MAX_IDS);
    ids
}

fn is_extension_id(text: &str) -> bool {
    text.len() == 32 && text.bytes().all(|byte| (b'a'..=b'p').contains(&byte))
}

// An extension the profile holds: its manifest is kept in the preferences, or it is loaded unpacked from a folder that holds it.
fn is_sylo(entry: &Value) -> bool {
    let from_folder;
    let manifest = match entry.get("manifest") {
        Some(manifest) => manifest,
        None => {
            let Some(path) = entry.get("path").and_then(Value::as_str).map(Path::new).filter(|path| path.is_absolute()) else {
                return false;
            };
            let Some(manifest) = read_json(&path.join("manifest.json"), MAX_MANIFEST) else {
                return false;
            };
            from_folder = manifest;
            &from_folder
        }
    };
    manifest.get("name").and_then(Value::as_str).is_some_and(|name| EXTENSION_NAMES.contains(&name))
        && manifest
            .get("permissions")
            .and_then(Value::as_array)
            .is_some_and(|asked| PERMISSIONS.iter().all(|wanted| asked.iter().any(|permission| permission == wanted)))
}

fn read_json(path: &Path, max: u64) -> Option<Value> {
    let mut bytes = Vec::new();
    fs::File::open(path).ok()?.take(max + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > max {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

/// The manifest for the program at `exe`, startable for `ids`.
pub fn manifest(exe: &Path, ids: &[String]) -> Option<Value> {
    let exe = exe.to_str().filter(|exe| Path::new(exe).is_absolute())?;
    let origins: Vec<String> = ids.iter().map(|id| format!("chrome-extension://{id}/")).collect();
    Some(json!({
        "name": NAME,
        "description": "Sylo: which computer this is",
        "path": exe,
        "type": "stdio",
        "allowed_origins": origins,
    }))
}

/// What `keep` did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kept {
    /// The manifest is as it should be already.
    Unchanged,
    /// A manifest was written.
    Written,
    /// There was a manifest and there is no extension to name now, or none was needed.
    Removed,
    /// The browser isn't here, or the program's place can't be named: nothing was done.
    Nothing,
}

/// Brings the manifest in the browser whose user data folder is `chrome` to what the extensions found there and the program at `exe` call
/// for. A browser that isn't installed (no such folder) gets nothing made.
pub fn keep(chrome: &Path, exe: &Path) -> io::Result<Kept> {
    if !chrome.is_dir() {
        return Ok(Kept::Nothing);
    }
    let folder = chrome.join("NativeMessagingHosts");
    let path = folder.join(format!("{NAME}.json"));
    let ids = extension_ids(chrome);
    if ids.is_empty() {
        // Another Sylo app's manifest is that app's to remove while its program is there: it may name an extension this build doesn't pin.
        if named_program(&path).is_some_and(|named| !same_program(&named, exe) && named.exists()) {
            return Ok(Kept::Unchanged);
        }
        return match fs::remove_file(&path) {
            Ok(()) => Ok(Kept::Removed),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Kept::Unchanged),
            Err(error) => Err(error),
        };
    }
    let Some(wanted) = manifest(exe, &ids) else {
        return Ok(Kept::Nothing);
    };
    // The name is one the whole browser shares: another Sylo app that is still there (a staging build beside the production one) keeps
    // it, and this one takes it only from a program that is gone, so two apps don't take it back from each other every look.
    // The dev build takes it from a staging or production app (it reads the dev account's machine id); those two yield to a program that is there.
    if !takes_over(DEV_BUILD.load(Ordering::Relaxed), named_program(&path).as_deref(), exe) {
        return Ok(Kept::Unchanged);
    }
    let bytes = serde_json::to_vec_pretty(&wanted).map_err(io::Error::other)?;
    if fs::read(&path).is_ok_and(|have| have == bytes) {
        return Ok(Kept::Unchanged);
    }
    fs::create_dir_all(&folder)?;
    let temp = folder.join(format!(".{NAME}.{}.{}.tmp", std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed)));
    let written = (|| {
        let mut file = OpenOptions::new().write(true).create_new(true).open(&temp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        fs::rename(&temp, &path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written.map(|()| Kept::Written)
}

/// The program the manifest at `path` names, when there is a manifest.
fn named_program(path: &Path) -> Option<PathBuf> {
    let manifest = read_json(path, MAX_MANIFEST)?;
    manifest.get("path").and_then(Value::as_str).map(PathBuf::from).filter(|program| program.is_absolute())
}

/// Removes the manifest in the browser whose user data folder is `chrome` when it names the program at `exe`, for an uninstaller: another app's
/// manifest, and a browser without one, are left as they are.
pub fn forget(chrome: &Path, exe: &Path) -> io::Result<()> {
    let path = chrome.join("NativeMessagingHosts").join(format!("{NAME}.json"));
    if named_program(&path).is_some_and(|named| same_program(&named, exe)) {
        fs::remove_file(&path)?;
    }
    Ok(())
}

/// For the uninstaller of the program at `exe`: its manifest in the person's browser goes, and on Windows the registry key that pointed Chrome at
/// it. Another Sylo app's manifest and its key are left; a key that names a manifest no longer there goes.
#[cfg(target_os = "windows")]
pub fn forget_here(chrome: &Path, exe: &Path) -> io::Result<()> {
    forget_with(&registry::Key::chrome(), chrome, exe)
}

#[cfg(not(target_os = "windows"))]
pub fn forget_here(chrome: &Path, exe: &Path) -> io::Result<()> {
    forget(chrome, exe)
}

// The manifest first, then the key: the key goes only once the manifest it names is gone, and also when removing the manifest failed.
#[cfg(target_os = "windows")]
fn forget_with(key: &impl registry::HostKey, chrome: &Path, exe: &Path) -> io::Result<()> {
    let forgotten = forget(chrome, exe);
    registry::forget(key, chrome);
    forgotten
}

/// Chrome on Windows finds a native messaging host through the registry, not a folder: the default value of this key, per user, is the path of the host's
/// manifest (https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging). The manifest stays where `keep` puts it, beside the profiles.
#[cfg(target_os = "windows")]
#[allow(unsafe_code, reason = "the registry is a C interface; each call below has its SAFETY comment")]
mod registry {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::path::Path;

    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ, RegDeleteKeyW, RegGetValueW, RegSetKeyValueW};
    use windows::core::PCWSTR;

    use super::NAME;

    /// The one value Chrome reads for the host: the registry's in the app, a map in the tests, so no test touches the person's own key.
    pub trait HostKey {
        fn current(&self) -> Option<OsString>;
        fn set(&self, manifest: &Path);
        fn delete(&self);
    }

    /// A key under the person's own hive, as wide text with its end.
    pub struct Key(Vec<u16>);

    impl Key {
        /// The key Chrome reads for this host.
        pub fn chrome() -> Self {
            Self::under(r"Software\Google\Chrome")
        }

        /// The host's key under `parent`, itself under the person's hive.
        pub fn under(parent: &str) -> Self {
            Self(format!(r"{parent}\NativeMessagingHosts\{NAME}").encode_utf16().chain([0]).collect())
        }
    }

    impl HostKey for Key {
        /// The key's default value, read through the registry's own API as wide text, so a path of any characters comes back as it was written.
        fn current(&self) -> Option<OsString> {
            let key = &self.0;
            let mut bytes = 0_u32;
            // SAFETY: a key name that ends in 0 and lives through the call; asking for the size takes no buffer, and the default value is no name (null).
            let found = unsafe { RegGetValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR::null(), RRF_RT_REG_SZ, None, None, Some(&mut bytes)) };
            if found != ERROR_SUCCESS || bytes < 2 {
                return None;
            }
            let mut wide = vec![0_u16; (bytes as usize).div_ceil(2)];
            let mut size = u32::try_from(wide.len() * 2).ok()?;
            // SAFETY: the buffer holds `size` bytes, and the call writes no more than that and tells how many it wrote; the key is as above.
            let read = unsafe {
                RegGetValueW(HKEY_CURRENT_USER, PCWSTR(key.as_ptr()), PCWSTR::null(), RRF_RT_REG_SZ, None, Some(wide.as_mut_ptr().cast()), Some(&mut size))
            };
            if read != ERROR_SUCCESS {
                return None;
            }
            // The size counts the end of the text.
            let units = (size as usize / 2).min(wide.len());
            let text = &wide[..units];
            let end = text.iter().position(|unit| *unit == 0).unwrap_or(text.len());
            Some(OsString::from_wide(&text[..end]))
        }

        fn set(&self, manifest: &Path) {
            let value: Vec<u16> = manifest.as_os_str().encode_wide().chain([0]).collect();
            let Ok(bytes) = u32::try_from(value.len() * 2) else {
                return;
            };
            // SAFETY: the key and the value are text that ends in 0 and lives through the call, `bytes` is the value's size with its end, and
            // the key is made if it is not there.
            let _ = unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, PCWSTR(self.0.as_ptr()), PCWSTR::null(), REG_SZ.0, Some(value.as_ptr().cast()), bytes) };
        }

        fn delete(&self) {
            // SAFETY: a key name that ends in 0 and lives through the call; the key holds a value and no subkey.
            let _ = unsafe { RegDeleteKeyW(HKEY_CURRENT_USER, PCWSTR(self.0.as_ptr())) };
        }
    }

    /// Whether the key's value is `manifest`: wide text compared without regard to case, as Windows compares paths.
    fn names(have: &OsString, manifest: &Path) -> bool {
        have.to_string_lossy().to_lowercase() == manifest.to_string_lossy().to_lowercase()
    }

    /// Points the key at the manifest `keep` made in the browser whose user data folder is `chrome`, when there is one, and takes the key away
    /// when the manifest is gone and the key still names it. Written only when the key says something else, so a look every 15 seconds reads and no more.
    pub fn keep(key: &impl HostKey, chrome: &Path) {
        let manifest = chrome.join("NativeMessagingHosts").join(format!("{NAME}.json"));
        let same = key.current().is_some_and(|have| names(&have, &manifest));
        if manifest.is_file() {
            if !same {
                key.set(&manifest);
            }
        } else if same {
            key.delete();
        }
    }

    /// For the uninstaller, after its own manifest went: the key goes when it names the manifest of `chrome`'s folder and that file is gone.
    /// A manifest still there is another Sylo app's, and so is the key that names it.
    pub fn forget(key: &impl HostKey, chrome: &Path) {
        let manifest = chrome.join("NativeMessagingHosts").join(format!("{NAME}.json"));
        if !manifest.is_file() && key.current().is_some_and(|have| names(&have, &manifest)) {
            key.delete();
        }
    }
}

/// How often a linked app looks again: an extension loaded after the app started is named by the next look. A few small files, read and not kept.
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
const LOOK_EVERY: std::time::Duration = std::time::Duration::from_secs(15);

/// While the app runs and the device is linked (`linked`), keeps the manifest in the person's browser as the extensions there call for:
/// at once and every 15 seconds, so a Sylo extension just installed is named before its first pairing code lapses. `SYLO_CHROME_DIR` names another user data folder, for a development or staging build that is tried
/// beside the person's own browser; it moves only where the manifest goes, and the extensions named are those found there.
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
pub fn keep_installed(linked: impl Fn() -> bool + Send + 'static) {
    std::thread::spawn(move || {
        loop {
            if linked() {
                look();
            }
            std::thread::sleep(LOOK_EVERY);
        }
    });
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn look() {
    // A program run from where macOS translocates a downloaded app has a path that changes at each launch: no manifest names it.
    let exe = std::env::current_exe().and_then(fs::canonicalize).ok().map(plain_path).filter(|exe| !exe.to_string_lossy().contains("/AppTranslocation/"));
    let exe = exe.and_then(host_program);
    let chrome = user_home().and_then(|home| chrome_folder(&home));
    if let (Some(exe), Some(chrome)) = (exe, chrome) {
        match keep(&chrome, &exe) {
            Ok(Kept::Written) => super::log::event("hands.browser_manifest_written", &[]),
            Ok(_) => {}
            Err(_) => super::log::event("hands.browser_manifest_failed", &[]),
        }
        // Windows' Chrome reads no folder for hosts: it reads the registry, per user, for the manifest's path.
        #[cfg(target_os = "windows")]
        registry::keep(&registry::Key::chrome(), &chrome);
    }
}

/// Where Linux keeps the link an AppImage's manifest names: a folder of the app's own, set once the app's data folder is known.
#[cfg(target_os = "linux")]
static HOST_FOLDER: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// Names the app's data folder, which is where the link to an AppImage is kept (`host_program`): no manifest names an AppImage before this.
#[cfg(target_os = "linux")]
pub fn keep_link_in(data: &Path) {
    let _ = HOST_FOLDER.set(data.join("host"));
}

/// The program the manifest may name for the app running as `exe`. Linux: only one the person alone can change, and for an AppImage a link in
/// the app's own folder to the image, never the mount under `/tmp` (`host_program`). Windows: not a network path. A Mac names `exe`.
#[cfg(target_os = "linux")]
fn host_program(exe: PathBuf) -> Option<PathBuf> {
    use std::sync::atomic::AtomicU64;
    // What was said last, so a program that stays unnamed is said once and not every look.
    static SAID: AtomicU64 = AtomicU64::new(0);
    let var = |name: &str| std::env::var_os(name).map(PathBuf::from);
    match super::host_program::program(&exe, var("APPIMAGE").as_deref(), var("APPDIR").as_deref(), HOST_FOLDER.get().map(PathBuf::as_path), Path::new("/")) {
        Ok(program) => Some(program),
        Err(why) => {
            if SAID.swap(why as u64, Ordering::Relaxed) != why as u64 {
                super::log::event("hands.browser_manifest_no_program", &[("why", why as u64)]);
            }
            None
        }
    }
}

#[cfg(target_os = "windows")]
fn host_program(exe: PathBuf) -> Option<PathBuf> {
    exe.to_str().is_some_and(|text| !text.starts_with(r"\\")).then_some(exe)
}

#[cfg(target_os = "macos")]
fn host_program(exe: PathBuf) -> Option<PathBuf> {
    Some(exe)
}

/// The person's home folder as this system names it: `$HOME`, or `%USERPROFILE%` on Windows.
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
pub fn user_home() -> Option<PathBuf> {
    let name = if cfg!(target_os = "windows") { "USERPROFILE" } else { "HOME" };
    std::env::var_os(name).map(PathBuf::from).filter(|home| home.is_absolute())
}

/// A path without the `\\?\` prefix Windows' `fs::canonicalize` adds, which a browser's manifest does not take; any other path as it is.
pub fn plain_path(path: PathBuf) -> PathBuf {
    match path.to_str().and_then(|text| text.strip_prefix(r"\\?\")) {
        Some(rest) if !rest.starts_with("UNC") => PathBuf::from(rest),
        _ => path,
    }
}

/// Called with each state the app reports: the first time a Sylo extension turns up in the browser while the device is linked, names it to the browser at
/// once (what the 15 second look does, only sooner), so an extension added during setup can start the app within a moment. Nothing new is written: the
/// same manifest naming the same pinned ids.
pub fn named_at_once(extension_in_browser_and_linked: bool) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static DONE: AtomicBool = AtomicBool::new(false);
    if !extension_in_browser_and_linked {
        DONE.store(false, Ordering::Relaxed);
    } else if !DONE.swap(true, Ordering::Relaxed) {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        look();
    }
}

/// The place Chrome's user data folder is by default for the person whose home folder is `home`: Application Support on a Mac, `~/.config/google-chrome`
/// on Linux, and `%LOCALAPPDATA%\\Google\\Chrome\\User Data` on Windows.
pub fn default_folder(home: &Path) -> PathBuf {
    if cfg!(target_os = "windows") {
        let local =
            std::env::var_os("LOCALAPPDATA").map(PathBuf::from).filter(|local| local.is_absolute()).unwrap_or_else(|| home.join("AppData").join("Local"));
        local.join("Google").join("Chrome").join("User Data")
    } else if cfg!(target_os = "linux") {
        home.join(".config").join("google-chrome")
    } else {
        home.join("Library").join("Application Support").join("Google").join("Chrome")
    }
}

/// The browser's user data folder for the person whose home folder is `home`: `SYLO_CHROME_DIR` when it names an absolute folder, else Chrome's own.
pub fn chrome_folder(home: &Path) -> Option<PathBuf> {
    let named = std::env::var_os("SYLO_CHROME_DIR").map(PathBuf::from).filter(|folder| folder.is_absolute());
    named.or_else(|| home.is_absolute().then_some(default_folder(home)))
}

/// Whether Google Chrome is installed for the person whose home folder is `home`. A Mac: its app is in the system's Applications folder or the
/// person's own. A PC: the program App Paths names (the one "Add to Chrome" starts), else a `chrome.exe` where Chrome's setup puts it, for the
/// machine or for the person. Chrome Beta, Canary and Chromium are not looked for: the person says Chrome is there, and setup goes on.
#[cfg(not(target_os = "windows"))]
pub fn chrome_installed(home: &Path) -> bool {
    app_in(&[PathBuf::from("/Applications"), home.join("Applications")])
}

#[cfg(target_os = "windows")]
pub fn chrome_installed(_home: &Path) -> bool {
    let roots = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].map(|name| std::env::var_os(name).map(PathBuf::from).filter(|root| root.is_absolute()));
    chrome_among(crate::opener::chrome_program().as_deref(), &roots.into_iter().flatten().collect::<Vec<_>>())
}

#[cfg(any(not(target_os = "windows"), test))]
fn app_in(folders: &[PathBuf]) -> bool {
    folders.iter().any(|folder| folder.join("Google Chrome.app").is_dir())
}

/// A PC's Chrome: the program `named` (already checked to be there), else a `chrome.exe` file in the stable channel's folder under one of `roots`.
#[cfg(any(target_os = "windows", test))]
fn chrome_among(named: Option<&Path>, roots: &[PathBuf]) -> bool {
    named.is_some() || roots.iter().any(|root| root.join("Google").join("Chrome").join("Application").join("chrome.exe").is_file())
}

/// How long a look at the profiles is kept: setup asks for the state often, and each look reads a few small files.
const FOUND_FOR: std::time::Duration = std::time::Duration::from_secs(3);

/// Whether a Sylo extension on the pinned list is in the browser whose user data folder is `chrome`: setup says "added" without the person's word
/// for it, and goes on to wait for the extension's own ask. A yes or no only, from what `extension_ids` already reads; nothing is written, kept or sent.
pub fn extension_found(chrome: &Path) -> bool {
    use std::sync::Mutex;
    use std::time::Instant;
    static LAST: Mutex<Option<(PathBuf, Instant, bool)>> = Mutex::new(None);
    let mut last = LAST.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some((folder, at, found)) = last.as_ref()
        && folder == chrome
        && at.elapsed() < FOUND_FOR
    {
        return *found;
    }
    // one the person turned off is not added as far as setup goes: it will not ask, and the page says to turn it on
    let found = !ids_among(chrome, &pinned_ids(), true).is_empty();
    *last = Some((chrome.to_path_buf(), Instant::now(), found));
    found
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};

    use serde_json::{Value, json};

    #[cfg(windows)]
    use super::chrome_installed;
    use super::{
        EXTENSION_NAMES, Kept, PRODUCTION_STORE_ID, STAGING_STORE_ID, UNPACKED_IDS, app_in, chrome_among, chrome_folder, default_folder, extension_found,
        extension_ids, extension_ids_among, is_extension_id, keep, pinned_for, pinned_from, plain_path, web_store_id,
    };
    use super::{NAME, manifest};
    use crate::hands::testing::TempDir;

    const ID: &str = "khgebgfolhinopddmeebjhelblflnkil";
    const STORE: &str = "ibjjkpklpgadghnpbgffdbbhclipigfl";
    // Production's item, the public "Sylo", which carried staging's builds up to 0.1.12.
    const PUBLIC: &str = "jlbpfmfleabadilfbkchjbcnpmpmikco";
    const OTHER: &str = "lmjenfmgicmjiokegifaifjepeolkjli";
    // The folder the app keeps current (`extension_folder`), whose manifest has a key.
    const MANAGED: &str = super::super::extension_folder::ID;
    // A place no machine has a program at, so that what a test finds there doesn't depend on the machine it runs on.
    #[cfg(not(windows))]
    const EXE: &str = "/Users/ana/Sylo/Sylo.app/Contents/MacOS/sylo-desktop";
    #[cfg(windows)]
    const EXE: &str = r"C:\Users\ana\AppData\Local\Sylo\sylo-desktop.exe";
    // Where the same app is after it moved.
    #[cfg(not(windows))]
    const MOVED: &str = "/Users/ana/Applications/Sylo.app/Contents/MacOS/sylo-desktop";
    #[cfg(windows)]
    const MOVED: &str = r"C:\Users\ana\AppData\Local\Programs\Sylo\sylo-desktop.exe";

    fn sylo_manifest() -> Value {
        named_manifest("Sylo")
    }

    fn named_manifest(name: &str) -> Value {
        json!({"name": name, "version": "0.1.0", "permissions": ["debugger", "tabGroups", "storage", "nativeMessaging"]})
    }

    // A Chrome user data folder with a profile whose extension `id` is loaded unpacked from `unpacked`.
    fn chrome_with(dir: &TempDir, profile: &str, id: &str, manifest: &Value) -> std::path::PathBuf {
        let unpacked = dir.path().join(format!("unpacked-{id}"));
        fs::create_dir_all(&unpacked).expect("a folder");
        fs::write(unpacked.join("manifest.json"), manifest.to_string()).expect("a manifest");
        let chrome = dir.path().join("Chrome");
        fs::create_dir_all(chrome.join(profile)).expect("a profile");
        let settings = json!({"extensions": {"settings": {id: {"location": 4, "path": unpacked.to_str().expect("text")}}}});
        fs::write(chrome.join(profile).join("Secure Preferences"), settings.to_string()).expect("preferences");
        chrome
    }

    #[test]
    fn finds_an_unpacked_sylo_extension_in_any_profile() {
        let dir = TempDir::new("manifest-find");
        let chrome = chrome_with(&dir, "Profile 2", ID, &sylo_manifest());
        assert_eq!(extension_ids(&chrome), [ID]);
        // And one whose manifest the preferences keep (an installed one).
        fs::create_dir_all(chrome.join("Default")).expect("a profile");
        let installed = json!({"extensions": {"settings": {OTHER: {"location": 1, "path": "x/1.0_0", "manifest": sylo_manifest()}}}});
        fs::write(chrome.join("Default").join("Preferences"), installed.to_string()).expect("preferences");
        assert_eq!(extension_ids_among(&chrome, &[String::from(ID), String::from(OTHER)]), [ID, OTHER]);
    }

    #[test]
    fn names_the_folder_the_app_keeps_current() {
        let dir = TempDir::new("manifest-managed");
        let chrome = chrome_with(&dir, "Default", MANAGED, &sylo_manifest());
        assert_eq!(extension_ids(&chrome), [MANAGED]);
    }

    #[test]
    fn names_no_extension_that_is_not_pinned_however_it_looks() {
        let dir = TempDir::new("manifest-unpinned");
        // A perfect copy of the Sylo extension's name and permissions, under an id that is not the Sylo extension's.
        let stranger = "abcdefghijklmnopabcdefghijklmnop";
        assert!(!pinned_from(None).iter().any(|id| id == stranger));
        let chrome = chrome_with(&dir, "Default", stranger, &sylo_manifest());
        assert_eq!(extension_ids(&chrome), Vec::<String>::new());
        assert_eq!(keep(&chrome, Path::new(EXE)).expect("kept"), Kept::Unchanged);
        let path = chrome.join("NativeMessagingHosts").join(format!("{NAME}.json"));
        assert!(!path.exists(), "no manifest is made for an extension that is not pinned");
        // An earlier build named every extension called "Sylo": the manifest it left, naming this one, goes at the next look.
        fs::create_dir_all(path.parent().expect("a folder")).expect("a folder");
        fs::write(&path, json!({"name": NAME, "path": EXE, "allowed_origins": [format!("chrome-extension://{stranger}/")]}).to_string()).expect("a manifest");
        assert_eq!(keep(&chrome, Path::new(EXE)).expect("kept"), Kept::Removed);
        assert!(!path.exists());
    }

    /// A home, and the id Chrome gives the dev folder under it on this system: the path's UTF-8 bytes hashed, or on Windows its UTF-16 ones.
    #[cfg(not(windows))]
    const HOME: &str = "/Users/maya";
    #[cfg(not(windows))]
    const DEV_ID: &str = "agiekaobggljfafibkckhhpnanjgnjoj";
    #[cfg(windows)]
    const HOME: &str = r"C:\Users\maya";
    #[cfg(windows)]
    const DEV_ID: &str = "mingnlkokkomajijkekjhaphimemkgcj";

    #[test]
    fn the_dev_folder_has_the_id_chrome_gives_it() {
        assert_eq!(super::unpacked_id(&super::dev_extension_folder(Path::new(HOME))).as_deref(), Some(DEV_ID));
    }

    #[cfg(windows)]
    #[test]
    fn a_lower_case_drive_letter_names_the_same_folder_to_chrome() {
        assert_eq!(super::unpacked_id(Path::new(r"c:\Users\maya\.sylo\extension-dev")).as_deref(), Some(DEV_ID));
    }

    #[test]
    fn only_the_dev_build_names_the_dev_folder_and_takes_the_host_over() {
        let home = Path::new(HOME);
        assert!(super::pinned_ids_for(true, Some(home), None).iter().any(|id| id == DEV_ID));
        assert!(!super::pinned_ids_for(false, Some(home), None).iter().any(|id| id == DEV_ID));
        let other = std::env::current_exe().expect("a program that exists");
        assert!(super::takes_over(true, Some(&other), Path::new("/Applications/Sylo Dev.app/Contents/MacOS/sylo-desktop")));
        assert!(!super::takes_over(false, Some(&other), Path::new("/Applications/Sylo Staging.app/Contents/MacOS/sylo-desktop")));
        assert!(super::takes_over(false, Some(Path::new("/gone/sylo-desktop")), Path::new("/x")));
    }

    #[test]
    fn names_a_pinned_staging_or_development_build() {
        for name in ["Sylo Staging", "Sylo Dev"] {
            let dir = TempDir::new("manifest-build-names");
            let chrome = chrome_with(&dir, "Default", ID, &named_manifest(name));
            assert_eq!(extension_ids(&chrome), [ID], "{name}");
        }
    }

    #[test]
    fn names_no_staging_or_development_build_that_is_not_pinned() {
        let stranger = "abcdefghijklmnopabcdefghijklmnop";
        assert!(!pinned_from(None).iter().any(|id| id == stranger));
        for name in ["Sylo Staging", "Sylo Dev"] {
            let dir = TempDir::new("manifest-build-unpinned");
            let chrome = chrome_with(&dir, "Default", stranger, &named_manifest(name));
            assert_eq!(extension_ids(&chrome), Vec::<String>::new(), "{name}");
            assert_eq!(keep(&chrome, Path::new(EXE)).expect("kept"), Kept::Unchanged, "{name}");
            assert!(!chrome.join("NativeMessagingHosts").join(format!("{NAME}.json")).exists(), "{name}");
        }
    }

    // The names a build can emit are read from the build script, so that renaming one there without teaching the app fails here.
    #[test]
    fn accepts_every_name_the_extension_build_can_emit() {
        let build = include_str!("../../../../extension/build.mjs");
        let line = build.lines().find(|line| line.trim_start().starts_with("const extensionName =")).expect("the build names the extension");
        let mut emitted = Vec::new();
        let mut rest = line;
        while let Some(start) = rest.find('"') {
            let after = &rest[start + 1..];
            let end = after.find('"').expect("a closed quote");
            emitted.push(&after[..end]);
            rest = &after[end + 1..];
        }
        assert!(emitted.len() >= 3, "the build emits the production, staging and local names: {emitted:?}");
        for name in emitted {
            assert!(EXTENSION_NAMES.contains(&name), "the app does not accept the extension name the build emits: {name}");
            let dir = TempDir::new("manifest-build-emitted");
            let chrome = chrome_with(&dir, "Default", ID, &named_manifest(name));
            assert_eq!(extension_ids(&chrome), [ID], "{name}");
        }
    }

    #[test]
    fn keeps_the_manifest_while_only_a_staging_extension_is_there() {
        let dir = TempDir::new("manifest-staging-keep");
        let chrome = chrome_with(&dir, "Default", ID, &named_manifest("Sylo Staging"));
        let path = chrome.join("NativeMessagingHosts").join(format!("{NAME}.json"));
        assert_eq!(keep(&chrome, Path::new(EXE)).expect("kept"), Kept::Written);
        // A later look does not take away a manifest naming an extension that is there.
        assert_eq!(keep(&chrome, Path::new(EXE)).expect("kept"), Kept::Unchanged);
        let written: Value = serde_json::from_slice(&fs::read(&path).expect("written")).expect("json");
        assert_eq!(written["allowed_origins"], json!([format!("chrome-extension://{ID}/")]));
    }

    #[test]
    fn finds_only_the_ids_it_is_given() {
        let dir = TempDir::new("manifest-among");
        let chrome = chrome_with(&dir, "Default", ID, &sylo_manifest());
        assert_eq!(extension_ids_among(&chrome, &[String::from(OTHER)]), Vec::<String>::new());
        assert_eq!(extension_ids_among(&chrome, &[String::from(OTHER), String::from(ID)]), [ID]);
    }

    #[test]
    fn pinned_ids_are_exact() {
        let pinned = pinned_from(None);
        assert!(!pinned.is_empty(), "the host must be startable for some extension, and only the pinned ones");
        for id in &pinned {
            assert!(!id.contains('*'), "no wildcard: {id}");
            assert!(is_extension_id(id), "an extension id is 32 letters from a to p: {id}");
        }
        let mut distinct = pinned.clone();
        distinct.sort_unstable();
        distinct.dedup();
        assert_eq!(distinct.len(), pinned.len(), "no id twice");
        // The pinned ones are fixed in the source, not read from the environment of a test.
        assert_eq!(pinned[0], UNPACKED_IDS[0]);
        assert_eq!(pinned.len(), UNPACKED_IDS.len() + usize::from(web_store_id(crate::updates::channel::compiled()).is_some()));
    }

    #[test]
    fn the_store_item_and_the_unpacked_folder_are_both_pinned() {
        let pinned = pinned_for(None, None);
        assert_eq!(pinned, [String::from(ID), String::from(MANAGED), String::from(STORE)]);
        assert_eq!(STAGING_STORE_ID, Some(STORE));
    }

    // Staging's and a developer's build pin the unpacked folders and staging's own item, in that order.
    #[test]
    fn a_staging_build_and_a_developers_pin_stagings_store_item() {
        let pinned = [String::from(ID), String::from(MANAGED), String::from(STORE)];
        assert_eq!(pinned_for(Some("staging"), None), pinned);
        assert_eq!(pinned_for(None, None), pinned);
        assert_eq!(web_store_id(Some("staging")), Some(STORE));
        assert_eq!(web_store_id(None), Some(STORE));
    }

    // An item's build pairs with one environment: production's app is never startable for staging's item, nor staging's for production's.
    #[test]
    fn a_production_build_never_pins_stagings_store_item() {
        assert_eq!(web_store_id(Some("production")), PRODUCTION_STORE_ID);
        assert_eq!(PRODUCTION_STORE_ID, Some(PUBLIC));
        assert_ne!(PRODUCTION_STORE_ID, STAGING_STORE_ID);
        let pinned = pinned_for(Some("production"), None);
        assert!(!pinned.iter().any(|id| id == STORE));
        assert_eq!(pinned, [String::from(ID), String::from(MANAGED), String::from(PUBLIC)]);
        let own: Vec<String> = PRODUCTION_STORE_ID.into_iter().map(String::from).collect();
        assert_eq!(pinned, [vec![String::from(ID), String::from(MANAGED)], own.clone()].concat());
        assert!(!pinned_for(Some("staging"), None).iter().any(|id| own.contains(id)));
        // Naming staging's item in the environment's list is a developer's own act, on their own computer, and still works.
        assert!(pinned_for(Some("production"), Some(STORE)).iter().any(|id| id == STORE));
    }

    #[test]
    fn a_channel_nobody_named_pins_no_store_item() {
        for channel in ["Staging", "preview", ""] {
            assert_eq!(web_store_id(Some(channel)), None, "{channel}");
            assert_eq!(pinned_for(Some(channel), None), [String::from(ID), String::from(MANAGED)]);
        }
    }

    #[test]
    fn finds_a_sylo_extension_the_store_installed() {
        // A store install keeps its manifest in the profile's preferences, with no folder of its own.
        let dir = TempDir::new("manifest-store");
        let chrome = dir.path().join("Chrome");
        fs::create_dir_all(chrome.join("Default")).expect("a profile");
        let settings = json!({"extensions": {"settings": {STORE: {"location": 1, "manifest": sylo_manifest()}}}});
        fs::write(chrome.join("Default").join("Preferences"), settings.to_string()).expect("preferences");
        // Read against a staging build's list, whatever channel this run was compiled for.
        assert_eq!(extension_ids_among(&chrome, &pinned_for(Some("staging"), None)), [String::from(STORE)]);
        assert_eq!(extension_ids_among(&chrome, &pinned_for(Some("production"), None)), Vec::<String>::new());
        // A copy from the public item, production's, is named by a production build and by neither a staging nor a developer's build.
        let public = json!({"extensions": {"settings": {PUBLIC: {"location": 1, "manifest": sylo_manifest()}}}});
        fs::write(chrome.join("Default").join("Preferences"), public.to_string()).expect("preferences");
        assert_eq!(extension_ids_among(&chrome, &pinned_for(Some("production"), None)), [String::from(PUBLIC)]);
        for channel in [Some("staging"), None] {
            assert_eq!(extension_ids_among(&chrome, &pinned_for(channel, None)), Vec::<String>::new(), "{channel:?}");
        }
    }

    #[test]
    fn says_whether_a_sylo_extension_is_in_the_browser_and_only_that() {
        let dir = TempDir::new("manifest-found");
        // A browser with a pinned Sylo in a profile (an id every channel's build names), and one whose profile holds only a stranger called "Sylo".
        let with = dir.path().join("with");
        fs::create_dir_all(with.join("Default")).expect("a profile");
        let installed = json!({"extensions": {"settings": {ID: {"location": 1, "path": "x/1.0_0", "manifest": sylo_manifest()}}}});
        fs::write(with.join("Default").join("Preferences"), installed.to_string()).expect("preferences");
        assert!(extension_found(&with));
        let without = dir.path().join("without");
        fs::create_dir_all(without.join("Default")).expect("a profile");
        let stranger = json!({"extensions": {"settings": {OTHER: {"location": 1, "path": "x/1.0_0", "manifest": sylo_manifest()}}}});
        fs::write(without.join("Default").join("Preferences"), stranger.to_string()).expect("preferences");
        assert!(!extension_found(&without), "an extension called Sylo under another id is not the extension");
        assert!(!extension_found(&dir.path().join("none")), "no browser folder is not found");
        // It reads and writes nothing else: no manifest is made by asking.
        assert!(!with.join("NativeMessagingHosts").exists());
    }

    #[test]
    fn finds_chromes_app_in_either_applications_folder() {
        let dir = TempDir::new("manifest-app");
        let system = dir.path().join("system");
        let own = dir.path().join("own");
        fs::create_dir_all(&system).expect("a folder");
        fs::create_dir_all(&own).expect("a folder");
        let folders = [system.clone(), own.clone()];
        assert!(!app_in(&folders), "no Chrome in either folder");
        fs::create_dir_all(own.join("Google Chrome.app")).expect("an app");
        assert!(app_in(&folders), "Chrome in the person's own Applications folder");
        fs::remove_dir_all(own.join("Google Chrome.app")).expect("gone");
        fs::write(system.join("Google Chrome.app"), "not an app").expect("a file");
        assert!(!app_in(&folders), "a file of that name is not an app");
        fs::remove_file(system.join("Google Chrome.app")).expect("gone");
        fs::create_dir_all(system.join("Google Chrome.app")).expect("an app");
        assert!(app_in(&folders), "Chrome in the system's Applications folder");
    }

    #[test]
    fn a_pcs_chrome_is_the_program_named_or_the_stable_channels_file() {
        let dir = TempDir::new("manifest-pc-chrome");
        let roots: Vec<PathBuf> = ["machine", "machine32", "own"].iter().map(|name| dir.path().join(name)).collect();
        let program = |root: &Path, channel: &str| root.join("Google").join(channel).join("Application").join("chrome.exe");
        assert!(!chrome_among(None, &roots), "no Chrome named and none in any place");
        assert!(!chrome_among(None, &[]), "no place at all");
        assert!(chrome_among(Some(Path::new("anywhere")), &[]), "the program App Paths names");
        for channel in ["Chrome Beta", "Chrome Dev", "Chrome SxS"] {
            fs::create_dir_all(program(&roots[0], channel).parent().expect("a folder")).expect("a folder");
            fs::write(program(&roots[0], channel), "").expect("a program");
        }
        assert!(!chrome_among(None, &roots), "another channel is not Chrome");
        fs::create_dir_all(program(&roots[1], "Chrome")).expect("a folder");
        assert!(!chrome_among(None, &roots), "a folder of that name is no program");
        for root in &roots[1..] {
            let _ = fs::remove_dir_all(root);
            fs::create_dir_all(program(root, "Chrome").parent().expect("a folder")).expect("a folder");
            fs::write(program(root, "Chrome"), "").expect("a program");
            assert!(chrome_among(None, &roots), "Chrome in {}", root.display());
            fs::remove_dir_all(root).expect("gone");
        }
        assert!(!chrome_among(None, &roots));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn a_pc_is_not_judged_by_a_macs_applications_folder() {
        let dir = TempDir::new("manifest-pc-home");
        let bare = dir.path().join("bare");
        let with = dir.path().join("with");
        fs::create_dir_all(&bare).expect("a home");
        fs::create_dir_all(with.join("Applications").join("Google Chrome.app")).expect("an app");
        assert_eq!(chrome_installed(&with), chrome_installed(&bare), "the home folder holds nothing a PC looks at");
    }

    #[cfg(target_os = "windows")]
    #[test]
    #[ignore = "true only on a PC with Google Chrome installed: run by hand"]
    fn this_pcs_chrome_is_found() {
        assert!(chrome_installed(Path::new(r"C:\nowhere")));
    }

    #[test]
    fn an_extension_turned_off_is_not_added_for_setup_but_is_still_named_to_the_browser() {
        let dir = TempDir::new("manifest-off");
        let chrome = chrome_with(&dir, "Default", ID, &sylo_manifest());
        let file = chrome.join("Default").join("Secure Preferences");
        let pinned = [String::from(ID)];
        let write = |extra: Value| {
            let mut entry = json!({"location": 4, "path": dir.path().join(format!("unpacked-{ID}")).to_str().expect("text")});
            for (key, value) in extra.as_object().expect("object") {
                entry[key] = value.clone();
            }
            fs::write(&file, json!({"extensions": {"settings": {ID: entry}}}).to_string()).expect("preferences");
        };
        write(json!({}));
        assert_eq!(super::ids_among(&chrome, &pinned, true), [ID], "on");
        write(json!({"disable_reasons": []}));
        assert_eq!(super::ids_among(&chrome, &pinned, true), [ID], "no reasons is on");
        for off in [json!({"disable_reasons": [1]}), json!({"disable_reasons": 1}), json!({"state": 0})] {
            write(off.clone());
            assert!(super::ids_among(&chrome, &pinned, true).is_empty(), "off: {off}");
            assert_eq!(extension_ids_among(&chrome, &pinned), [ID], "named to the browser all the same: {off}");
        }
    }

    #[test]
    fn the_browser_folder_is_chromes_own_under_an_absolute_home() {
        assert_eq!(chrome_folder(Path::new("relative")), None);
        if std::env::var_os("SYLO_CHROME_DIR").is_none() {
            let home = std::env::temp_dir().join("ana");
            assert_eq!(chrome_folder(&home), Some(default_folder(&home)));
        }
    }

    #[test]
    fn the_environment_adds_only_well_formed_ids() {
        let mine = "abcdefghijklmnopabcdefghijklmnop";
        let more = pinned_for(None, Some(&format!(" {mine} ,*,chrome-extension://{mine}/,{ID},short,{}", "z".repeat(32))));
        assert_eq!(more, [String::from(ID), String::from(MANAGED), String::from(STORE), String::from(mine)]);
        assert_eq!(pinned_from(Some("*")), pinned_from(None));
        assert_eq!(pinned_from(Some("")), pinned_from(None));
    }

    #[test]
    fn names_no_extension_that_is_not_sylo() {
        let dir = TempDir::new("manifest-not");
        for manifest in [
            json!({"name": "Sylo Helper", "permissions": ["debugger", "nativeMessaging"]}),
            json!({"name": "Sylo", "permissions": ["debugger"]}),
            json!({"name": "Sylo", "permissions": ["nativeMessaging"]}),
            json!({"name": "Sylo"}),
            json!("Sylo"),
        ] {
            let chrome = chrome_with(&dir, "Default", ID, &manifest);
            assert_eq!(extension_ids(&chrome), Vec::<String>::new(), "{manifest}");
        }
        // An id that isn't one, a relative path, a folder that isn't there and a profile that isn't one are not followed.
        let chrome = dir.path().join("Chrome");
        let settings = json!({"extensions": {"settings": {
            "nope": {"path": dir.path().to_str().expect("text")},
            ID: {"location": 4, "path": "relative/folder"},
            OTHER: {"location": 4, "path": "/nonexistent/folder"},
        }}});
        fs::write(chrome.join("Default").join("Secure Preferences"), settings.to_string()).expect("preferences");
        fs::create_dir_all(chrome.join("System Profile")).expect("a folder");
        fs::write(chrome.join("System Profile").join("Preferences"), chrome_prefs(&dir)).expect("preferences");
        // Both ids are pinned here, so it is the relative and the missing folder that leave them out.
        assert_eq!(extension_ids_among(&chrome, &[String::from(ID), String::from(OTHER)]), Vec::<String>::new());
    }

    fn chrome_prefs(dir: &TempDir) -> String {
        let unpacked = dir.path().join("unpacked-elsewhere");
        fs::create_dir_all(&unpacked).expect("a folder");
        fs::write(unpacked.join("manifest.json"), sylo_manifest().to_string()).expect("a manifest");
        json!({"extensions": {"settings": {ID: {"path": unpacked.to_str().expect("text")}}}}).to_string()
    }

    #[test]
    fn the_manifest_names_the_program_and_each_extension() {
        let wanted = manifest(Path::new(EXE), &[String::from(ID), String::from(OTHER)]).expect("a manifest");
        assert_eq!(
            wanted,
            json!({
                "name": "im.sylo.machine",
                "description": "Sylo: which computer this is",
                "path": EXE,
                "type": "stdio",
                "allowed_origins": [format!("chrome-extension://{ID}/"), format!("chrome-extension://{OTHER}/")],
            })
        );
        assert_eq!(manifest(Path::new("relative/sylo"), &[String::from(ID)]), None);
    }

    #[test]
    fn with_no_extension_of_its_own_an_app_removes_only_its_own_manifest_or_one_whose_program_is_gone() {
        let dir = TempDir::new("manifest-not-mine");
        let chrome = dir.path().join("Chrome");
        let path = chrome.join("NativeMessagingHosts").join(format!("{NAME}.json"));
        fs::create_dir_all(path.parent().expect("a folder")).expect("a folder");
        let other = dir.path().join("another-sylo");
        fs::write(&other, b"").expect("a program");
        let names = |program: &Path| {
            let named = json!({"name": NAME, "path": program.to_str().expect("text"), "allowed_origins": [format!("chrome-extension://{OTHER}/")]});
            fs::write(&path, named.to_string()).expect("a manifest");
        };
        // Another channel's app, running beside this one, named an extension this build doesn't pin.
        names(&other);
        assert_eq!(keep(&chrome, Path::new(EXE)).expect("kept"), Kept::Unchanged);
        assert!(path.exists(), "another app's manifest is left while its program is there");
        fs::remove_file(&other).expect("gone");
        assert_eq!(keep(&chrome, Path::new(EXE)).expect("kept"), Kept::Removed, "its program is gone");
        names(Path::new(EXE));
        assert_eq!(keep(&chrome, Path::new(EXE)).expect("kept"), Kept::Removed, "this program's own");
        assert!(!path.exists());
    }

    #[test]
    fn two_paths_name_one_program_as_the_system_compares_them() {
        use super::same_program;
        assert!(same_program(Path::new(EXE), Path::new(EXE)));
        assert!(!same_program(Path::new(EXE), Path::new(MOVED)));
        assert_eq!(same_program(Path::new(EXE), Path::new(&EXE.to_uppercase())), cfg!(windows), "case counts everywhere but on Windows");
    }

    #[cfg(windows)]
    #[allow(unsafe_code, reason = "the registry is a C interface; the one call below has its SAFETY comment")]
    mod on_windows {
        use std::cell::{Cell, RefCell};
        use std::ffi::OsString;
        use std::fs;
        use std::path::{Path, PathBuf};

        use serde_json::json;
        use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RegDeleteTreeW};
        use windows::core::PCWSTR;

        use super::super::registry::{self, HostKey, Key};
        use super::super::{NAME, manifest};
        use super::{EXE, ID};
        use crate::hands::testing::TempDir;

        const ELSEWHERE: &str = r"C:\Elsewhere\im.sylo.machine.json";

        /// A key held in memory, counting what is written to it.
        #[derive(Default)]
        struct Held {
            value: RefCell<Option<OsString>>,
            sets: Cell<u32>,
            deletes: Cell<u32>,
        }

        impl HostKey for Held {
            fn current(&self) -> Option<OsString> {
                self.value.borrow().clone()
            }

            fn set(&self, manifest: &Path) {
                self.sets.set(self.sets.get() + 1);
                *self.value.borrow_mut() = Some(manifest.as_os_str().to_owned());
            }

            fn delete(&self) {
                self.deletes.set(self.deletes.get() + 1);
                *self.value.borrow_mut() = None;
            }
        }

        fn written(chrome: &Path, program: &Path) -> PathBuf {
            let path = chrome.join("NativeMessagingHosts").join(format!("{NAME}.json"));
            fs::create_dir_all(path.parent().expect("a folder")).expect("a folder");
            fs::write(&path, json!({"name": NAME, "path": program.to_str().expect("text")}).to_string()).expect("a manifest");
            path
        }

        #[test]
        fn the_key_is_set_once_and_again_only_when_it_names_another_path() {
            let dir = TempDir::new("manifest-key-keep");
            let chrome = dir.path().join("Chrome");
            let key = Held::default();
            registry::keep(&key, &chrome);
            assert_eq!((key.sets.get(), key.deletes.get()), (0, 0), "no manifest, nothing written");
            let path = written(&chrome, Path::new(EXE));
            registry::keep(&key, &chrome);
            registry::keep(&key, &chrome);
            assert_eq!(key.sets.get(), 1, "a look that finds the key right writes nothing");
            assert_eq!(key.current().as_deref(), Some(path.as_os_str()));
            *key.value.borrow_mut() = Some(OsString::from(path.to_str().expect("text").to_uppercase()));
            registry::keep(&key, &chrome);
            assert_eq!(key.sets.get(), 1, "the same path in another case is the same path");
            *key.value.borrow_mut() = Some(OsString::from(ELSEWHERE));
            registry::keep(&key, &chrome);
            assert_eq!(key.sets.get(), 2);
            assert_eq!(key.current().as_deref(), Some(path.as_os_str()));
        }

        #[test]
        fn the_key_goes_only_when_it_names_this_manifest_and_the_file_is_gone() {
            let dir = TempDir::new("manifest-key-gone");
            let chrome = dir.path().join("Chrome");
            let path = written(&chrome, Path::new(EXE));
            let key = Held::default();
            registry::keep(&key, &chrome);
            fs::remove_file(&path).expect("gone");
            *key.value.borrow_mut() = Some(OsString::from(ELSEWHERE));
            registry::keep(&key, &chrome);
            assert_eq!(key.deletes.get(), 0, "another browser folder's key is not this one's to take");
            assert!(key.current().is_some());
            *key.value.borrow_mut() = Some(path.clone().into_os_string());
            registry::keep(&key, &chrome);
            assert_eq!(key.deletes.get(), 1);
            assert_eq!(key.current(), None);
        }

        /// What `forget_here` does, over a key in memory.
        fn forget_with(key: &Held, chrome: &Path, exe: &Path) {
            super::super::forget_with(key, chrome, exe).expect("forgot");
        }

        // The uninstaller's one call reaches the real key, and the first look after an extension turns up runs on a PC: neither can be run
        // here without touching the person's own registration, so the source is read for both.
        #[test]
        fn the_uninstall_reaches_chromes_own_key_and_a_pc_looks_at_once() {
            let code = include_str!("browser_manifest.rs").split("#[cfg(test)]\nmod tests").next().unwrap_or_default();
            let here = "#[cfg(target_os = \"windows\")]\npub fn forget_here(chrome: &Path, exe: &Path) -> io::Result<()> {\n";
            assert!(code.contains(&format!("{here}    forget_with(&registry::Key::chrome(), chrome, exe)\n}}")));
            assert!(code.contains("    let forgotten = forget(chrome, exe);\n    registry::forget(key, chrome);\n    forgotten\n"));
            assert!(code.contains("        #[cfg(any(target_os = \"macos\", target_os = \"windows\"))]\n        look();\n"));
            assert!(code.contains("        registry::keep(&registry::Key::chrome(), &chrome);\n"));
        }

        #[test]
        fn an_uninstall_takes_this_programs_manifest_and_key_and_leaves_another_apps() {
            let dir = TempDir::new("manifest-key-forget");
            let chrome = dir.path().join("Chrome");
            let mine = dir.path().join("Sylo Staging").join("sylo-desktop-staging.exe");
            let other = dir.path().join("Sylo").join("sylo-desktop.exe");
            let key = Held::default();
            // Another Sylo app holds the name: both stay.
            let path = written(&chrome, &other);
            registry::keep(&key, &chrome);
            forget_with(&key, &chrome, &mine);
            assert!(path.exists(), "another app's manifest");
            assert_eq!(key.current().as_deref(), Some(path.as_os_str()), "and the key that names it");
            assert_eq!(key.deletes.get(), 0);
            // This program holds it, named in another case: both go.
            written(&chrome, Path::new(&mine.to_str().expect("text").to_uppercase()));
            forget_with(&key, &chrome, &mine);
            assert!(!path.exists());
            assert_eq!(key.current(), None);
            // A key left naming a manifest of this folder that is gone goes too; one naming another place stays.
            key.set(&path);
            forget_with(&key, &chrome, &mine);
            assert_eq!(key.current(), None);
            key.set(Path::new(ELSEWHERE));
            forget_with(&key, &chrome, &mine);
            assert!(key.current().is_some());
        }

        /// A key of the test's own under the person's hive, taken away with everything under it when the test ends.
        struct OwnKey(String);

        impl Drop for OwnKey {
            fn drop(&mut self) {
                let wide: Vec<u16> = self.0.encode_utf16().chain([0]).collect();
                // SAFETY: a key name that ends in 0 and lives through the call; the key is this test's own.
                let _ = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(wide.as_ptr())) };
            }
        }

        #[test]
        fn the_real_key_is_read_set_and_deleted() {
            let own = OwnKey(format!(r"Software\Sylo-test-{}-host-key", std::process::id()));
            let key = Key::under(&own.0);
            assert_eq!(key.current(), None);
            let path = Path::new(r"C:\Users\Zoë\AppData\Local\Google\Chrome\User Data\NativeMessagingHosts\im.sylo.machine.json");
            key.set(path);
            assert_eq!(key.current().as_deref(), Some(path.as_os_str()), "a path of any characters comes back as written");
            let short = Path::new(r"C:\short.json");
            key.set(short);
            assert_eq!(key.current().as_deref(), Some(short.as_os_str()), "a shorter value replaces a longer one whole");
            key.delete();
            assert_eq!(key.current(), None);
            key.delete();
        }

        #[test]
        fn the_manifest_writes_a_windows_path_whole() {
            let wanted = manifest(Path::new(EXE), &[String::from(ID)]).expect("a manifest");
            assert_eq!(wanted["path"], json!(EXE));
            let text = serde_json::to_string(&wanted).expect("text");
            assert!(text.contains(r"C:\\Users\\ana\\AppData\\Local\\Sylo\\sylo-desktop.exe"), "each separator is escaped once in the file: {text}");
            assert_eq!(manifest(Path::new(r"Sylo\sylo-desktop.exe"), &[String::from(ID)]), None, "a relative path names no program");
        }
    }

    #[test]
    fn keeps_the_manifest_as_the_extensions_found_call_for() {
        let dir = TempDir::new("manifest-keep");
        let chrome = chrome_with(&dir, "Default", ID, &sylo_manifest());
        let path = chrome.join("NativeMessagingHosts").join(format!("{NAME}.json"));
        assert_eq!(keep(&chrome, Path::new(EXE)).expect("kept"), Kept::Written);
        let written: Value = serde_json::from_slice(&fs::read(&path).expect("written")).expect("json");
        assert_eq!(written["allowed_origins"], json!([format!("chrome-extension://{ID}/")]));
        assert_eq!(written["path"], json!(EXE));
        assert_eq!(keep(&chrome, Path::new(EXE)).expect("kept"), Kept::Unchanged);
        // The app moved (the old place has no program now): the manifest follows it.
        assert_eq!(keep(&chrome, Path::new(MOVED)).expect("kept"), Kept::Written);
        // The extension was removed: so is the manifest, and a second look finds nothing to remove.
        fs::remove_file(chrome.join("Default").join("Secure Preferences")).expect("removed");
        assert_eq!(keep(&chrome, Path::new(EXE)).expect("kept"), Kept::Removed);
        assert!(!path.exists());
        assert_eq!(keep(&chrome, Path::new(EXE)).expect("kept"), Kept::Unchanged);
        let left: Vec<_> = fs::read_dir(chrome.join("NativeMessagingHosts")).expect("a folder").filter_map(Result::ok).collect();
        assert!(left.is_empty(), "no temporary file is left: {left:?}");
    }

    #[test]
    fn another_apps_manifest_is_left_while_its_program_is_there() {
        use super::forget;
        let dir = TempDir::new("manifest-shared");
        let chrome = chrome_with(&dir, "Default", ID, &sylo_manifest());
        let path = chrome.join("NativeMessagingHosts").join(format!("{NAME}.json"));
        let other = dir.path().join("Sylo.app");
        let mine = dir.path().join("Sylo Staging.app");
        fs::write(&other, b"").expect("a program");
        assert_eq!(keep(&chrome, &other).expect("kept"), Kept::Written);
        // Both apps look: the second leaves the first's manifest, and neither takes it back from the other.
        assert_eq!(keep(&chrome, &mine).expect("kept"), Kept::Unchanged);
        assert_eq!(keep(&chrome, &other).expect("kept"), Kept::Unchanged);
        // Its uninstaller removes only a manifest that names itself.
        forget(&chrome, &mine).expect("forgot");
        assert!(path.exists());
        // The first is gone: the second takes the name, and its own uninstaller then removes it.
        fs::remove_file(&other).expect("removed");
        assert_eq!(keep(&chrome, &mine).expect("kept"), Kept::Written);
        forget(&chrome, &mine).expect("forgot");
        assert!(!path.exists());
        forget(&chrome, &mine).expect("a missing manifest is nothing to forget");
    }

    #[test]
    fn a_browser_that_is_not_installed_gets_nothing() {
        let dir = TempDir::new("manifest-absent");
        let chrome = dir.path().join("Chrome");
        assert_eq!(keep(&chrome, Path::new(EXE)).expect("nothing"), Kept::Nothing);
        assert!(!chrome.exists());
    }

    #[test]
    fn chrome_is_found_where_each_system_keeps_it() {
        let home = if cfg!(windows) { Path::new(r"C:\Users\ana") } else { Path::new("/home/ana") };
        let found = default_folder(home);
        if cfg!(target_os = "linux") {
            assert_eq!(found, Path::new("/home/ana/.config/google-chrome"));
        } else if cfg!(target_os = "macos") {
            assert!(found.ends_with("Library/Application Support/Google/Chrome"));
        } else {
            assert!(found.ends_with(Path::new("Google").join("Chrome").join("User Data")));
        }
    }

    #[test]
    fn a_verbatim_windows_path_is_made_plain_for_a_manifest() {
        assert_eq!(plain_path(std::path::PathBuf::from(r"\\?\C:\Program Files\Sylo\sylo.exe")), Path::new(r"C:\Program Files\Sylo\sylo.exe"));
        assert_eq!(plain_path(std::path::PathBuf::from(r"\\?\UNC\host\share\sylo.exe")), Path::new(r"\\?\UNC\host\share\sylo.exe"));
        assert_eq!(plain_path(std::path::PathBuf::from("/opt/sylo")), Path::new("/opt/sylo"));
    }
}
