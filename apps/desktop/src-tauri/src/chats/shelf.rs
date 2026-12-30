//! The store of the person's chats with people on this computer (the chats spec, rule 54.1): a key-value shelf as a phone's MMKV store is one, for
//! the page's `SealedCache`, in `chats/` of the app's local data folder (`~/Library/Application Support/<identifier>/chats` on a Mac,
//! `%LOCALAPPDATA%\<identifier>\chats` on Windows, never the roaming part, and `$XDG_DATA_HOME/<identifier>/chats` on Linux).
//!
//! - **Only sealed bytes.** Every value is what the page sealed under the device's chats scope before it asked (`sealChats`, `CHATS_SCOPE`), the
//!   shelf's owner word, and the word that a wipe the app refused is still owed (the key `wipe`, which goes with the rest at that wipe); nothing here
//!   seals, opens or reads one. No key lies in the folder where the keys are in a Secure Enclave or a TPM.
//! - **Names.** A shelf is one of [`SHELVES`]; a key is one or two parts of lower-case letters, digits and `-` (`owner`, `index`, `s:17`), and its
//!   file is `v.` and the key with `.` for `:`, so no name the page sends can climb out of the folder, be hidden, be a name a system reserves (Windows'
//!   `con`, `nul`) or meet another on a disk that doesn't tell cases apart. Anything else is refused before the disk is touched.
//! - **The person's alone.** The folders and files are made through `home::private` (0700 and 0600, or a DACL of this user alone with inheritance
//!   off), each value written whole and renamed into place, and read only as a regular private file of this user's that is no link. On a Mac the
//!   store's folder is marked for Time Machine to leave out (`backups`), and a value is never kept there unmarked.
//! - **A wipe is one rename.** `clear` renames the shelf's folder out of the way and then removes it, so nothing of it is read again the moment it
//!   is renamed; what a crash or a refused removal left is removed at the run's first `open` (which the page asks before anything else), or
//!   before its first write.
//! - **Nothing is made for a read.** A read, a removal or a wipe of a shelf that isn't there finds nothing, so the store's folder is made by the first
//!   value kept, never by a page that only looked.
//! - Nothing here logs a name, a value or a path.

use std::fs;
use std::io::{self, Read as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};

use crate::home::private;

pub use sylo_host_core::own_config::CHATS_STORE;

/// The shelves the window's page may keep here, by the name it asks for (`privateShelfNamed` in the app's core/cache/shelf.ts): the chats' alone.
pub const SHELVES: [&str; 1] = ["sylo-chats"];
/// The most one value holds: the scheme's own limit on a body, so any value the page can send fits, and a file grown past it is not the shelf's.
pub const MAX_VALUE: usize = 4 * 1024 * 1024;
/// The most a part of a key holds.
const MAX_PART: usize = 64;
/// The name a wiped shelf's folder is renamed to begins with this, beside the shelves.
const WIPED: &str = ".wiped.";

static NEXT: AtomicU64 = AtomicU64::new(0);

/// Why a request got nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failed {
    /// A shelf or a key that isn't one of the names above.
    Name,
    /// A value past [`MAX_VALUE`].
    TooLarge,
    /// The disk refused, or held something there that isn't the person's own private file or folder.
    Disk,
}

/// Whether `name` is a shelf the page may keep.
pub fn is_shelf(name: &str) -> bool {
    SHELVES.contains(&name)
}

/// Whether `key` is a key the page may name: a part, or two joined by `:`, each of lower-case letters, digits and `-`.
pub fn is_key(key: &str) -> bool {
    let part =
        |part: &str| !part.is_empty() && part.len() <= MAX_PART && part.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    match key.split_once(':') {
        Some((first, second)) => part(first) && part(second),
        None => part(key),
    }
}

/// The file a key's value lies in.
fn file_of(key: &str) -> String {
    format!("v.{}", key.replace(':', "."))
}

fn disk(_: io::Error) -> Failed {
    Failed::Disk
}

/// Whether `path` is a folder itself (no link to one): false when nothing is there, refused when something else is.
fn real_folder(path: &Path) -> Result<bool, Failed> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(Failed::Disk),
        Ok(found) if found.file_type().is_dir() => Ok(true),
        Ok(_) => Err(Failed::Disk),
    }
}

/// The value at `path`, read only as this user's own private regular file, never through a link; `None` when nothing is there.
fn read_own(path: &Path) -> Result<Option<Vec<u8>>, Failed> {
    #[cfg(unix)]
    let opened = private::read_file(path).and_then(|file| {
        use std::os::unix::fs::MetadataExt as _;
        let found = file.metadata()?;
        if !found.file_type().is_file() || found.uid() != private::own_uid() || found.mode() & 0o077 != 0 {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "not a private file of this person's own"));
        }
        Ok(file)
    });
    #[cfg(windows)]
    let opened = private::read_private(path);
    let file = match opened {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(Failed::Disk),
    };
    let mut bytes = Vec::new();
    file.take(u64::try_from(MAX_VALUE).unwrap_or(u64::MAX).saturating_add(1)).read_to_end(&mut bytes).map_err(disk)?;
    if bytes.len() > MAX_VALUE {
        return Err(Failed::Disk);
    }
    Ok(Some(bytes))
}

/// Removes `path`, a folder with all in it or a file or a link itself; best effort.
fn remove_any(path: &Path) {
    match fs::symlink_metadata(path) {
        Ok(found) if found.file_type().is_dir() => {
            let _ = fs::remove_dir_all(path);
        }
        Ok(_) => {
            let _ = fs::remove_file(path);
        }
        Err(_) => {}
    }
}

/// The store: its shelves in the folder `root`, the app's local data folder's `chats`.
#[derive(Debug)]
pub struct Shelf {
    root: PathBuf,
    /// One request at a time: a value's write and a wipe never cross.
    held: Mutex<()>,
    /// What a crash left was removed in this run.
    swept: AtomicBool,
}

impl Shelf {
    /// The store in `root`, which is made only when a value is first kept.
    pub fn new(root: PathBuf) -> Self {
        Self { root, held: Mutex::new(()), swept: AtomicBool::new(false) }
    }

    /// The store in the app's local data folder `data`: its [`CHATS_STORE`].
    pub fn in_app_data(data: &Path) -> Self {
        Self::new(data.join(CHATS_STORE))
    }

    /// The folder the store lies in.
    pub fn root(&self) -> &Path {
        &self.root
    }

    fn hold(&self) -> std::sync::MutexGuard<'_, ()> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether the page may keep the shelf `shelf` here: what the page asks before it takes this computer's store as its own, so a build without
    /// the store (one from before it, which has no route) gives none, as a phone without its private folder does.
    ///
    /// # Errors
    /// `Name` for a shelf that isn't one of [`SHELVES`].
    ///
    /// What a crash or a refused removal left of a wipe or a write is removed here, once a run, where the store's folder is there already: so sealed
    /// bytes a wipe renamed away don't wait for a value kept, which a person who signed out may never make. Nothing is made.
    pub fn open(&self, shelf: &str) -> Result<(), Failed> {
        if !is_shelf(shelf) {
            return Err(Failed::Name);
        }
        let _held = self.hold();
        self.sweep(&self.root.join(shelf));
        Ok(())
    }

    /// Removes what a crash or a refused removal left (names beginning with `.`) in the store's folder and the shelf's folder `dir`, once a run and
    /// only once the store's folder is there; each only where it is a folder itself, never through a link. Best effort, and nothing is made.
    fn sweep(&self, dir: &Path) {
        if self.swept.load(Ordering::Relaxed) || !real_folder(&self.root).unwrap_or(false) {
            return;
        }
        self.swept.store(true, Ordering::Relaxed);
        for folder in [self.root.as_path(), dir] {
            if !real_folder(folder).unwrap_or(false) {
                continue;
            }
            let Ok(entries) = fs::read_dir(folder) else { continue };
            for entry in entries.filter_map(Result::ok) {
                if entry.file_name().to_string_lossy().starts_with('.') {
                    remove_any(&entry.path());
                }
            }
        }
    }

    /// The folder of `shelf` when it is there, with the store's folder, both folders themselves: `None` when either isn't there.
    fn found(&self, shelf: &str) -> Result<Option<PathBuf>, Failed> {
        let dir = self.root.join(shelf);
        Ok((real_folder(&self.root)? && real_folder(&dir)?).then_some(dir))
    }

    /// The folder of `shelf`, made the person's alone with the store's folder around it, which a Mac's Time Machine is told to leave out first; and
    /// what a crash left of a wipe or a write removed, once a run, if `open` didn't.
    fn made(&self, shelf: &str) -> Result<PathBuf, Failed> {
        private::folder(&self.root).map_err(disk)?;
        #[cfg(target_os = "macos")]
        super::backups::leave_out(&self.root).map_err(disk)?;
        let dir = self.root.join(shelf);
        private::folder(&dir).map_err(disk)?;
        self.sweep(&dir);
        Ok(dir)
    }

    /// The value of `key` on `shelf`, `None` when none is kept.
    ///
    /// # Errors
    /// `Name` for a name that isn't one; `Disk` when the disk refused or holds something there that isn't the person's own.
    pub fn get(&self, shelf: &str, key: &str) -> Result<Option<Vec<u8>>, Failed> {
        if !is_shelf(shelf) || !is_key(key) {
            return Err(Failed::Name);
        }
        let _held = self.hold();
        match self.found(shelf)? {
            Some(dir) => read_own(&dir.join(file_of(key))),
            None => Ok(None),
        }
    }

    /// Keeps `value` as `key`'s on `shelf`, in place of what was there, written whole.
    ///
    /// # Errors
    /// `Name`, `TooLarge` past [`MAX_VALUE`], or `Disk`: nothing is kept then, and what was there stays.
    pub fn set(&self, shelf: &str, key: &str, value: &[u8]) -> Result<(), Failed> {
        if !is_shelf(shelf) || !is_key(key) {
            return Err(Failed::Name);
        }
        if value.len() > MAX_VALUE {
            return Err(Failed::TooLarge);
        }
        let _held = self.hold();
        let dir = self.made(shelf)?;
        let file = file_of(key);
        let fresh = dir.join(format!(".{file}.{}.{}.new", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        private::write_whole(&fresh, &dir.join(file), value).map_err(|_| {
            let _ = fs::remove_file(&fresh);
            Failed::Disk
        })
    }

    /// Removes `key`'s value from `shelf`; one that isn't there is gone already.
    ///
    /// # Errors
    /// `Name`, or `Disk` when the disk refused.
    pub fn remove(&self, shelf: &str, key: &str) -> Result<(), Failed> {
        if !is_shelf(shelf) || !is_key(key) {
            return Err(Failed::Name);
        }
        let _held = self.hold();
        let Some(dir) = self.found(shelf)? else { return Ok(()) };
        match fs::remove_file(dir.join(file_of(key))) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(Failed::Disk),
            _ => Ok(()),
        }
    }

    /// Wipes `shelf`: its folder renamed out of the way, so nothing of it is read again, and then removed. A shelf that isn't there is wiped already.
    ///
    /// # Errors
    /// `Name`, or `Disk` when the rename was refused: then the shelf is as it was, and the page owes the wipe.
    pub fn clear(&self, shelf: &str) -> Result<(), Failed> {
        if !is_shelf(shelf) {
            return Err(Failed::Name);
        }
        let _held = self.hold();
        if !real_folder(&self.root)? {
            return Ok(());
        }
        let dir = self.root.join(shelf);
        let gone = self.root.join(format!("{WIPED}{shelf}.{}.{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        match fs::rename(&dir, &gone) {
            Ok(()) => {
                remove_any(&gone);
                Ok(())
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(Failed::Disk),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Failed, MAX_VALUE, SHELVES, Shelf, file_of, is_key, is_shelf};
    use crate::hands::testing::TempDir;

    const CHATS: &str = SHELVES[0];

    fn shelf(dir: &TempDir) -> Shelf {
        Shelf::in_app_data(dir.path())
    }

    #[test]
    fn a_key_is_a_safe_name_and_nothing_else_is() {
        for key in ["owner", "index", "s:17", "s:0", "wipe", "a-b:c-d", &"x".repeat(64)] {
            assert!(is_key(key), "{key}");
        }
        for key in [
            "",
            ":",
            "s:",
            ":1",
            "s:1:2",
            "..",
            ".",
            "../x",
            "a/b",
            "a\\b",
            "Owner",
            "OWNER",
            "s.17",
            ".hidden",
            "a b",
            "con\0",
            "é",
            "s:../../etc",
            &"x".repeat(65),
        ] {
            assert!(!is_key(key), "{key:?}");
        }
        assert!(is_shelf("sylo-chats") && !is_shelf("sylo-cache") && !is_shelf("../sylo-chats") && !is_shelf(""));
        // each key has a file of its own, never hidden and never a name Windows reserves
        assert_eq!(file_of("s:17"), "v.s.17");
        assert_eq!(file_of("con"), "v.con");
        assert_ne!(file_of("s:17"), file_of("s-17"));
    }

    #[test]
    fn values_are_kept_read_replaced_and_removed() {
        let dir = TempDir::new("chats-shelf");
        let store = shelf(&dir);
        assert_eq!(store.get(CHATS, "owner"), Ok(None));
        assert!(!store.root().exists(), "a read makes nothing");
        store.set(CHATS, "owner", b"QUJD.ZGV2").expect("kept");
        store.set(CHATS, "s:1", &[0, 255, 7]).expect("kept");
        store.set(CHATS, "s:2", b"").expect("an empty value is kept");
        assert_eq!(store.get(CHATS, "owner"), Ok(Some(b"QUJD.ZGV2".to_vec())));
        assert_eq!(store.get(CHATS, "s:1"), Ok(Some(vec![0, 255, 7])));
        assert_eq!(store.get(CHATS, "s:2"), Ok(Some(Vec::new())));
        store.set(CHATS, "s:1", &[9]).expect("replaced");
        assert_eq!(store.get(CHATS, "s:1"), Ok(Some(vec![9])));
        store.remove(CHATS, "s:1").expect("removed");
        store.remove(CHATS, "s:1").expect("removed again");
        assert_eq!(store.get(CHATS, "s:1"), Ok(None));
        // what lies on the disk: the values' files alone, nothing left beside them
        let mut names: Vec<String> = std::fs::read_dir(store.root().join(CHATS))
            .expect("listed")
            .map(|entry| entry.expect("an entry").file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names, ["v.owner", "v.s.2"]);
        assert_eq!(store.root(), dir.path().join("chats"));
    }

    #[test]
    fn a_name_that_isnt_one_is_refused_before_the_disk_is_touched() {
        let dir = TempDir::new("chats-shelf-names");
        let store = shelf(&dir);
        for (shelf, key) in [("sylo-cache", "owner"), ("../x", "owner"), (CHATS, "../owner"), (CHATS, "a/b"), (CHATS, "Owner")] {
            assert_eq!(store.set(shelf, key, b"x"), Err(Failed::Name), "{shelf} {key}");
            assert_eq!(store.get(shelf, key), Err(Failed::Name), "{shelf} {key}");
            assert_eq!(store.remove(shelf, key), Err(Failed::Name), "{shelf} {key}");
        }
        assert_eq!(store.clear("sylo-cache"), Err(Failed::Name));
        assert_eq!(store.open("sylo-cache"), Err(Failed::Name));
        assert_eq!(store.open(CHATS), Ok(()));
        assert_eq!(store.set(CHATS, "s:1", &vec![0; MAX_VALUE + 1]), Err(Failed::TooLarge));
        assert!(!store.root().exists(), "nothing was made");
        store.set(CHATS, "s:1", &vec![1; MAX_VALUE]).expect("the largest value is kept");
    }

    #[test]
    fn a_wipe_takes_the_whole_shelf_and_the_next_value_starts_afresh() {
        let dir = TempDir::new("chats-shelf-wipe");
        let store = shelf(&dir);
        store.clear(CHATS).expect("nothing to wipe is wiped");
        store.set(CHATS, "owner", b"a").expect("kept");
        store.set(CHATS, "s:1", b"b").expect("kept");
        store.clear(CHATS).expect("wiped");
        assert_eq!(store.get(CHATS, "owner"), Ok(None));
        assert_eq!(store.get(CHATS, "s:1"), Ok(None));
        let left: Vec<_> = std::fs::read_dir(store.root()).expect("listed").collect();
        assert!(left.is_empty(), "nothing is left of it: {left:?}");
        store.set(CHATS, "owner", b"c").expect("kept again");
        assert_eq!(store.get(CHATS, "owner"), Ok(Some(b"c".to_vec())));
        // what a crash left of a wipe or a write goes before the next run's first write
        std::fs::create_dir_all(store.root().join(".wiped.sylo-chats.1.1")).expect("a crash's leftover");
        std::fs::write(store.root().join(CHATS).join(".v.s.3.1.1.new"), b"half").expect("a crash's leftover");
        let next = shelf(&dir);
        next.set(CHATS, "s:4", b"d").expect("kept");
        assert!(!next.root().join(".wiped.sylo-chats.1.1").exists() && !next.root().join(CHATS).join(".v.s.3.1.1.new").exists());
    }

    #[test]
    fn what_a_wipe_left_goes_at_the_next_runs_first_open_with_no_value_kept_and_nothing_is_made() {
        let dir = TempDir::new("chats-shelf-open-sweeps");
        let store = shelf(&dir);
        store.set(CHATS, "owner", b"a").expect("kept");
        // a wipe whose removal was refused (a file held open, say), and a write a crash cut short
        std::fs::create_dir_all(store.root().join(".wiped.sylo-chats.7.1")).expect("a refused removal's leftover");
        std::fs::write(store.root().join(".wiped.sylo-chats.7.1").join("v.s.1"), b"sealed").expect("its value");
        std::fs::write(store.root().join(CHATS).join(".v.s.2.7.2.new"), b"half").expect("a crash's leftover");
        let next = shelf(&dir);
        next.open(CHATS).expect("opened");
        assert!(!next.root().join(".wiped.sylo-chats.7.1").exists(), "the sealed bytes a wipe renamed away are gone");
        assert!(!next.root().join(CHATS).join(".v.s.2.7.2.new").exists());
        assert_eq!(next.get(CHATS, "owner"), Ok(Some(b"a".to_vec())), "what is kept stays");
        // once a run: a later open removes nothing, as a write under way could be one
        std::fs::write(next.root().join(CHATS).join(".v.s.3.7.3.new"), b"under way").expect("a write's own file");
        next.open(CHATS).expect("opened");
        assert!(next.root().join(CHATS).join(".v.s.3.7.3.new").exists());
        // a store whose folder isn't there gets none made by an open, nor by a refused name
        let fresh = Shelf::new(dir.path().join("none-yet"));
        fresh.open(CHATS).expect("opened");
        assert_eq!(fresh.open("sylo-cache"), Err(Failed::Name));
        assert!(!fresh.root().exists());
    }

    #[cfg(unix)]
    #[test]
    fn an_open_sweeps_no_folder_through_a_link() {
        let dir = TempDir::new("chats-shelf-open-link");
        let elsewhere = dir.path().join("elsewhere");
        std::fs::create_dir_all(&elsewhere).expect("made");
        std::fs::write(elsewhere.join(".keep"), b"theirs").expect("written");
        let root = dir.path().join("store");
        std::fs::create_dir_all(&root).expect("made");
        std::os::unix::fs::symlink(&elsewhere, root.join(CHATS)).expect("linked");
        Shelf::new(root.clone()).open(CHATS).expect("opened");
        assert!(elsewhere.join(".keep").exists(), "nothing behind the link is touched");
        // the same with the store's folder itself a link
        let linked = dir.path().join("linked-store");
        std::os::unix::fs::symlink(&elsewhere, &linked).expect("linked");
        Shelf::new(linked).open(CHATS).expect("opened");
        assert!(elsewhere.join(".keep").exists());
    }

    #[cfg(unix)]
    #[test]
    fn the_store_is_the_persons_alone_and_reads_no_link_or_open_file() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = TempDir::new("chats-shelf-mode");
        let store = shelf(&dir);
        store.set(CHATS, "owner", b"a").expect("kept");
        let mode = |path: &std::path::Path| std::fs::metadata(path).expect("there").permissions().mode() & 0o777;
        assert_eq!(mode(store.root()), 0o700);
        assert_eq!(mode(&store.root().join(CHATS)), 0o700);
        assert_eq!(mode(&store.root().join(CHATS).join("v.owner")), 0o600);
        // a file opened to others is not taken for the shelf's, nor is a link to a file elsewhere
        std::fs::set_permissions(store.root().join(CHATS).join("v.owner"), std::fs::Permissions::from_mode(0o644)).expect("opened up");
        assert_eq!(store.get(CHATS, "owner"), Err(Failed::Disk));
        dir.write("elsewhere", "someone else's");
        std::os::unix::fs::symlink(dir.path().join("elsewhere"), store.root().join(CHATS).join("v.index")).expect("a link");
        assert_eq!(store.get(CHATS, "index"), Err(Failed::Disk));
        // a shelf's folder that is a link is no shelf, and a wipe takes the link, never what it points to
        std::fs::remove_dir_all(store.root().join(CHATS)).expect("removed");
        std::fs::create_dir_all(dir.path().join("other")).expect("a folder");
        dir.write("other/v.owner", "not the shelf's");
        std::os::unix::fs::symlink(dir.path().join("other"), store.root().join(CHATS)).expect("a link");
        assert_eq!(store.get(CHATS, "owner"), Err(Failed::Disk));
        assert_eq!(store.remove(CHATS, "owner"), Err(Failed::Disk));
        assert_eq!(store.set(CHATS, "owner", b"x"), Err(Failed::Disk));
        store.clear(CHATS).expect("wiped");
        assert_eq!(std::fs::read_to_string(dir.path().join("other/v.owner")).expect("kept"), "not the shelf's");
    }

    // Time Machine is told to leave the store out before any value is kept in it (the chats spec, rule 54.1).
    #[cfg(target_os = "macos")]
    #[test]
    fn on_a_mac_time_machine_leaves_the_store_out() {
        let dir = TempDir::new("chats-shelf-backups");
        let store = shelf(&dir);
        store.set(CHATS, "owner", b"a").expect("kept");
        assert!(super::super::backups::left_out(store.root()), "the store's folder is marked");
        assert!(!super::super::backups::left_out(dir.path()), "and nothing above it");
    }
}
