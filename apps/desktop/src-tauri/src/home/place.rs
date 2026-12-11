//! Where a person chose for their Sylo to live on this computer, when it isn't the usual folder: a note in the app's data folder naming the home's
//! folder, which the window and the agent both read through `Places::of`. It holds no key and opens nothing: the keys stay in this PC's TPM, so a folder
//! carried to another PC is sealed data and no more.
//!
//! A place has to keep the home's promises, so `settle` refuses the rest. Only NTFS and ReFS hold the permissions that keep the folder this person's
//! alone. A network drive or a folder a sync client copies can damage the runtime's SQLite. A link would put the folder somewhere nobody chose, as
//! `private` refuses for the folders inside. A drive with under `MIN_FREE` free could take no write (the home spec, rule 36).

#![allow(unsafe_code)]

use std::fs;
use std::io::{self, Read};
use std::os::windows::fs::MetadataExt;
use std::path::{Component, Path, PathBuf, Prefix};

use windows::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_REPARSE_POINT, GetDiskFreeSpaceExW, GetDriveTypeW, GetVolumeInformationW, GetVolumePathNameW};
use windows::core::{HSTRING, PCWSTR};

use super::places::{FOLDER, Places};
use super::private;

/// The note's file, in the app's data folder and so beside the keys' folder, never in the place it names, which may be away.
pub const FILE: &str = "place.json";
/// The folder made in the one the person picked, unless that one is called this already, so the home never scatters into a folder of theirs.
const SYLO: &str = "Sylo";
/// Far more than a note of one path takes.
const MAX_BYTES: u64 = 4096;
/// What a drive must have free for a Sylo to start there: what the home spec's rule 36 keeps free, as no write would be taken below it.
const MIN_FREE: u64 = 1_073_741_824;
/// `GetDriveTypeW`'s answers for a drive in or plugged into this PC. The `windows` crate has them behind a feature the app has no other use for.
const DRIVE_REMOVABLE: u32 = 2;
const DRIVE_FIXED: u32 = 3;
/// What a system's sync clients call their folders, for the clients that name no variable. A folder of a person's own called this is refused too.
const SYNC_NAMES: [&str; 5] = ["onedrive", "dropbox", "google drive", "googledrive", "icloud"];
/// What Windows calls OneDrive's folders.
const SYNC_VARIABLES: [&str; 3] = ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"];

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Note {
    root: String,
}

/// Why a folder can't hold a Sylo.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    /// On a network drive or a disc, or a path with no drive.
    NotLocal,
    /// On a drive whose format holds no permissions: exFAT or FAT32.
    NoPermissions,
    /// In a folder a sync client copies.
    Synced,
    /// A link, or inside one.
    Link,
    /// Too long, or holding a character the runtime's command line can't carry.
    Odd,
    /// Already holds a home's files.
    Taken,
    /// Under `MIN_FREE` free.
    NoRoom,
    /// The system wouldn't let the folder be made, or the note be written.
    Unwritable,
}

impl Refused {
    /// The reason's number in the window's log, which never holds a path.
    pub const fn number(self) -> u64 {
        match self {
            Self::NotLocal => 1,
            Self::NoPermissions => 2,
            Self::Synced => 3,
            Self::Link => 4,
            Self::Odd => 5,
            Self::Taken => 6,
            Self::NoRoom => 7,
            Self::Unwritable => 8,
        }
    }
}

/// What the system says of the drive under a folder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Volume {
    /// In or plugged into this PC, which a network drive, a disc and a RAM disk aren't.
    pub local: bool,
    /// The file system's name.
    pub format: String,
    /// What's free for this person.
    pub free: u64,
}

/// What `check` asks the system, apart so a test can be any drive.
pub trait Disks {
    /// `None` when the system can't say, as for a drive that isn't there.
    fn volume(&self, folder: &Path) -> Option<Volume>;
    fn is_link(&self, path: &Path) -> bool;
}

/// The system's own answers.
pub struct System;

impl Disks for System {
    fn volume(&self, folder: &Path) -> Option<Volume> {
        let wide = HSTRING::from(folder.as_os_str());
        let mut mount = [0_u16; 261];
        // SAFETY: a wide path alive for the call and a buffer of the length the slice gives.
        unsafe { GetVolumePathNameW(&wide, &mut mount) }.ok()?;
        let root = PCWSTR(mount.as_ptr());
        // SAFETY: the mount point just read, nul-terminated, alive for the calls below.
        let kind = unsafe { GetDriveTypeW(root) };
        let mut name = [0_u16; 32];
        // SAFETY: as above, and one buffer of the length the slice gives; the rest of what it can answer isn't asked for.
        unsafe { GetVolumeInformationW(root, None, None, None, None, Some(&mut name)) }.ok()?;
        let length = name.iter().position(|unit| *unit == 0).unwrap_or(name.len());
        let mut free = 0_u64;
        // SAFETY: as above, and a place for the one number asked for.
        unsafe { GetDiskFreeSpaceExW(root, Some(&raw mut free), None, None) }.ok()?;
        Some(Volume { local: matches!(kind, DRIVE_REMOVABLE | DRIVE_FIXED), format: String::from_utf16_lossy(&name[..length]), free })
    }

    fn is_link(&self, path: &Path) -> bool {
        fs::symlink_metadata(path).is_ok_and(|found| found.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0)
    }
}

/// Whether `path` starts at a drive's letter: no share, and no `\\?\`, which the runtime refuses.
fn on_a_drive(path: &Path) -> bool {
    let mut parts = path.components();
    let drive = matches!(parts.next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_)));
    drive && matches!(parts.next(), Some(Component::RootDir))
}

/// The home's folder for the folder a person picked.
fn root_in(folder: &Path) -> PathBuf {
    let named = folder.file_name().is_some_and(|name| name.eq_ignore_ascii_case(SYLO));
    if named { folder.join(FOLDER) } else { folder.join(SYLO).join(FOLDER) }
}

/// Whether `folder` is one a sync client copies, as far as can be told: in a folder `synced` names, or under one called as a client calls its own.
fn is_synced(folder: &Path, synced: &[PathBuf]) -> bool {
    let lower = |path: &Path| PathBuf::from(path.to_string_lossy().to_lowercase());
    let folder = lower(folder);
    let named = folder.components().any(|part| match part {
        Component::Normal(name) => name.to_str().is_some_and(|name| SYNC_NAMES.iter().any(|client| name.starts_with(client))),
        _ => false,
    });
    named || synced.iter().any(|base| folder.starts_with(lower(base)))
}

/// The home's folder for `folder`, or why it can't hold one.
fn check(folder: &Path, disks: &dyn Disks, synced: &[PathBuf]) -> Result<PathBuf, Refused> {
    if !on_a_drive(folder) {
        return Err(Refused::NotLocal);
    }
    let root = root_in(folder);
    if !Places::fits(&root) || root.to_str().is_none() {
        return Err(Refused::Odd);
    }
    if is_synced(folder, synced) {
        return Err(Refused::Synced);
    }
    if root.ancestors().any(|step| disks.is_link(step)) {
        return Err(Refused::Link);
    }
    let volume = disks.volume(folder).ok_or(Refused::NotLocal)?;
    if !volume.local {
        return Err(Refused::NotLocal);
    }
    if !matches!(volume.format.as_str(), "NTFS" | "ReFS") {
        return Err(Refused::NoPermissions);
    }
    if volume.free < MIN_FREE {
        return Err(Refused::NoRoom);
    }
    if fs::read_dir(&root).is_ok_and(|mut found| found.next().is_some()) {
        return Err(Refused::Taken);
    }
    Ok(root)
}

/// The folders this person's OneDrive copies.
fn synced_folders() -> Vec<PathBuf> {
    SYNC_VARIABLES.iter().filter_map(std::env::var_os).map(PathBuf::from).filter(|path| path.is_absolute()).collect()
}

/// Makes `folder` the home of the app whose data folder is `data`: the home's folder made, then the note, so a note always names a folder that was made.
///
/// # Errors
/// Why it can't, with nothing left behind.
pub fn settle(data: &Path, folder: &Path, disks: &dyn Disks) -> Result<Places, Refused> {
    let root = check(folder, disks, &synced_folders())?;
    if private::folder(&root).is_err() {
        remove_empty(&root);
        return Err(Refused::Unwritable);
    }
    if keep(data, &root).is_err() {
        remove_empty(&root);
        return Err(Refused::Unwritable);
    }
    Ok(Places::chosen(data, root))
}

fn keep(data: &Path, root: &Path) -> io::Result<()> {
    fs::create_dir_all(data)?;
    let text = serde_json::to_vec(&Note { root: root.to_str().ok_or(io::ErrorKind::InvalidInput)?.to_owned() }).map_err(io::Error::other)?;
    let fresh = data.join(format!(".{FILE}.{}.tmp", std::process::id()));
    let _ = fs::remove_file(&fresh);
    let written = private::write_whole(&fresh, &data.join(FILE), &text);
    if written.is_err() {
        let _ = fs::remove_file(&fresh);
    }
    written
}

/// The home's folder the note in `data` names, or `None` for no note. A note that doesn't read is an error and never no note: taken for none, a Sylo
/// that lives elsewhere would look like a person with nothing here.
///
/// # Errors
/// The system's, or `InvalidData` for a note this build didn't write.
pub fn read(data: &Path) -> io::Result<Option<PathBuf>> {
    let file = match private::read_file(&data.join(FILE)) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut text = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut text)?;
    let refused = || io::Error::from(io::ErrorKind::InvalidData);
    if u64::try_from(text.len()).map_err(|_| refused())? > MAX_BYTES {
        return Err(refused());
    }
    let note: Note = serde_json::from_slice(&text).map_err(|_| refused())?;
    let root = PathBuf::from(note.root);
    // Only a home's own folder: the note also says what an uninstall removes.
    if !on_a_drive(&root) || root.file_name().is_none_or(|name| name != FOLDER) || !Places::fits(&root) {
        return Err(refused());
    }
    Ok(Some(root))
}

/// Whether a take-in may still ask where to live: nothing of a home is here yet, in the usual folder or elsewhere.
pub fn may_choose(places: &Places) -> bool {
    !places.is_chosen() && !places.device().exists() && !places.root().join(super::take_in::FILE).exists() && !places.objects().exists()
}

/// The home's folder and the folder made for it, if nothing's left in them.
pub fn remove_empty(root: &Path) {
    let _ = fs::remove_dir(root);
    if let Some(parent) = root.parent().filter(|parent| parent.file_name().is_some_and(|name| name.eq_ignore_ascii_case(SYLO))) {
        let _ = fs::remove_dir(parent);
    }
}

/// After a cancel, with the agent stopped and what it made wiped: the note, so the next take-in asks again, and the folder if nothing's left in it.
/// Only ever an empty folder: what's still there is left, and a later take-in refuses that folder as taken.
pub fn forget(places: &Places) {
    if !places.is_chosen() {
        return;
    }
    let _ = fs::remove_file(places.lock());
    for folder in [places.objects(), places.blobs(), places.logs(), places.runtime(), places.temp()] {
        let _ = fs::remove_dir(folder);
    }
    remove_empty(places.root());
    let _ = fs::remove_file(places.data().join(FILE));
}

#[cfg(test)]
mod tests;
