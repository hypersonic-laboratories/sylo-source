//! The host's socket to your Sylo's edge on a PC: WinHTTP's own WebSocket, as NSURLSession's is on a Mac (`macos/socket.rs`). A session of its own for
//! each attempt that keeps nothing and ends with it: no cookies, no credentials offered for a login asked for, through the system's proxy settings, its
//! TLS and its certificate store. It offers `sylo`, `sylo.host` and the token as a third subprotocol, the one place a WebSocket lets a client put one,
//! and takes the socket only when the edge answers 101 with `sylo.host`. An answer that points elsewhere is never followed, so the token goes to the
//! build's address and nowhere an answer points. Plain `ws://` goes only to this machine's loopback address, for a local build's edge. Everything that
//! happens on it is told to the driver, on whose thread the connection decides; nothing here reads a frame.
//!
//! Each attempt has two threads of its own. One opens the socket and then receives, as WinHTTP's receive blocks and takes one at a time; the other
//! writes what was handed over, in order, with a close last, so a close never overtakes a frame sent before it and the driver's thread never waits on
//! the network. The host's close is `WinHttpWebSocketClose` on the writing thread, which cancels the receive waiting on the other (measured: it ends at
//! once with `ERROR_WINHTTP_OPERATION_CANCELLED`) and waits for the edge's answer, up to WinHTTP's own close timeout, so neither thread outlives a socket
//! the edge stopped answering by more than that. WinHTTP's receive timeout doesn't reach a WebSocket's receive (measured too), so that close, which the
//! connection makes of a socket that answers no ping, is what bounds it, with WinHTTP's own keepalive under the frames. A send blocked on a full TCP
//! buffer holds the close behind it: those two threads then last until the system's TCP gives up on the dead connection, while the next attempt
//! opens beside them (no WinHTTP call cancels a synchronous send from another thread).
//!
//! Where the person's Sylo lives on this PC, the socket goes to the runtime's loopback door instead (the device-host spec, rule 89): `sylo` and
//! `sylo.host` and no token, no `Origin`, and the per-boot secret in `Sylo-Local`, sent only to the runtime the home's background process started
//! (`Runtime`). Nothing is sent while the TCP table names anyone else listening at the door's address, or not the runtime; and the secret is added to
//! the request only in WinHTTP's callback for it, once TCP has connected and before the request is written, when the table names the runtime at the
//! other end of that very connection; on any other the callback stops the request before a byte of it is written (`Gate`). Measured on Windows 11: in a
//! synchronous session that callback comes on the thread that sends, inside `WinHttpSendRequest`; the connection's addresses are known there and not
//! before; a header added there goes out with the request; and the request closed there sends nothing. A WinHTTP that wrote the request before its
//! callback would send it without the secret, which the runtime refuses: it fails closed.
//!
//! Every call below is the `windows` crate's binding of the WinHTTP function of that name, with the arguments its declaration takes.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::net::{Ipv4Addr, SocketAddrV4};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use windows::Win32::Networking::WinHttp::{
    ERROR_WINHTTP_HEADER_NOT_FOUND, WINHTTP_ACCESS_TYPE, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_ACCESS_TYPE_NO_PROXY, WINHTTP_ADDREQ_FLAG_ADD,
    WINHTTP_ADDREQ_FLAG_REPLACE, WINHTTP_AUTOLOGON_SECURITY_LEVEL_HIGH, WINHTTP_CALLBACK_STATUS_SENDING_REQUEST, WINHTTP_CONNECTION_INFO,
    WINHTTP_DISABLE_AUTHENTICATION, WINHTTP_DISABLE_COOKIES, WINHTTP_FLAG_SECURE, WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2, WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3,
    WINHTTP_OPEN_REQUEST_FLAGS, WINHTTP_OPTION_AUTOLOGON_POLICY, WINHTTP_OPTION_CONNECTION_INFO, WINHTTP_OPTION_DISABLE_FEATURE,
    WINHTTP_OPTION_REDIRECT_POLICY, WINHTTP_OPTION_REDIRECT_POLICY_NEVER, WINHTTP_OPTION_SECURE_PROTOCOLS, WINHTTP_OPTION_UPGRADE_TO_WEB_SOCKET,
    WINHTTP_OPTION_WEB_SOCKET_KEEPALIVE_INTERVAL, WINHTTP_QUERY_CUSTOM, WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_QUERY_STATUS_CODE,
    WINHTTP_WEB_SOCKET_BINARY_FRAGMENT_BUFFER_TYPE, WINHTTP_WEB_SOCKET_BINARY_MESSAGE_BUFFER_TYPE, WINHTTP_WEB_SOCKET_BUFFER_TYPE,
    WINHTTP_WEB_SOCKET_CLOSE_BUFFER_TYPE, WINHTTP_WEB_SOCKET_MAX_CLOSE_REASON_LENGTH, WINHTTP_WEB_SOCKET_UTF8_FRAGMENT_BUFFER_TYPE,
    WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE, WinHttpAddRequestHeaders, WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest,
    WinHttpQueryHeaders, WinHttpQueryOption, WinHttpReceiveResponse, WinHttpSendRequest, WinHttpSetOption, WinHttpSetStatusCallback, WinHttpSetTimeouts,
    WinHttpWebSocketClose, WinHttpWebSocketCompleteUpgrade, WinHttpWebSocketQueryCloseStatus, WinHttpWebSocketReceive, WinHttpWebSocketSend,
    WinHttpWebSocketShutdown,
};
use windows::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN, SOCKADDR_STORAGE};
use windows::core::{HSTRING, PCWSTR, w};

use super::super::connection::{Failure, OPEN_WITHIN_MS, PING_EVERY_MS};
use super::super::driver::{Driver, Event};
use super::super::local::{self, Door};
use super::super::log;
use super::super::wire::MAX_FRAME_BYTES;

/// What every connection to your Sylo offers, and what a host's offers beside it.
const SYLO: &str = "sylo";
const HOST: &str = "sylo.host";
const BEARER: &str = "sylo.bearer.";
/// The header a WebSocket's subprotocols ride in.
const PROTOCOLS: &str = "Sec-WebSocket-Protocol";
/// The close code of a socket that ended with no close frame.
const NO_CLOSE_FRAME: u16 = 1006;
/// The codes the host itself closes with: a socket it holds no longer, an answer that isn't an edge's or a frame out of order, text that isn't UTF-8,
/// and a message past the largest frame.
const NORMAL: u16 = 1000;
const PROTOCOL_ERROR: u16 = 1002;
const NOT_TEXT: u16 = 1007;
const TOO_BIG: u16 = 1009;
/// How long each step of opening may take: as long as the connection waits for the socket to open (`OPEN_WITHIN_MS`).
const OPEN_WITHIN: Duration = Duration::from_millis(OPEN_WITHIN_MS);
/// WinHTTP's own keepalive under the frames, at the ping's interval (also WinHTTP's default; it takes nothing under 15 seconds).
const KEEPALIVE_MS: u32 = PING_EVERY_MS as u32;
/// What one receive reads at most; a message comes in as many as it takes.
const READ_CHUNK: usize = 16 * 1024;

/// Where a socket goes: TLS or not, the host, the port and the path, as the build's address gave them.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Target {
    secure: bool,
    host: String,
    port: u16,
    path: String,
}

/// The address as a target: `wss://` to a host named by letters, digits, dots and dashes, or `ws://` to this machine's IPv4 loopback alone, as a
/// local build's edge is; an optional port and a path. Anything else names no target: no user, query or fragment, no space or control character.
fn target_of(url: &str) -> Option<Target> {
    if !url.bytes().all(|byte| byte.is_ascii_graphic()) || url.contains(['#', '?', '@']) {
        return None;
    }
    let (secure, rest, default_port) = match (url.strip_prefix("wss://"), url.strip_prefix("ws://")) {
        (Some(rest), _) => (true, rest, 443),
        (_, Some(rest)) => (false, rest, 80),
        _ => return None,
    };
    let (authority, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
    let (host, port) = match authority.split_once(':') {
        Some((host, port)) => (host, port.parse::<u16>().ok().filter(|port| *port != 0)?),
        None => (authority, default_port),
    };
    if host.is_empty() || !host.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-')) {
        return None;
    }
    // Without TLS only this machine, by its address: a name could be made to point elsewhere, and the token rides in the request.
    if !secure && !host.parse::<Ipv4Addr>().is_ok_and(|address| address.is_loopback()) {
        return None;
    }
    let path = if path.is_empty() { String::from("/") } else { String::from(path) };
    Some(Target { secure, host: String::from(host), port, path })
}

/// The subprotocols a host's socket to the edge offers: `sylo`, `sylo.host` and the token as `sylo.bearer.<token>`. None for a token that isn't plain
/// base64url and dots, as an edge's is, which a subprotocol couldn't carry as it is.
fn offer(token: &str) -> Option<String> {
    let plain = !token.is_empty() && token.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'));
    plain.then(|| format!("{SYLO}, {HOST}, {BEARER}{token}"))
}

/// What the answer to the upgrade was.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Answered {
    /// 101, with `sylo.host` the subprotocol chosen: an edge that takes hosts.
    Host,
    /// An answer other than 101, as an edge gives a token that is stale or revoked, and a redirect, which is never followed.
    Refused,
    /// 101 with another subprotocol, or none: nothing is said on it.
    NotAHost,
}

fn answered(status: u16, protocol: Option<&str>) -> Answered {
    match (status, protocol) {
        (101, Some(HOST)) => Answered::Host,
        (101, _) => Answered::NotAHost,
        _ => Answered::Refused,
    }
}

/// A close frame's code, as the protocol counts them. Anything else is 1006.
fn close_code(code: u16) -> u16 {
    if (1000..5000).contains(&code) { code } else { NO_CLOSE_FRAME }
}

/// A WinHTTP handle, closed when dropped.
struct Internet(*mut c_void);

// SAFETY: WinHTTP's handles may be used from any thread. A socket's is shared by its attempt's two threads, which keep the API's own rule for it:
// one send at a time (the writer's) and one receive at a time (the receiver's).
unsafe impl Send for Internet {}
// SAFETY: as above; no method here takes `&mut`, and the handle is closed only by the drop, once no thread holds it.
unsafe impl Sync for Internet {}

impl Internet {
    fn of(handle: *mut c_void) -> Result<Self, Failure> {
        if handle.is_null() { Err(Failure::Unreachable) } else { Ok(Self(handle)) }
    }

    /// Sets a 32-bit option.
    fn set(&self, option: u32, value: u32) -> Result<(), Failure> {
        // SAFETY: a live handle and the four bytes the option reads, which the call copies.
        unsafe { WinHttpSetOption(Some(self.0.cast_const()), option, Some(&value.to_ne_bytes())) }.map_err(|_| Failure::Unreachable)
    }
}

impl Drop for Internet {
    fn drop(&mut self) {
        // SAFETY: a handle a WinHTTP call gave, closed once, here, when nothing else holds it.
        let _ = unsafe { WinHttpCloseHandle(self.0) };
    }
}

/// The socket, with the connection and the session it was made in, which stay open until it closes (as WinHTTP's own WebSocket sample keeps them).
/// The fields drop in this order: the socket first.
struct Upgraded {
    socket: Internet,
    _connection: Internet,
    _session: Internet,
}

impl Upgraded {
    /// Sends the close frame with `code`, and stops there: for a socket nothing receives on, which the drop then closes.
    fn shut(&self, code: u16) {
        // SAFETY: a live socket and no reason.
        let _ = unsafe { WinHttpWebSocketShutdown(self.socket.0, code, None, 0) };
    }

    /// Closes the socket with `code`: the close frame, the receive waiting on the other thread cancelled, and the edge's answer waited for up to
    /// WinHTTP's close timeout. The edge's code, once it answered.
    fn close(&self, code: u16) -> Option<u16> {
        // SAFETY: a live socket and no reason; the receive it cancels is the receiving thread's, which then reads nothing more of it.
        let closed = unsafe { WinHttpWebSocketClose(self.socket.0, code, None, 0) };
        (closed == 0).then(|| close_status(self))
    }
}

/// The one process a socket to the runtime's door may reach: the runtime the home's background process started on this PC, as the TCP table names it.
pub trait Runtime: Send + Sync {
    /// Whether it listens at `at` and nobody else does.
    fn listens_alone(&self, at: SocketAddrV4) -> bool;
    /// Whether it holds the other end, at `far`, of the connection from `near`.
    fn holds(&self, far: SocketAddrV4, near: SocketAddrV4) -> bool;
}

/// What a socket to the runtime's door holds back until its connection is checked: who must be at the other end, and the `Sylo-Local` header's line,
/// beside its name alone, which takes it off again.
struct Local {
    runtime: Box<dyn Runtime>,
    line: Vec<u16>,
    cleared: Vec<u16>,
}

impl Local {
    fn of(runtime: Box<dyn Runtime>, door: &Door) -> Option<Self> {
        let cleared = format!("{}:", local::HEADER).encode_utf16().collect();
        Some(Self { runtime, line: header_line(local::HEADER, door.secret())?, cleared })
    }
}

/// What opening a socket asks for: where, the headers its request carries beyond those of the upgrade itself (the subprotocols), and, for the runtime's
/// door, the secret that goes out only on a connection the runtime holds.
struct Asked {
    target: Target,
    headers: Vec<(&'static str, String)>,
    local: Option<Local>,
}

/// The target's address, for a target named by an IPv4 address, as the runtime's door is.
fn address_of(target: &Target) -> Option<SocketAddrV4> {
    Some(SocketAddrV4::new(target.host.parse().ok()?, target.port))
}

/// The two ends of the connection under `request`, this one's and the other's: none before TCP has connected, or for anything but IPv4.
fn ends_of(request: *mut c_void) -> Option<(SocketAddrV4, SocketAddrV4)> {
    let mut info = WINHTTP_CONNECTION_INFO { cbSize: size_of::<WINHTTP_CONNECTION_INFO>() as u32, ..Default::default() };
    let mut length = size_of::<WINHTTP_CONNECTION_INFO>() as u32;
    // SAFETY: a live request and room for the structure this option writes, of the length given.
    unsafe { WinHttpQueryOption(request, WINHTTP_OPTION_CONNECTION_INFO, Some((&raw mut info).cast::<c_void>()), &raw mut length) }.ok()?;
    let end = |address: &SOCKADDR_STORAGE| {
        (address.ss_family == AF_INET).then(|| {
            // SAFETY: an address of the IPv4 family, which the storage holds as a SOCKADDR_IN at its start, at a larger alignment than that needs.
            let address = unsafe { *(&raw const *address).cast::<SOCKADDR_IN>() };
            // SAFETY: every member of the union is the same four bytes, in network order.
            SocketAddrV4::new(Ipv4Addr::from(unsafe { address.sin_addr.S_un.S_addr }.to_ne_bytes()), u16::from_be(address.sin_port))
        })
    };
    Some((end(&info.LocalAddress)?, end(&info.RemoteAddress)?))
}

/// The gate of a request to the runtime's door at `target`: none, and nothing sent at all, unless the runtime alone listens there now.
fn gated<'a>(local: &'a Local, target: &Target) -> Result<Gate<'a>, Failure> {
    let at = address_of(target).ok_or(Failure::Unreachable)?;
    if !local.runtime.listens_alone(at) {
        log::event("hands.local", &[("listening", 0)]);
        return Err(Failure::Unreachable);
    }
    Ok(Gate { local, at, passed: AtomicBool::new(false), refused: AtomicBool::new(false), stopped: AtomicBool::new(false) })
}

/// The request to the runtime's door, as WinHTTP's callback reaches it while the request is sent.
///
/// The window that remains: none for the secret, which goes out only on a connection the TCP table names the runtime at the other end of, checked after
/// TCP connected and before the request is written, while the runtime's handle is held so its number can't pass to another process. A program that began
/// listening at the door's address between the look before the upgrade and the connection gets a connection and not a byte: the callback stops the
/// request there, and the attempt ends unreachable. And the table names the process that made a socket, so one the runtime itself handed to another
/// process would pass: that is the runtime's own doing, under the person's own user.
struct Gate<'a> {
    local: &'a Local,
    at: SocketAddrV4,
    /// Set once the secret was added for a connection the runtime holds.
    passed: AtomicBool,
    /// Set for good by a connection it didn't hold, or a header that couldn't be set: that attempt ends unreachable, whatever comes back.
    refused: AtomicBool,
    /// Set once the callback closed the request's handle itself, which then must be neither used nor closed again.
    stopped: AtomicBool,
}

impl Gate<'_> {
    /// Before each time the request is written: the secret on a connection to the door's address that the runtime holds, and on any other nothing at all.
    fn sending(&self, request: *mut c_void) {
        let held = ends_of(request).is_some_and(|(near, far)| far == self.at && self.local.runtime.holds(far, near));
        // SAFETY: the live request this callback was called for, and the header's text, which the call copies.
        if held && unsafe { WinHttpAddRequestHeaders(request, &self.local.line, WINHTTP_ADDREQ_FLAG_ADD | WINHTTP_ADDREQ_FLAG_REPLACE) }.is_ok() {
            self.passed.store(true, Ordering::SeqCst);
            return;
        }
        self.refused.store(true, Ordering::SeqCst);
        // Closing the request here stops it before a byte of it is written (measured: the send ends `ERROR_WINHTTP_OPERATION_CANCELLED` and the other end
        // reads nothing, where closing its connection or shortening its timeouts here still let it go out whole).
        // SAFETY: the live request this callback was called for, closed once, here: `upgrade` sees `stopped` and forgets its own hold on the handle.
        if unsafe { WinHttpCloseHandle(request) }.is_ok() {
            self.stopped.store(true, Ordering::SeqCst);
            return;
        }
        // A request that couldn't be stopped goes without the secret: the name with no value takes the header off, as WinHTTP removes one whose value is empty.
        // SAFETY: as above, on a request still open.
        let _ = unsafe { WinHttpAddRequestHeaders(request, &self.local.cleared, WINHTTP_ADDREQ_FLAG_REPLACE) };
    }

    fn passed(&self) -> bool {
        self.passed.load(Ordering::SeqCst) && !self.refused.load(Ordering::SeqCst)
    }

    fn stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }
}

/// WinHTTP's callback for the request to the runtime's door, called before the request is written. Nothing here may unwind: it is called from C.
unsafe extern "system" fn sending(request: *mut c_void, context: usize, status: u32, _: *mut c_void, _: u32) {
    if status != WINHTTP_CALLBACK_STATUS_SENDING_REQUEST || context == 0 {
        return;
    }
    // SAFETY: the context is the `Gate` `upgrade` sent the request with, which outlives every call of this: they come inside `WinHttpSendRequest`,
    // `upgrade` takes the callback off the request before it returns, and the gate is made before the request, so it is let go after it too.
    let gate = unsafe { &*(context as *const Gate<'_>) };
    gate.sending(request);
}

/// One header as `WinHttpAddRequestHeaders` takes it, or none for a value holding a control character, which would start another header.
fn header_line(name: &str, value: &str) -> Option<Vec<u16>> {
    value.bytes().all(|byte| byte.is_ascii_graphic() || byte == b' ').then(|| format!("{name}: {value}").encode_utf16().collect())
}

/// The status of the request's answer.
fn status_of(request: &Internet) -> Option<u16> {
    let (mut value, mut length) = (0_u32, size_of::<u32>() as u32);
    // SAFETY: a live request whose answer has arrived, and room for the 32-bit number the flag asks for.
    unsafe {
        WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            PCWSTR::null(),
            Some((&raw mut value).cast::<c_void>()),
            &raw mut length,
            std::ptr::null_mut(),
        )
    }
    .ok()?;
    u16::try_from(value).ok()
}

/// The answer's header `name`, when it has one that reads as text.
fn header(request: &Internet, name: &str) -> Option<String> {
    let wanted = HSTRING::from(name);
    let mut length = 0_u32;
    // SAFETY: a live request whose answer has arrived and the header's name; with no buffer this only asks how many bytes it takes.
    let asked = unsafe { WinHttpQueryHeaders(request.0, WINHTTP_QUERY_CUSTOM, &wanted, None, &raw mut length, std::ptr::null_mut()) };
    if asked.is_err_and(|error| error.code().0 & 0xFFFF == ERROR_WINHTTP_HEADER_NOT_FOUND.cast_signed()) {
        return None;
    }
    let mut buffer = vec![0_u16; usize::try_from(length).ok()?.div_ceil(2)];
    // SAFETY: the same, with a buffer of the `length` bytes it asked for.
    unsafe { WinHttpQueryHeaders(request.0, WINHTTP_QUERY_CUSTOM, &wanted, Some(buffer.as_mut_ptr().cast::<c_void>()), &raw mut length, std::ptr::null_mut()) }
        .ok()?;
    buffer.truncate(usize::try_from(length).ok()? / 2);
    String::from_utf16(&buffer).ok()
}

fn milliseconds(time: Duration) -> i32 {
    i32::try_from(time.as_millis()).unwrap_or(i32::MAX)
}

/// Opens the socket `asked` names and waits for the upgrade's answer, every step within `OPEN_WITHIN`: the socket, once the edge took it as a
/// host's. A socket that opened as no edge's is closed again here, and what the attempt came to is the error.
fn upgrade(asked: &Asked) -> Result<Upgraded, Failure> {
    let target = &asked.target;
    let lines: Vec<Vec<u16>> = asked.headers.iter().map(|(name, value)| header_line(name, value)).collect::<Option<_>>().ok_or(Failure::Refused)?;
    // Made before the request, so it is let go after it: WinHTTP's callback may read it as long as the request lives.
    let gate = match &asked.local {
        Some(local) => Some(gated(local, target)?),
        None => None,
    };
    // Plain `ws://` reaches this on the loopback address alone, which no proxy carries.
    let access: WINHTTP_ACCESS_TYPE = if target.secure { WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY } else { WINHTTP_ACCESS_TYPE_NO_PROXY };
    // SAFETY: no user agent, so none is sent; no proxy name or bypass list, as `access` takes neither; a synchronous session.
    let session = Internet::of(unsafe { WinHttpOpen(PCWSTR::null(), access, PCWSTR::null(), PCWSTR::null(), 0) })?;
    session.set(WINHTTP_OPTION_SECURE_PROTOCOLS, WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2 | WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3)?;
    let step = milliseconds(OPEN_WITHIN);
    // SAFETY: a live session and four times, which each step of the request takes from it.
    unsafe { WinHttpSetTimeouts(session.0, step, step, step, step) }.map_err(|_| Failure::Unreachable)?;
    // SAFETY: a live session, the host's name and its port; the name is copied.
    let connection = Internet::of(unsafe { WinHttpConnect(session.0, &HSTRING::from(target.host.as_str()), target.port, 0) })?;
    let secure = if target.secure { WINHTTP_FLAG_SECURE } else { WINHTTP_OPEN_REQUEST_FLAGS(0) };
    // SAFETY: a live connection, the method and path (both copied), HTTP/1.1 by default, no referrer and no accept list.
    let request = Internet::of(unsafe {
        WinHttpOpenRequest(connection.0, w!("GET"), &HSTRING::from(target.path.as_str()), PCWSTR::null(), PCWSTR::null(), std::ptr::null(), secure)
    })?;
    // The token rides in the request: a redirect comes back as the answer, and is refused, rather than taking it where the answer points.
    request.set(WINHTTP_OPTION_REDIRECT_POLICY, WINHTTP_OPTION_REDIRECT_POLICY_NEVER)?;
    // No cookie kept or sent, and a login asked for comes back as the answer: the person's Windows credentials are never offered to anyone.
    request.set(WINHTTP_OPTION_DISABLE_FEATURE, WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION)?;
    request.set(WINHTTP_OPTION_AUTOLOGON_POLICY, WINHTTP_AUTOLOGON_SECURITY_LEVEL_HIGH)?;
    // SAFETY: a live request, and an option that takes no value.
    unsafe { WinHttpSetOption(Some(request.0.cast_const()), WINHTTP_OPTION_UPGRADE_TO_WEB_SOCKET, None) }.map_err(|_| Failure::Unreachable)?;
    for line in &lines {
        // SAFETY: a live request and the header's text, which the call copies.
        unsafe { WinHttpAddRequestHeaders(request.0, line, WINHTTP_ADDREQ_FLAG_ADD | WINHTTP_ADDREQ_FLAG_REPLACE) }.map_err(|_| Failure::Unreachable)?;
    }
    let context = match &gate {
        Some(gate) => {
            // SAFETY: a live request and a callback that lives as long as the program; it is taken off again below, before the gate goes.
            let previous = unsafe { WinHttpSetStatusCallback(request.0, Some(sending), WINHTTP_CALLBACK_STATUS_SENDING_REQUEST, 0) };
            // WINHTTP_INVALID_STATUS_CALLBACK, all ones, says it wasn't set: then the secret would never be added, and nothing is sent.
            if previous.is_some_and(|previous| previous as usize == usize::MAX) {
                return Err(Failure::Unreachable);
            }
            (&raw const *gate) as usize
        }
        None => 0,
    };
    // SAFETY: a live request with no body; this call returns once it is sent. The context is the gate, or nothing for the edge.
    let sent = unsafe { WinHttpSendRequest(request.0, None, None, 0, 0, context) }.map_err(|_| Failure::Unreachable);
    if gate.as_ref().is_some_and(Gate::stopped) {
        // The callback closed the request on a connection the runtime didn't hold: its handle is gone, a number WinHTTP may give another handle, so it is
        // neither used nor closed again here.
        std::mem::forget(request);
        log::event("hands.local", &[("held", 0)]);
        return Err(Failure::Unreachable);
    }
    // SAFETY: a live request whose send finished; the second argument is reserved.
    let received = sent.and_then(|()| unsafe { WinHttpReceiveResponse(request.0, std::ptr::null_mut()) }.map_err(|_| Failure::Unreachable));
    if let Some(gate) = &gate {
        // SAFETY: a live request; no callback from here on, so the socket made from it inherits none.
        let _ = unsafe { WinHttpSetStatusCallback(request.0, None, 0, 0) };
        // What came back on a connection the runtime didn't hold is nobody's to believe: the attempt is an unreachable door's.
        if received.is_ok() && !gate.passed() {
            log::event("hands.local", &[("held", 0)]);
            return Err(Failure::Unreachable);
        }
    }
    received?;
    let answer = answered(status_of(&request).ok_or(Failure::Unreachable)?, header(&request, PROTOCOLS).as_deref());
    if answer == Answered::Refused {
        return Err(Failure::Refused);
    }
    // SAFETY: a live request whose answer was the upgrade's; no context.
    let socket = Internet::of(unsafe { WinHttpWebSocketCompleteUpgrade(request.0, None) })?;
    drop(request);
    let upgraded = Upgraded { socket, _connection: connection, _session: session };
    if answer == Answered::NotAHost {
        upgraded.shut(PROTOCOL_ERROR);
        return Err(Failure::Unreachable);
    }
    // The socket's own option, which neither the session nor the request takes. A socket without it still answers the connection's pings.
    let _ = upgraded.socket.set(WINHTTP_OPTION_WEB_SOCKET_KEEPALIVE_INTERVAL, KEEPALIVE_MS);
    Ok(upgraded)
}

/// What an attempt's socket knows: whose it is, where to tell what happens, and how far it got.
struct Heard {
    attempt: u64,
    events: Driver,
    /// Set once the edge answered `sylo.host`: nothing is sent on the socket before.
    opened: AtomicBool,
    /// Set once the host asked for it to close, which a socket still opening takes as its end.
    closing: AtomicBool,
    /// Set once its end was told, which is told once.
    ended: AtomicBool,
}

impl Heard {
    fn failed(&self, failure: Failure) {
        if !self.ended.swap(true, Ordering::SeqCst) {
            self.events.send(Event::Failed { attempt: self.attempt, failure });
        }
    }

    fn closed(&self, code: u16) {
        if !self.ended.swap(true, Ordering::SeqCst) {
            self.events.send(Event::Closed { attempt: self.attempt, code });
        }
    }
}

/// What the writer is handed, in the order it was handed over.
enum Out {
    Text(String),
    Binary(Vec<u8>),
    Close(u16),
}

/// The attempt the host holds now.
struct Open {
    heard: Arc<Heard>,
    out: Sender<Out>,
}

impl Open {
    fn close(&self, code: u16) {
        self.heard.closing.store(true, Ordering::SeqCst);
        let _ = self.out.send(Out::Close(code));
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

    fn held(&self) -> MutexGuard<'_, Option<Open>> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Opens the socket of `attempt`, offering `token`. An older attempt's socket, if one is still held, is let go.
    pub fn open(&self, attempt: u64, token: &str, events: &Driver) {
        let Some(target) = target_of(&self.url) else {
            self.start(attempt, Err(Failure::Unreachable), events);
            return;
        };
        let asked = offer(token).map(|offer| Asked { target, headers: vec![(PROTOCOLS, offer)], local: None }).ok_or(Failure::Refused);
        self.start(attempt, asked, events);
    }

    /// Opens the socket of `attempt` to the runtime on this PC through `door` (the device-host spec, rule 89): `sylo` and `sylo.host` and no token,
    /// and the per-boot secret in `Sylo-Local` only on a connection `runtime` holds. No runtime to check, and the attempt fails as an unreachable door
    /// does, to be tried again later. An older attempt's socket, if one is still held, is let go.
    pub fn open_local(&self, attempt: u64, door: &Door, runtime: Option<Box<dyn Runtime>>, events: &Driver) {
        let asked = runtime
            .and_then(|runtime| Local::of(runtime, door))
            .zip(target_of(&door.url()))
            .map(|(local, target)| Asked { target, headers: vec![(PROTOCOLS, format!("{SYLO}, {HOST}"))], local: Some(local) })
            .ok_or(Failure::Unreachable);
        self.start(attempt, asked, events);
    }

    fn start(&self, attempt: u64, asked: Result<Asked, Failure>, events: &Driver) {
        let heard =
            Arc::new(Heard { attempt, events: events.clone(), opened: AtomicBool::new(false), closing: AtomicBool::new(false), ended: AtomicBool::new(false) });
        let (out, writes) = mpsc::channel();
        let older = self.held().replace(Open { heard: Arc::clone(&heard), out: out.clone() });
        if let Some(older) = older {
            older.close(NORMAL);
        }
        let asked = match asked {
            Ok(asked) => asked,
            Err(failure) => return heard.failed(failure),
        };
        let opening = Arc::clone(&heard);
        let spawned = std::thread::Builder::new().name(String::from("sylo-hands-socket")).spawn(move || run(&asked, &opening, writes, &out));
        if spawned.is_err() {
            heard.failed(Failure::Unreachable);
        }
    }

    /// Sends `text` on the socket of `attempt`, if that is the one held and the edge took it as a host's.
    pub fn send(&self, attempt: u64, text: &str) {
        self.hand_over(attempt, || Out::Text(String::from(text)));
    }

    /// Sends one binary message on the socket of `attempt`, under the same rules as [`Self::send`].
    pub fn send_binary(&self, attempt: u64, bytes: &[u8]) {
        self.hand_over(attempt, || Out::Binary(bytes.to_vec()));
    }

    fn hand_over(&self, attempt: u64, message: impl FnOnce() -> Out) {
        let open = self.held();
        if let Some(open) = open.as_ref().filter(|open| open.heard.attempt == attempt && open.heard.opened.load(Ordering::SeqCst)) {
            let _ = open.out.send(message());
        }
    }

    /// Closes the socket of `attempt` with `code`, if that is the one held, once the frames sent before it are written.
    pub fn close(&self, attempt: u64, code: u16) {
        let closing = {
            let mut open = self.held();
            if open.as_ref().is_some_and(|open| open.heard.attempt == attempt) { open.take() } else { None }
        };
        if let Some(open) = closing {
            open.close(code);
        }
    }
}

/// An attempt's own thread: opens the socket, then receives on it until it ends. The writer gets a thread of its own once it opened.
fn run(asked: &Asked, heard: &Arc<Heard>, writes: Receiver<Out>, out: &Sender<Out>) {
    let upgraded = match upgrade(asked) {
        Ok(upgraded) => Arc::new(upgraded),
        Err(failure) => return heard.failed(failure),
    };
    // Let go while it opened (a newer attempt, or the connection gave up on it): closed again at once, and nothing is said on it. A close asked for
    // after this look waits for the writer, which takes it as the first thing handed over.
    if heard.closing.load(Ordering::SeqCst) {
        upgraded.shut(NORMAL);
        return heard.failed(Failure::Unreachable);
    }
    heard.opened.store(true, Ordering::SeqCst);
    heard.events.send(Event::Opened { attempt: heard.attempt });
    let (writing, written) = (Arc::clone(&upgraded), Arc::clone(heard));
    if std::thread::Builder::new().name(String::from("sylo-hands-socket-out")).spawn(move || write(&writing, &written, writes)).is_err() {
        upgraded.shut(NORMAL);
        return heard.closed(NO_CLOSE_FRAME);
    }
    receive(&upgraded, heard, out);
}

/// Writes what is handed over, in order, until a close or a frame that couldn't be sent, which ends the socket: the connection learns of it as a
/// close and sends again on the next socket what it kept. Either way the socket is closed here, which ends the receive too.
fn write(upgraded: &Upgraded, heard: &Heard, writes: Receiver<Out>) {
    for out in writes {
        let (kind, bytes) = match &out {
            Out::Text(text) => (WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE, text.as_bytes()),
            Out::Binary(bytes) => (WINHTTP_WEB_SOCKET_BINARY_MESSAGE_BUFFER_TYPE, bytes.as_slice()),
            Out::Close(code) => {
                let answered = upgraded.close(*code);
                return heard.closed(answered.unwrap_or(NO_CLOSE_FRAME));
            }
        };
        // SAFETY: a live socket and the whole message, which outlives this synchronous call.
        if unsafe { WinHttpWebSocketSend(upgraded.socket.0, kind, Some(bytes)) } != 0 {
            heard.closed(NO_CLOSE_FRAME);
            let _ = upgraded.close(NORMAL);
            return;
        }
    }
}

/// Receives until the socket ends: each message whole, text as text and binary by its size alone, every one in the order it came. A message past
/// the largest frame, text that isn't UTF-8 and a message whose parts change kind end the socket with the code that says so; the edge's close is
/// answered with one of the host's, and told with its code.
fn receive(upgraded: &Upgraded, heard: &Heard, out: &Sender<Out>) {
    let end = |code: u16| {
        let _ = out.send(Out::Close(code));
        heard.closed(code);
    };
    let mut chunk = vec![0_u8; READ_CHUNK];
    let mut text = Vec::new();
    let mut size = 0_usize;
    let mut kind: Option<bool> = None;
    while !heard.ended.load(Ordering::SeqCst) {
        let (mut read, mut what) = (0_u32, WINHTTP_WEB_SOCKET_BUFFER_TYPE(-1));
        // SAFETY: a live socket, a buffer of `READ_CHUNK` bytes this call writes at most that many of, and places for the count and the kind.
        let status =
            unsafe { WinHttpWebSocketReceive(upgraded.socket.0, chunk.as_mut_ptr().cast::<c_void>(), READ_CHUNK as u32, &raw mut read, &raw mut what) };
        // A receive the host's own close cancelled says nothing: the close tells how the socket ended, once the edge answered or didn't.
        if status != 0 {
            if !heard.closing.load(Ordering::SeqCst) {
                heard.closed(NO_CLOSE_FRAME);
            }
            return;
        }
        let is_text = match what {
            WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE | WINHTTP_WEB_SOCKET_UTF8_FRAGMENT_BUFFER_TYPE => true,
            WINHTTP_WEB_SOCKET_BINARY_MESSAGE_BUFFER_TYPE | WINHTTP_WEB_SOCKET_BINARY_FRAGMENT_BUFFER_TYPE => false,
            // The edge's close, told with its code and answered with the host's own, which the writer sends after what it was handed before.
            WINHTTP_WEB_SOCKET_CLOSE_BUFFER_TYPE => {
                heard.closed(close_status(upgraded));
                let _ = out.send(Out::Close(NORMAL));
                return;
            }
            _ => return end(PROTOCOL_ERROR),
        };
        if kind.is_some_and(|was| was != is_text) {
            return end(PROTOCOL_ERROR);
        }
        kind = Some(is_text);
        let got = &chunk[..(read as usize).min(READ_CHUNK)];
        size = size.saturating_add(got.len());
        if size > MAX_FRAME_BYTES {
            return end(TOO_BIG);
        }
        if is_text {
            text.extend_from_slice(got);
        }
        if what != WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE && what != WINHTTP_WEB_SOCKET_BINARY_MESSAGE_BUFFER_TYPE {
            continue;
        }
        let event = if is_text {
            match String::from_utf8(std::mem::take(&mut text)) {
                Ok(text) => Event::Text { attempt: heard.attempt, text },
                Err(_) => return end(NOT_TEXT),
            }
        } else {
            Event::Binary { attempt: heard.attempt, bytes: size, data: Vec::new() }
        };
        (size, kind) = (0, None);
        if !heard.ended.load(Ordering::SeqCst) {
            heard.events.send(event);
        }
    }
}

/// The code of the edge's close frame; its reason is read only to be dropped.
fn close_status(upgraded: &Upgraded) -> u16 {
    let (mut code, mut said) = (0_u16, 0_u32);
    let mut reason = [0_u8; WINHTTP_WEB_SOCKET_MAX_CLOSE_REASON_LENGTH as usize];
    // SAFETY: a live socket whose close frame came, a place for its code, and a buffer of the longest reason a close frame holds.
    let status = unsafe {
        WinHttpWebSocketQueryCloseStatus(upgraded.socket.0, &raw mut code, Some(reason.as_mut_ptr().cast::<c_void>()), reason.len() as u32, &raw mut said)
    };
    if status == 0 { close_code(code) } else { NO_CLOSE_FRAME }
}

#[cfg(test)]
pub(super) mod tests;
