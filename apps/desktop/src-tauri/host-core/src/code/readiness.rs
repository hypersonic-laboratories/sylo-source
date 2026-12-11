//! How Remote stands on this computer, in one word (`Word`), for the person's other devices: the first of these that holds, in the order a person has to
//! fix things in (`ORDER`). Every signal is the program's own answer or the host's own observation, and nothing of the account is kept:
//!
//! - `claude auth status` is read for three members only (`loggedIn`, `authMethod`, `loginExpiresAt`); every other member, the address included, is dropped
//!   as it is parsed. It runs on a setup look and after an `authentication_failed`, never on a timer.
//! - The error kinds of a run's stream and of a session's transcript (`assistant` lines with an `error`, `rate_limit_event`) say a usage limit, a credit
//!   that ran out, an account the program refuses, or a sign-in that was revoked. A kind that is a problem of one run alone (`overloaded`, `server_error`,
//!   `invalid_request`, `model_not_found`, `max_output_tokens`, `unknown`) and any value not known here is no state. The text of a message is never read.
//! - One flag file, `claude-seen-login`, present or absent and empty, tells a program that was signed in and is not (`signed_out`) from one that never was
//!   (`no_login`).
//!
//! The host sends the word whole, on a change. Logs here are codes only: nothing in this module prints a value it read.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::setup::{Cause, Phase};

/// The words the host sends (`host_status.remote.state`), in `ORDER`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Word {
    /// The person's own Off on this computer.
    RemoteOff,
    /// Sylo on this computer cannot serve Remote as it is (its part of the setup does not start): the app is to be updated or started again.
    UpdateSylo,
    NoClaude,
    NeedsSetup,
    /// Was signed in, now is not (or the sign-in expired or was revoked).
    SignedOut,
    /// Never had a way in.
    NoLogin,
    OutOfCredits,
    Account,
    /// A usage limit: reading works and new work waits.
    Limit,
    /// Full Disk Access is missing, computer-wide.
    NeedsAccess,
    Ready,
}

/// Every word, first to last: the one shown is the first that holds.
pub const ORDER: [Word; 11] = [
    Word::RemoteOff,
    Word::UpdateSylo,
    Word::NoClaude,
    Word::NeedsSetup,
    Word::SignedOut,
    Word::NoLogin,
    Word::OutOfCredits,
    Word::Account,
    Word::Limit,
    Word::NeedsAccess,
    Word::Ready,
];

impl Word {
    pub const fn name(self) -> &'static str {
        match self {
            Self::RemoteOff => "remote_off",
            Self::UpdateSylo => "update_sylo",
            Self::NoClaude => "no_claude",
            Self::NeedsSetup => "needs_setup",
            Self::SignedOut => "signed_out",
            Self::NoLogin => "no_login",
            Self::OutOfCredits => "out_of_credits",
            Self::Account => "account",
            Self::Limit => "limit",
            Self::NeedsAccess => "needs_access",
            Self::Ready => "ready",
        }
    }
}

/// The host's one word, and when a limit ends (seconds since the epoch) where it is known: `until` only ever goes with `Limit`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Remote {
    pub word: Word,
    pub until: Option<u64>,
}

impl Remote {
    /// The time as the frames carry times: `2026-11-13T09:30:00.000Z`.
    pub fn until_iso(&self) -> Option<String> {
        self.until.filter(|_| self.word == Word::Limit).map(iso)
    }
}

/// The kind of sign-in `auth status` named, as far as billing is concerned.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    /// A key the person pays for by use: an empty balance is `out_of_credits`.
    ApiKey,
    /// A subscription login: a billing error is the plan's, which is `account`.
    Subscription,
    /// Anything else (a gateway, a cloud provider, a word not known here): a billing error says nothing.
    Other,
}

/// What `auth status` said, and nothing more: no address, organisation, name or path.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AuthRead {
    pub logged_in: bool,
    pub method: Method,
    /// When the sign-in ends, in seconds since the epoch, when the program said.
    pub expires_at: Option<u64>,
}

/// Reads the program's `auth status` answer strictly: an object whose `loggedIn` is a boolean, else nothing is known. Of every other member only
/// `authMethod` (a short plain word) and `loginExpiresAt` (a number of seconds or milliseconds, or a UTC time) are read, and a member of another shape is
/// as if it were absent.
pub fn parse_auth(printed: &str) -> Option<AuthRead> {
    let Ok(Value::Object(members)) = serde_json::from_str::<Value>(printed) else { return None };
    let Some(Value::Bool(logged_in)) = members.get("loggedIn") else { return None };
    let method = members
        .get("authMethod")
        .and_then(Value::as_str)
        .filter(|method| method.len() <= 32 && method.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte)))
        .map_or(Method::Other, method_of);
    let expires_at = members.get("loginExpiresAt").and_then(|value| match value {
        Value::Number(number) => number.as_u64().map(|at| if at >= 100_000_000_000 { at / 1000 } else { at }),
        Value::String(text) => parse_iso(text),
        _ => None,
    });
    Some(AuthRead { logged_in: *logged_in, method, expires_at })
}

fn method_of(word: &str) -> Method {
    let word = word.to_ascii_lowercase();
    if word.contains("api_key") || word.contains("apikey") || word == "console" {
        Method::ApiKey
    } else if matches!(word.as_str(), "claude.ai" | "claude_ai" | "oauth_token" | "oauth" | "subscription" | "setup_token") {
        Method::Subscription
    } else {
        Method::Other
    }
}

/// What the person's Claude Code is told to have done, from a line of a run's stream or of a session's transcript.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Observed {
    /// Nothing that bears on the word.
    Nothing,
    /// Something changed the word.
    Changed,
    /// The sign-in was refused: `auth status` is worth asking once now (`Signals::wants_auth_look`).
    Refused,
}

/// Where the host's own settings and setup stand, as far as they bear on the word.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Facts {
    /// The person's own Off on this computer, as policy gives it.
    pub remote_off: bool,
    /// Full Disk Access is not granted (macOS).
    pub needs_access: bool,
}

// What each kind of error does to the word.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    SignedOut,
    Limit,
    Billing,
    Account,
    // A problem of one run, or a word not known here.
    None,
}

fn kind_of(error: &str) -> Kind {
    match error {
        "authentication_failed" => Kind::SignedOut,
        "rate_limit" => Kind::Limit,
        "billing_error" => Kind::Billing,
        "account_on_hold" | "oauth_org_not_allowed" | "verification_required" | "cloud_credential_error" => Kind::Account,
        _ => Kind::None,
    }
}

#[derive(Default)]
struct Inner {
    setup: Option<Phase>,
    auth: Option<AuthRead>,
    // The sign-in that a run or transcript said was refused, and what `auth status` said of it then: it holds until a run works, or until the program
    // names a different sign-in (a revoked token still reads `loggedIn: true`, so the same answer again is no news).
    refused: Option<Option<AuthRead>>,
    limit: Option<Option<u64>>,
    billing: bool,
    // The sign-in an account problem was seen under: another method clears it.
    account: Option<Option<Method>>,
    wants_look: bool,
}

/// The signals, shared by what feeds them (the setup look, the runs' streams, the transcripts) and what reads the word.
pub struct Signals {
    inner: Mutex<Inner>,
    // The folder of the one flag file; none and the flag is neither read nor written (a word of `no_login` then stands for both).
    seen: Option<PathBuf>,
    changed: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

/// The name of the flag file: a program that was signed in once has it.
pub const SEEN_FILE: &str = "claude-seen-login";

impl Signals {
    /// Signals that keep the flag file in `dir`, the host's own private folder.
    pub fn new(dir: Option<PathBuf>) -> Arc<Self> {
        Arc::new(Self { inner: Mutex::default(), seen: dir, changed: Mutex::new(None) })
    }

    /// Calls `told` after the word may have changed (never while a lock is held), so the host says it.
    pub fn on_change(&self, told: impl Fn() + Send + Sync + 'static) {
        *self.changed.lock().unwrap_or_else(PoisonError::into_inner) = Some(Arc::new(told));
    }

    fn tell(&self) {
        let told = self.changed.lock().unwrap_or_else(PoisonError::into_inner).clone();
        if let Some(told) = told {
            told();
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn was_signed_in(&self) -> bool {
        self.seen.as_ref().is_some_and(|dir| dir.join(SEEN_FILE).exists())
    }

    fn note_signed_in(&self) {
        let Some(dir) = &self.seen else { return };
        let path = dir.join(SEEN_FILE);
        if !path.exists() {
            // Present or absent is all it says, so a file that cannot be made only costs the difference between two words.
            let _ = fs::create_dir_all(dir);
            let _ = fs::write(&path, b"");
        }
    }

    /// Where the setup stands, from a look (rules 106 and 107). `None` forgets it.
    pub fn observe_setup(&self, phase: Option<Phase>) {
        let changed = {
            let mut inner = self.lock();
            let changed = inner.setup != phase;
            inner.setup = phase;
            changed
        };
        if changed {
            self.tell();
        }
    }

    /// What `auth status` said. A yes writes the flag; a no is `signed_out` when the flag is there and `no_login` when it is not. A yes clears a refusal
    /// only when it names a different sign-in than the one refused, and an account problem only when the method changed.
    pub fn observe_auth(&self, read: Option<AuthRead>) {
        if read.is_some_and(|read| read.logged_in) {
            self.note_signed_in();
        }
        let changed = {
            let mut inner = self.lock();
            let before = (inner.auth, inner.refused.is_some(), inner.account.is_some());
            inner.auth = read;
            if let (Some(read), Some(refused)) = (read, inner.refused)
                && read.logged_in
                && Some(read) != refused
            {
                inner.refused = None;
            }
            if let (Some(read), Some(Some(method))) = (read, inner.account)
                && read.method != method
            {
                inner.account = None;
            }
            inner.wants_look = false;
            before != (inner.auth, inner.refused.is_some(), inner.account.is_some())
        };
        if changed {
            self.tell();
        }
    }

    /// Whether `auth status` is worth asking now: a sign-in was refused and it has not been asked since.
    pub fn wants_auth_look(&self) -> bool {
        self.lock().wants_look
    }

    // Takes the one look a refusal asks for: true once, so a refusal is looked into by one `auth status` and the same line seen again asks for none.
    fn take_auth_look(&self) -> bool {
        std::mem::take(&mut self.lock().wants_look)
    }

    /// A line of a host-started run's stream (`stream-json`), or of a session's transcript when `transcript` (which counts an `assistant` line as an error
    /// only when it says `isApiErrorMessage`). The text of a message is never read.
    pub fn observe_line(&self, line: &str, transcript: bool) -> Observed {
        let Ok(Value::Object(members)) = serde_json::from_str::<Value>(line) else { return Observed::Nothing };
        let observed = match members.get("type").and_then(Value::as_str) {
            Some("assistant") => {
                let error = members.get("error").and_then(Value::as_str);
                let is_error = !transcript || members.get("isApiErrorMessage") == Some(&Value::Bool(true));
                match error.filter(|_| is_error) {
                    Some(error) => self.failed(kind_of(error)),
                    None if error.is_none() && !members.contains_key("isApiErrorMessage") => self.worked(),
                    None => Observed::Nothing,
                }
            }
            Some("result") if !transcript && members.get("is_error") == Some(&Value::Bool(false)) => self.worked(),
            Some("rate_limit_event") if !transcript => self.rate_limited(members.get("rate_limit_info")),
            _ => Observed::Nothing,
        };
        if observed != Observed::Nothing {
            self.tell();
        }
        observed
    }

    // `rate_limit_info`: only a rejection counts, and it ends when `resetsAt` (seconds) says.
    fn rate_limited(&self, info: Option<&Value>) -> Observed {
        let Some(info) = info.and_then(Value::as_object) else { return Observed::Nothing };
        if info.get("status").and_then(Value::as_str) != Some("rejected") {
            return Observed::Nothing;
        }
        let until = info.get("resetsAt").and_then(Value::as_u64).filter(|at| *at < 100_000_000_000);
        self.lock().limit = Some(until);
        Observed::Changed
    }

    fn failed(&self, kind: Kind) -> Observed {
        let mut inner = self.lock();
        match kind {
            Kind::SignedOut => {
                let at = inner.auth;
                inner.refused = Some(at);
                inner.wants_look = true;
                Observed::Refused
            }
            // A rejection that carried its end already stands: the line that says only that there is a limit does not blur it.
            Kind::Limit => {
                inner.limit.get_or_insert(None);
                Observed::Changed
            }
            Kind::Billing => {
                inner.billing = true;
                Observed::Changed
            }
            Kind::Account => {
                let method = inner.auth.map(|read| read.method);
                inner.account = Some(method);
                Observed::Changed
            }
            Kind::None => Observed::Nothing,
        }
    }

    /// A run worked (a result without an error, or an assistant line without one): what a run's errors said is over.
    pub fn observe_success(&self) -> Observed {
        let observed = self.worked();
        if observed != Observed::Nothing {
            self.tell();
        }
        observed
    }

    fn worked(&self) -> Observed {
        let mut inner = self.lock();
        let held = inner.refused.is_some() || inner.limit.is_some() || inner.billing || inner.account.is_some();
        inner.refused = None;
        inner.limit = None;
        inner.billing = false;
        inner.account = None;
        if held { Observed::Changed } else { Observed::Nothing }
    }

    /// The word now, by `ORDER`: the first that holds. `now` is seconds since the epoch.
    pub fn shown(&self, facts: Facts, now: u64) -> Remote {
        let inner = self.lock();
        shown(&self.words(&inner, facts, now))
    }

    fn words(&self, inner: &Inner, facts: Facts, now: u64) -> Vec<Remote> {
        let mut held = Vec::new();
        let mut hold = |word, until| held.push(Remote { word, until });
        if facts.remote_off {
            hold(Word::RemoteOff, None);
        }
        match inner.setup {
            Some(Phase::NotFound) => hold(Word::NoClaude, None),
            #[cfg(test)]
            Some(Phase::Broken(Cause::NoServer)) => hold(Word::UpdateSylo, None),
            #[cfg(test)]
            Some(Phase::NotSetUp | Phase::Broken(Cause::Stale | Cause::NotConnecting | Cause::Failed)) => hold(Word::NeedsSetup, None),
            Some(Phase::Broken(Cause::Temporary)) => hold(Word::NeedsSetup, None),
            // `SignedOut` is `auth status`'s to say, below; a setup that is ready has no word.
            Some(Phase::SignedOut | Phase::Ready) | None => {}
        }
        // A sign-in that ran out or was refused existed, flag or not; a plain no is told apart by the flag.
        let expired = inner.auth.is_some_and(|read| read.logged_in && read.expires_at.is_some_and(|at| at <= now));
        if expired || inner.refused.is_some() {
            hold(Word::SignedOut, None);
        } else if inner.auth.is_some_and(|read| !read.logged_in) || inner.setup == Some(Phase::SignedOut) {
            hold(if self.was_signed_in() { Word::SignedOut } else { Word::NoLogin }, None);
        }
        if inner.billing {
            match inner.auth.map(|read| read.method) {
                Some(Method::ApiKey) => hold(Word::OutOfCredits, None),
                Some(Method::Subscription) => hold(Word::Account, None),
                Some(Method::Other) | None => {}
            }
        }
        if inner.account.is_some() {
            hold(Word::Account, None);
        }
        if let Some(until) = inner.limit
            && until.is_none_or(|at| at > now)
        {
            hold(Word::Limit, until);
        }
        if facts.needs_access {
            hold(Word::NeedsAccess, None);
        }
        held
    }
}

/// The first of the words that hold, by `ORDER`; `ready` when none does. Only a limit keeps its `until`.
pub fn shown(held: &[Remote]) -> Remote {
    ORDER.iter().find_map(|word| held.iter().find(|remote| remote.word == *word)).copied().unwrap_or(Remote { word: Word::Ready, until: None })
}

// `2026-11-13T09:30:00.000Z`, for seconds since the epoch (civil date from days: Howard Hinnant's algorithm).
fn iso(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rest = secs % 86_400;
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 { month_index + 3 } else { month_index - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.000Z", rest / 3600, rest % 3600 / 60, rest % 60)
}

// Seconds since the epoch from `YYYY-MM-DDTHH:MM:SS` with optional fraction and a `Z`; any other form is none.
fn parse_iso(text: &str) -> Option<u64> {
    let text = text.strip_suffix('Z')?;
    let (date, time) = text.split_once('T')?;
    let time = time.split_once('.').map_or(time, |(whole, _)| whole);
    let number = |part: &str| part.bytes().all(|byte| byte.is_ascii_digit()).then(|| part.parse::<i64>().ok()).flatten();
    let mut date = date.split('-');
    let (year, month, day) = (number(date.next()?)?, number(date.next()?)?, number(date.next()?)?);
    let mut time = time.split(':');
    let (hour, minute, second) = (number(time.next()?)?, number(time.next()?)?, number(time.next()?)?);
    if date.next().is_some() || time.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let year = year - i64::from(month <= 2);
    let era = year.div_euclid(400);
    let year_of_era = year.rem_euclid(400);
    let day_of_year = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    let days = era * 146_097 + day_of_era - 719_468;
    u64::try_from(days * 86_400 + hour * 3600 + minute * 60 + second).ok()
}

/// The program's `auth status`, run as a run is (the environment of rule 42), and read strictly: nothing but the three members is kept.
pub fn read_auth(found: &crate::harness::Found, home: &std::path::Path) -> Option<AuthRead> {
    use std::process::Command;
    use std::time::Duration;

    let env = crate::harness::claude_env(&home.to_string_lossy(), &found.path);
    let mut command = Command::new(&found.path);
    command.args(["auth", "status"]).current_dir(home).env_clear().envs(env.iter().map(|(name, value)| (name, value)));
    // Signed out, it says so in its JSON and ends with a code of 1, so what it printed is read whatever its exit.
    let (printed, _) = crate::harness::capture_output(&mut command, Duration::from_secs(15))?;
    parse_auth(&printed)
}

/// A line longer than this is no error line (those are short) and is passed over unread.
const LONGEST_LINE: usize = 64 * 1024;

/// The most one look reads of a file: the rest waits for the next, so no look is long.
const BUDGET: u64 = 1024 * 1024;

/// A run started this recently is read from its first line; an older one (met after the app opened) is read from where it is now.
const FRESH_MS: u64 = 60_000;

/// Where a file's reading starts when it is met for the first time.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Start {
    Head,
    End,
}

struct Seen {
    offset: u64,
    // For a transcript: the time it was last active when it was last read, so an idle one is not opened again.
    stamp: u64,
}

type Look = Arc<dyn Fn() -> Option<AuthRead> + Send + Sync>;

/// What feeds the signals as the program works: the spool of each run this host started and the transcripts of the sessions it lists, each read only as
/// it grows, from a byte offset kept in memory. A transcript met for the first time is read from its end, so an old error is no news. Of a line only its
/// kind and error are read, never a message's text, and nothing is written.
pub struct Feeds {
    signals: Arc<Signals>,
    // The `auth status` look that a refused sign-in asks for, run on a thread of its own (it starts the program).
    look: Look,
    seen: Mutex<HashMap<String, Seen>>,
    // The runs whose clean end was told, so each tells it once.
    ended: Mutex<Vec<String>>,
}

impl Feeds {
    /// Feeds for `signals`, whose refused sign-ins are looked into with the program's `auth status` as `home`'s own Claude Code answers it.
    pub fn new(signals: Arc<Signals>, home: PathBuf) -> Arc<Self> {
        Self::looking(signals, Arc::new(move || crate::harness::find_claude(&home).and_then(|found| read_auth(&found, &home))))
    }

    /// With another way to ask `auth status`, for the proof.
    pub fn looking(signals: Arc<Signals>, look: Look) -> Arc<Self> {
        Arc::new(Self { signals, look, seen: Mutex::default(), ended: Mutex::default() })
    }

    fn seen(&self) -> std::sync::MutexGuard<'_, HashMap<String, Seen>> {
        self.seen.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A run's spool. `started_ms` and `now_ms` tell a fresh run; `ended_clean` is a run that ended by itself with exit code 0, which is a success
    /// whatever its lines said.
    pub fn run(&self, id: &str, spool: &Path, started_ms: u64, now_ms: u64, ended_clean: bool) {
        let start = if now_ms.saturating_sub(started_ms) <= FRESH_MS { Start::Head } else { Start::End };
        // Nothing new, nothing opened: a spool that was read to its end and has not grown costs one stat.
        let key = format!("run:{id}");
        let length = fs::metadata(spool).map_or(0, |metadata| metadata.len());
        let known = self.seen().get(&key).map(|seen| seen.offset);
        if known.is_none_or(|offset| offset != length)
            && let Ok(mut file) = File::open(spool)
        {
            self.read(&key, &mut file, start, false, 0);
        }
        if ended_clean {
            let first = {
                let mut ended = self.ended.lock().unwrap_or_else(PoisonError::into_inner);
                let first = !ended.iter().any(|done| done == id);
                if first {
                    ended.push(id.to_owned());
                }
                first
            };
            if first {
                self.signals.observe_success();
            }
        }
    }

    /// A session's transcript, opened by `open` only when the session was active since it was last read (or has not been read).
    pub fn session(&self, session: &str, last_ms: u64, open: impl FnOnce() -> Option<File>) {
        let key = format!("session:{session}");
        if self.seen().get(&key).is_some_and(|seen| seen.stamp == last_ms) {
            return;
        }
        if let Some(mut file) = open() {
            self.read(&key, &mut file, Start::End, true, last_ms);
        }
    }

    /// Forgets the runs and sessions that are no longer listed, so what is kept stays as small as what is watched.
    pub fn keep(&self, runs: Option<&[&str]>, sessions: Option<&[&str]>) {
        self.seen().retain(|key, _| match (key.strip_prefix("run:"), key.strip_prefix("session:")) {
            (Some(id), _) => runs.is_none_or(|runs| runs.contains(&id)),
            (_, Some(id)) => sessions.is_none_or(|sessions| sessions.contains(&id)),
            _ => false,
        });
        if let Some(runs) = runs {
            self.ended.lock().unwrap_or_else(PoisonError::into_inner).retain(|id| runs.contains(&id.as_str()));
        }
    }

    fn read(&self, key: &str, file: &mut File, start: Start, transcript: bool, stamp: u64) {
        let length = file.metadata().map_or(0, |metadata| metadata.len());
        let offset = match self.seen().get(key).map(|seen| seen.offset) {
            // A file that is shorter than where reading stopped was replaced: it is read from where it ends now.
            Some(offset) if offset <= length => offset,
            Some(_) => length,
            None if start == Start::Head => 0,
            None => length,
        };
        let mut taken = Vec::new();
        let ok = file.seek(SeekFrom::Start(offset)).is_ok() && file.take(BUDGET.min(length - offset)).read_to_end(&mut taken).is_ok();
        if !ok {
            return;
        }
        // Only whole lines count: the one after the last line break is still being written. A line longer than the whole read is passed over.
        let used = match taken.iter().rposition(|byte| *byte == b'\n') {
            Some(last) => last + 1,
            None if taken.len() as u64 == BUDGET => taken.len(),
            None => 0,
        };
        self.seen().insert(key.to_owned(), Seen { offset: offset + used as u64, stamp });
        let mut refused = false;
        for line in taken[..used].split(|byte| *byte == b'\n').filter(|line| !line.is_empty() && line.len() <= LONGEST_LINE) {
            let Ok(line) = std::str::from_utf8(line) else { continue };
            refused |= self.signals.observe_line(line, transcript) == Observed::Refused;
        }
        if refused && self.signals.take_auth_look() {
            let (signals, look) = (Arc::clone(&self.signals), Arc::clone(&self.look));
            // A thread of its own: the program takes seconds to answer and the poll that fed this must go on.
            std::thread::spawn(move || {
                if let Some(read) = look() {
                    signals.observe_auth(Some(read));
                }
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempDir;

    const NOW: u64 = 1_800_000_000;

    fn signals(dir: &TempDir) -> Arc<Signals> {
        Signals::new(Some(dir.path().to_path_buf()))
    }

    fn facts() -> Facts {
        Facts { remote_off: false, needs_access: false }
    }

    fn auth(json: &str) -> Option<AuthRead> {
        parse_auth(json)
    }

    fn word(signals: &Signals) -> Word {
        signals.shown(facts(), NOW).word
    }

    const IN_KEY: &str = r#"{"loggedIn":true,"authMethod":"api_key"}"#;
    const IN_SUB: &str = r#"{"loggedIn":true,"authMethod":"claude.ai"}"#;
    const OUT: &str = r#"{"loggedIn":false,"authMethod":"none"}"#;

    #[test]
    fn a_program_signed_out_is_signed_out_with_the_flag_and_no_login_without_it() {
        let dir = TempDir::new("rd-flag");
        let signals = signals(&dir);
        signals.observe_auth(auth(OUT));
        assert_eq!(word(&signals), Word::NoLogin, "it never had a way in");
        assert!(!dir.path().join(SEEN_FILE).exists());
        signals.observe_auth(auth(IN_SUB));
        assert!(dir.path().join(SEEN_FILE).exists(), "the first yes writes the flag");
        assert_eq!(fs::read(dir.path().join(SEEN_FILE)).expect("flag").len(), 0, "and it holds nothing");
        assert_eq!(word(&signals), Word::Ready);
        signals.observe_auth(auth(OUT));
        assert_eq!(word(&signals), Word::SignedOut);
        // A later start of the host finds the flag in the folder.
        assert_eq!(Signals::new(Some(dir.path().to_path_buf())).shown(facts(), NOW).word, Word::Ready);
        let again = signals_after(&dir, OUT);
        assert_eq!(again, Word::SignedOut);
    }

    fn signals_after(dir: &TempDir, answer: &str) -> Word {
        let signals = Signals::new(Some(dir.path().to_path_buf()));
        signals.observe_auth(auth(answer));
        word(&signals)
    }

    #[test]
    fn a_sign_in_that_ran_out_is_signed_out() {
        let dir = TempDir::new("rd-expired");
        let signals = signals(&dir);
        signals.observe_auth(auth(&format!(r#"{{"loggedIn":true,"authMethod":"claude.ai","loginExpiresAt":{}}}"#, NOW - 10)));
        assert_eq!(word(&signals), Word::SignedOut);
        signals.observe_auth(auth(&format!(r#"{{"loggedIn":true,"authMethod":"claude.ai","loginExpiresAt":{}}}"#, (NOW + 3600) * 1000)));
        assert_eq!(word(&signals), Word::Ready, "milliseconds are read as such, and a time to come is no state");
        signals.observe_auth(auth(r#"{"loggedIn":true,"authMethod":"claude.ai","loginExpiresAt":"2020-01-01T00:00:00.000Z"}"#));
        assert_eq!(word(&signals), Word::SignedOut, "a time as text is read too");
        signals.observe_auth(auth(r#"{"loggedIn":true,"loginExpiresAt":"soon"}"#));
        assert_eq!(word(&signals), Word::Ready, "a time it cannot read is no state");
    }

    #[test]
    fn a_revoked_token_that_still_reads_logged_in_is_signed_out_until_a_run_works_or_the_sign_in_changes() {
        let dir = TempDir::new("rd-revoked");
        let signals = signals(&dir);
        signals.observe_auth(auth(IN_SUB));
        assert_eq!(signals.observe_line(r#"{"type":"assistant","error":"authentication_failed"}"#, false), Observed::Refused);
        assert!(signals.wants_auth_look());
        assert_eq!(word(&signals), Word::SignedOut);
        // The look that follows says yes again: the same answer is no news.
        signals.observe_auth(auth(IN_SUB));
        assert!(!signals.wants_auth_look());
        assert_eq!(word(&signals), Word::SignedOut);
        // A different sign-in (another method) clears it.
        signals.observe_auth(auth(IN_KEY));
        assert_eq!(word(&signals), Word::Ready);
        // And so does a run that works.
        signals.observe_line(r#"{"type":"assistant","error":"authentication_failed"}"#, true);
        assert_eq!(word(&signals), Word::Ready, "a transcript line counts only with isApiErrorMessage");
        signals.observe_line(r#"{"type":"assistant","isApiErrorMessage":true,"error":"authentication_failed"}"#, true);
        assert_eq!(word(&signals), Word::SignedOut);
        signals.observe_line(r#"{"type":"result","is_error":false,"result":"done"}"#, false);
        assert_eq!(word(&signals), Word::Ready);
    }

    #[test]
    fn a_refused_or_expired_sign_in_is_signed_out_without_the_flag() {
        let refused = Signals::new(None);
        refused.observe_line(r#"{"type":"assistant","error":"authentication_failed"}"#, false);
        assert_eq!(word(&refused), Word::SignedOut, "a refused sign-in was one");
        let expired = Signals::new(None);
        expired.observe_auth(auth(&format!(r#"{{"loggedIn":true,"authMethod":"claude.ai","loginExpiresAt":{}}}"#, NOW - 10)));
        assert_eq!(word(&expired), Word::SignedOut, "so was one that ran out");
        let never = Signals::new(None);
        never.observe_auth(auth(OUT));
        assert_eq!(word(&never), Word::NoLogin);
    }

    #[test]
    fn a_rejected_rate_limit_event_is_a_limit_until_its_reset() {
        let dir = TempDir::new("rd-limit");
        let signals = signals(&dir);
        let line = format!(r#"{{"type":"rate_limit_event","rate_limit_info":{{"status":"rejected","resetsAt":{},"rateLimitType":"five_hour"}}}}"#, NOW + 600);
        assert_eq!(signals.observe_line(&line, false), Observed::Changed);
        assert_eq!(signals.shown(facts(), NOW), Remote { word: Word::Limit, until: Some(NOW + 600) });
        assert_eq!(signals.shown(facts(), NOW + 600).word, Word::Ready, "it clears when the reset passes");
        signals.observe_line(&line.replace("rejected", "allowed_warning"), false);
        let allowed = Signals::new(None);
        allowed.observe_line(&line.replace("rejected", "allowed"), false);
        assert_eq!(allowed.shown(facts(), NOW).word, Word::Ready, "only a rejection is a limit");
        // A later line of work clears it before the reset.
        signals.observe_line(r#"{"type":"assistant","message":{"content":[]}}"#, false);
        assert_eq!(word(&signals), Word::Ready);
    }

    #[test]
    fn a_rate_limit_line_in_a_transcript_is_a_limit_with_no_end() {
        let dir = TempDir::new("rd-limit-t");
        let signals = signals(&dir);
        signals.observe_line(r#"{"type":"assistant","isApiErrorMessage":true,"error":"rate_limit","apiErrorStatus":429}"#, true);
        assert_eq!(signals.shown(facts(), NOW), Remote { word: Word::Limit, until: None });
        assert_eq!(signals.shown(facts(), NOW).until_iso(), None);
        signals.observe_line(r#"{"type":"assistant","message":{"role":"assistant"}}"#, true);
        assert_eq!(word(&signals), Word::Ready);
    }

    #[test]
    fn a_limit_that_says_when_keeps_its_time_against_a_plain_rate_limit_line() {
        let signals = Signals::new(None);
        signals.observe_line(&format!(r#"{{"type":"rate_limit_event","rate_limit_info":{{"status":"rejected","resetsAt":{}}}}}"#, NOW + 60), false);
        signals.observe_line(r#"{"type":"assistant","error":"rate_limit"}"#, false);
        assert_eq!(signals.shown(facts(), NOW).until, Some(NOW + 60));
        assert_eq!(signals.shown(facts(), NOW).until_iso().as_deref(), Some("2027-01-15T08:01:00.000Z"));
    }

    #[test]
    fn a_billing_error_is_out_of_credits_on_a_key_and_the_account_on_a_subscription() {
        let key = Signals::new(None);
        key.observe_auth(auth(IN_KEY));
        key.observe_line(r#"{"type":"assistant","error":"billing_error"}"#, false);
        assert_eq!(word(&key), Word::OutOfCredits);
        key.observe_success();
        assert_eq!(word(&key), Word::Ready, "a run that works ends it");
        let subscription = Signals::new(None);
        subscription.observe_auth(auth(IN_SUB));
        subscription.observe_line(r#"{"type":"assistant","error":"billing_error"}"#, false);
        assert_eq!(word(&subscription), Word::Account);
        let unknown = Signals::new(None);
        unknown.observe_auth(auth(r#"{"loggedIn":true,"authMethod":"bedrock"}"#));
        unknown.observe_line(r#"{"type":"assistant","error":"billing_error"}"#, false);
        assert_eq!(word(&unknown), Word::Ready, "a method not known says nothing about who pays");
    }

    #[test]
    fn the_errors_of_the_account_are_the_account_until_the_method_changes_or_a_run_works() {
        for kind in ["account_on_hold", "oauth_org_not_allowed", "verification_required", "cloud_credential_error"] {
            let signals = Signals::new(None);
            signals.observe_auth(auth(IN_SUB));
            signals.observe_line(&format!(r#"{{"type":"assistant","error":"{kind}"}}"#), false);
            assert_eq!(word(&signals), Word::Account, "{kind}");
            signals.observe_auth(auth(IN_SUB));
            assert_eq!(word(&signals), Word::Account, "the same sign-in again is no news: {kind}");
            signals.observe_auth(auth(IN_KEY));
            assert_eq!(word(&signals), Word::Ready, "{kind}");
        }
    }

    #[test]
    fn errors_of_one_run_and_values_not_known_are_no_state() {
        let signals = Signals::new(None);
        signals.observe_auth(auth(IN_SUB));
        for kind in ["server_error", "overloaded", "invalid_request", "model_not_found", "max_output_tokens", "unknown", "something_new", ""] {
            let line = format!(r#"{{"type":"assistant","isApiErrorMessage":true,"error":"{kind}","apiErrorStatus":503}}"#);
            assert_eq!(signals.observe_line(&line, true), Observed::Nothing, "{kind}");
            assert_eq!(word(&signals), Word::Ready, "{kind}");
        }
        for line in ["not json", "[]", r#"{"type":5}"#, r#"{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":"soon"}}"#] {
            signals.observe_line(line, false);
        }
        // A rejection with a reset it cannot read is still a rejection, with no end.
        assert_eq!(signals.shown(facts(), NOW).word, Word::Limit);
        let strange = Signals::new(None);
        strange.observe_line(r#"{"type":"rate_limit_event","rate_limit_info":{"status":"mystery"}}"#, false);
        assert_eq!(strange.shown(facts(), NOW).word, Word::Ready);
    }

    #[test]
    fn setup_phases_map_to_their_words() {
        let signals = Signals::new(None);
        let of = |phase| {
            signals.observe_setup(Some(phase));
            word(&signals)
        };
        assert_eq!(of(Phase::NotFound), Word::NoClaude);
        assert_eq!(of(Phase::Broken(Cause::NoServer)), Word::UpdateSylo);
        for phase in
            [Phase::NotSetUp, Phase::Broken(Cause::Failed), Phase::Broken(Cause::Temporary), Phase::Broken(Cause::Stale), Phase::Broken(Cause::NotConnecting)]
        {
            assert_eq!(of(phase), Word::NeedsSetup, "{phase:?}");
        }
        assert_eq!(of(Phase::Ready), Word::Ready);
        assert_eq!(of(Phase::SignedOut), Word::NoLogin, "the setup's own say that it cannot run is a sign-in word too");
        signals.observe_setup(None);
        assert_eq!(word(&signals), Word::Ready, "no look yet is no state");
    }

    #[test]
    fn the_first_word_that_holds_wins_by_order() {
        let dir = TempDir::new("rd-order");
        let signals = signals(&dir);
        signals.observe_auth(auth(IN_KEY));
        signals.observe_auth(auth(OUT));
        signals.observe_line(r#"{"type":"assistant","error":"rate_limit"}"#, false);
        let both = Facts { remote_off: false, needs_access: true };
        assert_eq!(signals.shown(both, NOW).word, Word::SignedOut, "signed out is before a limit, and a limit before access");
        signals.observe_auth(auth(IN_KEY));
        assert_eq!(signals.shown(both, NOW).word, Word::Limit);
        signals.observe_success();
        assert_eq!(signals.shown(both, NOW).word, Word::NeedsAccess);
        signals.observe_setup(Some(Phase::NotSetUp));
        assert_eq!(signals.shown(both, NOW).word, Word::NeedsSetup);
        let off = Facts { remote_off: true, needs_access: true };
        assert_eq!(signals.shown(off, NOW).word, Word::RemoteOff, "the person's own Off is before everything the host says");
        // Every pair, by the function itself.
        for (a, first) in ORDER.iter().enumerate() {
            for second in &ORDER[a..] {
                let held = [Remote { word: *second, until: None }, Remote { word: *first, until: None }];
                assert_eq!(shown(&held).word, *first);
            }
        }
        assert_eq!(shown(&[]).word, Word::Ready);
    }

    #[test]
    fn until_goes_only_with_a_limit() {
        assert_eq!(Remote { word: Word::Limit, until: Some(0) }.until_iso().as_deref(), Some("1970-01-01T00:00:00.000Z"));
        assert_eq!(Remote { word: Word::Account, until: Some(0) }.until_iso(), None);
        assert_eq!(parse_iso("2027-01-15T08:01:00.000Z"), Some(NOW + 60));
        assert_eq!(parse_iso("2027-01-15T08:01:00+02:00"), None);
    }

    #[test]
    fn auth_status_is_read_strictly_and_keeps_three_members() {
        let read = auth(
            r#"{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","email":"someone@example.com","orgName":"Acme","loginExpiresAt":null}"#,
        )
        .expect("read");
        assert_eq!(read, AuthRead { logged_in: true, method: Method::Subscription, expires_at: None });
        assert_eq!(auth(r#"{"loggedIn":"yes"}"#), None);
        assert_eq!(auth(r#"{"authMethod":"claude.ai"}"#), None);
        assert_eq!(auth("Not logged in."), None);
        assert_eq!(auth(r#"{"loggedIn":true,"authMethod":"a b; rm"}"#).map(|read| read.method), Some(Method::Other));
    }

    #[test]
    fn no_address_from_auth_status_reaches_a_frame_or_a_log() {
        use crate::wire::FromHost;

        let printed = r#"{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com","orgName":"Acme Org","loginExpiresAt":null}"#;
        let dir = TempDir::new("rd-secret");
        let signals = signals(&dir);
        let read = parse_auth(printed);
        signals.observe_auth(read);
        let remote = signals.shown(facts(), NOW);
        let status = crate::wire::HostStatus {
            state: crate::wire::HostState::Ready,
            ops: None,
            label: None,
            remote: Some(crate::wire::RemoteStatus { state: remote.word, until: remote.until_iso() }),
            away: None,
        };
        let frame = FromHost::Status(status).encode().expect("a frame");
        let shown = format!("{frame} {read:?} {remote:?}");
        for secret in ["someone@example.com", "Acme", "email", "orgName"] {
            assert!(!shown.contains(secret), "{secret} in {shown}");
        }
        let kept: Vec<_> = fs::read_dir(dir.path()).expect("dir").map(|entry| entry.expect("entry").file_name()).collect();
        assert_eq!(kept, [std::ffi::OsString::from(SEEN_FILE)], "the flag is the only file, and it is empty");
        assert_eq!(fs::read(dir.path().join(SEEN_FILE)).expect("flag").len(), 0);
    }

    #[test]
    fn a_change_is_told_and_no_change_is_not() {
        use std::sync::atomic::{AtomicU32, Ordering};

        let told = Arc::new(AtomicU32::new(0));
        let signals = Signals::new(None);
        let count = Arc::clone(&told);
        signals.on_change(move || {
            count.fetch_add(1, Ordering::SeqCst);
        });
        signals.observe_auth(auth(IN_SUB));
        signals.observe_auth(auth(IN_SUB));
        assert_eq!(told.load(Ordering::SeqCst), 1);
        signals.observe_line(r#"{"type":"assistant","error":"rate_limit"}"#, false);
        signals.observe_line(r#"{"type":"assistant","error":"server_error"}"#, false);
        assert_eq!(told.load(Ordering::SeqCst), 2);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn auth_status_of_the_fake_program_is_read_with_nothing_of_the_account() {
        let rig = crate::code::rig::Rig::new();
        let read = read_auth(&rig.found, rig.home.path()).expect("the fake answers");
        assert_eq!(read, AuthRead { logged_in: true, method: Method::Subscription, expires_at: None });
    }

    // The feeds: a file is read as it grows, and what it says moves the word.
    mod feeds {
        use std::fs::OpenOptions;
        use std::io::Write;
        use std::sync::atomic::{AtomicU32, Ordering};
        use std::time::{Duration, Instant};

        use super::*;

        const START_MS: u64 = NOW * 1000;

        fn append(path: &Path, line: &str) {
            let mut file = OpenOptions::new().create(true).append(true).open(path).expect("a file");
            writeln!(file, "{line}").expect("a line");
        }

        fn feeds(dir: &TempDir) -> (Arc<Signals>, Arc<Feeds>, Arc<AtomicU32>) {
            let signals = signals(dir);
            let looks = Arc::new(AtomicU32::new(0));
            let counted = Arc::clone(&looks);
            let look: Look = Arc::new(move || {
                counted.fetch_add(1, Ordering::SeqCst);
                auth(IN_SUB)
            });
            (Arc::clone(&signals), Feeds::looking(signals, look), looks)
        }

        fn run(feeds: &Feeds, spool: &Path) {
            feeds.run("r1", spool, START_MS, START_MS + 1000, false);
        }

        #[test]
        fn a_host_run_whose_stream_says_a_rejected_rate_limit_moves_the_word_to_limit_until_its_reset_and_a_result_clears_it() {
            let dir = TempDir::new("feeds-run");
            let (signals, feeds, _) = feeds(&dir);
            let spool = dir.path().join("events.ndjson");
            append(&spool, r#"{"type":"system","subtype":"init"}"#);
            append(&spool, r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed_warning","resetsAt":1800003600}}"#);
            run(&feeds, &spool);
            assert_eq!(word(&signals), Word::Ready, "a warning is no state");
            append(&spool, r#"{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":1800003600,"rateLimitType":"five_hour"}}"#);
            run(&feeds, &spool);
            assert_eq!(signals.shown(facts(), NOW), Remote { word: Word::Limit, until: Some(NOW + 3600) });
            assert_eq!(word(&signals), Word::Limit);
            assert_eq!(signals.shown(facts(), NOW + 3601).word, Word::Ready, "the reset passed");
            append(&spool, r#"{"type":"result","is_error":false}"#);
            run(&feeds, &spool);
            assert_eq!(word(&signals), Word::Ready);
        }

        #[test]
        fn a_run_that_ends_clean_clears_a_limit_once_and_a_server_error_is_no_state() {
            let dir = TempDir::new("feeds-clean");
            let (signals, feeds, _) = feeds(&dir);
            let spool = dir.path().join("events.ndjson");
            append(&spool, r#"{"type":"assistant","error":"server_error"}"#);
            run(&feeds, &spool);
            assert_eq!(word(&signals), Word::Ready);
            append(&spool, r#"{"type":"assistant","error":"rate_limit"}"#);
            run(&feeds, &spool);
            assert_eq!(word(&signals), Word::Limit);
            feeds.run("r1", &spool, START_MS, START_MS + 2000, true);
            assert_eq!(word(&signals), Word::Ready, "the run's clean end");
            // The same end is not told again: a limit seen after it stands.
            append(&spool, r#"{"type":"assistant","error":"rate_limit"}"#);
            feeds.run("r1", &spool, START_MS, START_MS + 3000, true);
            assert_eq!(word(&signals), Word::Limit);
        }

        #[test]
        fn an_authentication_failure_moves_the_word_to_signed_out_and_asks_auth_status_once() {
            let dir = TempDir::new("feeds-auth");
            let (signals, feeds, looks) = feeds(&dir);
            // The refusal names the sign-in it was made against, so the look's same answer below does not clear it, whichever side of the look it is read on.
            signals.observe_auth(auth(IN_SUB));
            let spool = dir.path().join("events.ndjson");
            append(&spool, r#"{"type":"assistant","error":"authentication_failed"}"#);
            append(&spool, r#"{"type":"assistant","error":"authentication_failed"}"#);
            run(&feeds, &spool);
            assert_eq!(word(&signals), Word::SignedOut);
            // The look runs on a thread that holds the look until it has told the signals: with the feeds dropped, the counter is ours alone when it is done.
            // The ceiling matters only on failure; this returns as soon as the thread is done.
            drop(feeds);
            let until = Instant::now() + Duration::from_secs(120);
            while Arc::strong_count(&looks) > 1 && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(1));
            }
            assert_eq!(Arc::strong_count(&looks), 1, "the look finished");
            assert_eq!(looks.load(Ordering::SeqCst), 1, "one look for two lines, and none on a timer");
            // A revoked token still reads signed in: the same answer does not clear it.
            assert_eq!(word(&signals), Word::SignedOut);
        }

        #[test]
        fn a_run_met_long_after_it_started_is_read_from_where_it_is_and_an_old_line_is_no_news() {
            let dir = TempDir::new("feeds-old");
            let (signals, feeds, _) = feeds(&dir);
            let spool = dir.path().join("events.ndjson");
            append(&spool, r#"{"type":"assistant","error":"rate_limit"}"#);
            feeds.run("r1", &spool, START_MS, START_MS + 3_600_000, false);
            assert_eq!(word(&signals), Word::Ready);
            append(&spool, r#"{"type":"assistant","error":"rate_limit"}"#);
            feeds.run("r1", &spool, START_MS, START_MS + 3_601_000, false);
            assert_eq!(word(&signals), Word::Limit);
        }

        #[test]
        fn a_transcript_line_rate_limit_moves_the_word_to_limit_and_a_later_assistant_line_clears_it() {
            let dir = TempDir::new("feeds-transcript");
            let (signals, feeds, _) = feeds(&dir);
            let path = dir.path().join("s.jsonl");
            append(&path, r#"{"type":"assistant","isApiErrorMessage":true,"error":"rate_limit","apiErrorStatus":429}"#);
            let open = || File::open(&path).ok();
            feeds.session("s", 1, open);
            assert_eq!(word(&signals), Word::Ready, "what was there when the session was met is old");
            append(&path, r#"{"type":"user","message":{"role":"user","content":"hi"}}"#);
            append(&path, r#"{"type":"assistant","isApiErrorMessage":true,"error":"rate_limit","apiErrorStatus":429}"#);
            feeds.session("s", 1, || panic!("a session that was not active since is not opened"));
            assert_eq!(word(&signals), Word::Ready);
            feeds.session("s", 2, open);
            assert_eq!(signals.shown(facts(), NOW), Remote { word: Word::Limit, until: None });
            append(&path, r#"{"type":"assistant","message":{"content":[{"type":"text","text":"back"}]}}"#);
            feeds.session("s", 3, open);
            assert_eq!(word(&signals), Word::Ready);
            append(&path, r#"{"type":"assistant","isApiErrorMessage":true,"error":"authentication_failed"}"#);
            feeds.session("s", 4, open);
            assert_eq!(word(&signals), Word::SignedOut);
        }

        #[test]
        fn a_line_still_being_written_waits_and_a_huge_line_is_passed_over() {
            let dir = TempDir::new("feeds-partial");
            let (signals, feeds, _) = feeds(&dir);
            let spool = dir.path().join("events.ndjson");
            let mut file = File::create(&spool).expect("a spool");
            write!(file, r#"{{"type":"assistant","error":"rate_li"#).expect("half a line");
            run(&feeds, &spool);
            assert_eq!(word(&signals), Word::Ready);
            writeln!(file, r#"mit"}}"#).expect("the rest");
            run(&feeds, &spool);
            assert_eq!(word(&signals), Word::Limit);
            let big = format!(r#"{{"type":"assistant","error":"billing_error","pad":"{}"}}"#, "x".repeat(LONGEST_LINE));
            append(&spool, &big);
            run(&feeds, &spool);
            assert_eq!(signals.shown(Facts { remote_off: false, needs_access: false }, NOW).word, Word::Limit, "the huge line said nothing");
        }
    }
}
