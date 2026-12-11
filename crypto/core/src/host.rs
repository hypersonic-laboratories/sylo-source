//! A device host's proof, the actions done through it, and the approvals it signs (crypto objects spec, rules 238 to 243). A host, such as
//! Sylo for Mac, proves that it runs on a device the bundle lists with a proof that device's background key signs, fresh for each
//! connection: it binds the host's id to one activation and one moment, and the person's Sylo takes it once and keeps the device it named,
//! so a host stays one device's. An action done through a host names the host as its connection and the device-host op in `!host-op`; an
//! approval signed on the device that acts carries `!acting`, and passes only when its signer is the device the host's proof named.

use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::chain::Chain;
use crate::check::{bytes_of, check_ext, invalid, is_bytes, is_id, is_id_text, is_time, members, u64_of};
use crate::error::{Code, Result};
use crate::hash::HASH_LEN;
use crate::object::{self, ObjectType};
use crate::verify::{self, Acting, Command, KeyNeed, Row, SKEW, SignedBy, Taken, VerifiedApproval};

/// The extension of an action done through a host, naming the device-host op that carries it out (rule 242).
pub const OP_EXTENSION: &str = "!host-op";
/// The extension of an approval signed on the device that acts, naming its host (rule 243).
pub const ACTING_EXTENSION: &str = "!acting";
/// How long after its `at` a host proof is taken: five minutes, provisional (rule 240).
pub const PROOF_LIFETIME: u64 = 300_000;
/// The longest path a `files_trash` action names, as the device-host spec's paths are (rule 242).
pub const PATH_LIMIT: usize = 1024;

/// One op a host carries out under an approval: its name, its action kind, the `what` of a delete, and the members of its kind it takes
/// (rule 242's table).
struct HostOp {
    name: &'static str,
    kind: &'static str,
    what: Option<&'static str>,
    required: &'static [&'static str],
    optional: &'static [&'static str],
    one_entry: Option<&'static str>,
}

/// Rule 242's six ops: the device-host spec's sends and deletes whose summary maps onto an action kind with a member for every field.
const OPS: [HostOp; 6] = [
    HostOp { name: "mail_send", kind: "send", what: None, required: &["to", "subject", "text"], optional: &["cc"], one_entry: None },
    HostOp { name: "messages_send", kind: "send", what: None, required: &["to", "text"], optional: &[], one_entry: Some("to") },
    HostOp { name: "whatsapp_send", kind: "send", what: None, required: &["to", "text"], optional: &[], one_entry: Some("to") },
    HostOp { name: "notes_delete", kind: "delete", what: Some("note"), required: &["what", "items"], optional: &[], one_entry: Some("items") },
    HostOp { name: "calendar_delete", kind: "delete", what: Some("event"), required: &["what", "items"], optional: &[], one_entry: Some("items") },
    HostOp { name: "files_trash", kind: "delete", what: Some("file"), required: &["what", "items"], optional: &[], one_entry: Some("items") },
];

/// The members every action has (rule 75), which no op's row lists; `ext` besides, which holds `!host-op`.
const ACTION_MEMBERS: [&str; 7] = ["v", "type", "kind", "account", "run", "idem", "connection"];

/// What an action's `!host-op` holds, when it has one.
fn host_op_value(action: &Map) -> Option<&Value> {
    action.get("ext").and_then(Value::as_map)?.get(OP_EXTENSION)
}

/// The op a `!host-op` value names, of the six.
fn op_named(value: &Value) -> Option<&'static HostOp> {
    value.as_text().and_then(|name| OPS.iter().find(|op| op.name == name))
}

/// Whether an action object carries `!host-op` (rule 242).
pub fn is_host_action(action: &Map) -> bool {
    host_op_value(action).is_some()
}

/// The longest item a delete action may name, in code points: a path for `files_trash` (rule 242), a provider's id otherwise (rule 76).
pub(crate) fn delete_item_limit(action: &Map) -> usize {
    match host_op_value(action).and_then(op_named) {
        Some(op) if op.name == "files_trash" => PATH_LIMIT,
        _ => 998,
    }
}

/// Rule 242 on an action object whose kind's own members already passed (a `files_trash` path's length among them, rule 76 with
/// [`delete_item_limit`]): with `!host-op`, the op's kind, its members alone, its `what`, and one entry where its row says so.
pub(crate) fn check_operation(action: &Map) -> Result<()> {
    let Some(value) = host_op_value(action) else {
        return Ok(());
    };
    let op = op_named(value).ok_or(Code::InvalidObject)?;
    invalid(action.get("kind").and_then(Value::as_text) == Some(op.kind))?;
    let mut required = Vec::from(ACTION_MEMBERS);
    required.extend_from_slice(op.required);
    let mut optional = Vec::from(["ext"]);
    optional.extend_from_slice(op.optional);
    members(action, &required, &optional)?;
    invalid(op.what.is_none_or(|what| action.get("what").and_then(Value::as_text) == Some(what)))?;
    invalid(op.one_entry.is_none_or(|name| action.get(name).and_then(Value::as_array).is_some_and(|entries| entries.len() == 1)))
}

/// Rule 243 on an approval's body: `!acting`, when present, is the host's id.
pub(crate) fn check_acting(approval: &Map) -> Result<()> {
    let acting = approval.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(ACTING_EXTENSION));
    invalid(acting.is_none_or(|host| is_id(Some(host))))
}

/// Whether an approval is marked as signed on the device that acts (rule 243).
pub(crate) fn is_acting(approval: &Map) -> bool {
    approval.get("ext").and_then(Value::as_map).is_some_and(|ext| ext.contains(ACTING_EXTENSION))
}

/// The host an approval's `!acting` names (rule 243).
pub(crate) fn acting_host(approval: &Map) -> Option<&str> {
    approval.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(ACTING_EXTENSION)).and_then(Value::as_text)
}

/// Rule 238's members of a host proof's body.
pub(crate) fn check_host_proof(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "by", "host", "aud", "at"], &["ext"])?;
    invalid(["account", "bundle", "by", "aud"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(is_id(body.get("host")) && is_time(body.get("at")))?;
    check_ext(body)
}

/// The members of a host proof a device signs (rule 239), but `v`, `type` and `by`, which the signer fills in: the account, the newest head
/// it verified, the host's id, the activation key object's id and its clock. The platform device's `prepare` and `finish`, or a dev device's
/// `sign`, then sign them with the background key.
///
/// # Errors
/// [`Code::InvalidObject`] for a host id that isn't id text, or a time past 2^53 - 1.
pub fn proof_members(account: &[u8; HASH_LEN], bundle: &[u8; HASH_LEN], host: &str, activation: &[u8; HASH_LEN], at: u64) -> Result<Map> {
    invalid(is_id_text(host))?;
    let at = i64::try_from(at).ok().filter(|at| *at <= crate::cbor::MAX_INT).ok_or(Code::InvalidObject)?;
    Map::new()
        .with("account", Value::bytes(account))?
        .with("bundle", Value::bytes(bundle))?
        .with("host", Value::text(host))?
        .with("aud", Value::bytes(activation))?
        .with("at", Value::Int(at))
}

/// What the person's Durable Object holds when it checks a host proof (rule 240): the host id the `host_hello` names, its activation's key
/// object id and clock, and what it kept of the host's earlier proofs (rule 241).
#[derive(Debug, Clone, Copy)]
pub struct HostHello<'a> {
    /// The host id the `host_hello` names.
    pub host: &'a str,
    /// The id of the activation's key object.
    pub activation: &'a [u8],
    /// The verifier's clock.
    pub now: u64,
    /// The `at` of the last proof taken from this host, absent for one it has taken none from.
    pub last: Option<u64>,
    /// The device this host's first proof named, absent for one it has taken none from.
    pub device: Option<[u8; 16]>,
}

/// What a verified host proof tells the Durable Object (rule 240).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VerifiedHostProof {
    /// The proof's id.
    pub id: [u8; HASH_LEN],
    /// The device and the background key that signed it.
    pub signed: SignedBy,
    /// When the device made it, which the Durable Object keeps as the host's last (rule 241).
    pub at: u64,
}

/// Checks a host proof (rule 240) against the chain and what the Durable Object holds of the connection and the host.
///
/// # Errors
/// Rule 240's codes, in its order: rule 48's, `wrong_account`, `unknown_bundle_head`, `unknown_key`, `wrong_key_role`, `bad_signature`,
/// `wrong_audience`, `wrong_host`, `not_yet_valid`, `expired`, `wrong_device`.
pub fn verify_host_proof(chain: &Chain, proof: &[u8], hello: HostHello<'_>) -> Result<VerifiedHostProof> {
    let decoded = object::decode(ObjectType::HostProof, proof)?;
    let (signed, _) = verify::signed_by_device(chain, &decoded, Row::HostProof, KeyNeed::Background, Some(hello.now), Taken::Unproved)?;
    let map = &decoded.map;
    if bytes_of(map, "aud")? != hello.activation {
        return Err(Code::WrongAudience);
    }
    if map.get("host").and_then(Value::as_text) != Some(hello.host) {
        return Err(Code::WrongHost);
    }
    let at = u64_of(map, "at")?;
    if hello.now.saturating_add(SKEW) < at {
        return Err(Code::NotYetValid);
    }
    if hello.now >= at.saturating_add(PROOF_LIFETIME) || hello.last.is_some_and(|last| at <= last) {
        return Err(Code::Expired);
    }
    if hello.device.is_some_and(|device| device != signed.device) {
        return Err(Code::WrongDevice);
    }
    Ok(VerifiedHostProof { id: decoded.id()?, signed, at })
}

/// The action an approval signed on the device that acts is checked for (rule 243): the action's kind, the host's id, the device the host's
/// verified proof named, and the run the handler is in.
#[derive(Debug, Clone, Copy)]
pub struct ActingHost<'a> {
    /// The action's kind.
    pub kind: &'a str,
    /// The host's id, the action's connection.
    pub host: &'a str,
    /// The device the host's verified proof named (rule 241).
    pub device: [u8; 16],
    /// The handler's run.
    pub run: &'a str,
}

/// Checks an approval signed on the device that acts (rule 243): rule 78's checks, in its order, with `!acting` taken, then the action is
/// done through a host and approved for one use, the approval names that host, and its signer is the host's device.
///
/// # Errors
/// Rule 78's codes, in its order, then `wrong_action`, `wrong_host`, `wrong_device`.
#[expect(clippy::too_many_arguments, reason = "rule 78's inputs, each named in the spec, and where the approval came from (rule 250)")]
pub fn verify_host_approval(
    chain: &Chain,
    approval: &[u8],
    action: &[u8],
    acting: ActingHost<'_>,
    now: u64,
    used: u64,
    since: Option<u64>,
    taken: Taken,
) -> Result<VerifiedApproval> {
    let command = Command { kind: acting.kind, connection: acting.host, run: acting.run };
    verify::approval_checks(chain, approval, action, command, now, used, since, Acting::Host(acting.host, acting.device), taken)
}
