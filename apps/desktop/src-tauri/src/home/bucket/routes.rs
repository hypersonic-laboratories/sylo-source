//! The bridge's `/places` and `/place/<id>/...` (home spec, rule 76): what the runtime asks of a place, answered here and nowhere else.
//!
//! The runtime names a place by its id and an object by its blob id. It never gives an endpoint, a bucket or a key, and is never told one: the place is
//! read from the places file per call (`store::Buckets`), and the key signs inside `s3` and goes nowhere else. At most two calls are in flight, so the
//! bodies in memory are at most two blobs.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::json;

use super::s3::{self, Fault, MAX_OBJECT};
use super::sigv4;
use super::store::{Buckets, Forgot, Missing, id_ok};
use crate::home::operations::{Call, Operation, Reply};

/// The most calls to a place at once.
const IN_FLIGHT: usize = 2;
/// The prefix of every object this app keeps in a bucket.
const PREFIX: &str = "sylo/";

/// Free bytes of the disk the home is on, if the system can say.
pub type Free = Arc<dyn Fn() -> Option<u64> + Send + Sync>;

/// The places of one home and what answers for them.
pub struct Routes {
    buckets: Buckets,
    free: Free,
    busy: AtomicUsize,
}

impl std::fmt::Debug for Routes {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Routes").finish_non_exhaustive()
    }
}

/// A slot among the two; given back when dropped.
struct Slot<'a>(&'a AtomicUsize);

impl<'a> Slot<'a> {
    fn take(busy: &'a AtomicUsize) -> Option<Self> {
        let before = busy.fetch_add(1, Ordering::SeqCst);
        if before >= IN_FLIGHT {
            busy.fetch_sub(1, Ordering::SeqCst);
            return None;
        }
        Some(Self(busy))
    }
}

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// A blob id as the runtime makes them: 1 to 64 of letters, digits, `_` and `-`.
pub fn blob_id_ok(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

impl Routes {
    pub fn new(buckets: Buckets, free: Free) -> Self {
        Self { buckets, free, busy: AtomicUsize::new(0) }
    }

    /// The places the file holds, for the window.
    pub const fn buckets(&self) -> &Buckets {
        &self.buckets
    }

    /// The disk's free bytes.
    pub fn free(&self) -> u64 {
        (self.free)().unwrap_or(0)
    }

    /// The answer to `operation`; `runtime` is the runtime's own port (0 while it does not listen).
    pub fn answer(&self, operation: Operation, call: &Call<'_>, runtime: u16) -> Reply {
        match operation {
            Operation::Places => self.list(runtime),
            Operation::Emptied => self.emptied(call, runtime),
            Operation::Place => self.place(call, runtime),
            _ => Reply::error(404, "unknown_operation"),
        }
    }

    /// `{"free", "places": [{"id", "name", "role", "capacity", "leaving"}]}`: nothing of where a place is or how it is reached.
    fn list(&self, runtime: u16) -> Reply {
        let places: Vec<_> = self
            .buckets
            .places(runtime)
            .iter()
            .map(|place| json!({ "id": place.id, "name": place.name, "role": "store", "capacity": place.capacity, "leaving": place.leaving }))
            .collect();
        Reply::json(200, &json!({ "free": self.free(), "places": places }))
    }

    fn emptied(&self, call: &Call<'_>, runtime: u16) -> Reply {
        let Some((id, _)) = split(call.target) else { return Reply::error(404, "not_found") };
        if !id_ok(id) {
            return Reply::error(404, "no_place");
        }
        match self.buckets.forget(id, runtime) {
            Ok(Forgot::Done) => nothing(204),
            Ok(Forgot::NoPlace) => Reply::error(404, "no_place"),
            Ok(Forgot::NotLeaving) => Reply::error(409, "not_leaving"),
            Err(_) => Reply::error(503, "unavailable"),
        }
    }

    fn place(&self, call: &Call<'_>, runtime: u16) -> Reply {
        let Some((id, blob)) = split(call.target) else { return Reply::error(404, "not_found") };
        if !blob_id_ok(blob) {
            return Reply::error(400, "invalid_name");
        }
        if !id_ok(id) {
            return Reply::error(404, "no_place");
        }
        let Some(_slot) = Slot::take(&self.busy) else { return Reply::error(429, "busy") };
        let opened = match self.buckets.read(id, runtime) {
            Ok(opened) => opened,
            Err(Missing::NoPlace) => return Reply::error(404, "no_place"),
            Err(Missing::NotSet) => return Reply::error(503, "not_set"),
        };
        let object = format!("{PREFIX}{blob}");
        s3::with_system(&opened, |client| match call.method {
            "PUT" => {
                // Nothing new lands in a bucket that is being removed: the runtime counts what it has under way there and holds `emptied` until it is kept.
                if opened.place.leaving {
                    return Reply::error(507, "full");
                }
                if call.body.len() > MAX_OBJECT {
                    return Reply::error(413, "too_large");
                }
                let said = header(call, "x-sylo-sha256");
                if !said.is_some_and(|said| said.eq_ignore_ascii_case(&sigv4::sha256_hex(call.body))) {
                    return Reply::error(400, "digest_mismatch");
                }
                client.put(&object, call.body).map_or_else(failed, |()| nothing(201))
            }
            "GET" => match header(call, "range") {
                None => client.get(&object).map_or_else(failed, |bytes| bytes_reply(200, bytes)),
                Some(range) => match byte_range(range) {
                    None => Reply::error(416, "range"),
                    Some((first, last)) => client.range(&object, first, last).map_or_else(failed, |bytes| bytes_reply(206, bytes)),
                },
            },
            "HEAD" => client.head(&object).map_or_else(failed, |length| Reply {
                status: 200,
                headers: vec![(String::from("x-sylo-length"), length.to_string())],
                body: Vec::new(),
            }),
            "DELETE" => client.delete(&object).map_or_else(failed, |()| nothing(204)),
            _ => Reply::error(404, "not_found"),
        })
    }
}

fn nothing(status: u16) -> Reply {
    Reply { status, headers: Vec::new(), body: Vec::new() }
}

fn bytes_reply(status: u16, body: Vec<u8>) -> Reply {
    Reply { status, headers: vec![(String::from("content-type"), String::from("application/octet-stream"))], body }
}

fn header<'a>(call: &'a Call<'_>, name: &str) -> Option<&'a str> {
    call.headers.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
}

/// The place and the last part of `/place/<id>/<last>`, the target's query dropped.
fn split(target: &str) -> Option<(&str, &str)> {
    let path = target.split_once('?').map_or(target, |(path, _)| path);
    let mut parts = path.strip_prefix("/place/")?.split('/');
    let (id, last) = (parts.next()?, parts.next()?);
    parts.next().is_none().then_some((id, last))
}

/// `bytes=a-b` with `a <= b` and at most a blob's size.
fn byte_range(text: &str) -> Option<(u64, u64)> {
    let (first, last) = text.strip_prefix("bytes=")?.split_once('-')?;
    let (first, last): (u64, u64) = (first.parse().ok()?, last.parse().ok()?);
    (first <= last && last - first < MAX_OBJECT as u64).then_some((first, last))
}

/// What a bucket's failure is to the runtime: the volume's own codes.
fn failed(fault: Fault) -> Reply {
    match fault {
        Fault::NotFound => Reply::error(404, "not_found"),
        Fault::Exists => Reply::error(409, "exists"),
        Fault::Range => Reply::error(416, "range"),
        Fault::TooLarge => Reply::error(413, "too_large"),
        Fault::Server(507) => Reply::error(507, "full"),
        Fault::Throttled => Reply::error(429, "rate_limited"),
        Fault::Denied => Reply::error(403, "denied"),
        Fault::Unreachable | Fault::Timeout | Fault::NoBucket | Fault::WrongRegion | Fault::Server(_) | Fault::Other(_) | Fault::RangeIgnored => {
            Reply::error(503, "unavailable")
        }
    }
}

#[cfg(test)]
mod tests;
