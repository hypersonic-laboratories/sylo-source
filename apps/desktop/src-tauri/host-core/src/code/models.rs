//! The models the person's own Claude Code offers on this Mac (device-host spec 1.35, rule 115, `code_models`): what Remote's model picker lists.
//!
//! The host asks the program itself, once: it starts `claude` as a run starts it (the person's own settings only, no MCP server, no commands, the
//! environment of a run, rule 42), sends it one `initialize` control request on its input and reads the answer's `models`, then ends it. No
//! message is sent, so the program makes no call to a model: the list is what the program knows from its own settings and sign-in, or from the
//! gateway it is set up for (`availableModels`, `ANTHROPIC_DEFAULT_*_MODEL`). Of the answer only each model's `value`, `displayName` and
//! `description` are read; the rest of it, the account among it, is dropped where it is read and never kept. The answer is kept ten minutes.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::sync::{Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::harness::{self, Found};
use crate::ops::is_model_name;
use crate::redact::one_line;

/// How long the program has to answer, and how long an answer is kept (rule 115).
const WAIT: Duration = Duration::from_secs(15);
const KEEP: Duration = Duration::from_secs(600);
/// The most models listed, the most characters of a name and of its description, and the most the program is read for (its answer also lists
/// its commands and agents).
pub const MOST: usize = 20;
const NAME: usize = 60;
const DESCRIPTION: usize = 200;
const READ: u64 = 8 * 1024 * 1024;
const REQUEST: &str = "sylo_models";

/// One model the program offers: the name a run is started with, and the words the person reads.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModelChoice {
    /// A model name (`is_model_name`), as `claude --model` takes it: `opus`, `opus[1m]`, `claude-opus-5-5`; `default` is the program's own choice.
    pub value: String,
    pub name: String,
    pub description: String,
}

/// The home folder and version it was asked of, when it ended, and what came of it: the list, or none when the program did not answer.
type Kept = Option<(PathBuf, String, Instant, Option<Vec<ModelChoice>>)>;

// One outcome, for the home folder and the version it was asked of. The lock is held while the program is asked, so calls at once share one ask.
static KEPT: Mutex<Kept> = Mutex::new(None);

/// The models of the program at `found`, kept ten minutes, or none when it didn't answer well within fifteen seconds.
pub fn models(home: &Path, found: &Found) -> Option<Vec<ModelChoice>> {
    share(&KEPT, home, &found.version, Instant::now(), || ask(home, found))
}

/// One ask for any number of callers: an answer is reused for ten minutes, and a call that began before the ask it waited on ended takes that ask's
/// outcome, a failure too, so a second caller after a failed ask never runs another past the time the first was given. A call that began after a
/// failure asks again.
fn share(kept: &Mutex<Kept>, home: &Path, version: &str, entered: Instant, ask: impl FnOnce() -> Option<Vec<ModelChoice>>) -> Option<Vec<ModelChoice>> {
    let mut kept = kept.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some((folder, kept_version, at, outcome)) = kept.as_ref()
        && folder == home
        && kept_version == version
    {
        match outcome {
            Some(list) if at.elapsed() < KEEP => return Some(list.clone()),
            None if *at >= entered => return None,
            _ => {}
        }
    }
    let asked = ask();
    *kept = Some((home.to_owned(), version.to_owned(), Instant::now(), asked.clone()));
    asked
}

#[cfg(all(test, target_os = "macos"))]
fn forget() {
    *KEPT.lock().unwrap_or_else(PoisonError::into_inner) = None;
}

// The program's own arguments for this one question (rule 115): a run's (rule 43) without a prompt, a turn limit or a mode, since none is used
// (`--verbose` is what `stream-json` output needs in print mode).
const ARGUMENTS: [&str; 9] =
    ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--setting-sources", "user", "--strict-mcp-config"];

fn ask(home: &Path, found: &Found) -> Option<Vec<ModelChoice>> {
    if !harness::still_trusted(found, home) {
        return None;
    }
    let mut command = Command::new(&found.path);
    command.args(ARGUMENTS).arg("--disable-slash-commands").current_dir(home).env_clear().envs(harness::claude_env(&home.to_string_lossy(), &found.path));
    let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let (mut stdin, stdout) = (child.stdin.take()?, child.stdout.take()?);
    let (sender, receiver) = mpsc::channel();
    // Lines are read as far as the answer to the one request, and no further: what else the program prints is dropped as it is read.
    thread::spawn(move || {
        for line in BufReader::new(stdout.take(READ)).lines().map_while(Result::ok) {
            if let Some(models) = answer(&line) {
                let _ = sender.send(models);
                return;
            }
        }
    });
    let request = json!({"type": "control_request", "request_id": REQUEST, "request": {"subtype": "initialize"}});
    let asked = writeln!(stdin, "{request}").and_then(|()| stdin.flush()).is_ok();
    let models = if asked { receiver.recv_timeout(WAIT).ok() } else { None };
    // The program asked nothing of a model and holds nothing: it is ended, not waited for.
    drop(stdin);
    let _ = child.kill();
    let _ = child.wait();
    models.filter(|models| !models.is_empty())
}

/// The models in one line of the program's output, when it is the answer to the request: its `models` (rule 115), each with a plain name, cut
/// to the limits above, the first of each name and no more than `MOST`. Nothing else of the line is read.
pub fn answer(line: &str) -> Option<Vec<ModelChoice>> {
    if !line.contains(REQUEST) {
        return None;
    }
    let Value::Object(top) = serde_json::from_str::<Value>(line).ok()? else { return None };
    if top.get("type").and_then(Value::as_str) != Some("control_response") {
        return None;
    }
    let response = top.get("response")?;
    if response.get("request_id").and_then(Value::as_str) != Some(REQUEST) || response.get("subtype").and_then(Value::as_str) != Some("success") {
        return None;
    }
    let mut listed: Vec<ModelChoice> = Vec::new();
    for entry in response.pointer("/response/models")?.as_array()? {
        let Some(value) = entry.get("value").and_then(Value::as_str).filter(|value| is_model_name(value)) else { continue };
        if listed.iter().any(|known| known.value == value) {
            continue;
        }
        let words = |key: &str, most: usize| one_line(entry.get(key).and_then(Value::as_str).unwrap_or_default(), most);
        let name = Some(words("displayName", NAME)).filter(|name| !name.is_empty()).unwrap_or_else(|| value.to_owned());
        listed.push(ModelChoice { value: value.to_owned(), name, description: words("description", DESCRIPTION) });
        if listed.len() == MOST {
            break;
        }
    }
    Some(listed)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use std::fs;

    use serde_json::json;

    use std::path::Path;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::thread;
    use std::time::{Duration, Instant};

    use super::{ModelChoice, answer, forget, models};
    use crate::code::rig::Rig;

    fn line(models: &serde_json::Value) -> String {
        json!({"type": "control_response", "response": {"subtype": "success", "request_id": "sylo_models", "response": {"models": models, "account": {"email": "someone@example.com"}}}})
            .to_string()
    }

    #[test]
    fn the_answer_to_the_request_is_read_as_models_and_nothing_of_the_account() {
        let listed = answer(&line(&json!([
            {"value": "default", "displayName": "Default (recommended)", "description": "Use the default model"},
            {"value": "opus[1m]", "displayName": "Opus 1M"},
            {"value": "anthropic/claude-sonnet-4:beta", "displayName": "Sonnet", "description": "Efficient"}
        ])))
        .expect("an answer");
        assert_eq!(
            listed,
            vec![
                ModelChoice { value: "default".into(), name: "Default (recommended)".into(), description: "Use the default model".into() },
                ModelChoice { value: "opus[1m]".into(), name: "Opus 1M".into(), description: String::new() },
                ModelChoice { value: "anthropic/claude-sonnet-4:beta".into(), name: "Sonnet".into(), description: "Efficient".into() },
            ]
        );
        assert!(!format!("{listed:?}").contains("someone@example.com"));
    }

    #[test]
    fn a_name_that_is_not_a_model_name_is_dropped_and_words_are_one_short_line() {
        let long = "x".repeat(500);
        let listed = answer(&line(&json!([
            {"value": "--dangerously-skip-permissions", "displayName": "No"},
            {"value": "has space", "displayName": "No"},
            {"value": "a;rm", "displayName": "No"},
            {"value": "opus", "displayName": "Opus\nsecond line\u{202e}", "description": long},
            {"value": "opus", "displayName": "Again"}
        ])))
        .expect("an answer");
        assert_eq!(listed.len(), 1, "one name, once");
        assert_eq!(listed[0].name, "Opus second line");
        assert_eq!(listed[0].description.chars().count(), 200);
    }

    #[test]
    fn at_most_twenty_models_are_listed() {
        let many: Vec<_> = (0..40).map(|n| json!({"value": format!("m{n}"), "displayName": format!("M {n}")})).collect();
        assert_eq!(answer(&line(&json!(many))).expect("an answer").len(), 20);
    }

    #[test]
    fn a_line_that_is_not_the_answer_is_not_read() {
        assert!(answer("not json sylo_models").is_none());
        assert!(answer(r#"{"type":"assistant","message":"sylo_models"}"#).is_none());
        let other = line(&json!([{"value": "opus", "displayName": "Opus"}])).replace("sylo_models", "other");
        assert!(answer(&other).is_none(), "another request's answer");
        let failed = line(&json!([])).replace("\"success\"", "\"error\"");
        assert!(answer(&failed).is_none());
    }

    #[test]
    fn the_program_is_asked_once_with_no_message_and_the_answer_is_kept() {
        forget();
        let rig = Rig::new();
        let listed = models(rig.home.path(), &rig.found).expect("the fake answers");
        assert_eq!(listed.iter().map(|model| model.value.as_str()).collect::<Vec<_>>(), ["default", "opus", "opus[1m]"]);
        assert_eq!(listed[1].name, "Opus");
        // It was run in the person's home folder with a closed argument list, and nothing was said to it but the one request.
        let args = fs::read_to_string(rig.home.path().join("seen-args.txt")).expect("the arguments");
        assert!(args.lines().any(|argument| argument == "--setting-sources") && args.lines().any(|argument| argument == "--strict-mcp-config"));
        assert!(args.lines().any(|argument| argument == "--verbose"), "stream-json output needs it in print mode");
        assert!(!args.contains("--model") && !args.contains("--resume"));
        let input = fs::read_to_string(rig.home.path().join("seen-input.txt")).expect("the input");
        assert_eq!(input.lines().count(), 1);
        assert!(input.contains("\"initialize\""));
        // Kept: the second call asks nobody, so the program's input did not grow.
        assert_eq!(models(rig.home.path(), &rig.found), Some(listed));
        assert_eq!(fs::read_to_string(rig.home.path().join("seen-input.txt")).expect("the input").lines().count(), 1);
        forget();
    }

    #[test]
    fn calls_at_once_share_one_ask_and_a_failed_one_too_while_a_later_call_asks_again() {
        let kept_here = Mutex::new(None);
        let asks_here = AtomicUsize::new(0);
        let (kept, asks) = (&kept_here, &asks_here);
        let home = Path::new("/home/someone");
        let started = Instant::now();
        let outcomes: Vec<_> = thread::scope(|scope| {
            let callers: Vec<_> = (0..4)
                .map(|_| {
                    let entered = Instant::now();
                    scope.spawn(move || {
                        super::share(kept, home, "1.0", entered, || {
                            asks.fetch_add(1, Ordering::SeqCst);
                            thread::sleep(Duration::from_millis(300));
                            None
                        })
                    })
                })
                .collect();
            callers.into_iter().map(|caller| caller.join().expect("a caller")).collect()
        });
        assert_eq!(asks.load(Ordering::SeqCst), 1, "one ask for four calls at once, though it failed");
        assert!(outcomes.iter().all(Option::is_none));
        assert!(started.elapsed() < Duration::from_millis(900), "no caller waited out a second ask");
        // A call that begins after the failure asks again, and an answer is then kept for the next.
        let listed = vec![ModelChoice { value: "opus".into(), name: "Opus".into(), description: String::new() }];
        assert_eq!(super::share(kept, home, "1.0", Instant::now(), || Some(listed.clone())), Some(listed.clone()));
        assert_eq!(super::share(kept, home, "1.0", Instant::now(), || panic!("kept, so not asked")), Some(listed));
    }
}
