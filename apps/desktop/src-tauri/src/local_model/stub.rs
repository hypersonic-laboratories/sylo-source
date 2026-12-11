//! A stand-in for a model app on the loopback, for the tests: a listener on a port of the system's choosing that answers each request with a
//! script of pieces, so a test can make a reply stream, stall, redirect or end early.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::Duration;

/// One request the stub was sent.
#[derive(Clone, Debug)]
pub struct Request {
    pub method: String,
    pub path: String,
    /// Header names in lowercase.
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Request {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
    }

    pub fn json(&self) -> serde_json::Value {
        serde_json::from_slice(&self.body).expect("a JSON body")
    }
}

/// A gate a test opens when the stub may go on.
#[derive(Clone, Default)]
pub struct Gate(Arc<(Mutex<bool>, Condvar)>);

impl Gate {
    pub fn open(&self) {
        *self.0.0.lock().unwrap_or_else(PoisonError::into_inner) = true;
        self.0.1.notify_all();
    }

    fn wait(&self) {
        let mut open = self.0.0.lock().unwrap_or_else(PoisonError::into_inner);
        while !*open {
            open = self.0.1.wait(open).unwrap_or_else(PoisonError::into_inner);
        }
    }
}

/// How many connections the stub saw closed by the other end while it held them open (`Piece::UntilClosed`).
#[derive(Clone, Default)]
pub struct Closed(Arc<AtomicUsize>);

impl Closed {
    pub fn count(&self) -> usize {
        self.0.load(Ordering::SeqCst)
    }
}

/// What the stub does, in order, before it closes the connection.
pub enum Piece {
    Bytes(Vec<u8>),
    Pause(Duration),
    Wait(Gate),
    /// Says nothing more and holds the connection open until the other end closes it (counted), or a minute has passed.
    UntilClosed(Closed),
}

pub fn bytes(text: &str) -> Piece {
    Piece::Bytes(text.as_bytes().to_vec())
}

/// A complete JSON answer with a length.
pub fn json_reply(status: u16, body: &serde_json::Value) -> Vec<Piece> {
    let body = body.to_string();
    vec![bytes(&format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()))]
}

/// The head of an answer whose body is chunked.
pub fn chunked_head(status: u16, content_type: &str) -> Piece {
    bytes(&format!("HTTP/1.1 {status} X\r\ncontent-type: {content_type}\r\ntransfer-encoding: chunked\r\nconnection: close\r\n\r\n"))
}

/// The head of an answer whose body runs until the close.
pub fn open_head(status: u16, content_type: &str) -> Piece {
    bytes(&format!("HTTP/1.1 {status} X\r\ncontent-type: {content_type}\r\nconnection: close\r\n\r\n"))
}

pub fn chunk(text: &str) -> Piece {
    bytes(&format!("{:x}\r\n{text}\r\n", text.len()))
}

pub fn last_chunk() -> Piece {
    bytes("0\r\n\r\n")
}

/// A listener that answers each connection with `answer`'s script.
pub struct Stub {
    port: u16,
    stop: Arc<AtomicBool>,
    seen: Arc<Mutex<Vec<Request>>>,
}

impl Stub {
    pub fn start(answer: impl Fn(&Request) -> Vec<Piece> + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a port");
        let port = listener.local_addr().expect("an address").port();
        let (stop, seen) = (Arc::new(AtomicBool::new(false)), Arc::new(Mutex::new(Vec::new())));
        let (stopping, recorded, answer) = (Arc::clone(&stop), Arc::clone(&seen), Arc::new(answer));
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                if stopping.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(stream) = stream else { continue };
                let (recorded, answer) = (Arc::clone(&recorded), Arc::clone(&answer));
                std::thread::spawn(move || serve(stream, &recorded, answer.as_ref()));
            }
        });
        Self { port, stop, seen }
    }

    pub const fn port(&self) -> u16 {
        self.port
    }

    /// The requests sent so far.
    pub fn requests(&self) -> Vec<Request> {
        self.seen.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }
}

impl Drop for Stub {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect((Ipv4Addr::LOCALHOST, self.port));
    }
}

fn serve(mut stream: TcpStream, seen: &Mutex<Vec<Request>>, answer: &dyn Fn(&Request) -> Vec<Piece>) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let mut head = Vec::new();
    let mut byte = [0_u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if stream.read(&mut byte).unwrap_or(0) == 0 {
            return;
        }
        head.push(byte[0]);
    }
    let head = String::from_utf8_lossy(&head).into_owned();
    let mut lines = head.split("\r\n");
    let mut first = lines.next().unwrap_or_default().split(' ');
    let (method, path) = (first.next().unwrap_or_default().to_owned(), first.next().unwrap_or_default().to_owned());
    let headers: Vec<(String, String)> =
        lines.filter_map(|line| line.split_once(':')).map(|(name, value)| (name.trim().to_ascii_lowercase(), value.trim().to_owned())).collect();
    let length: usize = headers.iter().find(|(name, _)| name == "content-length").and_then(|(_, value)| value.parse().ok()).unwrap_or(0);
    let mut body = vec![0_u8; length];
    if stream.read_exact(&mut body).is_err() {
        return;
    }
    let request = Request { method, path, headers, body };
    seen.lock().unwrap_or_else(PoisonError::into_inner).push(request.clone());
    for piece in answer(&request) {
        match piece {
            Piece::Bytes(bytes) => {
                if stream.write_all(&bytes).and_then(|()| stream.flush()).is_err() {
                    return;
                }
            }
            Piece::Pause(wait) => std::thread::sleep(wait),
            Piece::Wait(gate) => gate.wait(),
            Piece::UntilClosed(closed) => {
                let _ = stream.set_read_timeout(Some(Duration::from_millis(50)));
                let until = std::time::Instant::now() + Duration::from_secs(60);
                let mut rest = [0_u8; 64];
                while std::time::Instant::now() < until {
                    match stream.read(&mut rest) {
                        Ok(0) => {
                            closed.0.fetch_add(1, Ordering::SeqCst);
                            return;
                        }
                        Ok(_) => {}
                        Err(error) if matches!(error.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
                        Err(_) => {
                            closed.0.fetch_add(1, Ordering::SeqCst);
                            return;
                        }
                    }
                }
            }
        }
    }
}

/// A port nothing listens on (it was free a moment ago).
pub fn unused_port() -> u16 {
    TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("a port").local_addr().expect("an address").port()
}

/// A keystore in `dir` for a test: software keys with no check of the person (a blob needs none).
pub fn keystore(dir: &std::path::Path) -> std::sync::Arc<dyn crate::keys::Store> {
    struct Never;
    impl crate::keys::soft::Presence for Never {
        fn check(&self, _prompt: &str) -> Result<(), crate::keys::Refusal> {
            Err(crate::keys::Refusal::Unavailable)
        }
    }
    std::sync::Arc::new(crate::keys::soft::SoftKeys::new(dir.join("keys"), std::sync::Arc::new(Never), false))
}

/// What an app that speaks the OpenAI format at `/v1` answers: it lists `model` (with `room` as its room for chat), calls the test's tool on the first turn and
/// says the word it is given on the second, one the test passes.
pub fn tool_calling_app_answer(request: &Request, model: &str, room: u64) -> Vec<Piece> {
    use serde_json::json;
    let sse = |value: serde_json::Value| bytes(&format!("data: {value}\n\n"));
    match (request.method.as_str(), request.path.as_str()) {
        ("GET", "/v1/models") => json_reply(200, &json!({"object": "list", "data": [{"id": model, "object": "model", "max_model_len": room}]})),
        ("POST", "/v1/chat/completions") => {
            let messages = request.json()["messages"].clone();
            if messages.as_array().is_some_and(|messages| messages.len() == 1) {
                vec![
                    open_head(200, "text/event-stream"),
                    sse(
                        json!({"choices": [{"index": 0, "delta": {"role": "assistant", "tool_calls": [{"index": 0, "id": "c1", "type": "function", "function": {"name": "lookup_word", "arguments": "{}"}}]}}]}),
                    ),
                    sse(json!({"choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}], "usage": {"completion_tokens": 12}})),
                    bytes("data: [DONE]\n\n"),
                ]
            } else {
                let word = messages
                    .as_array()
                    .and_then(|all| all.iter().find(|message| message["role"] == "tool"))
                    .and_then(|message| message["content"].as_str())
                    .unwrap_or_default()
                    .to_owned();
                vec![
                    open_head(200, "text/event-stream"),
                    sse(json!({"choices": [{"index": 0, "delta": {"content": word}}]})),
                    Piece::Pause(Duration::from_millis(50)),
                    sse(json!({"choices": [{"index": 0, "delta": {"content": ""}, "finish_reason": "stop"}], "usage": {"completion_tokens": 30}})),
                    bytes("data: [DONE]\n\n"),
                ]
            }
        }
        _ => json_reply(404, &json!({})),
    }
}

/// A listener that answers like `tool_calling_app_answer`.
pub fn tool_calling_app(model: &'static str, room: u64) -> Stub {
    Stub::start(move |request| tool_calling_app_answer(request, model, room))
}
