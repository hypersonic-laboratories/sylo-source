//! The keys' own folder: files read and written by the person's account alone (the folder mode 0700, each file 0600 where the system has
//! modes), each written whole and renamed into place, so a crash leaves the old file or the new one. Errors say only their kind, never a path.

use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use zeroize::Zeroizing;

use super::Refusal;

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

/// An I/O error as a content-free code: its kind, never its message, which may name a path.
pub fn kind_code(error: &io::Error) -> String {
    format!("{:?}", error.kind())
}

/// Makes `dir` if it isn't there, and makes it the person's alone.
pub fn folder(dir: &Path) -> Result<(), Refusal> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(dir).map_err(|error| Refusal::failed(format!("folder:{}", kind_code(&error))))?;
    // A folder made before, or by something else, is made the person's alone before a key goes in it.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).map_err(|error| Refusal::failed(format!("folder_mode:{}", kind_code(&error))))?;
    }
    Ok(())
}

/// Writes `bytes` to `name` in `dir` whole: a new file (mode 0600) put on the disk and renamed over the old.
pub fn write(dir: &Path, name: &str, bytes: &[u8]) -> Result<(), Refusal> {
    folder(dir)?;
    let path = dir.join(name);
    let temp = dir.join(format!(".{name}.{}.{}.tmp", std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed)));
    let written = (|| {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temp, &path)
    })();
    if let Err(error) = written {
        let _ = fs::remove_file(&temp);
        return Err(Refusal::failed(format!("write:{}", kind_code(&error))));
    }
    // The rename reaches the disk with its folder. Some file systems can't sync one, and the new file is in place by now, so that is no failure.
    #[cfg(unix)]
    let _ = fs::File::open(dir).and_then(|folder| folder.sync_all());
    Ok(())
}

/// The bytes of `name` in `dir`, at most `limit`; `None` when there is no file. Where the system has modes, a file that anyone but the
/// folder's owner may read or write, or in a folder others may enter, is refused, never used.
pub fn read(dir: &Path, name: &str, limit: usize) -> Result<Option<Zeroizing<Vec<u8>>>, Refusal> {
    let path = dir.join(name);
    let file = match fs::File::open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(Refusal::failed(format!("read:{}", kind_code(&error)))),
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt as _;
        let mine = file.metadata().map_err(|error| Refusal::failed(format!("read:{}", kind_code(&error))))?;
        let folder = fs::metadata(dir).map_err(|error| Refusal::failed(format!("read:{}", kind_code(&error))))?;
        if mine.mode() & 0o077 != 0 || folder.mode() & 0o077 != 0 || folder.uid() != mine.uid() {
            return Err(Refusal::failed("file_mode"));
        }
    }
    let mut bytes = Zeroizing::new(Vec::with_capacity(limit.min(4096)));
    let mut taken = file.take(u64::try_from(limit).unwrap_or(u64::MAX).saturating_add(1));
    taken.read_to_end(&mut bytes).map_err(|error| Refusal::failed(format!("read:{}", kind_code(&error))))?;
    if bytes.len() > limit {
        return Err(Refusal::failed("file_size"));
    }
    Ok(Some(bytes))
}

/// Removes `name` from `dir`; one that isn't there is already gone.
pub fn remove(dir: &Path, name: &str) {
    let _ = fs::remove_file(dir.join(name));
}

/// Whether `dir` holds any key or blob file: what a build that moved to the system's key store checks for, to know the person's keys are
/// still here. A folder that isn't there, or can't be listed, holds none.
pub fn any(dir: &Path) -> bool {
    fs::read_dir(dir).is_ok_and(|entries| {
        entries.filter_map(Result::ok).any(|entry| {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            !name.starts_with('.') && (name.ends_with(".key") || name.ends_with(".blob"))
        })
    })
}
