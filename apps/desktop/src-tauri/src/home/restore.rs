//! A home folder found on this Mac that this Mac didn't make: a Time Machine copy of `home/`, or one Migration Assistant brought from another
//! Mac. Its runtime's storage is the person's Sylo, sealed to the account's scope keys and not to the old Mac's device, so a take-in of the
//! same account takes it in place of an empty one; another account's is never run, and is left exactly as it is.
//!
//! What a restored folder can't keep is the old Mac's own: its device record (`device.json`, whose keys stayed in that Mac's Keychain and
//! Secure Enclave), its keeper's record (`keeper.json`), the per-boot file and the last state. The keeper starts its record afresh under the
//! new home device (home spec, rule 45): receipts count from 1 under the new device's key, and routines wait for a device to be used, as
//! the inactivity rule says for a keeper with no stamp (key release spec, rule 22). The count of its packages' manifests goes too: the new device
//! signs its own, counted from 1.
//!
//! The take-in calls `found` with the signed-in account and, for a folder of that account from another Mac, `take` before it starts the
//! runtime on the storage. A PC has no Time Machine, but the same folder can reach it from a copy of the person's own, and is told apart the same way: the
//! keys of the device it names are here or they aren't.

use std::fs;
use std::io;
use std::path::Path;

use super::Places;
use super::keeper::device::{Hosted, Unread};

/// The packages' records of a home restored here, which an earlier build kept on a Mac alone: the count of manifests, and the switch of its backups.
#[cfg(target_os = "macos")]
const BACKUPS: [&str; 2] = [super::backup::FILE, super::backup::SWITCH];
#[cfg(not(target_os = "macos"))]
const BACKUPS: [&str; 0] = [];

/// What the home's folder holds, against the account being taken in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Found {
    /// Nothing of a Sylo's: a new home.
    Empty,
    /// This Mac's own home of this account: its device's keys are here.
    Hosting,
    /// A home of this account another Mac made: its storage is the take-in's source.
    Restored,
    /// A home of another account: refused, and left untouched.
    OtherAccount,
    /// A storage whose account can't be told (no device record, or one that doesn't read): refused, and left untouched.
    Unknown,
}

impl Found {
    /// Whether a take-in of the account may go on with this folder.
    pub const fn takes(self) -> bool {
        matches!(self, Self::Empty | Self::Hosting | Self::Restored)
    }
}

/// Whether a folder holds anything (a missing one holds nothing). On a Mac nothing starts the agent before the take-in's record is written, so anything here
/// is someone's.
#[cfg(target_os = "macos")]
fn holds_any(folder: &Path) -> bool {
    fs::read_dir(folder).is_ok_and(|mut entries| entries.next().is_some())
}

/// Whether a folder holds anything of a Sylo's (a missing one holds nothing). A person starts the agent by hand here, usually before the take-in that finds its
/// folder, and a runtime that has stored nothing has still made, as it starts, a folder for each object's namespace and workerd's own `metadata.sqlite` in it.
#[cfg(not(target_os = "macos"))]
fn holds_any(folder: &Path) -> bool {
    fs::read_dir(folder).is_ok_and(|entries| {
        entries.flatten().any(|entry| match entry.file_type() {
            Ok(kind) if kind.is_dir() => holds_any(&entry.path()),
            _ => !entry.file_name().to_string_lossy().starts_with("metadata.sqlite"),
        })
    })
}

/// What `places` holds against `account`; `keys_here` says whether a device record's keys are on this Mac (its vault and background key
/// under its tag in the system's key store).
pub fn found(places: &Places, account: &[u8; 32], keys_here: impl Fn(&Hosted) -> bool) -> Found {
    let stored = holds_any(&places.objects()) || holds_any(&places.blobs());
    match Hosted::read(&places.device()) {
        Ok(hosted) if hosted.account != *account => Found::OtherAccount,
        Ok(hosted) if keys_here(&hosted) => Found::Hosting,
        Ok(_) => Found::Restored,
        Err(Unread::Missing) if !stored => Found::Empty,
        Err(_) => Found::Unknown,
    }
}

/// Takes a restored folder of the account (`Found::Restored`) for this Mac: the old Mac's records removed, the runtime's storage and blobs
/// kept as they are. Refuses any other folder.
///
/// # Errors
/// `InvalidInput` for a folder that isn't a restored one of `account`; the system's when a record can't be removed.
pub fn take(places: &Places, account: &[u8; 32], keys_here: impl Fn(&Hosted) -> bool) -> io::Result<()> {
    if found(places, account, keys_here) != Found::Restored {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a restored home of this account"));
    }
    for name in [super::keeper::device::FILE, super::keeper::RECORD_FILE, super::keeper::LOCAL_FILE, super::state::FILE].into_iter().chain(BACKUPS) {
        match fs::remove_file(places.root().join(name)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
    }
    let _ = fs::remove_file(places.started());
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::{Found, found, take};
    use crate::hands::b64u;
    use crate::hands::testing::TempDir;
    use crate::home::Places;
    use crate::home::keeper::write_private;

    const ACCOUNT: [u8; 32] = [1; 32];

    fn record(places: &Places, account: [u8; 32]) {
        let text = format!(
            r#"{{"account":"{}","device":"AgICAgICAgICAgICAgICAg","tag":"AbCdEfGhIjKl","environment":"staging","backend":"https://api.example.com","pin":{{"seq":1,"head":"{}"}}}}"#,
            b64u::encode(&account),
            b64u::encode(&[3; 32])
        );
        write_private(&places.device(), text.as_bytes()).expect("written");
    }

    fn with_storage(places: &Places) {
        fs::write(places.objects().join("object.sqlite"), b"sealed rows").expect("a storage");
        fs::create_dir_all(places.blobs().join("ph")).expect("a blob folder");
        fs::write(places.blobs().join("ph").join("photo-1"), b"a sealed photo").expect("a file");
    }

    #[test]
    fn a_new_home_this_macs_own_and_one_restored_from_another_mac_are_told_apart() {
        let dir = TempDir::new("home-restore");
        let places = Places::under(dir.path());
        places.make().expect("made");
        assert_eq!(found(&places, &ACCOUNT, |_| true), Found::Empty);
        with_storage(&places);
        assert_eq!(found(&places, &ACCOUNT, |_| true), Found::Unknown, "a storage with no record can't be told");
        record(&places, ACCOUNT);
        assert_eq!(found(&places, &ACCOUNT, |_| true), Found::Hosting);
        assert_eq!(found(&places, &ACCOUNT, |_| false), Found::Restored, "the old Mac's keys aren't here");
        assert!(found(&places, &ACCOUNT, |_| false).takes());
    }

    /// What a runtime that stored nothing leaves, as the real one does (`agent::windows`'s on-device test): an agent started by hand before its take-in.
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn a_runtime_that_stored_nothing_leaves_a_new_home_and_one_object_is_someones() {
        let dir = TempDir::new("home-restore-bookkeeping");
        let places = Places::under(dir.path());
        places.make().expect("made");
        let namespace = places.objects().join("sylo-home-objects-v1");
        fs::create_dir(&namespace).expect("its namespace");
        for name in ["metadata.sqlite", "metadata.sqlite-shm", "metadata.sqlite-wal"] {
            fs::write(namespace.join(name), b"workerd's own").expect("its index");
        }
        assert_eq!(found(&places, &ACCOUNT, |_| false), Found::Empty);
        fs::write(namespace.join(format!("{}.sqlite", "a".repeat(64))), b"sealed rows").expect("an object");
        assert_eq!(found(&places, &ACCOUNT, |_| false), Found::Unknown, "an object with no record can't be told");
    }

    #[test]
    fn a_restored_home_keeps_its_storage_and_starts_its_keeper_afresh() {
        let dir = TempDir::new("home-restore-take");
        let places = Places::under(dir.path());
        places.make().expect("made");
        with_storage(&places);
        record(&places, ACCOUNT);
        let records = ["keeper.json", "local.json", "state.json"].into_iter().chain(super::BACKUPS);
        for name in records.clone() {
            fs::write(places.root().join(name), b"{}").expect("an old record");
        }
        take(&places, &ACCOUNT, |_| false).expect("taken");
        for name in records.chain(["device.json"]) {
            assert!(!places.root().join(name).exists(), "{name} is the old Mac's");
        }
        assert_eq!(fs::read(places.objects().join("object.sqlite")).expect("kept"), b"sealed rows");
        assert_eq!(fs::read(places.blobs().join("ph").join("photo-1")).expect("kept"), b"a sealed photo");
    }

    #[test]
    fn another_accounts_home_is_refused_and_left_exactly_as_it_is() {
        let dir = TempDir::new("home-restore-other");
        let places = Places::under(dir.path());
        places.make().expect("made");
        with_storage(&places);
        record(&places, [9; 32]);
        fs::write(places.root().join("keeper.json"), b"{\"theirs\":true}").expect("theirs");
        assert_eq!(found(&places, &ACCOUNT, |_| false), Found::OtherAccount);
        assert!(!found(&places, &ACCOUNT, |_| false).takes());
        assert!(take(&places, &ACCOUNT, |_| false).is_err());
        assert!(places.device().exists());
        assert_eq!(fs::read(places.root().join("keeper.json")).expect("left"), b"{\"theirs\":true}");
        assert_eq!(fs::read(places.objects().join("object.sqlite")).expect("left"), b"sealed rows");
        // Nor is an unreadable record's.
        write_private(&places.device(), b"not a record").expect("broken");
        assert_eq!(found(&places, &ACCOUNT, |_| true), Found::Unknown);
        assert!(take(&places, &ACCOUNT, |_| true).is_err());
    }
}
