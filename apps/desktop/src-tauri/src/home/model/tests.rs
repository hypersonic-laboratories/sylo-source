//! The bridge's side of the model: the header that names the kind of app, and the answer it makes of what `local_model::forward` gives. The forwarding itself
//! (targets, the test, redirects, keys, cancelling) is `local_model::forward`'s, tested there.

use std::io::Read;
use std::time::Duration;

use serde_json::json;

use super::forward;
use crate::hands::testing::TempDir;
use crate::home::operations::{Answered, Call};
use crate::local_model::App;
use crate::local_model::choice::{Choice, Files};
use crate::local_model::http::{Cancel, Waits};
use crate::local_model::stub::{Stub, bytes, json_reply, open_head};
use crate::local_model::target::Target;

const WAITS: Waits = Waits { connect: Duration::from_millis(500), first_byte: Duration::from_secs(5), idle: Duration::from_secs(5) };
const BODY: &[u8] = br#"{"model":"m","messages":[]}"#;

fn call_with(files: &Files, headers: &[(String, String)]) -> Answered {
    forward(&Call { method: "POST", target: "/model", headers, body: BODY }, files, 1, WAITS, &Cancel::new())
}

fn named(app: &str) -> Vec<(String, String)> {
    vec![(String::from("x-local-app"), app.to_owned()), (String::from("content-type"), String::from("application/json"))]
}

fn chosen(dir: &TempDir, app: App, port: u16) -> Files {
    let files = Files::under(dir.path());
    files.write(&Choice { app, target: Target::loopback(port), model: String::from("m"), context: 32_768, keyed: false }, None).expect("written");
    files
}

#[test]
fn the_header_names_the_app_and_only_its_type_is_passed_back_streamed() {
    let stub = Stub::start(|_| vec![open_head(200, "application/x-ndjson"), bytes("{\"a\":1}\n")]);
    let dir = TempDir::new("hm-stream");
    let files = chosen(&dir, App::Ollama, stub.port());
    let Answered::Stream(mut streamed) = call_with(&files, &named("ollama")) else { panic!("streamed") };
    assert_eq!(streamed.status, 200);
    assert_eq!(streamed.headers, [(String::from("content-type"), String::from("application/x-ndjson"))], "only the type is passed on");
    let mut text = String::new();
    streamed.body.read_to_string(&mut text).expect("a body");
    assert_eq!(text, "{\"a\":1}\n");
}

#[test]
fn a_header_that_names_no_kind_or_another_one_sends_nothing_and_says_why() {
    let stub = Stub::start(|_| json_reply(200, &json!({})));
    let dir = TempDir::new("hm-refusals");
    let files = Files::under(dir.path());
    let whole = |answered: Answered| match answered {
        Answered::Whole(reply) => (reply.status, String::from_utf8(reply.body).expect("text")),
        Answered::Stream(_) => panic!("streamed"),
    };
    assert_eq!(whole(call_with(&files, &named("ollama"))), (503, String::from(r#"{"error":"not_set"}"#)));
    let files = chosen(&dir, App::Ollama, stub.port());
    assert_eq!(whole(call_with(&files, &named("lmstudio"))), (409, String::from(r#"{"error":"changed"}"#)));
    assert_eq!(whole(call_with(&files, &named("openai"))), (409, String::from(r#"{"error":"changed"}"#)));
    assert_eq!(whole(call_with(&files, &named("other"))), (400, String::from(r#"{"error":"bad_request"}"#)));
    assert_eq!(whole(call_with(&files, &[])).0, 400, "no header names the app");
    assert!(stub.requests().is_empty());
}

#[test]
fn the_live_limits_are_the_edges_own() {
    // never longer than the edge's own for a local model (apps/edge/src/model/stream-fn.ts LOCAL_LIMITS: firstTokenMs 90_000, idleMs 60_000, totalMs 600_000)
    assert_eq!((super::LIVE.connect, super::LIVE.first_byte, super::LIVE.idle), (Duration::from_secs(3), Duration::from_secs(90), Duration::from_secs(60)));
    assert_eq!(super::TOTAL, Duration::from_secs(600));
}
