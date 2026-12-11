//! A small S3 for tests, on the loopback: it checks every request's Signature Version 4 the way a real service does (the key, the date, the payload hash,
//! every signed header), keeps objects in memory and can be told to misbehave. It stands in for the person's bucket; nothing in a test reaches a real one.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::Duration;

use super::sigv4;

/// How the stand-in misbehaves, set by a test while it runs.
#[derive(Clone, Debug, Default)]
pub struct Faults {
    /// Closes every connection without answering.
    pub away: bool,
    /// Answers every request with this status and an `<Error>` body of the code.
    pub status: Option<(u16, &'static str)>,
    /// Answers a get with other bytes than the object's.
    pub wrong_body: bool,
    /// Answers a ranged get with the whole object and a 200.
    pub ignore_range: bool,
    /// Keeps a delete from removing the object, as a bucket that fails behind its 204 would.
    pub keep_on_delete: bool,
    /// Waits this long before answering.
    pub slow: Option<Duration>,
}

/// What the stand-in saw of one request: its method, path and whether its signature held.
#[derive(Clone, Debug)]
pub struct Seen {
    pub method: String,
    pub path: String,
    pub signed: bool,
}

#[derive(Default)]
struct State {
    objects: HashMap<String, Vec<u8>>,
    faults: Faults,
    seen: Vec<Seen>,
}

/// A running stand-in. It stops when dropped.
pub struct StandIn {
    pub addr: SocketAddr,
    state: Arc<Mutex<State>>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

/// The key pair and the bucket it serves.
#[derive(Clone)]
pub struct Account {
    pub id: &'static str,
    pub secret: &'static str,
    pub region: &'static str,
    pub bucket: &'static str,
}

pub const ACCOUNT: Account =
    Account { id: "AKIASTANDINSTANDIN00", secret: "standin-standin-standin-standin-standin", region: "us-east-1", bucket: "sylo-test-bucket" };

impl StandIn {
    pub fn start(account: &Account) -> Self {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("a loopback port");
        listener.set_nonblocking(true).expect("non-blocking");
        let addr = listener.local_addr().expect("its address");
        let (state, stop) = (Arc::new(Mutex::new(State::default())), Arc::new(AtomicBool::new(false)));
        let account = account.clone();
        let (shared, halt) = (Arc::clone(&state), Arc::clone(&stop));
        let thread = std::thread::spawn(move || {
            while !halt.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let (shared, account) = (Arc::clone(&shared), account.clone());
                        std::thread::spawn(move || serve(stream, &account, &shared));
                    }
                    Err(_) => std::thread::sleep(Duration::from_millis(5)),
                }
            }
        });
        Self { addr, state, stop, thread: Some(thread) }
    }

    /// The address a place names it by.
    pub fn endpoint(&self) -> String {
        format!("http://127.0.0.1:{}", self.addr.port())
    }

    pub fn faults(&self, change: impl FnOnce(&mut Faults)) {
        change(&mut self.lock().faults);
    }

    pub fn clear_faults(&self) {
        self.lock().faults = Faults::default();
    }

    pub fn put_object(&self, name: &str, bytes: &[u8]) {
        self.lock().objects.insert(name.to_owned(), bytes.to_vec());
    }

    pub fn names(&self) -> Vec<String> {
        let mut names: Vec<String> = self.lock().objects.keys().cloned().collect();
        names.sort();
        names
    }

    pub fn seen(&self) -> Vec<Seen> {
        self.lock().seen.clone()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Drop for StandIn {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

struct Head {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
}

impl Head {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
    }
}

fn read_request(stream: &mut TcpStream) -> Option<(Head, Vec<u8>)> {
    stream.set_read_timeout(Some(Duration::from_secs(10))).ok()?;
    let mut buffer = Vec::new();
    let mut byte = [0_u8; 1];
    while !buffer.ends_with(b"\r\n\r\n") {
        stream.read_exact(&mut byte).ok()?;
        buffer.push(byte[0]);
        if buffer.len() > 32 * 1024 {
            return None;
        }
    }
    let text = String::from_utf8(buffer).ok()?;
    let mut lines = text.split("\r\n");
    let mut first = lines.next()?.split(' ');
    let (method, path) = (first.next()?.to_owned(), first.next()?.to_owned());
    let headers: Vec<(String, String)> = lines
        .filter(|line| !line.is_empty())
        .filter_map(|line| line.split_once(':'))
        .map(|(name, value)| (name.trim().to_ascii_lowercase(), value.trim().to_owned()))
        .collect();
    let head = Head { method, path, headers };
    let length: usize = head.header("content-length").and_then(|length| length.parse().ok()).unwrap_or(0);
    let mut body = vec![0_u8; length];
    stream.read_exact(&mut body).ok()?;
    Some((head, body))
}

fn reply(stream: &mut TcpStream, status: u16, headers: &[(&str, String)], body: &[u8], head_only: bool) {
    let mut out = format!("HTTP/1.1 {status} X\r\nconnection: close\r\ncontent-length: {}\r\n", body.len());
    for (name, value) in headers {
        out.push_str(&format!("{name}: {value}\r\n"));
    }
    out.push_str("\r\n");
    let _ = stream.write_all(out.as_bytes());
    if !head_only {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
}

fn error(stream: &mut TcpStream, status: u16, code: &str, head_only: bool) {
    let body = format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Error><Code>{code}</Code><Message>no</Message></Error>");
    reply(stream, status, &[("content-type", "application/xml".to_owned())], body.as_bytes(), head_only);
}

/// Whether the request's signature is the one the account's key makes of it.
fn signature_holds(head: &Head, body: &[u8], account: &Account) -> Result<(), &'static str> {
    let authorization = head.header("authorization").ok_or("AccessDenied")?;
    let rest = authorization.strip_prefix("AWS4-HMAC-SHA256 ").ok_or("AccessDenied")?;
    let field = |name: &str| rest.split(", ").find_map(|part| part.strip_prefix(name));
    let credential = field("Credential=").ok_or("AuthorizationHeaderMalformed")?;
    let (id, scope) = credential.split_once('/').ok_or("AuthorizationHeaderMalformed")?;
    if id != account.id {
        return Err("InvalidAccessKeyId");
    }
    if scope.split('/').nth(1) != Some(account.region) {
        return Err("AuthorizationHeaderMalformed");
    }
    let signed: Vec<&str> = field("SignedHeaders=").ok_or("AuthorizationHeaderMalformed")?.split(';').collect();
    let amz_date = head.header("x-amz-date").ok_or("AccessDenied")?;
    let payload = head.header("x-amz-content-sha256").ok_or("AccessDenied")?;
    if payload != sigv4::sha256_hex(body) {
        return Err("XAmzContentSHA256Mismatch");
    }
    let mut headers: Vec<(&str, &str)> = Vec::new();
    for name in &signed {
        headers.push((name, head.header(name).ok_or("SignatureDoesNotMatch")?));
    }
    let (signature, _) = sigv4::signature(account.secret, account.region, amz_date, (&head.method, &head.path, ""), &headers, payload);
    (field("Signature=") == Some(signature.as_str())).then_some(()).ok_or("SignatureDoesNotMatch")
}

fn serve(mut stream: TcpStream, account: &Account, shared: &Mutex<State>) {
    // A socket accepted from a non-blocking listener is non-blocking too on some systems; a read here must wait for the request.
    if stream.set_nonblocking(false).is_err() {
        return;
    }
    let Some((head, body)) = read_request(&mut stream) else { return };
    let faults = shared.lock().unwrap_or_else(PoisonError::into_inner).faults.clone();
    if faults.away {
        return;
    }
    if let Some(wait) = faults.slow {
        std::thread::sleep(wait);
    }
    let head_only = head.method == "HEAD";
    let checked = signature_holds(&head, &body, account);
    shared.lock().unwrap_or_else(PoisonError::into_inner).seen.push(Seen { method: head.method.clone(), path: head.path.clone(), signed: checked.is_ok() });
    if let Some((status, code)) = faults.status {
        return error(&mut stream, status, code, head_only);
    }
    if let Err(code) = checked {
        return error(&mut stream, if code == "AuthorizationHeaderMalformed" || code == "XAmzContentSHA256Mismatch" { 400 } else { 403 }, code, head_only);
    }
    let Some(object) = head.path.strip_prefix(&format!("/{}/", account.bucket)) else { return error(&mut stream, 404, "NoSuchBucket", head_only) };
    let object = object.to_owned();
    let mut state = shared.lock().unwrap_or_else(PoisonError::into_inner);
    match head.method.as_str() {
        "PUT" => {
            if head.header("if-none-match") == Some("*") && state.objects.contains_key(&object) {
                drop(state);
                return error(&mut stream, 412, "PreconditionFailed", false);
            }
            state.objects.insert(object, body);
            drop(state);
            reply(&mut stream, 200, &[("etag", "\"x\"".to_owned())], b"", false);
        }
        "GET" | "HEAD" => {
            let Some(found) = state.objects.get(&object).cloned() else {
                drop(state);
                return error(&mut stream, 404, "NoSuchKey", head_only);
            };
            drop(state);
            let found = if faults.wrong_body && !head_only { vec![0x58; found.len()] } else { found };
            if head_only {
                // A HEAD answer states the length of the body a GET would give and sends none.
                let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\nconnection: close\r\ncontent-length: {}\r\n\r\n", found.len()).as_bytes());
                return;
            }
            let ranged = head
                .header("range")
                .and_then(|range| range.strip_prefix("bytes="))
                .and_then(|range| range.split_once('-'))
                .and_then(|(first, last)| Some((first.parse::<usize>().ok()?, last.parse::<usize>().ok()?)));
            match ranged {
                Some((first, last)) if !faults.ignore_range => {
                    if first >= found.len() {
                        return error(&mut stream, 416, "InvalidRange", false);
                    }
                    let last = last.min(found.len() - 1);
                    reply(&mut stream, 206, &[("content-range", format!("bytes {first}-{last}/{}", found.len()))], &found[first..=last], false);
                }
                _ => reply(&mut stream, 200, &[], &found, false),
            }
        }
        "DELETE" => {
            if !faults.keep_on_delete {
                state.objects.remove(&object);
            }
            drop(state);
            reply(&mut stream, 204, &[], b"", false);
        }
        _ => {
            drop(state);
            error(&mut stream, 405, "MethodNotAllowed", false);
        }
    }
}

/// A place the stand-in serves, kept with the stand-in's own key pair in a fresh places file and keystore under `dir`: the places and the place's id.
pub fn kept(dir: &std::path::Path, stand: &StandIn, capacity: u64) -> (super::store::Buckets, String) {
    use super::store::{Buckets, Place, new_id};
    let buckets = Buckets::under(dir).with_keys(crate::local_model::stub::keystore(dir));
    let place = Place {
        id: new_id().expect("an id"),
        name: String::from("Test bucket"),
        endpoint: super::endpoint::parse(&stand.endpoint(), 0).expect("a loopback address"),
        bucket: ACCOUNT.bucket.to_owned(),
        region: ACCOUNT.region.to_owned(),
        path_style: true,
        capacity,
        leaving: false,
        tested: 1,
    };
    buckets.write(&place, ACCOUNT.id, ACCOUNT.secret, 0).expect("kept");
    (buckets, place.id)
}
