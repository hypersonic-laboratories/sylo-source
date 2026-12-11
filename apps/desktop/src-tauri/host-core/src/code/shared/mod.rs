//! The folder a person's Mac keeps for the sessions that more than one program of Sylo can reach (the device-host spec, rule 124): the writer lease
//! (`lease`). It is one folder per Claude settings folder, outside either app's own, because
//! Sylo RS, its dev build and this app all write the one `~/.claude`.
//!
//! ```text
//! <root>/<cfg>/hosts/<host>.json     one per running program: who serves its endpoint (`endpoint`)
//! /tmp/sylo-<uid>/<cfg>-<host>.sock  that endpoint, a unix socket (a short path: `socket_dir`)
//! <root>/<cfg>/s/<session>.lock       the writer lease (`lease`), empty
//! <root>/<cfg>/s/<session>.json       the session's record (`index`): its owner, its folder and the name either program gave it
//! ```
//!
//! `<cfg>` is the first 16 hex characters of the SHA-256 of the settings folder's canonical path. Every name that reaches a path is a session id
//! (`ops::is_session`) or a fixed word, so no call names a place outside it.

// The folder's files are private to the person by Unix modes and its endpoint is a unix socket, so only the title rules (no files) and the names exist on Windows.
#[cfg(unix)]
pub mod endpoint;
#[cfg(unix)]
pub mod index;
#[cfg(unix)]
pub mod lease;
#[cfg(unix)]
mod peer;
pub mod title;

#[cfg(unix)]
use std::fs::{self, DirBuilder, File, OpenOptions};
#[cfg(unix)]
use std::io;
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

#[cfg(unix)]
use super::sha256;

/// Where the folder is: macOS keeps it in the person's Application Support, elsewhere in the state folder of the XDG layout.
pub fn root(home: &Path) -> PathBuf {
    if cfg!(target_os = "macos") {
        home.join("Library").join("Application Support").join("Sylo").join("shared-sessions")
    } else {
        let state =
            std::env::var_os("XDG_STATE_HOME").map(PathBuf::from).filter(|path| path.is_absolute()).unwrap_or_else(|| home.join(".local").join("state"));
        state.join("sylo").join("shared-sessions")
    }
}

/// The settings folder's own place under the root: the first 16 hex characters of the SHA-256 of its canonical path, so a `CLAUDE_CONFIG_DIR` has a folder of its own.
#[cfg(unix)]
pub fn cfg_name(config: &Path) -> String {
    let canonical = fs::canonicalize(config).unwrap_or_else(|_| config.to_path_buf());
    let digest = sha256::hex(canonical.to_string_lossy().as_bytes());
    digest.chars().take(16).collect()
}

/// The `s` folder of one settings folder, made private to the person (0700, each level) when it is not there, and refused when it is a link, is not the
/// person's own or is open to anyone else.
#[cfg(unix)]
pub(crate) fn sessions_dir(root: &Path, config: &Path) -> io::Result<PathBuf> {
    sessions_dir_in(root, config, true)
}

/// The same place for a read: nothing is made, and a folder that is not there is `NotFound`.
#[cfg(unix)]
pub(crate) fn sessions_dir_in(root: &Path, config: &Path, create: bool) -> io::Result<PathBuf> {
    leaf_dir_in(root, config, "s", create)
}

/// The `hosts` folder of one settings folder, kept as private as the sessions' (it holds each running program's endpoint and its record).
#[cfg(unix)]
pub(crate) fn hosts_dir_in(root: &Path, config: &Path, create: bool) -> io::Result<PathBuf> {
    leaf_dir_in(root, config, "hosts", create)
}

#[cfg(unix)]
fn leaf_dir_in(root: &Path, config: &Path, leaf: &str, create: bool) -> io::Result<PathBuf> {
    let owner = fs::metadata(root.parent().unwrap_or(root)).ok();
    let place = root.join(cfg_name(config)).join(leaf);
    let mut walk = root.to_path_buf();
    let rest = place.strip_prefix(root).map_err(|_| io::Error::other("outside"))?;
    private_dir(&walk, owner.as_ref(), create)?;
    for part in rest.components() {
        walk.push(part);
        private_dir(&walk, owner.as_ref(), create)?;
    }
    Ok(place)
}

/// The person's own folder for endpoint sockets, `/tmp/sylo-<uid>`, made 0700 and refused when it is a link, not the person's or open to anyone else. A socket's path holds 103 bytes on
/// macOS and the index folder's own path (the home, Application Support, the settings key, `hosts`) passes it for a longer user name, so the socket sits here and its host's record
/// names it. Sylo RS builds the same path.
#[cfg(unix)]
pub(crate) fn socket_dir(create: bool) -> io::Result<PathBuf> {
    let dir = PathBuf::from(format!("/tmp/sylo-{}", super::shared::peer::uid()));
    match fs::symlink_metadata(&dir) {
        Ok(_) => {}
        Err(error) if create && error.kind() == io::ErrorKind::NotFound => match DirBuilder::new().mode(0o700).create(&dir) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        },
        Err(error) => return Err(error),
    }
    let found = fs::symlink_metadata(&dir)?;
    if !found.is_dir() || found.file_type().is_symlink() || found.uid() != super::shared::peer::uid() || found.permissions().mode() & 0o077 != 0 {
        return Err(io::Error::other("not private"));
    }
    Ok(dir)
}

/// Where `host`'s endpoint listens for one settings folder: the settings key and the host word, in [`socket_dir`].
#[cfg(unix)]
pub fn socket_path(config: &Path, host: &str) -> PathBuf {
    Path::new(&format!("/tmp/sylo-{}", super::shared::peer::uid())).join(format!("{}-{host}.sock", cfg_name(config)))
}

/// This program's word in the folder: `remote`, or `remote-dev` for a development build, as Sylo RS has `rs` and `rs-dev`.
pub fn host_word() -> &'static str {
    if cfg!(debug_assertions) { "remote-dev" } else { "remote" }
}

#[cfg(unix)]
fn private_dir(path: &Path, parent_owner: Option<&fs::Metadata>, create: bool) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(_) => {}
        Err(error) if create && error.kind() == io::ErrorKind::NotFound => {
            if let Some(up) = path.parent() {
                fs::create_dir_all(up)?;
            }
            match DirBuilder::new().mode(0o700).create(path) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
        Err(error) => return Err(error),
    }
    let found = fs::symlink_metadata(path)?;
    // A link, a file, a folder of someone else's or one anyone else can enter is not the place.
    let mine = parent_owner.is_none_or(|parent| parent.uid() == found.uid());
    if !found.is_dir() || found.file_type().is_symlink() || !mine || found.permissions().mode() & 0o077 != 0 {
        return Err(io::Error::other("not private"));
    }
    Ok(())
}

/// A file of the folder opened as the person's own, 0600, and refused when it is a link or open to anyone else. `create` makes it when it is not there.
#[cfg(unix)]
pub(crate) fn open_private(path: &Path, create: bool, write: bool) -> io::Result<File> {
    let file = OpenOptions::new().read(true).write(write || create).create(create).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(path)?;
    let found = file.metadata()?;
    if !found.is_file() || found.permissions().mode() & 0o077 != 0 {
        return Err(io::Error::other("not private"));
    }
    Ok(file)
}
