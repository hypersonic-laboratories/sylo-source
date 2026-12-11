//! The code the Sylo extension hands the app to join this Mac (client protocol rule 825, `join`): a pairing code the browser's native host
//! writes into a folder of the host's own, `join`, and the running app takes, once, to show the person its approval sheet. The pairing's
//! cryptography and its approval are not touched: this only carries the code from the browser's host to the app by a path the backend never
//! sees, as the pairing code spec requires of the secret.
//!
//! A code is written whole (a file of its own, made apart and put in place, so the app never reads half of one) with mode 0600 in a folder of
//! mode 0700 under the person's own Library, as a file named by a fresh random id: `{"code":"<10 symbols>","at":<unix ms>}`. It is written only
//! when the app is running, which the app says by touching `alive` in the same folder each time the page asks for a code (`beat`); a code
//! must not wait on disk for an app that is not there. At most four wait. The app reads a code once and deletes it; one older than 90 seconds
//! is deleted and never given. A code is never logged and is in no error: the types here carry none, and this file prints nothing.

use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, UNIX_EPOCH};

use serde_json::{Value, json};

/// The folder the codes wait in, inside the host's own folder.
pub const DIR: &str = "join";
/// The heartbeat: a file in that folder whose modification time is the last time the app asked for a code. It holds the environment the app's build
/// connects to (`staging`, `local`; nothing when its build connects to none), which the host compares with the environment an extension says it pairs with.
pub const HEARTBEAT: &str = "alive";
/// The longest an environment's name is, in bytes; one more is read, so a longer one is seen to be too long.
const MAX_ENV: usize = 16;
const ENV_READ: u64 = 17;
/// The wake marker: a file in that folder whose modification time is when the browser's host last woke a running app. It is no code's name (a code's
/// is 16 digits) and holds nothing; the app takes it, once, with its next ask, and reconnects (`take_wake`).
pub const WAKE: &str = "wake";
/// How long a wake marker may wait for the app's next ask, in milliseconds: a sign-in's wait is a minute at most, and the app asks every 1.5 seconds.
pub const WAKE_LIFETIME_MS: u64 = 60_000;
/// How long a code may wait, in milliseconds. A pairing's code lives under a minute; this leaves room for the poll and the sheet.
pub const LIFETIME_MS: u64 = 90_000;
/// How recent the heartbeat must be for the app to count as running, in milliseconds.
pub const ALIVE_MS: u64 = 10_000;
/// The codes that wait at most: one pairing at a time is all anyone starts, and four leave room for a retry.
const MAX_WAITING: usize = 4;
// A code's file holds under 50 bytes.
const MAX_FILE: u64 = 128;
/// The 31 symbols of the pairing code spec's rule 1, in order.
const ALPHABET: &[u8; 31] = b"23456789ABCDEFGHJKMNPQRSTUVWXYZ";
/// The bytes of a file's random name.
pub const NAME_BYTES: usize = 8;

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

/// Whether `text` is a pairing code written as a link writes it (the pairing code spec's rules 5 and 9): its 10 symbols and nothing else, in
/// capitals, with no hyphen or space, and its check (rule 4) holding.
pub fn is_code(text: &str) -> bool {
    if text.len() != 10 {
        return false;
    }
    let mut sum = 0_usize;
    for (place, byte) in text.bytes().enumerate() {
        let Some(value) = ALPHABET.iter().position(|symbol| *symbol == byte) else {
            return false;
        };
        sum += (place + 1) * value;
    }
    sum.is_multiple_of(31)
}

/// What the native host did with a code it was given.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Submitted {
    /// The app is running and the code waits for it.
    Running,
    /// The app is not running: nothing was written.
    Closed,
    /// Not a code, or too many wait, or the folder can't be written: nothing was written.
    Refused,
}

/// The folder codes wait in.
pub struct Joins {
    dir: PathBuf,
}

// One code waiting.
struct Waiting {
    at: u64,
    path: PathBuf,
    code: String,
}

impl Joins {
    pub const fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    /// The app says it is running: touches the heartbeat at `now_ms`, making the folder (mode 0700) when it is not there, and keeps `env` in it (the
    /// environment this app's build connects to, or nothing). False when it can't be kept, and then the extension is told the app is closed.
    pub fn beat(&self, now_ms: u64, env: &str) -> bool {
        self.make_dir().is_ok() && self.touch(now_ms, env).is_ok()
    }

    /// The environment the running app's heartbeat names, when it names one: a short word of lowercase letters. An app of an older build, or one whose
    /// build connects to no environment, names none, and then it counts as fitting any.
    pub fn env(&self) -> Option<String> {
        let path = self.dir.join(HEARTBEAT);
        if !fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_file()) {
            return None;
        }
        let mut text = String::new();
        File::open(path).ok()?.take(ENV_READ).read_to_string(&mut text).ok()?;
        is_env(&text).then_some(text)
    }

    /// Whether the app running here is one an extension that pairs with `want` can use: it names no environment, or the same one. An extension that
    /// names none (one that is older) can use any.
    pub fn fits(&self, want: Option<&str>) -> bool {
        match (want, self.env()) {
            (Some(want), Some(have)) => want == have,
            _ => true,
        }
    }

    /// Whether the app touched the heartbeat within the last `ALIVE_MS` of `now_ms` (a clock that went back counts the same). A heartbeat
    /// that is not a plain file is none.
    pub fn running(&self, now_ms: u64) -> bool {
        let Ok(meta) = fs::symlink_metadata(self.dir.join(HEARTBEAT)) else {
            return false;
        };
        let touched = meta.is_file().then(|| meta.modified().ok()).flatten().and_then(|time| time.duration_since(UNIX_EPOCH).ok());
        touched.is_some_and(|touched| u64::try_from(touched.as_millis()).is_ok_and(|touched| touched.abs_diff(now_ms) <= ALIVE_MS))
    }

    /// The native host's side: leaves the wake marker for a running app (a sign-in is waiting on it), to be taken with the app's next ask. False when
    /// the app is not running, or the marker can't be kept: nothing is then left behind.
    pub fn wake(&self, now_ms: u64) -> bool {
        if !self.running(now_ms) || self.make_dir().is_err() {
            return false;
        }
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(false);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options.open(self.dir.join(WAKE)).and_then(|file| file.set_modified(UNIX_EPOCH + Duration::from_millis(now_ms))).is_ok()
    }

    /// The app's side: whether a wake marker waits (younger than `WAKE_LIFETIME_MS`), taken and deleted so that it is given once. One that is older, or
    /// not a plain file, is deleted and never given.
    pub fn take_wake(&self, now_ms: u64) -> bool {
        let path = self.dir.join(WAKE);
        let Ok(meta) = fs::symlink_metadata(&path) else {
            return false;
        };
        let at = meta.is_file().then(|| meta.modified().ok()).flatten().and_then(|time| time.duration_since(UNIX_EPOCH).ok());
        // (whoever deletes the marker first has its wake)
        let taken = fs::remove_file(&path).is_ok();
        taken && at.is_some_and(|at| u64::try_from(at.as_millis()).is_ok_and(|at| at.abs_diff(now_ms) < WAKE_LIFETIME_MS))
    }

    /// The native host's side: puts `code` in place for the app when the app is running, under a name made from `random`.
    pub fn submit(&self, code: &str, now_ms: u64, random: impl FnOnce(&mut [u8]) -> bool) -> Submitted {
        if !is_code(code) {
            return Submitted::Refused;
        }
        if !self.running(now_ms) {
            return Submitted::Closed;
        }
        if self.waiting(now_ms).len() >= MAX_WAITING {
            return Submitted::Refused;
        }
        let mut bytes = [0_u8; NAME_BYTES];
        if !random(&mut bytes) || bytes.iter().all(|byte| *byte == bytes[0]) {
            return Submitted::Refused;
        }
        let name = hex(&bytes);
        if self.put(&name, code, now_ms).is_ok() { Submitted::Running } else { Submitted::Refused }
    }

    /// The app's side: the oldest code younger than `LIFETIME_MS`, read and deleted, so that it is given once. Older codes, and files that
    /// hold no code, are deleted and never given.
    pub fn take(&self, now_ms: u64) -> Option<String> {
        let mut waiting = self.waiting(now_ms);
        waiting.sort_by(|one, other| one.at.cmp(&other.at).then_with(|| one.path.cmp(&other.path)));
        // Whoever deletes a file first has its code: a taker that lost the race goes on to the next.
        waiting.into_iter().find(|waiting| fs::remove_file(&waiting.path).is_ok()).map(|waiting| waiting.code)
    }

    // The codes that wait and are fit to give, with every other file of a code's name deleted.
    fn waiting(&self, now_ms: u64) -> Vec<Waiting> {
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return Vec::new();
        };
        let mut kept = Vec::new();
        for entry in entries.filter_map(Result::ok) {
            let path = entry.path();
            if !is_name(&entry.file_name().to_string_lossy()) || !fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_file()) {
                continue;
            }
            match read(&path).filter(|(at, _)| fresh(*at, now_ms)) {
                Some((at, code)) => kept.push(Waiting { at, path, code }),
                None => {
                    let _ = fs::remove_file(&path);
                }
            }
        }
        kept
    }

    fn make_dir(&self) -> io::Result<()> {
        let mut folder = DirBuilder::new();
        folder.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut folder, 0o700);
        folder.create(&self.dir)?;
        #[cfg(unix)]
        if std::os::unix::fs::PermissionsExt::mode(&fs::metadata(&self.dir)?.permissions()) & 0o777 != 0o700 {
            fs::set_permissions(&self.dir, std::os::unix::fs::PermissionsExt::from_mode(0o700))?;
        }
        Ok(())
    }

    fn touch(&self, now_ms: u64, env: &str) -> io::Result<()> {
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(false);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(self.dir.join(HEARTBEAT))?;
        // Written only when it changed: the heartbeat is touched every second and a half, and a reader must not find it half written.
        if self.env().unwrap_or_default() != env {
            file.set_len(0)?;
            file.write_all(env.as_bytes())?;
        }
        file.set_modified(UNIX_EPOCH + Duration::from_millis(now_ms))
    }

    // Puts the code whole at its name: made apart, then linked into place, which fails rather than replace a file.
    fn put(&self, name: &str, code: &str, now_ms: u64) -> io::Result<()> {
        self.make_dir()?;
        let temp = self.dir.join(format!(".{}.{}.tmp", std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed)));
        let written = (|| {
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
            let mut file = options.open(&temp)?;
            file.write_all(&serde_json::to_vec(&json!({"code": code, "at": now_ms})).map_err(io::Error::other)?)?;
            file.sync_all()?;
            fs::hard_link(&temp, self.dir.join(name))
        })();
        let _ = fs::remove_file(&temp);
        written
    }
}

/// Whether `text` names an environment: 1 to 16 lowercase letters.
pub fn is_env(text: &str) -> bool {
    (1..=MAX_ENV).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_lowercase())
}

// A file's name made by `submit`: 16 lowercase hexadecimal digits, so the heartbeat and the temporary files are never taken for a code.
fn is_name(name: &str) -> bool {
    name.len() == NAME_BYTES * 2 && name.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

// Young enough to give. A time ahead of the clock by more than a heartbeat's window is a clock gone back or a file not made here.
const fn fresh(at: u64, now_ms: u64) -> bool {
    if at > now_ms { at - now_ms <= ALIVE_MS } else { now_ms - at < LIFETIME_MS }
}

// What a file holds: exactly a code (checked again) and the time it was written, or nothing.
fn read(path: &Path) -> Option<(u64, String)> {
    let mut text = String::new();
    File::open(path).ok()?.take(MAX_FILE + 1).read_to_string(&mut text).ok()?;
    if text.len() as u64 > MAX_FILE {
        return None;
    }
    let Value::Object(members) = serde_json::from_str::<Value>(&text).ok()? else {
        return None;
    };
    let code = members.get("code")?.as_str().filter(|code| is_code(code))?;
    let at = members.get("at")?.as_u64()?;
    (members.len() == 2).then(|| (at, String::from(code)))
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use std::fs;

    use super::{ALIVE_MS, HEARTBEAT, Joins, LIFETIME_MS, Submitted, WAKE, WAKE_LIFETIME_MS, is_code};
    use crate::hands::testing::TempDir;

    const CODE: &str = "K7MPQ9WX4J";
    const NOW: u64 = 1_800_000_000_000;

    fn joins(dir: &TempDir) -> Joins {
        Joins::new(dir.path().join("join"))
    }

    // A source of random bytes that differ, by counter.
    fn random(seed: u8) -> impl FnOnce(&mut [u8]) -> bool {
        move |out: &mut [u8]| {
            for (at, byte) in out.iter_mut().enumerate() {
                *byte = seed.wrapping_mul(31).wrapping_add(at as u8).wrapping_add(1);
            }
            true
        }
    }

    // A valid code that differs by its first symbols, with its check made as rule 4 says.
    fn code_for(first: char, second: char) -> String {
        const ALPHABET: &str = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
        let mut text = format!("{first}{second}MPQ9WX4");
        let sum: usize = text.chars().enumerate().map(|(place, symbol)| (place + 1) * ALPHABET.find(symbol).expect("a symbol")).sum();
        text.push(ALPHABET.chars().nth(3 * sum % 31).expect("the check"));
        assert!(is_code(&text), "{text}");
        text
    }

    fn files(joins: &Joins) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(&joins.dir)
            .map(|entries| entries.filter_map(Result::ok).map(|entry| entry.file_name().to_string_lossy().into_owned()).collect())
            .unwrap_or_default();
        names.sort();
        names
    }

    fn waiting(joins: &Joins) -> Vec<String> {
        files(joins).into_iter().filter(|name| super::is_name(name)).collect()
    }

    #[test]
    fn a_code_is_ten_symbols_with_its_check_and_nothing_else() {
        assert!(is_code(CODE));
        assert!(is_code(&code_for('2', '3')));
        for bad in [
            "K7MPQ9WX4K",        // the check does not hold
            "K7MPQ-9WX4J",       // shown with its hyphen: a link writes none
            "k7mpq9wx4j",        // lowercase
            "K7MPQ9WX4J2",       // too long
            "K7MPQ9WX4",         // too short
            "",                  // nothing
            "K7MPQ9WX4 ",        // a space
            "K7MPQ9WX4J\n",      // a trailing newline
            "K7MPQ9WX0J",        // 0 is not a symbol
            "K7MPQ9WXIJ",        // nor is I
            "K7MPQ9WX4\u{FF2A}", // a full-width letter
        ] {
            assert!(!is_code(bad), "{bad:?}");
        }
        // Any one symbol changed makes the sum no multiple of 31 (the spec's rule 4).
        let others = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
        for place in 0..10 {
            for other in others.chars() {
                let mut changed: Vec<char> = CODE.chars().collect();
                if changed[place] == other {
                    continue;
                }
                changed[place] = other;
                assert!(!is_code(&changed.into_iter().collect::<String>()), "{place} {other}");
            }
        }
    }

    #[test]
    fn closed_means_nothing_is_written() {
        let dir = TempDir::new("join-closed");
        let joins = joins(&dir);
        assert_eq!(joins.submit(CODE, NOW, random(1)), Submitted::Closed);
        assert!(!dir.path().join("join").exists(), "not even the folder");
        // A heartbeat from long ago is no heartbeat.
        assert!(joins.beat(NOW - ALIVE_MS - 1, ""));
        assert!(!joins.running(NOW));
        assert_eq!(joins.submit(CODE, NOW, random(1)), Submitted::Closed);
        assert!(waiting(&joins).is_empty());
    }

    #[test]
    fn the_heartbeat_window_is_ten_seconds() {
        let dir = TempDir::new("join-beat");
        let joins = joins(&dir);
        assert!(!joins.running(NOW));
        assert!(joins.beat(NOW, ""));
        assert!(joins.running(NOW));
        assert!(joins.running(NOW + ALIVE_MS), "at the edge");
        assert!(!joins.running(NOW + ALIVE_MS + 1), "past it");
        assert!(joins.running(NOW - ALIVE_MS), "a clock that went back counts the same");
        assert!(!joins.running(NOW - ALIVE_MS - 1));
        // Touched again, running again.
        assert!(joins.beat(NOW + 60_000, ""));
        assert!(joins.running(NOW + 60_000 + 5_000));
        // The heartbeat is a file of the folder's own, and not a code.
        assert!(waiting(&joins).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_heartbeat_that_is_not_a_plain_file_is_none() {
        let dir = TempDir::new("join-link");
        let joins = joins(&dir);
        fs::create_dir_all(&joins.dir).expect("folder");
        fs::write(dir.path().join("elsewhere"), "x").expect("file");
        std::os::unix::fs::symlink(dir.path().join("elsewhere"), joins.dir.join(HEARTBEAT)).expect("link");
        assert!(!joins.running(NOW));
        // The folder holding a folder by that name is none either.
        fs::remove_file(joins.dir.join(HEARTBEAT)).expect("removed");
        fs::create_dir(joins.dir.join(HEARTBEAT)).expect("folder");
        assert!(!joins.running(NOW));
    }

    // The heartbeat says which environment the app's build connects to, and an extension for another is told apart from one that fits.
    #[test]
    fn the_heartbeat_names_the_apps_environment() {
        let dir = TempDir::new("join-env");
        let joins = joins(&dir);
        assert!(joins.beat(NOW, "staging"));
        assert_eq!(joins.env().as_deref(), Some("staging"));
        assert!(joins.fits(Some("staging")));
        assert!(!joins.fits(Some("local")));
        assert!(joins.fits(None), "an extension that names none fits any app, as it always did");
        // It changes with the build, and a shorter name leaves nothing of the longer one.
        assert!(joins.beat(NOW + 1_500, "local"));
        assert_eq!(joins.env().as_deref(), Some("local"));
        assert!(joins.beat(NOW + 3_000, ""));
        assert_eq!(joins.env(), None);
        assert!(joins.fits(Some("staging")), "an app that names none fits any extension");
        assert_eq!(fs::read(joins.dir.join(HEARTBEAT)).expect("heartbeat"), b"");
        // The time moves with each beat, the word only when it changed.
        assert!(joins.running(NOW + 3_000));
        assert!(waiting(&joins).is_empty(), "the environment is no code");
    }

    #[test]
    fn a_heartbeat_that_holds_anything_but_a_word_names_no_environment() {
        let dir = TempDir::new("join-env-bad");
        let joins = joins(&dir);
        assert!(joins.beat(NOW, ""));
        for held in ["Staging", "stag ing", "staging\n", "stag1", "../x", "abcdefghijklmnopq", "\u{0}"] {
            fs::write(joins.dir.join(HEARTBEAT), held).expect("heartbeat");
            assert_eq!(joins.env(), None, "{held:?}");
            assert!(joins.fits(Some("staging")), "{held:?} is no word: the app fits any");
        }
        assert!(super::is_env("staging") && super::is_env("local"));
        assert!(!super::is_env("") && !super::is_env("Local"));
    }

    // A wake is left only for a running app, taken once with its next ask, and a marker that waited too long is never given.
    #[test]
    fn a_wake_is_left_for_a_running_app_and_taken_once() {
        let dir = TempDir::new("join-wake");
        let joins = joins(&dir);
        assert!(!joins.wake(NOW), "no app runs: nothing is left");
        assert!(!joins.dir.join(WAKE).exists());
        assert!(!joins.take_wake(NOW));
        assert!(joins.beat(NOW, ""));
        assert!(joins.wake(NOW + 1_000));
        assert!(joins.take_wake(NOW + 2_000));
        assert!(!joins.take_wake(NOW + 2_000), "given once");
        assert!(!joins.dir.join(WAKE).exists());
        // The marker is no code, and no code is a marker.
        assert!(joins.wake(NOW + 3_000));
        assert!(waiting(&joins).is_empty());
        assert!(joins.take_wake(NOW + 3_000 + WAKE_LIFETIME_MS - 1), "just inside its life");
        assert!(joins.wake(NOW + 4_000));
        assert!(!joins.take_wake(NOW + 4_000 + WAKE_LIFETIME_MS), "too old: deleted, not given");
        assert!(!joins.dir.join(WAKE).exists());
    }

    #[cfg(unix)]
    #[test]
    fn written_whole_with_the_right_modes() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new("join-modes");
        let joins = joins(&dir);
        assert!(joins.beat(NOW, ""));
        assert_eq!(joins.submit(CODE, NOW, random(2)), Submitted::Running);
        let mode = |path: &std::path::Path| fs::metadata(path).expect("metadata").permissions().mode() & 0o777;
        assert_eq!(mode(&joins.dir), 0o700, "the folder");
        assert_eq!(mode(&joins.dir.join(HEARTBEAT)), 0o600, "the heartbeat");
        let names = waiting(&joins);
        assert_eq!(names.len(), 1);
        assert_eq!(names[0].len(), 16, "a fresh random id");
        assert_eq!(mode(&joins.dir.join(&names[0])), 0o600, "the code's file");
        let held: serde_json::Value = serde_json::from_slice(&fs::read(joins.dir.join(&names[0])).expect("file")).expect("json");
        assert_eq!(held, json!({"code": CODE, "at": NOW}));
        assert_eq!(files(&joins).len(), 2, "the heartbeat and the code: no temporary file is left");
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_with_a_loose_mode_is_tightened() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new("join-loose");
        let joins = joins(&dir);
        fs::create_dir_all(&joins.dir).expect("folder");
        fs::set_permissions(&joins.dir, fs::Permissions::from_mode(0o755)).expect("loosened");
        assert!(joins.beat(NOW, ""));
        assert_eq!(fs::metadata(&joins.dir).expect("metadata").permissions().mode() & 0o777, 0o700);
    }

    #[test]
    fn only_a_code_is_written() {
        let dir = TempDir::new("join-bad");
        let joins = joins(&dir);
        assert!(joins.beat(NOW, ""));
        for bad in ["K7MPQ9WX4K", "K7MPQ-9WX4J", "k7mpq9wx4j", "K7MPQ9WX4J2", "", "../../../etc/passwd"] {
            assert_eq!(joins.submit(bad, NOW, random(3)), Submitted::Refused, "{bad:?}");
        }
        assert!(waiting(&joins).is_empty());
        // No random bytes, or all of one value, writes nothing.
        assert_eq!(joins.submit(CODE, NOW, |_| false), Submitted::Refused);
        assert_eq!(
            joins.submit(CODE, NOW, |bytes| {
                bytes.fill(7);
                true
            }),
            Submitted::Refused
        );
        assert!(waiting(&joins).is_empty());
    }

    #[test]
    fn four_wait_at_most() {
        let dir = TempDir::new("join-cap");
        let joins = joins(&dir);
        assert!(joins.beat(NOW, ""));
        for (seed, second) in ['3', '4', '5', '6'].into_iter().enumerate() {
            assert_eq!(joins.submit(&code_for('2', second), NOW + seed as u64, random(seed as u8)), Submitted::Running);
        }
        assert_eq!(joins.submit(CODE, NOW + 10, random(9)), Submitted::Refused, "a fifth");
        assert_eq!(waiting(&joins).len(), 4);
        // One taken, one may come.
        assert!(joins.beat(NOW + 11, ""));
        assert!(joins.take(NOW + 11).is_some());
        assert_eq!(joins.submit(CODE, NOW + 12, random(9)), Submitted::Running);
        assert_eq!(waiting(&joins).len(), 4);
    }

    #[test]
    fn stale_codes_do_not_hold_a_place_and_are_never_given() {
        let dir = TempDir::new("join-stale");
        let joins = joins(&dir);
        assert!(joins.beat(NOW, ""));
        for (seed, second) in ['3', '4', '5', '6'].into_iter().enumerate() {
            assert_eq!(joins.submit(&code_for('2', second), NOW, random(seed as u8)), Submitted::Running);
        }
        let later = NOW + LIFETIME_MS;
        assert!(joins.beat(later, ""));
        // At 90 seconds they are stale: a new one is let in, and the stale ones are gone.
        assert_eq!(joins.submit(CODE, later, random(9)), Submitted::Running);
        assert_eq!(waiting(&joins).len(), 1, "the four stale ones were deleted");
        assert_eq!(joins.take(later).as_deref(), Some(CODE));
    }

    #[test]
    fn a_code_is_given_at_89_seconds_and_not_at_90_and_its_file_goes() {
        let dir = TempDir::new("join-age");
        let joins = joins(&dir);
        assert!(joins.beat(NOW, ""));
        assert_eq!(joins.submit(CODE, NOW, random(1)), Submitted::Running);
        assert_eq!(joins.take(NOW + LIFETIME_MS), None, "ninety seconds old");
        assert!(waiting(&joins).is_empty(), "deleted, not left");
        assert_eq!(joins.submit(CODE, NOW, random(2)), Submitted::Running);
        assert_eq!(joins.take(NOW + LIFETIME_MS - 1).as_deref(), Some(CODE));
    }

    #[test]
    fn a_code_is_taken_once_and_the_oldest_first() {
        let dir = TempDir::new("join-once");
        let joins = joins(&dir);
        assert!(joins.beat(NOW, ""));
        assert_eq!(joins.take(NOW), None, "nothing waits");
        let (first, second) = (code_for('2', '3'), code_for('2', '4'));
        assert_eq!(joins.submit(&second, NOW + 5, random(2)), Submitted::Running);
        assert_eq!(joins.submit(&first, NOW + 1, random(1)), Submitted::Running);
        assert_eq!(joins.take(NOW + 6).as_deref(), Some(first.as_str()), "the oldest by its time");
        assert_eq!(joins.take(NOW + 6).as_deref(), Some(second.as_str()));
        assert_eq!(joins.take(NOW + 6), None, "once");
        assert!(waiting(&joins).is_empty());
    }

    #[test]
    fn a_file_that_holds_no_code_is_deleted_not_given() {
        let dir = TempDir::new("join-junk");
        let joins = joins(&dir);
        assert!(joins.beat(NOW, ""));
        let name = |n: u8| format!("{n:016x}");
        for (n, text) in [
            (1, String::from("not json")),
            (2, json!({"code": "K7MPQ9WX4K", "at": NOW}).to_string()),
            (3, json!({"code": CODE}).to_string()),
            (4, json!({"code": CODE, "at": NOW, "extra": 1}).to_string()),
            (5, json!({"code": CODE, "at": "now"}).to_string()),
            (6, json!({"code": CODE, "at": NOW + ALIVE_MS + 1}).to_string()),
            (7, " ".repeat(500)),
        ] {
            fs::write(joins.dir.join(name(n)), text).expect("written");
        }
        fs::write(joins.dir.join("notes.txt"), "left alone").expect("written");
        assert_eq!(joins.take(NOW), None);
        assert!(waiting(&joins).is_empty(), "every one deleted");
        assert!(files(&joins).contains(&String::from("notes.txt")), "a file that is no code's is not touched");
    }

    #[test]
    fn a_heartbeat_is_not_a_code() {
        let dir = TempDir::new("join-alive");
        let joins = joins(&dir);
        assert!(joins.beat(NOW, ""));
        fs::write(joins.dir.join(HEARTBEAT), json!({"code": CODE, "at": NOW}).to_string()).expect("written");
        assert_eq!(joins.take(NOW), None);
        assert!(joins.dir.join(HEARTBEAT).exists());
    }

    // Nothing here prints, and no answer or state carries a code: the log's own type takes no text made at run time, and this file never
    // reaches for another way out.
    #[test]
    fn the_code_reaches_no_log() {
        let source = include_str!("join.rs");
        let shipped = source.split("#[cfg(test)]").next().expect("the file");
        for banned in ["eprintln!", "println!", "print!", "dbg!", "log::event", "tracing", "{code"] {
            assert!(!shipped.contains(banned), "{banned}");
        }
        assert!(!format!("{:?}", Submitted::Refused).contains(CODE));
    }
}
