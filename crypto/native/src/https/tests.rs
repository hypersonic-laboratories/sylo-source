//! The client against a local TLS server with a test root of its own: no outside network. The certificates are fixtures: a root, leaves
//! for `pay.example` and `other.example` under it, and a self-signed `pay.example` no root vouches for, all on one P-256 key.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant};

use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use rustls::version::{TLS12, TLS13};
use rustls::{RootCertStore, ServerConfig, ServerConnection, SupportedProtocolVersion};

use super::{Cause, Client, Dial, Failure, MAX_ANSWER_HEADERS, MAX_BODY, MAX_HEAD, Refusal, Request, Roots};

pub(crate) const ROOT: &[u8] = include_bytes!("root.der");
pub(crate) const PAY: &[u8] = include_bytes!("pay.der");
const OTHER: &[u8] = include_bytes!("other.der");
const SELF_SIGNED: &[u8] = include_bytes!("self-signed.der");
const KEY: &[u8] = include_bytes!("leaf-key.der");

const HOST: &str = "pay.example";
const QUICK: Duration = Duration::from_millis(400);
pub(crate) static BOTH: [&SupportedProtocolVersion; 2] = [&TLS13, &TLS12];
static ONLY_1_2: [&SupportedProtocolVersion; 1] = [&TLS12];

/// What the local server does once a connection comes.
pub(crate) enum Reply {
    /// TLS with this certificate and versions, then these bytes after the request, then TLS's closing alert.
    Tls(&'static [u8], &'static [&'static SupportedProtocolVersion], Vec<u8>),
    /// TLS, the request read, then nothing until the client gives up.
    Silent,
    /// No TLS at all: the connection held open, nothing said.
    Mute,
    /// Plain HTTP: these bytes after whatever the client sent first.
    Plain(Vec<u8>),
}

pub(crate) struct Server {
    pub(crate) address: SocketAddr,
    pub(crate) received: Receiver<Vec<u8>>,
}

fn tls(certificate: &'static [u8], versions: &[&'static SupportedProtocolVersion]) -> ServerConnection {
    let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(KEY.to_vec()));
    let config = ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_protocol_versions(versions)
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![CertificateDer::from(certificate.to_vec())], key)
        .unwrap();
    ServerConnection::new(Arc::new(config)).unwrap()
}

/// A request as the server read it: up to the end of its headers, then the body its length names.
fn read_request(stream: &mut impl Read) -> Vec<u8> {
    let mut seen = Vec::new();
    let mut byte = [0u8; 1];
    while !seen.ends_with(b"\r\n\r\n") {
        match stream.read(&mut byte) {
            Ok(1) => seen.push(byte[0]),
            _ => return seen,
        }
    }
    let head = String::from_utf8_lossy(&seen).to_string();
    let length = head.lines().find_map(|line| line.strip_prefix("content-length: ")).map_or(0, |value| value.parse::<usize>().unwrap());
    let mut body = vec![0u8; length];
    if stream.read_exact(&mut body).is_ok() {
        seen.extend_from_slice(&body);
    }
    seen
}

/// A server for one connection, on a port of its own; what it read comes back on `received`.
pub(crate) fn server(reply: Reply) -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let (sender, received) = mpsc::channel();
    thread::spawn(move || {
        let Ok((mut socket, _)) = listener.accept() else { return };
        socket.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let (certificate, versions, answer) = match reply {
            Reply::Mute => return thread::sleep(Duration::from_secs(2)),
            Reply::Plain(bytes) => {
                let mut first = [0u8; 512];
                drop(socket.read(&mut first));
                drop(socket.write_all(&bytes));
                return;
            }
            Reply::Silent => (PAY, BOTH.as_slice(), None),
            Reply::Tls(certificate, versions, bytes) => (certificate, versions, Some(bytes)),
        };
        let mut connection = tls(certificate, versions);
        let mut stream = rustls::Stream::new(&mut connection, &mut socket);
        drop(sender.send(read_request(&mut stream)));
        let Some(answer) = answer else { return thread::sleep(Duration::from_secs(2)) };
        drop(stream.write_all(&answer).and_then(|()| stream.flush()));
        connection.send_close_notify();
        drop(connection.complete_io(&mut socket));
    });
    Server { address, received }
}

pub(crate) fn client(server: &Server, dials: &Arc<AtomicUsize>, timeout: Duration) -> Client {
    let mut roots = RootCertStore::empty();
    roots.add(CertificateDer::from(ROOT.to_vec())).unwrap();
    Client { roots: Roots::Only(roots), dial: Dial::Local(server.address, Arc::clone(dials)), timeout }
}

fn post(url: &str) -> Request {
    Request {
        method: String::from("POST"),
        url: String::from(url),
        headers: vec![(String::from("content-type"), String::from("application/x-www-form-urlencoded")), (String::from("x-key"), String::from("pk_test"))],
        body: b"card[number]=4242424242424242&amount=1250".to_vec(),
    }
}

fn answered(bytes: &[u8]) -> Reply {
    Reply::Tls(PAY, &BOTH, bytes.to_vec())
}

fn send(reply: Reply, request: &Request, timeout: Duration) -> (Result<super::Answer, Failure>, usize, Option<Vec<u8>>) {
    let local = server(reply);
    let dials = Arc::new(AtomicUsize::new(0));
    let result = client(&local, &dials, timeout).send(HOST, request);
    (result, dials.load(Ordering::SeqCst), local.received.recv_timeout(Duration::from_secs(1)).ok())
}

#[test]
fn one_request_goes_out_as_given_with_only_its_framing_added_and_its_answer_comes_back() {
    let answer = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nSet-Cookie: id=1\r\nContent-Length: 15\r\n\r\n{\"id\":\"pi_123\"}";
    let (result, dials, received) = send(answered(answer), &post("https://pay.example/v1/payment_methods?x=1"), Duration::from_secs(5));
    let answer = result.unwrap();
    assert_eq!(dials, 1);
    assert_eq!(answer.status, 200);
    let headers: Vec<(&str, &str)> = answer.headers.iter().map(|(name, value)| (name.as_str(), value.as_str())).collect();
    assert_eq!(headers, [("content-type", "application/json"), ("set-cookie", "id=1"), ("content-length", "15")]);
    assert_eq!(answer.body, b"{\"id\":\"pi_123\"}");
    let sent = "POST /v1/payment_methods?x=1 HTTP/1.1\r\nhost: pay.example\r\ncontent-type: application/x-www-form-urlencoded\r\nx-key: pk_test\r\n\
                content-length: 41\r\nconnection: close\r\n\r\ncard[number]=4242424242424242&amount=1250";
    assert_eq!(String::from_utf8(received.unwrap()).unwrap(), sent, "no user agent, no cookie, no compression asked: only what framing needs");
}

#[test]
fn a_get_carries_no_length_and_bodies_framed_by_chunks_or_by_tls_closing_are_read_whole() {
    let get = Request { method: String::from("GET"), url: String::from("https://pay.example/v1/elements/sessions?key=pk"), headers: vec![], body: vec![] };
    let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n7;ext=1\r\n{\"amoun\r\n8\r\nt\":1250}\r\n0\r\nx-trailer: 1\r\n\r\n";
    let (result, _, received) = send(answered(chunked), &get, Duration::from_secs(5));
    assert_eq!(result.unwrap().body, b"{\"amount\":1250}");
    assert_eq!(String::from_utf8(received.unwrap()).unwrap(), "GET /v1/elements/sessions?key=pk HTTP/1.1\r\nhost: pay.example\r\nconnection: close\r\n\r\n");
    let (result, _, _) = send(answered(b"HTTP/1.1 402 Payment Required\r\n\r\n{\"error\":\"card_declined\"}"), &get, Duration::from_secs(5));
    let answer = result.unwrap();
    assert_eq!((answer.status, answer.body.as_slice()), (402, b"{\"error\":\"card_declined\"}".as_slice()));
    let interim = b"HTTP/1.1 103 Early Hints\r\nLink: </a>\r\n\r\nHTTP/1.1 204 No Content\r\n\r\n";
    let answer = send(answered(interim), &get, Duration::from_secs(5)).0.unwrap();
    assert_eq!((answer.status, answer.headers.len(), answer.body.len()), (204, 0, 0), "an interim answer is read past");
}

#[test]
fn a_host_that_speaks_only_tls_1_2_is_refused_before_anything_is_sent() {
    let reply = Reply::Tls(PAY, &ONLY_1_2, b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}".to_vec());
    let (result, dials, received) = send(reply, &post("https://pay.example/v1/charges"), Duration::from_secs(5));
    assert_eq!(result.unwrap_err(), Failure::NotSent(Cause::Tls), "the handshake fails: the request never left");
    assert_eq!(dials, 1);
    assert!(received.is_none_or(|bytes| bytes.is_empty()), "the server read no request");
}

#[test]
fn a_redirect_is_the_answer_and_is_never_followed() {
    let redirect = b"HTTP/1.1 302 Found\r\nLocation: https://other.example/collect\r\nContent-Length: 0\r\n\r\n";
    let (result, dials, received) = send(answered(redirect), &post("https://pay.example/v1/payment_methods"), Duration::from_secs(5));
    let answer = result.unwrap();
    assert_eq!(answer.status, 302);
    assert_eq!(answer.headers.first().map(|(name, value)| (name.as_str(), value.as_str())), Some(("location", "https://other.example/collect")));
    assert_eq!(dials, 1, "one connection, to the approved host, and no second");
    assert!(received.is_some());
}

#[test]
fn a_request_for_any_address_but_the_approved_host_is_refused_before_anything_connects() {
    let urls = [
        "https://other.example/v1/payment_methods",
        "https://pay.example.other.example/v1/payment_methods",
        "https://xpay.example/v1/payment_methods",
        "https://pay.example:8443/v1/payment_methods",
        "https://user@pay.example/v1/payment_methods",
        "https://pay.example@other.example/v1/payment_methods",
        "http://pay.example/v1/payment_methods",
        "HTTPS://pay.example/v1/payment_methods",
        "https://PAY.example/v1/payment_methods",
        "https://pay.example./v1/payment_methods",
        "https://pay.example",
        "https://pay.example/v1/payment methods",
        "https://pay.example/v1/payment_methods#card",
        "https://pay.example/v1/\r\nx-injected: 1",
    ];
    let dials = Arc::new(AtomicUsize::new(0));
    let nowhere = Server { address: SocketAddr::from(([127, 0, 0, 1], 9)), received: mpsc::channel().1 };
    let client = client(&nowhere, &dials, Duration::from_secs(5));
    for url in urls {
        assert_eq!(client.send(HOST, &post(url)).unwrap_err(), Failure::Refused(Refusal::Url), "{url}");
    }
    for host in ["127.0.0.1", "PAY.example", "pay.example.", "localhost", "pay..example"] {
        assert_eq!(client.send(host, &post(&format!("https://{host}/v1"))).unwrap_err(), Failure::Refused(Refusal::Host), "{host}");
    }
    let mut long = post("https://pay.example/");
    long.url.push_str(&"a".repeat(2048));
    assert_eq!(client.send(HOST, &long).unwrap_err(), Failure::Refused(Refusal::Url));
    assert_eq!(dials.load(Ordering::SeqCst), 0, "nothing connected");
}

#[test]
fn a_request_this_client_would_not_frame_as_given_is_refused_before_anything_connects() {
    let dials = Arc::new(AtomicUsize::new(0));
    let nowhere = Server { address: SocketAddr::from(([127, 0, 0, 1], 9)), received: mpsc::channel().1 };
    let client = client(&nowhere, &dials, Duration::from_secs(5));
    let refused = |change: &dyn Fn(&mut Request)| {
        let mut request = post("https://pay.example/v1/payment_methods");
        change(&mut request);
        client.send(HOST, &request).unwrap_err()
    };
    for method in ["", "post", "P0ST", "SEVENTEENLETTERSS"] {
        assert_eq!(refused(&|request| request.method = String::from(method)), Failure::Refused(Refusal::Method), "{method:?}");
    }
    let headers = [
        ("cookie", "id=1"),
        ("host", "other.example"),
        ("content-length", "1"),
        ("transfer-encoding", "chunked"),
        ("connection", "keep-alive"),
        ("proxy-authorization", "basic x"),
        ("Content-Type", "text/plain"),
        ("x key", "1"),
        ("", "1"),
        ("x-key", "a\r\nx-injected: 1"),
        ("x-key", "caf\u{e9}"),
        ("x-key", "\t1"),
    ];
    for (name, value) in headers {
        let header = (String::from(name), String::from(value));
        assert_eq!(refused(&|request| request.headers.push(header.clone())), Failure::Refused(Refusal::Header), "{name:?}: {value:?}");
    }
    let long = (String::from("x-key"), "a".repeat(1025));
    assert_eq!(refused(&|request| request.headers.push(long.clone())), Failure::Refused(Refusal::Header));
    let many: Vec<(String, String)> = (0..33).map(|n| (format!("x-{n}"), String::new())).collect();
    assert_eq!(refused(&|request| request.headers.clone_from(&many)), Failure::Refused(Refusal::Header));
    assert_eq!(refused(&|request| request.body = vec![b'a'; MAX_BODY + 1]), Failure::Refused(Refusal::Body));
    assert_eq!(dials.load(Ordering::SeqCst), 0, "nothing connected");
}

#[test]
fn a_host_that_answers_without_tls_gets_nothing() {
    let (result, dials, _) = send(Reply::Plain(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n".to_vec()), &post("https://pay.example/v1"), QUICK * 5);
    assert_eq!(result.unwrap_err(), Failure::NotSent(Cause::Tls));
    assert_eq!(dials, 1);
}

#[test]
fn a_certificate_no_public_root_vouches_for_or_for_another_host_gets_nothing() {
    for certificate in [SELF_SIGNED, OTHER] {
        let reply = Reply::Tls(certificate, &BOTH, b"HTTP/1.1 200 OK\r\n\r\n".to_vec());
        let (result, _, received) = send(reply, &post("https://pay.example/v1"), Duration::from_secs(5));
        assert_eq!(result.unwrap_err(), Failure::NotSent(Cause::Certificate));
        assert!(received.is_none_or(|bytes| bytes.is_empty()), "the server read no request");
    }
}

#[test]
fn the_public_roots_vouch_for_no_test_certificate() {
    let local = server(answered(b"HTTP/1.1 200 OK\r\n\r\n"));
    let dials = Arc::new(AtomicUsize::new(0));
    let public = Client { roots: Roots::Public, dial: Dial::Local(local.address, Arc::clone(&dials)), timeout: Duration::from_secs(5) };
    assert_eq!(public.send(HOST, &post("https://pay.example/v1")).unwrap_err(), Failure::NotSent(Cause::Certificate));
}

#[test]
fn a_host_that_stops_answering_fails_within_the_deadline_and_says_whether_the_request_went() {
    let started = Instant::now();
    let (result, _, received) = send(Reply::Silent, &post("https://pay.example/v1"), QUICK);
    assert_eq!(result.unwrap_err(), Failure::MaybeSent(Cause::Timeout), "the request went out: it may have been acted on");
    assert!(received.is_some());
    let (result, _, _) = send(Reply::Mute, &post("https://pay.example/v1"), QUICK);
    assert_eq!(result.unwrap_err(), Failure::NotSent(Cause::Timeout), "no handshake: the request never left");
    assert!(started.elapsed() < Duration::from_secs(3));
}

#[test]
fn an_answer_this_client_cannot_read_whole_and_one_way_fails_once_the_request_may_have_gone() {
    let answers: [&[u8]; 9] = [
        b"HTTP/1.1 200 OK\r\nContent-Length: 32769\r\n\r\n",
        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Length: 2\r\n\r\n{}",
        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nTransfer-Encoding: chunked\r\n\r\n{}",
        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip, chunked\r\n\r\n",
        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n",
        b"HTTP/2 200\r\n\r\n",
        b"HTTP/1.1 20 OK\r\n\r\n",
        b"HTTP/1.1 200 OK\r\nX-Folded: a\r\n b\r\n\r\n",
        b"HTTP/1.1 101 Switching Protocols\r\n\r\n",
    ];
    for answer in answers {
        let (result, _, _) = send(answered(answer), &post("https://pay.example/v1"), Duration::from_secs(5));
        assert_eq!(result.unwrap_err(), Failure::MaybeSent(Cause::Answer), "{}", String::from_utf8_lossy(answer));
    }
    let mut long = b"HTTP/1.1 200 OK\r\n\r\n".to_vec();
    long.extend(std::iter::repeat_n(b'a', MAX_BODY + 1));
    assert_eq!(send(answered(&long), &post("https://pay.example/v1"), Duration::from_secs(5)).0.unwrap_err(), Failure::MaybeSent(Cause::Answer));
    let cut = b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n{}";
    assert_eq!(send(answered(cut), &post("https://pay.example/v1"), Duration::from_secs(5)).0.unwrap_err(), Failure::MaybeSent(Cause::Closed));
}

#[test]
fn an_answer_head_up_to_its_bounds_is_read_and_one_past_them_is_an_unknown_outcome_after_sending() {
    // The status line and each header line count with their line ends; the blank line closing the head doesn't.
    let padded = |head: usize| {
        let mut answer = b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n".to_vec();
        let pad = head - answer.len() - "x-pad: \r\n".len();
        answer.extend_from_slice(format!("x-pad: {}\r\n\r\n{{}}", "a".repeat(pad)).as_bytes());
        answer
    };
    let counted = |headers: usize| {
        let mut answer = b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n".to_vec();
        for n in 1..headers {
            answer.extend_from_slice(format!("x-{n}: 1\r\n").as_bytes());
        }
        answer.extend_from_slice(b"\r\n{}");
        answer
    };
    let request = post("https://pay.example/v1");
    let (result, _, received) = send(answered(&padded(MAX_HEAD)), &request, Duration::from_secs(5));
    let answer = result.unwrap();
    assert_eq!((answer.headers.len(), answer.body.as_slice()), (2, b"{}".as_slice()), "a head of exactly 65536 bytes");
    assert!(received.is_some());
    let answer = send(answered(&counted(MAX_ANSWER_HEADERS)), &request, Duration::from_secs(5)).0.unwrap();
    assert_eq!((answer.headers.len(), answer.body.as_slice()), (256, b"{}".as_slice()), "256 headers");
    for over in [padded(MAX_HEAD + 1), counted(MAX_ANSWER_HEADERS + 1)] {
        let (result, _, received) = send(answered(&over), &request, Duration::from_secs(5));
        assert_eq!(result.unwrap_err(), Failure::MaybeSent(Cause::Answer), "the request went: the outcome is unknown");
        assert!(received.is_some(), "the server read the request");
    }
}

#[test]
fn an_answer_cut_off_without_tls_closing_is_not_taken_as_complete() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    thread::spawn(move || {
        let Ok((mut socket, _)) = listener.accept() else { return };
        let mut connection = tls(PAY, &BOTH);
        let mut stream = rustls::Stream::new(&mut connection, &mut socket);
        drop(read_request(&mut stream));
        drop(stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n{\"partial\":").and_then(|()| stream.flush()));
        drop(socket.shutdown(std::net::Shutdown::Both));
    });
    let dials = Arc::new(AtomicUsize::new(0));
    let client = client(&Server { address, received: mpsc::channel().1 }, &dials, Duration::from_secs(5));
    assert_eq!(client.send(HOST, &post("https://pay.example/v1")).unwrap_err(), Failure::MaybeSent(Cause::Closed));
}

#[test]
fn the_client_a_build_ships_trusts_the_public_roots_and_dials_the_host_itself() {
    let shipped = Client::new();
    assert!(matches!((&shipped.roots, &shipped.dial, shipped.timeout), (Roots::Public, Dial::Host, super::TIMEOUT)));
    let config = shipped.config().unwrap();
    assert_eq!(config.alpn_protocols, [b"http/1.1".to_vec()]);
    assert!(!config.enable_early_data);
}
