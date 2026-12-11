//! The window's own path to its host (spec code-fast-path, section 2.2): the desktop window reads and writes its own computer's Code sessions over Tauri IPC,
//! with no round trip through the edge. Four commands, granted by `capabilities/code-local.json` to the window `main` at the app's own address alone:
//! `code_local_attach` (the window offers its session token, which must be the linked account's own), `code_local_data` (only `data_open` of the four kinds,
//! `data_credit` and `data_close`, read by the decoder the link uses), `code_local_send` and `code_local_start` (the person's own typed words, as
//! `code_session_type` and `code_run` with origin `turn`: the one place on this computer that sets it). Nothing here is written to disk, and no other op is
//! reachable from the window through it.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::Duration;

use serde_json::{Map, Value, json};
use tauri::AppHandle;
use tauri::Manager;
use tauri::ipc::{Channel, InvokeResponseBody};

use super::code::stream::lanes::Lanes;
use super::code::stream::streams::{MakePlane, Plane, Port};
use super::commands::{Hands, Offered};
use super::exec;
use super::log;
use super::wire::{DataClose, DataCredit, DataOpen, HostCall, HostResult, Message, Origin, ToHost};

/// The page's commands here: `generate_handler!` below, build.rs's app manifest and capabilities/code-local.json name exactly these, which a test checks.
pub const COMMANDS: [&str; 4] = ["code_local_attach", "code_local_data", "code_local_send", "code_local_start"];

/// The kinds of channel the window may open; the host's own plane refuses any other.
const KINDS: [&str; 4] = ["session", "page", "blob", "list"];

/// The calls the window made and is waiting for, by call id: the driver answers one of them here and never to your Sylo.
pub type Routes = Arc<Mutex<HashMap<String, Sender<HostResult>>>>;

pub fn take_route(routes: &Routes, call_id: &str) -> Option<Sender<HostResult>> {
    routes.lock().unwrap_or_else(PoisonError::into_inner).remove(call_id)
}

pub fn is_routed(routes: &Routes, call_id: &str) -> bool {
    routes.lock().unwrap_or_else(PoisonError::into_inner).contains_key(call_id)
}

/// One message to the window: a text frame or a data-plane part.
pub enum Frame {
    Text(String),
    Binary(Vec<u8>),
}

pub type Deliver = Box<dyn Fn(Frame) -> bool + Send + Sync>;

/// Where the window's plane sends: the one channel the window gave, or none. A message the window no longer takes drops the channel.
#[derive(Default)]
pub struct IpcPort {
    to: Mutex<Option<Deliver>>,
}

impl IpcPort {
    fn set(&self, deliver: Option<Deliver>) {
        *self.to.lock().unwrap_or_else(PoisonError::into_inner) = deliver;
    }

    fn deliver(&self, frame: Frame) {
        let mut to = self.to.lock().unwrap_or_else(PoisonError::into_inner);
        if to.as_ref().is_some_and(|deliver| !deliver(frame)) {
            *to = None;
        }
    }
}

impl Port for IpcPort {
    fn up(&self) -> bool {
        self.to.lock().unwrap_or_else(PoisonError::into_inner).is_some()
    }

    fn text(&self, frame: String) {
        self.deliver(Frame::Text(frame));
    }

    fn binary(&self, message: Vec<u8>) {
        self.deliver(Frame::Binary(message));
    }
}

enum Work {
    Open(Box<DataOpen>),
    Credit(DataCredit),
    Close(DataClose),
}

struct Attached {
    host_id: String,
    plane: Plane,
    port: Arc<IpcPort>,
    work: Sender<Work>,
}

/// The window's plane, made at the first attach: one thread serves it in the order the frames came, and the reading of an open is another thread's (`Lanes`).
#[derive(Default)]
pub struct Local {
    at: Mutex<Option<Attached>>,
}

impl Local {
    /// The window attached for `host_id`: its channel is where the plane sends from now on, and what an earlier window held ends.
    pub fn attach(&self, make: &MakePlane, host_id: &str, deliver: Deliver) -> bool {
        let mut at = self.at.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(held) = at.as_ref().filter(|held| held.host_id == host_id) {
            held.plane.close_all();
            held.port.set(Some(deliver));
            return true;
        }
        if let Some(old) = at.take() {
            old.plane.close_all();
            old.port.set(None);
        }
        let port = Arc::new(IpcPort::default());
        port.set(Some(deliver));
        let plane = make(Arc::clone(&port) as Arc<dyn Port>);
        plane.on_read_lag(Arc::new(|lag_ms| log::event_words("hands.data.receipt", &[("kind", "read"), ("path", "local")], &[("lag_ms", lag_ms)])));
        plane.on_pump(Arc::new(|timed| {
            log::event_words("hands.data.pump", &[("path", "local")], &[("lock_wait_ms", timed.lock_wait_ms), ("work_ms", timed.work_ms)])
        }));
        plane.on_list(Arc::new(|timed| {
            log::event_words("hands.data.list", &[("path", "local")], &[("lock_wait_ms", timed.lock_wait_ms), ("work_ms", timed.work_ms)])
        }));
        let (work, inbox) = mpsc::channel::<Work>();
        let served = plane.clone();
        let Ok(lanes) = Lanes::start("sylo-local-data") else {
            log::event("hands.no_thread", &[]);
            return false;
        };
        let spawned = thread::Builder::new().name(String::from("sylo-local-data")).spawn(move || {
            for work in inbox {
                let now = super::code::now_ms();
                match work {
                    Work::Open(frame) => {
                        let began = std::time::Instant::now();
                        let kind = KINDS.iter().find(|kind| **kind == frame.kind).copied().unwrap_or("other");
                        lanes.open(&served, &frame, now, move |code, timed| {
                            // Content-free: the kind and the code are words fixed in the program. `ms` is from the frame to its answer.
                            log::event_words(
                                "hands.local.open",
                                &[("kind", kind), ("code", code)],
                                &[
                                    ("ms", u64::try_from(began.elapsed().as_millis()).unwrap_or(u64::MAX)),
                                    ("lock_wait_ms", timed.lock_wait_ms),
                                    ("work_ms", timed.work_ms),
                                ],
                            );
                        });
                    }
                    Work::Credit(frame) => served.credit(&frame, now),
                    Work::Close(frame) => served.close(&frame),
                }
            }
            served.close_all();
        });
        if spawned.is_err() {
            log::event("hands.no_thread", &[]);
            return false;
        }
        *at = Some(Attached { host_id: String::from(host_id), plane, port, work });
        true
    }

    /// One frame of the window's: only `data_open` of the four kinds, `data_credit` and `data_close` are taken, and only for the host the window attached to.
    pub fn data(&self, host_id: &str, frame: &str) -> Result<(), &'static str> {
        let work = match ToHost::decode(Message::Text(frame)) {
            Ok(ToHost::DataOpen(open)) if KINDS.contains(&open.kind.as_str()) => Work::Open(Box::new(open)),
            Ok(ToHost::DataCredit(credit)) => Work::Credit(credit),
            Ok(ToHost::DataClose(close)) => Work::Close(close),
            _ => return Err("refused"),
        };
        let at = self.at.lock().unwrap_or_else(PoisonError::into_inner);
        let held = at.as_ref().filter(|held| held.host_id == host_id).ok_or("denied")?;
        held.work.send(work).map_err(|_| "denied")
    }
}

/// The key a computer writes the words of one send under: the request's digest, the same one the edge makes, so a send asked again on either path is one.
pub fn send_key(request_id: &str) -> String {
    super::code::sha256::hex(format!("remote-send:{request_id}").as_bytes())
}

/// The person's typed words for a session by its id, as the edge's `remote_send` gives them to a computer that speaks first. Files and a mode or model go through the edge.
pub fn send_call(session: &str, request_id: &str, text: &str, check: bool) -> HostCall {
    let mut args = Map::new();
    args.insert(String::from("session"), json!(session));
    args.insert(String::from("folder"), json!("~"));
    args.insert(String::from("text"), json!(text));
    args.insert(String::from("key"), json!(send_key(request_id)));
    args.insert(String::from("person"), json!(true));
    if check {
        args.insert(String::from("check"), json!(true));
    }
    call_of("code_session_type", args, request_id)
}

/// A session the device names, started in `folder` with the person's words: the same `code_run` the edge's `remote_start` makes, in the mode that asks.
pub fn start_call(request_id: &str, session: &str, folder: &str, text: &str, model: Option<&str>) -> HostCall {
    let mut args = Map::new();
    args.insert(String::from("folder"), json!(folder));
    args.insert(String::from("text"), json!(text));
    args.insert(String::from("mode"), json!("default"));
    args.insert(String::from("session"), json!(session));
    args.insert(String::from("key"), json!(send_key(request_id)));
    if let Some(model) = model.filter(|model| *model != "default") {
        args.insert(String::from("model"), json!(model));
    }
    call_of("code_run", args, request_id)
}

/// `request_id` names the work: an Ask grant is made for one request and is not reused by the next start or send from the window.
fn call_of(op: &str, args: Map<String, Value>, request_id: &str) -> HostCall {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let budget_ms = super::ops::find(op).map_or(15_000, |found| found.budget_ms);
    let call_id = format!("local-{}-{}", super::code::now_ms(), NEXT.fetch_add(1, Ordering::SeqCst));
    HostCall {
        call_id,
        op: String::from(op),
        args,
        budget_ms,
        origin: Origin::Turn,
        work: format!("local-{request_id}"),
        action: None,
        commit: None,
        read_outside: None,
        lift: None,
    }
}

fn refused(code: &str) -> Value {
    json!({"ok": false, "code": code})
}

/// Runs `call` through the host's single entry and waits for its answer, which comes back here and never goes to your Sylo.
fn run_here(hands: &Arc<Hands>, call: HostCall) -> Value {
    let Some(driver) = hands.local_driver() else { return refused("unavailable") };
    let (routes, wait) = (driver.local_routes(), Duration::from_millis(call.budget_ms.saturating_add(5_000)));
    let (tx, rx) = mpsc::channel();
    let call_id = call.call_id.clone();
    routes.lock().unwrap_or_else(PoisonError::into_inner).insert(call_id.clone(), tx);
    exec::run(hands, call, super::code::now_ms());
    rx.recv_timeout(wait).map_or_else(
        |_| {
            take_route(&routes, &call_id);
            refused("unknown")
        },
        |result| json!({"ok": true, "result": result}),
    )
}

/// `code_local_send`: words with no files, mode or model, to a session by its id.
pub fn send(hands: &Arc<Hands>, host_id: &str, session: &str, request_id: &str, text: &str, attached: &[String], again: Option<&str>) -> Value {
    if hands.local_standing().as_deref() != Some(host_id) {
        return refused("denied");
    }
    if !attached.is_empty() || text.is_empty() || !matches!(again, None | Some("send" | "check")) {
        return refused("unsupported");
    }
    run_here(hands, send_call(session, request_id, text, again == Some("check")))
}

/// `code_local_start`: a session the device made the id of, started in a folder.
pub fn start(hands: &Arc<Hands>, host_id: &str, request_id: &str, session: &str, folder: &str, text: &str, model: Option<&str>) -> Value {
    if hands.local_standing().as_deref() != Some(host_id) {
        return refused("denied");
    }
    if text.is_empty() {
        return refused("unsupported");
    }
    run_here(hands, start_call(request_id, session, folder, text, model))
}

/// `code_local_attach`: the host id the window may use, once its token is the linked account's own.
pub fn attach(hands: &Arc<Hands>, token: String, deliver: Deliver) -> Value {
    let host_id = match hands.local_check(&Offered::new(token)) {
        Ok(host_id) => host_id,
        Err(code) => return refused(code),
    };
    let Some(make) = hands.local_driver().and_then(|driver| driver.local_make()) else { return refused("unsupported") };
    if hands.local().attach(&make, &host_id, deliver) {
        log::event("hands.local.attach", &[]);
        json!({"ok": true, "hostId": host_id})
    } else {
        refused("unavailable")
    }
}

/// `code_local_data`: one frame, for the host the window attached to while it still stands.
pub fn data(hands: &Hands, host_id: &str, frame: &str) -> Value {
    if hands.local_standing().as_deref() != Some(host_id) {
        return refused("denied");
    }
    hands.local().data(host_id, frame).map_or_else(refused, |()| json!({"ok": true}))
}

fn hands_of(handle: &AppHandle) -> Option<Arc<Hands>> {
    handle.try_state::<Arc<Hands>>().map(|hands| Arc::clone(hands.inner()))
}

// The token goes to the host's own check and nowhere else, as `hands_token`'s does. Text frames reach the window as parsed JSON, parts as raw bytes.
#[tauri::command]
async fn code_local_attach(handle: AppHandle, channel: Channel<InvokeResponseBody>, token: String) -> Value {
    let Some(hands) = hands_of(&handle) else { return refused("unsupported") };
    let deliver: Deliver = Box::new(move |frame| {
        let body = match frame {
            Frame::Text(text) => InvokeResponseBody::Json(text),
            Frame::Binary(bytes) => InvokeResponseBody::Raw(bytes),
        };
        channel.send(body).is_ok()
    });
    tauri::async_runtime::spawn_blocking(move || attach(&hands, token, deliver)).await.unwrap_or_else(|_| refused("unavailable"))
}

#[tauri::command]
async fn code_local_data(handle: AppHandle, host_id: String, frame: String) -> Value {
    let Some(hands) = hands_of(&handle) else { return refused("unsupported") };
    tauri::async_runtime::spawn_blocking(move || data(&hands, &host_id, &frame)).await.unwrap_or_else(|_| refused("unavailable"))
}

#[tauri::command]
async fn code_local_send(
    handle: AppHandle,
    host_id: String,
    session: String,
    key: String,
    text: String,
    attached: Option<Vec<String>>,
    again: Option<String>,
) -> Value {
    let Some(hands) = hands_of(&handle) else { return refused("unsupported") };
    let attached = attached.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || send(&hands, &host_id, &session, &key, &text, &attached, again.as_deref()))
        .await
        .unwrap_or_else(|_| refused("unavailable"))
}

#[tauri::command]
async fn code_local_start(
    handle: AppHandle,
    host_id: String,
    request_id: String,
    session: String,
    folder: String,
    text: String,
    model: Option<String>,
) -> Value {
    let Some(hands) = hands_of(&handle) else { return refused("unsupported") };
    tauri::async_runtime::spawn_blocking(move || start(&hands, &host_id, &request_id, &session, &folder, &text, model.as_deref()))
        .await
        .unwrap_or_else(|_| refused("unavailable"))
}

/// The commands' handler: exactly `COMMANDS`.
pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![code_local_attach, code_local_data, code_local_send, code_local_start]
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    #[test]
    fn the_surface_is_the_four_commands_and_the_capability_is_the_main_window_alone() {
        let source = include_str!("code_local.rs");
        let start = source.find("tauri::generate_handler![").map(|at| at + "tauri::generate_handler![".len()).expect("the handler");
        let end = source[start..].find(']').map(|at| start + at).expect("it ends");
        let handled: Vec<&str> = source[start..end].split(',').map(str::trim).collect();
        assert_eq!(handled, COMMANDS, "the handler");
        let manifest = include_str!("../../build.rs");
        assert!(COMMANDS.iter().all(|command| manifest.contains(&format!("\"{command}\""))), "build.rs's app manifest names each");
        let capability: Value = serde_json::from_str(include_str!("../../capabilities/code-local.json")).expect("the capability");
        let mut members: Vec<&String> = capability.as_object().expect("an object").keys().collect();
        members.sort();
        assert_eq!(members, ["description", "identifier", "permissions", "windows"], "no remote URLs, webviews or platforms");
        assert_eq!(capability["windows"], json!(["main"]));
        let allowed: Vec<String> = COMMANDS.iter().map(|command| format!("allow-{}", command.replace('_', "-"))).collect();
        assert_eq!(capability["permissions"], json!(allowed), "only the four commands");
        let config: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).expect("the config");
        assert!(config["app"]["security"]["capabilities"].as_array().expect("named").contains(&json!("code-local")));
    }

    #[test]
    fn the_windows_calls_are_the_persons_typed_words_and_a_start_and_nothing_else() {
        let send = send_call("a".repeat(36).as_str(), "request-1", "hello", false);
        assert_eq!((send.op.as_str(), send.origin, send.args.get("person")), ("code_session_type", Origin::Turn, Some(&json!(true))));
        assert!(send.args.get("check").is_none());
        assert_eq!(send_call("a", "request-1", "hello", true).args.get("check"), Some(&json!(true)));
        assert_eq!(send.args["key"], json!(send_key("request-1")), "the key is the edge's digest of the request, so either path is one send");
        let start = start_call("request-2", &"b".repeat(36), "/work", "go", Some("opus"));
        assert_eq!((start.op.as_str(), start.origin, start.args["mode"].clone()), ("code_run", Origin::Turn, json!("default")), "the mode that asks");
        assert!(start.args.get("person").is_none());
        assert_ne!(send.call_id, start.call_id);
    }

    // An Ask grant is keyed by the work: two starts or sends from the window must not share one, and one request's retry keeps its own.
    #[test]
    fn each_request_from_the_window_is_its_own_work_so_an_ask_grant_is_not_reused() {
        let (session, other) = ("a".repeat(36), "b".repeat(36));
        let first = start_call("request-1", &session, "/work", "go", None);
        let second = start_call("request-2", &other, "/work", "go", None);
        assert_ne!(first.work, second.work);
        assert_ne!(send_call(&session, "request-3", "hi", false).work, send_call(&session, "request-4", "hi", false).work);
        assert_eq!(send_call(&session, "request-3", "hi", false).work, send_call(&session, "request-3", "hi", true).work, "a retried request is the same work");
        assert_ne!(first.work, "local");
    }

    // Only a data frame of a session, page, blob or list, a credit and a close are taken; everything else the link would carry is refused, whatever the window is
    // attached to, and a good frame with nothing attached is refused too.
    #[test]
    fn the_window_may_send_only_the_data_frames_the_host_reads() {
        let local = Local::default();
        let refused = |frame: &str| local.data("host", frame);
        for frame in [
            r#"{"v":1,"type":"host_call","callId":"c","op":"code_session_send","args":{},"budgetMs":1000,"origin":"turn","work":"w"}"#,
            r#"{"v":1,"type":"pause"}"#,
            r#"{"v":1,"type":"welcome","minor":1,"latestSeq":0}"#,
            r#"{"v":1,"type":"data_open","chan":1,"kind":"remote_session"}"#,
            r#"{"v":1,"type":"data_open","chan":1,"kind":"something"}"#,
            // kinds the link's decoder takes that the window does not: files, pictures and the box
            r#"{"v":1,"type":"data_open","chan":1,"kind":"file","credit":4096}"#,
            r#"{"v":1,"type":"data_open","chan":1,"kind":"box","credit":4096}"#,
            "not json",
        ] {
            assert_eq!(refused(frame), Err("refused"), "{frame}");
        }
        for frame in [
            r#"{"v":1,"type":"data_open","chan":1,"kind":"list","credit":4096}"#,
            r#"{"v":1,"type":"data_credit","chan":1,"bytes":0}"#,
            r#"{"v":1,"type":"data_close","chan":1}"#,
        ] {
            assert_eq!(refused(frame), Err("denied"), "{frame}: nothing is attached");
        }
    }

    #[test]
    fn a_port_with_no_window_is_down_and_one_the_window_no_longer_takes_is_dropped() {
        let port = IpcPort::default();
        assert!(!port.up());
        let heard = Arc::new(Mutex::new(Vec::new()));
        let log = Arc::clone(&heard);
        port.set(Some(Box::new(move |frame| {
            log.lock().expect("log").push(matches!(frame, Frame::Binary(_)));
            heard.lock().expect("log").len() < 2
        })));
        assert!(port.up());
        port.text(String::from("{}"));
        port.binary(vec![1]);
        assert!(!port.up(), "the second message was refused: the window is gone");
    }
}
