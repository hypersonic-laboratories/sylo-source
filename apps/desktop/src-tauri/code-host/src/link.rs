//! The host's side of the client protocol on the one connection your Sylo opens to the box's code host (the client protocol, "Device hosts";
//! the device-host spec, rules 76 to 85), as a state machine with no I/O and no clock of its own: the port tells it what happened and when,
//! and does what it answers, so every rule about time is tested at its edges.
//!
//! The connection is your Sylo's, opened from its side; on it the host speaks first, as every host does: `hello`, then on `welcome` its
//! `host_hello`, after which it takes calls. Each result is kept for 10 minutes and given again for a call repeated with its id (rule 81); the
//! coding reports are numbered where they are made and told again after each `host_hello`, so your Sylo misses none of a run's states, open
//! requests and results across a dropped connection (rules 61 and 74).

use std::collections::{BTreeMap, HashSet};

use sylo_host_core::wire::{
    CODE_MINOR, CODE_REPORT_MINOR, CodeReport, CodeState, FromHost, Hello, HostCall, HostCode, HostHello, HostResult, HostState, HostStatus, Label, Message,
    PING, Platform, ToHost,
};

/// The minor the box's host says in its `hello`: the client protocol's first that has the platform `cloud` (its rule 887).
pub const CLOUD_MINOR: u64 = 94;
/// The host's app and version, for the server's logs.
pub const APP: &str = concat!("sylo-box/", env!("CARGO_PKG_VERSION"));
/// How often the host pings, and how long it waits to hear anything after one before it takes the connection for gone.
pub const PING_EVERY_MS: u64 = 30_000;
pub const SILENT_MS: u64 = 60_000;
/// How long the `welcome` may take.
pub const WELCOME_WITHIN_MS: u64 = 30_000;
/// How often the host says its state, ops and label though none changed (the client protocol's `host_status`).
pub const STATUS_EVERY_MS: u64 = 300_000;
/// How long a result is kept after it is answered (rule 81), and the most kept.
pub const KEEP_RESULTS_MS: u64 = 600_000;
pub const MAX_KEPT: usize = 2048;
/// The most streams whose latest state, the most open requests, and the most results of ended runs the host tells again after a reconnect.
pub const MAX_STATES: usize = 128;
pub const MAX_REQUESTS: usize = 16;
pub const MAX_RESULTS: usize = 64;

const CLOSE_NORMAL: u16 = 1000;
const CLOSE_GOING: u16 = 1001;
const CLOSE_PROTOCOL: u16 = 1002;

/// Who the host is on the connection: the id and secret its start gave it, and the name it shows.
#[derive(Clone)]
pub struct Identity {
    pub host_id: String,
    pub secret: String,
    pub label: Label,
}

/// What the port does next.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Out {
    /// Send this text on connection `conn`.
    Send {
        conn: u64,
        text: String,
    },
    Close {
        conn: u64,
        code: u16,
    },
    /// Run this call, read at `read_at`.
    Call {
        call: HostCall,
        read_at: u64,
    },
    /// Stop this call: one that waits ends `cancelled`, one that runs stops before its next commit point.
    Cancel {
        call_id: String,
    },
    /// Pause, as rule 34 says: every run ends and every call after is refused.
    Pause,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Hello { since: u64 },
    Open { minor: u64 },
}

#[derive(Clone, Copy, Debug)]
struct Conn {
    id: u64,
    phase: Phase,
    /// When anything was last heard on it, and when the host last pinged.
    heard: u64,
    pinged: u64,
    /// When it last said its state, ops and label.
    told: u64,
}

struct Kept {
    result: HostResult,
    at: u64,
}

/// The host's connection and what it keeps across connections.
pub struct Link {
    identity: Identity,
    ops: Vec<String>,
    state: HostState,
    conn: Option<Conn>,
    /// The calls handed on and not answered yet, by id.
    running: HashSet<String>,
    kept: BTreeMap<String, Kept>,
    /// The latest state of each stream, in the order they last changed; the open requests by id; the result of each run that ended.
    states: Vec<(String, HostCode)>,
    requests: BTreeMap<String, HostCode>,
    results: Vec<(String, HostCode)>,
}

impl Link {
    /// The host before any connection: `ops` are those it carries out, as the device-host spec names them.
    pub fn new(identity: Identity, ops: &[&str]) -> Self {
        Self {
            identity,
            ops: ops.iter().map(|op| String::from(*op)).collect(),
            state: HostState::Ready,
            conn: None,
            running: HashSet::new(),
            kept: BTreeMap::new(),
            states: Vec::new(),
            requests: BTreeMap::new(),
            results: Vec::new(),
        }
    }

    /// A connection of your Sylo's opened (its upgrade passed): it replaces the one before, which is closed, and the host says `hello`.
    pub fn opened(&mut self, conn: u64, now: u64) -> Vec<Out> {
        let mut out = Vec::new();
        if let Some(older) = self.conn.take() {
            out.push(Out::Close { conn: older.id, code: CLOSE_NORMAL });
        }
        self.conn = Some(Conn { id: conn, phase: Phase::Hello { since: now }, heard: now, pinged: now, told: now });
        let hello = FromHost::Hello(Hello { minor: CLOUD_MINOR, after_seq: 0, client: Some(String::from(APP)), caps: None });
        out.extend(self.send(conn, &hello));
        out
    }

    /// The connection ended, from either side.
    pub fn closed(&mut self, conn: u64) {
        if self.conn.is_some_and(|open| open.id == conn) {
            self.conn = None;
        }
    }

    /// Whether the server takes this host's frames now.
    #[cfg(test)]
    fn is_open(&self) -> bool {
        matches!(self.conn, Some(Conn { phase: Phase::Open { .. }, .. }))
    }

    /// A text message on connection `conn`.
    pub fn received(&mut self, conn: u64, text: &str, now: u64) -> Vec<Out> {
        let Some(open) = self.conn.as_mut().filter(|open| open.id == conn) else { return Vec::new() };
        open.heard = now;
        let phase = open.phase;
        let Ok(frame) = ToHost::decode(Message::Text(text)) else {
            // A frame the host can't read: before `welcome` the connection is no good, after it the frame is dropped (rule 14).
            return if matches!(phase, Phase::Hello { .. }) { self.give_up(conn, CLOSE_PROTOCOL) } else { Vec::new() };
        };
        match (phase, frame) {
            (Phase::Hello { .. }, ToHost::Welcome(welcome)) => {
                if !(1..=CLOUD_MINOR).contains(&welcome.minor) || welcome.latest_seq != 0 || welcome.activation_key.is_some() {
                    return self.give_up(conn, CLOSE_PROTOCOL);
                }
                self.welcomed(conn, welcome.minor, now)
            }
            (Phase::Hello { .. }, ToHost::Pong) | (_, ToHost::Error(_)) => Vec::new(),
            (Phase::Hello { .. }, _) => self.give_up(conn, CLOSE_PROTOCOL),
            (Phase::Open { .. }, ToHost::Call(call)) => self.call(conn, call, now),
            (Phase::Open { .. }, ToHost::Cancel(cancel)) => vec![Out::Cancel { call_id: cancel.call_id }],
            (Phase::Open { .. }, ToHost::Pause) => vec![Out::Pause],
            (Phase::Open { .. }, ToHost::Pong | ToHost::Welcome(_) | ToHost::UnitResult(_) | ToHost::Journal(_))
            | (Phase::Open { .. }, ToHost::DataOpen(_) | ToHost::DataCredit(_) | ToHost::DataClose(_) | ToHost::Grant(_)) => Vec::new(),
        }
    }

    // `welcome`: the host says who it is, then tells again what your Sylo may have missed: the results of the last 10 minutes and the coding
    // reports it holds, each with the number it was made with.
    fn welcomed(&mut self, conn: u64, minor: u64, now: u64) -> Vec<Out> {
        if let Some(open) = self.conn.as_mut() {
            open.phase = Phase::Open { minor };
            open.told = now;
        }
        let hello = FromHost::HostHello(HostHello {
            host_id: self.identity.host_id.clone(),
            secret: self.identity.secret.clone(),
            platform: Platform::Cloud,
            label: String::from(self.identity.label.as_str()),
            app: String::from(APP),
            ops: self.ops.clone(),
            state: self.state,
            machine: None,
            proof: None,
            data: None,
            streams: None,
        });
        let mut out = self.send(conn, &hello);
        self.forget(now);
        let kept: Vec<HostResult> = self.kept.values().map(|kept| kept.result.clone()).collect();
        for result in kept {
            out.extend(self.send(conn, &FromHost::Result(result)));
        }
        let held: Vec<HostCode> =
            self.states.iter().chain(self.results.iter()).map(|(_, report)| report.clone()).chain(self.requests.values().cloned()).collect();
        for report in held {
            out.extend(self.report(conn, minor, report));
        }
        out
    }

    // A call: one answered in the last 10 minutes is answered again from what was kept, and one still running is answered once it ends, so no
    // call runs twice (rule 4).
    fn call(&mut self, conn: u64, call: HostCall, now: u64) -> Vec<Out> {
        self.forget(now);
        if let Some(kept) = self.kept.get(&call.call_id) {
            let result = kept.result.clone();
            return self.send(conn, &FromHost::Result(result));
        }
        if !self.running.insert(call.call_id.clone()) {
            return Vec::new();
        }
        vec![Out::Call { call, read_at: now }]
    }

    /// A call's one result: kept, and sent now when the server takes this host's frames, or after the next `host_hello` otherwise.
    pub fn result(&mut self, result: HostResult, now: u64) -> Vec<Out> {
        self.running.remove(&result.call_id);
        self.forget(now);
        if self.kept.len() >= MAX_KEPT
            && let Some(oldest) = self.kept.iter().min_by_key(|(_, kept)| kept.at).map(|(id, _)| id.clone())
        {
            self.kept.remove(&oldest);
        }
        self.kept.insert(result.call_id.clone(), Kept { result: result.clone(), at: now });
        match self.conn {
            Some(Conn { id, phase: Phase::Open { .. }, .. }) => self.send(id, &FromHost::Result(result)),
            _ => Vec::new(),
        }
    }

    /// A coding report, numbered already: held to be told again after each `host_hello`, and sent now when the server takes this host's frames.
    pub fn code(&mut self, report: HostCode) -> Vec<Out> {
        match (report.event, report.stream(), report.request.clone()) {
            (CodeReport::Request, _, Some(request)) => {
                if self.requests.len() < MAX_REQUESTS || self.requests.contains_key(&request) {
                    self.requests.insert(request, report.clone());
                }
            }
            (CodeReport::Settled, _, Some(request)) => {
                self.requests.remove(&request);
            }
            (CodeReport::State, Some(stream), _) => {
                self.states.retain(|(held, _)| *held != stream);
                if self.states.len() >= MAX_STATES {
                    // An ended stream goes first: what a running one is doing matters more to your Sylo.
                    let at = self.states.iter().position(|(_, held)| held.state == Some(CodeState::Ended)).unwrap_or(0);
                    self.states.remove(at);
                }
                self.states.push((stream, report.clone()));
            }
            (CodeReport::Result, Some(stream), _) => {
                self.results.retain(|(held, _)| *held != stream);
                if self.results.len() >= MAX_RESULTS {
                    self.results.remove(0);
                }
                self.results.push((stream, report.clone()));
            }
            _ => {}
        }
        match self.conn {
            Some(Conn { id, phase: Phase::Open { minor }, .. }) => self.report(id, minor, report),
            _ => Vec::new(),
        }
    }

    /// The host is paused from here on: it says so, and refuses every call (the port's single entry reads `paused`).
    pub fn pause(&mut self) -> Vec<Out> {
        self.state = HostState::Paused;
        self.status()
    }

    #[cfg(test)]
    fn paused(&self) -> bool {
        self.state == HostState::Paused
    }

    /// Time passed: a ping every 30 seconds, the state every 5 minutes, and a connection that said nothing for a minute, or no `welcome` in
    /// time, closed.
    pub fn tick(&mut self, now: u64) -> Vec<Out> {
        let Some(open) = self.conn else { return Vec::new() };
        if let Phase::Hello { since } = open.phase
            && now.saturating_sub(since) >= WELCOME_WITHIN_MS
        {
            return self.give_up(open.id, CLOSE_GOING);
        }
        if now.saturating_sub(open.heard) >= SILENT_MS {
            return self.give_up(open.id, CLOSE_GOING);
        }
        let mut out = Vec::new();
        if now.saturating_sub(open.pinged) >= PING_EVERY_MS {
            out.push(Out::Send { conn: open.id, text: String::from(PING) });
            if let Some(held) = self.conn.as_mut() {
                held.pinged = now;
            }
        }
        if matches!(open.phase, Phase::Open { .. }) && now.saturating_sub(open.told) >= STATUS_EVERY_MS {
            out.extend(self.status());
            if let Some(held) = self.conn.as_mut() {
                held.told = now;
            }
        }
        out
    }

    fn status(&self) -> Vec<Out> {
        match self.conn {
            Some(Conn { id, phase: Phase::Open { .. }, .. }) => {
                let status = HostStatus {
                    state: self.state,
                    ops: Some(self.ops.clone()),
                    label: Some(String::from(self.identity.label.as_str())),
                    remote: None,
                    away: None,
                };
                self.send(id, &FromHost::Status(status))
            }
            _ => Vec::new(),
        }
    }

    // A report as the server this connection is with reads it (rules 882 to 884): none below minor 85, no number and no `result` below 91.
    fn report(&self, conn: u64, minor: u64, mut report: HostCode) -> Vec<Out> {
        if minor < CODE_MINOR {
            return Vec::new();
        }
        if minor < CODE_REPORT_MINOR {
            if report.event == CodeReport::Result {
                return Vec::new();
            }
            report.seq = None;
        }
        self.send(conn, &FromHost::Code(report))
    }

    fn give_up(&mut self, conn: u64, code: u16) -> Vec<Out> {
        self.closed(conn);
        vec![Out::Close { conn, code }]
    }

    fn forget(&mut self, now: u64) {
        self.kept.retain(|_, kept| now.saturating_sub(kept.at) < KEEP_RESULTS_MS);
    }

    // A frame that doesn't encode is one the server would refuse: it isn't sent (a request that can't go lapses as a denial on its own).
    fn send(&self, conn: u64, frame: &FromHost) -> Vec<Out> {
        frame.encode().map(|text| Out::Send { conn, text }).into_iter().collect()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};
    use sylo_host_core::wire::{HostCode, HostResult, Label, Outcome};

    use super::{CLOUD_MINOR, Identity, KEEP_RESULTS_MS, Link, Out, PING_EVERY_MS, SILENT_MS, STATUS_EVERY_MS};

    const SECRET: &str = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
    const RUN: &str = "r0123456789abcdef";

    fn link() -> Link {
        let identity =
            Identity { host_id: String::from("box-host-1"), secret: String::from(SECRET), label: Label::from_name("Your Sylo's computer").expect("a label") };
        Link::new(identity, &["code_status", "code_run"])
    }

    fn frames(out: &[Out]) -> Vec<Value> {
        out.iter()
            .filter_map(|each| match each {
                Out::Send { text, .. } => Some(serde_json::from_str(text).expect("JSON")),
                _ => None,
            })
            .collect()
    }

    fn welcome(minor: u64) -> String {
        json!({"v": 1, "type": "welcome", "minor": minor, "latestSeq": 0}).to_string()
    }

    fn call(id: &str) -> String {
        json!({"v": 1, "type": "host_call", "callId": id, "op": "code_status", "args": {}, "budgetMs": 20_000, "origin": "turn", "work": "w1"}).to_string()
    }

    fn open(link: &mut Link, conn: u64, minor: u64, now: u64) -> Vec<Value> {
        let hello = frames(&link.opened(conn, now));
        assert_eq!(hello, [json!({"v": 1, "type": "hello", "minor": CLOUD_MINOR, "afterSeq": 0, "client": super::APP})]);
        frames(&link.received(conn, &welcome(minor), now))
    }

    fn report(value: Value) -> HostCode {
        serde_json::from_value(value).expect("a report")
    }

    #[test]
    fn the_host_says_hello_then_who_it_is_with_the_platform_cloud() {
        let mut link = link();
        let said = open(&mut link, 1, CLOUD_MINOR, 0);
        assert_eq!(said.len(), 1);
        assert_eq!(said[0]["type"], "host_hello");
        assert_eq!(said[0]["hostId"], "box-host-1");
        assert_eq!(said[0]["secret"], SECRET);
        assert_eq!(said[0]["platform"], "cloud");
        assert_eq!(said[0]["label"], "Your Sylo's computer");
        assert_eq!(said[0]["ops"], json!(["code_status", "code_run"]));
        assert_eq!(said[0]["state"], "ready");
        assert!(link.is_open());
    }

    #[test]
    fn a_welcome_it_cannot_take_or_another_frame_first_ends_the_connection() {
        for refused in [
            welcome(0),
            welcome(CLOUD_MINOR + 1),
            json!({"v": 1, "type": "welcome", "minor": 94, "latestSeq": 3}).to_string(),
            call("c1"),
            String::from("nope"),
        ] {
            let mut link = link();
            let _ = link.opened(1, 0);
            assert_eq!(link.received(1, &refused, 10), [Out::Close { conn: 1, code: 1002 }], "{refused}");
            assert!(!link.is_open());
        }
    }

    #[test]
    fn a_newer_connection_replaces_the_older_and_frames_of_the_older_are_not_heard() {
        let mut link = link();
        let _ = open(&mut link, 1, CLOUD_MINOR, 0);
        let out = link.opened(2, 10);
        assert_eq!(out[0], Out::Close { conn: 1, code: 1000 });
        assert!(link.received(1, &call("c1"), 20).is_empty(), "the older connection is not this host's any more");
        assert!(!link.is_open(), "the newer one waits for its welcome");
    }

    #[test]
    fn a_call_runs_once_and_a_repeat_gets_the_kept_result() {
        let mut link = link();
        let _ = open(&mut link, 1, CLOUD_MINOR, 0);
        let out = link.received(1, &call("c1"), 5);
        assert!(matches!(&out[..], [Out::Call { call, read_at: 5 }] if call.call_id == "c1"));
        assert!(link.received(1, &call("c1"), 6).is_empty(), "still running: answered once it ends");
        let done = HostResult::done("c1", String::from("Claude Code: found"), None);
        assert_eq!(frames(&link.result(done, 7))[0]["outcome"], "done");
        assert_eq!(frames(&link.received(1, &call("c1"), 8))[0]["callId"], "c1", "a repeat is answered from what was kept");
        assert!(matches!(&link.received(1, &call("c1"), 8 + KEEP_RESULTS_MS)[..], [Out::Call { .. }]), "kept 10 minutes");
    }

    #[test]
    fn a_result_made_while_no_connection_was_open_goes_after_the_next_host_hello() {
        let mut link = link();
        let _ = open(&mut link, 1, CLOUD_MINOR, 0);
        let _ = link.received(1, &call("c1"), 1);
        link.closed(1);
        assert!(link.result(HostResult::ended("c1", Outcome::Refused, "not_found", None), 2).is_empty());
        let said = open(&mut link, 2, CLOUD_MINOR, 3);
        assert_eq!(said.iter().map(|frame| frame["type"].as_str().expect("type")).collect::<Vec<_>>(), ["host_hello", "host_result"]);
    }

    #[test]
    fn reports_are_told_now_and_again_after_a_reconnect_with_their_numbers() {
        let mut link = link();
        let _ = open(&mut link, 1, CLOUD_MINOR, 0);
        let working = report(json!({"run": RUN, "event": "state", "state": "working", "cursor": 1, "seq": 1}));
        let request = report(
            json!({"run": RUN, "event": "request", "request": "AAAAAAAAAAAAAAAAAAAAAA", "tool": "Bash", "input": "{}", "hash": "0".repeat(64), "waitMs": 600_000, "seq": 2}),
        );
        assert_eq!(frames(&link.code(working))[0]["seq"], 1);
        assert_eq!(frames(&link.code(request))[0]["event"], "request");
        link.closed(1);
        let ended = report(json!({"run": RUN, "event": "state", "state": "ended", "cursor": 4, "exit": 0, "seq": 3}));
        let result = report(json!({"run": RUN, "event": "result", "cursor": 4, "exit": 0, "text": "done", "seq": 4}));
        assert!(link.code(ended).is_empty() && link.code(result).is_empty(), "nobody to tell now");
        let said = open(&mut link, 2, CLOUD_MINOR, 1);
        let told: Vec<(String, u64)> =
            said[1..].iter().map(|frame| (frame["event"].as_str().expect("event").to_owned(), frame["seq"].as_u64().expect("a number"))).collect();
        assert_eq!(
            told,
            [(String::from("state"), 3), (String::from("result"), 4), (String::from("request"), 2)],
            "the latest state, the result, the open request"
        );
        let settled = report(json!({"run": RUN, "event": "settled", "request": "AAAAAAAAAAAAAAAAAAAAAA", "answer": "lapsed", "seq": 5}));
        let _ = link.code(settled);
        let again = open(&mut link, 3, CLOUD_MINOR, 2);
        assert!(again.iter().all(|frame| frame["event"] != "request"), "a settled request is not told again");
    }

    #[test]
    fn an_older_server_gets_no_number_and_no_result() {
        let mut link = link();
        let _ = open(&mut link, 1, 90, 0);
        let working = report(json!({"run": RUN, "event": "state", "state": "working", "cursor": 1, "seq": 1}));
        assert!(frames(&link.code(working))[0].get("seq").is_none());
        let result = report(json!({"run": RUN, "event": "result", "cursor": 4, "seq": 2}));
        assert!(link.code(result).is_empty());
    }

    #[test]
    fn pings_status_and_a_silent_connection() {
        let mut link = link();
        let _ = open(&mut link, 1, CLOUD_MINOR, 0);
        assert!(link.tick(PING_EVERY_MS - 1).is_empty());
        assert_eq!(link.tick(PING_EVERY_MS), [Out::Send { conn: 1, text: String::from(sylo_host_core::wire::PING) }]);
        // Heard from every half minute, as a server that answers pings is.
        for at in (PING_EVERY_MS..STATUS_EVERY_MS).step_by(usize::try_from(PING_EVERY_MS).expect("small")) {
            let _ = link.received(1, &json!({"v": 1, "type": "pong"}).to_string(), at + 1);
        }
        let told = frames(&link.tick(STATUS_EVERY_MS));
        assert!(told.iter().any(|frame| frame["type"] == "host_status" && frame["state"] == "ready"), "{told:?}");
        assert_eq!(link.tick(STATUS_EVERY_MS + SILENT_MS), [Out::Close { conn: 1, code: 1001 }]);
        assert!(!link.is_open());
    }

    #[test]
    fn a_pause_is_handed_on_and_the_host_says_it_is_paused() {
        let mut link = link();
        let _ = open(&mut link, 1, CLOUD_MINOR, 0);
        assert_eq!(link.received(1, &json!({"v": 1, "type": "host_pause"}).to_string(), 1), [Out::Pause]);
        let said = frames(&link.pause());
        assert_eq!(said[0]["type"], "host_status");
        assert_eq!(said[0]["state"], "paused");
        assert!(link.paused());
        assert_eq!(open(&mut link, 2, CLOUD_MINOR, 2)[0]["state"], "paused", "it stays paused on the next connection");
    }

    #[test]
    fn a_cancel_is_handed_on() {
        let mut link = link();
        let _ = open(&mut link, 1, CLOUD_MINOR, 0);
        let cancel = json!({"v": 1, "type": "host_cancel", "callId": "c9", "reason": "stopped"}).to_string();
        assert_eq!(link.received(1, &cancel, 1), [Out::Cancel { call_id: String::from("c9") }]);
    }
}
