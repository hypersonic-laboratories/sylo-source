//! The frames between this host and your Sylo (docs/specs/client-protocol/v1.md, "Device hosts", rules 74 to 88), read and written as
//! `@sylo/protocol/client/codec` reads and writes them, so both sides take and refuse the same frames. Text is strict JSON (rule 2), a
//! member a frame's table doesn't list is refused (rule 4), no member takes `null`, and every length of text is in code points.
//!
//! Frames carry the person's content (arguments, results, the device's label), so the types that hold any show only their ids, codes and
//! sizes when debug-printed, and never their text.

use std::collections::BTreeSet;
use std::fmt;

use serde::de::{self, DeserializeOwned, Deserializer, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::code::{self, CodeEvent};
use super::policy;

/// The protocol's major version, `v` in every frame.
pub const MAJOR: u64 = 1;
/// The lowest minor a host connection speaks: device hosts came in 1.1, and 1.2 added nothing a host sends or gets.
pub const MINOR: u64 = 1;
/// The minor this host asks for in its `hello`: 1.254 lets a host hand over a finished coding session's digest and hears how it went (`host_unit` and `host_unit_result`, client protocol rule 1076, device host rule 118; no member of a frame to a host is newer than 1.136, so asking for more changes none of what it is sent), 1.210 lets a run's model's `sylo` call reach the server (`command` and `command_over`, client protocol rules 1036 and 1037; no member of a frame to a host is newer than 1.136, so asking for more changes none of what it is sent), 1.136 lets a call carry the lifts of the person's yes (`lift`, rule 26.13) and a result say why a call is held (`held`) and which lift it used (`lifted`), 1.128 lets a call say its work read content from outside (`readOutside`, rule 26), 1.121 adds a host's proof and the sends and deletes its device signs (rules 972 to 977), 1.91 the
/// number of a `host_code` and its result (rules 882 to 884), 1.85 `host_code` (rules 845 and 846) and 1.84 lets a host say which computer it runs
/// on (`machine`, rule 825). A server of a lower minor welcomes it at its own (rule 10), and the host then says none of what it lacks.
pub const HELLO_MINOR: u64 = HOST_UNIT_MINOR;
/// The first minor whose `welcome` carries a host the activation key and whose `host_hello` carries `proof`, and that sends a prepare and a
/// commit (rules 972 to 977).
pub const PROOF_MINOR: u64 = 121;
/// The first minor whose `host_call` may carry `readOutside`: your Sylo sends it to no connection that speaks less, whose frame check would refuse it.
pub const READ_MINOR: u64 = 128;
/// The first minor whose `host_call` may carry `lift` and whose `host_result` may carry `held` and `lifted` (rule 26.13): your Sylo sends a lift
/// to no connection that speaks less, whose frame check would refuse it.
pub const LIFT_MINOR: u64 = 136;
/// The most lifts one call carries.
pub const MAX_LIFTS: usize = 4;
/// The most fields a held record carries, and the most a field's value may be in UTF-16 units (rule 26.13).
pub const MAX_HELD_FIELDS: usize = 64;
pub const MAX_HELD_VALUE: usize = 4000;
/// The longest id of a lift, a value token's length.
const MAX_LIFT_ID: usize = 32;
/// The length of a digest in base64url: a SHA-256, without padding.
pub const DIGEST_CHARS: usize = 43;
/// A host proof's and an approval's longest base64url: 2048 bytes (the crypto objects spec, rule 49).
pub const MAX_PROOF_TEXT: usize = 2732;
/// A prepare's action object's longest base64url: 65536 bytes (rule 975).
pub const MAX_ACTION_TEXT: usize = 87_384;
/// The first minor whose `host_hello` may carry `machine`.
pub const MACHINE_MINOR: u64 = 84;
/// The first minor that takes `host_code` (rules 845 and 846): a host sends none to a server that speaks less, which would refuse the type.
pub const CODE_MINOR: u64 = 85;
/// The first minor that takes `seq` in a `host_code` and its event `result` (rules 882 to 884): a host sends neither to a server that speaks
/// less, which would refuse the frame.
pub const CODE_REPORT_MINOR: u64 = 91;
/// The first minor that takes the events `command` and `command_over` of a `host_code` (rule 850 and the device-host spec's rule 112): a
/// host tells none to a server that speaks less, which would refuse the event.
pub const CODE_COMMAND_MINOR: u64 = 210;
/// The first minor that takes `host_unit` and answers it with `host_unit_result` (client protocol rule 1076): a host sends none to a server that
/// speaks less, which would refuse the type.
pub const HOST_UNIT_MINOR: u64 = 257;
/// The most turns one `host_unit` carries, the longest `person`, `reply` and `folder` and `work` line of one, and the most `work` lines of a turn, all in UTF-16 units.
pub const MAX_UNIT_TURNS: usize = 16;
pub const MAX_UNIT_PERSON: usize = 600;
pub const MAX_UNIT_REPLY: usize = 1000;
pub const MAX_UNIT_WORK_LINES: usize = 6;
pub const MAX_UNIT_WORK: usize = 120;
pub const MAX_UNIT_FOLDER: usize = 200;
/// The longest id of a handover.
pub const MAX_UNIT_ID: usize = 64;
/// The longest `command` of a `command` event, in UTF-16 units (the same as `code::mcp::MAX_COMMAND`).
pub const MAX_CODE_COMMAND: usize = 4000;
/// The highest `seq` a report carries (rule 882).
pub const MAX_CODE_SEQ: u64 = 2_147_483_647;
/// The longest `text` of a `result`, in UTF-16 units (rule 883).
pub const MAX_CODE_RESULT_TEXT: usize = 8000;
/// The largest frame, in UTF-8 bytes (rule 1).
pub const MAX_FRAME_BYTES: usize = 131_072;
/// The exact keepalive texts (rule 44).
pub const PING: &str = r#"{"v":1,"type":"ping"}"#;
pub const PONG: &str = r#"{"v":1,"type":"pong"}"#;
/// The longest text a `done` result holds, in code points.
pub const MAX_RESULT_TEXT: usize = 20_000;
/// The longest label of a host, in code points.
pub const MAX_LABEL: usize = 40;

// JavaScript's safe integers: rule 2's range for every number.
const MAX_SAFE: u64 = 9_007_199_254_740_991;
const MAX_ID: usize = 64;
const MAX_OPS: usize = 128;
const MAX_OP: usize = 32;
const MAX_CODE: usize = 48;
const MAX_DETAIL: usize = 32;

// A `host_hello` lists every op of the table (rule 77) and a host that lists more than `MAX_OPS` is refused whole: the table outgrowing the spec's limit
// is a build error here, never a host nobody can connect. The spec's `ops` row and the shared vectors (at the limit, over it) are where the number lives.
const _: () = {
    assert!(super::ops::OPS.len() <= MAX_OPS, "the op table is longer than a host_hello may list: raise the limit in the spec first");
    let mut index = 0;
    while index < super::ops::OPS.len() {
        assert!(super::ops::OPS[index].name.len() <= MAX_OP, "an op name is longer than a host_hello token may be");
        index += 1;
    }
};
const SECRET_LENGTH: usize = 43;
const MAX_ACTIVATION_KEY: usize = 1024;
const MIN_BUDGET_MS: u64 = 1000;
const MAX_BUDGET_MS: u64 = 780_000;
// 65 minutes, for a `code_exec` alone: a program that runs up to an hour and its Ask (change `host-unpaced`). Every other call keeps 13 minutes.
const MAX_PROGRAM_BUDGET_MS: u64 = 3_900_000;
const MAX_ARGS: usize = 16;
const MAX_ARG_NAME: usize = 32;
const MAX_ARG_TEXT: usize = 20_000;
const MAX_ARGS_TEXT: usize = 24_000;
// The one string that may pass `MAX_ARG_TEXT`: `data`, a part of an attachment, in base64url (change `host-attach-wide`); bounded on its own, not counted in `MAX_ARGS_TEXT`.
const MAX_WIDE_ARG_DATA: usize = 87_382;
const MAX_ARG_ITEMS: usize = 20;
const MAX_ARG_ITEM: usize = 254;
const MAX_CODE_TOOL: usize = 64;
const MAX_CODE_INPUT: usize = 8000;
const MIN_CODE_WAIT_MS: u64 = 60_000;
const MAX_CODE_WAIT_MS: u64 = 600_000;
const MAX_CODE_CURSOR: u64 = 1_000_000;
const CODE_REQUEST_LENGTH: usize = 22;

/// A WebSocket message as the socket hands it over: text, or binary data of some length, which is never a frame.
#[derive(Clone, Copy)]
pub enum Message<'a> {
    Text(&'a str),
    Binary(usize),
}

/// The refusal codes of the spec's error table, in the order a receiver checks for them. The two phase codes are the server's, and reach a
/// host only in an `error` frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    FrameTooLarge,
    Malformed,
    UnsupportedVersion,
    UnknownFrame,
    HelloRequired,
    HelloRepeated,
    InvalidFrame,
    /// The relay of a Sylo that lives on a computer, refusing a host (client protocol, rule 957): it reaches a host only in an `error` frame.
    HomeUpdateNeeded,
}

impl ErrorCode {
    pub const fn name(self) -> &'static str {
        match self {
            Self::FrameTooLarge => "frame_too_large",
            Self::Malformed => "malformed",
            Self::UnsupportedVersion => "unsupported_version",
            Self::UnknownFrame => "unknown_frame",
            Self::HelloRequired => "hello_required",
            Self::HelloRepeated => "hello_repeated",
            Self::InvalidFrame => "invalid_frame",
            Self::HomeUpdateNeeded => "home_update_needed",
        }
    }
}

/// The system a host runs on: a Mac; from minor 94, the code host in the person's box (rule 887), which your Sylo links itself; and a Windows PC,
/// whose `hello` says the capability `windows_host`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Platform {
    Macos,
    Cloud,
    Windows,
}

/// Ready; the device's screen is locked; or paused by the person.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HostState {
    Ready,
    Locked,
    Paused,
}

/// An Ask for a call opened, or closed (rule 83).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AskEvent {
    Asking,
    Answered,
}

/// Carried out; refused before it began; failed on the way; or stopped before its commit point.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Done,
    Refused,
    Failed,
    Cancelled,
    /// A prepare asked and signed (rule 975), from minor 121.
    Approved,
}

/// What let the host carry a call out (rule 86).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Grant {
    Policy,
    Task,
    Asked,
}

impl From<policy::Grant> for Grant {
    fn from(grant: policy::Grant) -> Self {
        match grant {
            policy::Grant::Policy => Self::Policy,
            policy::Grant::Task => Self::Task,
            policy::Grant::Asked => Self::Asked,
        }
    }
}

/// What started the work that made a call.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Origin {
    Turn,
    Task,
    Routine,
    Outside,
    Channel,
}

impl Origin {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Turn => "turn",
            Self::Task => "task",
            Self::Routine => "routine",
            Self::Outside => "outside",
            Self::Channel => "channel",
        }
    }
}

/// The call's work was stopped, or the server stopped waiting for it (rule 82).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CancelReason {
    Stopped,
    Budget,
}

// Server to host.

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Welcome {
    pub minor: u64,
    pub latest_seq: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activation_key: Option<String>,
    /// The highest minor the server speaks, which a welcome from minor 10 on carries (rule 10): a host reads none of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_minor: Option<u64>,
    /// The capabilities the server speaks on this connection (client protocol, rule 10), when it names any: `host_readiness` is the one a host reads.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caps: Option<Vec<String>>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ErrorFrame {
    pub code: ErrorCode,
    pub version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_message_id: Option<String>,
}

/// One call: an op of the device-host spec with its arguments, its budget, and the work and origin that made it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HostCall {
    pub call_id: String,
    pub op: String,
    pub args: Map<String, Value>,
    pub budget_ms: u64,
    pub origin: Origin,
    pub work: String,
    /// A prepare's action object, in base64url (rule 975), from minor 121; never with `commit`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    /// A commit's approval id, in base64url (rule 976), from minor 121; never with `action`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    /// Your Sylo says the call's work has read content from outside (the device-host spec, rule 26), from minor 128: only ever `true`. The host
    /// takes it as the fact `readOutside` holds, whatever it read itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_outside: Option<bool>,
    /// The lifts of the person's yes your Sylo holds for a call like this (rule 26.13), from minor 136: one to four, never for work that is not
    /// the person's own turn. The host lets the call by the outside-content rail alone when one names exactly what it would act on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lift: Option<Vec<Lift>>,
}

/// A lift of a held call: its id, and the digest of the target the person agreed to (rule 26.13).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Lift {
    pub id: String,
    pub digest: String,
}

/// One text field of the window a held call acts in: its role, its label when it has one, and its whole value, which may be empty (rule 26.13).
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HeldField {
    pub role: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub value: String,
}

/// What a call that is held would act on, for the line your Sylo shows the person and the digest a lift names (rule 26.13). The app, window,
/// element and fields are the person's content, shown to them in the chat and nowhere else; none is ever a password field's. The fields are
/// every one the digest binds, each whole.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Held {
    pub app: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fields: Vec<HeldField>,
    pub digest: String,
}

// The words are the person's content, so a log or a failed assertion shows which parts a record has and never what they say.
impl fmt::Debug for Held {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Held")
            .field("window", &self.window.is_some())
            .field("element", &self.element.is_some())
            .field("fields", &self.fields.len())
            .field("digest", &self.digest)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HostCancel {
    pub call_id: String,
    pub reason: CancelReason,
}

/// A frame the server sends a host.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ToHost {
    Welcome(Welcome),
    Error(ErrorFrame),
    Pong,
    Call(HostCall),
    Cancel(HostCancel),
    Pause,
    /// How the server took a handover, from minor 257 ([`HOST_UNIT_MINOR`]).
    UnitResult(HostUnitResult),
    /// Whether the person has Remote journal on, from minor 257 ([`HOST_UNIT_MINOR`]).
    Journal(HostJournal),
    /// The signed Remote grant the server holds (device-host rule 122), to a connection whose `welcome` named `remote_grant`.
    Grant(HostGrant),
    /// The data plane: open, feed and close a channel.
    DataOpen(DataOpen),
    DataCredit(DataCredit),
    DataClose(DataClose),
}

// Host to server.

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Hello {
    pub minor: u64,
    pub after_seq: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client: Option<String>,
    /// The capabilities this build speaks (client protocol, rule 10), named only when there is one: a server takes a `host_hello` with `data` or `streams`
    /// only from a connection whose `hello` said `data_plane`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caps: Option<Vec<String>>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HostHello {
    pub host_id: String,
    pub secret: String,
    pub platform: Platform,
    pub label: String,
    pub app: String,
    pub ops: Vec<String>,
    pub state: HostState,
    /// Which computer this is (rule 825), only to a server that speaks minor 84.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub machine: Option<String>,
    /// A host proof the device made for this connection (rule 972), only to a server that speaks minor 121.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proof: Option<String>,
    /// The data plane this host speaks (device-host change `host-data-plane`): its version and the kinds of channel it opens.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<DataAd>,
    /// The channels this host still has open after a link drop, so the server resumes each from `(epoch, seq)` without a backfill.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub streams: Option<Vec<DataStream>>,
}

/// `host_hello.data`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DataAd {
    pub v: u64,
    pub kinds: Vec<String>,
}

/// One channel a host re-announces in `host_hello.streams`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DataStream {
    pub chan: u32,
    pub session: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
    pub epoch: u64,
    pub seq: u64,
}

/// Where a client already is in a stream.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DataSince {
    pub epoch: u64,
    pub seq: u64,
}

/// The server asks the host to open a channel (`data_open`). Every member is listed: one that is not is refused whole, so no argument can widen
/// what the host reads (the scope is the host's own).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DataOpen {
    pub chan: u32,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since: Option<DataSince>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tail: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub around: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
    #[serde(default, rename = "ref", skip_serializing_if = "Option::is_none")]
    pub reference: Option<String>,
    /// Bytes the host may send before it waits for `data_credit` (default [`DATA_CREDIT`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credit: Option<u64>,
    // The five members of `attach_put` (device-host change `host-attach-put`): a file the server hands the host in binary parts. Valid for that kind alone, and required there.
    /// The folder the person approved, as `code_session_attach` takes it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    /// The attachment's id, as `code_session_attach` takes it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attach: Option<String>,
    /// What the file is (`image`, `pdf` or `text`): `kind` is taken by the channel's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub what: Option<String>,
    /// The file's name, one line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// The bytes the parts bring in all.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
}

/// More credit for a channel; zero bytes renews its lease.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DataCredit {
    pub chan: u32,
    pub bytes: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DataClose {
    pub chan: u32,
}

/// The most bytes one `attach_put` brings (the per-kind caps are the attachment store's own).
pub const MAX_ATTACH_PUT_BYTES: u64 = 8 * 1024 * 1024;
/// A channel's default byte credit.
pub const DATA_CREDIT: u64 = 4 * 1024 * 1024;
/// A data frame, on a link whose host advertised the plane, may be this long.
pub const MAX_DATA_FRAME_BYTES: usize = 960 * 1024;
/// The most credit one `data_open` or `data_credit` grants.
pub const MAX_DATA_CREDIT: u64 = 64 * 1024 * 1024;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HostStatus {
    pub state: HostState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ops: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// How Remote stands on this computer (change `host-readiness`): sent only to a server that said it takes it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote: Option<RemoteStatus>,
    /// Said as the Mac goes to sleep, before the link closes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub away: Option<Away>,
}

/// The host's one readiness word, and the time a limit ends where it is known (`until`, only with `limit`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RemoteStatus {
    pub state: crate::code::readiness::Word,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Away {
    Asleep,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HostEvent {
    pub call_id: String,
    pub event: AskEvent,
}

/// A call's one answer. `text` exactly when done, `code` exactly when refused or failed, `detail` only with a code, `grant` only when done.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HostResult {
    pub call_id: String,
    pub outcome: Outcome,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grant: Option<Grant>,
    /// The approval a prepare's device signed (rule 975), exactly with `approved`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval: Option<String>,
    /// What a call refused as `held` would have acted on (rule 26.13), from minor 136; absent when the host can bind no lift to it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held: Option<Box<Held>>,
    /// The id of the one lift this call used (rule 26.13), from minor 136, only with `done` or `failed`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lifted: Option<String>,
}

impl HostResult {
    pub fn done(call_id: &str, text: String, grant: Option<Grant>) -> Self {
        Self {
            call_id: String::from(call_id),
            outcome: Outcome::Done,
            text: Some(text),
            code: None,
            detail: None,
            grant,
            approval: None,
            held: None,
            lifted: None,
        }
    }

    /// Refused before it began, or failed on the way, with a device-host code and, for `needs_permission`, the permission.
    pub fn ended(call_id: &str, outcome: Outcome, code: &str, detail: Option<&str>) -> Self {
        Self {
            call_id: String::from(call_id),
            outcome,
            text: None,
            code: Some(String::from(code)),
            detail: detail.map(String::from),
            grant: None,
            approval: None,
            held: None,
            lifted: None,
        }
    }

    /// A call refused as `held`, with what it would have acted on when a lift can be bound to it (rule 26.13).
    pub fn held(call_id: &str, held: Option<Held>) -> Self {
        Self { held: held.map(Box::new), ..Self::ended(call_id, Outcome::Refused, "held", None) }
    }

    pub fn cancelled(call_id: &str) -> Self {
        Self {
            call_id: String::from(call_id),
            outcome: Outcome::Cancelled,
            text: None,
            code: None,
            detail: None,
            grant: None,
            approval: None,
            held: None,
            lifted: None,
        }
    }

    /// A prepare's answer: the approval its device signed, in base64url (rule 975).
    pub fn approved(call_id: &str, approval: String) -> Self {
        Self {
            call_id: String::from(call_id),
            outcome: Outcome::Approved,
            text: None,
            code: None,
            detail: None,
            grant: None,
            approval: Some(approval),
            held: None,
            lifted: None,
        }
    }
}

/// What a `host_code` frame reports: a question opened, a question settled, or a state changed (rule 846).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CodeReport {
    Request,
    Settled,
    State,
    /// From minor 91, for a run only, once after `state` `ended` (rule 883).
    Result,
    /// From minor 210: the run's model called the `sylo` tool (the device-host spec, rule 112).
    Command,
    /// From minor 210: a `command` is over for the host.
    CommandOver,
    /// For a session only, one the server asked the host to follow (`code_session_follow`, the device-host spec, rules 63 and 65; capability `remote_follow`): its
    /// transcript grew. The session and nothing else.
    Grew,
}

/// How a question of a coding run was settled; `lapsed` is every denial the person didn't make.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CodeAnswer {
    Allow,
    Deny,
    Lapsed,
}

/// Where a coding run, or a session the person started, is. `asking` is for a run, `needs_computer` for a session.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CodeState {
    Working,
    Waiting,
    Asking,
    NeedsComputer,
    Ended,
}

/// A host's report of a coding run or a session (rules 845 and 846), which the server takes only from a host that lists `code_run`. Exactly
/// one of `run` and `session`. A `request` carries `request`, `tool`, `input`, `hash` and `wait_ms`; a `settled` carries `request` and
/// `answer`; a `state` carries `state`, and `exit` only with `ended` for a run.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HostCode {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    pub event: CodeReport,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<CodeAnswer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<CodeState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<u64>,
    /// From minor 91: the report's number in its stream, gap-free (rule 882).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seq: Option<u64>,
    /// From minor 91, with `result` alone: the program's last words (rule 883).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// From minor 210, with `command` and `command_over`: the host's name for a `sylo` call, a request id's shape.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub call: Option<String>,
    /// From minor 210, with `command` alone: the command line the model wrote.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
}

impl HostCode {
    /// A followed session's transcript grew (the device-host spec, rule 65): the session id and the event, no other member, so nothing of the transcript, a run, a
    /// state or a number can be on it. The one place a `grew` is made.
    pub fn grew(session: impl Into<String>) -> Self {
        Self {
            run: None,
            session: Some(session.into()),
            event: CodeReport::Grew,
            request: None,
            tool: None,
            input: None,
            hash: None,
            wait_ms: None,
            answer: None,
            state: None,
            exit: None,
            cursor: None,
            seq: None,
            text: None,
            call: None,
            command: None,
        }
    }

    /// Whether the host numbers this report in its stream (rule 882). A `grew` is not numbered: it says the session and nothing else, and leaves the count where it was.
    pub fn is_numbered(&self) -> bool {
        self.event != CodeReport::Grew
    }

    /// The stream a report belongs to, which numbers it (rule 882): a run or a session.
    pub fn stream(&self) -> Option<String> {
        self.run.as_deref().map(|run| format!("run {run}")).or_else(|| self.session.as_deref().map(|session| format!("session {session}")))
    }
}

impl From<&CodeEvent> for HostCode {
    /// The report a host's code event is: the one place the code host's words become the wire's. Nothing is checked here; `FromHost::encode`
    /// refuses a report the server would (a wait below 60 s, say), so a frame that doesn't fit is never sent and the request lapses as a denial.
    fn from(event: &CodeEvent) -> Self {
        let empty = |event| Self {
            run: None,
            session: None,
            event,
            request: None,
            tool: None,
            input: None,
            hash: None,
            wait_ms: None,
            answer: None,
            state: None,
            exit: None,
            cursor: None,
            seq: None,
            text: None,
            call: None,
            command: None,
        };
        match event {
            CodeEvent::Request { run, request, tool, input, hash, wait_ms } => Self {
                run: Some(run.clone()),
                request: Some(request.clone()),
                tool: Some(tool.clone()),
                input: Some(input.clone()),
                hash: Some(hash.clone()),
                wait_ms: Some(*wait_ms),
                ..empty(CodeReport::Request)
            },
            CodeEvent::Settled { run, request, outcome } => Self {
                run: Some(run.clone()),
                request: Some(request.clone()),
                answer: Some(match outcome {
                    code::Outcome::Allowed => CodeAnswer::Allow,
                    code::Outcome::Denied => CodeAnswer::Deny,
                    code::Outcome::Lapsed => CodeAnswer::Lapsed,
                }),
                ..empty(CodeReport::Settled)
            },
            CodeEvent::State { run, session, state, cursor, exit } => Self {
                run: run.clone(),
                session: session.clone(),
                state: Some(match state {
                    code::RunState::Running => CodeState::Working,
                    code::RunState::Waiting => CodeState::Waiting,
                    code::RunState::Asking => CodeState::Asking,
                    code::RunState::NeedsComputer => CodeState::NeedsComputer,
                    code::RunState::Ended => CodeState::Ended,
                }),
                cursor: Some((*cursor).min(MAX_CODE_CURSOR)),
                // Only a run that ended says how: a code outside what the server takes is left out, never sent to be refused.
                exit: exit.filter(|exit| *state == code::RunState::Ended && run.is_some() && (-255..=255).contains(exit)),
                ..empty(CodeReport::State)
            },
            CodeEvent::Command { run, call, command } => {
                Self { run: Some(run.clone()), call: Some(call.clone()), command: Some(command.clone()), ..empty(CodeReport::Command) }
            }
            CodeEvent::CommandOver { run, call } => Self { run: Some(run.clone()), call: Some(call.clone()), ..empty(CodeReport::CommandOver) },
            CodeEvent::Grew { session } => Self::grew(session.clone()),
            CodeEvent::Result { run, exit, cursor, text } => Self {
                run: Some(run.clone()),
                cursor: Some((*cursor).min(MAX_CODE_CURSOR)),
                exit: exit.filter(|exit| (-255..=255).contains(exit)),
                text: text.clone(),
                ..empty(CodeReport::Result)
            },
        }
    }
}

/// One turn of a handover: what the person asked at a time, what the session did, and its last words of the turn. Masked and cut on this
/// computer; never a tool's output or a file's content.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HostUnitTurn {
    pub at: u64,
    pub person: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply: Option<String>,
}

// The words are the person's content, so a log or a failed assertion shows how much there is and never what it says.
impl fmt::Debug for HostUnitTurn {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HostUnitTurn").field("at", &self.at).field("work", &self.work.as_ref().map(Vec::len)).finish_non_exhaustive()
    }
}

/// A coding session's handover (rule 1076 of the client protocol, rule 118 of the device-host spec): the digest of its turns since the last one
/// the server took, for your Sylo to write as journal items. `unit` is `<session>.<through>`.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HostUnit {
    pub unit: String,
    pub session: String,
    pub folder: String,
    pub through: u64,
    pub turns: Vec<HostUnitTurn>,
}

impl fmt::Debug for HostUnit {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HostUnit").field("unit", &self.unit).field("through", &self.through).field("turns", &self.turns.len()).finish_non_exhaustive()
    }
}

/// How the server took a handover.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UnitOutcome {
    /// Written, or already there: the host deletes it.
    Taken,
    /// Not now (keys or model away, busy): the host keeps it and sends again.
    Later,
    /// Never (the person's switch is off, or not this host's): the host deletes it.
    Refused,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HostUnitResult {
    pub unit: String,
    pub outcome: UnitOutcome,
}

/// The person's Remote journal switch, as the server knows it: sent right after it accepts `host_hello` and whenever the person changes it, and not
/// at all while it does not know.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HostJournal {
    pub on: bool,
}

/// The newest Remote grant the server holds, exactly as the person's device signed it: sent right after the server takes `host_hello` and whenever it
/// changes. The server only relays it; the host checks it in the crypto core before it acts on it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HostGrant {
    pub grant: String,
}

/// The longest grant a host reads, in base64url: a grant is at most 2048 bytes (crypto objects spec, rule 308).
pub const MAX_GRANT_TEXT: usize = 2731;

impl fmt::Debug for HostGrant {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("HostGrant").finish_non_exhaustive()
    }
}

impl FromHost {
    /// The frame that tells your Sylo of a code event, for a server that speaks [`CODE_MINOR`] or more.
    pub fn code(event: &CodeEvent) -> Self {
        Self::Code(HostCode::from(event))
    }
}

/// A frame a host sends.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FromHost {
    Hello(Hello),
    Ping,
    HostHello(HostHello),
    Status(HostStatus),
    Event(HostEvent),
    Result(HostResult),
    /// A coding run's or session's report, from minor 85 ([`CODE_MINOR`]).
    Code(HostCode),
    /// A finished coding session's digest, from minor 257 ([`HOST_UNIT_MINOR`]).
    Unit(HostUnit),
    /// A data-plane answer or push (`data_ok`, `data_refused`, `data_blocks`, `data_sessions`, `data_end`), held as its members: the host
    /// builds these in `code::stream` and this form only checks the members' names and the pictures' types.
    Data(DataOut),
    Leave,
}

/// One data-plane frame a host sends, by type and members (without `v` and `type`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DataOut {
    kind: &'static str,
    members: Map<String, Value>,
}

/// A device's name as the person sees it on their other devices: one line of 1 to 40 code points, with no control character and no white
/// space at either end.
#[derive(Clone, PartialEq, Eq)]
pub struct Label(String);

impl Label {
    /// The label for the name the system gives the device: control characters, line breaks among them, left out, white space at either end
    /// trimmed, and cut to 40 code points. `None` when nothing is left.
    pub fn from_name(name: &str) -> Option<Self> {
        let plain: String = name.chars().filter(|c| !c.is_control()).collect();
        let cut: String = plain.trim_matches(is_trimmed).chars().take(MAX_LABEL).collect();
        let label = cut.trim_end_matches(is_trimmed);
        is_label(label).then(|| Self(String::from(label)))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl ToHost {
    /// Every frame type the server sends a host.
    pub const TYPES: [&'static str; 12] = [
        "welcome",
        "error",
        "pong",
        "host_call",
        "host_cancel",
        "host_pause",
        "host_unit_result",
        "host_journal",
        "remote_grant",
        "data_open",
        "data_credit",
        "data_close",
    ];

    pub const fn type_name(&self) -> &'static str {
        match self {
            Self::Welcome(_) => "welcome",
            Self::Error(_) => "error",
            Self::Pong => "pong",
            Self::Call(_) => "host_call",
            Self::Cancel(_) => "host_cancel",
            Self::Pause => "host_pause",
            Self::UnitResult(_) => "host_unit_result",
            Self::Journal(_) => "host_journal",
            Self::Grant(_) => "remote_grant",
            Self::DataOpen(_) => "data_open",
            Self::DataCredit(_) => "data_credit",
            Self::DataClose(_) => "data_close",
        }
    }

    /// Reads a frame the server sent, checking it in rule 7's order. A host drops a frame this refuses, and answers it with nothing (rule 14).
    pub fn decode(message: Message<'_>) -> Result<Self, ErrorCode> {
        let (kind, members) = envelope(message, &Self::TYPES, |_| MAX_FRAME_BYTES)?;
        Self::from_members(kind, members)
    }

    /// The frame's text. Refuses a frame a host would refuse.
    pub fn encode(&self) -> Result<String, ErrorCode> {
        match self {
            Self::Welcome(frame) => write(self.type_name(), frame, is_welcome(frame)),
            Self::Error(frame) => write(self.type_name(), frame, is_error(frame)),
            Self::Call(frame) => write(self.type_name(), frame, is_call(frame)),
            Self::Cancel(frame) => write(self.type_name(), frame, is_id(&frame.call_id)),
            Self::UnitResult(frame) => write(self.type_name(), frame, is_unit_id(&frame.unit)),
            Self::Journal(frame) => write(self.type_name(), frame, true),
            Self::Grant(frame) => write(self.type_name(), frame, is_grant(frame)),
            Self::DataOpen(frame) => write(self.type_name(), frame, is_data_open(frame)),
            Self::DataCredit(frame) => write(self.type_name(), frame, frame.bytes <= MAX_DATA_CREDIT),
            Self::DataClose(frame) => write(self.type_name(), frame, true),
            Self::Pong | Self::Pause => write(self.type_name(), &Map::new(), true),
        }
    }

    /// The frame `kind` holding `members`, without `v` and `type`.
    pub fn from_members(kind: &str, members: Map<String, Value>) -> Result<Self, ErrorCode> {
        match kind {
            "welcome" => read(members, is_welcome).map(Self::Welcome),
            "error" => read(members, is_error).map(Self::Error),
            "pong" => none(members).map(|()| Self::Pong),
            "host_call" => read(members, is_call).map(Self::Call),
            "host_cancel" => read(members, |frame: &HostCancel| is_id(&frame.call_id)).map(Self::Cancel),
            "host_pause" => none(members).map(|()| Self::Pause),
            "host_unit_result" => read(members, |frame: &HostUnitResult| is_unit_id(&frame.unit)).map(Self::UnitResult),
            "host_journal" => read(members, |_: &HostJournal| true).map(Self::Journal),
            "remote_grant" => read(members, is_grant).map(Self::Grant),
            "data_open" => read(members, is_data_open).map(Self::DataOpen),
            "data_credit" => read(members, |frame: &DataCredit| frame.bytes <= MAX_DATA_CREDIT).map(Self::DataCredit),
            "data_close" => read(members, |_: &DataClose| true).map(Self::DataClose),
            _ => Err(ErrorCode::UnknownFrame),
        }
    }
}

impl FromHost {
    /// Every frame type a host sends.
    pub const TYPES: [&'static str; 14] = [
        "hello",
        "ping",
        "host_hello",
        "host_status",
        "host_event",
        "host_result",
        "host_code",
        "host_unit",
        "host_leave",
        "data_ok",
        "data_refused",
        "data_blocks",
        "data_sessions",
        "data_end",
    ];

    pub const fn type_name(&self) -> &'static str {
        match self {
            Self::Hello(_) => "hello",
            Self::Ping => "ping",
            Self::HostHello(_) => "host_hello",
            Self::Status(_) => "host_status",
            Self::Event(_) => "host_event",
            Self::Result(_) => "host_result",
            Self::Code(_) => "host_code",
            Self::Unit(_) => "host_unit",
            Self::Data(frame) => frame.kind,
            Self::Leave => "host_leave",
        }
    }

    /// Reads a frame a host sent, as the server's codec does before its phases.
    pub fn decode(message: Message<'_>) -> Result<Self, ErrorCode> {
        let (kind, members) = envelope(message, &Self::TYPES, frame_limit)?;
        Self::from_members(kind, members)
    }

    /// The frame's text, `v` first and `type` second. Refuses a frame the server would refuse, so the host never sends one.
    pub fn encode(&self) -> Result<String, ErrorCode> {
        match self {
            Self::Hello(frame) => write(self.type_name(), frame, is_hello(frame)),
            Self::HostHello(frame) => write(self.type_name(), frame, is_host_hello(frame)),
            Self::Status(frame) => write(self.type_name(), frame, is_status(frame)),
            Self::Event(frame) => write(self.type_name(), frame, is_id(&frame.call_id)),
            Self::Result(frame) => write(self.type_name(), frame, is_result(frame)),
            Self::Code(frame) => write(self.type_name(), frame, is_code(frame)),
            Self::Unit(frame) => write(self.type_name(), frame, is_unit(frame)),
            Self::Data(frame) => write(self.type_name(), &frame.members, is_data_out(frame.kind, &frame.members)),
            Self::Ping | Self::Leave => write(self.type_name(), &Map::new(), true),
        }
    }

    /// The frame `kind` holding `members`, without `v` and `type`.
    pub fn from_members(kind: &str, members: Map<String, Value>) -> Result<Self, ErrorCode> {
        match kind {
            "hello" => read(members, is_hello).map(Self::Hello),
            "ping" => none(members).map(|()| Self::Ping),
            "host_hello" => read(members, is_host_hello).map(Self::HostHello),
            "host_status" => read(members, is_status).map(Self::Status),
            "host_event" => read(members, |frame: &HostEvent| is_id(&frame.call_id)).map(Self::Event),
            "host_result" => read(members, is_result).map(Self::Result),
            "host_code" => read(members, is_code).map(Self::Code),
            "host_unit" => read(members, is_unit).map(Self::Unit),
            "host_leave" => none(members).map(|()| Self::Leave),
            "data_ok" | "data_refused" | "data_blocks" | "data_sessions" | "data_end" => {
                let kind = Self::TYPES.into_iter().find(|known| *known == kind).ok_or(ErrorCode::UnknownFrame)?;
                if members.values().any(holds_null) || !is_data_out(kind, &members) {
                    return Err(ErrorCode::InvalidFrame);
                }
                Ok(Self::Data(DataOut { kind, members }))
            }
            _ => Err(ErrorCode::UnknownFrame),
        }
    }
}

// Rule 7's steps before the members: the size, strict JSON, the version and the type, which is looked up among `types` alone.
// `limit` is the longest a frame of that type may be; a text over the longest any type may be is refused before it is parsed.
fn envelope(message: Message<'_>, types: &[&'static str], limit: fn(&str) -> usize) -> Result<(&'static str, Map<String, Value>), ErrorCode> {
    let text = match message {
        Message::Text(text) => text,
        Message::Binary(length) => return Err(if length > MAX_FRAME_BYTES { ErrorCode::FrameTooLarge } else { ErrorCode::Malformed }),
    };
    if text.len() > MAX_DATA_FRAME_BYTES.max(MAX_FRAME_BYTES) {
        return Err(ErrorCode::FrameTooLarge);
    }
    // Past the ordinary size only a data frame of a type that allows it passes; anything else that long is too large, whatever else is wrong with it.
    let over = text.len() > MAX_FRAME_BYTES;
    let parsed = (|| {
        let Some(Value::Object(mut members)) = strict_json(text) else {
            return Err(ErrorCode::Malformed);
        };
        if members.remove("v") != Some(Value::from(MAJOR)) {
            return Err(ErrorCode::UnsupportedVersion);
        }
        let kind = match members.remove("type") {
            Some(Value::String(kind)) => types.iter().find(|known| **known == kind).copied(),
            _ => None,
        };
        let kind = kind.ok_or(ErrorCode::UnknownFrame)?;
        if text.len() > limit(kind) {
            return Err(ErrorCode::FrameTooLarge);
        }
        Ok((kind, members))
    })();
    parsed.map_err(|code| if over { ErrorCode::FrameTooLarge } else { code })
}

// The longest a frame of this type may be: a data-plane frame a host sends (rule 1086) up to `MAX_DATA_FRAME_BYTES`, every other 128 KiB.
fn frame_limit(kind: &str) -> usize {
    if kind.starts_with("data_") { MAX_DATA_FRAME_BYTES } else { MAX_FRAME_BYTES }
}

// A frame's members as its table lists them: none missing, none unlisted (serde refuses those), each within its limits, and no `null` at
// any depth: serde would read one as an absent member, or, inside an object naming a value of a set, as that value.
fn read<T: DeserializeOwned>(members: Map<String, Value>, check: impl Fn(&T) -> bool) -> Result<T, ErrorCode> {
    if members.values().any(holds_null) {
        return Err(ErrorCode::InvalidFrame);
    }
    let frame: T = serde_json::from_value(Value::Object(members)).map_err(|_| ErrorCode::InvalidFrame)?;
    if check(&frame) { Ok(frame) } else { Err(ErrorCode::InvalidFrame) }
}

fn holds_null(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::Array(items) => items.iter().any(holds_null),
        Value::Object(members) => members.values().any(holds_null),
        Value::Bool(_) | Value::Number(_) | Value::String(_) => false,
    }
}

fn none(members: Map<String, Value>) -> Result<(), ErrorCode> {
    if members.is_empty() { Ok(()) } else { Err(ErrorCode::InvalidFrame) }
}

fn write<T: Serialize>(kind: &'static str, members: &T, valid: bool) -> Result<String, ErrorCode> {
    if !valid {
        return Err(ErrorCode::InvalidFrame);
    }
    let members = serde_json::to_string(members).map_err(|_| ErrorCode::InvalidFrame)?;
    let rest = members.strip_prefix('{').ok_or(ErrorCode::InvalidFrame)?;
    let text = if rest == "}" { format!(r#"{{"v":{MAJOR},"type":"{kind}"}}"#) } else { format!(r#"{{"v":{MAJOR},"type":"{kind}",{rest}"#) };
    if text.len() > frame_limit(kind) { Err(ErrorCode::FrameTooLarge) } else { Ok(text) }
}

/// `text` as one JSON value, when it is strict JSON (rule 2).
pub fn strict_json(text: &str) -> Option<Value> {
    serde_json::from_str::<Strict>(text).ok().map(|Strict(value)| value)
}

/// A JSON value as rule 2 allows it: no object repeats a member name, compared after unescaping, and every number is an integer within
/// plus or minus 2^53 - 1, written without a fraction or an exponent and not as `-0` (serde_json reads all of those as floats). The
/// parser refuses unpaired surrogates, raw or escaped, by itself.
struct Strict(Value);

impl<'de> Deserialize<'de> for Strict {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(StrictVisitor).map(Strict)
    }
}

struct StrictVisitor;

impl<'de> Visitor<'de> for StrictVisitor {
    type Value = Value;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("strict JSON")
    }

    fn visit_bool<E>(self, value: bool) -> Result<Value, E> {
        Ok(Value::Bool(value))
    }

    fn visit_i64<E: de::Error>(self, value: i64) -> Result<Value, E> {
        if value.unsigned_abs() <= MAX_SAFE { Ok(Value::from(value)) } else { Err(E::custom("an integer outside the safe range")) }
    }

    fn visit_u64<E: de::Error>(self, value: u64) -> Result<Value, E> {
        if value <= MAX_SAFE { Ok(Value::from(value)) } else { Err(E::custom("an integer outside the safe range")) }
    }

    fn visit_f64<E: de::Error>(self, _: f64) -> Result<Value, E> {
        Err(E::custom("a number that isn't an integer literal"))
    }

    fn visit_str<E>(self, value: &str) -> Result<Value, E> {
        Ok(Value::String(String::from(value)))
    }

    fn visit_string<E>(self, value: String) -> Result<Value, E> {
        Ok(Value::String(value))
    }

    fn visit_unit<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut items: A) -> Result<Value, A::Error> {
        let mut values = Vec::new();
        while let Some(Strict(item)) = items.next_element()? {
            values.push(item);
        }
        Ok(Value::Array(values))
    }

    fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> Result<Value, A::Error> {
        let mut members = Map::new();
        while let Some(name) = entries.next_key::<String>()? {
            let Strict(value) = entries.next_value()?;
            if members.insert(name, value).is_some() {
                return Err(de::Error::custom("a repeated member"));
            }
        }
        Ok(Value::Object(members))
    }
}

fn chars(text: &str) -> usize {
    text.chars().count()
}

/// An id: 1 to 64 characters from `A` to `Z`, `a` to `z`, `0` to `9`, `-` and `_`.
pub fn is_id(text: &str) -> bool {
    (1..=MAX_ID).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

// The commands spec's value token: lowercase letters and digits in words joined by single hyphens or underscores.
fn is_value_token(text: &str, max: usize) -> bool {
    text.len() <= max && text.split(['-', '_']).all(|word| !word.is_empty() && word.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit()))
}

// The commands spec's flag name, which an argument's name is: a lowercase letter, then letters and digits in words joined by single hyphens.
fn is_arg_name(text: &str) -> bool {
    text.len() <= MAX_ARG_NAME
        && text.bytes().next().is_some_and(|byte| byte.is_ascii_lowercase())
        && text.split('-').all(|word| !word.is_empty() && word.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit()))
}

// `hello.client` and `host_hello.app`: a program's name and version, never anything of the person's.
fn is_client_name(text: &str) -> bool {
    (1..=64).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._/+-".contains(&byte))
}

fn is_opaque(text: &str, max: usize) -> bool {
    (1..=max).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

// `major.minor`, each a decimal integer of up to nine digits without leading zeros, the major at least 1.
fn is_version(text: &str) -> bool {
    let number = |part: &str| (1..=9).contains(&part.len()) && part.bytes().all(|byte| byte.is_ascii_digit()) && (part == "0" || !part.starts_with('0'));
    text.split_once('.').is_some_and(|(major, minor)| number(major) && major != "0" && number(minor))
}

fn is_prose(text: &str, max: usize) -> bool {
    (1..=max).contains(&chars(text))
}

// JavaScript's `trim`, which the server's codec checks a label with: Unicode's white space, and the byte order mark. A label holds no
// control character, so the one other difference, U+0085, never reaches it.
fn is_trimmed(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

fn is_label(text: &str) -> bool {
    is_prose(text, MAX_LABEL) && !text.chars().any(char::is_control) && text.trim_matches(is_trimmed) == text
}

fn is_ops(ops: &[String]) -> bool {
    let distinct: BTreeSet<&String> = ops.iter().collect();
    ops.len() <= MAX_OPS && distinct.len() == ops.len() && ops.iter().all(|op| is_value_token(op, MAX_OP))
}

fn is_safe(number: u64) -> bool {
    number <= MAX_SAFE
}

fn is_welcome(frame: &Welcome) -> bool {
    is_safe(frame.minor)
        && is_safe(frame.latest_seq)
        && frame.activation_key.as_deref().is_none_or(|key| is_opaque(key, MAX_ACTIVATION_KEY))
        && frame.server_minor.is_none_or(is_safe)
        && frame.caps.as_deref().is_none_or(|caps| caps.len() <= 32 && caps.iter().all(|cap| is_id(cap)))
}

fn is_grant(frame: &HostGrant) -> bool {
    is_opaque(&frame.grant, MAX_GRANT_TEXT)
}

fn is_error(frame: &ErrorFrame) -> bool {
    is_version(&frame.version) && frame.client_message_id.as_deref().is_none_or(is_id)
}

fn is_hello(frame: &Hello) -> bool {
    is_safe(frame.minor) && is_safe(frame.after_seq) && frame.client.as_deref().is_none_or(is_client_name)
}

fn is_host_hello(frame: &HostHello) -> bool {
    is_id(&frame.host_id)
        && frame.secret.len() == SECRET_LENGTH
        && is_opaque(&frame.secret, SECRET_LENGTH)
        && is_label(&frame.label)
        && is_client_name(&frame.app)
        && is_ops(&frame.ops)
        && frame.machine.as_deref().is_none_or(is_id)
        && frame.proof.as_deref().is_none_or(|proof| is_opaque(proof, MAX_PROOF_TEXT))
}

// A channel's kind and the members it needs, as the server's schema fits them (`openFits`); the kinds a later lane adds (`file`, `picture`,
// `box`) are valid frames the host refuses as `unsupported`. `credit` is always named.
fn is_data_open(frame: &DataOpen) -> bool {
    let places = [&frame.before, &frame.after, &frame.around].iter().filter(|id| id.is_some()).count();
    let fits = match frame.kind.as_str() {
        "session" => {
            frame.session.is_some() && places == 0 && frame.limit.is_none() && frame.reference.is_none() && !(frame.since.is_some() && frame.tail.is_some())
        }
        "page" => frame.session.is_some() && frame.limit.is_some() && places == 1 && frame.since.is_none() && frame.tail.is_none() && frame.reference.is_none(),
        "blob" => {
            frame.session.is_some()
                && frame.reference.is_some()
                && frame.task.is_none()
                && frame.since.is_none()
                && frame.tail.is_none()
                && places == 0
                && frame.limit.is_none()
        }
        "list" => {
            frame.session.is_none()
                && frame.task.is_none()
                && frame.since.is_none()
                && frame.tail.is_none()
                && places == 0
                && frame.limit.is_none()
                && frame.reference.is_none()
        }
        "attach_put" => {
            frame.session.as_deref().is_some_and(super::ops::is_session)
                && frame.folder.as_deref().is_some_and(super::ops::is_path)
                && frame.attach.as_deref().is_some_and(super::ops::is_attach)
                && frame.what.as_deref().is_some_and(|what| matches!(what, "image" | "pdf" | "text"))
                && frame.name.as_deref().is_some_and(|name| super::ops::is_line(name, 120))
                && frame.total.is_some_and(|total| (1..=MAX_ATTACH_PUT_BYTES).contains(&total))
                && frame.task.is_none()
                && frame.since.is_none()
                && frame.tail.is_none()
                && places == 0
                && frame.limit.is_none()
                && frame.reference.is_none()
        }
        "file" | "picture" | "box" => true,
        _ => false,
    };
    let put_members = [frame.folder.is_some(), frame.attach.is_some(), frame.what.is_some(), frame.name.is_some(), frame.total.is_some()];
    let members_fit = if frame.kind == "attach_put" { true } else { !put_members.contains(&true) };
    fits && members_fit
        && frame.credit.is_some_and(|credit| credit <= MAX_DATA_CREDIT)
        && frame.session.as_deref().is_none_or(|session| session.len() <= 64 && !session.is_empty())
        && frame.task.as_deref().is_none_or(|task| !task.is_empty() && task.len() <= 128)
        && frame.tail.is_none_or(|tail| (1..=200).contains(&tail))
        && frame.limit.is_none_or(|limit| (1..=600).contains(&limit))
        && [&frame.before, &frame.after, &frame.around].iter().all(|id| id.as_deref().is_none_or(|id| !id.is_empty() && id.len() <= 256))
        && frame.reference.as_deref().is_none_or(|reference| !reference.is_empty() && reference.len() <= 256)
}

// A data frame a host sends: only the members its type names, a channel number, and no picture past the types a view draws (rule 1086).
fn is_data_out(kind: &str, members: &Map<String, Value>) -> bool {
    let names: &[&str] = match kind {
        "data_ok" => &["chan", "epoch", "seq", "bytes", "mediaType"],
        "data_refused" => &["chan", "code"],
        "data_blocks" => &["chan", "epoch", "seq", "reset", "state", "blocks", "more", "hasMoreBefore", "hasMoreAfter"],
        "data_sessions" => &["chan", "full", "upserts", "removes"],
        "data_end" => &["chan"],
        _ => return false,
    };
    let chan = members.get("chan").and_then(Value::as_u64).is_some_and(|chan| (1..=u64::from(u32::MAX)).contains(&chan));
    chan && members.keys().all(|name| names.contains(&name.as_str()))
        && match kind {
            "data_refused" => members.get("code").and_then(Value::as_str).is_some(),
            "data_blocks" => {
                ["epoch", "seq"].iter().all(|name| members.get(*name).is_some_and(Value::is_u64))
                    && members.get("blocks").and_then(Value::as_array).is_some_and(|blocks| blocks.iter().all(is_block_picture))
            }
            "data_sessions" => ["upserts", "removes"].iter().all(|name| members.get(*name).is_some_and(Value::is_array)),
            _ => true,
        }
}

const PICTURE_TYPES: [&str; 6] = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/heic", "application/pdf"];

fn is_picture_url(url: &str) -> bool {
    PICTURE_TYPES.iter().any(|media| url.strip_prefix("data:").and_then(|rest| rest.strip_prefix(media)).is_some_and(|rest| rest.starts_with(";base64,")))
}

// A picture or a file entry: its media type is one a view draws (inline data URLs, too).
fn is_media(entry: &Value) -> bool {
    entry.get("mediaType").and_then(Value::as_str).is_none_or(|media| PICTURE_TYPES.contains(&media))
        && entry.get("dataUrl").is_none_or(|url| url.as_str().is_some_and(is_picture_url))
}

fn is_block_picture(block: &Value) -> bool {
    let each = |value: Option<&Value>| value.and_then(Value::as_array).is_none_or(|entries| entries.iter().all(is_media));
    block.get("image").is_none_or(is_media)
        && block.get("file").is_none_or(is_media)
        && each(block.get("attachments"))
        && each(block.get("result").and_then(|result| result.get("images")))
}

fn is_status(frame: &HostStatus) -> bool {
    frame.ops.as_deref().is_none_or(is_ops)
        && frame.label.as_deref().is_none_or(is_label)
        && frame.remote.as_ref().is_none_or(|remote| match &remote.until {
            Some(until) => remote.state == crate::code::readiness::Word::Limit && is_time(until),
            None => true,
        })
}

// A time as the frames carry them: `2026-11-13T09:30:00.000Z`.
fn is_time(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() == 24
        && bytes.iter().enumerate().all(|(at, byte)| match at {
            4 | 7 => *byte == b'-',
            10 => *byte == b'T',
            13 | 16 => *byte == b':',
            19 => *byte == b'.',
            23 => *byte == b'Z',
            _ => byte.is_ascii_digit(),
        })
}

// A coding run's id: `r` and 16 lowercase hexadecimal digits.
fn is_code_run(text: &str) -> bool {
    text.len() == 17 && text.starts_with('r') && text[1..].bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

// A session the person started: a lowercase UUID.
fn is_session_uuid(text: &str) -> bool {
    text.len() == 36
        && text.bytes().enumerate().all(
            |(at, byte)| {
                if matches!(at, 8 | 13 | 18 | 23) { byte == b'-' } else { byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte) }
            },
        )
}

// A question's id: the 16 bytes of the request, base64url without padding.
fn is_code_request(text: &str) -> bool {
    text.len() == CODE_REQUEST_LENGTH && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

// The server's codec counts the length of these in UTF-16 units, so a text is held to that: a longer one would be refused there.
fn utf16_within(text: &str, max: usize) -> bool {
    (1..=max).contains(&text.encode_utf16().count())
}

// `host_code` as the server's codec reads it (rules 845 and 846): one of a run and a session, and the members its event names, no others.
fn is_code(frame: &HostCode) -> bool {
    let (run, session) = (frame.run.is_some(), frame.session.is_some());
    let names_one = run != session && frame.run.as_deref().is_none_or(is_code_run) && frame.session.as_deref().is_none_or(is_session_uuid);
    let asks = [frame.tool.is_some(), frame.input.is_some(), frame.hash.is_some(), frame.wait_ms.is_some()];
    let members_fit = frame.request.as_deref().is_none_or(is_code_request)
        && frame.tool.as_deref().is_none_or(|tool| utf16_within(tool, MAX_CODE_TOOL) && !tool.chars().any(char::is_control))
        && frame.input.as_deref().is_none_or(|input| utf16_within(input, MAX_CODE_INPUT) && !input.chars().any(|c| c.is_control() && c != '\t' && c != '\n'))
        && frame.hash.as_deref().is_none_or(|hash| hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)))
        && frame.wait_ms.is_none_or(|wait| (MIN_CODE_WAIT_MS..=MAX_CODE_WAIT_MS).contains(&wait))
        && frame.exit.is_none_or(|exit| (-255..=255).contains(&exit))
        && frame.cursor.is_none_or(|cursor| cursor <= MAX_CODE_CURSOR)
        && frame.seq.is_none_or(|seq| (1..=MAX_CODE_SEQ).contains(&seq))
        && frame.text.as_deref().is_none_or(|text| {
            utf16_within(text, MAX_CODE_RESULT_TEXT) && !text.chars().any(|c| c.is_control() && c != '\t' && c != '\n') && frame.event == CodeReport::Result
        })
        && frame.call.as_deref().is_none_or(|call| is_code_request(call) && matches!(frame.event, CodeReport::Command | CodeReport::CommandOver))
        && frame.command.as_deref().is_none_or(|command| {
            utf16_within(command, MAX_CODE_COMMAND) && !command.chars().any(|c| c.is_control() && c != '\t' && c != '\n') && frame.event == CodeReport::Command
        });
    // What the events of a command carry beside their run: the call, and for `command` the line; nothing a question or a state carries.
    let bare = frame.request.is_none()
        && frame.answer.is_none()
        && frame.state.is_none()
        && frame.exit.is_none()
        && frame.cursor.is_none()
        && frame.text.is_none()
        && asks.iter().all(|asked| !asked);
    let coherent = match frame.event {
        CodeReport::Request => {
            run && frame.request.is_some() && asks.iter().all(|asked| *asked) && frame.answer.is_none() && frame.state.is_none() && frame.exit.is_none()
        }
        CodeReport::Result => {
            run && frame.cursor.is_some() && frame.request.is_none() && frame.answer.is_none() && frame.state.is_none() && asks.iter().all(|asked| !asked)
        }
        CodeReport::Settled => {
            run && frame.request.is_some() && frame.answer.is_some() && asks.iter().all(|asked| !asked) && frame.state.is_none() && frame.exit.is_none()
        }
        CodeReport::Command => frame.call.is_some() && frame.command.is_some() && bare,
        CodeReport::CommandOver => frame.call.is_some() && frame.command.is_none() && bare,
        // The session and nothing else: not even a number (the client protocol's rule 844, capability `remote_follow`).
        CodeReport::Grew => session && frame.seq.is_none() && bare,
        CodeReport::State => {
            frame.state.is_some()
                && frame.request.is_none()
                && frame.answer.is_none()
                && asks.iter().all(|asked| !asked)
                && (frame.state != Some(CodeState::Asking) || run)
                && (frame.state != Some(CodeState::NeedsComputer) || !run)
                && (frame.exit.is_none() || (frame.state == Some(CodeState::Ended) && run))
        }
    };
    names_one && members_fit && coherent
}

// A handover's id: `<session uuid>.<through>`, 1 to 64 characters from `A` to `Z`, `a` to `z`, `0` to `9`, `.`, `-` and `_`.
fn is_unit_id(text: &str) -> bool {
    (1..=MAX_UNIT_ID).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
}

// A line of a handover's words: within `max` UTF-16 units, no control character but, where `many`, tab and line feed.
fn is_unit_text(text: &str, max: usize, many: bool) -> bool {
    utf16_within(text, max) && !text.chars().any(|c| c.is_control() && !(many && (c == '\t' || c == '\n')))
}

// `host_unit` as the server's codec reads it (client protocol rule 1076): the session and the id naming it, a folder line, up to 16 turns each with the
// person's words and at most six work lines and a reply, every member within its limit, no other.
fn is_unit(frame: &HostUnit) -> bool {
    is_unit_id(&frame.unit)
        && is_session_uuid(&frame.session)
        && frame.unit == format!("{}.{}", frame.session, frame.through)
        && is_unit_text(&frame.folder, MAX_UNIT_FOLDER, false)
        && (1..=MAX_CODE_CURSOR).contains(&frame.through)
        && (1..=MAX_UNIT_TURNS).contains(&frame.turns.len())
        && frame.turns.iter().all(|turn| {
            is_safe(turn.at)
                && is_unit_text(&turn.person, MAX_UNIT_PERSON, true)
                && turn
                    .work
                    .as_ref()
                    .is_none_or(|work| (1..=MAX_UNIT_WORK_LINES).contains(&work.len()) && work.iter().all(|line| is_unit_text(line, MAX_UNIT_WORK, false)))
                && turn.reply.as_deref().is_none_or(|reply| is_unit_text(reply, MAX_UNIT_REPLY, true))
        })
}

fn is_result(frame: &HostResult) -> bool {
    let done = frame.outcome == Outcome::Done;
    let coded = matches!(frame.outcome, Outcome::Refused | Outcome::Failed);
    is_id(&frame.call_id)
        && done == frame.text.is_some()
        && coded == frame.code.is_some()
        && (frame.detail.is_none() || frame.code.is_some())
        && (frame.grant.is_none() || done)
        && (frame.outcome == Outcome::Approved) == frame.approval.is_some()
        && frame.held.as_ref().is_none_or(|held| frame.outcome == Outcome::Refused && frame.code.as_deref() == Some("held") && is_held(held))
        && frame.lifted.as_deref().is_none_or(|id| matches!(frame.outcome, Outcome::Done | Outcome::Failed) && is_value_token(id, MAX_LIFT_ID))
        && frame.approval.as_deref().is_none_or(|approval| is_opaque(approval, MAX_PROOF_TEXT))
        && frame.text.as_deref().is_none_or(|text| is_prose(text, MAX_RESULT_TEXT))
        && frame.code.as_deref().is_none_or(|code| is_value_token(code, MAX_CODE))
        && frame.detail.as_deref().is_none_or(|detail| is_value_token(detail, MAX_DETAIL))
}

// A line of the person's content: one to `max` code points, with no control character and no line break.
fn is_line(text: &str, max: usize) -> bool {
    is_prose(text, max) && !text.chars().any(char::is_control)
}

/// A digest: a SHA-256 as base64url without padding.
pub fn is_digest(text: &str) -> bool {
    text.len() == DIGEST_CHARS && is_opaque(text, DIGEST_CHARS)
}

fn is_held(held: &Held) -> bool {
    is_line(&held.app, 120)
        && held.window.as_deref().is_none_or(|window| is_line(window, 200))
        && held.element.as_deref().is_none_or(|element| is_line(element, 200))
        && held.fields.len() <= MAX_HELD_FIELDS
        && held.fields.iter().all(is_held_field)
        && is_digest(&held.digest)
}

// A field of a held record: its role and label each a line, its value a line that may be empty, within what the server's codec takes.
fn is_held_field(field: &HeldField) -> bool {
    is_line(&field.role, 60)
        && field.label.as_deref().is_none_or(|label| is_line(label, 200))
        && field.value.encode_utf16().count() <= MAX_HELD_VALUE
        && !field.value.chars().any(char::is_control)
}

fn is_lifts(lifts: &[Lift]) -> bool {
    (1..=MAX_LIFTS).contains(&lifts.len()) && lifts.iter().all(|lift| is_value_token(&lift.id, MAX_LIFT_ID) && is_digest(&lift.digest))
}

fn is_call(frame: &HostCall) -> bool {
    is_id(&frame.call_id)
        && is_value_token(&frame.op, MAX_OP)
        && (MIN_BUDGET_MS..=if frame.op == "code_exec" { MAX_PROGRAM_BUDGET_MS } else { MAX_BUDGET_MS }).contains(&frame.budget_ms)
        && is_id(&frame.work)
        && is_args(&frame.args)
        && !(frame.action.is_some() && frame.commit.is_some())
        && frame.action.as_deref().is_none_or(|action| is_opaque(action, MAX_ACTION_TEXT))
        && frame.commit.as_deref().is_none_or(|commit| commit.len() == SECRET_LENGTH && is_opaque(commit, SECRET_LENGTH))
        && frame.read_outside.is_none_or(|read| read)
        && frame.lift.as_deref().is_none_or(is_lifts)
}

// A call's arguments are flat (the `host_call` frame): text that may run over lines, an integer, a boolean, or a list of one-line texts.
// No object and no `null`, and all the text together within 24000 code points, so the longest call fits its frame.
fn is_args(args: &Map<String, Value>) -> bool {
    let mut total = 0;
    for (name, value) in args {
        if !is_arg_name(name) {
            return false;
        }
        let fits = match value {
            Value::String(text) if name == "data" => {
                (1..=MAX_WIDE_ARG_DATA).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
            }
            Value::String(text) => is_prose(text, MAX_ARG_TEXT) && !text.chars().any(|c| c.is_control() && c != '\t' && c != '\n'),
            Value::Number(number) => number.as_i64().is_some_and(|number| number.unsigned_abs() <= MAX_SAFE),
            Value::Bool(_) => true,
            Value::Array(items) => {
                (1..=MAX_ARG_ITEMS).contains(&items.len())
                    && items.iter().all(|item| item.as_str().is_some_and(|item| is_prose(item, MAX_ARG_ITEM) && !item.chars().any(char::is_control)))
            }
            Value::Null | Value::Object(_) => false,
        };
        if !fits {
            return false;
        }
        total += match value {
            Value::String(_) if name == "data" => 0,
            Value::String(text) => chars(text),
            Value::Array(items) => items.iter().filter_map(Value::as_str).map(chars).sum(),
            _ => 0,
        };
    }
    args.len() <= MAX_ARGS && total <= MAX_ARGS_TEXT
}

// What a frame holds is the person's: a debug print shows its ids, codes and sizes, never its text, a label or a secret.

impl fmt::Debug for Welcome {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("Welcome")
            .field("minor", &self.minor)
            .field("latest_seq", &self.latest_seq)
            .field("activation_key", &self.activation_key.is_some())
            .field("caps", &self.caps.as_ref().map(Vec::len))
            .finish()
    }
}

impl fmt::Debug for HostCall {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("HostCall")
            .field("call_id", &self.call_id)
            .field("op", &self.op)
            .field("args", &self.args.len())
            .field("budget_ms", &self.budget_ms)
            .field("origin", &self.origin)
            .field("work", &self.work)
            .field("action", &self.action.as_ref().map(String::len))
            .field("commit", &self.commit.is_some())
            .field("read_outside", &self.read_outside)
            .field("lift", &self.lift.as_ref().map(Vec::len))
            .finish()
    }
}

impl fmt::Debug for HostHello {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("HostHello").field("host_id", &self.host_id).field("ops", &self.ops.len()).field("state", &self.state).finish_non_exhaustive()
    }
}

impl fmt::Debug for HostStatus {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("HostStatus")
            .field("state", &self.state)
            .field("ops", &self.ops.as_ref().map(Vec::len))
            .field("remote", &self.remote.as_ref().map(|remote| remote.state))
            .field("away", &self.away)
            .finish_non_exhaustive()
    }
}

impl fmt::Debug for HostCode {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        // The tool's input is the person's, and the folder a run is in: only the event, the state and the sizes show.
        formatter
            .debug_struct("HostCode")
            .field("event", &self.event)
            .field("state", &self.state)
            .field("answer", &self.answer)
            .field("run", &self.run.is_some())
            .field("session", &self.session.is_some())
            .field("input", &self.input.as_ref().map(String::len))
            .field("seq", &self.seq)
            .field("text", &self.text.as_ref().map(String::len))
            .finish_non_exhaustive()
    }
}

impl fmt::Debug for HostResult {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("HostResult")
            .field("call_id", &self.call_id)
            .field("outcome", &self.outcome)
            .field("text", &self.text.as_deref().map(chars))
            .field("code", &self.code)
            .field("detail", &self.detail)
            .field("grant", &self.grant)
            .field("approval", &self.approval.is_some())
            .field("held", &self.held.is_some())
            .field("lifted", &self.lifted)
            .finish()
    }
}

impl fmt::Debug for Label {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Label(..)")
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Map, Value, json};

    use super::{
        CodeAnswer, CodeReport, CodeState, ErrorCode, FromHost, HostCall, HostCode, HostResult, HostUnit, HostUnitTurn, Label, Message, Origin, Outcome, ToHost,
    };

    const VECTORS: &str = include_str!("../../../../../docs/specs/client-protocol/v1.vectors.json");

    fn cases() -> Vec<Value> {
        let file: Value = serde_json::from_str(VECTORS).expect("the client-protocol vectors parse");
        assert_eq!(file["spec"].as_str(), Some("client-protocol"));
        file["cases"].as_array().expect("cases").clone()
    }

    fn text<'a>(value: &'a Value, name: &str) -> &'a str {
        value[name].as_str().unwrap_or_else(|| panic!("`{name}` is text"))
    }

    /// A case's wire message: its text followed by `pad` spaces, or binary data as long as its bytes.
    enum Wire {
        Text(String),
        Binary(usize),
    }

    impl Wire {
        fn of(inputs: &Value) -> Self {
            match &inputs["wire"] {
                Value::String(wire) => {
                    let pad = inputs.get("pad").and_then(Value::as_u64).map_or(0, |pad| usize::try_from(pad).expect("a pad"));
                    Self::Text(format!("{wire}{}", " ".repeat(pad)))
                }
                Value::Object(bytes) => Self::Binary(bytes["hex"].as_str().expect("hex").len() / 2),
                other => panic!("a wire of {other}"),
            }
        }

        fn message(&self) -> Message<'_> {
            match self {
                Self::Text(text) => Message::Text(text),
                Self::Binary(length) => Message::Binary(*length),
            }
        }
    }

    /// A frame as the vectors write it: its members and `type`, without `v`.
    fn frame_of(text: &str) -> Value {
        let mut frame: Value = serde_json::from_str(text).expect("encoded text is JSON");
        frame.as_object_mut().expect("an object").remove("v");
        frame
    }

    fn split(frame: &Value) -> Result<(String, Map<String, Value>), ErrorCode> {
        let mut members = frame.as_object().cloned().ok_or(ErrorCode::InvalidFrame)?;
        match members.remove("type") {
            Some(Value::String(kind)) => Ok((kind, members)),
            _ => Err(ErrorCode::UnknownFrame),
        }
    }

    // What a case gives here, in the vectors' terms: `{"frame": ...}`, or `{"error": code}`.
    fn outcome(case: &Value) -> Option<Value> {
        let inputs = &case["inputs"];
        let from = inputs["from"].as_str();
        let to_host = inputs["to"].as_str() == Some("host");
        let result = match (text(case, "operation"), from) {
            ("decode", Some("host")) => FromHost::decode(Wire::of(inputs).message()).and_then(|frame| frame.encode()),
            ("decode", Some("server")) if to_host => ToHost::decode(Wire::of(inputs).message()).and_then(|frame| frame.encode()),
            ("round_trip", Some("host")) => split(&inputs["frame"])
                .and_then(|(kind, members)| FromHost::from_members(&kind, members))
                .and_then(|frame| frame.encode())
                .and_then(|text| FromHost::decode(Message::Text(&text)))
                .and_then(|frame| frame.encode()),
            ("round_trip", Some("server")) if to_host => split(&inputs["frame"])
                .and_then(|(kind, members)| ToHost::from_members(&kind, members))
                .and_then(|frame| frame.encode())
                .and_then(|text| ToHost::decode(Message::Text(&text)))
                .and_then(|frame| frame.encode()),
            _ => return None,
        };
        Some(result.map_or_else(|code| json!({"error": code.name()}), |text| json!({"frame": frame_of(&text)})))
    }

    #[test]
    fn client_protocol_vectors_host_frames() {
        let cases = cases();
        let mut failures = Vec::new();
        let mut ran = 0;
        for case in &cases {
            let Some(got) = outcome(case) else { continue };
            ran += 1;
            let expected = case.get("expected").cloned().unwrap_or_else(|| json!({"error": case["error"]}));
            if got != expected {
                failures.push(format!("{}: expected {expected}, got {got}", text(case, "id")));
            }
        }
        // Every case of a host's two directions runs here: the others are a client's, or the server's phases.
        let host_cases =
            cases.iter().filter(|case| case["operation"] != "receive" && (case["inputs"]["from"] == "host" || case["inputs"]["to"] == "host")).count();
        assert_eq!(ran, host_cases);
        assert!(ran >= 80, "{ran} host cases");
        assert!(failures.is_empty(), "{} of {ran} cases failed:\n{}", failures.len(), failures.join("\n"));
    }

    // Rule 7's first three steps don't depend on the direction: a host refuses a frame too large, not strict JSON or of another major
    // exactly when the vectors say any receiver does, and passes every other frame on to its type and members. The one exception is a
    // page's article past rule 1's size (1.13): only a person's device takes it, a host speaks 1.1 and never gets one, so it keeps rule 1.
    #[test]
    fn frame_rules_match_the_vectors_in_both_directions() {
        let frame_codes = ["frame_too_large", "malformed", "unsupported_version"];
        let mut checked = 0;
        let mut device_only = 0;
        for case in cases().iter().filter(|case| case["operation"] == "decode") {
            let wire = Wire::of(&case["inputs"]);
            if let Wire::Text(body) = &wire
                && body.len() > super::MAX_FRAME_BYTES
                && case.get("expected").is_some()
            {
                assert_eq!(FromHost::decode(wire.message()).err(), Some(ErrorCode::FrameTooLarge), "{}", text(case, "id"));
                assert_eq!(ToHost::decode(wire.message()).err(), Some(ErrorCode::FrameTooLarge), "{}", text(case, "id"));
                device_only += 1;
                continue;
            }
            let expected = case["error"].as_str().filter(|code| frame_codes.contains(code));
            for got in [FromHost::decode(wire.message()).err(), ToHost::decode(wire.message()).err()] {
                let got = got.map(ErrorCode::name).filter(|code| frame_codes.contains(code));
                assert_eq!(got, expected, "{}", text(case, "id"));
            }
            checked += 1;
        }
        assert!(checked > 60);
        assert!(device_only >= 1, "the vectors hold a page article past rule 1's size");
    }

    fn call() -> HostCall {
        let args = json!({"title": "Groceries", "text": "eggs\noat milk"}).as_object().cloned().expect("arguments");
        HostCall {
            call_id: String::from("call-1"),
            op: String::from("notes_add"),
            args,
            budget_ms: 150_000,
            origin: Origin::Turn,
            work: String::from("turn-7"),
            action: None,
            commit: None,
            read_outside: None,
            lift: None,
        }
    }

    #[test]
    fn writes_v_and_type_first_and_the_exact_keepalive() {
        assert_eq!(FromHost::Ping.encode().as_deref(), Ok(super::PING));
        assert_eq!(ToHost::Pong.encode().as_deref(), Ok(super::PONG));
        assert_eq!(FromHost::Leave.encode().as_deref(), Ok(r#"{"v":1,"type":"host_leave"}"#));
        let result = FromHost::Result(HostResult::cancelled("call-1")).encode().expect("a result");
        assert_eq!(result, r#"{"v":1,"type":"host_result","callId":"call-1","outcome":"cancelled"}"#);
        assert!(ToHost::Call(call()).encode().expect("a call").starts_with(r#"{"v":1,"type":"host_call","callId":"call-1","op":"notes_add","args":{"#));
    }

    // From minor 128 a call may say its work read content from outside; it is only ever `true`, and a call without it reads as before.
    #[test]
    fn a_call_may_say_its_work_read_content_from_outside() {
        let plain = ToHost::Call(call()).encode().expect("a call");
        assert!(!plain.contains("readOutside"));
        let flagged = HostCall { read_outside: Some(true), ..call() };
        let wire = ToHost::Call(flagged.clone()).encode().expect("a flagged call");
        assert!(wire.ends_with(r#","readOutside":true}"#), "{wire}");
        assert_eq!(ToHost::decode(Message::Text(&wire)), Ok(ToHost::Call(flagged)));
        assert_eq!(ToHost::decode(Message::Text(&plain.replace(r#""work":"turn-7""#, r#""work":"turn-7","readOutside":false"#))), Err(ErrorCode::InvalidFrame));
        assert_eq!(ToHost::decode(Message::Text(&plain.replace(r#""work":"turn-7""#, r#""work":"turn-7","readOutside":null"#))), Err(ErrorCode::InvalidFrame));
        assert_eq!(ToHost::decode(Message::Text(&plain.replace(r#""work":"turn-7""#, r#""work":"turn-7","readOutside":"yes""#))), Err(ErrorCode::InvalidFrame));
        assert_eq!(super::READ_MINOR, 128);
    }

    const DIGEST: &str = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";

    // From minor 136 a call may carry the lifts of the person's yes (rule 26.13): one to four, each an id and a digest, and nothing else.
    #[test]
    fn a_call_may_carry_the_lifts_of_the_persons_yes() {
        use super::{Lift, MAX_LIFTS};
        let lift = |id: &str| Lift { id: String::from(id), digest: String::from(DIGEST) };
        let plain = ToHost::Call(call()).encode().expect("a call");
        assert!(!plain.contains("lift"));
        let lifted = HostCall { lift: Some(vec![lift("h0123456789ab"), lift("h2")]), ..call() };
        let wire = ToHost::Call(lifted.clone()).encode().expect("a lifted call");
        assert!(wire.contains(r#""lift":[{"id":"h0123456789ab","digest":"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ"},{"id":"h2","digest""#), "{wire}");
        assert_eq!(ToHost::decode(Message::Text(&wire)), Ok(ToHost::Call(lifted)));
        let with = |lifts: &str| plain.replace(r#""work":"turn-7""#, &format!(r#""work":"turn-7","lift":{lifts}"#));
        let one = |id: &str, digest: &str| format!(r#"[{{"id":"{id}","digest":"{digest}"}}]"#);
        for refused in [
            with("[]"),
            with(&one("H1", DIGEST)),
            with(&one("", DIGEST)),
            with(&one(&"h".repeat(33), DIGEST)),
            with(&one("h1", &DIGEST[1..])),
            with(&one("h1", &format!("{DIGEST}=="))),
            with(&one("h1", &DIGEST.replace('a', "+"))),
            with(r#"[{"id":"h1","digest":"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ","extra":1}]"#),
            with(r#"[{"id":"h1"}]"#),
            with(r#""h1""#),
            with("null"),
        ] {
            assert_eq!(ToHost::decode(Message::Text(&refused)), Err(ErrorCode::InvalidFrame), "{refused}");
        }
        let many = (0..=MAX_LIFTS).map(|at| lift(&format!("h{at}"))).collect::<Vec<_>>();
        assert!(ToHost::Call(HostCall { lift: Some(many[..MAX_LIFTS].to_vec()), ..call() }).encode().is_ok());
        assert_eq!(ToHost::Call(HostCall { lift: Some(many), ..call() }).encode(), Err(ErrorCode::InvalidFrame));
        assert_eq!((super::LIFT_MINOR, super::HELLO_MINOR), (136, 257));
    }

    // A call refused as `held` may say what it would have acted on; a call that ran or failed may say which lift it used (rule 26.13).
    #[test]
    fn a_result_may_say_what_a_held_call_would_act_on_and_which_lift_a_call_used() {
        use super::{Held, HeldField, MAX_HELD_FIELDS, MAX_HELD_VALUE};
        let held = Held {
            app: String::from("Mail"),
            window: Some(String::from("New Message")),
            element: Some(String::from("Send")),
            fields: vec![
                HeldField { role: String::from("TextField"), label: Some(String::from("To")), value: String::from("ana@example.com") },
                HeldField { role: String::from("TextArea"), label: None, value: String::new() },
            ],
            digest: String::from(DIGEST),
        };
        let result = HostResult::held("call-1", Some(held.clone()));
        let wire = FromHost::Result(result.clone()).encode().expect("a held result");
        assert!(wire.contains(r#""code":"held","held":{"app":"Mail","window":"New Message","element":"Send","fields":[{"role":"TextField","label":"To","value":"ana@example.com"},{"role":"TextArea","value":""}],"digest":""#), "{wire}");
        assert_eq!(FromHost::decode(Message::Text(&wire)), Ok(FromHost::Result(result)));
        let bare = FromHost::Result(HostResult::held("call-1", None)).encode().expect("a held result without a record");
        assert_eq!(bare, r#"{"v":1,"type":"host_result","callId":"call-1","outcome":"refused","code":"held"}"#);
        // Only a refusal as `held` carries the record, and nothing in it may run over lines or past its limits.
        let record = |outcome: Outcome, code: &str, held: Held| HostResult { held: Some(Box::new(held)), ..HostResult::ended("call-1", outcome, code, None) };
        assert!(FromHost::Result(record(Outcome::Refused, "not_allowed", held.clone())).encode().is_err());
        assert!(FromHost::Result(record(Outcome::Failed, "held", held.clone())).encode().is_err());
        for bad in [
            Held { app: String::new(), ..held.clone() },
            Held { app: "x".repeat(121), ..held.clone() },
            Held { window: Some(String::from("a\nb")), ..held.clone() },
            Held { window: Some("x".repeat(201)), ..held.clone() },
            Held { element: Some(String::new()), ..held.clone() },
            Held { fields: vec![HeldField { value: "x".repeat(MAX_HELD_VALUE + 1), ..held.fields[0].clone() }], ..held.clone() },
            Held { fields: vec![HeldField { value: String::from("tab\there"), ..held.fields[0].clone() }], ..held.clone() },
            Held { fields: vec![HeldField { label: Some(String::from("a\nb")), ..held.fields[0].clone() }], ..held.clone() },
            Held { fields: vec![HeldField { role: String::new(), ..held.fields[0].clone() }], ..held.clone() },
            Held { fields: vec![held.fields[0].clone(); MAX_HELD_FIELDS + 1], ..held.clone() },
            Held { digest: String::from("short"), ..held.clone() },
        ] {
            assert!(FromHost::Result(record(Outcome::Refused, "held", bad)).encode().is_err());
        }
        assert!(
            FromHost::Result(record(
                Outcome::Refused,
                "held",
                Held { fields: vec![HeldField { value: "x".repeat(MAX_HELD_VALUE), ..held.fields[0].clone() }; 16], window: Some("w".repeat(200)), ..held }
            ))
            .encode()
            .is_ok()
        );
        let ran = |outcome: Outcome, lifted: &str| {
            let mut result = if outcome == Outcome::Done {
                HostResult::done("call-1", String::from("ok"), None)
            } else {
                HostResult::ended("call-1", outcome, "failed", None)
            };
            result.lifted = Some(String::from(lifted));
            result
        };
        let done = FromHost::Result(ran(Outcome::Done, "h0123456789ab")).encode().expect("a done result with a lift");
        assert!(done.ends_with(r#","lifted":"h0123456789ab"}"#), "{done}");
        assert_eq!(FromHost::decode(Message::Text(&done)), Ok(FromHost::Result(ran(Outcome::Done, "h0123456789ab"))));
        assert!(FromHost::Result(ran(Outcome::Failed, "h1")).encode().is_ok());
        assert!(FromHost::Result(ran(Outcome::Refused, "h1")).encode().is_err(), "a refused call used no lift");
        assert!(FromHost::Result(ran(Outcome::Done, "H1")).encode().is_err());
        assert!(FromHost::Result(ran(Outcome::Done, &"h".repeat(33))).encode().is_err());
        assert_eq!(FromHost::decode(Message::Text(&done.replace(r#""lifted":"h0123456789ab""#, r#""lifted":null"#))), Err(ErrorCode::InvalidFrame));
        assert_eq!(FromHost::decode(Message::Text(&done.replace(r#""lifted""#, r#""lift""#))), Err(ErrorCode::InvalidFrame));
    }

    #[test]
    fn refuses_what_a_strict_reader_must() {
        let sent = ToHost::Call(call()).encode().expect("a call");
        assert_eq!(ToHost::decode(Message::Text(&sent)), Ok(ToHost::Call(call())));
        for (wire, code) in [
            (sent.replace(r#""args":{"#, r#""args":{"title":"Other","#), ErrorCode::Malformed),
            (sent.replace(r#""budgetMs":150000"#, r#""budgetMs":150000.0"#), ErrorCode::Malformed),
            (sent.replace(r#""budgetMs":150000"#, r#""budgetMs":1.5e5"#), ErrorCode::Malformed),
            (sent.replace(r#""budgetMs":150000"#, r#""budgetMs":"150000""#), ErrorCode::InvalidFrame),
            (sent.replace(r#""work":"turn-7""#, r#""work":"turn-7","extra":true"#), ErrorCode::InvalidFrame),
            (sent.replace(r#""work":"turn-7""#, r#""work":null"#), ErrorCode::InvalidFrame),
            (sent.replace(r#""origin":"turn""#, r#""origin":"Turn""#), ErrorCode::InvalidFrame),
            (sent.replace(r#""title":"Groceries""#, r#""title":"\ud800""#), ErrorCode::Malformed),
            (sent.replace(r#""title":"Groceries""#, r#""title":{"text":"Groceries"}"#), ErrorCode::InvalidFrame),
            (sent.replace(r#""title":"Groceries""#, r#""count":-0"#), ErrorCode::Malformed),
            (sent.replace(r#""title":"Groceries""#, r#""count":-9007199254740992"#), ErrorCode::Malformed),
            (sent.replace(r#""type":"host_call""#, r#""type":"toString""#), ErrorCode::UnknownFrame),
            (sent.replace(r#""type":"host_call""#, r#""type":"presence""#), ErrorCode::UnknownFrame),
            (sent.replace(r#""v":1"#, r#""v":2"#), ErrorCode::UnsupportedVersion),
            (format!("\u{feff}{sent}"), ErrorCode::Malformed),
            (format!("{sent} {sent}"), ErrorCode::Malformed),
        ] {
            assert_eq!(ToHost::decode(Message::Text(&wire)), Err(code), "{wire}");
        }
        assert!(ToHost::decode(Message::Text(&sent.replace(r#""title":"Groceries""#, r#""count":-9007199254740991"#))).is_ok());
        // A value from a set is its text alone, never an object naming it, in either direction.
        for wire in [
            sent.replace(r#""origin":"turn""#, r#""origin":{"turn":null}"#),
            String::from(r#"{"v":1,"type":"host_cancel","callId":"call-1","reason":{"stopped":null}}"#),
            String::from(r#"{"v":1,"type":"error","code":{"malformed":null},"version":"1.1"}"#),
        ] {
            assert_eq!(ToHost::decode(Message::Text(&wire)), Err(ErrorCode::InvalidFrame), "{wire}");
        }
        let event = r#"{"v":1,"type":"host_event","callId":"call-1","event":{"asking":null}}"#;
        assert_eq!(FromHost::decode(Message::Text(event)), Err(ErrorCode::InvalidFrame));
        // Nesting past any frame's shape is refused, however deep, without a crash.
        for depth in [200, 60_000] {
            let nested = format!(r#"{{"v":1,"type":"host_pause","deep":{}{}}}"#, "[".repeat(depth), "]".repeat(depth));
            assert_eq!(ToHost::decode(Message::Text(&nested)), Err(ErrorCode::Malformed), "{depth} deep");
        }
        // A host's own frame types aren't the server's, and the reverse.
        assert_eq!(ToHost::decode(Message::Text(super::PING)), Err(ErrorCode::UnknownFrame));
        assert_eq!(FromHost::decode(Message::Text(super::PONG)), Err(ErrorCode::UnknownFrame));
        assert_eq!(ToHost::decode(Message::Binary(10)), Err(ErrorCode::Malformed));
        assert_eq!(ToHost::decode(Message::Binary(super::MAX_FRAME_BYTES + 1)), Err(ErrorCode::FrameTooLarge));
    }

    #[test]
    fn a_result_too_long_or_out_of_shape_is_never_written() {
        let long = HostResult::done("call-1", "é".repeat(super::MAX_RESULT_TEXT + 1), None);
        assert_eq!(FromHost::Result(long).encode(), Err(ErrorCode::InvalidFrame));
        let at_limit = HostResult::done("call-1", "🦔".repeat(super::MAX_RESULT_TEXT), None);
        assert!(FromHost::Result(at_limit).encode().is_ok_and(|text| text.len() < super::MAX_FRAME_BYTES));
        let empty = HostResult::done("call-1", String::new(), None);
        assert_eq!(FromHost::Result(empty).encode(), Err(ErrorCode::InvalidFrame));
        let mut granted = HostResult::cancelled("call-1");
        granted.grant = Some(super::Grant::Asked);
        assert_eq!(FromHost::Result(granted).encode(), Err(ErrorCode::InvalidFrame));
    }

    const RUN: &str = "r0123456789abcdef";
    const SESSION: &str = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
    const REQUEST: &str = "AAAAAAAAAAAAAAAAAAAAAA";

    fn nothing(event: CodeReport) -> HostCode {
        HostCode {
            run: None,
            session: None,
            event,
            request: None,
            tool: None,
            input: None,
            hash: None,
            wait_ms: None,
            answer: None,
            state: None,
            exit: None,
            cursor: None,
            seq: None,
            text: None,
            call: None,
            command: None,
        }
    }

    fn result() -> HostCode {
        HostCode {
            run: Some(String::from(RUN)),
            cursor: Some(12),
            exit: Some(0),
            text: Some(String::from("All done.")),
            seq: Some(9),
            ..nothing(CodeReport::Result)
        }
    }

    fn asking() -> HostCode {
        HostCode {
            run: Some(String::from(RUN)),
            request: Some(String::from(REQUEST)),
            tool: Some(String::from("Bash")),
            input: Some(String::from("{\"command\": \"npm test\"}")),
            hash: Some("a".repeat(64)),
            wait_ms: Some(600_000),
            ..nothing(CodeReport::Request)
        }
    }

    fn settled() -> HostCode {
        HostCode { run: Some(String::from(RUN)), request: Some(String::from(REQUEST)), answer: Some(CodeAnswer::Lapsed), ..nothing(CodeReport::Settled) }
    }

    fn state(state: CodeState) -> HostCode {
        HostCode { run: Some(String::from(RUN)), state: Some(state), ..nothing(CodeReport::State) }
    }

    fn written(frame: HostCode) -> Result<String, ErrorCode> {
        FromHost::Code(frame).encode()
    }

    #[test]
    fn a_code_report_is_written_in_the_order_the_server_reads_and_reads_back() {
        let text = written(asking()).expect("a request");
        assert!(text.starts_with(r#"{"v":1,"type":"host_code","#), "{text}");
        assert!(text.contains(r#""waitMs":600000"#) && text.contains(r#""event":"request""#), "{text}");
        for frame in [
            asking(),
            settled(),
            HostCode { exit: Some(-255), cursor: Some(1_000_000), ..state(CodeState::Ended) },
            HostCode { run: None, session: Some(String::from(SESSION)), ..state(CodeState::NeedsComputer) },
            state(CodeState::Asking),
        ] {
            let text = written(frame.clone()).expect("written");
            assert_eq!(FromHost::decode(Message::Text(&text)), Ok(FromHost::Code(frame)));
        }
        assert_eq!(FromHost::Code(settled()).type_name(), "host_code");
        assert_eq!(super::CODE_MINOR, 85);
    }

    // Rules 882 to 884: the number of a report, and a run's result with the program's last words.
    #[test]
    fn a_report_may_carry_its_number_and_a_run_ends_with_a_result_that_holds_its_last_words() {
        for frame in [
            result(),
            HostCode { exit: None, text: None, seq: None, ..result() },
            HostCode { seq: Some(1), ..state(CodeState::Working) },
            HostCode { seq: Some(2_147_483_647), ..asking() },
        ] {
            let text = written(frame.clone()).expect("written");
            assert_eq!(FromHost::decode(Message::Text(&text)), Ok(FromHost::Code(frame)), "{text}");
        }
        let text = written(result()).expect("a result");
        assert!(text.contains(r#""event":"result""#) && text.contains(r#""text":"All done.""#) && text.contains(r#""seq":9"#), "{text}");
        // A number outside 1 to 2147483647 is never written.
        for seq in [0, 2_147_483_648, u64::MAX] {
            assert_eq!(written(HostCode { seq: Some(seq), ..state(CodeState::Working) }), Err(ErrorCode::InvalidFrame), "{seq}");
        }
        // A result is for a run, names its last line, and holds none of the members of the other events.
        let broken = [
            HostCode { run: None, session: Some(String::from(SESSION)), ..result() },
            HostCode { cursor: None, ..result() },
            HostCode { state: Some(CodeState::Ended), ..result() },
            HostCode { request: Some(String::from(REQUEST)), ..result() },
            HostCode { answer: Some(CodeAnswer::Deny), ..result() },
            HostCode { tool: Some(String::from("Bash")), ..result() },
            HostCode { exit: Some(256), ..result() },
        ];
        for frame in broken {
            assert_eq!(written(frame), Err(ErrorCode::InvalidFrame));
        }
        // The last words are 1 to 8000 UTF-16 units with no control character but tab and line feed, and belong to a result alone.
        let long = "a".repeat(8000);
        assert!(written(HostCode { text: Some(long.clone()), ..result() }).is_ok());
        assert!(written(HostCode { text: Some(format!("{long}a")), ..result() }).is_err());
        assert!(written(HostCode { text: Some("😀".repeat(4000)), ..result() }).is_ok(), "8000 units");
        assert!(written(HostCode { text: Some("😀".repeat(4001)), ..result() }).is_err(), "8002 units");
        for text in ["", "line\u{0}break", "esc\u{1b}[0m", "return\rhere"] {
            assert!(written(HostCode { text: Some(text.to_owned()), ..result() }).is_err(), "{text:?}");
        }
        assert!(written(HostCode { text: Some(String::from("two\nlines\tand a tab")), ..result() }).is_ok());
        assert!(written(HostCode { text: Some(String::from("words")), ..state(CodeState::Ended) }).is_err(), "text is for a result alone");
        assert_eq!(super::CODE_REPORT_MINOR, 91);
    }

    const CALL: &str = "BBBBBBBBBBBBBBBBBBBBBB";

    fn command() -> HostCode {
        HostCode {
            run: Some(String::from(RUN)),
            call: Some(String::from(CALL)),
            command: Some(String::from("tasks list --open")),
            seq: Some(10),
            ..nothing(CodeReport::Command)
        }
    }

    fn over() -> HostCode {
        HostCode { run: Some(String::from(RUN)), call: Some(String::from(CALL)), seq: Some(11), ..nothing(CodeReport::CommandOver) }
    }

    // Rules 1036 and 1037: a command line a run's model wrote, and the host's word that its call is over.
    #[test]
    fn a_command_is_written_with_its_call_and_line_and_its_end_with_the_call_alone() {
        for frame in [command(), over(), HostCode { run: None, session: Some(String::from(SESSION)), ..command() }] {
            let text = written(frame.clone()).expect("written");
            assert_eq!(FromHost::decode(Message::Text(&text)), Ok(FromHost::Code(frame)), "{text}");
        }
        let text = written(command()).expect("a command");
        assert!(text.contains(r#""event":"command""#) && text.contains(&format!(r#""call":"{CALL}""#)) && text.contains(r#""seq":10"#), "{text}");
        assert!(written(over()).expect("an end").contains(r#""event":"command_over""#));
        let broken = [
            HostCode { call: None, ..command() },
            HostCode { command: None, ..command() },
            HostCode { call: Some(String::from("short")), ..command() },
            HostCode { call: Some(String::from("BBBBBBBBBBBBBBBBBBBBB=")), ..command() },
            HostCode { command: Some(String::new()), ..command() },
            HostCode { request: Some(String::from(REQUEST)), ..command() },
            HostCode { state: Some(CodeState::Working), ..command() },
            HostCode { cursor: Some(1), ..command() },
            HostCode { exit: Some(0), ..command() },
            HostCode { text: Some(String::from("words")), ..command() },
            HostCode { command: Some(String::from("tasks list")), ..over() },
            HostCode { call: None, ..over() },
            HostCode { request: Some(String::from(REQUEST)), ..over() },
            HostCode { call: Some(String::from(CALL)), ..state(CodeState::Working) },
            HostCode { command: Some(String::from("tasks list")), ..settled() },
        ];
        for (index, frame) in broken.into_iter().enumerate() {
            assert_eq!(written(frame), Err(ErrorCode::InvalidFrame), "case {index}");
        }
        // The line is 1 to 4000 UTF-16 units with no control character but tab and line feed.
        assert!(written(HostCode { command: Some("a".repeat(4000)), ..command() }).is_ok());
        assert!(written(HostCode { command: Some("a".repeat(4001)), ..command() }).is_err());
        assert!(written(HostCode { command: Some("😀".repeat(2000)), ..command() }).is_ok(), "4000 units");
        assert!(written(HostCode { command: Some("😀".repeat(2001)), ..command() }).is_err(), "4002 units");
        for line in ["a\u{0}b", "a\u{7}b", "a\rb", "esc\u{1b}[0m"] {
            assert!(written(HostCode { command: Some(line.to_owned()), ..command() }).is_err(), "{line:?}");
        }
        assert!(written(HostCode { command: Some(String::from("two\nlines\tand a tab")), ..command() }).is_ok());
        assert_eq!(super::CODE_COMMAND_MINOR, 210);
        assert_eq!(super::MAX_CODE_COMMAND, 4000);
    }

    // The device-host spec's rule 65 (capability `remote_follow`): a followed session grew. The wire carries the session and nothing of the transcript.
    #[test]
    fn a_grew_report_serializes_to_the_session_and_the_event_and_nothing_else() {
        let frame = HostCode::grew(SESSION);
        let json = serde_json::to_value(&frame).expect("serializes");
        let mut keys: Vec<&str> = json.as_object().expect("an object").keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, ["event", "session"], "exactly the session besides the event");
        assert_eq!(json["event"], "grew");
        assert_eq!(json["session"], SESSION);
        let text = written(frame.clone()).expect("a grew is written");
        assert_eq!(text, format!(r#"{{"v":1,"type":"host_code","session":"{SESSION}","event":"grew"}}"#));
        assert_eq!(FromHost::decode(Message::Text(&text)), Ok(FromHost::Code(frame)));
    }

    // The host's `Grew` event is the one report `HostCode::grew` makes: the session and the event, nothing else, and it is not numbered.
    #[test]
    fn the_hosts_grew_event_becomes_a_grew_report_with_the_session_alone() {
        let report = HostCode::from(&crate::code::CodeEvent::Grew { session: String::from(SESSION) });
        assert!(report == HostCode::grew(SESSION) && !report.is_numbered());
        assert_eq!(written(report).expect("written"), format!(r#"{{"v":1,"type":"host_code","session":"{SESSION}","event":"grew"}}"#));
    }

    #[test]
    fn a_grew_report_is_never_written_with_a_run_a_number_or_a_word_of_the_transcript() {
        let grew = || HostCode::grew(SESSION);
        let broken = [
            HostCode { run: Some(String::from(RUN)), session: None, ..grew() },
            HostCode { run: Some(String::from(RUN)), ..grew() },
            HostCode { session: None, ..grew() },
            HostCode { seq: Some(3), ..grew() },
            HostCode { cursor: Some(3), ..grew() },
            HostCode { state: Some(CodeState::Working), ..grew() },
            HostCode { text: Some(String::from("words")), ..grew() },
            HostCode { request: Some(String::from(REQUEST)), ..grew() },
            HostCode { answer: Some(CodeAnswer::Allow), ..grew() },
            HostCode { exit: Some(0), ..grew() },
            HostCode { tool: Some(String::from("Bash")), ..grew() },
            HostCode { call: Some(String::from(CALL)), ..grew() },
            HostCode { command: Some(String::from("tasks list")), ..grew() },
        ];
        for (index, frame) in broken.into_iter().enumerate() {
            assert_eq!(written(frame), Err(ErrorCode::InvalidFrame), "case {index}");
        }
        assert!(written(grew()).is_ok());
        assert!(!grew().is_numbered() && state(CodeState::Working).is_numbered() && result().is_numbered());
    }

    #[test]
    fn a_code_report_naming_both_or_neither_of_a_run_and_a_session_is_never_written() {
        let both = HostCode { session: Some(String::from(SESSION)), ..state(CodeState::Working) };
        let neither = HostCode { run: None, ..state(CodeState::Working) };
        for frame in [both, neither] {
            assert_eq!(written(frame), Err(ErrorCode::InvalidFrame));
        }
        for run in ["R0123456789abcdef", "r0123456789abcde", "r0123456789abcdeg", "0123456789abcdef0"] {
            assert_eq!(written(HostCode { run: Some(String::from(run)), ..state(CodeState::Working) }), Err(ErrorCode::InvalidFrame), "{run}");
        }
        for session in [SESSION.to_uppercase().as_str(), "3f2c1a9e5b7d4c219e8f0a1b2c3d4e5f", "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5"] {
            let frame = HostCode { run: None, session: Some(String::from(session)), ..state(CodeState::Working) };
            assert_eq!(written(frame), Err(ErrorCode::InvalidFrame), "{session}");
        }
    }

    #[test]
    fn a_code_report_holds_the_members_its_event_names_and_no_others() {
        let without = |change: fn(&mut HostCode)| {
            let mut frame = asking();
            change(&mut frame);
            written(frame)
        };
        assert_eq!(without(|frame| frame.request = None), Err(ErrorCode::InvalidFrame));
        assert_eq!(without(|frame| frame.tool = None), Err(ErrorCode::InvalidFrame));
        assert_eq!(without(|frame| frame.input = None), Err(ErrorCode::InvalidFrame));
        assert_eq!(without(|frame| frame.hash = None), Err(ErrorCode::InvalidFrame));
        assert_eq!(without(|frame| frame.wait_ms = None), Err(ErrorCode::InvalidFrame));
        assert_eq!(without(|frame| frame.answer = Some(CodeAnswer::Allow)), Err(ErrorCode::InvalidFrame));
        assert_eq!(without(|frame| frame.state = Some(CodeState::Working)), Err(ErrorCode::InvalidFrame));
        assert_eq!(without(|frame| frame.exit = Some(0)), Err(ErrorCode::InvalidFrame));
        assert_eq!(without(|frame| (frame.run, frame.session) = (None, Some(String::from(SESSION)))), Err(ErrorCode::InvalidFrame), "a session asks nothing");
        // A settled report carries the request and how it ended, and none of what it asked.
        let mut late = settled();
        late.tool = Some(String::from("Bash"));
        assert_eq!(written(late), Err(ErrorCode::InvalidFrame));
        assert_eq!(written(HostCode { answer: None, ..settled() }), Err(ErrorCode::InvalidFrame));
        assert_eq!(written(HostCode { run: None, session: Some(String::from(SESSION)), ..settled() }), Err(ErrorCode::InvalidFrame));
        // A state report carries a state; `asking` is a run's, `needs_computer` a session's, and a code of exit only ends a run.
        assert_eq!(written(nothing(CodeReport::State)), Err(ErrorCode::InvalidFrame));
        assert_eq!(written(HostCode { request: Some(String::from(REQUEST)), ..state(CodeState::Working) }), Err(ErrorCode::InvalidFrame));
        assert_eq!(written(state(CodeState::NeedsComputer)), Err(ErrorCode::InvalidFrame));
        let watched = |state| HostCode { run: None, session: Some(String::from(SESSION)), state: Some(state), ..nothing(CodeReport::State) };
        assert_eq!(written(watched(CodeState::Asking)), Err(ErrorCode::InvalidFrame));
        assert_eq!(written(HostCode { exit: Some(0), ..watched(CodeState::Ended) }), Err(ErrorCode::InvalidFrame));
        assert_eq!(written(HostCode { exit: Some(0), ..state(CodeState::Working) }), Err(ErrorCode::InvalidFrame));
        assert_eq!(written(HostCode { exit: Some(256), ..state(CodeState::Ended) }), Err(ErrorCode::InvalidFrame));
        assert_eq!(written(HostCode { cursor: Some(1_000_001), ..state(CodeState::Working) }), Err(ErrorCode::InvalidFrame));
    }

    #[test]
    fn what_a_request_asks_is_held_to_the_server_s_limits() {
        let with = |change: fn(&mut HostCode)| {
            let mut frame = asking();
            change(&mut frame);
            written(frame)
        };
        assert_eq!(with(|frame| frame.request = Some(String::from("AAAAAAAAAAAAAAAAAAAAA"))), Err(ErrorCode::InvalidFrame));
        assert_eq!(with(|frame| frame.request = Some(String::from("AAAAAAAAAAAAAAAAAAAAA="))), Err(ErrorCode::InvalidFrame));
        assert_eq!(with(|frame| frame.hash = Some("A".repeat(64))), Err(ErrorCode::InvalidFrame), "the hash is lowercase");
        assert_eq!(with(|frame| frame.hash = Some("a".repeat(63))), Err(ErrorCode::InvalidFrame));
        assert_eq!(with(|frame| frame.wait_ms = Some(59_999)), Err(ErrorCode::InvalidFrame));
        assert_eq!(with(|frame| frame.wait_ms = Some(600_001)), Err(ErrorCode::InvalidFrame));
        assert!(with(|frame| frame.wait_ms = Some(60_000)).is_ok());
        assert_eq!(with(|frame| frame.tool = Some(String::new())), Err(ErrorCode::InvalidFrame));
        assert_eq!(with(|frame| frame.tool = Some("a".repeat(65))), Err(ErrorCode::InvalidFrame));
        assert_eq!(with(|frame| frame.tool = Some(String::from("Ba\nsh"))), Err(ErrorCode::InvalidFrame), "the tool's name is one line");
        assert!(with(|frame| frame.tool = Some("a".repeat(64))).is_ok());
        // The input may run over lines and hold a tab, but no other control character, and the server counts 8000 UTF-16 units.
        assert!(with(|frame| frame.input = Some(String::from("line one\n\tline two"))).is_ok());
        for bad in ["a\u{1b}[31m", "a\rb", "a\u{0}b", "a\u{85}b"] {
            let input = String::from(bad);
            assert_eq!(written(HostCode { input: Some(input), ..asking() }), Err(ErrorCode::InvalidFrame), "{bad:?}");
        }
        assert!(written(HostCode { input: Some("a".repeat(8000)), ..asking() }).is_ok());
        assert_eq!(written(HostCode { input: Some("a".repeat(8001)), ..asking() }), Err(ErrorCode::InvalidFrame));
        assert!(written(HostCode { input: Some("🦔".repeat(4000)), ..asking() }).is_ok());
        assert_eq!(written(HostCode { input: Some("🦔".repeat(4001)), ..asking() }), Err(ErrorCode::InvalidFrame));
        assert_eq!(written(HostCode { input: Some(String::new()), ..asking() }), Err(ErrorCode::InvalidFrame));
    }

    #[test]
    fn a_code_report_with_a_member_the_table_does_not_list_or_a_null_is_refused_on_reading() {
        let frame = |members: &str| format!(r#"{{"v":1,"type":"host_code",{members}}}"#);
        let ok = frame(&format!(r#""run":"{RUN}","event":"state","state":"working""#));
        assert!(matches!(FromHost::decode(Message::Text(&ok)), Ok(FromHost::Code(_))));
        for bad in [
            format!(r#""run":"{RUN}","event":"state","state":"working","extra":1"#),
            format!(r#""run":"{RUN}","event":"state","state":"working","cursor":null"#),
            format!(r#""run":"{RUN}","event":"state","state":"running""#),
            format!(r#""run":"{RUN}","event":"nope","state":"working""#),
            format!(r#""run":"{RUN}","event":"settled","request":"{REQUEST}","answer":"maybe""#),
        ] {
            assert!(FromHost::decode(Message::Text(&frame(&bad))).is_err(), "{bad}");
        }
    }

    #[test]
    fn every_code_event_becomes_a_frame_the_server_takes() {
        use crate::code::{CodeEvent, Outcome, RunState};
        let request = || CodeEvent::Request {
            run: String::from(RUN),
            request: String::from(REQUEST),
            tool: String::from("Edit"),
            input: String::from("{\"file_path\": \"/work/a.rs\"}"),
            hash: "b".repeat(64),
            wait_ms: 600_000,
        };
        let text = FromHost::code(&request()).encode().expect("a request");
        assert!(text.contains(r#""waitMs":600000"#) && text.contains(r#""event":"request""#), "{text}");
        for (outcome, word) in [(Outcome::Allowed, "allow"), (Outcome::Denied, "deny"), (Outcome::Lapsed, "lapsed")] {
            let text = FromHost::code(&CodeEvent::Settled { run: String::from(RUN), request: String::from(REQUEST), outcome }).encode().expect("settled");
            assert!(text.contains(&format!(r#""answer":"{word}""#)), "{text}");
        }
        let states = [(RunState::Running, "working"), (RunState::Waiting, "waiting"), (RunState::Asking, "asking"), (RunState::Ended, "ended")];
        for (state, word) in states {
            let event = CodeEvent::State { run: Some(String::from(RUN)), session: None, state, cursor: 7, exit: None };
            let text = FromHost::code(&event).encode().expect("a run's state");
            assert!(text.contains(&format!(r#""state":"{word}""#)) && text.contains(r#""cursor":7"#), "{text}");
        }
        let watched = CodeEvent::State { run: None, session: Some(String::from(SESSION)), state: RunState::NeedsComputer, cursor: 0, exit: None };
        let far = CodeEvent::State { run: Some(String::from(RUN)), session: None, state: RunState::Ended, cursor: 5_000_000, exit: Some(3) };
        assert!(FromHost::code(&far).encode().is_ok_and(|text| text.contains(r#""cursor":1000000"#) && text.contains(r#""exit":3"#)));
        // The exit code is a run's, and only once it ended: anything else says none, and one the server would refuse is left out.
        let said =
            |state, exit| FromHost::code(&CodeEvent::State { run: Some(String::from(RUN)), session: None, state, cursor: 1, exit }).encode().expect("a state");
        assert!(
            !said(RunState::Running, Some(1)).contains("exit")
                && !said(RunState::Ended, None).contains("exit")
                && !said(RunState::Ended, Some(300)).contains("exit")
        );
        let session_ended = CodeEvent::State { run: None, session: Some(String::from(SESSION)), state: RunState::Ended, cursor: 0, exit: Some(1) };
        assert!(FromHost::code(&session_ended).encode().is_ok_and(|text| !text.contains("exit")));
        assert!(FromHost::code(&watched).encode().is_ok_and(|text| text.contains(r#""state":"needs_computer""#)));
        // A report the server would refuse is never sent: a session isn't asking, and a wait under 60 s is not one the server takes.
        let asking_session = CodeEvent::State { run: None, session: Some(String::from(SESSION)), state: RunState::Asking, cursor: 0, exit: None };
        assert_eq!(FromHost::code(&asking_session).encode(), Err(ErrorCode::InvalidFrame));
        let CodeEvent::Request { run, request: asked, tool, input, hash, .. } = request() else { unreachable!() };
        let quick = CodeEvent::Request { run, request: asked, tool, input, hash, wait_ms: 30_000 };
        assert_eq!(FromHost::code(&quick).encode(), Err(ErrorCode::InvalidFrame));
    }

    #[test]
    fn a_code_report_prints_no_input() {
        let shown = format!("{:?}", HostCode { input: Some(String::from("rm -rf ~/secret-folder")), ..asking() });
        assert!(!shown.contains("secret-folder") && !shown.contains(RUN) && !shown.contains("npm"), "{shown}");
        assert!(shown.contains("Request"));
    }

    #[test]
    fn labels_are_one_clean_line() {
        let label = |name: &str| Label::from_name(name).map(|label| String::from(label.as_str()));
        assert_eq!(label("Ana’s MacBook Air").as_deref(), Some("Ana’s MacBook Air"));
        assert_eq!(label("  Studio\nMac\u{feff} ").as_deref(), Some("StudioMac"));
        assert_eq!(label(&format!("{}🦔🦔🦔", "Æ".repeat(39))).map(|label| label.chars().count()), Some(40));
        assert_eq!(label(&format!("{}  end", "a".repeat(39))).as_deref(), Some("a".repeat(39).as_str()));
        assert_eq!(label(" \u{7}\u{2028} "), None);
        assert_eq!(format!("{:?}", Label::from_name("Ana’s Mac")), "Some(Label(..))");
    }

    #[test]
    fn debug_prints_hold_no_content() {
        let welcome = super::Welcome { minor: 1, latest_seq: 0, activation_key: Some(String::from("c2VhbGVkLWtleQ")), server_minor: None, caps: None };
        let printed = format!("{:?} {:?} {welcome:?}", call(), HostResult::done("call-1", String::from("Dentist at 9:00"), None));
        for content in ["Groceries", "eggs", "Dentist", "c2VhbGVkLWtleQ"] {
            assert!(!printed.contains(content), "{printed}");
        }
        assert!(printed.contains("call-1") && printed.contains("notes_add"));
    }

    // A PC's host says its platform as the client protocol's `hostPlatforms` names it, and reads back as the same.
    #[test]
    fn a_pc_host_says_its_platform_as_windows() {
        for (platform, said) in [(super::Platform::Macos, "macos"), (super::Platform::Cloud, "cloud"), (super::Platform::Windows, "windows")] {
            assert_eq!(serde_json::to_value(platform).expect("a platform"), json!(said));
            assert_eq!(serde_json::from_value::<super::Platform>(json!(said)).expect("read back"), platform);
        }
        assert!(serde_json::from_value::<super::Platform>(json!("Windows")).is_err(), "as written, and no other way");
    }

    // `host_unit` and its answer (client protocol rule 1076, device-host rule 118).
    fn unit() -> HostUnit {
        HostUnit {
            unit: format!("{SESSION}.812"),
            session: String::from(SESSION),
            folder: String::from("~/Developer/app"),
            through: 812,
            turns: vec![HostUnitTurn {
                at: 1_793_950_000_000,
                person: String::from("fix the login redirect"),
                work: Some(vec![String::from("Edited src/login.ts"), String::from("Ran the tests")]),
                reply: Some(String::from("Fixed: the redirect now keeps the path.")),
            }],
        }
    }

    fn unit_written(frame: HostUnit) -> Result<String, ErrorCode> {
        FromHost::Unit(frame).encode()
    }

    #[test]
    fn a_handover_is_written_with_its_members_and_read_back() {
        use super::{HostUnitResult, UnitOutcome};
        let text = unit_written(unit()).expect("it fits");
        assert!(text.starts_with(&format!(r#"{{"v":1,"type":"host_unit","unit":"{SESSION}.812","session":"{SESSION}","#)), "{text}");
        assert_eq!(FromHost::decode(Message::Text(&text)), Ok(FromHost::Unit(unit())));
        // A turn with only the person's words has no work and no reply members at all.
        let bare = HostUnit { turns: vec![HostUnitTurn { work: None, reply: None, ..unit().turns[0].clone() }], ..unit() };
        let bare_text = unit_written(bare).expect("it fits");
        assert!(!bare_text.contains("work") && !bare_text.contains("reply"), "{bare_text}");
        for outcome in [UnitOutcome::Taken, UnitOutcome::Later, UnitOutcome::Refused] {
            let frame = ToHost::UnitResult(HostUnitResult { unit: format!("{SESSION}.812"), outcome });
            let wire = frame.encode().expect("it fits");
            assert_eq!(ToHost::decode(Message::Text(&wire)), Ok(frame));
        }
        assert_eq!(
            ToHost::UnitResult(HostUnitResult { unit: String::from("a.1"), outcome: UnitOutcome::Later }).encode().as_deref(),
            Ok(r#"{"v":1,"type":"host_unit_result","unit":"a.1","outcome":"later"}"#)
        );
        assert_eq!((super::HOST_UNIT_MINOR, super::HELLO_MINOR), (257, 257));
    }

    #[test]
    fn the_journal_switch_is_read_strictly_and_never_written_with_more() {
        use super::HostJournal;
        for (text, on) in [(r#"{"v":1,"type":"host_journal","on":true}"#, true), (r#"{"v":1,"type":"host_journal","on":false}"#, false)] {
            assert_eq!(ToHost::decode(Message::Text(text)), Ok(ToHost::Journal(HostJournal { on })), "{text}");
            assert_eq!(ToHost::Journal(HostJournal { on }).encode().as_deref(), Ok(text));
        }
        for refused in [
            r#"{"v":1,"type":"host_journal"}"#,
            r#"{"v":1,"type":"host_journal","on":"yes"}"#,
            r#"{"v":1,"type":"host_journal","on":1}"#,
            r#"{"v":1,"type":"host_journal","on":null}"#,
            r#"{"v":1,"type":"host_journal","on":true,"extra":1}"#,
        ] {
            assert_eq!(ToHost::decode(Message::Text(refused)), Err(ErrorCode::InvalidFrame), "{refused}");
        }
        assert!(ToHost::TYPES.contains(&"host_journal") && !FromHost::TYPES.contains(&"host_journal"), "a server frame only");
    }

    #[test]
    fn the_remote_grant_is_read_strictly_and_never_logged() {
        use super::HostGrant;
        let text = r#"{"v":1,"type":"remote_grant","grant":"o2Fh_-0"}"#;
        let grant = HostGrant { grant: String::from("o2Fh_-0") };
        assert_eq!(ToHost::decode(Message::Text(text)), Ok(ToHost::Grant(grant.clone())));
        assert_eq!(ToHost::Grant(grant.clone()).encode().as_deref(), Ok(text));
        assert!(!format!("{grant:?}").contains("o2Fh"), "the grant stays out of a debug line");
        let long = "A".repeat(super::MAX_GRANT_TEXT + 1);
        let too_long = format!(r#"{{"v":1,"type":"remote_grant","grant":"{long}"}}"#);
        for refused in [
            r#"{"v":1,"type":"remote_grant"}"#,
            r#"{"v":1,"type":"remote_grant","grant":""}"#,
            r#"{"v":1,"type":"remote_grant","grant":"a b"}"#,
            r#"{"v":1,"type":"remote_grant","grant":"abc=="}"#,
            r#"{"v":1,"type":"remote_grant","grant":7}"#,
            r#"{"v":1,"type":"remote_grant","grant":"abc","extra":1}"#,
            too_long.as_str(),
        ] {
            assert_eq!(ToHost::decode(Message::Text(refused)), Err(ErrorCode::InvalidFrame), "{refused}");
        }
        assert!(ToHost::TYPES.contains(&"remote_grant") && !FromHost::TYPES.contains(&"remote_grant"), "a server frame only");
    }

    #[test]
    fn a_handover_over_a_limit_or_out_of_shape_is_never_written() {
        let turn = || unit().turns[0].clone();
        let with = |f: &dyn Fn(&mut HostUnit)| {
            let mut frame = unit();
            f(&mut frame);
            unit_written(frame)
        };
        assert!(with(&|u| u.turns = vec![turn(); super::MAX_UNIT_TURNS]).is_ok());
        assert!(with(&|u| u.turns = vec![turn(); super::MAX_UNIT_TURNS + 1]).is_err(), "17 turns");
        assert!(with(&|u| u.turns = Vec::new()).is_err(), "no turn");
        assert!(with(&|u| u.turns[0].person = "a".repeat(600)).is_ok());
        assert!(with(&|u| u.turns[0].person = "a".repeat(601)).is_err());
        assert!(with(&|u| u.turns[0].person = "😀".repeat(300)).is_ok(), "600 units");
        assert!(with(&|u| u.turns[0].person = "😀".repeat(301)).is_err(), "602 units");
        assert!(with(&|u| u.turns[0].person = String::new()).is_err());
        assert!(with(&|u| u.turns[0].reply = Some("a".repeat(1000))).is_ok());
        assert!(with(&|u| u.turns[0].reply = Some("a".repeat(1001))).is_err());
        assert!(with(&|u| u.turns[0].reply = Some(String::new())).is_err());
        assert!(with(&|u| u.turns[0].work = Some(vec![String::from("x"); 6])).is_ok());
        assert!(with(&|u| u.turns[0].work = Some(vec![String::from("x"); 7])).is_err(), "7 work lines");
        assert!(with(&|u| u.turns[0].work = Some(Vec::new())).is_err(), "an empty list is no member");
        assert!(with(&|u| u.turns[0].work = Some(vec!["w".repeat(120)])).is_ok());
        assert!(with(&|u| u.turns[0].work = Some(vec!["w".repeat(121)])).is_err());
        assert!(with(&|u| u.folder = "f".repeat(201)).is_err());
        assert!(with(&|u| u.folder = String::new()).is_err());
        // Control characters: a person's words and a reply may hold a tab and a line feed; a line of work, a folder and everything else none.
        assert!(with(&|u| u.turns[0].person = String::from("two\nlines\tand a tab")).is_ok());
        assert!(with(&|u| u.turns[0].reply = Some(String::from("two\nlines"))).is_ok());
        for bad in ["a\u{0}b", "a\u{7}b", "a\rb", "esc\u{1b}[0m"] {
            assert!(with(&|u| u.turns[0].person = bad.to_owned()).is_err(), "{bad:?}");
            assert!(with(&|u| u.turns[0].reply = Some(bad.to_owned())).is_err(), "{bad:?}");
        }
        assert!(with(&|u| u.turns[0].work = Some(vec![String::from("two\nlines")])).is_err());
        assert!(with(&|u| u.folder = String::from("~/a\nb")).is_err());
        // Who it is for: a session's id, the id the unit names, and the range of its line.
        assert!(with(&|u| u.session = SESSION.to_uppercase()).is_err());
        assert!(with(&|u| u.unit = String::from("other.812")).is_err(), "the unit is the session and the line");
        assert!(with(&|u| u.unit = format!("{SESSION}.812 ")).is_err());
        assert!(with(&|u| (u.through, u.unit) = (0, format!("{SESSION}.0"))).is_err());
        assert!(with(&|u| (u.through, u.unit) = (1_000_001, format!("{SESSION}.1000001"))).is_err());
        assert!(with(&|u| u.turns[0].at = 9_007_199_254_740_992).is_err());
    }

    #[test]
    fn a_handover_with_a_member_the_server_does_not_know_or_a_null_is_refused_either_way() {
        let text = unit_written(unit()).expect("it fits");
        for wire in [
            text.replace(r#""through":812"#, r#""through":812,"transcript":"x""#),
            text.replace(r#""person":"#, r#""speaker":"me","person":"#),
            text.replace(r#""reply":"Fixed"#, r#""tool_output":"x","reply":"Fixed"#),
            text.replace(r#""folder":"~/Developer/app""#, r#""folder":null"#),
            text.replace(r#""at":1793950000000"#, r#""at":1793950000000.5"#),
            text.replace(r#""turns":["#, r#""turns":[null,"#),
        ] {
            assert!(FromHost::decode(Message::Text(&wire)).is_err(), "{wire}");
        }
        let result = r#"{"v":1,"type":"host_unit_result","unit":"a.1","outcome":"taken"}"#;
        assert!(ToHost::decode(Message::Text(result)).is_ok());
        for wire in [
            result.replace(r#""outcome":"taken""#, r#""outcome":"maybe""#),
            result.replace(r#""outcome":"taken""#, r#""outcome":{"taken":null}"#),
            result.replace(r#""outcome":"taken""#, r#""outcome":"taken","text":"x""#),
            result.replace(r#""unit":"a.1""#, r#""unit":"a b""#),
            result.replace(r#""unit":"a.1""#, &format!(r#""unit":"{}""#, "a".repeat(65))),
        ] {
            assert!(ToHost::decode(Message::Text(&wire)).is_err(), "{wire}");
        }
        // Each is the other direction's frame: a server never sends a handover and a host never sends the answer.
        assert_eq!(ToHost::decode(Message::Text(&text)), Err(ErrorCode::UnknownFrame));
        assert_eq!(FromHost::decode(Message::Text(result)), Err(ErrorCode::UnknownFrame));
    }

    fn data_open(extra: Value) -> String {
        let mut frame = json!({"v": 1, "type": "data_open", "chan": 1, "kind": "session", "session": "s1", "credit": 4_194_304});
        frame.as_object_mut().expect("object").extend(extra.as_object().expect("object").clone());
        frame.to_string()
    }

    #[test]
    fn a_data_frame_may_be_960_kib_and_no_frame_of_another_type_more_than_128() {
        let blocks = |filler: usize| format!(r#"{{"v":1,"type":"data_blocks","chan":1,"epoch":1,"seq":1,"blocks":[],"state":"{}"}}"#, "a".repeat(filler));
        let big = blocks(900 * 1024);
        assert!(big.len() > super::MAX_FRAME_BYTES && big.len() <= super::MAX_DATA_FRAME_BYTES);
        let decoded = FromHost::decode(Message::Text(&big)).expect("a data frame up to 960 KiB decodes");
        let encoded = decoded.encode().expect("and encodes");
        assert_eq!(FromHost::decode(Message::Text(&encoded)), Ok(decoded));
        let too_big = blocks(super::MAX_DATA_FRAME_BYTES);
        assert_eq!(FromHost::decode(Message::Text(&too_big)).err(), Some(ErrorCode::FrameTooLarge));
        let other = format!(r#"{{"v":1,"type":"host_status","label":"{}"}}"#, "a".repeat(200 * 1024));
        assert_eq!(FromHost::decode(Message::Text(&other)).err(), Some(ErrorCode::FrameTooLarge));
        let unknown = format!(r#"{{"v":1,"type":"nope","x":"{}"}}"#, "a".repeat(200 * 1024));
        assert_eq!(FromHost::decode(Message::Text(&unknown)).err(), Some(ErrorCode::FrameTooLarge));
        let from_server = data_open(json!({"session": "a".repeat(200 * 1024)}));
        assert_eq!(ToHost::decode(Message::Text(&from_server)).err(), Some(ErrorCode::FrameTooLarge));
    }

    #[test]
    fn an_attach_put_open_names_its_five_members_and_no_other_kind_may() {
        let session = "00000001-0000-4000-8000-000000000001";
        let put = |extra: Value| {
            let mut frame = json!({"kind": "attach_put", "session": session, "folder": "~/work", "attach": "pic_1-A", "what": "image", "name": "shot.png", "total": 524_288, "credit": 0});
            frame.as_object_mut().expect("object").extend(extra.as_object().expect("object").clone());
            data_open(frame)
        };
        let Ok(ToHost::DataOpen(open)) = ToHost::decode(Message::Text(&put(json!({})))) else { panic!("an attach_put open decodes") };
        assert_eq!(
            (open.kind.as_str(), open.total, open.what.as_deref(), open.attach.as_deref()),
            ("attach_put", Some(524_288), Some("image"), Some("pic_1-A"))
        );
        assert!(ToHost::decode(Message::Text(&put(json!({"total": 8 * 1024 * 1024})))).is_ok());
        for refused in [
            put(json!({"total": 0})),
            put(json!({"total": 8 * 1024 * 1024 + 1})),
            put(json!({"what": "video"})),
            put(json!({"attach": "a b"})),
            put(json!({"name": "two\nlines"})),
            put(json!({"folder": "relative"})),
            put(json!({"session": "s1"})),
            put(json!({"task": "t1"})),
            put(json!({"since": {"epoch": 1, "seq": 1}})),
            put(json!({"ref": "m.0.0.image"})),
            put(json!({"total": null})),
            put(json!({"credit": 67_108_865u64})),
            // A member of the five on any other kind is invalid, and so is one missing here.
            data_open(json!({"folder": "~/work"})),
            data_open(json!({"total": 5})),
            data_open(json!({"kind": "list", "name": "x"})),
            data_open(json!({"kind": "blob", "ref": "a", "what": "image"})),
        ] {
            assert_eq!(ToHost::decode(Message::Text(&refused)).err(), Some(ErrorCode::InvalidFrame), "{refused}");
        }
        for missing in ["folder", "attach", "what", "name", "total"] {
            let mut frame: Value = serde_json::from_str(&put(json!({}))).expect("json");
            frame.as_object_mut().expect("object").remove(missing);
            assert_eq!(ToHost::decode(Message::Text(&frame.to_string())).err(), Some(ErrorCode::InvalidFrame), "{missing}");
        }
    }

    #[test]
    fn a_data_open_is_refused_where_the_server_schema_refuses_it() {
        assert!(ToHost::decode(Message::Text(&data_open(json!({})))).is_ok());
        let refused = [
            data_open(json!({"since": {"epoch": 1, "seq": 1}, "tail": 5})),
            data_open(json!({"kind": "page", "limit": 10})),
            data_open(json!({"kind": "page", "limit": 10, "before": "a", "after": "b"})),
            data_open(json!({"kind": "page", "limit": 10, "before": "a", "around": "b"})),
            data_open(json!({"credit": null})),
            data_open(json!({"credit": 67_108_865u64})),
        ];
        for text in &refused {
            assert_eq!(ToHost::decode(Message::Text(text)).err(), Some(ErrorCode::InvalidFrame), "{text}");
        }
        let mut no_credit: Value = serde_json::from_str(&data_open(json!({}))).expect("json");
        no_credit.as_object_mut().expect("object").remove("credit");
        assert_eq!(ToHost::decode(Message::Text(&no_credit.to_string())).err(), Some(ErrorCode::InvalidFrame));
        assert!(ToHost::decode(Message::Text(&data_open(json!({"kind": "page", "limit": 10, "before": "a"})))).is_ok());
    }

    #[test]
    fn a_data_credit_grants_at_most_the_most_one_grant_may() {
        let credit = |bytes: u64| format!(r#"{{"v":1,"type":"data_credit","chan":1,"bytes":{bytes}}}"#);
        assert!(ToHost::decode(Message::Text(&credit(super::MAX_DATA_CREDIT))).is_ok());
        assert_eq!(ToHost::decode(Message::Text(&credit(super::MAX_DATA_CREDIT + 1))).err(), Some(ErrorCode::InvalidFrame));
    }

    #[test]
    fn a_data_frame_names_no_media_type_outside_the_allowlist_in_any_place() {
        let bad = json!({"mediaType": "image/svg+xml", "dataUrl": "data:image/svg+xml;base64,AAAA"});
        let good = json!({"mediaType": "image/png", "dataUrl": "data:image/png;base64,AAAA"});
        let file_bad = json!({"title": "t", "mediaType": "text/html", "ref": "r", "bytes": 1});
        let frame = |block: Value| format!(r#"{{"v":1,"type":"data_blocks","chan":1,"epoch":1,"seq":1,"blocks":[{block}]}}"#);
        let place = |name: &str, value: &Value| json!({"id": "b", name: value});
        assert!(FromHost::decode(Message::Text(&frame(place("image", &good)))).is_ok());
        for block in [
            place("image", &bad),
            place("file", &file_bad),
            place("attachments", &json!([good, file_bad])),
            json!({"id": "b", "result": {"images": [good, bad]}}),
        ] {
            assert_eq!(FromHost::decode(Message::Text(&frame(block.clone()))).err(), Some(ErrorCode::InvalidFrame), "{block}");
        }
        assert!(FromHost::decode(Message::Text(&frame(json!({"id": "b", "result": {"images": [good]}})))).is_ok());
    }
}
