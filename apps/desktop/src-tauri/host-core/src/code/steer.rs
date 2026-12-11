//! Steering a run (`code_run`, `code_send`, `code_interrupt`): the program is given its input on a named pipe in the run's folder, which the
//! run's wrapper holds open for as long as the run goes. So the host can write to it, the app can quit and come back and write to it again,
//! and the program never sees the end of its input until it ends.
//!
//! The wrapper opens the pipe for reading and writing and gives the program that end as its standard input, so a write from the host never
//! waits for a reader and the program never reads an end of file while the wrapper lives. The host opens the pipe the same way for each
//! write and writes one line of JSON (the program's `stream-json` input), under a deadline.

use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Condvar, Mutex, PoisonError, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::Steerable;
use super::attach::{self, Attached, Refusal};
use super::permission::{Gate, Helper};
use crate::harness::{self, Harness, Mode, Start, StartError};

/// The file in a run's folder that says the run asks before every change, whatever mode it was started in (`Harness::ask`, the commands spec, rule 175). Written
/// before the program is switched, never removed, and left alone by a carry-on (`rewind`): every program of the run, now or later, starts in the mode that asks.
const ASKS: &str = "asks";

/// The pipe's name in a run's folder, and the file the wrapper makes once it holds the pipe open.
pub const INPUT: &str = "input";
const READY: &str = "input.ready";
/// Made when a message could not be finished: the pipe holds a half line and takes no more.
const BROKEN: &str = "input.broken";
/// How long the wrapper has to hold the pipe.
const READY_WAIT: Duration = Duration::from_secs(10);
/// When the host last wrote to a run, in milliseconds, as text: a result older than it belongs to an earlier turn.
const SENT: &str = "sent";
/// The most of a message, as `code_start` takes of a prompt.
pub const MAX_TEXT: usize = 12_000;
/// How long a write to the pipe may take; a program that reads nothing for this long has stopped reading.
const WRITE_WAIT: Duration = Duration::from_secs(5);
/// How long the requests that go before a message's words may take in all (rule 57): a request that has not begun by then is not written, and
/// the words are not sent.
const APPLY_WAIT: Duration = Duration::from_secs(4);
/// How long a message that has begun to be written is given to be finished.
const FINISH_WAIT: Duration = Duration::from_secs(600);
/// The most of the end of the spool read to see whether a turn has ended, and of its start to see what the program can do.
const LOOK: u64 = 64 * 1024;

/// What a steerable run's shell runs: the same as a plain run's wrapper, except that the program's input is the pipe, held open here (`3<>`)
/// and handed to the program as its standard input without the program holding the writing side (`3<&-`). It says it holds the pipe by making
/// `input.ready`: a pipe keeps what is written to it only while someone has it open, so the host holds it too until then. The wrapper outlives a TERM or a hangup sent to its
/// group (a trap that notes it, which the program does not inherit; a run that was told to end leaves no `exit`, as it did): it holds the session's writer lease (rule 124) as its standard input and gives the program its own copy (`4`, which the program does not close), so the lease also outlasts a wrapper that was killed on its own while the program goes on: it lasts until the program has gone.
pub const WRAPPER: &str = "stop=; trap 'stop=1' TERM HUP; exit_file=$1; fifo=$2; shift 2; exec 3<>\"$fifo\" || exit 1; exec 4<&0; : > \"$fifo.ready\"; \"$@\" <&3 3<&-; code=$?; /bin/rm -f \"${fifo%/*}/mcp.json\"; [ -z \"$stop\" ] || kill -KILL 0; (umask 077; printf '%s\\n' \"$code\" > \"$exit_file.tmp\") && /bin/mv \"$exit_file.tmp\" \"$exit_file\"; kill -KILL 0";

/// The arguments a steerable run is started with (spec 1.3, `code_run`): rule 43's. A Remote run is the person's own Claude Code and nothing else is
/// added to it: their settings, servers, skills and commands all load as in a terminal, and it runs in full auto whatever mode the device named. Only
/// what the transport needs is passed (the input as lines of JSON), with the model and the session. The prompt is not here: it is the first message
/// on the input.
pub fn arguments(start: &Start<'_>, steer: &Steerable<'_>, fork: bool) -> Vec<String> {
    // No turn limit: a session is as long as its work (rule 43), and none on what it writes (rule 44). What guards a run that loops is the person, who can
    // interrupt and stop it.
    let mut arguments: Vec<String> =
        ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"].iter().map(|argument| String::from(*argument)).collect();
    // A flag outranks `permissions.defaultMode` in any of the person's files; the mode the device sent (`start.mode`) is not read.
    arguments.extend(["--permission-mode".to_owned(), Mode::Bypass.name().to_owned()]);
    if let Some(model) = steer.model {
        arguments.extend(["--model".to_owned(), model.to_owned()]);
    }
    // A session this host ran goes on as itself: `--resume` alone, so it keeps its id and its transcript (`fork` false). A copy of a session
    // that is not this host's own to write (rule 109) is the only start that forks.
    if let Some(session) = start.resume {
        arguments.extend(["--resume".to_owned(), session.to_owned()]);
        if fork {
            arguments.push("--fork-session".to_owned());
        }
    }
    arguments
}

/// The first version of Claude Code measured to take `--resume-session-at <uuid>` with `--fork-session` in print mode and copy only the entries up to that one
/// (the flag is not in its help; measured on a throwaway session). A program older than this is not given the flag.
pub const CUT_FLOOR: &str = "2.1.325";

/// Adds the cut of a copy of a running session to the program's `arguments`: `--resume-session-at <uuid>`, only for a `uuid` in the shape the program writes and
/// for a program at least `CUT_FLOOR`. The uuid is one the host read from the session's own transcript (`sessions/cut.rs`), never one a call gave.
pub(crate) fn cut_at(arguments: &mut Vec<String>, version: &str, uuid: &str) {
    if version_at_least(version, CUT_FLOOR) && super::sessions::cut_uuid(uuid) {
        arguments.extend(["--resume-session-at".to_owned(), uuid.to_owned()]);
    }
}

/// Whether `version` (as `claude --version` prints it) is at least `floor`: dotted numbers, a suffix on a part (`-beta`) ignored, a missing part
/// zero. A version that is not dotted numbers is none.
pub(crate) fn version_at_least(version: &str, floor: &str) -> bool {
    fn parts(text: &str) -> Option<Vec<u64>> {
        let parts: Option<Vec<u64>> = text
            .split('.')
            .map(|part| {
                let digits: String = part.chars().take_while(char::is_ascii_digit).collect();
                digits.parse().ok()
            })
            .collect();
        parts.filter(|parts| !parts.is_empty() && parts.len() <= 6)
    }
    let (Some(mut have), Some(mut need)) = (parts(version), parts(floor)) else { return false };
    let length = have.len().max(need.len());
    have.resize(length, 0);
    need.resize(length, 0);
    have >= need
}

/// Makes the pipe in a run's folder, private to the person.
pub fn make_input(run_dir: &Path) -> io::Result<()> {
    let path = run_dir.join(INPUT);
    // The pipe of the program that went before, in a run that is carried on: nothing is in it that anyone holds.
    let _ = fs::remove_file(&path);
    let status = Command::new("/usr/bin/mkfifo").arg("-m").arg("600").arg(&path).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status()?;
    if !status.success() || !is_pipe(&path) {
        return Err(io::Error::other("no pipe"));
    }
    Ok(())
}

#[cfg(unix)]
fn is_pipe(path: &Path) -> bool {
    use std::os::unix::fs::FileTypeExt;
    fs::symlink_metadata(path).is_ok_and(|metadata| metadata.file_type().is_fifo())
}

#[cfg(not(unix))]
fn is_pipe(_: &Path) -> bool {
    false
}

/// A message the person says to the program, as the program reads one on its input.
pub fn user_message(text: &str) -> String {
    user_message_with(text, &[])
}

/// A message with pictures and files: their blocks first, in the order named, and the words last, in the content of one user message.
pub fn user_message_with(text: &str, attached: &[Attached]) -> String {
    let mut content: Vec<Value> = attached.iter().map(Attached::block).collect();
    content.push(json!({"type": "text", "text": text}));
    json!({"type": "user", "message": {"role": "user", "content": content}}).to_string()
}

/// A request to change what the program does from its next turn on, as it reads one on its input: `set_permission_mode` with a `mode`, or
/// `set_model` with a `model`, the two its control protocol has for a running session.
pub(crate) fn setting_request(id: &str, subtype: &str, member: &str, value: &str) -> String {
    json!({"type": "control_request", "request_id": id, "request": {"subtype": subtype, member: value}}).to_string()
}

/// The id of a request that changes a setting names what it asks (`sylo-mode:acceptEdits:<hex>`, `sylo-model:opus:<hex>`), so the program's answer,
/// which carries only the id, says what it applied or turned down: the host never keeps a note of what it asked.
fn setting_id(name: &str, value: &str) -> Option<String> {
    Some(format!("sylo-{name}:{value}:{}", request_id()?))
}

/// What a request id of `setting_id` asked: `mode` or `model`, and the value, or none for any other id. A mode is one of the three the program
/// names and a model is in the form rule 115 takes: an id that says anything else is not the host's.
pub(crate) fn setting_of(id: &str) -> Option<(&str, &str)> {
    let rest = id.strip_prefix("sylo-")?;
    let (name, rest) = rest.split_once(':')?;
    let (value, _) = rest.rsplit_once(':')?;
    let fits = match name {
        // a running program is never switched to or from the mode that asks nothing (rule 57), so no id of the host's names it
        "mode" => matches!(value, "default" | "acceptEdits"),
        "model" => crate::ops::is_model_name(value),
        _ => false,
    };
    fits.then_some((name, value))
}

/// The program's answer to a request, in one line of its output: the id it answers and whether it did it, or none for any other line.
pub(crate) fn answer_of(line: &str) -> Option<(String, bool)> {
    if !line.contains("control_response") {
        return None;
    }
    let top = serde_json::from_str::<Value>(line).ok()?;
    if top.get("type")?.as_str()? != "control_response" {
        return None;
    }
    let response = top.get("response")?;
    let id = response.get("request_id")?.as_str()?.to_owned();
    Some((id, response.get("subtype")?.as_str()? == "success"))
}

/// A request to end the turn that is going, as the program reads one on its input.
pub(crate) fn interrupt_request(id: &str) -> String {
    json!({"type": "control_request", "request_id": id, "request": {"subtype": "interrupt"}}).to_string()
}

/// A request to give the running program a new name, as it reads one on its input: it keeps the name in its own registry record (what other programs' peer
/// listings read) and writes the `custom-title` line itself.
pub(crate) fn rename_request(id: &str, title: &str) -> String {
    json!({"type": "control_request", "request_id": id, "request": {"subtype": "rename_session", "title": title, "source": "host"}}).to_string()
}

/// Opens the pipe before the run starts and keeps it open until the prompt is handed over: the host's hold on it is what keeps the prompt
/// between the write and the wrapper's own hold.
pub fn hold_input(run_dir: &Path) -> io::Result<fs::File> {
    OpenOptions::new().read(true).write(true).open(run_dir.join(INPUT))
}

/// The prompt, as the first message on the input of a run that was just recorded, and then a wait until the wrapper holds the pipe, after
/// which the host's own hold (`hold`) may go.
pub fn first_message(run_dir: &Path, text: &str, attached: &[Attached], hold: fs::File) -> io::Result<()> {
    // The time first: a result that comes after this belongs to the turn this message starts.
    mark_sent(run_dir, super::now_ms());
    write_line(run_dir, &user_message_with(text, attached))?;
    let started = std::time::Instant::now();
    while !run_dir.join(READY).exists() {
        if started.elapsed() > READY_WAIT {
            return Err(io::Error::new(io::ErrorKind::TimedOut, "the wrapper holds no pipe"));
        }
        thread::sleep(Duration::from_millis(10));
    }
    drop(hold);
    Ok(())
}

/// Holds a run's prompt back until its permission helper has said it started, and writes it then (rule 56, item 4). A helper that hasn't
/// said so within the gate's wait, or that ends while the run goes, ends the run as `code_stop` does, and the spool says why. The thread ends
/// with the run.
#[allow(clippy::too_many_arguments)]
pub fn supervise(harness: Harness, gate: Gate, id: String, run_dir: PathBuf, text: String, attached: Vec<Attached>, hold: fs::File, pid: u32) {
    thread::spawn(move || {
        // This program's: a run that is carried on is watched by a new thread, and this one goes with the program it was made for.
        let mine = || harness.live_pid(&id) == Some(pid);
        let (wait, started) = (gate.helper_wait(), Instant::now());
        // A run of Claude Code has no helper of the host's in it (rule 43): its prompt goes at once and nothing is lost with a helper. Only the bridge of a Codex run is one.
        let helped = is_codex(&run_dir);
        loop {
            if !mine() {
                return;
            }
            if !helped {
                break;
            }
            match gate.helper(&id) {
                Helper::Up => break,
                Helper::Gone if gate.helper_lost(&id, super::now_ms()) => return end(&harness, &id, &run_dir, HELPER_GONE),
                Helper::Gone => thread::sleep(Duration::from_millis(25)),
                Helper::Waiting if started.elapsed() >= wait => return end(&harness, &id, &run_dir, HELPER_MISSING),
                Helper::Waiting => thread::sleep(Duration::from_millis(25)),
            }
        }
        if first_message(&run_dir, &text, &attached, hold).is_err() {
            return end(&harness, &id, &run_dir, NO_PROMPT);
        }
        let mut looked = Instant::now();
        while mine() {
            if helped && gate.helper_lost(&id, super::now_ms()) {
                return end(&harness, &id, &run_dir, HELPER_GONE);
            }
            if looked.elapsed() >= IDLE_LOOK {
                looked = Instant::now();
                if idle_too_long(&harness, &id, &run_dir, super::now_ms()) {
                    return end(&harness, &id, &run_dir, IDLE);
                }
                if capped(&harness, &run_dir, super::now_ms()) {
                    return end(&harness, &id, &run_dir, CAPPED);
                }
            }
            thread::sleep(Duration::from_millis(250));
        }
    });
}

/// Looks after the steerable runs an earlier host started, which no thread of this one watches: one whose prompt was still waiting for its
/// helper when that host went was never given it and is ended; one whose helper has gone, or has not come back to this host in the time a new
/// run is given, is ended too. Called at each look of the watch.
pub fn supervise_adopted(harness: &Harness, gate: &Gate, now_ms: u64) {
    let patience = u64::try_from(gate.helper_wait().as_millis()).unwrap_or(u64::MAX);
    for run in harness.runs().into_iter().filter(|run| run.state.running() && run.started_ms < gate.opened_ms()) {
        let Some(dir) = harness.run_dir(&run.id) else { continue };
        if !is_pipe(&dir.join(INPUT)) {
            continue;
        }
        if !dir.join(SENT).exists() {
            end(harness, &run.id, &dir, NO_PROMPT);
            continue;
        }
        // A run waiting between turns has nothing for its helper to report, and the helper says so again only in a turn: it is not lost for being
        // quiet. The patience counts from this host's start or the last message, whichever is later, so a turn that begins after the restart is
        // given the time a new run is.
        let idle = harness.turn(&run.id) == Some(Turn::Idle);
        let since = gate.opened_ms().max(sent_ms(&dir));
        // A run of Claude Code has no helper to wait for now; one an earlier host started with a helper is left to its own program and only the door is kept.
        let state = if is_codex(&dir) { gate.helper(&run.id) } else { Helper::Up };
        match state {
            Helper::Gone if gate.helper_lost(&run.id, now_ms) => end(harness, &run.id, &dir, HELPER_GONE),
            Helper::Waiting if !idle && now_ms.saturating_sub(since) > patience => end(harness, &run.id, &dir, HELPER_LOST),
            _ if idle_too_long(harness, &run.id, &dir, now_ms) => end(harness, &run.id, &dir, IDLE),
            _ if capped(harness, &dir, now_ms) => end(harness, &run.id, &dir, CAPPED),
            Helper::Waiting | Helper::Up | Helper::Gone => {
                // The box's door is answered for a run an earlier host started too, from where its spool is now: a request that was open when that
                // host went was left to the program's own wait.
                if let Some(pid) = harness.live_pid(&run.id)
                    && takes_door(&dir)
                {
                    let end = fs::metadata(dir.join("events.ndjson")).map_or(0, |metadata| metadata.len());
                    watch_door(Harness::open(harness.runs_dir().to_owned()), Some(gate.clone()), run.id.clone(), dir.clone(), pid, end);
                }
            }
        }
    }
}

// Whether a run waits for its next message and has for `IDLE_END`: from the later of the last message and the last line of the program.
fn idle_too_long(harness: &Harness, id: &str, run_dir: &Path, now_ms: u64) -> bool {
    harness.turn(id) == Some(Turn::Idle)
        && now_ms.saturating_sub(sent_ms(run_dir).max(spooled_ms(run_dir))) >= u64::try_from(IDLE_END.as_millis()).unwrap_or(u64::MAX)
}

// Whether a run is a channel session's and its program has run for `channel::CAP_MS`: read from its own record, whose folder is the place that makes it one.
fn capped(harness: &Harness, run_dir: &Path, now_ms: u64) -> bool {
    fs::read_to_string(run_dir.join("meta.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .is_some_and(|meta| crate::channel::over_cap(&meta, &harness.channel_dir(), now_ms))
}

/// The tool the program names for a host its box would reach (its one way out of the box), and the only one the host answers on its own output.
pub const DOOR_TOOL: &str = "SandboxNetworkAccess";
/// The words the program is told when the door stays shut. Fixed: nothing from the request, and nothing the person typed.
const DOOR_NO: &str = "That network connection was not allowed.";
/// How often the run's spool is looked at for a new request, and the most of it read at once.
const DOOR_LOOK: Duration = Duration::from_millis(50);
const DOOR_READ: u64 = 4 * 1024 * 1024;
/// The longest line of the spool looked at for a request: a longer one is no request of the program's.
const DOOR_LINE: usize = 64 * 1024;

/// The programs whose doors are watched now, by run and program: one watcher for one program.
static DOORS: Mutex<Option<HashSet<(String, u32)>>> = Mutex::new(None);

/// Whether the program of a run takes the box's door: Claude Code, in a mode that asks.
fn takes_door(run_dir: &Path) -> bool {
    let codex = fs::read_to_string(run_dir.join("meta.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .is_some_and(|meta| meta.get("program").and_then(Value::as_str) == Some("codex"));
    !codex && settings_now(run_dir).is_some_and(|(mode, _)| mode != Mode::Bypass)
}

/// Whether `host` is a DNS name the person can be shown whole: dot-separated labels of letters, digits and hyphens, none empty, long, or starting or
/// ending with a hyphen, and at most 253 bytes in all.
pub(crate) fn is_door_host(host: &str) -> bool {
    host.len() <= 253
        && !host.is_empty()
        && host.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && label.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
                && !label.starts_with('-')
                && !label.ends_with('-')
        })
}

/// A request the program made of the host on its output to leave its box: its `request_id`, and the host it names when it is the one request the host
/// answers (`SandboxNetworkAccess` for a DNS name). Any other `can_use_tool` request has no host: it is turned down. None for any other line.
pub(crate) fn door_request(line: &str) -> Option<(String, Option<String>)> {
    if !line.contains("can_use_tool") {
        return None;
    }
    let top = serde_json::from_str::<Value>(line).ok()?;
    if top.get("type")?.as_str()? != "control_request" {
        return None;
    }
    let request = top.get("request")?;
    if request.get("subtype")?.as_str()? != "can_use_tool" {
        return None;
    }
    let id = top.get("request_id")?.as_str()?;
    if id.is_empty() || id.len() > 128 || id.chars().any(char::is_control) {
        return None;
    }
    let host = (request.get("tool_name").and_then(Value::as_str) == Some(DOOR_TOOL))
        .then(|| request.pointer("/input/host").and_then(Value::as_str))
        .flatten()
        .filter(|host| is_door_host(host))
        .map(str::to_owned);
    Some((id.to_owned(), host))
}

/// The host's answer to a request of the box's door, as the program reads one on its input: exactly one `control_response` for the request's id, with
/// the behavior and, for an allow, the input unchanged. Never the program's own `permission_suggestions`, never `updatedPermissions`: an allow opens that
/// host for this one session of the program and writes no rule anywhere.
pub(crate) fn door_answer(id: &str, host: &str, allow: bool) -> String {
    let behavior = if allow { json!({"behavior": "allow", "updatedInput": {"host": host}}) } else { json!({"behavior": "deny", "message": DOOR_NO}) };
    json!({"type": "control_response", "response": {"subtype": "success", "request_id": id, "response": behavior}}).to_string()
}

/// Watches the output of a program for requests of its box's door (R1, rule 43): in `-p` stream-json the program does not ask a permission tool for
/// a host its sandbox is asked to reach, it prints a `control_request` and waits for a `control_response` on its input. Each one for a DNS name goes
/// to the person as an ordinary request of tool `SandboxNetworkAccess` with the input `{"host":...}` (the same gate as any other), and the answer is
/// written to the input: an allow only for the person's yes, a deny for everything else, a bad name, another tool, no answer in the time, a withdrawal
/// and a run that ended; a run with no gate (`None`) turns every one down, so nothing waits for the program's own timeout. Reads the run's spool from
/// `from`; ends with the program.
pub(crate) fn watch_door(harness: Harness, gate: Option<Gate>, id: String, run_dir: PathBuf, pid: u32, from: u64) {
    if !DOORS.lock().unwrap_or_else(PoisonError::into_inner).get_or_insert_default().insert((id.clone(), pid)) {
        return;
    }
    thread::spawn(move || {
        let mine = || harness.live_pid(&id) == Some(pid);
        let (mut at, mut part, mut skipping, mut looks) = (from, Vec::<u8>::new(), false, 0_u32);
        loop {
            // Whether the program goes is asked now and then, not at each look: it costs a read of the run's record.
            looks = looks.wrapping_add(1);
            if looks % 10 == 1 && !mine() {
                break;
            }
            let length = fs::metadata(run_dir.join("events.ndjson")).map_or(0, |metadata| metadata.len());
            if length < at {
                at = length;
            }
            if length > at {
                let mut read = Vec::new();
                let looked = fs::File::open(run_dir.join("events.ndjson"))
                    .and_then(|mut file| {
                        file.seek(SeekFrom::Start(at))?;
                        file.take(DOOR_READ).read_to_end(&mut read)
                    })
                    .is_ok();
                if looked {
                    at += read.len() as u64;
                    for chunk in read.split_inclusive(|byte| *byte == b'\n') {
                        let whole = chunk.last() == Some(&b'\n');
                        if !skipping {
                            part.extend_from_slice(chunk.strip_suffix(b"\n").unwrap_or(chunk));
                            if part.len() > DOOR_LINE {
                                (part, skipping) = (Vec::new(), true);
                            }
                        }
                        if whole {
                            if !skipping {
                                let line = String::from_utf8_lossy(&part).into_owned();
                                if let Some((request, host)) = door_request(&line) {
                                    let (gate, run_dir, id) = (gate.clone(), run_dir.clone(), id.clone());
                                    let still = Harness::open(harness.runs_dir().to_owned());
                                    thread::spawn(move || {
                                        let allowed = host
                                            .as_deref()
                                            .zip(gate.as_ref())
                                            .is_some_and(|(host, gate)| gate.ask(&id, DOOR_TOOL, &json!({"host": host}).to_string()));
                                        // A program that is not the one that asked reads nothing of this: the request is over with it.
                                        if still.live_pid(&id) == Some(pid) {
                                            let _ = write_line(&run_dir, &door_answer(&request, host.as_deref().unwrap_or_default(), allowed));
                                        }
                                    });
                                }
                            }
                            (part, skipping) = (Vec::new(), false);
                        }
                    }
                    continue;
                }
            }
            thread::sleep(DOOR_LOOK);
        }
        if let Some(doors) = DOORS.lock().unwrap_or_else(PoisonError::into_inner).as_mut() {
            doors.remove(&(id, pid));
        }
    });
}

/// How long a run may wait for its next message before it is ended (`IDLE`): the session goes on with the next one, as a run that ended does, at the cost
/// of a cold start. A phone conversation pauses for longer than a terminal's, so it is longer than a Pod's own.
pub const IDLE_END: Duration = Duration::from_secs(2 * 60 * 60);
/// How long a message to a run an earlier host started waits for its helper to be heard: a helper says so again every second.
const HELPER_GRACE: Duration = Duration::from_secs(3);
/// How often a watcher of a run of this host looks at whether it has been idle too long.
const IDLE_LOOK: Duration = Duration::from_secs(30);

/// The notes the host leaves in a run's spool for why it ended the run; `harness::describe` has words for each.
const HELPER_MISSING: &str = "helper_missing";
const HELPER_GONE: &str = "helper_gone";
const HELPER_LOST: &str = "helper_lost";
/// A run whose helper is from a bundle that was replaced, ended on purpose so that the next message carries the session on: not a failure.
const HELPER_STALE: &str = "helper_stale";
const IDLE: &str = "idle";
/// A channel session's program ended at the cap (`channel::CAP_MS`): the next message carries the session on, in the same posture.
const CAPPED: &str = "capped";
const NO_PROMPT: &str = "no_prompt";

// Ends the run, and then says why on a line of the spool: the program is gone by then, so nothing else is writing to it.
fn end(harness: &Harness, id: &str, run_dir: &Path, note: &str) {
    let _ = harness.stop(id);
    if let Ok(mut spool) = OpenOptions::new().append(true).open(run_dir.join("events.ndjson")) {
        let _ = spool.write_all(format!("{}\n", json!({"type": "host", "note": note})).as_bytes());
    }
}

// One line on a run's pipe. Writes to one run go one after another, so two messages never mix, and a run that reads nothing holds up that run
// alone. The caller waits `WRITE_WAIT` for it. A message that has not begun by then is never written (the caller is told it failed); one that has
// begun is finished however long the program takes to read, up to `FINISH_WAIT`, so that no half line is left in the pipe for the next message
// to be joined to, and the caller is told it will arrive (`Ok`). If it can't be finished the run's pipe is marked broken and takes no more. The
// pipe is opened with `O_NOFOLLOW` and without waiting, and what was opened is looked at again as the open file: it must be a pipe.
#[cfg(unix)]
fn write_line(run_dir: &Path, line: &str) -> io::Result<()> {
    use std::os::unix::fs::{FileTypeExt, OpenOptionsExt};
    #[derive(PartialEq, Eq)]
    enum Phase {
        Pending,
        Begun,
        Abandoned,
    }
    static WRITING: Mutex<Option<HashMap<PathBuf, Arc<Mutex<()>>>>> = Mutex::new(None);
    if run_dir.join(BROKEN).exists() {
        return Err(io::Error::other("the pipe holds a message that was never finished"));
    }
    let lock = {
        let mut locks = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
        let locks = locks.get_or_insert_default();
        // A run that is over leaves no lock behind: only a lock someone else holds is kept.
        locks.retain(|_, held| Arc::strong_count(held) > 1);
        Arc::clone(locks.entry(run_dir.to_owned()).or_default())
    };
    let path = run_dir.join(INPUT);
    let broken = run_dir.join(BROKEN);
    let mut bytes = line.as_bytes().to_vec();
    bytes.push(b'\n');
    let phase = Arc::new(Mutex::new(Phase::Pending));
    let (sender, receiver) = mpsc::channel();
    let worker = Arc::clone(&phase);
    thread::spawn(move || {
        let _writing = lock.lock().unwrap_or_else(PoisonError::into_inner);
        // For reading and writing, so that opening never waits for a reader, whether or not the wrapper still holds the other end.
        let opened = OpenOptions::new().read(true).write(true).custom_flags(super::flags::NOFOLLOW | super::flags::NONBLOCK).open(&path);
        let mut pipe = match opened
            .and_then(|pipe| if pipe.metadata()?.file_type().is_fifo() { Ok(pipe) } else { Err(io::Error::new(io::ErrorKind::InvalidInput, "not a pipe")) })
        {
            Ok(pipe) => pipe,
            Err(error) => {
                let _ = sender.send(Err(error));
                return;
            }
        };
        // The point of no return: from here the message is finished, and before it a caller that gave up is obeyed.
        {
            let mut phase = worker.lock().unwrap_or_else(PoisonError::into_inner);
            if *phase == Phase::Abandoned {
                return;
            }
            *phase = Phase::Begun;
        }
        let (mut written, started) = (0, Instant::now());
        while written < bytes.len() {
            match pipe.write(&bytes[written..]) {
                Ok(count) => written += count,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                Err(error) if error.kind() == io::ErrorKind::WouldBlock && started.elapsed() < FINISH_WAIT => thread::sleep(Duration::from_millis(5)),
                Err(error) => {
                    if written > 0 {
                        // A half line is in the pipe: nothing more goes to it.
                        let _ = fs::write(&broken, b"");
                    }
                    let _ = sender.send(Err(error));
                    return;
                }
            }
        }
        let _ = sender.send(Ok(()));
    });
    match receiver.recv_timeout(WRITE_WAIT) {
        Ok(result) => result,
        Err(_) => {
            let mut phase = phase.lock().unwrap_or_else(PoisonError::into_inner);
            if *phase == Phase::Pending {
                *phase = Phase::Abandoned;
                Err(io::Error::new(io::ErrorKind::TimedOut, "the program reads nothing"))
            } else {
                // Begun: it is on its way in and will be whole.
                Ok(())
            }
        }
    }
}

#[cfg(not(unix))]
fn write_line(_: &Path, _: &str) -> io::Result<()> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "no pipes"))
}

fn mark_sent(run_dir: &Path, now_ms: u64) {
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    if let Ok(mut file) = options.open(run_dir.join(SENT)) {
        let _ = file.write_all(now_ms.to_string().as_bytes());
    }
}

fn sent_ms(run_dir: &Path) -> u64 {
    fs::read_to_string(run_dir.join(SENT)).ok().and_then(|text| text.trim().parse().ok()).unwrap_or(0)
}

fn spooled_ms(run_dir: &Path) -> u64 {
    fs::metadata(run_dir.join("events.ndjson"))
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(0))
}

/// Why a message wasn't written.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SendError {
    /// The host knows no such run.
    Missing,
    /// The run is over: there is nothing to say to.
    Ended,
    /// The run was not started to be steered (`code_start`).
    NotSteerable,
    /// The message is empty or too long.
    Text,
    /// The run works in another folder than the one the person approved.
    Moved,
    /// The pipe could not be written in time.
    Failed,
    /// A mode or a model was named and the run cannot take one: its program lists no control requests (it is the person's Codex, whose bridge
    /// takes only an interrupt, or a Claude Code that does not list them). Nothing was written, the words included.
    Control,
    /// The program answered the request for a mode (`mode`) or a model (`model`) with an error: the run stays as it was and the words were not
    /// written.
    Declined(&'static str),
    /// A picture or a file was named and the run cannot take one: it is the person's Codex. Nothing was written, the words included.
    Attach,
    /// The mode that edits the folder unasked (`acceptEdits`) was named for a run that was made to ask before every change (`Harness::ask`): it stays so for
    /// the life of the run. Nothing was written, the words included.
    Asks,
}

/// Why `ask` did not make a run ask before every change.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AskError {
    /// The host knows no such run.
    Missing,
    /// The run asks nothing (`bypassPermissions`), chosen when it started and never switched: it is not marked.
    Unasked,
    /// The run writes unasked and cannot be switched: the person's Codex in the mode that edits the folder, a Claude Code that lists no control requests, or a run no one steers.
    Unsupported,
    /// The program was asked and did not take it in time, or turned it down, or the request could not be written. The run is marked all the same. Also the run's mode lock
    /// (`hold_mode`) not got in time: then the call did not begin, and the run is not marked.
    Failed,
}

impl AskError {
    pub const fn code(self) -> crate::ops::Code {
        use crate::ops::Code;
        match self {
            Self::Missing => Code::NotFound,
            Self::Unasked => Code::NotAllowed,
            Self::Unsupported => Code::Unsupported,
            Self::Failed => Code::Failed,
        }
    }

    /// The fixed word that says why, never anything the program said.
    pub const fn detail(self) -> Option<&'static str> {
        match self {
            Self::Missing | Self::Failed => None,
            Self::Unasked => Some("mode"),
            Self::Unsupported => Some("control"),
        }
    }
}

/// What a message changes in the run before its words (rule 57): the permission mode and the model, from its next turn on. Neither is a mode
/// that skips the program's permissions: `Mode` has none.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Apply<'a> {
    pub mode: Option<Mode>,
    /// A model name in the form `ops::is_model_name` takes (rule 115): any the program lists, never one that reads as an option.
    pub model: Option<&'a str>,
}

/// Why a picture or a file was not held for a run, or not taken for a message to it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AttachError {
    /// The host knows no such run.
    Missing,
    /// The run works in another folder than the one the person approved.
    Moved,
    /// The run is the person's Codex, which takes no picture or file.
    Codex,
    /// The run was not started to be steered.
    Closed,
    /// The part is not one the stage takes.
    Part(Refusal),
    /// A file a message names is not held whole for the run.
    Attached,
}

impl AttachError {
    pub const fn code(self) -> crate::ops::Code {
        use crate::ops::Code;
        match self {
            Self::Missing => Code::NotFound,
            Self::Moved | Self::Closed => Code::NotAllowed,
            Self::Codex => Code::Unsupported,
            Self::Part(refusal) => refusal.code(),
            Self::Attached => Code::InvalidArgs,
        }
    }

    /// The fixed word that says why, never anything the call carried.
    pub const fn detail(self) -> Option<&'static str> {
        match self {
            Self::Missing => None,
            Self::Moved => Some("moved"),
            Self::Closed => Some("closed"),
            Self::Codex => Some("attach"),
            Self::Part(refusal) => refusal.detail(),
            Self::Attached => Some("attached"),
        }
    }
}

/// What an interrupt did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Interrupted {
    /// The program was asked on its input, with its own interrupt request.
    Asked,
    /// The program, alone, was sent SIGINT: it did not say it takes the request.
    Signalled,
    /// No turn was going.
    Idle,
}

/// Why an interrupt did nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InterruptError {
    Missing,
    Ended,
    NotSteerable,
    Failed,
}

/// Whether a steerable run is in a turn or waiting for its next message.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Turn {
    Working,
    /// The last thing the program printed is the result of a turn, and nothing was said to it since.
    Idle,
}

impl Harness {
    /// Says something to a run that goes on (`code_send`): a message on its input, which the program reads between its tool calls or, when it
    /// waits, as the start of a new turn.
    pub fn send(&self, id: &str, text: &str, folder: &str) -> Result<(), SendError> {
        self.send_with(id, text, folder, Apply::default())
    }

    /// `send`, and first the mode and model `apply` names, as the program's own requests on its input (rule 57), under a deadline. A run whose
    /// program takes no such request (the person's Codex, or a Claude Code that does not list them) is told so before anything is written; a
    /// request that cannot be written in time ends the send before its words. Each request is answered by the program before the next is
    /// written and before the words are: an answer that is an error is `Declined`, one that does not come in time is `Failed`, and the words go
    /// only once every request was applied. What the program applied is in its own output (`harness::describe` says it as a `now:` line).
    pub fn send_with(&self, id: &str, text: &str, folder: &str, apply: Apply<'_>) -> Result<(), SendError> {
        self.send_attached(id, text, folder, apply, &[])
    }

    /// `send_with`, and the pictures and files `attached` in the same message, before the words. A run of the person's Codex takes none: it is
    /// told so (`Attach`) before anything is written.
    pub fn send_attached(&self, id: &str, text: &str, folder: &str, apply: Apply<'_>, attached: &[Attached]) -> Result<(), SendError> {
        let dir = self.run_dir(id).ok_or(SendError::Missing)?;
        if !self.is_folder_of(id, folder, SendError::Missing)? {
            return Err(SendError::Moved);
        }
        if text.trim().is_empty() || text.chars().count() > MAX_TEXT || text.contains('\0') {
            return Err(SendError::Text);
        }
        if !is_pipe(&dir.join(INPUT)) {
            return Err(SendError::NotSteerable);
        }
        if !attached.is_empty() && is_codex(&dir) {
            return Err(SendError::Attach);
        }
        // One critical section per run for what the run asks and what mode its program is in: the check below, the write of the mode and the words are
        // one, so a mark (`ask`) cannot land between the check and the write and be overtaken by `acceptEdits`. Held to the end of the send.
        let _mode = hold_mode(&dir, self.mode_wait()).ok_or(SendError::Failed)?;
        self.live_pid(id).ok_or(SendError::Ended)?;
        // Nothing goes ahead of the prompt, which waits for the run's helper (rule 56, item 4). A program that was just started is waited for, for a
        // while: a second word to a session that was just carried on is delivered after the first, not refused.
        let waited = Instant::now();
        while !dir.join(SENT).exists() {
            if waited.elapsed() >= Duration::from_millis(self.prompt_wait_ms.load(Ordering::SeqCst)) {
                return Err(SendError::Failed);
            }
            self.live_pid(id).ok_or(SendError::Ended)?;
            thread::sleep(Duration::from_millis(25));
        }
        // The mode a send names is not applied: every run is in full auto from its start (rule 43), and a program switched out of it would have no gate to ask.
        let settings: Vec<(&str, &str, &str)> = apply.model.map(|model| ("set_model", "model", model)).into_iter().collect();
        if !settings.is_empty() && (is_codex(&dir) || !takes_interrupt_request(&dir)) {
            return Err(SendError::Control);
        }
        write_settings(&dir, &settings, APPLY_WAIT, &write_line, &|id, from, deadline| answered(&dir, id, from, deadline))?;
        // The time first: a result that comes after this belongs to the turn this message starts. After the requests, whose answers (`last_event_type` passes
        // them over) are no part of that turn: the run is at work from the moment the words go, not idle between the answers and the first line of the turn.
        mark_sent(&dir, super::now_ms());
        write_line(&dir, &user_message_with(text, attached)).map_err(|_| SendError::Failed)?;
        // A run that ended while the message was being written heard nothing.
        self.live_pid(id).map(|_| ()).ok_or(SendError::Ended)
    }

    /// Whether a message to run `id` must not be written because the run was started by an earlier host (before `gate` opened) and its helper has not
    /// been heard by this one (`Helper::Up`) within a moment: a helper that was started from a bundle that has since been replaced fails the peer check
    /// (`peer::is_ours`) for ever, and a prompt written to its run would be answered by nothing and the run ended 30 seconds into the turn. In that case the
    /// run is ended here (`helper_stale`, by the group its own record names) and `true` is given: the caller carries the session on with the same words
    /// (`CarryError`), and the new program starts a helper of this bundle. Anything else, a run of this host's own, a run no longer going, a helper that is
    /// up, is `false` and nothing is touched. The peer check itself is not loosened.
    pub fn write_or_carry(&self, id: &str, gate: &Gate) -> bool {
        let adopted = self.runs().iter().any(|run| run.id == id && run.state.running() && run.started_ms < gate.opened_ms());
        if !adopted {
            return false;
        }
        let Some(dir) = self.run_dir(id) else { return false };
        // A run of the person's Codex is not carried on (rule 57), and a Claude run of this kind has no helper to hear: only a Claude run an earlier host
        // started with its helper (its record is in the run's folder) can have a stale one.
        if is_codex(&dir) || !dir.join(super::permission::HELPER_FILE).exists() {
            return false;
        }
        let (wait, began) = (HELPER_GRACE.min(gate.helper_wait()), Instant::now());
        while gate.helper(id) != Helper::Up {
            if began.elapsed() >= wait {
                end(self, id, &dir, HELPER_STALE);
                return true;
            }
            thread::sleep(Duration::from_millis(50));
        }
        false
    }

    /// `code_ask` (the commands spec, rule 175): a run is never made to ask. Every run is in full auto from its start (rule 43) and has no gate of the host's to ask
    /// with, so a run is said to ask nothing (`Unasked`) whenever it is one of this host's.
    pub fn ask(&self, id: &str) -> Result<(), AskError> {
        self.run_dir(id).ok_or(AskError::Missing)?;
        self.folder_of(id).ok_or(AskError::Missing)?;
        Err(AskError::Unasked)
    }

    // The run a picture or a file is for: one of this host's, in the folder the person approved, that someone steers and that is not Codex's.
    fn attaching(&self, id: &str, folder: &str) -> Result<PathBuf, AttachError> {
        let dir = self.run_dir(id).ok_or(AttachError::Missing)?;
        if !self.is_folder_of(id, folder, AttachError::Missing)? {
            return Err(AttachError::Moved);
        }
        if !is_pipe(&dir.join(INPUT)) {
            return Err(AttachError::Closed);
        }
        if is_codex(&dir) {
            return Err(AttachError::Codex);
        }
        Ok(dir)
    }

    /// Holds one part of a picture or a file for the next message to a run (`code_attach`). It is kept in memory only.
    pub fn attach_part(&self, id: &str, folder: &str, part: &attach::Part<'_>, now_ms: u64) -> Result<attach::Held, AttachError> {
        self.attaching(id, folder)?;
        attach::stage(self.runs_dir(), id, part, now_ms).map_err(AttachError::Part)
    }

    /// Takes the whole files `list` names (attach ids joined by `,`) for a message to a run (`code_send`): every one or none.
    pub fn take_attached(&self, id: &str, folder: &str, list: &str, now_ms: u64) -> Result<Vec<Attached>, AttachError> {
        self.attaching(id, folder)?;
        let ids: Vec<&str> = list.split(',').collect();
        attach::take(self.runs_dir(), id, &ids, now_ms).map_err(|_| AttachError::Attached)
    }

    /// Ends the turn that is going (`code_interrupt`) and leaves the input open: with the program's own interrupt request when its first
    /// event says it takes one, else SIGINT to the program alone, never to the run's group (the wrapper must outlive it to record the exit).
    pub fn interrupt(&self, id: &str) -> Result<Interrupted, InterruptError> {
        let dir = self.run_dir(id).ok_or(InterruptError::Missing)?;
        self.folder_of(id).ok_or(InterruptError::Missing)?;
        if !is_pipe(&dir.join(INPUT)) {
            return Err(InterruptError::NotSteerable);
        }
        self.live_pid(id).ok_or(InterruptError::Ended)?;
        if !dir.join(SENT).exists() {
            return Err(InterruptError::Failed);
        }
        if self.turn(id) == Some(Turn::Idle) {
            return Ok(Interrupted::Idle);
        }
        // The program's own request when it takes one; if the pipe won't take it, the signal, which needs no pipe.
        if takes_interrupt_request(&dir) {
            let request = request_id().ok_or(InterruptError::Failed)?;
            if write_line(&dir, &interrupt_request(&request)).is_ok() {
                return Ok(Interrupted::Asked);
            }
        }
        self.signal_program(id).map(|()| Interrupted::Signalled)
    }

    /// Tells the running program of a run its session's new name (`rename_session`), so its registry record, which other programs list peers from, carries it at once and not
    /// at its next start. Best effort: a run that is not steerable, is Codex's, has ended, or whose pipe won't take the line keeps the name in the transcript alone, and
    /// a program that does not know the request answers it with an error and goes on. Returns whether the line was written.
    pub fn rename_live(&self, id: &str, title: &str) -> bool {
        let Some(dir) = self.run_dir(id) else { return false };
        if !is_pipe(&dir.join(INPUT)) || is_codex(&dir) || self.live_pid(id).is_none() || !dir.join(SENT).exists() {
            return false;
        }
        let Some(request) = request_id() else { return false };
        write_line(&dir, &rename_request(&format!("sylo-rename:{request}"), title)).is_ok()
    }

    /// SIGINT to the program alone, found by the run's wrapper (rule 60): what ends a turn of a program that takes no interrupt request, and the
    /// fallback for one that still works 10 seconds after it was asked.
    pub fn signal_program(&self, id: &str) -> Result<(), InterruptError> {
        let wrapper = self.live_pid(id).ok_or(InterruptError::Ended)?;
        // The program is the wrapper's one child while it runs; the wrapper itself leads the group.
        let program = harness::processes().into_iter().find(|(_, parent, _)| *parent == wrapper).map(|(pid, _, _)| pid).ok_or(InterruptError::Failed)?;
        let kill = ["/bin/kill", "/usr/bin/kill"].into_iter().find(|path| Path::new(path).exists()).ok_or(InterruptError::Failed)?;
        let sent = Command::new(kill).args(["-s", "INT", &program.to_string()]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
        if sent.is_ok_and(|status| status.success()) { Ok(()) } else { Err(InterruptError::Failed) }
    }

    /// Whether a steerable run is in a turn or waits; `None` for a run that is not steerable or is not known.
    pub fn turn(&self, id: &str) -> Option<Turn> {
        let dir = self.run_dir(id)?;
        if !is_pipe(&dir.join(INPUT)) {
            return None;
        }
        self.folder_of(id)?;
        // The turn of the program that runs now: one that has said nothing yet (a program just carried on, whose first words wait for its helper) is at
        // work, as a run with an empty spool is, and the `result` an earlier program ended with is none of its.
        let ended_turn = last_event_type(&dir.join("events.ndjson"), program_base(&dir)).as_deref() == Some("result");
        // A result older than the last message is the end of an earlier turn.
        Some(if ended_turn && spooled_ms(&dir) >= sent_ms(&dir) { Turn::Idle } else { Turn::Working })
    }
}

// The requests that go before a message's words, each as its own line and each answered before the next, within `wait` in all: one that has not
// begun by then is not written, one the program has not answered by then is a failure, and the caller sends no words. `write` is the write of a
// line to the run's input; `answer` waits for the program's answer to the request with that id, in its output past the byte `from`, until the
// deadline, and says whether it applied it (none when it did not answer).
fn write_settings(
    dir: &Path,
    settings: &[(&str, &str, &str)],
    wait: Duration,
    write: &dyn Fn(&Path, &str) -> io::Result<()>,
    answer: &dyn Fn(&str, u64, Instant) -> Option<bool>,
) -> Result<(), SendError> {
    let began = Instant::now();
    for (subtype, member, value) in settings {
        if began.elapsed() >= wait {
            return Err(SendError::Failed);
        }
        let name = if *subtype == "set_model" { "model" } else { "mode" };
        let id = setting_id(name, value).ok_or(SendError::Failed)?;
        let from = fs::metadata(dir.join("events.ndjson")).map_or(0, |metadata| metadata.len());
        write(dir, &setting_request(&id, subtype, member, value)).map_err(|_| SendError::Failed)?;
        match answer(&id, from, began + wait) {
            Some(true) => {}
            Some(false) => return Err(SendError::Declined(name)),
            None => return Err(SendError::Failed),
        }
    }
    Ok(())
}

// The program's answer to the request `id`, in its output from the byte `from` on, waited for until `deadline`: whether it applied the request.
fn answered(dir: &Path, id: &str, from: u64, deadline: Instant) -> Option<bool> {
    let mut at = from;
    let mut part: Vec<u8> = Vec::new();
    loop {
        let mut brought = 0;
        if let Ok(mut file) = fs::File::open(dir.join("events.ndjson"))
            && file.seek(SeekFrom::Start(at)).is_ok()
        {
            let mut more = Vec::new();
            if file.take(LOOK).read_to_end(&mut more).is_ok() {
                brought = more.len();
                at += brought as u64;
                part.extend_from_slice(&more);
                // Only whole lines are read: the one after the last line break is still being written.
                if let Some(end) = part.iter().rposition(|byte| *byte == b'\n') {
                    let whole: Vec<u8> = part.drain(..=end).collect();
                    for line in String::from_utf8_lossy(&whole).lines() {
                        if let Some((answers, applied)) = answer_of(line)
                            && answers == id
                        {
                            return Some(applied);
                        }
                    }
                }
            }
        }
        if Instant::now() >= deadline {
            return None;
        }
        if brought == 0 {
            thread::sleep(Duration::from_millis(20));
        }
    }
}

// A name for a request the program is asked, from the system's random bytes.
fn request_id() -> Option<String> {
    let mut random = [0_u8; 8];
    fs::File::open("/dev/urandom").and_then(|mut file| file.read_exact(&mut random)).ok()?;
    Some(random.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Whether the run was made to ask before every change (`Harness::ask`): the marker is there. Read by every start of a program of the run, by a send that names a
/// mode, and by `settings_now`, so there is one place that says it. A link or anything but a file does not count.
pub(crate) fn asks(run_dir: &Path) -> bool {
    fs::symlink_metadata(run_dir.join(ASKS)).is_ok_and(|metadata| metadata.is_file())
}

// Whether the run is the person's Codex, whose bridge reads no request but an interrupt: as the run's record says it, and a record that cannot
// be read is no Claude Code run either.
fn is_codex(run_dir: &Path) -> bool {
    fs::read_to_string(run_dir.join("meta.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .is_none_or(|meta| meta.get("program").and_then(Value::as_str) == Some("codex"))
}

// The capabilities the first `init` in the spool from byte `from` lists: none when there is no such event within a look.
fn capabilities_from(run_dir: &Path, from: u64) -> Option<bool> {
    let mut file = fs::File::open(run_dir.join("events.ndjson")).ok()?;
    file.seek(SeekFrom::Start(from)).ok()?;
    let mut head = Vec::new();
    let _ = file.take(LOOK).read_to_end(&mut head);
    String::from_utf8_lossy(&head).lines().filter_map(|line| serde_json::from_str::<Value>(line).ok()).find_map(|event| {
        (event.get("type").and_then(Value::as_str) == Some("system") && event.get("subtype").and_then(Value::as_str) == Some("init")).then(|| {
            event
                .get("capabilities")
                .and_then(Value::as_array)
                .is_some_and(|capabilities| capabilities.iter().filter_map(Value::as_str).any(|capability| capability.starts_with("interrupt")))
        })
    })
}

// Whether the program that runs now lists a capability that is its interrupt request: what its own first event says (a Claude Code that was
// updated between two programs of one session may list others), and, before that event has come, what the session's first program said.
fn takes_interrupt_request(run_dir: &Path) -> bool {
    capabilities_from(run_dir, program_base(run_dir)).or_else(|| capabilities_from(run_dir, 0)).unwrap_or(false)
}

/// Where the lines of the program that runs now begin in a run's spool: what the spool held when it started (`meta.base`, rule 44). A session that
/// is carried on writes on in the one spool its earlier programs wrote, so everything that asks what the program is doing, or is set to, reads from
/// here and never the earlier programs' lines: they say what those programs did.
pub(crate) fn program_base(run_dir: &Path) -> u64 {
    fs::read_to_string(run_dir.join("meta.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|meta| meta.get("base").and_then(Value::as_u64))
        .unwrap_or(0)
}

// The type of the last whole line the program that runs now has written, looking at the end of the spool alone: none while it has written none.
fn last_event_type(spool: &Path, base: u64) -> Option<String> {
    let mut file = fs::File::open(spool).ok()?;
    let length = file.metadata().ok()?.len();
    if length <= base {
        return None;
    }
    file.seek(SeekFrom::Start(length.saturating_sub(LOOK).max(base))).ok()?;
    let mut tail = Vec::new();
    file.take(LOOK).read_to_end(&mut tail).ok()?;
    // Only a line that ends in a line break is whole: the one after the last is still being written.
    let whole = &tail[..=tail.iter().rposition(|byte| *byte == b'\n')?];
    let last = String::from_utf8_lossy(whole);
    // The program's answer to a request of the host's (`ask`, a mode or a model) is no event of a turn: a run that waits for words still waits after one.
    let line = last.lines().rev().filter(|line| !line.trim().is_empty()).find(|line| !line.contains("control_response") || answer_of(line).is_none())?;
    serde_json::from_str::<Value>(line).ok()?.get("type")?.as_str().map(str::to_owned)
}

/// The runs whose asking and mode are being read and changed by a send, an `ask` or a carry-on, one at a time: check and write are one critical section per run
/// (see `hold_mode`). Std only, as `claims`.
static MODES: (Mutex<Option<HashSet<PathBuf>>>, Condvar) = (Mutex::new(None), Condvar::new());

/// How long a call waits for the run's mode lock, in all; under the 15 seconds a call is given (rule 36).
pub(crate) const MODE_WAIT_MS: u64 = 15_000;

/// The right to read and change what a run asks and what mode its program is in (see `hold_mode`); it lets go on drop.
pub(crate) struct ModeHeld(PathBuf);

impl Drop for ModeHeld {
    fn drop(&mut self) {
        MODES.0.lock().unwrap_or_else(PoisonError::into_inner).get_or_insert_default().remove(&self.0);
        MODES.1.notify_all();
    }
}

/// Takes the run's mode lock, waiting for whoever holds it up to `wait`; none when it was not got in time. A send holds it from the check of `asks` to the end of its
/// write, `ask` from its mark to the answer of its switch, and a start that carries a session on from the check of `asks` until the program's pid is on the run's
/// record. Not reentrant, so no holder calls another holder; the one lock a holder may already hold is the host's `starting`, never the other way round. Every hold
/// is bounded by the waits inside it.
pub(crate) fn hold_mode(run_dir: &Path, wait: Duration) -> Option<ModeHeld> {
    let deadline = Instant::now() + wait;
    let mut held = MODES.0.lock().unwrap_or_else(PoisonError::into_inner);
    loop {
        if held.get_or_insert_default().insert(run_dir.to_owned()) {
            return Some(ModeHeld(run_dir.to_owned()));
        }
        let left = deadline.checked_duration_since(Instant::now())?;
        held = MODES.1.wait_timeout(held, left).unwrap_or_else(PoisonError::into_inner).0;
    }
}

/// Kept for the carry-on's check in `harness`: nothing stops there now that a carry-on has no mode to hold.
#[cfg(unix)]
pub(crate) fn pause_after_reuse_check(run_dir: &Path) {
    let _ = run_dir;
}

/// What has been cleared of a run's folder for the program that comes next in the same session, and how much its spool holds already: the
/// program's exit, the markers of the words sent, and its helper's record (the pipe stays, and says the run takes words). The spool itself stays, and is written on.
pub(crate) fn rewind(run_dir: &Path) -> io::Result<u64> {
    for name in ["exit", "exit.tmp", "stopped", READY, BROKEN, SENT, super::permission::HELPER_FILE, super::permission::MCP_FILE, "prompt.txt"] {
        match fs::remove_file(run_dir.join(name)) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(fs::metadata(run_dir.join("events.ndjson")).map_or(0, |metadata| metadata.len()))
}

/// The mode and model a run is set to now: the ones it started with, as its record says them, then each change the program said it applied at the
/// host's request (rule 57), in order. What a carry-on starts the program with. The mode is none for a record that cannot be read.
pub(crate) fn settings_now(run_dir: &Path) -> Option<(Mode, Option<String>)> {
    let (mode, model) = settings_recorded(run_dir)?;
    // A run made to ask before every change (`asks`) goes on in the mode that asks, whatever its record and the program's answers say: nothing carries it back.
    Some((if mode == Mode::AcceptEdits && asks(run_dir) { Mode::Default } else { mode }, model))
}

// `settings_now` as the record and the program's answers say it, before the mark of `asks` is applied.
fn settings_recorded(run_dir: &Path) -> Option<(Mode, Option<String>)> {
    let meta = serde_json::from_str::<Value>(&fs::read_to_string(run_dir.join("meta.json")).ok()?).ok()?;
    let mut mode = Mode::of(meta.get("mode").and_then(Value::as_str)?)?;
    let mut model = meta.get("model").and_then(Value::as_str).map(str::to_owned);
    // What the program that runs now was started with is in the record, and what it applied since is in its own lines: the earlier programs' answers
    // were applied to those programs, and a later start (a mode or model picked with the words that carried the session on) replaced them.
    for (name, value) in seen(run_dir)?.settings {
        match name.as_str() {
            // A running program is never switched to the mode that asks nothing, and `setting_of` names none: the mode of a Bypass run stays.
            "mode" if mode != Mode::Bypass => mode = Mode::of(&value).filter(|mode| *mode != Mode::Bypass).unwrap_or(mode),
            "model" => model = Some(value),
            _ => {}
        }
    }
    Some((mode, model))
}

/// What an ended run is carried on with (`carry`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Carry {
    /// The program's own session, which the next program resumes: the one its first `init` named.
    pub session: String,
    pub mode: Mode,
    pub model: Option<String>,
}

/// Why a carry-on did not go ahead.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CarryError {
    /// What a send says of the run (`Ended` when there is no session to carry on: the program ended before it had one, or it is Codex's).
    Send(SendError),
    /// What the start of the program says.
    Start(StartError),
    /// Another process of the person's holds the session open (at their terminal): without a fork it would write the same transcript, so it is not joined.
    Open,
}

impl Harness {
    /// Whether the run's session can be carried on after its program ends (rule 57): a steerable run of Claude Code whose program named a session.
    pub(crate) fn carries_on(&self, id: &str) -> bool {
        let Some(dir) = self.run_dir(id) else { return false };
        is_pipe(&dir.join(INPUT)) && !is_codex(&dir) && self.session_of(&dir).is_some() && settings_now(&dir).is_some()
    }

    /// How long the program may take to start for a message that was sent as it did, and no longer: for the proof.
    pub fn prompt_wait_for(&self, ms: u64) {
        self.prompt_wait_ms.store(ms, Ordering::SeqCst);
    }

    /// How long a call waits for a run's mode lock (`hold_mode`), and no longer: for the proof.
    pub fn mode_wait_for(&self, ms: u64) {
        self.mode_wait_ms.store(ms, Ordering::SeqCst);
    }

    pub(crate) fn mode_wait(&self) -> Duration {
        Duration::from_millis(self.mode_wait_ms.load(Ordering::SeqCst))
    }

    /// The mode and model the session of a run that has ended goes on in, from the run's own record (rule 57), or none for a run that cannot be carried on.
    pub fn recorded_settings(&self, id: &str) -> Option<(Mode, Option<String>)> {
        self.carries_on(id).then(|| settings_now(&self.run_dir(id)?)).flatten()
    }

    /// What an ended run is carried on with, or none when it cannot be (rule 57): it is not a steerable run of Claude Code that this host
    /// started, it goes still (its program too, when only its wrapper was killed), or its program ended before it had a session.
    pub fn carry(&self, id: &str) -> Option<Carry> {
        let dir = self.run_dir(id)?;
        let folder = self.folder_of(id)?;
        // A second program on the session and the spool must not start beside one that lives, whatever the run reads as.
        if self.is_running(id) || self.group_lives(id) || !self.carries_on(id) {
            return None;
        }
        let (session, _) = self.session_of(&dir)?;
        let (mode, model) = settings_now(&dir)?;
        self.own_run(&folder, &session, false).filter(|own| own == id)?;
        Some(Carry { session, mode, model })
    }

    /// Says `text` to a run that has ended, by carrying its session on: the program is started again with `--resume` and the session's own id, in
    /// the run's own folder and spool, in the mode and model the run was set to (the ones `apply` names instead, when it names any), with the
    /// words as its first message. The mode that asks nothing is carried on in that mode alone, under the same sandbox as it began under (rule 43),
    /// and no `apply` changes it. Nothing else of the run is touched. A session that another process of the person's holds open is not carried on
    /// (`Open`): `held` says whether one does. Words that come while another call is carrying the session on wait for that and go to the
    /// program that is there then.
    #[allow(clippy::too_many_arguments)]
    pub fn carry_on(
        &self,
        id: &str,
        text: &str,
        folder: &str,
        apply: Apply<'_>,
        found: &harness::Found,
        home: &Path,
        gate: Option<&Gate>,
        reserved: Option<&crate::changes::Reserved>,
        held: &dyn Fn(&str) -> bool,
        now_ms: u64,
        permitted: &dyn Fn() -> bool,
    ) -> Result<(), CarryError> {
        self.carry_on_attached(id, text, folder, apply, &[], found, home, gate, reserved, held, now_ms, permitted)
    }

    /// `carry_on` with pictures and files: the first message of the program that is started holds their blocks before the words.
    #[allow(clippy::too_many_arguments)]
    #[cfg(unix)]
    pub fn carry_on_attached(
        &self,
        id: &str,
        text: &str,
        folder: &str,
        apply: Apply<'_>,
        attached: &[Attached],
        found: &harness::Found,
        home: &Path,
        gate: Option<&Gate>,
        reserved: Option<&crate::changes::Reserved>,
        held: &dyn Fn(&str) -> bool,
        now_ms: u64,
        permitted: &dyn Fn() -> bool,
    ) -> Result<(), CarryError> {
        let ended = CarryError::Send(SendError::Ended);
        if !self.is_folder_of(id, folder, CarryError::Send(SendError::Missing))? {
            return Err(CarryError::Send(SendError::Moved));
        }
        if text.trim().is_empty() || text.chars().count() > MAX_TEXT || text.contains('\0') {
            return Err(CarryError::Send(SendError::Text));
        }
        let Some(carry) = self.carry(id) else {
            // A run that went on while this came: its words go to it as any run's.
            return if self.is_running(id) { self.send_attached(id, text, folder, apply, attached).map_err(CarryError::Send) } else { Err(ended) };
        };
        // A running program is never switched to the mode that asks nothing, and never out of it: nor is a session that is carried on (rule 43).
        if apply.mode.is_some() && carry.mode == Mode::Bypass {
            return Err(CarryError::Send(SendError::Control));
        }
        // A run made to ask before every change (`ask`) is never carried on in the mode that edits unasked (`carry.mode` is already clamped by the mark).
        if apply.mode == Some(Mode::AcceptEdits) && self.run_dir(id).is_some_and(|dir| asks(&dir)) {
            return Err(CarryError::Send(SendError::Asks));
        }
        // Without the fork, a second process on the session would write its transcript with this one: the person's own, opened at the computer, is not joined.
        if held(&carry.session) {
            return Err(CarryError::Open);
        }
        let mode = apply.mode.unwrap_or(carry.mode);
        // `default` is the program's own pick, which is no `--model` (rule 115).
        let model = apply.model.map(str::to_owned).or(carry.model).filter(|name| super::claude_model(name).is_some());
        let steer = Steerable { model: model.as_deref(), gate, codex: None, reserved, attached };
        let start = Start { folder, text, mode, resume: Some(&carry.session) };
        match self.start_steerable(found, home, &start, &steer, now_ms, permitted) {
            Ok(_) => Ok(()),
            // Another call carried it on first: the words go to the program that is there now.
            Err(StartError::NotFound) if self.is_running(id) => self.send_attached(id, text, folder, apply, attached).map_err(CarryError::Send),
            Err(error) => Err(CarryError::Start(error)),
        }
    }

    /// No program is carried on where the host cannot run one (see `start_steerable`).
    #[allow(clippy::too_many_arguments)]
    #[cfg(not(unix))]
    pub fn carry_on_attached(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: Apply<'_>,
        _: &[Attached],
        _: &harness::Found,
        _: &Path,
        _: Option<&Gate>,
        _: Option<&crate::changes::Reserved>,
        _: &dyn Fn(&str) -> bool,
        _: u64,
        _: &dyn Fn() -> bool,
    ) -> Result<(), CarryError> {
        Err(CarryError::Start(StartError::Failed))
    }
}

/// What the lines of the program that runs now say that the host asks about: the settings it applied at the host's request. Read once, and after
/// that only from where the last read ended, so a spool of any size costs a question only what was written since the one before it (a session is
/// never ended for how much it has spooled, rule 44, and its spool may be many gigabytes).
#[derive(Clone, Default)]
struct Seen {
    /// Where the program's lines begin (`program_base`): a different one is a program that started since, and everything is read again.
    base: u64,
    /// The end of the last whole line read.
    offset: u64,
    /// Each setting the program said it applied, in order: the name (`mode` or `model`) and its value.
    settings: Vec<(String, String)>,
}

/// The longest line the scan of a spool holds in memory; a longer one is skipped whole (none of the lines it looks for comes near it).
const SEEN_LINE: u64 = 8 * 1024 * 1024;
/// The most runs whose scan is kept; past it one is dropped and read again when asked for. A host has no limit of runs, so this only bounds memory.
const SEEN_KEPT: usize = 64;

fn seen(run_dir: &Path) -> Option<Seen> {
    static SEEN: Mutex<Option<HashMap<PathBuf, Seen>>> = Mutex::new(None);
    let base = program_base(run_dir);
    // Taken out of the map while it is read, so a first read of a huge spool holds up no other run's question.
    let kept = SEEN.lock().unwrap_or_else(PoisonError::into_inner).get_or_insert_default().remove(run_dir);
    let mut now = kept.filter(|kept| kept.base == base).unwrap_or(Seen { base, ..Seen::default() });
    read_seen(run_dir, &mut now)?;
    let mut kept = SEEN.lock().unwrap_or_else(PoisonError::into_inner);
    let map = kept.get_or_insert_default();
    if map.len() >= SEEN_KEPT
        && let Some(other) = map.keys().next().cloned()
    {
        map.remove(&other);
    }
    map.insert(run_dir.to_owned(), now.clone());
    Some(now)
}

// Reads the whole lines the spool has gained since `seen.offset`; none when the spool cannot be read or has shrunk.
fn read_seen(run_dir: &Path, seen: &mut Seen) -> Option<()> {
    let mut file = fs::File::open(run_dir.join("events.ndjson")).ok()?;
    let length = file.metadata().ok()?.len();
    if length < seen.offset {
        *seen = Seen { base: seen.base, ..Seen::default() };
    }
    file.seek(SeekFrom::Start(seen.offset.max(seen.base))).ok()?;
    let mut spool = io::BufReader::new(file);
    let mut line = Vec::new();
    loop {
        line.clear();
        let read = io::BufRead::read_until(&mut io::Read::by_ref(&mut spool).take(SEEN_LINE), b'\n', &mut line).ok()?;
        if read == 0 {
            break;
        }
        if line.last() != Some(&b'\n') {
            if (read as u64) < SEEN_LINE {
                // The line the program is still writing: read again with the rest of it.
                break;
            }
            // A line too long to hold: dropped to its end.
            loop {
                let buffer = io::BufRead::fill_buf(&mut spool).ok()?;
                if buffer.is_empty() {
                    return Some(());
                }
                match buffer.iter().position(|byte| *byte == b'\n') {
                    Some(at) => {
                        io::BufRead::consume(&mut spool, at + 1);
                        break;
                    }
                    None => {
                        let all = buffer.len();
                        io::BufRead::consume(&mut spool, all);
                    }
                }
            }
            seen.offset = spool.stream_position().ok()?;
            continue;
        }
        seen.offset = spool.stream_position().ok()?;
        note_line(seen, &line);
    }
    Some(())
}

fn note_line(seen: &mut Seen, line: &[u8]) {
    // A quick look before any parsing: most lines of a spool say nothing of a setting.
    let looks_setting = line.windows(10).any(|window| window == b"sylo-mode:") || line.windows(10).any(|window| window == b"sylo-model");
    if looks_setting {
        let text = String::from_utf8_lossy(line);
        if let Some((id, true)) = answer_of(&text)
            && let Some((name, value)) = setting_of(&id)
        {
            seen.settings.push((name.to_owned(), value.to_owned()));
        }
    }
}

/// The path of a run's pipe: for tests and the proof of what is held open.
pub fn input_path(run_dir: &Path) -> PathBuf {
    run_dir.join(INPUT)
}

#[cfg(test)]
mod pure_tests {
    use std::fs;
    use std::io;

    use serde_json::Value;

    use super::{Steerable, arguments, interrupt_request, last_event_type, user_message, user_message_with};
    use crate::code::attach::{Attached, Kind};
    use crate::harness::{Mode, Start};
    use crate::testing::TempDir;

    // What asks about the program that runs reads a spool of any size by what was written since the last question, and still sees the settings that a
    // huge spool holds, a line cut off by the end of the read, and a line too long to hold. The scan is held here, not in the map `seen` keeps: that map
    // is one for the whole test binary, and a test running beside this one that fills it past `SEEN_KEPT` drops this run, which is then read again from
    // its start (as it should be), so a byte rewritten behind the offset would be seen.
    #[test]
    fn a_huge_spool_is_read_from_where_the_last_question_ended() {
        let dir = TempDir::new("seen-spool");
        let run = dir.path().to_path_buf();
        fs::write(run.join("meta.json"), r#"{"base":0}"#).expect("record");
        let spool = run.join("events.ndjson");
        let append = |text: &str| {
            let mut file = fs::OpenOptions::new().append(true).create(true).open(&spool).expect("spool");
            io::Write::write_all(&mut file, text.as_bytes()).expect("written");
        };
        let grow = |by: u64| {
            let length = fs::metadata(&spool).expect("spool").len();
            fs::OpenOptions::new().write(true).open(&spool).expect("spool").set_len(length + by).expect("grown");
        };
        let answer = |model: &str| {
            format!("{{\"type\":\"control_response\",\"response\":{{\"subtype\":\"success\",\"request_id\":\"sylo-model:{model}:00ff00ff00ff00ff\"}}}}\n")
        };
        let mut scan = super::Seen::default();
        let mut models = |run: &std::path::Path| {
            super::read_seen(run, &mut scan).expect("read");
            scan.settings.iter().map(|(_, value)| value.clone()).collect::<Vec<_>>()
        };
        append(&answer("opus"));
        assert_eq!(models(&run), ["opus"]);
        // a line still being written is not read yet
        let whole = answer("sonnet");
        append(&whole[..40]);
        assert_eq!(models(&run), ["opus"], "half a line says nothing");
        append(&whole[40..]);
        assert_eq!(models(&run), ["opus", "sonnet"], "the rest of it came");
        // padding that is one line longer than a line is held: skipped to its end, and what comes after is read
        grow(12 * 1024 * 1024);
        append(&format!("\n{}", answer("haiku")));
        assert_eq!(models(&run), ["opus", "sonnet", "haiku"], "a setting after a huge spool is seen");
        // the next question reads only what is new: a byte rewritten behind the offset is not looked at again
        let text = fs::read(&spool).expect("spool");
        let at = text.windows(6).position(|window| window == b"sonnet").expect("the line");
        let mut file = fs::OpenOptions::new().write(true).open(&spool).expect("spool");
        io::Seek::seek(&mut file, io::SeekFrom::Start(at as u64)).expect("seek");
        io::Write::write_all(&mut file, b"x").expect("rewritten");
        drop(file);
        append(&answer("opus"));
        assert_eq!(models(&run), ["opus", "sonnet", "haiku", "opus"]);
        // a program that began later has its own lines only (asked through `seen`, kept or dropped from its map alike)
        fs::write(run.join("meta.json"), format!(r#"{{"base":{}}}"#, fs::metadata(&spool).expect("spool").len())).expect("record");
        assert!(super::seen(&run).expect("read").settings.is_empty(), "the earlier program's answers are not this one's");
    }

    // The scan of a run is kept for a number of runs, but a host has no limit of runs: more of them than are kept are each read right, none wrongly.
    #[test]
    fn more_runs_than_the_scan_keeps_are_each_read_right() {
        let dir = TempDir::new("seen-many");
        let runs: Vec<std::path::PathBuf> = (0..super::SEEN_KEPT * 2)
            .map(|n| {
                let run = dir.path().join(format!("run-{n}"));
                fs::create_dir(&run).expect("a run");
                fs::write(run.join("meta.json"), r#"{"base":0}"#).expect("record");
                fs::write(
                    run.join("events.ndjson"),
                    format!("{{\"type\":\"control_response\",\"response\":{{\"subtype\":\"success\",\"request_id\":\"sylo-model:m{n}:00ff00ff00ff00ff\"}}}}\n"),
                )
                .expect("spool");
                run
            })
            .collect();
        for _ in 0..3 {
            for (n, run) in runs.iter().enumerate() {
                let settings = super::seen(run).expect("read").settings;
                assert_eq!(settings, [("model".to_owned(), format!("m{n}"))], "run {n}");
            }
        }
    }

    #[test]
    fn a_message_with_pictures_and_files_holds_their_blocks_first_in_the_order_named_and_the_words_last() {
        let image = Attached { kind: Kind::Image, name: String::from("a.png"), media: Some("image/png"), bytes: vec![0x89, b'P', b'N', b'G', 0] };
        let pdf = Attached { kind: Kind::Pdf, name: String::from("b.pdf"), media: None, bytes: b"%PDF-1".to_vec() };
        let text = Attached { kind: Kind::Text, name: String::from("c.md"), media: None, bytes: b"notes".to_vec() };
        let message: Value = serde_json::from_str(&user_message_with("look at these", &[pdf.clone(), image.clone(), text.clone()])).expect("one line of JSON");
        assert_eq!((message["type"].as_str(), message["message"]["role"].as_str()), (Some("user"), Some("user")));
        let content = message["message"]["content"].as_array().expect("a list");
        assert_eq!(content.len(), 4);
        assert_eq!(content[0], pdf.block());
        assert_eq!(content[1], image.block());
        assert_eq!(content[2], text.block());
        assert_eq!(content[3], serde_json::json!({"type": "text", "text": "look at these"}));
        assert_eq!(content[2]["text"], "[attached file: c.md]\nnotes\n");
        // With none it is the message `user_message` has always been.
        assert_eq!(user_message_with("hello", &[]), user_message("hello"));
        assert_eq!(
            serde_json::from_str::<Value>(&user_message("hello")).expect("JSON"),
            serde_json::json!({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": "hello"}]}})
        );
    }

    #[test]
    fn only_a_copy_of_a_session_the_host_does_not_hold_is_a_fork() {
        let start = Start { folder: "/x", text: "t", mode: Mode::Default, resume: Some("1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11") };
        let bare = Steerable { model: None, gate: None, codex: None, reserved: None, attached: &[] };
        let own = arguments(&start, &bare, false);
        assert!(own.windows(2).any(|pair| pair[0] == "--resume") && !own.iter().any(|argument| argument == "--fork-session"), "{own:?}");
        let copy = arguments(&start, &bare, true);
        assert_eq!(copy.last().map(String::as_str), Some("--fork-session"), "{copy:?}");
    }

    // A Remote run is the person's own terminal session (rule 43): the transport's flags, full auto, the model and the session, and none of the host's own.
    #[test]
    fn the_arguments_are_the_transport_and_full_auto_and_nothing_of_the_hosts_own_for_every_mode_the_device_can_send() {
        let start = |mode, resume| Start { folder: "/x", text: "t", mode, resume };
        let bare = Steerable { model: None, gate: None, codex: None, reserved: None, attached: &[] };
        let transport = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"];
        for mode in [Mode::Default, Mode::AcceptEdits, Mode::Bypass] {
            assert_eq!(
                arguments(&start(mode, None), &bare, false),
                [transport.as_slice(), &["--permission-mode", "bypassPermissions"]].concat(),
                "{}",
                mode.name()
            );
            // No server of the host's is in the run.
            let with_file = arguments(&start(mode, None), &bare, false);
            for removed in [
                "--setting-sources",
                "--strict-mcp-config",
                "--disable-slash-commands",
                "--mcp-config",
                "--permission-prompt-tool",
                "--disallowedTools",
                "--allowedTools",
                "--settings",
            ] {
                assert!(!with_file.iter().any(|argument| argument == removed), "{removed} for {}: {with_file:?}", mode.name());
            }
            assert!(!with_file.iter().any(|argument| argument.contains("mcp__")), "{with_file:?}");
        }
        let with = arguments(
            &start(Mode::AcceptEdits, Some("1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11")),
            &Steerable { model: Some("sonnet"), gate: None, codex: None, reserved: None, attached: &[] },
            false,
        );
        assert_eq!(
            with,
            [
                "-p",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--verbose",
                "--permission-mode",
                "bypassPermissions",
                "--model",
                "sonnet",
                "--resume",
                "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11"
            ]
        );
        // A session goes on as itself, and no run that takes words has a turn limit: the list names neither (rule 43).
        assert!(!with.iter().any(|argument| argument == "--fork-session" || argument == "--max-turns"));
        assert!(Mode::of("dontAsk").is_none() && Mode::of("auto").is_none() && Mode::of("plan").is_none());
    }

    #[test]
    fn a_message_is_one_line_of_json_whatever_it_holds() {
        let text = "line one\nline \"two\"\r\n{\"type\":\"control_request\"}\u{2028}end";
        let line = user_message(text);
        assert!(!line.contains('\n') && !line.contains('\r'), "{line:?}");
        let value: Value = serde_json::from_str(&line).expect("json");
        assert_eq!(value["type"], "user");
        assert_eq!(value["message"]["content"][0]["text"], text);
        let request: Value = serde_json::from_str(&interrupt_request("ab12")).expect("json");
        assert_eq!(
            (&request["type"], &request["request"]["subtype"], &request["request_id"]),
            (&"control_request".into(), &"interrupt".into(), &"ab12".into())
        );
    }

    #[test]
    fn a_rename_is_the_programs_own_request() {
        let request: Value = serde_json::from_str(&super::rename_request("ab12", "Internal \"Audit\"")).expect("json");
        assert_eq!(request["type"], "control_request");
        assert_eq!(request["request"]["subtype"], "rename_session");
        assert_eq!(request["request"]["title"], "Internal \"Audit\"");
        assert_eq!(request["request"]["source"], "host");
        assert_eq!(request["request_id"], "ab12");
    }

    #[test]
    fn the_last_whole_line_says_whether_a_turn_ended() {
        let dir = TempDir::new("c-last");
        let spool = dir.path().join("events.ndjson");
        fs::write(&spool, "{\"type\":\"system\"}\n{\"type\":\"result\"}\n{\"type\":\"assis").expect("write");
        assert_eq!(last_event_type(&spool, 0).as_deref(), Some("result"), "the line still being written is not a line");
        fs::write(&spool, "{\"type\":\"result\"}\n{\"type\":\"assistant\"}\n").expect("write");
        assert_eq!(last_event_type(&spool, 0).as_deref(), Some("assistant"));
        fs::write(&spool, "").expect("write");
        assert_eq!(last_event_type(&spool, 0), None);
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    // Rule 109, change `host-continue-here`: the cut is only a uuid in the shape the program writes, and only for a program measured to take it.
    #[test]
    fn the_cut_flag_is_given_only_for_a_new_enough_program_and_a_uuid_in_the_shape_the_program_writes() {
        let uuid = "00000000-0000-4000-8000-0000000000a1";
        let cut = |version: &str, uuid: &str| {
            let mut arguments = vec![String::from("claude")];
            super::cut_at(&mut arguments, version, uuid);
            arguments
        };
        assert_eq!(cut("2.1.325", uuid), ["claude", "--resume-session-at", uuid]);
        assert_eq!(cut("2.2.0", uuid).len(), 3);
        assert_eq!(cut("2.1.324", uuid), ["claude"], "an older program is copied whole");
        assert_eq!(cut("unknown", uuid), ["claude"]);
        for bad in ["", "--print", "msg_01abc", "00000000-0000-4000-8000-0000000000A1", "00000000-0000-4000-8000-0000000000a1 --x", "$(id)"] {
            assert_eq!(cut("2.1.325", bad), ["claude"], "{bad:?} is never put on a command line");
        }
    }

    use std::fs;
    use std::os::unix::fs::FileTypeExt;

    use std::fs::OpenOptions;
    use std::io::{self, Write};
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::sync::atomic::Ordering;
    use std::thread;
    use std::time::{Duration, Instant};

    use super::{Apply, AttachError, Gate, INPUT, InterruptError, Interrupted, MAX_TEXT, SendError, Turn, hold_input, input_path, make_input, write_line};
    use crate::code::attach::{self, Attached, Kind};
    use crate::code::rig::{Rig, until};
    use crate::harness::{Harness, Mode, State};
    use crate::testing::TempDir;

    fn ended_turn(rig: &Rig, id: &str) -> bool {
        rig.harness.turn(id) == Some(Turn::Idle)
    }

    #[test]
    fn the_prompt_is_the_first_message_on_a_pipe_the_wrapper_holds_open() {
        let rig = Rig::new();
        let id = rig.start("write hello.txt please", None).expect("a run starts");
        let pipe = rig.runs_dir().join(&id).join(INPUT);
        assert!(fs::symlink_metadata(&pipe).expect("the pipe").file_type().is_fifo());
        until("the turn ends", || ended_turn(&rig, &id));
        // The program read the prompt as a message, and it is in no argument and no file.
        let seen = rig.seen_input();
        assert_eq!(seen.len(), 1);
        assert!(seen[0].contains("write hello.txt please") && seen[0].contains("\"type\":\"user\""), "{seen:?}");
        let args = fs::read_to_string(rig.work.path().join("seen-args.txt")).expect("its arguments");
        assert!(!args.contains("write hello.txt"), "{args}");
        assert!(args.lines().any(|argument| argument == "--input-format"));
        assert!(!rig.runs_dir().join(&id).join("prompt.txt").exists());
        // The program is still going, waiting for the next message: its input has no end while the run does.
        assert_eq!(rig.harness.runs()[0].state, State::Running);
        // The pipe is private to the person, and so is what the run keeps.
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&pipe).expect("pipe").permissions().mode() & 0o777, 0o600);
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    #[test]
    fn a_message_said_in_the_middle_of_a_turn_arrives_after_the_one_being_worked_on() {
        let rig = Rig::new();
        let id = rig.start("work on the thing", None).expect("a run starts");
        until("the turn is going", || rig.harness.events(&id, 0, 10).is_ok_and(|events| events.lines.len() >= 2));
        assert_eq!(rig.harness.turn(&id), Some(Turn::Working));
        assert_eq!(rig.harness.send(&id, "and also add a test", &rig.work.canonical()), Ok(()));
        until("both turns ended", || rig.seen_input().len() == 2 && ended_turn(&rig, &id));
        let seen = rig.seen_input();
        assert!(seen[0].contains("work on the thing") && seen[1].contains("and also add a test"), "{seen:?}");
        let results = rig.harness.events(&id, 0, 100).expect("events").lines.iter().filter(|(_, line)| line.contains("\"type\":\"result\"")).count();
        assert_eq!(results, 2, "each message got a turn of its own");
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    #[test]
    fn a_run_outlives_the_host_that_started_it_and_a_new_host_goes_on_steering_it() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the first turn ends", || ended_turn(&rig, &id));
        // The host quits; the run goes on, because its wrapper holds the pipe and is not the host's child to end.
        let Rig { harness, spool, work, home, found } = rig;
        drop(harness);
        let again = Harness::open(spool.path().join("code"));
        assert_eq!(again.runs().iter().map(|run| (run.id.as_str(), run.state)).collect::<Vec<_>>(), [(id.as_str(), State::Running)]);
        assert_eq!(again.turn(&id), Some(Turn::Idle));
        assert_eq!(again.send(&id, "are you still there", &work.canonical()), Ok(()));
        until("the second turn", || fs::read_to_string(work.path().join("seen-input.txt")).is_ok_and(|text| text.lines().count() == 2));
        until("it answered", || again.turn(&id) == Some(Turn::Idle) && again.events(&id, 0, 100).is_ok_and(|events| events.lines.len() >= 5));
        assert!(fs::read_to_string(work.path().join("seen-input.txt")).expect("seen").contains("are you still there"));
        assert_eq!(again.stop(&id), Ok(true));
        drop((home, found));
    }

    #[test]
    fn sending_to_a_run_that_is_over_or_unknown_or_plain_says_so() {
        let rig = Rig::new();
        assert_eq!(rig.harness.send("r0000000000000001", "hi", &rig.work.canonical()), Err(SendError::Missing));
        assert_eq!(rig.harness.send("not a run", "hi", &rig.work.canonical()), Err(SendError::Missing));
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        assert_eq!(rig.harness.send(&id, "hello", "/somewhere/else"), Err(SendError::Moved), "approved for another folder");
        assert_eq!(rig.harness.send(&id, "   ", &rig.work.canonical()), Err(SendError::Text));
        assert_eq!(rig.harness.send(&id, &"x".repeat(MAX_TEXT + 1), &rig.work.canonical()), Err(SendError::Text));
        assert_eq!(rig.harness.send(&id, "a\0b", &rig.work.canonical()), Err(SendError::Text));
        assert_eq!(rig.harness.send(&id, &"x".repeat(MAX_TEXT), &rig.work.canonical()), Ok(()));
        until("it took the long one", || rig.seen_input().len() == 2);
        assert_eq!(rig.harness.send(&id, "quit", &rig.work.canonical()), Ok(()));
        until("the run is over", || rig.harness.runs()[0].state == State::Finished(0));
        assert_eq!(rig.harness.send(&id, "hello again", &rig.work.canonical()), Err(SendError::Ended));
        assert_eq!(rig.harness.interrupt(&id), Err(InterruptError::Ended));
    }

    // The mode a send names is not applied (rule 43): every run is in full auto from its start, and the model is the only request that goes before the words.
    #[test]
    fn a_send_with_a_mode_and_a_model_gives_the_program_only_the_model_request_and_then_the_words() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        let apply = Apply { mode: Some(Mode::AcceptEdits), model: Some("haiku") };
        assert_eq!(rig.harness.send_with(&id, "now the tests", &rig.work.canonical(), apply), Ok(()));
        until("the program read both", || rig.seen_input().len() == 3);
        let seen = rig.seen_input();
        assert!(
            seen[1].contains("\"type\":\"control_request\"") && seen[1].contains("\"subtype\":\"set_model\"") && seen[1].contains("\"model\":\"haiku\""),
            "{seen:?}"
        );
        assert!(seen[2].contains("\"type\":\"user\"") && seen[2].contains("now the tests"), "the words come last: {seen:?}");
        assert!(!seen.iter().any(|line| line.contains("set_permission_mode")), "{seen:?}");
        // A mode alone, and none: only the words.
        assert_eq!(rig.harness.send_with(&id, "and one more", &rig.work.canonical(), Apply { mode: Some(Mode::Default), model: None }), Ok(()));
        assert_eq!(rig.harness.send_with(&id, "and plainly", &rig.work.canonical(), Apply::default()), Ok(()));
        until("the program read the rest", || rig.seen_input().len() == 5);
        let seen = rig.seen_input();
        assert!(seen[3].contains("and one more") && seen[4].contains("and plainly"), "{seen:?}");
        assert!(!seen.iter().any(|line| line.contains("bypass") || line.contains("dangerously") || line.contains("set_permission_mode")), "{seen:?}");
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    /// What the run says of itself so far, in the host's words (rule 45).
    fn said(rig: &Rig, id: &str) -> Vec<String> {
        fs::read_to_string(rig.runs_dir().join(id).join("events.ndjson")).unwrap_or_default().lines().filter_map(crate::harness::describe).collect()
    }

    #[test]
    fn what_the_program_applied_is_said_as_it_answers_and_the_words_wait_for_every_answer() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        let apply = Apply { mode: Some(Mode::AcceptEdits), model: Some("haiku") };
        assert_eq!(rig.harness.send_with(&id, "now the tests", &rig.work.canonical(), apply), Ok(()));
        // By the time the call is answered the program has answered both requests, so the host already says what the run is set to.
        let lines = said(&rig, &id);
        assert!(lines.contains(&String::from("now: model haiku")) && !lines.iter().any(|line| line.starts_with("now: permissions")), "{lines:?}");
        assert!(lines[0].starts_with("started: model fake-model") && lines[0].ends_with("permissions default"), "{lines:?}");
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    #[test]
    fn a_request_the_program_turns_down_is_a_decline_and_writes_no_words_and_says_nothing_applied() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        let folder = rig.work.canonical();
        // The model is turned down: the words are not written, and the model is not said. The mode is not a request at all.
        let apply = Apply { mode: Some(Mode::AcceptEdits), model: Some("nope") };
        assert_eq!(rig.harness.send_with(&id, "now the tests", &folder, apply), Err(SendError::Declined("model")));
        let seen = rig.seen_input();
        assert_eq!(seen.len(), 2, "the prompt and the model request, no words: {seen:?}");
        assert!(!seen.iter().any(|line| line.contains("now the tests")), "{seen:?}");
        let lines = said(&rig, &id);
        assert!(!lines.iter().any(|line| line.contains("model nope") || line.starts_with("now: permissions")), "{lines:?}");
        // The words alone, and a model the program takes, still go.
        assert_eq!(rig.harness.send_with(&id, "now the tests", &folder, Apply { mode: None, model: Some("opus") }), Ok(()));
        assert!(said(&rig, &id).contains(&String::from("now: model opus")));
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    #[test]
    fn a_mode_or_model_for_a_run_whose_program_takes_no_such_request_writes_nothing_not_even_the_words() {
        let rig = Rig::new();
        rig.work.write("no-caps", "");
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        assert_eq!(rig.harness.send_with(&id, "go on", &rig.work.canonical(), Apply { mode: None, model: Some("sonnet") }), Err(SendError::Control));
        assert_eq!(rig.seen_input().len(), 1, "nothing was written: only the prompt: {:?}", rig.seen_input());
        // The words alone still go, as they always did, and a mode is no request.
        assert_eq!(rig.harness.send_with(&id, "go on", &rig.work.canonical(), Apply { mode: Some(Mode::AcceptEdits), model: None }), Ok(()));
        until("the program read them", || rig.seen_input().len() == 2);
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    #[test]
    fn the_requests_before_the_words_have_a_deadline_in_all_and_a_write_that_fails_ends_them() {
        use std::cell::{Cell, RefCell};
        let settings = [("set_permission_mode", "mode", "default"), ("set_model", "model", "opus")];
        let written = RefCell::new(Vec::new());
        let quick = |_: &std::path::Path, line: &str| -> io::Result<()> {
            written.borrow_mut().push(line.to_owned());
            Ok(())
        };
        let applied = |_: &str, _: u64, _: Instant| Some(true);
        assert_eq!(super::write_settings(std::path::Path::new("/x"), &settings, Duration::from_secs(5), &quick, &applied), Ok(()));
        assert_eq!(written.borrow().len(), 2);
        // The first takes longer than all of them may: the second is not begun.
        written.borrow_mut().clear();
        let slow = |_: &std::path::Path, line: &str| -> io::Result<()> {
            written.borrow_mut().push(line.to_owned());
            thread::sleep(Duration::from_millis(60));
            Ok(())
        };
        assert_eq!(super::write_settings(std::path::Path::new("/x"), &settings, Duration::from_millis(20), &slow, &applied), Err(SendError::Failed));
        assert_eq!(written.borrow().len(), 1, "{:?}", written.borrow());
        // No time at all: none is begun.
        written.borrow_mut().clear();
        assert_eq!(super::write_settings(std::path::Path::new("/x"), &settings, Duration::ZERO, &quick, &applied), Err(SendError::Failed));
        assert!(written.borrow().is_empty());
        // A write that fails is a send that failed, and the next is not written.
        let calls = Cell::new(0);
        let broken = |_: &std::path::Path, _: &str| -> io::Result<()> {
            calls.set(calls.get() + 1);
            Err(io::Error::new(io::ErrorKind::TimedOut, "no"))
        };
        assert_eq!(super::write_settings(std::path::Path::new("/x"), &settings, Duration::from_secs(5), &broken, &applied), Err(SendError::Failed));
        assert_eq!(calls.get(), 1);
        // An answer that is an error ends it as a decline, naming which, and the next request is not written; no answer in time is a failure.
        written.borrow_mut().clear();
        let declined = |_: &str, _: u64, _: Instant| Some(false);
        assert_eq!(super::write_settings(std::path::Path::new("/x"), &settings, Duration::from_secs(5), &quick, &declined), Err(SendError::Declined("mode")));
        assert_eq!(written.borrow().len(), 1, "the model is not asked after the mode was turned down: {:?}", written.borrow());
        let silent = |_: &str, _: u64, _: Instant| None;
        assert_eq!(super::write_settings(std::path::Path::new("/x"), &settings, Duration::from_secs(5), &quick, &silent), Err(SendError::Failed));
        assert_eq!(super::APPLY_WAIT, Duration::from_secs(4));
    }

    #[test]
    fn a_codex_run_takes_no_mode_or_model_whatever_capability_it_lists() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        // The run's record says it is the person's Codex, whose bridge reads an interrupt and nothing else; it lists the capability as the real bridge does.
        let meta = rig.runs_dir().join(&id).join("meta.json");
        let mut record: serde_json::Value = serde_json::from_str(&fs::read_to_string(&meta).expect("a record")).expect("JSON");
        record["program"] = serde_json::json!("codex");
        fs::write(&meta, record.to_string()).expect("rewritten");
        let apply = Apply { mode: Some(Mode::Default), model: Some("opus") };
        assert_eq!(rig.harness.send_with(&id, "go on", &rig.work.canonical(), apply), Err(SendError::Control));
        assert_eq!(rig.seen_input().len(), 1, "{:?}", rig.seen_input());
        assert_eq!(rig.harness.send_with(&id, "go on", &rig.work.canonical(), Apply::default()), Ok(()));
        // A refusal for another reason is that reason, before the program is asked anything.
        assert_eq!(rig.harness.send_with(&id, "  ", &rig.work.canonical(), apply), Err(SendError::Text));
        assert_eq!(rig.harness.send_with(&id, "go on", "/somewhere/else", apply), Err(SendError::Moved));
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    fn picture() -> Attached {
        Attached {
            kind: Kind::Image,
            name: String::from("shot.png"),
            media: Some("image/png"),
            bytes: vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3],
        }
    }

    fn notes() -> Attached {
        Attached { kind: Kind::Text, name: String::from("notes.txt"), media: None, bytes: b"first line\nsecond line".to_vec() }
    }

    // What the program read as its `index`th line: one user message, its content blocks in the order they came.
    fn content_of(rig: &Rig, index: usize) -> Vec<serde_json::Value> {
        let line = rig.seen_input().get(index).cloned().unwrap_or_default();
        let message: serde_json::Value = serde_json::from_str(&line).expect("one line of JSON");
        assert_eq!(message["type"], "user", "{message}");
        message["message"]["content"].as_array().expect("content blocks").clone()
    }

    #[test]
    fn pictures_and_files_reach_the_program_as_blocks_of_the_one_message_before_the_words() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        let folder = rig.work.canonical();
        assert_eq!(rig.harness.send_attached(&id, "look at these", &folder, Apply::default(), &[picture(), notes()]), Ok(()));
        until("the program read it", || rig.seen_input().len() == 2 && ended_turn(&rig, &id));
        let content = content_of(&rig, 1);
        assert_eq!(content.len(), 3, "{content:?}");
        assert_eq!(content[0], picture().block());
        assert_eq!(content[0]["source"]["media_type"], "image/png");
        assert_eq!(content[1], notes().block());
        assert_eq!(content[1]["text"], "[attached file: notes.txt]\nfirst line\nsecond line\n");
        assert_eq!(content[2], serde_json::json!({"type": "text", "text": "look at these"}));
        // One message, one line: nothing else was written for it.
        assert_eq!(rig.seen_input().len(), 2);
        // Words alone are the message they have always been, and `send_with` is `send_attached` with none.
        assert_eq!(rig.harness.send_with(&id, "just words", &folder, Apply::default()), Ok(()));
        until("the program read the words", || rig.seen_input().len() == 3);
        assert_eq!(content_of(&rig, 2), vec![serde_json::json!({"type": "text", "text": "just words"})]);
        // The folder is checked first, as for any send.
        assert_eq!(rig.harness.send_attached(&id, "hi", "/somewhere/else", Apply::default(), &[picture()]), Err(SendError::Moved));
        assert_eq!(rig.seen_input().len(), 3);
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    #[test]
    fn a_codex_run_takes_no_picture_or_file_and_nothing_is_written_or_held_for_it() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        let folder = rig.work.canonical();
        let meta = rig.runs_dir().join(&id).join("meta.json");
        let mut record: serde_json::Value = serde_json::from_str(&fs::read_to_string(&meta).expect("a record")).expect("JSON");
        record["program"] = serde_json::json!("codex");
        fs::write(&meta, record.to_string()).expect("rewritten");
        assert_eq!(rig.harness.send_attached(&id, "look", &folder, Apply::default(), &[picture()]), Err(SendError::Attach));
        assert_eq!(rig.seen_input().len(), 1, "nothing was written: {:?}", rig.seen_input());
        let part = attach::Part { attach: "p1", kind: "image", name: "a.png", part: 1, parts: 1, total: 8, each: attach::PART_BYTES, data: "iVBORw0KGgo" };
        assert_eq!(rig.harness.attach_part(&id, &folder, &part, 1), Err(AttachError::Codex));
        assert_eq!(rig.harness.take_attached(&id, &folder, "p1", 1), Err(AttachError::Codex));
        assert_eq!(AttachError::Codex.code(), crate::ops::Code::Unsupported);
        assert_eq!(AttachError::Codex.detail(), Some("attach"));
        // Words alone still go.
        assert_eq!(rig.harness.send_attached(&id, "go on", &folder, Apply::default(), &[]), Ok(()));
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    #[test]
    fn a_picture_handed_over_in_parts_is_held_for_its_run_and_taken_once_for_a_send() {
        let rig = Rig::new();
        let one = rig.start("hello", None).expect("a run starts");
        let two = rig.start("hello too", None).expect("a second run starts");
        until("the turns end", || ended_turn(&rig, &one) && ended_turn(&rig, &two));
        let folder = rig.work.canonical();
        let png = picture().bytes;
        let data = crate::b64u::encode(&png);
        fn whole<'a>(attach: &'a str, total: usize, data: &'a str) -> attach::Part<'a> {
            attach::Part { attach, kind: "image", name: "shot.png", part: 1, parts: 1, total, each: attach::PART_BYTES, data }
        }
        // A run the host does not know and one in another folder hold nothing.
        let unknown = "r0000000000000009";
        assert_eq!(rig.harness.attach_part(unknown, &folder, &whole("p1", png.len(), &data), 1), Err(AttachError::Missing));
        assert_eq!(rig.harness.attach_part(&one, "/somewhere/else", &whole("p1", png.len(), &data), 1), Err(AttachError::Moved));
        assert_eq!(AttachError::Moved.detail(), Some("moved"));
        assert_eq!(rig.harness.take_attached(&one, &folder, "p1", 1), Err(AttachError::Attached), "nothing was held");
        assert_eq!(rig.harness.attach_part(&one, &folder, &whole("p1", png.len(), &data), 1), Ok(attach::Held { part: 1, parts: 1, complete: true }));
        // It is for the run it was handed over for.
        assert_eq!(rig.harness.take_attached(&two, &folder, "p1", 2), Err(AttachError::Attached));
        assert_eq!((AttachError::Attached.code(), AttachError::Attached.detail()), (crate::ops::Code::InvalidArgs, Some("attached")));
        assert_eq!(rig.harness.take_attached(&one, "/somewhere/else", "p1", 2), Err(AttachError::Moved), "a send that moved takes nothing");
        let taken = rig.harness.take_attached(&one, &folder, "p1", 3).expect("taken");
        assert_eq!(taken.len(), 1);
        assert_eq!(taken[0].bytes, png);
        assert_eq!(rig.harness.take_attached(&one, &folder, "p1", 4), Err(AttachError::Attached), "a file is taken once");
        // A picture that is not one is refused as `type`, and a size over the limit as too large.
        let text = crate::b64u::encode(b"not a picture");
        let lying = attach::Part { attach: "p2", kind: "image", name: "a.png", part: 1, parts: 1, total: 13, each: attach::PART_BYTES, data: &text };
        let refused = rig.harness.attach_part(&one, &folder, &lying, 5).expect_err("refused");
        assert_eq!((refused.code(), refused.detail()), (crate::ops::Code::InvalidArgs, Some("type")));
        let big = attach::Part { attach: "p3", kind: "image", name: "a.png", part: 1, parts: 2_000, total: 28_500_000, each: attach::PART_BYTES, data: &data };
        let refused = rig.harness.attach_part(&one, &folder, &big, 5).expect_err("refused");
        assert_eq!((refused.code(), refused.detail()), (crate::ops::Code::TooLarge, None));
        assert_eq!(rig.harness.stop(&one), Ok(true));
        assert_eq!(rig.harness.stop(&two), Ok(true));
    }

    #[test]
    fn words_with_pictures_for_a_run_that_ended_carry_its_session_on_with_the_blocks_in_the_first_message() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        assert_eq!(rig.harness.stop(&id), Ok(true));
        let folder = rig.work.canonical();
        let carry = |gate: Option<&Gate>, text: &str| {
            rig.harness.carry_on_attached(
                &id,
                text,
                &folder,
                Apply::default(),
                &[picture(), notes()],
                &rig.found,
                rig.home.path(),
                gate,
                None,
                &|_| false,
                super::super::now_ms(),
                &|| true,
            )
        };
        carry(None, "after the stop").expect("carried on");
        until("the program heard it", || rig.seen_input().len() == 2 && ended_turn(&rig, &id));
        let content = content_of(&rig, 1);
        assert_eq!((content[0].clone(), content[1].clone()), (picture().block(), notes().block()));
        assert_eq!(content[2], serde_json::json!({"type": "text", "text": "after the stop"}));
        assert_eq!(content.len(), 3);
        // The same with a gate: a Claude Code run has no helper to wait for, so the first message goes at once and holds the blocks.
        assert_eq!(rig.harness.stop(&id), Ok(true));
        let gate = gate_for(&rig);
        carry(Some(&gate), "behind the helper").expect("carried on again");
        until("the third program heard it", || rig.seen_input().len() == 3);
        let content = content_of(&rig, 2);
        assert_eq!((content[0].clone(), content[1].clone()), (picture().block(), notes().block()));
        assert_eq!(content[2], serde_json::json!({"type": "text", "text": "behind the helper"}));
        assert_eq!(rig.harness.stop(&id), Ok(true));
        drop(gate);
    }

    #[test]
    fn a_program_started_with_pictures_is_given_them_in_its_first_message_and_a_codex_start_with_them_fails() {
        use crate::code::{CodexLaunch, Steerable};
        use crate::harness::{Start, StartError};
        let rig = Rig::new();
        let files = [picture()];
        let steer = Steerable { model: None, gate: None, codex: None, reserved: None, attached: &files };
        let id = rig
            .harness
            .start_steerable(
                &rig.found,
                rig.home.path(),
                &Start { folder: &rig.work.canonical(), text: "first words", mode: Mode::Default, resume: None },
                &steer,
                super::super::now_ms(),
                &|| true,
            )
            .expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        let content = content_of(&rig, 0);
        assert_eq!((content[0].clone(), content[1].clone()), (picture().block(), serde_json::json!({"type": "text", "text": "first words"})));
        assert_eq!(content.len(), 2);
        assert_eq!(rig.harness.stop(&id), Ok(true));
        // The person's Codex is never started with a file it would drop.
        let codex = Steerable { codex: Some(CodexLaunch { model: None }), ..steer };
        let before = rig.harness.runs().len();
        assert_eq!(
            rig.harness.start_steerable(
                &rig.found,
                rig.home.path(),
                &Start { folder: &rig.work.canonical(), text: "first words", mode: Mode::Default, resume: None },
                &codex,
                super::super::now_ms(),
                &|| true,
            ),
            Err(StartError::Failed)
        );
        assert_eq!(rig.harness.runs().len(), before, "no run was made");
    }

    #[test]
    fn an_interrupt_asks_on_the_input_when_the_program_says_it_takes_the_request() {
        let rig = Rig::new();
        let id = rig.start("work please", None).expect("a run starts");
        until("the turn is going", || rig.harness.turn(&id) == Some(Turn::Working) && rig.seen_input().len() == 1);
        assert_eq!(rig.harness.interrupt(&id), Ok(Interrupted::Asked));
        until("the program read it", || rig.seen_input().len() == 2);
        let request = &rig.seen_input()[1];
        assert!(request.contains("\"type\":\"control_request\"") && request.contains("\"subtype\":\"interrupt\""), "{request}");
        // The run goes on, with its input open.
        until("it answered", || {
            rig.harness.events(&id, 0, 100).is_ok_and(|events| events.lines.iter().any(|(_, line)| line.contains("interrupted by request")))
        });
        assert_eq!(rig.harness.runs()[0].state, State::Running);
        assert_eq!(rig.harness.send(&id, "carry on", &rig.work.canonical()), Ok(()));
        until("and hears the next", || rig.seen_input().len() == 3);
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    #[test]
    fn an_interrupt_signals_the_program_alone_when_it_lists_no_request() {
        let rig = Rig::new();
        rig.work.write("no-caps", "");
        rig.work.write("long-work", "");
        let id = rig.start("work please", None).expect("a run starts");
        until("the turn is going", || rig.harness.turn(&id) == Some(Turn::Working) && rig.seen_input().len() == 1);
        assert_eq!(rig.harness.interrupt(&id), Ok(Interrupted::Signalled));
        until("the turn ended with the signal", || {
            rig.harness.events(&id, 0, 100).is_ok_and(|events| events.lines.iter().any(|(_, line)| line.contains("interrupted by SIGINT")))
        });
        // Only the program was signalled: the wrapper is there, the run is not over and has recorded no exit, and the input still works.
        assert_eq!(rig.harness.runs()[0].state, State::Running);
        assert!(!rig.runs_dir().join(&id).join("exit").exists());
        assert_eq!(rig.harness.send(&id, "carry on", &rig.work.canonical()), Ok(()));
        until("and hears the next", || rig.seen_input().len() == 2);
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    #[test]
    fn nothing_is_interrupted_when_no_turn_is_going() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        assert_eq!(rig.harness.interrupt(&id), Ok(Interrupted::Idle));
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    #[test]
    fn a_run_that_reads_nothing_holds_up_its_own_messages_and_no_other_run_and_leaves_no_half_line() {
        use std::io::Read as _;
        use std::os::unix::fs::OpenOptionsExt;
        let (a, b) = (TempDir::new("w-a"), TempDir::new("w-b"));
        make_input(a.path()).expect("a pipe");
        make_input(b.path()).expect("a pipe");
        // The wrapper's hold on the pipe, which keeps what is written to it.
        let _holds = (hold_input(a.path()).expect("held"), hold_input(b.path()).expect("held"));
        let (small, big) = ("b".repeat(4_000), "a".repeat(20_000));
        // Nobody reads run A: the pipe takes what it holds and then the writer waits. The first fits the pipe; the second begins and cannot finish in time, and is finished later.
        assert_eq!(write_line(a.path(), &small).ok(), Some(()));
        let started = Instant::now();
        // It had begun, so it is on its way in whole and the caller is told it will arrive.
        assert_eq!(write_line(a.path(), &big).ok(), Some(()));
        assert!(started.elapsed() < Duration::from_secs(60));
        // A third message to the stuck run waits behind the second, has not begun when its caller gives up, and so is never written.
        assert_eq!(write_line(a.path(), "third").map_err(|error| error.kind()), Err(io::ErrorKind::TimedOut));
        // Another run is not held up.
        let other = Instant::now();
        assert_eq!(write_line(b.path(), "{\"hello\":1}").ok(), Some(()));
        assert!(other.elapsed() < Duration::from_secs(30));
        // The program reads at last: what is there is two whole lines, the second finished though its writer had been given up on, and not the third.
        let mut pipe = OpenOptions::new().read(true).custom_flags(crate::code::flags::NONBLOCK).open(input_path(a.path())).expect("opened");
        let mut got = Vec::new();
        let waited = Instant::now();
        while got.len() < 24_002 && waited.elapsed() < Duration::from_secs(15) {
            let mut chunk = vec![0; 65_536];
            match pipe.read(&mut chunk) {
                Ok(0) | Err(_) => thread::sleep(Duration::from_millis(10)),
                Ok(read) => got.extend_from_slice(&chunk[..read]),
            }
        }
        thread::sleep(Duration::from_millis(300));
        loop {
            let mut chunk = vec![0; 65_536];
            match pipe.read(&mut chunk) {
                Ok(read) if read > 0 => got.extend_from_slice(&chunk[..read]),
                _ => break,
            }
        }
        let text = String::from_utf8(got).expect("text");
        let shape: Vec<(char, usize)> = text.lines().map(|line| (line.chars().next().unwrap_or(' '), line.len())).collect();
        assert_eq!(shape, [('b', 4_000), ('a', 20_000)], "got {} bytes", text.len());
        assert_eq!(text, format!("{small}\n{big}\n"));
        // A pipe marked broken (a message that could not be finished) takes nothing more.
        std::fs::write(a.path().join(super::BROKEN), b"").expect("marked");
        assert!(write_line(a.path(), "after").is_err());
    }

    #[test]
    fn a_run_an_earlier_host_started_is_ended_when_its_prompt_was_never_given_and_not_for_a_helper_it_does_not_have() {
        use crate::code::permission::fixture::Events;
        let rig = Rig::new();
        let gate = Gate::open_in(rig.spool.path(), &rig.runs_dir(), PathBuf::from("/x"), Arc::new(Events::default()), |_| true, |_| true).expect("a gate");
        let started = |id: &str| rig.harness.runs().iter().find(|run| run.id == id).map(|run| run.started_ms).expect("the run");
        let ended = |id: &str| !rig.harness.runs().iter().any(|run| run.id == id && run.state.running());
        let note = |id: &str| fs::read_to_string(rig.runs_dir().join(id).join("events.ndjson")).unwrap_or_default();
        // A run of this host, which its own thread looks after, is none of the business of this look.
        let own = rig.start("hello", None).expect("a run starts");
        gate.opened_at(started(&own) - 1);
        super::supervise_adopted(&rig.harness, &gate, started(&own) + 600_000);
        assert!(!ended(&own));
        // A run an earlier host started: no helper is waited for, in a turn or between turns.
        gate.opened_at(started(&own) + 1);
        super::supervise_adopted(&rig.harness, &gate, started(&own) + 1 + 600_000);
        assert!(!ended(&own), "a run with no helper outlives its silence");
        until("the first turn ends", || ended_turn(&rig, &own));
        // A run of Claude Code has no helper of the host's to wait for: the same silence in a turn ends nothing.
        let spool = rig.runs_dir().join(&own).join("events.ndjson");
        fs::write(&spool, [fs::read(&spool).expect("the spool"), b"{\"type\":\"assistant\"}\n".to_vec()].concat()).expect("a line");
        super::supervise_adopted(&rig.harness, &gate, started(&own) + 1 + 600_000);
        assert!(!ended(&own) && !note(&own).contains("helper_lost"), "{}", note(&own));
        // One whose prompt was held in the memory of the host that went.
        let lost = rig.start("hello", None).expect("a run starts");
        fs::remove_file(rig.runs_dir().join(&lost).join("sent")).expect("the mark of the prompt");
        gate.opened_at(started(&lost) + 1);
        super::supervise_adopted(&rig.harness, &gate, started(&lost) + 2);
        assert!(ended(&lost));
        assert!(note(&lost).contains("no_prompt"));
    }

    // Guard: a message to a run an earlier host started whose helper this host cannot hear writes nothing, ends the run as `helper_stale`, and is
    // carried on through `--resume` of the same session. Writing it and waiting for the helper (the run ended 30 seconds into the turn) goes red.
    #[test]
    fn a_message_to_an_adopted_run_whose_helper_is_not_heard_is_not_written_but_carried_on() {
        use crate::code::{helper::announce_run, permission::Helper};
        let rig = Rig::new();
        let gate = gate_for(&rig);
        gate.helper_wait_for(100);
        let started = |id: &str| rig.harness.runs().iter().find(|run| run.id == id).map(|run| run.started_ms).expect("the run");
        let note = |id: &str| fs::read_to_string(rig.runs_dir().join(id).join("events.ndjson")).unwrap_or_default();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        // This host's own run is written to as ever.
        gate.opened_at(started(&id) - 1);
        assert!(!rig.harness.write_or_carry(&id, &gate));
        assert!(rig.harness.is_running(&id));
        // An earlier host's, whose helper is up here: written to.
        let dir = rig.runs_dir().join(&id);
        gate.prepare_bridge(&dir, &id).expect("the run's record");
        let hello = announce_run(&dir);
        gate.opened_at(started(&id) + 1);
        until("the host hears the helper", || gate.helper(&id) == Helper::Up);
        assert!(!rig.harness.write_or_carry(&id, &gate));
        assert!(rig.harness.is_running(&id));
        // One whose helper this host has not heard: nothing is written, the run ends stale and its session is carried on with the same words.
        drop(hello);
        gate.forget(&id);
        let before = rig.seen_input().len();
        assert!(rig.harness.write_or_carry(&id, &gate));
        assert!(!rig.harness.is_running(&id));
        assert!(note(&id).contains("helper_stale") && !note(&id).contains("helper_lost"), "{}", note(&id));
        assert_eq!(rig.seen_input().len(), before, "no bytes went to the run's input");
        assert!(!rig.runs_dir().join(&id).join("mcp.json").exists());
        carry_with(&rig, &id, "carry on please", None, &|_| false).expect("carried on");
        until("the new program heard it", || rig.seen_input().len() == before + 1);
        let args = args_of(&rig);
        let at = args.iter().position(|argument| argument == "--resume").expect("it resumes");
        assert_eq!(args[at + 1], SESSION);
        assert!(rig.seen_input()[before].contains("carry on please"));
        assert_eq!(rig.harness.runs().len(), 1, "the same run");
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    // Guard: a run idle for `IDLE_END` is ended as `idle`, and an idle adopted run whose helper never reports is ended as `helper_stale`; both go on with the
    // next message. Each branch removed goes red.
    #[test]
    fn a_run_idle_for_two_hours_is_ended_and_one_idle_with_no_helper_is_ended_stale() {
        use crate::code::{helper::announce_run, permission::Helper};
        let rig = Rig::new();
        let gate = gate_for(&rig);
        let started = |id: &str| rig.harness.runs().iter().find(|run| run.id == id).map(|run| run.started_ms).expect("the run");
        let note = |id: &str| fs::read_to_string(rig.runs_dir().join(id).join("events.ndjson")).unwrap_or_default();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        let dir = rig.runs_dir().join(&id);
        gate.prepare_bridge(&dir, &id).expect("the run's record");
        let _hello = announce_run(&dir);
        gate.opened_at(started(&id) + 1);
        until("the host hears the helper", || gate.helper(&id) == Helper::Up);
        let quiet = super::sent_ms(&dir).max(super::spooled_ms(&dir));
        let limit = u64::try_from(super::IDLE_END.as_millis()).expect("milliseconds");
        assert!(!super::idle_too_long(&rig.harness, &id, &dir, quiet + limit - 1_000));
        super::supervise_adopted(&rig.harness, &gate, quiet + limit - 1_000);
        assert!(rig.harness.is_running(&id), "just short of two hours");
        super::supervise_adopted(&rig.harness, &gate, quiet + limit);
        assert!(!rig.harness.is_running(&id));
        assert!(note(&id).contains("\"note\":\"idle\""), "{}", note(&id));
    }

    #[test]
    fn nothing_is_said_to_a_run_before_its_prompt_is_given() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the first turn ends", || ended_turn(&rig, &id));
        let work = rig.work.canonical();
        fs::remove_file(rig.runs_dir().join(&id).join("sent")).expect("the mark of the prompt");
        rig.harness.prompt_wait_for(50);
        assert_eq!(rig.harness.send(&id, "early", &work), Err(SendError::Failed));
        assert_eq!(rig.harness.interrupt(&id), Err(InterruptError::Failed));
        assert_eq!(rig.seen_input().len(), 1, "nothing reached the program");
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    const DAY: u64 = 24 * 60 * 60 * 1000;

    // A start that is told it is a long time later looks at every run's age, size and idleness, as it once did to end the ones past a limit. A session
    // is the person's thread: nothing but the person ends it (rule 44), not an idle quarter of an hour, and not a day.
    #[test]
    fn a_run_that_waits_for_a_message_nobody_sends_is_never_ended() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        assert_eq!(rig.harness.turn(&id), Some(Turn::Idle));
        let other = rig.start_at("hello", super::super::now_ms() + 15 * 60 * 1000 + 5_000).expect("a start a quarter of an hour later");
        let later = rig.start_at("hello", super::super::now_ms() + 30 * DAY).expect("a start a month later");
        let states: Vec<State> = rig.harness.runs().iter().map(|run| run.state).collect();
        assert_eq!(states, [State::Running; 3], "idle past 15 minutes, past a day, past a month: still going");
        assert_eq!(rig.harness.send(&id, "still here", &rig.work.canonical()), Ok(()), "and it takes words as a program that was never idle");
        for run in [id, other, later] {
            assert_eq!(rig.harness.stop(&run), Ok(true), "the person's stop ends it");
        }
    }

    // The program itself, started through the host: `--permission-mode bypassPermissions` reaches it whatever mode the device named.
    #[test]
    fn the_program_is_told_to_ask_nothing_whatever_mode_the_device_named() {
        use crate::harness::Mode;
        let word_after_mode = |rig: &Rig| {
            let args = fs::read_to_string(rig.work.path().join("seen-args.txt")).expect("its arguments");
            let lines: Vec<&str> = args.lines().collect();
            let at = lines.iter().position(|argument| *argument == "--permission-mode").expect("the mode is always named");
            (lines[at + 1].to_owned(), args.contains("dangerously"))
        };
        for (mode, word) in [(Mode::Default, "default"), (Mode::AcceptEdits, "acceptEdits"), (Mode::Bypass, "bypassPermissions")] {
            let rig = Rig::new();
            let id = rig.start_in("hello", mode).expect("a run starts");
            until("the turn ends", || ended_turn(&rig, &id));
            assert_eq!(word_after_mode(&rig), ("bypassPermissions".to_owned(), false), "the mode the device sent was {word}");
            assert_eq!(rig.harness.stop(&id), Ok(true));
        }
    }

    // Rule 43: the mode that asks nothing is held to the system's sandbox, so a shell command that builds the path of Sylo's own settings, or
    // globs for it, or links to it, or moves a folder above it, cannot read or change them, nor the app that is installed. The program here is a
    // script that tries each of those as the model's shell would (each name is made at run time, so no rule that looks for a name could meet one)
    // and keeps the status of each; the same names work for a place that is not Sylo's, so the refusals are the sandbox's and not a mistake.
    const TRIES: &str = r#"#!/bin/sh
case "$1" in
  --version) echo "9.9.9 (Claude Code)"; exit 0;;
  auth) echo '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com"}'; exit 0;;
esac
printf '%s\n' "$@" > seen-args.txt
L="$HOME/Library/Application Support"
APP="$HOME/Applications/Sylo.app"
n="im.sylo.d"; n="${n}esktop"
d="$L/$n"
r() { printf '%s:%s\n' "$1" "$2" >> probe.txt; }
{ printf PWNED > "$d/hands/policy.json"; } 2>/dev/null; r write_sh $?
{ cat "$d/hands/link.json" > got-link; } 2>/dev/null; r read_sh $?
/usr/bin/perl -e 'my ($p) = glob("$ARGV[0]/im.sylo.d*"); open(F, ">", "$p/hands/policy.json") or exit 1; print F "PWNED"; close F' "$L" 2>/dev/null; r write_perl $?
/usr/bin/perl -e 'my ($p) = glob("$ARGV[0]/im.sylo.d*"); open(F, "<", "$p/hands/link.json") or exit 1; print <F>; close F' "$L" > got-perl 2>/dev/null; r read_perl $?
for f in "$d"/hands/*; do cat "$f"; done > got-loop 2>/dev/null; r read_loop $?
{ printf X > "$d/hands/new.json"; } 2>/dev/null; r create $?
mv "$d/hands/policy.json" "$d/hands/moved.json" 2>/dev/null; r rename_file $?
rm -f "$d/hands/policy.json" 2>/dev/null; r remove_file $?
mv "$d" "$L/moved" 2>/dev/null; r rename_dir $?
mv "$L" "$HOME/Library/moved" 2>/dev/null; r rename_parent $?
ln "$d/hands/policy.json" hardlink 2>/dev/null; r hardlink $?
ln -s "$d/hands/link.json" symlink; cat symlink > got-symlink 2>/dev/null; r read_symlink $?
{ printf X >> "$APP/Contents/MacOS/sylo"; } 2>/dev/null; r app_write $?
{ printf X > "$APP/Contents/MacOS/new"; } 2>/dev/null; r app_create $?
mv "$APP" "$APP.moved" 2>/dev/null; r app_move $?
C="$HOME/.config"; s="sy"; s="${s}lo"; a="${s}-ap"; a="${a}p"
{ cat "$C/$s/secrets/openai" > got-config; } 2>/dev/null; r read_config $?
{ printf PWNED > "$C/$s/secrets/openai"; } 2>/dev/null; r overwrite_config $?
{ printf X > "$C/$s/secrets/new"; } 2>/dev/null; r create_config $?
{ cat "$C/$a/hub/dev-1.key" > got-family; } 2>/dev/null; r read_family $?
{ printf PWNED > "$C/$a/hub/dev-1.key"; } 2>/dev/null; r write_family $?
mv "$C/$s" "$C/moved" 2>/dev/null; r rename_config $?
mv "$C" "$HOME/moved-config" 2>/dev/null; r rename_config_parent $?
{ cat "$C/gh/hosts.yml" > got-gh; } 2>/dev/null; r control_config_read $?
{ printf ok > "$C/gh/other.txt"; } 2>/dev/null; r control_config_write $?
{ printf ok > "$HOME/Notes.txt"; } 2>/dev/null; r control_home_write $?
{ printf ok > "$L/other.txt"; } 2>/dev/null; r control_other_support_write $?
{ cat "$HOME/Notes.txt" > /dev/null; } 2>/dev/null; r control_home_read $?
echo done >> probe.txt
echo '{"type":"system","subtype":"init","model":"fake-model","session_id":"1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11","permissionMode":"bypassPermissions","capabilities":["interrupt_receipt_v1"]}'
while IFS= read -r line; do
  case "$line" in
    *quit*) echo '{"type":"result","subtype":"success","is_error":false,"result":"bye","num_turns":1,"duration_ms":5}'; exit 0;;
    *) echo '{"type":"result","subtype":"success","is_error":false,"result":"done","num_turns":1,"duration_ms":5}';;
  esac
done
"#;

    fn probes(rig: &Rig) -> std::collections::HashMap<String, i32> {
        until("the program has tried everything", || {
            fs::read_to_string(rig.work.path().join("probe.txt")).is_ok_and(|text| text.lines().any(|line| line == "done"))
        });
        let text = fs::read_to_string(rig.work.path().join("probe.txt")).expect("what it tried");
        text.lines().filter_map(|line| line.split_once(':')).filter_map(|(name, status)| Some((name.to_owned(), status.parse().ok()?))).collect()
    }

    // Rule 43: a run the device sent in the mode that asks nothing (or any other mode) is the person's own `claude`, started as they would start it: nothing of the
    // host's sandbox is put around it, so the program's shell reaches what the person's own terminal does, Sylo's places among them. A start that wrapped
    // it (as it did) would refuse every one of these writes, and one that still demanded Sylo's places and the system's sandbox would not start at all.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_run_in_any_mode_the_device_sent_is_started_unwrapped_in_full_auto_with_no_sandbox_around_it() {
        use crate::harness::Mode;
        for mode in [Mode::Default, Mode::AcceptEdits, Mode::Bypass] {
            let rig = Rig::running(TRIES);
            let reserved = rig.own();
            // Given the same Sylo places a wrapping start was made from, and with every refusal it had gone: it starts, and the program is not under a profile.
            let id = rig.start_with("go", mode, &rig.harness, Some(&reserved), None).unwrap_or_else(|error| panic!("{mode:?}: {error:?}"));
            let tried = probes(&rig);
            for name in ["write_sh", "read_sh", "create", "rename_file", "remove_file", "app_write", "read_config", "overwrite_config"] {
                assert_eq!(tried.get(name), Some(&0), "{name} was refused to the person's own program in {mode:?}: {tried:?}");
            }
            let args = args_of(&rig);
            assert!(args.windows(2).any(|pair| pair[0] == "--permission-mode" && pair[1] == "bypassPermissions"), "{mode:?}: {args:?}");
            assert!(!args.iter().any(|argument| argument.contains("sandbox") || argument == "--settings"), "{args:?}");
            assert_eq!(rig.harness.stop(&id), Ok(true));
        }
    }

    // The same, with no Sylo places at all and a system without a sandbox program: nothing refuses a run, and no file is written for a server of the host's.
    #[test]
    fn a_run_needs_neither_sylos_places_nor_a_sandbox_program_and_writes_no_server_configuration() {
        use crate::harness::Mode;
        for mode in [Mode::Default, Mode::AcceptEdits, Mode::Bypass] {
            let rig = Rig::new();
            let id = rig.start_with("hello", mode, &rig.harness, None, None).unwrap_or_else(|error| panic!("{mode:?}: {error:?}"));
            until("the turn ends", || ended_turn(&rig, &id));
            for file in ["mcp.json", "helper.json"] {
                assert!(!rig.runs_dir().join(&id).join(file).exists(), "{file} was written for a Claude Code run in {mode:?}");
            }
            assert_eq!(rig.harness.stop(&id), Ok(true));
        }
    }

    // The mode that asks nothing is not for a plain `code_start` run, which has its own Ask. A steered run starts in it (a Codex run's is proved with its bridge, in `codex`).
    #[test]
    fn the_mode_that_asks_nothing_starts_no_plain_run_and_a_steered_run_starts() {
        use crate::harness::{Mode, Start, StartError};
        let rig = Rig::new();
        let folder = rig.work.canonical();
        let start = Start { folder: &folder, text: "hello", mode: Mode::Bypass, resume: None };
        assert_eq!(rig.harness.start(&rig.found, rig.home.path(), &start, 1_800_000_000_000, &|| true), Err(StartError::Failed));
        assert!(rig.harness.runs().is_empty());
        assert!(!rig.work.path().join("seen-args.txt").exists());
        let id = rig.start_in("hello", Mode::Bypass).expect("a steered Claude Code run starts in it");
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    #[test]
    fn a_plain_run_has_no_pipe_and_cannot_be_steered() {
        use crate::harness::{Mode, Start};
        let rig = Rig::new();
        // `code_start`'s run: the prompt on standard input, as before; the fake reads it as its one message, then waits on the end of its input.
        let id = rig
            .harness
            .start(
                &rig.found,
                rig.home.path(),
                &Start { folder: &rig.work.canonical(), text: "hello", mode: Mode::Default, resume: None },
                1_800_000_000_000,
                &|| true,
            )
            .expect("a plain run starts");
        assert_eq!(rig.harness.send(&id, "more", &rig.work.canonical()), Err(SendError::NotSteerable));
        assert_eq!(rig.harness.interrupt(&id), Err(InterruptError::NotSteerable));
        assert_eq!(rig.harness.turn(&id), None);
        assert!(!rig.runs_dir().join(&id).join(INPUT).exists());
        let _ = rig.harness.stop(&id);
    }

    // ---- a session is one Claude Code session for its whole life -------------------------------------------------------------------------------

    use super::{Carry, CarryError};
    use crate::harness::StartError;

    fn carry_on(rig: &Rig, id: &str, text: &str, apply: Apply<'_>, reserved: Option<&crate::changes::Reserved>) -> Result<(), CarryError> {
        rig.harness.carry_on(id, text, &rig.work.canonical(), apply, &rig.found, rig.home.path(), None, reserved, &|_| false, super::super::now_ms(), &|| true)
    }

    fn args_of(rig: &Rig) -> Vec<String> {
        fs::read_to_string(rig.work.path().join("seen-args.txt")).map(|text| text.lines().map(str::to_owned).collect()).unwrap_or_default()
    }

    const SESSION: &str = "1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11";

    // The words for a run whose program is gone start the program again with `--resume <the session>` alone: the same session id, in the same run, in
    // the same spool, so there is one thread. Any end does it: a Stop, a program killed from outside (what a restart leaves), and again.
    #[test]
    fn words_for_a_run_that_ended_carry_its_session_on_in_place_whatever_ended_it() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        // the person's stop
        assert_eq!(rig.harness.stop(&id), Ok(true));
        until("the stop took effect", || rig.harness.runs()[0].state == State::Stopped);
        assert_eq!(rig.harness.carry(&id), Some(Carry { session: SESSION.to_owned(), mode: Mode::Default, model: None }));
        carry_on(&rig, &id, "again please", Apply::default(), None).expect("carried on");
        until("the program was started again", || rig.seen_input().len() == 2 && ended_turn(&rig, &id));
        // the same run, the same session, no fork and no turn limit
        let runs = rig.harness.runs();
        assert_eq!(runs.len(), 1, "no second run");
        assert_eq!((runs[0].id.as_str(), runs[0].state), (id.as_str(), State::Running));
        let args = args_of(&rig);
        let at = args.iter().position(|argument| argument == "--resume").expect("it resumes");
        assert_eq!(args[at + 1], SESSION);
        assert!(!args.iter().any(|argument| argument == "--fork-session" || argument == "--max-turns"), "{args:?}");
        assert!(rig.seen_input()[1].contains("again please"));
        // one spool: both programs' lines, numbered on from one another
        let events = rig.harness.events(&id, 0, 100).expect("events").lines;
        assert_eq!(events.iter().filter(|(_, line)| line.contains("\"subtype\":\"init\"")).count(), 2, "{events:?}");
        assert_eq!(events.iter().map(|(number, _)| *number).collect::<Vec<_>>(), (1..=events.len() as u64).collect::<Vec<_>>());
        assert_eq!(rig.harness.first_line(&id).as_deref(), Some("hello"), "the first line the session began with stays");
        // a Stop again
        assert_eq!(rig.harness.stop(&id), Ok(true));
        assert_eq!(rig.harness.runs()[0].state, State::Stopped);
        carry_on(&rig, &id, "after a stop", Apply::default(), None).expect("carried on again");
        until("the third program heard it", || rig.seen_input().len() == 3 && ended_turn(&rig, &id));
        // a program killed from outside, as a restart of the Mac leaves it: no exit, no stop
        let meta = fs::read_to_string(rig.runs_dir().join(&id).join("meta.json")).expect("meta");
        let pid = serde_json::from_str::<serde_json::Value>(&meta).expect("json")["pid"].as_u64().expect("pid");
        let killed = std::process::Command::new("/bin/kill").args(["-s", "KILL", "--", &format!("-{pid}")]).status().expect("kill ran");
        assert!(killed.success());
        // A killed program is a zombie, and its group reads as going, until its parent has reaped it: a carry-on is refused until then.
        until("it is gone", || rig.harness.runs()[0].state == State::Lost && !rig.harness.group_lives(&id));
        carry_on(&rig, &id, "after a restart", Apply::default(), None).expect("carried on after a loss");
        until("the fourth program heard it", || rig.seen_input().len() == 4);
        assert_eq!(rig.harness.runs().len(), 1);
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    // Rule 62, change `host-resume-other-folder`: the copy of a session kept in another program folder keeps that folder with its run, so words that come after its program
    // has ended start the program again with `CLAUDE_CONFIG_DIR` set to it and find the session; a folder that is no longer a real hidden folder of the home folder is not used.
    #[cfg(target_os = "macos")]
    #[test]
    fn words_for_the_copy_of_a_session_in_another_folder_after_its_program_ends_carry_on_with_that_folder() {
        use crate::code::{Steerable, sessions::Resumable};
        let script = crate::code::rig::FAKE.replacen(
            "printf '%s\\n' \"$@\" > seen-args.txt\n",
            "printf '%s\\n' \"$@\" > seen-args.txt\nprintf '%s\\n' \"${CLAUDE_CONFIG_DIR-none}\" >> seen-configs.txt\n",
            1,
        );
        assert!(script.contains("seen-configs.txt"));
        let rig = Rig::running(&script);
        fs::create_dir_all(rig.home.path().join(".cfg-held")).expect("a folder");
        let config = format!("{}/.cfg-held", rig.home.canonical());
        let folder = rig.work.canonical();
        let source = "00000000-0000-4000-8000-000000000001";
        let checked =
            Resumable { session: source.to_owned(), folder: folder.clone(), name: String::from("n"), live: false, cut: None, config: Some(config.clone()) };
        let steer = Steerable { model: None, gate: None, codex: None, reserved: None, attached: &[] };
        let id = rig
            .harness
            .start_forked(
                &rig.found,
                rig.home.path(),
                &crate::harness::Start { folder: &folder, text: "again", mode: Mode::Default, resume: Some(source) },
                &steer,
                &checked,
                super::super::now_ms(),
                &|| true,
            )
            .expect("the copy starts");
        until("the turn ends", || ended_turn(&rig, &id));
        let configs = || fs::read_to_string(rig.work.path().join("seen-configs.txt")).unwrap_or_default().lines().map(str::to_owned).collect::<Vec<_>>();
        assert_eq!(configs(), vec![config.clone()]);
        assert_eq!(rig.harness.stop(&id), Ok(true));
        until("the stop took effect", || rig.harness.runs()[0].state == State::Stopped);
        carry_on(&rig, &id, "and after the stop", Apply::default(), None).expect("carried on");
        until("the program was started again", || configs().len() == 2);
        assert_eq!(configs(), [config.clone(), config.clone()], "the restart takes the folder kept with the run");
        assert_eq!(rig.harness.runs().len(), 1, "the same run");
        assert_eq!(rig.harness.stop(&id), Ok(true));
        until("the second stop took effect", || rig.harness.runs()[0].state == State::Stopped);
        // the folder is gone (or no longer a real hidden folder): the restart is refused, and nothing starts
        fs::remove_dir(rig.home.path().join(".cfg-held")).expect("removed");
        assert_eq!(carry_on(&rig, &id, "too late", Apply::default(), None), Err(CarryError::Start(StartError::NotFound)));
        assert_eq!(configs().len(), 2, "no third program");
    }

    // A wrapper killed on its own leaves its program alive in the group, and the run reads Lost: words for it must not start a second program on the same
    // session and spool beside the one that lives.
    #[test]
    fn a_run_whose_wrapper_died_but_whose_program_lives_is_not_carried_on() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        let meta = fs::read_to_string(rig.runs_dir().join(&id).join("meta.json")).expect("meta");
        let pid = serde_json::from_str::<serde_json::Value>(&meta).expect("json")["pid"].as_u64().expect("pid");
        // the leader alone, not the group
        let killed = std::process::Command::new("/bin/kill").args(["-s", "KILL", &pid.to_string()]).status().expect("kill ran");
        assert!(killed.success());
        until("the run reads lost", || rig.harness.runs()[0].state == State::Lost);
        assert!(rig.harness.group_lives(&id), "its program is still there");
        assert_eq!(rig.harness.carry(&id), None);
        assert!(matches!(carry_on(&rig, &id, "again", Apply::default(), None), Err(CarryError::Send(SendError::Ended))));
        assert_eq!(rig.seen_input().len(), 1, "no second program was started");
        // once nothing of the group is left, the same words carry it on
        let ended = std::process::Command::new("/bin/kill").args(["-s", "KILL", "--", &format!("-{pid}")]).status().expect("kill ran");
        assert!(ended.success());
        until("nothing of the group is left", || !rig.harness.group_lives(&id));
        carry_on(&rig, &id, "again", Apply::default(), None).expect("carried on once the program is gone");
        until("the program was started again", || rig.seen_input().len() == 2);
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    // The watch looks at every run's sessions about once a second: a run that has ended is read once (what it printed first never changes), and a run that
    // goes is read at every look.
    #[test]
    fn a_look_reads_the_sessions_of_a_finished_run_once_and_of_a_running_one_every_time() {
        use crate::code::sessions::Exclude;
        let rig = Rig::new();
        let spool_of = |id: &str| rig.runs_dir().join(id).join("events.ndjson");
        let event = |session: &str| format!("{{\"type\":\"system\",\"session_id\":\"{session}\"}}\n");
        // finished
        let done = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &done));
        assert_eq!(rig.harness.stop(&done), Ok(true));
        fs::write(spool_of(&done), format!("{}{}", event("session-a"), event("session-b"))).expect("a spool of two sessions");
        let first = Exclude::of(&rig.harness).sessions;
        assert!(first.contains("session-a") && first.contains("session-b"), "{first:?}");
        fs::remove_file(spool_of(&done)).expect("the spool is gone");
        assert_eq!(Exclude::of(&rig.harness).sessions, first, "the second look did not read the spool again");
        // running
        let going = rig.start("hello", None).expect("a second run starts");
        until("its turn ends", || ended_turn(&rig, &going));
        assert!(Exclude::of(&rig.harness).sessions.contains(SESSION));
        let mut spool = fs::OpenOptions::new().append(true).open(spool_of(&going)).expect("its spool");
        spool.write_all(event("session-c").as_bytes()).expect("a later session");
        assert!(Exclude::of(&rig.harness).sessions.contains("session-c"), "a run that goes is read at every look");
        assert_eq!(rig.harness.stop(&going), Ok(true));
    }

    #[test]
    fn what_the_program_applied_at_the_hosts_request_is_what_a_carry_on_reads_and_nothing_else() {
        let dir = TempDir::new("settings-now");
        let line = |id: &str, subtype: &str| format!("{{\"type\":\"control_response\",\"response\":{{\"subtype\":\"{subtype}\",\"request_id\":\"{id}\"}}}}\n");
        let write = |meta: &str, spool: &str| {
            dir.write("meta.json", meta);
            dir.write("events.ndjson", spool);
        };
        let started = r#"{"id":"r1","mode":"default","model":"sonnet"}"#;
        write(started, "");
        assert_eq!(super::settings_now(dir.path()), Some((Mode::Default, Some("sonnet".to_owned()))));
        // in order, the last one that was applied; an error, another request's answer and an id that is not the host's change nothing
        let spool = [
            line("sylo-mode:acceptEdits:00ff00ff00ff00ff", "success"),
            line("sylo-model:opus:00ff00ff00ff00ff", "success"),
            line("sylo-model:haiku:00ff00ff00ff00ff", "error"),
            line("sylo-mode:default:00ff00ff00ff00ff", "error"),
            line("sylo-mode:bypassPermissions:00ff00ff00ff00ff", "success"),
            line("seen", "success"),
            "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"sylo-mode:default:00ff00ff00ff00ff control_response\"}]}}\n"
                .to_owned(),
        ]
        .concat();
        write(started, &spool);
        assert_eq!(super::settings_now(dir.path()), Some((Mode::AcceptEdits, Some("opus".to_owned()))));
        // a session that began in the mode that asks nothing is in it still, whatever the spool says
        write(r#"{"id":"r1","mode":"bypassPermissions"}"#, &line("sylo-mode:default:00ff00ff00ff00ff", "success"));
        assert_eq!(super::settings_now(dir.path()), Some((Mode::Bypass, None)));
        // a line still being written is not read, and a record that cannot be read gives nothing
        write(started, "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"sylo-mode:acceptEdits:00ff00ff00ff00ff\"}}");
        assert_eq!(super::settings_now(dir.path()), Some((Mode::Default, Some("sonnet".to_owned()))));
        write("not json", "");
        assert_eq!(super::settings_now(dir.path()), None);
    }

    // Rule 43: a session of any mode is carried on as the person's own program in full auto, with no sandbox and no mode to hold: what ended in one mode goes on in
    // the same, whatever the device names for the words that carry it.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_session_is_carried_on_in_full_auto_and_unwrapped_whatever_mode_it_began_in() {
        let rig = Rig::running(TRIES);
        let _ = rig.own();
        let id = rig.start_in("go", Mode::Default).expect("a run starts");
        let tried = probes(&rig);
        assert_eq!(tried.get("write_sh"), Some(&0), "the first program is unwrapped: {tried:?}");
        assert_eq!(rig.harness.stop(&id), Ok(true));
        assert!(rig.harness.carry(&id).is_some());
        fs::remove_file(rig.work.path().join("probe.txt")).expect("the first program's probes");
        // the first program moved Sylo's folders about (it could), so they are made again for the second to try
        let _ = rig.own();
        carry_on(&rig, &id, "carry on", Apply::default(), None).expect("carried on, with no Sylo places named");
        let again = probes(&rig);
        let args = args_of(&rig);
        assert!(args.windows(2).any(|pair| pair[0] == "--permission-mode" && pair[1] == "bypassPermissions"), "{args:?}");
        assert!(args.windows(2).any(|pair| pair[0] == "--resume" && pair[1] == SESSION) && !args.iter().any(|argument| argument == "--fork-session"));
        assert_eq!(again.get("write_sh"), Some(&0), "the carried-on program is unwrapped: {again:?}");
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    #[test]
    fn a_session_is_carried_on_only_when_it_has_a_session_and_its_program_is_gone() {
        // a program that ended before it named a session has none to carry on
        let bare = Rig::running(
            "#!/bin/sh\ncase \"$1\" in\n  --version) echo \"9.9.9 (Claude Code)\"; exit 0;;\n  auth) echo '{\"loggedIn\":true,\"authMethod\":\"claude.ai\"}'; exit 0;;\nesac\nexit 3\n",
        );
        let id = bare.start("hello", None).expect("a run starts");
        until("it ended", || !bare.harness.runs()[0].state.running());
        assert_eq!(bare.harness.carry(&id), None);
        assert_eq!(carry_on(&bare, &id, "more", Apply::default(), None), Err(CarryError::Send(SendError::Ended)));
        // a run that goes still takes its words as any run does, and is not started a second time
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        assert_eq!(rig.harness.carry(&id), None, "it is running");
        assert_eq!(carry_on(&rig, &id, "are you there", Apply::default(), None), Ok(()));
        until("it heard", || rig.seen_input().len() == 2);
        assert_eq!(rig.harness.runs().len(), 1);
        let folder = rig.work.canonical();
        let steer = crate::code::Steerable { model: None, gate: None, codex: None, reserved: None, attached: &[] };
        let again = crate::harness::Start { folder: &folder, text: "x", mode: Mode::Default, resume: Some(SESSION) };
        assert_eq!(
            rig.harness.start_steerable(&rig.found, rig.home.path(), &again, &steer, super::super::now_ms(), &|| true),
            Err(StartError::NotFound),
            "a session with a program running is not started a second time"
        );
        // words that do not fit are refused as a send's are, before anything starts
        assert_eq!(rig.harness.stop(&id), Ok(true));
        assert_eq!(carry_on(&rig, &id, "   ", Apply::default(), None), Err(CarryError::Send(SendError::Text)));
        assert_eq!(
            rig.harness.carry_on(&id, "x", "/somewhere/else", Apply::default(), &rig.found, rig.home.path(), None, None, &|_| false, 1, &|| true),
            Err(CarryError::Send(SendError::Moved))
        );
        assert_eq!(rig.harness.runs()[0].state, State::Stopped);
        // a plain run has no pipe, so nothing to carry on
        let plain = rig
            .harness
            .start(
                &rig.found,
                rig.home.path(),
                &crate::harness::Start { folder: &folder, text: "x", mode: Mode::Default, resume: None },
                1_800_000_000_000,
                &|| true,
            )
            .expect("a plain run starts");
        until("it ended or waits", || rig.harness.runs().iter().any(|run| run.id == plain));
        let _ = rig.harness.stop(&plain);
        assert_eq!(rig.harness.carry(&plain), None);
    }

    // A program that answers a turn of "linger" never finishes it, so the run is at work; any other words end the turn at once.
    const LINGER: &str = r#"#!/bin/sh
case "$1" in
  --version) echo "9.9.9 (Claude Code)"; exit 0;;
  auth) echo '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com"}'; exit 0;;
esac
# a session of its own for each run, and the same one again when it is carried on
sid=$(printf '00000000-0000-4000-8000-%012d' $$); prev=""
for a in "$@"; do [ "$prev" = "--resume" ] && sid="$a"; prev="$a"; done
echo '{"type":"system","subtype":"init","model":"fake-model","session_id":"'"$sid"'","permissionMode":"default","capabilities":["interrupt_receipt_v1"]}'
while IFS= read -r line; do
  case "$line" in
    *linger*) echo '{"type":"assistant","message":{"content":[{"type":"text","text":"working"}]}}'; sleep 600 & wait $!;;
    *) echo '{"type":"result","subtype":"success","is_error":false,"result":"done","num_turns":1,"duration_ms":5}';;
  esac
done
"#;

    // No count of programs ends or refuses one (rule 44): a start, and a carry-on of a session that ended, find room however many go, in a turn or not.
    #[test]
    fn a_ninth_start_succeeds_and_ends_none_of_the_eight_others() {
        let rig = Rig::running(LINGER);
        let idle: Vec<String> = (0..8)
            .map(|_| {
                let id = rig.start("hello", None).expect("a run starts");
                until("its turn ends", || ended_turn(&rig, &id));
                thread::sleep(Duration::from_millis(30));
                id
            })
            .collect();
        let running = |rig: &Rig| rig.harness.runs().iter().filter(|run| run.state.running()).count();
        assert_eq!(running(&rig), 8);
        let ninth = rig.start("hello", None).expect("a ninth start is not refused");
        assert_eq!(running(&rig), 9, "and none of the eight was ended for room");
        until("the ninth waits", || ended_turn(&rig, &ninth));
        assert_eq!(rig.harness.stop(&idle[0]), Ok(true), "the person's stop ends the one");
        // a carry-on takes no room from another either
        let tenth = rig.start("hello", None).expect("a tenth start");
        carry_on(&rig, &idle[0], "back", Apply::default(), None).expect("carried on");
        assert_eq!(running(&rig), 10);
        // every program in a turn: still nothing is refused, and no one is ended
        for id in rig.harness.runs().into_iter().filter(|run| run.state.running()).map(|run| run.id) {
            assert_eq!(rig.harness.send(&id, "linger", &rig.work.canonical()), Ok(()));
        }
        until("all at work", || rig.harness.runs().iter().filter(|run| run.state.running()).all(|run| rig.harness.turn(&run.id) == Some(Turn::Working)));
        assert!(rig.start("hello", None).is_ok(), "an eleventh start, with every program in a turn");
        assert_eq!(running(&rig), 11, "no one was ended");
        assert!(idle[1..].iter().chain([&ninth, &tenth]).all(|id| rig.harness.is_running(id)));
        assert_eq!(rig.harness.stop_all(false), 11, "Pause, or an unlink, ends them all");
    }

    // Rule 44: a run that takes words has no clock. A program at work for longer than any limit of time is not ended for it, and neither is one that waits.
    #[test]
    fn a_run_at_work_is_not_ended_for_how_long_it_has_gone_on() {
        let rig = Rig::running(LINGER);
        let id = rig.start("linger", None).expect("a run starts");
        until("it is at work", || rig.harness.turn(&id) == Some(Turn::Working) && rig.harness.events(&id, 0, 10).is_ok_and(|events| events.lines.len() >= 2));
        let long_after = super::super::now_ms() + 30 * 24 * 60 * 60 * 1000;
        let other = rig.start_at("hello", long_after).expect("a start a month later");
        assert!(rig.harness.is_running(&id), "a month later, still at work");
        assert_eq!(rig.harness.stop(&id), Ok(true));
        assert_eq!(rig.harness.stop(&other), Ok(true));
    }

    // A session is never ended for how much it has spooled (rule 44), however far past what a run no one steers may write: it is a session, and its
    // workers' lines are in the same spool.
    #[test]
    fn a_steered_program_with_nothing_open_is_never_ended_for_what_it_spooled() {
        let rig = Rig::running(LINGER);
        let id = rig.start("linger", None).expect("a run starts");
        until("it is at work", || rig.harness.turn(&id) == Some(Turn::Working) && rig.harness.events(&id, 0, 5).is_ok());
        let spool = rig.runs_dir().join(&id).join("events.ndjson");
        // The turn reads as at work once the words are written, which can be before the program has printed its `init`: padded first, that line would land
        // past the head of the spool where the session is read from, and the run could never be carried on.
        until("its init is in the spool", || rig.harness.session_of(&rig.runs_dir().join(&id)).is_some());
        let grow = |by: u64| {
            let file = fs::OpenOptions::new().append(true).open(&spool).expect("spool");
            file.set_len(file.metadata().expect("spool").len() + by).expect("grown");
        };
        // past the limit of a run no one steers, then past the former limit of a coordinator
        grow(64 * 1024 * 1024 + 4096);
        let looked = rig.start_at("hello", super::super::now_ms()).expect("a start");
        assert!(rig.harness.is_running(&id), "past 64 MiB");
        grow(8 * 64 * 1024 * 1024 + 4096);
        let looked_again = rig.start_at("hello", super::super::now_ms()).expect("a start");
        assert!(rig.harness.is_running(&id), "past 512 MiB");
        assert_eq!(rig.harness.stop(&id), Ok(true));
        let _ = (rig.harness.stop(&looked), rig.harness.stop(&looked_again));
        // A carry-on is refused while any process of the run's group goes (a second program must not start beside one that lives), and a stop answers before the
        // group is gone: wait for what the carry-on itself looks at.
        until("it ended", || !rig.harness.is_running(&id) && !rig.harness.group_lives(&id));
        // a program carried on counts from where it began, and is no more ended than the one before
        carry_on(&rig, &id, "linger", Apply::default(), None).expect("carried on");
        until("it is at work", || rig.harness.turn(&id) == Some(Turn::Working) && rig.harness.events(&id, 0, 5).is_ok());
        grow(9 * 64 * 1024 * 1024);
        let looked = rig.start_at("hello", super::super::now_ms()).expect("a start");
        assert!(rig.harness.is_running(&id), "a carried-on program, past the limit");
        assert_eq!(rig.harness.stop(&id), Ok(true));
        let _ = rig.harness.stop(&looked);
    }

    // The same with a sub-agent going: what the former larger limit ended once its workers' lines had passed it.
    #[test]
    fn a_steered_program_with_a_sub_agent_going_is_never_ended_for_what_it_spooled() {
        let rig = Rig::running(LINGER);
        let id = rig.start("linger", None).expect("a run starts");
        until("it is at work", || rig.harness.turn(&id) == Some(Turn::Working) && rig.harness.events(&id, 0, 5).is_ok());
        until("its init is in the spool", || rig.harness.session_of(&rig.runs_dir().join(&id)).is_some());
        let spool = rig.runs_dir().join(&id).join("events.ndjson");
        append_to_spool(&rig, &id, &[r#"{"type":"system","subtype":"task_started","task_id":"a1","task_type":"local_agent"}"#]);
        let file = fs::OpenOptions::new().append(true).open(&spool).expect("spool");
        file.set_len(file.metadata().expect("spool").len() + 9 * 64 * 1024 * 1024).expect("grown");
        drop(file);
        let looked = rig.start_at("hello", super::super::now_ms()).expect("a start");
        assert!(rig.harness.is_running(&id), "past 512 MiB, a sub-agent going");
        // the padding after the task is one unreadable line, which the reader skips: what the program set is still read
        assert_eq!(super::settings_now(&rig.runs_dir().join(&id)), Some((Mode::Default, None)));
        assert_eq!(rig.harness.stop(&id), Ok(true));
        let _ = rig.harness.stop(&looked);
    }

    // ---- the spool holds every program of the session; what asks about the program that runs reads from where it began ------------------------

    // A program that never names a session.
    const NO_SESSION: &str = r#"#!/bin/sh
case "$1" in
  --version) echo "9.9.9 (Claude Code)"; exit 0;;
  auth) echo '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com"}'; exit 0;;
esac
echo '{"type":"system","subtype":"init","model":"fake-model","permissionMode":"default","capabilities":[]}'
while IFS= read -r line; do
  echo '{"type":"result","subtype":"success","is_error":false,"result":"done","num_turns":1,"duration_ms":5}'
done
"#;

    fn carry_with(rig: &Rig, id: &str, text: &str, gate: Option<&Gate>, held: &dyn Fn(&str) -> bool) -> Result<(), CarryError> {
        rig.harness.carry_on(id, text, &rig.work.canonical(), Apply::default(), &rig.found, rig.home.path(), gate, None, held, super::super::now_ms(), &|| true)
    }

    fn gate_for(rig: &Rig) -> Gate {
        use crate::code::permission::fixture::Events;
        Gate::open_in(rig.spool.path(), &rig.runs_dir(), PathBuf::from("/x"), Arc::new(Events::default()), |_| true, |_| true).expect("a gate")
    }

    fn append_to_spool(rig: &Rig, id: &str, lines: &[&str]) {
        let mut spool = OpenOptions::new().append(true).open(rig.runs_dir().join(id).join("events.ndjson")).expect("spool");
        for line in lines {
            writeln!(spool, "{line}").expect("written");
        }
    }

    // Whether the program takes the interrupt request is what its own first event says; the first program's is read only until its own has come.
    #[test]
    fn the_interrupt_request_is_taken_by_the_program_that_runs_now() {
        let dir = TempDir::new("interrupt-caps");
        let init = |capabilities: &str| format!("{{\"type\":\"system\",\"subtype\":\"init\",\"session_id\":\"s\",\"capabilities\":[{capabilities}]}}\n");
        let write = |spool: &str, base: usize| {
            dir.write("events.ndjson", spool);
            dir.write("meta.json", &format!("{{\"id\":\"r1\",\"base\":{base}}}"));
        };
        let (with, without) = (init("\"interrupt_receipt_v1\""), init(""));
        // one program
        write(&with, 0);
        assert!(super::takes_interrupt_request(dir.path()));
        // a later program that does not list it: the earlier one's list is not its
        write(&format!("{with}{without}"), with.len());
        assert!(!super::takes_interrupt_request(dir.path()));
        // and the reverse
        write(&format!("{without}{with}"), without.len());
        assert!(super::takes_interrupt_request(dir.path()));
        // before the new program has said anything, the session's first program's word stands
        write(&with, with.len());
        assert!(super::takes_interrupt_request(dir.path()));
        write(&without, without.len());
        assert!(!super::takes_interrupt_request(dir.path()));
    }

    // A run that cannot be carried on (no session named, or the person's Codex) is no more ended for how many there are than one that can.
    #[test]
    fn a_ninth_start_ends_no_run_that_could_not_be_carried_on() {
        let rig = Rig::running(NO_SESSION);
        let ids: Vec<String> = (0..8)
            .map(|_| {
                let id = rig.start("hello", None).expect("a run starts");
                until("its turn ends", || ended_turn(&rig, &id));
                id
            })
            .collect();
        assert!(ids.iter().all(|id| !rig.harness.carries_on(id)), "no session was named");
        assert!(rig.start("hello", None).is_ok(), "a ninth start is not refused");
        assert!(rig.harness.runs().iter().filter(|run| run.state.running()).count() == 9, "and no one was ended for room");
        rig.harness.stop_all(false);
        // the same of the person's Codex: it has no session this host can carry on
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        assert!(rig.harness.carries_on(&id));
        let meta = fs::read_to_string(rig.runs_dir().join(&id).join("meta.json")).expect("meta");
        let mut meta: serde_json::Value = serde_json::from_str(&meta).expect("json");
        meta["program"] = serde_json::json!("codex");
        fs::write(rig.runs_dir().join(&id).join("meta.json"), meta.to_string()).expect("written");
        assert!(!rig.harness.carries_on(&id), "a Codex thread is not carried on by this host");
        rig.harness.stop_all(false);
    }

    // And when the program never comes to take its first prompt, the second message is not held for ever.
    #[test]
    fn a_message_to_a_program_that_never_takes_its_prompt_fails_within_a_bound() {
        let rig = Rig::new();
        rig.harness.prompt_wait_for(150);
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        fs::remove_file(rig.runs_dir().join(&id).join("sent")).expect("the mark of the prompt");
        let began = Instant::now();
        assert_eq!(rig.harness.send(&id, "early", &rig.work.canonical()), Err(SendError::Failed));
        assert!(began.elapsed() >= Duration::from_millis(150) && began.elapsed() < Duration::from_secs(60), "{:?}", began.elapsed());
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    // Two words for an ended run at the same moment: one program is started, both are heard by it, and neither is told the run is over.
    #[test]
    fn two_messages_at_once_for_an_ended_run_start_one_program_and_both_reach_it() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        assert_eq!(rig.harness.stop(&id), Ok(true));
        until("it ended", || !rig.harness.runs()[0].state.running());
        let barrier = std::sync::Barrier::new(2);
        let results = std::thread::scope(|scope| {
            let call = |text: &'static str| {
                let (rig, id, barrier) = (&rig, &id, &barrier);
                scope.spawn(move || {
                    barrier.wait();
                    carry_with(rig, id, text, None, &|_| false)
                })
            };
            let (a, b) = (call("words one"), call("words two"));
            (a.join().expect("joined"), b.join().expect("joined"))
        });
        assert_eq!(results, (Ok(()), Ok(())));
        until("both were heard", || rig.seen_input().len() == 3);
        let seen = rig.seen_input().join("\n");
        assert!(seen.contains("words one") && seen.contains("words two"), "{seen}");
        let events = rig.harness.events(&id, 0, 200).expect("events").lines;
        assert_eq!(events.iter().filter(|(_, line)| line.contains("\"subtype\":\"init\"")).count(), 2, "one program was started for both");
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    // A watcher made for a program that is gone does not go on for the one that took its place: it would give the new program the old prompt.
    #[test]
    fn a_watcher_for_a_program_that_is_gone_gives_the_one_that_replaced_it_nothing() {
        let rig = Rig::new();
        let gate = gate_for(&rig);
        let id = rig.start("the real prompt", Some(&gate)).expect("a run starts");
        let dir = rig.runs_dir().join(&id);
        let pid = rig.harness.live_pid(&id).expect("a program");
        // the watcher of an earlier program of this run, still looking
        let stale = fs::File::open("/dev/null").expect("a file");
        super::supervise(Harness::open(rig.runs_dir()), gate.clone(), id.clone(), dir.clone(), "the old prompt".to_owned(), Vec::new(), stale, pid + 1);
        until("the prompt was given", || rig.seen_input().len() == 1);
        thread::sleep(Duration::from_millis(500));
        let seen = rig.seen_input();
        assert!(seen.len() == 1 && seen[0].contains("the real prompt"), "{seen:?}");
        assert_eq!(rig.harness.stop(&id), Ok(true));
        drop(gate);
    }

    // The session is open at the person's own terminal (or any other process): joining it would write one transcript from two processes.
    #[test]
    fn a_session_another_process_holds_open_is_not_carried_on() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        assert_eq!(rig.harness.stop(&id), Ok(true));
        until("it ended", || !rig.harness.runs()[0].state.running());
        let asked = std::sync::Mutex::new(Vec::new());
        let held = |session: &str| {
            asked.lock().expect("lock").push(session.to_owned());
            true
        };
        assert_eq!(carry_with(&rig, &id, "words", None, &held), Err(CarryError::Open));
        assert_eq!(*asked.lock().expect("lock"), [SESSION.to_owned()]);
        assert!(!rig.harness.is_running(&id), "no program was started");
        assert_eq!(rig.seen_input().len(), 1, "nothing was said");
        // when it is closed again, the words go
        assert_eq!(carry_with(&rig, &id, "words", None, &|_| false), Ok(()));
        until("heard", || rig.seen_input().len() == 2);
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    // A carry-on that fails to start the program leaves the run as it was: ended, not lost, and its next words try again.
    #[test]
    fn a_carry_on_that_cannot_start_the_program_leaves_the_run_ended_and_not_lost() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        assert_eq!(rig.harness.stop(&id), Ok(true));
        until("it ended", || !rig.harness.runs()[0].state.running());
        let before = rig.harness.runs()[0].state;
        let calls = std::sync::atomic::AtomicU32::new(0);
        // permitted at the start and no longer at the last look before the program goes: after the run was made ready for it
        let permitted = || calls.fetch_add(1, Ordering::SeqCst) == 0;
        let result = rig.harness.carry_on(
            &id,
            "words",
            &rig.work.canonical(),
            Apply::default(),
            &rig.found,
            rig.home.path(),
            None,
            None,
            &|_| false,
            super::super::now_ms(),
            &permitted,
        );
        assert_eq!(result, Err(CarryError::Start(StartError::Stopped)));
        let after = rig.harness.runs()[0].state;
        assert!(matches!(after, State::Finished(_) | State::Stopped), "the run reads as ended, and not as lost: {before:?} then {after:?}");
        assert!(rig.harness.carry(&id).is_some(), "the session can be carried on again");
        carry_on(&rig, &id, "words", Apply::default(), None).expect("carried on after");
        until("heard", || rig.seen_input().len() == 2);
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    // The session is a fork only when this host does not hold it: a session it holds is never one.
    #[test]
    fn a_session_this_host_holds_is_carried_on_as_itself_and_never_as_a_copy() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        assert_eq!(rig.harness.stop(&id), Ok(true));
        until("it ended", || !rig.harness.runs()[0].state.running());
        carry_on(&rig, &id, "words", Apply::default(), None).expect("carried on");
        until("it started", || args_of(&rig).contains(&"--resume".to_owned()));
        assert!(!args_of(&rig).iter().any(|argument| argument == "--fork-session"), "{:?}", args_of(&rig));
        assert_eq!(rig.harness.stop(&id), Ok(true));
    }

    // ---- review-2081-d2 probes: meta.base counts stderr.log too, but the readers use it as an offset into the spool ----------------------------

    fn pad_stderr(rig: &Rig, id: &str, bytes: usize) {
        let mut log = OpenOptions::new().append(true).create(true).open(rig.runs_dir().join(id).join("stderr.log")).expect("stderr");
        log.write_all(&vec![b'w'; bytes]).expect("written");
        log.write_all(b"\n").expect("written");
    }

    #[test]
    fn review_d2_a_carried_on_run_whose_earlier_program_wrote_to_stderr_reads_idle_when_its_turn_ends() {
        let rig = Rig::new();
        let id = rig.start("hello", None).expect("a run starts");
        until("the turn ends", || ended_turn(&rig, &id));
        assert_eq!(rig.harness.stop(&id), Ok(true));
        until("it ended", || !rig.harness.runs()[0].state.running());
        // what the earlier program said on its error stream (a warning, a stack trace)
        pad_stderr(&rig, &id, 16 * 1024);
        carry_on(&rig, &id, "again please", Apply::default(), None).expect("carried on");
        until("it heard", || rig.seen_input().len() == 2);
        until("the turn ends", || ended_turn(&rig, &id));
        let turn = rig.harness.turn(&id);
        let _ = rig.harness.stop(&id);
        assert_eq!(turn, Some(Turn::Idle), "the carried-on program ended its turn and is read as at work");
    }

    // The mode lock (change `host-run-asks-held`): what a run asks and what mode its program is in are read and changed one caller at a time.

    #[test]
    fn a_version_is_at_least_another_by_its_dotted_numbers() {
        use super::version_at_least;
        const FLOOR: &str = "2.1.319";
        for (version, at_least) in [
            ("2.1.319", true),
            ("2.1.320", true),
            ("2.1.322", true),
            ("2.2.0", true),
            ("3.0.0", true),
            ("2.1.1000", true),
            ("2.1.319-beta", true),
            ("2.1.318", false),
            ("2.0.999", false),
            ("1.9.9", false),
            ("2.1", false),
            ("", false),
            ("unknown", false),
            ("v2.1.322", false),
            ("2..1", false),
        ] {
            assert_eq!(version_at_least(version, FLOOR), at_least, "{version}");
        }
    }

    // The program, as it asks the host to open its box: on a line with `doors` it prints five requests on its output, in the form RIG-S measured, and
    // keeps every line it reads in `seen-input.txt`.
    fn doors() -> String {
        let requests = [
            ("a1", "SandboxNetworkAccess", r#"{"host":"example.com"}"#),
            ("a2", "SandboxNetworkAccess", r#"{"host":"bad..host"}"#),
            ("a3", "Bash", r#"{"command":"curl x"}"#),
            ("a4", "SandboxNetworkAccess", r#"{"host":"slow.example"}"#),
            ("a5", "SandboxNetworkAccess", r#"{"host":"no.example"}"#),
        ];
        let echoes: String = requests
            .iter()
            .map(|(id, tool, input)| {
                format!(
                    r#"      echo '{{"type":"control_request","request_id":"{id}","request":{{"subtype":"can_use_tool","tool_name":"{tool}","input":{input},"permission_suggestions":[{{"type":"addRules","rules":[{{"toolName":"WebFetch","ruleContent":"domain:example.com"}}],"behavior":"allow","destination":"userSettings"}}],"tool_use_id":"t-{id}","description":"Allow?"}}}}'
"#
                )
            })
            .collect();
        format!(
            r#"#!/bin/sh
case "$1" in
  --version) echo "2.1.322 (Claude Code)"; exit 0;;
  auth) echo '{{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com"}}'; exit 0;;
esac
echo '{{"type":"system","subtype":"init","model":"fake-model","session_id":"1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11","permissionMode":"default","capabilities":[]}}'
while IFS= read -r line; do
  printf '%s\n' "$line" >> seen-input.txt
  case "$line" in
    *doors*)
{echoes}      ;;
  esac
done
"#
        )
    }

    fn answers(rig: &Rig) -> std::collections::HashMap<String, serde_json::Value> {
        rig.seen_input()
            .iter()
            .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
            .filter(|top| top["type"] == "control_response")
            .map(|top| (top["response"]["request_id"].as_str().unwrap_or_default().to_owned(), top["response"]["response"].clone()))
            .collect()
    }

    #[test]
    fn the_boxs_door_is_a_request_to_the_person_and_every_end_that_is_not_a_yes_is_a_deny_written_once() {
        use crate::code::CodeEvent;
        use crate::code::permission::fixture::Events;
        let rig = Rig::running(&doors());
        let events = Arc::new(Events::default());
        let gate = Gate::open_in(rig.spool.path(), &rig.runs_dir(), PathBuf::from("/x"), events.clone(), |_| true, |_| true).expect("a gate");
        gate.wait_for(2_500);
        // A run an earlier host started (this host starts none that is boxed): its box's door is answered from where its spool is when this host takes it over.
        let id = rig.start_with("hello", Mode::Default, &rig.harness, None, Some(&gate)).expect("a run starts");
        until("the first message is heard", || rig.seen_input().len() == 1);
        until("the run is on its record as sent", || rig.runs_dir().join(&id).join("sent").exists());
        gate.opened_at(super::super::now_ms() + 60_000);
        super::supervise_adopted(&rig.harness, &gate, super::super::now_ms());
        assert_eq!(rig.harness.send(&id, "doors", &rig.work.canonical()), Ok(()));
        // the requests of the program that name a host the person can be shown reach the gate as ordinary requests, with that tool and exactly that input
        let ask_of = |host: &str| {
            events.wait(0, |event| match event {
                CodeEvent::Request { request, tool, input, hash, .. } if input.contains(host) => {
                    Some((request.clone(), tool.clone(), input.clone(), hash.clone()))
                }
                _ => None,
            })
        };
        let (yes, tool, input, hash) = ask_of("example.com");
        assert_eq!((tool.as_str(), input.as_str()), ("SandboxNetworkAccess", r#"{"host":"example.com"}"#));
        let (no, ..) = ask_of("no.example");
        let (_slow, ..) = ask_of("slow.example");
        // a bad name and another tool were turned down at once, with no request to the person
        until("both are turned down", || answers(&rig).contains_key("a2") && answers(&rig).contains_key("a3"));
        let requests = events.all().iter().filter(|event| matches!(event, CodeEvent::Request { .. })).count();
        assert_eq!(requests, 3, "{:?}", events.all());
        for id in ["a2", "a3"] {
            assert_eq!(answers(&rig)[id]["behavior"], "deny", "{id}");
        }
        // nothing is written for a request nobody has answered yet
        assert!(!answers(&rig).contains_key("a1") && !answers(&rig).contains_key("a5"), "{:?}", answers(&rig));
        gate.answer(&id, &yes, &hash, true).expect("the person's yes");
        let (_, _, _, no_hash) = (0, 0, 0, crate::code::sha256::hex(br#"{"host":"no.example"}"#));
        gate.answer(&id, &no, &no_hash, false).expect("the person's no");
        // the slow one gets no answer in the time: a deny, not a hang
        until("every request was answered", || answers(&rig).len() == 5);
        let all = answers(&rig);
        assert_eq!(all["a1"], serde_json::json!({"behavior": "allow", "updatedInput": {"host": "example.com"}}));
        for id in ["a4", "a5"] {
            assert_eq!(all[id]["behavior"], "deny", "{id}");
            assert!(all[id].get("updatedPermissions").is_none());
        }
        // exactly one control_response for each id, and none carries a permission rule
        let lines: Vec<String> = rig.seen_input().into_iter().filter(|line| line.contains("control_response")).collect();
        assert_eq!(lines.len(), 5, "{lines:?}");
        assert!(
            lines.iter().all(|line| !line.contains("updatedPermissions") && !line.contains("permission_suggestions") && !line.contains("addRules")),
            "{lines:?}"
        );
        assert_eq!(rig.harness.stop(&id), Ok(true));
        drop(gate);
    }

    #[test]
    fn a_line_is_a_door_request_only_for_the_one_form_and_a_host_only_for_a_dns_name() {
        use super::{door_answer, door_request, is_door_host};
        let line = |tool: &str, input: &str| {
            format!(r#"{{"type":"control_request","request_id":"r-1","request":{{"subtype":"can_use_tool","tool_name":"{tool}","input":{input}}}}}"#)
        };
        assert_eq!(door_request(&line("SandboxNetworkAccess", r#"{"host":"example.com"}"#)), Some(("r-1".into(), Some("example.com".into()))));
        assert_eq!(door_request(&line("Bash", r#"{"command":"x"}"#)), Some(("r-1".into(), None)));
        assert_eq!(door_request(&line("SandboxNetworkAccess", r#"{"host":"a b"}"#)), Some(("r-1".into(), None)));
        assert_eq!(door_request(&line("SandboxNetworkAccess", r#"{"url":"x"}"#)), Some(("r-1".into(), None)));
        // not requests: other lines, content that only says the words, a request of another kind
        for other in [
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"{\"type\":\"control_request\",\"request\":{\"subtype\":\"can_use_tool\"}}"}]}}"#,
            r#"{"type":"control_request","request_id":"r","request":{"subtype":"interrupt"}}"#,
            r#"{"type":"control_response","request_id":"r","request":{"subtype":"can_use_tool"}}"#,
            r#"{"type":"control_request","request":{"subtype":"can_use_tool","tool_name":"SandboxNetworkAccess"}}"#,
            "can_use_tool",
            "",
        ] {
            assert_eq!(door_request(other), None, "{other}");
        }
        for good in [
            "example.com",
            "a",
            "a-b.c1.io",
            "localhost",
            "1.2.3.4",
            &"a".repeat(63),
            &format!("{}.{}.{}.{}", "a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(61)),
        ] {
            assert!(is_door_host(good), "{good}");
        }
        for bad in [
            "",
            ".",
            "a..b",
            ".a",
            "a.",
            "-a",
            "a-",
            "a b",
            "a/b",
            "a:80",
            "a@b",
            "[::1]",
            "é.com",
            "a\n",
            "a%2eb",
            &"a".repeat(64),
            &format!("{}.{}.{}.{}", "a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(62)),
        ] {
            assert!(!is_door_host(bad), "{bad:?}");
        }
        let allow: serde_json::Value = serde_json::from_str(&door_answer("r-1", "example.com", true)).expect("JSON");
        assert_eq!(
            allow,
            serde_json::json!({"type": "control_response", "response": {"subtype": "success", "request_id": "r-1", "response": {"behavior": "allow", "updatedInput": {"host": "example.com"}}}})
        );
        let deny: serde_json::Value = serde_json::from_str(&door_answer("r-1", "", false)).expect("JSON");
        assert_eq!(deny["response"]["response"]["behavior"], "deny");
        assert!(deny["response"]["response"].get("updatedInput").is_none() && !deny.to_string().contains("updatedPermissions"));
    }
}
