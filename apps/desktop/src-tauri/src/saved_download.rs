//! Where "Download your data" landed on this computer, and showing it in the system's file manager. The web view saves a download on its own
//! (into the person's Downloads folder, under a name that is free), so the page can't see where the archive went. The download handler records
//! the one place the export's own file was saved, and the page asks for that record (`saved_file`) and for it to be shown (`saved_reveal`).
//! The page never names a path: only the file this handler recorded can be shown, and only while it is still the export's file (named as the
//! export names its archive, a `.zip`, a file and not a link). Nothing of the file or its path is logged.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

/// The page's commands here: `generate_handler!` below, build.rs's app manifest and capabilities/saved-download.json name exactly these, which a
/// test checks.
pub const COMMANDS: [&str; 2] = ["saved_file", "saved_reveal"];

/// How long the page waits for the web view to finish saving the file it just handed over.
const WAIT: Duration = Duration::from_secs(10);

/// Whether `name` is how the export names its archive ("Sylo export 2026-11-10.zip", or the same with a number the web view adds when the name
/// was taken): the only kind of file that is recorded or shown.
pub fn is_export_name(name: &OsStr) -> bool {
    let Some(name) = name.to_str() else {
        return false;
    };
    name.starts_with("Sylo export ") && name.ends_with(".zip") && !name.contains(['/', '\\'])
}

#[derive(Clone, PartialEq, Eq, Debug)]
enum Progress {
    Saving,
    Saved,
    Failed,
}

#[derive(Clone, Debug)]
struct Record {
    path: PathBuf,
    /// When the web view began the save, in milliseconds since the epoch.
    began: u64,
    progress: Progress,
}

/// The last export file the web view saved, kept by the download handler.
#[derive(Default)]
pub struct Saved {
    record: Mutex<Option<Record>>,
    changed: Condvar,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX))
}

impl Saved {
    fn lock(&self) -> std::sync::MutexGuard<'_, Option<Record>> {
        self.record.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// A save is beginning at `path`: recorded when it is the export's file, forgotten otherwise.
    pub fn began(&self, path: &Path, at: u64) {
        let mut record = self.lock();
        *record = path.file_name().filter(|name| is_export_name(name)).map(|_| Record { path: path.to_owned(), began: at, progress: Progress::Saving });
        self.changed.notify_all();
    }

    /// The web view finished the save it began, well or not.
    pub fn ended(&self, success: bool) {
        let mut record = self.lock();
        if let Some(record) = record.as_mut() {
            record.progress = if success { Progress::Saved } else { Progress::Failed };
        }
        self.changed.notify_all();
    }

    /// The saved export file whose save began at or after `since` (a little slack for clocks that tick apart), waiting up to `wait` for the save to end.
    fn find(&self, since: u64, wait: Duration) -> Option<PathBuf> {
        let deadline = Instant::now() + wait;
        let mut guard = self.lock();
        loop {
            if let Some(record) = guard.as_ref()
                && record.began + 2000 >= since
            {
                match record.progress {
                    Progress::Saved => return Some(record.path.clone()),
                    Progress::Failed => return None,
                    Progress::Saving => {}
                }
            }
            let left = deadline.checked_duration_since(Instant::now())?;
            guard = self.changed.wait_timeout(guard, left).unwrap_or_else(std::sync::PoisonError::into_inner).0;
        }
    }

    /// The recorded file, if it is still there and still the export's: what may be shown.
    fn showable(&self) -> Option<PathBuf> {
        let record = self.lock();
        let record = record.as_ref().filter(|record| record.progress == Progress::Saved)?;
        let meta = std::fs::symlink_metadata(&record.path).ok()?;
        (meta.is_file() && record.path.file_name().is_some_and(is_export_name)).then(|| record.path.clone())
    }
}

/// What the page says about a saved file: its name, the name of the folder it is in, and the file manager's name on this system.
fn describe(path: &Path) -> Option<Value> {
    let name = path.file_name()?.to_str()?;
    let folder = path.parent()?.file_name().and_then(OsStr::to_str).unwrap_or("");
    let manager = if cfg!(target_os = "macos") { "Finder" } else { "folder" };
    Some(json!({"ok": true, "name": name, "folder": folder, "manager": manager}))
}

/// The command that shows `path` selected in the system's file manager, through no shell: `open -R` on a Mac, Explorer's `/select,` on Windows,
/// and on Linux (which has no standard way to select a file) the file's folder, outside the AppImage's environment (`opener::leave_appimage`).
fn reveal_command(path: &Path) -> Command {
    let mut command;
    if cfg!(target_os = "macos") {
        command = Command::new("/usr/bin/open");
        command.arg("-R").arg(path);
    } else if cfg!(target_os = "windows") {
        command = Command::new("explorer.exe");
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            command.raw_arg(format!("/select,\"{}\"", path.display()));
        }
    } else {
        command = Command::new("xdg-open");
        #[cfg(target_os = "linux")]
        crate::opener::leave_appimage(&mut command);
        command.arg(path.parent().unwrap_or(path));
    }
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    command
}

// The export file the web view just saved, once it has finished, for the page to say where it went: its name, its folder's name and the file
// manager's name. `since` is when the page handed the file over (milliseconds since the epoch), so an earlier export's file is never the answer.
#[tauri::command]
async fn saved_file(handle: AppHandle, since: u64) -> Value {
    let Some(saved) = handle.try_state::<Arc<Saved>>().map(|state| Arc::clone(&state)) else {
        return json!({"ok": false});
    };
    let found = tauri::async_runtime::spawn_blocking(move || saved.find(since, WAIT)).await.ok().flatten();
    found.and_then(|path| describe(&path)).unwrap_or_else(|| json!({"ok": false}))
}

// Shows the export file the web view saved in the system's file manager. It takes no path: the page can't make it show anything else.
#[tauri::command]
async fn saved_reveal(handle: AppHandle) -> Value {
    let Some(path) = handle.try_state::<Arc<Saved>>().and_then(|saved| saved.showable()) else {
        return json!({"ok": false});
    };
    let shown = tauri::async_runtime::spawn_blocking(move || reveal_command(&path).status().is_ok_and(|status| status.success())).await;
    json!({"ok": shown.unwrap_or(false)})
}

/// The commands' handler: exactly `COMMANDS`.
pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![saved_file, saved_reveal]
}

/// The web view's download events, for the window's `on_download`: records where an export file is saved, and lets every download go ahead as
/// it would have.
pub fn on_download(handle: &AppHandle, event: tauri::webview::DownloadEvent<'_>) -> bool {
    use tauri::webview::DownloadEvent;
    if let Some(saved) = handle.try_state::<Arc<Saved>>() {
        match event {
            DownloadEvent::Requested { destination, .. } => saved.began(destination, now_ms()),
            DownloadEvent::Finished { success, .. } => saved.ended(success),
            _ => {}
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use std::ffi::OsStr;
    use std::path::Path;
    use std::time::Duration;

    use serde_json::Value;

    use super::{COMMANDS, Saved, describe, is_export_name};

    #[test]
    fn only_the_exports_own_file_name_counts() {
        for name in ["Sylo export 2026-11-10.zip", "Sylo export 2026-11-10 (1).zip"] {
            assert!(is_export_name(OsStr::new(name)), "{name}");
        }
        for name in ["passwd", "Sylo export 2026-11-10.app", "notes.zip", "Sylo export a/b.zip", "sylo export x.zip"] {
            assert!(!is_export_name(OsStr::new(name)), "{name}");
        }
    }

    #[test]
    fn a_save_of_anything_else_is_not_recorded() {
        let saved = Saved::default();
        saved.began(Path::new("/tmp/other.zip"), 10);
        saved.ended(true);
        assert!(saved.find(10, Duration::from_millis(5)).is_none());
        assert!(saved.showable().is_none());
    }

    #[test]
    fn a_finished_export_is_found_only_for_the_hand_over_that_asked() {
        let folder = std::env::temp_dir().join(format!("sylo-saved-{}", std::process::id()));
        std::fs::create_dir_all(&folder).expect("folder");
        let file = folder.join("Sylo export 2026-11-10.zip");
        std::fs::write(&file, b"PK").expect("file");
        let saved = Saved::default();
        saved.began(&file, 100_000);
        // still saving: nothing yet
        assert!(saved.find(100_000, Duration::from_millis(5)).is_none());
        assert!(saved.showable().is_none());
        saved.ended(true);
        assert_eq!(saved.find(100_000, Duration::from_millis(5)), Some(file.clone()));
        assert_eq!(saved.showable(), Some(file.clone()));
        // a hand-over made after that save began is not answered by it
        assert!(saved.find(500_000, Duration::from_millis(5)).is_none());
        // a file that was moved away is not shown
        std::fs::remove_file(&file).expect("remove");
        assert!(saved.showable().is_none());
        std::fs::remove_dir_all(&folder).ok();
    }

    #[test]
    fn a_failed_save_is_neither_found_nor_shown() {
        let saved = Saved::default();
        saved.began(Path::new("/tmp/Sylo export 2026-11-10.zip"), 1);
        saved.ended(false);
        assert!(saved.find(1, Duration::from_millis(5)).is_none());
        assert!(saved.showable().is_none());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_place_of_the_file_is_not_shown() {
        let folder = std::env::temp_dir().join(format!("sylo-saved-link-{}", std::process::id()));
        std::fs::create_dir_all(&folder).expect("folder");
        let link = folder.join("Sylo export 2026-11-11.zip");
        std::os::unix::fs::symlink("/etc/hosts", &link).expect("link");
        let saved = Saved::default();
        saved.began(&link, 1);
        saved.ended(true);
        assert!(saved.showable().is_none());
        std::fs::remove_dir_all(&folder).ok();
    }

    #[test]
    fn it_says_the_folder_and_the_name() {
        let said = describe(Path::new("/Users/x/Downloads/Sylo export 2026-11-10.zip")).expect("described");
        assert_eq!(said["name"], "Sylo export 2026-11-10.zip");
        assert_eq!(said["folder"], "Downloads");
        assert_eq!(said["ok"], true);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_file_manager_gets_the_path_as_one_argument_and_no_shell() {
        use super::reveal_command;
        let command = reveal_command(Path::new("/tmp/a b; rm -rf x/Sylo export 1.zip"));
        assert_eq!(command.get_program(), "/usr/bin/open");
        let args: Vec<_> = command.get_args().map(|arg| arg.to_string_lossy().into_owned()).collect();
        assert_eq!(args, ["-R", "/tmp/a b; rm -rf x/Sylo export 1.zip"]);
    }

    // The names a list of items in a source file holds, between `open` and the first `close` after it, without quotes.
    fn listed<'a>(source: &'a str, open: &str, close: &str) -> Vec<&'a str> {
        let start = source.find(open).map(|start| start + open.len()).expect("the list is there");
        let end = source[start..].find(close).map(|end| start + end).expect("the list ends");
        source[start..end].split(',').map(|name| name.trim().trim_matches('"')).filter(|name| !name.is_empty()).collect()
    }

    #[test]
    fn the_surface_is_exactly_these() {
        let source = include_str!("saved_download.rs");
        assert_eq!(listed(source, "tauri::generate_handler![", "]"), COMMANDS);
        let manifest = listed(include_str!("../build.rs"), "const COMMANDS: &[&str] = &[", "];");
        assert!(COMMANDS.iter().all(|command| manifest.contains(command)), "build.rs's app manifest names each");
        let capability: Value = serde_json::from_str(include_str!("../capabilities/saved-download.json")).expect("the capability");
        let granted: Vec<&str> = capability["permissions"].as_array().expect("its permissions").iter().filter_map(Value::as_str).collect();
        let allowed: Vec<String> = COMMANDS.iter().map(|command| format!("allow-{}", command.replace('_', "-"))).collect();
        assert_eq!(granted, allowed);
        assert_eq!(capability["windows"], serde_json::json!(["main"]));
        // the command that shows a file takes no path
        assert!(source.contains("async fn saved_reveal(handle: AppHandle) -> Value"));
    }

    #[test]
    fn on_linux_the_file_manager_leaves_the_appimages_environment_behind() {
        // The variables only an AppImage run sets can't be put in this process's environment for a test: the code says the call is made.
        let code = include_str!("saved_download.rs").split("#[cfg(test)]\nmod tests").next().unwrap_or_default();
        let reveal = code.split("fn reveal_command(path: &Path) -> Command {").nth(1).and_then(|rest| rest.split("\n}\n").next()).expect("it is there");
        let linux = reveal.split("Command::new(\"xdg-open\");").nth(1).expect("the Linux branch");
        let (left, folder) = (linux.find("crate::opener::leave_appimage(&mut command);"), linux.find("command.arg(path.parent()"));
        assert!(left.is_some() && left < folder, "as `opener` and `notify` do before they start a program of the system");
    }
}
