//! The HTTPS client a payment from the card store goes out with (crypto objects spec, rule 161): one request to one host, sent from the
//! phone's own core so the card never passes through JavaScript or the platform's network stack. HTTPS alone, TLS 1.3 alone under the web's
//! public roots (Mozilla's, compiled in), HTTP/1.1, no proxy, no redirect followed, no cookie, no retry, and one deadline over the whole
//! exchange. The request's host is checked against the one the caller approved, byte for byte, before anything connects.

use std::fmt;
use std::io::{self, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Arc;
use std::time::{Duration, Instant};

use rustls::client::Resumption;
use rustls::pki_types::ServerName;
use rustls::{ClientConfig, ClientConnection, RootCertStore};
use sylo_crypto_core::check::is_host_text;
use zeroize::Zeroize;

/// The longest a whole exchange may take, from resolving the host to the answer's last byte.
pub const TIMEOUT: Duration = Duration::from_secs(30);
/// The most a request's or an answer's body may hold: the paused request's limit, and the processor's answer the core reads (rules 158 to
/// 160).
pub const MAX_BODY: usize = 32768;
/// The most a request may carry of headers it passes on, and the longest a value of one may be (rule 158).
pub const MAX_HEADERS: usize = 32;
const MAX_VALUE: usize = 1024;
const MAX_URL: usize = 2048;
/// An answer's status line and header lines with their line ends (the blank line after them aside), and how many headers it may have: bounds
/// of this client, far above what processors send, since past them a card that went reads as an unknown outcome.
const MAX_HEAD: usize = 65536;
const MAX_ANSWER_HEADERS: usize = 256;
/// Headers this client writes itself, or never sends: the request's framing is its own, and it keeps no cookie.
const RESERVED: [&str; 14] = [
    "connection",
    "content-length",
    "cookie",
    "cookie2",
    "host",
    "keep-alive",
    "proxy-authorization",
    "proxy-connection",
    "set-cookie",
    "set-cookie2",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
];

/// A request to send: its method, its URL (`https://`, the host, then the path and any query), the headers it passes on and its body. It may
/// hold a card, so it is wiped when dropped.
pub struct Request {
    /// 1 to 16 letters from `A` to `Z`.
    pub method: String,
    /// `https://` followed by exactly the approved host and `/`, then the rest of the path and the query, in visible ASCII.
    pub url: String,
    /// Header names (`a` to `z`, `0` to `9` and `-`) and values (visible ASCII and spaces), in the order they go out.
    pub headers: Vec<(String, String)>,
    /// The body, sent with its length.
    pub body: Vec<u8>,
}

/// The host's answer: its status, its headers (names in lowercase, as HTTP compares them) and its body. It may echo the card, so it is wiped
/// when dropped.
pub struct Answer {
    /// The status, 100 to 599; a redirect's 3xx is the answer, never followed.
    pub status: u16,
    /// The headers, in the order they came.
    pub headers: Vec<(String, String)>,
    /// The body, at most [`MAX_BODY`] bytes.
    pub body: Vec<u8>,
}

impl Drop for Request {
    fn drop(&mut self) {
        self.method.zeroize();
        self.url.zeroize();
        self.headers.zeroize();
        self.body.zeroize();
    }
}

impl Drop for Answer {
    fn drop(&mut self) {
        self.headers.zeroize();
        self.body.zeroize();
    }
}

// Neither prints what it holds: a request carries the card, an answer may echo it.
impl fmt::Debug for Request {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Request").field("headers", &self.headers.len()).field("body", &self.body.len()).finish_non_exhaustive()
    }
}

impl fmt::Debug for Answer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Answer").field("status", &self.status).field("headers", &self.headers.len()).field("body", &self.body.len()).finish()
    }
}

/// Why a request wasn't sent, or how sending it failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    /// Refused before connecting, as not a request this client sends to that host: nothing left the phone.
    Refused(Refusal),
    /// Failed before any byte of the request was written: it never reached the host.
    NotSent(Cause),
    /// Failed once the request may have reached the host: it may have been acted on, and it is never sent again.
    MaybeSent(Cause),
}

/// What in a request this client refuses to send.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// The approved host isn't a host as the crypto objects spec writes one (rule 124).
    Host,
    /// The URL isn't `https://`, exactly the approved host and `/`, then a path and query of visible ASCII with no fragment.
    Url,
    /// The method isn't 1 to 16 letters from `A` to `Z`.
    Method,
    /// A header this client doesn't pass on: a name outside its alphabet or reserved, a value outside its characters, or too many.
    Header,
    /// A body over [`MAX_BODY`] bytes.
    Body,
}

/// Where an exchange failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cause {
    /// The host's name didn't resolve.
    Resolve,
    /// No address of the host took the connection.
    Connect,
    /// The host's certificate isn't valid for it under the public roots.
    Certificate,
    /// TLS failed for another reason: a version or suite this client doesn't speak, an alert, a record that isn't TLS.
    Tls,
    /// The deadline passed.
    Timeout,
    /// The connection broke or closed early, without TLS's closing alert where the answer needed one.
    Closed,
    /// The answer isn't HTTP/1.1 this client reads, or is over its bounds.
    Answer,
}

/// The roots a client trusts.
#[derive(Debug)]
enum Roots {
    /// The web's public roots, as Mozilla's root program includes them: the only ones a build that ships trusts.
    Public,
    /// A test's own root, for its local server.
    #[cfg(test)]
    Only(RootCertStore),
}

/// Where a client connects.
#[derive(Debug)]
enum Dial {
    /// The host's own addresses, from the system's resolver, port 443.
    Host,
    /// A test's local server, whatever the host, counting the connections made.
    #[cfg(test)]
    Local(std::net::SocketAddr, Arc<std::sync::atomic::AtomicUsize>),
}

/// The client: stateless between requests, so no session, cookie or connection outlives a call.
#[derive(Debug)]
pub struct Client {
    roots: Roots,
    dial: Dial,
    timeout: Duration,
}

impl Default for Client {
    fn default() -> Self {
        Self::new()
    }
}

impl Client {
    /// The client a build ships: the public roots, the host's own addresses and [`TIMEOUT`].
    pub fn new() -> Self {
        Self { roots: Roots::Public, dial: Dial::Host, timeout: TIMEOUT }
    }

    /// Sends `request` to `host`, the host the person approved, once, and reads the answer.
    ///
    /// # Errors
    ///
    /// [`Failure::Refused`] before connecting when the request isn't one to send to `host`; [`Failure::NotSent`] when the exchange failed
    /// before any of the request was written; [`Failure::MaybeSent`] when it failed after, so the request may have been acted on.
    pub fn send(&self, host: &str, request: &Request) -> Result<Answer, Failure> {
        let deadline = Instant::now().checked_add(self.timeout).ok_or(Failure::NotSent(Cause::Timeout))?;
        let mut message = message(host, request).map_err(Failure::Refused)?;
        let sent = self.exchange(host, &message, deadline);
        message.zeroize();
        sent
    }

    fn exchange(&self, host: &str, message: &[u8], deadline: Instant) -> Result<Answer, Failure> {
        let name = ServerName::try_from(String::from(host)).map_err(|_| Failure::Refused(Refusal::Host))?;
        let mut tls = ClientConnection::new(self.config().map_err(Failure::NotSent)?, name).map_err(|_| Failure::NotSent(Cause::Tls))?;
        let mut socket = self.connect(host, deadline).map_err(Failure::NotSent)?;
        while tls.is_handshaking() {
            limit(&socket, deadline).map_err(Failure::NotSent)?;
            tls.complete_io(&mut socket).map_err(|error| Failure::NotSent(cause(&error)))?;
        }
        limit(&socket, deadline).map_err(Failure::NotSent)?;
        let mut stream = rustls::Stream::new(&mut tls, &mut socket);
        stream.write_all(message).and_then(|()| stream.flush()).map_err(|error| Failure::MaybeSent(cause(&error)))?;
        let mut incoming = Incoming { tls: &mut tls, socket: &socket, deadline, buffer: Vec::with_capacity(CAPACITY), closed: false };
        let answer = incoming.answer();
        incoming.buffer.zeroize();
        answer.map_err(Failure::MaybeSent)
    }

    /// TLS 1.3 alone on ring's primitives, under the client's roots: a host that speaks only 1.2 fails the handshake, before the request is
    /// written. ALPN offers HTTP/1.1 alone, and no session is kept for resumption.
    fn config(&self) -> Result<Arc<ClientConfig>, Cause> {
        let roots = match &self.roots {
            Roots::Public => RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() },
            #[cfg(test)]
            Roots::Only(roots) => roots.clone(),
        };
        let mut config = ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_protocol_versions(&[&rustls::version::TLS13])
            .map_err(|_| Cause::Tls)?
            .with_root_certificates(roots)
            .with_no_client_auth();
        config.alpn_protocols = vec![b"http/1.1".to_vec()];
        config.resumption = Resumption::disabled();
        Ok(Arc::new(config))
    }

    fn connect(&self, host: &str, deadline: Instant) -> Result<TcpStream, Cause> {
        let socket = match &self.dial {
            Dial::Host => {
                let addresses = (host, 443).to_socket_addrs().map_err(|_| Cause::Resolve)?;
                let mut connected = Err(Cause::Resolve);
                for address in addresses {
                    connected = TcpStream::connect_timeout(&address, remaining(deadline)?)
                        .map_err(|error| if error.kind() == io::ErrorKind::TimedOut { Cause::Timeout } else { Cause::Connect });
                    if connected.is_ok() {
                        break;
                    }
                }
                connected?
            }
            #[cfg(test)]
            Dial::Local(address, dials) => {
                dials.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                TcpStream::connect_timeout(address, remaining(deadline)?).map_err(|_| Cause::Connect)?
            }
        };
        socket.set_nodelay(true).map_err(|_| Cause::Connect)?;
        Ok(socket)
    }
}

/// The request as it goes out, after checking it: the request line, the host, the headers passed on, the length and `connection: close`, then
/// the body.
fn message(host: &str, request: &Request) -> Result<Vec<u8>, Refusal> {
    if !is_host_text(host) {
        return Err(Refusal::Host);
    }
    let target = request.url.strip_prefix("https://").and_then(|rest| rest.strip_prefix(host)).filter(|target| target.starts_with('/'));
    let Some(target) = target.filter(|target| request.url.len() <= MAX_URL && target.bytes().all(|byte| (b'!'..=b'~').contains(&byte) && byte != b'#')) else {
        return Err(Refusal::Url);
    };
    if !(1..=16).contains(&request.method.len()) || !request.method.bytes().all(|byte| byte.is_ascii_uppercase()) {
        return Err(Refusal::Method);
    }
    let header = |(name, value): &(String, String)| {
        (1..=64).contains(&name.len())
            && name.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
            && !RESERVED.contains(&name.as_str())
            && value.len() <= MAX_VALUE
            && value.bytes().all(|byte| (b' '..=b'~').contains(&byte))
    };
    if request.headers.len() > MAX_HEADERS || !request.headers.iter().all(header) {
        return Err(Refusal::Header);
    }
    if request.body.len() > MAX_BODY {
        return Err(Refusal::Body);
    }
    let mut out = Vec::with_capacity(MAX_URL.saturating_add(MAX_HEADERS.saturating_mul(MAX_VALUE.saturating_add(68))).saturating_add(MAX_BODY));
    let mut line = |parts: &[&[u8]]| {
        for part in parts {
            out.extend_from_slice(part);
        }
        out.extend_from_slice(b"\r\n");
    };
    line(&[request.method.as_bytes(), b" ", target.as_bytes(), b" HTTP/1.1"]);
    line(&[b"host: ", host.as_bytes()]);
    for (name, value) in &request.headers {
        line(&[name.as_bytes(), b": ", value.as_bytes()]);
    }
    if request.method != "GET" || !request.body.is_empty() {
        line(&[b"content-length: ", request.body.len().to_string().as_bytes()]);
    }
    line(&[b"connection: close"]);
    line(&[]);
    out.extend_from_slice(&request.body);
    Ok(out)
}

fn remaining(deadline: Instant) -> Result<Duration, Cause> {
    Some(deadline.saturating_duration_since(Instant::now())).filter(|left| !left.is_zero()).ok_or(Cause::Timeout)
}

/// Bounds the socket's next read and write by what's left of the deadline.
fn limit(socket: &TcpStream, deadline: Instant) -> Result<(), Cause> {
    let left = remaining(deadline)?;
    socket.set_read_timeout(Some(left)).and_then(|()| socket.set_write_timeout(Some(left))).map_err(|_| Cause::Closed)
}

/// A socket's timeout reads as `WouldBlock` on Unix and `TimedOut` on Windows; rustls reports its own errors as `InvalidData`.
fn cause(error: &io::Error) -> Cause {
    let kind = error.kind();
    if kind == io::ErrorKind::TimedOut || kind == io::ErrorKind::WouldBlock {
        Cause::Timeout
    } else if kind == io::ErrorKind::InvalidData {
        match error.get_ref().and_then(|inner| inner.downcast_ref::<rustls::Error>()) {
            Some(rustls::Error::InvalidCertificate(_)) => Cause::Certificate,
            _ => Cause::Tls,
        }
    } else {
        Cause::Closed
    }
}

/// Room for an answer's head and body and a chunked body's framing, allocated once, so the buffer never moves and leaves no copy behind.
const CAPACITY: usize = MAX_HEAD + 2 * MAX_BODY + READ;
const READ: usize = 4096;

/// The answer as it comes in: what the connection gave so far, which the parse consumes from the front.
struct Incoming<'a> {
    tls: &'a mut ClientConnection,
    socket: &'a TcpStream,
    deadline: Instant,
    buffer: Vec<u8>,
    closed: bool,
}

impl Incoming<'_> {
    /// Reads more of the answer into the buffer: false once TLS closed cleanly. A connection that ends without TLS's closing alert fails.
    fn more(&mut self) -> Result<bool, Cause> {
        if self.closed {
            return Ok(false);
        }
        if self.buffer.len().saturating_add(READ) > CAPACITY {
            return Err(Cause::Answer);
        }
        limit(self.socket, self.deadline)?;
        let mut chunk = [0u8; READ];
        let mut socket = self.socket;
        let read = rustls::Stream::new(&mut *self.tls, &mut socket).read(&mut chunk).map_err(|error| cause(&error));
        let outcome = match read {
            Ok(0) => {
                self.closed = true;
                Ok(false)
            }
            Ok(count) => {
                self.buffer.extend_from_slice(chunk.get(..count).ok_or(Cause::Answer)?);
                Ok(true)
            }
            Err(error) => Err(error),
        };
        chunk.zeroize();
        outcome
    }

    /// Reads until the buffer holds `count` bytes from `at`, failing when the answer ends first.
    fn need(&mut self, at: usize, count: usize) -> Result<(), Cause> {
        let end = at.checked_add(count).ok_or(Cause::Answer)?;
        while self.buffer.len() < end {
            if !self.more()? {
                return Err(Cause::Closed);
            }
        }
        Ok(())
    }

    /// The end of the CRLF-terminated line starting at `at`, past its CRLF, reading on until it comes or the line passes `longest`.
    fn line(&mut self, at: usize, longest: usize) -> Result<(usize, usize), Cause> {
        loop {
            let found = self.buffer.get(at..).and_then(|rest| rest.windows(2).position(|pair| pair == b"\r\n"));
            if let Some(length) = found {
                return if length <= longest { Ok((length, at.saturating_add(length).saturating_add(2))) } else { Err(Cause::Answer) };
            }
            if self.buffer.len().saturating_sub(at) > longest.saturating_add(1) {
                return Err(Cause::Answer);
            }
            if !self.more()? {
                return Err(Cause::Closed);
            }
        }
    }

    fn answer(&mut self) -> Result<Answer, Cause> {
        let Head { end: body_at, status, headers } = loop {
            let head = self.head()?;
            // An interim answer (100 Continue, 103 Early Hints) comes before the answer; 101 would switch protocols, which this client never asked.
            match head.status {
                101 => return Err(Cause::Answer),
                100..=199 => self.buffer.drain(..head.end).for_each(drop),
                _ => break head,
            }
        };
        let framing = framing(status, &headers)?;
        let body = match framing {
            Framing::Empty => Vec::new(),
            Framing::Length(length) => {
                self.need(body_at, length)?;
                self.buffer.get(body_at..body_at.saturating_add(length)).ok_or(Cause::Answer)?.to_vec()
            }
            Framing::Chunked => self.chunked(body_at)?,
            Framing::Close => {
                while self.more()? {}
                let body = self.buffer.get(body_at..).ok_or(Cause::Answer)?;
                if body.len() > MAX_BODY {
                    return Err(Cause::Answer);
                }
                body.to_vec()
            }
        };
        Ok(Answer { status, headers, body })
    }

    /// The status line and headers at the buffer's front.
    fn head(&mut self) -> Result<Head, Cause> {
        let (length, mut at) = self.line(0, MAX_HEAD)?;
        let status = status(self.buffer.get(..length).ok_or(Cause::Answer)?)?;
        let mut headers = Vec::new();
        loop {
            let left = MAX_HEAD.checked_sub(at).ok_or(Cause::Answer)?;
            let (length, next) = self.line(at, left)?;
            if length == 0 {
                return Ok(Head { end: next, status, headers });
            }
            if headers.len() == MAX_ANSWER_HEADERS {
                return Err(Cause::Answer);
            }
            headers.push(header(self.buffer.get(at..at.saturating_add(length)).ok_or(Cause::Answer)?)?);
            at = next;
        }
    }

    /// A chunked body from `at`: each chunk's size in hex (any extension after `;` ignored), its data and CRLF, up to the last chunk of size 0
    /// and the trailer, whose fields are read past and dropped.
    fn chunked(&mut self, mut at: usize) -> Result<Vec<u8>, Cause> {
        let mut body = Vec::with_capacity(MAX_BODY);
        loop {
            let (length, next) = self.line(at, 64)?;
            let line = self.buffer.get(at..at.saturating_add(length)).ok_or(Cause::Answer)?;
            let digits = line.split(|byte| *byte == b';').next().ok_or(Cause::Answer)?;
            if digits.is_empty() || digits.len() > 8 || !digits.iter().all(u8::is_ascii_hexdigit) {
                return Err(Cause::Answer);
            }
            let size = usize::from_str_radix(std::str::from_utf8(digits).map_err(|_| Cause::Answer)?, 16).map_err(|_| Cause::Answer)?;
            at = next;
            if size == 0 {
                loop {
                    let (length, next) = self.line(at, MAX_HEAD)?;
                    at = next;
                    if length == 0 {
                        return Ok(body);
                    }
                }
            }
            if body.len().saturating_add(size) > MAX_BODY {
                body.zeroize();
                return Err(Cause::Answer);
            }
            self.need(at, size.saturating_add(2))?;
            let end = at.saturating_add(size);
            body.extend_from_slice(self.buffer.get(at..end).ok_or(Cause::Answer)?);
            if self.buffer.get(end..end.saturating_add(2)) != Some(b"\r\n".as_slice()) {
                body.zeroize();
                return Err(Cause::Answer);
            }
            at = end.saturating_add(2);
        }
    }
}

/// An answer's status line and headers, and where they end in the buffer.
struct Head {
    end: usize,
    status: u16,
    headers: Vec<(String, String)>,
}

enum Framing {
    Empty,
    Length(usize),
    Chunked,
    Close,
}

/// How the answer's body is framed (RFC 9112, section 6.3), refusing what could be read two ways: a transfer coding but chunked alone, both a
/// transfer coding and a length, or two lengths.
fn framing(status: u16, headers: &[(String, String)]) -> Result<Framing, Cause> {
    let named = |name: &str| -> Vec<&str> { headers.iter().filter(|(each, _)| each == name).map(|(_, value)| value.as_str()).collect() };
    let codings = named("transfer-encoding");
    let lengths = named("content-length");
    if status == 204 || status == 304 {
        return Ok(Framing::Empty);
    }
    match (codings.as_slice(), lengths.as_slice()) {
        ([], []) => Ok(Framing::Close),
        ([coding], []) if coding.eq_ignore_ascii_case("chunked") => Ok(Framing::Chunked),
        ([], [length]) if !length.is_empty() && length.len() <= 10 && length.bytes().all(|byte| byte.is_ascii_digit()) => {
            let length: usize = length.parse().map_err(|_| Cause::Answer)?;
            if length > MAX_BODY { Err(Cause::Answer) } else { Ok(Framing::Length(length)) }
        }
        _ => Err(Cause::Answer),
    }
}

/// The status of a status line, `HTTP/1.1` or `HTTP/1.0`, a space, three digits from 100 to 599, then nothing or a space and a reason.
fn status(line: &[u8]) -> Result<u16, Cause> {
    let rest = line.strip_prefix(b"HTTP/1.1 ").or_else(|| line.strip_prefix(b"HTTP/1.0 ")).ok_or(Cause::Answer)?;
    let (digits, reason) = rest.split_at_checked(3).ok_or(Cause::Answer)?;
    if !digits.iter().all(u8::is_ascii_digit) || !(reason.is_empty() || reason.starts_with(b" ")) {
        return Err(Cause::Answer);
    }
    let status: u16 = std::str::from_utf8(digits).map_err(|_| Cause::Answer)?.parse().map_err(|_| Cause::Answer)?;
    if (100..=599).contains(&status) { Ok(status) } else { Err(Cause::Answer) }
}

/// A header line: a name of token characters, `:`, and a value of visible ASCII and spaces with the spaces and tabs around it taken off. The
/// name is lowercased, as HTTP compares names; a line folded onto the one before is refused.
fn header(line: &[u8]) -> Result<(String, String), Cause> {
    let colon = line.iter().position(|byte| *byte == b':').ok_or(Cause::Answer)?;
    let (name, value) = line.split_at_checked(colon).ok_or(Cause::Answer)?;
    let token = |byte: &u8| byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(byte);
    if name.is_empty() || !name.iter().all(token) {
        return Err(Cause::Answer);
    }
    let value = value.get(1..).ok_or(Cause::Answer)?.trim_ascii();
    if !value.iter().all(|byte| (b' '..=b'~').contains(byte)) {
        return Err(Cause::Answer);
    }
    let text = |bytes: &[u8]| std::str::from_utf8(bytes).map(String::from).map_err(|_| Cause::Answer);
    Ok((text(name)?.to_ascii_lowercase(), text(value)?))
}

#[cfg(test)]
pub(crate) mod tests;
