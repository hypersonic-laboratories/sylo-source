//! How the keeper reaches the account's backend: one HTTPS request at a time over the system's own TLS (NSURLSession, in an ephemeral
//! session that keeps no cookie, cache or credential on disk; on Windows WinHTTP, in `windows`), with the headers it names alone and no
//! redirect followed. The keeper's requests are host requests it signed itself (`host`), so nothing here adds or reads a credential.

#![allow(unsafe_code)]

#[cfg(target_os = "macos")]
use std::sync::mpsc;
use std::time::Duration;

#[cfg(target_os = "macos")]
use block2::RcBlock;
#[cfg(target_os = "macos")]
use objc2::msg_send;
#[cfg(target_os = "macos")]
use objc2::rc::Retained;
#[cfg(target_os = "macos")]
use objc2::runtime::{AnyClass, AnyObject, Bool};
#[cfg(target_os = "macos")]
use objc2_foundation::{NSData, NSError, NSString, NSURL, NSURLSession, NSURLSessionConfiguration, NSURLSessionTask};

#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "windows")]
pub use windows::get;

/// How long one request may take, its answer read: inside the runtime's own wait for the keeper (20 seconds).
pub const TIMEOUT: Duration = Duration::from_secs(15);
/// The slowest upload a home's backup is given time for: 1 Mbit/s, below most home links' upload.
const UPLOAD_FLOOR_BITS_A_SECOND: u64 = 1_000_000;
/// The longest any one upload may take.
pub const MAX_UPLOAD: Duration = Duration::from_secs(600);

/// How long an upload of a package's part, its file list or a file (backend API spec, rule 162) may take: `TIMEOUT` and its bytes at the
/// 1 Mbit/s floor, at most 10 minutes, so a 64 MiB file on a slow home link still goes up whole. Every other request keeps `TIMEOUT`.
pub fn upload_timeout(bytes: usize) -> Duration {
    let bits = u64::try_from(bytes).unwrap_or(u64::MAX).saturating_mul(8);
    TIMEOUT.saturating_add(Duration::from_millis(bits.saturating_mul(1000) / UPLOAD_FLOOR_BITS_A_SECOND)).min(MAX_UPLOAD)
}

/// The most a package's part or a box piece holds at the backend, and a package's file (backend API spec, rules 49 and 162; home spec, rule 69).
const PART_MAX: usize = 33_554_432;
const FILE_MAX: usize = 67_108_864;

/// The time a request to the backend gets: a package's blob by its size at the upload's floor (`upload_timeout`), an upload by what it sends and a
/// download by the most its kind can bring, which nothing tells before it comes; any other `TIMEOUT`.
pub fn timeout_of(method: &str, target: &str, bytes: usize) -> Duration {
    let id = target.strip_prefix("/v1/blobs/").unwrap_or_default();
    match method {
        "PUT" if id.starts_with("pkg-") || id.starts_with("pkf-") => upload_timeout(bytes),
        "GET" if id.starts_with("pkg-") || id.starts_with("pkb-") => upload_timeout(PART_MAX),
        "GET" if id.starts_with("pkf-") => upload_timeout(FILE_MAX),
        _ => TIMEOUT,
    }
}
/// The most an answer's body may hold: the backend's largest, a blob of 64 MiB, and its framing.
pub const MAX_ANSWER: usize = 64 * 1024 * 1024 + 65_536;

/// A request: its method, its whole URL, the headers it carries and its body.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Asked {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    /// How long it may take, its answer read (`timeout_of`).
    pub timeout: Duration,
}

/// An answer: its status, the headers the keeper passes on (by lowercase name), and its body.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Answered {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

/// No answer came: the backend couldn't be reached, didn't answer in time, or answered past the limit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Unreached;

/// The way out to the backend: the system's in the app, a fake in the tests.
pub trait Network: Send + Sync {
    /// Sends `asked` once and reads the answer, its headers among `keep` alone.
    ///
    /// # Errors
    /// [`Unreached`] when no answer came.
    fn send(&self, asked: &Asked, keep: &[&str]) -> Result<Answered, Unreached>;
}

/// The system's network.
#[derive(Debug, Default)]
pub struct System;

/// Whether a redirect is followed: never. The delegate class is made once, the first time a session needs it.
#[cfg(target_os = "macos")]
fn refusing_delegate() -> Option<Retained<AnyObject>> {
    use objc2::runtime::{ClassBuilder, NSObject, Sel};
    use objc2::sel;
    static CLASS: std::sync::OnceLock<Option<&'static AnyClass>> = std::sync::OnceLock::new();
    let class = CLASS.get_or_init(|| {
        let mut builder = ClassBuilder::new(c"SyloHomeKeeperNoRedirect", objc2::class!(NSObject))?;
        // The session asks whether to follow a redirect; completing with a null request keeps the 3xx as the answer.
        unsafe extern "C-unwind" fn redirect(
            _this: &NSObject,
            _cmd: Sel,
            _session: *mut AnyObject,
            _task: *mut AnyObject,
            _response: *mut AnyObject,
            _request: *mut AnyObject,
            done: &block2::DynBlock<dyn Fn(*mut AnyObject)>,
        ) {
            done.call((std::ptr::null_mut(),));
        }
        // SAFETY: the method's types are the delegate method's, `URLSession:task:willPerformHTTPRedirection:newRequest:completionHandler:`.
        unsafe {
            builder.add_method(
                sel!(URLSession:task:willPerformHTTPRedirection:newRequest:completionHandler:),
                redirect as unsafe extern "C-unwind" fn(_, _, _, _, _, _, _),
            );
        }
        Some(builder.register())
    });
    let class = (*class)?;
    // SAFETY: a plain NSObject subclass made above, initialised as NSObject is.
    let made: Option<Retained<AnyObject>> = unsafe { msg_send![class, new] };
    made
}

#[cfg(target_os = "macos")]
impl Network for System {
    fn send(&self, asked: &Asked, keep: &[&str]) -> Result<Answered, Unreached> {
        let url = NSURL::URLWithString(&NSString::from_str(&asked.url)).ok_or(Unreached)?;
        let class = AnyClass::get(c"NSMutableURLRequest").ok_or(Unreached)?;
        // SAFETY: `requestWithURL:` of NSMutableURLRequest takes an NSURL and gives a request, autoreleased, retained here.
        let request: Option<Retained<AnyObject>> = unsafe { msg_send![class, requestWithURL: &*url] };
        let request = request.ok_or(Unreached)?;
        let method = NSString::from_str(&asked.method);
        let body = NSData::with_bytes(&asked.body);
        // SAFETY: the setters NSMutableURLRequest declares, each with an object of the type it takes, alive for the call.
        unsafe {
            let _: () = msg_send![&*request, setHTTPMethod: &*method];
            let _: () = msg_send![&*request, setTimeoutInterval: asked.timeout.as_secs_f64()];
            let _: () = msg_send![&*request, setHTTPShouldHandleCookies: Bool::NO];
            if !asked.body.is_empty() {
                let _: () = msg_send![&*request, setHTTPBody: &*body];
            }
            for (name, value) in &asked.headers {
                let (name, value) = (NSString::from_str(name), NSString::from_str(value));
                let _: () = msg_send![&*request, setValue: &*value, forHTTPHeaderField: &*name];
            }
        }
        let configuration = NSURLSessionConfiguration::ephemeralSessionConfiguration();
        configuration.setTimeoutIntervalForResource(asked.timeout.as_secs_f64());
        let delegate = refusing_delegate().ok_or(Unreached)?;
        let session_class = AnyClass::get(c"NSURLSession").ok_or(Unreached)?;
        // SAFETY: `sessionWithConfiguration:delegate:delegateQueue:` takes a configuration, a delegate object and a queue (nil: the session's
        // own), and gives the session, which holds the delegate until it is invalidated.
        let session: Option<Retained<NSURLSession>> =
            unsafe { msg_send![session_class, sessionWithConfiguration: &*configuration, delegate: &*delegate, delegateQueue: std::ptr::null::<AnyObject>()] };
        let session = session.ok_or(Unreached)?;
        let keep: Vec<String> = keep.iter().map(|name| name.to_ascii_lowercase()).collect();
        let (sender, answered) = mpsc::sync_channel::<Result<Answered, Unreached>>(1);
        let done = RcBlock::new(move |data: *mut NSData, response: *mut AnyObject, error: *mut NSError| {
            // SAFETY: the session hands the handler its data, response and error as objects it holds for the call (each null when absent);
            // only their class, status, the named headers and the bytes are read here, within the call.
            let answer = unsafe {
                if !error.is_null() || response.is_null() {
                    Err(Unreached)
                } else {
                    let http = AnyClass::get(c"NSHTTPURLResponse");
                    let is_http: bool = http.is_some_and(|http| msg_send![&*response, isKindOfClass: http]);
                    let status: isize = if is_http { msg_send![&*response, statusCode] } else { 0 };
                    let bytes = if data.is_null() { Vec::new() } else { (*data).to_vec() };
                    let mut headers = Vec::new();
                    for name in &keep {
                        let field = NSString::from_str(name);
                        let value: *mut NSString = msg_send![&*response, valueForHTTPHeaderField: &*field];
                        if !value.is_null() {
                            headers.push((name.clone(), (*value).to_string()));
                        }
                    }
                    match u16::try_from(status) {
                        Ok(status) if (100..600).contains(&status) && bytes.len() <= MAX_ANSWER => Ok(Answered { status, headers, body: bytes }),
                        _ => Err(Unreached),
                    }
                }
            };
            let _ = sender.try_send(answer);
        });
        // SAFETY: `dataTaskWithRequest:completionHandler:` takes a request and a block of (NSData *, NSURLResponse *, NSError *), which
        // `done` is, and gives the task, which the session keeps until it completes.
        let task: Retained<NSURLSessionTask> = unsafe { msg_send![&*session, dataTaskWithRequest: &*request, completionHandler: &*done] };
        task.resume();
        let answer = answered.recv_timeout(asked.timeout + Duration::from_secs(5)).unwrap_or(Err(Unreached));
        session.invalidateAndCancel();
        answer
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{MAX_UPLOAD, TIMEOUT, timeout_of, upload_timeout};

    #[test]
    fn an_upload_gets_time_for_its_size_at_one_megabit_and_never_more_than_ten_minutes() {
        assert_eq!(upload_timeout(0), TIMEOUT);
        // 1 MB at 1 Mbit/s: 8 seconds more.
        assert_eq!(upload_timeout(1_000_000), TIMEOUT + Duration::from_secs(8));
        let mut last = Duration::ZERO;
        for bytes in [1, 65_536, 1_048_576, 8_388_608, 33_554_432, 67_108_864, 134_217_728, usize::MAX] {
            let given = upload_timeout(bytes);
            assert!(given >= last && given <= MAX_UPLOAD, "{bytes}: {given:?}");
            last = given;
        }
        // A blob's largest, 64 MiB, fits under the cap at the floor: about 552 seconds.
        assert!(upload_timeout(67_108_864) > Duration::from_secs(550) && upload_timeout(67_108_864) < MAX_UPLOAD);
        assert_eq!(upload_timeout(134_217_728), MAX_UPLOAD);
        assert_eq!(upload_timeout(usize::MAX), MAX_UPLOAD);
    }

    #[test]
    fn only_a_packages_uploads_get_more_than_the_usual_time() {
        let big = 33_554_432;
        assert_eq!(timeout_of("PUT", "/v1/blobs/pkg-AAAAAAAAAAAAAAAAAAAAAA-0", big), upload_timeout(big));
        assert_eq!(timeout_of("PUT", "/v1/blobs/pkf-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", big), upload_timeout(big));
        for (method, target) in [("GET", "/v1/blobs/b_1"), ("PUT", "/v1/blobs/b_1"), ("POST", "/v1/unlock-log"), ("GET", "/v1/packages")] {
            assert_eq!(timeout_of(method, target, big), TIMEOUT, "{method} {target}");
        }
    }

    /// A 32 MiB part in 15 seconds needs about 17 Mbit/s: a large account on a slower link could never move in.
    #[test]
    fn a_packages_download_gets_the_time_of_the_most_it_can_bring_at_the_floor() {
        let part = "/v1/blobs/pkg-AAAAAAAAAAAAAAAAAAAAAA-0";
        assert_eq!(timeout_of("GET", part, 0), upload_timeout(33_554_432));
        assert!(timeout_of("GET", part, 0) > Duration::from_secs(280), "about 283 seconds");
        assert_eq!(timeout_of("GET", "/v1/blobs/pkg-AAAAAAAAAAAAAAAAAAAAAA-m", 0), upload_timeout(33_554_432));
        assert_eq!(timeout_of("GET", "/v1/blobs/pkb-AAAAAAAAAAAAAAAAAAAAAA-0", 0), upload_timeout(33_554_432));
        let file = "/v1/blobs/pkf-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
        assert_eq!(timeout_of("GET", file, 0), upload_timeout(67_108_864));
        assert!(timeout_of("GET", file, 0) < MAX_UPLOAD);
        assert_eq!(timeout_of("DELETE", part, 0), TIMEOUT);
    }
}
