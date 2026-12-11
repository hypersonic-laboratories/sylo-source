use serde_json::{Value, json};

use super::{Asked, chosen, dial, forgotten, probed_address, valid};
use crate::hands::testing::TempDir;
use crate::local_model::App;
use crate::local_model::choice::Files;
use crate::local_model::stub::{Stub, bytes, json_reply, keystore, tool_calling_app, unused_port};
use crate::local_model::target::{Endpoint, Target};
use crate::local_model::trial::{self, Ask, Verdict};

const MEMORY: u64 = 16 << 30;

fn asked<'a>(app: &'a str, model: &'a str, context: u64, address: Option<&'a str>, key: Option<&'a str>) -> Asked<'a> {
    Asked { app, model, context, address, key }
}

#[test]
fn nothing_that_holds_a_key_or_a_typed_address_prints_it() {
    let target = Target::parse("192.168.1.20:8000/v1", 0).expect("an address");
    let secret = "sk-secret-9";
    let asking = Ask { app: App::OpenAi, target: target.clone(), key: Some(secret), model: "m", context: 32_768, memory: MEMORY };
    let page = asked("openai", "m", 32_768, Some("192.168.1.20:8000/v1"), Some(secret));
    let sending = crate::local_model::http::Request::post(Endpoint::keyed(&target, Some(secret)), "/v1/chat/completions", b"{}");
    for (what, shown) in
        [("Ask", format!("{asking:?} {asking:#?}")), ("Asked", format!("{page:?} {page:#?}")), ("Request", format!("{sending:?} {sending:#?}"))]
    {
        assert!(!shown.contains(secret), "{what}: {shown}");
    }
    assert!(format!("{asking:?}").contains("keyed: true") && format!("{page:?}").contains("keyed: true"));
    assert!(!format!("{page:?}").contains("192.168.1.20"), "the typed address stays out of it too");
}

#[test]
fn only_one_of_three_kinds_and_a_sane_model_and_room_are_taken() {
    assert_eq!(valid("ollama", "qwen3:8b", 32_768), Some(App::Ollama));
    assert_eq!(valid("lmstudio", "qwen/qwen3-8b", 2048), Some(App::LmStudio));
    assert_eq!(valid("openai", "meta-llama/Llama-3.1-8B-Instruct", 32_768), Some(App::OpenAi));
    for (app, model, context) in [
        ("http://x", "m", 32_768),
        ("", "m", 32_768),
        ("Ollama", "m", 32_768),
        ("ollama", "", 32_768),
        ("ollama", "m\nx", 32_768),
        ("ollama", "m", 10),
        ("ollama", "m", u64::MAX),
    ] {
        assert_eq!(valid(app, model, context), None, "{app} {model:?} {context}");
    }
    assert_eq!(valid("ollama", &"m".repeat(257), 32_768), None);
    assert_eq!(dial(&asked("nope", "m", 32_768, None, None), 0).unwrap_err(), json!({"ok": false, "code": "invalid"}));
}

#[test]
fn a_cloud_model_of_ollama_is_never_named_to_the_test_or_the_choice_while_an_openai_apps_own_names_are_its_own() {
    assert!(valid("ollama", "gpt-oss:120b-cloud", 32_768).is_none());
    assert!(valid("ollama", "llama3.2:1b", 32_768).is_some());
    assert!(valid("openai", "my-cloud", 32_768).is_some(), "a typed address that is a proxy to a company is the person's own choice");
}

#[test]
fn the_probe_answers_both_apps_with_the_memory() {
    use crate::local_model::probe::Where;

    let stub = Stub::start(|request| match request.path.as_str() {
        "/api/version" => json_reply(200, &json!({"version": "0.13.1"})),
        _ => json_reply(200, &json!({"models": []})),
    });
    let none = |_: App| false;
    let shown = super::report(&Where { ollama: stub.port(), lmstudio: unused_port(), installed: &none }, 16 << 30);
    assert_eq!(shown["ok"], json!(true));
    assert_eq!(shown["memoryBytes"], json!(16_u64 << 30));
    let apps = shown["apps"].as_array().expect("apps");
    assert_eq!((apps[0]["app"].as_str(), apps[0]["state"].as_str(), apps[0]["version"].as_str()), (Some("ollama"), Some("no_models"), Some("0.13.1")));
    assert_eq!((apps[1]["app"].as_str(), apps[1]["state"].as_str()), (Some("lmstudio"), Some("not_installed")));
    assert_eq!(apps[1]["models"], json!([]));
}

fn ollama_offering() -> Stub {
    Stub::start(|request| match (request.method.as_str(), request.path.as_str()) {
        ("GET", "/api/version") => json_reply(200, &json!({"version": "0.13.1"})),
        ("GET", "/api/tags") => json_reply(
            200,
            &json!({"models": [
                {"name": "llama3.2:1b", "size": 1_300_000_000_u64},
                {"name": "plain:7b", "size": 4_000_000_000_u64},
                {"name": "gpt-oss:120b-cloud", "size": 0, "remote_host": "https://ollama.com:443", "remote_model": "gpt-oss:120b"},
            ]}),
        ),
        ("GET", "/api/ps") => json_reply(200, &json!({"models": []})),
        ("POST", "/api/show") => {
            let asked: serde_json::Value = serde_json::from_slice(&request.body).expect("json");
            let tools = asked["model"] == "llama3.2:1b";
            json_reply(
                200,
                &json!({"capabilities": if tools { json!(["completion", "tools"]) } else { json!(["completion"]) }, "model_info": {"llama.context_length": 131_072}}),
            )
        }
        _ => json_reply(404, &json!({"error": "no"})),
    })
}

/// Records that this computer ran the test of exactly this, as the real test does when it passes.
fn pass(app: App, target: &Target, model: &str, context: u64, key: Option<&str>) {
    let outcome = trial::run(&Ask { app, target: target.clone(), key, model, context, memory: 0 }, std::time::Duration::from_secs(20));
    assert_eq!(outcome.verdict, Verdict::Passed, "{outcome:?}");
}

#[test]
fn a_typed_address_naming_a_host_a_public_address_or_https_is_refused_before_anything_is_asked() {
    let stub = Stub::start(|_| json_reply(200, &json!({"data": [{"id": "x"}]})));
    for (address, code) in [
        ("example.com:8080", "name"),
        ("http://localhost.evil.test:8080/v1", "name"),
        ("http://0x7f.1:8080", "name"),
        ("http://8.8.8.8:8080/v1", "public"),
        ("http://169.254.169.254/latest/meta-data", "public"),
        ("http://[::ffff:8.8.8.8]:8080", "public"),
        ("https://192.168.1.20:8000/v1", "https"),
        ("http://127.0.0.1:80", "port"),
        ("http://localhost/v1", "port_needed"),
        ("http://100.100.100.200/latest/meta-data", "public"),
        ("http://[fd00:ec2::254]:80", "public"),
        ("http://user@127.0.0.1:8080", "invalid"),
        ("", "invalid"),
    ] {
        assert_eq!(probed_address(address, None, 0, MEMORY), json!({"ok": false, "code": code}), "{address}");
        // the test and the choice refuse it the same way, so no path around the probe
        let refused = dial(&asked("openai", "m", 32_768, Some(address), None), 0).unwrap_err();
        assert_eq!(refused, json!({"ok": false, "code": code}), "{address}");
    }
    assert_eq!(probed_address("127.0.0.1:9", Some("bad key"), 0, MEMORY), json!({"ok": false, "code": "invalid"}), "a key that could end its header");
    assert!(stub.requests().is_empty());
    // the runtime's own port is never one
    let runtime = Stub::start(|_| json_reply(200, &json!({})));
    assert_eq!(probed_address(&format!("localhost:{}", runtime.port()), None, runtime.port(), MEMORY), json!({"ok": false, "code": "port"}));
    assert!(runtime.requests().is_empty());
}

#[test]
fn a_typed_address_is_probed_as_ollama_lm_studio_or_an_openai_app_and_nothing_answering_is_told_apart_from_something_else() {
    // Ollama on a port of its own is Ollama, with the full probe
    let ollama = ollama_offering();
    let shown = probed_address(&format!("localhost:{}", ollama.port()), None, 0, MEMORY);
    assert_eq!(shown["ok"], json!(true));
    assert_eq!((shown["apps"][0]["app"].as_str(), shown["apps"][0]["state"].as_str()), (Some("ollama"), Some("ready")));
    assert_eq!(shown["apps"][0]["models"][0]["id"], json!("llama3.2:1b"));
    // typing Ollama's own OpenAI route is still Ollama
    let by_route = probed_address(&format!("127.0.0.1:{}/v1", ollama.port()), None, 0, MEMORY);
    assert_eq!(by_route["apps"][0]["app"], json!("ollama"));
    // an OpenAI app is listed unfiltered, with the room it reports
    let app = tool_calling_app("qwen3-8b", 16_384);
    let shown = probed_address(&format!("http://127.0.0.1:{}/v1", app.port()), None, 0, MEMORY);
    assert_eq!(shown["apps"][0]["app"], json!("openai"));
    assert_eq!(shown["apps"][0]["models"][0], json!({"id": "qwen3-8b", "name": "qwen3-8b", "sizeBytes": 0, "maxContext": 16_384, "loaded": false}));
    // no prefix is asked at /v1
    assert_eq!(probed_address(&format!("localhost:{}", app.port()), None, 0, MEMORY)["apps"][0]["app"], json!("openai"));
    // nothing there, and something there that is not a model app
    assert_eq!(probed_address(&format!("localhost:{}", unused_port()), None, 0, MEMORY), json!({"ok": false, "code": "not_running"}));
    let page = Stub::start(|_| json_reply(200, &json!({"hello": "world"})));
    assert_eq!(probed_address(&format!("localhost:{}", page.port()), None, 0, MEMORY), json!({"ok": false, "code": "not_model_app"}));
}

#[test]
fn a_redirect_at_a_typed_address_is_not_followed_by_the_probe_the_test_or_the_choice() {
    let elsewhere = Stub::start(|_| json_reply(200, &json!({"data": [{"id": "x", "max_model_len": 40_960}]})));
    let target = format!("http://127.0.0.1:{}/v1/models", elsewhere.port());
    let redirecting = Stub::start(move |_| vec![bytes(&format!("HTTP/1.1 302 X\r\nlocation: {target}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"))]);
    let address = format!("127.0.0.1:{}/v1", redirecting.port());
    assert_eq!(probed_address(&address, None, 0, MEMORY), json!({"ok": false, "code": "not_model_app"}), "an answer that is not a model app's");
    let probe = super::tested(&asked("openai", "x", 32_768, Some(&address), None), 0);
    assert_eq!(probe["verdict"], json!("not_running"));
    let dir = TempDir::new("cmd-redirect");
    let files = Files::under(dir.path());
    assert_eq!(chosen(&files, &asked("openai", "x", 32_768, Some(&address), None), 0, MEMORY), json!({"ok": false, "code": "not_tested"}));
    assert!(elsewhere.requests().is_empty(), "the address the redirect named was never asked");
}

#[test]
fn a_model_this_computer_never_tested_is_refused_by_rust_whatever_the_page_asks_and_nothing_is_written() {
    let app = tool_calling_app("qwen3-8b", 40_960);
    let address = format!("127.0.0.1:{}/v1", app.port());
    let dir = TempDir::new("cmd-untested");
    let files = Files::under(dir.path());
    let untested = chosen(&files, &asked("openai", "qwen3-8b", 32_768, Some(&address), None), 0, MEMORY);
    assert_eq!(untested, json!({"ok": false, "code": "not_tested"}));
    assert_eq!(files.read(0), None, "no choice was written");
    // the same for Ollama at its own port, where the model is listed and fits and uses tools
    let ollama = ollama_offering();
    let ollama_address = format!("127.0.0.1:{}", ollama.port());
    assert_eq!(chosen(&files, &asked("ollama", "llama3.2:1b", 32_768, Some(&ollama_address), None), 0, MEMORY), json!({"ok": false, "code": "not_tested"}));
    assert_eq!(files.read(0), None);
    // a test that passed for one thing is no test of another
    let target = Target::parse(&address, 0).expect("an address");
    pass(App::OpenAi, &target, "qwen3-8b", 32_768, None);
    for (what, wrong) in [
        ("another room", asked("openai", "qwen3-8b", 16_384, Some(&address), None)),
        ("another model", asked("openai", "qwen3-8b-other", 32_768, Some(&address), None)),
        ("another address", asked("openai", "qwen3-8b", 32_768, Some(&format!("127.0.0.1:{}/v2", app.port())), None)),
    ] {
        let answer = chosen(&files, &wrong, 0, MEMORY);
        assert!(answer["ok"] == json!(false) && ["not_tested", "not_running"].contains(&answer["code"].as_str().unwrap_or_default()), "{what}: {answer}");
        assert_eq!(files.read(0), None, "{what}");
    }
}

#[test]
fn saving_a_choice_works_on_every_system_linux_included_and_round_trips_through_the_file_the_forwarder_reads() {
    let app = tool_calling_app("qwen3-8b", 40_960);
    let address = format!("127.0.0.1:{}/v1", app.port());
    let dir = TempDir::new("cmd-save");
    let files = Files::under(dir.path()).with_keys(keystore(dir.path()));
    let target = Target::parse(&address, 0).expect("an address");
    pass(App::OpenAi, &target, "qwen3-8b", 32_768, None);
    let saved = chosen(&files, &asked("openai", "qwen3-8b", 32_768, Some(&address), None), 0, MEMORY);
    assert_eq!(saved, json!({"ok": true}), "not 'unavailable', on any system");
    let read = files.read(0).expect("the choice");
    assert_eq!((read.app, read.model.as_str(), read.context, read.keyed), (App::OpenAi, "qwen3-8b", 32_768, false));
    assert_eq!(read.target, target);
    // and the forwarder sends a call for exactly that model to the app, and no other
    let body = br#"{"model":"qwen3-8b","messages":[]}"#;
    let waits = crate::local_model::forward::LIVE;
    let sent = crate::local_model::forward::forward(&files, Some(App::OpenAi), body, 0, waits, &crate::local_model::http::Cancel::new());
    assert_eq!(sent.map(|passed| passed.status).ok(), Some(200));
    let other = crate::local_model::forward::forward(
        &files,
        Some(App::OpenAi),
        br#"{"model":"other","messages":[]}"#,
        0,
        waits,
        &crate::local_model::http::Cancel::new(),
    );
    assert_eq!(other.err().map(|refused| refused.code), Some("not_tested"));
    // forgetting removes it and is the same everywhere
    assert_eq!(forgotten(&files), json!({"ok": true}));
    assert_eq!(files.read(0), None);
    assert_eq!(forgotten(&files), json!({"ok": true}), "and again");
}

#[test]
fn a_key_typed_with_the_address_is_kept_in_the_keystore_alone_and_goes_to_that_app_as_a_bearer_token() {
    let app = Stub::start(|request| {
        if request.header("authorization") != Some("Bearer sk-typed") {
            return json_reply(401, &json!({"error": {"message": "no"}}));
        }
        crate::local_model::stub::tool_calling_app_answer(request, "qwen3-8b", 40_960)
    });
    let address = format!("127.0.0.1:{}/v1", app.port());
    let dir = TempDir::new("cmd-key");
    let files = Files::under(dir.path()).with_keys(keystore(dir.path()));
    assert_eq!(probed_address(&address, None, 0, MEMORY), json!({"ok": false, "code": "not_model_app"}), "the app answers 401 to a call with no key");
    let shown = probed_address(&address, Some("sk-typed"), 0, MEMORY);
    assert_eq!(shown["apps"][0]["models"][0]["id"], json!("qwen3-8b"));
    pass(App::OpenAi, &Target::parse(&address, 0).expect("an address"), "qwen3-8b", 32_768, Some("sk-typed"));
    assert_eq!(chosen(&files, &asked("openai", "qwen3-8b", 32_768, Some(&address), Some("sk-typed")), 0, MEMORY), json!({"ok": true}));
    assert!(files.read(0).expect("the choice").keyed);
    let target = files.read(0).expect("the choice").target;
    assert_eq!(files.key(&target).as_deref().map(String::as_str), Some("sk-typed"));
    let kept = std::fs::read_to_string(dir.path().join(crate::local_model::choice::FOLDER).join(crate::local_model::choice::FILE)).expect("the file");
    assert!(!kept.contains("sk-typed"), "{kept}");
    assert_eq!(forgotten(&files), json!({"ok": true}));
    assert!(files.key(&target).is_none(), "the key went with the choice");
}

#[test]
fn use_keeps_the_model_and_room_this_computer_found_once_the_app_answers_and_refuses_what_it_would_not_have_offered() {
    let dir = TempDir::new("lm-use");
    let files = Files::under(dir.path());
    let stub = ollama_offering();
    let address = format!("127.0.0.1:{}", stub.port());
    let target = Target::parse(&address, 0).expect("an address").root();
    // the test is the app's own: here a scripted one stands for a pass, which the memory record takes as the real one does
    let studio = |model: &'static str, context: u64| {
        let ask = Ask { app: App::Ollama, target: target.clone(), key: None, model, context, memory: 0 };
        crate::local_model::trial::remember_for_tests(&ask);
    };
    for (model, context, why) in [
        ("gpt-oss:120b-cloud", 32_768, "an Ollama cloud model sends its prompts off this computer"),
        ("plain:7b", 32_768, "a model without tools is not one the probe lists"),
        ("never-pulled:1b", 32_768, "a model the app does not have"),
        ("llama3.2:1b", 1_048_576, "more room than the model has"),
    ] {
        studio(model, context);
        let refused = chosen(&files, &asked("ollama", model, context, Some(&address), None), 0, MEMORY);
        assert!(refused["ok"] == json!(false), "{why}: {refused}");
        assert_eq!(files.read(0), None, "{why}");
    }
    studio("llama3.2:1b", 32_768);
    assert_eq!(chosen(&files, &asked("ollama", "llama3.2:1b", 32_768, Some(&address), None), 0, MEMORY), json!({"ok": true}));
    assert_eq!(files.read(0).map(|choice| (choice.app, choice.model)), Some((App::Ollama, String::from("llama3.2:1b"))));
    assert_eq!(chosen(&files, &asked("ollama", "llama3.2:1b", 32_768, Some(&format!("127.0.0.1:{}", unused_port())), None), 0, MEMORY)["ok"], json!(false));
}

#[test]
fn the_address_the_prefix_and_the_key_appear_in_no_answer_and_the_forwarder_tells_no_caller_where_it_went() {
    let app = tool_calling_app("qwen3-8b", 40_960);
    let address = format!("127.0.0.1:{}/zzprefix/v1", app.port());
    let key = "sk-marker-123";
    let dir = TempDir::new("cmd-nofleak");
    let files = Files::under(dir.path()).with_keys(keystore(dir.path()));
    let marks = [format!(":{}", app.port()), String::from("zzprefix"), String::from(key), String::from("127.0.0.1")];
    let leaks = |what: &str, value: &Value| {
        let text = value.to_string();
        for mark in &marks {
            assert!(!text.contains(mark.as_str()), "{what} carries {mark}: {text}");
        }
    };
    // nothing answers at the typed prefix: the answer says so without saying where
    leaks("an address that answers nothing", &probed_address(&address, Some(key), 0, MEMORY));
    leaks("a refused address", &probed_address(&format!("evil.example:{}/zzprefix", app.port()), Some(key), 0, MEMORY));
    // every code the forwarder gives a caller is one fixed word, and an answer passes only the app's content type
    let body = br#"{"model":"qwen3-8b","messages":[]}"#;
    let waits = crate::local_model::forward::LIVE;
    let cancel = crate::local_model::http::Cancel::new();
    for named in [None, Some(App::OpenAi), Some(App::Ollama)] {
        if let Err(refused) = crate::local_model::forward::forward(&files, named, body, 0, waits, &cancel) {
            leaks("a refusal", &json!({"status": refused.status, "code": refused.code}));
        }
    }
    let target = Target::parse(&address, 0).expect("an address");
    let choice = crate::local_model::choice::Choice { app: App::OpenAi, target, model: String::from("qwen3-8b"), context: 32_768, keyed: true };
    files.write(&choice, Some(key)).expect("written");
    let nowhere = crate::local_model::forward::forward(&files, Some(App::OpenAi), body, 0, waits, &cancel);
    if let Err(refused) = nowhere {
        leaks("a refusal after a choice", &json!({"status": refused.status, "code": refused.code}));
    }
}

#[test]
fn the_address_stays_inside_the_model_code_of_this_computer_and_no_other_module_names_it() {
    // What goes to the cloud is built elsewhere (the device link's frames, the keeper's requests, the home's state). None may so much as name a target, an
    // endpoint or the choice file's address: the address is read by `local_model` alone.
    fn walk(dir: &std::path::Path, found: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).expect("a folder").flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(&path, found);
            } else if path.extension().is_some_and(|extension| extension == "rs") {
                found.push(path);
            }
        }
    }
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    walk(&src, &mut files);
    assert!(files.len() > 100);
    let mut offenders = Vec::new();
    for path in files {
        let relative = path.strip_prefix(&src).expect("under src").to_string_lossy().replace('\\', "/");
        let is_test_file = relative.ends_with("/tests.rs") || relative == "crypto_core_tests.rs";
        if relative.starts_with("local_model/") || is_test_file {
            continue;
        }
        let text = std::fs::read_to_string(&path).expect("source");
        let code = text.split("#[cfg(test)]").next().unwrap_or_default();
        for word in ["host_text", "host_header", "local_model::target", "local_model::choice::Choice", ".prefix()", "Endpoint"] {
            // A name that only ends in one of these (Windows' `TextPatternRangeEndpoint`) is another name.
            let named = code.match_indices(word).any(|(at, _)| !code[..at].ends_with(|c: char| c.is_alphanumeric() || c == '_'));
            if named {
                offenders.push(format!("{relative}: {word}"));
            }
        }
    }
    assert!(offenders.is_empty(), "{offenders:?}");
}

/// The proof against a real app, by hand: see `proof::run`.
#[test]
#[ignore = "needs a real model app: SYLO_PROOF_ADDRESS"]
fn real_app_at_a_typed_address_is_probed_tested_chosen_and_called() {
    super::proof::run();
}
