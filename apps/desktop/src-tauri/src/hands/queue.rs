//! One call at a time, in the order the calls arrive (the device-host spec, rules 3, 9, 11 and 34), apart from what runs beside the line: `code_exec`
//! is handed over to run beside the line once it passed its Ask and its commit point (`detach`), and so is `code_session_send` once its words are
//! written, for the receipt window that remains, and so are the reads of sessions and runs (`READS`): they start the moment they arrive (`take_read`), whatever
//! holds the line, so that none of them waits for another call or holds one (rule 3). Up to [`MAX_PROGRAMS`] programs run at a time (`host-unpaced`; one before it). A call that arrives while another runs waits, and its budget runs while it waits, counted from when the host read it, so the server's clock never matters. A call whose budget
//! is spent never starts. Stopping a call, by `host_cancel` or the person's Pause, stops it before its next commit point; an op past its one
//! commit point finishes and answers what happened.
//!
//! The executor asks `may_commit` right before each commit point and commits only on a yes, so a stop and a commit can't both win. Every
//! time is in milliseconds from one clock the caller reads; a clock that went back before a call was read counts its budget as spent.

use std::collections::VecDeque;
use std::fmt;

use serde_json::Value;

use super::ops::{self, Code, OpClass};
use super::policy::Grant;
use super::wire::{HostCall, HostResult, Outcome};

/// The most calls that wait behind the one running (256 with `host-unpaced`; 16 before it). The server sends a host its next call only once the one before is answered, so more
/// means a server out of step: a call past this is refused, never kept.
pub const MAX_WAITING: usize = 256;

/// Where an op changes something (rule 8's commit point): nowhere, at each event or chunk it posts, or at one moment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Commits {
    None,
    Each,
    Once,
}

/// The commit points of the op named `op`. An op this version doesn't define never runs; it counts as committing once.
pub fn commits(op: &str) -> Commits {
    match ops::find(op) {
        Some(op) if op.class == OpClass::See => Commits::None,
        Some(op) if matches!(op.name, "click" | "type" | "key" | "scroll") => Commits::Each,
        _ => Commits::Once,
    }
}

/// How long a call may take, its Ask included: its budget, from when the host read it (rule 11).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Budget {
    pub read_at: u64,
    pub budget_ms: u64,
}

impl Budget {
    pub const fn deadline(self) -> u64 {
        self.read_at.saturating_add(self.budget_ms)
    }

    /// Whether the budget is spent at `now`, or the clock went back before the call was read.
    pub const fn spent(self, now: u64) -> bool {
        now < self.read_at || now >= self.deadline()
    }
}

/// Why a running call stops before its next commit point.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stop {
    /// `host_cancel`: its work was stopped, or the server stopped waiting for it.
    Cancelled,
    /// The person paused the host, on the device or from another of their devices.
    Paused,
    /// Its budget ran out.
    Budget,
}

/// The call to run now, and its budget, which the pipeline's facts and the Ask's times are read from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Turn {
    pub call: HostCall,
    pub budget: Budget,
}

/// What the queue gives next: a call to run, or the answer to one refused before it started.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Next {
    Run(Turn),
    Answer(HostResult),
}

/// How a call the server sent was taken.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Pushed {
    Queued,
    /// Already waiting or running: its one result answers both.
    Duplicate,
    /// Too many wait already.
    Refused(HostResult),
}

/// What a `host_cancel` did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Cancelled {
    /// The call was waiting: it never started, and this answers it.
    Answered(HostResult),
    /// The call is running: the executor withdraws its Ask and stops before its next commit point, then calls `finish`.
    Stopping,
    /// Answered already, or never had: nothing happens (the client protocol, rule 84).
    Unknown,
}

/// How the executor ended a call.
#[derive(Clone, PartialEq, Eq)]
pub enum Ended {
    Done {
        text: String,
        grant: Option<Grant>,
    },
    /// A prepare the person approved and the device signed (the device-host spec, rule 93): it reached no commit point.
    Approved {
        approval: String,
    },
    Refused {
        code: Code,
        detail: Option<&'static str>,
    },
    Failed {
        code: Code,
        detail: Option<&'static str>,
    },
}

#[derive(Debug)]
struct Running {
    call: HostCall,
    budget: Budget,
    commits: Commits,
    // From when the op starts, after any Ask: it runs for at most its base budget, and never past the call's.
    op_deadline: Option<u64>,
    committed: bool,
    stop: Option<Stop>,
}

impl Running {
    fn limit(&self) -> u64 {
        self.op_deadline.unwrap_or_else(|| self.budget.deadline())
    }

    // Past its one commit point an op finishes, whatever stops it after (rule 9).
    fn past_commit(&self) -> bool {
        self.commits == Commits::Once && self.committed
    }
}

/// The calls of one host's connection, waiting and running.
#[derive(Debug, Default)]
pub struct Queue {
    waiting: VecDeque<(HostCall, Budget)>,
    running: Option<Running>,
    /// The calls running beside the line (`detach`): each answers when it ends, and holds no call behind it. At most [`MAX_PROGRAMS`] programs, and at
    /// most [`MAX_MESSAGES`] messages that wait for a receipt.
    beside: Vec<Running>,
}

/// The op that runs beside the line once it started (the device-host spec, rule 3): a program.
const PROGRAM: &str = "code_exec";
/// The ops that run beside the line once their words are written (a send and the person's typed words, rule 64): each waits there for the receipt of the
/// session it spoke to.
const MESSAGES: [&str; 2] = ["code_session_send", "code_session_type"];
/// The most programs running beside the line at once; one more waits in the line.
const MAX_PROGRAMS: usize = 8;
/// The most messages waiting for a receipt beside the line at once; one more waits in the line, as before.
const MAX_MESSAGES: usize = 64;
/// The ops that only read a session's or a run's transcript, nothing of the host's own: they run beside the line from the moment they arrive, so a send or a
/// start that holds the line never keeps a device from reading what is on its screen (rule 3).
pub const READS: [&str; 4] = ["code_sessions", "code_session_read", "code_session_follow", "code_events"];
/// The most reads running beside the line at once; one more waits in the line, as before.
const MAX_READS: usize = 64;
/// The op that holds a part of a picture or a file: it holds nothing of the host's but memory, so it runs beside the line from the moment it arrives, as a read does
/// (device-host change `host-attach-window`), on a thread of its own so that a part that waits for the words ahead of it holds no read. The host runs the parts and the words to one
/// session in the order it read them.
pub const ATTACH: &str = "code_session_attach";
/// The most parts running beside the line at once; one more waits for the line.
const MAX_ATTACH: usize = 32;

impl Queue {
    /// Takes a call the host read at `read_at`, behind the ones that came before it.
    pub fn push(&mut self, call: HostCall, read_at: u64) -> Pushed {
        let known = |id: &str| self.slot(id).is_some() || self.waiting.iter().any(|(call, _)| call.call_id == id);
        if known(&call.call_id) {
            return Pushed::Duplicate;
        }
        if self.waiting.len() >= MAX_WAITING {
            return Pushed::Refused(HostResult::ended(&call.call_id, Outcome::Refused, Code::RateLimited.name(), None));
        }
        let budget = Budget { read_at, budget_ms: call.budget_ms };
        self.waiting.push_back((call, budget));
        Pushed::Queued
    }

    /// The next call, once none runs. The pipeline's first three steps are checked here, in their order, so a call whose arguments don't
    /// check, that comes while the host is paused, or whose budget was spent while it waited is answered without ever starting.
    pub fn next(&mut self, paused: bool, now: u64) -> Option<Next> {
        if self.running.is_some() {
            return None;
        }
        // A program past the places for programs waits for one to end, whatever else is behind it.
        let busy = self.beside.iter().filter(|run| run.call.op == PROGRAM).count() >= MAX_PROGRAMS;
        let room = self.attaching() < MAX_ATTACH;
        let at = self.waiting.iter().position(|(call, _)| !(busy && call.op == PROGRAM) && !(room && call.op == ATTACH))?;
        let (call, budget) = self.waiting.remove(at)?;
        if let Some(code) = refusal(&call, paused, budget.spent(now)) {
            return Some(Next::Answer(HostResult::ended(&call.call_id, Outcome::Refused, code.name(), None)));
        }
        let commits = commits(&call.op);
        self.running = Some(Running { call: call.clone(), budget, commits, op_deadline: None, committed: false, stop: None });
        Some(Next::Run(Turn { call, budget }))
    }

    /// The next waiting read, to run beside the line at once, whether or not the line is busy: a read changes nothing and holds nothing of the host's, so
    /// it never waits for the call that holds the line. Checked as `next` checks a call, and at most [`MAX_READS`] run beside the line; `None` when no read
    /// waits or all the places are taken (it then waits for its turn in the line, as before).
    pub fn take_read(&mut self, paused: bool, now: u64) -> Option<Next> {
        if self.beside.iter().filter(|run| READS.contains(&run.call.op.as_str())).count() >= MAX_READS {
            return None;
        }
        let at = self.waiting.iter().position(|(call, _)| READS.contains(&call.op.as_str()))?;
        self.take_at(at, paused, now)
    }

    /// The next waiting part of an attachment, to run beside the line at once (as [`Self::take_read`]); `None` when none waits or [`MAX_ATTACH`] run (it then waits for its turn
    /// in the line, as before).
    pub fn take_attach(&mut self, paused: bool, now: u64) -> Option<Next> {
        if self.attaching() >= MAX_ATTACH {
            return None;
        }
        let at = self.waiting.iter().position(|(call, _)| call.op == ATTACH)?;
        self.take_at(at, paused, now)
    }

    fn attaching(&self) -> usize {
        self.beside.iter().filter(|run| run.call.op == ATTACH).count()
    }

    fn take_at(&mut self, at: usize, paused: bool, now: u64) -> Option<Next> {
        let (call, budget) = self.waiting.remove(at)?;
        if let Some(code) = refusal(&call, paused, budget.spent(now)) {
            return Some(Next::Answer(HostResult::ended(&call.call_id, Outcome::Refused, code.name(), None)));
        }
        let commits = commits(&call.op);
        self.beside.push(Running { call: call.clone(), budget, commits, op_deadline: None, committed: false, stop: None });
        Some(Next::Run(Turn { call, budget }))
    }

    /// The running call's op starts at `now`, once any Ask said yes.
    pub fn op_started(&mut self, call_id: &str, now: u64) {
        if let Some(run) = self.slot_mut(call_id) {
            let base = ops::run_budget_ms(&run.call.op, &run.call.args);
            let limit = run.budget.deadline().min(now.saturating_add(base));
            // Said to start a second time, an op gets no more time than the first gave it.
            run.op_deadline = Some(run.op_deadline.map_or(limit, |first| first.min(limit)));
        }
    }

    /// Whether the running call may pass a commit point now: not once it was stopped, nor past its budget. A yes counts the commit, so a
    /// later stop lets an op past its one commit point finish.
    pub fn may_commit(&mut self, call_id: &str, now: u64) -> Result<(), Stop> {
        let Some(run) = self.slot_mut(call_id) else {
            return Err(Stop::Cancelled);
        };
        if let Some(stop) = run.stop {
            return Err(stop);
        }
        if now < run.budget.read_at || now >= run.limit() {
            run.stop = Some(Stop::Budget);
            return Err(Stop::Budget);
        }
        run.committed = true;
        Ok(())
    }

    /// Why the running call should stop, if it should: the executor checks between steps that commit nothing, as a read does.
    pub fn stop(&self, call_id: &str) -> Option<Stop> {
        self.slot(call_id).filter(|run| !run.past_commit()).and_then(|run| run.stop)
    }

    /// Why the call should stop whether or not it passed its commit point: a cancel or a Pause. What a program, which runs long, asks between its
    /// short waits, so that stopping its work or the person's Pause ends it (rules 9 and 103).
    pub fn stop_asked(&self, call_id: &str) -> Option<Stop> {
        self.slot(call_id).and_then(|run| run.stop)
    }

    /// Whether the running call is out of time at `now`: past its op's limit or its budget, or the clock went back before it was read.
    /// What an op checks while it waits on something that commits nothing, such as a process it started.
    pub fn out_of_time(&self, call_id: &str, now: u64) -> bool {
        self.slot(call_id).is_none_or(|run| now < run.budget.read_at || now >= run.limit())
    }

    /// The server's `host_cancel` for a call.
    pub fn cancel(&mut self, call_id: &str) -> Cancelled {
        if let Some(at) = self.waiting.iter().position(|(call, _)| call.call_id == call_id) {
            self.waiting.remove(at);
            return Cancelled::Answered(HostResult::cancelled(call_id));
        }
        match self.slot_mut(call_id) {
            Some(run) => {
                run.stop.get_or_insert(Stop::Cancelled);
                Cancelled::Stopping
            }
            None => Cancelled::Unknown,
        }
    }

    /// The person paused the host: every waiting call is refused, `paused` unless its arguments already refuse it, and the running one
    /// stops before its next commit point. Says whether one runs.
    pub fn pause(&mut self) -> (Vec<HostResult>, bool) {
        let answer = |(call, _): (HostCall, Budget)| {
            let code = refusal(&call, true, false).unwrap_or(Code::Paused);
            HostResult::ended(&call.call_id, Outcome::Refused, code.name(), None)
        };
        let answers = self.waiting.drain(..).map(answer).collect();
        let running = self.running.as_mut().map(|run| run.stop.get_or_insert(Stop::Paused)).is_some();
        for run in &mut self.beside {
            run.stop.get_or_insert(Stop::Paused);
        }
        (answers, running)
    }

    /// The running call's result, from how the executor ended it and what stopped it (rules 9 and 34): stopped before its commit point it
    /// is `cancelled`, or `paused`; past its one commit point it is what happened. `None` for a call that isn't the running one.
    pub fn finish(&mut self, call_id: &str, ended: Ended, now: u64) -> Option<HostResult> {
        let run = self
            .running
            .take_if(|run| run.call.call_id == call_id)
            .or_else(|| self.beside.iter().position(|run| run.call.call_id == call_id).map(|at| self.beside.remove(at)))?;
        let id = run.call.call_id.as_str();
        let past_commit = run.past_commit();
        let ended_with = |outcome, code: Code| HostResult::ended(id, outcome, code.name(), None);
        let result = match (run.stop.filter(|_| !past_commit), ended) {
            (Some(Stop::Cancelled), _) => HostResult::cancelled(id),
            // Pause stops a call before its first commit point as refused, and one whose commits are each event after some as failed.
            (Some(Stop::Paused), _) => ended_with(if run.committed { Outcome::Failed } else { Outcome::Refused }, Code::Paused),
            (Some(Stop::Budget), _) => ended_with(Outcome::Failed, Code::Budget),
            // Signed in time, before any commit point: past the budget, nothing is held for a commit.
            (None, Ended::Approved { approval }) => {
                if run.committed || now < run.budget.read_at || now >= run.budget.deadline() {
                    ended_with(Outcome::Failed, Code::Budget)
                } else {
                    HostResult::approved(id, approval)
                }
            }
            (None, Ended::Done { text, grant }) => {
                let see = ops::find(&run.call.op).is_some_and(|op| op.class == OpClass::See);
                if !past_commit && (now < run.budget.read_at || now >= run.limit()) {
                    ended_with(Outcome::Failed, Code::Budget)
                } else if see {
                    HostResult::done(id, text, None)
                } else {
                    // A change, send or delete is done only through a commit the queue allowed, and names what let it run (rule 15).
                    grant
                        .filter(|_| run.committed)
                        .map_or_else(|| ended_with(Outcome::Failed, Code::Failed), |grant| HostResult::done(id, text, Some(grant.into())))
                }
            }
            // A call that passed a commit point may have changed something: it never answers `refused` (nothing ran), nor, past its one
            // commit point, `cancelled`.
            (None, Ended::Refused { code: Code::Cancelled, .. } | Ended::Failed { code: Code::Cancelled, .. }) if past_commit => {
                ended_with(Outcome::Failed, Code::Failed)
            }
            (None, Ended::Refused { code: Code::Cancelled, .. } | Ended::Failed { code: Code::Cancelled, .. }) => HostResult::cancelled(id),
            (None, Ended::Refused { code, detail }) if !run.committed => HostResult::ended(id, Outcome::Refused, code.name(), detail),
            (None, Ended::Refused { code, detail } | Ended::Failed { code, detail }) => HostResult::ended(id, Outcome::Failed, code.name(), detail),
        };
        Some(result)
    }

    /// The call running in the line now.
    pub fn running(&self) -> Option<&HostCall> {
        self.running.as_ref().map(|run| &run.call)
    }

    /// Hands the running call, a program past its Ask and its commit point, a message whose words are written or a read that has started, over to run beside the line: the
    /// queue goes on to the next call, and this one is answered, stopped and cancelled as before. Says whether it did; up to MAX_PROGRAMS programs run beside
    /// the line, and at most [`MAX_MESSAGES`] messages. One that is not handed over runs in the line.
    pub fn detach(&mut self, call_id: &str) -> bool {
        let Some(op) = self.running.as_ref().filter(|run| run.call.call_id == call_id).map(|run| run.call.op.as_str()) else { return false };
        let room = match op {
            PROGRAM => self.beside.iter().filter(|run| run.call.op == PROGRAM).count() < MAX_PROGRAMS,
            message if MESSAGES.contains(&message) => self.beside.iter().filter(|run| MESSAGES.contains(&run.call.op.as_str())).count() < MAX_MESSAGES,
            read if READS.contains(&read) => self.beside.iter().filter(|run| READS.contains(&run.call.op.as_str())).count() < MAX_READS,
            _ => false,
        };
        let Some(run) = self.running.take_if(|_| room) else { return false };
        self.beside.push(run);
        true
    }

    /// Whether the call runs beside the line.
    pub fn is_beside(&self, call_id: &str) -> bool {
        self.beside.iter().any(|run| run.call.call_id == call_id)
    }

    /// Whether a call waits for the line, or for the program that runs beside it to end.
    pub fn has_waiting(&self) -> bool {
        !self.waiting.is_empty()
    }

    fn slot(&self, call_id: &str) -> Option<&Running> {
        self.running.iter().chain(self.beside.iter()).find(|run| run.call.call_id == call_id)
    }

    fn slot_mut(&mut self, call_id: &str) -> Option<&mut Running> {
        self.running.iter_mut().chain(self.beside.iter_mut()).find(|run| run.call.call_id == call_id)
    }
}

// The pipeline's first three steps, in their order: the op and its arguments, the pause, then the budget (rule 36).
fn refusal(call: &HostCall, paused: bool, spent: bool) -> Option<Code> {
    match ops::check_args(&call.op, &Value::Object(call.args.clone())) {
        Err(refused) => Some(refused.code()),
        Ok(_) if paused => Some(Code::Paused),
        Ok(_) if spent => Some(Code::Budget),
        Ok(_) => None,
    }
}

impl fmt::Debug for Ended {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Done { text, grant } => formatter.debug_struct("Done").field("text", &text.chars().count()).field("grant", grant).finish(),
            Self::Approved { .. } => formatter.debug_struct("Approved").finish_non_exhaustive(),
            Self::Refused { code, detail } => formatter.debug_struct("Refused").field("code", code).field("detail", detail).finish(),
            Self::Failed { code, detail } => formatter.debug_struct("Failed").field("code", code).field("detail", detail).finish(),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::{
        Budget, Cancelled, Commits, Ended, MAX_ATTACH, MAX_MESSAGES, MAX_PROGRAMS, MAX_READS, MAX_WAITING, Next, Pushed, Queue, READS, Stop, Turn, commits,
    };
    use crate::hands::ops::{self, Code, OPS, OpClass};
    use crate::hands::policy::Grant;
    use crate::hands::wire::{HostCall, HostResult, Origin, Outcome};

    const SPEC: &str = include_str!("../../../../../docs/specs/device-host/v1.md");

    fn call(id: &str, op: &str, args: Value, budget_ms: u64) -> HostCall {
        HostCall {
            call_id: String::from(id),
            op: String::from(op),
            args: args.as_object().cloned().expect("arguments"),
            budget_ms,
            origin: Origin::Turn,
            work: String::from("turn-7"),
            action: None,
            commit: None,
            read_outside: None,
            lift: None,
        }
    }

    fn add(id: &str, budget_ms: u64) -> HostCall {
        call(id, "notes_add", json!({"title": "Groceries", "text": "eggs"}), budget_ms)
    }

    fn search(id: &str, budget_ms: u64) -> HostCall {
        call(id, "notes_search", json!({"query": "groceries", "limit": 5}), budget_ms)
    }

    fn typing(id: &str, budget_ms: u64) -> HostCall {
        call(id, "type", json!({"app": "Notes", "text": "eggs"}), budget_ms)
    }

    fn run(queue: &mut Queue, now: u64) -> Turn {
        match queue.next(false, now) {
            Some(Next::Run(turn)) => turn,
            other => panic!("expected a call to run, got {other:?}"),
        }
    }

    fn answered(queue: &mut Queue, paused: bool, now: u64) -> HostResult {
        match queue.next(paused, now) {
            Some(Next::Answer(result)) => result,
            other => panic!("expected an answer, got {other:?}"),
        }
    }

    fn refused(id: &str, code: Code) -> HostResult {
        HostResult::ended(id, Outcome::Refused, code.name(), None)
    }

    fn failed(id: &str, code: Code) -> HostResult {
        HostResult::ended(id, Outcome::Failed, code.name(), None)
    }

    fn done(text: &str, grant: Option<Grant>) -> Ended {
        Ended::Done { text: String::from(text), grant }
    }

    fn reading(id: &str) -> HostCall {
        call(id, "code_session_read", json!({"session": "0a1b2c3d-0000-4000-8000-000000000001"}), 45_000)
    }

    #[test]
    fn a_read_runs_beside_the_line_so_it_waits_for_no_send_and_holds_nothing_behind_it() {
        let mut queue = Queue::default();
        let send = call("send-1", "code_session_send", json!({"session": "0a1b2c3d-0000-4000-8000-000000000001", "folder": "~/a", "text": "go"}), 30_000);
        assert_eq!(queue.push(send, 0), Pushed::Queued);
        assert_eq!(run(&mut queue, 1).call.call_id, "send-1");
        // the send holds the line: a read behind it waits, as every call does
        assert_eq!(queue.push(reading("read-1"), 2), Pushed::Queued);
        assert_eq!(queue.next(false, 3), None);
        // the send ends; the read starts and is handed over at once, and the next call is not kept waiting for it
        queue.finish("send-1", done("sent", Some(Grant::Task)), 4);
        assert_eq!(queue.push(reading("read-2"), 5), Pushed::Queued);
        assert_eq!(run(&mut queue, 6).call.call_id, "read-1");
        assert!(queue.detach("read-1") && queue.is_beside("read-1"));
        assert_eq!(run(&mut queue, 7).call.call_id, "read-2", "the line goes on while the first read runs");
        assert_eq!(queue.finish("read-1", done("lines", None), 8), Some(HostResult::done("read-1", String::from("lines"), None)));
    }

    // `attach_beside_line`: a part of an attachment starts the moment it arrives, whatever holds the line, and the line does not take it while a place beside it is free.
    #[test]
    fn attach_beside_line() {
        let mut queue = Queue::default();
        let session = "0a1b2c3d-0000-4000-8000-000000000001";
        let slow = call("slow-1", "code_session_send", json!({"session": session, "folder": "~/a", "text": "go"}), 30_000);
        assert_eq!(queue.push(slow, 0), Pushed::Queued);
        assert_eq!(run(&mut queue, 1).call.call_id, "slow-1");
        let part = |id: &str| {
            let args = json!({"session": session, "folder": "~/a", "attach": "p1", "kind": "image", "name": "a.png", "part": 1, "parts": 1, "total": 8, "data": "iVBORw0KGgo"});
            call(id, "code_session_attach", args, 15_000)
        };
        assert_eq!(queue.push(part("part-1"), 2), Pushed::Queued);
        assert_eq!(queue.push(part("part-2"), 2), Pushed::Queued);
        assert_eq!(queue.next(false, 3), None, "the line is held, and it would leave the parts to their own thread");
        for id in ["part-1", "part-2"] {
            assert!(matches!(queue.take_attach(false, 3), Some(Next::Run(turn)) if turn.call.call_id == id), "{id} starts at once");
            assert!(queue.is_beside(id));
        }
        assert_eq!(queue.take_attach(false, 3), None);
        // With every place taken the next part waits in the line, as a read does.
        for n in 0..MAX_ATTACH {
            assert_eq!(queue.push(part(&format!("more-{n}")), 4), Pushed::Queued);
            assert!(matches!(queue.take_attach(false, 4), Some(Next::Run(_))) || n + 2 >= MAX_ATTACH);
        }
        queue.finish("slow-1", done("sent", Some(Grant::Task)), 5);
        assert!(matches!(queue.next(false, 6), Some(Next::Run(turn)) if turn.call.call_id.starts_with("more-")), "past the places a part takes the line");
    }

    #[test]
    fn at_most_max_reads_run_beside_the_line_and_the_next_stays_in_it() {
        let mut queue = Queue::default();
        for n in 1..=MAX_READS + 1 {
            assert_eq!(queue.push(reading(&format!("read-{n}")), 0), Pushed::Queued);
        }
        for n in 1..=MAX_READS {
            let turn = run(&mut queue, n as u64);
            assert!(queue.detach(&turn.call.call_id), "read {n}");
        }
        let last = run(&mut queue, 100);
        assert!(!queue.detach(&last.call.call_id), "past the limit it runs in the line");
        assert_eq!(queue.running().map(|call| call.call_id.as_str()), Some(format!("read-{}", MAX_READS + 1).as_str()));
    }

    #[test]
    fn a_read_starts_at_once_whatever_holds_the_line_and_one_past_the_places_waits() {
        let mut queue = Queue::default();
        let send = call("send-1", "code_session_send", json!({"session": "0a1b2c3d-0000-4000-8000-000000000001", "folder": "~/a", "text": "go"}), 30_000);
        assert_eq!(queue.push(send, 0), Pushed::Queued);
        assert_eq!(run(&mut queue, 1).call.call_id, "send-1");
        for n in 1..=MAX_READS + 1 {
            assert_eq!(queue.push(reading(&format!("read-{n}")), 2), Pushed::Queued);
        }
        // the line is held by the send; the reads start beside it, up to the places for them
        assert_eq!(queue.next(false, 3), None);
        for n in 1..=MAX_READS {
            match queue.take_read(false, 3) {
                Some(Next::Run(turn)) => assert_eq!((turn.call.call_id, queue.is_beside(&format!("read-{n}"))), (format!("read-{n}"), true)),
                other => panic!("expected read {n} to run, got {other:?}"),
            }
        }
        assert_eq!(queue.take_read(false, 3), None, "one past the places waits for a place");
        assert_eq!(queue.running().map(|call| call.call_id.as_str()), Some("send-1"), "the line is still the send's");
        // a place is free again, and the fifth starts; a call that is not a read never does
        assert!(queue.finish("read-1", done("lines", None), 4).is_some());
        assert_eq!(queue.push(search("search-1", 30_000), 4), Pushed::Queued);
        assert!(matches!(queue.take_read(false, 5), Some(Next::Run(turn)) if turn.call.call_id == format!("read-{}", MAX_READS + 1)));
        assert_eq!(queue.take_read(false, 5), None);
    }

    #[test]
    fn every_read_beside_the_line_only_sees() {
        for op in READS {
            assert_eq!(ops::find(op).map(|found| found.class), Some(OpClass::See), "{op} changes something, so it cannot run beside the line");
        }
    }

    #[test]
    fn one_call_at_a_time_in_arrival_order() {
        let mut queue = Queue::default();
        for id in ["call-1", "call-2", "call-3"] {
            assert_eq!(queue.push(search(id, 30_000), 0), Pushed::Queued);
        }
        assert_eq!(queue.push(search("call-2", 30_000), 5), Pushed::Duplicate);
        let first = run(&mut queue, 10);
        assert_eq!((first.call.call_id.as_str(), first.budget), ("call-1", Budget { read_at: 0, budget_ms: 30_000 }));
        assert_eq!(queue.next(false, 20), None, "one at a time");
        assert_eq!(queue.push(search("call-1", 30_000), 25), Pushed::Duplicate, "running");
        assert_eq!(queue.finish("call-2", done("2 notes", None), 30), None, "only the running call finishes");
        assert_eq!(queue.finish("call-1", done("3 notes", None), 30), Some(HostResult::done("call-1", String::from("3 notes"), None)));
        assert_eq!(run(&mut queue, 40).call.call_id, "call-2");
        assert_eq!(queue.running().map(|call| call.call_id.as_str()), Some("call-2"));
        queue.finish("call-2", done("1 note", None), 50);
        assert_eq!(run(&mut queue, 60).call.call_id, "call-3");
        queue.finish("call-3", done("no notes", None), 70);
        assert_eq!(queue.next(false, 80), None);
    }

    #[test]
    fn budget_never_starts_late() {
        let mut queue = Queue::default();
        queue.push(add("call-1", 30_000), 1000);
        queue.push(add("call-2", 2000), 1000);
        queue.push(add("call-3", 2000), 1000);
        run(&mut queue, 1000);
        // call-2's budget ran while it waited: when its turn comes, it is answered and never starts.
        queue.may_commit("call-1", 2000).expect("may commit");
        queue.finish("call-1", done("Added", Some(Grant::Policy)), 3000);
        assert_eq!(answered(&mut queue, false, 3000), refused("call-2", Code::Budget));
        assert_eq!(answered(&mut queue, false, 3000), refused("call-3", Code::Budget));
        assert_eq!(queue.next(false, 3000), None);

        // Within its budget it starts, and once the budget runs out it may not commit, even after its op started.
        queue.push(add("call-4", 2000), 4000);
        let turn = run(&mut queue, 5000);
        assert!(!turn.budget.spent(5999) && turn.budget.spent(6000));
        queue.op_started("call-4", 5500);
        assert_eq!(queue.may_commit("call-4", 6000), Err(Stop::Budget));
        assert_eq!(queue.finish("call-4", Ended::Failed { code: Code::Budget, detail: None }, 6000), Some(failed("call-4", Code::Budget)));

        // An op runs for at most its base budget after it starts, however much of the call's is left.
        queue.push(add("call-5", 600_000), 0);
        run(&mut queue, 0);
        queue.op_started("call-5", 100_000);
        assert_eq!(queue.may_commit("call-5", 129_999), Ok(()));
        queue.finish("call-5", done("Added", Some(Grant::Asked)), 129_999);
        queue.push(add("call-6", 600_000), 0);
        run(&mut queue, 0);
        queue.op_started("call-6", 100_000);
        // Said to start again, it gets no more time.
        queue.op_started("call-6", 120_000);
        assert_eq!(queue.may_commit("call-6", 130_000), Err(Stop::Budget));
        queue.finish("call-6", Ended::Failed { code: Code::Budget, detail: None }, 130_000);

        // A clock that went back before the call was read counts its budget as spent.
        queue.push(add("call-7", 30_000), 10_000);
        assert_eq!(answered(&mut queue, false, 9000), refused("call-7", Code::Budget));
        // And a read that finishes past its budget gives nothing of what it read.
        queue.push(search("call-8", 1000), 0);
        run(&mut queue, 0);
        assert_eq!(queue.finish("call-8", done("3 notes", None), 1000), Some(failed("call-8", Code::Budget)));
        // A clock that goes back while a call runs lets it commit nothing, and gives nothing of what a read found.
        queue.push(add("call-9", 30_000), 10_000);
        run(&mut queue, 10_000);
        assert_eq!(queue.may_commit("call-9", 9999), Err(Stop::Budget));
        assert_eq!(queue.finish("call-9", done("Added", Some(Grant::Policy)), 9999), Some(failed("call-9", Code::Budget)));
        queue.push(search("call-10", 30_000), 10_000);
        run(&mut queue, 10_000);
        assert_eq!(queue.finish("call-10", done("3 notes", None), 9999), Some(failed("call-10", Code::Budget)));
    }

    #[test]
    fn refuses_before_starting_in_the_pipelines_order() {
        let mut queue = Queue::default();
        queue.push(call("call-1", "notes_add", json!({"title": "Groceries"}), 1000), 0);
        queue.push(call("call-2", "notes_rename", json!({}), 1000), 0);
        queue.push(add("call-3", 1000), 0);
        queue.push(add("call-4", 1000), 0);
        assert_eq!(answered(&mut queue, true, 5000), refused("call-1", Code::InvalidArgs), "arguments before the pause and the budget");
        assert_eq!(answered(&mut queue, true, 5000), refused("call-2", Code::Unsupported));
        assert_eq!(answered(&mut queue, true, 5000), refused("call-3", Code::Paused), "the pause before the budget");
        assert_eq!(answered(&mut queue, false, 5000), refused("call-4", Code::Budget));
    }

    #[test]
    fn cancel_before_commit_is_cancelled() {
        let mut queue = Queue::default();
        queue.push(add("call-1", 30_000), 0);
        queue.push(add("call-2", 30_000), 0);
        run(&mut queue, 0);
        // Waiting: it never starts.
        assert_eq!(queue.cancel("call-2"), Cancelled::Answered(HostResult::cancelled("call-2")));
        // Running, its Ask still open or its op before the save: it stops, and whatever the executor says, it answers cancelled.
        assert_eq!(queue.cancel("call-1"), Cancelled::Stopping);
        assert_eq!(queue.stop("call-1"), Some(Stop::Cancelled));
        assert_eq!(queue.may_commit("call-1", 10), Err(Stop::Cancelled));
        assert_eq!(queue.finish("call-1", Ended::Refused { code: Code::Cancelled, detail: None }, 20), Some(HostResult::cancelled("call-1")));
        assert_eq!(queue.cancel("call-1"), Cancelled::Unknown, "answered already");
        assert_eq!(queue.cancel("call-9"), Cancelled::Unknown, "never had");
        assert_eq!(queue.next(false, 30), None);

        // An op whose commit points are each event posts nothing more, and is cancelled though some events went.
        queue.push(typing("call-3", 30_000), 0);
        run(&mut queue, 0);
        queue.op_started("call-3", 0);
        assert_eq!(queue.may_commit("call-3", 10), Ok(()));
        queue.cancel("call-3");
        assert_eq!(queue.may_commit("call-3", 20), Err(Stop::Cancelled));
        assert_eq!(queue.finish("call-3", done("Typed 2 characters", Some(Grant::Policy)), 30), Some(HostResult::cancelled("call-3")));

        // A read stops too, and what it read stays on the device.
        queue.push(search("call-4", 30_000), 0);
        run(&mut queue, 0);
        queue.cancel("call-4");
        assert_eq!(queue.finish("call-4", done("3 notes", None), 10), Some(HostResult::cancelled("call-4")));
        // No call that isn't running commits.
        assert_eq!(queue.may_commit("call-4", 20), Err(Stop::Cancelled));
    }

    #[test]
    fn cancel_after_commit_reports_outcome() {
        let mut queue = Queue::default();
        queue.push(add("call-1", 30_000), 0);
        run(&mut queue, 0);
        queue.op_started("call-1", 0);
        assert_eq!(queue.may_commit("call-1", 10), Ok(()));
        assert_eq!(queue.cancel("call-1"), Cancelled::Stopping);
        assert_eq!(queue.stop("call-1"), None, "past its one commit point it finishes");
        let result = queue.finish("call-1", done("Added the note", Some(Grant::Asked)), 20);
        assert_eq!(result, Some(HostResult::done("call-1", String::from("Added the note"), Some(Grant::Asked.into()))));
        // Past its commit point, a failure is what happened too.
        queue.push(add("call-2", 30_000), 0);
        run(&mut queue, 0);
        queue.op_started("call-2", 0);
        queue.may_commit("call-2", 10).expect("may commit");
        queue.cancel("call-2");
        assert_eq!(queue.finish("call-2", Ended::Failed { code: Code::Failed, detail: None }, 20), Some(failed("call-2", Code::Failed)));
    }

    // `refused` says nothing ran, and `cancelled` that an op stopped before its one commit point: neither is said of a call past one.
    #[test]
    fn nothing_ran_is_never_said_after_a_commit() {
        let mut queue = Queue::default();
        queue.push(add("call-1", 30_000), 0);
        run(&mut queue, 0);
        queue.may_commit("call-1", 10).expect("may commit");
        assert_eq!(queue.finish("call-1", Ended::Refused { code: Code::Cancelled, detail: None }, 20), Some(failed("call-1", Code::Failed)));

        queue.push(add("call-2", 30_000), 0);
        run(&mut queue, 0);
        queue.may_commit("call-2", 10).expect("may commit");
        assert_eq!(queue.finish("call-2", Ended::Refused { code: Code::NotFound, detail: None }, 20), Some(failed("call-2", Code::NotFound)));

        // An op that commits at each event and posted some is stopped after the last, so it still answers cancelled.
        queue.push(typing("call-3", 30_000), 0);
        run(&mut queue, 0);
        queue.may_commit("call-3", 10).expect("may commit");
        queue.cancel("call-3");
        assert_eq!(queue.stop("call-3"), Some(Stop::Cancelled));
        assert_eq!(queue.finish("call-3", Ended::Refused { code: Code::PersonActive, detail: None }, 20), Some(HostResult::cancelled("call-3")));
    }

    #[test]
    fn pause_stops_before_the_next_commit_point() {
        let mut queue = Queue::default();
        queue.push(add("call-1", 30_000), 0);
        queue.push(add("call-2", 30_000), 0);
        queue.push(add("call-3", 30_000), 0);
        queue.push(call("call-x", "notes_add", json!({"title": "Groceries"}), 30_000), 0);
        run(&mut queue, 0);
        let (answers, running) = queue.pause();
        // The pipeline's order holds for a call that waits: its arguments are checked before the pause.
        assert_eq!(answers, [refused("call-2", Code::Paused), refused("call-3", Code::Paused), refused("call-x", Code::InvalidArgs)]);
        assert!(running);
        assert_eq!(queue.may_commit("call-1", 10), Err(Stop::Paused));
        assert_eq!(queue.finish("call-1", done("Added", Some(Grant::Policy)), 20), Some(refused("call-1", Code::Paused)));

        queue.push(typing("call-4", 30_000), 0);
        run(&mut queue, 0);
        queue.may_commit("call-4", 10).expect("may commit");
        queue.pause();
        // A cancel after the pause doesn't change why it stopped.
        queue.cancel("call-4");
        assert_eq!(queue.finish("call-4", done("Typed", Some(Grant::Policy)), 20), Some(failed("call-4", Code::Paused)));

        queue.push(add("call-5", 30_000), 0);
        run(&mut queue, 0);
        queue.may_commit("call-5", 10).expect("may commit");
        queue.pause();
        assert_eq!(
            queue.finish("call-5", done("Added", Some(Grant::Policy)), 20),
            Some(HostResult::done("call-5", String::from("Added"), Some(Grant::Policy.into())))
        );
        assert_eq!(queue.pause(), (Vec::new(), false));
    }

    #[test]
    fn a_change_is_done_only_through_a_commit_and_with_its_grant() {
        let mut queue = Queue::default();
        queue.push(add("call-1", 30_000), 0);
        run(&mut queue, 0);
        queue.may_commit("call-1", 10).expect("may commit");
        assert_eq!(queue.finish("call-1", done("Added", None), 20), Some(failed("call-1", Code::Failed)), "a change that names no grant");
        queue.push(add("call-0", 30_000), 0);
        run(&mut queue, 0);
        assert_eq!(queue.finish("call-0", done("Added", Some(Grant::Policy)), 20), Some(failed("call-0", Code::Failed)), "a change never let commit");
        queue.push(search("call-2", 30_000), 0);
        run(&mut queue, 0);
        assert_eq!(queue.finish("call-2", done("3 notes", Some(Grant::Asked)), 20), Some(HostResult::done("call-2", String::from("3 notes"), None)));
        queue.push(search("call-3", 30_000), 0);
        run(&mut queue, 0);
        let permission = Ended::Refused { code: Code::NeedsPermission, detail: Some("accessibility") };
        assert_eq!(queue.finish("call-3", permission, 20), Some(HostResult::ended("call-3", Outcome::Refused, "needs_permission", Some("accessibility"))));
    }

    fn program(id: &str, seconds: u64, budget_ms: u64) -> HostCall {
        call(id, "code_exec", json!({"language": "shell", "code": "sleep 1", "seconds": seconds}), budget_ms)
    }

    // Change `host-unpaced`: far past the old four reads, eight messages and one program beside the line, every call is taken and runs beside it.
    #[test]
    fn many_programs_messages_and_reads_run_beside_the_line() {
        let mut queue = Queue::default();
        for n in 0..MAX_PROGRAMS {
            assert_eq!(queue.push(program(&format!("prog-{n}"), 30, 150_000), 0), Pushed::Queued);
            let turn = run(&mut queue, n as u64);
            queue.op_started(&turn.call.call_id, n as u64);
            assert!(queue.detach(&turn.call.call_id), "program {n} runs beside the line");
        }
        // Programs beside the line hold no other call: a message and a read go on past eight of them.
        for n in 0..MAX_MESSAGES {
            let send = call(
                &format!("send-{n}"),
                "code_session_send",
                json!({"session": "0a1b2c3d-0000-4000-8000-000000000001", "folder": "~/a", "text": "go"}),
                30_000,
            );
            assert_eq!(queue.push(send, 100), Pushed::Queued);
            let turn = run(&mut queue, 100);
            assert!(queue.detach(&turn.call.call_id), "message {n} waits beside the line");
        }
        for n in 0..MAX_READS {
            assert_eq!(queue.push(reading(&format!("read-{n}")), 200), Pushed::Queued);
            assert!(matches!(queue.take_read(false, 200), Some(Next::Run(_))), "read {n} starts at once");
        }
        // The program past the places waits for one to end, while a call that is not a program still runs.
        assert_eq!(queue.push(program("prog-past", 30, 150_000), 300), Pushed::Queued);
        assert_eq!(queue.push(search("search-1", 30_000), 300), Pushed::Queued);
        assert_eq!(run(&mut queue, 301).call.call_id, "search-1");
        assert!(queue.finish("prog-0", done("ok", Some(Grant::Task)), 302).is_some());
        queue.finish("search-1", done("ok", None), 302);
        assert_eq!(run(&mut queue, 303).call.call_id, "prog-past");
    }

    // Change `host-unpaced`: 256 calls wait behind the one running, none is refused, and the next is `rate_limited` as before.
    #[test]
    fn two_hundred_and_fifty_six_calls_wait_without_a_refusal() {
        let mut queue = Queue::default();
        queue.push(search("running", 30_000), 0);
        run(&mut queue, 0);
        for at in 0..1_000 {
            let pushed = queue.push(search(&format!("call-{at}"), 30_000), 0);
            assert_eq!(pushed == Pushed::Queued, at < 256, "call {at}");
        }
    }

    // Change `host-unpaced`: a program asked to run an hour is not cut at the op's base 150 seconds, and is out of time only at its seconds and the 30 over.
    #[test]
    fn a_detached_program_runs_for_an_hour_on_a_fake_clock() {
        let mut queue = Queue::default();
        let hour = 3_600;
        assert_eq!(queue.push(program("long", hour, 3_900_000), 0), Pushed::Queued);
        let turn = run(&mut queue, 0);
        queue.op_started(&turn.call.call_id, 1_000);
        assert!(queue.detach(&turn.call.call_id));
        for minute in [1, 2, 10, 30, 59] {
            let now = 1_000 + minute * 60_000;
            assert!(!queue.out_of_time("long", now), "still running after {minute} minutes");
            assert_eq!(queue.may_commit("long", now), Ok(()), "{minute} minutes");
        }
        assert!(queue.out_of_time("long", 1_000 + (hour + 30) * 1_000 + 1), "out of time past the hour and the 30 seconds over");
        // A program that names no more than the default keeps the base, so a short call is cut at 150 seconds as before.
        assert_eq!(ops::run_budget_ms("code_exec", &serde_json::Map::new()), 150_000);
        assert_eq!(ops::run_budget_ms("code_exec", json!({"seconds": 30}).as_object().expect("args")), 150_000);
        assert_eq!(ops::run_budget_ms("code_exec", json!({"seconds": hour}).as_object().expect("args")), 3_630_000);
    }

    #[test]
    fn a_full_queue_refuses_rather_than_keeps() {
        let mut queue = Queue::default();
        queue.push(search("running", 30_000), 0);
        run(&mut queue, 0);
        for at in 0..MAX_WAITING {
            assert_eq!(queue.push(search(&format!("call-{at}"), 30_000), 0), Pushed::Queued);
        }
        assert_eq!(queue.push(search("one-more", 30_000), 0), Pushed::Refused(refused("one-more", Code::RateLimited)));
    }

    #[test]
    fn a_call_is_out_of_time_at_its_op_s_limit_or_its_budget() {
        let mut queue = Queue::default();
        queue.push(add("call-1", 600_000), 1000);
        run(&mut queue, 1000);
        assert!(!queue.out_of_time("call-1", 600_999) && queue.out_of_time("call-1", 601_000), "its budget, before the op starts");
        assert!(queue.out_of_time("call-1", 999), "a clock that went back");
        queue.op_started("call-1", 100_000);
        assert!(!queue.out_of_time("call-1", 129_999) && queue.out_of_time("call-1", 130_000), "the op's own limit");
        assert!(queue.out_of_time("call-2", 2000), "a call that isn't running has no time");
    }

    // The spec's op table names each op's commit point: none for a read, each event or chunk, or one moment.
    #[test]
    fn commit_points_follow_the_spec_table() {
        let mut rows = 0;
        for line in SPEC.lines().map(str::trim).filter(|line| line.starts_with("| `")) {
            let cells: Vec<&str> = line.trim_matches('|').split('|').map(str::trim).collect();
            let Some(op) = cells[0].strip_prefix('`').and_then(|op| op.strip_suffix('`')) else { continue };
            if cells.len() != 7 || OPS.iter().all(|known| known.name != op) {
                continue;
            }
            let expected = match cells[5] {
                "" => Commits::None,
                "each event" | "each chunk" => Commits::Each,
                _ => Commits::Once,
            };
            assert_eq!(commits(op), expected, "{op}");
            rows += 1;
        }
        assert_eq!(rows, OPS.len(), "a row for every op");
        assert_eq!(commits("notes_rename"), Commits::Once);
    }
}
