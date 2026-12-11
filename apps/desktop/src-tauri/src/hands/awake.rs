//! "Keep this Mac awake while it's plugged in" (mac-hands.md "Running in the background"): the person's own setting, kept in a file of the
//! host's folder, which only the host writes. With it, a request from the phone finds the Mac online instead of asleep.
//!
//! It holds only while the setting is on, this Mac is linked to a Sylo and hands aren't paused (`holds`); `macos::power` then runs one
//! `caffeinate -s`, which the system honours only on AC power, so on battery the Mac sleeps as it always does. Turning it on loosens what the
//! Mac does, so it goes through the native confirmation every loosening goes through; turning it off, pausing and unlinking end it at once.
//! The file holds nothing but whether it is on: anything else read there is off, the stricter reading.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

/// The setting's file, in the host's own folder.
pub const FILE: &str = "keep-awake.json";
/// The one text the file holds when the setting is on.
const ON: &str = r#"{"version":1,"on":true}"#;

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

/// Whether the Mac is held awake now: the setting on, linked, and not paused.
pub const fn holds(on: bool, linked: bool, paused: bool) -> bool {
    on && linked && !paused
}

/// Whether the setting is on: the file holds exactly what turning it on wrote. A missing, unreadable or changed file is off.
pub fn read(path: &Path) -> bool {
    fs::read(path).is_ok_and(|bytes| bytes == ON.as_bytes())
}

/// Keeps the setting: on writes the file whole (a new file, then a rename), off removes it. A file that can't be removed is emptied, which
/// reads as off.
pub fn write(path: &Path, on: bool) -> io::Result<()> {
    if !on {
        return match fs::remove_file(path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => OpenOptions::new().write(true).truncate(true).open(path)?.sync_all(),
            _ => Ok(()),
        };
    }
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a file's path"));
    };
    let temp = dir.join(format!(".{}.{}.{}.tmp", name.to_string_lossy(), std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed)));
    let written = (|| {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&temp)?;
        file.write_all(ON.as_bytes())?;
        file.sync_all()?;
        fs::rename(&temp, path)?;
        #[cfg(unix)]
        fs::File::open(dir)?.sync_all()?;
        Ok(())
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::{FILE, holds, read, write};
    use crate::hands::testing::TempDir;

    #[test]
    fn it_holds_only_while_on_linked_and_not_paused() {
        assert!(holds(true, true, false));
        for (on, linked, paused) in [(false, true, false), (true, false, false), (true, true, true), (false, false, true)] {
            assert!(!holds(on, linked, paused), "{on} {linked} {paused}");
        }
    }

    #[test]
    fn the_file_is_on_only_as_written_and_off_otherwise() {
        let scratch = TempDir::new("awake");
        let path = scratch.path().join(FILE);
        assert!(!read(&path), "no file is off");
        write(&path, true).expect("written");
        assert!(read(&path));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).expect("there").permissions().mode() & 0o777, 0o600);
        }
        write(&path, false).expect("removed");
        assert!(!read(&path) && !path.exists());
        write(&path, false).expect("off twice");
        for text in [r#"{"version":1,"on":false}"#, r#"{"version":2,"on":true}"#, "on", ""] {
            fs::write(&path, text).expect("written by hand");
            assert!(!read(&path), "{text}");
        }
        assert_eq!(fs::read_dir(scratch.path()).expect("the folder").count(), 1, "no temporary file left behind");
    }
}
