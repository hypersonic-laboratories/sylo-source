//! The bridge: how the runtime reaches the agent, as its `HOME_KEEPER` service (workerd's `external` service), and nothing else does.
//!
//! - **Where:** a unix socket in a private folder on a Mac (`macos`), where no network address listens. Windows' workerd takes neither a unix socket
//!   nor a named pipe, so there it is a port of 127.0.0.1 that no other program can bind (`windows`).
//! - **Who:** a connection is taken only from the runtime's own process, the one the supervisor started and still holds, as the system names the
//!   other end: `LOCAL_PEERPID` on a Mac, the TCP table's owner on Windows. Any other is closed unread, and so is one the system can't name.
//! - **What:** HTTP/1.1, one request a connection, the head at most 16 KiB and a body at most its operation's limit, each read within five
//!   seconds, and a fixed list of operations (`operation`): the health check, the account's backend requests the keeper signs as host
//!   requests (home spec, rule 34), a home's release and the key-release binding's other routes (rules 35 and 42), the ticket and the tunnel
//!   proof (rule 41), the edge's time (rule 42), the local secret (rule 43), the person's own model app on this computer, whose answer streams
//!   (rule 74, `model`), and the runtime's error reports (rule 75, `keeper::report`). Anything else is `unknown_operation`; the bridge answers the
//!   health check itself and hands every other operation to the agent's answerer (`Answerer`, the keeper).
//!
//! What a request carries decides nothing about who may ask: no header is read for that on either system, so the owner's check is all that stands
//! between a browser's page and the keeper on Windows.

use std::io::{self, Read, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use super::logs::Sink;
pub use super::operations::{Answered, Answerer, Call, Operation, Release, Reply, Streamed, Unkept, operation};
use crate::local_model::http::{Cancel, Deadline};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "macos")]
pub use macos::{Bridge, MAX_PATH, Peer, SOCKET, admits, folder_for, peer_of, place, user_temp};
#[cfg(target_os = "windows")]
pub use windows::{Bridge, admits, peer_of};

const MAX_HEAD: usize = 16 * 1024;
/// The most headers a request may carry.
const MAX_HEADERS: usize = 64;
const WAIT: Duration = Duration::from_secs(5);
/// How many connections are answered at once; one more is closed unread.
const MAX_OPEN: usize = 16;
/// How many of those may be the person's own model app at once (operation 13). A call to it can wait minutes for a slow app, so it has a small budget of
/// its own, and a call beyond it is answered `503 busy` at once, which the runtime reads as the app not answering (Fallback applies): the keeper's own
/// operations (health, signing, key release, the clock) always find room among the rest.
const MAX_MODEL: usize = 3;
/// The model calls in flight, and the longest one may take.
struct Models {
    open: AtomicUsize,
    total: Duration,
}

impl Models {
    const fn new(total: Duration) -> Self {
        Self { open: AtomicUsize::new(0), total }
    }
}

/// How often a model call looks whether the runtime is still there.
const WATCH_EVERY: Duration = Duration::from_millis(100);

const fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        202 => "Accepted",
        204 => "No Content",
        206 => "Partial Content",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        410 => "Gone",
        411 => "Length Required",
        413 => "Content Too Large",
        416 => "Range Not Satisfiable",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        507 => "Insufficient Storage",
        _ => "Status",
    }
}

/// Why a connection was closed unread.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    /// The system couldn't say who it is.
    Unknown,
    /// Another user's process.
    #[cfg(target_os = "macos")]
    Uid,
    /// This person's, but not the runtime (or no runtime runs).
    Pid,
}

impl Refused {
    const fn number(self) -> u64 {
        match self {
            Self::Unknown => 1,
            #[cfg(target_os = "macos")]
            Self::Uid => 2,
            Self::Pid => 3,
        }
    }
}

/// A connection the bridge answers on: a unix socket on a Mac, a loopback TCP one on Windows.
trait Connection: Read + Write {
    /// How long a read or a write may take.
    fn set_waits(&self, wait: Duration) -> io::Result<()>;

    /// A look, from another thread and without waiting, at whether the other end has closed the connection: true once it has.
    fn watch_hangup(&self) -> io::Result<Box<dyn Fn() -> bool + Send>>;
}

/// Answers `stream`, already admitted, on a thread of its own: closed unread if `open` connections are at the limit.
fn answer<S: Connection + Send + 'static>(stream: S, open: &Arc<AtomicUsize>, models: &Arc<Models>, answers: &Arc<dyn Answerer>, log: &Arc<dyn Sink>) {
    if open.fetch_add(1, Ordering::SeqCst) >= MAX_OPEN {
        open.fetch_sub(1, Ordering::SeqCst);
        log.event("home.bridge.busy", &[]);
        return;
    }
    let (answering, models, log, answers) = (Arc::clone(open), Arc::clone(models), Arc::clone(log), Arc::clone(answers));
    let answered = std::thread::Builder::new().name(String::from("sylo-home-bridge-call")).spawn(move || {
        let mut stream = stream;
        if let Some(operation) = handle(&mut stream, answers.as_ref(), &models) {
            // Logged before the connection closes: the runtime sees the close as the end of the call, so the log is complete by then.
            log.event("home.bridge.call", &[("op", operation)]);
        }
        drop(stream);
        answering.fetch_sub(1, Ordering::SeqCst);
    });
    if answered.is_err() {
        open.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Reads one request from `stream` and answers it; gives the operation's number for the log (0 for an unknown one), or `None` for a
/// request that couldn't be read.
fn handle<S: Connection>(stream: &mut S, answers: &dyn Answerer, models: &Models) -> Option<u64> {
    stream.set_waits(WAIT).ok()?;
    let mut head = Vec::new();
    let mut byte = [0_u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() >= MAX_HEAD || stream.read(&mut byte).ok()? == 0 {
            return reply(stream, 400, "Bad Request", r#"{"error":"bad_request"}"#).map(|()| 0);
        }
        head.push(byte[0]);
    }
    let head = std::str::from_utf8(&head).ok()?;
    let mut lines = head.split("\r\n");
    let mut first = lines.next()?.split(' ');
    let (method, target, version) = (first.next()?, first.next()?, first.next()?);
    if first.next().is_some() || version != "HTTP/1.1" {
        return reply(stream, 400, "Bad Request", r#"{"error":"bad_request"}"#).map(|()| 0);
    }
    let mut length = 0_usize;
    let mut headers = Vec::new();
    for line in lines.filter(|line| !line.is_empty()) {
        let (name, value) = line.split_once(':')?;
        let name = name.trim().to_ascii_lowercase();
        if name == "transfer-encoding" {
            return reply(stream, 411, "Length Required", r#"{"error":"length_required"}"#).map(|()| 0);
        }
        if name == "content-length" {
            length = value.trim().parse().ok()?;
        }
        if headers.len() >= MAX_HEADERS {
            return reply(stream, 400, "Bad Request", r#"{"error":"bad_request"}"#).map(|()| 0);
        }
        headers.push((name, String::from(value.trim())));
    }
    let Some(operation) = operation(method, target) else {
        return reply(stream, 404, "Not Found", r#"{"error":"unknown_operation"}"#).map(|()| 0);
    };
    if length > operation.body_limit() {
        return reply(stream, 413, "Content Too Large", r#"{"error":"too_large"}"#).map(|()| operation.number());
    }
    let mut body = Vec::with_capacity(length);
    Read::take(&mut *stream, u64::try_from(length).ok()?).read_to_end(&mut body).ok()?;
    if body.len() != length {
        return None;
    }
    let call = Call { method, target, headers: &headers, body: &body };
    if operation == Operation::Model {
        model_call(stream, answers, models, &call)?;
        return Some(operation.number());
    }
    let answered = if operation == Operation::Health {
        Answered::Whole(Reply::json(200, &serde_json::json!({ "ok": true })))
    } else {
        answers.answer_with(operation, &call, &Cancel::new())
    };
    match answered {
        Answered::Whole(answered) => send(stream, &answered)?,
        Answered::Stream(streamed) => stream_out(stream, streamed)?,
    }
    Some(operation.number())
}

/// Takes one of the model budget's places for as long as it lives.
struct Place<'a>(&'a AtomicUsize);

impl<'a> Place<'a> {
    fn take(models: &'a Models) -> Option<Self> {
        if models.open.fetch_add(1, Ordering::SeqCst) >= MAX_MODEL {
            models.open.fetch_sub(1, Ordering::SeqCst);
            return None;
        }
        Some(Self(&models.open))
    }
}

impl Drop for Place<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// The person's own model app (operation 13): a call that lives as long as its caller. It has its own small budget (`MAX_MODEL`; beyond it `503 busy`), and a
/// watcher that ends it (`Cancel`, which closes the app's connection and with it the app's work) when the runtime hangs up, and at the longest a call may
/// take (`model::TOTAL`), however slow the app is.
fn model_call<S: Connection>(stream: &mut S, answers: &dyn Answerer, models: &Models, call: &Call<'_>) -> Option<()> {
    let Some(_place) = Place::take(models) else {
        return reply(stream, 503, "Service Unavailable", r#"{"error":"busy"}"#);
    };
    let gone = stream.watch_hangup().ok();
    let (cancel, finished) = (Cancel::new(), AtomicBool::new(false));
    std::thread::scope(|scope| {
        let (stop, done, total) = (&cancel, &finished, models.total);
        let watching = scope.spawn(move || {
            let until = Deadline::after(total);
            while !done.load(Ordering::SeqCst) {
                if gone.as_ref().is_some_and(|gone| gone()) || until.passed() {
                    stop.fire();
                    return;
                }
                std::thread::park_timeout(WATCH_EVERY);
            }
        });
        let sent = match answers.answer_with(Operation::Model, call, &cancel) {
            Answered::Whole(answered) => send(stream, &answered),
            Answered::Stream(streamed) => stream_out(stream, streamed),
        };
        finished.store(true, Ordering::SeqCst);
        watching.thread().unpark();
        sent
    })
}

fn reply<S: Write>(stream: &mut S, status: u16, reason: &str, body: &str) -> Option<()> {
    let text = format!("HTTP/1.1 {status} {reason}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
    stream.write_all(text.as_bytes()).ok()?;
    stream.flush().ok()
}

/// Writes `streamed` as its body is read: its head without a length, then the body in the pieces it comes in, each flushed, until it ends. The
/// runtime's side keeps the connection's waits; the body's own waits are its source's. A body that fails part way ends the connection there.
fn stream_out<S: Write>(stream: &mut S, mut streamed: Streamed) -> Option<()> {
    let mut head = format!("HTTP/1.1 {} {}\r\n", streamed.status, reason(streamed.status));
    for (name, value) in &streamed.headers {
        let framing = matches!(name.as_str(), "content-length" | "connection" | "transfer-encoding");
        if !framing && !name.contains(['\r', '\n', ':']) && !value.contains(['\r', '\n']) {
            head.push_str(&format!("{name}: {value}\r\n"));
        }
    }
    head.push_str("connection: close\r\n\r\n");
    stream.write_all(head.as_bytes()).ok()?;
    stream.flush().ok()?;
    let mut piece = [0_u8; 16 * 1024];
    loop {
        match streamed.body.read(&mut piece) {
            Ok(0) | Err(_) => return Some(()),
            Ok(read) => {
                stream.write_all(&piece[..read]).ok()?;
                stream.flush().ok()?;
            }
        }
    }
}

/// Writes `answered` with the bridge's own framing: its status, its headers (none of the framing's), its length and its body.
fn send<S: Write>(stream: &mut S, answered: &Reply) -> Option<()> {
    let mut head = format!("HTTP/1.1 {} {}\r\n", answered.status, reason(answered.status));
    for (name, value) in &answered.headers {
        let framing = matches!(name.as_str(), "content-length" | "connection" | "transfer-encoding");
        if !framing && !name.contains(['\r', '\n', ':']) && !value.contains(['\r', '\n']) {
            head.push_str(&format!("{name}: {value}\r\n"));
        }
    }
    head.push_str(&format!("content-length: {}\r\nconnection: close\r\n\r\n", answered.body.len()));
    stream.write_all(head.as_bytes()).ok()?;
    stream.write_all(&answered.body).ok()?;
    stream.flush().ok()
}

#[cfg(test)]
mod tests {
    use super::{Answerer, Call, Operation, Release, Reply, Unkept, operation};

    /// An answerer that says which operation it was handed, with the body's length, as the keeper would be handed it.
    pub(super) struct Echo;

    impl Answerer for Echo {
        fn answer(&self, operation: Operation, call: &Call<'_>) -> Reply {
            match operation {
                Operation::Backend => Unkept.answer(operation, call),
                _ => Reply::json(200, &serde_json::json!({ "op": operation.number(), "body": call.body.len(), "headers": call.headers.len() })),
            }
        }
    }

    #[test]
    fn only_the_runtimes_operations_are_answered() {
        assert_eq!(operation("GET", "/health"), Some(Operation::Health));
        assert_eq!(operation("GET", "/backend/v1/bundle?from=0"), Some(Operation::Backend));
        assert_eq!(operation("POST", "/backend/v1/changesets"), Some(Operation::Backend));
        assert_eq!(operation("POST", "/release/v1/redeem/abc"), Some(Operation::Release(Release::Redeem)));
        assert_eq!(operation("POST", "/release/v1/stamp/abc"), Some(Operation::Release(Release::Stamp)));
        assert_eq!(operation("GET", "/release/v1/state/abc"), Some(Operation::Release(Release::State)));
        assert_eq!(operation("POST", "/release/v1/cancel/abc"), Some(Operation::Release(Release::Cancel)));
        assert_eq!(operation("POST", "/release/v1/purge/abc"), Some(Operation::Release(Release::Other)), "the Worker's purge is no keeper's");
        assert_eq!(operation("GET", "/release/v1/heads/abc"), Some(Operation::Release(Release::Other)));
        assert_eq!(operation("GET", "/release/v1/redeem/abc"), Some(Operation::Release(Release::Other)));
        assert_eq!(operation("POST", "/ticket"), Some(Operation::Ticket));
        assert_eq!(operation("POST", "/tunnel-proof"), Some(Operation::TunnelProof));
        assert_eq!(operation("POST", "/clock"), Some(Operation::Clock));
        assert_eq!(operation("GET", "/local"), Some(Operation::Local));
        assert_eq!(operation("POST", "/move"), Some(Operation::Move));
        assert_eq!(operation("GET", "/move"), None);
        assert_eq!(operation("POST", "/model"), Some(Operation::Model));
        assert_eq!(operation("GET", "/model"), None);
        assert_eq!(operation("POST", "/model/x"), None);
        assert_eq!(operation("POST", "/report"), Some(Operation::Report));
        assert_eq!(operation("POST", "/report?sentry_key=x"), Some(Operation::Report), "a query names no other operation, and is read by none");
        assert_eq!(operation("GET", "/report"), None);
        assert_eq!(operation("POST", "/report/"), None);
        assert_eq!(operation("POST", "/api/1/envelope/"), None, "the tracker's own path is no keeper's");
        assert_eq!(operation("GET", "/places"), Some(Operation::Places));
        assert_eq!(operation("POST", "/places"), None);
        for method in ["PUT", "GET", "HEAD", "DELETE"] {
            assert_eq!(operation(method, "/place/AAAAAAAAAAAAAAAAAAAAAA/blob-1"), Some(Operation::Place), "{method}");
        }
        assert_eq!(operation("POST", "/place/AAAAAAAAAAAAAAAAAAAAAA/emptied"), Some(Operation::Emptied));
        for (method, target) in [
            ("POST", "/place/AAAAAAAAAAAAAAAAAAAAAA/blob-1"),
            ("PUT", "/place/AAAAAAAAAAAAAAAAAAAAAA"),
            ("PUT", "/place/AAAAAAAAAAAAAAAAAAAAAA/"),
            ("PUT", "/place//blob-1"),
            ("GET", "/place/AAAAAAAAAAAAAAAAAAAAAA/a/b"),
            ("GET", "/place/../blob-1"),
            ("GET", "/place/AAAAAAAAAAAAAAAAAAAAAA/emptied/"),
            ("PATCH", "/place/AAAAAAAAAAAAAAAAAAAAAA/blob-1"),
        ] {
            assert_eq!(operation(method, target), None, "{method} {target}");
        }
        for (method, target) in [
            ("POST", "/health"),
            ("GET", "/health/"),
            ("GET", "/"),
            ("GET", "/backend"),
            ("GET", "/backend/"),
            ("GET", "/backendx/v1"),
            ("GET", "/backend/../release"),
            ("GET", "/backend//v1"),
            ("PATCH", "/backend/v1/x"),
            ("GET", "/release"),
            ("GET", "/sign"),
            ("GET", "/ticket"),
            ("POST", "/local"),
            ("POST", "/host-proof"),
            ("POST", "/release/../backend/v1/x"),
            ("POST", "/clock/"),
            ("GET", "http://keeper/health"),
        ] {
            assert_eq!(operation(method, target), None, "{method} {target}");
        }
    }

    #[test]
    fn the_place_operations_are_15_to_17_and_only_a_blob_is_a_body() {
        assert_eq!([Operation::Places.number(), Operation::Place.number(), Operation::Emptied.number()], [15, 16, 17]);
        assert_eq!((Operation::Places.body_limit(), Operation::Emptied.body_limit()), (0, 0));
        assert_eq!(Operation::Place.body_limit(), 64 * 1024 * 1024, "a blob is at most 64 MiB, as the backend takes one");
    }

    #[test]
    fn a_report_is_operation_14_and_takes_at_most_64_kib() {
        assert_eq!(Operation::Report.number(), 14);
        assert_eq!(Operation::Report.body_limit(), 65_536);
        assert_eq!(Unkept.answer(Operation::Report, &Call { method: "POST", target: "/report", headers: &[], body: b"" }), Reply::error(503, "unavailable"));
    }
}
