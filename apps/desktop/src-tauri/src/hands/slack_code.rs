//! "Start Code sessions from Slack on this Mac" (Slack gateway spec 2.5, change `host-channel-origin`): the person's own setting for this Mac, kept in a file of
//! the host's folder, which only the host writes. With it on, a coding call of origin `channel` (a message the person sent from Slack) may start and steer a session
//! here, in the fixed posture of `sylo_host_core::channel`; with it off, which is the default, such a call is refused before anything is read.
//!
//! Turning it on loosens what this Mac does, so it goes only through the native confirmation every loosening goes through; turning it off applies at once, from
//! this Mac or from the page, and so does unlinking. The file holds nothing but whether it is on: anything else read there is off, the stricter reading.
//!
//! A message from Slack that finds the switch off may raise that same confirmation, at most once a day (`may_ask`): a hijacked Slack account cannot nag, and a
//! "Don't Allow" is not asked again until the day has passed.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

/// The setting's file, in the host's own folder.
pub const FILE: &str = "slack-code.json";
/// When Slack last raised the confirmation, in milliseconds as text.
pub const ASKED_FILE: &str = "slack-code-asked";
/// The one text the setting's file holds when it is on.
const ON: &str = r#"{"version":1,"on":true}"#;
/// How long after Slack raised the confirmation it may raise it again.
pub const ASK_EVERY_MS: u64 = 24 * 60 * 60 * 1000;

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

/// Whether the setting is on: the file holds exactly what turning it on wrote. A missing, unreadable or changed file is off.
pub fn read(path: &Path) -> bool {
    fs::read(path).is_ok_and(|bytes| bytes == ON.as_bytes())
}

/// Whether Slack may raise the confirmation now: it has not in the last day. A file that is missing is a first time; one that can't be read is not (the safer reading).
pub fn may_ask(path: &Path, now_ms: u64) -> bool {
    match fs::read_to_string(path) {
        Ok(text) => text.trim().parse::<u64>().is_ok_and(|then| now_ms.saturating_sub(then) >= ASK_EVERY_MS || then > now_ms.saturating_add(ASK_EVERY_MS)),
        Err(error) => error.kind() == io::ErrorKind::NotFound,
    }
}

/// Notes that Slack raised the confirmation at `now_ms`. Best effort: a file that can't be written means the next message may raise it again, which the
/// host's own limit on confirmations (one at a time, a cooldown after three declines) still bounds.
pub fn note_asked(path: &Path, now_ms: u64) {
    let _ = fs::write(path, now_ms.to_string());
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

    use super::{ASK_EVERY_MS, ASKED_FILE, FILE, may_ask, note_asked, read, write};
    use crate::hands::testing::TempDir;

    #[test]
    fn the_file_is_on_only_as_written_and_off_otherwise() {
        let scratch = TempDir::new("slack-code");
        let path = scratch.path().join(FILE);
        assert!(!read(&path), "no file is off: the default");
        write(&path, true).expect("written");
        assert!(read(&path));
        write(&path, false).expect("removed");
        assert!(!read(&path) && !path.exists());
        for text in [r#"{"version":1,"on":false}"#, r#"{"version":2,"on":true}"#, r#"{"version":1,"on":true,"folders":["/"]}"#, "on", ""] {
            fs::write(&path, text).expect("written by hand");
            assert!(!read(&path), "{text}");
        }
    }

    #[test]
    fn slack_may_raise_the_confirmation_once_a_day() {
        let scratch = TempDir::new("slack-code-asked");
        let path = scratch.path().join(ASKED_FILE);
        assert!(may_ask(&path, 1_000), "a first time");
        note_asked(&path, 1_000);
        assert!(!may_ask(&path, 1_000 + ASK_EVERY_MS - 1));
        assert!(may_ask(&path, 1_000 + ASK_EVERY_MS));
        fs::write(&path, "garbage").expect("written by hand");
        assert!(!may_ask(&path, u64::MAX), "a note that can't be read is not a first time");
    }
}
