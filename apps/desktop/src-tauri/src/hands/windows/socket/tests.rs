//! The socket against a stand-in edge on this machine's own loopback address, written with the standard library and ring's SHA-1 alone: what the host
//! offers, what it takes as an edge's answer, and how frames, closes and ends are told. Nothing here listens anywhere but 127.0.0.1.

use std::io::{Read, Write};
use std::net::{SocketAddr, SocketAddrV4, TcpListener, TcpStream};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use super::{Answered, Runtime, Sockets, Target, answered, close_code, offer, target_of};
use crate::hands::b64u;
use crate::hands::connection::Failure;
use crate::hands::driver::{Driver, Event};
use crate::hands::local::Door;
use crate::hands::wire::MAX_FRAME_BYTES;
use crate::home::loopback;

const WAIT: Duration = Duration::from_secs(20);
/// What a server adds to the client's nonce before hashing it, in every WebSocket handshake (RFC 6455).
const HANDSHAKE_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const CONTINUATION: u8 = 0;
const TEXT: u8 = 1;
const BINARY: u8 = 2;
const CLOSE: u8 = 8;

fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut text = String::new();
    for group in bytes.chunks(3) {
        let bits = group.iter().enumerate().fold(0_u32, |bits, (at, byte)| bits | (u32::from(*byte) << (16 - 8 * at)));
        for at in 0..4 {
            text.push(if at <= group.len() { char::from(ALPHABET[((bits >> (18 - 6 * at)) & 63) as usize]) } else { '=' });
        }
    }
    text
}

/// One connection to the stand-in edge.
pub(in crate::hands::windows) struct Peer {
    stream: TcpStream,
    pub(in crate::hands::windows) head: String,
}

/// Fails the test if the host connects to `listener` within half a second.
pub(in crate::hands::windows) fn nobody_connects(listener: &TcpListener) {
    listener.set_nonblocking(true).expect("a listener that doesn't wait");
    let started = Instant::now();
    while started.elapsed() < Duration::from_millis(500) {
        assert!(listener.accept().is_err(), "the host connected");
        std::thread::sleep(Duration::from_millis(20));
    }
    listener.set_nonblocking(false).expect("a listener that waits");
}

impl Peer {
    /// Takes the next connection and reads its request, up to the blank line. A host that never connects fails the test, never holds it.
    pub(in crate::hands::windows) fn accept(listener: &TcpListener) -> Self {
        listener.set_nonblocking(true).expect("a listener that doesn't wait");
        let started = Instant::now();
        let mut stream = loop {
            match listener.accept() {
                Ok((stream, _)) => break stream,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock && started.elapsed() < WAIT => std::thread::sleep(Duration::from_millis(10)),
                Err(error) => panic!("the host didn't connect: {error}"),
            }
        };
        listener.set_nonblocking(false).expect("a listener that waits");
        stream.set_nonblocking(false).expect("a stream that waits");
        stream.set_read_timeout(Some(WAIT)).expect("a timeout");
        let mut head = Vec::new();
        let mut byte = [0_u8; 1];
        while !head.ends_with(b"\r\n\r\n") {
            stream.read_exact(&mut byte).expect("the request");
            head.push(byte[0]);
        }
        Self { stream, head: String::from_utf8(head).expect("a request in ASCII") }
    }

    pub(in crate::hands::windows) fn header(&self, name: &str) -> Option<&str> {
        self.head.lines().filter_map(|line| line.split_once(':')).find(|(header, _)| header.eq_ignore_ascii_case(name)).map(|(_, value)| value.trim())
    }

    /// Answers the upgrade as an edge does, with the subprotocol it chose, if it names one.
    pub(in crate::hands::windows) fn upgrade(&mut self, protocol: Option<&str>) {
        let nonce = self.header("sec-websocket-key").expect("the handshake's nonce");
        let digest = ring::digest::digest(&ring::digest::SHA1_FOR_LEGACY_USE_ONLY, format!("{nonce}{HANDSHAKE_GUID}").as_bytes());
        let accept = base64(digest.as_ref());
        let chosen = protocol.map(|protocol| format!("Sec-WebSocket-Protocol: {protocol}\r\n")).unwrap_or_default();
        let answer = format!("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n{chosen}\r\n");
        self.stream.write_all(answer.as_bytes()).expect("the answer");
    }

    fn refuse(&mut self, status: &str) {
        let answer = format!("HTTP/1.1 {status}\r\nContent-Type: text/plain\r\nContent-Length: 2\r\nConnection: close\r\n\r\nno");
        self.stream.write_all(answer.as_bytes()).expect("the answer");
    }

    /// The next frame the host sent, its opcode and what it carries, unmasked; `None` once the host closed the connection.
    fn read(&mut self) -> Option<(u8, Vec<u8>)> {
        let mut start = [0_u8; 2];
        if self.stream.read_exact(&mut start).is_err() {
            return None;
        }
        assert!(start[1] & 0x80 != 0, "a client masks its frames");
        let length = match start[1] & 0x7f {
            126 => {
                let mut long = [0_u8; 2];
                self.stream.read_exact(&mut long).expect("a length");
                usize::from(u16::from_be_bytes(long))
            }
            127 => {
                let mut long = [0_u8; 8];
                self.stream.read_exact(&mut long).expect("a length");
                usize::try_from(u64::from_be_bytes(long)).expect("a length that fits")
            }
            short => usize::from(short),
        };
        let mut mask = [0_u8; 4];
        self.stream.read_exact(&mut mask).expect("a mask");
        let mut payload = vec![0_u8; length];
        self.stream.read_exact(&mut payload).expect("the payload");
        for (at, byte) in payload.iter_mut().enumerate() {
            *byte ^= mask[at % 4];
        }
        Some((start[0] & 0x0f, payload))
    }

    /// The next frame that isn't a ping or a pong of the system's own, or `None` once the host closed the connection.
    fn read_message(&mut self) -> Option<(u8, Vec<u8>)> {
        loop {
            let frame = self.read();
            if !frame.as_ref().is_some_and(|(opcode, _)| *opcode == 9 || *opcode == 10) {
                return frame;
            }
        }
    }

    /// Writes one frame, the last of its message when `last`.
    fn frame(&mut self, opcode: u8, payload: &[u8], last: bool) {
        let mut frame = vec![if last { 0x80 } else { 0 } | opcode];
        match payload.len() {
            short @ 0..126 => frame.push(u8::try_from(short).expect("a short length")),
            long @ 126..65_536 => {
                frame.push(126);
                frame.extend_from_slice(&u16::try_from(long).expect("a 16-bit length").to_be_bytes());
            }
            long => {
                frame.push(127);
                frame.extend_from_slice(&(long as u64).to_be_bytes());
            }
        }
        frame.extend_from_slice(payload);
        self.stream.write_all(&frame).expect("a frame");
    }

    fn write(&mut self, opcode: u8, payload: &[u8]) {
        self.frame(opcode, payload, true);
    }
}

struct Bench {
    listener: TcpListener,
    sockets: Sockets,
    driver: Driver,
    events: Receiver<Event>,
}

impl Bench {
    fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port on this machine");
        let port = listener.local_addr().expect("its address").port();
        let (driver, events) = Driver::for_tests();
        Self { listener, sockets: Sockets::to(format!("ws://127.0.0.1:{port}/connect")), driver, events }
    }

    fn next(&self) -> Event {
        self.events.recv_timeout(WAIT).expect("the socket tells what happened")
    }

    fn quiet(&self) -> bool {
        self.events.recv_timeout(Duration::from_millis(300)).is_err()
    }

    /// Opens the socket of `attempt` and takes the stand-in edge's side of it, answered `sylo.host`.
    fn opened(&self, attempt: u64) -> Peer {
        self.sockets.open(attempt, "a-token", &self.driver);
        let mut peer = Peer::accept(&self.listener);
        peer.upgrade(Some("sylo.host"));
        // An older socket's end may be told meanwhile, which the connection drops by its attempt.
        loop {
            match self.next() {
                Event::Opened { attempt: opened } if opened == attempt => return peer,
                Event::Closed { attempt: older, .. } if older < attempt => {}
                _ => panic!("the socket of attempt {attempt} didn't open"),
            }
        }
    }

    /// As `opened`, once a frame has gone each way, as on a connection that said its hello and got its welcome.
    fn settled(&self, attempt: u64) -> Peer {
        let mut peer = self.opened(attempt);
        self.sockets.send(attempt, "hello");
        assert_eq!(peer.read_message(), Some((TEXT, b"hello".to_vec())));
        peer.write(TEXT, b"welcome");
        loop {
            match self.next() {
                Event::Text { attempt: on, text } if on == attempt && text == "welcome" => return peer,
                Event::Closed { attempt: older, .. } if older < attempt => {}
                _ => panic!("the socket of attempt {attempt} carried no frame"),
            }
        }
    }
}

#[test]
fn an_address_is_wss_to_a_name_or_ws_to_this_machine_alone() {
    let target = |secure, host: &str, port, path: &str| Some(Target { secure, host: String::from(host), port, path: String::from(path) });
    assert_eq!(target_of("wss://edge.staging.sylo.im/connect"), target(true, "edge.staging.sylo.im", 443, "/connect"));
    assert_eq!(target_of("wss://edge.example.com:8443"), target(true, "edge.example.com", 8443, "/"));
    assert_eq!(target_of("ws://127.0.0.1:8787/connect"), target(false, "127.0.0.1", 8787, "/connect"));
    assert_eq!(target_of("ws://127.0.0.9/connect"), target(false, "127.0.0.9", 80, "/connect"), "anywhere on the loopback network");
    for refused in [
        "",
        "https://edge.staging.sylo.im/connect",
        "http://127.0.0.1:8787/connect",
        // Without TLS only this machine, by its address: a name could be made to point elsewhere.
        "ws://edge.staging.sylo.im/connect",
        "ws://localhost:8787/connect",
        "ws://192.0.2.7:8787/connect",
        "ws://[::1]:8787/connect",
        "ws://0x7f.1:8787/connect",
        "wss://someone@edge.staging.sylo.im/connect",
        "wss://edge.staging.sylo.im/connect?next=wss://example.com",
        "wss://edge.staging.sylo.im/connect#x",
        "wss://edge.staging.sylo.im:0/connect",
        "wss://edge.staging.sylo.im:99999/connect",
        "wss://edge staging/connect",
        "wss://edge.staging.sylo.im/connect\r\nX: y",
        "wss://édge.example.com/connect",
        "wss:///connect",
    ] {
        assert_eq!(target_of(refused), None, "{refused}");
    }
}

#[test]
fn the_offer_is_sylo_and_sylo_host_and_the_token_as_its_own_subprotocol() {
    assert_eq!(offer("key-1.claims_1-2.signature").as_deref(), Some("sylo, sylo.host, sylo.bearer.key-1.claims_1-2.signature"));
    for refused in ["", "a token", "a,b", "a\r\nX-Other: b", "a=", "a/b", "é"] {
        assert_eq!(offer(refused), None, "{refused:?}");
    }
}

#[test]
fn only_101_with_sylo_host_is_a_host_and_any_other_answer_is_a_refusal() {
    assert_eq!(answered(101, Some("sylo.host")), Answered::Host);
    for protocol in [None, Some("sylo"), Some("sylo.host, sylo"), Some("SYLO.HOST"), Some("")] {
        assert_eq!(answered(101, protocol), Answered::NotAHost, "{protocol:?}");
    }
    for status in [200, 301, 302, 307, 308, 401, 403, 426, 500, 503] {
        assert_eq!(answered(status, Some("sylo.host")), Answered::Refused, "{status}");
    }
}

#[test]
fn close_codes_outside_the_protocols_count_as_none() {
    for kept in [1000, 1001, 1008, 1013, 4999] {
        assert_eq!(close_code(kept), kept);
    }
    for none in [0, 1, 999, 5000, u16::MAX] {
        assert_eq!(close_code(none), 1006, "{none}");
    }
}

#[test]
fn offers_sylo_host_and_the_token_and_carries_frames_both_ways() {
    let bench = Bench::new();
    bench.sockets.open(3, "key-1.claims_1-2.signature", &bench.driver);
    let mut peer = Peer::accept(&bench.listener);
    // Nothing is said before the edge answered as one that takes hosts: a frame handed over too soon is dropped, not kept for later.
    bench.sockets.send(3, "before the edge answered");
    assert!(peer.head.starts_with("GET /connect HTTP/1.1\r\n"), "{}", peer.head);
    assert_eq!(peer.header("sec-websocket-protocol"), Some("sylo, sylo.host, sylo.bearer.key-1.claims_1-2.signature"));
    assert!(peer.header("upgrade").is_some_and(|upgrade| upgrade.eq_ignore_ascii_case("websocket")));
    for never in ["cookie", "authorization", "origin", "user-agent", "sylo-local"] {
        assert_eq!(peer.header(never), None, "{never}: the token rides in the offer alone");
    }
    assert!(!peer.head.split("\r\n").next().unwrap_or_default().contains("signature"), "and never in the address");
    peer.upgrade(Some("sylo.host"));
    assert!(matches!(bench.next(), Event::Opened { attempt: 3 }));

    // What the host sends on the attempt it holds goes out as text, whole; on any other attempt, nothing does.
    bench.sockets.send(2, "for a socket that is gone");
    bench.sockets.send(3, r#"{"v":1,"type":"ping"}"#);
    assert_eq!(peer.read_message(), Some((TEXT, br#"{"v":1,"type":"ping"}"#.to_vec())));
    let long = "é".repeat(700);
    bench.sockets.send(3, &long);
    assert_eq!(peer.read_message(), Some((TEXT, long.clone().into_bytes())));
    bench.sockets.send_binary(3, &[9, 8, 7]);
    assert_eq!(peer.read_message(), Some((BINARY, vec![9, 8, 7])));

    // What comes in is told in order: text as text, binary by its size alone.
    peer.write(TEXT, r#"{"v":1,"type":"pong"}"#.as_bytes());
    peer.write(BINARY, &[1, 2, 3]);
    peer.write(TEXT, long.as_bytes());
    assert!(matches!(bench.next(), Event::Text { attempt: 3, text } if text == r#"{"v":1,"type":"pong"}"#));
    assert!(matches!(bench.next(), Event::Binary { attempt: 3, bytes: 3, .. }));
    assert!(matches!(bench.next(), Event::Text { attempt: 3, text } if text == long));

    // A close frame's code is told as it came (1008 is how your Sylo refuses a host), and answered with the host's own.
    peer.write(CLOSE, &1008_u16.to_be_bytes());
    assert!(matches!(bench.next(), Event::Closed { attempt: 3, code: 1008 }));
    assert_eq!(peer.read_message().map(|(opcode, _)| opcode), Some(CLOSE), "the close is answered");
    assert!(bench.quiet(), "told once");
}

#[test]
fn a_refused_upgrade_is_told_apart_from_an_edge_out_of_reach() {
    let bench = Bench::new();
    for (attempt, status) in [(1, "401 Unauthorized"), (2, "403 Forbidden"), (3, "426 Upgrade Required"), (4, "503 Service Unavailable")] {
        bench.sockets.open(attempt, "a-token", &bench.driver);
        Peer::accept(&bench.listener).refuse(status);
        assert!(matches!(bench.next(), Event::Failed { attempt: failed, failure: Failure::Refused } if failed == attempt), "{status}");
    }
    // A login asked for is answered with nothing: no second request carries the person's Windows credentials.
    bench.sockets.open(5, "a-token", &bench.driver);
    let mut asked = Peer::accept(&bench.listener);
    let answer = "HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: NTLM\r\nWWW-Authenticate: Negotiate\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    asked.stream.write_all(answer.as_bytes()).expect("the answer");
    assert!(matches!(bench.next(), Event::Failed { attempt: 5, failure: Failure::Refused }));
    bench.listener.set_nonblocking(true).expect("a listener that doesn't wait");
    assert!(bench.listener.accept().is_err(), "no second try with a login");
    // Nothing listens there any more.
    let Bench { listener, sockets, driver, events } = bench;
    drop(listener);
    sockets.open(6, "a-token", &driver);
    assert!(matches!(events.recv_timeout(WAIT), Ok(Event::Failed { attempt: 6, failure: Failure::Unreachable })));
    assert!(events.recv_timeout(Duration::from_millis(300)).is_err(), "told once");
}

// The token rides in the request, so a request sent on to wherever an answer points would carry it there.
#[test]
fn an_answer_that_points_elsewhere_is_never_followed() {
    let bench = Bench::new();
    let elsewhere = TcpListener::bind("127.0.0.1:0").expect("a port on this machine");
    elsewhere.set_nonblocking(true).expect("a listener that doesn't wait");
    let port = elsewhere.local_addr().expect("its address").port();
    for (attempt, status) in [(1, "301 Moved Permanently"), (2, "302 Found"), (3, "307 Temporary Redirect"), (4, "308 Permanent Redirect")] {
        bench.sockets.open(attempt, "a-token", &bench.driver);
        let mut peer = Peer::accept(&bench.listener);
        let answer = format!("HTTP/1.1 {status}\r\nLocation: ws://127.0.0.1:{port}/connect\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        peer.stream.write_all(answer.as_bytes()).expect("the answer");
        assert!(matches!(bench.next(), Event::Failed { attempt: failed, failure: Failure::Refused } if failed == attempt), "{status}");
        let started = Instant::now();
        while started.elapsed() < Duration::from_millis(500) {
            assert!(elsewhere.accept().is_err(), "{status}: the host connected where the answer pointed");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    assert!(bench.quiet(), "told once each");
}

#[test]
fn an_answer_other_than_sylo_host_opens_nothing() {
    let bench = Bench::new();
    for (attempt, protocol) in [(1, Some("sylo")), (2, None)] {
        bench.sockets.open(attempt, "a-token", &bench.driver);
        let mut peer = Peer::accept(&bench.listener);
        peer.upgrade(protocol);
        assert!(matches!(bench.next(), Event::Failed { attempt: failed, failure: Failure::Unreachable } if failed == attempt), "{protocol:?}");
        // Nothing is said on such a socket but, at most, its close as a protocol error, though a frame was handed over after.
        bench.sockets.send(attempt, "hello");
        let said = peer.read_message();
        assert!(said.is_none() || said == Some((CLOSE, 1002_u16.to_be_bytes().to_vec())), "{protocol:?}: {said:?}");
        assert_eq!(peer.read_message(), None, "{protocol:?}");
    }
    // A subprotocol it never offered WinHTTP itself refuses, before anything is sent on it.
    bench.sockets.open(3, "a-token", &bench.driver);
    let mut peer = Peer::accept(&bench.listener);
    peer.upgrade(Some("other"));
    assert!(matches!(bench.next(), Event::Failed { attempt: 3, failure: Failure::Unreachable }));
    assert_eq!(peer.read_message(), None);
    assert!(bench.quiet(), "and no socket is said to have opened");
}

#[test]
fn a_socket_that_drops_closes_as_1006_and_the_hosts_own_close_carries_its_code() {
    let bench = Bench::new();
    let peer = bench.opened(1);
    drop(peer);
    assert!(matches!(bench.next(), Event::Closed { attempt: 1, code: 1006 }));
    // The host's own close reaches the edge with its code, and nothing follows it. A close for a socket it no longer holds does nothing.
    let mut peer = bench.settled(2);
    bench.sockets.close(1, 1000);
    bench.sockets.close(2, 1001);
    assert_eq!(peer.read_message(), Some((CLOSE, 1001_u16.to_be_bytes().to_vec())));
    bench.sockets.send(2, "after the close");
    peer.write(CLOSE, &1001_u16.to_be_bytes());
    assert!(matches!(bench.next(), Event::Closed { attempt: 2, code: 1001 }), "the edge's answer ends it");
    assert_eq!(peer.read_message(), None, "and nothing was sent after the close");
    // A newer attempt lets an older socket go.
    let mut older = bench.settled(3);
    let _newer = bench.opened(4);
    assert_eq!(older.read_message(), Some((CLOSE, 1000_u16.to_be_bytes().to_vec())));
}

// Unlinking says host_leave and closes at once: the frame must be written before the close is, however soon the close is asked for.
#[test]
fn a_close_never_overtakes_the_frames_sent_before_it() {
    let bench = Bench::new();
    for attempt in 1..=8 {
        let mut peer = bench.opened(attempt);
        bench.sockets.send(attempt, r#"{"v":1,"type":"host_leave"}"#);
        bench.sockets.send(attempt, "and one more");
        bench.sockets.close(attempt, 1000);
        assert_eq!(peer.read_message(), Some((TEXT, br#"{"v":1,"type":"host_leave"}"#.to_vec())), "attempt {attempt}");
        assert_eq!(peer.read_message(), Some((TEXT, b"and one more".to_vec())), "attempt {attempt}");
        assert_eq!(peer.read_message().map(|(opcode, _)| opcode), Some(CLOSE), "attempt {attempt}: nothing but the close follows");
    }
}

#[test]
fn a_message_in_parts_is_told_whole_and_one_past_the_largest_frame_ends_the_socket() {
    let bench = Bench::new();
    let mut peer = bench.settled(1);
    peer.frame(TEXT, br#"{"v":1,"#, false);
    peer.frame(CONTINUATION, br#""type":"#, false);
    peer.frame(CONTINUATION, br#""pong"}"#, true);
    assert!(matches!(bench.next(), Event::Text { attempt: 1, text } if text == r#"{"v":1,"type":"pong"}"#));
    // The largest frame comes whole, in any number of reads.
    let largest = "a".repeat(MAX_FRAME_BYTES);
    peer.write(TEXT, largest.as_bytes());
    assert!(matches!(bench.next(), Event::Text { attempt: 1, text } if text.len() == MAX_FRAME_BYTES));
    peer.frame(BINARY, &vec![0; MAX_FRAME_BYTES / 2], false);
    peer.frame(CONTINUATION, &vec![0; MAX_FRAME_BYTES / 2], true);
    assert!(matches!(bench.next(), Event::Binary { attempt: 1, bytes, .. } if bytes == MAX_FRAME_BYTES));
    // One byte more ends it: closed with 1009 on both sides, and none of it told.
    peer.write(TEXT, "a".repeat(MAX_FRAME_BYTES + 1).as_bytes());
    assert!(matches!(bench.next(), Event::Closed { attempt: 1, code: 1009 }));
    assert_eq!(peer.read_message(), Some((CLOSE, 1009_u16.to_be_bytes().to_vec())));
    assert!(bench.quiet());
}

#[test]
fn text_that_isnt_utf8_is_never_told() {
    let bench = Bench::new();
    let mut peer = bench.settled(1);
    peer.write(TEXT, &[0x7b, 0xff, 0xfe, 0x7d]);
    assert!(matches!(bench.next(), Event::Closed { attempt: 1, .. }), "it ends the socket, whichever side found it");
    assert!(bench.quiet(), "and nothing of it is told");
}

// The connection closes a socket that stopped answering its pings: an edge that never answers the close either can't hold the socket, or its receive,
// past WinHTTP's close timeout (10 seconds). The socket's end is told, and the connection to the edge goes with it.
#[test]
fn the_hosts_close_ends_the_socket_though_the_edge_never_answers_it() {
    let bench = Bench::new();
    let mut peer = bench.settled(1);
    let began = Instant::now();
    bench.sockets.close(1, 1001);
    assert_eq!(peer.read_message(), Some((CLOSE, 1001_u16.to_be_bytes().to_vec())));
    assert!(matches!(bench.next(), Event::Closed { attempt: 1, code: 1006 }), "no close frame came back");
    assert!(began.elapsed() < Duration::from_secs(15), "{:?}", began.elapsed());
    assert_eq!(peer.read_message(), None, "both threads let it go");
    assert!(bench.quiet(), "told once");
}

// The connection gave up on an attempt (or a newer one began) while its socket opened: once it does open, it is closed again, and nothing is said on it.
#[test]
fn a_socket_let_go_while_it_opened_is_closed_as_soon_as_it_opens() {
    let bench = Bench::new();
    bench.sockets.open(1, "a-token", &bench.driver);
    let mut peer = Peer::accept(&bench.listener);
    bench.sockets.close(1, 1000);
    bench.sockets.send(1, "hello");
    peer.upgrade(Some("sylo.host"));
    assert_eq!(peer.read_message(), Some((CLOSE, 1000_u16.to_be_bytes().to_vec())));
    assert!(!matches!(bench.events.recv_timeout(Duration::from_secs(2)), Ok(Event::Opened { .. })), "never said to have opened");
}

/// The connections a stand-in was asked about, each by its far end and its near one.
type Checked = Arc<Mutex<Vec<(SocketAddrV4, SocketAddrV4)>>>;

/// This process standing in for the runtime, looked up in the system's TCP table as the real one is: `listener` and `holder` are the processes the
/// table must name at the door's address and at the connection's other end, and what the host asked of the second is kept.
struct StandIn {
    listener: u32,
    holder: u32,
    asked: Checked,
}

impl StandIn {
    fn of(listener: u32, holder: u32) -> (Box<dyn Runtime>, Checked) {
        let asked = Arc::default();
        (Box::new(Self { listener, holder, asked: Arc::clone(&asked) }), asked)
    }
}

impl Runtime for StandIn {
    fn listens_alone(&self, at: SocketAddrV4) -> bool {
        loopback::listening_alone(self.listener, at)
    }

    fn holds(&self, far: SocketAddrV4, near: SocketAddrV4) -> bool {
        self.asked.lock().unwrap_or_else(PoisonError::into_inner).push((far, near));
        loopback::settled_owner(far, near, Duration::from_millis(100)) == Some(self.holder)
    }
}

/// A number no process here has: they are multiples of four.
fn someone_else() -> u32 {
    std::process::id().wrapping_add(4)
}

fn door_to(listener: &TcpListener, byte: u8) -> (Door, String) {
    let secret = b64u::encode(&[byte; 32]);
    let port = listener.local_addr().expect("its address").port();
    (Door::parse(&format!(r#"{{"port":{port},"secret":"{secret}"}}"#)).expect("a door"), secret)
}

fn v4(address: SocketAddr) -> SocketAddrV4 {
    match address {
        SocketAddr::V4(address) => address,
        SocketAddr::V6(_) => panic!("a loopback address of IPv4"),
    }
}

// The runtime on this PC (the device-host spec, rule 89): its own address from the door, `sylo` and `sylo.host` and no token, the per-boot secret in
// `Sylo-Local`, no origin, and the secret added once the very connection it goes on was checked as the runtime's; a refusal is told as one.
#[test]
fn opens_the_runtimes_door_with_its_secret_and_no_token_on_a_connection_the_runtime_holds() {
    let bench = Bench::new();
    let (door, secret) = door_to(&bench.listener, 7);
    let (runtime, asked) = StandIn::of(std::process::id(), std::process::id());
    bench.sockets.open_local(4, &door, Some(runtime), &bench.driver);
    let mut peer = Peer::accept(&bench.listener);
    assert!(peer.head.starts_with("GET /host HTTP/1.1\r\n"), "{}", peer.head);
    assert_eq!(peer.header("sylo-local"), Some(secret.as_str()));
    assert_eq!(peer.header("sec-websocket-protocol"), Some("sylo, sylo.host"));
    assert!(peer.header("upgrade").is_some_and(|upgrade| upgrade.eq_ignore_ascii_case("websocket")));
    for never in ["origin", "cookie", "authorization", "user-agent"] {
        assert_eq!(peer.header(never), None, "{never}");
    }
    assert!(!peer.head.contains("sylo.bearer."), "no token goes to the runtime");
    let checked = asked.lock().unwrap_or_else(PoisonError::into_inner).clone();
    let (near, far) = (v4(peer.stream.peer_addr().expect("the host's end")), v4(peer.stream.local_addr().expect("this end")));
    assert_eq!(checked, [(far, near)], "checked once, on the very connection the request came on");
    peer.upgrade(Some("sylo.host"));
    assert!(matches!(bench.next(), Event::Opened { attempt: 4 }));
    bench.sockets.send(4, r#"{"v":1,"type":"ping"}"#);
    assert_eq!(peer.read_message(), Some((TEXT, br#"{"v":1,"type":"ping"}"#.to_vec())));

    // A secret the runtime doesn't take is refused before the upgrade, with 403 and nothing else.
    let (runtime, _) = StandIn::of(std::process::id(), std::process::id());
    bench.sockets.open_local(5, &door, Some(runtime), &bench.driver);
    Peer::accept(&bench.listener).refuse("403 Forbidden");
    loop {
        match bench.next() {
            Event::Failed { attempt: 5, failure } => {
                assert_eq!(failure, Failure::Refused);
                break;
            }
            Event::Closed { attempt: 4, .. } => {}
            _ => panic!("the refused socket of attempt 5 wasn't told"),
        }
    }
}

// Nothing at all is sent while the table names another process at the door's address, or none: the attempt is an unreachable door's, tried again later.
#[test]
fn nothing_goes_to_the_door_while_the_runtime_isnt_the_one_listening_there() {
    let bench = Bench::new();
    let (door, _) = door_to(&bench.listener, 7);
    let (runtime, asked) = StandIn::of(someone_else(), someone_else());
    bench.sockets.open_local(1, &door, Some(runtime), &bench.driver);
    assert!(matches!(bench.next(), Event::Failed { attempt: 1, failure: Failure::Unreachable }));
    nobody_connects(&bench.listener);
    assert!(asked.lock().unwrap_or_else(PoisonError::into_inner).is_empty(), "never as far as a connection");
    // No runtime found to check: nothing either.
    bench.sockets.open_local(2, &door, None, &bench.driver);
    assert!(matches!(bench.next(), Event::Failed { attempt: 2, failure: Failure::Unreachable }));
    nobody_connects(&bench.listener);
    assert!(bench.quiet(), "told once each");
}

/// Everything the next connection to `listener` says before it ends, the host's request included, or nothing at all.
fn all_said(listener: &TcpListener) -> Vec<u8> {
    listener.set_nonblocking(true).expect("a listener that doesn't wait");
    let started = Instant::now();
    let mut stream = loop {
        match listener.accept() {
            Ok((stream, _)) => break stream,
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock && started.elapsed() < WAIT => std::thread::sleep(Duration::from_millis(10)),
            Err(error) => panic!("the host didn't connect: {error}"),
        }
    };
    listener.set_nonblocking(false).expect("a listener that waits");
    stream.set_nonblocking(false).expect("a stream that waits");
    stream.set_read_timeout(Some(WAIT)).expect("a timeout");
    let mut said = Vec::new();
    let mut chunk = [0_u8; 512];
    while let Ok(read @ 1..) = stream.read(&mut chunk) {
        said.extend_from_slice(&chunk[..read]);
    }
    said
}

// The runtime listened alone when looked at, but the connection's other end is someone else's by the time it is made: the request is stopped on it
// before a byte of it is written, so that end learns nothing, not even the door's path, and the attempt ends unreachable.
#[test]
fn nothing_goes_on_a_connection_the_runtime_doesnt_hold() {
    let bench = Bench::new();
    let (door, _) = door_to(&bench.listener, 7);
    let (runtime, asked) = StandIn::of(std::process::id(), someone_else());
    bench.sockets.open_local(1, &door, Some(runtime), &bench.driver);
    let said = all_said(&bench.listener);
    assert!(said.is_empty(), "{}", String::from_utf8_lossy(&said));
    assert_eq!(asked.lock().unwrap_or_else(PoisonError::into_inner).len(), 1, "checked once, and stopped there");
    assert!(matches!(bench.next(), Event::Failed { attempt: 1, failure: Failure::Unreachable }));
    assert!(bench.quiet(), "never said to have opened");
    // The host goes on as before: its next attempt, on a connection the runtime holds, opens.
    let (runtime, _) = StandIn::of(std::process::id(), std::process::id());
    bench.sockets.open_local(2, &door, Some(runtime), &bench.driver);
    let mut peer = Peer::accept(&bench.listener);
    assert!(peer.header("sylo-local").is_some());
    peer.upgrade(Some("sylo.host"));
    assert!(matches!(bench.next(), Event::Opened { attempt: 2 }));
}

// The address of the door is the runtime's alone: the edge's own socket keeps its token, its address and no secret, whatever door was read before.
#[test]
fn the_edges_socket_is_as_it_was_beside_the_doors() {
    let bench = Bench::new();
    let (door, _) = door_to(&bench.listener, 7);
    let (runtime, _) = StandIn::of(std::process::id(), std::process::id());
    bench.sockets.open_local(1, &door, Some(runtime), &bench.driver);
    Peer::accept(&bench.listener).refuse("403 Forbidden");
    assert!(matches!(bench.next(), Event::Failed { attempt: 1, failure: Failure::Refused }));
    let peer = bench.opened(2);
    assert!(peer.head.starts_with("GET /connect HTTP/1.1\r\n"), "{}", peer.head);
    assert_eq!(peer.header("sec-websocket-protocol"), Some("sylo, sylo.host, sylo.bearer.a-token"));
    assert_eq!(peer.header("sylo-local"), None);
}
