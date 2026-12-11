//! The two things the files ops need from macOS itself: moving an item to the Trash, which Finder's own Put Back can undo, and a rename that
//! never takes the place of an item that is there. Nothing here deletes: the Trash is the system's, and emptying it is the person's.

#![allow(unsafe_code)]

use std::ffi::CString;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

use objc2::rc::autoreleasepool;
use objc2_foundation::{NSFileManager, NSString, NSURL};

/// Moves the item at `path` to the Trash of its disk (`-[NSFileManager trashItemAtURL:resultingItemURL:error:]`). A disk with no Trash
/// fails, and nothing else is done instead.
pub fn trash(path: &str) -> bool {
    autoreleasepool(|_| {
        let url = NSURL::fileURLWithPath(&NSString::from_str(path));
        NSFileManager::defaultManager().trashItemAtURL_resultingItemURL_error(&url, None).is_ok()
    })
}

/// Renames `from` to `to` only if nothing is at `to` (`renamex_np` with `RENAME_EXCL`): `AlreadyExists` when something is, and the
/// system's own error when the disk can't rename that way.
pub fn rename_exclusive(from: &Path, to: &Path) -> io::Result<()> {
    let from = CString::new(from.as_os_str().as_bytes()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    let to = CString::new(to.as_os_str().as_bytes()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    // SAFETY: both are NUL-terminated strings that outlive the call; renamex_np reads them and keeps nothing.
    let renamed = unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) };
    if renamed == 0 { Ok(()) } else { Err(io::Error::last_os_error()) }
}

/// Exchanges two folders in one step (`renamex_np` with `RENAME_SWAP`), so a name is never without its folder: the system's own error when the
/// disk can't swap, and neither folder changed.
pub fn rename_swap(one: &Path, other: &Path) -> io::Result<()> {
    let one = CString::new(one.as_os_str().as_bytes()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    let other = CString::new(other.as_os_str().as_bytes()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    // SAFETY: both are NUL-terminated strings that outlive the call; renamex_np reads them and keeps nothing.
    let swapped = unsafe { libc::renamex_np(one.as_ptr(), other.as_ptr(), libc::RENAME_SWAP) };
    if swapped == 0 { Ok(()) } else { Err(io::Error::last_os_error()) }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::io;

    use super::{rename_exclusive, rename_swap};
    use crate::hands::testing::TempDir;

    #[test]
    fn an_exclusive_rename_never_replaces() {
        let dir = TempDir::new("rename-exclusive");
        dir.write("a.txt", "a");
        dir.write("b.txt", "b");
        let error = rename_exclusive(&dir.path().join("a.txt"), &dir.path().join("b.txt")).expect_err("b.txt is there");
        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read_to_string(dir.path().join("b.txt")).expect("b"), "b", "nothing replaced");
        rename_exclusive(&dir.path().join("a.txt"), &dir.path().join("c.txt")).expect("a free name");
        assert_eq!(fs::read_to_string(dir.path().join("c.txt")).expect("c"), "a");
        assert!(!dir.path().join("a.txt").exists());
    }

    #[test]
    fn a_swap_exchanges_two_folders_whole() {
        let dir = TempDir::new("rename-swap");
        fs::create_dir(dir.path().join("a")).expect("a");
        fs::create_dir(dir.path().join("b")).expect("b");
        fs::write(dir.path().join("a").join("one.txt"), "a").expect("a file");
        fs::write(dir.path().join("b").join("two.txt"), "b").expect("b file");
        rename_swap(&dir.path().join("a"), &dir.path().join("b")).expect("swapped");
        assert_eq!(fs::read_to_string(dir.path().join("a").join("two.txt")).expect("two"), "b");
        assert_eq!(fs::read_to_string(dir.path().join("b").join("one.txt")).expect("one"), "a");
        assert!(rename_swap(&dir.path().join("a"), &dir.path().join("missing")).is_err(), "nothing to swap with");
    }
}
