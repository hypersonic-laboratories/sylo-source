//! The operations of the specs' vector files, by name, over plain values: one dispatcher that the native tests and the WebAssembly test build
//! both run every case through. Tests only: it takes the test-only inputs (supplied file keys, ephemeral seeds, raw secrets) and signs with
//! ES256's deterministic nonce, so release builds leave it out.

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::allow;
use crate::app_seal;
use crate::call::{self, CallPart, EnvelopeTerms, ProposedCall};
use crate::card;
use crate::cbor::{self, Map, Value};
use crate::chain::{Chain, Pin, Verifier};
use crate::check::ScopeEpoch;
use crate::contact::{self, ContactCard};
use crate::ed25519::Seed;
use crate::envelope::{self, Authentication, RewrapTo};
use crate::error::Code;
use crate::fill::{self, CodeTarget, Field, FillKey, Request, Target};
use crate::hash::{self, KeyAlg, sha256};
use crate::host;
use crate::hub::{self, Floor, HubKey};
use crate::import;
use crate::invite;
use crate::item_body;
use crate::json::Json;
use crate::kem::{self, Recipient};
use crate::keyrelease::KeyRelease;
use crate::keyring;
use crate::keys::{Activation, Ark, DataKey, recovery_secret, recovery_signing};
use crate::lock;
use crate::object::{self, BundleHead, CancelTarget, Device, IntentKind, KeyEntry, ObjectType, ScopeKey, WebEntry};
use crate::otp::{self, SavedSeed};
use crate::pair::{self, Handshake, Kind, Offer, PairingKey, Party, Side, Step, Terms, Transferred};
use crate::passkey::{self, Environment};
use crate::photo::{self, ContactPhoto};
use crate::place::{self, Caller, NamedKey, Place};
use crate::platform::BackgroundKey;
use crate::pod;
use crate::preapproval;
use crate::processor;
use crate::random::Random;
use crate::recording;
use crate::remote;
use crate::restore::{self, BlobDigest, HandedRecord, Handoff, RecordDigest};
use crate::root::Root;
use crate::rotate;
use crate::routine;
use crate::secret::Secret;
use crate::service::{self, Backend, Received, ServiceKey, Signed};
use crate::sign::{SigningKey, sign_object_deterministic};
use crate::sso;
use crate::suffix;
use crate::unlock_log::{self, Entry, Head, Held, Served, SignedPin};
use crate::vault_items::{self, Record, SavedLogin, ServedLogin};
use crate::verify::{self, Canceller, Command, IntentRole, KeyNeed, ReceiptBinding, Taken, VerifiedReceipt};
use crate::view::{Expect, View};
use crate::web_unlock;
use crate::{b64u, bip39, es256};

mod backup;
mod chat;
mod group;
mod held;
mod home;
mod peers;
mod server;
mod talk;

/// The crypto objects spec's operations, every one of its operations table.
pub const CRYPTO_OBJECTS: [&str; 123] = [
    "cbor_encode",
    "cbor_decode",
    "object_id",
    "key_id",
    "decode_object",
    "derive_account",
    "derive_scope_secret",
    "derive_recipient",
    "derive_recovery_secret",
    "derive_activation",
    "recovery_words",
    "recovery_entropy",
    "seal",
    "open",
    "rewrap",
    "app_seal",
    "app_open",
    "sign_object",
    "verify_bundle",
    "verify_connection",
    "request_digest",
    "verify_request_proof",
    "verify_activation_request",
    "verify_cancel",
    "verify_web_unlock",
    "verify_intent",
    "open_intent_keys",
    "verify_approval",
    "verify_receipt",
    "verify_passkey",
    "open_deposit",
    "open_release",
    "unwrap_ark",
    "redeem_deposit",
    "use_key",
    "current_epoch",
    "seal_digest",
    "open_digest",
    "pair_share",
    "pair_key",
    "seal_box",
    "open_offer",
    "open_transfer",
    "entry_hash",
    "verify_companion",
    "verify_hands",
    "verify_host_fill_key",
    "vault_security",
    "seal_vault",
    "open_vault",
    "derive_fill_key",
    "seal_fill",
    "open_fill",
    "open_vault_labels",
    "seal_vault_fill",
    "seal_card",
    "open_card",
    "open_card_labels",
    "card_ref",
    "verify_card_approval",
    "verify_sso_approval",
    "card_lookup",
    "card_request",
    "card_answer",
    "otp_from_uri",
    "otp_code",
    "seal_otp",
    "open_otp_labels",
    "seal_otp_fill",
    "show_otp_code",
    "registrable_domain",
    "login_match",
    "allow_origin",
    "seal_login_fill",
    "seal_pod_login",
    "seal_pod_fill",
    "import_logins",
    "open_login_labels",
    "verify_call_approval",
    "verify_voice_consent",
    "sign_envelope",
    "verify_envelope",
    "covers_call",
    "covers_routine_action",
    "verify_preapproval",
    "covers_preapproved_action",
    "seal_part",
    "seal_segment",
    "open_part",
    "seal_backup",
    "seal_backup_segment",
    "rewrap_backup",
    "open_backup",
    "verify_host_proof",
    "verify_host_approval",
    "home_of",
    "verify_home_ticket",
    "derive_channel_key",
    "verify_tunnel_proof",
    "channel_handshake",
    "verify_channel_proof",
    "channel_seal",
    "channel_open",
    "verify_home_move",
    "open_home_release",
    "verify_home_receipt",
    "verify_home_receipts",
    "verify_home_manifest",
    "package_file_list",
    "package_file_list_pieces",
    "read_file_list_pieces",
    "check_package_file",
    "accept_view",
    "open_package_parts",
    "verify_mailbox_item",
    "open_epoch_link",
    "held_records",
    "open_scope_wrap",
    "seal_scope_wrap",
    "lapsed_head",
    "background_prepare",
    "background_finish",
    "verify_remote_grant",
];

/// The vector file of change `rotate` (crypto objects spec, rules 330 to 343), its own file as the Locked folder's is: the four operations
/// the change adds, and the shared ones its cases also use.
pub const CRYPTO_OBJECTS_ROTATE: [&str; 14] = [
    "derive_recovery_signing",
    "head_digest",
    "chain_state",
    "replace_fork",
    "decode_object",
    "verify_bundle",
    "current_epoch",
    "open_epoch_link",
    "open_intent_keys",
    "redeem_deposit",
    "unwrap_ark",
    "open_transfer",
    "open_offer",
    "verify_cancel",
];

/// The vector file of change `pod-made-logins` (crypto objects spec, rules 360 to 362), its own file too: the two operations the change adds.
pub const CRYPTO_OBJECTS_MADE: [&str; 2] = ["make_pod_login", "adopt_pod_login"];

/// The vector file of change `server` (crypto objects spec, rules 363 to 369), its own file as change `peers`'s is: the ten operations the
/// change adds, and the shared ones its cases also use, each with its optional `server`.
pub const CRYPTO_OBJECTS_SERVER: [&str; 13] = [
    "normalise_origin",
    "server_fingerprint",
    "make_server_proof",
    "verify_server_proof",
    "server_proof_refusal",
    "verify_connection_proofs",
    "members_digest",
    "name_activation",
    "open_kept_device",
    "seal_intent_keys",
    "decode_object",
    "verify_bundle",
    "open_offer",
];

/// The vector file of change `peers` (crypto objects spec, rules 344 to 359), its own file as change `rotate`'s is: the ten operations the
/// change adds, and the shared ones its cases also use.
pub const CRYPTO_OBJECTS_PEERS: [&str; 18] = [
    "derive_peer_signing",
    "make_peer_card",
    "verify_own_card",
    "make_line_statement",
    "verify_own_line",
    "verify_contact_pin",
    "verify_person",
    "seal_peer_item",
    "open_peer_item",
    "check_peer_item",
    "decode_object",
    "verify_intent",
    "open_intent_keys",
    "seal_scope_wrap",
    "open_scope_wrap",
    "open_epoch_link",
    "open_transfer",
    "open_deposit",
];

/// The vector file of change `talk` (crypto objects spec, rules 371 to 382, and change `web-talk`'s talk wrap, rule 389), its own file as change
/// `peers`'s is: the operations the change adds, and the shared ones its cases also use.
pub const CRYPTO_OBJECTS_TALK: [&str; 33] = [
    "derive_talk_keys",
    "seal_talk",
    "open_talk",
    "make_talk_card",
    "verify_own_talk_card",
    "verify_talk_card",
    "seal_talk_wrap",
    "open_talk_wrap",
    "direct_chat",
    "chat_run",
    "make_key_set",
    "open_key_set",
    "check_key_set",
    "seal_chat_message",
    "open_chat_message",
    "check_chat_message",
    "make_removal",
    "verify_removal",
    "make_card_entry",
    "verify_card_entries",
    "card_good",
    "make_alert",
    "open_alert",
    "seal_alert_keys",
    "open_alert_keys",
    "verify_bundle",
    "chain_state",
    "decode_object",
    "open_transfer",
    "open_kept_device",
    "open_vault",
    "open_vault_labels",
    "open",
];

/// The vector file of change `groups` (crypto objects spec, rules 384 to 388), its own file as change `talk`'s is: the operations the change adds,
/// and the shared ones its cases also use.
pub const CRYPTO_OBJECTS_GROUPS: [&str; 18] = [
    "make_member_entry",
    "verify_group_log",
    "seal_group_name",
    "open_group_name",
    "seal_member_name",
    "open_member_name",
    "join_key",
    "make_key_set",
    "open_key_set",
    "check_key_set",
    "seal_chat_message",
    "open_chat_message",
    "make_group_alert",
    "open_alert",
    "seal_alert_keys",
    "open_alert_keys",
    "decode_object",
    "verify_card_entries",
];

/// The Locked folder's vector file (crypto objects spec, rules 303 to 307), its own file so the crypto objects one stays within the formatter's size cap:
/// its operations, and the two shared ones its cases also use.
pub const CRYPTO_OBJECTS_LOCK: [&str; 15] = [
    "decode_object",
    "app_open",
    "lock_public",
    "lock_item_wrap",
    "lock_item_unwrap",
    "lock_seal",
    "lock_open",
    "lock_items_digest",
    "lock_release_seal",
    "verify_lock_put",
    "verify_lock_open",
    "open_lock_releases",
    "lock_password_hash",
    "lock_password_wrap",
    "lock_password_unwrap",
];

/// The backend API spec's operations the core implements: those that involve a key or CBOR, and the signed string they rest on.
pub const BACKEND_API: [&str; 12] = [
    "service_string",
    "sign_request",
    "verify_request",
    "context",
    "log_hash",
    "log_pin_input",
    "log_pin_signed",
    "verify_log",
    "handoff_input",
    "verify_handoff",
    "place_input",
    "verify_place",
];

/// The key release spec's operations the core implements: the Worker's keys from a master secret. The rest are the Worker's own.
pub const KEY_RELEASE: [&str; 1] = ["derive_keyrelease"];

/// The Hub spec's operations the core implements: all of them.
pub const HUB: [&str; 3] = ["verify_head", "check_index", "check_entry"];

/// The people spec's operations the core implements: an invite's keys, the join proofs, the contact key, a contact card's box, a contact
/// photo's and its picture made clean, the bodies of the items with words, and the safety code. The link form is the shared link reader's.
pub const PEOPLE: [&str; 14] = [
    "invite_keys",
    "join_proof",
    "check_join_proof",
    "contact_key",
    "accept_proof",
    "check_accept_proof",
    "seal_contact_card",
    "open_contact_card",
    "clean_photo",
    "seal_contact_photo",
    "open_contact_photo",
    "write_item_body",
    "read_item_body",
    "safety_code",
];

/// A value of a vector file: JSON's, with bytes apart from text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Tree {
    /// `null`.
    Null,
    /// `true` or `false`.
    Bool(bool),
    /// An integer within plus or minus 2^53 - 1.
    Int(i64),
    /// Bytes, `{"hex": ...}` in the file.
    Bytes(Vec<u8>),
    /// Text.
    Text(String),
    /// An array.
    Array(Vec<Tree>),
    /// An object of named values.
    Map(Members),
}

/// Named values: an operation's inputs or outputs, or an object inside them.
pub type Members = BTreeMap<String, Tree>;

/// Why a case didn't give outputs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// The operation refused, with this code.
    Refused(Code),
    /// The case's inputs aren't what the operation takes: a fault of the case or the harness, never a pass.
    Misuse(String),
}

impl From<Code> for Failure {
    fn from(code: Code) -> Self {
        Self::Refused(code)
    }
}

type Outcome = Result<Members, Failure>;

fn misuse(message: impl Into<String>) -> Failure {
    Failure::Misuse(message.into())
}

/// Runs `operation` of `spec` (`crypto-objects`, `crypto-objects-lock`, `crypto-objects-rotate`, `crypto-objects-peers`, `crypto-objects-made`,
/// `crypto-objects-server`, `crypto-objects-talk`, `crypto-objects-groups`, `backend-api`, `key-release`, `hub` or `people`) on `inputs`.
///
/// # Errors
/// [`Failure::Refused`] with the operation's code, or [`Failure::Misuse`] for an operation or input the dispatcher doesn't know.
pub fn run(spec: &str, operation: &str, inputs: &Members) -> Outcome {
    let inputs = In(inputs);
    match spec {
        "crypto-objects" if CRYPTO_OBJECTS.contains(&operation) => crypto_objects(operation, inputs),
        "crypto-objects-lock" if CRYPTO_OBJECTS_LOCK.contains(&operation) => crypto_objects(operation, inputs),
        "crypto-objects-rotate" if CRYPTO_OBJECTS_ROTATE.contains(&operation) => crypto_objects(operation, inputs),
        "crypto-objects-peers" if peers::OPERATIONS.contains(&operation) => peers::run(operation, inputs),
        "crypto-objects-peers" if CRYPTO_OBJECTS_PEERS.contains(&operation) => crypto_objects(operation, inputs),
        "crypto-objects-made" if CRYPTO_OBJECTS_MADE.contains(&operation) => crypto_objects(operation, inputs),
        "crypto-objects-server" | "crypto-objects-talk" if server::OPERATIONS.contains(&operation) => server::run(operation, inputs),
        "crypto-objects-server" if CRYPTO_OBJECTS_SERVER.contains(&operation) => crypto_objects(operation, inputs),
        "crypto-objects-talk" if talk::OPERATIONS.contains(&operation) => talk::run(operation, inputs),
        "crypto-objects-talk" if chat::OPERATIONS.contains(&operation) => chat::run(operation, inputs),
        "crypto-objects-talk" if CRYPTO_OBJECTS_TALK.contains(&operation) => crypto_objects(operation, inputs),
        "crypto-objects-groups" if group::OPERATIONS.contains(&operation) => group::run(operation, inputs),
        "crypto-objects-groups" if chat::OPERATIONS.contains(&operation) => chat::run(operation, inputs),
        "crypto-objects-groups" if CRYPTO_OBJECTS_GROUPS.contains(&operation) => crypto_objects(operation, inputs),
        "backend-api" if BACKEND_API.contains(&operation) => backend_api(operation, inputs),
        "key-release" if KEY_RELEASE.contains(&operation) => key_release(operation, inputs),
        "hub" if HUB.contains(&operation) => hub(operation, inputs),
        "people" if PEOPLE.contains(&operation) => people(operation, inputs),
        _ => Err(misuse(format!("no operation `{operation}` of `{spec}` here"))),
    }
}

/// A value of the profile from a tree with no `null` in it; `None` where it holds one.
pub fn to_value(tree: &Tree) -> Option<Value> {
    Some(match tree {
        Tree::Null => return None,
        Tree::Bool(boolean) => Value::Bool(*boolean),
        Tree::Int(int) => Value::Int(*int),
        Tree::Bytes(bytes) => Value::bytes(bytes),
        Tree::Text(text) => Value::text(text),
        Tree::Array(items) => Value::Array(items.iter().map(to_value).collect::<Option<_>>()?),
        Tree::Map(members) => Value::Map(to_map(members)?),
    })
}

fn to_map(members: &Members) -> Option<Map> {
    let mut map = Map::new();
    for (name, tree) in members {
        map.insert(name, to_value(tree)?).ok()?;
    }
    Some(map)
}

/// A tree of a value of the profile.
pub fn from_value(value: &Value) -> Tree {
    match value {
        Value::Bool(boolean) => Tree::Bool(*boolean),
        Value::Int(int) => Tree::Int(*int),
        Value::Bytes(bytes) => Tree::Bytes(bytes.clone()),
        Value::Text(text) => Tree::Text(text.clone()),
        Value::Array(items) => Tree::Array(items.iter().map(from_value).collect()),
        Value::Map(map) => Tree::Map(map.iter().map(|(name, value)| (String::from(name), from_value(value))).collect()),
    }
}

/// An operation's inputs.
#[derive(Debug, Clone, Copy)]
struct In<'a>(&'a Members);

impl<'a> In<'a> {
    fn get(self, name: &str) -> Result<&'a Tree, Failure> {
        self.0.get(name).ok_or_else(|| misuse(format!("input `{name}` is missing")))
    }

    fn has(self, name: &str) -> bool {
        self.0.contains_key(name)
    }

    fn typed<T>(self, name: &str, project: impl FnOnce(&'a Tree) -> Option<T>) -> Result<T, Failure> {
        project(self.get(name)?).ok_or_else(|| misuse(format!("input `{name}` has another type")))
    }

    fn bytes(self, name: &str) -> Result<&'a [u8], Failure> {
        self.typed(name, |tree| if let Tree::Bytes(bytes) = tree { Some(bytes.as_slice()) } else { None })
    }

    fn array_of<const N: usize>(self, name: &str) -> Result<[u8; N], Failure> {
        self.bytes(name)?.try_into().map_err(|_| misuse(format!("input `{name}` isn't {N} bytes")))
    }

    fn text(self, name: &str) -> Result<&'a str, Failure> {
        self.typed(name, |tree| if let Tree::Text(text) = tree { Some(text.as_str()) } else { None })
    }

    fn int(self, name: &str) -> Result<i64, Failure> {
        self.typed(name, |tree| if let Tree::Int(int) = tree { Some(*int) } else { None })
    }

    fn uint(self, name: &str) -> Result<u64, Failure> {
        u64::try_from(self.int(name)?).map_err(|_| misuse(format!("input `{name}` is negative")))
    }

    fn boolean(self, name: &str) -> Result<bool, Failure> {
        self.typed(name, |tree| if let Tree::Bool(boolean) = tree { Some(*boolean) } else { None })
    }

    fn object(self, name: &str) -> Result<In<'a>, Failure> {
        self.typed(name, |tree| if let Tree::Map(members) = tree { Some(In(members)) } else { None })
    }

    fn array(self, name: &str) -> Result<&'a [Tree], Failure> {
        self.typed(name, |tree| if let Tree::Array(items) = tree { Some(items.as_slice()) } else { None })
    }

    fn optional_bytes(self, name: &str) -> Result<Option<&'a [u8]>, Failure> {
        if self.has(name) { self.bytes(name).map(Some) } else { Ok(None) }
    }

    fn items(self, name: &str) -> Result<Vec<In<'a>>, Failure> {
        self.array(name)?
            .iter()
            .map(|item| if let Tree::Map(members) = item { Ok(In(members)) } else { Err(misuse(format!("`{name}` holds a non-object"))) })
            .collect()
    }

    fn uint_items(self, name: &str) -> Result<Vec<u64>, Failure> {
        self.array(name)?
            .iter()
            .map(|item| {
                let Tree::Int(int) = item else { return Err(misuse(format!("`{name}` holds a non-integer item"))) };
                u64::try_from(*int).map_err(|_| misuse(format!("`{name}` holds a negative integer")))
            })
            .collect()
    }

    fn byte_items(self, name: &str) -> Result<Vec<&'a [u8]>, Failure> {
        self.array(name)?
            .iter()
            .map(|item| if let Tree::Bytes(bytes) = item { Ok(bytes.as_slice()) } else { Err(misuse(format!("`{name}` holds a non-bytes item"))) })
            .collect()
    }

    fn text_items(self, name: &str) -> Result<Vec<&'a str>, Failure> {
        self.array(name)?
            .iter()
            .map(|item| if let Tree::Text(text) = item { Ok(text.as_str()) } else { Err(misuse(format!("`{name}` holds a non-text item"))) })
            .collect()
    }
}

/// An operation's outputs.
#[derive(Debug, Default)]
struct Out(Members);

impl Out {
    fn new() -> Self {
        Self::default()
    }

    fn tree(mut self, name: &str, tree: Tree) -> Self {
        self.0.insert(String::from(name), tree);
        self
    }

    fn value(self, name: &str, value: &Value) -> Self {
        self.tree(name, from_value(value))
    }

    fn bytes(self, name: &str, bytes: &[u8]) -> Self {
        self.tree(name, Tree::Bytes(bytes.to_vec()))
    }

    fn text(self, name: &str, text: &str) -> Self {
        self.tree(name, Tree::Text(String::from(text)))
    }

    fn int(self, name: &str, int: u64) -> Result<Self, Failure> {
        Ok(self.tree(name, Tree::Int(i64::try_from(int).map_err(|_| Failure::Refused(Code::Internal))?)))
    }

    #[expect(clippy::unnecessary_wraps, reason = "every operation ends with it, and an operation's outcome is a result")]
    fn done(self) -> Outcome {
        Ok(self.0)
    }
}

/// A source of the same byte: `accept_view` makes a one-time key it never reports, so no output depends on it.
struct Steady;

impl Random for Steady {
    fn fill(&mut self, out: &mut [u8]) -> Result<(), Code> {
        out.fill(0x42);
        Ok(())
    }
}

/// The random bytes a case gives, served in order: what the platform's source serves a real call. A case whose tape runs out is a misuse of it.
struct Tape<'a>(&'a [u8], usize);

impl Random for Tape<'_> {
    fn fill(&mut self, out: &mut [u8]) -> Result<(), Code> {
        let end = self.1.checked_add(out.len()).ok_or(Code::Internal)?;
        out.copy_from_slice(self.0.get(self.1..end).ok_or(Code::Internal)?);
        self.1 = end;
        Ok(())
    }
}

/// Rules 208 and 287: the extension's check of a view offer against the head it pinned, and, for an offer that names a web grant, the signed
/// grant the edge passed. It gives the offer's id and, under a grant, the grant's id, the key id of the device key that signed it and its `exp`.
fn accept_view(inputs: In<'_>) -> Outcome {
    let run = if inputs.has("run") { Some(inputs.text("run")?) } else { None };
    let browser: [u8; es256::PUBLIC_LEN] = inputs.array_of("browser")?;
    let expect = Expect { view: inputs.text("view")?, run };
    let (view, id, _) =
        View::accept(inputs.bytes("offer")?, inputs.bytes("head")?, None, expect, &browser, inputs.uint("now")?, inputs.optional_bytes("grant")?, &mut Steady)?;
    let out = Out::new().bytes("offer", &id);
    match view.delegation() {
        Some(rests_on) => out.bytes("grant", &rests_on.grant).bytes("signer", &rests_on.signer).int("until", rests_on.until)?.done(),
        None => out.done(),
    }
}

fn seal_scope_wrap(inputs: In<'_>) -> Outcome {
    let secret = Secret::copy_from(inputs.bytes("secret")?)?;
    let epoch = u32::try_from(inputs.uint("epoch")?).map_err(|_| misuse("an epoch is at most 2^32 - 1"))?;
    let sealed = envelope::seal_scope_wrap_with(
        &secret,
        &inputs.array_of("account")?,
        &inputs.array_of("device")?,
        &inputs.array_of("pk")?,
        inputs.text("scope")?,
        epoch,
        inputs.bytes("file_key")?,
        inputs.bytes("ikm_e")?,
    )?;
    Out::new().bytes("envelope", &sealed).done()
}

#[expect(clippy::too_many_lines, reason = "one arm for each of the spec's operations that take no chain")]
fn crypto_objects(operation: &str, inputs: In<'_>) -> Outcome {
    match operation {
        "cbor_encode" => {
            // A JSON null isn't a value of the profile; nothing but a vector can hand the encoder one, and the spec refuses it as malformed.
            let value = to_value(inputs.get("value")?).ok_or(Failure::Refused(Code::Malformed))?;
            Out::new().bytes("bytes", &cbor::encode(&value)?).done()
        }
        "cbor_decode" => {
            let limit = usize::try_from(inputs.uint("limit")?).map_err(|_| misuse("limit too large"))?;
            Out::new().value("value", &cbor::decode(inputs.bytes("bytes")?, limit)?).done()
        }
        "object_id" => Out::new().bytes("id", &hash::object_id(inputs.bytes("bytes")?)?).done(),
        "accept_view" => accept_view(inputs),
        "seal_scope_wrap" => seal_scope_wrap(inputs),
        "key_id" => {
            let pk = inputs.bytes("pk")?;
            let kid = match inputs.get("alg")? {
                Tree::Int(kem) => hash::key_id(KeyAlg::Kem(u16::try_from(*kem).map_err(|_| misuse("a KEM id past 65535"))?), pk)?,
                Tree::Text(name) => hash::key_id(KeyAlg::Named(name), pk)?,
                Tree::Null | Tree::Bool(_) | Tree::Bytes(_) | Tree::Array(_) | Tree::Map(_) => return Err(misuse("alg is neither an integer nor text")),
            };
            Out::new().bytes("kid", &kid).done()
        }
        "decode_object" => decode_object(inputs),
        "derive_account" => {
            let ark = Ark::from_secret(Secret::copy_from(inputs.bytes("ark")?)?);
            Out::new().bytes("identity", &ark.identity()?.public()?).bytes("data_key", ark.data_key()?.expose()).done()
        }
        "derive_scope_secret" => {
            let data_key = DataKey::from_secret(Secret::copy_from(inputs.bytes("data_key")?)?);
            let epoch = u32::try_from(inputs.uint("epoch")?).map_err(|_| misuse("epoch past 2^32 - 1"))?;
            Out::new().bytes("secret", data_key.scope_secret(inputs.text("scope")?, epoch)?.expose()).done()
        }
        "derive_recipient" => {
            let recipient = Recipient::derive(inputs.int("kem")?, inputs.bytes("secret")?)?;
            Out::new().bytes("pk", recipient.public()).bytes("kid", recipient.kid()).bytes("auth_key", recipient.auth_key().expose()).done()
        }
        "derive_recovery_secret" => Out::new().bytes("secret", recovery_secret(inputs.bytes("entropy")?)?.expose()).done(),
        "derive_recovery_signing" => {
            let public = recovery_signing(inputs.bytes("entropy")?)?.public()?;
            Out::new().bytes("pk", &public).bytes("kid", &rotate::recovery_kid(&public)?).done()
        }
        "head_digest" => Out::new().bytes("digest", &rotate::head_digest_of(inputs.bytes("head")?)?).done(),
        "replace_fork" => replace_fork(inputs),
        "derive_activation" => {
            let activation = Activation::from_secret(Secret::copy_from(inputs.bytes("secret")?)?)?;
            let sign = activation.signing().public()?;
            Out::new()
                .bytes("activation_key", activation.key_object())
                .bytes("id", activation.id())
                .bytes("kid", activation.recipient().kid())
                .bytes("sign", &sign)
                .done()
        }
        "recovery_words" => Out::new().text("words", &bip39::words(inputs.bytes("entropy")?)?).done(),
        "recovery_entropy" => Out::new().bytes("entropy", bip39::entropy(inputs.text("words")?)?.expose()).done(),
        "seal" => seal(inputs),
        "app_seal" | "app_open" => app_seal_case(operation, inputs),
        locks if LOCK_OPERATIONS.contains(&locks) => lock_case(operation, inputs),
        "seal_digest" => seal_digest(inputs),
        "open_digest" => open_digest(inputs),
        "use_key" => Out::new().bytes("key", &hash::use_key(inputs.bytes("idem")?, inputs.uint("n")?)?).done(),
        "pair_share" | "pair_key" | "seal_box" | "open_transfer" | "entry_hash" => pairing(operation, inputs),
        vaults if VAULT_OPERATIONS.contains(&vaults) => vault(operation, inputs),
        "seal_card" | "open_card" | "open_card_labels" | "card_ref" | "card_lookup" | "card_request" | "card_answer" => cards(operation, inputs),
        "otp_from_uri" | "otp_code" | "seal_otp" | "open_otp_labels" | "seal_otp_fill" | "show_otp_code" | "login_match" | "allow_origin"
        | "seal_login_fill" | "seal_pod_login" | "seal_pod_fill" | "make_pod_login" | "adopt_pod_login" => codes_and_allowances(operation, inputs),
        "open" => {
            let ctx = context(inputs, "ctx")?.ok_or_else(|| misuse("a null in the expected context"))?;
            let authentication = if inputs.boolean("auth")? { Authentication::Required } else { Authentication::Optional };
            let opened = envelope::open(inputs.bytes("secret")?, inputs.int("kem")?, &ctx, authentication, inputs.bytes("envelope")?)?;
            Out::new().bytes("plaintext", &opened.plaintext).tree("authenticated", Tree::Bool(opened.authenticated)).done()
        }
        "rewrap" => {
            let ctx = context(inputs, "ctx")?.ok_or_else(|| misuse("a null in the expected context"))?;
            let to = RewrapTo { kem: inputs.int("to_kem")?, public: inputs.bytes("to_pk")?, auth_key: inputs.optional_bytes("to_auth_key")? };
            let moved = envelope::rewrap_with(inputs.bytes("secret")?, inputs.int("kem")?, &ctx, inputs.bytes("envelope")?, to, inputs.bytes("ikm_e")?)?;
            Out::new().bytes("envelope", &moved).done()
        }
        "sign_object" => {
            let (secret, body) = (inputs.bytes("secret")?, inputs.bytes("body")?);
            let signed = match inputs.text("alg")? {
                "ed25519" => sign_object_deterministic(SigningKey::Ed25519(&Seed::from_bytes(secret)?), body)?,
                "es256" => sign_object_deterministic(SigningKey::Es256(&es256::PrivateKey::from_bytes(secret)?), body)?,
                other => return Err(misuse(format!("no signing algorithm `{other}`"))),
            };
            Out::new().bytes("signed", &signed).done()
        }
        "request_digest" => request_digest(inputs),
        "background_prepare" | "background_finish" => background(operation, inputs),
        "verify_passkey" => verify_passkey(inputs),
        "verify_receipt" => {
            let previous = if inputs.has("previous") {
                let previous = inputs.object("previous")?;
                Some(VerifiedReceipt { id: previous.array_of("id")?, seq: previous.uint("seq")? })
            } else {
                None
            };
            let receipt = verify::verify_receipt(inputs.bytes("keyrelease_pk")?, inputs.bytes("account")?, inputs.bytes("receipt")?, previous)?;
            Out::new().bytes("id", &receipt.id).int("seq", receipt.seq)?.done()
        }
        "registrable_domain" => Out::new().text("domain", suffix::registrable_domain(inputs.text("host")?)?).done(),
        "import_logins" => import_logins(inputs),
        "sign_envelope" | "seal_part" | "seal_segment" | "open_part" => calls(operation, inputs),
        backups if backup::OPERATIONS.contains(&backups) => backup::run(operation, inputs),
        homes if home::UNCHAINED.contains(&homes) => home::run(operation, inputs),
        "held_records" => held::run(operation, inputs),
        _ => chained(operation, inputs),
    }
}

/// The pairing's operations that check no chain (rules 106 to 108, 112 and 114).
fn pairing(operation: &str, inputs: In<'_>) -> Outcome {
    match operation {
        "pair_share" => {
            let (terms, secret) = (terms(inputs)?, inputs.text("secret")?);
            let generator = Handshake::generator(&terms, secret.as_bytes())?;
            let share = Handshake::with_sampled(terms, secret.as_bytes(), Side::Initiator, inputs.bytes("scalar")?)?.share();
            Out::new().bytes("generator", &generator).bytes("share", &share).done()
        }
        "pair_key" => {
            let side = match inputs.text("role")? {
                "initiator" => Side::Initiator,
                "responder" => Side::Responder,
                other => return Err(misuse(format!("no role `{other}`"))),
            };
            let handshake = Handshake::with_sampled(terms(inputs)?, inputs.text("secret")?.as_bytes(), side, inputs.bytes("scalar")?)?;
            let (isk, key) = handshake.finish_showing_isk(inputs.bytes("peer")?, inputs.uint("now")?)?;
            Out::new().bytes("isk", isk.expose()).bytes("key", key.expose()).done()
        }
        "seal_box" => {
            let step = Step::from_name(inputs.text("step")?).ok_or_else(|| misuse("step is offer or transfer"))?;
            Out::new().bytes("box", &pairing_key(inputs)?.seal(step, inputs.bytes("message")?)?).done()
        }
        "open_transfer" => open_transfer(inputs),
        "entry_hash" => {
            let entry = to_value(inputs.get("entry")?).ok_or_else(|| misuse("a null in the entry"))?;
            Out::new().bytes("hash", &object::entry_hash(&entry)?).done()
        }
        other => Err(misuse(format!("no operation `{other}`"))),
    }
}

/// The vault's and the fill's operations that check no chain (rules 121 to 128, 142, 143 and 195), which [`vault`] runs.
const VAULT_OPERATIONS: [&str; 8] =
    ["seal_vault", "open_vault", "derive_fill_key", "seal_fill", "open_fill", "open_vault_labels", "open_login_labels", "seal_vault_fill"];

/// Rule 297: an object a device's background key signs, made from the key's public half alone.
fn background(operation: &str, inputs: In<'_>) -> Outcome {
    let key = BackgroundKey::new(inputs.bytes("pk")?)?;
    // A name no type has is no type of the six either.
    let kind = ObjectType::from_name(inputs.text("type")?).ok_or(Failure::Refused(Code::WrongType))?;
    if operation == "background_prepare" {
        let members = to_value(inputs.get("members")?).ok_or_else(|| misuse("a null in the members"))?;
        let prepared = key.prepare(kind, members.as_map().ok_or_else(|| misuse("members is a map"))?)?;
        return Out::new().bytes("body", &prepared.body).bytes("message", &prepared.message).done();
    }
    Out::new().bytes("signed", &key.finish(kind, inputs.bytes("body")?, inputs.bytes("signature")?)?).done()
}

/// A vault record's place (rule 121) from a case's inputs.
fn record(inputs: In<'_>) -> Result<Record<'_>, Failure> {
    Ok(Record { kind: inputs.text("kind")?, id: inputs.text("id")?, version: inputs.uint("version")? })
}

/// The vault's and the fill's operations that check no chain (rules 121 to 128).
fn vault(operation: &str, inputs: In<'_>) -> Outcome {
    match operation {
        "seal_vault" => {
            let item = to_value(inputs.get("item")?).ok_or_else(|| misuse("a null in the item"))?;
            let (kem, pk, auth_key) = (inputs.int("kem")?, inputs.bytes("pk")?, inputs.bytes("auth_key")?);
            let sealed = vault_items::seal_with(kem, pk, auth_key, &record(inputs)?, &item, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?;
            Out::new().bytes("envelope", &sealed).done()
        }
        "open_vault" => {
            let seen = if inputs.has("seen") { Some(inputs.uint("seen")?) } else { None };
            let (secret, kem, account) = (inputs.bytes("secret")?, inputs.int("kem")?, inputs.bytes("account")?);
            let item = vault_items::open(secret, kem, account, &record(inputs)?, seen, inputs.bytes("envelope")?)?;
            Out::new().value("item", &Value::Map(item)).done()
        }
        "open_vault_labels" => {
            let seen = if inputs.has("seen") { Some(inputs.uint("seen")?) } else { None };
            let (secret, kem, account) = (inputs.bytes("secret")?, inputs.int("kem")?, inputs.bytes("account")?);
            let labels = vault_items::open_labels(secret, kem, account, &record(inputs)?, seen, inputs.bytes("envelope")?)?;
            Out::new().value("labels", &Value::Map(labels)).done()
        }
        "open_login_labels" => {
            let seen = if inputs.has("seen") { Some(inputs.uint("seen")?) } else { None };
            let (secret, kem, account) = (inputs.bytes("secret")?, inputs.int("kem")?, inputs.bytes("account")?);
            let labels = vault_items::open_labels_with_allowance(secret, kem, account, &record(inputs)?, seen, inputs.bytes("envelope")?)?;
            Out::new().value("labels", &Value::Map(labels)).done()
        }
        "seal_vault_fill" => seal_vault_fill(inputs),
        "derive_fill_key" => {
            let key = FillKey::from_secret(inputs.bytes("secret")?, inputs.text("run")?, inputs.text("start")?)?;
            Out::new().bytes("key", key.object()).bytes("id", key.id()).bytes("kid", key.kid()).done()
        }
        "seal_fill" => {
            let contents = to_map(inputs.object("contents")?.0).ok_or_else(|| misuse("a null in the contents"))?;
            let (key, run, made) = (inputs.bytes("key")?, inputs.text("run")?, inputs.bytes("fill")?);
            Out::new().bytes("sealed", &fill::seal_with(key, run, made, &contents, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?).done()
        }
        "open_fill" => {
            let recipient = Recipient::derive(kem::KEM_X25519.into(), inputs.bytes("secret")?)?;
            // The filler's key object names the run and start as well as the key, so a case may give a secret and another start's object.
            let key = hash::object_id(inputs.bytes("key")?)?;
            let field = Field::from_name(inputs.text("field")?).ok_or_else(|| misuse("field is password or code"))?;
            let made = inputs.array_of("fill")?;
            let request = Request { fill: &made, field, origin: inputs.text("origin")?, top: inputs.text("top")?, now: inputs.uint("now")? };
            let filled = fill::open_with(&recipient, &key, &request, inputs.bytes("sealed")?)?;
            let mut outputs = Out::new().text("kind", filled.kind);
            for (name, text) in [("username", &filled.username), ("password", &filled.password), ("code", &filled.code)] {
                if let Some(text) = text {
                    outputs = outputs.text(name, text);
                }
            }
            match &filled.item {
                Some(item) => outputs.text("item", item).done(),
                None => outputs.done(),
            }
        }
        other => Err(misuse(format!("no operation `{other}`"))),
    }
}

/// A card's record (rule 148) from a case's inputs: a `vault` record of the kind `card`.
fn card_record(inputs: In<'_>) -> Result<Record<'_>, Failure> {
    Ok(Record { kind: card::KIND, id: inputs.text("id")?, version: inputs.uint("version")? })
}

/// A map a case passes whole (a recogniser, a request, an answer), as a value; one holding a JSON null, which no map of these may, as a
/// value no such map is, so the operation refuses it where its rules read it.
fn passed(inputs: In<'_>, name: &str) -> Result<Value, Failure> {
    Ok(to_value(inputs.get(name)?).unwrap_or(Value::Bool(false)))
}

/// A payment request as `verify_card_approval` takes it.
fn payment_request(request: In<'_>) -> Result<card::PaymentRequest<'_>, Failure> {
    Ok(card::PaymentRequest {
        id: request.text("id")?,
        run: request.text("run")?,
        merchant: request.text("merchant")?,
        amount: request.uint("amount")?,
        currency: request.text("currency")?,
        top: request.text("top")?,
        recogniser: request.text("recogniser")?,
        host: request.text("host")?,
        expires: request.uint("expires")?,
        ship: if request.has("ship") { Some(request.text("ship")?) } else { None },
    })
}

/// A sign-in request as `verify_sso_approval` takes it.
fn sso_request(request: In<'_>) -> Result<sso::SsoRequest<'_>, Failure> {
    Ok(sso::SsoRequest {
        id: request.text("id")?,
        run: request.text("run")?,
        origin: request.text("origin")?,
        top: request.text("top")?,
        provider: request.text("provider")?,
        user: if request.has("user") { Some(request.text("user")?) } else { None },
        expires: request.uint("expires")?,
    })
}

/// The card store's operations that check no chain (rules 148 to 160).
fn cards(operation: &str, inputs: In<'_>) -> Outcome {
    let seen = || -> Result<Option<u64>, Failure> { if inputs.has("seen") { Ok(Some(inputs.uint("seen")?)) } else { Ok(None) } };
    match operation {
        "seal_card" => {
            let item = to_value(inputs.get("item")?).ok_or_else(|| misuse("a null in the item"))?;
            let (kem, pk, auth_key) = (inputs.int("kem")?, inputs.bytes("pk")?, inputs.bytes("auth_key")?);
            let sealed = vault_items::seal_with(kem, pk, auth_key, &card_record(inputs)?, &item, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?;
            Out::new().bytes("envelope", &sealed).done()
        }
        "open_card" | "open_card_labels" => {
            let (secret, kem, account) = (inputs.bytes("secret")?, inputs.int("kem")?, inputs.bytes("account")?);
            let item = vault_items::open(secret, kem, account, &card_record(inputs)?, seen()?, inputs.bytes("envelope")?)?;
            if operation == "open_card" {
                Out::new().value("item", &Value::Map(item)).done()
            } else {
                Out::new().value("labels", &Value::Map(card::labels(&item)?)).done()
            }
        }
        "card_ref" => Out::new().bytes("ref", &card::card_ref(inputs.bytes("account")?, inputs.text("item")?, inputs.bytes("idem")?)?).done(),
        "card_lookup" => {
            let lookup = processor::card_lookup(&passed(inputs, "recogniser")?, &passed(inputs, "request")?)?;
            let headers = lookup.headers.iter().map(|(name, value)| Tree::Array(Vec::from([Tree::Text(name.clone()), Tree::Text(value.clone())])));
            let map = Members::from([
                (String::from("method"), Tree::Text(lookup.method.clone())),
                (String::from("url"), Tree::Text(lookup.url.clone())),
                (String::from("headers"), Tree::Array(headers.collect())),
            ]);
            Out::new().tree("lookup", Tree::Map(map)).done()
        }
        "card_request" => {
            let (recogniser, request) = (passed(inputs, "recogniser")?, passed(inputs, "request")?);
            let looked_up = if inputs.has("looked_up") { Some(passed(inputs, "looked_up")?) } else { None };
            let purchase = processor::Purchase {
                action: inputs.bytes("action")?,
                approval: inputs.bytes("approval")?,
                presence: inputs.bytes("presence")?,
                code: inputs.text("code")?,
                recogniser: &recogniser,
                request: &request,
                account: inputs.bytes("account")?,
                card: inputs.text("id")?,
                now: inputs.uint("now")?,
            };
            let (secret, kem, account, envelope) = (inputs.bytes("secret")?, inputs.int("kem")?, inputs.bytes("account")?, inputs.bytes("envelope")?);
            let (record, seen) = (card_record(inputs)?, seen()?);
            let built = processor::card_request(&purchase, looked_up.as_ref(), || vault_items::open(secret, kem, account, &record, seen, envelope))?;
            Out::new().value("request", &built.to_value()?).done()
        }
        "card_answer" => {
            let answer = processor::card_answer(&passed(inputs, "recogniser")?, &passed(inputs, "answer")?, inputs.text("number")?)?;
            Out::new().value("answer", &answer.to_value()?).done()
        }
        other => Err(misuse(format!("no operation `{other}`"))),
    }
}

/// A request's digest, which its body's SHA-256 must give as well: a backend or Worker may hash a body as it streams and never hold it.
fn request_digest(inputs: In<'_>) -> Outcome {
    let (environment, method, target, body) = (inputs.text("environment")?, inputs.text("method")?, inputs.text("target")?, inputs.bytes("body")?);
    let digest = verify::request_digest(environment, method, target, body)?;
    if verify::request_digest_from_body_digest(environment, method, target, &sha256(body))? != digest {
        return Err(misuse("the body's digest and its bytes gave different request digests"));
    }
    Out::new().bytes("request", &digest).done()
}

/// Rule 249 on a passkey-signed object, in an environment the spec names.
fn verify_passkey(inputs: In<'_>) -> Outcome {
    let environment = Environment::named(inputs.text("environment")?).ok_or_else(|| misuse("an unknown environment"))?;
    let flags = passkey::verify_object(inputs.bytes("pk")?, inputs.bytes("object")?, &environment)?;
    Out::new().tree("be", Tree::Bool(flags.be)).tree("bs", Tree::Bool(flags.bs)).done()
}

/// Rules 190 to 193 as the vectors give them: the file's bytes, with `pad` spaces after them where a case reaches the size limit.
fn import_logins(inputs: In<'_>) -> Outcome {
    let mut file = Zeroizing::new(inputs.bytes("text")?.to_vec());
    if inputs.has("pad") {
        let pad = usize::try_from(inputs.uint("pad")?).map_err(|_| misuse("pad past the address space"))?;
        let padded = file.len().saturating_add(pad);
        file.resize(padded, b' ');
    }
    let held = inputs.items("held")?;
    let held = held
        .iter()
        .map(|login| {
            // A held login that holds no password names its record, `id`, which the vectors give no envelope: a password given to it comes
            // back as the index of the held login it is for. What it holds, for a row to be compared with, is `stored`, as the vectors give it
            // in place of an envelope that the core would open.
            let has_password = !login.has("has_password") || login.boolean("has_password")?;
            let record = if login.has("id") { Some(ServedLogin { id: login.text("id")?, version: 1, seen: None, envelope: &[] }) } else { None };
            let stored = if login.has("stored") {
                let stored = login.object("stored")?;
                let member = |name: &str| if stored.has(name) { stored.text(name).map(Some) } else { Ok(None) };
                Some(import::Stored { password: member("password")?, note: member("note")?, title: member("title")? })
            } else {
                None
            };
            Ok(import::Held {
                origin: login.text("origin")?,
                username: if login.has("username") { login.text("username")? } else { "" },
                has_password,
                record,
                stored,
            })
        })
        .collect::<Result<Vec<_>, Failure>>()?;
    let imported = import::import_logins(&file, &inputs.text_items("never_fill")?, &held)?;
    let seeds = imported
        .seeds
        .iter()
        .map(|seed| {
            let index = i64::try_from(seed.login).map_err(|_| misuse("an index past 2^63"))?;
            Ok(from_value(&Value::Map(seed.contents.clone().with("login", Value::Int(index))?)))
        })
        .collect::<Result<Vec<_>, Failure>>()?;
    let passwords = imported
        .passwords
        .iter()
        .map(|given| {
            let held = i64::try_from(given.held).map_err(|_| misuse("an index past 2^63"))?;
            let mut members =
                Members::from([(String::from("held"), Tree::Int(held)), (String::from("password"), Tree::Text(String::from(given.password.as_str())))]);
            if let Some(note) = &given.note {
                members.insert(String::from("note"), Tree::Text(String::from(note.as_str())));
            }
            Ok(Tree::Map(members))
        })
        .collect::<Result<Vec<_>, Failure>>()?;
    let counts = imported
        .counts
        .named()
        .into_iter()
        .map(|(name, count)| Ok((String::from(name), Tree::Int(i64::try_from(count).map_err(|_| misuse("a count past 2^63"))?))));
    Out::new()
        .tree("logins", Tree::Array(imported.logins.iter().map(|login| from_value(&Value::Map(login.clone()))).collect()))
        .tree("passwords", Tree::Array(passwords))
        .tree("seeds", Tree::Array(seeds))
        .tree("counts", Tree::Map(counts.collect::<Result<Members, Failure>>()?))
        .done()
}

/// A seed's record (rule 174) from a case's inputs: a `vault` record of the kind `otp`.
fn seed_record(inputs: In<'_>) -> Result<Record<'_>, Failure> {
    Ok(Record { kind: otp::KIND, id: inputs.text("id")?, version: inputs.uint("version")? })
}

/// One-time codes and allowances (rules 174 to 183), with the vault epoch's secret and the test inputs in place of a device's keys and its
/// randomness.
fn codes_and_allowances(operation: &str, inputs: In<'_>) -> Outcome {
    let seen = || -> Result<Option<u64>, Failure> { if inputs.has("seen") { Ok(Some(inputs.uint("seen")?)) } else { Ok(None) } };
    let opened = |kind: &str| -> Result<Map, Failure> {
        let (secret, kem, account) = (inputs.bytes("secret")?, inputs.int("kem")?, inputs.bytes("account")?);
        let place = Record { kind, id: inputs.text("id")?, version: inputs.uint("version")? };
        Ok(vault_items::open(secret, kem, account, &place, seen()?, inputs.bytes("envelope")?)?)
    };
    match operation {
        "otp_from_uri" => {
            let read = otp::from_uri(inputs.text("text")?)?;
            let mut outputs = Out::new()
                .bytes("secret", &read.secret)
                .text("algorithm", read.hash.name())
                .int("digits", u64::from(read.digits))?
                .int("period", u64::from(read.period))?;
            for (name, text) in [("issuer", &read.issuer), ("username", &read.username)] {
                if let Some(text) = text {
                    outputs = outputs.text(name, text);
                }
            }
            outputs.done()
        }
        "otp_code" => {
            let (secret, algorithm) = (inputs.bytes("secret")?, inputs.text("algorithm")?);
            let made = otp::code(secret, algorithm, inputs.int("digits")?, inputs.int("period")?, inputs.int("now")?)?;
            Out::new().text("code", &made.code).int("step", made.step)?.int("ends", made.ends)?.done()
        }
        "seal_otp" => {
            let item = to_value(inputs.get("item")?).ok_or_else(|| misuse("a null in the item"))?;
            let (kem, pk, auth_key) = (inputs.int("kem")?, inputs.bytes("pk")?, inputs.bytes("auth_key")?);
            let sealed = vault_items::seal_with(kem, pk, auth_key, &seed_record(inputs)?, &item, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?;
            Out::new().bytes("envelope", &sealed).done()
        }
        "open_otp_labels" => Out::new().value("labels", &Value::Map(otp::labels(&opened(otp::KIND)?)?)).done(),
        "seal_otp_fill" => {
            let field = Field::from_name(inputs.text("field")?).ok_or_else(|| misuse("field is password or code"))?;
            let (key, run, made) = (inputs.bytes("key")?, inputs.text("run")?, inputs.bytes("fill")?);
            let target = CodeTarget { key, run, fill: made, field, origin: inputs.text("origin")?, top: inputs.text("top")?, now: inputs.uint("now")? };
            let checked = fill::check_code_target(&target)?;
            let saved = SavedSeed::of(opened(otp::KIND)?)?;
            let encoded = fill::code_fill(&checked, &target, &saved)?;
            Out::new().bytes("sealed", &fill::seal_encoded_with(&checked, made, &encoded, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?).done()
        }
        "show_otp_code" => {
            let saved = SavedSeed::of(opened(otp::KIND)?)?;
            let shown = saved.shown(inputs.uint("now")?)?;
            Out::new().text("code", &shown.code).int("ends", shown.ends)?.int("digits", shown.digits)?.int("period", shown.period)?.done()
        }
        "login_match" => {
            let allow = if inputs.has("allow") { Some(inputs.text("allow")?) } else { None };
            Out::new().text("match", allow::login_match(&inputs.text_items("origins")?, allow, inputs.text("origin")?)?.name()).done()
        }
        "allow_origin" => {
            let kind = inputs.text("kind")?;
            let scope = allow::Scope::from_name(inputs.text("scope")?).filter(|_| allow::ALLOWED_KINDS.contains(&kind)).ok_or(Code::InvalidObject)?;
            let (widened, version) = allow::widened(&opened(kind)?, inputs.text("origin")?, scope, inputs.int("at")?)?;
            let place = Record { kind, id: inputs.text("id")?, version };
            let (kem, pk, auth_key) = (inputs.int("kem")?, inputs.bytes("pk")?, inputs.bytes("auth_key")?);
            let sealed = vault_items::seal_encoded_with(kem, pk, auth_key, &place, &widened, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?;
            Out::new().bytes("envelope", &sealed).int("version", version)?.done()
        }
        "seal_login_fill" => {
            let field = Field::from_name(inputs.text("field")?).ok_or_else(|| misuse("field is password or code"))?;
            let (key, run, made) = (inputs.bytes("key")?, inputs.text("run")?, inputs.bytes("fill")?);
            let (origin, top, exp, now) = (inputs.text("origin")?, inputs.text("top")?, inputs.uint("exp")?, inputs.uint("now")?);
            let target = Target { key, run, fill: made, field, origin, top, exp, now };
            let checked = fill::check_target(&target)?;
            let login = SavedLogin::of(opened("login")?)?;
            let encoded = fill::allowed_fill(&checked, &target, &login)?;
            Out::new().bytes("sealed", &fill::seal_saved_with(&checked, &target, &encoded, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?).done()
        }
        "seal_pod_login" => {
            let login = SavedLogin::of(opened("login")?)?;
            let never = inputs.text_items("never")?;
            let made = pod::make(&login, &never, inputs.uint("at")?)?;
            let (kem, pk, auth_key) = (inputs.int("kem")?, inputs.bytes("pk")?, inputs.bytes("auth_key")?);
            let (id, version) = (inputs.text("id")?, inputs.uint("version")?);
            let sealed = pod::seal_with(kem, pk, auth_key, id, version, &made.encoded, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?;
            Out::new().bytes("envelope", &sealed).tree("domains", Tree::Array(made.domains.iter().map(|domain| Tree::Text(domain.clone())).collect())).done()
        }
        "seal_pod_fill" => {
            let stored = pod::Stored { item: inputs.text("id")?, version: inputs.uint("version")?, sealed: inputs.bytes("envelope")? };
            let (key, run, made) = (inputs.bytes("key")?, inputs.text("run")?, inputs.bytes("fill")?);
            let request = pod::Request {
                key,
                run,
                fill: made,
                origin: inputs.text("origin")?,
                top: inputs.text("top")?,
                expires: inputs.uint("expires")?,
                now: inputs.uint("now")?,
            };
            let (secret, kem, account) = (inputs.bytes("secret")?, inputs.int("kem")?, inputs.bytes("account")?);
            let sealed = pod::seal_fill_with(secret, kem, account, &stored, &request, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?;
            Out::new().bytes("sealed", &sealed).done()
        }
        "make_pod_login" => make_pod_login(inputs),
        "adopt_pod_login" => adopt_pod_login(inputs),
        other => Err(misuse(format!("no operation `{other}`"))),
    }
}

/// Rules 360 and 361 as the vectors give them: the epoch's keys, the seals' file keys and ephemeral seeds, and the random tape in place of a platform's source.
fn make_pod_login(inputs: In<'_>) -> Outcome {
    let (key, run, made) = (inputs.bytes("key")?, inputs.text("run")?, inputs.bytes("fill")?);
    let request = pod::Request {
        key,
        run,
        fill: made,
        origin: inputs.text("origin")?,
        top: inputs.text("top")?,
        expires: inputs.uint("expires")?,
        now: inputs.uint("now")?,
    };
    let checked = pod::check_make(&request)?;
    let username = if inputs.has("username") { Some(inputs.text("username")?) } else { None };
    let fresh = pod::fresh(inputs.bytes("account")?, &checked, &request, username, &mut Tape(inputs.bytes("tape")?, 0))?;
    let (kem, pk, auth_key) = (inputs.int("kem")?, inputs.bytes("pk")?, inputs.bytes("auth_key")?);
    let copy = pod::seal_with(kem, pk, auth_key, &fresh.item, 1, &fresh.copy, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?;
    let sealed = fill::seal_encoded_with(&checked, request.fill, &fresh.fill, inputs.bytes("fill_file_key")?, inputs.bytes("fill_ikm_e")?)?;
    Out::new()
        .bytes("envelope", &copy)
        .text("item", &fresh.item)
        .tree("domains", Tree::Array(fresh.domains.iter().map(|domain| Tree::Text(domain.clone())).collect()))
        .bytes("sealed", &sealed)
        .done()
}

/// Rule 362 as the vectors give it: the `logins` epoch's secret and the `vault` epoch's keys in place of a device's data key.
fn adopt_pod_login(inputs: In<'_>) -> Outcome {
    let stored = pod::Stored { item: inputs.text("id")?, version: inputs.uint("version")?, sealed: inputs.bytes("envelope")? };
    let (secret, kem, account) = (inputs.bytes("secret")?, inputs.int("kem")?, inputs.array_of::<32>("account")?);
    let opened = envelope::open(secret, kem, &pod::context(stored.item, stored.version)?, Authentication::Required, stored.sealed)?;
    let contents = pod::adopted(&account, &stored, &opened.plaintext)?;
    let place = Record { kind: "login", id: stored.item, version: 1 };
    let item = vault_items::item(&account, &place, inputs.uint("now")?, &contents)?;
    let sealed =
        vault_items::seal_encoded_with(kem, inputs.bytes("pk")?, inputs.bytes("auth_key")?, &place, &item, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?;
    Out::new().bytes("envelope", &sealed).done()
}

/// Rule 143 as the vectors give it: the vault epoch's secret and the test inputs in place of a device's keys and its randomness.
fn seal_vault_fill(inputs: In<'_>) -> Outcome {
    let field = Field::from_name(inputs.text("field")?).ok_or_else(|| misuse("field is password or code"))?;
    let (key, run, made) = (inputs.bytes("key")?, inputs.text("run")?, inputs.bytes("fill")?);
    let (origin, top, exp, now) = (inputs.text("origin")?, inputs.text("top")?, inputs.uint("exp")?, inputs.uint("now")?);
    let target = Target { key, run, fill: made, field, origin, top, exp, now };
    let seen = if inputs.has("seen") { Some(inputs.uint("seen")?) } else { None };
    let served = ServedLogin { id: inputs.text("id")?, version: inputs.uint("version")?, seen, envelope: inputs.bytes("envelope")? };
    let checked = fill::check_target(&target)?;
    let (secret, kem, account) = (inputs.bytes("secret")?, inputs.int("kem")?, inputs.bytes("account")?);
    let login = SavedLogin::of(vault_items::open(secret, kem, account, &served.place(), served.seen, served.envelope)?)?;
    let encoded = fill::saved_fill(&checked, &target, &login)?;
    Out::new().bytes("sealed", &fill::seal_saved_with(&checked, &target, &encoded, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?).done()
}

/// The pairing's operations that check `heads` first (rules 110 and 118).
fn chained_pairing(operation: &str, chain: &Chain, inputs: In<'_>) -> Outcome {
    match operation {
        "open_offer" => {
            let kind = Kind::from_name(inputs.text("kind")?).ok_or_else(|| misuse("kind is device or browser"))?;
            let offer = pair::open_offer(chain, &mut pairing_key(inputs)?, kind, inputs.bytes("box")?)?;
            let outputs = Out::new().text("label", &offer.label);
            match (&offer.device, &offer.browser) {
                // `web` is given only for a web entry's offer, which `open_offer` checked the join of (rules 110 and 254).
                (Some(device), _) => match &offer.web {
                    Some(web) => {
                        let scopes = web.scopes.iter().map(|scope| Value::text(scope)).collect();
                        let web = Map::new()
                            .with("scopes", Value::Array(scopes))?
                            .with("be", Value::Bool(web.be))?
                            .with("bs", Value::Bool(web.bs))?
                            .with("until", Value::Int(i64::try_from(web.until).map_err(|_| Failure::Refused(Code::Internal))?))?;
                        outputs.value("device", &device.to_value()?).value("web", &Value::Map(web)).done()
                    }
                    None => outputs.value("device", &device.to_value()?).done(),
                },
                // `hands` is given only when the offer asks for hands, so the vectors of an offer without it keep their outputs.
                // `lasting` likewise, only when the offer says the extension accepts a grant that lasts (rule 264), and `background` when it
                // accepts a grant a background key signed (rule 112); both come only beside `hands`.
                (_, Some(browser)) if offer.hands => {
                    let mut outputs = outputs.bytes("browser", browser).tree("hands", Tree::Bool(true));
                    if offer.lasting {
                        outputs = outputs.tree("lasting", Tree::Bool(true));
                    }
                    if offer.background {
                        outputs = outputs.tree("background", Tree::Bool(true));
                    }
                    outputs.done()
                }
                (_, Some(browser)) => outputs.bytes("browser", browser).done(),
                _ => Err(Failure::Refused(Code::Internal)),
            }
        }
        "verify_hands" => {
            let cancelled = cancelled(inputs)?;
            let challenge = inputs.bytes("challenge")?;
            let (intent, proof, activation) = (inputs.bytes("intent")?, inputs.bytes("proof")?, inputs.bytes("activation")?);
            let grant = verify::verify_hands(chain, intent, inputs.uint("now")?, &cancelled, proof, activation, challenge)?;
            let outputs =
                Out::new().bytes("grant", &grant.id).int("exp", grant.body.exp)?.bytes("device", &grant.signed.device).text("role", grant.signed.role.name());
            match &grant.body.label {
                Some(label) => outputs.text("label", label).done(),
                None => outputs.done(),
            }
        }
        "verify_host_fill_key" => {
            let cancelled = cancelled(inputs)?;
            let (intent, signed, run) = (inputs.bytes("intent")?, inputs.bytes("signed")?, inputs.text("run")?);
            let (held, grant) = verify::verify_host_fill_key(chain, intent, inputs.uint("now")?, &cancelled, signed, run)?;
            Out::new()
                .bytes("key", &held.key)
                .bytes("id", &held.id)
                .bytes("kid", &held.kid)
                .text("run", &held.run)
                .text("start", &held.start)
                .int("exp", held.exp)?
                .bytes("grant", &grant.id)
                .bytes("device", &grant.signed.device)
                .text("role", grant.signed.role.name())
                .done()
        }
        "verify_companion" => {
            let cancelled = cancelled(inputs)?;
            let challenge = inputs.optional_bytes("challenge")?;
            let (intent, proof, activation) = (inputs.bytes("intent")?, inputs.bytes("proof")?, inputs.bytes("activation")?);
            let grant = verify::verify_companion(chain, intent, inputs.uint("now")?, &cancelled, proof, activation, challenge)?;
            Out::new()
                .bytes("grant", &grant.id)
                .tree("scopes", scopes_tree(&grant.body.scopes)?)
                .int("exp", grant.body.exp)?
                .bytes("device", &grant.signed.device)
                .text("role", grant.signed.role.name())
                .done()
        }
        other => Err(misuse(format!("no operation `{other}`"))),
    }
}

/// The phone call operations that check no chain (rules 167 and 170 to 173).
fn calls(operation: &str, inputs: In<'_>) -> Outcome {
    match operation {
        "sign_envelope" => {
            let defaults = CallPart::default();
            let cap = |name: &str, default: u64| if inputs.has(name) { inputs.uint(name) } else { Ok(default) };
            let flag = |name: &str, default: bool| if inputs.has(name) { inputs.boolean(name) } else { Ok(default) };
            let part = CallPart {
                per_day: cap("perDay", defaults.per_day)?,
                minutes: cap("minutes", defaults.minutes)?,
                own: flag("own", defaults.own)?,
                share: flag("share", defaults.share)?,
            };
            let (account, bundle) = (inputs.array_of::<32>("account")?, inputs.array_of::<32>("bundle")?);
            let nonce = inputs.bytes("nonce")?;
            // A nonce of another length is the case's flaw for rule 48 to refuse: a stand-in of 16 bytes carries the terms, then the body is
            // checked with the nonce as given.
            let terms = EnvelopeTerms { account: &account, bundle: &bundle, nbf: inputs.uint("nbf")?, exp: inputs.uint("exp")?, nonce: &[0; 16], call: part };
            let mut members = call::envelope_members(&terms)?.without(&["nonce"]);
            members.insert("nonce", Value::bytes(nonce))?;
            let key = es256::PrivateKey::from_bytes(inputs.bytes("secret")?)?;
            Out::new().bytes("envelope", &call::sign_members_deterministic(&members, SigningKey::Es256(&key))?).done()
        }
        "seal_part" => {
            let ctx = context(inputs, "ctx")?.ok_or(Failure::Refused(Code::InvalidObject))?;
            let part: [u8; 16] = inputs.bytes("part")?.try_into().map_err(|_| Failure::Refused(Code::InvalidObject))?;
            let header = recording::seal_header_with(inputs.int("kem")?, inputs.bytes("pk")?, &ctx, &part, inputs.bytes("part_key")?, inputs.bytes("ikm_e")?)?;
            Out::new().bytes("header", &header).done()
        }
        "seal_segment" => {
            let mut audio = inputs.bytes("audio")?.to_vec();
            if inputs.has("pad") {
                let pad = usize::try_from(inputs.uint("pad")?).map_err(|_| misuse("pad too large"))?;
                audio.resize(audio.len().checked_add(pad).ok_or_else(|| misuse("pad overflows"))?, 0);
            }
            let part: [u8; 16] = inputs.bytes("part")?.try_into().map_err(|_| Failure::Refused(Code::InvalidObject))?;
            Out::new().bytes("segment", &recording::seal_segment_with(inputs.bytes("part_key")?, &part, inputs.uint("i")?, &audio)?).done()
        }
        "open_part" => {
            let ctx = context(inputs, "ctx")?.ok_or_else(|| misuse("a null in the expected context"))?;
            let mut bytes = inputs.bytes("bytes")?.to_vec();
            if inputs.has("pad") {
                let pad = usize::try_from(inputs.uint("pad")?).map_err(|_| misuse("pad too large"))?;
                bytes.resize(bytes.len().checked_add(pad).ok_or_else(|| misuse("pad overflows"))?, 0);
            }
            let opened = recording::open_part(inputs.bytes("secret")?, inputs.int("kem")?, &ctx, &bytes)?;
            Out::new().bytes("part", &opened.part).bytes("audio", &opened.audio).int("segments", opened.segments)?.done()
        }
        other => Err(misuse(format!("no operation `{other}`"))),
    }
}

/// The phone call operations that check a chain (rules 163, 165, 168 and 169).
fn chained_calls(operation: &str, chain: &Chain, inputs: In<'_>) -> Outcome {
    match operation {
        "verify_call_approval" => {
            let since = if inputs.has("since") { Some(inputs.uint("since")?) } else { None };
            let (approval, action, now, used) = (inputs.bytes("approval")?, inputs.bytes("action")?, inputs.uint("now")?, inputs.uint("used")?);
            let approval = call::verify_call_approval(
                chain,
                approval,
                action,
                ProposedCall { call: inputs.text("call")?, run: inputs.text("run")? },
                now,
                used,
                since,
                taken(inputs)?,
            )?;
            Out::new().bytes("id", &approval.id).bytes("device", &approval.signed.device).text("role", approval.signed.role.name()).done()
        }
        "verify_voice_consent" => {
            let (take, passage) = (inputs.bytes("take")?, inputs.text("passage")?);
            let consent = call::verify_voice_consent(chain, inputs.bytes("consent")?, take, passage, inputs.uint("now")?, taken(inputs)?)?;
            Out::new()
                .bytes("id", &consent.id)
                .bytes("device", &consent.signed.device)
                .text("role", consent.signed.role.name())
                .int("at", consent.at)?
                .int("ms", consent.ms)?
                .done()
        }
        "verify_envelope" => {
            let envelope = call::verify_envelope(chain, inputs.bytes("envelope")?, inputs.uint("now")?, taken(inputs)?)?;
            Out::new()
                .bytes("id", &envelope.id)
                .bytes("device", &envelope.signed.device)
                .text("role", envelope.signed.role.name())
                .int("nbf", envelope.nbf)?
                .int("exp", envelope.exp)?
                .value("call", &envelope.call.to_value()?)
                .done()
        }
        "covers_call" => {
            let (envelope, action, now, used) = (inputs.bytes("envelope")?, inputs.bytes("action")?, inputs.uint("now")?, inputs.uint("used")?);
            match call::covers_call(chain, envelope, action, now, used, taken(inputs)?)?.1 {
                None => Out::new().tree("covers", Tree::Bool(true)).done(),
                Some(why) => Out::new().tree("covers", Tree::Bool(false)).text("why", why.as_str()).done(),
            }
        }
        other => Err(misuse(format!("no operation `{other}`"))),
    }
}

/// A pairing's terms (rule 106) from a case's inputs.
fn terms(inputs: In<'_>) -> Result<Terms, Failure> {
    Ok(Terms {
        env: String::from(inputs.text("env")?),
        kind: Kind::from_name(inputs.text("kind")?).ok_or_else(|| misuse("kind is device or browser"))?,
        initiator: Party::from_name(inputs.text("initiator")?).ok_or_else(|| misuse("initiator is joiner or approver"))?,
        exp: inputs.uint("exp")?,
        pairing: inputs.array_of("pairing")?,
    })
}

fn pairing_key(inputs: In<'_>) -> Result<PairingKey, Failure> {
    Ok(PairingKey::from_bytes(inputs.bytes("key")?, inputs.array_of("pairing")?)?)
}

fn open_transfer(inputs: In<'_>) -> Outcome {
    let offer = Offer::decode(inputs.bytes("offer")?).map_err(|_| misuse("the offer the joiner sent doesn't decode"))?;
    let verifier = if inputs.boolean("production")? { Verifier::Production } else { Verifier::Development };
    let heads = if inputs.has("heads") { Some(inputs.byte_items("heads")?) } else { None };
    let expect: Option<[u8; 32]> = if inputs.has("expect") { Some(inputs.array_of("expect")?) } else { None };
    match pair::open_transfer(&mut pairing_key(inputs)?, inputs.bytes("box")?, &offer, verifier, heads.as_deref(), expect.as_ref())? {
        Transferred::Device { chain, head, ark } => {
            // The head's bytes the joiner posts are the head it pinned: the case's `head` is that head's id.
            let decoded = object::decode(ObjectType::Bundle, &head).map_err(|_| misuse("the transfer's head bytes don't decode"))?;
            if hash::object_id(&decoded.body)? != chain.head()? {
                return Err(misuse("the transfer's head bytes aren't the head the chain pins"));
            }
            Out::new().bytes("account", chain.account()).int("seq", chain.seq()?.into())?.bytes("head", &chain.head()?).bytes("ark", ark.expose()).done()
        }
        // A web entry's transfer: the chain it pins, as a device's, and the scope secrets it was given (rule 112), in scope order.
        Transferred::Web { chain, head, scopes } => {
            let decoded = object::decode(ObjectType::Bundle, &head).map_err(|_| misuse("the transfer's head bytes don't decode"))?;
            if hash::object_id(&decoded.body)? != chain.head()? {
                return Err(misuse("the transfer's head bytes aren't the head the chain pins"));
            }
            let given = scopes
                .iter()
                .map(|(scope, epoch, secret)| {
                    Map::new()
                        .with("scope", Value::text(scope))?
                        .with("epoch", Value::Int(i64::from(*epoch)))?
                        .with("secret", Value::bytes(secret.expose()))
                        .map(Value::Map)
                })
                .collect::<Result<_, Code>>()?;
            Out::new()
                .bytes("account", chain.account())
                .int("seq", chain.seq()?.into())?
                .bytes("head", &chain.head()?)
                .value("scopes", &Value::Array(given))
                .done()
        }
        Transferred::Browser { account, id, exp, kind: IntentKind::Hands, head, label, .. } => {
            // As for a device, the head the extension pins is given by its id.
            let head = head.ok_or(Failure::Refused(Code::Internal))?;
            let decoded = object::decode(ObjectType::Bundle, &head)?;
            let head_id = hash::object_id(&decoded.body)?;
            let seq = u64::from(BundleHead::from_decoded(&decoded)?.seq);
            let outputs =
                Out::new().bytes("account", &account).bytes("grant", &id).int("exp", exp)?.text("kind", "hands").bytes("head", &head_id).int("seq", seq)?;
            match &label {
                Some(label) => outputs.text("label", label).done(),
                None => outputs.done(),
            }
        }
        // From version 1.33 a web grant's transfer carries the head too, which the browser pins (rule 285): given by its id and `seq`.
        Transferred::Browser { account, id, exp, head: Some(head), .. } => {
            let decoded = object::decode(ObjectType::Bundle, &head)?;
            let head_id = hash::object_id(&decoded.body)?;
            let seq = u64::from(BundleHead::from_decoded(&decoded)?.seq);
            Out::new().bytes("account", &account).bytes("grant", &id).int("exp", exp)?.bytes("head", &head_id).int("seq", seq)?.done()
        }
        Transferred::Browser { account, id, exp, .. } => Out::new().bytes("account", &account).bytes("grant", &id).int("exp", exp)?.done(),
    }
}

fn decode_object(inputs: In<'_>) -> Outcome {
    let kind = ObjectType::from_name(inputs.text("type")?).ok_or_else(|| misuse("an unknown type"))?;
    let mut bytes = inputs.bytes("bytes")?.to_vec();
    if inputs.has("pad") {
        let pad = usize::try_from(inputs.uint("pad")?).map_err(|_| misuse("pad too large"))?;
        bytes.resize(bytes.len().checked_add(pad).ok_or_else(|| misuse("pad overflows"))?, 0);
    }
    if kind == ObjectType::Envelope {
        // Every envelope case also checks the header read from its first bytes and its length gives the whole envelope's verdict.
        let prefix = bytes.get(..bytes.len().min(object::HEADER_LIMIT)).ok_or(Failure::Refused(Code::Internal))?;
        let whole = object::decode(kind, &bytes).map(|decoded| (decoded.map.clone(), decoded.header_len));
        if object::decode_envelope_header(prefix, bytes.len()) != whole {
            return Err(misuse("the header from the envelope's first bytes and the whole envelope disagree"));
        }
    }
    let decoded = object::decode(kind, &bytes)?;
    let outputs = Out::new().value("object", &Value::Map(decoded.map.clone()));
    match (kind, decoded.sig) {
        (ObjectType::Envelope, _) => {
            let payload = bytes.len().checked_sub(decoded.header_len).ok_or(Failure::Refused(Code::Internal))?;
            outputs.int("payload_length", u64::try_from(payload).map_err(|_| Failure::Refused(Code::Internal))?)?.done()
        }
        (_, Some(sig)) => match &decoded.assertion {
            Some(assertion) => outputs.bytes("sig", &sig).bytes("ad", &assertion.ad).bytes("cd", &assertion.cd).done(),
            None => outputs.bytes("sig", &sig).done(),
        },
        (_, None) => outputs.done(),
    }
}

/// A context input; `None` when it holds a `null`, which no context can.
fn context(inputs: In<'_>, name: &str) -> Result<Option<Map>, Failure> {
    let ctx = inputs.object(name)?;
    Ok(to_map(ctx.0))
}

fn seal(inputs: In<'_>) -> Outcome {
    let kem = inputs.int("kem")?;
    let Some(ctx) = context(inputs, "ctx")? else {
        // A null among the context's values breaks rule 35, which sealing checks after the KEM.
        kem::check_kem(kem)?;
        return Err(Failure::Refused(Code::InvalidObject));
    };
    let auth_key = inputs.optional_bytes("auth_key")?;
    let sealed = envelope::seal_with(kem, inputs.bytes("pk")?, &ctx, inputs.bytes("plaintext")?, auth_key, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?;
    Out::new().bytes("envelope", &sealed).done()
}

/// Rule 302's app seal: `app_seal` with `r` given as the vectors give it, and `app_open`.
fn app_seal_case(operation: &str, inputs: In<'_>) -> Outcome {
    let ctx = context(inputs, "ctx")?.ok_or_else(|| misuse("a null in the context"))?;
    let (fk, app, kid) = (inputs.bytes("fk")?, inputs.text("app")?, inputs.bytes("kid")?);
    if operation == "app_open" {
        return Out::new().bytes("plaintext", &app_seal::app_open(fk, app, kid, &ctx, inputs.bytes("sealed")?)?).done();
    }
    Out::new().bytes("sealed", &app_seal::app_seal_with(fk, app, kid, &ctx, inputs.bytes("plaintext")?, inputs.bytes("r")?)?).done()
}

/// Rules 303 to 307's operations that need no chain; the three over a chain are in [`chained`].
const LOCK_OPERATIONS: [&str; 10] = [
    "lock_public",
    "lock_item_wrap",
    "lock_item_unwrap",
    "lock_seal",
    "lock_open",
    "lock_items_digest",
    "lock_release_seal",
    "lock_password_hash",
    "lock_password_wrap",
    "lock_password_unwrap",
];

/// The Locked folder's operations (rules 303 to 307) that take no chain, with the vectors' own randomness where the operation draws any.
fn lock_case(operation: &str, inputs: In<'_>) -> Outcome {
    match operation {
        "lock_public" => Out::new().bytes("lp", &lock::public_of(inputs.bytes("ls")?)?).done(),
        "lock_item_wrap" => {
            let (lp, account, lock_id, kid) = (inputs.bytes("lp")?, inputs.bytes("account")?, inputs.bytes("lock")?, inputs.bytes("kid")?);
            let wrap = lock::item_wrap_with(lp, account, lock_id, kid, inputs.text("item")?, inputs.bytes("ik")?, inputs.bytes("ikm_e")?)?;
            Out::new().bytes("wrap", &wrap).done()
        }
        "lock_item_unwrap" => {
            let (ls, account, lock_id, kid) = (inputs.bytes("ls")?, inputs.bytes("account")?, inputs.bytes("lock")?, inputs.bytes("kid")?);
            Out::new().bytes("ik", lock::item_unwrap(ls, account, lock_id, kid, inputs.text("item")?, inputs.bytes("wrap")?)?.expose()).done()
        }
        "lock_seal" | "lock_open" => {
            let ctx = context(inputs, "ctx")?.ok_or_else(|| misuse("a null in the context"))?;
            let (ik, lock_id, item, kid) = (inputs.bytes("ik")?, inputs.bytes("lock")?, inputs.text("item")?, inputs.bytes("kid")?);
            if operation == "lock_open" {
                return Out::new().bytes("plaintext", &lock::open(ik, lock_id, item, kid, &ctx, inputs.bytes("sealed")?)?).done();
            }
            Out::new().bytes("sealed", &lock::seal_with(ik, lock_id, item, kid, &ctx, inputs.bytes("plaintext")?, inputs.bytes("r")?)?).done()
        }
        "lock_items_digest" => Out::new().bytes("items", &lock::items_digest(&inputs.text_items("items")?)?).done(),
        "lock_release_seal" => {
            let releasing = lock::Releasing {
                account: inputs.bytes("account")?,
                lock: inputs.bytes("lock")?,
                item: inputs.text("item")?,
                work: inputs.text("work")?,
                statement: inputs.bytes("statement")?,
            };
            Out::new()
                .bytes("sealed", &lock::release_seal_with(inputs.bytes("activation_pk")?, &releasing, inputs.bytes("ik")?, inputs.bytes("ikm_e")?)?)
                .done()
        }
        "lock_password_hash" => Out::new().bytes("h", lock::password_hash(inputs.text("password")?, inputs.bytes("salt")?)?.expose()).done(),
        "lock_password_wrap" => {
            let (ls, t, h) = (inputs.bytes("ls")?, inputs.bytes("t")?, inputs.bytes("h")?);
            let wrap = lock::password_wrap_with(ls, t, h, inputs.bytes("account")?, inputs.bytes("lock")?, inputs.bytes("kid")?, inputs.bytes("n")?)?;
            Out::new().bytes("wrap", &wrap).done()
        }
        "lock_password_unwrap" => {
            let (t, h) = (inputs.bytes("t")?, inputs.bytes("h")?);
            let ls = lock::password_unwrap(t, h, inputs.bytes("account")?, inputs.bytes("lock")?, inputs.bytes("kid")?, inputs.bytes("wrap")?)?;
            Out::new().bytes("ls", ls.expose()).done()
        }
        other => Err(misuse(format!("no operation `{other}`"))),
    }
}

/// Rule 306's three operations over a chain: a move in and an opening checked, and an opening's releases opened.
fn chained_lock(operation: &str, chain: &Chain, inputs: In<'_>) -> Outcome {
    let (lock_id, kid): ([u8; 16], [u8; 16]) = (inputs.array_of("lock")?, inputs.array_of("kid")?);
    let (statement, now) = (inputs.bytes("statement")?, inputs.uint("now")?);
    let verified = |verified: &lock::Verified| -> Outcome {
        Out::new()
            .bytes("id", &verified.id)
            .bytes("device", &verified.signed.device)
            .text("role", verified.signed.role.name())
            .int("nbf", verified.nbf)?
            .int("exp", verified.exp)?
            .done()
    };
    match operation {
        "verify_lock_put" => {
            let items = inputs.text_items("items")?;
            verified(&lock::verify_put(chain, statement, now, taken(inputs)?, &lock::Named { lock: &lock_id, kid: &kid, items: &items })?)
        }
        "verify_lock_open" => {
            let items = inputs.text_items("items")?;
            let activation: [u8; 32] = inputs.array_of("activation")?;
            let asking = lock::Asking { activation: &activation, work: inputs.text("work")? };
            verified(&lock::verify_open(chain, statement, now, taken(inputs)?, &lock::Named { lock: &lock_id, kid: &kid, items: &items }, &asking)?)
        }
        _ => {
            let activation = Activation::from_secret(Secret::copy_from(inputs.bytes("activation_secret")?)?)?;
            let held = inputs.items("releases")?;
            let releases = held
                .iter()
                .map(|release| Ok(lock::Release { item: release.text("item")?, sealed: release.bytes("sealed")? }))
                .collect::<Result<Vec<_>, Failure>>()?;
            let opening = lock::Opening { lock: &lock_id, kid: &kid, work: inputs.text("work")? };
            let keys = lock::open_releases(chain, statement, now, taken(inputs)?, &opening, &activation, &releases)?;
            let keys = keys
                .iter()
                .map(|(item, ik)| {
                    Tree::Map(Members::from([(String::from("item"), Tree::Text(item.clone())), (String::from("ik"), Tree::Bytes(ik.expose().to_vec()))]))
                })
                .collect();
            Out::new().tree("keys", Tree::Array(keys)).done()
        }
    }
}

/// The plaintext of a digest case: `pattern` repeated and cut to `plaintext_length` bytes.
fn pattern(inputs: In<'_>) -> Result<Vec<u8>, Failure> {
    let pattern = inputs.bytes("pattern")?;
    let length = usize::try_from(inputs.uint("plaintext_length")?).map_err(|_| misuse("plaintext_length too large"))?;
    if pattern.is_empty() {
        return Err(misuse("an empty pattern"));
    }
    Ok(pattern.iter().copied().cycle().take(length).collect())
}

fn digest_of(sealed: &[u8]) -> Outcome {
    Out::new().int("envelope_length", u64::try_from(sealed.len()).map_err(|_| misuse("an envelope past 2^64"))?)?.bytes("envelope_hash", &sha256(sealed)).done()
}

fn seal_digest(inputs: In<'_>) -> Outcome {
    let kem = inputs.int("kem")?;
    let ctx = context(inputs, "ctx")?.ok_or_else(|| misuse("a null in the context"))?;
    let plaintext = pattern(inputs)?;
    let auth_key = inputs.optional_bytes("auth_key")?;
    let sealed = envelope::seal_with(kem, inputs.bytes("pk")?, &ctx, &plaintext, auth_key, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?;
    digest_of(&sealed)
}

fn open_digest(inputs: In<'_>) -> Outcome {
    let (secret, kem) = (inputs.bytes("secret")?, inputs.int("kem")?);
    let ctx = context(inputs, "ctx")?.ok_or_else(|| misuse("a null in the context"))?;
    let auth = inputs.boolean("auth")?;
    let recipient = Recipient::derive(kem, secret)?;
    let auth_key: Option<&[u8]> = if auth { Some(recipient.auth_key().expose()) } else { None };
    let plaintext = pattern(inputs)?;
    let mut sealed = envelope::seal_with(kem, recipient.public(), &ctx, &plaintext, auth_key, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?;
    if inputs.has("pieces") || inputs.has("cut") {
        sealed = reframed(inputs, secret, kem, &sealed)?;
        // The case pins the envelope its reframing must give, so a reframing that wrote the wrap wrong can't pass on a chunk's refusal.
        if inputs.bytes("envelope_hash")? != sha256(&sealed).as_slice() {
            return Err(misuse("the reframed envelope isn't the one the case names"));
        }
    } else if inputs.has("envelope_hash") {
        return Err(misuse("envelope_hash is an input only with pieces or cut"));
    }
    let envelope_hash = sha256(&sealed);
    if inputs.has("pad") {
        let pad = usize::try_from(inputs.uint("pad")?).map_err(|_| misuse("pad too large"))?;
        sealed.resize(sealed.len().saturating_add(pad), 0);
    }
    let authentication = if auth { Authentication::Required } else { Authentication::Optional };
    let opened = envelope::open(secret, kem, &ctx, authentication, &sealed)?;
    Out::new()
        .bytes("envelope_hash", &envelope_hash)
        .int("plaintext_length", u64::try_from(opened.plaintext.len()).map_err(|_| misuse("a plaintext past 2^64"))?)?
        .bytes("plaintext_hash", &sha256(&opened.plaintext))
        .tree("authenticated", Tree::Bool(opened.authenticated))
        .done()
}

/// The sealed envelope with its payload's 65552-byte pieces taken in the order `pieces` names, then `cut` bytes taken off the end, its wrap
/// written again over the new payload (`open_digest`'s optional inputs).
fn reframed(inputs: In<'_>, secret: &[u8], kem: i64, sealed: &[u8]) -> Result<Vec<u8>, Failure> {
    let payload = sealed.get(envelope::Header::decode(sealed)?.len..).ok_or_else(|| misuse("no payload"))?;
    let pieces: Vec<&[u8]> = payload.chunks(object::SEALED_CHUNK).collect();
    let mut rebuilt = if inputs.has("pieces") {
        let order = inputs.uint_items("pieces")?;
        if order.is_empty() {
            return Err(misuse("pieces names no piece"));
        }
        let mut rebuilt = Vec::new();
        for index in order {
            let piece = usize::try_from(index).ok().and_then(|index| pieces.get(index)).ok_or_else(|| misuse("pieces names a piece the payload lacks"))?;
            rebuilt.extend_from_slice(piece);
        }
        rebuilt
    } else {
        payload.to_vec()
    };
    if inputs.has("cut") {
        let cut = usize::try_from(inputs.uint("cut")?).map_err(|_| misuse("cut too large"))?;
        let kept = rebuilt.len().checked_sub(cut).ok_or_else(|| misuse("cut past the payload's length"))?;
        rebuilt.truncate(kept);
    }
    Ok(envelope::reframed_with(secret, kem, sealed, &rebuilt, inputs.bytes("ikm_e")?)?)
}

fn pin(inputs: In<'_>) -> Result<Option<Pin>, Failure> {
    if !inputs.has("pinned") {
        return Ok(None);
    }
    let pinned = inputs.object("pinned")?;
    let head = match (pinned.has("seq"), pinned.has("head")) {
        (true, true) => Some((u32::try_from(pinned.uint("seq")?).map_err(|_| misuse("seq past 2^32 - 1"))?, pinned.array_of("head")?)),
        (false, false) => None,
        _ => return Err(misuse("a pin holds its head's seq and id, both or neither")),
    };
    Ok(Some(Pin { account: pinned.array_of("account")?, head }))
}

fn cancelled(inputs: In<'_>) -> Result<Vec<CancelTarget>, Failure> {
    if !inputs.has("cancelled") {
        return Ok(Vec::new());
    }
    inputs
        .items("cancelled")?
        .into_iter()
        .map(|record| match record.0.keys().map(String::as_str).collect::<Vec<_>>().as_slice() {
            ["intent"] => Ok(CancelTarget::Intent(record.array_of("intent")?)),
            ["routine"] => Ok(CancelTarget::Routine(String::from(record.text("routine")?))),
            ["task"] => Ok(CancelTarget::Task(String::from(record.text("task")?))),
            _ => Err(misuse("a cancel record names other than one of intent, routine and task")),
        })
        .collect()
}

fn scopes_tree(scopes: &[ScopeEpoch]) -> Result<Tree, Failure> {
    Ok(Tree::Array(scopes.iter().map(|entry| entry.to_value().map(|value| from_value(&value))).collect::<Result<_, Code>>()?))
}

fn released(keys: &[ScopeKey]) -> Outcome {
    let scopes: Vec<ScopeEpoch> = keys.iter().map(|key| key.scope.clone()).collect();
    Out::new().tree("scopes", scopes_tree(&scopes)?).done()
}

/// Rules 341 and 342: whether an object whose pinned chain is `kept` (none after a pin reset) takes the chain the backend serves in
/// `heads`, with its rotation record. The served chain is checked first, then the kept one.
fn replace_fork(inputs: In<'_>) -> Outcome {
    let verifier = if inputs.boolean("production")? { Verifier::Production } else { Verifier::Development };
    let served = Chain::verify(&inputs.byte_items("heads")?, verifier, None)?;
    let kept = inputs.byte_items("kept")?;
    let kept = if kept.is_empty() { None } else { Some(Chain::verify(&kept, verifier, None)?) };
    let record = u32::try_from(inputs.uint("rotations")?).map_err(|_| misuse("a rotation record past 2^32 - 1"))?;
    rotate::replace_fork(kept.as_ref(), &served, record)?;
    Out::new().bytes("account", served.account()).int("seq", served.seq()?.into())?.bytes("head", &served.head()?).done()
}

/// The operations that check the chain in `heads` first, as `verify_bundle` does, with the pin if one is given.
#[expect(clippy::too_many_lines, reason = "one arm for each of the spec's operations over a chain; the families of more are their own functions")]
fn chained(operation: &str, inputs: In<'_>) -> Outcome {
    let heads = inputs.byte_items("heads")?;
    let verifier = if inputs.boolean("production")? { Verifier::Production } else { Verifier::Development };
    // From change `server`, the verifier's own server, none when the case gives none (rule 367).
    let server = if inputs.has("server") { Some(inputs.array_of::<32>("server")?) } else { None };
    let mut chain = Chain::verify_for(&heads, verifier, server.as_ref(), pin(inputs)?.as_ref())?;
    if inputs.has("environment") {
        chain.set_environment(Some(Environment::named(inputs.text("environment")?).ok_or_else(|| misuse("no such environment: production or staging"))?));
    }
    match operation {
        "verify_bundle" => Out::new().bytes("account", chain.account()).int("seq", chain.seq()?.into())?.bytes("head", &chain.head()?).done(),
        "chain_state" => {
            let trusted = chain.trusted();
            let floors = chain.rotation_epochs().iter().map(|(scope, epoch)| ScopeEpoch { scope: scope.clone(), epoch: *epoch }).collect::<Vec<_>>();
            let kinds = chain.kinds().iter().map(|kind| {
                Tree::Text(String::from(match kind {
                    rotate::HeadKind::Plain => "plain",
                    rotate::HeadKind::Trusted => "trusted",
                    rotate::HeadKind::Rotation => "rotation",
                }))
            });
            let mut out = Out::new()
                .bytes("account", chain.account())
                .int("seq", chain.seq()?.into())?
                .bytes("head", &chain.head()?)
                .bytes("identity", chain.identity())
                .tree("trusted", Tree::Array(trusted.keys().iter().map(|key| Tree::Bytes(key.kid.to_vec())).collect()))
                .int("rotations", chain.rotations().into())?
                .tree("floors", scopes_tree(&floors)?)
                .tree("kinds", Tree::Array(kinds.collect()));
            if let Some(recovery) = trusted.recovery() {
                out = out.bytes("recovery", recovery);
            }
            out.done()
        }
        "verify_connection" => {
            let signed = verify::verify_connection(&chain, inputs.bytes("proof")?, inputs.bytes("activation")?, inputs.bytes("challenge")?, clock(inputs)?)?;
            Out::new().bytes("device", &signed.device).text("role", signed.role.name()).done()
        }
        "verify_request_proof" => {
            let need = if inputs.boolean("presence")? { KeyNeed::Presence } else { KeyNeed::Any };
            let proof = verify::verify_request_proof(&chain, inputs.bytes("proof")?, inputs.bytes("request")?, need, clock(inputs)?)?;
            Out::new().bytes("device", &proof.signed.device).text("role", proof.signed.role.name()).int("at", proof.at)?.bytes("nonce", &proof.nonce).done()
        }
        "verify_activation_request" => {
            // Rule 104 reads a receipt only with the Worker's key to check it under; either alone binds nothing (`wrong_audience`).
            let receipt = match (inputs.optional_bytes("receipt")?, inputs.optional_bytes("keyrelease_pk")?) {
                (Some(receipt), Some(keyrelease_pk)) => Some(ReceiptBinding { receipt, keyrelease_pk }),
                _ => None,
            };
            let request = verify::verify_activation_request(
                &chain,
                inputs.bytes("intent")?,
                inputs.bytes("activation")?,
                inputs.bytes("proof")?,
                inputs.bytes("request")?,
                receipt,
            )?;
            Out::new().bytes("activation", &request.activation).int("at", request.at)?.bytes("nonce", &request.nonce).done()
        }
        "open_scope_wrap" => {
            // Rule 256: the context names the chain's account, so a vector that names another is a mistake in the vector, not a refusal.
            if inputs.array_of::<32>("account")? != *chain.account() {
                return Err(misuse("`account` isn't the chain's: a scope wrap's context names it (rule 256)"));
            }
            let secret = Secret::copy_from(inputs.bytes("secret")?)?;
            let epoch = u32::try_from(inputs.uint("epoch")?).map_err(|_| misuse("an epoch is at most 2^32 - 1"))?;
            let opened = envelope::open_scope_wrap(&secret, &chain, &inputs.array_of("device")?, inputs.text("scope")?, epoch, inputs.bytes("envelope")?)?;
            Out::new().bytes("secret", opened.expose()).done()
        }
        "lapsed_head" => {
            // Rules 251 and 257: the head the identity key of `ark` signs after the chain's last, dropping each web entry lapsed at `at` or retired.
            let root = Root::from_ark(Ark::from_secret(Secret::copy_from(inputs.bytes("ark")?)?));
            let retired = inputs
                .byte_items("retired")?
                .into_iter()
                .map(|id| <[u8; 16]>::try_from(id).map_err(|_| misuse("a device id is 16 bytes")))
                .collect::<Result<Vec<_>, _>>()?;
            match root.lapsed_head(&chain, &retired, inputs.uint("at")?, &mut Steady)? {
                Some(head) => Out::new().tree("lapsed", Tree::Bool(true)).bytes("head", &head).done(),
                None => Out::new().tree("lapsed", Tree::Bool(false)).done(),
            }
        }
        "verify_cancel" => {
            let cancel = verify::verify_cancel(&chain, inputs.bytes("cancel")?, clock(inputs)?)?;
            let outputs = Out::new().value(cancel.target.member(), &cancel.target.to_value());
            match cancel.by {
                Canceller::Device(signed) => outputs.bytes("device", &signed.device).text("role", signed.role.name()).done(),
                Canceller::Identity => outputs.text("role", "identity").done(),
                Canceller::Recovery => outputs.text("role", "recovery").done(),
                Canceller::Trusted => outputs.text("role", "biometric").done(),
            }
        }
        "verify_web_unlock" => {
            let (statement, resume) = (inputs.bytes("statement")?, inputs.bytes("resume")?);
            let (proved, activation, challenge) = (inputs.array_of("proved")?, inputs.array_of("activation")?, inputs.array_of("challenge")?);
            let unlocked = web_unlock::verify(&chain, statement, resume, &proved, &activation, &challenge, inputs.uint("now")?)?;
            Out::new()
                .bytes("device", &unlocked.device)
                .bytes("id", &unlocked.id)
                .int("at", unlocked.at)?
                .int("until", unlocked.until)?
                .tree("be", Tree::Bool(unlocked.be))
                .tree("bs", Tree::Bool(unlocked.bs))
                .done()
        }
        "verify_intent" => verify_intent(&chain, inputs),
        "open_intent_keys" => {
            let activation = Activation::from_secret(Secret::copy_from(inputs.bytes("activation_secret")?)?)?;
            let used: Vec<[u8; 32]> = if inputs.has("taken") {
                inputs
                    .byte_items("taken")?
                    .into_iter()
                    .map(|id| id.try_into().map_err(|_| misuse("`taken` holds an id that isn't 32 bytes")))
                    .collect::<Result<_, _>>()?
            } else {
                Vec::new()
            };
            let (_, keys) = verify::open_intent_keys_once(&chain, inputs.bytes("intent")?, inputs.uint("now")?, &activation, inputs.bytes("sealed")?, &used)?;
            released(&keys)
        }
        "verify_approval" => {
            let command = Command { kind: inputs.text("kind")?, connection: inputs.text("connection")?, run: inputs.text("run")? };
            let since = if inputs.has("since") { Some(inputs.uint("since")?) } else { None };
            let (approval, action, now, used) = (inputs.bytes("approval")?, inputs.bytes("action")?, inputs.uint("now")?, inputs.uint("used")?);
            let approval = verify::verify_approval(&chain, approval, action, command, now, used, since, taken(inputs)?)?;
            Out::new().bytes("id", &approval.id).bytes("device", &approval.signed.device).text("role", approval.signed.role.name()).done()
        }
        "open_deposit" | "redeem_deposit" => {
            let cancelled = cancelled(inputs)?;
            let (now, secret) = (inputs.uint("now")?, inputs.bytes("keyrelease_secret")?);
            let (intent, parent, deposit) = (inputs.bytes("intent")?, inputs.optional_bytes("parent")?, inputs.bytes("deposit")?);
            let (_, keys) = if operation == "redeem_deposit" {
                verify::redeem_deposit(&chain, intent, parent, &cancelled, now, secret, deposit)?
            } else {
                verify::open_deposit(&chain, intent, parent, &cancelled, now, secret, deposit, taken(inputs)?)?
            };
            released(&keys)
        }
        "current_epoch" => {
            let entry = keyring::current_epoch(&chain, inputs.text("scope")?, inputs.uint("now")?)?;
            Out::new().int("epoch", u64::from(entry.epoch))?.bytes("kid", &hash::key_id(KeyAlg::Kem(entry.kem), &entry.pk)?).done()
        }
        "open_release" => {
            let activation = Activation::from_secret(Secret::copy_from(inputs.bytes("activation_secret")?)?)?;
            let keys = verify::open_release(
                &chain,
                inputs.bytes("keyrelease_pk")?,
                inputs.bytes("receipt")?,
                inputs.bytes("intent")?,
                &activation,
                inputs.bytes("release")?,
            )?;
            released(&keys)
        }
        "unwrap_ark" => Out::new().bytes("ark", verify::unwrap_ark(&chain, inputs.bytes("entropy")?, inputs.bytes("wrap")?)?.expose()).done(),
        "open_offer" | "verify_companion" | "verify_hands" | "verify_host_fill_key" => chained_pairing(operation, &chain, inputs),
        "vault_security" => Out::new().int("security", u64::from(vault_items::security(&chain)?))?.done(),
        "verify_call_approval" | "verify_voice_consent" | "verify_envelope" | "covers_call" => chained_calls(operation, &chain, inputs),
        "covers_routine_action" => covers_routine(&chain, inputs),
        "verify_preapproval" | "covers_preapproved_action" => chained_preapproval(operation, &chain, inputs),
        "verify_lock_put" | "verify_lock_open" | "open_lock_releases" => chained_lock(operation, &chain, inputs),
        "verify_host_proof" | "verify_host_approval" => chained_host(operation, &chain, inputs),
        "verify_remote_grant" => chained_remote_grant(&chain, inputs),
        homes if home::CHAINED.contains(&homes) => home::chained(operation, &chain, inputs),
        "verify_card_approval" => {
            let request = payment_request(inputs.object("request")?)?;
            let since = if inputs.has("since") { Some(inputs.uint("since")?) } else { None };
            let (approval, action, now, used) = (inputs.bytes("approval")?, inputs.bytes("action")?, inputs.uint("now")?, inputs.uint("used")?);
            let approval = card::verify_card_approval(&chain, approval, action, &request, now, used, since, taken(inputs)?)?;
            Out::new().bytes("id", &approval.id).bytes("device", &approval.signed.device).text("role", approval.signed.role.name()).done()
        }
        "verify_sso_approval" => {
            let request = sso_request(inputs.object("request")?)?;
            let since = if inputs.has("since") { Some(inputs.uint("since")?) } else { None };
            let (approval, action, now, used) = (inputs.bytes("approval")?, inputs.bytes("action")?, inputs.uint("now")?, inputs.uint("used")?);
            let approval = sso::verify_sso_approval(&chain, approval, action, &request, now, used, since, taken(inputs)?)?;
            Out::new().bytes("id", &approval.id).bytes("device", &approval.signed.device).text("role", approval.signed.role.name()).done()
        }
        other => Err(misuse(format!("no operation `{other}`"))),
    }
}

/// Rules 240 and 243: a host's proof, and an approval signed on the device that acts.
fn chained_host(operation: &str, chain: &Chain, inputs: In<'_>) -> Outcome {
    let device = |name: &str| -> Result<[u8; 16], Failure> { inputs.bytes(name)?.try_into().map_err(|_| misuse(format!("`{name}` isn't 16 bytes"))) };
    if operation == "verify_host_proof" {
        let last = if inputs.has("last") { Some(inputs.uint("last")?) } else { None };
        let known = if inputs.has("device") { Some(device("device")?) } else { None };
        let hello = host::HostHello { host: inputs.text("host")?, activation: inputs.bytes("activation")?, now: inputs.uint("now")?, last, device: known };
        let verified = host::verify_host_proof(chain, inputs.bytes("proof")?, hello)?;
        return Out::new()
            .bytes("id", &verified.id)
            .bytes("device", &verified.signed.device)
            .text("role", verified.signed.role.name())
            .int("at", verified.at)?
            .done();
    }
    let acting = host::ActingHost { kind: inputs.text("kind")?, host: inputs.text("host")?, device: device("device")?, run: inputs.text("run")? };
    let since = if inputs.has("since") { Some(inputs.uint("since")?) } else { None };
    let (approval, action, now, used) = (inputs.bytes("approval")?, inputs.bytes("action")?, inputs.uint("now")?, inputs.uint("used")?);
    let verified = host::verify_host_approval(chain, approval, action, acting, now, used, since, taken(inputs)?)?;
    Out::new().bytes("id", &verified.id).bytes("device", &verified.signed.device).text("role", verified.signed.role.name()).done()
}

/// Rule 309: a Remote grant checked against the chain, the host's account and the newest `seq` it took.
fn chained_remote_grant(chain: &Chain, inputs: In<'_>) -> Outcome {
    let account: [u8; 32] = if inputs.has("account") { inputs.array_of("account")? } else { *chain.account() };
    let last = if inputs.has("last") { inputs.uint("last")? } else { 0 };
    let verified = remote::verify_grant(chain, inputs.bytes("grant")?, &account, last, inputs.uint("now")?)?;
    Out::new()
        .bytes("id", &verified.id)
        .bytes("device", &verified.signed.device)
        .text("role", verified.signed.role.name())
        .tree("on", Tree::Bool(verified.on))
        .int("seq", verified.seq)?
        .int("nbf", verified.nbf)?
        .done()
}

/// Rules 222 and 223: a pre-approval and its renewal checked, and whether it covers an action.
fn chained_preapproval(operation: &str, chain: &Chain, inputs: In<'_>) -> Outcome {
    let (approval, renewal, now) = (inputs.bytes("preapproval")?, inputs.optional_bytes("renewal")?, inputs.uint("now")?);
    if operation == "verify_preapproval" {
        let verified = preapproval::verify_preapproval(chain, approval, renewal, now, taken(inputs)?)?;
        return Out::new()
            .bytes("id", &verified.id)
            .bytes("device", &verified.signed.device)
            .text("role", verified.signed.role.name())
            .text("connection", &verified.connection)
            .int("perms", verified.perms)?
            .int("perDay", verified.per_day)?
            .int("first", verified.first)?
            .int("nbf", verified.nbf)?
            .int("exp", verified.exp)?
            .done();
    }
    let (perms, used) = (passed(inputs, "perms")?, passed(inputs, "used")?);
    let proposed = preapproval::Proposed { action: inputs.bytes("action")?, perms: &perms, used: &used, started: inputs.text("started")? };
    let (verified, why) = preapproval::covers_preapproved_action(chain, approval, renewal, proposed, now, taken(inputs)?)?;
    let out = Out::new().bytes("id", &verified.id).tree("covers", Tree::Bool(why.is_none()));
    match why {
        None => out.done(),
        Some(why) => out.text("why", why.as_str()).done(),
    }
}

/// Rule 218: whether one of a routine's allowances covers an action, by the index of the one that does or why none does.
fn covers_routine(chain: &Chain, inputs: In<'_>) -> Outcome {
    let (intent, action, command, now) = (inputs.bytes("intent")?, inputs.bytes("action")?, inputs.text("command")?, inputs.uint("now")?);
    let allowances = inputs.optional_bytes("allowances")?;
    let used = passed(inputs, "used")?;
    let proposed = routine::Proposed { action, command, used: &used, started: inputs.text("started")? };
    let coverage = routine::covers_routine_action(chain, intent, allowances, proposed, now)?;
    match coverage.covered {
        Ok(index) => Out::new().tree("covers", Tree::Bool(true)).int("allowance", u64::try_from(index).map_err(|_| misuse("an index past u64"))?)?.done(),
        Err(why) => Out::new().tree("covers", Tree::Bool(false)).text("why", why.as_str()).done(),
    }
}

/// Where a verifier took the object a case checks from (rule 250): the device `proved` names, or none.
fn taken(inputs: In<'_>) -> Result<Taken, Failure> {
    Ok(if inputs.has("proved") { Taken::Proved(inputs.array_of("proved")?) } else { Taken::Unproved })
}

/// The verifier's clock, where an operation takes one only for the keys of web entries (rule 251).
fn clock(inputs: In<'_>) -> Result<Option<u64>, Failure> {
    Ok(if inputs.has("now") { Some(inputs.uint("now")?) } else { None })
}

fn verify_intent(chain: &Chain, inputs: In<'_>) -> Outcome {
    let activation: Option<[u8; 32]> = if inputs.has("activation") { Some(inputs.array_of("activation")?) } else { None };
    let role = match (inputs.text("as")?, activation.as_ref()) {
        ("activation", Some(activation)) => IntentRole::Activation(activation),
        ("background", _) => IntentRole::Background,
        ("reader", _) => IntentRole::Reader,
        (other, _) => return Err(misuse(format!("no role `{other}`, or no activation for it"))),
    };
    let cancelled = cancelled(inputs)?;
    let (intent, now, parent) = (inputs.bytes("intent")?, inputs.uint("now")?, inputs.optional_bytes("parent")?);
    let used: Vec<[u8; 32]> = if inputs.has("taken") {
        inputs
            .byte_items("taken")?
            .into_iter()
            .map(|id| id.try_into().map_err(|_| misuse("`taken` holds an id that isn't 32 bytes")))
            .collect::<Result<_, _>>()?
    } else {
        Vec::new()
    };
    let intent = verify::verify_intent_once(chain, intent, now, role, parent, &cancelled, taken(inputs)?, &used)?;
    let outputs = Out::new()
        .bytes("id", &intent.id)
        .text("kind", intent.body.kind.name())
        .bytes("device", &intent.signed.device)
        .text("role", intent.signed.role.name())
        .tree("scopes", scopes_tree(&intent.body.scopes)?);
    match intent.renews {
        Some(renews) => outputs.bytes("renews", &renews).done(),
        None => outputs.done(),
    }
}

/// A JSON value from a tree: bytes are no JSON.
fn to_json(tree: &Tree) -> Result<Json, Failure> {
    Ok(match tree {
        Tree::Null => Json::Null,
        Tree::Bool(boolean) => Json::Bool(*boolean),
        Tree::Int(int) => Json::Int(*int),
        Tree::Text(text) => Json::Text(text.clone()),
        Tree::Array(items) => Json::Array(items.iter().map(to_json).collect::<Result<_, _>>()?),
        Tree::Map(members) => Json::Object(members.iter().map(|(name, value)| Ok((name.clone(), to_json(value)?))).collect::<Result<_, Failure>>()?),
        Tree::Bytes(_) => return Err(misuse("bytes are no JSON")),
    })
}

fn hub(operation: &str, inputs: In<'_>) -> Outcome {
    match operation {
        "verify_head" => {
            let keys = inputs
                .items("keys")?
                .into_iter()
                .map(|key| {
                    let generation =
                        if key.has("generation") { u32::try_from(key.uint("generation")?).map_err(|_| misuse("generation past 2^32 - 1"))? } else { 0 };
                    Ok(HubKey { kid: key.array_of("kid")?, pk: key.array_of("pk")?, generation })
                })
                .collect::<Result<Vec<_>, Failure>>()?;
            let generation =
                if inputs.has("generation") { u32::try_from(inputs.uint("generation")?).map_err(|_| misuse("generation past 2^32 - 1"))? } else { 0 };
            let floor = Floor { generation, seq: inputs.uint("seq")? };
            let accepted = hub::verify_head(inputs.bytes("head")?, &keys, inputs.text("env")?, floor, inputs.optional_bytes("held")?, inputs.uint("now")?)?;
            Out::new()
                .int("seq", accepted.seq)?
                .int("generation", u64::from(accepted.generation))?
                .bytes("index", &accepted.index)
                .int("expires", accepted.expires)?
                .done()
        }
        "check_entry" => {
            let withdrawn = if inputs.has("withdrawn") { inputs.text_items("withdrawn")? } else { Vec::new() };
            let body = if inputs.has("body") { Some(inputs.text("body")?) } else { None };
            let (id, kind) = hub::check_entry(&to_json(inputs.get("entry")?)?, body, &withdrawn)?;
            Out::new().text("id", &id).text("kind", kind).done()
        }
        "check_index" => {
            let read = hub::check_index(inputs.text("text")?.as_bytes())?;
            let skipped = read.skipped.iter().map(|(id, code)| Tree::Map(Out::new().text("id", id).text("code", code.as_str()).0)).collect();
            Out::new().tree("entries", Tree::Array(read.entries.iter().map(|id| Tree::Text(id.clone())).collect())).tree("skipped", Tree::Array(skipped)).done()
        }
        other => Err(misuse(format!("no operation `{other}`"))),
    }
}

/// The people spec's invite derivations and join proof (rules 25 to 29), each from the case's bytes as given, so a part of the wrong size
/// reaches the core's own check.
fn people(operation: &str, inputs: In<'_>) -> Outcome {
    match operation {
        "seal_contact_card" => {
            let card = contact_card_of(inputs.object("card")?)?;
            Out::new().bytes("box", &contact::seal_with(inputs.bytes("key")?, inputs.bytes("invite")?, inputs.bytes("n")?, &card)?).done()
        }
        "open_contact_card" => {
            let (key, sealed) = (inputs.bytes("key")?, inputs.bytes("box")?);
            let (from, to, invite) = (inputs.bytes("from")?, inputs.bytes("to")?, inputs.bytes("invite")?);
            // A `rev` below 0 is no `rev` of rule 55, refused as one past 2^32 - 1 is.
            let rev = u64::try_from(inputs.int("rev")?).map_err(|_| Failure::Refused(Code::MalformedCard))?;
            Out::new().tree("card", contact_card_tree(&contact::open(key, sealed, from, to, invite, rev)?)).done()
        }
        "clean_photo" => Out::new().bytes("jpeg", &photo::clean(inputs.bytes("picture")?)?).done(),
        "seal_contact_photo" => {
            let photo = contact_photo_of(inputs.object("photo")?)?;
            Out::new().bytes("box", &photo::seal_with(inputs.bytes("key")?, inputs.bytes("invite")?, inputs.bytes("n")?, &photo)?).done()
        }
        "open_contact_photo" => {
            let (key, sealed) = (inputs.bytes("key")?, inputs.bytes("box")?);
            let (from, to, invite) = (inputs.bytes("from")?, inputs.bytes("to")?, inputs.bytes("invite")?);
            // A `rev` below 0 is no `rev` of rule 61, refused as 0 is.
            let rev = u64::try_from(inputs.int("rev")?).map_err(|_| Failure::Refused(Code::MalformedPhoto))?;
            Out::new().tree("photo", contact_photo_tree(&photo::open(key, sealed, from, to, invite, rev)?)).done()
        }
        "write_item_body" => {
            // `members` is passed whole, so a member of another name or type reaches rule 64's own check.
            let mut members = passed(inputs, "members")?;
            let Value::Map(members) = &mut members else { return Err(misuse("`members` isn't a map")) };
            Out::new().bytes("body", &item_body::write(inputs.text("kind")?, core::mem::take(members))?).done()
        }
        "read_item_body" => {
            let members = item_body::read(inputs.text("kind")?, inputs.bytes("body")?)?;
            Out::new().value("members", &Value::Map(members)).done()
        }
        "safety_code" => {
            let (code, text) = contact::safety_code(inputs.bytes("account")?, inputs.bytes("identity")?)?;
            Out::new().bytes("code", &code).text("text", &text).done()
        }
        _ => invite_case(operation, inputs),
    }
}

/// The operations of an invite's link parts: its keys and its proofs.
fn invite_case(operation: &str, inputs: In<'_>) -> Outcome {
    let (secret, inviter, invite) = (inputs.bytes("secret")?, inputs.bytes("inviter")?, inputs.bytes("invite")?);
    match operation {
        "invite_keys" => {
            let keys = invite::keys(secret, inviter, invite)?;
            Out::new().bytes("lookup_key", keys.lookup_key()).bytes("lookup", keys.lookup()).bytes("mac_key", keys.mac_key()).done()
        }
        "contact_key" => Out::new().bytes("key", invite::contact_key(secret, inviter, invite)?.expose()).done(),
        "join_proof" => Out::new().bytes("mac", &invite::join_proof(secret, inviter, invite, inputs.bytes("redeemer")?)?).done(),
        "check_join_proof" => {
            invite::check_join_proof(secret, inviter, invite, inputs.bytes("redeemer")?, inputs.bytes("mac")?)?;
            Out::new().tree("valid", Tree::Bool(true)).done()
        }
        "accept_proof" => Out::new().bytes("mac", &invite::accept_proof(secret, inviter, invite, inputs.bytes("redeemer")?, inputs.bytes("first")?)?).done(),
        "check_accept_proof" => {
            invite::check_accept_proof(secret, inviter, invite, inputs.bytes("redeemer")?, inputs.bytes("first")?, inputs.bytes("mac")?)?;
            Out::new().tree("valid", Tree::Bool(true)).done()
        }
        other => Err(misuse(format!("no operation `{other}`"))),
    }
}

/// A contact card as a case gives it: rule 55's members, `v` among them. A member of the wrong type or size is a card not of rule 55's shape.
fn contact_card_of(card: In<'_>) -> Result<ContactCard, Failure> {
    let refused = || Failure::Refused(Code::MalformedCard);
    let account = |name: &str| card.bytes(name).and_then(|bytes| <[u8; 32]>::try_from(bytes).map_err(|_| refused()));
    let count = |name: &str| card.int(name).and_then(|int| u64::try_from(int).map_err(|_| refused()));
    if card.int("v")? != 1 {
        return Err(refused());
    }
    Ok(ContactCard {
        from: account("from")?,
        to: account("to")?,
        rev: count("rev")?,
        name: String::from(card.text("name")?),
        creature: String::from(card.text("creature")?),
        birthday: if card.has("birthday") { Some(String::from(card.text("birthday")?)) } else { None },
        at: count("at")?,
    })
}

/// A contact card's members as a case's `expected` gives them.
fn contact_card_tree(card: &ContactCard) -> Tree {
    let int = |value: u64| Tree::Int(i64::try_from(value).unwrap_or(i64::MAX));
    let mut members = Members::new();
    members.insert(String::from("v"), Tree::Int(1));
    members.insert(String::from("from"), Tree::Bytes(card.from.to_vec()));
    members.insert(String::from("to"), Tree::Bytes(card.to.to_vec()));
    members.insert(String::from("rev"), int(card.rev));
    members.insert(String::from("name"), Tree::Text(card.name.clone()));
    members.insert(String::from("creature"), Tree::Text(card.creature.clone()));
    if let Some(birthday) = &card.birthday {
        members.insert(String::from("birthday"), Tree::Text(birthday.clone()));
    }
    members.insert(String::from("at"), int(card.at));
    Tree::Map(members)
}

/// A contact photo as a case gives it: rule 61's members, `v` among them. A member of the wrong type or size is a photo not of its shape.
fn contact_photo_of(given: In<'_>) -> Result<ContactPhoto, Failure> {
    let refused = || Failure::Refused(Code::MalformedPhoto);
    let account = |name: &str| given.bytes(name).and_then(|bytes| <[u8; 32]>::try_from(bytes).map_err(|_| refused()));
    let count = |name: &str| given.int(name).and_then(|int| u64::try_from(int).map_err(|_| refused()));
    if given.int("v")? != 1 {
        return Err(refused());
    }
    let jpeg = if given.has("jpeg") { Some(given.bytes("jpeg")?.to_vec()) } else { None };
    Ok(ContactPhoto { from: account("from")?, to: account("to")?, rev: count("rev")?, jpeg, at: count("at")? })
}

/// A contact photo's members as a case's `expected` gives them.
fn contact_photo_tree(photo: &ContactPhoto) -> Tree {
    let int = |value: u64| Tree::Int(i64::try_from(value).unwrap_or(i64::MAX));
    let mut members = Members::new();
    members.insert(String::from("v"), Tree::Int(1));
    members.insert(String::from("from"), Tree::Bytes(photo.from.to_vec()));
    members.insert(String::from("to"), Tree::Bytes(photo.to.to_vec()));
    members.insert(String::from("rev"), int(photo.rev));
    if let Some(jpeg) = &photo.jpeg {
        members.insert(String::from("jpeg"), Tree::Bytes(jpeg.clone()));
    }
    members.insert(String::from("at"), int(photo.at));
    Tree::Map(members)
}

fn key_release(operation: &str, inputs: In<'_>) -> Outcome {
    match operation {
        "derive_keyrelease" => {
            let keys = KeyRelease::from_master(inputs.bytes("secret")?)?.generation()?;
            Out::new()
                .bytes("sign", &keys.sign)
                .bytes("sign_kid", &keys.sign_kid)
                .bytes("recipient", &keys.recipient)
                .bytes("recipient_kid", &keys.recipient_kid)
                .done()
        }
        other => Err(misuse(format!("no operation `{other}`"))),
    }
}

fn backend_api(operation: &str, inputs: In<'_>) -> Outcome {
    match operation {
        "service_string" => Out::new().text("string", &service::service_string(&signed(inputs)?)?).done(),
        "sign_request" => {
            let (key, signed) = (ServiceKey::from_bytes(inputs.bytes("secret")?)?, signed(inputs)?);
            let signature = key.sign(&signed)?;
            // Signing with the body's SHA-256 must give the same signature: the signed string holds only that digest.
            let digest = signed.body.digest();
            if key.sign(&Signed { body: service::Body::Digest(&digest), ..signed })? != signature {
                return Err(misuse("the body's digest and its bytes signed differently"));
            }
            Out::new().bytes("signature", &signature).done()
        }
        "verify_request" => verify_request(inputs),
        "context" => {
            let ctx = to_map(inputs.0).ok_or_else(|| misuse("a null in the context"))?;
            Out::new().bytes("ctx", &unlock_log::context_bytes(&ctx)?).done()
        }
        "log_hash" => {
            let prev = inputs.bytes("prev")?;
            let entry = Entry {
                seq: inputs.uint("seq")?,
                at: inputs.uint("at")?,
                writer: inputs.text("writer")?,
                prev: (!prev.is_empty()).then_some(prev),
                envelope: inputs.bytes("envelope")?,
            };
            Out::new().bytes("hash", &unlock_log::log_hash(inputs.bytes("account")?, &entry)?).done()
        }
        "log_pin_input" => Out::new().bytes("input", &unlock_log::log_pin_input(inputs.bytes("account")?, inputs.uint("seq")?, inputs.bytes("hash")?)?).done(),
        "log_pin_signed" => log_pin_signed(inputs),
        "verify_log" => verify_log(inputs),
        "handoff_input" => {
            let (records, blobs) = (record_digests(inputs, "records")?, blob_digests(inputs, "blobs")?);
            Out::new()
                .bytes("input", &restore::handoff_input(inputs.text("env")?, inputs.bytes("account")?, inputs.bytes("request")?, &records, &blobs)?)
                .done()
        }
        "verify_handoff" => verify_handoff(inputs),
        "place_input" => {
            let optional = |name: &str| if inputs.has(name) { inputs.text(name).map(|text| Some(String::from(text))) } else { Ok(None) };
            let place = Place {
                key: String::from(inputs.text("key")?),
                at: inputs.uint("at")?,
                country: String::from(inputs.text("country")?),
                region: optional("region")?,
                city: optional("city")?,
            };
            Out::new().text("input", &place::place_input(inputs.text("env")?, &place)?).done()
        }
        "verify_place" => verify_place(inputs),
        other => Err(misuse(format!("no operation `{other}`"))),
    }
}

fn verify_place(inputs: In<'_>) -> Outcome {
    let keys_in = inputs.object("keys")?;
    let keys = keys_in
        .0
        .keys()
        .map(|name| {
            let key = keys_in.object(name)?;
            let caller = match key.text("caller")? {
                "edge" => Caller::Edge,
                "keyrelease" => Caller::KeyRelease,
                other => return Err(misuse(format!("no caller `{other}`"))),
            };
            Ok(NamedKey { name: name.as_str(), public: key.bytes("pk")?, caller })
        })
        .collect::<Result<Vec<_>, Failure>>()?;
    // A member a token can't hold (a JSON null) refuses it as any other shape does.
    let token = to_map(inputs.object("place")?.0).ok_or(Failure::Refused(Code::PlaceRefused))?;
    let place = place::verify_place(inputs.text("env")?, &keys, inputs.uint("now")?, &token)?;
    let mut outputs = Out::new().text("country", &place.country);
    for (name, part) in [("region", &place.region), ("city", &place.city)] {
        if let Some(part) = part {
            outputs = outputs.text(name, part);
        }
    }
    outputs.done()
}

fn signed(inputs: In<'_>) -> Result<Signed<'_>, Failure> {
    let intent = inputs.text("intent")?;
    Ok(Signed {
        env: inputs.text("env")?,
        key: inputs.text("key")?,
        method: inputs.text("method")?,
        target: inputs.text("target")?,
        account: inputs.text("account")?,
        intent: (!intent.is_empty()).then_some(intent),
        time: inputs.text("time")?,
        nonce: inputs.text("nonce")?,
        body: service::Body::Bytes(inputs.bytes("body")?),
    })
}

fn verify_request(inputs: In<'_>) -> Outcome {
    let keys_in = inputs.object("keys")?;
    let keys: Vec<(&str, &[u8])> = keys_in.0.keys().map(|name| Ok((name.as_str(), keys_in.bytes(name)?))).collect::<Result<_, Failure>>()?;
    let headers_in = inputs.object("headers")?;
    let header_values: Vec<(&str, Vec<&str>)> =
        headers_in.0.keys().map(|name| Ok((name.as_str(), headers_in.text_items(name)?))).collect::<Result<_, Failure>>()?;
    let headers: Vec<(&str, &[&str])> = header_values.iter().map(|(name, values)| (*name, values.as_slice())).collect();
    // The vectors list the nonces seen as text; base64url has one text per byte string, so comparing the bytes is comparing the text.
    let seen: Vec<Vec<u8>> = inputs.text_items("seen")?.iter().filter_map(|text| b64u::decode(text)).collect();
    let backend = Backend { env: inputs.text("env")?, keys: &keys, now: inputs.uint("now")? };
    let body = inputs.bytes("body")?;
    let received = Received { method: inputs.text("method")?, target: inputs.text("target")?, headers: &headers, body: service::Body::Bytes(body) };
    // The digest form must agree with the bytes form on every case: the backend may hash a body as it streams and never hold it.
    let digest = sha256(body);
    let by_digest = Received { body: service::Body::Digest(&digest), ..received };
    let seen_before = |nonce: &[u8; 16]| seen.iter().any(|seen| seen.as_slice() == nonce);
    let outcome = service::verify_request(&backend, &received, &seen_before);
    if service::verify_request(&backend, &by_digest, &seen_before) != outcome {
        return Err(misuse("the body's digest and its bytes checked differently"));
    }
    let request = outcome?;
    let outputs = Out::new().text("key", &request.key).text("account", &request.account);
    match request.intent {
        Some(intent) => outputs.text("intent", &intent).done(),
        None => outputs.tree("intent", Tree::Null).done(),
    }
}

fn devices(head: In<'_>) -> Result<Vec<Device>, Failure> {
    head.items("devices")?
        .into_iter()
        .map(|device| {
            let keys = device
                .items("keys")?
                .into_iter()
                .map(|key| Ok(KeyEntry { role: String::from(key.text("role")?), alg: String::from(key.text("alg")?), pk: key.bytes("pk")?.to_vec() }))
                .collect::<Result<Vec<_>, Failure>>()?;
            let web = if device.has("recipient") {
                Some(WebEntry { until: device.uint("until")?, recipient: device.object("recipient")?.bytes("pk")?.to_vec() })
            } else {
                None
            };
            Ok(Device { id: device.array_of("id")?, dev: device.has("dev"), soft: device.has("soft"), keys, web })
        })
        .collect()
}

fn log_pin_signed(inputs: In<'_>) -> Outcome {
    let pin = inputs.object("pin")?;
    let signed_pin = SignedPin { seq: pin.uint("seq")?, hash: pin.bytes("hash")?, by: pin.bytes("by")?, sig: pin.bytes("sig")? };
    let heads = inputs.items("heads")?.into_iter().map(devices).collect::<Result<Vec<_>, Failure>>()?;
    let signature = unlock_log::log_pin_signed(inputs.bytes("account")?, &signed_pin, heads.iter().map(Vec::as_slice))?;
    let outputs = Out::new().tree("signed", Tree::Bool(signature.signed)).tree("current", Tree::Bool(signature.current));
    match signature.device {
        Some(device) => outputs.bytes("device", &device).done(),
        None => outputs.tree("device", Tree::Null).done(),
    }
}

fn head_of(head: In<'_>) -> Result<Head, Failure> {
    Ok(Head { seq: head.uint("seq")?, hash: head.array_of("hash")? })
}

fn optional_head(inputs: In<'_>, name: &str) -> Result<Option<Head>, Failure> {
    match inputs.0.get(name) {
        None | Some(Tree::Null) => Ok(None),
        Some(_) => head_of(inputs.object(name)?).map(Some),
    }
}

fn verify_log(inputs: In<'_>) -> Outcome {
    let kept = inputs.items("kept")?.into_iter().map(head_of).collect::<Result<Vec<_>, Failure>>()?;
    let dismissed = if inputs.has("dismissed") { inputs.byte_items("dismissed")? } else { Vec::new() };
    let mut entries = Vec::new();
    for entry in inputs.items("entries")? {
        let prev = if matches!(entry.get("prev")?, Tree::Null) { None } else { Some(entry.bytes("prev")?) };
        let pin_signer = if entry.has("pin_signer") {
            let signer = entry.object("pin_signer")?;
            Some((signer.bytes("by")?, signer.boolean("current")?))
        } else {
            None
        };
        entries.push(Served {
            entry: Entry { seq: entry.uint("seq")?, at: entry.uint("at")?, writer: entry.text("writer")?, prev, envelope: entry.bytes("envelope")? },
            pin: optional_head(entry, "pin")?,
            pin_signed: entry.has("pin_signed") && entry.boolean("pin_signed")?,
            pin_signer,
        });
    }
    let held = Held { pin: optional_head(inputs, "pin")?, kept: &kept, dismissed: &dismissed };
    match unlock_log::verify_log(inputs.bytes("account")?, &held, optional_head(inputs, "head")?, &entries)? {
        Some(pin) => {
            let mut members = Members::new();
            members.insert(String::from("seq"), Tree::Int(i64::try_from(pin.seq).map_err(|_| Failure::Refused(Code::Internal))?));
            members.insert(String::from("hash"), Tree::Bytes(pin.hash.to_vec()));
            Out::new().tree("pin", Tree::Map(members)).done()
        }
        None => Out::new().tree("pin", Tree::Null).done(),
    }
}

fn record_digests(inputs: In<'_>, name: &str) -> Result<Vec<RecordDigest>, Failure> {
    inputs
        .items(name)?
        .into_iter()
        .map(|record| {
            Ok(RecordDigest {
                scope: String::from(record.text("scope")?),
                kind: String::from(record.text("kind")?),
                id: String::from(record.text("id")?),
                version: record.uint("version")?,
                digest: record.array_of("digest")?,
            })
        })
        .collect()
}

fn blob_digests(inputs: In<'_>, name: &str) -> Result<Vec<BlobDigest>, Failure> {
    inputs
        .items(name)?
        .into_iter()
        .map(|blob| Ok(BlobDigest { id: String::from(blob.text("id")?), scope: String::from(blob.text("scope")?), digest: blob.array_of("digest")? }))
        .collect()
}

fn digest_trees(records: &[RecordDigest], blobs: &[BlobDigest]) -> Result<Members, Failure> {
    let int = |value: u64| i64::try_from(value).map(Tree::Int).map_err(|_| Failure::Refused(Code::Internal));
    let records = records
        .iter()
        .map(|record| {
            Ok(Tree::Map(Members::from([
                (String::from("scope"), Tree::Text(record.scope.clone())),
                (String::from("kind"), Tree::Text(record.kind.clone())),
                (String::from("id"), Tree::Text(record.id.clone())),
                (String::from("version"), int(record.version)?),
                (String::from("digest"), Tree::Bytes(record.digest.to_vec())),
            ])))
        })
        .collect::<Result<Vec<_>, Failure>>()?;
    let blobs = blobs
        .iter()
        .map(|blob| {
            Tree::Map(Members::from([
                (String::from("id"), Tree::Text(blob.id.clone())),
                (String::from("scope"), Tree::Text(blob.scope.clone())),
                (String::from("digest"), Tree::Bytes(blob.digest.to_vec())),
            ]))
        })
        .collect();
    Ok(Members::from([(String::from("records"), Tree::Array(records)), (String::from("blobs"), Tree::Array(blobs))]))
}

fn verify_handoff(inputs: In<'_>) -> Outcome {
    let keys = inputs.byte_items("keys")?;
    let handoff = inputs.object("handoff")?;
    let records = handoff
        .items("records")?
        .into_iter()
        .map(|record| {
            Ok(HandedRecord {
                scope: record.text("scope")?,
                kind: record.text("kind")?,
                id: record.text("id")?,
                version: record.uint("version")?,
                envelope: record.bytes("envelope")?,
            })
        })
        .collect::<Result<Vec<_>, Failure>>()?;
    let blobs = blob_digests(handoff, "blobs")?;
    let pending = if matches!(inputs.get("pending")?, Tree::Null) { None } else { Some(inputs.bytes("pending")?) };
    let given = Handoff { request: handoff.bytes("request")?, records: &records, blobs: &blobs, sig: handoff.bytes("sig")? };
    let (records, blobs) = restore::verify_handoff(inputs.text("env")?, &keys, inputs.bytes("account")?, pending, &given)?;
    digest_trees(&records, &blobs)
}
