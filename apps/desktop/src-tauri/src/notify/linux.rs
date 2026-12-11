//! Notifications on Linux: the system's `notify-send` (libnotify), when it is there; without it the app shows none and says so once in its
//! log. It runs through no shell, outside the AppImage's environment (`opener::leave_appimage`), with the words after `--` so none reads as an
//! option, and names the app's menu entry (`<identifier>.desktop`) so the desktop shows Sylo's name and icon. Where `notify-send` takes an
//! action (libnotify 0.7.10 and later), a click on the notification is heard: the process waits for it and prints `default`. At most a few
//! wait at once, each for at most ten minutes; the rest show without one.

use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tauri::AppHandle;

use super::{Shown, System, notify_send_args};
use crate::hands::log;
use crate::opener::leave_appimage;

const PROGRAM: &str = "notify-send";
/// How many notifications wait for a click at once.
const MAX_WAITING: usize = 3;
/// How long one waits before its process is ended: the desktop may keep it in its list for days.
const WAIT_AT_MOST: Duration = Duration::from_secs(600);
/// What `notify-send` prints for a click on the notification itself.
const CLICKED: &str = "default";

fn command() -> Command {
    let mut command = Command::new(PROGRAM);
    leave_appimage(&mut command);
    command.stdin(Stdio::null()).stderr(Stdio::null());
    command
}

pub struct Sender {
    handle: AppHandle,
    app_name: String,
    identifier: String,
    /// `notify-send` takes `--action`.
    actions: bool,
    waiting: Arc<AtomicUsize>,
}

impl Sender {
    /// The system's `notify-send`, and whether it hears clicks; `None` when it isn't there.
    pub fn find(handle: &AppHandle) -> Option<Self> {
        let probed = command().arg("--help").stdout(Stdio::piped()).output().ok().filter(|probed| probed.status.success())?;
        let config = handle.config();
        Some(Self {
            handle: handle.clone(),
            app_name: config.product_name.clone().unwrap_or_else(|| String::from("Sylo")),
            identifier: config.identifier.clone(),
            actions: String::from_utf8_lossy(&probed.stdout).contains("--action"),
            waiting: Arc::new(AtomicUsize::new(0)),
        })
    }

    // Takes one of the places that wait for a click, if one is free.
    fn take_wait(&self) -> bool {
        self.actions && self.waiting.try_update(Ordering::SeqCst, Ordering::SeqCst, |held| (held < MAX_WAITING).then_some(held + 1)).is_ok()
    }
}

impl System for Sender {
    fn show(&self, shown: &Shown, _: u64) -> bool {
        let waits = self.take_wait();
        let mut command = command();
        command.args(notify_send_args(shown, &self.app_name, &self.identifier, waits));
        command.stdout(if waits { Stdio::piped() } else { Stdio::null() });
        let Ok(mut child) = command.spawn() else {
            if waits {
                self.waiting.fetch_sub(1, Ordering::SeqCst);
            }
            return false;
        };
        let stdout = child.stdout.take();
        let child = Arc::new(Mutex::new(child));
        let (handle, kind, waiting) = (self.handle.clone(), shown.kind, Arc::clone(&self.waiting));
        if waits {
            let ended = Arc::clone(&child);
            let _ = std::thread::Builder::new().name(String::from("sylo-notify-watch")).spawn(move || {
                std::thread::sleep(WAIT_AT_MOST);
                // A process already reaped is left alone: the standard library sends no signal to a child it has waited for.
                let _ = ended.lock().unwrap_or_else(PoisonError::into_inner).kill();
            });
        }
        // The process ends once the notification is shown (or, waiting, clicked or closed), and is waited for so it leaves no zombie.
        let reaper = std::thread::Builder::new().name(String::from("sylo-notify")).spawn(move || {
            if let Some(mut stdout) = stdout {
                let mut said = String::new();
                let _ = stdout.by_ref().take(64).read_to_string(&mut said);
                if said.trim() == CLICKED {
                    super::opened(&handle, kind);
                }
            }
            let _ = child.lock().unwrap_or_else(PoisonError::into_inner).wait();
            if waits {
                waiting.fetch_sub(1, Ordering::SeqCst);
            }
        });
        if reaper.is_err() {
            log::event("notify.unreaped", &[]);
        }
        true
    }
}
