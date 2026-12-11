//! The runtime's error reports end to end, with the tracker a fake that records what it was sent, the clock the test's, and each test its own home's
//! log folder; the scrub against the diagnostics package's own cases and source; and the agent's own reports through the same sender.

use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use super::own::{self, Reporting};
use super::scrub::{self, REPORTED_FROM, REPORTED_FROM_TEXT};
use super::{OWN_SITE, PRODUCTION, Reports, Tracker, accepts_host, home_event, is_generated, sent_at};
use crate::diagnostics::Record;
use crate::hands::testing::TempDir;
use crate::home::keeper::net::{Answered, Asked, Network, Unreached};
use crate::home::keeper::{Answers, Local};
use crate::home::logs::{MS_A_DAY, Recorded, Sink};
use crate::home::operations::{Answerer, Call, Operation, Reply};

const CANARY: &str = "canary-6a1f0e2b";
const EVENT_ID: &str = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const RELEASE: &str = "abc1234";
const DEBUG_ID: &str = "8b095663-6074-48b9-98c7-355a231aa3c3";
const HOUR: u64 = 3_600_000;
/// 2026-11-06, 13:04:05.006 UTC.
const DAY: u64 = 20_763;
const AT: u64 = DAY * MS_A_DAY + 47_045_006;
const DSN: &str = "https://abc123@errors.sylo.im/42";
/// The tags the diagnostics package's own tests scrub with.
const TS_TAGS: [&str; 3] = ["site", "action", "error_code"];

/// The tracker: what it was sent, with the headers asked to be kept, and the status it answers (none: it isn't reached).
struct Tracked {
    sent: Mutex<Vec<(Asked, usize)>>,
    status: Option<u16>,
}

impl Tracked {
    fn answering(status: Option<u16>) -> Arc<Self> {
        Arc::new(Self { sent: Mutex::new(Vec::new()), status })
    }

    fn sent(&self) -> Vec<(Asked, usize)> {
        self.sent.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }
}

impl Network for Tracked {
    fn send(&self, asked: &Asked, keep: &[&str]) -> Result<Answered, Unreached> {
        self.sent.lock().unwrap_or_else(PoisonError::into_inner).push((asked.clone(), keep.len()));
        self.status.map(|status| Answered { status, headers: Vec::new(), body: Vec::new() }).ok_or(Unreached)
    }
}

/// A home's reports in `logs`, to `tracker`, by a clock the test sets.
struct Home {
    reports: Reports,
    tracked: Arc<Tracked>,
    log: Arc<Recorded>,
    now: Arc<AtomicU64>,
}

fn reporting(logs: &Path, tracker: Option<Tracker>, status: Option<u16>) -> Home {
    let (tracked, log, now) = (Tracked::answering(status), Arc::new(Recorded::default()), Arc::new(AtomicU64::new(AT)));
    let read = Arc::clone(&now);
    let network: Arc<dyn Network> = Arc::clone(&tracked) as Arc<dyn Network>;
    let sink: Arc<dyn Sink> = Arc::clone(&log) as Arc<dyn Sink>;
    let reports = Reports::new(logs, tracker, network, Box::new(move || read.load(Ordering::SeqCst)), sink);
    Home { reports, tracked, log, now }
}

fn ours() -> Option<Tracker> {
    Some(Tracker::parse(DSN, Some(PRODUCTION)).expect("production's tracker"))
}

/// An envelope as the runtime's SDK writes one: its header (no `dsn`, which the SDK writes only for a tunnel), the event's item header, the event.
fn envelope(event: &Value) -> Vec<u8> {
    let header = json!({ "event_id": EVENT_ID, "sent_at": "2026-11-06T13:04:05.000Z", "sdk": { "name": "sentry.javascript.cloudflare", "version": "10.2.0" } });
    format!("{header}\n{}\n{event}", json!({ "type": "event" })).into_bytes()
}

fn json_of(reply: &Reply) -> Value {
    serde_json::from_slice(&reply.body).expect("a JSON answer")
}

/// Waits for a line the sending thread logs once the tracker answered.
fn logged(log: &Recorded, line: &str) {
    let until = Instant::now() + Duration::from_secs(5);
    while !log.lines().iter().any(|seen| seen == line) {
        assert!(Instant::now() < until, "{line}: {:?}", log.lines());
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn files(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> =
        fs::read_dir(dir).expect("the folder").map(|entry| entry.expect("an entry").file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
}

/// An event as a Sentry SDK builds one, with content in every field the SDKs and their integrations fill (the diagnostics package's `sentryEvent`).
fn sentry_event() -> Value {
    // In parts, as one `json!` this deep passes the macro's recursion limit.
    let mut event = json!({
        "event_id": EVENT_ID,
        "timestamp": 1_791_331_200.25,
        "level": "error",
        "platform": "javascript",
        "release": RELEASE,
        "environment": "staging",
        "server_name": CANARY,
        "transaction": format!("GET /connect?q={CANARY}"),
        "message": CANARY,
        "logentry": { "message": CANARY, "params": [CANARY] },
        "fingerprint": [CANARY],
        "user": { "id": CANARY, "ip_address": "192.0.2.1" },
        "request": {
            "url": format!("https://example.com/?q={CANARY}"),
            "headers": { "sec-websocket-protocol": format!("sylo.bearer.{CANARY}") },
            "data": CANARY,
        },
        "breadcrumbs": [{ "category": "console", "message": CANARY }],
        "extra": { "prompt": CANARY },
        "modules": { "canary-6a1f0e2b": "1.0.0" },
        "sdkProcessingMetadata": { "normalizedRequest": { "headers": { "authorization": CANARY } } },
        "sdk": { "name": "sentry.javascript.cloudflare", "version": "11.1.0", "integrations": [CANARY] },
        // A tag not on the list goes even when its value looks like a code; one on the list keeps only a code.
        "tags": { "site": "turn", "action": "web.read", "error_code": format!("failed on {CANARY}"), "note": "safe", "secret": CANARY },
        "contexts": { "runtime": { "name": "cloudflare", "version": CANARY.repeat(9) }, "trace": { "trace_id": CANARY }, "state": { "text": CANARY } },
    });
    let frames = json!([
        { "function": "Sylo.alarm", "filename": "index.js", "abs_path": "/index.js", "lineno": 12, "colno": 3, "in_app": true, "vars": { "text": CANARY } },
        { "function": format!("say {CANARY} now"), "filename": format!("{CANARY} notes.txt"), "lineno": 1, "context_line": CANARY, "pre_context": [CANARY] },
    ]);
    let mechanism = json!({ "type": "generic", "handled": false, "data": { "text": CANARY }, "source": CANARY });
    event["exception"] = json!({
        "values": [
            { "type": "TypeError", "value": CANARY, "module": CANARY, "mechanism": mechanism, "stacktrace": { "frames": frames } },
            { "type": format!("{CANARY} happened"), "value": CANARY },
        ],
    });
    event["debug_meta"] = json!({
        "images": [
            { "type": "sourcemap", "code_file": "app:///main.jsbundle", "debug_id": DEBUG_ID, "extra": CANARY },
            { "type": "sourcemap", "code_file": format!("{CANARY} notes.txt"), "debug_id": DEBUG_ID },
            { "type": "sourcemap", "code_file": "app:///main.jsbundle", "debug_id": CANARY },
            { "type": "macho", "code_file": "/private/var/Sylo.app/Sylo", "debug_id": DEBUG_ID, "image_addr": CANARY },
        ],
    });
    event
}

/// `sentry_event` as it leaves for the tracker, `tags` the scrubbed ones.
fn scrubbed_event(tags: &Value) -> Value {
    json!({
        "event_id": EVENT_ID,
        "timestamp": 1_791_331_200.25,
        "level": "error",
        "platform": "javascript",
        "release": RELEASE,
        "environment": "staging",
        "sdk": { "name": "sentry.javascript.cloudflare", "version": "11.1.0" },
        "tags": tags,
        "contexts": { "runtime": { "name": "cloudflare" } },
        "exception": {
            "values": [
                {
                    "type": "TypeError",
                    "mechanism": { "type": "generic", "handled": false },
                    "stacktrace": {
                        "frames": [
                            { "function": "Sylo.alarm", "filename": "index.js", "abs_path": "/index.js", "lineno": 12, "colno": 3, "in_app": true },
                            { "lineno": 1 },
                        ],
                    },
                },
                { "type": "Error" },
            ],
        },
        "debug_meta": { "images": [{ "type": "sourcemap", "code_file": "app:///main.jsbundle", "debug_id": DEBUG_ID }] },
    })
}

fn content_free(event: &Value) -> Value {
    Value::Object(scrub::content_free(event, &TS_TAGS))
}

// ---- The scrub, case by case as the diagnostics package tests its own ----

#[test]
fn the_scrub_keeps_the_allowlisted_fields_and_drops_everything_else_content_included() {
    let scrubbed = content_free(&sentry_event());
    assert!(!scrubbed.to_string().contains(CANARY), "{scrubbed}");
    assert_eq!(scrubbed, scrubbed_event(&json!({ "site": "turn", "action": "web.read" })));
    for gone in ["message", "logentry", "user", "request", "extra", "breadcrumbs", "modules", "server_name", "transaction", "fingerprint"] {
        assert!(scrubbed.get(gone).is_none(), "{gone}");
    }
    let first = &scrubbed["exception"]["values"][0];
    assert!(first.get("value").is_none(), "an exception's value");
    assert!(first["stacktrace"]["frames"][0].get("vars").is_none() && first["stacktrace"]["frames"][1].get("context_line").is_none(), "a frame's own text");
}

#[test]
fn a_report_site_keeps_its_own_words_and_no_mechanism_and_no_other_value_under_that_name_or_any_other() {
    let frames = json!([{ "function": "report", "filename": "index.js", "lineno": 3, "colno": 9 }]);
    let mechanism = json!({ "type": "chained", "source": "cause" });
    let site = json!({ "type": REPORTED_FROM, "value": REPORTED_FROM_TEXT, "mechanism": mechanism, "stacktrace": { "frames": frames } });
    let with = |value: &str| {
        let mut changed = site.clone();
        changed["value"] = Value::from(value);
        changed
    };
    let values = json!([
        site.clone(),
        with(&format!("{REPORTED_FROM_TEXT} {CANARY}")),
        with(CANARY),
        { "type": "Error", "value": REPORTED_FROM_TEXT, "mechanism": { "type": "generic", "handled": true } },
    ]);
    assert_eq!(
        content_free(&json!({ "exception": { "values": values } }))["exception"]["values"],
        json!([
            { "type": REPORTED_FROM, "value": REPORTED_FROM_TEXT, "stacktrace": { "frames": frames } },
            { "type": REPORTED_FROM, "stacktrace": { "frames": frames } },
            { "type": REPORTED_FROM, "stacktrace": { "frames": frames } },
            { "type": "Error", "mechanism": { "type": "generic", "handled": true } },
        ])
    );
}

#[test]
fn a_frames_file_keeps_percent_encoded_spaces_and_loses_a_raw_one() {
    let frames_of = |file: &str| {
        let frame = json!({ "function": "main", "lineno": 9, "colno": 3, "in_app": true, "filename": file, "abs_path": file });
        content_free(&json!({ "exception": { "values": [{ "type": "Error", "stacktrace": { "frames": [frame] } }] } }))["exception"]["values"][0]["stacktrace"]
            ["frames"]
            .clone()
    };
    let encoded = "file:///srv/Sylo%20App/apps/api/dist/main.js";
    assert_eq!(frames_of(encoded), json!([{ "function": "main", "lineno": 9, "colno": 3, "in_app": true, "filename": encoded, "abs_path": encoded }]));
    assert_eq!(frames_of("/srv/Sylo App/apps/api/dist/main.js"), json!([{ "function": "main", "lineno": 9, "colno": 3, "in_app": true }]));
}

#[test]
fn a_source_map_image_is_kept_for_each_bundle_at_most_fifty_and_no_debug_meta_when_none_is_left() {
    let image = json!({ "type": "sourcemap", "code_file": "app:///index.android.bundle", "debug_id": DEBUG_ID.to_uppercase() });
    let sixty: Vec<Value> = std::iter::repeat_n(image.clone(), 60).collect();
    assert_eq!(content_free(&json!({ "debug_meta": { "images": sixty } }))["debug_meta"]["images"].as_array().map(Vec::len), Some(50));
    let mut elf = image.clone();
    elf["type"] = Value::from("elf");
    assert_eq!(content_free(&json!({ "debug_meta": { "images": [elf] } })), json!({}));
    assert_eq!(content_free(&json!({ "debug_meta": { "images": CANARY } })), json!({}));
    // Fifty are looked at, as `slice(0, 50)` looks: a good image past them is never reached.
    let mut late: Vec<Value> = std::iter::repeat_n(json!({ "type": "elf" }), 50).collect();
    late.push(image);
    assert_eq!(content_free(&json!({ "debug_meta": { "images": late } })), json!({}));
}

#[test]
fn nothing_is_kept_of_what_isnt_an_event_and_fields_of_the_wrong_type_are_dropped() {
    for value in [Value::Null, Value::from(CANARY), Value::from(7), json!([CANARY])] {
        assert_eq!(content_free(&value), json!({}), "{value}");
    }
    let wrong = json!({ "event_id": CANARY, "timestamp": "now", "level": "loud", "tags": CANARY, "exception": { "values": CANARY } });
    assert_eq!(content_free(&wrong), json!({}));
    let upper = json!({ "event_id": EVENT_ID.to_uppercase(), "sdk": { "name": "a b" }, "contexts": { "runtime": CANARY } });
    assert_eq!(content_free(&upper), json!({}), "an id in capitals, a name that is no code, a runtime that is no object");
}

#[test]
fn a_position_is_a_safe_whole_number_and_the_last_frames_and_exceptions_are_the_ones_kept() {
    let frame = |at: Value| json!({ "type": "Error", "stacktrace": { "frames": [{ "lineno": at.clone(), "colno": at }] } });
    let positions = json!({ "exception": { "values": [
        frame(json!(12.0)), frame(json!(-1)), frame(json!(1.5)),
        frame(json!(9_007_199_254_740_991_u64)), frame(json!(9_007_199_254_740_992_u64)), frame(json!("3")),
    ] } });
    let kept: Vec<Value> =
        content_free(&positions)["exception"]["values"].as_array().expect("values").iter().map(|value| value["stacktrace"]["frames"][0].clone()).collect();
    assert_eq!(
        kept,
        [
            json!({ "lineno": 12, "colno": 12 }),
            json!({}),
            json!({}),
            json!({ "lineno": 9_007_199_254_740_991_u64, "colno": 9_007_199_254_740_991_u64 }),
            json!({}),
            json!({})
        ]
    );
    assert!(!content_free(&positions).to_string().contains("12.0"), "12.0 is given back as 12");
    let sixty: Vec<Value> = (0..60).map(|line| json!({ "lineno": line })).collect();
    let eight: Vec<Value> = (0..8).map(|at| json!({ "type": format!("E{at}") })).collect();
    let many = content_free(&json!({ "exception": { "values": eight } }));
    let types: Vec<&str> = many["exception"]["values"].as_array().expect("values").iter().filter_map(|value| value["type"].as_str()).collect();
    assert_eq!(types, ["E2", "E3", "E4", "E5", "E6", "E7"], "the error and its five causes nearest it");
    let deep = content_free(&json!({ "exception": { "values": [{ "type": "Error", "stacktrace": { "frames": sixty } }] } }));
    let frames = deep["exception"]["values"][0]["stacktrace"]["frames"].as_array().expect("frames").clone();
    assert_eq!((frames.len(), frames.first().cloned(), frames.last().cloned()), (50, Some(json!({ "lineno": 10 })), Some(json!({ "lineno": 59 }))));
    // Present even as `null` it is a mechanism, as the source reads it; anything but a code is `generic`.
    let mechanisms = json!({ "exception": { "values": [
        { "type": "Error", "mechanism": null },
        { "type": "Error", "mechanism": { "type": "on error", "handled": "yes", "synthetic": true } },
        { "type": "Error", "stacktrace": { "frames": [7] } },
    ] } });
    assert_eq!(
        content_free(&mechanisms)["exception"]["values"],
        json!([
            { "type": "Error", "mechanism": { "type": "generic" } },
            { "type": "Error", "mechanism": { "type": "generic", "synthetic": true } },
            { "type": "Error", "stacktrace": { "frames": [{}] } },
        ])
    );
}

#[test]
fn a_tag_keeps_a_flag_a_number_or_a_code_and_nothing_else() {
    let tags = json!({ "site": true, "action": 3.5, "error_code": { "code": "x" } });
    assert_eq!(content_free(&json!({ "tags": tags }))["tags"], json!({ "site": true, "action": 3.5 }));
    assert_eq!(content_free(&json!({ "tags": { "error_code": "" } })), json!({}), "an empty text is no code");
}

/// Each expression the scrub ports, and each constant, as the diagnostics package and the edge hold them: a change there fails here until it is ported.
#[test]
fn the_scrub_is_the_diagnostics_packages_and_the_edges_as_they_stand() {
    let events = include_str!("../../../../../../../packages/diagnostics/src/error-event.ts");
    let fields = include_str!("../../../../../../../packages/diagnostics/src/fields.ts");
    let stack = include_str!("../../../../../../../packages/diagnostics/src/stack.ts");
    let edge = include_str!("../../../../../../../apps/edge/src/errors.ts");
    let reported = format!("export const REPORTED_FROM_TEXT = \"{REPORTED_FROM_TEXT}\";");
    for (source, line) in [
        (events, r#"export const LEVELS = ["fatal", "error", "warning", "log", "info", "debug"] as const;"#),
        (events, r#"export const REPORTED_FROM = "ReportedFrom";"#),
        (events, reported.as_str()),
        (events, "const MAX_CAUSES = 5;"),
        (events, "const MAX_EXCEPTIONS = MAX_CAUSES + 1;"),
        (events, "const MAX_FRAMES = 50;"),
        (events, "const MAX_DEBUG_IMAGES = MAX_FRAMES;"),
        (events, "const EVENT_ID = /^[0-9a-f]{32}$/;"),
        (events, "const DEBUG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;"),
        (events, r"const ERROR_NAME = /^[A-Za-z_$][\w$]{0,99}$/;"),
        (events, r"const FUNCTION = /^(?:(?:new|async) )?[\w$.<>#/-]{1,200}$/;"),
        (events, r"const FILE = /^[\w$.:/\\@~+%=<>-]{1,500}$/;"),
        (events, ".slice(-MAX_EXCEPTIONS)"),
        (events, ".slice(0, MAX_DEBUG_IMAGES)"),
        (events, ".slice(-MAX_FRAMES)"),
        (events, "...(isSite && own(value, \"value\") === REPORTED_FROM_TEXT ? { value: REPORTED_FROM_TEXT } : {}),"),
        (events, "const mechanism = isSite ? undefined : contentFreeMechanism(own(value, \"mechanism\"));"),
        (events, "  return typeof value === \"number\" && Number.isSafeInteger(value) && value >= 0;"),
        (fields, "const FIELD_NAME = /^[a-z][a-z0-9_]{0,63}$/;"),
        (fields, "const CODE = /^[A-Za-z0-9_.:-]{1,64}$/;"),
        (fields, "  return typeof value === \"boolean\" || (typeof value === \"number\" && Number.isFinite(value)) || isCode(value);"),
        (edge, "export const PRODUCTION_GLITCHTIP_HOST = \"errors.sylo.im\";"),
        (edge, r"const GENERATED_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.up\.railway\.app$/;"),
        (edge, r#"const TAGS = ["component", "site", "action", "error_code", "processor"] as const;"#),
        (edge, r#"  return (deployment === "staging" || deployment === "local") && GENERATED_HOST.test(host);"#),
    ] {
        assert!(source.contains(line), "the source no longer holds: {line}");
    }
    // The fields an event, an exception, a mechanism, a frame and an image may keep: one more there is one this port drops.
    for (source, block) in [
        (
            events,
            [
                "export interface ContentFreeEvent {",
                "  event_id?: string;",
                "  timestamp?: number;",
                "  level?: Level;",
                "  platform?: string;",
                "  release?: string;",
                "  environment?: string;",
                "  sdk?: { name?: string; version?: string };",
                "  tags?: { [name: string]: FieldValue };",
                "  contexts?: { runtime?: { name?: string; version?: string } };",
                "  exception?: { values: ContentFreeException[] };",
                "  debug_meta?: { images: ContentFreeDebugImage[] };",
                "}",
            ]
            .join("\n"),
        ),
        (events, ["export interface ContentFreeMechanism {", "  type: string;", "  handled?: boolean;", "  synthetic?: boolean;", "}"].join("\n")),
        (events, ["export interface ContentFreeDebugImage {", "  type: \"sourcemap\";", "  code_file: string;", "  debug_id: string;", "}"].join("\n")),
        (
            stack,
            [
                "export interface StackFrame {",
                "  function?: string;",
                "  filename?: string;",
                "  abs_path?: string;",
                "  lineno?: number;",
                "  colno?: number;",
                "  in_app?: boolean;",
                "}",
            ]
            .join("\n"),
        ),
    ] {
        assert!(source.contains(&block), "the source no longer holds: {block}");
    }
    let exception = events.split("export interface ContentFreeException {").nth(1).and_then(|rest| rest.split("\n}").next()).expect("ContentFreeException");
    let members: Vec<&str> = exception.lines().map(str::trim).filter(|line| !line.is_empty() && !line.starts_with("/**")).collect();
    assert_eq!(members, ["type: string;", "value?: string;", "mechanism?: ContentFreeMechanism;", "stacktrace?: { frames: StackFrame[] };"]);
}

/// The character checks against cases each expression takes or refuses.
#[test]
fn each_check_takes_what_its_expression_takes_and_nothing_else() {
    for (name, yes) in
        [("Sylo.alarm", true), ("new Sylo", true), ("async Promise.all", true), ("Object.<anonymous>", true), ("#receive", true), ("a/b-c", true)]
            .into_iter()
            .chain([("say it now", false), ("new ", false), ("", false), ("new new x", false), ("async  x", false), ("é", false), ("f()", false)])
    {
        assert_eq!(scrub::is_function(name), yes, "{name}");
    }
    assert!(scrub::is_function(&"a".repeat(200)) && !scrub::is_function(&"a".repeat(201)) && scrub::is_function(&format!("new {}", "a".repeat(200))));
    for (file, yes) in [("file:///srv/Sylo%20App/main.js", true), ("app:///main.jsbundle", true), (r"C:\x\y.js", true), ("a@b~c+d=e<f>", true)]
        .into_iter()
        .chain([("/srv/a b", false), ("a?b", false), ("a#b", false), ("", false), ("a\nb", false)])
    {
        assert_eq!(scrub::is_file(file), yes, "{file}");
    }
    assert!(scrub::is_file(&"a".repeat(500)) && !scrub::is_file(&"a".repeat(501)));
    for (name, yes) in
        [("TypeError", true), ("$x", true), ("_", true), ("a$1", true), ("1Error", false), ("Error!", false), ("", false), ("a-b", false), ("a b", false)]
    {
        assert_eq!(scrub::is_error_name(name), yes, "{name}");
    }
    assert!(scrub::is_error_name(&"a".repeat(100)) && !scrub::is_error_name(&"a".repeat(101)));
    assert!(scrub::is_event_id(EVENT_ID) && !scrub::is_event_id(&EVENT_ID.to_uppercase()) && !scrub::is_event_id(&EVENT_ID[1..]));
    assert!(!scrub::is_event_id(&format!("{EVENT_ID}e")) && !scrub::is_event_id(&format!("g{}", &EVENT_ID[1..])));
    assert!(scrub::is_debug_id(DEBUG_ID) && scrub::is_debug_id(&DEBUG_ID.to_uppercase()) && !scrub::is_debug_id(&DEBUG_ID.replace('-', "")));
    assert!(!scrub::is_debug_id("8b0956636-074-48b9-98c7-355a231aa3c3") && !scrub::is_debug_id("8b095663-6074-48b9-98c7-355a231aa3cg"));
    for (code, yes) in
        [("network", true), ("web.read", true), ("ECONNRESET", true), ("40001", true), ("a:b-c_d", true), ("", false), ("a b", false), ("a/b", false)]
    {
        assert_eq!(scrub::is_code(code), yes, "{code}");
    }
    assert!(scrub::is_code(&"a".repeat(64)) && !scrub::is_code(&"a".repeat(65)));
    for (name, yes) in [("error_code", true), ("a", true), ("a1_", true), ("Error", false), ("1a", false), ("a-b", false), ("", false), ("_a", false)] {
        assert_eq!(scrub::is_field_name(name), yes, "{name}");
    }
    assert!(scrub::is_field_name(&"a".repeat(64)) && !scrub::is_field_name(&"a".repeat(65)));
    // The copy-out takes a Railway host written whole for a real one unless its label is `example`: the shapes no such label has are built.
    let (one_letter, ends_in_a_hyphen) = (format!("{}.up.railway.app", "a"), format!("{}.up.railway.app", "example-"));
    for (host, yes) in [("example-1a2b.up.railway.app", true), (one_letter.as_str(), true), ("example-1.up.railway.app", true)]
        .into_iter()
        .chain([
            ("-example.up.railway.app", false),
            (ends_in_a_hyphen.as_str(), false),
            ("a.example.up.railway.app", false),
            ("up.railway.app", false),
            (".up.railway.app", false),
        ])
        .chain([("example_1a2b.up.railway.app", false), ("example.up.railway.app.example.com", false), ("errors.sylo.im", false)])
    {
        assert_eq!(is_generated(host), yes, "{host}");
    }
    assert!(is_generated(&format!("{}.up.railway.app", "a".repeat(63))) && !is_generated(&format!("{}.up.railway.app", "a".repeat(64))));
}

// ---- The tracker's address ----

#[test]
fn only_an_https_dsn_to_our_tracker_with_a_key_and_a_project_and_nothing_else_is_taken() {
    let tracker = Tracker::parse(DSN, Some(PRODUCTION)).expect("production's");
    assert_eq!(tracker, Tracker { key: String::from("abc123"), host: String::from("errors.sylo.im"), project: String::from("42") });
    assert_eq!(tracker.dsn(), DSN);
    assert_eq!(Tracker::parse("https://abc123@ERRORS.sylo.im/42", Some(PRODUCTION)), Some(tracker.clone()), "a host as a browser reads it");
    assert_eq!(Tracker::parse(" https://abc123@errors.sylo.im/42\n", Some(PRODUCTION)), Some(tracker), "the spaces a parser trims");
    let railway = "https://abc123@example-1a2b.up.railway.app/7";
    for channel in [Some("staging"), None, Some("canary")] {
        assert!(Tracker::parse(railway, channel).is_some(), "{channel:?}: a build that isn't production's takes staging's generated address");
        assert!(Tracker::parse(DSN, channel).is_some(), "{channel:?}");
    }
    assert_eq!(Tracker::parse(railway, Some(PRODUCTION)), None, "production takes its own host alone");
    for refused in [
        "",
        "errors.sylo.im/42",
        "http://abc123@errors.sylo.im/42",
        "https://abc123@errors.sylo.im.example.com/42",
        "https://abc123@example.com/42",
        "https://abc123@errors.sylo.im./42",
        "https://abc123@192.0.2.1/42",
        "https://abc123@errors.sylo.im:8443/42",
        "https://abc123:secret@errors.sylo.im/42",
        "https://errors.sylo.im/42",
        "https://ab-c@errors.sylo.im/42",
        "https://abc123@errors.sylo.im/",
        "https://abc123@errors.sylo.im/x42",
        "https://abc123@errors.sylo.im/42/",
        "https://abc123@errors.sylo.im/api/42",
        "https://abc123@errors.sylo.im/42?x=1",
        "https://abc123@errors.sylo.im/42?",
        "https://abc123@errors.sylo.im/42#x",
        "https://abc123@a.example.up.railway.app/7",
    ] {
        assert_eq!(Tracker::parse(refused, None), None, "{refused}");
        assert_eq!(Tracker::parse(refused, Some(PRODUCTION)), None, "{refused}");
    }
    assert!(accepts_host(Some(PRODUCTION), "errors.sylo.im") && !accepts_host(Some(PRODUCTION), "example.up.railway.app"));
}

#[test]
fn this_builds_tracker_is_one_parse_takes_for_its_channel() {
    let given = option_env!("SYLO_HOME_GLITCHTIP_DSN").and_then(|dsn| Tracker::parse(dsn, crate::updates::channel::compiled()));
    assert_eq!(Tracker::of_this_build(), given);
    assert!(crate::updates::channel::named(PRODUCTION).is_some(), "production's channel goes by that name");
}

#[test]
fn a_time_is_written_as_javascripts_to_iso_string_writes_it() {
    assert_eq!(sent_at(0), "1970-01-01T00:00:00.000Z");
    assert_eq!(sent_at(951_782_400_001), "2000-02-29T00:00:00.001Z");
    assert_eq!(sent_at(AT), "2026-11-06T13:04:05.006Z");
    assert_eq!(sent_at(DAY * MS_A_DAY - 1), "2026-11-05T23:59:59.999Z");
}

// ---- The operation ----

#[test]
fn a_report_is_checked_scrubbed_kept_and_sent_in_a_new_envelope_and_answered_before_the_tracker_does() {
    let dir = TempDir::new("hr-sent");
    let home = reporting(dir.path(), ours(), Some(200));
    let mut event = sentry_event();
    event["tags"]["component"] = Value::from("edge");
    event["tags"]["processor"] = Value::from("stripe");
    let reply = home.reports.answer(&envelope(&event));
    assert_eq!((reply.status, json_of(&reply)), (202, json!({ "ok": true })));
    logged(&home.log, "home.report outcome=1 status=200 kept=1");
    let expected = scrubbed_event(&json!({ "component": "home", "site": "turn", "action": "web.read", "processor": "stripe" }));
    let sent = home.tracked.sent();
    assert_eq!(sent.len(), 1, "sent once");
    let (asked, kept_headers) = &sent[0];
    assert_eq!(asked.method, "POST");
    assert_eq!(asked.url, "https://errors.sylo.im/api/42/envelope/?sentry_key=abc123&sentry_version=7&sentry_client=sylo-home%2F1");
    assert_eq!(asked.headers, [(String::from("content-type"), String::from("application/x-sentry-envelope"))]);
    assert_eq!((asked.timeout, *kept_headers), (Duration::from_secs(5), 0));
    let body = String::from_utf8(asked.body.clone()).expect("text");
    let lines: Vec<&str> = body.split('\n').collect();
    assert_eq!(lines.len(), 3, "{body}");
    let header: Value = serde_json::from_str(lines[0]).expect("the envelope's header");
    assert_eq!(header, json!({ "event_id": EVENT_ID, "sent_at": "2026-11-06T13:04:05.006Z", "dsn": DSN }), "made anew, the runtime's dropped");
    assert_eq!(lines[1], r#"{"type":"event"}"#);
    assert_eq!(serde_json::from_str::<Value>(lines[2]).expect("the event"), expected);
    assert!(!body.contains(CANARY));
    // The local copy is the event that left, and nothing else.
    let file = dir.path().join("reports-2026-11-06.log");
    assert_eq!(files(dir.path()), ["reports-2026-11-06.log"]);
    assert_eq!(fs::read_to_string(&file).expect("the copy"), format!("{}\n", lines[2]));
    #[cfg(unix)]
    assert_eq!(std::os::unix::fs::PermissionsExt::mode(&fs::metadata(&file).expect("the copy").permissions()) & 0o777, 0o600);
    #[cfg(windows)]
    assert!(crate::home::private::look(&file).expect("the copy").private, "the person's alone");
    assert_eq!(home.log.lines(), ["home.report outcome=1 status=200 kept=1"], "one line, numbers alone");
}

#[test]
fn component_is_the_homes_whatever_the_runtime_said_or_left_out() {
    let dir = TempDir::new("hr-component");
    let home = reporting(dir.path(), None, None);
    for (event, tags) in [
        (json!({ "level": "error", "tags": { "component": "edge", "secret": CANARY } }), json!({ "component": "home" })),
        (json!({ "level": "error" }), json!({ "component": "home" })),
        (json!({ "tags": { "component": 7, "site": "turn" } }), json!({ "component": "home", "site": "turn" })),
    ] {
        assert_eq!(home.reports.answer(&envelope(&event)).status, 503);
        let text = fs::read_to_string(dir.path().join("reports-2026-11-06.log")).expect("the copies");
        let last: Value = serde_json::from_str(text.lines().last().expect("a copy")).expect("an event");
        assert_eq!(last["tags"], tags, "{event}");
    }
}

#[test]
fn each_envelope_that_isnt_one_event_as_the_sdk_writes_it_is_refused_and_nothing_is_kept_or_sent() {
    let dir = TempDir::new("hr-invalid");
    let home = reporting(dir.path(), ours(), Some(200));
    let header = concat!(
        r#"{"event_id":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","sent_at":"2026-11-06T13:04:05.000Z","#,
        r#""sdk":{"name":"sentry.javascript.cloudflare","version":"10.2.0"}}"#
    );
    let event = r#"{"event_id":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","level":"error"}"#;
    let item = r#"{"type":"event"}"#;
    let mut refused: Vec<Vec<u8>> = [
        String::new(),
        String::from("\n"),
        String::from(header),
        format!("{header}\n{item}"),
        format!("{header}\n{item}\n{event}\n{item}"),
        format!("{header}\n{item}\n{event}\n\n"),
        format!("\n{header}\n{item}"),
        format!("[]\n{item}\n{event}"),
        format!("{{\"event_id\":\n{item}\n{event}"),
        format!("{header}\n{{\"type\":\"transaction\"}}\n{event}"),
        format!("{header}\n{{\"type\":\"client_report\"}}\n{event}"),
        format!("{header}\n{{}}\n{event}"),
        format!("{header}\n{{\"type\":\"event\",\"length\":3}}\n{event}"),
        format!("{header}\n{{\"type\":\"event\",\"length\":\"{}\"}}\n{event}", event.len()),
        format!("{header}\n{{\"type\":\"event\",\"type\":\"event\"}}\n{event}"),
        format!("{header}\n{item}\n[{event}]"),
        format!("{header}\n{item}\n\"{CANARY}\""),
        format!("{header}\n{item}\n{{\"level\":\"error\",\"level\":\"info\"}}"),
        format!("{header}\n{item}\n{event} x"),
    ]
    .into_iter()
    .map(String::into_bytes)
    .collect();
    refused.push(format!("{header}\n{item}\n{{\"message\":\"").into_bytes().into_iter().chain(*b"\xff\"}").collect());
    for body in &refused {
        let reply = home.reports.answer(body);
        assert_eq!((reply.status, json_of(&reply)), (400, json!({ "error": "invalid_report" })), "{}", String::from_utf8_lossy(body));
    }
    assert!(files(dir.path()).is_empty(), "nothing kept");
    assert!(home.tracked.sent().is_empty(), "nothing sent");
    assert_eq!(home.log.lines(), vec![String::from("home.report outcome=2 status=0 kept=0"); refused.len()]);
    // What the SDK does write is taken: a newline after the last line, the event's length, a header with a `dsn` or none.
    for body in [
        format!("{header}\n{item}\n{event}\n"),
        format!("{header}\n{{\"type\":\"event\",\"length\":{}}}\n{event}", event.len()),
        format!("{{\"dsn\":\"https://home@reports.home.invalid/1\"}}\n{item}\n{event}"),
        format!("{{}}\n{item}\n{{}}"),
    ] {
        assert_eq!(home.reports.answer(body.as_bytes()).status, 202, "{body}");
    }
}

#[test]
fn the_31st_report_in_a_rolling_hour_is_refused_and_kept_nowhere() {
    let dir = TempDir::new("hr-hour");
    let home = reporting(dir.path(), ours(), Some(200));
    let body = envelope(&json!({ "level": "error" }));
    for _ in 0..30 {
        assert_eq!(home.reports.answer(&body).status, 202);
    }
    home.now.store(AT + HOUR - 1, Ordering::SeqCst);
    let reply = home.reports.answer(&body);
    assert_eq!((reply.status, json_of(&reply)), (429, json!({ "error": "rate_limited" })));
    let copies = || fs::read_to_string(dir.path().join("reports-2026-11-06.log")).expect("the copies").lines().count();
    assert_eq!(copies(), 30, "the refused one isn't kept");
    sent_as_many(&home.tracked, 30);
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(home.tracked.sent().len(), 30, "nor sent");
    assert!(home.log.lines().contains(&String::from("home.report outcome=3 status=0 kept=0")));
    // An hour after the first, there is room again.
    home.now.store(AT + HOUR, Ordering::SeqCst);
    assert_eq!(home.reports.answer(&body).status, 202);
    assert_eq!(copies(), 31);
    sent_as_many(&home.tracked, 31);
}

/// Waits for the tracker to have been sent `count` reports, each on its own thread.
fn sent_as_many(tracked: &Tracked, count: usize) {
    let until = Instant::now() + Duration::from_secs(5);
    while tracked.sent().len() < count {
        assert!(Instant::now() < until, "{} of {count}", tracked.sent().len());
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn the_201st_report_in_a_utc_day_is_refused_and_the_next_day_takes_them_again() {
    let dir = TempDir::new("hr-day");
    // No tracker: each report taken is kept and answered `unavailable`, and no thread is started for it.
    let home = reporting(dir.path(), None, None);
    let body = envelope(&json!({ "level": "error" }));
    let start = DAY * MS_A_DAY;
    let mut taken = 0;
    for hour in 0..7 {
        home.now.store(start + hour * HOUR, Ordering::SeqCst);
        for _ in 0..30 {
            match home.reports.answer(&body).status {
                503 => taken += 1,
                429 => assert!(taken == 200, "refused at {taken}, in hour {hour}"),
                other => panic!("{other}"),
            }
        }
    }
    assert_eq!(taken, 200);
    assert_eq!(fs::read_to_string(dir.path().join("reports-2026-11-06.log")).expect("the copies").lines().count(), 200);
    home.now.store(start + MS_A_DAY, Ordering::SeqCst);
    let reply = home.reports.answer(&body);
    assert_eq!((reply.status, json_of(&reply)), (503, json!({ "error": "unavailable" })), "a new UTC day");
    assert!(dir.path().join("reports-2026-11-07.log").exists());
}

#[test]
fn a_build_with_no_address_keeps_the_copy_and_answers_unavailable() {
    let dir = TempDir::new("hr-none");
    let home = reporting(dir.path(), None, Some(200));
    let reply = home.reports.answer(&envelope(&sentry_event()));
    assert_eq!((reply.status, json_of(&reply)), (503, json!({ "error": "unavailable" })));
    let copy: Value = serde_json::from_str(fs::read_to_string(dir.path().join("reports-2026-11-06.log")).expect("the copy").trim_end()).expect("an event");
    assert_eq!(copy, scrubbed_event(&json!({ "component": "home", "site": "turn", "action": "web.read" })));
    assert!(home.tracked.sent().is_empty());
    assert_eq!(home.log.lines(), ["home.report outcome=4 status=0 kept=1"]);
}

#[test]
fn a_tracker_out_of_reach_is_logged_with_no_status_and_the_runtime_isnt_told() {
    let dir = TempDir::new("hr-unreached");
    let home = reporting(dir.path(), ours(), None);
    assert_eq!(home.reports.answer(&envelope(&json!({ "level": "error" }))).status, 202);
    logged(&home.log, "home.report outcome=1 status=0 kept=1");
    assert_eq!(home.tracked.sent().len(), 1, "one try");
}

#[test]
fn the_bridges_report_goes_to_the_agents_reports_with_or_without_a_keeper() {
    let dir = TempDir::new("hr-answers");
    let body = envelope(&json!({ "level": "error" }));
    let call = Call { method: "POST", target: "/report", headers: &[], body: &body };
    let given_none = Answers { keeper: None, local: Arc::new(Local::new(dir.path()).expect("a secret")) };
    assert_eq!(given_none.answer(Operation::Report, &call), Reply::error(503, "unavailable"), "an agent that gave its runtime no way for them");
    assert!(files(dir.path()).is_empty());
    let home = reporting(dir.path(), ours(), Some(202));
    let answers = Answers { keeper: None, local: Arc::new(Local::new(dir.path()).expect("a secret").with_reports(Arc::new(home.reports))) };
    let reply = answers.answer(Operation::Report, &call);
    assert_eq!((reply.status, json_of(&reply)), (202, json!({ "ok": true })));
    logged(&home.log, "home.report outcome=1 status=202 kept=1");
    assert_eq!(files(dir.path()), ["reports-2026-11-06.log"]);
}

// ---- The agent's own ----

/// A panic the agent's hook recorded at `file`:`line`, in a build of the staging channel.
fn a_panic(file: &str, line: u32) -> Record {
    Record::at_location(file, line, "0.0.0-staging.57", AT, 1)
}

/// The events the tracker was sent, in the order their threads sent them.
fn events_sent(tracked: &Tracked) -> Vec<Value> {
    let event = |asked: &Asked| -> Value {
        let body = String::from_utf8(asked.body.clone()).expect("text");
        serde_json::from_str(body.split('\n').nth(2).expect("the event's line")).expect("an event")
    };
    tracked.sent().iter().map(|(asked, _)| event(asked)).collect()
}

#[test]
fn every_event_the_agent_makes_is_one_the_scrub_keeps_whole() {
    let files = [
        "/Users/ana/sylo/apps/desktop/src-tauri/src/home/keeper.rs",
        "cargo-home/registry/src/index.crates.io-1949cf8c6b5b557f/tauri-2.12.1/src/app.rs",
        "/rustc/abc123/library/core/src/option.rs",
        "",
    ];
    let mut made: Vec<Value> = files.iter().map(|file| own::panic(&a_panic(file, 12))).collect();
    let fields = [("reason", 3), ("code", 9), ("failing", 1)];
    made.extend(own::FAILURES.iter().map(|failure| own::failure(failure, &fields, AT, "1.4.0")));
    for event in made {
        assert_eq!(home_event(&event), event, "nothing of it is dropped, nothing added");
        let site = event["tags"]["site"].as_str().expect("a site");
        assert!(site.starts_with(OWN_SITE) && scrub::is_code(site), "{site}");
        assert!(scrub::is_event_id(event["event_id"].as_str().expect("an id")));
    }
    let sites: Vec<&str> = own::FAILURES.iter().map(|failure| failure.site).chain([own::PANIC_SITE]).collect();
    assert!(sites.iter().enumerate().all(|(at, site)| !sites[at + 1..].contains(site)), "one site each: {sites:?}");
}

#[test]
fn a_panics_report_names_its_place_in_our_source_and_nothing_of_this_computer() {
    let event = own::panic(&a_panic("/Users/ana/sylo/apps/desktop/src-tauri/src/home/keeper.rs", 12));
    assert_eq!(event["tags"], json!({ "component": "home", "site": "agent.panic", "error_code": "app" }));
    let frame = json!({ "function": "app", "filename": "src-tauri/src/home/keeper.rs", "lineno": 12, "in_app": true });
    let exception = json!({ "type": "NativePanic", "mechanism": { "type": "panic", "handled": false }, "stacktrace": { "frames": [frame] } });
    assert_eq!(event["exception"], json!({ "values": [exception] }));
    assert_eq!((&event["release"], &event["level"], &event["platform"]), (&json!("desktop-0.0.0-staging.57"), &json!("error"), &json!("native")));
    assert_eq!(event["timestamp"].as_f64(), Some(1_793_970_245.006), "the panic's own time");
    assert_eq!(event["sdk"], json!({ "name": "sylo.home.agent", "version": "1" }));
    assert!(!event.to_string().contains("Users"), "{event}");
    let dependency = own::panic(&a_panic("cargo-home/registry/src/index.crates.io-1949cf8c6b5b557f/tauri-2.12.1/src/app.rs", 3));
    assert_eq!(dependency["exception"]["values"][0]["stacktrace"]["frames"][0]["in_app"], json!(false));
    assert_eq!(dependency["tags"]["error_code"], json!("dependency"));
    let nowhere = own::panic(&a_panic("", 0));
    assert_eq!(nowhere["exception"]["values"][0]["stacktrace"]["frames"][0], json!({ "function": "unknown", "lineno": 0, "in_app": false }));
}

#[test]
fn the_agents_panics_and_its_failures_leave_through_the_runtimes_sender_each_once_a_run() {
    let dir = TempDir::new("hr-own");
    let home = reporting(dir.path(), ours(), Some(200));
    let (tracked, log) = (Arc::clone(&home.tracked), Arc::clone(&home.log));
    let reports = Arc::new(home.reports);
    own::report_panics(&reports, &[a_panic("src/home/keeper.rs", 12), a_panic("src/hands/exec.rs", 40)]);
    let plain = Arc::new(Recorded::default());
    let sink = Reporting::with_clock(Arc::clone(&plain) as Arc<dyn Sink>, Arc::clone(&reports), "1.4.0", Box::new(|| AT));
    sink.event("home.runtime.ended", &[("code", 9), ("ms", 5), ("failing", 0)]);
    sink.event("home.runtime.ended", &[("code", 8), ("ms", 5), ("failing", 1)]);
    sink.event("home.runtime.ended", &[("code", 9), ("ms", 5), ("failing", 1)]);
    sink.event("home.runtime.refused", &[("reason", 3)]);
    sink.event("home.agent.started", &[]);
    assert_eq!(plain.lines().len(), 5, "each line logged as it came");
    sent_as_many(&tracked, 4);
    std::thread::sleep(Duration::from_millis(50));
    let mut tags: Vec<String> = events_sent(&tracked).iter().map(|event| event["tags"].to_string()).collect();
    tags.sort();
    let mut expected: Vec<String> = [
        json!({ "component": "home", "site": "agent.panic", "error_code": "app" }),
        json!({ "component": "home", "site": "agent.panic", "error_code": "hands" }),
        json!({ "component": "home", "site": "agent.runtime_failing", "error_code": 8 }),
        json!({ "component": "home", "site": "agent.component_refused", "error_code": 3 }),
    ]
    .iter()
    .map(Value::to_string)
    .collect();
    expected.sort();
    assert_eq!(tags, expected, "a runtime that isn't failing yet is no report, and one that is, is one a run");
    let copies = fs::read_to_string(dir.path().join("reports-2026-11-06.log")).expect("the copies");
    assert_eq!(copies.lines().count(), 4);
    for (asked, _) in tracked.sent() {
        assert_eq!(
            asked.url, "https://errors.sylo.im/api/42/envelope/?sentry_key=abc123&sentry_version=7&sentry_client=sylo-home%2F1",
            "the runtime's address"
        );
    }
    logged(&log, "home.report.own outcome=1 status=200 kept=1");
    assert!(log.lines().iter().all(|line| line == "home.report.own outcome=1 status=200 kept=1"), "{:?}", log.lines());
}

#[test]
fn the_agent_reports_ten_a_utc_day_whatever_its_restarts_and_the_runtimes_reports_are_not_held_by_them() {
    let dir = TempDir::new("hr-own-day");
    let first = reporting(dir.path(), None, None);
    let event = || own::panic(&a_panic("src/main.rs", 3));
    for _ in 0..11 {
        first.reports.own(&event());
    }
    let lines = first.log.lines();
    assert_eq!(lines.iter().filter(|line| *line == "home.report.own outcome=4 status=0 kept=1").count(), 10, "{lines:?}");
    assert_eq!(lines.last().map(String::as_str), Some("home.report.own outcome=3 status=0 kept=0"));
    // A start again, as after a panic at start: the day is counted from its copies.
    let again = reporting(dir.path(), None, None);
    again.reports.own(&event());
    assert_eq!(again.log.lines(), ["home.report.own outcome=3 status=0 kept=0"]);
    assert_eq!(again.reports.answer(&envelope(&json!({ "level": "error" }))).status, 503, "the runtime's is taken all the same");
    again.now.store(AT + MS_A_DAY, Ordering::SeqCst);
    again.reports.own(&event());
    assert_eq!(again.log.lines().last().map(String::as_str), Some("home.report.own outcome=4 status=0 kept=1"), "a new UTC day");
}

#[test]
fn an_own_report_with_no_copy_isnt_sent_and_whatever_else_it_holds_is_scrubbed() {
    let dir = TempDir::new("hr-own-unkept");
    let nowhere = reporting(&dir.path().join("not made"), ours(), Some(200));
    nowhere.reports.own(&own::panic(&a_panic("src/main.rs", 3)));
    assert_eq!(nowhere.log.lines(), ["home.report.own outcome=6 status=0 kept=0"]);
    assert!(nowhere.tracked.sent().is_empty(), "its copy is what its day's limit counts");
    assert_eq!(nowhere.reports.answer(&envelope(&json!({ "level": "error" }))).status, 202, "the runtime's leaves without one, as before");
    sent_as_many(&nowhere.tracked, 1);
    let home = reporting(dir.path(), ours(), Some(200));
    let mut event = own::panic(&a_panic("src/main.rs", 3));
    event["message"] = Value::from(CANARY);
    event["tags"]["note"] = Value::from(CANARY);
    event["tags"]["component"] = Value::from("desktop-native");
    event["exception"]["values"][0]["value"] = Value::from(CANARY);
    home.reports.own(&event);
    sent_as_many(&home.tracked, 1);
    let sent = events_sent(&home.tracked);
    assert!(!sent[0].to_string().contains(CANARY), "{}", sent[0]);
    assert_eq!(sent[0]["tags"], json!({ "component": "home", "site": "agent.panic", "error_code": "app" }));
}

/// A tracker that takes its time to answer.
struct Slow(Arc<Tracked>);

impl Network for Slow {
    fn send(&self, asked: &Asked, keep: &[&str]) -> Result<Answered, Unreached> {
        std::thread::sleep(Duration::from_millis(300));
        self.0.send(asked, keep)
    }
}

#[test]
fn an_agent_that_ends_waits_for_the_reports_on_their_way() {
    let dir = TempDir::new("hr-settle");
    let (tracked, log) = (Tracked::answering(Some(200)), Arc::new(Recorded::default()));
    let sink: Arc<dyn Sink> = Arc::clone(&log) as Arc<dyn Sink>;
    let reports = Reports::new(dir.path(), ours(), Arc::new(Slow(Arc::clone(&tracked))), Box::new(|| AT), sink);
    reports.own(&own::panic(&a_panic("src/main.rs", 3)));
    assert!(log.lines().is_empty(), "on its way");
    super::settle();
    assert_eq!(log.lines(), ["home.report.own outcome=1 status=200 kept=1"], "sent by the time it returns");
    assert_eq!(tracked.sent().len(), 1);
}
