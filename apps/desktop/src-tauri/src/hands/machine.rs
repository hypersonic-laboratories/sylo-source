//! Which computer this is (client protocol rule 825): an id the Mac's app and the Sylo extension in Chrome both say, so a client shows
//! the Mac and its browsers as one computer. It is per account, never one id for the computer: the same Mac under two people's Sylos
//! carries two unrelated ids, so no id joins one person's hosts to another's.
//!
//! An account's id is 16 random bytes made by the app when it links, and kept in a file named for the account (the lowercase hex of its
//! bytes, so a disk that folds case never takes two accounts for one), in a folder of the host's own (mode 0700, under the home folder's
//! Library, so no op reads it). The browser's native host only reads: it makes none, so an extension can fill the folder with nothing. The
//! file is made whole and put in place only when none is there. The id is not content, but it identifies a
//! computer: it is never logged, and the folder holds ids for a few accounts at most.

use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::b64u;

/// The folder the ids are kept in, inside the host's own folder.
pub const DIR: &str = "machine";
/// The bytes of an id: 16, as a host's id is.
const ID_BYTES: usize = 16;
/// The accounts whose ids are kept at most, far more than anyone signs in with on one computer.
const MAX_ACCOUNTS: usize = 16;
// An id's file holds 22 characters.
const MAX_FILE: u64 = 64;

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

/// Whether `text` is an account as a link or a browser's pairing names it: base64url of 32 bytes, in the one text that encodes them.
pub fn is_account(text: &str) -> bool {
    b64u::decode(text).is_ok_and(|bytes| bytes.len() == 32)
}

/// The ids kept in a folder.
pub struct Machines {
    dir: PathBuf,
}

impl Machines {
    pub const fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    /// The id for `account`, made from `random`'s bytes when none is kept yet. `None` for a text that isn't an account, when `random` has
    /// no bytes to give or gives bytes all of one value, when the folder holds ids for the most accounts already, or when the folder can't
    /// be written: the host then says no machine, as it did before the id existed.
    pub fn id_for(&self, account: &str, random: impl FnOnce(&mut [u8]) -> bool) -> Option<String> {
        if !is_account(account) {
            return None;
        }
        let path = self.path_of(account)?;
        if let Some(id) = read(&path) {
            return Some(id);
        }
        if self.kept() >= MAX_ACCOUNTS && !path.exists() {
            return None;
        }
        let mut bytes = [0_u8; ID_BYTES];
        if !random(&mut bytes) || bytes.iter().all(|byte| *byte == bytes[0]) {
            return None;
        }
        let id = b64u::encode(&bytes);
        self.put(&path, &id).ok()?;
        // Whoever put one first wins, this call or another process's: read what is kept.
        read(&path)
    }

    /// The id kept for `account`, if one is: nothing is made. What the browser's native host asks.
    pub fn existing(&self, account: &str) -> Option<String> {
        read(&self.path_of(account)?)
    }

    // The file for an account: its bytes in lowercase hex, which no disk folds into another account's.
    fn path_of(&self, account: &str) -> Option<PathBuf> {
        let bytes = b64u::decode(account).ok().filter(|bytes| bytes.len() == 32)?;
        Some(self.dir.join(bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>()))
    }

    // How many accounts hold an id.
    fn kept(&self) -> usize {
        fs::read_dir(&self.dir).map_or(0, |entries| {
            entries.filter_map(Result::ok).filter(|entry| entry.file_name().to_string_lossy().len() == 64 && entry.path().is_file()).count()
        })
    }

    // Puts `id` at `path` whole, or leaves what is there: a file that holds an id is never replaced, and one that doesn't is.
    fn put(&self, path: &Path, id: &str) -> io::Result<()> {
        let mut folder = fs::DirBuilder::new();
        folder.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut folder, 0o700);
        folder.create(&self.dir)?;
        let temp = self.dir.join(format!(".{}.{}.tmp", std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed)));
        let written = (|| {
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
            let mut file = options.open(&temp)?;
            file.write_all(id.as_bytes())?;
            file.sync_all()?;
            // A link fails when a file is there already, which is how two writers at once leave one id.
            match fs::hard_link(&temp, path) {
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists && read(path).is_none() => fs::rename(&temp, path),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
                other => other,
            }
        })();
        let _ = fs::remove_file(&temp);
        written
    }
}

// The id a file holds, or `None` for no file or anything but an id: 16 bytes in the one text that encodes them.
fn read(path: &Path) -> Option<String> {
    let mut text = String::new();
    fs::File::open(path).ok()?.take(MAX_FILE + 1).read_to_string(&mut text).ok()?;
    (text.len() as u64 <= MAX_FILE && b64u::decode(&text).is_ok_and(|bytes| bytes.len() == ID_BYTES)).then_some(text)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::{Machines, is_account};
    use crate::hands::b64u;
    use crate::hands::testing::TempDir;

    fn account(byte: u8) -> String {
        b64u::encode(&[byte; 32])
    }

    // The file kept for account(byte).
    fn file(byte: u8) -> String {
        format!("{byte:02x}").repeat(32)
    }

    fn bytes(seed: u8) -> impl FnOnce(&mut [u8]) -> bool {
        move |out: &mut [u8]| {
            for (at, byte) in out.iter_mut().enumerate() {
                *byte = seed.wrapping_add(at as u8);
            }
            true
        }
    }

    #[test]
    fn an_account_is_32_bytes_in_the_one_text_that_encodes_them() {
        assert!(is_account(&account(1)));
        for text in ["", "AAAA", "../etc/passwd", &format!("{}=", account(1)), &"A".repeat(44), &account(1)[..42]] {
            assert!(!is_account(text), "{text}");
        }
    }

    #[test]
    fn an_id_is_made_once_and_kept() {
        let dir = TempDir::new("machine-kept");
        let machines = Machines::new(dir.path().join("machine"));
        let first = machines.id_for(&account(1), bytes(10)).expect("an id");
        assert_eq!(b64u::decode(&first).map(|bytes| bytes.len()), Ok(16));
        // Asked again, by this or another process, the id is the one kept; the random bytes aren't even asked for.
        assert_eq!(machines.id_for(&account(1), |_| panic!("no new id")).as_deref(), Some(first.as_str()));
        assert_eq!(Machines::new(dir.path().join("machine")).id_for(&account(1), bytes(99)).as_deref(), Some(first.as_str()));
    }

    #[test]
    fn two_accounts_on_one_computer_have_unrelated_ids() {
        let dir = TempDir::new("machine-two");
        let machines = Machines::new(dir.path().join("machine"));
        let one = machines.id_for(&account(1), bytes(10)).expect("an id");
        let two = machines.id_for(&account(2), bytes(50)).expect("an id");
        assert_ne!(one, two);
    }

    #[test]
    fn no_id_without_an_account_or_randomness() {
        let dir = TempDir::new("machine-none");
        let machines = Machines::new(dir.path().join("machine"));
        assert_eq!(machines.id_for("not-an-account", bytes(1)), None);
        assert_eq!(machines.id_for(&account(1), |_| false), None);
        assert_eq!(
            machines.id_for(&account(1), |out| {
                out.fill(7);
                true
            }),
            None
        );
        assert!(!dir.path().join("machine").join(file(1)).exists());
    }

    #[test]
    fn a_file_that_is_not_an_id_is_replaced() {
        let dir = TempDir::new("machine-bad");
        let folder = dir.path().join("machine");
        fs::create_dir_all(&folder).expect("a folder");
        for bad in ["", "short", "AAAAAAAAAAAAAAAAAAAAAAAAAAAA", "../../x"] {
            fs::write(folder.join(file(1)), bad).expect("a file");
            let machines = Machines::new(folder.clone());
            let id = machines.id_for(&account(1), bytes(3)).expect("an id");
            assert_eq!(b64u::decode(&id).map(|bytes| bytes.len()), Ok(16), "{bad}");
            assert_eq!(fs::read_to_string(folder.join(file(1))).expect("kept"), id);
        }
    }

    #[test]
    fn the_folder_keeps_ids_for_a_few_accounts_only() {
        let dir = TempDir::new("machine-cap");
        let machines = Machines::new(dir.path().join("machine"));
        for at in 0..16 {
            assert!(machines.id_for(&account(at), bytes(at)).is_some());
        }
        assert_eq!(machines.id_for(&account(200), bytes(1)), None);
        // An account that has one still gets it.
        assert!(machines.id_for(&account(3), |_| panic!("kept")).is_some());
        let left: Vec<_> = fs::read_dir(dir.path().join("machine")).expect("a folder").filter_map(Result::ok).collect();
        assert_eq!(left.len(), 16, "no temporary file is left");
    }

    #[cfg(unix)]
    #[test]
    fn the_folder_and_files_are_the_persons_alone() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new("machine-mode");
        let folder = dir.path().join("machine");
        Machines::new(folder.clone()).id_for(&account(1), bytes(1)).expect("an id");
        assert_eq!(fs::metadata(&folder).expect("folder").permissions().mode() & 0o777, 0o700);
        assert_eq!(fs::metadata(folder.join(file(1))).expect("file").permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn several_askers_at_once_end_with_one_id() {
        let dir = TempDir::new("machine-race");
        let folder = dir.path().join("machine");
        let ids: Vec<String> = std::thread::scope(|scope| {
            let asks: Vec<_> = (0..8_u8)
                .map(|at| {
                    let folder = folder.clone();
                    scope.spawn(move || Machines::new(folder).id_for(&account(1), bytes(at.wrapping_mul(20))).expect("an id"))
                })
                .collect();
            asks.into_iter().map(|ask| ask.join().expect("an asker")).collect()
        });
        assert!(ids.iter().all(|id| *id == ids[0]), "{ids:?}");
    }
}
