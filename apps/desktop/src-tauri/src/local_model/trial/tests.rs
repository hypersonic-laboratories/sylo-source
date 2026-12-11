use std::time::Duration;

use serde_json::{Value, json};

use super::{Ask, Verdict, run};
use crate::local_model::App;
use crate::local_model::stub::{Gate, Piece, Request, Stub, bytes, chunk, chunked_head, json_reply, last_chunk, open_head};
use crate::local_model::target::Target;

const GIB: u64 = 1 << 30;
const LIMIT: Duration = Duration::from_secs(20);

fn ask(app: App, port: u16, context: u64) -> Ask<'static> {
    Ask { app, target: Target::loopback(port), key: None, model: "qwen3:8b", context, memory: 32 * GIB }
}

fn line(value: &Value) -> Piece {
    chunk(&format!("{value}\n"))
}

/// What Ollama streams for a turn that calls the tool.
fn calls_the_tool(eval_count: u64, eval_seconds: f64) -> Vec<Piece> {
    vec![
        chunked_head(200, "application/x-ndjson"),
        line(&json!({"message": {"role": "assistant", "content": "", "tool_calls": [{"function": {"name": "lookup_word", "arguments": {}}}]}, "done": false})),
        line(&json!({"message": {"role": "assistant", "content": ""}, "done": true, "eval_count": eval_count, "eval_duration": (eval_seconds * 1e9) as u64})),
        last_chunk(),
    ]
}

fn says(text: &str, eval_count: u64, eval_seconds: f64) -> Vec<Piece> {
    vec![
        chunked_head(200, "application/x-ndjson"),
        line(&json!({"message": {"role": "assistant", "content": text}, "done": false})),
        line(&json!({"message": {"role": "assistant", "content": ""}, "done": true, "eval_count": eval_count, "eval_duration": (eval_seconds * 1e9) as u64})),
        last_chunk(),
    ]
}

/// The word the tool answered with in the request's conversation.
fn tool_word(request: &Request) -> String {
    request.json()["messages"]
        .as_array()
        .and_then(|messages| messages.iter().find(|message| message["role"] == "tool"))
        .and_then(|message| message["content"].as_str())
        .unwrap_or_default()
        .to_owned()
}

/// An Ollama that calls the tool, reads its answer and says it, with `granted` as the room it reports.
fn ollama(granted: u64, first: fn() -> Vec<Piece>, reply: fn(&str) -> Vec<Piece>) -> Stub {
    Stub::start(move |request| match (request.method.as_str(), request.path.as_str()) {
        ("POST", "/api/chat") => {
            if request.json()["messages"].as_array().is_some_and(|messages| messages.len() == 1) {
                first()
            } else {
                reply(&tool_word(request))
            }
        }
        ("GET", "/api/ps") => json_reply(200, &json!({"models": [{"name": "qwen3:8b", "model": "qwen3:8b", "context_length": granted}]})),
        _ => json_reply(404, &json!({})),
    })
}

fn good_first() -> Vec<Piece> {
    calls_the_tool(10, 1.0)
}

fn good_reply(word: &str) -> Vec<Piece> {
    says(word, 40, 2.0)
}

#[test]
fn a_model_that_calls_the_tool_and_reads_its_answer_passes_at_the_room_asked() {
    let stub = ollama(32_768, good_first, good_reply);
    let outcome = run(&ask(App::Ollama, stub.port(), 32_768), LIMIT);
    assert_eq!(outcome.verdict, Verdict::Passed, "{outcome:?}");
    assert_eq!((outcome.used_tool, outcome.context), (Some(true), Some(32_768)));
    assert!(outcome.first_words_ms.is_some_and(|ms| ms < 5_000));
    assert!(outcome.tokens_per_second.is_some_and(|rate| (rate - 20.0).abs() < 0.01), "{outcome:?}");
    let sent: Vec<_> = stub.requests().into_iter().filter(|request| request.path == "/api/chat").collect();
    assert_eq!(sent.len(), 2, "the question and the tool's answer");
    let first = sent[0].json();
    assert_eq!((&first["options"]["num_ctx"], &first["stream"], &first["model"]), (&json!(32_768), &json!(true), &json!("qwen3:8b")));
    assert_eq!(first["tools"][0]["function"]["name"], "lookup_word");
    let second = sent[1].json();
    assert_eq!(second["messages"].as_array().map(Vec::len), Some(3));
    assert_eq!(second["messages"][1]["tool_calls"][0]["function"]["name"], "lookup_word");
    assert!(!tool_word(&sent[1]).is_empty(), "the word it must say back");
    let shown = outcome.to_json();
    assert_eq!((&shown["ok"], &shown["verdict"], &shown["usedTool"], &shown["context"]), (&json!(true), &json!("passed"), &json!(true), &json!(32_768)));
    assert_eq!(shown["tokensPerSecond"], json!(20.0));
}

#[test]
fn a_model_that_answers_in_words_without_the_tool_has_no_tool() {
    let stub = ollama(32_768, || says("I think the word is hello.", 12, 1.0), good_reply);
    let outcome = run(&ask(App::Ollama, stub.port(), 32_768), LIMIT);
    assert_eq!((outcome.verdict, outcome.used_tool), (Verdict::NoTool, Some(false)));
    let refused = Stub::start(|request| match request.path.as_str() {
        "/api/chat" => json_reply(400, &json!({"error": "registry.ollama.ai/library/x:1b does not support tools"})),
        _ => json_reply(404, &json!({})),
    });
    assert_eq!(run(&ask(App::Ollama, refused.port(), 32_768), LIMIT).verdict, Verdict::NoTool);
}

#[test]
fn less_room_than_asked_is_context_short_with_what_was_granted() {
    let stub = ollama(4096, good_first, good_reply);
    let outcome = run(&ask(App::Ollama, stub.port(), 32_768), LIMIT);
    assert_eq!((outcome.verdict, outcome.context), (Verdict::ContextShort, Some(4096)));
    assert_eq!(stub.requests().iter().filter(|request| request.path == "/api/chat").count(), 1, "no second question once the room is known to be short");
}

#[test]
fn a_model_that_is_not_there_and_an_app_that_is_not_running_are_told_apart() {
    let stub = Stub::start(|_| json_reply(404, &json!({"error": "model 'qwen3:8b' not found"})));
    assert_eq!(run(&ask(App::Ollama, stub.port(), 32_768), LIMIT).verdict, Verdict::ModelMissing);
    let off = crate::local_model::stub::unused_port();
    assert_eq!(run(&ask(App::Ollama, off, 32_768), LIMIT).verdict, Verdict::NotRunning);
    assert_eq!(run(&ask(App::LmStudio, off, 32_768), LIMIT).verdict, Verdict::NotRunning);
}

#[test]
fn a_model_that_does_not_say_the_word_back_fails() {
    let stub = ollama(32_768, good_first, |_| says("Sure, here you go!", 20, 1.0));
    assert_eq!(run(&ask(App::Ollama, stub.port(), 32_768), LIMIT).verdict, Verdict::Failed);
}

#[test]
fn writing_under_three_tokens_a_second_is_too_slow_and_a_smaller_model_is_named() {
    let stub = Stub::start(|request| match (request.method.as_str(), request.path.as_str()) {
        ("POST", "/api/chat") => {
            if request.json()["messages"].as_array().is_some_and(|messages| messages.len() == 1) {
                calls_the_tool(10, 5.0)
            } else {
                says(&tool_word(request), 20, 20.0)
            }
        }
        ("GET", "/api/ps") => json_reply(200, &json!({"models": [{"name": "qwen3:8b", "context_length": 32_768}]})),
        ("GET", "/api/version") => json_reply(200, &json!({"version": "0.13"})),
        ("GET", "/api/tags") => json_reply(
            200,
            &json!({"models": [{"name": "qwen3:8b", "size": 5 * GIB}, {"name": "llama3.2:3b", "size": 2 * GIB}, {"name": "tiny:1b", "size": GIB}]}),
        ),
        ("POST", "/api/show") => json_reply(200, &json!({"capabilities": ["completion", "tools"], "model_info": {}})),
        _ => json_reply(404, &json!({})),
    });
    let outcome = run(&ask(App::Ollama, stub.port(), 32_768), LIMIT);
    assert_eq!(outcome.verdict, Verdict::TooSlow, "{outcome:?}");
    assert!(outcome.tokens_per_second.is_some_and(|rate| rate <= 2.0));
    assert_eq!(outcome.better_pick.as_deref(), Some("llama3.2:3b"), "the largest model smaller than the one tried");
    assert_eq!(outcome.to_json()["betterPick"], json!("llama3.2:3b"));
}

#[test]
fn a_model_that_has_not_answered_by_the_limit_is_too_slow() {
    let gate = Gate::default();
    let held = gate.clone();
    let stub = Stub::start(move |request| match request.path.as_str() {
        "/api/chat" => vec![Piece::Wait(held.clone())],
        _ => json_reply(404, &json!({})),
    });
    let outcome = run(&ask(App::Ollama, stub.port(), 32_768), Duration::from_millis(600));
    gate.open();
    assert_eq!(outcome.verdict, Verdict::TooSlow);
}

fn sse(value: &Value) -> Piece {
    bytes(&format!("data: {value}\n\n"))
}

/// What LM Studio streams for a turn that calls the tool, the arguments in two pieces.
fn studio_calls_the_tool() -> Vec<Piece> {
    vec![
        open_head(200, "text/event-stream"),
        sse(
            &json!({"choices": [{"index": 0, "delta": {"role": "assistant", "tool_calls": [{"index": 0, "id": "c1", "type": "function", "function": {"name": "lookup_word", "arguments": ""}}]}}]}),
        ),
        sse(&json!({"choices": [{"index": 0, "delta": {"tool_calls": [{"index": 0, "function": {"arguments": "{}"}}]}}]})),
        sse(&json!({"choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}], "usage": {"completion_tokens": 12}})),
        bytes("data: [DONE]\n\n"),
    ]
}

fn studio_says(text: &str) -> Vec<Piece> {
    vec![
        open_head(200, "text/event-stream"),
        sse(&json!({"choices": [{"index": 0, "delta": {"content": text}}]})),
        Piece::Pause(Duration::from_millis(50)),
        sse(&json!({"choices": [{"index": 0, "delta": {"content": ""}, "finish_reason": "stop"}], "usage": {"completion_tokens": 30}})),
        bytes("data: [DONE]\n\n"),
    ]
}

/// An LM Studio with a model loaded with `held` room (none when 0), which loads it again with what it is asked.
fn studio(held: u64) -> Stub {
    Stub::start(move |request| match (request.method.as_str(), request.path.as_str()) {
        ("GET", "/api/v1/models") => {
            let loaded = if held == 0 { json!([]) } else { json!([{"id": "qwen3:8b", "config": {"context_length": held}}]) };
            json_reply(
                200,
                &json!({"models": [{"type": "llm", "key": "qwen3:8b", "size_bytes": 5 * GIB, "max_context_length": 40_960, "loaded_instances": loaded, "capabilities": {"trained_for_tool_use": true}}]}),
            )
        }
        ("POST", "/api/v1/models/unload") => json_reply(200, &json!({"instance_id": "qwen3:8b"})),
        ("POST", "/api/v1/models/load") => {
            let wanted = request.json()["context_length"].clone();
            json_reply(200, &json!({"type": "llm", "instance_id": "qwen3:8b", "status": "loaded", "load_config": {"context_length": wanted}}))
        }
        ("POST", "/v1/chat/completions") => {
            if request.json()["messages"].as_array().is_some_and(|messages| messages.len() == 1) {
                studio_calls_the_tool()
            } else {
                studio_says(&tool_word(request))
            }
        }
        _ => json_reply(404, &json!({})),
    })
}

#[test]
fn lm_studio_is_loaded_with_the_room_when_it_holds_less_and_then_asked() {
    let stub = studio(4096);
    let outcome = run(&ask(App::LmStudio, stub.port(), 32_768), LIMIT);
    assert_eq!(outcome.verdict, Verdict::Passed, "{outcome:?}");
    assert_eq!((outcome.used_tool, outcome.context), (Some(true), Some(32_768)));
    let paths: Vec<String> = stub.requests().iter().map(|request| request.path.clone()).collect();
    assert_eq!(paths, ["/api/v1/models", "/api/v1/models/unload", "/api/v1/models/load", "/v1/chat/completions", "/v1/chat/completions"]);
    let load = stub.requests().into_iter().find(|request| request.path == "/api/v1/models/load").expect("a load");
    assert_eq!((&load.json()["model"], &load.json()["context_length"]), (&json!("qwen3:8b"), &json!(32_768)));
    let second = stub.requests().into_iter().rfind(|request| request.path == "/v1/chat/completions").expect("a chat").json();
    assert_eq!(second["messages"][1]["tool_calls"][0]["id"], "c1");
    assert_eq!(second["messages"][1]["tool_calls"][0]["function"]["arguments"], "{}", "the arguments the pieces added up to");
    assert_eq!(second["messages"][2]["tool_call_id"], "c1");
}

#[test]
fn lm_studio_with_the_room_already_is_not_loaded_again_and_a_model_it_lacks_is_missing() {
    let stub = studio(40_000);
    assert_eq!(run(&ask(App::LmStudio, stub.port(), 32_768), LIMIT).verdict, Verdict::Passed);
    assert!(stub.requests().iter().all(|request| !request.path.contains("load")), "nothing loaded or unloaded");
    let mut other = ask(App::LmStudio, stub.port(), 32_768);
    other.model = "nope/missing";
    assert_eq!(run(&other, LIMIT).verdict, Verdict::ModelMissing);
}

#[test]
fn a_model_with_less_room_than_it_can_be_loaded_with_is_context_short() {
    // The model takes 40960 at most: asked for more, it is loaded with that and the verdict says it fell short.
    let stub = studio(0);
    let outcome = run(&ask(App::LmStudio, stub.port(), 65_536), LIMIT);
    assert_eq!((outcome.verdict, outcome.context), (Verdict::ContextShort, Some(40_960)));
    assert!(stub.requests().iter().all(|request| request.path != "/v1/chat/completions"), "no chat once the room is known to be short");
}

#[test]
fn the_older_lm_studio_cannot_be_loaded_with_room_so_a_short_one_is_context_short() {
    let older = Stub::start(|request| match request.path.as_str() {
        "/api/v0/models" => json_reply(
            200,
            &json!({"data": [{"id": "qwen3:8b", "type": "llm", "state": "loaded", "loaded_context_length": 4096, "max_context_length": 40_960, "capabilities": ["tool_use"]}]}),
        ),
        _ => json_reply(404, &json!({})),
    });
    let outcome = run(&ask(App::LmStudio, older.port(), 32_768), LIMIT);
    assert_eq!((outcome.verdict, outcome.context), (Verdict::ContextShort, Some(4096)));
}

/// An app that speaks the OpenAI format at `/v1`: it lists `qwen3:8b` (with `reported` as its room where it says), calls the tool on the first turn and says the
/// word on the second, and answers a call that fills the room (one token asked back, not streamed) as `room` says.
fn openai_app(reported: Option<u64>, room: impl Fn(&Request) -> Vec<Piece> + Send + Sync + 'static) -> Stub {
    Stub::start(move |request| match (request.method.as_str(), request.path.as_str()) {
        ("GET", "/v1/models") => {
            let mut model = json!({"id": "qwen3:8b", "object": "model"});
            if let Some(reported) = reported {
                model["max_model_len"] = json!(reported);
            }
            json_reply(200, &json!({"object": "list", "data": [model]}))
        }
        ("POST", "/v1/chat/completions") => {
            let body = request.json();
            if body["max_tokens"] == json!(1) {
                room(request)
            } else if body["messages"].as_array().is_some_and(|messages| messages.len() == 1) {
                studio_calls_the_tool()
            } else {
                studio_says(&tool_word(request))
            }
        }
        _ => json_reply(404, &json!({})),
    })
}

fn typed(stub: &Stub) -> Ask<'static> {
    Ask {
        app: App::OpenAi,
        target: Target::parse(&format!("127.0.0.1:{}/v1", stub.port()), 0).expect("an address"),
        key: None,
        model: "qwen3:8b",
        context: 32_768,
        memory: 0,
    }
}

#[test]
fn an_openai_app_that_reports_its_room_is_tried_with_the_tool_and_needs_no_room_check() {
    let stub = openai_app(Some(40_960), |_| panic!("no room check where the app says its room"));
    let outcome = run(&typed(&stub), LIMIT);
    assert_eq!(outcome.verdict, Verdict::Passed, "{outcome:?}");
    assert_eq!((outcome.used_tool, outcome.context), (Some(true), Some(40_960)));
    let paths: Vec<String> = stub.requests().iter().map(|request| format!("{} {}", request.method, request.path)).collect();
    assert_eq!(paths, ["GET /v1/models", "GET /props", "POST /v1/chat/completions", "POST /v1/chat/completions"]);
    assert!(stub.requests()[2].json()["tools"].is_array(), "the tool is offered");
}

#[test]
fn an_openai_app_with_less_room_than_asked_is_context_short_without_a_chat() {
    let stub = openai_app(Some(8192), |_| panic!("no room check"));
    let outcome = run(&typed(&stub), LIMIT);
    assert_eq!((outcome.verdict, outcome.context), (Verdict::ContextShort, Some(8192)));
    assert!(stub.requests().iter().all(|request| request.path != "/v1/chat/completions"));
}

#[test]
fn an_openai_app_that_reports_no_room_gets_one_call_that_fills_it_and_a_short_one_is_context_short() {
    let stub = openai_app(None, |_| json_reply(200, &json!({"choices": [{"message": {"role": "assistant", "content": "ok"}}]})));
    let outcome = run(&typed(&stub), LIMIT);
    assert_eq!(outcome.verdict, Verdict::Passed, "{outcome:?}");
    assert_eq!(outcome.context, Some(32_768), "the room the check proved");
    let check = stub.requests().into_iter().rfind(|request| request.path == "/v1/chat/completions").expect("a call").json();
    assert_eq!((check["max_tokens"].clone(), check["stream"].clone()), (json!(1), json!(false)));
    let words = check["messages"][0]["content"].as_str().expect("text").split_whitespace().count();
    assert!((30_000..32_768).contains(&words), "about 30K tokens of filler, within the room: {words}");

    // llama.cpp's own words for a request that does not fit, with the room it has
    let short = openai_app(None, |_| {
        json_reply(
            400,
            &json!({"error": {"code": 400, "message": "the request exceeds the available context size, try increasing it", "type": "exceed_context_size_error", "n_ctx": 16_384}}),
        )
    });
    let outcome = run(&typed(&short), LIMIT);
    assert_eq!((outcome.verdict, outcome.context), (Verdict::ContextShort, Some(16_384)), "{outcome:?}");
    // vLLM's
    let vllm = openai_app(None, |_| {
        json_reply(
            400,
            &json!({"object": "error", "message": "This model's maximum context length is 8192 tokens. However, you requested 30000 tokens", "code": 400}),
        )
    });
    assert_eq!(run(&typed(&vllm), LIMIT).verdict, Verdict::ContextShort);
    // anything else is a failure, not a verdict about room
    let broken = openai_app(None, |_| json_reply(500, &json!({"error": "boom"})));
    assert_eq!(run(&typed(&broken), LIMIT).verdict, Verdict::Failed);
}

#[test]
fn an_openai_app_too_slow_to_take_a_long_chat_is_too_slow_without_a_better_pick() {
    let gate = Gate::default();
    let held = gate.clone();
    let stub = openai_app(None, move |_| vec![Piece::Wait(held.clone())]);
    let outcome = run(&typed(&stub), Duration::from_millis(1500));
    assert_eq!(outcome.verdict, Verdict::TooSlow, "{outcome:?}");
    assert_eq!(outcome.better_pick, None, "sizes are not known, so no model is known to be smaller");
    gate.open();
}

#[test]
fn an_app_started_without_tool_use_is_no_tool_in_whatever_words_it_says_so() {
    for (status, message) in [
        (400, "\"auto\" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set"),
        (500, "tools param requires --jinja flag"),
        (400, "registry.example/library/x:1b does not support tools"),
    ] {
        let stub = Stub::start(move |request| match request.path.as_str() {
            "/v1/models" => json_reply(200, &json!({"data": [{"id": "qwen3:8b", "max_model_len": 40_960}]})),
            "/v1/chat/completions" => json_reply(status, &json!({"error": {"message": message}})),
            _ => json_reply(404, &json!({})),
        });
        assert_eq!(run(&typed(&stub), LIMIT).verdict, Verdict::NoTool, "{message}");
    }
    let plain = openai_app(Some(40_960), |_| panic!("not asked"));
    let mut missing = typed(&plain);
    missing.model = "not/listed";
    assert_eq!(run(&missing, LIMIT).verdict, Verdict::ModelMissing);
    let off = Ask { target: Target::loopback(crate::local_model::stub::unused_port()), ..typed(&plain) };
    assert_eq!(run(&off, LIMIT).verdict, Verdict::NotRunning);
}

#[test]
fn the_key_goes_as_a_bearer_token_on_every_call_of_the_test() {
    let stub = Stub::start(|request| {
        if request.header("authorization") != Some("Bearer sk-1") {
            return json_reply(401, &json!({"error": {"message": "no key"}}));
        }
        match request.path.as_str() {
            "/v1/models" => json_reply(200, &json!({"data": [{"id": "qwen3:8b", "max_model_len": 40_960}]})),
            "/v1/chat/completions" if request.json()["messages"].as_array().is_some_and(|messages| messages.len() == 1) => studio_calls_the_tool(),
            "/v1/chat/completions" => studio_says(&tool_word(request)),
            _ => json_reply(404, &json!({})),
        }
    });
    let mut keyed = typed(&stub);
    assert_eq!(run(&keyed, LIMIT).verdict, Verdict::NotRunning, "without the key the app answers nothing of a model app");
    keyed.key = Some("sk-1");
    assert_eq!(run(&keyed, LIMIT).verdict, Verdict::Passed);
    assert!(stub.requests().iter().rev().take(4).all(|request| request.header("authorization") == Some("Bearer sk-1")));
}

#[test]
fn a_test_that_passed_is_remembered_for_exactly_that_app_address_model_and_room_and_a_failed_one_is_not() {
    use super::was_tested;
    let stub = openai_app(Some(40_960), |_| panic!("no room check"));
    let ask = typed(&stub);
    assert!(!was_tested(ask.app, &ask.target, ask.model, ask.context), "nothing was tried");
    assert_eq!(run(&ask, LIMIT).verdict, Verdict::Passed);
    assert!(was_tested(ask.app, &ask.target, ask.model, ask.context));
    assert!(!was_tested(ask.app, &ask.target, "another-model", ask.context), "another model");
    assert!(!was_tested(ask.app, &ask.target, ask.model, ask.context + 1), "another room");
    assert!(!was_tested(App::LmStudio, &ask.target, ask.model, ask.context), "another kind of app");
    let other = Target::parse(&format!("127.0.0.1:{}/other", stub.port()), 0).expect("an address");
    assert!(!was_tested(ask.app, &other, ask.model, ask.context), "another prefix");
    assert!(!was_tested(ask.app, &Target::loopback(stub.port()), ask.model, ask.context), "another address");
    // a model that could not use the tool passed nothing
    let plain = Stub::start(|request| match request.path.as_str() {
        "/v1/models" => json_reply(200, &json!({"data": [{"id": "qwen3:8b", "max_model_len": 40_960}]})),
        _ => json_reply(400, &json!({"error": {"message": "tools are not supported"}})),
    });
    let failing = typed(&plain);
    assert_eq!(run(&failing, LIMIT).verdict, Verdict::NoTool);
    assert!(!was_tested(failing.app, &failing.target, failing.model, failing.context));
}
