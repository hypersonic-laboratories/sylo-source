//! One object put, got, measured or deleted at a bucket, signed with the place's key (`store::Signer`), and what the bucket's answers mean.
//!
//! The request goes where `endpoint` says and nowhere else: a name over TLS through the system's network, an IP literal on this computer or a private network
//! over the plain client, neither following a redirect (a 3xx is a wrong region, never a place to go). The object's name is the caller's, and in this app it is
//! `sylo/<blob id>` and nothing else (the runtime builds it). A bucket's error body is read for its `<Code>` and kept nowhere.

use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::endpoint::Site;
use super::sigv4::{self, EMPTY_SHA256};
use super::store::{Opened, Place, Signer};
use crate::home::keeper::net::{Asked, MAX_ANSWER, Network, System, TIMEOUT, upload_timeout};
use crate::local_model::literal::{Literal, Trouble};

/// The largest object this client puts or takes whole: a blob of 64 MiB.
pub const MAX_OBJECT: usize = 64 * 1024 * 1024;
/// How long a read of a whole object, a head or a delete may take.
const READ_TIME: Duration = Duration::from_secs(120);
const QUICK_TIME: Duration = TIMEOUT;

/// Why a call to the bucket did not do what was asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    /// Nothing answered: the name did not resolve, the connection or TLS failed.
    Unreachable,
    /// The call ran out of time.
    Timeout,
    /// The bucket refused the keys.
    Denied,
    NoBucket,
    /// The bucket is in another region than the one the place says.
    WrongRegion,
    NotFound,
    /// An object by that name is already there (`if-none-match: *`).
    Exists,
    /// A range the object does not have.
    Range,
    /// The bucket asks for fewer requests.
    Throttled,
    /// The bucket failed (5xx).
    Server(u16),
    /// Any other answer, by its status.
    Other(u16),
    /// A ranged read answered the whole object.
    RangeIgnored,
    /// An answer past what a blob can be.
    TooLarge,
}

/// What one call sent.
#[derive(Clone, Copy)]
pub struct Sent<'a> {
    pub method: &'a str,
    /// The `host` header, and the host a TLS call connects to.
    pub host: &'a str,
    /// The path, encoded.
    pub path: &'a str,
    pub headers: &'a [(&'a str, &'a str)],
    pub body: &'a [u8],
    pub timeout: Duration,
}

/// What one call got back.
pub struct Got {
    pub status: u16,
    /// By lowercase name: `content-length` and `content-range`.
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Got {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
    }
}

/// How a call travels.
pub trait Wire: Send + Sync {
    /// Sends `sent` once.
    ///
    /// # Errors
    /// [`Fault::Unreachable`] or [`Fault::Timeout`], [`Fault::TooLarge`] for an answer past `MAX_OBJECT`.
    fn send(&self, sent: &Sent<'_>) -> Result<Got, Fault>;
}

/// A name over TLS, through the system's network.
pub struct Tls<'a>(pub &'a dyn Network);

impl Wire for Tls<'_> {
    fn send(&self, sent: &Sent<'_>) -> Result<Got, Fault> {
        let mut headers: Vec<(String, String)> = sent.headers.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect();
        headers.retain(|(name, _)| name != "host");
        let asked = Asked {
            method: sent.method.to_owned(),
            url: format!("https://{}{}", sent.host, sent.path),
            headers,
            body: sent.body.to_vec(),
            timeout: sent.timeout,
        };
        let began = Instant::now();
        match self.0.send(&asked, &["content-length", "content-range"]) {
            Ok(answered) if answered.body.len() <= MAX_ANSWER => Ok(Got { status: answered.status, headers: answered.headers, body: answered.body }),
            Ok(_) => Err(Fault::TooLarge),
            // The network says only that no answer came; one that took the whole time it had is a timeout.
            Err(_) if began.elapsed() + Duration::from_secs(1) >= sent.timeout => Err(Fault::Timeout),
            Err(_) => Err(Fault::Unreachable),
        }
    }
}

/// An IP literal on this computer or a private network, over plain HTTP.
pub struct Plain<'a>(pub &'a Literal);

impl Wire for Plain<'_> {
    fn send(&self, sent: &Sent<'_>) -> Result<Got, Fault> {
        let answered = self.0.call(sent.method, sent.path, sent.headers, sent.body, sent.timeout, MAX_OBJECT + 65_536).map_err(|trouble| match trouble {
            Trouble::Timeout => Fault::Timeout,
            Trouble::TooLarge => Fault::TooLarge,
            Trouble::Unreachable => Fault::Unreachable,
        })?;
        Ok(Got { status: answered.status, headers: answered.headers, body: answered.body })
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_secs())
}

/// A client for one place.
pub struct Client<'a> {
    place: &'a Place,
    signer: &'a Signer,
    wire: &'a dyn Wire,
    clock: &'a (dyn Fn() -> u64 + Sync),
}

/// What a client does on the system's network.
pub fn with_system<T>(opened: &Opened, run: impl FnOnce(&Client<'_>) -> T) -> T {
    let system = System;
    let tls = Tls(&system);
    match &opened.place.endpoint {
        Site::Tls { .. } => run(&Client { place: &opened.place, signer: &opened.signer, wire: &tls, clock: &now }),
        Site::Plain(literal) => run(&Client { place: &opened.place, signer: &opened.signer, wire: &Plain(literal), clock: &now }),
    }
}

impl<'a> Client<'a> {
    /// A client over `wire`, with `clock` for the seconds a signature carries.
    pub fn new(place: &'a Place, signer: &'a Signer, wire: &'a dyn Wire, clock: &'a (dyn Fn() -> u64 + Sync)) -> Self {
        Self { place, signer, wire, clock }
    }

    /// The host header and the path of an object: the bucket in the path, except a name over TLS the place says to reach as `<bucket>.<host>`.
    fn address(&self, object: &str) -> (String, String) {
        let virtual_host = !self.place.path_style && matches!(self.place.endpoint, Site::Tls { .. });
        if virtual_host {
            (format!("{}.{}", self.place.bucket, self.place.endpoint.host()), sigv4::encode_path(&format!("/{object}")))
        } else {
            (self.place.endpoint.host(), sigv4::encode_path(&format!("/{}/{object}", self.place.bucket)))
        }
    }

    fn call(&self, method: &str, object: &str, extra: &[(&str, &str)], body: &[u8], timeout: Duration) -> Result<Got, Fault> {
        let (host, path) = self.address(object);
        let payload = if body.is_empty() { EMPTY_SHA256.to_owned() } else { sigv4::sha256_hex(body) };
        let mut headers: Vec<(&str, &str)> = vec![("host", &host)];
        headers.extend_from_slice(extra);
        let signed = self.signer.sign(method, &path, &headers, &payload, (self.clock)());
        headers.push(("x-amz-content-sha256", &payload));
        headers.push(("x-amz-date", &signed.amz_date));
        headers.push(("authorization", &signed.authorization));
        self.wire.send(&Sent { method, host: &host, path: &path, headers: &headers, body, timeout })
    }

    /// Puts `bytes` as a new object (`if-none-match: *`).
    ///
    /// # Errors
    /// [`Fault`].
    pub fn put(&self, object: &str, bytes: &[u8]) -> Result<(), Fault> {
        if bytes.len() > MAX_OBJECT {
            return Err(Fault::TooLarge);
        }
        let got = self.call("PUT", object, &[("content-type", "application/octet-stream"), ("if-none-match", "*")], bytes, upload_timeout(bytes.len()))?;
        match got.status {
            200 | 201 | 204 => Ok(()),
            _ => Err(fault_of(&got)),
        }
    }

    /// The whole object.
    ///
    /// # Errors
    /// [`Fault`].
    pub fn get(&self, object: &str) -> Result<Vec<u8>, Fault> {
        let got = self.call("GET", object, &[], &[], READ_TIME)?;
        match got.status {
            200 => Ok(got.body),
            _ => Err(fault_of(&got)),
        }
    }

    /// Bytes `first` to `last` of the object, inclusive.
    ///
    /// # Errors
    /// [`Fault::RangeIgnored`] for an answer that is the whole object, [`Fault`].
    pub fn range(&self, object: &str, first: u64, last: u64) -> Result<Vec<u8>, Fault> {
        let range = format!("bytes={first}-{last}");
        let got = self.call("GET", object, &[("range", &range)], &[], READ_TIME)?;
        match got.status {
            206 => Ok(got.body),
            200 => Err(Fault::RangeIgnored),
            _ => Err(fault_of(&got)),
        }
    }

    /// The object's size in bytes.
    ///
    /// # Errors
    /// [`Fault::NotFound`] for none, [`Fault`].
    pub fn head(&self, object: &str) -> Result<u64, Fault> {
        let got = self.call("HEAD", object, &[], &[], QUICK_TIME)?;
        match got.status {
            200 => got.header("content-length").and_then(|length| length.parse().ok()).ok_or(Fault::Other(200)),
            _ => Err(fault_of(&got)),
        }
    }

    /// Deletes the object; one that is not there is as deleted.
    ///
    /// # Errors
    /// [`Fault`].
    pub fn delete(&self, object: &str) -> Result<(), Fault> {
        let got = self.call("DELETE", object, &[], &[], QUICK_TIME)?;
        match got.status {
            200 | 202 | 204 | 404 => Ok(()),
            _ => Err(fault_of(&got)),
        }
    }
}

/// The `<Code>` an S3 error body names, if it has one in its first 4 KiB.
fn error_code(body: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(&body[..body.len().min(4096)]);
    let start = text.find("<Code>")? + "<Code>".len();
    let end = text[start..].find("</Code>")? + start;
    Some(text[start..end].to_owned())
}

fn fault_of(got: &Got) -> Fault {
    let code = error_code(&got.body).unwrap_or_default();
    match (got.status, code.as_str()) {
        (_, "NoSuchBucket") => Fault::NoBucket,
        (_, "AuthorizationHeaderMalformed" | "IllegalLocationConstraintException" | "PermanentRedirect" | "AuthorizationQueryParametersError")
        | (301 | 307 | 308, _) => Fault::WrongRegion,
        (_, "RequestTimeTooSkewed") => Fault::Other(got.status),
        (401 | 403, _) => Fault::Denied,
        (404, _) => Fault::NotFound,
        (412, _) | (_, "PreconditionFailed") => Fault::Exists,
        (416, _) => Fault::Range,
        (429, _) | (_, "SlowDown" | "TooManyRequests" | "RequestLimitExceeded") => Fault::Throttled,
        (500..=599, _) => Fault::Server(got.status),
        (status, _) => Fault::Other(status),
    }
}

#[cfg(test)]
mod tests;
