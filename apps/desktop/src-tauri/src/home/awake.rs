//! Whether this computer is held awake while it hosts your Sylo, the person's setting. The window writes it (`home_keep_awake`) to `keep-awake.json` in
//! the home's folder; the agent reads it as it starts and looks again every second while it runs, so turning it off releases the hold at once and
//! turning it on takes it again. No file means on, which is how hosting has always been. What the hold itself does stays `power`'s: a plugged-in
//! Mac or PC stays awake, one on battery sleeps as it always does.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde_json::json;

/// The setting's file in the home's folder.
pub const FILE: &str = "keep-awake.json";
/// How often the agent looks at the file.
const LOOK_EVERY: Duration = Duration::from_secs(1);

/// The setting in `folder`: on unless the file says `{"on": false}`.
pub fn read(folder: &Path) -> bool {
    let value =
        std::fs::read(folder.join(FILE)).ok().filter(|bytes| bytes.len() <= 256).and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
    value.and_then(|value| value["on"].as_bool()).unwrap_or(true)
}

/// Writes the setting for the agent, privately.
///
/// # Errors
/// The file system's.
pub fn write(folder: &Path, on: bool) -> io::Result<()> {
    super::keeper::write_private(&folder.join(FILE), json!({ "on": on }).to_string().as_bytes())
}

struct State {
    holding: bool,
    ended: bool,
}

/// The hold while the agent hosts, following the setting.
pub struct Holder {
    hold: Box<dyn Fn(bool) + Send + Sync>,
    state: Mutex<State>,
}

impl Holder {
    /// A holder that holds and releases with `hold`.
    pub fn new(hold: impl Fn(bool) + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Self { hold: Box::new(hold), state: Mutex::new(State { holding: false, ended: false }) })
    }

    fn apply(&self, wanted: bool) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if !state.ended && state.holding != wanted {
            (self.hold)(wanted);
            state.holding = wanted;
        }
    }

    /// Holds if the setting in `folder` says so, and follows it on a thread of its own until `leaving` is set.
    ///
    /// # Errors
    /// The system's when the thread can't be made; the hold then stays as it was set.
    pub fn follow(self: &Arc<Self>, folder: PathBuf, leaving: Arc<AtomicBool>) -> io::Result<()> {
        self.apply(read(&folder));
        let holder = Arc::clone(self);
        std::thread::Builder::new().name(String::from("sylo-home-awake")).spawn(move || holder.watch(&folder, &leaving, LOOK_EVERY)).map(|_| ())
    }

    fn watch(&self, folder: &Path, leaving: &AtomicBool, every: Duration) {
        while !leaving.load(Ordering::SeqCst) {
            std::thread::sleep(every);
            if leaving.load(Ordering::SeqCst) {
                break;
            }
            self.apply(read(folder));
        }
    }

    /// Lets go for good: the setting is not followed after this.
    pub fn end(&self) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.ended = true;
        if state.holding {
            (self.hold)(false);
            state.holding = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use super::{FILE, Holder, read, write};
    use crate::hands::testing::TempDir;

    fn recorded() -> (Arc<Holder>, Arc<Mutex<Vec<bool>>>) {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&calls);
        (Holder::new(move |on| seen.lock().expect("calls").push(on)), calls)
    }

    #[test]
    fn no_file_means_on_and_only_an_explicit_off_turns_it_off() {
        let dir = TempDir::new("awake-read");
        assert!(read(dir.path()));
        write(dir.path(), false).expect("written");
        assert!(!read(dir.path()));
        write(dir.path(), true).expect("written");
        assert!(read(dir.path()));
        std::fs::write(dir.path().join(FILE), b"not json").expect("a file");
        assert!(read(dir.path()), "a file that says nothing keeps the default");
        std::fs::write(dir.path().join(FILE), br#"{"on":"no"}"#).expect("a file");
        assert!(read(dir.path()));
    }

    #[test]
    fn the_hold_follows_the_file_while_the_agent_runs_and_ends_for_good() {
        let dir = TempDir::new("awake-follow");
        let (holder, calls) = recorded();
        let leaving = Arc::new(AtomicBool::new(false));
        holder.follow(dir.path().to_path_buf(), Arc::clone(&leaving)).expect("following");
        assert_eq!(*calls.lock().expect("calls"), [true], "on by default");
        write(dir.path(), false).expect("written");
        let by = Instant::now() + Duration::from_secs(10);
        while calls.lock().expect("calls").len() < 2 {
            assert!(Instant::now() < by, "released within moments of the switch");
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(*calls.lock().expect("calls"), [true, false]);
        write(dir.path(), true).expect("written");
        while calls.lock().expect("calls").len() < 3 {
            assert!(Instant::now() < by, "held again");
            std::thread::sleep(Duration::from_millis(20));
        }
        holder.end();
        leaving.store(true, Ordering::SeqCst);
        assert_eq!(*calls.lock().expect("calls"), [true, false, true, false], "and let go when the agent stops hosting");
        holder.apply(true);
        assert_eq!(calls.lock().expect("calls").len(), 4, "nothing is held after the end");
    }

    #[test]
    fn off_at_the_start_holds_nothing() {
        let dir = TempDir::new("awake-off");
        write(dir.path(), false).expect("written");
        let (holder, calls) = recorded();
        let leaving = Arc::new(AtomicBool::new(true));
        holder.follow(dir.path().to_path_buf(), leaving).expect("following");
        holder.end();
        assert!(calls.lock().expect("calls").is_empty());
    }
}
