//! The device-host spec's vectors, run against this host: every case of `check_args`, `classify`, `summarize`, `decide`, `preview_content`, `preview_inside`, `session_title` and `sessions_line`. Its claim in
//! crypto/vectors/coverage.json names exactly what runs here, which crypto/vectors/tests/coverage.rs holds every vector file to.

use serde_json::{Value, json};

use super::code::preview::{self, Content};
use super::code::sessions::reach_words;
use super::code::shared::title::{self, Names};
use super::ops::{self, OPS, OpClass};
use super::policy::{self, Call, Decision, Facts, Policy, TaskGrant};
use super::sensitive::Element;

const VECTORS: &str = include_str!("../../../../../docs/specs/device-host/v1.vectors.json");
const RUST_CLAIMS: &str = include_str!("../../../../../crypto/vectors/coverage.json");
/// This runner's name in crypto/vectors/coverage.json.
const RUNNER: &str = "desktop host (Rust)";
const OPERATIONS: [&str; 8] = ["check_args", "classify", "summarize", "decide", "preview_content", "preview_inside", "session_title", "sessions_line"];

fn hex_of(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn cases() -> Vec<Value> {
    let file: Value = serde_json::from_str(VECTORS).expect("the device-host vectors parse");
    assert_eq!((file["spec"].as_str(), file["version"].as_str()), (Some("device-host"), Some("1.6")));
    file["cases"].as_array().expect("cases").clone()
}

/// Arguments that check for `op`: those of its first accepted `check_args` case.
pub fn sample_args(op: &str) -> Value {
    cases()
        .into_iter()
        .find(|case| case["operation"] == "check_args" && case["inputs"]["op"] == op && case.get("expected").is_some())
        .map(|case| case["inputs"]["args"].clone())
        .unwrap_or_else(|| panic!("no accepted check_args case for {op}"))
}

fn text<'a>(value: &'a Value, name: &str) -> &'a str {
    value[name].as_str().unwrap_or_else(|| panic!("`{name}` is text in {value}"))
}

/// The facts of a `decide` case, read strictly: a member this runner doesn't know fails the case rather than going unread.
fn facts_of(value: &Value) -> Facts {
    let members = value.as_object().expect("facts are an object");
    let flag = |name: &str| members.get(name).is_some_and(|value| value.as_bool().expect("a boolean fact"));
    let texts = |name: &str| {
        members
            .get(name)
            .map_or_else(Vec::new, |value| value.as_array().expect("a list").iter().map(|item| String::from(item.as_str().expect("text"))).collect())
    };
    let known = [
        "expired",
        "fullDisk",
        "app",
        "locked",
        "home",
        "paths",
        "secureField",
        "element",
        "textField",
        "systemMenu",
        "exists",
        "script",
        "rateLimited",
        "askCooldown",
        "grants",
    ];
    for name in members.keys() {
        assert!(known.contains(&name.as_str()), "a fact this runner doesn't read: {name}");
    }
    Facts {
        expired: flag("expired"),
        full_disk: flag("fullDisk"),
        app: members.get("app").map(|app| String::from(app.as_str().expect("an app"))),
        locked: flag("locked"),
        home: members.get("home").map(|home| String::from(home.as_str().expect("a home folder"))),
        paths: texts("paths"),
        secure_field: flag("secureField"),
        element: members
            .get("element")
            .map(|element| Element { button: element["button"].as_bool().expect("button"), label: String::from(text(element, "label")) }),
        text_field: flag("textField"),
        system_menu: flag("systemMenu"),
        exists: flag("exists"),
        script: flag("script"),
        rate_limited: flag("rateLimited"),
        ask_cooldown: flag("askCooldown"),
        slack_code: flag("slackCode"),
        grants: members.get("grants").map_or_else(Vec::new, |grants| {
            grants
                .as_array()
                .expect("grants")
                .iter()
                .map(|grant| TaskGrant { target: String::from(text(grant, "target")), class: OpClass::from_name(text(grant, "class")).expect("a class") })
                .collect()
        }),
    }
}

/// What a case gives, in the vectors' terms: its `expected` object, or its `error` code as `{"error": code}`.
fn outcome(case: &Value) -> Value {
    let inputs = &case["inputs"];
    let op = || text(inputs, "op");
    let refused = |code: ops::Code| json!({"error": code.name()});
    match text(case, "operation") {
        "check_args" => ops::check_args(op(), &inputs["args"]).map_or_else(|refusal| refused(refusal.code()), |_| json!({"accepted": true})),
        "classify" => ops::classify(op()).map_or_else(
            || refused(ops::Code::Unsupported),
            |traits| {
                let mut row = json!({"class": traits.class.name(), "floor": traits.floor.name(), "locked": traits.locked.name(), "budgetMs": traits.budget_ms});
                if traits.person_only {
                    row["personOnly"] = json!(true);
                }
                row
            },
        ),
        "summarize" => ops::summarize(op(), &inputs["args"]).map_or_else(
            |refusal| refused(refusal.code()),
            |summary| {
                let fields: Vec<Value> = summary.fields.into_iter().map(|(name, value)| json!({"name": name, "value": value})).collect();
                json!({"kind": summary.kind.map(ops::ActionKind::name), "fields": fields})
            },
        ),
        "decide" => {
            let policy = Policy::from_json(&inputs["policy"]).expect("the case's policy reads");
            let call = &inputs["call"];
            let decided =
                policy::decide(&policy, &Call { op: text(call, "op"), args: &call["args"], origin: text(call, "origin") }, &facts_of(&inputs["facts"]));
            match decided {
                Ok(Decision::Allow(grant)) => json!({"verdict": "allow", "grant": grant.name()}),
                Ok(Decision::Ask { offer, names, .. }) => json!({"verdict": "ask", "offer": offer.is_some(), "names": names.is_some()}),
                Err(code) => refused(code),
            }
        }
        // Rule 116, item 3: what a file's bytes are for a preview, from the name and the bytes alone.
        "preview_content" => {
            let hex = text(&inputs["bytes"], "hex");
            let bytes: Vec<u8> = (0..hex.len()).step_by(2).map(|at| u8::from_str_radix(&hex[at..at + 2], 16).expect("hex")).collect();
            match preview::classify(text(inputs, "name"), &bytes) {
                Content::Text(masked) => json!({"gives": "text", "detail": null, "text": String::from_utf8(masked).expect("masked text is text")}),
                // What is handed out is said only when it is not the file itself: a picture without what does not draw it, an Office file with its
                // secrets masked.
                Content::Drawn(sent) if sent == bytes => json!({"gives": "bytes", "detail": null, "text": null}),
                Content::Drawn(sent) => json!({"gives": "bytes", "detail": null, "text": null, "sent": {"hex": hex_of(&sent)}}),
                Content::PageText(masked) => {
                    json!({"gives": "text", "detail": null, "text": String::from_utf8(masked).expect("masked text is text"), "nameAfter": preview::TEXT_NAME})
                }
                Content::Refused | Content::Stopped => json!({"gives": "nothing", "detail": "not_previewable", "text": null}),
            }
        }
        // Rule 116, item 2: whether a real path is one of the folders or inside one.
        "preview_inside" => {
            let roots: Vec<String> = inputs["roots"].as_array().expect("roots").iter().map(|root| String::from(root.as_str().expect("a root"))).collect();
            json!({"inside": preview::inside(text(inputs, "path"), &roots)})
        }
        // Rule 124, item 5: the name of a session from every name it can have.
        "session_title" => {
            let names = Names {
                index: text(inputs, "index"),
                desktop_user: text(inputs, "desktopUser"),
                custom: text(inputs, "custom"),
                desktop: text(inputs, "desktop"),
                ai: text(inputs, "ai"),
                registry: text(inputs, "registry"),
                folder: text(inputs, "folder"),
            };
            json!({"title": title::resolve(&names, || String::from(text(inputs, "firstWords")))})
        }
        // Rule 124: what a `code_sessions` line says between its state and its folder.
        "sessions_line" => {
            let elsewhere = match text(inputs, "elsewhere") {
                "no" => None,
                program => Some(program),
            };
            let needs = Some(text(inputs, "needs")).filter(|place| !place.is_empty());
            let reach =
                reach_words(inputs["readable"] == true, needs, inputs["unguarded"] == true, elsewhere, inputs["deliver"] == true, inputs["release"] == true);
            json!({"reach": reach})
        }
        other => panic!("no runner here for `{other}`"),
    }
}

#[test]
fn device_host_vectors() {
    let cases = cases();
    let mut failures = Vec::new();
    for case in &cases {
        let expected = case.get("expected").cloned().unwrap_or_else(|| json!({"error": case["error"]}));
        let got = outcome(case);
        if got != expected {
            failures.push(format!("{}: expected {expected}, got {got}", text(case, "id")));
        }
    }
    for operation in OPERATIONS {
        assert!(cases.iter().any(|case| case["operation"] == operation), "no {operation} case");
    }
    assert!(failures.is_empty(), "{} of {} cases failed:\n{}", failures.len(), cases.len(), failures.join("\n"));
}

#[test]
fn claims_exactly_the_cases_it_runs() {
    let claims: Value = serde_json::from_str(RUST_CLAIMS).expect("the Rust side's claims file parses");
    let ours: Vec<&Value> = claims["claims"].as_array().expect("claims").iter().filter(|claim| claim["runner"] == RUNNER).collect();
    assert_eq!(ours.len(), 1, "one claim for this runner");
    assert_eq!(ours[0]["spec"], "device-host");
    assert_eq!(ours[0]["operations"], json!(OPERATIONS), "every operation, in the order this runner runs them");
    assert!(ours[0].get("cases").is_none(), "every case of each");
    let ran: Vec<String> = cases().iter().map(|case| String::from(text(case, "operation"))).collect();
    assert!(ran.iter().all(|operation| OPERATIONS.contains(&operation.as_str())), "a vector operation this runner doesn't run");
    let pending = claims["pending"].as_array().expect("pending");
    assert!(!pending.iter().any(|entry| entry["spec"] == "device-host"), "nothing of the device-host spec is pending");
}

// So an op can't be added to the table here, or to the spec's, without the other.
#[test]
fn classifies_accepts_and_summarizes_every_op_of_the_table_and_no_other() {
    let cases = cases();
    for operation in ["check_args", "classify", "summarize"] {
        let mut named: Vec<&str> =
            cases.iter().filter(|case| case["operation"] == operation && case.get("expected").is_some()).map(|case| text(&case["inputs"], "op")).collect();
        named.sort_unstable();
        named.dedup();
        let mut table: Vec<&str> = OPS.iter().map(|op| op.name).collect();
        table.sort_unstable();
        assert_eq!(named, table, "{operation}");
    }
}

/// The `session_title` cases are the contract Sylo RS is held to as well: its tests pin the same digest, so a change here fails there until its copy follows.
pub const SESSION_TITLE_DIGEST: &str = "d98abe88b54cd5929507789ceb0357cb5656c3d74a127c58d61759188a7ff8f2";

#[test]
fn the_session_title_cases_are_the_ones_sylo_rs_pins() {
    let group: Vec<Value> = cases().into_iter().filter(|case| case["operation"] == "session_title").collect();
    assert!(group.len() >= 10);
    let digest = super::code::sha256::hex(serde_json::to_string(&group).expect("the group prints").as_bytes());
    assert_eq!(digest, SESSION_TITLE_DIGEST, "the title vectors changed: Sylo RS pins this digest and its copy of the cases");
}
