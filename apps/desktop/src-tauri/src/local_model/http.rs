//! A small HTTP/1.1 client for one purpose: talking to the person's own model app at the one address `target::Target` allows (this computer's loopback, or an
//! IP literal on a private network), and nowhere else. By hand over `std::net` because it reaches only an address the person typed on this computer, so it
//! needs no TLS, no proxy, no name lookup and no crate, and it follows no redirect: a 3xx is just a status. Proxy settings are not read.
//!
//! One request a connection (`connection: close`). The body is read as the response frames it: chunked, a length, or until the close.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use super::target::{Endpoint, Target, is_key};

/// The most a response's head (status line and headers) may hold.
const MAX_HEAD: usize = 64 * 1024;
const MAX_LINE: u64 = 16 * 1024;
const MAX_HEADERS: usize = 128;

/// How long each step may take. `idle` is the longest gap between two reads of the body.
#[derive(Clone, Copy, Debug)]
pub struct Waits {
    pub connect: Duration,
    pub first_byte: Duration,
    pub idle: Duration,
}

impl Waits {
    /// For a short question to an app that is already running.
    pub const QUICK: Self = Self { connect: Duration::from_secs(1), first_byte: Duration::from_secs(2), idle: Duration::from_secs(2) };
}

/// `waits` that also stop at one overall deadline: each step may take no more than is left of it, and a call begun after it fails.
#[derive(Clone, Copy, Debug)]
pub struct Within {
    pub waits: Waits,
    pub deadline: Deadline,
}

impl Within {
    pub const fn new(waits: Waits, deadline: Deadline) -> Self {
        Self { waits, deadline }
    }

    /// The waits cut to what is left (at least a millisecond, which no wait may be less than).
    pub fn cut(self) -> Waits {
        let left = self.deadline.left().max(Duration::from_millis(1));
        Waits { connect: self.waits.connect.min(left), first_byte: self.waits.first_byte.min(left), idle: self.waits.idle.min(left) }
    }
}

/// Why a call did not give a response.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failure {
    /// Nothing listens at the address.
    Refused,
    /// A step took longer than its wait.
    Timeout,
    /// The other end sent something that is not an HTTP/1.1 response, or ended early.
    Bad,
}

/// One request: `path` is fixed text of the caller's (a route under the target's prefix), never a person's or a model's. The endpoint's key, when it has one,
/// goes as `authorization: Bearer` to that target alone.
#[derive(Clone, Copy, Debug)]
pub struct Request<'a> {
    pub method: &'a str,
    pub at: Endpoint<'a>,
    pub path: &'a str,
    pub body: Option<&'a [u8]>,
    /// Headers of the caller's own besides `host`, `connection` and `content-length`, which are always written here: `(name, value)`, fixed text or checked by
    /// the caller. A `content-type` among them replaces the default. Empty for every request but a bucket's (`home::bucket`).
    pub headers: &'a [(&'a str, &'a str)],
}

impl<'a> Request<'a> {
    pub const fn get(at: Endpoint<'a>, path: &'a str) -> Self {
        Self { method: "GET", at, path, body: None, headers: &[] }
    }

    pub const fn post(at: Endpoint<'a>, path: &'a str, body: &'a [u8]) -> Self {
        Self { method: "POST", at, path, body: Some(body), headers: &[] }
    }

    /// A request with a method, headers and a body of the caller's.
    pub const fn with(method: &'a str, at: Endpoint<'a>, path: &'a str, headers: &'a [(&'a str, &'a str)], body: Option<&'a [u8]>) -> Self {
        Self { method, at, path, body, headers }
    }
}

/// A response: its status and headers (names in lowercase) are read, its body is read on demand as the other end sends it.
pub struct Response {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Body,
}

impl Response {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
    }
}

enum Framing {
    Length(u64),
    Chunked { left: u64, finished: bool },
    Close,
}

/// A response's body, as the other end sends it.
pub struct Body {
    reader: BufReader<Patient>,
    framing: Framing,
}

impl Body {
    /// The whole body, at most `max` bytes; more is `InvalidData`.
    ///
    /// # Errors
    /// The stream's: a wait that ran out, a close before the body's end, or a body past `max`.
    pub fn bytes(self, max: usize) -> io::Result<Vec<u8>> {
        let mut out = Vec::new();
        let limit = u64::try_from(max).unwrap_or(u64::MAX).saturating_add(1);
        self.take(limit).read_to_end(&mut out)?;
        if out.len() > max {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "a body past its limit"));
        }
        Ok(out)
    }
}

impl Body {
    /// The whole body, at most `max` bytes, read before `deadline`: a body that trickles in never holds the call past it.
    ///
    /// # Errors
    /// `bytes`', and a deadline that passed (`TimedOut`).
    pub fn bytes_until(mut self, max: usize, deadline: Deadline) -> io::Result<Vec<u8>> {
        let mut out = Vec::new();
        let mut piece = [0_u8; 16 * 1024];
        loop {
            if deadline.passed() {
                return Err(io::ErrorKind::TimedOut.into());
            }
            let read = self.read(&mut piece)?;
            if read == 0 {
                return Ok(out);
            }
            if out.len() + read > max {
                return Err(io::Error::new(io::ErrorKind::InvalidData, "a body past its limit"));
            }
            out.extend_from_slice(&piece[..read]);
        }
    }
}

impl Read for Body {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if buffer.is_empty() {
            return Ok(0);
        }
        match &mut self.framing {
            Framing::Close => self.reader.read(buffer),
            Framing::Length(left) => {
                if *left == 0 {
                    return Ok(0);
                }
                let want = usize::try_from(*left).map_or(buffer.len(), |left| left.min(buffer.len()));
                let read = self.reader.read(&mut buffer[..want])?;
                if read == 0 {
                    return Err(io::ErrorKind::UnexpectedEof.into());
                }
                *left -= read as u64;
                Ok(read)
            }
            Framing::Chunked { left, finished } => {
                if *finished {
                    return Ok(0);
                }
                if *left == 0 {
                    let line = read_line(&mut self.reader)?;
                    let size = line.split(';').next().map(str::trim).and_then(|size| u64::from_str_radix(size, 16).ok()).ok_or_else(bad_data)?;
                    if size == 0 {
                        // The trailers, if any, up to the empty line.
                        while !read_line(&mut self.reader)?.is_empty() {}
                        *finished = true;
                        return Ok(0);
                    }
                    *left = size;
                }
                let want = usize::try_from(*left).map_or(buffer.len(), |left| left.min(buffer.len()));
                let read = self.reader.read(&mut buffer[..want])?;
                if read == 0 {
                    return Err(io::ErrorKind::UnexpectedEof.into());
                }
                *left -= read as u64;
                if *left == 0 {
                    let mut end = [0_u8; 2];
                    self.reader.read_exact(&mut end)?;
                    if &end != b"\r\n" {
                        return Err(bad_data());
                    }
                }
                Ok(read)
            }
        }
    }
}

fn bad_data() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "not HTTP/1.1")
}

/// One line without its line end, at most `MAX_LINE` bytes.
fn read_line(reader: &mut BufReader<Patient>) -> io::Result<String> {
    let mut line = String::new();
    let read = reader.by_ref().take(MAX_LINE).read_line(&mut line)?;
    if read == 0 {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    if !line.ends_with('\n') {
        return Err(bad_data());
    }
    Ok(line.trim_end_matches(['\r', '\n']).to_owned())
}

/// Whether `error` is a wait that ran out.
pub fn timed_out(error: &io::Error) -> bool {
    matches!(error.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut)
}

/// A connection to `target`: for `localhost` the IPv4 loopback first and then the IPv6 one, for an IP literal that address alone. Nothing is resolved.
fn connect(target: &Target, wait: Duration) -> Result<TcpStream, Failure> {
    let mut refused = true;
    for address in target.addresses() {
        match TcpStream::connect_timeout(&address, wait) {
            Ok(stream) => return Ok(stream),
            // A program that listens accepts at once, so a connect that runs out of time (Windows takes about two seconds to refuse) is no listener either.
            Err(error) if error.kind() == io::ErrorKind::ConnectionRefused || timed_out(&error) => {}
            Err(_) => refused = false,
        }
    }
    Err(if refused { Failure::Refused } else { Failure::Bad })
}

/// How often a read that waits looks whether its call was cancelled. A cancelled call closes its socket too, but a read that waits on one is not woken by
/// that on every system (Windows leaves it waiting out its time), so every wait is made of short ones that look.
const LOOK_EVERY: Duration = Duration::from_millis(100);

/// The call's socket, read in short waits so a cancelled call stops at once: a read that finds nothing waits at most `wait` in all, and ends as soon as
/// the call is cancelled.
struct Patient {
    stream: TcpStream,
    cancel: Option<Cancel>,
    /// The longest a read may find nothing before it times out.
    wait: Duration,
}

impl Patient {
    fn new(stream: TcpStream, wait: Duration, cancel: Option<&Cancel>) -> io::Result<Self> {
        // Without a cancel there is nothing to look for, and the socket's own wait is the wait.
        stream.set_read_timeout(Some(if cancel.is_some() { wait.min(LOOK_EVERY) } else { wait }.max(Duration::from_millis(1))))?;
        Ok(Self { stream, cancel: cancel.cloned(), wait })
    }
}

impl Read for Patient {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let began = Instant::now();
        loop {
            match self.stream.read(buffer) {
                Err(error) if timed_out(&error) => {
                    if self.cancel.as_ref().is_some_and(Cancel::fired) || began.elapsed() >= self.wait {
                        return Err(error);
                    }
                }
                other => return other,
            }
        }
    }
}

/// A call's life is its caller's: whoever holds a clone of this can end the call from another thread (`fire`), which closes the call's socket, so a read or a
/// write that waits on the app ends at once and the app sees the connection go (it stops work nobody will read). Fired before the call connects, the call
/// never connects.
#[derive(Clone, Debug, Default)]
pub struct Cancel(Arc<CancelState>);

#[derive(Debug, Default)]
struct CancelState {
    fired: AtomicBool,
    socket: Mutex<Option<TcpStream>>,
}

impl Cancel {
    pub fn new() -> Self {
        Self::default()
    }

    /// Ends the call: from now on it fails, and its socket, if it has one, is closed in both directions.
    pub fn fire(&self) {
        self.0.fired.store(true, Ordering::SeqCst);
        if let Some(socket) = self.0.socket.lock().unwrap_or_else(PoisonError::into_inner).take() {
            let _ = socket.shutdown(Shutdown::Both);
        }
    }

    pub fn fired(&self) -> bool {
        self.0.fired.load(Ordering::SeqCst)
    }

    /// Takes the call's socket in, so `fire` can close it; a call already ended is closed here.
    fn bind(&self, stream: &TcpStream) -> io::Result<()> {
        let copy = stream.try_clone()?;
        let mut held = self.0.socket.lock().unwrap_or_else(PoisonError::into_inner);
        if self.fired() {
            let _ = copy.shutdown(Shutdown::Both);
        } else {
            *held = Some(copy);
        }
        Ok(())
    }
}

/// Sends `request` and reads the response's head within `waits`; the body is left to read, each read within `waits.idle`.
///
/// # Errors
/// `Refused` when nothing listens, `Timeout` when a step ran out of time, `Bad` for anything that is not an answer.
pub fn send(request: &Request<'_>, waits: Waits) -> Result<Response, Failure> {
    send_with(request, waits, None)
}

/// `send`, ended early by `cancel` when it is given: a call that is cancelled is a `Timeout` (the time it had is gone).
///
/// # Errors
/// `send`'s.
pub fn send_with(request: &Request<'_>, waits: Waits, cancel: Option<&Cancel>) -> Result<Response, Failure> {
    // A key that could end its header is not sent, whoever handed it over.
    if request.at.key.is_some_and(|key| !is_key(key)) {
        return Err(Failure::Bad);
    }
    let mut stream = connect(request.at.target, waits.connect)?;
    if let Some(cancel) = cancel {
        cancel.bind(&stream).map_err(|_| Failure::Bad)?;
        if cancel.fired() {
            return Err(Failure::Timeout);
        }
    }
    let body = request.body.unwrap_or_default();
    let mut head = format!("{} {} HTTP/1.1\r\nhost: {}\r\nconnection: close\r\naccept: */*\r\n", request.method, request.path, request.at.target.host_header());
    if let Some(key) = request.at.key {
        head.push_str(&format!("authorization: Bearer {key}\r\n"));
    }
    let typed = request.headers.iter().any(|(name, _)| name.eq_ignore_ascii_case("content-type"));
    for (name, value) in request.headers {
        // A header that could end the head, or one this writes itself, is not sent, whoever handed it over.
        let plain = |text: &str| !text.bytes().any(|byte| byte == b'\r' || byte == b'\n' || byte == 0);
        if plain(name) && plain(value) && !["host", "connection", "content-length", "transfer-encoding"].iter().any(|own| name.eq_ignore_ascii_case(own)) {
            head.push_str(&format!("{name}: {value}\r\n"));
        }
    }
    if request.body.is_some() {
        if !typed {
            head.push_str("content-type: application/json\r\n");
        }
        head.push_str(&format!("content-length: {}\r\n", body.len()));
    }
    head.push_str("\r\n");
    // A write that stalls is the app not reading; the longest the app may take to the first byte also bounds that.
    stream.set_write_timeout(Some(waits.first_byte)).map_err(|_| Failure::Bad)?;
    stream
        .write_all(head.as_bytes())
        .and_then(|()| stream.write_all(body))
        .and_then(|()| stream.flush())
        .map_err(|error| if cancel.is_some_and(Cancel::fired) { Failure::Timeout } else { failure(error) })?;
    let mut reader = BufReader::new(Patient::new(stream, waits.first_byte, cancel).map_err(|_| Failure::Bad)?);
    let (status, headers) = loop {
        let (status, headers) = read_head(&mut reader).map_err(|error| if cancel.is_some_and(Cancel::fired) { Failure::Timeout } else { failure(error) })?;
        if !(100..200).contains(&status) {
            break (status, headers);
        }
    };
    reader.get_mut().wait = waits.idle;
    let header = |name: &str| headers.iter().find(|(key, _)| key == name).map(|(_, value): &(String, String)| value.as_str());
    let framing = if request.method == "HEAD" || status == 204 || status == 304 {
        Framing::Length(0)
    } else if header("transfer-encoding").is_some_and(|value| value.to_ascii_lowercase().contains("chunked")) {
        Framing::Chunked { left: 0, finished: false }
    } else if let Some(length) = header("content-length") {
        Framing::Length(length.parse().map_err(|_| Failure::Bad)?)
    } else {
        Framing::Close
    };
    Ok(Response { status, headers, body: Body { reader, framing } })
}

fn failure(error: io::Error) -> Failure {
    if timed_out(&error) { Failure::Timeout } else { Failure::Bad }
}

fn read_head(reader: &mut BufReader<Patient>) -> io::Result<(u16, Vec<(String, String)>)> {
    let line = read_line(reader)?;
    let mut parts = line.splitn(3, ' ');
    let (version, status) = (parts.next().unwrap_or_default(), parts.next().unwrap_or_default());
    if !version.starts_with("HTTP/1.") {
        return Err(bad_data());
    }
    let status: u16 = status.parse().map_err(|_| bad_data())?;
    let (mut headers, mut size) = (Vec::new(), line.len());
    loop {
        let line = read_line(reader)?;
        size += line.len();
        if size > MAX_HEAD || headers.len() >= MAX_HEADERS {
            return Err(bad_data());
        }
        if line.is_empty() {
            return Ok((status, headers));
        }
        let (name, value) = line.split_once(':').ok_or_else(bad_data)?;
        headers.push((name.trim().to_ascii_lowercase(), value.trim().to_owned()));
    }
}

/// A deadline for a run of calls that share one overall limit.
#[derive(Clone, Copy, Debug)]
pub struct Deadline(Instant);

impl Deadline {
    pub fn after(limit: Duration) -> Self {
        Self(Instant::now() + limit)
    }

    pub fn left(self) -> Duration {
        self.0.saturating_duration_since(Instant::now())
    }

    pub fn passed(self) -> bool {
        self.left().is_zero()
    }
}
