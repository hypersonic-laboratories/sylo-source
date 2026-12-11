//! The agent's notices to the runtime (home spec, rule 47): `POST /notice` on the runtime's loopback socket, with the agent's secret in
//! `Sylo-Agent` and a body naming the account the agent hosts and the notice. `start` at each start of the runtime once it listens and after
//! each health check, so the runtime opens its tunnel and an object it let go starts again; `sleep` before the Mac sleeps and `update` before
//! an update stops the runtime, answered once the runtime has dropped every key and closed its tunnel; `wake` when the Mac woke or a sleep
//! didn't come; `disk`, whether the store's drive is under rule 36's line, at a runtime's first check and when the line is crossed. A notice
//! holds nothing of the person's, and its answer only its status.
//!
//! The agent's other requests on that socket, a move's and a backup's, are `Loopback`'s, which reads a whole answer.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::Duration;

use serde_json::Value;

use super::keeper::Local;
use crate::hands::b64u;

/// How long the agent waits for a sleep's or an update's answer before it lets the Mac sleep or stops the runtime anyway (rule 47).
pub const AWAY_WAIT: Duration = Duration::from_secs(10);
/// How long a start's or a wake's answer may take.
pub const WAIT: Duration = Duration::from_secs(5);

/// The least a write may leave free on the store's volume (home spec, rule 36).
pub const MIN_FREE: u64 = 1_073_741_824;

/// What is free on the store's drive, by rule 36's line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Space {
    Low,
    Room,
}

impl Space {
    /// The word for `free` bytes: under the line is `Low`.
    pub const fn of(free: u64) -> Self {
        if free < MIN_FREE { Self::Low } else { Self::Room }
    }

    /// Its word on the wire.
    pub const fn word(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Room => "room",
        }
    }
}

/// What the agent tells the runtime.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Notice {
    Start,
    Sleep,
    Wake,
    Update,
    Disk(Space),
}

impl Notice {
    /// The notice's word on the wire.
    pub const fn word(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Sleep => "sleep",
            Self::Wake => "wake",
            Self::Update => "update",
            Self::Disk(_) => "disk",
        }
    }

    /// How long its answer may take.
    pub const fn wait(self) -> Duration {
        match self {
            Self::Sleep | Self::Update => AWAY_WAIT,
            Self::Start | Self::Wake | Self::Disk(_) => WAIT,
        }
    }
}

/// The request a notice is, as bytes: the account b64u of its 32 bytes, a drive's `space` with `disk` alone, the agent's secret in its header.
pub fn request(port: u16, account: &[u8; 32], agent: &[u8; 32], notice: Notice) -> Vec<u8> {
    let mut body = serde_json::json!({ "account": b64u::encode(account), "notice": notice.word() });
    if let Notice::Disk(space) = notice {
        body["space"] = Value::from(space.word());
    }
    let body = body.to_string();
    format!(
        "POST /notice HTTP/1.1\r\nhost: 127.0.0.1:{port}\r\nsylo-agent: {}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        b64u::encode(agent),
        body.len()
    )
    .into_bytes()
}

/// Sends `notice` to the runtime on `port` and gives the status it answered, or `None` when it didn't within the notice's wait.
pub fn send(port: u16, account: &[u8; 32], agent: &[u8; 32], notice: Notice) -> Option<u16> {
    if port == 0 {
        return None;
    }
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut stream = TcpStream::connect_timeout(&address, WAIT).ok()?;
    stream.set_read_timeout(Some(notice.wait())).ok()?;
    stream.set_write_timeout(Some(WAIT)).ok()?;
    stream.write_all(&request(port, account, agent, notice)).ok()?;
    let mut head = [0_u8; 32];
    let read = stream.read(&mut head).ok()?;
    status_of(head.get(..read)?)
}

/// The status of an HTTP/1.1 answer's first line.
fn status_of(head: &[u8]) -> Option<u16> {
    let text = std::str::from_utf8(head).ok()?;
    let rest = text.strip_prefix("HTTP/1.1 ")?;
    rest.get(..3)?.parse().ok()
}

/// The runtime on its loopback port, reached with the agent's secret (home spec, rules 45 and 50).
pub struct Loopback<'a> {
    pub local: &'a Local,
}

/// The runtime didn't answer: it isn't listening, or the answer didn't read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Unanswered;

/// The most the runtime's answer holds: a draft naming every file of the largest list.
const MAX_ANSWER: u64 = 128 * 1024 * 1024 + 65_536;

impl Loopback<'_> {
    /// One of the agent's own requests on the runtime's loopback socket, with the agent's secret, answered within `wait`.
    ///
    /// # Errors
    /// `Unanswered` when the runtime doesn't listen or its answer doesn't read in time.
    pub fn post_within(&self, path: &str, body: &Value, wait: Duration) -> Result<(u16, Vec<u8>), Unanswered> {
        let port = self.local.port();
        if port == 0 {
            return Err(Unanswered);
        }
        let body = body.to_string();
        let mut stream = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_secs(5)).map_err(|_| Unanswered)?;
        stream.set_read_timeout(Some(wait)).map_err(|_| Unanswered)?;
        stream.set_write_timeout(Some(wait)).map_err(|_| Unanswered)?;
        let head = format!(
            "POST {path} HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\ncontent-type: application/json\r\ncontent-length: {}\r\nsylo-agent: {}\r\n\r\n",
            body.len(),
            b64u::encode(self.local.agent())
        );
        stream.write_all(head.as_bytes()).and_then(|()| stream.write_all(body.as_bytes())).map_err(|_| Unanswered)?;
        read_whole(&mut stream.take(MAX_ANSWER)).ok_or(Unanswered)
    }
}

/// The answer on `stream`, as far as its own framing says it goes. Its end isn't waited for: workerd on Windows holds a connection open for seconds after an
/// answer it said was its last, and a read given up then would lose an answer that had come whole.
fn read_whole(stream: &mut impl Read) -> Option<(u16, Vec<u8>)> {
    let mut answer = Vec::new();
    let mut chunk = [0_u8; 64 * 1024];
    loop {
        let read = stream.read(&mut chunk).ok()?;
        answer.extend_from_slice(chunk.get(..read)?);
        if read == 0 || said_whole(&answer) {
            return parse_answer(&answer);
        }
    }
}

/// Whether `answer` holds all its framing says it holds: its `content-length`, or the last of its chunks. With neither only its end says.
fn said_whole(answer: &[u8]) -> bool {
    let Some(end) = answer.windows(4).position(|window| window == b"\r\n\r\n") else { return false };
    let Ok(head) = std::str::from_utf8(&answer[..end]) else { return false };
    let lines = || head.split("\r\n").skip(1).map(|line| line.to_ascii_lowercase().replace(' ', ""));
    if lines().any(|line| line == "transfer-encoding:chunked") {
        // The tail alone until it can be the end: a large answer is read in many pieces, and this asks after each.
        return answer.ends_with(b"0\r\n\r\n") && parse_answer(answer).is_some();
    }
    let length = lines().find_map(|line| line.strip_prefix("content-length:").and_then(|length| length.parse::<usize>().ok()));
    length.is_some_and(|length| answer.len() >= end + 4 + length)
}

/// An HTTP/1.1 answer's status and body, its body read by its length or in chunks.
fn parse_answer(answer: &[u8]) -> Option<(u16, Vec<u8>)> {
    let end = answer.windows(4).position(|window| window == b"\r\n\r\n")?;
    let head = std::str::from_utf8(&answer[..end]).ok()?;
    let mut lines = head.split("\r\n");
    let status: u16 = lines.next()?.strip_prefix("HTTP/1.1 ")?.get(..3)?.parse().ok()?;
    let chunked = lines.any(|line| line.to_ascii_lowercase().replace(' ', "") == "transfer-encoding:chunked");
    let mut body = &answer[end + 4..];
    if !chunked {
        return Some((status, body.to_vec()));
    }
    let mut out = Vec::new();
    loop {
        let line_end = body.windows(2).position(|window| window == b"\r\n")?;
        let size = usize::from_str_radix(std::str::from_utf8(&body[..line_end]).ok()?.split(';').next()?.trim(), 16).ok()?;
        body = &body[line_end + 2..];
        if size == 0 {
            return Some((status, out));
        }
        out.extend_from_slice(body.get(..size)?);
        body = body.get(size + 2..)?;
    }
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::time::{Duration, Instant};

    use super::{Loopback, MIN_FREE, Notice, Space, Unanswered, read_whole, request, send, status_of};
    use crate::hands::b64u;
    use crate::hands::testing::TempDir;
    use crate::home::keeper::Local;

    #[test]
    fn a_notice_names_the_account_and_its_word_and_carries_the_agents_secret_in_its_header() {
        let text = String::from_utf8(request(4242, &[3; 32], &[9; 32], Notice::Sleep)).expect("text");
        let (head, body) = text.split_once("\r\n\r\n").expect("a head and a body");
        assert!(head.starts_with("POST /notice HTTP/1.1\r\n"));
        assert!(head.contains(&format!("sylo-agent: {}", b64u::encode(&[9; 32]))));
        assert!(head.contains(&format!("content-length: {}", body.len())));
        let json: serde_json::Value = serde_json::from_str(body).expect("json");
        assert_eq!(json, serde_json::json!({ "account": b64u::encode(&[3; 32]), "notice": "sleep" }));
        assert_eq!(Notice::Update.word(), "update");
        assert!(Notice::Sleep.wait() > Notice::Start.wait(), "the computer waits longer for its keys to go");
    }

    #[test]
    fn a_drives_notice_says_low_under_rule_36s_line_and_room_from_it() {
        for (free, word) in [(0, "low"), (MIN_FREE - 1, "low"), (MIN_FREE, "room"), (u64::MAX, "room")] {
            let text = String::from_utf8(request(4242, &[3; 32], &[9; 32], Notice::Disk(Space::of(free)))).expect("text");
            let (_, body) = text.split_once("\r\n\r\n").expect("a head and a body");
            let json: serde_json::Value = serde_json::from_str(body).expect("json");
            assert_eq!(json, serde_json::json!({ "account": b64u::encode(&[3; 32]), "notice": "disk", "space": word }), "{free}");
        }
    }

    #[test]
    fn the_runtimes_status_comes_back_and_no_port_sends_nothing() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        let port = listener.local_addr().expect("its address").port();
        let answered = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("the notice");
            let mut got = [0_u8; 512];
            let read = stream.read(&mut got).expect("its bytes");
            stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}").expect("the answer");
            String::from_utf8_lossy(got.get(..read).unwrap_or_default()).into_owned()
        });
        assert_eq!(send(port, &[1; 32], &[2; 32], Notice::Start), Some(200));
        assert!(answered.join().expect("the runtime").contains("\"notice\":\"start\""));
        assert_eq!(send(0, &[1; 32], &[2; 32], Notice::Start), None);
        assert_eq!(status_of(b"HTTP/1.1 403 Forbidden\r\n"), Some(403));
        assert_eq!(status_of(b"nonsense"), None);
    }

    /// A runtime that answers `answer` to one request and holds the connection until the test is done, as workerd on Windows holds one after its last word.
    fn runtime_holding_on(answer: &'static [u8]) -> (u16, std::thread::JoinHandle<String>, std::sync::mpsc::Sender<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        let port = listener.local_addr().expect("its address").port();
        let (done, waiting) = std::sync::mpsc::channel();
        let heard = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("the request");
            stream.set_read_timeout(Some(Duration::from_millis(200))).expect("a wait");
            let (mut got, mut chunk) = (Vec::new(), [0_u8; 1024]);
            while let Ok(read) = stream.read(&mut chunk) {
                got.extend_from_slice(chunk.get(..read).unwrap_or_default());
                if read == 0 || got.ends_with(b"}") {
                    break;
                }
            }
            stream.write_all(answer).expect("its answer");
            let _ = waiting.recv_timeout(Duration::from_secs(60));
            String::from_utf8_lossy(&got).into_owned()
        });
        (port, heard, done)
    }

    #[test]
    fn a_whole_answer_is_taken_at_once_though_the_runtime_holds_the_connection_open() {
        for (answer, status, body) in [
            (&b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nContent-Length: 12\r\n\r\n{\"move\":\"x\"}"[..], 200, &b"{\"move\":\"x\"}"[..]),
            (&b"HTTP/1.1 409 Conflict\r\ntransfer-encoding: chunked\r\n\r\n5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n"[..], 409, &b"hello world"[..]),
            (&b"HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n"[..], 403, &b""[..]),
        ] {
            let dir = TempDir::new("notice-loopback");
            let local = Local::new(dir.path()).expect("a secret");
            let (port, heard, done) = runtime_holding_on(answer);
            local.set_port(port);
            let began = Instant::now();
            let answered = Loopback { local: &local }.post_within("/move", &serde_json::json!({ "step": "state" }), Duration::from_secs(50)).expect("answered");
            assert_eq!(answered, (status, body.to_vec()));
            assert!(began.elapsed() < Duration::from_secs(30), "not held to the connection's end: {:?}", began.elapsed());
            done.send(()).expect("told");
            let request = heard.join().expect("the runtime");
            assert!(request.starts_with("POST /move HTTP/1.1\r\n"), "{request}");
            assert!(request.contains(&format!("sylo-agent: {}", b64u::encode(local.agent()))), "with the agent's secret: {request}");
            assert!(request.ends_with(r#"{"step":"state"}"#), "{request}");
        }
    }

    #[test]
    fn an_answer_with_no_length_goes_to_the_connections_end_and_one_cut_short_is_no_answer() {
        let read = |bytes: &[u8]| read_whole(&mut &*bytes);
        assert_eq!(read(b"HTTP/1.1 200 OK\r\n\r\nall of it"), Some((200, b"all of it".to_vec())));
        assert_eq!(read(b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n5\r\nhel"), None, "a chunk cut short");
        assert_eq!(read(b"HTTP/1.1 200"), None, "a head cut short");
        assert_eq!(read(b""), None);
        // A body that happens to end like the last chunk isn't taken for it.
        assert_eq!(read(b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n7\r\nab0\r\n\r\n\r\n0\r\n\r\n"), Some((200, b"ab0\r\n\r\n".to_vec())),);
    }

    #[test]
    fn with_no_runtime_listening_or_one_that_never_answers_nothing_is_answered() {
        let dir = TempDir::new("notice-loopback-none");
        let local = Local::new(dir.path()).expect("a secret");
        let asked = |local: &Local, wait| Loopback { local }.post_within("/move", &serde_json::json!({}), wait);
        assert_eq!(asked(&local, Duration::from_secs(1)), Err(Unanswered), "no port");
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        local.set_port(listener.local_addr().expect("its address").port());
        assert_eq!(asked(&local, Duration::from_millis(100)), Err(Unanswered), "connected, and nothing said in time");
    }
}
