//! The keeper's way to the backend on Windows, WinHTTP, as NSURLSession is on a Mac: the system's own TLS and its own certificate store, a session
//! made for each request and closed after it, so nothing outlives the request.
//!
//! - **HTTPS only.** `send` refuses any other URL before it opens anything.
//! - **Nothing added.** No user agent, no accept list and no referrer: only the headers the request names, with those WinHTTP needs to frame it
//!   (`Host`, `Content-Length`, `Connection`). A value holding a line break is refused, as WinHTTP would read it as another header.
//! - **Nothing kept or followed.** `WINHTTP_OPTION_REDIRECT_POLICY` is never, so a 3xx comes back as the answer, and a redirect can't take a signed
//!   request elsewhere. `WINHTTP_DISABLE_COOKIES` stores none and sends none. `WINHTTP_DISABLE_AUTHENTICATION` and the autologon policy at its highest
//!   mean a 401 or a 407 comes back as the answer, and the person's Windows credentials are never offered to anyone. A server asking for a client
//!   certificate fails the request.
//! - **The system's proxy settings are followed,** as NSURLSession follows the Mac's (`WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY`: per-user settings, a PAC
//!   script, WPAD). A proxy carries an HTTPS request as a tunnel, so it sees the backend's name and the traffic's size and timing, as any network
//!   on the way does; certificates are checked end to end. Going direct regardless would leave a PC on a network that only allows its proxy with no
//!   Sylo, and protect nothing the tunnel doesn't.
//! - **One overall limit.** WinHTTP's own timeouts are per step, and sending alone takes several, so `send` waits for the whole request on a thread of its
//!   own for exactly `Asked::timeout`, and answers `Unreached` then. No handle is shared between threads to close it early: the thread holds its
//!   own and ends by the same timeouts, set on each step, at most a few of them later.
//!
//! Every call below is the `windows` crate's binding of the WinHTTP function of that name, with the arguments its declaration takes.

use std::ffi::c_void;
use std::sync::mpsc;
use std::time::Duration;

use windows::Win32::Networking::WinHttp::{
    ERROR_WINHTTP_HEADER_NOT_FOUND, WINHTTP_ACCESS_TYPE, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_ACCESS_TYPE_NO_PROXY, WINHTTP_ADDREQ_FLAG_ADD,
    WINHTTP_ADDREQ_FLAG_REPLACE, WINHTTP_AUTOLOGON_SECURITY_LEVEL_HIGH, WINHTTP_DISABLE_AUTHENTICATION, WINHTTP_DISABLE_COOKIES, WINHTTP_DISABLE_KEEP_ALIVE,
    WINHTTP_FLAG_ESCAPE_DISABLE, WINHTTP_FLAG_ESCAPE_DISABLE_QUERY, WINHTTP_FLAG_SECURE, WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2,
    WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3, WINHTTP_OPEN_REQUEST_FLAGS, WINHTTP_OPTION_AUTOLOGON_POLICY, WINHTTP_OPTION_CONNECT_RETRIES,
    WINHTTP_OPTION_DISABLE_FEATURE, WINHTTP_OPTION_RECEIVE_RESPONSE_TIMEOUT, WINHTTP_OPTION_REDIRECT_POLICY, WINHTTP_OPTION_REDIRECT_POLICY_NEVER,
    WINHTTP_OPTION_SECURE_PROTOCOLS, WINHTTP_QUERY_CONTENT_LENGTH, WINHTTP_QUERY_CUSTOM, WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_QUERY_STATUS_CODE,
    WinHttpAddRequestHeaders, WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest, WinHttpQueryDataAvailable, WinHttpQueryHeaders,
    WinHttpReadData, WinHttpReceiveResponse, WinHttpSendRequest, WinHttpSetOption, WinHttpSetTimeouts,
};
use windows::core::{HSTRING, PCWSTR};

use super::{Answered, Asked, MAX_ANSWER, Network, System, Unreached};

/// Where a request goes: the scheme, host, port and the rest of its URL, byte for byte.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Target {
    secure: bool,
    host: String,
    port: u16,
    object: String,
}

/// The URL as a target: `https://` or `http://`, a host of letters, digits, dots and dashes, an optional port and an origin-form rest, all of it plain
/// ASCII. Anything else names no target here: no user, no fragment, no space or control character.
fn target_of(url: &str) -> Option<Target> {
    if !url.bytes().all(|byte| byte.is_ascii_graphic()) || url.contains('#') {
        return None;
    }
    let (secure, rest, default_port) = match (url.strip_prefix("https://"), url.strip_prefix("http://")) {
        (Some(rest), _) => (true, rest, 443),
        (_, Some(rest)) => (false, rest, 80),
        _ => return None,
    };
    let (authority, object) = rest.split_at(rest.find(['/', '?']).unwrap_or(rest.len()));
    let (host, port) = match authority.split_once(':') {
        Some((host, port)) => (host, port.parse::<u16>().ok().filter(|port| *port != 0)?),
        None => (authority, default_port),
    };
    if host.is_empty() || !host.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-')) {
        return None;
    }
    let object = match object.chars().next() {
        None => String::from("/"),
        Some('/') => String::from(object),
        Some(_) => format!("/{object}"),
    };
    Some(Target { secure, host: String::from(host), port, object })
}

/// A header as `WinHttpAddRequestHeaders` takes one, or `None` for one that could be read as anything else: a name that isn't a token, or a value
/// holding a control character, which would start another header.
fn header_line(name: &str, value: &str) -> Option<Vec<u16>> {
    let token = !name.is_empty() && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
    let plain = value.bytes().all(|byte| byte.is_ascii_graphic() || byte == b' ');
    (token && plain).then(|| format!("{name}: {value}").encode_utf16().collect())
}

/// A WinHTTP handle, closed when dropped.
struct Internet(*mut c_void);

impl Internet {
    fn of(handle: *mut c_void) -> Result<Self, Unreached> {
        if handle.is_null() { Err(Unreached) } else { Ok(Self(handle)) }
    }

    /// Sets a 32-bit option.
    fn set(&self, option: u32, value: u32) -> Result<(), Unreached> {
        // SAFETY: a live handle and the four bytes the option reads, which the call copies.
        unsafe { WinHttpSetOption(Some(self.0.cast_const()), option, Some(&value.to_ne_bytes())) }.map_err(|_| Unreached)
    }
}

impl Drop for Internet {
    fn drop(&mut self) {
        // SAFETY: a handle a WinHTTP call gave, closed once, and used by no other thread.
        let _ = unsafe { WinHttpCloseHandle(self.0) };
    }
}

fn milliseconds(time: Duration) -> i32 {
    i32::try_from(time.as_millis()).unwrap_or(i32::MAX)
}

/// The status of the request's answer, or a number header of it.
fn number_header(request: &Internet, query: u32) -> Option<u32> {
    let (mut value, mut length) = (0_u32, size_of::<u32>() as u32);
    // SAFETY: a live request whose answer has arrived, and room for the 32-bit number the flag asks for.
    unsafe {
        WinHttpQueryHeaders(
            request.0,
            query | WINHTTP_QUERY_FLAG_NUMBER,
            PCWSTR::null(),
            Some((&raw mut value).cast::<c_void>()),
            &raw mut length,
            std::ptr::null_mut(),
        )
    }
    .ok()?;
    Some(value)
}

/// The header `name` of the request's answer, if it has one and it reads as text.
fn text_header(request: &Internet, name: &str) -> Result<Option<String>, Unreached> {
    let wanted = HSTRING::from(name);
    let mut length = 0_u32;
    // SAFETY: a live request whose answer has arrived and the header's name; with no buffer this only asks how many bytes it takes.
    let asked = unsafe { WinHttpQueryHeaders(request.0, WINHTTP_QUERY_CUSTOM, &wanted, None, &raw mut length, std::ptr::null_mut()) };
    if asked.is_err_and(|error| error.code().0 & 0xFFFF == ERROR_WINHTTP_HEADER_NOT_FOUND.cast_signed()) {
        return Ok(None);
    }
    let mut buffer = vec![0_u16; usize::try_from(length).map_err(|_| Unreached)?.div_ceil(2)];
    // SAFETY: the same, with a buffer of the `length` bytes it asked for.
    unsafe { WinHttpQueryHeaders(request.0, WINHTTP_QUERY_CUSTOM, &wanted, Some(buffer.as_mut_ptr().cast::<c_void>()), &raw mut length, std::ptr::null_mut()) }
        .map_err(|_| Unreached)?;
    buffer.truncate(usize::try_from(length).map_err(|_| Unreached)? / 2);
    String::from_utf16(&buffer).map(Some).map_err(|_| Unreached)
}

/// The body of the request's answer, at most `limit` bytes, whole: one shorter than its `Content-Length` says is an answer cut off.
fn read_body(request: &Internet, limit: usize) -> Result<Vec<u8>, Unreached> {
    let mut body = Vec::new();
    loop {
        let mut available = 0_u32;
        // SAFETY: a live request whose answer has arrived and a place for the count.
        unsafe { WinHttpQueryDataAvailable(request.0, &raw mut available) }.map_err(|_| Unreached)?;
        if available == 0 {
            break;
        }
        let start = body.len();
        let end = start.saturating_add(available as usize);
        if end > limit {
            return Err(Unreached);
        }
        body.resize(end, 0);
        let mut read = 0_u32;
        // SAFETY: the `available` bytes just made room for, past what is already read, and a place for how many came.
        unsafe { WinHttpReadData(request.0, body[start..].as_mut_ptr().cast::<c_void>(), available, &raw mut read) }.map_err(|_| Unreached)?;
        body.truncate(start + read as usize);
        if read == 0 {
            break;
        }
    }
    match number_header(request, WINHTTP_QUERY_CONTENT_LENGTH) {
        Some(promised) if promised as usize != body.len() => Err(Unreached),
        _ => Ok(body),
    }
}

/// `asked` sent once to `target` and its answer read, its headers among `keep` (lowercase names) alone, its body at most `limit` bytes.
fn exchange(target: &Target, asked: &Asked, keep: &[String], limit: usize) -> Result<Answered, Unreached> {
    let lines: Vec<Vec<u16>> = asked.headers.iter().map(|(name, value)| header_line(name, value)).collect::<Option<_>>().ok_or(Unreached)?;
    let length = u32::try_from(asked.body.len()).map_err(|_| Unreached)?;
    // Plain HTTP reaches this in the tests alone, always on the loopback address.
    let access: WINHTTP_ACCESS_TYPE = if target.secure { WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY } else { WINHTTP_ACCESS_TYPE_NO_PROXY };
    // SAFETY: no user agent, so none is sent; no proxy name or bypass list, as `access` takes neither; a synchronous session.
    let session = Internet::of(unsafe { WinHttpOpen(PCWSTR::null(), access, PCWSTR::null(), PCWSTR::null(), 0) })?;
    session.set(WINHTTP_OPTION_SECURE_PROTOCOLS, WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2 | WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3)?;
    let step = milliseconds(asked.timeout);
    // SAFETY: a live session and four times, which each step of the request takes from it.
    unsafe { WinHttpSetTimeouts(session.0, step, step, step, step) }.map_err(|_| Unreached)?;
    session.set(WINHTTP_OPTION_CONNECT_RETRIES, 1)?;
    // SAFETY: a live session, the host's name and its port; the name is copied.
    let connection = Internet::of(unsafe { WinHttpConnect(session.0, &HSTRING::from(target.host.as_str()), target.port, 0) })?;
    // The target goes out as given: the request's proof covers it byte for byte, so WinHTTP mustn't escape anything.
    let secure = if target.secure { WINHTTP_FLAG_SECURE } else { WINHTTP_OPEN_REQUEST_FLAGS(0) };
    let flags = secure | WINHTTP_FLAG_ESCAPE_DISABLE | WINHTTP_FLAG_ESCAPE_DISABLE_QUERY;
    // SAFETY: a live connection, the method and target (both copied), HTTP/1.1 by default, no referrer and no accept list.
    let request = Internet::of(unsafe {
        WinHttpOpenRequest(
            connection.0,
            &HSTRING::from(asked.method.as_str()),
            &HSTRING::from(target.object.as_str()),
            PCWSTR::null(),
            PCWSTR::null(),
            std::ptr::null(),
            flags,
        )
    })?;
    request.set(WINHTTP_OPTION_REDIRECT_POLICY, WINHTTP_OPTION_REDIRECT_POLICY_NEVER)?;
    request.set(WINHTTP_OPTION_DISABLE_FEATURE, WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION | WINHTTP_DISABLE_KEEP_ALIVE)?;
    request.set(WINHTTP_OPTION_AUTOLOGON_POLICY, WINHTTP_AUTOLOGON_SECURITY_LEVEL_HIGH)?;
    request.set(WINHTTP_OPTION_RECEIVE_RESPONSE_TIMEOUT, step.cast_unsigned())?;
    for line in &lines {
        // SAFETY: a live request and the header's text, which the call copies.
        unsafe { WinHttpAddRequestHeaders(request.0, line, WINHTTP_ADDREQ_FLAG_ADD | WINHTTP_ADDREQ_FLAG_REPLACE) }.map_err(|_| Unreached)?;
    }
    let body = (!asked.body.is_empty()).then(|| asked.body.as_ptr().cast::<c_void>());
    // SAFETY: a live request and the whole body, which outlives this synchronous call.
    unsafe { WinHttpSendRequest(request.0, None, body, length, length, 0) }.map_err(|_| Unreached)?;
    // SAFETY: a live request whose send finished; the second argument is reserved.
    unsafe { WinHttpReceiveResponse(request.0, std::ptr::null_mut()) }.map_err(|_| Unreached)?;
    let status = u16::try_from(number_header(&request, WINHTTP_QUERY_STATUS_CODE).ok_or(Unreached)?).map_err(|_| Unreached)?;
    if !(100..600).contains(&status) {
        return Err(Unreached);
    }
    let mut headers = Vec::new();
    for name in keep {
        if let Some(value) = text_header(&request, name)? {
            headers.push((name.clone(), value));
        }
    }
    Ok(Answered { status, headers, body: read_body(&request, limit)? })
}

/// What `work` gives, on a thread of its own, if it gives it within `time`.
fn within(time: Duration, work: impl FnOnce() -> Result<Answered, Unreached> + Send + 'static) -> Result<Answered, Unreached> {
    let (sender, answered) = mpsc::sync_channel::<Result<Answered, Unreached>>(1);
    std::thread::Builder::new()
        .name(String::from("sylo-home-net"))
        .spawn(move || {
            let _ = sender.try_send(work());
        })
        .map_err(|_| Unreached)?;
    answered.recv_timeout(time).unwrap_or(Err(Unreached))
}

/// `GET url` once over HTTPS, with no header of its own, its status and its body (at most `max` bytes) within `timeout`: the runtime component's
/// download and the app's own updates on a PC that hosts (`home::component`, `home::update`), which carry nothing of anyone's.
///
/// # Errors
/// [`Unreached`] when no whole answer came.
pub fn get(url: &str, max: usize, timeout: Duration) -> Result<(u16, Vec<u8>), Unreached> {
    let target = target_of(url).filter(|target| target.secure).ok_or(Unreached)?;
    let asked = Asked { method: String::from("GET"), url: String::from(url), headers: Vec::new(), body: Vec::new(), timeout };
    within(timeout, move || exchange(&target, &asked, &[], max)).map(|answered| (answered.status, answered.body))
}

impl Network for System {
    fn send(&self, asked: &Asked, keep: &[&str]) -> Result<Answered, Unreached> {
        let target = target_of(&asked.url).filter(|target| target.secure).ok_or(Unreached)?;
        let keep: Vec<String> = keep.iter().map(|name| name.to_ascii_lowercase()).collect();
        let owned = asked.clone();
        within(asked.timeout, move || exchange(&target, &owned, &keep, MAX_ANSWER))
    }
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::{Arc, Mutex, PoisonError};
    use std::time::{Duration, Instant};

    use super::{Asked, Network, System, Target, Unreached, exchange, header_line, target_of, within};

    /// A server on the loopback address that takes any number of connections, keeps each request as it came, and answers each with `answer`.
    struct Server {
        port: u16,
        requests: Arc<Mutex<Vec<String>>>,
    }

    impl Server {
        fn start(answer: &'static str) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
            let port = listener.local_addr().expect("its address").port();
            let requests = Arc::new(Mutex::new(Vec::new()));
            let kept = Arc::clone(&requests);
            std::thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    read_request(stream, answer, &kept);
                }
            });
            Self { port, requests }
        }

        fn requests(&self) -> Vec<String> {
            self.requests.lock().unwrap_or_else(PoisonError::into_inner).clone()
        }

        fn target(&self) -> Target {
            Target { secure: false, host: String::from("127.0.0.1"), port: self.port, object: String::from("/v1/bundle?from=0") }
        }
    }

    /// One request from `stream`, its head and as much body as its `Content-Length` says, kept in `kept` and then answered with `answer`: kept first, as the
    /// client may look at `kept` the moment the answer reaches it.
    fn read_request(mut stream: TcpStream, answer: &str, kept: &Mutex<Vec<String>>) {
        let mut bytes = Vec::new();
        let mut chunk = [0_u8; 4096];
        while let Ok(read) = stream.read(&mut chunk) {
            bytes.extend_from_slice(&chunk[..read]);
            let text = String::from_utf8_lossy(&bytes).into_owned();
            let Some((head, body)) = text.split_once("\r\n\r\n") else {
                if read == 0 {
                    break;
                }
                continue;
            };
            let wanted = head
                .lines()
                .find_map(|line| line.to_ascii_lowercase().strip_prefix("content-length: ").and_then(|value| value.parse::<usize>().ok()))
                .unwrap_or(0);
            if body.len() >= wanted || read == 0 {
                break;
            }
        }
        kept.lock().unwrap_or_else(PoisonError::into_inner).push(String::from_utf8_lossy(&bytes).into_owned());
        let _ = stream.write_all(answer.as_bytes());
    }

    fn asked(url: &str) -> Asked {
        Asked { method: String::from("GET"), url: String::from(url), headers: Vec::new(), body: Vec::new(), timeout: Duration::from_secs(5) }
    }

    const OK: &str =
        "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Type: application/json\r\nSylo-Api-Version: 1.21\r\nX-Other: no\r\nConnection: close\r\n\r\n{}";

    #[test]
    fn a_url_is_read_strictly() {
        let target = target_of("https://api.example.com/v1/bundle?from=0").expect("a target");
        assert_eq!(target, Target { secure: true, host: String::from("api.example.com"), port: 443, object: String::from("/v1/bundle?from=0") });
        assert_eq!(target_of("http://127.0.0.1:8080").expect("a target").object, "/");
        assert_eq!(target_of("http://127.0.0.1:8080").expect("a target").port, 8080);
        for url in [
            "ftp://api.example.com/",
            "//api.example.com/",
            "https://",
            "https://user@api.example.com/",
            "https://api.example.com:0/",
            "https://api.example.com:443:1/",
            "https://[::1]/",
            "https://api.example.com/a b",
            "https://api.example.com/a\r\nX: y",
            "https://api.example.com/#a",
            "https://api.example.com/é",
        ] {
            assert_eq!(target_of(url), None, "{url}");
        }
    }

    #[test]
    fn a_header_that_could_be_read_as_two_is_refused() {
        assert!(header_line("sylo-account", "abc").is_some());
        for (name, value) in [("sylo-account", "a\r\nX-Other: b"), ("sylo-account", "a\nb"), ("a b", "c"), ("a:b", "c"), ("", "c"), ("sylo-account", "é")] {
            assert_eq!(header_line(name, value), None, "{name:?} {value:?}");
        }
    }

    #[test]
    fn plain_http_is_refused_before_anything_is_opened() {
        let server = Server::start(OK);
        let url = format!("http://127.0.0.1:{}/v1/bundle?from=0", server.port);
        assert_eq!(System.send(&asked(&url), &[]), Err(Unreached));
        assert_eq!(System.send(&asked(&format!("127.0.0.1:{}/", server.port)), &[]), Err(Unreached));
        assert!(server.requests().is_empty(), "nothing reached the server");
    }

    #[test]
    fn a_redirect_comes_back_as_the_answer_and_is_not_followed() {
        let server = Server::start("HTTP/1.1 302 Found\r\nLocation: /elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        let answer = exchange(&server.target(), &asked("http://unused/"), &[], 1024).expect("an answer");
        assert_eq!(answer.status, 302);
        let requests = server.requests();
        assert_eq!(requests.len(), 1, "{requests:?}");
        assert!(requests[0].starts_with("GET /v1/bundle?from=0 HTTP/1.1\r\n"), "{}", requests[0]);
    }

    #[test]
    fn a_login_asked_for_comes_back_as_the_answer_with_no_credential_offered() {
        let server = Server::start(
            "HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: NTLM\r\nWWW-Authenticate: Negotiate\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        );
        let answer = exchange(&server.target(), &asked("http://unused/"), &[], 1024).expect("an answer");
        assert_eq!(answer.status, 401);
        let requests = server.requests();
        assert_eq!(requests.len(), 1, "no second try with a login: {requests:?}");
        assert!(!requests[0].to_ascii_lowercase().contains("authorization:"), "{}", requests[0]);
    }

    #[test]
    fn a_cookie_set_is_never_sent_back() {
        let server = Server::start("HTTP/1.1 200 OK\r\nSet-Cookie: sid=1; Path=/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        for _ in 0..2 {
            exchange(&server.target(), &asked("http://unused/"), &[], 1024).expect("an answer");
        }
        for request in server.requests() {
            assert!(!request.to_ascii_lowercase().contains("cookie:"), "{request}");
        }
    }

    #[test]
    fn a_request_carries_the_headers_it_names_alone_and_its_target_unchanged_and_only_the_headers_kept_come_back() {
        let server = Server::start(OK);
        let mut post = asked("http://unused/");
        post.method = String::from("POST");
        post.headers = vec![(String::from("sylo-account"), String::from("abc")), (String::from("content-type"), String::from("application/json"))];
        post.body = b"{\"a\":1}".to_vec();
        let target = Target { object: String::from("/v1/records/a%2Fb/c+d~e?after=x%20y"), ..server.target() };
        let keep = [String::from("sylo-api-version"), String::from("content-type"), String::from("sylo-reads-used")];
        let answer = exchange(&target, &post, &keep, 1024).expect("an answer");
        assert_eq!(answer.status, 200);
        assert_eq!(answer.body, b"{}");
        assert_eq!(
            answer.headers,
            vec![(String::from("sylo-api-version"), String::from("1.21")), (String::from("content-type"), String::from("application/json"))]
        );
        let request = server.requests().pop().expect("one request");
        let (head, body) = request.split_once("\r\n\r\n").expect("a head and a body");
        assert_eq!(body, "{\"a\":1}");
        let mut lines = head.lines();
        assert_eq!(lines.next(), Some("POST /v1/records/a%2Fb/c+d~e?after=x%20y HTTP/1.1"), "as signed, byte for byte");
        let mut names: Vec<String> = lines.map(|line| line.split(':').next().unwrap_or_default().to_ascii_lowercase()).collect();
        names.sort();
        assert_eq!(names, ["connection", "content-length", "content-type", "host", "sylo-account"]);
    }

    #[test]
    fn a_header_that_could_be_read_as_two_never_leaves() {
        let server = Server::start(OK);
        let mut smuggled = asked("http://unused/");
        smuggled.headers = vec![(String::from("sylo-account"), String::from("a\r\nX-Other: b"))];
        assert_eq!(exchange(&server.target(), &smuggled, &[], 1024), Err(Unreached));
        assert!(server.requests().is_empty());
    }

    #[test]
    fn an_answer_past_the_limit_or_cut_short_is_no_answer() {
        let large = Server::start("HTTP/1.1 200 OK\r\nContent-Length: 2048\r\nConnection: close\r\n\r\n");
        assert_eq!(exchange(&large.target(), &asked("http://unused/"), &[], 1024), Err(Unreached), "cut short");
        let long = Server::start(OK);
        assert_eq!(exchange(&long.target(), &asked("http://unused/"), &[], 1), Err(Unreached), "past the limit");
    }

    #[test]
    fn a_tls_request_to_something_that_speaks_no_tls_gets_no_answer() {
        let server = Server::start(OK);
        assert_eq!(System.send(&asked(&format!("https://127.0.0.1:{}/", server.port)), &[]), Err(Unreached));
    }

    #[test]
    fn a_server_that_never_answers_is_given_up_on_at_the_requests_own_time() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        let url = format!("https://127.0.0.1:{}/", listener.local_addr().expect("its address").port());
        let mut slow = asked(&url);
        slow.timeout = Duration::from_millis(400);
        let began = Instant::now();
        assert_eq!(System.send(&slow, &[]), Err(Unreached));
        assert!(began.elapsed() < Duration::from_secs(5), "{:?}", began.elapsed());
    }

    /// A server that keeps every one of WinHTTP's own per-step timeouts happy, a byte at a time, gets no longer than the request's whole time.
    #[test]
    fn a_trickling_answer_is_given_up_on_at_the_requests_own_time_too() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        let port = listener.local_addr().expect("its address").port();
        std::thread::spawn(move || {
            let Ok((mut stream, _)) = listener.accept() else { return };
            for byte in "HTTP/1.1 200 OK\r\nX-Padding: ".bytes().chain(std::iter::repeat_n(b'x', 200)) {
                if stream.write_all(&[byte]).is_err() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        });
        let target = Target { secure: false, host: String::from("127.0.0.1"), port, object: String::from("/") };
        let mut slow = asked("http://unused/");
        slow.timeout = Duration::from_millis(300);
        let time = slow.timeout;
        let began = Instant::now();
        assert_eq!(within(time, move || exchange(&target, &slow, &[], 1024)), Err(Unreached));
        assert!(began.elapsed() < Duration::from_secs(5), "{:?}", began.elapsed());
    }

    // Run by hand: `cargo test --lib home::keeper::net::windows::tests::on_device -- --ignored --nocapture`.

    /// The way the keeper reaches a real backend: the system's TLS to a public host, through this PC's own proxy settings.
    #[test]
    #[ignore = "needs the network"]
    fn on_device_https_reaches_a_public_host() {
        let answer = System.send(&asked("https://example.com/"), &["content-type"]).expect("an answer");
        println!("{} {:?} {} bytes", answer.status, answer.headers, answer.body.len());
        assert_eq!(answer.status, 200);
    }
}
