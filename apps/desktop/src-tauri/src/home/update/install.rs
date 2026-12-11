//! Putting a staged build in place on a Mac that hosts, and taking it back, with the runtime stopped:
//!
//! - **The runtime's storage is copied first** (`snapshot`): `do/` cloned with `clonefile`, which on APFS shares every block until one is
//!   written, so it is instant and costs no space. The new runtime's own start-up migrations then run on `do/` alone; going back puts the copy
//!   back, so the old runtime never opens storage a newer one changed.
//! - **The bundles swap in one step** (`swap`, `renamex_np` with `RENAME_SWAP`): the installed path never holds nothing, and the replaced
//!   bundle lands where the staged one was, in the agent's own 0700 folder, which only the agent writes.
//! - **Where the agent can replace the app** (`writable`): the bundle and the folder it sits in are the person's to change. An app an
//!   administrator put where the person can't write is never installed by the agent: the window's Restart does it, as on any other Mac.

#![allow(unsafe_code)]

use std::ffi::CString;
use std::fs;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::Path;

fn c_path(path: &Path) -> io::Result<CString> {
    CString::new(path.as_os_str().as_bytes()).map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a path with a NUL"))
}

/// `CLONE_NOFOLLOW`: a link at the source is cloned as a link, never followed.
const CLONE_NOFOLLOW: u32 = 0x0001;

/// Clones `objects` to `into` (removing what was there): the runtime's storage as it is now, block for block.
pub fn snapshot(objects: &Path, into: &Path) -> io::Result<()> {
    if fs::symlink_metadata(into).is_ok() {
        fs::remove_dir_all(into)?;
    }
    let (from, to) = (c_path(objects)?, c_path(into)?);
    // SAFETY: both are NUL-terminated paths that outlive the call, which only reads them.
    if unsafe { libc::clonefile(from.as_ptr(), to.as_ptr(), CLONE_NOFOLLOW) } == 0 { Ok(()) } else { Err(io::Error::last_os_error()) }
}

/// Puts the copy at `snapshot` back as `objects`: what the newer runtime left is set aside and removed once the copy is in place.
pub fn restore(objects: &Path, snapshot: &Path) -> io::Result<()> {
    let aside = objects.with_file_name("do.replaced");
    if fs::symlink_metadata(&aside).is_ok() {
        fs::remove_dir_all(&aside)?;
    }
    fs::rename(objects, &aside)?;
    if let Err(error) = fs::rename(snapshot, objects) {
        let _ = fs::rename(&aside, objects);
        return Err(error);
    }
    fs::remove_dir_all(&aside)
}

/// Exchanges what is at `one` and at `other`, both bundles on one volume, in one step.
pub fn swap(one: &Path, other: &Path) -> io::Result<()> {
    let (one, other) = (c_path(one)?, c_path(other)?);
    // SAFETY: both are NUL-terminated paths that outlive the call, which only reads them.
    if unsafe { libc::renamex_np(one.as_ptr(), other.as_ptr(), libc::RENAME_SWAP) } == 0 { Ok(()) } else { Err(io::Error::last_os_error()) }
}

/// Whether this person may write `path`.
fn may_write(path: &Path) -> bool {
    c_path(path).is_ok_and(|path| {
        // SAFETY: a NUL-terminated path that outlives the call.
        unsafe { libc::access(path.as_ptr(), libc::W_OK) == 0 }
    })
}

/// Whether the agent can replace the bundle at `bundle`: a real folder, not a link, that the person may change, in a folder they may write.
pub fn writable(bundle: &Path) -> bool {
    let is_folder = fs::symlink_metadata(bundle).is_ok_and(|found| found.file_type().is_dir());
    is_folder && may_write(bundle) && bundle.parent().is_some_and(may_write)
}

/// Whether `one` and `other` are on the same volume: a swap and a rename only work within one.
pub fn same_volume(one: &Path, other: &Path) -> bool {
    match (fs::metadata(one), fs::metadata(other)) {
        (Ok(one), Ok(other)) => one.dev() == other.dev(),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::{restore, same_volume, snapshot, swap, writable};
    use crate::hands::testing::TempDir;

    #[test]
    fn a_snapshot_is_put_back_whole_and_what_the_newer_runtime_wrote_goes() {
        let dir = TempDir::new("update-snapshot");
        let objects = dir.path().join("do");
        fs::create_dir_all(objects.join("inner")).expect("the storage");
        fs::write(objects.join("inner/db.sqlite"), b"old rows").expect("a row");
        let copy = dir.path().join("snapshot");
        snapshot(&objects, &copy).expect("cloned");
        // The newer runtime migrates its storage.
        fs::write(objects.join("inner/db.sqlite"), b"migrated rows").expect("migrated");
        fs::write(objects.join("new-table"), b"x").expect("a new file");
        assert_eq!(fs::read(copy.join("inner/db.sqlite")).expect("the copy"), b"old rows", "the copy kept the old storage");
        restore(&objects, &copy).expect("put back");
        assert_eq!(fs::read(objects.join("inner/db.sqlite")).expect("restored"), b"old rows");
        assert!(!objects.join("new-table").exists());
        assert!(!copy.exists() && !dir.path().join("do.replaced").exists(), "nothing left beside it");
    }

    #[test]
    fn bundles_swap_in_one_step_and_back() {
        let dir = TempDir::new("update-swap");
        let (installed, staged) = (dir.path().join("Sylo.app"), dir.path().join("staged.app"));
        fs::create_dir(&installed).expect("installed");
        fs::write(installed.join("version"), "old").expect("old");
        fs::create_dir(&staged).expect("staged");
        fs::write(staged.join("version"), "new").expect("new");
        swap(&staged, &installed).expect("swapped");
        assert_eq!(fs::read_to_string(installed.join("version")).expect("in place"), "new");
        assert_eq!(fs::read_to_string(staged.join("version")).expect("kept"), "old", "the replaced bundle waits where the staged one was");
        swap(&staged, &installed).expect("swapped back");
        assert_eq!(fs::read_to_string(installed.join("version")).expect("back"), "old");
        assert!(same_volume(&installed, &staged));
    }

    #[test]
    fn only_a_folder_the_person_may_change_is_writable() {
        let dir = TempDir::new("update-writable");
        let bundle = dir.path().join("Sylo.app");
        fs::create_dir(&bundle).expect("a bundle");
        assert!(writable(&bundle));
        assert!(!writable(&dir.path().join("missing.app")));
        std::os::unix::fs::symlink(&bundle, dir.path().join("link.app")).expect("a link");
        assert!(!writable(&dir.path().join("link.app")), "a link is never replaced");
        assert!(!writable(std::path::Path::new("/System/Applications/Calculator.app")), "the system's own");
    }
}
