//! macOS's and Linux's side of `private`: modes, the owner's uid, `O_NOFOLLOW` and `flock`.

use std::fs::{self, File, OpenOptions};
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::Path;

use super::Found;

/// Makes `folder` (its parents as the system makes them) 0700, or checks the one there: a folder, not a link, owned by this person, and
/// set back to 0700 if anyone else could reach it.
///
/// # Errors
/// The system's, or `PermissionDenied` for something that isn't a folder of this person's own.
pub fn folder(folder: &Path) -> io::Result<()> {
    if let Some(parent) = folder.parent() {
        fs::create_dir_all(parent)?;
    }
    match fs::DirBuilder::new().mode(0o700).create(folder) {
        Err(error) if error.kind() != io::ErrorKind::AlreadyExists => return Err(error),
        _ => {}
    }
    let found = fs::symlink_metadata(folder)?;
    if !found.file_type().is_dir() || found.uid() != own_uid() {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "not a folder of this person's own"));
    }
    if found.mode() & 0o777 != 0o700 {
        fs::set_permissions(folder, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// This process's effective user.
#[allow(unsafe_code)]
pub fn own_uid() -> u32 {
    // SAFETY: geteuid takes nothing and cannot fail.
    unsafe { libc::geteuid() }
}

/// What `path` is, for the user `uid`.
fn look_as(path: &Path, uid: u32) -> io::Result<Found> {
    let found = fs::symlink_metadata(path)?;
    Ok(Found { file: found.file_type().is_file(), own: found.uid() == uid, private: found.mode() & 0o077 == 0, len: found.len() })
}

/// What `path` is, a link itself rather than what it points at.
///
/// # Errors
/// The system's, when it can't say.
pub fn look(path: &Path) -> io::Result<Found> {
    look_as(path, own_uid())
}

/// A new 0600 file at `path`, refusing anything already there, a link included.
///
/// # Errors
/// The system's.
pub fn new_file(path: &Path) -> io::Result<File> {
    OpenOptions::new().write(true).create_new(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(path)
}

/// The file at `path`, made 0600 if missing, written at its end.
///
/// # Errors
/// The system's.
pub fn append_file(path: &Path) -> io::Result<File> {
    OpenOptions::new().append(true).create(true).mode(0o600).open(path)
}

/// The file at `path`, to read, never through a link.
///
/// # Errors
/// The system's.
pub fn read_file(path: &Path) -> io::Result<File> {
    OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW).open(path)
}

/// Renames `fresh` over `path`.
///
/// # Errors
/// The system's.
pub fn replace(fresh: &Path, path: &Path) -> io::Result<()> {
    fs::rename(fresh, path)
}

/// An exclusive lock, held until this is dropped.
#[derive(Debug)]
pub struct Lock {
    held: File,
}

impl Lock {
    /// A second handle on the locked file, to look at from elsewhere. It holds no lock of its own: dropping this `Lock` still lets go.
    ///
    /// # Errors
    /// The system's.
    pub fn handle(&self) -> io::Result<File> {
        self.held.try_clone()
    }
}

impl Drop for Lock {
    #[allow(unsafe_code)]
    fn drop(&mut self) {
        // SAFETY: the lock this value took on its own descriptor, which closing would also let go.
        unsafe { libc::flock(self.held.as_raw_fd(), libc::LOCK_UN) };
    }
}

/// The 0600 file a lock is taken on, never through a link.
fn lock_file(path: &Path) -> io::Result<File> {
    OpenOptions::new().read(true).write(true).create(true).truncate(false).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(path)
}

/// Takes the lock on the 0600 file at `path`, never through a link, with no wait: `None` when another holds it or it can't be taken.
#[allow(unsafe_code)]
pub fn lock(path: &Path) -> Option<Lock> {
    let file = lock_file(path).ok()?;
    // SAFETY: an advisory lock on a descriptor this process just opened; it goes with the descriptor.
    (unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0).then_some(Lock { held: file })
}

/// Waits for the lock on the 0600 file at `path`, never through a link, on a descriptor of its own: another descriptor, in this process or another, holds it
/// until that one lets it go.
///
/// # Errors
/// The system's.
#[allow(unsafe_code)]
pub fn wait_for_lock(path: &Path) -> io::Result<Lock> {
    let file = lock_file(path)?;
    loop {
        // SAFETY: an advisory lock on a descriptor this function just opened; it goes with the descriptor.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) } == 0 {
            return Ok(Lock { held: file });
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use std::path::Path;

    use super::{Found, look_as, own_uid};

    pub(in crate::home::private) fn look_as_someone_else(path: &Path) -> Found {
        look_as(path, own_uid().wrapping_add(1)).expect("there")
    }
}
