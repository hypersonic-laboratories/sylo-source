//! The agent's own log, content-free by type as the host's is (`hands::log`): an event is a name fixed in the program and named numbers, so
//! no path, address, argument or anything of the person's can reach it. Each line goes to standard error, for whoever runs the agent by hand,
//! and to a file of the day in `home/logs/` (`agent-<days since the epoch>.log`, 0600), which never leaves this computer. Files older than seven
//! days are removed, and so are the oldest while all of them hold more than 10 MB; a day's file stops taking lines at its share of that, and
//! says so once.
//!
//! On Windows the file is all there may be: a build with no console has no standard error, and a run whose standard error is a pipe nobody reads any more
//! must not end for it, as `eprintln!` would with a panic (`said`).
//!
//! The same rules keep the error reports' local copies (`reports-<UTC date>.log`, `keeper::report`) and the runtime's own log lines
//! (`runtime-<UTC date>.log`, `supervise::output`), each a family of files of its own, with its own 10 MB (`Days`).

use std::fs::{self, File};
use std::io::{Read as _, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

/// How many days of files are kept.
const DAYS: u64 = 7;
/// The most every file together holds.
const MAX_TOTAL: u64 = 10 * 1024 * 1024;
/// The most one day's file takes: its share of the total.
const MAX_DAY: u64 = MAX_TOTAL / DAYS;
const PREFIX: &str = "agent-";
const SUFFIX: &str = ".log";
pub const MS_A_DAY: u64 = 24 * 60 * 60 * 1000;

/// Where the agent's events go: the log, or what a test records.
pub trait Sink: Send + Sync {
    fn event(&self, name: &'static str, fields: &[(&'static str, u64)]);

    /// Lets go of the file this sink holds open, so the folder it is in can be deleted (Windows keeps a deleted file's folder while a handle is open).
    fn release(&self) {}
}

/// The open day's file.
struct Day {
    day: u64,
    file: File,
    bytes: u64,
    full: bool,
}

/// How a family of files names its days.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dated {
    /// Days since the epoch, as the agent's own log has always named them (`agent-20400.log`).
    Count,
    /// The UTC date (`reports-2025-11-08.log`).
    Date,
}

impl Dated {
    fn stem(self, day: u64) -> String {
        match self {
            Self::Count => day.to_string(),
            Self::Date => date(day),
        }
    }

    fn day(self, stem: &str) -> Option<u64> {
        match self {
            Self::Count => stem.parse().ok(),
            Self::Date => day_of_date(stem),
        }
    }
}

/// `days` after 1970-01-01 as `YYYY-MM-DD`.
pub fn date(days: u64) -> String {
    let (year, month, day) = crate::hands::files::civil(days);
    format!("{year:04}-{month:02}-{day:02}")
}

/// The day `date` writes as `text`, and `None` for any other text: another layout, or a day no calendar has (`2026-02-30`).
fn day_of_date(text: &str) -> Option<u64> {
    let bytes = text.as_bytes();
    let digits = |range: std::ops::Range<usize>| bytes.get(range).filter(|part| part.iter().all(u8::is_ascii_digit));
    let number = |part: &[u8]| part.iter().fold(0_u64, |sum, digit| sum * 10 + u64::from(digit - b'0'));
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let (year, month, day) = (number(digits(0..4)?), number(digits(5..7)?), number(digits(8..10)?));
    if year < 1970 || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    // Howard Hinnant's `days_from_civil`, the inverse of `civil`, for years from 1970: March first, so a leap day ends its year.
    let year_of_march = if month <= 2 { year - 1 } else { year };
    let (era, of_era) = (year_of_march / 400, year_of_march % 400);
    let of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let days = (era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year).checked_sub(719_468)?;
    (date(days) == text).then_some(days)
}

/// One file a day of one name in a folder, kept as the agent's log is: none older than `DAYS`, the oldest removed while all of them hold more than
/// `MAX_TOTAL`, and a day's file taking no more than its share.
pub struct Days {
    dir: PathBuf,
    prefix: &'static str,
    dated: Dated,
    open: Mutex<Option<Day>>,
}

impl Days {
    /// The files `<prefix><day>.log` in `dir`, their day named as `dated` says.
    pub fn new(dir: &Path, prefix: &'static str, dated: Dated) -> Self {
        Self { dir: dir.to_path_buf(), prefix, dated, open: Mutex::new(None) }
    }

    fn path(&self, day: u64) -> PathBuf {
        self.dir.join(format!("{}{}{SUFFIX}", self.prefix, self.dated.stem(day)))
    }

    /// The day's file, opened for appending (made 0600), after the old ones are tidied away.
    fn open(&self, day: u64) -> Option<Day> {
        self.tidy(day);
        let file = super::private::append_file(&self.path(day)).ok()?;
        let bytes = file.metadata().map(|found| found.len()).unwrap_or_default();
        Some(Day { day, file, bytes, full: bytes >= MAX_DAY })
    }

    /// Removes the files older than `DAYS` before `today`, then the oldest while all of them hold more than `MAX_TOTAL`.
    fn tidy(&self, today: u64) {
        let Ok(entries) = fs::read_dir(&self.dir) else { return };
        let mut kept: Vec<(u64, u64, PathBuf)> = Vec::new();
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(day) =
                name.to_str().and_then(|name| name.strip_prefix(self.prefix)).and_then(|rest| rest.strip_suffix(SUFFIX)).and_then(|stem| self.dated.day(stem))
            else {
                continue;
            };
            let path = entry.path();
            if today.saturating_sub(day) >= DAYS {
                let _ = fs::remove_file(&path);
            } else {
                kept.push((day, entry.metadata().map(|found| found.len()).unwrap_or_default(), path));
            }
        }
        kept.sort();
        let mut total: u64 = kept.iter().map(|(_, bytes, _)| bytes).sum();
        for (_, bytes, path) in &kept {
            if total <= MAX_TOTAL {
                break;
            }
            let _ = fs::remove_file(path);
            total = total.saturating_sub(*bytes);
        }
    }

    /// Closes the open day's file; the next append opens it again.
    pub fn close(&self) {
        *self.open.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }

    /// What `day`'s file holds, as much as a day's share at most: nothing for a day with no file, or one that is a link.
    pub fn read(&self, day: u64) -> String {
        let mut text = Vec::new();
        if let Ok(file) = super::private::read_file(&self.path(day)) {
            let _ = file.take(MAX_DAY).read_to_end(&mut text);
        }
        String::from_utf8_lossy(&text).into_owned()
    }

    /// Appends `text` to `today`'s file while it has room for it. The first that finds none marks the day full and writes `full` in its place,
    /// when there is one; nothing more is taken that day. Whether `text` was written.
    pub fn append(&self, today: u64, text: &str, full: Option<&str>) -> bool {
        let mut open = self.open.lock().unwrap_or_else(PoisonError::into_inner);
        if open.as_ref().is_none_or(|day| day.day != today) {
            *open = self.open(today);
        }
        let Some(day) = open.as_mut() else { return false };
        if day.full {
            return false;
        }
        let (text, taken) = if day.bytes.saturating_add(text.len() as u64) > MAX_DAY {
            day.full = true;
            (full.unwrap_or_default(), false)
        } else {
            (text, true)
        };
        let written = day.file.write_all(text.as_bytes()).is_ok();
        if written {
            day.bytes = day.bytes.saturating_add(text.len() as u64);
        }
        taken && written
    }
}

/// The agent's log in `home/logs/`.
pub struct Log {
    days: Days,
    clock: Box<dyn Fn() -> u64 + Send + Sync>,
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX)).unwrap_or_default()
}

impl Log {
    /// The log in `dir`, which the home's places made.
    pub fn new(dir: &Path) -> Self {
        Self::with_clock(dir, Box::new(now_ms))
    }

    fn with_clock(dir: &Path, clock: Box<dyn Fn() -> u64 + Send + Sync>) -> Self {
        Self { days: Days::new(dir, PREFIX, Dated::Count), clock }
    }

    fn write(&self, line: &str) {
        let at = (self.clock)();
        self.days.append(at / MS_A_DAY, &format!("{at} {line}\n"), Some(&format!("{at} home.log.full\n")));
    }
}

impl Sink for Log {
    fn event(&self, name: &'static str, fields: &[(&'static str, u64)]) {
        said(name, fields);
        self.write(&line(name, fields));
    }

    fn release(&self) {
        self.days.close();
    }
}

fn line(name: &'static str, fields: &[(&'static str, u64)]) -> String {
    fields.iter().fold(String::from(name), |line, (field, value)| format!("{line} {field}={value}"))
}

/// One event for whoever runs the agent by hand.
#[cfg(target_os = "macos")]
pub fn said(name: &'static str, fields: &[(&'static str, u64)]) {
    crate::hands::log::event(name, fields);
}

/// One event for whoever runs the agent by hand, if anyone can hear it: nothing the agent does waits on that.
#[cfg(target_os = "windows")]
pub fn said(name: &'static str, fields: &[(&'static str, u64)]) {
    let _ = writeln!(std::io::stderr(), "{}", line(name, fields));
}

/// What a test's agent said, in order.
#[cfg(test)]
#[derive(Default)]
pub struct Recorded(pub Mutex<Vec<String>>);

#[cfg(test)]
impl Recorded {
    pub fn lines(&self) -> Vec<String> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    pub fn has(&self, name: &str) -> bool {
        self.lines().iter().any(|line| line.split(' ').next() == Some(name))
    }
}

/// A sink that keeps nothing: for a read that has nothing to say.
pub struct Discard;

impl Sink for Discard {
    fn event(&self, _: &'static str, _: &[(&'static str, u64)]) {}
}

#[cfg(test)]
impl Sink for Recorded {
    fn event(&self, name: &'static str, fields: &[(&'static str, u64)]) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).push(line(name, fields));
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::{Dated, Days, Log, MAX_DAY, MS_A_DAY, Sink, date, day_of_date};
    use crate::hands::testing::TempDir;

    // A clock each test sets for its own log.
    fn clock(at: u64) -> (Arc<AtomicU64>, Box<dyn Fn() -> u64 + Send + Sync>) {
        let now = Arc::new(AtomicU64::new(at));
        let read = Arc::clone(&now);
        (now, Box::new(move || read.load(Ordering::SeqCst)))
    }

    #[test]
    fn a_line_is_a_fixed_name_and_numbers_kept_a_week_and_ten_megabytes_at_most() {
        let dir = TempDir::new("home-logs");
        let (now, clock) = clock(20_000 * MS_A_DAY + 5);
        let log = Log::with_clock(dir.path(), clock);
        log.event("home.runtime.started", &[("restarts", 2)]);
        let today = dir.path().join("agent-20000.log");
        assert_eq!(fs::read_to_string(&today).expect("the day's file"), format!("{} home.runtime.started restarts=2\n", 20_000 * MS_A_DAY + 5));
        #[cfg(unix)]
        assert_eq!(fs::metadata(&today).expect("there").permissions().mode() & 0o777, 0o600);
        #[cfg(windows)]
        assert!(super::super::private::look(&today).expect("there").private, "the person's alone");
        // A week on, a new day's file, and the old one is gone; a file of another name is left alone.
        fs::write(dir.path().join("other.txt"), b"x").expect("a file");
        now.store(20_007 * MS_A_DAY, Ordering::SeqCst);
        log.event("home.runtime.started", &[]);
        assert!(!today.exists());
        assert!(dir.path().join("agent-20007.log").exists() && dir.path().join("other.txt").exists());
    }

    #[test]
    fn a_full_day_says_so_once_and_takes_no_more() {
        let dir = TempDir::new("home-logs-full");
        let path = dir.path().join("agent-30000.log");
        fs::write(&path, vec![b'x'; usize::try_from(MAX_DAY - 10).expect("a size")]).expect("nearly full");
        let log = Log::with_clock(dir.path(), clock(30_000 * MS_A_DAY).1);
        log.event("home.bridge.refused", &[("reason", 1)]);
        log.event("home.bridge.refused", &[("reason", 1)]);
        let text = fs::read_to_string(&path).expect("the file");
        assert_eq!(text.matches("home.log.full").count(), 1);
        assert!(!text.contains("home.bridge.refused"));
    }

    #[test]
    fn the_oldest_files_go_while_all_hold_too_much() {
        let dir = TempDir::new("home-logs-total");
        for day in 40_000..40_006 {
            fs::write(dir.path().join(format!("agent-{day}.log")), vec![b'x'; 2 * 1024 * 1024]).expect("a day's file");
        }
        Log::with_clock(dir.path(), clock(40_006 * MS_A_DAY).1).event("home.agent.started", &[]);
        let mut left: Vec<String> =
            fs::read_dir(dir.path()).expect("the folder").map(|entry| entry.expect("an entry").file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert_eq!(left, ["agent-40001.log", "agent-40002.log", "agent-40003.log", "agent-40004.log", "agent-40005.log", "agent-40006.log"]);
    }

    #[test]
    fn a_date_is_the_utc_calendars_and_reads_back_as_its_day_alone() {
        assert_eq!(date(0), "1970-01-01");
        assert_eq!(date(11_016), "2000-02-29", "a century that is a leap year");
        assert_eq!(date(20_763), "2026-11-06");
        for day in (0..80_000).step_by(7).chain([59, 11_016, 47_540]) {
            assert_eq!(day_of_date(&date(day)), Some(day), "{day}");
        }
        for text in ["2026-02-29", "2100-02-29", "2026-13-01", "2026-00-10", "2026-11-00", "1969-12-31", "2026-11-6", "2026-11-06 ", "20261106xx", "+026-11-06"]
        {
            assert_eq!(day_of_date(text), None, "{text}");
        }
    }

    #[test]
    fn a_family_named_by_date_is_kept_by_the_same_rules_and_apart_from_the_agents_own() {
        let dir = TempDir::new("home-logs-dated");
        let days = Days::new(dir.path(), "reports-", Dated::Date);
        assert!(days.append(20_763, "{}\n", None));
        let today = dir.path().join("reports-2026-11-06.log");
        assert_eq!(fs::read_to_string(&today).expect("the day's file"), "{}\n");
        #[cfg(unix)]
        assert_eq!(fs::metadata(&today).expect("there").permissions().mode() & 0o777, 0o600);
        #[cfg(windows)]
        assert!(super::super::private::look(&today).expect("there").private, "the person's alone");
        for other in ["agent-20763.log", "reports-2026-02-30.log", "reports-20763.log"] {
            fs::write(dir.path().join(other), b"x").expect("another family's file, or no day's");
        }
        // A week on, a new day's file, and the old one is gone; the others are no day of this family's.
        let next = Days::new(dir.path(), "reports-", Dated::Date);
        assert!(next.append(20_770, "{}\n", None));
        assert!(!today.exists());
        for left in ["reports-2026-11-13.log", "agent-20763.log", "reports-2026-02-30.log", "reports-20763.log"] {
            assert!(dir.path().join(left).exists(), "{left}");
        }
        for day in 20_771..20_777 {
            fs::write(dir.path().join(format!("reports-{}.log", date(day))), vec![b'x'; 2 * 1024 * 1024]).expect("a day's file");
        }
        assert!(Days::new(dir.path(), "reports-", Dated::Date).append(20_777, "{}\n", None));
        assert!(!dir.path().join("reports-2026-11-13.log").exists() && !dir.path().join(format!("reports-{}.log", date(20_771))).exists(), "the oldest go");
        assert!(dir.path().join(format!("reports-{}.log", date(20_772))).exists());
    }

    #[test]
    fn a_full_day_with_nothing_to_say_takes_no_more() {
        let dir = TempDir::new("home-logs-dated-full");
        let path = dir.path().join("reports-2026-11-06.log");
        fs::write(&path, vec![b'x'; usize::try_from(MAX_DAY - 10).expect("a size")]).expect("nearly full");
        let days = Days::new(dir.path(), "reports-", Dated::Date);
        assert!(!days.append(20_763, "0123456789\n", None), "one byte past its share");
        assert!(!days.append(20_763, "{}\n", None), "and the day stays full");
        assert_eq!(fs::metadata(&path).expect("the file").len(), MAX_DAY - 10);
    }
}
