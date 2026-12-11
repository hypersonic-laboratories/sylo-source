//! The round trip the window runs before it keeps a bucket: a random object put, read whole, read in part, deleted and found gone.
//!
//! It says which step failed and why in a few fixed words (`Failed`), never a body of the bucket's answer, and always tries to delete what it put.

use super::s3::{self, Client, Fault};
use super::store::Opened;
use crate::home::keeper::fill_random;

/// The size of the test object, and the part of it the range step reads (bytes 1000 to 1999).
const SIZE: usize = 64 * 1024;
const FIRST: u64 = 1000;
const LAST: u64 = 1999;

/// Which step failed and why.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Failed {
    /// `put`, `get`, `range` or `delete`.
    pub step: &'static str,
    /// `unreachable`, `denied`, `no_bucket`, `wrong_region`, `mismatch`, `range_ignored`, `timeout` or `failed`.
    pub code: &'static str,
    /// The bucket's status for a `failed` answer.
    pub status: Option<u16>,
}

fn why(step: &'static str, fault: Fault) -> Failed {
    let (code, status) = match fault {
        Fault::Unreachable => ("unreachable", None),
        Fault::Timeout => ("timeout", None),
        Fault::Denied => ("denied", None),
        Fault::NoBucket => ("no_bucket", None),
        Fault::WrongRegion => ("wrong_region", None),
        Fault::RangeIgnored => ("range_ignored", None),
        Fault::Server(status) | Fault::Other(status) => ("failed", Some(status)),
        Fault::NotFound => ("failed", Some(404)),
        Fault::Exists => ("failed", Some(412)),
        Fault::Range => ("failed", Some(416)),
        Fault::Throttled => ("failed", Some(429)),
        Fault::TooLarge => ("failed", None),
    };
    Failed { step, code, status }
}

/// The check against the place `opened` names, over the system's network or the plain client its endpoint says.
///
/// # Errors
/// [`Failed`], after a best effort to delete the test object.
pub fn run(opened: &Opened) -> Result<(), Failed> {
    let mut random = [0_u8; 16];
    let mut payload = vec![0_u8; SIZE];
    if fill_random(&mut random).is_err() || fill_random(&mut payload).is_err() {
        return Err(Failed { step: "put", code: "failed", status: None });
    }
    let object = format!("sylo/check-{}", crate::hands::b64u::encode(&random));
    s3::with_system(opened, |client| round_trip(client, &object, &payload))
}

/// The four steps on `object` through `client`.
///
/// # Errors
/// [`Failed`].
pub fn round_trip(client: &Client<'_>, object: &str, payload: &[u8]) -> Result<(), Failed> {
    let result = steps(client, object, payload);
    if result.is_err() {
        // What was put is not left behind when a later step fails; a failed put has nothing to delete, and the answer stays the first failure.
        let _ = client.delete(object);
    }
    result
}

fn steps(client: &Client<'_>, object: &str, payload: &[u8]) -> Result<(), Failed> {
    client.put(object, payload).map_err(|fault| why("put", fault))?;
    let whole = client.get(object).map_err(|fault| why("get", fault))?;
    if whole != payload {
        return Err(Failed { step: "get", code: "mismatch", status: None });
    }
    let part = client.range(object, FIRST, LAST).map_err(|fault| why("range", fault))?;
    if part != payload[FIRST as usize..=LAST as usize] {
        return Err(Failed { step: "range", code: "mismatch", status: None });
    }
    client.delete(object).map_err(|fault| why("delete", fault))?;
    match client.head(object) {
        Err(Fault::NotFound) => Ok(()),
        // A delete the bucket answered and did not do.
        Ok(_) => Err(Failed { step: "delete", code: "failed", status: None }),
        Err(fault) => Err(why("delete", fault)),
    }
}
