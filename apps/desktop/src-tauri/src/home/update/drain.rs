//! The drain before an update (home spec, rule 49): what the agent does with the runtime between "install now" and the restart onto the new
//! build, each step bounded, so the whole of it ends within `Bounds::total`, about a minute and a quarter, whatever the runtime does:
//!
//! 1. **Runs in flight** finish with their keys: the agent asks the runtime what it is working on (`/activity`, rule 48) each second, for at
//!    most a minute, until nothing is.
//! 2. **`update`** (rule 47): the runtime says `updating` on its tunnel, drops every key it holds, closes the tunnel, and only then answers; the
//!    agent waits 10 seconds at most. Phones show "updating" for the ten minutes the relay gives it (rule 19).
//! 3. **The stop**: the supervisor's SIGTERM, which workerd answers by finishing what is in flight, and SIGKILL after its grace period.
//!
//! The runtime is reached on its loopback port with the agent's secret (rule 43), as the move's package reaches it: `/activity` here, the `update`
//! notice through `home::notice`. What it says holds counts and a flag, nothing of the person's. Mailbox items need no flush: the runtime
//! keeps one in memory alone until its receipt (rule 23), so the relay still holds any it hadn't stored.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::{Duration, Instant};

use serde_json::json;

use super::quiet::Activity;
use crate::hands::b64u;
use crate::home::keeper::Local;
use crate::home::logs::Sink;
use crate::home::notice::{self, Notice};

/// What the drain asks of the runtime.
pub trait Runtime: Send + Sync {
    /// What it is working on now (rule 48), or `None` when it didn't answer.
    fn activity(&self) -> Option<Activity>;
    /// The `update` notice (rule 47): the status it answered, or `None` when it didn't within the notice's wait.
    fn notice_update(&self) -> Option<u16>;
}

/// What the drain asks of the agent around the runtime.
pub trait Ends {
    /// Stops the runtime: the supervisor's own stop, with its grace period.
    fn stop(&self);
}

/// Each step's bound.
#[derive(Clone, Copy, Debug)]
pub struct Bounds {
    pub runs: Duration,
    pub notice: Duration,
    /// The supervisor's grace period, which `Ends::stop` waits within.
    pub stop: Duration,
    /// How often the runs are asked about.
    pub step: Duration,
}

impl Default for Bounds {
    fn default() -> Self {
        Self { runs: Duration::from_secs(60), notice: Duration::from_secs(10), stop: Duration::from_secs(10), step: Duration::from_secs(1) }
    }
}

impl Bounds {
    /// The most the drain takes.
    pub fn total(&self) -> Duration {
        self.runs + self.step + self.notice + self.stop
    }
}

/// How the drain went, for the log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Drained {
    /// The runs ended before the wait did.
    pub runs_ended: bool,
    /// The runtime answered the `update` notice in time.
    pub noticed: bool,
}

/// Drains the runtime as the steps above say, within `bounds.total()`. `past_runs` is told once the wait for runs is over, so the window stops
/// saying your Sylo is finishing something.
pub fn drain(runtime: &dyn Runtime, ends: &dyn Ends, bounds: &Bounds, log: &dyn Sink, past_runs: &dyn Fn()) -> Drained {
    let started = Instant::now();
    let mut runs_ended = false;
    loop {
        if runtime.activity().is_some_and(|activity| activity.runs == 0) {
            runs_ended = true;
            break;
        }
        if started.elapsed() + bounds.step > bounds.runs {
            break;
        }
        std::thread::sleep(bounds.step);
    }
    past_runs();
    let noticed = runtime.notice_update() == Some(200);
    log.event("home.update.drained", &[("runs_ended", u64::from(runs_ended)), ("noticed", u64::from(noticed))]);
    ends.stop();
    Drained { runs_ended, noticed }
}

/// The runtime on its loopback socket, as the agent reaches it.
pub struct Loopback {
    pub local: std::sync::Arc<Local>,
    pub account: [u8; 32],
    /// Raised before the `update` notice: from then on the agent's other notices (`start` at each health check, `wake`) aren't sent, so
    /// nothing opens the tunnel again before the runtime stops (rule 47).
    pub updating: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

/// The most an answer of these routes holds.
const MAX_ANSWER: u64 = 8192;
/// How long `/activity` may take: it reads counts the object keeps.
const ACTIVITY_WAIT: Duration = Duration::from_secs(5);

/// `POST path` on the runtime's port with the agent's secret and `body`: the status and body it answered within `wait`.
pub fn post(local: &Local, path: &str, body: &serde_json::Value, wait: Duration) -> Option<(u16, Vec<u8>)> {
    let port = local.port();
    if port == 0 {
        return None;
    }
    let body = body.to_string();
    let mut stream = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_secs(2)).ok()?;
    stream.set_read_timeout(Some(wait)).ok()?;
    stream.set_write_timeout(Some(wait)).ok()?;
    let head = format!(
        "POST {path} HTTP/1.1\r\nhost: 127.0.0.1:{port}\r\nconnection: close\r\ncontent-type: application/json\r\ncontent-length: {}\r\nsylo-agent: {}\r\n\r\n",
        body.len(),
        b64u::encode(local.agent())
    );
    stream.write_all(head.as_bytes()).and_then(|()| stream.write_all(body.as_bytes())).ok()?;
    let mut answer = Vec::new();
    stream.take(MAX_ANSWER + 4096).read_to_end(&mut answer).ok()?;
    let end = answer.windows(4).position(|window| window == b"\r\n\r\n")?;
    let status = std::str::from_utf8(&answer[..end]).ok()?.strip_prefix("HTTP/1.1 ")?.get(..3)?.parse().ok()?;
    Some((status, answer[end + 4..].to_vec()))
}

/// Rule 48's answer, read strictly: exactly `devices`, `runs` and `update_needed`.
pub fn activity_of(body: &[u8]) -> Option<Activity> {
    let json: serde_json::Value = serde_json::from_slice(body).ok()?;
    let members = json.as_object()?;
    if members.len() != 3 {
        return None;
    }
    let count = |name: &str| members.get(name)?.as_u64().and_then(|count| u32::try_from(count).ok());
    Some(Activity { devices: count("devices")?, runs: count("runs")?, update_needed: members.get("update_needed")?.as_bool()? })
}

impl Runtime for Loopback {
    fn activity(&self) -> Option<Activity> {
        let (status, body) = post(&self.local, "/activity", &json!({ "account": b64u::encode(&self.account) }), ACTIVITY_WAIT)?;
        (status == 200).then(|| activity_of(&body)).flatten()
    }

    fn notice_update(&self) -> Option<u16> {
        self.updating.store(true, std::sync::atomic::Ordering::SeqCst);
        notice::send(self.local.port(), &self.account, self.local.agent(), Notice::Update)
    }
}
