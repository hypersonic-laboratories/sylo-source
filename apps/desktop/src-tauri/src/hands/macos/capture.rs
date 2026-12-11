//! A picture of one window, for text recognition on this Mac. The system's own tool takes it, of that window alone, into a folder only
//! the person's account can open; the picture is a file for as long as it takes to read, and its guard deletes it however the look
//! ends. It never goes into a result, a log or anything that leaves the Mac.

use std::fs;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use super::super::commands::Unread;
use super::super::queue::Stop;

const SCREENCAPTURE: &str = "/usr/sbin/screencapture";
static NEXT: AtomicU64 = AtomicU64::new(0);

/// A picture on disk. Dropping it deletes the file.
#[derive(Debug)]
pub struct Picture {
    path: PathBuf,
}

impl Picture {
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for Picture {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

/// The folder pictures are taken into, under the app's cache: made for the person's account alone, and emptied of anything an earlier
/// run left. `None` when it can't be made so, and then no picture is taken.
pub fn folder(cache: &Path) -> Option<PathBuf> {
    let dir = cache.join("hands").join("pictures");
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true).mode(0o700);
    builder.create(&dir).ok()?;
    // Not a link to somewhere else; and the permissions can be set only on a folder that is this account's own.
    if !fs::symlink_metadata(&dir).ok()?.is_dir() {
        return None;
    }
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).ok()?;
    for left in fs::read_dir(&dir).ok()?.filter_map(Result::ok) {
        let _ = fs::remove_file(left.path());
    }
    Some(dir)
}

/// The system's tool, told to take that one window, without its shadow and without a sound, as a PNG at `path`.
pub fn command(window: u32, path: &Path) -> Command {
    let mut command = Command::new(SCREENCAPTURE);
    command.args(["-x", "-o", "-t", "png", "-l"]).arg(window.to_string()).arg(path);
    command.env_clear().env("PATH", "/usr/bin:/bin").current_dir("/");
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    command
}

/// Takes a picture into `dir` with the command `command` gives for its path, waiting as the call waits. The guard exists before the
/// tool starts, so a picture half written when the call is stopped is deleted too.
pub fn take(dir: &Path, command: impl FnOnce(&Path) -> Command, wait: &dyn Fn(&mut Child) -> Result<ExitStatus, Stop>) -> Result<Picture, Unread> {
    let picture = Picture { path: dir.join(format!("window-{}-{}.png", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed))) };
    // Whatever has that name already isn't this picture.
    let _ = fs::remove_file(&picture.path);
    let mut child = command(&picture.path).spawn().map_err(|_| Unread::Failed)?;
    let status = wait(&mut child).map_err(Unread::Stopped)?;
    let taken = status.success() && fs::symlink_metadata(&picture.path).is_ok_and(|file| file.is_file() && file.len() > 0);
    if taken { Ok(picture) } else { Err(Unread::Failed) }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt, symlink};
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command, ExitStatus};
    use std::sync::Mutex;

    use super::{command, folder, take};
    use crate::hands::commands::Unread;
    use crate::hands::queue::Stop;
    use crate::hands::testing::TempDir;

    fn waits(child: &mut Child) -> Result<ExitStatus, Stop> {
        child.wait().map_err(|_| Stop::Cancelled)
    }

    // A stand-in for the system's tool: copies a file that is there on every Mac to where the picture goes.
    fn copies(path: &Path) -> Command {
        let mut command = Command::new("/bin/cp");
        command.arg("/etc/hosts").arg(path);
        command
    }

    #[test]
    fn capture_file_deleted_on_error() {
        let cache = TempDir::new("capture");
        let dir = folder(cache.path()).expect("the folder");
        let seen: Mutex<Option<PathBuf>> = Mutex::new(None);
        let keep = |path: &Path| *seen.lock().expect("the path") = Some(path.to_path_buf());
        let last = || seen.lock().expect("the path").clone().expect("a path was given");
        // Taken, then whatever reads it fails or panics: the picture goes with its guard.
        let picture = take(
            &dir,
            |path| {
                keep(path);
                copies(path)
            },
            &waits,
        )
        .expect("a picture");
        assert!(picture.path().is_file() && picture.path().starts_with(&dir));
        let read = std::panic::catch_unwind(move || {
            let _held = picture;
            panic!("the text recognition failed");
        });
        assert!(read.is_err() && !last().exists(), "deleted though reading it panicked");
        // The call is stopped once the tool has written the file: no picture is given, and none is left.
        let stopped = take(
            &dir,
            |path| {
                keep(path);
                copies(path)
            },
            &|child| {
                let _ = child.wait();
                Err(Stop::Cancelled)
            },
        );
        assert_eq!(stopped.err(), Some(Unread::Stopped(Stop::Cancelled)));
        assert!(!last().exists(), "deleted though the call was stopped");
        // The tool fails, or writes nothing, or can't be started.
        for (program, argument) in [("/usr/bin/false", None), ("/usr/bin/touch", Some(())), ("/nonexistent/tool", None)] {
            let failed = take(
                &dir,
                |path| {
                    keep(path);
                    let mut command = Command::new(program);
                    if argument.is_some() {
                        command.arg(path);
                    }
                    command
                },
                &waits,
            );
            assert_eq!(failed.err(), Some(Unread::Failed), "{program}");
            assert!(!last().exists(), "{program} left a file");
        }
        assert_eq!(fs::read_dir(&dir).expect("the folder").count(), 0, "nothing is left in the folder");
    }

    #[test]
    fn the_folder_is_the_persons_alone_and_starts_empty() {
        let cache = TempDir::new("capture-folder");
        let dir = folder(cache.path()).expect("the folder");
        assert_eq!(fs::metadata(&dir).expect("the folder").permissions().mode() & 0o777, 0o700);
        // Opened up, and with a picture an earlier run left: put right, and emptied.
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).expect("permissions");
        fs::write(dir.join("window-1-1.png"), b"left behind").expect("a file");
        assert_eq!(folder(cache.path()).as_deref(), Some(dir.as_path()));
        assert_eq!(fs::metadata(&dir).expect("the folder").permissions().mode() & 0o777, 0o700);
        assert_eq!(fs::read_dir(&dir).expect("the folder").count(), 0);
        // A link in its place leads somewhere the host didn't make: no folder, so no picture.
        let elsewhere = TempDir::new("capture-elsewhere");
        let linked = TempDir::new("capture-linked");
        fs::create_dir_all(linked.path().join("hands")).expect("a folder");
        symlink(elsewhere.path(), linked.path().join("hands").join("pictures")).expect("a link");
        assert_eq!(folder(linked.path()), None);
    }

    #[test]
    fn the_tool_takes_one_window_and_nothing_else() {
        let command = command(4821, Path::new("/tmp/p.png"));
        assert_eq!(command.get_program(), "/usr/sbin/screencapture");
        assert_eq!(command.get_args().collect::<Vec<_>>(), ["-x", "-o", "-t", "png", "-l", "4821", "/tmp/p.png"]);
    }
}
