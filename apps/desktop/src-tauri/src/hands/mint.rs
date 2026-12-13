//! The host core's own renewal of its edge tokens, so the link recovers with no page behind it. The page hands the core the session's secret
//! once (`hands_session`); from then on the core asks the backend for each token itself, on a schedule it owns and at once when the
//! connection wants one.
//!
//! The one boundary of the session secret (pillar 1): it never reaches a log, a frame, the page or the model, and is sent only to this build's
//! own backend (`backend::Backend`, the origin the build was compiled with, plus one fixed path). `Session` has no `Debug`, `Display`, `Clone`,
//! `Serialize` or accessor; only [`Session::request`] and [`Session::keep`] read its bytes. What leaves this module is an [`Answer`] (an edge
//! token, which the link then checks, or a word), never the secret.
//!
//! `Schedule` is pure state with no clock and no I/O; the driver's thread ticks it, and the blocking HTTPS exchange runs on a thread of its own
//! (`sylo-hands-mint`) that answers through the driver's inbox, so the driver and its stall watch never wait on the network.

use std::sync::Arc;
#[cfg(not(test))]
use std::thread;
use std::time::Duration;

use serde_json::Value;
use zeroize::{Zeroize, Zeroizing};

use super::backend::Backend;
use super::driver::{Driver, Event};
use super::kept::Secrets;
use super::{b64u, log};
use crate::hands::net::{Answered, Asked, Network, Unreached};

/// The path the backend renews a session's tokens at: the one address the secret is sent to, after this build's own origin.
const TOKEN_PATH: &str = "/auth/token";
/// How long one request to the backend may take.
pub const TIMEOUT: Duration = Duration::from_secs(60);
/// A token is renewed this long before the one held ends, less up to `AHEAD_JITTER_MS`.
const AHEAD_MS: u64 = 300_000;
const AHEAD_JITTER_MS: u64 = 60_000;
/// The wait after a first failure, doubling to the ceiling.
const RETRY_FIRST_MS: u64 = 5_000;
const RETRY_CEILING_MS: u64 = 300_000;
/// What a 429's `retry-after` is held between.
const LIMIT_LEAST_MS: u64 = 30_000;
const LIMIT_MOST_MS: u64 = 900_000;
/// A request the system never answered, however long its own timeout: given up on after this.
const WATCHDOG_MS: u64 = 2 * 60_000;
/// The most an answer's body may hold to be read.
const MAX_ANSWER: usize = 4096;
/// The session's secret is 32 bytes.
const SESSION_BYTES: usize = 32;

/// What the sealed entry's service is told this secret is for, so a blob kept as the link's secret never opens as a session.
pub const SEAL_USE: &str = "sylo.hands.session.v1";

/// The session's secret, as the page handed it.
pub struct Session(Zeroizing<String>);

impl Session {
    /// The session in `text`, which must be base64url of exactly 32 bytes.
    pub fn from_text(text: &str) -> Option<Self> {
        (text.len() <= 64 && b64u::decode(text).is_ok_and(|bytes| Zeroizing::new(bytes).len() == SESSION_BYTES))
            .then(|| Self(Zeroizing::new(String::from(text))))
    }

    /// Whether `other` is the same secret.
    pub fn same(&self, other: &Self) -> bool {
        self.0.as_str() == other.0.as_str()
    }

    /// The request that asks `backend` for a new token with this session: a POST of the secret to the one URL, with `content-type` alone.
    pub fn request(&self, backend: &Backend) -> Asked {
        let mut body = Vec::with_capacity(96);
        body.extend_from_slice(br#"{"session":""#);
        body.extend_from_slice(self.0.as_bytes());
        body.extend_from_slice(br#""}"#);
        Asked {
            method: String::from("POST"),
            url: format!("{}{TOKEN_PATH}", backend.origin()),
            headers: vec![(String::from("content-type"), String::from("application/json"))],
            body,
            timeout: TIMEOUT,
        }
    }

    /// Keeps this session for `host` under `secrets`, which is the keystore's place for it; false when it couldn't.
    pub fn keep(&self, secrets: &dyn Secrets, host: &str) -> bool {
        secrets.keep(host, self.0.as_str())
    }

    /// The session `secrets` holds for `host`, if it is one.
    pub fn kept(secrets: &dyn Secrets, host: &str) -> Option<Self> {
        let text = Zeroizing::new(secrets.read(host)?);
        Self::from_text(&text)
    }
}

/// What the backend answered, read: a token to check, or what to do about it.
pub enum Answer {
    /// A 200 whose body holds an edge token: the link checks it.
    Token(String),
    /// A 401 with `error: "unauthenticated"` exactly: the session is dead.
    Dead,
    /// A 429: wait this long (ms) before asking again.
    Limited(u64),
    /// No answer, a timeout, a 5xx or 3xx, any other 4xx, a body that doesn't parse.
    Transient,
}

impl std::fmt::Debug for Answer {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Token(_) => "Answer::Token(..)",
            Self::Dead => "Answer::Dead",
            Self::Limited(_) => "Answer::Limited",
            Self::Transient => "Answer::Transient",
        })
    }
}

/// The header an answer's wait is read from.
const KEEP: [&str; 1] = ["retry-after"];

/// Reads the backend's answer.
pub fn read(answered: Result<Answered, Unreached>) -> Answer {
    let Ok(answered) = answered else {
        return Answer::Transient;
    };
    if answered.body.len() > MAX_ANSWER {
        return Answer::Transient;
    }
    let body: Option<Value> = serde_json::from_slice(&answered.body).ok();
    match answered.status {
        200 => {
            body.as_ref().and_then(|body| body.get("edgeToken")).and_then(Value::as_str).map_or(Answer::Transient, |token| Answer::Token(String::from(token)))
        }
        401 if body.as_ref().and_then(|body| body.get("error")).and_then(Value::as_str) == Some("unauthenticated") => Answer::Dead,
        429 => {
            let seconds = answered.headers.iter().find(|(name, _)| name == "retry-after").and_then(|(_, value)| value.trim().parse::<u64>().ok()).unwrap_or(0);
            Answer::Limited(seconds.saturating_mul(1000).clamp(LIMIT_LEAST_MS, LIMIT_MOST_MS))
        }
        _ => Answer::Transient,
    }
}

/// Asks, on a thread of its own, and tells the driver what came of it. False when no thread could be made.
pub fn spawn(network: Arc<dyn Network>, mut asked: Asked, generation: u64, driver: Driver) -> bool {
    let run = move || {
        // The system's request leaves objects in an autorelease pool, and this thread has none of its own.
        #[cfg(target_os = "macos")]
        let answered = objc2::rc::autoreleasepool(|_| network.send(&asked, &KEEP));
        #[cfg(not(target_os = "macos"))]
        let answered = network.send(&asked, &KEEP);
        asked.body.zeroize();
        driver.send(Event::Minted { generation, answer: read(answered) });
    };
    // The tests answer from a fake with no wait in it, and run it here so what is asked and what is answered cannot race on a loaded machine.
    #[cfg(test)]
    {
        let mut run = run;
        run();
        true
    }
    #[cfg(not(test))]
    thread::Builder::new().name(String::from("sylo-hands-mint")).spawn(run).is_ok()
}

/// What the link made of an answer's token, for the schedule.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The linked account's token, which ends at this time on the core's clock.
    Good {
        ends_at: u64,
    },
    Dead,
    Limited(u64),
    Transient,
    /// A token naming another account, or no link: the session is not this link's.
    Foreign,
    /// A token that names no account yet, or whose times fail: the session stays, and is asked again at the ceiling.
    Later,
}

/// What an answer settled.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Settled {
    /// The answer was for a request since replaced or forgotten.
    Stale,
    Waiting,
    /// The session is over: forget it.
    Ended,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Idle,
    Due(u64),
    InFlight { since: u64 },
}

/// When the next token is asked for. No clock and no I/O: each call is given `now`.
#[derive(Debug)]
pub struct Schedule {
    held: bool,
    generation: u64,
    phase: Phase,
    failures: u32,
    rng: u64,
}

impl Schedule {
    pub const fn new(seed: u64) -> Self {
        Self { held: false, generation: 0, phase: Phase::Idle, failures: 0, rng: seed | 1 }
    }

    pub const fn held(&self) -> bool {
        self.held
    }

    /// A number from 0 to `span`, from a small generator: the schedule's jitter, which keeps no secret.
    fn jitter(&mut self, span: u64) -> u64 {
        self.rng ^= self.rng << 13;
        self.rng ^= self.rng >> 7;
        self.rng ^= self.rng << 17;
        if span == 0 { 0 } else { self.rng % (span + 1) }
    }

    /// A session is held now: it is asked for at once.
    pub fn give(&mut self, now: u64) {
        self.held = true;
        self.generation += 1;
        self.failures = 0;
        self.phase = Phase::Due(now);
    }

    /// The session is gone, or over.
    pub fn end(&mut self) {
        self.held = false;
        self.generation += 1;
        self.failures = 0;
        self.phase = Phase::Idle;
    }

    /// The connection wants a token: asked for at once, unless the backend has been failing, whose wait stands.
    pub fn want(&mut self, now: u64) {
        if self.held && self.failures == 0 && matches!(self.phase, Phase::Due(at) if at > now) {
            self.phase = Phase::Due(now);
        }
    }

    /// The network changed or the Mac woke: the wait starts over, and a request in flight (whose socket may be dead) is replaced.
    pub fn nudge(&mut self, now: u64) {
        if !self.held {
            return;
        }
        if matches!(self.phase, Phase::InFlight { .. }) {
            self.generation += 1;
        }
        self.failures = 0;
        self.phase = Phase::Due(now);
    }

    /// When `fire` next has something to do.
    pub const fn due(&self) -> Option<u64> {
        match self.phase {
            Phase::Idle => None,
            Phase::Due(at) => Some(at),
            Phase::InFlight { since } => Some(since.saturating_add(WATCHDOG_MS)),
        }
    }

    /// The request to make now, by its generation, if one is due. A request out past the watchdog is given up on as a failure.
    pub fn fire(&mut self, now: u64) -> Option<u64> {
        match self.phase {
            Phase::Due(at) if self.held && at <= now => {
                self.phase = Phase::InFlight { since: now };
                Some(self.generation)
            }
            Phase::InFlight { since } if now >= since.saturating_add(WATCHDOG_MS) => {
                self.generation += 1;
                self.fail(now, None);
                None
            }
            _ => None,
        }
    }

    /// Whether `generation` is the request in flight.
    pub fn current(&self, generation: u64) -> bool {
        self.held && generation == self.generation && matches!(self.phase, Phase::InFlight { .. })
    }

    fn fail(&mut self, now: u64, wait: Option<u64>) {
        self.failures = self.failures.saturating_add(1);
        let wait = wait.unwrap_or_else(|| {
            let base = RETRY_FIRST_MS.saturating_mul(1 << self.failures.saturating_sub(1).min(16)).min(RETRY_CEILING_MS);
            // plus or minus a quarter
            let quarter = base / 4;
            base - quarter + self.jitter(quarter * 2)
        });
        self.phase = Phase::Due(now.saturating_add(wait));
    }

    /// What became of the request of `generation`, at `now`.
    pub fn answered(&mut self, generation: u64, outcome: Outcome, now: u64) -> Settled {
        if !self.current(generation) {
            return Settled::Stale;
        }
        match outcome {
            Outcome::Good { ends_at } => {
                self.failures = 0;
                let left = ends_at.saturating_sub(now);
                let lead = AHEAD_MS.min(left / 2);
                let jitter = self.jitter(AHEAD_JITTER_MS.min(left / 4));
                self.phase = Phase::Due(ends_at.saturating_sub(lead).saturating_sub(jitter).max(now.saturating_add(1_000)));
                Settled::Waiting
            }
            Outcome::Dead | Outcome::Foreign => {
                self.end();
                Settled::Ended
            }
            Outcome::Limited(ms) => {
                self.fail(now, Some(ms));
                Settled::Waiting
            }
            Outcome::Transient => {
                self.fail(now, None);
                Settled::Waiting
            }
            Outcome::Later => {
                self.failures = u32::MAX / 2;
                self.fail(now, Some(RETRY_CEILING_MS));
                Settled::Waiting
            }
        }
    }
}

/// Logs one mint's end as numbers only: the code is fixed in the program.
pub fn note(code: u64, ms: u64) {
    log::event("hands.mint", &[("code", code), ("ms", ms)]);
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::{Answer, Backend, KEEP, Outcome, SEAL_USE, Schedule, Session, Settled, read};
    use crate::hands::b64u;
    use crate::hands::kept::Secrets;
    use crate::hands::net::{Answered, Asked, Unreached};

    const CANARY: [u8; 32] = [0xA7; 32];

    fn session() -> Session {
        Session::from_text(&b64u::encode(&CANARY)).expect("a session")
    }

    fn answered(status: u16, body: &str, headers: &[(&str, &str)]) -> Result<Answered, Unreached> {
        Ok(Answered { status, headers: headers.iter().map(|(a, b)| (String::from(*a), String::from(*b))).collect(), body: body.as_bytes().to_vec() })
    }

    #[test]
    fn takes_only_32_bytes_of_base64url() {
        assert!(Session::from_text(&b64u::encode(&[1; 31])).is_none());
        assert!(Session::from_text(&b64u::encode(&[1; 33])).is_none());
        assert!(Session::from_text("not base64 !!").is_none());
        assert!(Session::from_text("").is_none());
        assert!(session().same(&session()));
    }

    #[test]
    fn the_request_is_one_post_to_the_one_url_with_one_header() {
        let asked: Asked = session().request(&Backend::for_tests("https://api.example.com"));
        assert_eq!(asked.method, "POST");
        assert_eq!(asked.url, "https://api.example.com/auth/token");
        assert_eq!(asked.headers, vec![(String::from("content-type"), String::from("application/json"))]);
        assert_eq!(String::from_utf8(asked.body).expect("text"), format!(r#"{{"session":"{}"}}"#, b64u::encode(&CANARY)));
    }

    #[test]
    fn reads_each_answer_as_the_spec_says() {
        assert!(matches!(read(answered(200, r#"{"edgeToken":"a.b.c","backendToken":"x","expires":1}"#, &[])), Answer::Token(token) if token == "a.b.c"));
        assert!(matches!(read(answered(200, "{}", &[])), Answer::Transient));
        assert!(matches!(read(answered(200, "garbage", &[])), Answer::Transient));
        assert!(matches!(read(answered(401, r#"{"error":"unauthenticated"}"#, &[])), Answer::Dead));
        // anything but the exact pair is transient: a proxy's page, another error, a 3xx
        assert!(matches!(read(answered(401, r#"{"error":"other"}"#, &[])), Answer::Transient));
        assert!(matches!(read(answered(401, "<html>", &[])), Answer::Transient));
        assert!(matches!(read(answered(403, r#"{"error":"unauthenticated"}"#, &[])), Answer::Transient));
        assert!(matches!(read(answered(302, "", &[("location", "https://elsewhere.example.com")])), Answer::Transient));
        assert!(matches!(read(answered(500, "", &[])), Answer::Transient));
        assert!(matches!(read(Err(Unreached)), Answer::Transient));
        assert!(matches!(read(answered(200, &format!(r#"{{"edgeToken":"{}"}}"#, "a".repeat(5000)), &[])), Answer::Transient), "over 4 KiB is unparseable");
        assert!(matches!(read(answered(429, "", &[("retry-after", "1")])), Answer::Limited(30_000)));
        assert!(matches!(read(answered(429, "", &[("retry-after", "120")])), Answer::Limited(120_000)));
        assert!(matches!(read(answered(429, "", &[("retry-after", "99999")])), Answer::Limited(900_000)));
        assert!(matches!(read(answered(429, "", &[])), Answer::Limited(30_000)));
        assert_eq!(KEEP, ["retry-after"]);
    }

    #[test]
    fn neither_a_debug_form_nor_the_seal_use_shows_the_secret() {
        let text = format!("{:?}", read(answered(200, r#"{"edgeToken":"a.b.c"}"#, &[])));
        assert!(!text.contains("a.b.c"));
        assert!(!SEAL_USE.is_empty());
    }

    struct Memory(Mutex<Option<(String, String)>>);

    impl crate::hands::kept::Secrets for Memory {
        fn keep(&self, host: &str, secret: &str) -> bool {
            *self.0.lock().expect("lock") = Some((String::from(host), String::from(secret)));
            true
        }

        fn read(&self, host: &str) -> Option<String> {
            self.0.lock().expect("lock").clone().filter(|(named, _)| named == host).map(|(_, secret)| secret)
        }

        fn forget(&self, _: &str) {
            *self.0.lock().expect("lock") = None;
        }
    }

    #[test]
    fn a_kept_session_comes_back_only_as_a_session() {
        let memory = Memory(Mutex::new(None));
        assert!(session().keep(&memory, "host"));
        assert!(Session::kept(&memory, "host").is_some_and(|back| back.same(&session())));
        assert!(Session::kept(&memory, "other").is_none());
        memory.keep("host", "not a session");
        assert!(Session::kept(&memory, "host").is_none());
    }

    fn started(now: u64) -> (Schedule, u64) {
        let mut schedule = Schedule::new(9);
        schedule.give(now);
        let generation = schedule.fire(now).expect("asked at once");
        (schedule, generation)
    }

    #[test]
    fn renews_ahead_of_the_end_and_over_a_day_never_stops() {
        let (mut schedule, mut generation) = started(0);
        let mut now = 0_u64;
        let mut asked = 1;
        while now < 24 * 3_600_000 {
            let ends = now + 900_000;
            assert_eq!(schedule.answered(generation, Outcome::Good { ends_at: ends }, now), Settled::Waiting);
            let due = schedule.due().expect("the next is scheduled");
            assert!(due >= ends - 360_000 && due <= ends - 300_000, "{due} for a token ending at {ends}");
            now = due;
            generation = schedule.fire(now).expect("due");
            asked += 1;
        }
        assert!(asked > 140, "about one request a ten minutes: {asked}");
    }

    #[test]
    fn a_failure_waits_within_its_bounds_and_never_gives_up() {
        let (mut schedule, mut generation) = started(1_000);
        let mut now = 1_000_u64;
        for round in 1..=40_u32 {
            assert_eq!(schedule.answered(generation, Outcome::Transient, now), Settled::Waiting);
            let wait = schedule.due().expect("scheduled") - now;
            let base = (5_000_u64 << (round - 1).min(16)).min(300_000);
            assert!(wait >= base * 3 / 4 && wait <= base * 5 / 4, "round {round}: {wait} for {base}");
            now += wait;
            generation = schedule.fire(now).expect("it goes on for ever");
        }
        // the connection asking does not cut a failing backend's wait short; the network changing does
        schedule.answered(generation, Outcome::Transient, now);
        let due = schedule.due().expect("scheduled");
        schedule.want(now);
        assert_eq!(schedule.due(), Some(due));
        schedule.nudge(now);
        assert_eq!(schedule.due(), Some(now));
    }

    #[test]
    fn the_connection_wanting_a_token_brings_the_next_request_forward() {
        let (mut schedule, generation) = started(0);
        assert_eq!(schedule.answered(generation, Outcome::Good { ends_at: 900_000 }, 0), Settled::Waiting);
        assert!(schedule.due().is_some_and(|at| at > 500_000));
        schedule.want(1_000);
        assert_eq!(schedule.due(), Some(1_000));
        assert_eq!(schedule.fire(1_000), Some(schedule.generation));
        // a want while one is in flight, or with no session, changes nothing
        schedule.want(2_000);
        assert_eq!(schedule.due(), Some(1_000 + 120_000));
        let mut none = Schedule::new(1);
        none.want(0);
        assert_eq!(none.due(), None);
    }

    #[test]
    fn a_limit_waits_as_told_and_a_dead_session_stops_for_good() {
        let (mut schedule, generation) = started(0);
        schedule.answered(generation, Outcome::Limited(120_000), 0);
        assert_eq!(schedule.due(), Some(120_000));
        let generation = schedule.fire(120_000).expect("due");
        assert_eq!(schedule.answered(generation, Outcome::Dead, 120_000), Settled::Ended);
        assert_eq!(schedule.due(), None);
        assert!(!schedule.held());
        for hour in 1..=24 {
            assert_eq!(schedule.fire(hour * 3_600_000), None);
        }
        schedule.want(0);
        schedule.nudge(5);
        assert_eq!(schedule.due(), None, "nothing until a new session is handed");
    }

    #[test]
    fn a_late_answer_for_a_replaced_request_is_dropped() {
        let (mut schedule, generation) = started(0);
        schedule.nudge(10);
        assert_eq!(schedule.answered(generation, Outcome::Dead, 11), Settled::Stale);
        assert!(schedule.held());
        let second = schedule.fire(10).expect("asked again");
        schedule.end();
        assert_eq!(schedule.answered(second, Outcome::Good { ends_at: 900_000 }, 12), Settled::Stale);
    }

    #[test]
    fn a_request_the_system_never_answers_is_given_up_on() {
        let (mut schedule, _) = started(0);
        assert_eq!(schedule.due(), Some(120_000));
        assert_eq!(schedule.fire(119_999), None);
        assert_eq!(schedule.fire(120_000), None);
        assert!(schedule.due().is_some_and(|at| at > 120_000), "a retry is scheduled");
    }

    #[test]
    fn a_session_that_names_no_account_yet_is_asked_at_the_ceiling() {
        let (mut schedule, generation) = started(0);
        assert_eq!(schedule.answered(generation, Outcome::Later, 0), Settled::Waiting);
        assert_eq!(schedule.due(), Some(300_000));
        assert!(schedule.held());
    }
}
