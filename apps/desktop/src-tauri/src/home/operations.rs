//! What the runtime asks the agent and what it is answered, whichever way the question comes: the fixed list of operations, one request as the
//! bridge read it, its answer, and who answers. The bridge reads and writes these on the runtime's connection; the keeper answers them, and
//! knows nothing of the connection.

use crate::local_model::http::Cancel;

/// The key-release binding's routes the keeper answers under `/release` (home spec, rules 35 and 42).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Release {
    /// `POST /release/v1/redeem/{account}`.
    Redeem,
    /// `POST /release/v1/stamp/{account}`.
    Stamp,
    /// `GET /release/v1/state/{account}`.
    State,
    /// `POST /release/v1/cancel/{account}`.
    Cancel,
    /// Any other path under `/release`: 404.
    Other,
}

/// The runtime's operations, the only ones answered.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Operation {
    /// `GET /health`: the agent is there.
    Health,
    /// `/backend/<target>`: one of the account's routes at the backend, which the keeper signs as a host request (rule 34).
    Backend,
    /// `/release/...`: a home's release and the binding's other routes (rules 35 and 42).
    Release(Release),
    /// `POST /ticket` (rule 41).
    Ticket,
    /// `POST /tunnel-proof` (rule 41).
    TunnelProof,
    /// `POST /clock` (rule 42).
    Clock,
    /// `GET /local` (rule 43).
    Local,
    /// `POST /move`: a move's keys (rule 51).
    Move,
    /// `POST /model`: one call to the person's own model app on this computer, answered as the app streams it (rule 74).
    Model,
    /// `POST /report`: one of the runtime's error reports, a Sentry envelope, scrubbed again and sent on to the team's tracker (rule 75).
    Report,
    /// `GET /places`: the places the person gave this Sylo for its files, content-free (rule 76).
    Places,
    /// `PUT`, `GET`, `HEAD` or `DELETE /place/<id>/<blob id>`: one sealed blob at one place (rule 76).
    Place,
    /// `POST /place/<id>/emptied`: a place being removed holds nothing more, so its key is forgotten (rule 76).
    Emptied,
}

/// The largest blob a place takes or gives: a blob of 64 MiB, as the runtime's blobs and the backend's are.
pub const MAX_BLOB_BYTES: usize = 67_108_864;

impl Operation {
    /// The most a request of this operation may carry: its route's limit.
    pub const fn body_limit(self) -> usize {
        match self {
            Self::Health | Self::Local | Self::Places | Self::Emptied | Self::Release(Release::State | Release::Other) => 0,
            Self::Place => MAX_BLOB_BYTES,
            Self::Backend => super::keeper::host::MAX_BODY,
            Self::Model => 8 * 1024 * 1024,
            Self::Report => 65_536,
            Self::Release(Release::Redeem) => 16_384,
            Self::Release(Release::Stamp) | Self::Ticket | Self::TunnelProof | Self::Clock | Self::Move => 8192,
            Self::Release(Release::Cancel) => 3_145_728,
        }
    }

    /// The operation's number in the agent's log.
    pub const fn number(self) -> u64 {
        match self {
            Self::Health => 1,
            Self::Backend => 2,
            Self::Release(Release::Redeem) => 3,
            Self::Release(Release::Stamp) => 4,
            Self::Release(Release::State) => 5,
            Self::Release(Release::Cancel) => 6,
            Self::Release(Release::Other) => 7,
            Self::Ticket => 8,
            Self::TunnelProof => 9,
            Self::Clock => 10,
            Self::Local => 11,
            Self::Move => 12,
            Self::Model => 13,
            Self::Report => 14,
            Self::Places => 15,
            Self::Place => 16,
            Self::Emptied => 17,
        }
    }
}

/// The operation `method` and `target` name, if it is one of them.
pub fn operation(method: &str, target: &str) -> Option<Operation> {
    let path = target.split_once('?').map_or(target, |(path, _)| path);
    if path.split('/').any(|part| part == ".." || part == ".") || path.contains("//") {
        return None;
    }
    match (method, path) {
        ("GET", "/health") => Some(Operation::Health),
        ("GET" | "POST" | "PUT" | "DELETE", path) if path.starts_with("/backend/") && path.len() > "/backend/".len() => Some(Operation::Backend),
        ("POST", "/ticket") => Some(Operation::Ticket),
        ("POST", "/tunnel-proof") => Some(Operation::TunnelProof),
        ("POST", "/clock") => Some(Operation::Clock),
        ("GET", "/local") => Some(Operation::Local),
        ("POST", "/move") => Some(Operation::Move),
        ("POST", "/model") => Some(Operation::Model),
        ("POST", "/report") => Some(Operation::Report),
        ("GET", "/places") => Some(Operation::Places),
        ("POST", path) if place_path(path, "emptied") => Some(Operation::Emptied),
        ("PUT" | "GET" | "HEAD" | "DELETE", path)
            if path.starts_with("/place/") && path.split('/').count() == 4 && path.split('/').skip(2).all(|part| !part.is_empty()) =>
        {
            Some(Operation::Place)
        }
        (method, path) if path.starts_with("/release/") => Some(Operation::Release(release(method, path))),
        _ => None,
    }
}

/// Whether `path` is `/place/<id>/<last>`.
fn place_path(path: &str, last: &str) -> bool {
    let parts: Vec<&str> = path.split('/').collect();
    matches!(parts.as_slice(), [_, "place", id, end] if !id.is_empty() && *end == last)
}

/// The binding's route a path under `/release` names: `/release/v1/<route>/<account>`, with the route's method.
fn release(method: &str, path: &str) -> Release {
    let parts: Vec<&str> = path.split('/').collect();
    let [_, "release", "v1", route, account] = parts.as_slice() else { return Release::Other };
    if account.is_empty() {
        return Release::Other;
    }
    match (method, *route) {
        ("POST", "redeem") => Release::Redeem,
        ("POST", "stamp") => Release::Stamp,
        ("GET", "state") => Release::State,
        ("POST", "cancel") => Release::Cancel,
        _ => Release::Other,
    }
}

/// One request the bridge read: its method and target, its headers (names in lowercase) and its body.
#[derive(Debug)]
pub struct Call<'a> {
    pub method: &'a str,
    pub target: &'a str,
    pub headers: &'a [(String, String)],
    pub body: &'a [u8],
}

/// An answer: its status, its headers beside the bridge's own framing, and its body.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reply {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Reply {
    /// A JSON answer.
    pub fn json(status: u16, body: &serde_json::Value) -> Self {
        Self { status, headers: vec![(String::from("content-type"), String::from("application/json"))], body: body.to_string().into_bytes() }
    }

    /// `{"error": code}` with `status`.
    pub fn error(status: u16, code: &str) -> Self {
        Self::json(status, &serde_json::json!({ "error": code }))
    }
}

/// An answer whose body is written as it is read, with no length: its status, the headers it passes on, and where its body comes from. The
/// connection's close ends it, so a body cut short and a body that ended look alike to the runtime, which the model's own last piece tells apart.
pub struct Streamed {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Box<dyn std::io::Read + Send>,
}

/// What an operation is answered with: all at once, or streamed.
pub enum Answered {
    Whole(Reply),
    Stream(Streamed),
}

/// What answers the operations the bridge doesn't answer itself: the keeper.
pub trait Answerer: Send + Sync {
    fn answer(&self, operation: Operation, call: &Call<'_>) -> Reply;

    /// The answer the bridge writes: `answer`'s, whole, unless the operation streams. `cancel` is fired when the caller is gone or the call has had all
    /// the time it may take (an operation that waits on something outside the keeper holds it and stops waiting when it fires).
    fn answer_with(&self, operation: Operation, call: &Call<'_>, _cancel: &Cancel) -> Answered {
        Answered::Whole(self.answer(operation, call))
    }
}

/// An agent with no keeper: no backend, release or signature is to be had, which the runtime takes as the keeper being out of reach.
#[derive(Debug, Default)]
pub struct Unkept;

impl Answerer for Unkept {
    fn answer(&self, operation: Operation, _call: &Call<'_>) -> Reply {
        match operation {
            Operation::Release(Release::Other) => Reply::error(404, "not_found"),
            _ => Reply::error(503, "unavailable"),
        }
    }
}
