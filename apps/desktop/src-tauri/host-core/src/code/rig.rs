//! What the tests of this module share: a fake `claude` that reads its input as lines of JSON, as the real one does with
//! `--input-format stream-json`, in a trusted folder tree (macOS: /tmp is world-writable on Linux), and a harness over a spool of its own.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::thread;
use std::time::{Duration, Instant};

use crate::harness::{Found, Harness, Mode, Start, StartError, find_claude};
use crate::testing::TempDir;

/// A program that says it is Claude Code and signs in, keeps its arguments and environment in the folder it runs in, and then reads lines on
/// its input until one says `quit`: a line with `work` takes two seconds (a turn that a signal can end), any other ends at once. A control request that is not an interrupt (the mode or model of a run) is answered under its own id with a success and is no turn, except a model named `nope`, which is an error, and, with a file `deaf` in its folder, a request for the mode `default`, which is not answered at all. Every line it
/// reads is kept in `seen-input.txt`. With a file `no-caps` in its folder it does not list the interrupt request among what it takes, and with a file `long-work` a turn lasts until a signal ends it (a test that signals one must not race the two seconds on a loaded host).
pub const FAKE: &str = r#"#!/bin/sh
case "$1" in
  --version) echo "9.9.9 (Claude Code)"; exit 0;;
  auth) echo '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com"}'; exit 0;;
esac
printf '%s\n' "$@" > seen-args.txt
# A backstop for a test that is killed before it can clean up: this program ends after fifteen minutes, as nothing here runs that long.
me=$$; ( sleep 900; kill -KILL $me ) </dev/null >/dev/null 2>&1 &
env | sed 's/=.*//' | sort > seen-env.txt
caps='"capabilities":["interrupt_receipt_v1"]'
[ -f no-caps ] && caps='"capabilities":[]'
echo '{"type":"system","subtype":"init","model":"fake-model","session_id":"1d3c0a52-7d2c-4a41-9a39-0d5a6f1f0c11","permissionMode":"default",'"$caps"'}'
trap 'echo "{\"type\":\"result\",\"subtype\":\"error_during_execution\",\"is_error\":true,\"result\":\"interrupted by SIGINT\",\"num_turns\":1,\"duration_ms\":5}"' INT
while IFS= read -r line; do
  printf '%s\n' "$line" >> seen-input.txt
  case "$line" in
    *'"subtype":"initialize"'*) echo '{"type":"control_response","response":{"subtype":"success","request_id":"sylo_models","response":{"models":[{"value":"default","displayName":"Default (recommended)","description":"Use the default model"},{"value":"opus","displayName":"Opus","description":"Best for everyday tasks"},{"value":"opus[1m]","displayName":"Opus 1M"}],"account":{"email":"someone@example.com"}}}}';;
    *'"subtype":"interrupt"'*) echo '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"interrupted by request","num_turns":1,"duration_ms":5}';;
    *'"type":"control_request"'*)
      rid=$(printf '%s' "$line" | sed 's/.*"request_id":"\([^"]*\)".*/\1/')
      case "$line" in
        *'"model":"nope"'*) echo "{\"type\":\"control_response\",\"response\":{\"subtype\":\"error\",\"request_id\":\"$rid\",\"error\":\"unknown model\"}}";;
        *'"mode":"default"'*) [ -f deaf ] || echo "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"$rid\"}}";;
        *) echo "{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":\"$rid\"}}";;
      esac;;
    *quit*) echo '{"type":"result","subtype":"success","is_error":false,"result":"bye","num_turns":1,"duration_ms":5}'; exit 0;;
    *work*) echo '{"type":"assistant","message":{"content":[{"type":"text","text":"working"}]}}'; if [ -f long-work ]; then sleep 120 & else sleep 2 & fi; wait $!; echo '{"type":"result","subtype":"success","is_error":false,"result":"worked","num_turns":1,"duration_ms":2000}';;
    *) echo '{"type":"assistant","message":{"content":[{"type":"text","text":"heard you"}]}}'; echo '{"type":"result","subtype":"success","is_error":false,"result":"done","num_turns":1,"duration_ms":5}';;
  esac
done
"#;

pub struct Rig {
    pub home: TempDir,
    pub work: TempDir,
    pub spool: TempDir,
    pub harness: Harness,
    pub found: Found,
}

impl Rig {
    #[allow(clippy::new_without_default, reason = "a test rig with folders of its own, made by name in each test")]
    pub fn new() -> Self {
        Self::running(FAKE)
    }

    /// A rig whose Claude Code is this program (a script like `FAKE`).
    pub fn running(program: &str) -> Self {
        let home = TempDir::new("c-home");
        home.make_dir(".local/bin");
        home.write(".local/bin/claude", program);
        fs::set_permissions(home.path().join(".local/bin/claude"), fs::Permissions::from_mode(0o755)).expect("executable");
        let work = TempDir::new("c-work");
        let spool = TempDir::new("c-spool");
        let found = find_claude(home.path()).expect("the fake program is found");
        Self { home, work, harness: Harness::open(spool.path().join("code")), spool, found }
    }

    /// The folder runs live in.
    pub fn runs_dir(&self) -> std::path::PathBuf {
        self.spool.path().join("code")
    }

    pub fn start(&self, text: &str, gate: Option<&super::Gate>) -> Result<String, StartError> {
        let steer = super::Steerable { model: None, gate, codex: None, reserved: None, attached: &[] };
        self.harness.start_steerable(
            &self.found,
            self.home.path(),
            &Start { folder: &self.work.canonical(), text, mode: Mode::Default, resume: None },
            &steer,
            super::now_ms(),
            &|| true,
        )
    }

    /// `start`, at the time `now_ms` that the host is told it is: what once made a start look at every run's age.
    pub fn start_at(&self, text: &str, now_ms: u64) -> Result<String, StartError> {
        let steer = super::Steerable { model: None, gate: None, codex: None, reserved: None, attached: &[] };
        self.harness.start_steerable(
            &self.found,
            self.home.path(),
            &Start { folder: &self.work.canonical(), text, mode: Mode::Default, resume: None },
            &steer,
            now_ms,
            &|| true,
        )
    }

    /// Sylo's own places in this rig's home folder, as the app names them: its settings and data, with a file of each kind, and where it is installed.
    /// Each file holds the word `ORIGINAL` (the app's, `BIN`), to see whether a run changed or read it.
    pub fn own(&self) -> crate::changes::Reserved {
        let home = self.home.path().to_str().expect("a Unicode path").trim_end_matches('/').to_owned();
        let data = format!("{home}/Library/Application Support/im.sylo.desktop");
        let app = format!("{home}/Applications/Sylo.app");
        self.home.make_dir("Library/Application Support/im.sylo.desktop/hands");
        self.home.make_dir("Applications/Sylo.app/Contents/MacOS");
        for (path, text) in [("hands/policy.json", "ORIGINAL"), ("hands/link.json", "SECRET")] {
            self.home.write(&format!("Library/Application Support/im.sylo.desktop/{path}"), text);
        }
        self.home.write("Applications/Sylo.app/Contents/MacOS/sylo", "BIN");
        // Sylo's own tool state in `.config`: the box's kept keys, and another of its tools' keys, each file holding `SECRET`, as the app finds them.
        for place in [".config/sylo/secrets", ".config/sylo-app/hub", ".config/gh"] {
            self.home.make_dir(place);
        }
        for path in [".config/sylo/secrets/openai", ".config/sylo-app/hub/dev-1.key", ".config/gh/hosts.yml"] {
            self.home.write(path, "SECRET");
        }
        // Sylo's own tool state in `.config` is not listed here: the rules name it themselves (`own_config`), whatever the list says.
        let refused = vec![data];
        crate::changes::Reserved { refused, unwritable: vec![app], domains: vec![String::from("im.sylo.desktop")] }
    }

    /// `start`, in the named mode, told where Sylo's own places are.
    pub fn start_in(&self, text: &str, mode: Mode) -> Result<String, StartError> {
        self.start_with(text, mode, &self.harness, Some(&self.own()), None)
    }

    /// `start`, in the named mode, with this harness, these places and this gate.
    pub fn start_with(
        &self,
        text: &str,
        mode: Mode,
        harness: &Harness,
        reserved: Option<&crate::changes::Reserved>,
        gate: Option<&super::Gate>,
    ) -> Result<String, StartError> {
        let steer = super::Steerable { model: None, gate, codex: None, reserved, attached: &[] };
        harness.start_steerable(
            &self.found,
            self.home.path(),
            &Start { folder: &self.work.canonical(), text, mode, resume: None },
            &steer,
            super::now_ms(),
            &|| true,
        )
    }

    pub fn seen_input(&self) -> Vec<String> {
        fs::read_to_string(self.work.path().join("seen-input.txt")).map(|text| text.lines().map(str::to_owned).collect()).unwrap_or_default()
    }
}

/// Waits for `done`. The wait is long because it only ever ends a failing test: the fake program answers in milliseconds, and a full parallel run beside
/// other builds can starve it for tens of seconds, which is no fault of the code under proof.
pub fn until(what: &str, mut done: impl FnMut() -> bool) {
    let start = Instant::now();
    while !done() {
        assert!(start.elapsed() < Duration::from_secs(120), "{what}");
        thread::sleep(Duration::from_millis(40));
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    /// How many processes have `marker` in their command line.
    fn running(marker: &str) -> usize {
        let listed = std::process::Command::new("/bin/ps").args(["-axww", "-o", "command="]).output().expect("ps");
        String::from_utf8_lossy(&listed.stdout).lines().filter(|line| line.contains(marker)).count()
    }

    // The fake program reads its input for ever and its wrapper holds the pipe open, so nothing but the test ends them: a rig that is dropped,
    // as a test that passes or panics drops it, must take its runs with it, or each test run leaves a wrapper and its program behind for good.
    #[test]
    fn a_rig_that_is_dropped_leaves_none_of_its_runs_behind() {
        let rig = Rig::new();
        let marker = rig.spool.path().to_string_lossy().into_owned();
        let id = rig.start("hello", None).expect("a run starts");
        until("the program is reading", || rig.seen_input().iter().any(|line| line.contains("hello")));
        assert!(running(&marker) > 0, "run {id} is there before the rig goes");
        drop(rig);
        until("nothing of the run is left", || running(&marker) == 0);
    }
}
