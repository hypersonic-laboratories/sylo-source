//! What a Codex run's bridge (`codex`) asks the host with, over the host's socket: it says it started (`hello` with `ready`) and brings each request of
//! the program to the host, which shows it to the person's device and gives back the answer. The program's own MCP server of earlier hosts is gone
//! (rule 43): a Claude Code run has no helper of ours.
//!
//! It connects for each request, so the host that answers is the one that runs now: an app that quit and opened again answers the next request, and a
//! request made while it was quit is denied. A request it can't bring, can't have answered in time, or that the program withdraws is denied. It never
//! allows by itself.

use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::thread;
use std::time::Duration;

use serde_json::Value;

use super::permission::{
    COMMAND_WAIT_MS, HELPER_FILE, MAX_ANSWER, TOOL, WAIT_MS, WORDS_AWAY, WORDS_COMMAND_AWAY, WORDS_COMMAND_LATE, WORDS_COMMAND_WITHDRAWN, WORDS_LATE,
    WORDS_SELF, WORDS_UNSEEN, WORDS_WITHDRAWN, unseeable,
};

/// What the model reads when a `sylo` call can't be served here.
pub const NOT_HERE: &str = "Sylo commands are not on for this run, so nothing ran.";

/// A tool the program wants to use.
#[derive(Clone, Debug, PartialEq)]
pub struct Call {
    pub tool: String,
    pub input: Value,
    pub tool_use_id: Option<String>,
}

/// What the person's device said.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Verdict {
    Allow,
    /// Refused, with the words the program is given.
    Deny(String),
}

/// What a `sylo` call came to: the words the model reads, and whether the call ran (an `error` is a refusal or a failure the model should know
/// is one, not a result).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Said {
    pub text: String,
    pub error: bool,
}

impl Said {
    pub fn ran(text: impl Into<String>) -> Self {
        Self { text: text.into(), error: false }
    }

    pub fn refused(text: impl Into<String>) -> Self {
        Self { text: text.into(), error: true }
    }
}

/// Whoever answers a call. `cancelled` turns true when the program withdraws the call or its input closes: an answer is then no longer wanted
/// and the decider returns as soon as it can.
pub trait Decider: Send + Sync {
    fn decide(&self, call: &Call, cancelled: &AtomicBool) -> Verdict;

    /// Brings a `sylo` call's command line to your Sylo and gives what it answered. A decider that has no way to is the default, which refuses.
    fn command(&self, _command: &str, _cancelled: &AtomicBool) -> Said {
        Said::refused(NOT_HERE)
    }
}

/// How long past the host's own wait the helper waits for an answer, so a host that hangs still ends in a no.
const GRACE_MS: u64 = 20_000;

/// Brings requests to the host over its socket.
pub struct SocketDecider {
    socket: PathBuf,
    run: String,
    token: String,
    wait_ms: u64,
    command_wait_ms: u64,
}

impl SocketDecider {
    /// The helper's record in a run's folder, or `None` when there is none or it isn't one.
    pub fn read(run_dir: &Path) -> Option<Self> {
        let mut text = String::new();
        fs::File::open(run_dir.join(HELPER_FILE)).ok()?.take(4096).read_to_string(&mut text).ok()?;
        let record: Value = serde_json::from_str(&text).ok()?;
        let field = |name: &str| record.get(name).and_then(Value::as_str).map(str::to_owned);
        Some(Self {
            socket: PathBuf::from(field("socket")?),
            run: field("run")?,
            token: field("token")?,
            wait_ms: WAIT_MS + GRACE_MS,
            command_wait_ms: COMMAND_WAIT_MS + GRACE_MS,
        })
    }

    /// With another wait, for the proof.
    #[must_use]
    pub fn waiting(mut self, ms: u64) -> Self {
        self.wait_ms = ms;
        self.command_wait_ms = ms;
        self
    }

    /// With another token, for the proof of a helper that does not hold the run's own.
    #[cfg(test)]
    #[must_use]
    pub(crate) fn with_token(mut self, token: &str) -> Self {
        self.token = token.to_owned();
        self
    }

    /// Tells the host the helper started, and keeps the connection open: the host knows the helper is there for as long as it is. A host that
    /// is not there (the app quit) is tried again, and one that came back is told, so a run that outlives the app is heard by the next.
    #[cfg(unix)]
    pub fn keep_announced(&self) {
        loop {
            if let Some(held) = self.announce() {
                // Held until the host closes it; nothing it sends is read.
                let mut sink = [0_u8; 256];
                let mut reader: &std::os::unix::net::UnixStream = &held;
                while matches!(reader.read(&mut sink), Ok(read) if read > 0) {}
            }
            thread::sleep(Duration::from_secs(1));
        }
    }

    #[cfg(not(unix))]
    pub fn keep_announced(&self) {}

    /// One connection to the host that says the helper started (`hello` with `ready`), when the host takes it.
    #[cfg(unix)]
    pub fn announce(&self) -> Option<std::os::unix::net::UnixStream> {
        use std::io::Write;
        use std::os::unix::net::UnixStream;

        let mut stream = UnixStream::connect(&self.socket).ok()?;
        stream.set_write_timeout(Some(Duration::from_secs(5))).ok()?;
        stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
        let hello = serde_json::json!({"hello": {"run": self.run, "token": self.token, "ready": true}}).to_string();
        stream.write_all(format!("{hello}\n").as_bytes()).ok()?;
        let mut rest = Vec::new();
        let ok = read_line(&stream, &mut rest, &|| false, true)?;
        let said = serde_json::from_str::<Value>(&ok).ok()?.get("ok").and_then(Value::as_bool) == Some(true);
        // Kept open for as long as the host holds it: no timeout on a read that waits for nothing.
        stream.set_read_timeout(None).ok()?;
        said.then_some(stream)
    }
}

#[cfg(unix)]
impl Decider for SocketDecider {
    fn command(&self, command: &str, cancelled: &AtomicBool) -> Said {
        self.bring(command, cancelled)
    }

    fn decide(&self, call: &Call, cancelled: &AtomicBool) -> Verdict {
        use std::io::Write;
        use std::os::unix::net::UnixStream;
        use std::sync::atomic::Ordering;
        use std::time::{Duration, Instant};

        let away = || Verdict::Deny(WORDS_AWAY.to_owned());
        // Denied at once, with no request: the approval tool is not approved by itself, and an input the person could not see whole (too long, or
        // with a bidirectional control or a mark that shows nothing in it) is not asked about.
        if call.tool == TOOL {
            return Verdict::Deny(WORDS_SELF.to_owned());
        }
        let input = shown(&call.input);
        if unseeable(&input) {
            return Verdict::Deny(WORDS_UNSEEN.to_owned());
        }
        let Ok(mut stream) = UnixStream::connect(&self.socket) else { return away() };
        let (_, _) = (stream.set_write_timeout(Some(Duration::from_secs(5))), stream.set_read_timeout(Some(Duration::from_secs(5))));
        let hello = serde_json::json!({"hello": {"run": self.run, "token": self.token}}).to_string();
        let ask = serde_json::json!({"ask": {"tool": call.tool, "input": input, "toolUseId": call.tool_use_id}}).to_string();
        if stream.write_all(format!("{hello}\n").as_bytes()).is_err() {
            return away();
        }
        let mut rest = Vec::new();
        // The host's `ok`, and then the question.
        match read_line(&stream, &mut rest, &|| false, true) {
            Some(line) if serde_json::from_str::<Value>(&line).ok().and_then(|ok| ok.get("ok").and_then(Value::as_bool)) == Some(true) => {}
            _ => return away(),
        }
        if stream.write_all(format!("{ask}\n").as_bytes()).is_err() {
            return away();
        }
        let _ = stream.set_read_timeout(Some(Duration::from_millis(150)));
        let deadline = Instant::now() + Duration::from_millis(self.wait_ms);
        let gone = || Instant::now() >= deadline || cancelled.load(Ordering::SeqCst);
        match read_line(&stream, &mut rest, &gone, false) {
            Some(line) => {
                let answer = serde_json::from_str::<Value>(&line).ok();
                match answer.as_ref().and_then(|answer| answer.pointer("/answer/allow")).and_then(Value::as_bool) {
                    Some(true) => Verdict::Allow,
                    Some(false) => Verdict::Deny(fixed(answer.as_ref().and_then(|answer| answer.pointer("/answer/why")).and_then(Value::as_str))),
                    None => away(),
                }
            }
            None if cancelled.load(Ordering::SeqCst) => {
                // Tell the host it need not wait; it settles the person's card.
                let _ = stream.write_all(b"{\"cancel\":true}\n");
                Verdict::Deny(WORDS_WITHDRAWN.to_owned())
            }
            None if Instant::now() >= deadline => Verdict::Deny(WORDS_LATE.to_owned()),
            None => away(),
        }
    }
}

#[cfg(unix)]
impl SocketDecider {
    // One `sylo` call, brought to the host and waited for. The words that come back are your Sylo's (cut to what a result holds, as the host
    // cuts them); every other end is fixed words, and says nothing ran.
    fn bring(&self, command: &str, cancelled: &AtomicBool) -> Said {
        use std::io::Write;
        use std::os::unix::net::UnixStream;
        use std::sync::atomic::Ordering;
        use std::time::{Duration, Instant};

        let away = || Said::refused(WORDS_COMMAND_AWAY);
        let Ok(mut stream) = UnixStream::connect(&self.socket) else { return away() };
        let (_, _) = (stream.set_write_timeout(Some(Duration::from_secs(5))), stream.set_read_timeout(Some(Duration::from_secs(5))));
        let hello = serde_json::json!({"hello": {"run": self.run, "token": self.token}}).to_string();
        let ask = serde_json::json!({"command": {"text": command}}).to_string();
        if stream.write_all(format!("{hello}\n").as_bytes()).is_err() {
            return away();
        }
        let mut rest = Vec::new();
        match read_line(&stream, &mut rest, &|| false, true) {
            Some(line) if serde_json::from_str::<Value>(&line).ok().and_then(|ok| ok.get("ok").and_then(Value::as_bool)) == Some(true) => {}
            _ => return away(),
        }
        if stream.write_all(format!("{ask}\n").as_bytes()).is_err() {
            return away();
        }
        let _ = stream.set_read_timeout(Some(Duration::from_millis(150)));
        let deadline = Instant::now() + Duration::from_millis(self.command_wait_ms);
        let gone = || Instant::now() >= deadline || cancelled.load(Ordering::SeqCst);
        match read_line(&stream, &mut rest, &gone, false) {
            Some(line) => {
                let heard = serde_json::from_str::<Value>(&line).ok();
                let words = heard.as_ref().and_then(|heard| heard.pointer("/said/text")).and_then(Value::as_str);
                let error = heard.as_ref().and_then(|heard| heard.pointer("/said/error")).and_then(Value::as_bool);
                match (words, error) {
                    (Some(words), Some(error)) => Said { text: words.chars().take(MAX_ANSWER).collect(), error },
                    _ => away(),
                }
            }
            None if cancelled.load(Ordering::SeqCst) => {
                // Tell the host it need not wait; it tells your Sylo the call is over.
                let _ = stream.write_all(b"{\"cancel\":true}\n");
                Said::refused(WORDS_COMMAND_WITHDRAWN)
            }
            None if Instant::now() >= deadline => Said::refused(WORDS_COMMAND_LATE),
            None => away(),
        }
    }
}

#[cfg(not(unix))]
impl Decider for SocketDecider {
    fn decide(&self, _: &Call, _: &AtomicBool) -> Verdict {
        Verdict::Deny(WORDS_AWAY.to_owned())
    }
}

// The input as the card shows it, which is also what the hash is of: the same object, with the keys that say what is touched first (the file,
// the command, the address) and the rest after them in the order the library keeps, so that nothing long can come before them.
fn shown(input: &Value) -> String {
    const FIRST: [&str; 8] = ["file_path", "path", "notebook_path", "command", "url", "pattern", "old_string", "new_string"];
    let Value::Object(members) = input else { return input.to_string() };
    let mut text = String::from("{");
    let mut put = |name: &str, value: &Value| {
        if text.len() > 1 {
            text.push(',');
        }
        text.push_str(&Value::String(name.to_owned()).to_string());
        text.push(':');
        text.push_str(&value.to_string());
    };
    for name in FIRST {
        if let Some(value) = members.get(name) {
            put(name, value);
        }
    }
    for (name, value) in members.iter().filter(|(name, _)| !FIRST.contains(&name.as_str())) {
        put(name, value);
    }
    text.push('}');
    text
}

// The words a no comes with are the host's own fixed ones; anything else is replaced.
fn fixed(why: Option<&str>) -> String {
    use super::permission::{WORDS_LIMIT, WORDS_NO};
    [WORDS_NO, WORDS_LATE, WORDS_AWAY, WORDS_LIMIT, WORDS_WITHDRAWN, WORDS_UNSEEN, WORDS_SELF]
        .into_iter()
        .find(|known| Some(*known) == why)
        .unwrap_or(WORDS_AWAY)
        .to_owned()
}

// One line from the host. A read that times out ends the wait when `give_up` is set (the first lines are read under the connection's own five
// seconds: a host that doesn't answer them isn't there) and otherwise goes on until `stop`; `None` at the end of the connection.
#[cfg(unix)]
fn read_line(stream: &std::os::unix::net::UnixStream, rest: &mut Vec<u8>, stop: &dyn Fn() -> bool, give_up: bool) -> Option<String> {
    let mut reader: &std::os::unix::net::UnixStream = stream;
    let mut one = [0_u8; 1];
    loop {
        if let Some(end) = rest.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = rest.drain(..=end).collect();
            return Some(String::from_utf8_lossy(&line[..line.len() - 1]).into_owned());
        }
        if stop() || rest.len() > 64 * 1024 {
            return None;
        }
        match reader.read(&mut one) {
            Ok(0) => return None,
            Ok(_) => rest.push(one[0]),
            Err(error) if matches!(error.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) && !give_up => {}
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
    }
}

/// A run's helper, played in the test: it says it started to the gate, as the real one does, and the connection stays open for as long as the
/// caller keeps what this gives.
#[cfg(all(any(test, feature = "test-support"), target_os = "macos"))]
pub fn announce_run(run_dir: &Path) -> std::os::unix::net::UnixStream {
    SocketDecider::read(run_dir).expect("the helper's record").announce().expect("the host hears the helper")
}
