//! The runtime's error reports (home spec, rule 75): each a Sentry envelope its SDK made, which the agent checks, scrubs again (`scrub`), keeps a
//! copy of in the home's logs and sends on to the team's own tracker. The runtime holds no address, only a placeholder its SDK needs to make an
//! envelope; the tracker's is baked into this build (`SYLO_HOME_GLITCHTIP_DSN`) and held to the tracker's hosts as the edge holds its own DSN.
//!
//! - **Checked:** UTF-8, exactly three lines (one `\n` after the last allowed): the envelope's header and the item's, JSON objects, the item an
//!   `event` whose `length`, when given, is the event's, and the event, a JSON object. Anything else is `400 invalid_report`, neither kept nor sent.
//! - **Limited** in this agent's memory, which a restart clears: 30 in any rolling hour and 200 in a UTC day. Past either `429 rate_limited`,
//!   neither kept nor sent.
//! - **Kept:** the scrubbed event, one JSON line in `logs/reports-<UTC date>.log` (0600), by the agent's own log's rules (`logs::Days`).
//! - **Sent** in a new envelope on a thread of its own, once, in 5 seconds or not at all, no redirect followed: the runtime is answered `202` as
//!   it starts, never held on the tracker. A build with no address answers `503 unavailable`, once the copy is kept.
//! - **Logged:** one line a report, `home.report`: its outcome, the tracker's status and whether the copy was kept, numbers alone.
//!
//! The agent's own reports (`own`, rule 40) leave the same way, under the same limits, scrub and copy, with two more rules: at most `OWN_PER_DAY` in a
//! UTC day, counted from the day's copies so a restart doesn't clear it, as an agent that panics at its start reports at each one; and none sent whose
//! copy wasn't kept, since the copies are that count. Each is logged as `home.report.own`.

pub mod own;
pub mod scrub;

#[cfg(test)]
mod tests;

use std::path::Path;
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};
use tauri::Url;

use super::net::{Asked, Network, System};
use super::object;
use crate::home::logs::{self, Dated, Days, MS_A_DAY, Sink};
use crate::home::operations::Reply;

/// The most reports sent in any rolling hour, and in a UTC day.
const PER_HOUR: usize = 30;
const PER_DAY: u32 = 200;
const HOUR_MS: u64 = 3_600_000;
/// How long the tracker has to take a report: the runtime isn't waiting, so one try, and nothing kept to try again.
const SEND_TIMEOUT: Duration = Duration::from_secs(5);
/// The `component` tag every report leaves with, whatever the runtime's said.
const COMPONENT: &str = "home";
/// The tags an event keeps: the edge's own list (`apps/edge/src/errors.ts`), which the runtime scrubbed with first.
const TAGS: [&str; 5] = ["component", "site", "action", "error_code", "processor"];
/// Production's tracker, the one host its build's reports may go to.
const PRODUCTION_HOST: &str = "errors.sylo.im";
/// Staging's tracker on the address Railway generates for it: a single label under this, in a build that isn't production's.
const GENERATED_SUFFIX: &str = ".up.railway.app";
/// The update channel of production's builds (`updates::channel`).
const PRODUCTION: &str = "production";
/// The local copies' files in the home's `logs/`.
const PREFIX: &str = "reports-";
const EVENT: &str = "home.report";
const OWN_EVENT: &str = "home.report.own";
/// The most of the agent's own reports in a UTC day, whatever its restarts.
const OWN_PER_DAY: u32 = 10;
/// What the sites of the agent's own reports start with (`own`).
pub const OWN_SITE: &str = "agent.";

/// What came of one report, as the log numbers it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Outcome {
    /// Sent, and the tracker answered with the logged status (0: no answer came).
    Sent,
    Invalid,
    Limited,
    /// This build holds no tracker's address.
    NoAddress,
    /// The thread that sends it couldn't start.
    NotStarted,
    /// One of the agent's own whose copy couldn't be kept.
    Unkept,
}

impl Outcome {
    const fn number(self) -> u64 {
        match self {
            Self::Sent => 1,
            Self::Invalid => 2,
            Self::Limited => 3,
            Self::NoAddress => 4,
            Self::NotStarted => 5,
            Self::Unkept => 6,
        }
    }
}

/// The reports on their way to the tracker in this process, which `settle` waits for.
static SENDING: Sending = Sending { count: Mutex::new(0), done: Condvar::new() };

struct Sending {
    count: Mutex<u32>,
    done: Condvar,
}

impl Sending {
    fn begin(&'static self) -> OnItsWay {
        *self.count.lock().unwrap_or_else(PoisonError::into_inner) += 1;
        OnItsWay(self)
    }
}

/// One report on its way, counted off however its thread ends.
struct OnItsWay(&'static Sending);

impl Drop for OnItsWay {
    fn drop(&mut self) {
        let mut count = self.0.count.lock().unwrap_or_else(PoisonError::into_inner);
        *count = count.saturating_sub(1);
        self.0.done.notify_all();
    }
}

/// Waits for the reports on their way, at most as long as one may take and a moment more: an agent that ends just after one, as after an update
/// that went back, would otherwise cut it off.
pub fn settle() {
    let until = Instant::now() + SEND_TIMEOUT + Duration::from_secs(1);
    let mut count = SENDING.count.lock().unwrap_or_else(PoisonError::into_inner);
    while *count > 0 {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        count = SENDING.done.wait_timeout(count, left).unwrap_or_else(PoisonError::into_inner).0;
    }
}

/// Whose report it is: the runtime's, through `/report`, or the agent's own.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Whose {
    Runtime,
    Agent,
}

impl Whose {
    const fn event(self) -> &'static str {
        match self {
            Self::Runtime => EVENT,
            Self::Agent => OWN_EVENT,
        }
    }
}

/// The tracker a DSN names: `https://<key>@<host>/<project>`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tracker {
    key: String,
    host: String,
    project: String,
}

impl Tracker {
    /// The tracker `dsn` names, for a build of the update channel `channel`: https, a key, a host the channel's reports may go to, a project's
    /// number and nothing else (no port, password, query or fragment). `None` for anything else, so a mistyped address can't send reports elsewhere.
    pub fn parse(dsn: &str, channel: Option<&str>) -> Option<Self> {
        let url = Url::parse(dsn).ok()?;
        let (key, host, project) = (url.username(), url.host_str()?, url.path().strip_prefix('/')?);
        let named =
            !key.is_empty() && key.bytes().all(|byte| byte.is_ascii_alphanumeric()) && !project.is_empty() && project.bytes().all(|byte| byte.is_ascii_digit());
        let bare = url.port().is_none() && url.password().is_none() && url.query().is_none() && url.fragment().is_none();
        (url.scheme() == "https" && accepts_host(channel, host) && named && bare).then(|| Self {
            key: String::from(key),
            host: String::from(host),
            project: String::from(project),
        })
    }

    /// The tracker this build was given, if it is one `parse` takes for the build's channel.
    fn of_this_build() -> Option<Self> {
        option_env!("SYLO_HOME_GLITCHTIP_DSN").and_then(|dsn| Self::parse(dsn, crate::updates::channel::compiled()))
    }

    fn dsn(&self) -> String {
        format!("https://{}@{}/{}", self.key, self.host, self.project)
    }

    /// The request that sends `event` (its JSON, already scrubbed) to the tracker's envelope endpoint, in a new envelope made at `now`.
    fn asked(&self, event: &Value, now: u64) -> Asked {
        let mut header = Map::new();
        if let Some(id) = event.get("event_id") {
            header.insert(String::from("event_id"), id.clone());
        }
        header.insert(String::from("sent_at"), Value::from(sent_at(now)));
        header.insert(String::from("dsn"), Value::from(self.dsn()));
        let body = format!("{}\n{}\n{event}", Value::Object(header), json!({ "type": "event" }));
        Asked {
            method: String::from("POST"),
            url: format!("https://{}/api/{}/envelope/?sentry_key={}&sentry_version=7&sentry_client=sylo-home%2F1", self.host, self.project, self.key),
            headers: vec![(String::from("content-type"), String::from("application/x-sentry-envelope"))],
            body: body.into_bytes(),
            timeout: SEND_TIMEOUT,
        }
    }
}

/// Whether a build of `channel` may send its reports to `host`: production's exact host, or in a build that isn't production's (staging's, or a
/// developer's that names no channel, as the edge's `local` deployment does) a single label under Railway's generated addresses too.
fn accepts_host(channel: Option<&str>, host: &str) -> bool {
    host == PRODUCTION_HOST || (channel != Some(PRODUCTION) && is_generated(host))
}

/// `/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.up\.railway\.app$/`, the edge's `GENERATED_HOST`.
fn is_generated(host: &str) -> bool {
    let Some(label) = host.strip_suffix(GENERATED_SUFFIX) else { return false };
    let end = |byte: &u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    let bytes = label.as_bytes();
    (1..=63).contains(&bytes.len()) && bytes.first().is_some_and(end) && bytes.last().is_some_and(end) && bytes.iter().all(|byte| end(byte) || *byte == b'-')
}

/// `at`, milliseconds since the epoch, in RFC 3339 at UTC to the millisecond, as JavaScript's `toISOString` writes it.
fn sent_at(at: u64) -> String {
    let (day, ms) = (at / MS_A_DAY, at % MS_A_DAY);
    format!("{}T{:02}:{:02}:{:02}.{:03}Z", logs::date(day), ms / HOUR_MS, ms / 60_000 % 60, ms / 1000 % 60, ms % 1000)
}

/// The event of an envelope as the runtime's SDK writes one, or `None` for anything else. The headers decide nothing beyond their shape: the
/// envelope that leaves is made anew (`Tracker::asked`).
fn event_of(body: &[u8]) -> Option<Map<String, Value>> {
    let text = std::str::from_utf8(body).ok()?;
    let mut lines = text.strip_suffix('\n').unwrap_or(text).split('\n');
    let (Some(header), Some(item), Some(event), None) = (lines.next(), lines.next(), lines.next(), lines.next()) else { return None };
    object(header.as_bytes())?;
    let item = object(item.as_bytes())?;
    let length = item.get("length").is_none_or(|length| length.as_u64() == u64::try_from(event.len()).ok());
    (item.get("type").and_then(Value::as_str) == Some("event") && length).then_some(())?;
    object(event.as_bytes())
}

/// The event as it leaves: scrubbed, its `component` the home's.
fn home_event(event: &Value) -> Value {
    let mut kept = scrub::content_free(event, &TAGS);
    let mut tags = match kept.remove("tags") {
        Some(Value::Object(tags)) => tags,
        _ => Map::new(),
    };
    tags.insert(String::from("component"), Value::from(COMPONENT));
    kept.insert(String::from("tags"), Value::Object(tags));
    Value::Object(kept)
}

/// The reports taken lately: their times within the last hour, and the UTC day's count.
#[derive(Debug, Default)]
struct Limit {
    hour: Vec<u64>,
    day: u64,
    today: u32,
}

impl Limit {
    /// Takes a report at `now` if neither limit is reached. A clock that goes back keeps the hour's times until it is past them again.
    fn take(&mut self, now: u64) -> bool {
        self.hour.retain(|at| now.saturating_sub(*at) < HOUR_MS);
        if now / MS_A_DAY != self.day {
            (self.day, self.today) = (now / MS_A_DAY, 0);
        }
        if self.hour.len() >= PER_HOUR || self.today >= PER_DAY {
            return false;
        }
        self.hour.push(now);
        self.today += 1;
        true
    }
}

/// Where the runtime's reports go, and the agent's own: their local copies, the tracker this build holds, the way out to it, the clock and the agent's log.
pub struct Reports {
    days: Days,
    tracker: Option<Tracker>,
    network: Arc<dyn Network>,
    clock: Box<dyn Fn() -> u64 + Send + Sync>,
    log: Arc<dyn Sink>,
    limit: Mutex<Limit>,
    /// The agent's own taken on a UTC day, and that day: counted from its copies when the day is first asked about.
    own: Mutex<Option<(u64, u32)>>,
}

impl std::fmt::Debug for Reports {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Reports").finish_non_exhaustive()
    }
}

impl Reports {
    /// This build's: its copies in `logs`, the home's log folder, to the tracker it was given over the system's network, logged to `log`.
    pub fn of_this_build(logs: &Path, log: Arc<dyn Sink>) -> Self {
        Self::new(logs, Tracker::of_this_build(), Arc::new(System), Box::new(logs::now_ms), log)
    }

    /// Reports kept in `logs` and sent to `tracker` (none: kept alone) over `network`, by the clock `clock` (milliseconds since the epoch).
    pub fn new(logs: &Path, tracker: Option<Tracker>, network: Arc<dyn Network>, clock: Box<dyn Fn() -> u64 + Send + Sync>, log: Arc<dyn Sink>) -> Self {
        let limit = Mutex::new(Limit::default());
        Self { days: Days::new(logs, PREFIX, Dated::Date), tracker, network, clock, log, limit, own: Mutex::new(None) }
    }

    /// One `POST /report`: checked, limited, scrubbed, kept and sent, as the module says.
    pub fn answer(&self, body: &[u8]) -> Reply {
        let Some(event) = event_of(body) else { return self.told(Whose::Runtime, Outcome::Invalid, false, Reply::error(400, "invalid_report")) };
        self.take(Whose::Runtime, &Value::Object(event))
    }

    /// One of the agent's own reports (`own`), which leaves as the runtime's do, under its own day's limit too.
    pub fn own(&self, event: &Value) {
        let _ = self.take(Whose::Agent, event);
    }

    fn take(&self, whose: Whose, event: &Value) -> Reply {
        let now = (self.clock)();
        let own_left = whose == Whose::Runtime || self.own_left(now);
        if !own_left || !self.limit.lock().unwrap_or_else(PoisonError::into_inner).take(now) {
            return self.told(whose, Outcome::Limited, false, Reply::error(429, "rate_limited"));
        }
        let event = home_event(event);
        // A copy that can't be written (a full day, a full disk) doesn't hold the runtime's report back: the log says so. It holds the agent's, as the
        // copies are what its own day's limit is counted from after a restart.
        let kept = self.days.append(now / MS_A_DAY, &format!("{event}\n"), None);
        if whose == Whose::Agent && !kept {
            return self.told(whose, Outcome::Unkept, kept, Reply::error(503, "unavailable"));
        }
        let Some(tracker) = &self.tracker else { return self.told(whose, Outcome::NoAddress, kept, Reply::error(503, "unavailable")) };
        let (asked, network, log, on_its_way) = (tracker.asked(&event, now), Arc::clone(&self.network), Arc::clone(&self.log), SENDING.begin());
        let sending = std::thread::Builder::new().name(String::from("sylo-home-report")).spawn(move || {
            let _counted = on_its_way;
            let status = network.send(&asked, &[]).map_or(0, |answered| answered.status);
            log.event(whose.event(), &[("outcome", Outcome::Sent.number()), ("status", u64::from(status)), ("kept", u64::from(kept))]);
        });
        if sending.is_err() {
            return self.told(whose, Outcome::NotStarted, kept, Reply::error(503, "unavailable"));
        }
        Reply::json(202, &json!({ "ok": true }))
    }

    /// Whether the agent may report once more on the UTC day of `now`, counted as taken if so. A day not asked about yet starts from its copies.
    fn own_left(&self, now: u64) -> bool {
        let today = now / MS_A_DAY;
        let mut own = self.own.lock().unwrap_or_else(PoisonError::into_inner);
        let taken = match *own {
            Some((day, taken)) if day == today => taken,
            _ => self.own_kept(today),
        };
        let left = taken < OWN_PER_DAY;
        *own = Some((today, taken.saturating_add(u32::from(left))));
        left
    }

    /// How many of the day's copies are the agent's own: those whose site is one of its.
    fn own_kept(&self, day: u64) -> u32 {
        let site = |line: &str| serde_json::from_str::<Value>(line).ok().and_then(|event| event.pointer("/tags/site")?.as_str().map(String::from));
        let own = self.days.read(day).lines().filter(|line| site(line).is_some_and(|site| site.starts_with(OWN_SITE))).count();
        u32::try_from(own).unwrap_or(u32::MAX)
    }

    fn told(&self, whose: Whose, outcome: Outcome, kept: bool, reply: Reply) -> Reply {
        self.log.event(whose.event(), &[("outcome", outcome.number()), ("status", 0), ("kept", u64::from(kept))]);
        reply
    }
}
