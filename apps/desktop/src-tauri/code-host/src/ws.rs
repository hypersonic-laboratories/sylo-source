//! The code host's port (the browser-box spec, rules 167 and 168): your Sylo's one connection, a WebSocket upgrade checked in a fixed order,
//! and a small WebSocket of its own for what passes after it (RFC 6455, the server's side). The connection runs over the runtime's own link
//! between your Sylo and the container, as plain HTTP and WebSocket, as the broker's does.

use std::io::{self, Read, Write};

use super::sha1;

/// The connection's path, and the subprotocol it offers and is answered with: the client protocol's for a host.
pub const PATH: &str = "/sylo/host";
pub const SUBPROTOCOL: &str = "sylo.host";
/// The most of an upgrade's request that is read: its line and headers, which carry nothing long.
const MAX_HEAD: usize = 8192;
/// The most one message may hold: a frame of the client protocol fits in 131072 bytes (its rule 1), and a little room is left over.
pub const MAX_MESSAGE: usize = 140_000;
const GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/// How an upgrade was answered: 101 opens the connection, anything else ends it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Answer {
    NotFound,
    Forbidden,
    Unauthorized,
    BadRequest,
    Switching,
}

impl Answer {
    pub const fn status(self) -> u16 {
        match self {
            Self::NotFound => 404,
            Self::Forbidden => 403,
            Self::Unauthorized => 401,
            Self::BadRequest => 400,
            Self::Switching => 101,
        }
    }
}

/// An upgrade's head, as far as its checks need it.
#[derive(Debug, Default)]
pub struct Request {
    path: String,
    origin: bool,
    authorization: Option<String>,
    upgrade: bool,
    connection_upgrade: bool,
    version: Option<String>,
    key: Option<String>,
    protocols: Vec<String>,
}

/// Reads an upgrade's head, up to the blank line, from `stream`. `None` for a head that isn't HTTP/1.1, too long, or cut.
pub fn read_request(stream: &mut impl Read) -> Option<Request> {
    let mut head = Vec::new();
    let mut byte = [0_u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() >= MAX_HEAD || stream.read(&mut byte).ok()? == 0 {
            return None;
        }
        head.push(byte[0]);
    }
    let text = std::str::from_utf8(&head).ok()?;
    let mut lines = text.split("\r\n");
    let mut first = lines.next()?.split(' ');
    let (method, target, protocol) = (first.next()?, first.next()?, first.next()?);
    if method != "GET" || protocol != "HTTP/1.1" || first.next().is_some() {
        return None;
    }
    let mut request = Request { path: String::from(target), ..Request::default() };
    for line in lines.filter(|line| !line.is_empty()) {
        let (name, value) = line.split_once(':')?;
        let value = value.trim();
        match name.trim().to_ascii_lowercase().as_str() {
            "origin" => request.origin = true,
            // Two authorizations are none: neither is taken.
            "authorization" => request.authorization = if request.authorization.is_some() { Some(String::new()) } else { Some(String::from(value)) },
            "upgrade" => request.upgrade = value.eq_ignore_ascii_case("websocket"),
            "connection" => request.connection_upgrade = value.split(',').any(|token| token.trim().eq_ignore_ascii_case("upgrade")),
            "sec-websocket-version" => request.version = Some(String::from(value)),
            "sec-websocket-key" => request.key = Some(String::from(value)),
            "sec-websocket-protocol" => request.protocols.extend(value.split(',').map(|token| String::from(token.trim()))),
            _ => {}
        }
    }
    Some(request)
}

/// The answer to an upgrade, the first that applies in this order: another path, an `Origin` (a page's WebSocket always carries one, your
/// Sylo's never does), the start's secret missing or wrong (compared in constant time), no WebSocket upgrade or no `sylo.host`.
pub fn answer(request: &Request, secret: &str) -> Answer {
    if request.path != PATH {
        return Answer::NotFound;
    }
    if request.origin {
        return Answer::Forbidden;
    }
    let given = request.authorization.as_deref().and_then(|value| value.strip_prefix("Bearer ")).unwrap_or_default();
    if !same(given.as_bytes(), secret.as_bytes()) {
        return Answer::Unauthorized;
    }
    let key = request.key.as_deref().is_some_and(is_key);
    if !request.upgrade
        || !request.connection_upgrade
        || request.version.as_deref() != Some("13")
        || !key
        || !request.protocols.iter().any(|p| p == SUBPROTOCOL)
    {
        return Answer::BadRequest;
    }
    Answer::Switching
}

/// The answer's bytes: for 101, the accept made from the request's key and the subprotocol; otherwise the status alone, and the connection ends.
pub fn answer_bytes(request: &Request, answer: Answer) -> Vec<u8> {
    if answer != Answer::Switching {
        let reason = match answer {
            Answer::NotFound => "Not Found",
            Answer::Forbidden => "Forbidden",
            Answer::Unauthorized => "Unauthorized",
            _ => "Bad Request",
        };
        return format!("HTTP/1.1 {} {reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", answer.status()).into_bytes();
    }
    let key = request.key.as_deref().unwrap_or_default();
    let accept = base64(&sha1::digest(format!("{key}{GUID}").as_bytes()));
    format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\nSec-WebSocket-Protocol: {SUBPROTOCOL}\r\n\r\n"
    )
    .into_bytes()
}

// A key is 16 bytes in base64: 22 characters of its alphabet and `==`.
fn is_key(key: &str) -> bool {
    key.len() == 24 && key.ends_with("==") && key[..22].bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'+' || byte == b'/')
}

/// Whether two byte strings are the same, in time that depends on their lengths only.
pub fn same(a: &[u8], b: &[u8]) -> bool {
    let mut differs = u8::from(a.len() != b.len());
    for index in 0..a.len().max(b.len()) {
        differs |= a.get(index).copied().unwrap_or(0) ^ b.get(index).copied().unwrap_or(0);
    }
    differs == 0
}

/// Base64 with its padding (RFC 4648, section 4), as `Sec-WebSocket-Accept` carries it.
pub fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let group = (u32::from(chunk[0]) << 16) | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8) | u32::from(*chunk.get(2).unwrap_or(&0));
        for (index, shift) in [18, 12, 6, 0].into_iter().enumerate() {
            if index <= chunk.len() {
                out.push(char::from(ALPHABET[usize::try_from((group >> shift) & 63).unwrap_or(0)]));
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// What one read of the connection gave.
#[derive(Debug, PartialEq, Eq)]
pub enum Incoming {
    Text(String),
    /// A close, or the end of the stream: the connection is over.
    Closed,
}

/// Reads the next message: a whole text message (its fragments joined), or the close. A ping, between fragments too, is handed to `ping`
/// for its pong; a pong and a binary message are passed over; a frame that breaks the protocol (unmasked, a control frame that is long or
/// cut up, a message over `MAX_MESSAGE`) ends the connection.
pub fn read_message(stream: &mut impl Read, ping: &mut dyn FnMut(&[u8])) -> io::Result<Incoming> {
    let mut message: Vec<u8> = Vec::new();
    let mut in_text = false;
    let mut in_binary = false;
    loop {
        let mut head = [0_u8; 2];
        if !read_full(stream, &mut head)? {
            return Ok(Incoming::Closed);
        }
        let fin = head[0] & 0x80 != 0;
        let opcode = head[0] & 0x0f;
        if head[0] & 0x70 != 0 || head[1] & 0x80 == 0 {
            return Err(protocol("reserved bits, or an unmasked frame"));
        }
        let length = match head[1] & 0x7f {
            126 => {
                let mut bytes = [0_u8; 2];
                read_exact(stream, &mut bytes)?;
                u64::from(u16::from_be_bytes(bytes))
            }
            127 => {
                let mut bytes = [0_u8; 8];
                read_exact(stream, &mut bytes)?;
                u64::from_be_bytes(bytes)
            }
            short => u64::from(short),
        };
        let control = opcode >= 8;
        if control && (!fin || length > 125) {
            return Err(protocol("a control frame cut up or longer than 125 bytes"));
        }
        let length = usize::try_from(length).map_err(|_| protocol("a frame too long"))?;
        if length > MAX_MESSAGE || message.len() + length > MAX_MESSAGE {
            return Err(protocol("a message too long"));
        }
        let mut mask = [0_u8; 4];
        read_exact(stream, &mut mask)?;
        let mut payload = vec![0_u8; length];
        read_exact(stream, &mut payload)?;
        for (index, byte) in payload.iter_mut().enumerate() {
            *byte ^= mask[index % 4];
        }
        match opcode {
            0x8 => return Ok(Incoming::Closed),
            0x9 => {
                ping(&payload);
                continue;
            }
            0xA => continue,
            0x1 | 0x2 if in_text || in_binary => return Err(protocol("a new message inside another")),
            0x1 => in_text = true,
            0x2 => in_binary = true,
            0x0 if !(in_text || in_binary) => return Err(protocol("a continuation of nothing")),
            0x0 => {}
            _ => return Err(protocol("an opcode RFC 6455 doesn't define")),
        }
        message.extend_from_slice(&payload);
        if fin {
            if in_binary {
                message.clear();
                in_binary = false;
                continue;
            }
            return String::from_utf8(message).map(Incoming::Text).map_err(|_| protocol("a text message that isn't UTF-8"));
        }
    }
}

/// One frame from this side: unmasked, as a server's are, with its whole payload.
pub fn frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = vec![0x80 | opcode];
    match payload.len() {
        length @ 0..=125 => out.push(u8::try_from(length).unwrap_or(0)),
        length @ 126..=0xFFFF => {
            out.push(126);
            out.extend_from_slice(&u16::try_from(length).unwrap_or(0).to_be_bytes());
        }
        length => {
            out.push(127);
            out.extend_from_slice(&u64::try_from(length).unwrap_or(0).to_be_bytes());
        }
    }
    out.extend_from_slice(payload);
    out
}

pub fn text(text: &str) -> Vec<u8> {
    frame(0x1, text.as_bytes())
}

pub fn pong(payload: &[u8]) -> Vec<u8> {
    frame(0xA, payload)
}

/// A close with its code and no reason.
pub fn close(code: u16) -> Vec<u8> {
    frame(0x8, &code.to_be_bytes())
}

pub fn send(stream: &mut impl Write, bytes: &[u8]) -> io::Result<()> {
    stream.write_all(bytes)?;
    stream.flush()
}

fn protocol(why: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, why)
}

// Fills `buffer`; false when the stream ended before its first byte, an error when it ended inside it.
fn read_full(stream: &mut impl Read, buffer: &mut [u8]) -> io::Result<bool> {
    let mut read = 0;
    while read < buffer.len() {
        match stream.read(&mut buffer[read..]) {
            Ok(0) if read == 0 => return Ok(false),
            Ok(0) => return Err(io::Error::from(io::ErrorKind::UnexpectedEof)),
            Ok(count) => read += count,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
    Ok(true)
}

fn read_exact(stream: &mut impl Read, buffer: &mut [u8]) -> io::Result<()> {
    if read_full(stream, buffer)? { Ok(()) } else { Err(io::Error::from(io::ErrorKind::UnexpectedEof)) }
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::{Answer, Incoming, PATH, answer, answer_bytes, base64, frame, read_message, read_request, same};

    const SECRET: &str = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";

    fn head(lines: &[&str]) -> Vec<u8> {
        format!("{}\r\n\r\n", lines.join("\r\n")).into_bytes()
    }

    fn upgrade(extra: &[&str]) -> Vec<u8> {
        // RFC 6455's own sample nonce (section 1.3), made from its words here, so no key-like literal sits in the file.
        let key = format!("Sec-WebSocket-Key: {}", base64(b"the sample nonce"));
        let mut lines = vec![
            "GET /sylo/host HTTP/1.1",
            "Host: box",
            "Upgrade: websocket",
            "Connection: Upgrade",
            "Sec-WebSocket-Version: 13",
            key.as_str(),
            "Sec-WebSocket-Protocol: sylo.host",
        ];
        lines.extend_from_slice(extra);
        head(&lines)
    }

    fn answered(bytes: &[u8]) -> Answer {
        answer(&read_request(&mut Cursor::new(bytes.to_vec())).expect("a head"), SECRET)
    }

    // A masked frame, as your Sylo's side sends one.
    fn masked(opcode: u8, fin: bool, payload: &[u8]) -> Vec<u8> {
        let mask = [0x12, 0x34, 0x56, 0x78];
        let mut out = vec![if fin { 0x80 } else { 0 } | opcode];
        assert!(payload.len() < 126);
        out.push(0x80 | u8::try_from(payload.len()).expect("short"));
        out.extend_from_slice(&mask);
        out.extend(payload.iter().enumerate().map(|(index, byte)| byte ^ mask[index % 4]));
        out
    }

    #[test]
    fn the_upgrade_is_checked_in_its_order() {
        let bearer = format!("Authorization: Bearer {SECRET}");
        assert_eq!(answered(&upgrade(&[&bearer])), Answer::Switching);
        let elsewhere = String::from_utf8(upgrade(&[&bearer])).expect("text").replace(PATH, "/sylo");
        assert_eq!(answered(elsewhere.as_bytes()), Answer::NotFound, "another path, even with the secret");
        assert_eq!(answered(&upgrade(&[&bearer, "Origin: https://example.com"])), Answer::Forbidden, "a page's WebSocket");
        assert_eq!(answered(&upgrade(&[])), Answer::Unauthorized);
        assert_eq!(answered(&upgrade(&["Authorization: Bearer nope"])), Answer::Unauthorized);
        assert_eq!(answered(&upgrade(&[&bearer, &bearer])), Answer::Unauthorized, "two authorizations are none");
        assert_eq!(answered(&upgrade(&[&format!("Authorization: Basic {SECRET}")])), Answer::Unauthorized);
        let plain = head(&["GET /sylo/host HTTP/1.1", "Host: box", &bearer]);
        assert_eq!(answered(&plain), Answer::BadRequest, "no upgrade, with the secret: the probe's answer");
        let other = String::from_utf8(upgrade(&[&bearer])).expect("text").replace("Sec-WebSocket-Protocol: sylo.host", "Sec-WebSocket-Protocol: sylo");
        assert_eq!(answered(other.as_bytes()), Answer::BadRequest, "not sylo.host");
    }

    #[test]
    fn the_answer_carries_the_accept_of_rfc_6455() {
        let request = read_request(&mut Cursor::new(upgrade(&[&format!("Authorization: Bearer {SECRET}")]))).expect("a head");
        let text = String::from_utf8(answer_bytes(&request, Answer::Switching)).expect("text");
        assert!(text.starts_with("HTTP/1.1 101 Switching Protocols\r\n"), "{text}");
        assert!(text.contains("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n"), "{text}");
        assert!(text.contains("Sec-WebSocket-Protocol: sylo.host\r\n"), "{text}");
        let refused = String::from_utf8(answer_bytes(&request, Answer::Unauthorized)).expect("text");
        assert!(refused.starts_with("HTTP/1.1 401 Unauthorized\r\n") && refused.ends_with("\r\n\r\n"));
    }

    #[test]
    fn a_head_that_is_not_one_is_none() {
        assert!(read_request(&mut Cursor::new(b"POST /sylo/host HTTP/1.1\r\n\r\n".to_vec())).is_none());
        assert!(read_request(&mut Cursor::new(b"GET /sylo/host HTTP/1.0\r\n\r\n".to_vec())).is_none());
        assert!(read_request(&mut Cursor::new(b"GET /sylo/host HTTP/1.1\r\nHost: box\r\n".to_vec())).is_none(), "cut");
        assert!(read_request(&mut Cursor::new(vec![b'a'; 9000])).is_none(), "too long");
    }

    #[test]
    fn messages_are_unmasked_joined_and_bounded() {
        let mut bytes = masked(0x1, false, b"{\"a\":");
        bytes.extend(masked(0x9, true, b"hi"));
        bytes.extend(masked(0x0, true, b"1}"));
        let mut stream = Cursor::new(bytes);
        let mut pinged = Vec::new();
        let text = read_message(&mut stream, &mut |payload| pinged.push(payload.to_vec())).expect("the text");
        assert_eq!(text, Incoming::Text(String::from("{\"a\":1}")));
        assert_eq!(pinged, [b"hi".to_vec()], "a control frame between fragments is answered, and the message goes on");
        assert_eq!(read_message(&mut stream, &mut |_| ()).expect("the end"), Incoming::Closed);
        let unmasked = frame(0x1, b"x");
        assert!(read_message(&mut Cursor::new(unmasked), &mut |_| ()).is_err(), "your Sylo's frames are masked");
        let mut binary = masked(0x2, true, b"\x00\x01");
        binary.extend(masked(0x1, true, b"after"));
        assert_eq!(read_message(&mut Cursor::new(binary), &mut |_| ()).expect("text"), Incoming::Text(String::from("after")), "binary is passed over");
        assert_eq!(read_message(&mut Cursor::new(masked(0x8, true, &[0x03, 0xe8])), &mut |_| ()).expect("close"), Incoming::Closed);
    }

    #[test]
    fn frames_out_carry_their_length_in_the_shortest_form() {
        assert_eq!(frame(0x1, b"hi"), vec![0x81, 2, b'h', b'i']);
        let middle = frame(0x1, &[b'a'; 300]);
        assert_eq!(&middle[..4], &[0x81, 126, 1, 44]);
        let long = frame(0x1, &[b'a'; 70_000]);
        assert_eq!(&long[..10], &[0x81, 127, 0, 0, 0, 0, 0, 1, 0x11, 0x70]);
    }

    #[test]
    fn base64_and_the_constant_time_compare() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
        assert!(same(b"abc", b"abc"));
        assert!(!same(b"abc", b"abd"));
        assert!(!same(b"abc", b"abcd"));
        assert!(!same(b"", b"a"));
    }
}
