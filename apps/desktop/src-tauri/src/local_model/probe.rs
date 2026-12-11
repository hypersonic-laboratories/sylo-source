//! What this computer's model apps hold: which of Ollama and LM Studio answer on their own ports, and which of their models could be Sylo's main
//! model. A model is offered only if it reports tool use and fits the computer's memory with room for a 32K chat; the rest are counted, not listed.
//! An app at an address the person typed (`target`) is asked the same way; one that speaks only the OpenAI format lists its models with no filter, since
//! `/v1/models` says nothing of tools or size, and the test (`trial`) decides. Every question is short and goes to the one address named, never another.
//! Nothing here is logged.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use super::http::{Failure, Request, Within};
use super::target::{Endpoint, Target};
use super::{App, call_json_within};

/// Room a chat of 32K tokens takes beside the weights (its attention cache), as a flat figure: 64 KiB for each token.
const CHAT_ROOM_BYTES: u64 = 32_768 * 64 * 1024;
/// The share of the computer's memory the weights and the chat may take.
const MEMORY_SHARE_PERCENT: u64 = 70;
/// The most models asked about in detail, so a huge library does not make a slow probe.
const MAX_MODELS: usize = 48;
/// The most models an OpenAI app's list may show.
const MAX_LISTED: usize = 256;

/// Whether weights of `size` bytes and a 32K chat fit within 70% of `memory`. Unknown memory (0) or an unknown size (0) fits.
pub fn fits(size: u64, memory: u64) -> bool {
    memory == 0 || size == 0 || size.saturating_add(CHAT_ROOM_BYTES) <= memory / 100 * MEMORY_SHARE_PERCENT
}

/// A model that is offered.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Model {
    pub id: String,
    pub name: String,
    pub size: u64,
    pub max_context: Option<u64>,
    pub loaded: bool,
}

/// What an app reports about the models it does not offer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Hidden {
    pub no_tools: u64,
    pub embedding: u64,
    pub too_big: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Ready,
    ServerOff,
    NoModels,
    NotInstalled,
}

impl State {
    const fn word(self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::ServerOff => "server_off",
            Self::NoModels => "no_models",
            Self::NotInstalled => "not_installed",
        }
    }
}

/// One app's report.
#[derive(Clone, Debug)]
pub struct Report {
    pub app: App,
    pub state: State,
    pub version: Option<String>,
    pub models: Vec<Model>,
    pub hidden: Hidden,
}

impl Report {
    fn off(app: App, installed: bool) -> Self {
        let state = if installed { State::ServerOff } else { State::NotInstalled };
        Self { app, state, version: None, models: Vec::new(), hidden: Hidden::default() }
    }

    pub fn to_json(&self) -> Value {
        let models: Vec<Value> = self
            .models
            .iter()
            .map(|model| json!({ "id": model.id, "name": model.name, "sizeBytes": model.size, "maxContext": model.max_context, "loaded": model.loaded }))
            .collect();
        let mut out = json!({
            "app": self.app.name(),
            "state": self.state.word(),
            "models": models,
            "hidden": { "noTools": self.hidden.no_tools, "embedding": self.hidden.embedding, "tooBig": self.hidden.too_big },
        });
        if let Some(version) = &self.version {
            out["version"] = json!(version);
        }
        out
    }
}

/// The ports to ask, and how to tell an app is installed; the real ones are the apps' defaults.
pub struct Where<'a> {
    pub ollama: u16,
    pub lmstudio: u16,
    pub installed: &'a (dyn Fn(App) -> bool + Sync),
}

/// Both apps' reports, asked at once.
pub fn all(places: &Where<'_>, memory: u64, within: Within) -> Vec<Report> {
    std::thread::scope(|scope| {
        let ollama = scope.spawn(|| {
            let target = Target::loopback(places.ollama);
            ollama(Endpoint::of(&target), memory, within).unwrap_or_else(|| Report::off(App::Ollama, (places.installed)(App::Ollama)))
        });
        let lmstudio = scope.spawn(|| {
            let target = Target::loopback(places.lmstudio);
            lmstudio(Endpoint::of(&target), memory, within).unwrap_or_else(|| Report::off(App::LmStudio, (places.installed)(App::LmStudio)))
        });
        vec![ollama.join().unwrap_or_else(|_| Report::off(App::Ollama, false)), lmstudio.join().unwrap_or_else(|_| Report::off(App::LmStudio, false))]
    })
}

fn as_u64(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| value.as_f64().filter(|number| *number >= 0.0).map(|number| number as u64))
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str).filter(|text| !text.is_empty())
}

/// Ollama's report, or `None` when nothing answers like Ollama at `at`. Its routes are at the address's root, whatever prefix was typed.
pub fn ollama(at: Endpoint<'_>, memory: u64, within: Within) -> Option<Report> {
    let root = at.target.root();
    let at = Endpoint::keyed(&root, at.key);
    let (status, version) = call_json_within(&Request::get(at, "/api/version"), within).ok()?;
    // Anything at an address that says 200 to every path is not Ollama: its version is a text of its own.
    if status != 200 || text(&version, "version").is_none() {
        return None;
    }
    let mut report = Report {
        app: App::Ollama,
        state: State::NoModels,
        version: text(&version, "version").map(String::from),
        models: Vec::new(),
        hidden: Hidden::default(),
    };
    let tags = match call_json_within(&Request::get(at, "/api/tags"), within) {
        Ok((200, tags)) => tags,
        _ => return Some(report),
    };
    let running: Vec<String> = match call_json_within(&Request::get(at, "/api/ps"), within) {
        Ok((200, ps)) => ps["models"].as_array().into_iter().flatten().filter_map(|model| text(model, "name").map(String::from)).collect(),
        _ => Vec::new(),
    };
    let listed: Vec<&Value> = tags["models"]
        .as_array()
        .into_iter()
        .flatten()
        // A cloud model is run on someone else's computer through Ollama: never one a local choice may name.
        .filter(|model| text(model, "remote_host").is_none() && text(model, "remote_model").is_none())
        .filter(|model| text(model, "name").is_some_and(|name| !name.ends_with("cloud")))
        .take(MAX_MODELS)
        .collect();
    let shown: Vec<Option<Value>> = std::thread::scope(|scope| {
        let asks: Vec<_> = listed
            .iter()
            .map(|model| {
                let name = text(model, "name").unwrap_or_default().to_owned();
                scope.spawn(move || {
                    let body = json!({ "model": name }).to_string();
                    match call_json_within(&Request::post(at, "/api/show", body.as_bytes()), within) {
                        Ok((200, shown)) => Some(shown),
                        _ => None,
                    }
                })
            })
            .collect();
        asks.into_iter().map(|ask| ask.join().ok().flatten()).collect()
    });
    for (model, shown) in listed.iter().zip(shown) {
        let name = text(model, "name").unwrap_or_default();
        let size = model.get("size").and_then(as_u64).unwrap_or(0);
        let capabilities: Vec<&str> =
            shown.as_ref().map(|shown| shown["capabilities"].as_array().into_iter().flatten().filter_map(Value::as_str).collect()).unwrap_or_default();
        if capabilities.contains(&"embedding") {
            report.hidden.embedding += 1;
        } else if !capabilities.contains(&"tools") {
            report.hidden.no_tools += 1;
        } else if !fits(size, memory) {
            report.hidden.too_big += 1;
        } else {
            let max_context = shown
                .as_ref()
                .and_then(|shown| shown["model_info"].as_object())
                .and_then(|info| info.iter().filter(|(key, _)| key.ends_with(".context_length")).filter_map(|(_, value)| as_u64(value)).max());
            let display = name.strip_suffix(":latest").unwrap_or(name);
            report.models.push(Model {
                id: name.to_owned(),
                name: display.to_owned(),
                size,
                max_context,
                loaded: running.iter().any(|running| running == name),
            });
        }
    }
    if !report.models.is_empty() {
        report.state = State::Ready;
    }
    Some(report)
}

/// LM Studio's report: from its current REST list (`/api/v1/models`, with sizes), else the older one (`/api/v0/models`, without). Its routes are at the
/// address's root, whatever prefix was typed.
pub fn lmstudio(at: Endpoint<'_>, memory: u64, within: Within) -> Option<Report> {
    let root = at.target.root();
    let at = Endpoint::keyed(&root, at.key);
    let mut report = Report { app: App::LmStudio, state: State::NoModels, version: None, models: Vec::new(), hidden: Hidden::default() };
    match call_json_within(&Request::get(at, "/api/v1/models"), within) {
        Ok((200, list)) if list["models"].is_array() => {
            for model in list["models"].as_array().into_iter().flatten() {
                let key = text(model, "key").unwrap_or_default();
                match text(model, "type") {
                    Some("embedding") => report.hidden.embedding += 1,
                    Some("llm") if model["capabilities"]["trained_for_tool_use"].as_bool() == Some(true) && !key.is_empty() => {
                        let size = model.get("size_bytes").and_then(as_u64).unwrap_or(0);
                        if fits(size, memory) {
                            report.models.push(Model {
                                id: key.to_owned(),
                                name: text(model, "display_name").unwrap_or(key).to_owned(),
                                size,
                                max_context: model.get("max_context_length").and_then(as_u64),
                                loaded: model["loaded_instances"].as_array().is_some_and(|loaded| !loaded.is_empty()),
                            });
                        } else {
                            report.hidden.too_big += 1;
                        }
                    }
                    _ => report.hidden.no_tools += 1,
                }
            }
        }
        Ok((404, _)) => match call_json_within(&Request::get(at, "/api/v0/models"), within) {
            Ok((200, list)) if list["data"].is_array() => {
                for model in list["data"].as_array().into_iter().flatten() {
                    let id = text(model, "id").unwrap_or_default();
                    match text(model, "type") {
                        Some("embeddings") => report.hidden.embedding += 1,
                        Some("llm" | "vlm")
                            if model["capabilities"].as_array().is_some_and(|caps| caps.iter().any(|cap| cap == "tool_use")) && !id.is_empty() =>
                        {
                            report.models.push(Model {
                                id: id.to_owned(),
                                name: id.to_owned(),
                                size: 0,
                                max_context: model.get("max_context_length").and_then(as_u64),
                                loaded: text(model, "state") == Some("loaded"),
                            });
                        }
                        _ => report.hidden.no_tools += 1,
                    }
                }
            }
            _ => return None,
        },
        Ok(_) | Err(Failure::Bad) => return None,
        Err(_) => return None,
    }
    if !report.models.is_empty() {
        report.state = State::Ready;
    }
    Some(report)
}

/// The report of an app that speaks the OpenAI format at `at`, with the target it answered at: `GET <prefix>/models` lists the ids (a typed address with no
/// prefix is asked at `/v1` and then at the root, and the one that answers is kept). Every id is listed, with no filter on tools or size, which this list
/// does not carry. The room for chat is read where the app reports it: a model's `max_model_len` (vLLM) or `context_length`, else llama.cpp's `/props`
/// (`n_ctx`, the room a request gets). `None` when nothing answers in that shape.
pub fn openai(at: Endpoint<'_>, within: Within) -> Option<(Report, Target)> {
    let asked: Vec<Target> =
        if at.target.prefix().is_empty() { ["/v1", ""].iter().filter_map(|prefix| at.target.with_prefix(prefix)).collect() } else { vec![at.target.clone()] };
    let (target, list) = asked.into_iter().find_map(|target| {
        let route = target.path("/models");
        match call_json_within(&Request::get(Endpoint::keyed(&target, at.key), &route), within) {
            Ok((200, list)) if list["data"].is_array() => Some((target, list)),
            _ => None,
        }
    })?;
    let served = props_context(Endpoint::keyed(&target, at.key), within);
    let models: Vec<Model> = list["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|model| text(model, "id").map(|id| (id, model)))
        .take(MAX_LISTED)
        .map(|(id, model)| Model {
            id: id.to_owned(),
            name: id.to_owned(),
            size: 0,
            max_context: ["max_model_len", "context_length", "max_context_length"].iter().find_map(|key| model.get(key).and_then(as_u64)).or(served),
            loaded: false,
        })
        .collect();
    let state = if models.is_empty() { State::NoModels } else { State::Ready };
    Some((Report { app: App::OpenAi, state, version: None, models, hidden: Hidden::default() }, target))
}

/// The room for chat llama.cpp's server says a request gets (`GET /props`, at the address's root), when it is one.
fn props_context(at: Endpoint<'_>, within: Within) -> Option<u64> {
    let root = at.target.root();
    let (status, props) = call_json_within(&Request::get(Endpoint::keyed(&root, at.key), "/props"), within).ok()?;
    if status != 200 {
        return None;
    }
    props["default_generation_settings"]["n_ctx"].as_u64().or_else(|| props["n_ctx"].as_u64()).filter(|room| *room > 0)
}

/// Whether the app is installed here: its application, its program on the search path, or its per-user install.
pub fn installed(app: App) -> bool {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from);
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let path = std::env::var_os("PATH");
    installed_in(app, home.as_deref(), local.as_deref(), path.as_deref(), Path::new("/"))
}

/// `installed` with the places it looks given, `root` standing for the top of the file system (a test's own folder).
fn installed_in(app: App, home: Option<&Path>, local: Option<&Path>, path: Option<&std::ffi::OsStr>, root: &Path) -> bool {
    let (bundles, programs, per_user): (&[&str], &[&str], &[&str]) = match app {
        App::Ollama => (&["Applications/Ollama.app"], &["ollama", "ollama.exe"], &["Programs/Ollama/ollama.exe"]),
        App::LmStudio => (&["Applications/LM Studio.app"], &["lms", "lms.exe"], &["Programs/LM Studio/LM Studio.exe"]),
        // An app Sylo doesn't know by name is found by its address alone.
        App::OpenAi => return false,
    };
    let mut places: Vec<PathBuf> = bundles.iter().map(|bundle| root.join(bundle)).collect();
    if let Some(home) = home {
        places.extend(bundles.iter().map(|bundle| home.join(bundle)));
        if app == App::LmStudio {
            places.extend([home.join(".lmstudio/bin/lms"), home.join(".lmstudio/bin/lms.exe")]);
            // LM Studio on Linux is an AppImage, usually kept in ~/Applications.
            let kept = std::fs::read_dir(home.join("Applications")).into_iter().flatten().flatten();
            places.extend(kept.map(|entry| entry.path()).filter(|path| {
                path.file_name().and_then(|name| name.to_str()).is_some_and(|name| name.starts_with("LM-Studio") && name.ends_with(".AppImage"))
            }));
        }
    }
    // A distribution's Ollama package puts its data here and its program in /usr/bin.
    if app == App::Ollama {
        places.push(root.join("usr/share/ollama"));
    }
    if let Some(local) = local {
        places.extend(per_user.iter().map(|program| local.join(program)));
    }
    for folder in path.map(std::env::split_paths).into_iter().flatten() {
        places.extend(programs.iter().map(|program| folder.join(program)));
    }
    for folder in ["usr/local/bin", "opt/homebrew/bin", "usr/bin"] {
        places.extend(programs.iter().map(|program| root.join(folder).join(program)));
    }
    places.iter().any(|place| place.exists())
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::time::Duration;

    use serde_json::json;

    use super::{App, Hidden, State, Where, all, fits, installed_in, lmstudio, ollama, openai};
    use crate::local_model::http::{Deadline, Waits, Within};
    use crate::local_model::stub::{Piece, Stub, bytes, json_reply};
    use crate::local_model::target::{Endpoint, Target};

    const WAITS: Waits = Waits { connect: Duration::from_millis(500), first_byte: Duration::from_secs(2), idle: Duration::from_secs(2) };

    fn within() -> Within {
        Within::new(WAITS, Deadline::after(Duration::from_secs(20)))
    }
    const GIB: u64 = 1 << 30;

    /// The loopback at `port`, as a request is made to it.
    fn at(port: u16) -> Endpoint<'static> {
        Endpoint::of(Box::leak(Box::new(Target::loopback(port))))
    }

    fn ollama_stub() -> Stub {
        Stub::start(|request| match (request.method.as_str(), request.path.as_str()) {
            ("GET", "/api/version") => json_reply(200, &json!({"version": "0.13.1"})),
            ("GET", "/api/tags") => json_reply(
                200,
                &json!({"models": [
                    {"name": "qwen3:8b", "size": 5 * GIB},
                    {"name": "llama3.2:latest", "size": 2 * GIB},
                    {"name": "nomic-embed-text:latest", "size": GIB / 4},
                    {"name": "old-completion:7b", "size": 4 * GIB},
                    {"name": "giant:70b", "size": 40 * GIB},
                    {"name": "gpt-oss:120b-cloud", "size": 0, "remote_host": "https://ollama.com:443", "remote_model": "gpt-oss:120b"},
                ]}),
            ),
            ("GET", "/api/ps") => json_reply(200, &json!({"models": [{"name": "llama3.2:latest", "context_length": 4096}]})),
            ("POST", "/api/show") => {
                let asked: serde_json::Value = serde_json::from_slice(&request.body).expect("json");
                let (capabilities, info) = match asked["model"].as_str().expect("a model") {
                    "qwen3:8b" => (json!(["completion", "tools", "thinking"]), json!({"qwen3.context_length": 40960, "general.architecture": "qwen3"})),
                    "llama3.2:latest" => (json!(["completion", "tools"]), json!({"llama.context_length": 131_072})),
                    "nomic-embed-text:latest" => (json!(["embedding"]), json!({"nomic-bert.context_length": 2048})),
                    "giant:70b" => (json!(["completion", "tools"]), json!({"llama.context_length": 131_072})),
                    _ => (json!(["completion"]), json!({})),
                };
                json_reply(200, &json!({"capabilities": capabilities, "model_info": info}))
            }
            _ => json_reply(404, &json!({"error": "no"})),
        })
    }

    #[test]
    fn a_listener_that_trickles_never_holds_the_look_past_its_one_deadline() {
        // each piece comes inside the idle wait, so no single read ever times out; only the overall deadline can end it
        let stub = Stub::start(|_| {
            let mut script = vec![bytes("HTTP/1.1 200 X\r\ncontent-type: application/json\r\ncontent-length: 100000\r\nconnection: close\r\n\r\n")];
            for _ in 0..100 {
                script.push(Piece::Pause(Duration::from_millis(100)));
                script.push(bytes("x"));
            }
            script
        });
        let began = std::time::Instant::now();
        let within = Within::new(WAITS, Deadline::after(Duration::from_millis(700)));
        assert!(ollama(at(stub.port()), 0, within).is_none());
        assert!(began.elapsed() < Duration::from_secs(4), "ended at its deadline, not when the listener stopped: {:?}", began.elapsed());
    }

    #[test]
    fn ollama_lists_models_that_use_tools_and_fit_and_counts_the_rest() {
        let stub = ollama_stub();
        let report = ollama(at(stub.port()), 16 * GIB, within()).expect("answers");
        assert_eq!(report.state, State::Ready);
        assert_eq!(report.version.as_deref(), Some("0.13.1"));
        let ids: Vec<&str> = report.models.iter().map(|model| model.id.as_str()).collect();
        assert_eq!(ids, ["qwen3:8b", "llama3.2:latest"], "tools and fits; the cloud model is not a candidate at all");
        assert_eq!(report.models[0].max_context, Some(40_960));
        assert_eq!(report.models[0].size, 5 * GIB);
        assert_eq!(report.models[1].name, "llama3.2", "without the default tag");
        assert!(report.models[1].loaded && !report.models[0].loaded);
        assert_eq!(report.hidden, Hidden { no_tools: 1, embedding: 1, too_big: 1 });
        let shown = report.to_json();
        assert_eq!(shown["hidden"], json!({"noTools": 1, "embedding": 1, "tooBig": 1}));
        assert_eq!(shown["models"][0], json!({"id": "qwen3:8b", "name": "qwen3:8b", "sizeBytes": 5 * GIB, "maxContext": 40_960, "loaded": false}));
    }

    #[test]
    fn unknown_memory_fits_everything_and_a_small_one_hides_the_big_models() {
        let stub = ollama_stub();
        assert_eq!(ollama(at(stub.port()), 0, within()).expect("answers").models.len(), 3);
        let small = ollama(at(stub.port()), 8 * GIB, within()).expect("answers");
        assert_eq!(small.models.iter().map(|model| model.id.as_str()).collect::<Vec<_>>(), ["llama3.2:latest"], "70% of 8 GiB less a chat's room");
        assert!(fits(5 * GIB, 16 * GIB) && !fits(5 * GIB, 8 * GIB) && fits(0, 8 * GIB));
    }

    #[test]
    fn an_ollama_with_no_usable_model_is_no_models() {
        let stub = Stub::start(|request| match request.path.as_str() {
            "/api/version" => json_reply(200, &json!({"version": "0.13.1"})),
            _ => json_reply(200, &json!({"models": []})),
        });
        let report = ollama(at(stub.port()), 16 * GIB, within()).expect("answers");
        assert_eq!((report.state, report.models.len()), (State::NoModels, 0));
    }

    #[test]
    fn nothing_listening_is_not_an_answer() {
        let port = crate::local_model::stub::unused_port();
        assert!(ollama(at(port), 0, within()).is_none());
        assert!(lmstudio(at(port), 0, within()).is_none());
    }

    #[test]
    fn lm_studio_current_list_has_sizes_and_the_older_one_none() {
        let stub = Stub::start(|request| match request.path.as_str() {
            "/api/v1/models" => json_reply(
                200,
                &json!({"models": [
                    {"type": "llm", "key": "qwen/qwen3-8b", "display_name": "Qwen3 8B", "size_bytes": 5 * GIB, "max_context_length": 40960,
                     "loaded_instances": [{"id": "qwen/qwen3-8b", "config": {"context_length": 4096}}], "capabilities": {"vision": false, "trained_for_tool_use": true}},
                    {"type": "llm", "key": "x/plain", "display_name": "Plain", "size_bytes": GIB, "max_context_length": 4096, "loaded_instances": [],
                     "capabilities": {"vision": false, "trained_for_tool_use": false}},
                    {"type": "llm", "key": "x/huge", "display_name": "Huge", "size_bytes": 80 * GIB, "max_context_length": 131_072, "loaded_instances": [],
                     "capabilities": {"vision": false, "trained_for_tool_use": true}},
                    {"type": "embedding", "key": "nomic", "display_name": "Nomic", "size_bytes": GIB / 4, "max_context_length": 2048, "loaded_instances": []},
                ]}),
            ),
            _ => json_reply(404, &json!({})),
        });
        let report = lmstudio(at(stub.port()), 16 * GIB, within()).expect("answers");
        assert_eq!(report.state, State::Ready);
        assert_eq!(report.models.len(), 1);
        assert_eq!((report.models[0].id.as_str(), report.models[0].name.as_str(), report.models[0].loaded), ("qwen/qwen3-8b", "Qwen3 8B", true));
        assert_eq!(report.hidden, Hidden { no_tools: 1, embedding: 1, too_big: 1 });
        assert!(report.to_json().get("version").is_none());

        let older = Stub::start(|request| match request.path.as_str() {
            "/api/v0/models" => json_reply(
                200,
                &json!({"object": "list", "data": [
                    {"id": "qwen2.5-7b", "type": "llm", "state": "not-loaded", "max_context_length": 32768, "capabilities": ["tool_use"]},
                    {"id": "llava", "type": "vlm", "state": "loaded", "max_context_length": 4096, "capabilities": []},
                    {"id": "nomic", "type": "embeddings", "state": "not-loaded", "max_context_length": 2048},
                ]}),
            ),
            _ => json_reply(404, &json!({})),
        });
        let report = lmstudio(at(older.port()), 8 * GIB, within()).expect("answers");
        assert_eq!(report.models.len(), 1, "no size known: it fits");
        assert_eq!((report.models[0].id.as_str(), report.models[0].size, report.models[0].max_context), ("qwen2.5-7b", 0, Some(32_768)));
        assert_eq!(report.hidden, Hidden { no_tools: 1, embedding: 1, too_big: 0 });
    }

    #[test]
    fn a_program_that_is_there_but_not_answering_is_server_off_and_nothing_is_not_installed() {
        let on = Stub::start(|request| match request.path.as_str() {
            "/api/version" => json_reply(200, &json!({"version": "1"})),
            _ => json_reply(200, &json!({"models": []})),
        });
        let off = crate::local_model::stub::unused_port();
        let installed = |app: App| app == App::LmStudio;
        let reports = all(&Where { ollama: on.port(), lmstudio: off, installed: &installed }, 0, within());
        assert_eq!((reports[0].app, reports[0].state), (App::Ollama, State::NoModels));
        assert_eq!((reports[1].app, reports[1].state), (App::LmStudio, State::ServerOff));
        let none = |_: App| false;
        let reports = all(&Where { ollama: off, lmstudio: off, installed: &none }, 0, within());
        assert!(reports.iter().all(|report| report.state == State::NotInstalled));
    }

    #[test]
    fn installed_looks_for_the_application_a_program_or_a_per_user_install() {
        let dir = crate::hands::testing::TempDir::new("lm-installed");
        let root = dir.path();
        assert!(!installed_in(App::Ollama, Some(root), Some(root), Some(std::ffi::OsStr::new("")), root));
        std::fs::create_dir_all(root.join("Applications/Ollama.app")).expect("a bundle");
        assert!(installed_in(App::Ollama, None, None, None, root));
        assert!(!installed_in(App::LmStudio, None, None, None, root));
        std::fs::create_dir_all(root.join(".lmstudio/bin")).expect("a folder");
        std::fs::write(root.join(".lmstudio/bin/lms"), b"").expect("a program");
        assert!(installed_in(App::LmStudio, Some(root), None, None, Path::new("/nonexistent")));
        let bin = root.join("bin");
        std::fs::create_dir_all(&bin).expect("a folder");
        std::fs::write(bin.join("ollama"), b"").expect("a program");
        assert!(installed_in(App::Ollama, None, None, Some(bin.as_os_str()), Path::new("/nonexistent")));
    }

    #[test]
    fn an_openai_app_lists_every_model_unfiltered_with_the_room_it_reports_and_a_typed_address_without_a_prefix_is_asked_at_v1() {
        let stub = Stub::start(|request| match request.path.as_str() {
            "/v1/models" => json_reply(
                200,
                &json!({"object": "list", "data": [
                    {"id": "meta-llama/Llama-3.1-8B-Instruct", "object": "model", "max_model_len": 32768},
                    {"id": "intfloat/e5-small", "object": "model"},
                    {"object": "model"},
                ]}),
            ),
            _ => json_reply(404, &json!({})),
        });
        let (report, found) = openai(at(stub.port()), within()).expect("answers");
        assert_eq!(report.app, App::OpenAi);
        assert_eq!(report.state, State::Ready);
        let ids: Vec<(&str, Option<u64>, u64, bool)> =
            report.models.iter().map(|model| (model.id.as_str(), model.max_context, model.size, model.loaded)).collect();
        assert_eq!(
            ids,
            [("meta-llama/Llama-3.1-8B-Instruct", Some(32_768), 0, false), ("intfloat/e5-small", None, 0, false)],
            "no filter on tools or size; an entry with no id is skipped"
        );
        assert_eq!(found.prefix(), "/v1", "the one that answered is kept");
        assert_eq!(report.to_json()["app"], json!("openai"));
        assert_eq!(report.to_json()["hidden"], json!({"noTools": 0, "embedding": 0, "tooBig": 0}));
        // with no /v1 route, the root's
        let bare = Stub::start(|request| match request.path.as_str() {
            "/models" => json_reply(200, &json!({"data": [{"id": "x"}]})),
            _ => json_reply(404, &json!({})),
        });
        let (_, found) = openai(at(bare.port()), within()).expect("answers");
        assert_eq!(found.prefix(), "", "the root's");
        // a typed prefix is the only one asked
        let typed = Target::parse(&format!("127.0.0.1:{}/openai/v1", stub.port()), 0).expect("an address");
        assert!(openai(Endpoint::of(&typed), within()).is_none(), "nothing at that prefix");
        assert_eq!(stub.requests().iter().filter(|request| request.path.starts_with("/openai")).count(), 1);
    }

    #[test]
    fn llama_cpps_props_say_the_room_a_request_gets_and_an_empty_list_is_no_models() {
        let stub = Stub::start(|request| match request.path.as_str() {
            "/v1/models" => json_reply(200, &json!({"object": "list", "data": [{"id": "qwen3-8b-q4.gguf", "meta": {"n_ctx_train": 40960}}]})),
            "/props" => json_reply(200, &json!({"default_generation_settings": {"n_ctx": 16384}, "total_slots": 1})),
            _ => json_reply(404, &json!({})),
        });
        let (report, _) = openai(at(stub.port()), within()).expect("answers");
        assert_eq!(report.models[0].max_context, Some(16_384), "the room a request gets, not what the model was trained for");
        let empty = Stub::start(|request| match request.path.as_str() {
            "/v1/models" => json_reply(200, &json!({"data": []})),
            _ => json_reply(404, &json!({})),
        });
        let (report, _) = openai(at(empty.port()), within()).expect("answers");
        assert_eq!((report.state, report.models.len()), (State::NoModels, 0));
    }

    #[test]
    fn something_that_is_not_an_openai_app_or_redirects_is_not_one_and_the_key_goes_as_a_bearer_token() {
        let page = Stub::start(|_| json_reply(200, &json!({"hello": "world"})));
        assert!(openai(at(page.port()), within()).is_none(), "a 200 without a list is not a model app");
        let elsewhere = Stub::start(|_| json_reply(200, &json!({"data": [{"id": "x"}]})));
        let target = format!("http://127.0.0.1:{}/v1/models", elsewhere.port());
        let redirects = Stub::start(move |_| {
            vec![crate::local_model::stub::bytes(&format!("HTTP/1.1 302 X\r\nlocation: {target}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"))]
        });
        assert!(openai(at(redirects.port()), within()).is_none(), "a redirect is not followed");
        assert!(elsewhere.requests().is_empty());
        let guarded = Stub::start(|request| match request.header("authorization") {
            Some("Bearer sk-1") => json_reply(200, &json!({"data": [{"id": "x"}]})),
            _ => json_reply(401, &json!({"error": "no"})),
        });
        let target = Target::loopback(guarded.port());
        assert!(openai(Endpoint::of(&target), within()).is_none());
        assert!(openai(Endpoint::keyed(&target, Some("sk-1")), within()).is_some());
        assert!(openai(Endpoint::keyed(&target, Some("bad\r\nx: y")), within()).is_none(), "a key that could end its header is never sent");
        assert!(guarded.requests().iter().all(|request| request.header("x").is_none()));
    }

    #[test]
    fn on_linux_a_distributions_program_and_an_appimage_count_as_installed() {
        let dir = crate::hands::testing::TempDir::new("lm-installed-linux");
        let root = dir.path();
        std::fs::create_dir_all(root.join("usr/bin")).expect("a folder");
        std::fs::write(root.join("usr/bin/ollama"), b"").expect("a program");
        assert!(installed_in(App::Ollama, None, None, None, root), "/usr/bin");
        let other = crate::hands::testing::TempDir::new("lm-installed-linux-2");
        std::fs::create_dir_all(other.path().join("usr/share/ollama")).expect("a folder");
        assert!(installed_in(App::Ollama, None, None, None, other.path()), "the package's data folder");
        let home = crate::hands::testing::TempDir::new("lm-installed-linux-3");
        assert!(!installed_in(App::LmStudio, Some(home.path()), None, None, Path::new("/nonexistent")));
        std::fs::create_dir_all(home.path().join("Applications")).expect("a folder");
        std::fs::write(home.path().join("Applications/LM-Studio-0.3.30-x64.AppImage"), b"").expect("an image");
        assert!(installed_in(App::LmStudio, Some(home.path()), None, None, Path::new("/nonexistent")));
        assert!(!installed_in(App::OpenAi, Some(home.path()), None, None, root), "an app known by its address alone is never installed");
    }
}
