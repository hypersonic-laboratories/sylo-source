//! The agent's own error reports (home spec, rule 40), which no page sends for it, as none runs beside it at login: its panics, from the records its
//! hook left (`diagnostics`), one event each at its next start; and a short fixed list of failures it logs anyway (`FAILURES`), one event each a run.
//! Each is built here as an event the scrub keeps whole, and leaves through the runtime's sender (`Reports::own`), its limits, scrub, address and copy.
//!
//! An event says where and what, never what was held: a panic's file and line in our source (from the crate's folder on, never a path on this
//! computer, and never its message) and its category; a failure's fixed class name and the number it logged as its code. Its tags are `component`
//! `home` and its `site`, and it names this build's release (`desktop-<version>`) and its update channel as the environment.

use std::sync::{Arc, Mutex, PoisonError};

use serde_json::{Map, Value, json};

use super::{Reports, scrub};
use crate::diagnostics::{Category, Record};
use crate::home::logs::{self, Sink};

const SDK: &str = "sylo.home.agent";
const SDK_VERSION: &str = "1";
pub(super) const PANIC_SITE: &str = "agent.panic";
/// The page's class name for the desktop app's panics (`apps/app/src/core/errors/reporting.ts`), so the tracker groups both alike.
const PANIC_TYPE: &str = "NativePanic";

/// One of the agent's own failures worth a report: the event it logs, its report's site and class name, the field whose number is its code, and the
/// flag a field must hold for it to count, for an event that is a failure only then.
pub(super) struct Failure {
    pub(super) event: &'static str,
    pub(super) site: &'static str,
    kind: &'static str,
    code: Option<&'static str>,
    only_if: Option<&'static str>,
}

/// The failures reported: a component that failed its check and is never run; a runtime ending so often it is `failing`; the keeper's record that
/// doesn't read, so nothing is signed; and an update that went back, or couldn't, on a Mac or a PC (`home::update`).
pub(super) const FAILURES: [Failure; 6] = [
    Failure { event: "home.runtime.refused", site: "agent.component_refused", kind: "ComponentRefused", code: Some("reason"), only_if: None },
    Failure { event: "home.runtime.ended", site: "agent.runtime_failing", kind: "RuntimeFailing", code: Some("code"), only_if: Some("failing") },
    Failure { event: "home.keeper.no_storage", site: "agent.keeper_storage", kind: "KeeperStorage", code: None, only_if: None },
    Failure { event: "home.update.rolled_back", site: "agent.update_rolled_back", kind: "UpdateRolledBack", code: None, only_if: None },
    Failure { event: "home.update.rollback_failed", site: "agent.update_rollback_failed", kind: "UpdateRollbackFailed", code: None, only_if: None },
    Failure { event: "home.update.restore_failed", site: "agent.update_restore_failed", kind: "UpdateRestoreFailed", code: None, only_if: None },
];

impl Failure {
    /// Whether `fields`, logged with this failure's event, make it one.
    fn counts(&self, fields: &[(&'static str, u64)]) -> bool {
        self.only_if.is_none_or(|flag| fields.contains(&(flag, 1)))
    }
}

/// `version` as a release the field rule keeps.
fn release(version: &str) -> Option<String> {
    Some(format!("desktop-{version}")).filter(|release| !version.is_empty() && scrub::is_code(release))
}

/// A new event's id: 32 hex digits from the system's generator, or none, and the tracker gives it one.
fn event_id() -> Option<String> {
    let mut bytes = [0_u8; 16];
    super::super::random(&mut bytes).ok()?;
    Some(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// An event of the agent's at `at` (milliseconds since the epoch) for the build at `version`: `exception` under `site`, with `code` its error code.
fn event(site: &str, at: u64, version: &str, exception: Value, code: Option<Value>) -> Value {
    let mut event = Map::new();
    if let Some(id) = event_id() {
        event.insert(String::from("event_id"), Value::from(id));
    }
    // Milliseconds since the epoch are far below 2^53, which a float holds exactly.
    event.insert(String::from("timestamp"), Value::from(at as f64 / 1000.0));
    event.insert(String::from("level"), Value::from("error"));
    event.insert(String::from("platform"), Value::from("native"));
    if let Some(release) = release(version) {
        event.insert(String::from("release"), Value::from(release));
    }
    if let Some(channel) = crate::updates::channel::compiled().filter(|channel| scrub::is_code(channel)) {
        event.insert(String::from("environment"), Value::from(channel));
    }
    event.insert(String::from("sdk"), json!({ "name": SDK, "version": SDK_VERSION }));
    let mut tags = Map::new();
    tags.insert(String::from("component"), Value::from(super::COMPONENT));
    tags.insert(String::from("site"), Value::from(site));
    if let Some(code) = code {
        tags.insert(String::from("error_code"), code);
    }
    event.insert(String::from("tags"), Value::Object(tags));
    event.insert(String::from("exception"), json!({ "values": [exception] }));
    Value::Object(event)
}

/// The event of the agent's panic `record`: its place as the one frame, its category as the function and the code, and the version it ran.
pub fn panic(record: &Record) -> Value {
    let mut frame = Map::new();
    frame.insert(String::from("function"), Value::from(record.category.name()));
    if scrub::is_file(&record.file) {
        frame.insert(String::from("filename"), Value::from(record.file.as_str()));
    }
    frame.insert(String::from("lineno"), Value::from(record.line));
    let ours = !matches!(record.category, Category::Std | Category::Dependency | Category::Unknown);
    frame.insert(String::from("in_app"), Value::from(ours));
    let exception = json!({
        "type": PANIC_TYPE,
        "mechanism": { "type": "panic", "handled": false },
        "stacktrace": { "frames": [Value::Object(frame)] },
    });
    event(PANIC_SITE, record.at, &record.version, exception, Some(Value::from(record.category.name())))
}

/// The event of `failure`, logged with `fields` at `at` by the build at `version`.
pub(super) fn failure(failure: &Failure, fields: &[(&'static str, u64)], at: u64, version: &str) -> Value {
    let code = failure.code.and_then(|name| fields.iter().find(|(field, _)| *field == name)).map(|(_, number)| Value::from(*number));
    let exception = json!({ "type": failure.kind, "mechanism": { "type": "generic", "handled": true } });
    event(failure.site, at, version, exception, code)
}

/// Reports each of the agent's panics `records` holds.
pub fn report_panics(reports: &Reports, records: &[Record]) {
    for record in records {
        reports.own(&panic(record));
    }
}

/// The agent's log, which also reports each failure on the list (`FAILURES`) the first time it is logged in a run.
pub struct Reporting {
    log: Arc<dyn Sink>,
    reports: Arc<Reports>,
    version: String,
    clock: Box<dyn Fn() -> u64 + Send + Sync>,
    told: Mutex<Vec<&'static str>>,
}

impl Reporting {
    /// `log`, reporting through `reports` as the build at `version`.
    pub fn new(log: Arc<dyn Sink>, reports: Arc<Reports>, version: &str) -> Self {
        Self::with_clock(log, reports, version, Box::new(logs::now_ms))
    }

    pub(super) fn with_clock(log: Arc<dyn Sink>, reports: Arc<Reports>, version: &str, clock: Box<dyn Fn() -> u64 + Send + Sync>) -> Self {
        Self { log, reports, version: String::from(version), clock, told: Mutex::new(Vec::new()) }
    }
}

impl Sink for Reporting {
    fn event(&self, name: &'static str, fields: &[(&'static str, u64)]) {
        self.log.event(name, fields);
        let Some(found) = FAILURES.iter().find(|failure| failure.event == name && failure.counts(fields)) else { return };
        {
            let mut told = self.told.lock().unwrap_or_else(PoisonError::into_inner);
            if told.contains(&found.site) {
                return;
            }
            told.push(found.site);
        }
        self.reports.own(&failure(found, fields, (self.clock)(), &self.version));
    }
}
