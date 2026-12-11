//! The host's socket to your Sylo's edge: one `NSURLSessionWebSocketTask` for each attempt, in a session of its own that keeps nothing
//! on disk (no cookies, no cache, no credentials) and ends with it. It offers `sylo`, `sylo.host` and the token as a third subprotocol,
//! the one place a WebSocket lets a client put one, and takes the socket only when the edge answers `sylo.host`. TLS and the
//! certificate's check are the system's. Where the person's Sylo lives on this Mac, the socket goes to the runtime's loopback door instead
//! (the device-host spec, rule 89): `sylo` and `sylo.host` and no token, the per-boot secret in `Sylo-Local`, and never a redirect.
//! Everything that happens on it is told to the driver, on whose thread the connection decides; nothing here reads a frame.

#![allow(unsafe_code)]

use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol};
use objc2::{AllocAnyThread, ClassType, DefinedClass, define_class, msg_send};
use objc2_foundation::{
    NSArray, NSData, NSError, NSHTTPURLResponse, NSMutableURLRequest, NSString, NSURL, NSURLRequest, NSURLSession, NSURLSessionConfiguration,
    NSURLSessionDelegate, NSURLSessionTask, NSURLSessionTaskDelegate, NSURLSessionWebSocketCloseCode, NSURLSessionWebSocketDelegate,
    NSURLSessionWebSocketMessage, NSURLSessionWebSocketMessageType, NSURLSessionWebSocketTask,
};

use super::super::connection::Failure;
use super::super::driver::{Driver, Event};
use super::super::local::{self, Door};
use super::super::log;
use super::super::wire::MAX_DATA_FRAME_BYTES;

/// What every connection to your Sylo offers, and what a host's offers beside it.
const SYLO: &str = "sylo";
const HOST: &str = "sylo.host";
const BEARER: &str = "sylo.bearer.";
/// The close code of a socket that ended with no close frame.
const NO_CLOSE_FRAME: u16 = 1006;
/// The codes the host itself closes with, beside the connection's own: a socket it holds no longer, and an answer that isn't an edge's.
const NORMAL: NSURLSessionWebSocketCloseCode = NSURLSessionWebSocketCloseCode(1000);
const PROTOCOL_ERROR: NSURLSessionWebSocketCloseCode = NSURLSessionWebSocketCloseCode(1002);

/// What a socket's delegate knows: whose attempt it is, where to tell what happens, and how far it got.
struct Heard {
    attempt: u64,
    events: Driver,
    /// Set once the edge answered `sylo.host`: nothing is sent on the socket before.
    opened: Arc<AtomicBool>,
    ended: AtomicBool,
}

define_class!(
    // SAFETY: NSObject asks nothing of a subclass, and the class has no Drop of its own. The session calls it on its own queue, and all
    // it holds is the driver's sender and two atomic flags, which any thread may use.
    #[unsafe(super(NSObject))]
    #[name = "SyloHandsSocket"]
    #[ivars = Heard]
    struct Delegate;

    // SAFETY: the protocol asks nothing more than NSObject gives.
    unsafe impl NSObjectProtocol for Delegate {}

    // SAFETY: every method of the protocol is optional, and none is implemented.
    unsafe impl NSURLSessionDelegate for Delegate {}

    // SAFETY: the two methods implemented have the protocol's own types, the answer it redirects on taken as the object it is.
    unsafe impl NSURLSessionTaskDelegate for Delegate {
        // The edge's address is the build's, and the token rides in the request: an answer that points elsewhere is never followed, or
        // the token, and the host's secret after it, would go wherever it points. The task ends with that answer, as one refused.
        #[unsafe(method(URLSession:task:willPerformHTTPRedirection:newRequest:completionHandler:))]
        fn redirected(
            &self,
            _session: &NSURLSession,
            _task: &NSURLSessionTask,
            _answer: &AnyObject,
            _onward: &NSURLRequest,
            decide: &DynBlock<dyn Fn(*mut NSURLRequest)>,
        ) {
            decide.call((ptr::null_mut(),));
        }

        // The task ended, however it did. One that never opened failed; one that did closed, with the code of the close frame if one came.
        #[unsafe(method(URLSession:task:didCompleteWithError:))]
        fn completed(&self, _session: &NSURLSession, task: &NSURLSessionTask, error: Option<&NSError>) {
            let heard = self.ivars();
            if !heard.opened.load(Ordering::SeqCst) {
                let status = task.response().and_then(|response| response.downcast::<NSHTTPURLResponse>().ok()).map(|response| response.statusCode());
                let code = error.map_or(0, |error| error.code());
                let failure = match status {
                    Some(status) => Failure::from_status(u16::try_from(status).unwrap_or(0)),
                    None => Failure::Unreachable,
                };
                // The status and the error's number, nothing else of the answer: never the request, its address or its token.
                log::event(
                    "hands.link.upgrade",
                    &[("attempt", heard.attempt), ("status", status.map_or(0, |status| status as u64)), ("error", code.unsigned_abs() as u64)],
                );
                if !heard.ended.swap(true, Ordering::SeqCst) {
                    heard.events.send(Event::Failed { attempt: heard.attempt, failure });
                }
            } else if !heard.ended.swap(true, Ordering::SeqCst) {
                let code = task.downcast_ref::<NSURLSessionWebSocketTask>().map_or(NO_CLOSE_FRAME, |task| close_code(task.closeCode()));
                // Why a socket ended with no close frame: the system's error number, never its text.
                log::event(
                    "hands.link.ended",
                    &[("attempt", heard.attempt), ("code", u64::from(code)), ("error", error.map_or(0, |error| error.code().unsigned_abs() as u64))],
                );
                heard.events.send(Event::Closed { attempt: heard.attempt, code });
            }
        }
    }

    // SAFETY: the two methods implemented have the protocol's own types.
    unsafe impl NSURLSessionWebSocketDelegate for Delegate {
        // An edge that takes hosts answers `sylo.host`. Any other answer isn't one, and nothing is said on its socket.
        #[unsafe(method(URLSession:webSocketTask:didOpenWithProtocol:))]
        fn opened(&self, _session: &NSURLSession, task: &NSURLSessionWebSocketTask, protocol: Option<&NSString>) {
            let heard = self.ivars();
            if protocol.is_some_and(|protocol| protocol.to_string() == HOST) {
                heard.opened.store(true, Ordering::SeqCst);
                heard.events.send(Event::Opened { attempt: heard.attempt });
            } else {
                if !heard.ended.swap(true, Ordering::SeqCst) {
                    heard.events.send(Event::Failed { attempt: heard.attempt, failure: Failure::Unreachable });
                }
                task.cancelWithCloseCode_reason(PROTOCOL_ERROR, None);
            }
        }

        #[unsafe(method(URLSession:webSocketTask:didCloseWithCode:reason:))]
        fn closed(&self, _session: &NSURLSession, _task: &NSURLSessionWebSocketTask, code: NSURLSessionWebSocketCloseCode, _reason: Option<&NSData>) {
            let heard = self.ivars();
            if heard.opened.load(Ordering::SeqCst) && !heard.ended.swap(true, Ordering::SeqCst) {
                heard.events.send(Event::Closed { attempt: heard.attempt, code: close_code(code) });
            }
        }
    }
);

impl Delegate {
    fn new(attempt: u64, events: Driver, opened: Arc<AtomicBool>) -> Retained<Self> {
        let this = Self::alloc().set_ivars(Heard { attempt, events, opened, ended: AtomicBool::new(false) });
        // SAFETY: NSObject's own `init`, on an object just allocated with its ivars set.
        unsafe { msg_send![super(this), init] }
    }
}

// A close frame's code, as the protocol counts them. Anything else the system gives (0 when no close frame came) is 1006.
fn close_code(code: NSURLSessionWebSocketCloseCode) -> u16 {
    u16::try_from(code.0).ok().filter(|code| (1000..5000).contains(code)).unwrap_or(NO_CLOSE_FRAME)
}

struct Open {
    attempt: u64,
    task: Retained<NSURLSessionWebSocketTask>,
    opened: Arc<AtomicBool>,
    sending: Arc<Mutex<Sending>>,
}

/// The frames handed to a task and not yet written, and the close that waits for them: a close asked for right behind a frame would
/// otherwise overtake it, and a `host_leave` would never reach your Sylo.
#[derive(Default)]
struct Sending {
    frames: usize,
    close: Option<NSURLSessionWebSocketCloseCode>,
}

impl Sending {
    fn handed_over(&mut self) {
        self.frames += 1;
    }

    /// A frame was written, or failed: the close that waited for the last of them, if one did.
    fn written(&mut self) -> Option<NSURLSessionWebSocketCloseCode> {
        self.frames = self.frames.saturating_sub(1);
        if self.frames == 0 { self.close.take() } else { None }
    }

    /// A close is asked for. True when it goes now; otherwise it waits for the frames before it.
    fn close(&mut self, code: NSURLSessionWebSocketCloseCode) -> bool {
        if self.frames > 0 {
            self.close = Some(code);
        }
        self.frames == 0
    }
}

/// A session of its own for one attempt, which keeps nothing on disk and tells the driver what happens on its task, and whether that task
/// opened as a host's.
struct Fresh {
    session: Retained<NSURLSession>,
    opened: Arc<AtomicBool>,
}

impl Fresh {
    fn new(attempt: u64, events: &Driver) -> Self {
        let configuration = NSURLSessionConfiguration::ephemeralSessionConfiguration();
        let opened = Arc::new(AtomicBool::new(false));
        let delegate = Delegate::new(attempt, events.clone(), Arc::clone(&opened));
        let no_queue: Option<&AnyObject> = None;
        // SAFETY: +[NSURLSession sessionWithConfiguration:delegate:delegateQueue:], with a configuration, a delegate that implements the
        // session's protocols, and no queue, for which the session makes a serial one of its own. It gives a session, never nil.
        let session: Retained<NSURLSession> =
            unsafe { msg_send![NSURLSession::class(), sessionWithConfiguration: &*configuration, delegate: &*delegate, delegateQueue: no_queue] };
        Self { session, opened }
    }
}

/// The sockets the host opens to its build's edge, one at a time.
pub struct Sockets {
    url: String,
    open: Mutex<Option<Open>>,
}

impl Sockets {
    /// The sockets to the edge at `url`, which the build fixed.
    pub const fn to(url: String) -> Self {
        Self { url, open: Mutex::new(None) }
    }

    fn held(&self) -> std::sync::MutexGuard<'_, Option<Open>> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Opens the socket of `attempt`, offering `token`. An older attempt's socket, if one is still held, is let go.
    pub fn open(&self, attempt: u64, token: &str, events: &Driver) {
        let Some(url) = NSURL::URLWithString(&NSString::from_str(&self.url)) else {
            events.send(Event::Failed { attempt, failure: Failure::Unreachable });
            return;
        };
        let fresh = Fresh::new(attempt, events);
        let offered = NSArray::from_retained_slice(&[NSString::from_str(SYLO), NSString::from_str(HOST), NSString::from_str(&format!("{BEARER}{token}"))]);
        let task = fresh.session.webSocketTaskWithURL_protocols(&url, &offered);
        self.start(attempt, fresh, task, events);
    }

    /// Opens the socket of `attempt` to the runtime on this Mac through `door`: `sylo` and `sylo.host` and no token, the per-boot secret in
    /// `Sylo-Local` (the device-host spec, rule 89). An older attempt's socket, if one is still held, is let go.
    pub fn open_local(&self, attempt: u64, door: &Door, events: &Driver) {
        let Some(url) = NSURL::URLWithString(&NSString::from_str(&door.url())) else {
            events.send(Event::Failed { attempt, failure: Failure::Unreachable });
            return;
        };
        let fresh = Fresh::new(attempt, events);
        let request = NSMutableURLRequest::requestWithURL(&url);
        request.setValue_forHTTPHeaderField(Some(&NSString::from_str(door.secret())), &NSString::from_str(local::HEADER));
        // A request's protocols ride in its own header, as `webSocketTaskWithURL:protocols:` would put them.
        request.setValue_forHTTPHeaderField(Some(&NSString::from_str(&format!("{SYLO}, {HOST}"))), &NSString::from_str("Sec-WebSocket-Protocol"));
        let task = fresh.session.webSocketTaskWithRequest(&request);
        self.start(attempt, fresh, task, events);
    }

    /// Starts `task` as the socket of `attempt`, held from now on: an older attempt's socket, if one is still held, is let go.
    fn start(&self, attempt: u64, fresh: Fresh, task: Retained<NSURLSessionWebSocketTask>, events: &Driver) {
        let Fresh { session, opened } = fresh;
        // A binary message may carry a part of a file (`attach_put`, up to a data frame); a text frame is held to `MAX_FRAME_BYTES` where it is read.
        task.setMaximumMessageSize(isize::try_from(MAX_DATA_FRAME_BYTES).unwrap_or(isize::MAX));
        // The session ends with its one task, and lets go of the delegate then.
        session.finishTasksAndInvalidate();
        receive(&task, attempt, events.clone());
        task.resume();
        let older = self.held().replace(Open { attempt, task, opened, sending: Arc::default() });
        if let Some(older) = older {
            older.task.cancelWithCloseCode_reason(NORMAL, None);
        }
    }

    /// Sends `text` on the socket of `attempt`, if that is the one held and the edge took it as a host's.
    pub fn send(&self, attempt: u64, text: &str) {
        self.write(attempt, || NSURLSessionWebSocketMessage::initWithString(NSURLSessionWebSocketMessage::alloc(), &NSString::from_str(text)));
    }

    /// Sends one binary message (a data-plane part) on the socket of `attempt`, under the same rules as [`Self::send`].
    pub fn send_binary(&self, attempt: u64, bytes: &[u8]) {
        self.write(attempt, || NSURLSessionWebSocketMessage::initWithData(NSURLSessionWebSocketMessage::alloc(), &NSData::with_bytes(bytes)));
    }

    fn write(&self, attempt: u64, message: impl FnOnce() -> Retained<NSURLSessionWebSocketMessage>) {
        let (task, sending) = {
            let open = self.held();
            let Some(open) = open.as_ref().filter(|open| open.attempt == attempt && open.opened.load(Ordering::SeqCst)) else {
                return;
            };
            (open.task.clone(), Arc::clone(&open.sending))
        };
        sending.lock().unwrap_or_else(PoisonError::into_inner).handed_over();
        let message = message();
        let writing = task.clone();
        let written = RcBlock::new(move |error: *mut NSError| {
            let close = sending.lock().unwrap_or_else(PoisonError::into_inner).written();
            if !error.is_null() {
                // A frame that couldn't be sent ends the socket, so the connection learns of it as a close and sends what it kept on the next.
                writing.cancel();
            } else if let Some(code) = close {
                writing.cancelWithCloseCode_reason(code, None);
            }
        });
        // SAFETY: the block may run on any thread: it holds only the task and a counter behind a lock, both safe to use from any.
        unsafe { task.sendMessage_completionHandler(&message, &written) };
    }

    /// Closes the socket of `attempt` with `code`, if that is the one held, once the frames sent before it are written.
    pub fn close(&self, attempt: u64, code: u16) {
        let closing = {
            let mut open = self.held();
            if open.as_ref().is_some_and(|open| open.attempt == attempt) { open.take() } else { None }
        };
        let Some(open) = closing else {
            return;
        };
        let code = NSURLSessionWebSocketCloseCode(isize::try_from(code).unwrap_or(NORMAL.0));
        let now = open.sending.lock().unwrap_or_else(PoisonError::into_inner).close(code);
        if now {
            open.task.cancelWithCloseCode_reason(code, None);
        }
    }
}

// Takes the next message and asks for the one after: a WebSocket task hands over one message for each time it is asked. An error ends
// the asking, and the delegate hears how the task ended.
fn receive(task: &Retained<NSURLSessionWebSocketTask>, attempt: u64, events: Driver) {
    let again = task.clone();
    let taken = RcBlock::new(move |message: *mut NSURLSessionWebSocketMessage, _error: *mut NSError| {
        // SAFETY: the task hands over a message it keeps alive for the length of this call, or null when it has an error instead.
        let Some(message) = (unsafe { message.as_ref() }) else {
            return;
        };
        if message.r#type() == NSURLSessionWebSocketMessageType::String {
            if let Some(text) = message.string() {
                // A longer text is no frame: it is told as a text the connection refuses (`FrameTooLarge`), as a text that long always was.
                events.send(Event::Text { attempt, text: text.to_string() });
            }
        } else {
            let data = message.data().map(|data| data.to_vec()).unwrap_or_default();
            events.send(Event::Binary { attempt, bytes: data.len(), data });
        }
        receive(&again, attempt, events.clone());
    });
    // SAFETY: the block may run on any thread: it holds the task and the driver's sender, both safe to use from any.
    unsafe { task.receiveMessageWithCompletionHandler(&taken) };
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::Receiver;
    use std::sync::{Arc, OnceLock};
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    use block2::DynBlock;
    use objc2::runtime::AnyObject;
    use objc2::{ClassType, sel};
    use objc2_foundation::{
        NSError, NSString, NSURLRequest, NSURLSession, NSURLSessionConfiguration, NSURLSessionTask, NSURLSessionWebSocketCloseCode, NSURLSessionWebSocketTask,
    };

    use super::super::Wired;
    use super::super::power::{Awake, Linked};
    use super::{Delegate, Sending, Sockets, close_code};
    use crate::hands::connection::{Failure, State};
    use crate::hands::driver::{self, Driver, Event, System, Up};
    use crate::hands::exec::Listener;
    use crate::hands::link::{EdgeToken, Identity};
    use crate::hands::local::Door;
    use crate::hands::ops::Code;
    use crate::hands::wire::{HostCall, HostResult, Outcome};

    const WAIT: Duration = Duration::from_secs(20);
    /// What a server adds to the client's nonce before hashing it, in every WebSocket handshake (RFC 6455).
    const HANDSHAKE_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    const TEXT: u8 = 1;
    const BINARY: u8 = 2;
    const CLOSE: u8 = 8;

    // SHA-1 and base64, which a WebSocket's opening handshake asks of a server (RFC 6455): only the stand-in edge below uses them.
    fn sha1(bytes: &[u8]) -> [u8; 20] {
        let mut state: [u32; 5] = [0x6745_2301, 0xefcd_ab89, 0x98ba_dcfe, 0x1032_5476, 0xc3d2_e1f0];
        let mut padded = bytes.to_vec();
        padded.push(0x80);
        while padded.len() % 64 != 56 {
            padded.push(0);
        }
        padded.extend_from_slice(&(bytes.len() as u64 * 8).to_be_bytes());
        for block in padded.chunks(64) {
            let mut words = [0_u32; 80];
            for (at, word) in block.chunks(4).enumerate() {
                words[at] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
            }
            for at in 16..80 {
                words[at] = (words[at - 3] ^ words[at - 8] ^ words[at - 14] ^ words[at - 16]).rotate_left(1);
            }
            let [mut a, mut b, mut c, mut d, mut e] = state;
            for (at, word) in words.iter().enumerate() {
                let (mixed, constant) = match at {
                    0..20 => ((b & c) | (!b & d), 0x5a82_7999_u32),
                    20..40 => (b ^ c ^ d, 0x6ed9_eba1),
                    40..60 => ((b & c) | (b & d) | (c & d), 0x8f1b_bcdc),
                    _ => (b ^ c ^ d, 0xca62_c1d6),
                };
                let next = a.rotate_left(5).wrapping_add(mixed).wrapping_add(e).wrapping_add(constant).wrapping_add(*word);
                (e, d, c, b, a) = (d, c, b.rotate_left(30), a, next);
            }
            for (sum, add) in state.iter_mut().zip([a, b, c, d, e]) {
                *sum = sum.wrapping_add(add);
            }
        }
        let mut digest = [0_u8; 20];
        for (at, word) in state.iter().enumerate() {
            digest[at * 4..at * 4 + 4].copy_from_slice(&word.to_be_bytes());
        }
        digest
    }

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

    /// One connection to the stand-in edge, on this machine's own loopback.
    struct Peer {
        stream: TcpStream,
        head: String,
    }

    impl Peer {
        /// Takes the next connection and reads its request, up to the blank line.
        fn accept(listener: &TcpListener) -> Self {
            let (mut stream, _) = listener.accept().expect("the host connects");
            stream.set_read_timeout(Some(WAIT)).expect("a timeout");
            let mut head = Vec::new();
            let mut byte = [0_u8; 1];
            while !head.ends_with(b"\r\n\r\n") {
                stream.read_exact(&mut byte).expect("the request");
                head.push(byte[0]);
            }
            Self { stream, head: String::from_utf8(head).expect("a request in ASCII") }
        }

        fn header(&self, name: &str) -> Option<&str> {
            self.head.lines().filter_map(|line| line.split_once(':')).find(|(header, _)| header.eq_ignore_ascii_case(name)).map(|(_, value)| value.trim())
        }

        /// Answers the upgrade as an edge does, with the subprotocol it chose, if it names one.
        fn upgrade(&mut self, protocol: Option<&str>) {
            let nonce = self.header("sec-websocket-key").expect("the handshake's nonce");
            let accept = base64(&sha1(format!("{nonce}{HANDSHAKE_GUID}").as_bytes()));
            let chosen = protocol.map(|protocol| format!("Sec-WebSocket-Protocol: {protocol}\r\n")).unwrap_or_default();
            let answer =
                format!("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n{chosen}\r\n");
            self.stream.write_all(answer.as_bytes()).expect("the answer");
        }

        fn refuse(&mut self, status: &str) {
            let answer = format!("HTTP/1.1 {status}\r\nContent-Type: text/plain\r\nContent-Length: 2\r\nConnection: close\r\n\r\nno");
            self.stream.write_all(answer.as_bytes()).expect("the answer");
        }

        /// The next frame the host sent, its opcode and what it carries, unmasked; `None` once the host closed the connection.
        fn read(&mut self) -> Option<(u8, Vec<u8>)> {
            let mut start = [0_u8; 2];
            if let Err(error) = self.stream.read_exact(&mut start) {
                assert_eq!(error.kind(), std::io::ErrorKind::UnexpectedEof, "{error}");
                return None;
            }
            assert!(start[1] & 0x80 != 0, "a client masks its frames");
            let length = match start[1] & 0x7f {
                126 => {
                    let mut long = [0_u8; 2];
                    self.stream.read_exact(&mut long).expect("a length");
                    usize::from(u16::from_be_bytes(long))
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

        /// The next frame that isn't the system's own ping or pong, or `None` once the host closed the connection.
        fn read_message(&mut self) -> Option<(u8, Vec<u8>)> {
            loop {
                let frame = self.read();
                if !frame.as_ref().is_some_and(|(opcode, _)| *opcode == 9 || *opcode == 10) {
                    return frame;
                }
            }
        }

        fn write(&mut self, opcode: u8, payload: &[u8]) {
            let mut frame = vec![0x80 | opcode];
            match u8::try_from(payload.len()).ok().filter(|length| *length < 126) {
                Some(short) => frame.push(short),
                None => {
                    frame.push(126);
                    frame.extend_from_slice(&u16::try_from(payload.len()).expect("a short frame").to_be_bytes());
                }
            }
            frame.extend_from_slice(payload);
            self.stream.write_all(&frame).expect("a frame");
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

    // The runtime on this Mac (the device-host spec, rule 89): its own address from the door, `sylo` and `sylo.host` and no token, the
    // per-boot secret in `Sylo-Local`, no origin, and the socket taken only when the runtime answers `sylo.host`; a refusal is told as one.
    #[test]
    fn opens_the_runtimes_door_with_its_secret_and_no_token() {
        let bench = Bench::new();
        let port = bench.listener.local_addr().expect("its address").port();
        let secret = crate::hands::b64u::encode(&[7; 32]);
        let door = Door::parse(&format!(r#"{{"port":{port},"secret":"{secret}"}}"#)).expect("a door");
        bench.sockets.open_local(4, &door, &bench.driver);
        let mut peer = Peer::accept(&bench.listener);
        assert!(peer.head.starts_with("GET /host HTTP/1.1\r\n"), "{}", peer.head);
        assert_eq!(peer.header("sylo-local"), Some(secret.as_str()));
        assert_eq!(peer.header("sec-websocket-protocol"), Some("sylo, sylo.host"));
        for never in ["origin", "cookie", "authorization"] {
            assert_eq!(peer.header(never), None, "{never}");
        }
        assert!(!peer.head.contains("sylo.bearer."), "no token goes to the runtime");
        peer.upgrade(Some("sylo.host"));
        assert!(matches!(bench.next(), Event::Opened { attempt: 4 }));
        bench.sockets.send(4, r#"{"v":1,"type":"ping"}"#);
        assert_eq!(peer.read_message(), Some((TEXT, br#"{"v":1,"type":"ping"}"#.to_vec())));

        // A secret the runtime doesn't take is refused before the upgrade, with 403 and nothing else.
        bench.sockets.open_local(5, &door, &bench.driver);
        let mut refusing = Peer::accept(&bench.listener);
        refusing.refuse("403 Forbidden");
        loop {
            match bench.next() {
                Event::Failed { attempt: 5, .. } => break,
                Event::Closed { attempt: 4, .. } => {}
                _ => panic!("the refused socket of attempt 5 wasn't told"),
            }
        }
    }

    // The runtime a hosting Mac really runs, through the door its agent wrote: the per-boot secret opens a host's socket, and another is
    // refused before the upgrade. It runs only on a Mac that hosts a Sylo, asked for with `SYLO_REAL_HOME=1` (the real-machine checklist), so
    // no other run reaches a runtime someone is using; anywhere else it says so and passes.
    #[test]
    fn the_hosting_macs_runtime_takes_its_door_and_refuses_another_secret() {
        if std::env::var("SYLO_REAL_HOME").as_deref() != Ok("1") {
            eprintln!("SYLO_REAL_HOME isn't 1: the real runtime's door wasn't tried");
            return;
        }
        let found = ["im.sylo.desktop.staging", "im.sylo.desktop"]
            .into_iter()
            .filter_map(crate::home::Places::of)
            .find_map(|places| crate::hands::local::read(&places.root().join(crate::home::keeper::LOCAL_FILE)));
        let Some(door) = found else {
            eprintln!("this Mac hosts no Sylo now: the real runtime's door wasn't tried");
            return;
        };
        let bench = Bench::new();
        bench.sockets.open_local(1, &door, &bench.driver);
        assert!(matches!(bench.next(), Event::Opened { attempt: 1 }), "the runtime takes its own door");
        bench.sockets.close(1, 1000);
        let other = Door::parse(&door_text(&door, &crate::hands::b64u::encode(&[3; 32]))).expect("a door");
        bench.sockets.open_local(2, &other, &bench.driver);
        loop {
            match bench.next() {
                Event::Failed { attempt: 2, failure } => {
                    assert_eq!(failure, Failure::Refused, "refused before the upgrade");
                    break;
                }
                Event::Closed { attempt: 1, .. } => {}
                _ => panic!("another secret wasn't refused"),
            }
        }
    }

    /// A door's file text with another secret, at the same port.
    fn door_text(door: &Door, secret: &str) -> String {
        let port = door.url().trim_start_matches("ws://127.0.0.1:").trim_end_matches("/host").to_owned();
        format!(r#"{{"port":{port},"secret":"{secret}"}}"#)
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
        for never in ["cookie", "authorization"] {
            assert_eq!(peer.header(never), None, "the token rides in the offer alone");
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

        // What comes in is told in order: text as text, binary by its size alone.
        peer.write(TEXT, r#"{"v":1,"type":"pong"}"#.as_bytes());
        peer.write(BINARY, &[1, 2, 3]);
        peer.write(TEXT, long.as_bytes());
        assert!(matches!(bench.next(), Event::Text { attempt: 3, text } if text == r#"{"v":1,"type":"pong"}"#));
        assert!(matches!(bench.next(), Event::Binary { attempt: 3, bytes: 3, data } if data == [1, 2, 3]));
        assert!(matches!(bench.next(), Event::Text { attempt: 3, text } if text == long));

        // A close frame's code is told as it came: 1008 is how your Sylo refuses a host.
        peer.write(CLOSE, &1008_u16.to_be_bytes());
        assert!(matches!(bench.next(), Event::Closed { attempt: 3, code: 1008 }));
        assert!(bench.events.recv_timeout(Duration::from_millis(300)).is_err(), "told once");
    }

    #[test]
    fn a_refused_upgrade_is_told_apart_from_an_edge_out_of_reach() {
        let bench = Bench::new();
        let answers = [
            ("401 Unauthorized", Failure::Refused),
            ("403 Forbidden", Failure::Refused),
            ("426 Upgrade Required", Failure::Unavailable),
            ("429 Too Many Requests", Failure::Unavailable),
            ("503 Service Unavailable", Failure::Unavailable),
        ];
        for (attempt, (status, expected)) in (1..).zip(answers) {
            bench.sockets.open(attempt, "a-token", &bench.driver);
            Peer::accept(&bench.listener).refuse(status);
            assert!(matches!(bench.next(), Event::Failed { attempt: failed, failure } if failed == attempt && failure == expected), "{status}");
        }
        // Nothing listens there any more.
        let Bench { listener, sockets, driver, events } = bench;
        drop(listener);
        sockets.open(9, "a-token", &driver);
        assert!(matches!(events.recv_timeout(WAIT), Ok(Event::Failed { attempt: 9, failure: Failure::Unreachable })));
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
            let answer = format!("HTTP/1.1 {status}\r\nLocation: http://127.0.0.1:{port}/connect\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            peer.stream.write_all(answer.as_bytes()).expect("the answer");
            let started = Instant::now();
            while started.elapsed() < Duration::from_secs(2) {
                assert!(elsewhere.accept().is_err(), "{status}: the host connected where the answer pointed");
                std::thread::sleep(Duration::from_millis(20));
            }
            assert!(matches!(bench.next(), Event::Failed { attempt: failed, .. } if failed == attempt), "{status}");
        }
        assert!(bench.events.recv_timeout(Duration::from_millis(300)).is_err(), "told once each");
    }

    #[test]
    fn an_answer_other_than_sylo_host_opens_nothing() {
        let bench = Bench::new();
        for (attempt, protocol) in [(1, Some("sylo")), (2, None)] {
            bench.sockets.open(attempt, "a-token", &bench.driver);
            let mut peer = Peer::accept(&bench.listener);
            peer.upgrade(protocol);
            assert!(matches!(bench.next(), Event::Failed { attempt: failed, .. } if failed == attempt), "{protocol:?}");
            // Nothing is said on such a socket, though it was sent before the answer came.
            bench.sockets.send(attempt, "hello");
            let said = peer.read_message().is_some_and(|(opcode, _)| opcode != CLOSE);
            assert!(!said, "{protocol:?}");
        }
        assert!(bench.events.recv_timeout(Duration::from_millis(300)).is_err(), "and no socket is said to have opened");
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
        assert_eq!(peer.read_message(), None);
        // A newer attempt lets an older socket go.
        let mut older = bench.settled(3);
        let _newer = bench.opened(4);
        assert_eq!(older.read_message(), Some((CLOSE, 1000_u16.to_be_bytes().to_vec())));
    }

    #[test]
    fn a_close_waits_for_the_frames_handed_over_before_it() {
        let (leaving, going_away) = (NSURLSessionWebSocketCloseCode(1000), NSURLSessionWebSocketCloseCode(1001));
        let mut sending = Sending::default();
        assert!(sending.close(leaving), "with nothing on its way, a close goes at once");
        assert_eq!(sending.written(), None);
        let mut sending = Sending::default();
        sending.handed_over();
        sending.handed_over();
        assert!(!sending.close(going_away), "two frames are on their way: the close waits");
        assert_eq!(sending.written(), None, "one written, one to go");
        assert_eq!(sending.written(), Some(going_away), "the last one written: now the close");
        assert_eq!(sending.written(), None, "and only once");
    }

    // Unlinking says host_leave and closes at once: the frame must be written before the close is, however soon the close is asked for.
    #[test]
    fn a_close_never_overtakes_the_frames_sent_before_it() {
        let bench = Bench::new();
        for attempt in 1..=20 {
            let mut peer = bench.opened(attempt);
            bench.sockets.send(attempt, r#"{"v":1,"type":"host_leave"}"#);
            bench.sockets.send(attempt, "and one more");
            bench.sockets.close(attempt, 1000);
            assert_eq!(peer.read_message(), Some((TEXT, br#"{"v":1,"type":"host_leave"}"#.to_vec())), "attempt {attempt}");
            assert_eq!(peer.read_message(), Some((TEXT, b"and one more".to_vec())), "attempt {attempt}");
            let then = peer.read_message();
            assert!(then.is_none_or(|(opcode, _)| opcode == CLOSE), "attempt {attempt}: nothing but the close follows");
        }
    }

    #[test]
    fn close_codes_outside_the_protocols_count_as_none() {
        assert_eq!(close_code(NSURLSessionWebSocketCloseCode(1000)), 1000);
        assert_eq!(close_code(NSURLSessionWebSocketCloseCode(1008)), 1008);
        assert_eq!(close_code(NSURLSessionWebSocketCloseCode(4999)), 4999);
        for none in [0, -1, 999, 5000, 65_536 + 1008, isize::MAX] {
            assert_eq!(close_code(NSURLSessionWebSocketCloseCode(none)), 1006, "{none}");
        }
    }

    // The one message this module sends by hand, checked against what Foundation declares for it, and the delegate's methods, which the
    // session calls by these selectors.
    #[test]
    fn messages_sent_by_hand_are_as_foundation_declares_them() {
        let session = sel!(sessionWithConfiguration:delegate:delegateQueue:);
        NSURLSession::class()
            .metaclass()
            .verify_sel::<(&NSURLSessionConfiguration, *mut AnyObject, *mut AnyObject), *mut AnyObject>(session)
            .expect("NSURLSession's maker");
        Delegate::class()
            .verify_sel::<(&NSURLSession, &NSURLSessionTask, *mut NSError), ()>(sel!(URLSession:task:didCompleteWithError:))
            .expect("the task's end");
        Delegate::class()
            .verify_sel::<(&NSURLSession, &NSURLSessionTask, *mut AnyObject, &NSURLRequest, &DynBlock<dyn Fn(*mut NSURLRequest)>), ()>(sel!(
                URLSession:task:willPerformHTTPRedirection:newRequest:completionHandler:
            ))
            .expect("the answer that points elsewhere");
        Delegate::class()
            .verify_sel::<(&NSURLSession, &NSURLSessionWebSocketTask, *mut NSString), ()>(sel!(URLSession:webSocketTask:didOpenWithProtocol:))
            .expect("the socket's opening");
        Delegate::class()
            .verify_sel::<(&NSURLSession, &NSURLSessionWebSocketTask, NSURLSessionWebSocketCloseCode, *mut AnyObject), ()>(
                sel!(URLSession:webSocketTask:didCloseWithCode:reason:),
            )
            .expect("the socket's close");
    }

    /// The host on its own, for the check below: it runs no call, and remembers a pause and a refusal.
    #[derive(Default)]
    struct Lone {
        paused: AtomicBool,
        forgotten: AtomicBool,
        results: OnceLock<Driver>,
    }

    impl Up for Lone {
        fn call(self: Arc<Self>, call: HostCall, _: u64) {
            if let Some(results) = self.results.get() {
                results.result(HostResult::ended(&call.call_id, Outcome::Refused, Code::Unsupported.name(), None));
            }
        }

        fn cancel(&self, _: &str) {}

        fn pause(&self) {
            self.paused.store(true, Ordering::SeqCst);
            if let Some(results) = self.results.get() {
                results.status();
            }
        }

        fn paused(&self) -> bool {
            self.paused.load(Ordering::SeqCst)
        }

        fn ops(&self) -> Vec<&'static str> {
            vec!["status"]
        }

        fn now(&self) -> u64 {
            SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX))
        }

        fn forget(&self, _: &str) {
            self.forgotten.store(true, Ordering::SeqCst);
        }

        fn moved(&self) {}
    }

    fn until(what: &str, mut holds: impl FnMut() -> bool) {
        let started = Instant::now();
        while !holds() {
            assert!(started.elapsed() < Duration::from_secs(60), "waited too long for {what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// The whole of the host's connection against a real edge on this machine, with no window and no person: the driver, the connection's
    /// state machine and this socket. Never run by CI. Start a local edge that takes a dev token, then run, with the token in the
    /// environment and never on the command line:
    ///
    /// `SYLO_LIVE_EDGE_URL=ws://127.0.0.1:8787/connect SYLO_LIVE_DEV_TOKEN=... cargo test --release --lib live_against_a_local_edge -- --ignored`
    ///
    /// With `SYLO_LIVE_PEER=1` it also waits for another connection of the same dev user to send `pause_host` for this host.
    #[test]
    #[ignore = "needs a local edge and a dev token: see the test's own words"]
    fn live_against_a_local_edge() {
        let (Ok(url), Ok(token)) = (std::env::var("SYLO_LIVE_EDGE_URL"), std::env::var("SYLO_LIVE_DEV_TOKEN")) else {
            panic!("set SYLO_LIVE_EDGE_URL and SYLO_LIVE_DEV_TOKEN");
        };
        let edge = crate::hands::edge::parse(&url).filter(|edge| edge.env() == "local").expect("an edge on this machine");
        let wired = Arc::new(Wired { sockets: Sockets::to(String::from(edge.url())), awake: Awake::default(), linked: Linked::default(), door: None });
        let mut random = [0_u8; 56];
        assert!(wired.random(&mut random));
        let (seed, random) = random.split_at(8);
        let identity = Identity::from_random(random.try_into().expect("48 bytes")).expect("an identity");
        let lone = Arc::new(Lone::default());
        let system: Arc<dyn System> = wired;
        let running = driver::start(&lone, system, u64::from_le_bytes(seed.try_into().expect("8 bytes"))).expect("a driver");
        let driver = running.driver().clone();
        assert!(lone.results.set(driver.clone()).is_ok());
        let fresh = || EdgeToken::unchecked(&token, lone.now() + 600_000);
        let state = || driver.shown().state;

        // hello, welcome and host_hello, as your Sylo's own edge takes them: the host is linked on first use, and stays connected.
        driver.send(Event::Linked { identity: identity.clone(), token: Some(fresh()) });
        until("the edge takes its host_hello", || state() == State::Online);
        std::thread::sleep(Duration::from_secs(3));
        assert_eq!(state(), State::Online, "a host your Sylo refused would be closed by now");
        assert!(!lone.forgotten.load(Ordering::SeqCst));
        if std::env::var("SYLO_LIVE_PEER").is_ok() {
            until("another connection's pause_host", || lone.paused());
        } else {
            lone.pause();
        }
        std::thread::sleep(Duration::from_secs(1));
        assert_eq!(state(), State::Online, "its host_status was taken");

        // It leaves, and your Sylo then refuses that host for good: linked again as the same host, it is turned away and forgets the link.
        driver.send(Event::Unlinked);
        until("it left", || state() == State::NotLinked);
        std::thread::sleep(Duration::from_millis(500));
        driver.send(Event::Linked { identity, token: Some(fresh()) });
        until("your Sylo refuses the host that left", || lone.forgotten.load(Ordering::SeqCst));
        assert_eq!(state(), State::NotLinked);
    }
}
