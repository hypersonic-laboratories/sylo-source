use std::io::Read;
use std::time::{Duration, Instant};

use serde_json::json;

use super::{LIVE, Passed, Refused, TOTAL, forward};
use crate::hands::testing::TempDir;
use crate::local_model::App;
use crate::local_model::choice::{Choice, FILE, FOLDER, Files, key_name};
use crate::local_model::http::{Cancel, Waits};
use crate::local_model::stub::{Gate, Piece, Stub, bytes, chunk, chunked_head, json_reply, keystore, last_chunk, open_head, unused_port};
use crate::local_model::target::Target;

const WAITS: Waits = Waits { connect: Duration::from_millis(500), first_byte: Duration::from_secs(5), idle: Duration::from_secs(5) };
const BODY: &[u8] = br#"{"model":"m","messages":[]}"#;

fn files(dir: &TempDir) -> Files {
    Files::under(dir.path())
}

fn ask(files: &Files, app: &str, body: &[u8], runtime: u16, waits: Waits) -> Result<Passed, Refused> {
    ask_with(files, app, body, runtime, waits, &Cancel::new())
}

fn ask_with(files: &Files, app: &str, body: &[u8], runtime: u16, waits: Waits, cancel: &Cancel) -> Result<Passed, Refused> {
    forward(files, App::parse(app), body, runtime, waits, cancel)
}

fn choice(app: App, port: u16) -> Choice {
    Choice { app, target: Target::loopback(port), model: String::from("m"), context: 32_768, keyed: false }
}

fn chosen(dir: &TempDir, app: App, port: u16) {
    files(dir).write(&choice(app, port), None).expect("written");
}

/// The status and code of a call that was refused.
fn whole(answered: Result<Passed, Refused>) -> (u16, &'static str) {
    match answered {
        Err(refused) => (refused.status, refused.code),
        Ok(passed) => panic!("streamed {}", passed.status),
    }
}

fn streamed(answered: Result<Passed, Refused>) -> Passed {
    match answered {
        Ok(passed) => passed,
        Err(refused) => panic!("refused: {} {}", refused.status, refused.code),
    }
}

fn read_all(mut passed: Passed) -> String {
    let mut out = String::new();
    passed.body.read_to_string(&mut out).expect("a body");
    out
}

#[test]
fn a_call_is_forwarded_unchanged_to_the_apps_chat_route_and_streams_before_the_app_is_done() {
    let release = Gate::default();
    let held = release.clone();
    let stub = Stub::start(move |request| {
        assert_eq!(request.path, "/api/chat");
        vec![chunked_head(200, "application/x-ndjson"), chunk("{\"a\":1}\n"), Piece::Wait(held.clone()), chunk("{\"done\":true}\n"), last_chunk()]
    });
    let dir = TempDir::new("model-stream");
    chosen(&dir, App::Ollama, stub.port());
    let mut answer = streamed(ask(&files(&dir), "ollama", BODY, 1, WAITS));
    assert_eq!(answer.status, 200);
    assert_eq!(answer.content_type.as_deref(), Some("application/x-ndjson"), "only the type is passed on");
    let began = Instant::now();
    let mut first = [0_u8; 64];
    let read = answer.body.read(&mut first).expect("the first piece");
    assert_eq!(&first[..read], b"{\"a\":1}\n", "arrives while the app has not finished");
    assert!(began.elapsed() < Duration::from_secs(4));
    release.open();
    let mut rest = String::new();
    answer.body.read_to_string(&mut rest).expect("the rest");
    assert_eq!(rest, "{\"done\":true}\n");
    let sent = &stub.requests()[0];
    assert_eq!((sent.method.as_str(), sent.body.as_slice()), ("POST", BODY), "the body unchanged");
    assert_eq!(sent.header("content-type"), Some("application/json"));
}

#[test]
fn lm_studio_goes_to_the_openai_route_and_an_unframed_body_runs_to_the_close() {
    let stub = Stub::start(|request| {
        assert_eq!(request.path, "/v1/chat/completions");
        vec![open_head(200, "text/event-stream"), bytes("data: {}\n\n"), bytes("data: [DONE]\n\n")]
    });
    let dir = TempDir::new("model-studio");
    chosen(&dir, App::LmStudio, stub.port());
    let answer = streamed(ask(&files(&dir), "lmstudio", BODY, 1, WAITS));
    assert_eq!(answer.content_type.as_deref(), Some("text/event-stream"));
    assert_eq!(read_all(answer), "data: {}\n\ndata: [DONE]\n\n");
}

#[test]
fn what_the_app_answers_with_an_error_is_passed_through_with_its_status() {
    let stub = Stub::start(|_| json_reply(404, &json!({"error": "model 'm' not found"})));
    let dir = TempDir::new("model-404");
    chosen(&dir, App::Ollama, stub.port());
    let answer = streamed(ask(&files(&dir), "ollama", BODY, 1, WAITS));
    assert_eq!(answer.status, 404);
    assert_eq!(read_all(answer), r#"{"error":"model 'm' not found"}"#);
}

#[test]
fn a_chunked_answer_from_the_app_is_read_by_its_chunks() {
    let stub = Stub::start(|_| vec![chunked_head(200, "text/plain"), chunk("hel"), chunk("lo, "), chunk("world"), last_chunk()]);
    let dir = TempDir::new("model-chunked");
    chosen(&dir, App::Ollama, stub.port());
    assert_eq!(read_all(streamed(ask(&files(&dir), "ollama", BODY, 1, WAITS))), "hello, world");
}

#[test]
fn nothing_is_sent_without_a_choice_for_a_changed_one_or_a_bad_request() {
    let stub = Stub::start(|_| json_reply(200, &json!({})));
    let dir = TempDir::new("model-refusals");
    assert_eq!(whole(ask(&files(&dir), "ollama", BODY, 1, WAITS)), (503, "not_set"));
    chosen(&dir, App::Ollama, stub.port());
    assert_eq!(whole(ask(&files(&dir), "lmstudio", BODY, 1, WAITS)), (409, "changed"), "the header says another app than the file");
    assert_eq!(whole(ask(&files(&dir), "other", BODY, 1, WAITS)), (400, "bad_request"));
    assert_eq!(whole(ask(&files(&dir), "ollama", b"", 1, WAITS)), (400, "bad_request"));
    assert_eq!(whole(forward(&files(&dir), None, BODY, 1, WAITS, &Cancel::new())).0, 400, "no kind of app is named");
    assert!(stub.requests().is_empty(), "none of these reached the app");
}

/// A choice file as this computer writes it, for `target`.
fn file_for(dir: &TempDir, app: &str, ip: &str, port: u64, prefix: &str) {
    let text =
        json!({"v": 2, "app": app, "target": {"ip": ip, "port": port, "prefix": prefix}, "model": "m", "context": 32768, "keyed": false, "tested": true});
    std::fs::create_dir_all(dir.path().join(FOLDER)).expect("a folder");
    std::fs::write(dir.path().join(FOLDER).join(FILE), text.to_string()).expect("a file");
}

#[test]
fn the_runtimes_own_port_a_privileged_port_and_a_file_that_names_anything_else_are_never_targets() {
    let stub = Stub::start(|_| json_reply(200, &json!({})));
    let dir = TempDir::new("model-targets");
    chosen(&dir, App::Ollama, stub.port());
    assert_eq!(whole(ask(&files(&dir), "ollama", BODY, stub.port(), WAITS)).0, 503, "the runtime's port, where the keeper's secret is served");
    for (ip, port) in [("localhost", 80), ("127.0.0.1", 1023), ("127.0.0.1", 0), ("127.0.0.1", 70_000)] {
        file_for(&dir, "ollama", ip, port, "");
        assert_eq!(whole(ask(&files(&dir), "ollama", BODY, 1, WAITS)), (503, "not_set"), "{ip}:{port}");
    }
    assert!(stub.requests().is_empty());
}

#[test]
fn a_file_naming_a_host_name_or_a_public_address_is_no_choice_and_nothing_is_sent() {
    let stub = Stub::start(|_| json_reply(200, &json!({})));
    let dir = TempDir::new("model-names");
    for (ip, why) in [
        ("example.com", "a host name"),
        ("localhost.evil.test", "a name that starts like the loopback"),
        ("8.8.8.8", "a public address"),
        ("169.254.169.254", "the cloud metadata address"),
        ("0.0.0.0", "every address"),
        ("224.0.0.1", "multicast"),
        ("fe80::1", "link-local"),
        ("::ffff:8.8.8.8", "a public address in its mapped form"),
        ("2001:4860:4860::8888", "a public IPv6 address"),
        ("", "nothing"),
    ] {
        file_for(&dir, "openai", ip, 8000, "/v1");
        assert_eq!(whole(ask(&files(&dir), "openai", BODY, 1, WAITS)), (503, "not_set"), "{why}: {ip}");
    }
    assert!(stub.requests().is_empty(), "none of these reached anything");
    // and the same file at an address the rule takes is a choice (nothing answers there, which is another answer)
    file_for(&dir, "openai", "127.0.0.1", u64::from(stub.port()), "/v1");
    assert_eq!(streamed(ask(&files(&dir), "openai", BODY, 1, WAITS)).status, 200);
}

#[test]
fn an_openai_app_is_called_on_its_chat_route_under_the_typed_prefix_and_gets_its_key_as_a_bearer_token_and_nothing_else_of_ours() {
    let stub = Stub::start(|_| vec![open_head(200, "text/event-stream"), bytes("data: {}\n\n"), bytes("data: [DONE]\n\n")]);
    let dir = TempDir::new("model-openai");
    let keys = keystore(dir.path());
    let files = Files::under(dir.path()).with_keys(keys);
    let chosen = Choice {
        app: App::OpenAi,
        target: Target::parse(&format!("127.0.0.1:{}/openai/v1", stub.port()), 0).expect("an address"),
        model: String::from("m"),
        context: 32_768,
        keyed: true,
    };
    files.write(&chosen, Some("sk-test_123")).expect("written with its key");
    let answer = streamed(forward(&files, Some(App::OpenAi), BODY, 1, WAITS, &Cancel::new()));
    assert_eq!(answer.content_type.as_deref(), Some("text/event-stream"));
    assert_eq!(read_all(answer), "data: {}\n\ndata: [DONE]\n\n");
    let sent = &stub.requests()[0];
    assert_eq!((sent.method.as_str(), sent.path.as_str()), ("POST", "/openai/v1/chat/completions"));
    assert_eq!(sent.header("authorization"), Some("Bearer sk-test_123"));
    assert_eq!(sent.header("host"), Some(format!("127.0.0.1:{}", stub.port()).as_str()));
    let kept = std::fs::read_to_string(dir.path().join(FOLDER).join(FILE)).expect("the file");
    assert!(!kept.contains("sk-test_123"), "the key is in the keystore, never the file");
    files.forget().expect("forgotten");
    assert!(files.key(&chosen.target).is_none() && files.read(1).is_none(), "the choice and the key go together");
}

#[test]
fn a_keyed_choice_whose_key_is_gone_is_not_sent_without_it() {
    let stub = Stub::start(|_| json_reply(200, &json!({})));
    let dir = TempDir::new("model-key-gone");
    let files = Files::under(dir.path()).with_keys(keystore(dir.path()));
    let keyed = Choice {
        app: App::OpenAi,
        target: Target::parse(&format!("127.0.0.1:{}/v1", stub.port()), 0).expect("an address"),
        model: String::from("m"),
        context: 32_768,
        keyed: true,
    };
    files.write(&keyed, Some("k")).expect("written");
    keystore(dir.path()).erase(&key_name());
    assert_eq!(whole(forward(&files, Some(App::OpenAi), BODY, 1, WAITS, &Cancel::new())), (503, "not_set"));
    assert!(stub.requests().is_empty());
}

#[test]
fn a_key_stored_for_one_address_is_not_sent_to_another_the_file_comes_to_name() {
    let there = Stub::start(|_| json_reply(200, &json!({})));
    let here = Stub::start(|_| json_reply(200, &json!({})));
    let dir = TempDir::new("model-key-moved");
    let files = Files::under(dir.path()).with_keys(keystore(dir.path()));
    let keyed = |stub: &Stub| Choice {
        app: App::OpenAi,
        target: Target::parse(&format!("127.0.0.1:{}/v1", stub.port()), 0).expect("an address"),
        model: String::from("m"),
        context: 32_768,
        keyed: true,
    };
    files.write(&keyed(&there), Some("sk-for-there")).expect("written");
    // the file comes to name the other address, with no key written for it
    let moved = json!({"v": 2, "app": "openai", "target": {"ip": "127.0.0.1", "port": here.port(), "prefix": "/v1"}, "model": "m", "context": 32768, "keyed": true, "tested": true});
    std::fs::write(dir.path().join(FOLDER).join(FILE), moved.to_string()).expect("rewritten");
    assert_eq!(whole(forward(&files, Some(App::OpenAi), BODY, 1, WAITS, &Cancel::new())), (503, "not_set"));
    assert!(here.requests().is_empty() && there.requests().is_empty(), "the key went nowhere");
}

#[test]
fn an_app_that_is_not_running_is_told_so() {
    let dir = TempDir::new("model-off");
    chosen(&dir, App::Ollama, unused_port());
    assert_eq!(whole(ask(&files(&dir), "ollama", BODY, 1, WAITS)), (503, "not_running"));
}

#[test]
fn a_redirect_is_not_followed_and_not_passed_on() {
    let elsewhere = Stub::start(|_| json_reply(200, &json!({"reached": true})));
    let target = format!("http://127.0.0.1:{}/api/chat", elsewhere.port());
    let stub = Stub::start(move |_| vec![bytes(&format!("HTTP/1.1 307 X\r\nlocation: {target}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"))]);
    let dir = TempDir::new("model-redirect");
    chosen(&dir, App::Ollama, stub.port());
    assert_eq!(whole(ask(&files(&dir), "ollama", BODY, 1, WAITS)), (502, "bad_upstream"));
    assert!(elsewhere.requests().is_empty(), "the other address was never asked");
}

#[test]
fn a_redirect_from_an_openai_app_is_not_followed_and_takes_no_key_anywhere() {
    let elsewhere = Stub::start(|_| json_reply(200, &json!({"reached": true})));
    let target = format!("http://127.0.0.1:{}/v1/chat/completions", elsewhere.port());
    let stub = Stub::start(move |_| vec![bytes(&format!("HTTP/1.1 302 X\r\nlocation: {target}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"))]);
    let dir = TempDir::new("model-redirect-openai");
    let files = Files::under(dir.path()).with_keys(keystore(dir.path()));
    let chosen = Choice {
        app: App::OpenAi,
        target: Target::parse(&format!("127.0.0.1:{}/v1", stub.port()), 0).expect("an address"),
        model: String::from("m"),
        context: 32_768,
        keyed: true,
    };
    files.write(&chosen, Some("sk-secret")).expect("written");
    assert_eq!(whole(forward(&files, Some(App::OpenAi), BODY, 1, WAITS, &Cancel::new())), (502, "bad_upstream"));
    assert_eq!(stub.requests().len(), 1);
    assert!(elsewhere.requests().is_empty(), "the other address was never asked, and the key never went there");
}

#[test]
fn an_app_that_does_not_answer_in_time_is_a_timeout_and_one_that_stalls_mid_stream_ends_the_body() {
    let gate = Gate::default();
    let held = gate.clone();
    let slow = Stub::start(move |_| vec![Piece::Wait(held.clone())]);
    let dir = TempDir::new("model-timeout");
    chosen(&dir, App::Ollama, slow.port());
    let waits = Waits { connect: Duration::from_millis(500), first_byte: Duration::from_millis(300), idle: Duration::from_millis(300) };
    assert_eq!(whole(ask(&files(&dir), "ollama", BODY, 1, waits)), (504, "timeout"));
    gate.open();

    let gate = Gate::default();
    let held = gate.clone();
    let stalls = Stub::start(move |_| vec![chunked_head(200, "application/x-ndjson"), chunk("one\n"), Piece::Wait(held.clone())]);
    chosen(&dir, App::Ollama, stalls.port());
    let mut answer = streamed(ask(&files(&dir), "ollama", BODY, 1, waits));
    let mut buffer = [0_u8; 16];
    let read = answer.body.read(&mut buffer).expect("what came");
    assert_eq!(&buffer[..read], b"one\n");
    let began = Instant::now();
    let error = answer.body.read(&mut buffer).expect_err("then the idle limit");
    assert!(crate::local_model::http::timed_out(&error) && began.elapsed() < Duration::from_secs(3), "{error:?}");
    gate.open();
}

#[test]
fn the_apps_default_ports_and_the_live_limits_are_the_contracts() {
    assert_eq!((App::Ollama.default_port(), App::LmStudio.default_port(), App::OpenAi.default_port()), (Some(11434), Some(1234), None));
    // never longer than the edge's own for a local model (apps/edge/src/model/stream-fn.ts LOCAL_LIMITS: firstTokenMs 90_000, idleMs 60_000, totalMs 600_000)
    assert_eq!((LIVE.connect, LIVE.first_byte, LIVE.idle), (Duration::from_secs(3), Duration::from_secs(90), Duration::from_secs(60)));
    assert_eq!(TOTAL, Duration::from_secs(600));
}

#[test]
fn what_runs_is_what_this_computer_tested_not_what_a_frame_names() {
    let stub = Stub::start(|_| json_reply(200, &json!({})));
    let dir = TempDir::new("model-tested");
    chosen(&dir, App::Ollama, stub.port());
    let refused = "not_tested";
    for body in [
        // another model, among them one that runs on someone else's computer
        r#"{"model":"gpt-oss:120b-cloud","messages":[]}"#,
        r#"{"model":"M","messages":[]}"#,
        r#"{"messages":[]}"#,
        // more room than the test had, or a room that is not a number
        r#"{"model":"m","options":{"num_ctx":32769}}"#,
        r#"{"model":"m","options":{"num_ctx":"32768"}}"#,
        r#"{"model":"m","options":{"num_ctx":1048576}}"#,
        "[]",
        "not json",
    ] {
        assert_eq!(whole(ask(&files(&dir), "ollama", body.as_bytes(), 1, WAITS)), (409, refused), "{body}");
    }
    assert!(stub.requests().is_empty(), "none of these reached the app");
    for body in
        [r#"{"model":"m","options":{"num_ctx":32768,"num_predict":800}}"#, r#"{"model":"m","options":{"num_ctx":8192}}"#, r#"{"model":"m","stream":true}"#]
    {
        assert_eq!(streamed(ask(&files(&dir), "ollama", body.as_bytes(), 1, WAITS)).status, 200, "{body}");
    }
    assert_eq!(stub.requests().len(), 3);
}

#[test]
fn a_call_that_is_cancelled_closes_the_apps_connection_and_stops_waiting() {
    // an app that accepts the call and never answers: the keeper's wait on it ends when the caller's life does, and the app sees the connection close
    let gate = Gate::default();
    let held = gate.clone();
    let silent = Stub::start(move |_| vec![Piece::Wait(held.clone())]);
    let dir = TempDir::new("model-cancel");
    chosen(&dir, App::Ollama, silent.port());
    let cancel = Cancel::new();
    let firing = cancel.clone();
    let waits = Waits { connect: Duration::from_millis(500), first_byte: Duration::from_secs(30), idle: Duration::from_secs(30) };
    let timer = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        firing.fire();
    });
    let began = Instant::now();
    assert_eq!(whole(ask_with(&files(&dir), "ollama", BODY, 1, waits, &cancel)), (504, "timeout"));
    assert!(began.elapsed() < Duration::from_secs(5), "not the 30 s the app was given: {:?}", began.elapsed());
    timer.join().expect("timer");
    gate.open();
    // one already fired never connects
    let before = silent.requests().len();
    assert_eq!(whole(ask_with(&files(&dir), "ollama", BODY, 1, waits, &cancel)).0, 504);
    assert_eq!(silent.requests().len(), before);
}

#[test]
fn a_stream_that_is_cancelled_part_way_ends_at_once() {
    let gate = Gate::default();
    let held = gate.clone();
    let stalls = Stub::start(move |_| vec![chunked_head(200, "application/x-ndjson"), chunk("one\n"), Piece::Wait(held.clone())]);
    let dir = TempDir::new("model-cancel-stream");
    chosen(&dir, App::Ollama, stalls.port());
    let cancel = Cancel::new();
    let waits = Waits { connect: Duration::from_millis(500), first_byte: Duration::from_secs(30), idle: Duration::from_secs(30) };
    let mut answer = streamed(ask_with(&files(&dir), "ollama", BODY, 1, waits, &cancel));
    let mut buffer = [0_u8; 16];
    let read = answer.body.read(&mut buffer).expect("what came");
    assert_eq!(&buffer[..read], b"one\n");
    let firing = cancel.clone();
    let timer = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(200));
        firing.fire();
    });
    let began = Instant::now();
    let ended = answer.body.read(&mut buffer);
    assert!(ended.is_err() || ended.as_ref().is_ok_and(|read| *read == 0), "{ended:?}");
    assert!(began.elapsed() < Duration::from_secs(5), "not the 30 s the app was given");
    timer.join().expect("timer");
    gate.open();
}
