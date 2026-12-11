//! The Sylo extension for a Chrome that loads it from a folder, kept current by the app. Chrome reads an unpacked extension from where it was
//! loaded and never updates it, so the app holds the folder: the build of the extension this app was made with is in the app (`Resources`), and
//! the app puts a copy of it in one stable folder of its own data (`<data>/chrome-extension`), the folder the person loads once.
//!
//! - The copy is made beside the folder and put in its place in one step (`macos::trash::rename_swap` swaps the two folders where the system
//!   can; elsewhere the old folder is moved aside and the new one moved in), so Chrome, or the extension reading its own files, never finds a
//!   half-written folder. The old folder is removed after.
//! - It is made again when the app brings a newer version, or another build of the same version (`build.json`'s id), and never to an older
//!   one. A folder that lost a file is made again. A copy the Chrome Web Store installed is not here and is never read or touched: Chrome
//!   updates that itself.
//! - The extension is told by the file it already watches: a build made with `--self-reload` writes `build.json`, the worker looks at it every
//!   minute and calls `chrome.runtime.reload()` when its id is not the worker's own, once Sylo is not working in a tab (`self-reload.ts`). The new
//!   folder carries a new `build.json`, so no other message is sent and the app never waits on the extension. A bundled extension without a
//!   `build.json` would never reload, so it is not installed.
//! - Its manifest gets a `key`, so the extension has one id wherever the folder is and whichever Mac it is on (`ID`), which the native host's
//!   manifest names (`browser_manifest`). The bundled files are the app's own, sealed by its signature; nothing is fetched.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::Value;

/// The folder's name in the app's data folder, and the bundle's in `Resources`.
pub const FOLDER: &str = "chrome-extension";
/// The file a `--self-reload` build writes last, whose `id` the worker compares with its own.
const BUILD_FILE: &str = "build.json";
/// The public key the manifest gets (a key made for this and kept nowhere: Chrome needs only the public half to derive an id from it).
pub const KEY: &str = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAzdORP6l5QWzsiwkzVfPXfud66ivPqDN6UR0Sy/KnF0oGLA4TqgEnkUuwYwKa4LCc6Czza+wCyhkq5onuA9sFNCwlMRnKYZzVpVcI3lBq1OYIDgTnPQ+5CUHbOly/rUdBzY7HBTX7CUGywi2CJpD+sRRtFwvM1GJ+juWg5shlxaMazeaYJHIG58AYzPplF/GMKW1ENGfUBM9nOCMwghJQcyAVmOCPOneOxOMLPumWkRsgtcprYOWk2b60RahpQKaU3HwzNXp0CM1lyzn6sVLKyNW0TOgvpxpA/5CZZMrYIXreAkslur63uhgqyup8+M9suwwp61+jimHFOZNI00zatwIDAQAB";
/// The id Chrome derives from `KEY`: the first 16 bytes of its DER's SHA-256, each nibble as a letter from `a` to `p` (`the_id_is_the_keys`).
pub const ID: &str = "mlobjimopleodeckhchchpnmgekgkpgi";

const EXTENSION_NAME: &str = "Sylo";
// The extension is one flat folder of a few files (`build.mjs`): anything else is not it.
const MAX_FILES: usize = 64;
const MAX_FILE: u64 = 16 * 1024 * 1024;
const MAX_TOTAL: u64 = 48 * 1024 * 1024;
const MAX_JSON: u64 = 64 * 1024;
// What a copy in the making, and the folder it replaced, are called beside the folder. Nothing else is ever removed there.
const NEW: &str = ".chrome-extension.new.";
const OLD: &str = ".chrome-extension.old.";

static NEXT: AtomicU64 = AtomicU64::new(0);

/// Swaps two folders in one step (macOS's `renamex_np` with `RENAME_SWAP`); `None` where the system has no such call.
pub type Swap = fn(&Path, &Path) -> io::Result<()>;

/// What `keep` did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kept {
    /// There is no extension in the app (a build without one), or what is there cannot be kept current: nothing was done.
    Nothing,
    /// The folder is as the app's extension would make it.
    Unchanged,
    /// There was no folder and there is one now.
    Installed,
    /// The folder was an older version or another build, or had lost a file, and is the app's now.
    Updated,
    /// The folder holds a newer version than the app's (another app, or this one downgraded): left as it is.
    Newer,
    /// There is a folder of that name that this app did not make (it has a manifest but not the app's key): left as it is.
    Foreign,
}

/// What a folder says of the extension in it: its version (up to four numbers) and its build's id.
#[derive(Debug, PartialEq, Eq)]
struct Found {
    version: [u64; 4],
    build: Option<String>,
}

/// The extension in `folder`: a manifest named Sylo with a version, and the build file's id when it has one. `None` for anything else.
fn found(folder: &Path) -> Option<Found> {
    let manifest = read_json(&folder.join("manifest.json"))?;
    if manifest.get("name").and_then(Value::as_str) != Some(EXTENSION_NAME) {
        return None;
    }
    let version = version(manifest.get("version")?.as_str()?)?;
    let build = read_json(&folder.join(BUILD_FILE))
        .and_then(|file| file.get("id").and_then(Value::as_str).map(String::from))
        .filter(|id| (8..=64).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)));
    Some(Found { version, build })
}

/// A Chrome extension version: one to four numbers of up to nine digits, dotted. Compared as numbers, so `0.1.10` is after `0.1.9`.
fn version(text: &str) -> Option<[u64; 4]> {
    let mut parts = [0_u64; 4];
    for (index, part) in text.split('.').enumerate() {
        if index == parts.len() || part.is_empty() || part.len() > 9 || !part.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        parts[index] = part.parse().ok()?;
    }
    Some(parts)
}

fn read_json(path: &Path) -> Option<Value> {
    let mut bytes = Vec::new();
    File::open(path).ok()?.take(MAX_JSON + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_JSON {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

/// Whether `managed` holds the extension, made by this app: what the page shows the folder for.
pub fn installed(managed: &Path) -> bool {
    found(managed).is_some() && read_json(&managed.join("manifest.json")).is_some_and(|manifest| manifest.get("key").and_then(Value::as_str) == Some(KEY))
}

/// The files of a bundled folder: regular files with plain names, no link and no folder, few and small. `None` for anything else.
fn files_of(folder: &Path) -> Option<Vec<(String, u64)>> {
    let mut files = Vec::new();
    let mut total = 0_u64;
    for entry in fs::read_dir(folder).ok()? {
        let entry = entry.ok()?;
        let name = entry.file_name().into_string().ok()?;
        // A hidden file (Finder's `.DS_Store`) is not part of a build and is not copied.
        if name.starts_with('.') {
            continue;
        }
        let metadata = fs::symlink_metadata(entry.path()).ok()?;
        if !metadata.is_file() || metadata.len() > MAX_FILE {
            return None;
        }
        total += metadata.len();
        files.push((name, metadata.len()));
        if files.len() > MAX_FILES || total > MAX_TOTAL {
            return None;
        }
    }
    files.sort();
    Some(files)
}

/// Whether the installed folder has every file of the bundled one (the manifest is the bundled one with a key, so its size differs).
fn complete(bundled: &[(String, u64)], managed: &Path) -> bool {
    bundled.iter().all(|(name, length)| {
        fs::symlink_metadata(managed.join(name)).is_ok_and(|metadata| metadata.is_file() && (name == "manifest.json" || metadata.len() == *length))
    })
}

/// Brings the folder `managed` to the extension in `bundled`: made when there is none, made again when the bundled one is a newer version or another build
/// of the same, or when a file is missing, and left alone when it is newer. `swap` is the system's step that exchanges two folders, when it has one.
pub fn keep(bundled: &Path, managed: &Path, swap: Option<Swap>) -> io::Result<Kept> {
    let Some(source) = found(bundled).filter(|source| source.build.is_some()) else {
        return Ok(Kept::Nothing);
    };
    let Some(files) = files_of(bundled) else {
        return Ok(Kept::Nothing);
    };
    let kind = match found(managed).filter(|_| installed(managed)) {
        // Something with a manifest that is not the app's own copy is someone's folder; one without (a crash's remnant, a file) is replaced or refused by `put`.
        None if fs::symlink_metadata(managed.join("manifest.json")).is_ok() => return Ok(Kept::Foreign),
        None => Kept::Installed,
        Some(have) if have.version > source.version => return Ok(Kept::Newer),
        Some(have) if have.version < source.version || have.build != source.build || !complete(&files, managed) => Kept::Updated,
        Some(_) => return Ok(Kept::Unchanged),
    };
    let parent = managed.parent().ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
    // The app's own data folder (`<data>`): made, and kept private, as the host's folder in it is.
    make_private(parent)?;
    clear_leftovers(parent);
    let stamp = format!("{}.{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
    let stage = parent.join(format!("{NEW}{stamp}"));
    if let Err(error) = write_copy(bundled, &files, &stage) {
        let _ = fs::remove_dir_all(&stage);
        return Err(error);
    }
    match put(&stage, managed, &parent.join(format!("{OLD}{stamp}")), swap) {
        Ok(aside) => {
            if let Some(aside) = aside {
                let _ = fs::remove_dir_all(aside);
            }
            Ok(kind)
        }
        Err(error) => {
            let _ = fs::remove_dir_all(&stage);
            Err(error)
        }
    }
}

fn make_private(folder: &Path) -> io::Result<()> {
    fs::create_dir_all(folder)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(folder, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// What a crash left beside the folder: copies in the making and folders put aside, by their names alone.
fn clear_leftovers(parent: &Path) {
    let Ok(entries) = fs::read_dir(parent) else {
        return;
    };
    for entry in entries.filter_map(Result::ok) {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if (name.starts_with(NEW) || name.starts_with(OLD)) && fs::symlink_metadata(entry.path()).is_ok_and(|metadata| metadata.is_dir()) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

/// The whole copy in `stage`: every file, the manifest with its key, and the build file after the rest.
fn write_copy(bundled: &Path, files: &[(String, u64)], stage: &Path) -> io::Result<()> {
    fs::create_dir(stage)?;
    for (name, _) in files.iter().filter(|(name, _)| name != BUILD_FILE) {
        if name == "manifest.json" {
            let Some(Value::Object(mut manifest)) = read_json(&bundled.join(name)) else {
                return Err(io::Error::from(io::ErrorKind::InvalidData));
            };
            manifest.insert(String::from("key"), Value::String(String::from(KEY)));
            let mut bytes = serde_json::to_vec_pretty(&Value::Object(manifest)).map_err(io::Error::other)?;
            bytes.push(b'\n');
            write_file(&stage.join(name), &bytes)?;
        } else {
            let mut bytes = Vec::new();
            File::open(bundled.join(name))?.take(MAX_FILE + 1).read_to_end(&mut bytes)?;
            write_file(&stage.join(name), &bytes)?;
        }
    }
    let build = fs::read(bundled.join(BUILD_FILE))?;
    write_file(&stage.join(BUILD_FILE), &build)?;
    // A folder is synced where the system lets a program open one.
    #[cfg(unix)]
    File::open(stage)?.sync_all()?;
    Ok(())
}

fn write_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

/// Puts `stage` where `managed` is, whole. With no folder there it is a rename. With one, the system swaps the two where it can, so `managed`
/// is never missing; else the folder is moved to `aside` and `stage` moved in (put back if that fails). Returns where the old folder now is.
fn put(stage: &Path, managed: &Path, aside: &Path, swap: Option<Swap>) -> io::Result<Option<PathBuf>> {
    match fs::symlink_metadata(managed) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            fs::rename(stage, managed)?;
            Ok(None)
        }
        Err(error) => Err(error),
        Ok(metadata) if !metadata.is_dir() => Err(io::Error::from(io::ErrorKind::AlreadyExists)),
        Ok(_) => {
            if let Some(swap) = swap {
                swap(stage, managed)?;
                return Ok(Some(stage.to_path_buf()));
            }
            fs::rename(managed, aside)?;
            if let Err(error) = fs::rename(stage, managed) {
                let _ = fs::rename(aside, managed);
                return Err(error);
            }
            Ok(Some(aside.to_path_buf()))
        }
    }
}

/// The extension inside an app whose program is `exe`: `Contents/Resources/chrome-extension` of its bundle, when there is one.
pub fn bundled_folder(exe: &Path) -> Option<PathBuf> {
    let resources = exe.parent()?.parent()?.join("Resources").join(FOLDER);
    resources.is_dir().then_some(resources)
}

/// Keeps `<data>/chrome-extension` as the app's extension would make it, once, off the thread that starts the app (a few small files). A program
/// run from where macOS translocates a downloaded app is read all the same: the copy is made from files that are there.
#[cfg(target_os = "macos")]
pub fn keep_current(data: PathBuf) {
    std::thread::spawn(move || {
        let Some(bundled) = std::env::current_exe().ok().and_then(|exe| bundled_folder(&exe)) else {
            return;
        };
        match keep(&bundled, &data.join(FOLDER), Some(super::macos::rename_swap)) {
            Ok(Kept::Installed) => super::log::event("hands.extension_folder_installed", &[]),
            Ok(Kept::Updated) => super::log::event("hands.extension_folder_updated", &[]),
            Ok(Kept::Newer) => super::log::event("hands.extension_folder_newer", &[]),
            Ok(Kept::Foreign) => super::log::event("hands.extension_folder_foreign", &[]),
            Ok(Kept::Unchanged | Kept::Nothing) => {}
            Err(_) => super::log::event("hands.extension_folder_failed", &[]),
        }
    });
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::io;
    use std::path::Path;

    use serde_json::{Value, json};

    use super::{BUILD_FILE, KEY, Kept, bundled_folder, found, installed, keep, version};
    use crate::hands::testing::TempDir;

    fn bundle(dir: &TempDir, name: &str, version: &str, build: &str) -> std::path::PathBuf {
        let folder = dir.path().join(name);
        fs::create_dir_all(&folder).expect("a folder");
        let manifest = json!({"manifest_version": 3, "name": "Sylo", "version": version, "permissions": ["debugger", "nativeMessaging", "alarms"]});
        fs::write(folder.join("manifest.json"), manifest.to_string()).expect("a manifest");
        fs::write(folder.join("background.js"), format!("// {version} {build}")).expect("a worker");
        fs::write(folder.join("popup.html"), "<html></html>").expect("a page");
        fs::write(folder.join(BUILD_FILE), json!({"id": build, "commit": "abc"}).to_string()).expect("a build file");
        folder
    }

    fn build_id(folder: &Path) -> String {
        let file: Value = serde_json::from_slice(&fs::read(folder.join(BUILD_FILE)).expect("a build file")).expect("json");
        file["id"].as_str().expect("an id").to_owned()
    }

    #[test]
    fn versions_compare_as_numbers() {
        assert!(version("0.1.10") > version("0.1.9"));
        assert!(version("0.2") > version("0.1.9"));
        assert_eq!(version("1"), Some([1, 0, 0, 0]));
        for odd in ["", "1.", ".1", "1.2.3.4.5", "1.x", "1.-2", "1.2 ", "0.1.1234567890"] {
            assert_eq!(version(odd), None, "{odd:?}");
        }
    }

    #[test]
    fn the_first_look_installs_the_folder_with_the_key_and_nothing_left_beside_it() {
        let dir = TempDir::new("ext-install");
        let bundled = bundle(&dir, "app", "0.1.2", "aaaaaaaaaaaa");
        let managed = dir.path().join("data").join("chrome-extension");
        assert_eq!(keep(&bundled, &managed, None).expect("kept"), Kept::Installed);
        assert!(installed(&managed));
        let manifest: Value = serde_json::from_slice(&fs::read(managed.join("manifest.json")).expect("manifest")).expect("json");
        assert_eq!(manifest["key"], json!(KEY));
        assert_eq!(manifest["name"], json!("Sylo"));
        assert_eq!(fs::read_to_string(managed.join("background.js")).expect("worker"), "// 0.1.2 aaaaaaaaaaaa");
        assert_eq!(build_id(&managed), "aaaaaaaaaaaa");
        let beside: Vec<String> = fs::read_dir(managed.parent().expect("parent"))
            .expect("dir")
            .map(|entry| entry.expect("entry").file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(beside, ["chrome-extension"]);
        assert_eq!(keep(&bundled, &managed, None).expect("kept"), Kept::Unchanged);
    }

    #[test]
    fn a_newer_version_or_another_build_replaces_the_folder_whole() {
        let dir = TempDir::new("ext-update");
        let managed = dir.path().join("data").join("chrome-extension");
        let first = bundle(&dir, "app1", "0.1.2", "aaaaaaaaaaaa");
        assert_eq!(keep(&first, &managed, None).expect("kept"), Kept::Installed);
        // Another build of the same version.
        let rebuilt = bundle(&dir, "app2", "0.1.2", "bbbbbbbbbbbb");
        assert_eq!(keep(&rebuilt, &managed, None).expect("kept"), Kept::Updated);
        assert_eq!(build_id(&managed), "bbbbbbbbbbbb");
        // A newer version that drops a file: nothing of the old folder remains.
        let newer = bundle(&dir, "app3", "0.1.10", "cccccccccccc");
        fs::remove_file(newer.join("popup.html")).expect("remove");
        assert_eq!(keep(&newer, &managed, None).expect("kept"), Kept::Updated);
        assert!(!managed.join("popup.html").exists());
        assert_eq!(found(&managed).expect("found").version, [0, 1, 10, 0]);
        let beside = fs::read_dir(managed.parent().expect("parent")).expect("dir").count();
        assert_eq!(beside, 1, "the old folder and the copy in the making are gone");
    }

    #[test]
    fn an_older_app_leaves_a_newer_folder_alone() {
        let dir = TempDir::new("ext-older");
        let managed = dir.path().join("data").join("chrome-extension");
        keep(&bundle(&dir, "new", "0.2.0", "aaaaaaaaaaaa"), &managed, None).expect("kept");
        assert_eq!(keep(&bundle(&dir, "old", "0.1.9", "bbbbbbbbbbbb"), &managed, None).expect("kept"), Kept::Newer);
        assert_eq!(build_id(&managed), "aaaaaaaaaaaa");
    }

    #[test]
    fn a_folder_that_lost_a_file_is_made_again() {
        let dir = TempDir::new("ext-repair");
        let managed = dir.path().join("data").join("chrome-extension");
        let bundled = bundle(&dir, "app", "0.1.2", "aaaaaaaaaaaa");
        keep(&bundled, &managed, None).expect("kept");
        fs::remove_file(managed.join("background.js")).expect("remove");
        assert_eq!(keep(&bundled, &managed, None).expect("kept"), Kept::Updated);
        assert!(managed.join("background.js").exists());
    }

    #[test]
    fn nothing_is_made_from_what_is_not_a_self_reloading_flat_build() {
        let dir = TempDir::new("ext-refuse");
        let managed = dir.path().join("data").join("chrome-extension");
        // No build file: the worker would never reload on it.
        let plain = bundle(&dir, "plain", "0.1.2", "aaaaaaaaaaaa");
        fs::remove_file(plain.join(BUILD_FILE)).expect("remove");
        assert_eq!(keep(&plain, &managed, None).expect("kept"), Kept::Nothing);
        // A folder inside it.
        let nested = bundle(&dir, "nested", "0.1.2", "aaaaaaaaaaaa");
        fs::create_dir(nested.join("sub")).expect("sub");
        assert_eq!(keep(&nested, &managed, None).expect("kept"), Kept::Nothing);
        // Another extension, and no extension.
        let other = bundle(&dir, "other", "0.1.2", "aaaaaaaaaaaa");
        fs::write(other.join("manifest.json"), json!({"name": "Not Sylo", "version": "0.1.2"}).to_string()).expect("manifest");
        assert_eq!(keep(&other, &managed, None).expect("kept"), Kept::Nothing);
        assert_eq!(keep(&dir.path().join("missing"), &managed, None).expect("kept"), Kept::Nothing);
        assert!(!managed.exists() && !managed.parent().expect("parent").exists(), "nothing was made");
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_the_bundle_is_not_followed() {
        let dir = TempDir::new("ext-link");
        let managed = dir.path().join("data").join("chrome-extension");
        let bundled = bundle(&dir, "app", "0.1.2", "aaaaaaaaaaaa");
        fs::write(dir.path().join("secret.txt"), "secret").expect("secret");
        std::os::unix::fs::symlink(dir.path().join("secret.txt"), bundled.join("leak.txt")).expect("link");
        assert_eq!(keep(&bundled, &managed, None).expect("kept"), Kept::Nothing);
        assert!(!managed.exists());
    }

    #[test]
    fn a_failed_swap_leaves_the_old_folder_and_no_copy_beside_it() {
        let dir = TempDir::new("ext-fail");
        let managed = dir.path().join("data").join("chrome-extension");
        keep(&bundle(&dir, "app1", "0.1.2", "aaaaaaaaaaaa"), &managed, None).expect("kept");
        let broken: super::Swap = |_, _| Err(io::Error::other("no swap"));
        let error = keep(&bundle(&dir, "app2", "0.1.3", "bbbbbbbbbbbb"), &managed, Some(broken)).expect_err("the swap failed");
        assert_eq!(error.to_string(), "no swap");
        assert_eq!(build_id(&managed), "aaaaaaaaaaaa", "the old folder is as it was");
        assert_eq!(fs::read_dir(managed.parent().expect("parent")).expect("dir").count(), 1);
    }

    #[test]
    fn a_swap_exchanges_the_folders_and_the_old_one_is_removed() {
        let dir = TempDir::new("ext-swap");
        let managed = dir.path().join("data").join("chrome-extension");
        keep(&bundle(&dir, "app1", "0.1.2", "aaaaaaaaaaaa"), &managed, None).expect("kept");
        // A stand-in for the system's swap: exchanges through a third name, which the real one does in one step.
        let exchange: super::Swap = |one, other| {
            let third = one.with_extension("third");
            fs::rename(one, &third)?;
            fs::rename(other, one)?;
            fs::rename(&third, other)
        };
        assert_eq!(keep(&bundle(&dir, "app2", "0.1.3", "bbbbbbbbbbbb"), &managed, Some(exchange)).expect("kept"), Kept::Updated);
        assert_eq!(build_id(&managed), "bbbbbbbbbbbb");
        assert_eq!(fs::read_dir(managed.parent().expect("parent")).expect("dir").count(), 1);
    }

    #[test]
    fn what_a_crash_left_beside_the_folder_goes_and_other_files_stay() {
        let dir = TempDir::new("ext-leftovers");
        let data = dir.path().join("data");
        let managed = data.join("chrome-extension");
        fs::create_dir_all(data.join(".chrome-extension.new.99.0")).expect("a stale copy");
        fs::create_dir_all(data.join(".chrome-extension.old.99.1")).expect("a stale folder");
        fs::create_dir_all(data.join("hands")).expect("hands");
        keep(&bundle(&dir, "app", "0.1.2", "aaaaaaaaaaaa"), &managed, None).expect("kept");
        let mut names: Vec<String> = fs::read_dir(&data).expect("dir").map(|entry| entry.expect("entry").file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        assert_eq!(names, ["chrome-extension", "hands"]);
    }

    #[test]
    fn a_folder_the_app_did_not_make_is_left_as_it_is() {
        let dir = TempDir::new("ext-foreign");
        let data = dir.path().join("data");
        let managed = data.join("chrome-extension");
        let bundled = bundle(&dir, "app", "0.1.2", "aaaaaaaaaaaa");
        // Someone's own unpacked Sylo (no key), and a different extension altogether.
        for manifest in [json!({"name": "Sylo", "version": "0.0.1"}), json!({"name": "Mine", "version": "1"})] {
            fs::create_dir_all(&managed).expect("a folder");
            fs::write(managed.join("manifest.json"), manifest.to_string()).expect("manifest");
            fs::write(managed.join("mine.txt"), "mine").expect("file");
            assert_eq!(keep(&bundled, &managed, None).expect("kept"), Kept::Foreign);
            assert_eq!(fs::read_to_string(managed.join("mine.txt")).expect("kept file"), "mine");
            assert_eq!(fs::read_dir(&data).expect("dir").count(), 1, "nothing was made beside it");
            fs::remove_dir_all(&managed).expect("remove");
        }
        // A folder with no manifest is a crash's remnant: replaced.
        fs::create_dir_all(&managed).expect("a folder");
        fs::write(managed.join("half.js"), "x").expect("file");
        assert_eq!(keep(&bundled, &managed, None).expect("kept"), Kept::Installed);
        assert!(!managed.join("half.js").exists());
    }

    #[test]
    fn a_folder_that_is_a_file_is_refused_and_left() {
        let dir = TempDir::new("ext-file");
        let data = dir.path().join("data");
        fs::create_dir_all(&data).expect("data");
        fs::write(data.join("chrome-extension"), "not a folder").expect("file");
        let error = keep(&bundle(&dir, "app", "0.1.2", "aaaaaaaaaaaa"), &data.join("chrome-extension"), None).expect_err("refused");
        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read_to_string(data.join("chrome-extension")).expect("file"), "not a folder");
    }

    #[test]
    fn the_bundle_is_found_in_the_apps_resources() {
        let dir = TempDir::new("ext-resources");
        let exe = dir.path().join("Sylo.app/Contents/MacOS/sylo-desktop");
        assert_eq!(bundled_folder(&exe), None);
        fs::create_dir_all(dir.path().join("Sylo.app/Contents/Resources/chrome-extension")).expect("resources");
        assert_eq!(bundled_folder(&exe), Some(dir.path().join("Sylo.app/Contents/Resources/chrome-extension")));
    }

    // The id is what Chrome derives from the key (the first 16 bytes of the SHA-256 of its DER, as letters a to p), so a key changed without its id fails here.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_id_is_the_keys() {
        use super::ID;
        use ring::digest::{SHA256, digest};
        // The key's DER, from base64 by hand: no base64 crate is in this build.
        let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut bits = 0_u32;
        let mut count = 0;
        let mut der = Vec::new();
        for byte in KEY.bytes().filter(|byte| *byte != b'=') {
            bits = (bits << 6) | u32::try_from(alphabet.iter().position(|each| *each == byte).expect("base64")).expect("small");
            count += 6;
            if count >= 8 {
                count -= 8;
                der.push(u8::try_from((bits >> count) & 0xff).expect("a byte"));
            }
        }
        let hash = digest(&SHA256, &der);
        let id: String = hash.as_ref()[..16].iter().flat_map(|byte| [char::from(b'a' + (byte >> 4)), char::from(b'a' + (byte & 15))]).collect();
        assert_eq!(id, ID);
    }
}
