//! The address of a service that is not a model app but is reached by the model apps' rule: `http://<IP literal>:<port>` on this computer or a private
//! network, never an address that names a cloud's metadata service, over the plain client that follows no redirect and resolves no name. A bucket the person
//! runs on their own network (MinIO) uses it. Everything about the address stays here, so that no other module names a target.

use std::time::Duration;

use super::http::{self, Deadline, Failure, Request, Waits};
use super::target::{Endpoint as Dial, Target};

/// An address of that kind, without a path, a query or a fragment.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Literal(Target);

/// What one call got back.
pub struct Answer {
    pub status: u16,
    /// By lowercase name.
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

/// Why a call got no answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trouble {
    Unreachable,
    Timeout,
    /// The answer was longer than the most asked for.
    TooLarge,
}

impl Literal {
    /// `text` as an address, for a computer whose runtime listens on `runtime` (0 where it doesn't), or none when it is not one this computer dials.
    pub fn parse(text: &str, runtime: u16) -> Option<Self> {
        let target = Target::parse(text, runtime).ok()?;
        (target.prefix().is_empty() && !text.trim_end_matches('/').contains(['?', '#'])).then_some(Self(target))
    }

    /// The address as `parse` reads it back.
    pub fn canonical(&self) -> String {
        let host = self.0.host_text();
        if host.contains(':') { format!("http://[{host}]:{}", self.0.port()) } else { format!("http://{host}:{}", self.0.port()) }
    }

    /// The `host` header of a request to it.
    pub fn authority(&self) -> String {
        self.0.host_header()
    }

    /// One request, with `timeout` for the first byte and for the body, and at most `most` bytes of answer.
    ///
    /// # Errors
    /// [`Trouble`] when no answer came in time, or came too long.
    pub fn call(&self, method: &str, path: &str, headers: &[(&str, &str)], body: &[u8], timeout: Duration, most: usize) -> Result<Answer, Trouble> {
        let body = (!body.is_empty()).then_some(body);
        let request = Request::with(method, Dial::of(&self.0), path, headers, body);
        let waits = Waits { connect: Duration::from_secs(5), first_byte: timeout, idle: Duration::from_secs(30) };
        let response = http::send(&request, waits).map_err(|failure| if failure == Failure::Timeout { Trouble::Timeout } else { Trouble::Unreachable })?;
        let (status, headers) = (response.status, response.headers.clone());
        let body = response.body.bytes_until(most, Deadline::after(timeout)).map_err(|error| {
            if http::timed_out(&error) || error.kind() == std::io::ErrorKind::TimedOut {
                Trouble::Timeout
            } else if error.kind() == std::io::ErrorKind::InvalidData {
                Trouble::TooLarge
            } else {
                Trouble::Unreachable
            }
        })?;
        Ok(Answer { status, headers, body })
    }
}
