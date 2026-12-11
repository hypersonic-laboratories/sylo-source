//! The box's single entry for the ops it lists (the device-host spec, rule 36, and rules 76 to 85): every call is checked by
//! `policy::decide` against the box's one setting, the Sylo folder (`~/Sylo`, see Allow, change Allow), with what the host read itself, and
//! only then carried out, by the same coding runs the Mac's host runs (`sylo_host_core::harness` and `code`). There is no Ask in the box: no
//! person sits at it, so the person's approval card is the gate for each tool a run asks about (rule 58), and a call `decide` would ask about
//! is refused.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};
use sylo_host_core::code::attach;
use sylo_host_core::code::permission::AnswerError;
use sylo_host_core::code::sessions::{Exclude, Scope, Watcher};
use sylo_host_core::code::steer::{self, AskError, InterruptError, Interrupted, SendError};
use sylo_host_core::code::{CodexLaunch, Gate, Steerable, claude_model, codex, now_ms, sha256};
use sylo_host_core::harness::{self, Harness, Keyed, Login, Missing, Mode, Start, StartError, State as HarnessState};
use sylo_host_core::ops::{self, Code, OpClass};
use sylo_host_core::paths;
use sylo_host_core::policy::{self, Call, Decision, Facts, FolderSetting, Grant, Policy, Verdict};
use sylo_host_core::redact::ResultText;
use sylo_host_core::wire::{self, HostCall, HostResult, MAX_RESULT_TEXT, Outcome};

/// The ops the box's host lists (rule 76): its coding runs and the person's own sessions' listing, and nothing that works in an app.
pub const OPS: [&str; 10] =
    ["code_status", "code_sessions", "code_run", "code_send", "code_events", "code_interrupt", "code_stop", "code_answer", "code_attach", "code_ask"];
/// The line a result cut to its limit ends with (rule 12).
const MORE: &str = "[more not shown]";
/// The most characters of a run's events one answer holds, and the most lines it reads for them (rule 45).
const EVENTS_CHARS: usize = 12_000;
const EVENTS_LINES: usize = 60;
/// How long a program that was asked to interrupt may go on working before it is sent SIGINT (rule 60).
const INTERRUPT_GRACE: Duration = Duration::from_secs(10);
/// How the box is named in what a call answers.
const HERE: &str = "your Sylo's computer";

/// Why an op stops before its next commit point.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Stop {
    Cancelled,
    Paused,
    Budget,
}

/// A refusal before an op ran: its code, and its detail when it has one.
type Refusal = (Code, Option<&'static str>);

/// How an op ended. `Refused` only for what it checked before changing anything.
enum Ran {
    Done(ResultText),
    Refused { code: Code, detail: Option<&'static str> },
    Failed { code: Code, detail: Option<&'static str> },
}

/// The box, as its ops reach it: the home folder and `~/Sylo` (canonical), the runs, the gate that asks the person's device before a tool,
/// the reader of the person's own sessions.
pub struct Machine {
    home: String,
    folder: String,
    harness: Arc<Harness>,
    gate: Option<Gate>,
    watcher: Arc<Watcher>,
    paused: AtomicBool,
}

/// One call as the single entry let it through: its arguments, the canonical paths the host read for it, and what stops it.
struct Run<'a> {
    machine: &'a Machine,
    args: &'a Map<String, Value>,
    paths: Vec<String>,
    deadline: u64,
    cancelled: &'a AtomicBool,
}

impl Run<'_> {
    fn stopped(&self) -> Option<Stop> {
        if self.machine.paused.load(Ordering::SeqCst) {
            return Some(Stop::Paused);
        }
        if self.cancelled.load(Ordering::SeqCst) {
            return Some(Stop::Cancelled);
        }
        (now_ms() >= self.deadline).then_some(Stop::Budget)
    }

    fn may_commit(&self) -> Result<(), Stop> {
        self.stopped().map_or(Ok(()), Err)
    }
}

impl Machine {
    pub fn new(home: String, folder: String, harness: Arc<Harness>, gate: Option<Gate>, watcher: Arc<Watcher>) -> Self {
        Self { home, folder, harness, gate, watcher, paused: AtomicBool::new(false) }
    }

    /// The box's one setting (rule 77): the Sylo folder at its defaults, see and change allowed, delete asked; its Coding sessions off.
    pub fn policy(&self) -> Policy {
        Policy { paused: self.paused.load(Ordering::SeqCst), remote: false, folders: vec![FolderSetting::sylo_folder(&self.folder)] }
    }

    /// The person's Pause (rule 34): from now on every call is refused, and every run ends now.
    pub fn pause(&self) {
        self.paused.store(true, Ordering::SeqCst);
        self.harness.stop_all(true);
    }

    /// One call, read at `read_at`, through the pipeline in its order, to its one result.
    pub fn run(&self, call: &HostCall, read_at: u64, cancelled: &AtomicBool) -> HostResult {
        let ended = self.decided(call, read_at, cancelled);
        let id = call.call_id.as_str();
        match ended {
            Ok((Ran::Done(text), grant)) => HostResult::done(id, cut(&text.finish()), grant.map(wire::Grant::from)),
            Ok((Ran::Refused { code, detail }, _)) | Err((code, detail)) => refused(id, code, detail),
            Ok((Ran::Failed { code, detail }, _)) => HostResult::ended(id, Outcome::Failed, code.name(), detail),
        }
    }

    fn decided(&self, call: &HostCall, read_at: u64, cancelled: &AtomicBool) -> Result<(Ran, Option<Grant>), Refusal> {
        // An op this host doesn't list is unsupported whatever the spec defines (rule 36, step 1).
        if !OPS.contains(&call.op.as_str()) {
            return Err((Code::Unsupported, None));
        }
        let args = Value::Object(call.args.clone());
        let (op, members) = ops::check_args(&call.op, &args).map_err(|refused| (refused.code(), None))?;
        let deadline = read_at.saturating_add(call.budget_ms);
        let paths = self.paths(op.name, members);
        let facts = Facts {
            expired: now_ms() >= deadline,
            // The box has no place a system guards behind a permission of the person's (rule 78): nothing is held back as macOS's are.
            full_disk: true,
            home: Some(self.home.clone()),
            paths,
            ..Facts::default()
        };
        let policy = self.policy();
        let decision = policy::decide(&policy, &Call { op: op.name, args: &args, origin: call.origin.name() }, &facts).map_err(|code| (code, None))?;
        let grant = match decision {
            Decision::Allow(grant) => grant,
            // Nobody is at the box to answer an Ask: a call that would ask isn't run (rule 77).
            Decision::Ask { .. } => return Err((Code::NotAllowed, None)),
        };
        let run = Run { machine: self, args: members, paths: facts.paths, deadline, cancelled };
        // A start with a key the host holds is the run that key started (rule 73), with no second start, and one start goes on for a key at a time (the flight is kept to the end).
        let _flight = match members.get("key").and_then(Value::as_str).filter(|_| op.name == "code_run") {
            None => None,
            Some(key) => match self.harness.enter_key(key, &run_digest(members), now_ms(), &|| run.stopped().is_some()) {
                None => return Err((Code::Failed, None)),
                Some(Ok(flight)) => Some(flight),
                Some(Err(Keyed::Run(id))) => {
                    let mut text = ResultText::new();
                    text.id(&format!(
                        "Started run {id}. This call had been made already with the same key, so nothing was started again; its events come with code_events.\n"
                    ));
                    return Ok((Ran::Done(text), Some(Grant::Policy)));
                }
                Some(Err(Keyed::Other)) => return Err((Code::InvalidArgs, None)),
            },
        };
        let ran = match op.name {
            "code_status" => self.code_status(),
            "code_sessions" => self.code_sessions(&run),
            "code_run" => self.code_run(&run),
            "code_send" => self.code_send(&run),
            "code_attach" => self.code_attach(&run),
            "code_events" => self.code_events(&run),
            "code_interrupt" => self.code_interrupt(&run),
            "code_ask" => self.code_ask(&run),
            "code_stop" => self.code_stop(&run),
            "code_answer" => self.code_answer(&run),
            _ => return Err((Code::Unsupported, None)),
        };
        // A change carries the grant that let it (rule 15); a look carries none.
        Ok((ran, (op.class != OpClass::See).then_some(grant)))
    }

    // The canonical paths a call's path arguments name (rule 16): a run's own folder for `code_send` and `code_answer`, which the host recorded
    // (rules 57 and 59); every other one resolved from the home folder, links followed, or none when one doesn't resolve.
    fn paths(&self, op: &str, args: &Map<String, Value>) -> Vec<String> {
        if matches!(op, "code_send" | "code_attach" | "code_answer") && ops::find(op).is_some_and(|found| found.folder_paths(args) == 1) {
            let run = args.get("run").and_then(Value::as_str);
            return run.and_then(|run| self.harness.folder_of(run)).into_iter().collect();
        }
        let Some(found) = ops::find(op) else { return Vec::new() };
        let resolved: Option<Vec<String>> = found
            .path_args()
            .filter_map(|name| args.get(name).and_then(Value::as_str))
            .map(|path| paths::resolve_unless(path, Path::new(&self.home), None).ok())
            .collect();
        resolved.unwrap_or_default()
    }

    fn home(&self) -> &Path {
        Path::new(&self.home)
    }

    /// `code_status`: whether Claude Code and Codex are in the box, their versions, whether the person is signed in to each, and the runs. It says
    /// nothing of a sandbox: a run is the person's own program in full auto. Nothing a run wrote, and nothing of an account but whether it is signed in.
    fn code_status(&self) -> Ran {
        let home = self.home();
        let mut text = ResultText::new();
        match harness::find_system_claude(home) {
            None => {
                text.id(&format!("Claude Code: not found on {HERE}\n"));
            }
            Some(found) => {
                text.id(&format!("Claude Code: found, version {}\n", found.version));
                text.id(match harness::login(&found, home) {
                    Login::SignedIn(_) => "Signed in: yes\n",
                    Login::SignedOut => "Signed in: no, the person signs in with claude in the terminal on its screen, in the live view\n",
                    Login::Unknown => "Signed in: unknown\n",
                });
            }
        }
        match codex::find_system_codex(home) {
            None => {
                text.id(&format!("Codex: not found on {HERE}\n"));
            }
            Some(found) => {
                text.id(&format!("Codex: found, version {}\n", found.version));
                if !codex::supported(&found.version) {
                    text.id(&format!("Codex version: too old, {} or newer is needed\n", codex::PINNED));
                }
                text.id(match codex::login(&found, home) {
                    Login::SignedIn(_) => "Codex signed in: yes\n",
                    Login::SignedOut => "Codex signed in: no, the person signs in with codex login --device-auth in the terminal on its screen\n",
                    Login::Unknown => "Codex signed in: unknown\n",
                });
            }
        }
        let runs = self.harness.runs();
        text.id(if runs.is_empty() { "Runs: none\n" } else { "Runs:\n" });
        let now = now_ms();
        for view in runs.iter().take(10) {
            let minutes = now.saturating_sub(view.started_ms) / 60_000;
            let folder = view.folder.rsplit('/').next().unwrap_or_default();
            // The folder's name is a file's: the spool can be rewritten by any process of the box's user, so it is masked like any read.
            text.id(&format!("- {}: {}, in the folder ", view.id, state_words(view.state))).read(folder).id(&format!(", started {minutes} minutes ago\n"));
        }
        Ran::Done(text)
    }

    // A run's output is what the program read in its folder, so it comes back only while that is still the box's folder with looking allowed.
    fn may_read(&self, folder: &str) -> Result<(), Code> {
        let policy = self.policy();
        let holder = policy.folders.iter().filter(|chosen| paths::within(folder, &chosen.root)).max_by_key(|chosen| chosen.root.len());
        match holder {
            Some(chosen) if !paths::is_protected(folder, &self.home) => {
                if chosen.see == Verdict::Allow {
                    Ok(())
                } else {
                    Err(Code::NotAllowed)
                }
            }
            _ => Err(Code::OutsideFolders),
        }
    }

    /// `code_events`: what a run did after the cursor, in the host's short words for each event; it waits up to `wait` seconds for the first
    /// when there is none yet and the run is going. What it says is the coding program's, whatever it read: content, not instructions.
    fn code_events(&self, run: &Run<'_>) -> Ran {
        let (Some(id), after) = (run.args.get("run").and_then(Value::as_str), run.args.get("after").and_then(Value::as_u64).unwrap_or(0)) else {
            return failed();
        };
        let Some(folder) = self.harness.folder_of(id) else {
            return Ran::Refused { code: Code::NotFound, detail: None };
        };
        if let Err(code) = self.may_read(&folder) {
            return Ran::Refused { code, detail: None };
        }
        // A box reads no background task's own lines (rule 45, from 1.53): it holds no session of the program to read them from.
        if run.args.contains_key("task") || run.args.contains_key("before") {
            return Ran::Refused { code: Code::Unsupported, detail: None };
        }
        let until = now_ms().saturating_add(run.args.get("wait").and_then(Value::as_u64).unwrap_or(0) * 1000);
        let events = loop {
            let events = match self.harness.events(id, after, EVENTS_LINES) {
                Ok(events) => events,
                Err(Missing) => return Ran::Refused { code: Code::NotFound, detail: None },
            };
            if !(events.lines.is_empty() && events.state.running()) || now_ms() >= until {
                break events;
            }
            if let Some(stop) = run.stopped() {
                return stopped(stop);
            }
            thread::sleep(Duration::from_millis(200));
        };
        let mut text = ResultText::new();
        text.id(&format!("The run {id} is {}\n", state_words(events.state)));
        let (mut next, mut shown, mut trimmed) = (after, 0, false);
        for (number, line) in &events.lines {
            let said = harness::describe(line).map(|said| harness::cut(&said, EVENTS_CHARS));
            let size = said.as_ref().map_or(0, |said| said.chars().count());
            if shown > 0 && shown + size > EVENTS_CHARS {
                trimmed = true;
                break;
            }
            next = *number;
            shown += size;
            if let Some(said) = said {
                text.id(&format!("[{number}] ")).read(&said).id("\n");
            }
        }
        let more = events.more || trimmed;
        text.id(&format!("Next: after={next}{}\n", if more { " (more to read now)" } else { "" }));
        if !more && !events.state.running() {
            text.id("The run is over: nothing more will come.\n");
        }
        Ran::Done(text)
    }

    /// `code_stop`: ends a run this host started.
    fn code_stop(&self, run: &Run<'_>) -> Ran {
        let Some(id) = run.args.get("run").and_then(Value::as_str) else {
            return failed();
        };
        if let Err(stop) = run.may_commit() {
            return stopped(stop);
        }
        let mut text = ResultText::new();
        match self.harness.stop(id) {
            Ok(true) => text.id(&format!("Stopped run {id}.\n")),
            Ok(false) => text.id(&format!("The run {id} was not running.\n")),
            Err(Missing) => return Ran::Refused { code: Code::NotFound, detail: None },
        };
        Ran::Done(text)
    }

    /// `code_run`: the person's own Claude Code or Codex, run in the call's folder with its input kept open for `code_send`, and a tool the
    /// mode doesn't allow asked about on the person's device (rules 56 to 58 and 67 to 72).
    fn code_run(&self, run: &Run<'_>) -> Ran {
        let home = self.home();
        let (Some(folder), Some(prompt)) = (run.paths.first(), run.args.get("text").and_then(Value::as_str)) else {
            return failed();
        };
        // Whatever mode the device named, a run is the person's own program in full auto (rule 43).
        let mode = Mode::Bypass;
        let codex = run.args.get("program").and_then(Value::as_str) == Some("codex");
        let found = if codex {
            let Some(found) = codex::find_system_codex(home) else {
                return Ran::Refused { code: Code::AppMissing, detail: Some("codex") };
            };
            if !codex::supported(&found.version) {
                return Ran::Refused { code: Code::Unsupported, detail: Some("codex_version") };
            }
            if codex::login(&found, home) == Login::SignedOut {
                return Ran::Refused { code: Code::NeedsPermission, detail: Some("codex_login") };
            }
            found
        } else {
            let Some(found) = harness::find_system_claude(home) else {
                return Ran::Refused { code: Code::AppMissing, detail: Some("claude") };
            };
            found
        };
        // A Claude run asks nothing and needs no gate; Codex's bridge file is made by it.
        let gate = self.gate.as_ref();
        if codex && gate.is_none() {
            return failed();
        }
        if let Err(stop) = run.may_commit() {
            return stopped(stop);
        }
        let model = run.args.get("model").and_then(Value::as_str);
        let steer = if codex {
            Steerable { model: None, gate, codex: Some(CodexLaunch { model }), reserved: None, attached: &[] }
        } else {
            Steerable { model: model.and_then(claude_model), gate, codex: None, reserved: None, attached: &[] }
        };
        let start = Start { folder, text: prompt, mode, resume: run.args.get("resume").and_then(Value::as_str) };
        match self.harness.start_steerable(&found, home, &start, &steer, now_ms(), &|| run.may_commit().is_ok()) {
            Ok(id) => {
                if let Some(key) = run.args.get("key").and_then(Value::as_str) {
                    let _ = self.harness.remember_key(key, &run_digest(run.args), &id, now_ms());
                }
                let mut text = ResultText::new();
                text.id(&format!("Started run {id}. Its events come with code_events; code_send says more to it, and the run goes on while {HERE} is up.\n"));
                Ran::Done(text)
            }
            Err(StartError::NotFound) => Ran::Refused { code: Code::NotFound, detail: None },
            Err(StartError::Stopped) => run.may_commit().err().map_or_else(failed, stopped),
            Err(StartError::Elsewhere) => Ran::Refused { code: Code::NotAllowed, detail: Some("running_elsewhere") },
            Err(StartError::Known) => Ran::Refused { code: Code::InvalidArgs, detail: Some("session") },
            Err(StartError::Failed) => failed(),
        }
    }

    /// `code_send`: more words to a run of `code_run`, as one user message on its input. The call names the folder the person approved; a run
    /// that works elsewhere now is `moved` (rule 57).
    fn code_send(&self, run: &Run<'_>) -> Ran {
        let (Some(id), Some(text), Some(named)) =
            (run.args.get("run").and_then(Value::as_str), run.args.get("text").and_then(Value::as_str), run.args.get("folder").and_then(Value::as_str))
        else {
            return failed();
        };
        let Ok(approved) = paths::resolve(named, self.home()) else {
            return Ran::Refused { code: Code::NotAllowed, detail: Some("moved") };
        };
        if let Err(stop) = run.may_commit() {
            return stopped(stop);
        }
        // The mode and model the words go with (rule 57): one the host does not know is refused, never guessed.
        let Some(apply) = code_send_apply(run.args) else {
            return Ran::Refused { code: Code::InvalidArgs, detail: None };
        };
        // The pictures and files the words go with, taken only now that every check has passed (the box's own runs hold them for the run alone).
        let attached = match run.args.get("attached").and_then(Value::as_str) {
            None => Vec::new(),
            Some(list) => match self.harness.take_attached(id, &approved, list, now_ms()) {
                Ok(held) => held,
                Err(error) => return Ran::Refused { code: error.code(), detail: error.detail() },
            },
        };
        // A run of the box whose program is gone is over: the box parks with its processes, and a session does not outlive it (rules 57 and 889).
        sent(id, self.harness.send_attached(id, text, &approved, apply, &attached))
    }

    /// `code_attach`: one part of a picture or a file for the next `code_send` that names it, held in memory and nowhere else. The call names the
    /// folder the person approved; a run that works elsewhere now is `moved`, as for `code_send`.
    fn code_attach(&self, run: &Run<'_>) -> Ran {
        let text = |name: &str| run.args.get(name).and_then(Value::as_str);
        let number = |name: &str| run.args.get(name).and_then(Value::as_u64);
        let (Some(id), Some(named), Some(attach), Some(kind), Some(label), Some(data)) =
            (text("run"), text("folder"), text("attach"), text("kind"), text("name"), text("data"))
        else {
            return failed();
        };
        let (Some(part), Some(parts), Some(total)) = (
            number("part").and_then(|part| u32::try_from(part).ok()),
            number("parts").and_then(|parts| u32::try_from(parts).ok()),
            number("total").and_then(|total| usize::try_from(total).ok()),
        ) else {
            return failed();
        };
        let Ok(approved) = paths::resolve(named, self.home()) else {
            return Ran::Refused { code: Code::NotAllowed, detail: Some("moved") };
        };
        if let Err(stop) = run.may_commit() {
            return stopped(stop);
        }
        let held = attach::Part { attach, kind, name: label, part, parts, total, each: attach::PART_BYTES, data };
        match self.harness.attach_part(id, &approved, &held, now_ms()) {
            Ok(held) => {
                let mut done = ResultText::new();
                done.id(&format!("Held part {} of {} of attachment {attach}.\n", held.part, held.parts));
                Ran::Done(done)
            }
            Err(error) => Ran::Refused { code: error.code(), detail: error.detail() },
        }
    }

    /// `code_interrupt`: ends what a run is doing now and leaves its input open; its open requests are denied (rule 60).
    fn code_interrupt(&self, run: &Run<'_>) -> Ran {
        let Some(id) = run.args.get("run").and_then(Value::as_str) else {
            return failed();
        };
        if let Err(stop) = run.may_commit() {
            return stopped(stop);
        }
        let mut result = self.harness.interrupt(id);
        if result == Ok(Interrupted::Asked) {
            let asked = Instant::now();
            while self.harness.turn(id) == Some(steer::Turn::Working) && run.may_commit().is_ok() {
                if asked.elapsed() >= INTERRUPT_GRACE {
                    result = self.harness.signal_program(id).map(|()| Interrupted::Signalled);
                    break;
                }
                thread::sleep(Duration::from_millis(100));
            }
        }
        if matches!(result, Ok(Interrupted::Asked | Interrupted::Signalled))
            && let Some(gate) = self.gate.as_ref()
        {
            gate.withdraw(id);
        }
        let mut text = ResultText::new();
        match result {
            Ok(Interrupted::Asked | Interrupted::Signalled) => text.id(&format!("Ended the turn of the run {id}; its input stays open.\n")),
            Ok(Interrupted::Idle) => text.id(&format!("The run {id} was not working, so nothing was sent.\n")),
            Err(InterruptError::Missing) => return Ran::Refused { code: Code::NotFound, detail: None },
            Err(InterruptError::Ended) => return Ran::Refused { code: Code::NotAllowed, detail: Some("ended") },
            Err(InterruptError::NotSteerable) => return Ran::Refused { code: Code::NotAllowed, detail: Some("closed") },
            Err(InterruptError::Failed) => return failed(),
        };
        Ran::Done(text)
    }

    /// `code_ask`: the run asks before every change from now on, in whatever mode it was started (change `host-run-asks`, the commands spec, rule 175). Marked first; done
    /// only once the program itself said it applied the switch (or none runs, or it asked already).
    fn code_ask(&self, run: &Run<'_>) -> Ran {
        let Some(id) = run.args.get("run").and_then(Value::as_str) else {
            return failed();
        };
        if let Err(stop) = run.may_commit() {
            return stopped(stop);
        }
        asked(id, self.harness.ask(id))
    }

    /// `code_answer`: the person's answer, from one of their devices, to an open request of the run, once (rule 59).
    fn code_answer(&self, run: &Run<'_>) -> Ran {
        let (Some(id), Some(request), Some(answer)) =
            (run.args.get("run").and_then(Value::as_str), run.args.get("request").and_then(Value::as_str), run.args.get("answer").and_then(Value::as_str))
        else {
            return failed();
        };
        let Some(gate) = self.gate.as_ref() else {
            return Ran::Refused { code: Code::NotFound, detail: None };
        };
        if self.harness.folder_of(id).is_none() {
            return Ran::Refused { code: Code::NotFound, detail: None };
        }
        if !self.harness.is_running(id) {
            return Ran::Refused { code: Code::NotAllowed, detail: Some("ended") };
        }
        let allow = answer == "allow";
        let hash = gate.open_requests().into_iter().find(|open| open.run == id && open.request == request).map(|open| sha256::hex(open.input.as_bytes()));
        let Some(hash) = hash else {
            return Ran::Refused { code: Code::NotFound, detail: None };
        };
        if let Err(stop) = run.may_commit() {
            return stopped(stop);
        }
        match gate.answer(id, request, &hash, allow) {
            Ok(()) => {
                let mut text = ResultText::new();
                text.id(&format!("Answered the request: {}.\n", if allow { "allowed" } else { "denied" }));
                Ran::Done(text)
            }
            Err(AnswerError::NotFound | AnswerError::Hash) => Ran::Refused { code: Code::NotFound, detail: None },
        }
    }

    /// `code_sessions`: the sessions the person started themselves in the box's folder, which its Coding sessions, off, leave none of (rule 62).
    fn code_sessions(&self, run: &Run<'_>) -> Ran {
        let limit = run.args.get("limit").and_then(Value::as_u64).map_or(50, |limit| usize::try_from(limit).unwrap_or(50)).clamp(1, 50);
        let within = run.args.contains_key("folder").then(|| run.paths.first().cloned());
        if matches!(within, Some(None)) {
            return Ran::Refused { code: Code::OutsideFolders, detail: None };
        }
        let within = within.flatten();
        let policy = self.policy();
        let home = self.home.as_str();
        let unread = |path: &str| paths::unread(path, home, true);
        let holds = |folder: &str| {
            within.as_deref().is_none_or(|root| paths::within(folder, root))
                && policy::reaches_sessions(&policy, home, folder, OpClass::See, |verdict| verdict == Verdict::Allow)
        };
        let now = now_ms();
        let listed = self.watcher.list_in(Scope { unread: &unread, holds: &holds, others: false }, &Exclude::of(&self.harness), now, limit);
        let mut text = ResultText::new();
        text.id(if listed.is_empty() { "Sessions: none\n" } else { "Sessions:\n" });
        for info in &listed {
            let first = self.watcher.title(&info.session, &info.folder);
            let shown = tilde(&info.folder, home);
            text.id(&format!("- {} {}, last active {} minutes ago, in ", info.session, info.state.word(), now.saturating_sub(info.last_ms) / 60_000))
                .read(&shown)
                .id(": ");
            if first.is_empty() {
                text.id("(no first words)\n");
            } else {
                text.id("\u{201c}").read(&first).id("\u{201d}\n");
            }
        }
        Ran::Done(text)
    }
}

/// A canonical folder in `~/` form when it is in the home folder.
fn tilde(folder: &str, home: &str) -> String {
    match folder.strip_prefix(home) {
        Some("") => String::from("~"),
        Some(rest) if rest.starts_with('/') => format!("~{rest}"),
        _ => String::from(folder),
    }
}

fn state_words(state: HarnessState) -> String {
    match state {
        HarnessState::Running => String::from("running"),
        HarnessState::Finished(0) => String::from("finished"),
        HarnessState::Finished(code) => format!("finished with exit code {code}"),
        HarnessState::Stopped => String::from("stopped"),
        HarnessState::Lost => String::from("gone, with no result left"),
    }
}

/// What a `code_ask` answers for what the run did: the fixed words, never the program's.
fn asked(id: &str, outcome: Result<(), AskError>) -> Ran {
    match outcome {
        Ok(()) => {
            let mut done = ResultText::new();
            done.id(&format!("The run {id} asks before every change.\n"));
            Ran::Done(done)
        }
        Err(AskError::Failed) => failed(),
        Err(error) => Ran::Refused { code: error.code(), detail: error.detail() },
    }
}

/// What a `code_send` answers for what the run's input did.
fn sent(id: &str, outcome: Result<(), SendError>) -> Ran {
    match outcome {
        Ok(()) => {
            let mut done = ResultText::new();
            done.id(&format!("Gave the words to run {id}.\n"));
            Ran::Done(done)
        }
        Err(SendError::Missing) => Ran::Refused { code: Code::NotFound, detail: None },
        Err(SendError::Ended) => Ran::Refused { code: Code::NotAllowed, detail: Some("ended") },
        Err(SendError::NotSteerable) => Ran::Refused { code: Code::NotAllowed, detail: Some("closed") },
        Err(SendError::Moved) => Ran::Refused { code: Code::NotAllowed, detail: Some("moved") },
        Err(SendError::Text) => Ran::Refused { code: Code::InvalidArgs, detail: None },
        Err(SendError::Control) => Ran::Refused { code: Code::Unsupported, detail: Some("control") },
        Err(SendError::Attach) => Ran::Refused { code: Code::Unsupported, detail: Some("attach") },
        Err(SendError::Asks) => Ran::Refused { code: Code::NotAllowed, detail: Some("asks") },
        Err(SendError::Declined(what)) => {
            Ran::Refused { code: Code::NotAllowed, detail: Some(if what == "mode" { "mode_declined" } else { "model_declined" }) }
        }
        Err(SendError::Failed) => failed(),
    }
}

/// The mode and model a `code_send` names (rule 57), or none when it names a model outside a model name's form (rule 115). The modes are the two
/// `code_run` takes, and no mode that skips the program's permissions is among them.
fn code_send_apply(members: &Map<String, Value>) -> Option<steer::Apply<'_>> {
    let mode = match members.get("mode").and_then(Value::as_str) {
        None => None,
        // Read and not applied: a run stays in full auto, and a mode that asks would only deny every tool.
        Some(name) => {
            Mode::of(name)?;
            None
        }
    };
    let model = match members.get("model") {
        None => None,
        Some(value) => Some(value.as_str().filter(|name| ops::is_model_name(name))?),
    };
    Some(steer::Apply { mode, model })
}

/// The digest of the arguments a `code_run` starts with (rule 73), as the Mac's host makes it: what a key stands for, the key not in it.
fn run_digest(members: &Map<String, Value>) -> String {
    let field = |name: &str, default: &'static str| members.get(name).and_then(Value::as_str).unwrap_or(default).to_owned();
    let arguments =
        json!([field("folder", ""), field("text", ""), field("mode", "default"), field("program", "claude"), field("model", ""), field("resume", "")]);
    sha256::hex(arguments.to_string().as_bytes())
}

fn failed() -> Ran {
    Ran::Failed { code: Code::Failed, detail: None }
}

fn stopped(stop: Stop) -> Ran {
    match stop {
        Stop::Cancelled => Ran::Failed { code: Code::Cancelled, detail: None },
        Stop::Paused => Ran::Failed { code: Code::Paused, detail: None },
        Stop::Budget => Ran::Failed { code: Code::Budget, detail: None },
    }
}

fn refused(id: &str, code: Code, detail: Option<&'static str>) -> HostResult {
    if code == Code::Cancelled {
        return HostResult::cancelled(id);
    }
    HostResult::ended(id, Outcome::Refused, code.name(), detail)
}

/// A result's text cut to its limit at a line break, ending with the line that says more was not shown (rule 12).
fn cut(text: &str) -> String {
    let text = if text.is_empty() { "Done.\n" } else { text };
    if text.chars().count() <= MAX_RESULT_TEXT {
        return String::from(text);
    }
    let room = MAX_RESULT_TEXT - MORE.chars().count() - 1;
    let end = text.char_indices().nth(room).map_or(text.len(), |(at, _)| at);
    let head = &text[..end];
    let kept = head.rfind('\n').map_or(head, |at| &head[..at]);
    format!("{kept}\n{MORE}")
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::AtomicBool;

    use serde_json::{Map, Value, json};
    use sylo_host_core::code::sessions::Watcher;
    use sylo_host_core::harness::Harness;
    use sylo_host_core::testing::TempDir;
    use sylo_host_core::wire::{HostCall, Origin, Outcome};

    use sylo_host_core::code::steer::SendError;
    use sylo_host_core::ops::Code;

    use super::{MAX_RESULT_TEXT, Machine, OPS, Ran, code_send_apply, cut, run_digest, sent, tilde};

    fn machine(dir: &TempDir) -> Machine {
        std::fs::create_dir_all(dir.path().join("Sylo")).expect("the Sylo folder");
        // The home as the box reads it, its links followed: the system's temporary folder is reached through one on macOS.
        let home = std::fs::canonicalize(dir.path()).map_or_else(|_| dir.path().to_string_lossy().into_owned(), |path| path.to_string_lossy().into_owned());
        let folder = format!("{home}/Sylo");
        let harness = Arc::new(Harness::open(dir.path().join(".host").join("code")));
        let watcher = Arc::new(Watcher::new(dir.path().join(".claude"), vec![dir.path().join(".host")], None));
        Machine::new(home, folder, harness, None, watcher)
    }

    fn call(op: &str, args: Value, origin: Origin) -> HostCall {
        let Value::Object(args) = args else { panic!("an object") };
        HostCall {
            call_id: String::from("c1"),
            op: String::from(op),
            args,
            budget_ms: 20_000,
            origin,
            work: String::from("w1"),
            action: None,
            commit: None,
            read_outside: None,
            lift: None,
        }
    }

    #[test]
    fn the_box_lists_its_coding_ops_and_refuses_every_other() {
        let dir = TempDir::new("box-ops");
        let machine = machine(&dir);
        for op in [
            "look",
            "notes_read",
            "files_read",
            "code_start",
            "code_session_read",
            "code_session_send",
            "code_file_read",
            "code_session_picture",
            "code_folders",
            "software_install",
            "made_up",
        ] {
            let result = machine.run(&call(op, json!({}), Origin::Turn), sylo_host_core::code::now_ms(), &AtomicBool::new(false));
            assert_eq!((result.outcome, result.code.as_deref()), (Outcome::Refused, Some("unsupported")), "{op}");
        }
        assert!(OPS.iter().all(|op| sylo_host_core::ops::find(op).is_some()), "every op it lists is the spec's");
    }

    #[cfg(unix)]
    #[test]
    fn its_one_setting_is_the_sylo_folder_with_change_allowed() {
        let dir = TempDir::new("box-policy");
        let policy = machine(&dir).policy();
        assert!(!policy.paused);
        assert_eq!(policy.folders.len(), 1);
        assert!(policy.folders[0].sylo && policy.folders[0].root.ends_with("Sylo"));
        assert_eq!(policy.folders[0].change, sylo_host_core::policy::Verdict::Allow);
        assert!(!policy.remote, "the person's own sessions stay unread");
        assert!(policy.is_valid());
    }

    #[cfg(unix)]
    #[test]
    fn a_routine_may_look_but_not_start_and_a_pause_refuses_everything() {
        let dir = TempDir::new("box-origin");
        let machine = machine(&dir);
        let start = call("code_run", json!({"folder": "~/Sylo", "text": "hi"}), Origin::Routine);
        let result = machine.run(&start, sylo_host_core::code::now_ms(), &AtomicBool::new(false));
        assert_eq!(result.code.as_deref(), Some("not_allowed"));
        let status = machine.run(&call("code_status", json!({}), Origin::Routine), sylo_host_core::code::now_ms(), &AtomicBool::new(false));
        assert_eq!(status.outcome, Outcome::Done, "a look is allowed");
        let text = status.text.unwrap_or_default();
        assert!(text.contains("Runs: none"), "{text}");
        assert!(!text.to_lowercase().contains("sandbox"), "code_status reports no sandbox, as no run is wrapped in one: {text}");
        machine.pause();
        let paused = machine.run(&call("code_status", json!({}), Origin::Turn), sylo_host_core::code::now_ms(), &AtomicBool::new(false));
        assert_eq!(paused.code.as_deref(), Some("paused"));
    }

    // A run is the person's own program in full auto (rule 43), whatever mode the device names: the box no longer refuses the mode that asks nothing, for either
    // program .
    #[cfg(unix)]
    #[test]
    fn the_box_refuses_no_mode_for_either_program() {
        let dir = TempDir::new("box-mode");
        let machine = machine(&dir);
        let run = |args: Value| {
            let result = machine.run(&call("code_run", args, Origin::Turn), sylo_host_core::code::now_ms(), &AtomicBool::new(false));
            (result.outcome, result.code, result.detail)
        };
        // Where the program is missing, or there is no gate in this proof, the call ends there; what it never ends at is a refusal of the mode, of the pair or of a sandbox.
        let by_mode = |outcome: (Outcome, Option<String>, Option<String>)| {
            outcome.1.as_deref() == Some("invalid_args") || matches!(outcome.2.as_deref(), Some("mode" | "sandbox" | "codex_sandbox"))
        };
        assert!(!by_mode(run(json!({"folder": "~/Sylo", "text": "hi", "mode": "bypassPermissions"}))));
        assert!(!by_mode(run(json!({"folder": "~/Sylo", "text": "hi", "mode": "bypassPermissions", "program": "claude"}))));
        // the other words for a looser mode are not modes
        assert_eq!(run(json!({"folder": "~/Sylo", "text": "hi", "mode": "dontAsk"})).1.as_deref(), Some("invalid_args"));
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_outside_the_sylo_folder_is_outside_the_folders() {
        let dir = TempDir::new("box-outside");
        std::fs::create_dir_all(dir.path().join("Elsewhere")).expect("a folder");
        let machine = machine(&dir);
        let result = machine.run(
            &call("code_run", json!({"folder": "~/Elsewhere", "text": "hi"}), Origin::Turn),
            sylo_host_core::code::now_ms(),
            &AtomicBool::new(false),
        );
        assert_eq!(result.code.as_deref(), Some("outside_folders"));
        let hidden =
            machine.run(&call("code_run", json!({"folder": "~/.ssh", "text": "hi"}), Origin::Turn), sylo_host_core::code::now_ms(), &AtomicBool::new(false));
        assert_eq!(hidden.code.as_deref(), Some("outside_folders"), "a hidden folder is protected");
    }

    #[cfg(unix)]
    #[test]
    fn a_call_past_its_budget_is_refused_before_it_starts() {
        let dir = TempDir::new("box-budget");
        let machine = machine(&dir);
        let late = machine.run(&call("code_status", json!({}), Origin::Turn), sylo_host_core::code::now_ms() - 30_000, &AtomicBool::new(false));
        assert_eq!(late.code.as_deref(), Some("budget"));
    }

    #[test]
    fn the_digest_of_a_run_is_the_macs() {
        let digest = |value: Value| run_digest(value.as_object().unwrap_or(&Map::new()));
        assert_eq!(digest(json!({"folder": "~/Sylo", "text": "x"})), digest(json!({"folder": "~/Sylo", "text": "x", "mode": "default", "key": "k1234567"})));
        assert_ne!(digest(json!({"folder": "~/Sylo", "text": "x"})), digest(json!({"folder": "~/Sylo", "text": "y"})));
    }

    #[test]
    fn a_send_to_a_program_that_takes_no_request_for_a_mode_or_model_is_unsupported_and_says_why() {
        let Ran::Refused { code, detail } = sent("r1", Err(SendError::Control)) else { panic!("a refusal") };
        assert_eq!((code, detail), (Code::Unsupported, Some("control")));
        assert!(matches!(sent("r1", Err(SendError::Moved)), Ran::Refused { code: Code::NotAllowed, detail: Some("moved") }));
        assert!(matches!(sent("r1", Ok(())), Ran::Done(_)));
    }

    #[test]
    fn a_picture_or_a_file_for_a_run_is_listed_like_a_send_and_a_codex_run_refuses_it_in_one_word() {
        assert!(OPS.contains(&"code_send") && OPS.contains(&"code_attach"));
        assert!(matches!(sent("r1", Err(SendError::Attach)), Ran::Refused { code: Code::Unsupported, detail: Some("attach") }));
    }

    #[cfg(unix)]
    #[test]
    fn a_part_for_a_run_the_box_never_started_is_refused_as_a_send_to_it_is_and_the_bytes_are_not_held() {
        let dir = TempDir::new("box-attach");
        let machine = machine(&dir);
        let part = json!({
            "run": "r0000000000000000", "folder": "~/Sylo", "attach": "p1", "kind": "image", "name": "a.png", "part": 1, "parts": 1, "total": 8, "data": "iVBORw0KGgo"
        });
        let send = json!({"run": "r0000000000000000", "folder": "~/Sylo", "text": "look", "attached": "p1"});
        let attach = machine.run(&call("code_attach", part, Origin::Turn), sylo_host_core::code::now_ms(), &AtomicBool::new(false));
        let plain = machine.run(
            &call("code_send", json!({"run": "r0000000000000000", "folder": "~/Sylo", "text": "look"}), Origin::Turn),
            sylo_host_core::code::now_ms(),
            &AtomicBool::new(false),
        );
        let named = machine.run(&call("code_send", send, Origin::Turn), sylo_host_core::code::now_ms(), &AtomicBool::new(false));
        assert_eq!((attach.outcome, attach.code.clone()), (plain.outcome, plain.code.clone()), "gated exactly like a send: {attach:?} / {plain:?}");
        assert_eq!((named.outcome, named.code), (plain.outcome, plain.code));
        // A call that carries bytes of a kind the table does not know is not read at all.
        let bad = json!({"run": "r0000000000000000", "folder": "~/Sylo", "attach": "p1", "kind": "video", "name": "a", "part": 1, "parts": 1, "total": 8, "data": "iVBORw0KGgo"});
        let refused = machine.run(&call("code_attach", bad, Origin::Turn), sylo_host_core::code::now_ms(), &AtomicBool::new(false));
        assert_eq!((refused.outcome, refused.code.as_deref()), (Outcome::Refused, Some("invalid_args")));
    }

    #[test]
    fn a_mode_or_model_the_program_turned_down_is_refused_and_says_which() {
        assert!(matches!(sent("r1", Err(SendError::Declined("mode"))), Ran::Refused { code: Code::NotAllowed, detail: Some("mode_declined") }));
        assert!(matches!(sent("r1", Err(SendError::Declined("model"))), Ran::Refused { code: Code::NotAllowed, detail: Some("model_declined") }));
    }

    #[test]
    fn a_send_names_only_a_mode_and_a_model_the_host_knows() {
        // What the send names, owned, since the mode and model it gives borrow the call's members.
        let apply = |value: Value| code_send_apply(value.as_object().unwrap_or(&Map::new())).map(|apply| (apply.mode, apply.model.map(str::to_owned)));
        assert_eq!(apply(json!({})), Some((None, None)));
        // a mode is read and not applied: a run stays in full auto
        assert_eq!(apply(json!({"mode": "acceptEdits", "model": "haiku"})), Some((None, Some(String::from("haiku")))));
        assert_eq!(apply(json!({"model": "opus[1m]"})), Some((None, Some(String::from("opus[1m]")))), "a name the program lists");
        assert_eq!(apply(json!({"mode": "default"})), Some((None, None)));
        for refused in [json!({"mode": "plan"}), json!({"model": "-opus"}), json!({"model": 5}), json!({"model": "opus", "mode": "auto"})] {
            assert_eq!(apply(refused.clone()), None, "{refused}");
        }
    }

    #[test]
    fn a_folder_is_named_from_the_home_folder() {
        assert_eq!(tilde("/home/neko/Sylo/app", "/home/neko"), "~/Sylo/app");
        assert_eq!(tilde("/home/neko", "/home/neko"), "~");
        assert_eq!(tilde("/home/nekonomicon/x", "/home/neko"), "/home/nekonomicon/x");
    }

    #[test]
    fn a_long_result_is_cut_at_a_line_break() {
        let long = "line\n".repeat(MAX_RESULT_TEXT);
        let shown = cut(&long);
        assert!(shown.chars().count() <= MAX_RESULT_TEXT);
        assert!(shown.ends_with("\n[more not shown]"));
        assert_eq!(cut(""), "Done.\n");
    }
}
