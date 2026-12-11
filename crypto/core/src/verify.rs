//! The checks of signed objects against a verified chain, each refusing with the first code its rule gives: connection proofs (rule 53),
//! request proofs (95), cancel statements (98 and 101), activation requests (104), intents (70), released keys (74, 83 and 86), approvals
//! (78), receipts (87) and ARK wraps (90).

use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::chain::{Chain, KnownKey};
use crate::check::{ScopeEpoch, array_of, bytes_of, int_of, text_of, u64_of};
use crate::ed25519;
use crate::envelope::{self, Authentication};
use crate::error::{Code, Result};
use crate::es256;
use crate::fill;
use crate::hash::{self, HASH_LEN, KeyAlg, Tag, key_id, sha256};
use crate::kem::{KEM_X25519, Recipient};
use crate::keys::{Activation, Ark, recovery_secret};
use crate::object::{self, ActivationKey, CancelTarget, Decoded, EpochEntry, Intent, IntentKind, ObjectType, Role, ScopeKey, decode_ark, decode_scope_keys};
use crate::passkey;

/// Two minutes of clock skew, allowed before `nbf` (rules 70 and 78).
pub const SKEW: u64 = 120_000;

/// The device and key role a verified object was signed by.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SignedBy {
    /// The device's id.
    pub device: [u8; 16],
    /// The signing key's role.
    pub role: Role,
}

/// Which keys may sign the object being checked (rule 32).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyNeed {
    /// Any known key.
    Any,
    /// A presence key: a background key is `wrong_key_role`.
    Presence,
    /// The background key: a presence key is `wrong_key_role` (a host proof, rule 240).
    Background,
}

/// What a signed object is, as rule 32's rows name it: what a key of a web entry may sign (rule 250).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Row {
    /// Connection proofs.
    Connection,
    /// Host proofs (rule 238).
    HostProof,
    /// Home tickets, tunnel proofs, home receipts and manifests (rules 268, 270, 280 and 283): the head's home device's background key.
    Home,
    /// Channel proofs (rule 273): what may sign a connection proof.
    ChannelProof,
    /// Home statements and move statements (rules 266 and 278): a full device's presence keys.
    HomeChange,
    /// Session, sub- and renewal intents.
    Session,
    /// Routine and task intents.
    Work,
    /// A look routine intent (rule 67): a full device's key signs it, never a web entry's.
    Look,
    /// Web and hands intents.
    WebHands,
    /// Approvals.
    Approval,
    /// Voice consents and Transcendence envelopes.
    Consent,
    /// Openings and moves in of the Locked folder (rule 305): presence keys, a web entry's passkey among them.
    Lock,
    /// Pre-approvals.
    Preapproval,
    /// Renewals of pre-approvals.
    PreapprovalRenewal,
    /// Remote grants (rule 308): a full device's key, never a web entry's.
    RemoteGrant,
    /// Request proofs.
    RequestProof,
    /// Cancel statements naming an intent, a routine or a task.
    Cancel,
    /// Cancel statements naming a pin reset.
    Reset,
    /// Cancel statements naming a device, a retire (rule 258): a web entry's own `background` key, no other.
    Retire,
}

impl Row {
    /// The row of an intent: its kind's, but for a look routine (rule 67).
    pub const fn of_intent(intent: &Intent) -> Self {
        match intent.kind {
            IntentKind::Routine if intent.look => Self::Look,
            IntentKind::Routine | IntentKind::Task => Self::Work,
            IntentKind::Web | IntentKind::Hands => Self::WebHands,
            IntentKind::Session | IntentKind::Sub | IntentKind::Renewal => Self::Session,
        }
    }

    /// Whether a key of a web entry of `role` may sign an object of this row: rule 32's last two columns.
    pub const fn web_signs(self, role: Role) -> bool {
        match role {
            Role::Passkey => matches!(self, Self::Work | Self::Approval | Self::Consent | Self::Preapproval | Self::PreapprovalRenewal | Self::Lock),
            Role::Background => matches!(self, Self::Connection | Self::ChannelProof | Self::Session | Self::RequestProof | Self::Retire),
            Role::Biometric | Role::Passcode => false,
        }
    }
}

/// Where a verifier took a signed object from (rule 250): a passkey's signature counts only on a connection or request that the same web
/// device's `background` key proved.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Taken {
    /// From a connection or request that no device key proved, or one the caller doesn't name: a passkey's signature is `wrong_device`.
    #[default]
    Unproved,
    /// From a connection or request that this device's key proved (rules 53 and 95).
    Proved([u8; 16]),
    /// From the verifier's own records, which it took from a client and checked then: a renewed intent, or a deposit at its redemption.
    Kept,
}

impl Taken {
    /// The device a connection or request was proved by, if any.
    pub const fn proved(device: Option<[u8; 16]>) -> Self {
        match device {
            Some(device) => Self::Proved(device),
            None => Self::Unproved,
        }
    }

    /// Whether a passkey signature of `device` counts (rule 250).
    fn counts_for(self, device: &[u8; 16]) -> bool {
        match self {
            Self::Unproved => false,
            Self::Proved(proved) => proved == *device,
            Self::Kept => true,
        }
    }
}

fn decode(kind: ObjectType, bytes: &[u8]) -> Result<Decoded> {
    object::decode(kind, bytes)
}

/// The checks most signed objects share before their signature, in their order: account, head, key (a web entry's only before its `until`,
/// rule 251), what a web entry's key may sign (rule 250), the role `need` asks for, then for a passkey whether the device proved where the
/// object came from (rule 250).
pub(crate) fn find_signer<'a>(chain: &'a Chain, decoded: &Decoded, row: Row, need: KeyNeed, now: Option<u64>, taken: Taken) -> Result<&'a KnownKey> {
    let map = &decoded.map;
    if array_of::<HASH_LEN>(map, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    if !chain.holds(bytes_of(map, "bundle")?) {
        return Err(Code::UnknownBundleHead);
    }
    let key = chain.signer(bytes_of(map, "by")?, now).ok_or(Code::UnknownKey)?;
    check_role(key, row, need)?;
    if key.role == Role::Passkey && !taken.counts_for(&key.device) {
        return Err(Code::WrongDevice);
    }
    Ok(key)
}

/// Rule 32 for a key found: a web entry's key signing what its column doesn't allow, or a key whose role `need` refuses, `wrong_key_role`.
pub(crate) fn check_role(key: &KnownKey, row: Row, need: KeyNeed) -> Result<()> {
    let refused = match need {
        KeyNeed::Any => false,
        KeyNeed::Presence => !key.role.is_presence(),
        KeyNeed::Background => key.role.is_presence(),
    };
    // A retire is signed by a web entry's own `background` key and by no key of a full device (rule 32).
    if refused || (key.is_web() && !row.web_signs(key.role)) || (row == Row::Retire && !key.is_web()) {
        return Err(Code::WrongKeyRole);
    }
    Ok(())
}

/// A signature under a known key: rule 46's ES256 for a device key, rule 249's passkey check, against the chain's environment, for a
/// `webauthn-es256` key. Either form under the other's key is `bad_signature`.
pub(crate) fn check_signature(chain: &Chain, key: &KnownKey, decoded: &Decoded) -> Result<()> {
    if key.role != Role::Passkey {
        return if es256::verify(&key.pk, &hash::signed_input(&decoded.body)?, decoded.signature()?) { Ok(()) } else { Err(Code::BadSignature) };
    }
    let (Some(assertion), Some(sig)) = (&decoded.assertion, &decoded.sig) else {
        return Err(Code::BadSignature);
    };
    let environment = chain.environment().ok_or(Code::WrongOrigin)?;
    passkey::verify(&key.pk, &decoded.body, sig, assertion, environment).map(|_| ())
}

/// The checks most signed objects share, in their order: [`find_signer`]'s, then the signature.
pub(crate) fn signed_by_device<'a>(
    chain: &'a Chain,
    decoded: &Decoded,
    row: Row,
    need: KeyNeed,
    now: Option<u64>,
    taken: Taken,
) -> Result<(SignedBy, &'a KnownKey)> {
    let key = find_signer(chain, decoded, row, need, now, taken)?;
    check_signature(chain, key, decoded)?;
    Ok((SignedBy { device: key.device, role: key.role }, key))
}

/// Checks a connection proof (rule 53) against the chain, the id of the activation's key object, the connection's challenge and the
/// verifier's clock: without one, no key of a web entry is known (rule 251).
///
/// # Errors
/// Rule 53's codes, in its order, after the chain's own.
pub fn verify_connection(chain: &Chain, proof: &[u8], activation: &[u8], challenge: &[u8], now: Option<u64>) -> Result<SignedBy> {
    let decoded = decode(ObjectType::Connection, proof)?;
    let (signed, _) = signed_by_device(chain, &decoded, Row::Connection, KeyNeed::Any, now, Taken::Unproved)?;
    if bytes_of(&decoded.map, "aud")? != activation {
        return Err(Code::WrongAudience);
    }
    if bytes_of(&decoded.map, "challenge")? != challenge {
        return Err(Code::WrongChallenge);
    }
    Ok(signed)
}

/// The request digest of an HTTP request (rule 96): `H(T("sylo/v1/request", environment, method, target, H(body)))`, with the method and
/// target exactly as sent.
///
/// # Errors
/// [`Code::Internal`] only if the encoder fails.
pub fn request_digest(environment: &str, method: &str, target: &str, body: &[u8]) -> Result<[u8; HASH_LEN]> {
    request_digest_from_body_digest(environment, method, target, &sha256(body))
}

/// [`request_digest`] from the body's SHA-256, for a body hashed as it streamed and never held whole: the rule hashes only that.
///
/// # Errors
/// [`Code::Internal`] only if the encoder fails.
pub fn request_digest_from_body_digest(environment: &str, method: &str, target: &str, body_digest: &[u8; HASH_LEN]) -> Result<[u8; HASH_LEN]> {
    let items = [Value::text(environment), Value::text(method), Value::text(target), Value::bytes(body_digest)];
    Ok(sha256(&hash::tagged(Tag::Request, &items)?))
}

/// What a verified request proof tells its verifier (rule 95).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VerifiedProof {
    /// The device and role that signed it.
    pub signed: SignedBy,
    /// When the device made it.
    pub at: u64,
    /// Its nonce.
    pub nonce: [u8; 16],
}

/// Checks a request proof (rule 95) against the chain, the digest of the request it came with and the verifier's clock: without one, no
/// key of a web entry is known (rule 251).
///
/// # Errors
/// Rule 95's codes, in its order.
pub fn verify_request_proof(chain: &Chain, proof: &[u8], request: &[u8], need: KeyNeed, now: Option<u64>) -> Result<VerifiedProof> {
    let decoded = decode(ObjectType::RequestProof, proof)?;
    let (signed, _) = signed_by_device(chain, &decoded, Row::RequestProof, need, now, Taken::Unproved)?;
    if bytes_of(&decoded.map, "request")? != request {
        return Err(Code::WrongRequest);
    }
    Ok(VerifiedProof { signed, at: u64_of(&decoded.map, "at")?, nonce: array_of(&decoded.map, "nonce")? })
}

/// Who signed a verified cancel statement.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Canceller {
    /// A device's known key.
    Device(SignedBy),
    /// The identity key, which only a reset's cancel may be signed by (rule 97).
    Identity,
    /// The committed recovery key, which cancels a reset on a chain with a trusted signer (rule 342).
    Recovery,
    /// A trusted `biometric` key the last head no longer lists, which still cancels a reset (rules 331 and 342).
    Trusted,
}

/// What a verified cancel statement names, and who signed it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedCancel {
    /// What it cancels.
    pub target: CancelTarget,
    /// Who signed it.
    pub by: Canceller,
    /// Its id.
    pub id: [u8; HASH_LEN],
}

/// Checks a cancel statement (rules 98 and 101) against a chain the caller extended with the heads the device sent, never one the backend
/// serves, and the verifier's clock: without one, no key of a web entry is known (rule 251).
///
/// # Errors
/// The codes of rules 98 and 101, in their order.
pub fn verify_cancel(chain: &Chain, cancel: &[u8], now: Option<u64>) -> Result<VerifiedCancel> {
    let decoded = decode(ObjectType::Cancel, cancel)?;
    let map = &decoded.map;
    if array_of::<HASH_LEN>(map, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    if !chain.holds(bytes_of(map, "bundle")?) {
        return Err(Code::UnknownBundleHead);
    }
    let target = CancelTarget::from_map(map)?;
    let by = bytes_of(map, "by")?;
    if let CancelTarget::Device(device) = target {
        return verify_retire(chain, &decoded, device, by, now);
    }
    let message = hash::signed_input(&decoded.body)?;
    let found = chain.signer(by, now);
    let reset = matches!(target, CancelTarget::Reset(_));
    let trusted = chain.trusted();
    if reset && !trusted.is_empty() {
        // On a chain with a trusted signer only one cancels a reset (rule 342): never the identity key, which whoever holds the ARK holds.
        let by = if let Some(key) = trusted.keys().iter().find(|key| key.kid.as_slice() == by) {
            if !es256::verify(&key.pk, &message, decoded.signature()?) {
                return Err(Code::BadSignature);
            }
            found
                .filter(|listed| listed.role == Role::Biometric)
                .map_or(Canceller::Trusted, |listed| Canceller::Device(SignedBy { device: listed.device, role: listed.role }))
        } else if let Some(recovery) = trusted.recovery().filter(|recovery| crate::rotate::recovery_kid(recovery).is_ok_and(|kid| kid.as_slice() == by)) {
            if !ed25519::verify(recovery, &message, decoded.signature()?) {
                return Err(Code::BadSignature);
            }
            Canceller::Recovery
        } else {
            return Err(Code::WrongKeyRole);
        };
        return Ok(VerifiedCancel { target, by, id: decoded.id()? });
    }
    if reset && found.is_none() && by == chain.identity_kid()? {
        if !ed25519::verify(chain.identity(), &message, decoded.signature()?) {
            return Err(Code::BadSignature);
        }
        return Ok(VerifiedCancel { target, by: Canceller::Identity, id: decoded.id()? });
    }
    let key = found.ok_or(Code::UnknownKey)?;
    let (row, need) = if reset { (Row::Reset, KeyNeed::Presence) } else { (Row::Cancel, KeyNeed::Any) };
    check_role(key, row, need)?;
    check_signature(chain, key, &decoded)?;
    Ok(VerifiedCancel { target, by: Canceller::Device(SignedBy { device: key.device, role: key.role }), id: decoded.id()? })
}

/// Rule 98's steps from `unknown_key` on for a statement retiring a web device (rule 258): the signer found by [`Chain::signer_for_retire`],
/// then `wrong_key_role` (a passkey's signature, or a full device's key, signs no retire), `bad_signature`, and `wrong_device` for a `device`
/// that isn't a web entry of the last head or a `by` that isn't the key id of that entry's `background` key.
fn verify_retire(chain: &Chain, decoded: &Decoded, device: [u8; 16], by: &[u8], now: Option<u64>) -> Result<VerifiedCancel> {
    let key = chain.signer_for_retire(by, now).ok_or(Code::UnknownKey)?;
    check_role(key, Row::Retire, KeyNeed::Any)?;
    check_signature(chain, key, decoded)?;
    let listed = chain.last().devices.iter().any(|entry| entry.id == device && entry.web.is_some());
    if !listed || key.device != device || key.role != Role::Background {
        return Err(Code::WrongDevice);
    }
    Ok(VerifiedCancel { target: CancelTarget::Device(device), by: Canceller::Device(SignedBy { device: key.device, role: key.role }), id: decoded.id()? })
}

/// The statement with which a web device retires itself (rule 258), as the body its `background` key signs and the message that key's
/// `WebCrypto` signs: `account`, the newest head `bundle` it verified, its `background` key id `by`, its own `device` id and `at` (its clock).
///
/// # Errors
/// [`Code::InvalidObject`] for a time rule 48 refuses; [`Code::Internal`] only on a builder bug.
pub fn retire_body(account: &[u8; HASH_LEN], bundle: &[u8; HASH_LEN], by: &[u8; HASH_LEN], device: &[u8; 16], at: u64) -> Result<(Vec<u8>, Vec<u8>)> {
    let at = i64::try_from(at).ok().filter(|at| *at <= crate::cbor::MAX_INT).ok_or(Code::InvalidObject)?;
    let members = Map::new()
        .with("account", Value::bytes(account))?
        .with("bundle", Value::bytes(bundle))?
        .with("device", Value::bytes(device))?
        .with("at", Value::Int(at))?;
    let body = crate::make::signed_body(ObjectType::Cancel, &members, by)?;
    // Decoded with a placeholder signature: every member rule is checked, and no signature is.
    decode(ObjectType::Cancel, &crate::make::assemble(ObjectType::Cancel, &body, &[0; es256::SIGNATURE_LEN])?)?;
    let message = hash::signed_input(&body)?;
    Ok((body, message))
}

/// The retire statement from its body and the signature the `background` key's `WebCrypto` made over the message: `s` made low, then
/// checked under that key, which the body must name. Whether the key is the device's is the verifier's check (rule 258).
///
/// # Errors
/// Rule 48's codes for the statement; [`Code::UnknownKey`] for a body naming another key; [`Code::BadSignature`] for a signature that isn't
/// 64 bytes, or doesn't verify under the key.
pub fn retire_statement(body: &[u8], key: &[u8; es256::PUBLIC_LEN], signature: &[u8]) -> Result<Vec<u8>> {
    let statement = crate::pair::session_proof(ObjectType::Cancel, body, key, signature)?;
    if !matches!(CancelTarget::from_map(&decode(ObjectType::Cancel, &statement)?.map)?, CancelTarget::Device(_)) {
        return Err(Code::InvalidObject);
    }
    Ok(statement)
}

/// A receipt presented with an activation request under a routine, task or renewal intent, and the key-release Worker's signing key the
/// verifier's build carries (rule 104, step 4).
#[derive(Debug, Clone, Copy)]
pub struct ReceiptBinding<'a> {
    /// The receipt's bytes.
    pub receipt: &'a [u8],
    /// The Worker's Ed25519 public key.
    pub keyrelease_pk: &'a [u8],
}

/// What a verified activation request tells the backend (rule 104).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VerifiedActivationRequest {
    /// The id of the activation key object.
    pub activation: [u8; HASH_LEN],
    /// When the Durable Object made it.
    pub at: u64,
    /// Its nonce.
    pub nonce: [u8; 16],
}

/// Checks the receipt under which a routine, task or renewal intent binds to an activation: rule 87 up to its signature, then its intent and
/// audience.
fn check_receipt_binding(chain: &Chain, binding: ReceiptBinding<'_>, intent_id: &[u8; HASH_LEN], activation: &[u8; HASH_LEN]) -> Result<()> {
    let key = ed25519::PublicKey::parse(binding.keyrelease_pk)?;
    let decoded = decode(ObjectType::Receipt, binding.receipt)?;
    let map = &decoded.map;
    if array_of::<HASH_LEN>(map, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    if bytes_of(map, "by")? != key_id(KeyAlg::Named("ed25519"), binding.keyrelease_pk)? {
        return Err(Code::UnknownKey);
    }
    if !key.verify(&hash::signed_input(&decoded.body)?, decoded.signature()?) {
        return Err(Code::BadSignature);
    }
    if array_of::<HASH_LEN>(map, "intent")? != *intent_id {
        return Err(Code::WrongIntent);
    }
    if array_of::<HASH_LEN>(map, "aud")? != *activation {
        return Err(Code::WrongAudience);
    }
    Ok(())
}

/// Checks a service request made under an intent (rule 104): the activation key object it carries, then for a session or sub-intent its
/// `aud`, or for a routine, task or renewal intent the receipt that binds it, then the activation request itself. The intent is only decoded:
/// the backend verified it first, in the reader role.
///
/// # Errors
/// Rule 104's codes, in its order.
pub fn verify_activation_request(
    chain: &Chain,
    intent: &[u8],
    activation: &[u8],
    request_proof: &[u8],
    request: &[u8],
    receipt: Option<ReceiptBinding<'_>>,
) -> Result<VerifiedActivationRequest> {
    let intent_decoded = decode(ObjectType::Intent, intent)?;
    let intent_body = Intent::from_decoded(&intent_decoded)?;
    let intent_id = intent_decoded.id()?;
    let activation_key = ActivationKey::from_decoded(&decode(ObjectType::ActivationKey, activation)?)?;
    let sign = ed25519::PublicKey::parse(&activation_key.sign)?;
    let activation_id = hash::object_id(activation)?;
    if intent_body.kind.names_activation() {
        if intent_body.aud != Some(activation_id) {
            return Err(Code::WrongAudience);
        }
    } else {
        check_receipt_binding(chain, receipt.ok_or(Code::WrongAudience)?, &intent_id, &activation_id)?;
    }
    let decoded = decode(ObjectType::ActivationRequest, request_proof)?;
    let map = &decoded.map;
    if array_of::<HASH_LEN>(map, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    if array_of::<HASH_LEN>(map, "intent")? != intent_id {
        return Err(Code::WrongIntent);
    }
    if bytes_of(map, "by")? != key_id(KeyAlg::Named("ed25519"), &activation_key.sign)? {
        return Err(Code::UnknownKey);
    }
    if !sign.verify(&hash::signed_input(&decoded.body)?, decoded.signature()?) {
        return Err(Code::BadSignature);
    }
    if bytes_of(map, "request")? != request {
        return Err(Code::WrongRequest);
    }
    Ok(VerifiedActivationRequest { activation: activation_id, at: u64_of(map, "at")?, nonce: array_of(map, "nonce")? })
}

/// The role a verifier plays when it checks an intent (rule 70, step 10).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IntentRole<'a> {
    /// The Durable Object taking intent keys, for the activation whose key object has this id.
    Activation(&'a [u8; HASH_LEN]),
    /// The key-release Worker, and the Durable Object asking it to redeem.
    Background,
    /// The backend.
    Reader,
}

/// A verified intent: what rule 70 tells the verifier, and the intent's body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedIntent {
    /// The intent's id.
    pub id: [u8; HASH_LEN],
    /// The device and role that signed it.
    pub signed: SignedBy,
    /// For a renewal, the id of the intent it renews: its root.
    pub renews: Option<[u8; HASH_LEN]>,
    /// The intent's body.
    pub body: Intent,
}

impl VerifiedIntent {
    /// The intent's root: itself, or for a renewal, the intent it renews (backend API spec, Terms).
    pub fn root(&self) -> [u8; HASH_LEN] {
        self.renews.unwrap_or(self.id)
    }
}

/// The scopes an intent a web entry's key signs may name (rule 253): never `vault`, which is never released to the server (rule 119).
const WEB_INTENT_SCOPES: [&str; 5] = ["connectors", "conversation", "core", "files", "profile"];

/// Rule 70's steps 1 to 8, with rule 250's steps after its step 4 and rule 253's after its step 5.
pub(crate) fn verify_intent_object(chain: &Chain, intent: &[u8], now: u64, taken: Taken) -> Result<(Intent, [u8; HASH_LEN], SignedBy)> {
    let (body, id, signed) = signed_intent(chain, intent, now, taken)?;
    if now >= body.exp {
        return Err(Code::Expired);
    }
    Ok((body, id, signed))
}

/// Rule 70's steps 1 to 7, with rule 250's steps after its step 4 and rule 253's after its step 5: all but the intent's end, which a mailbox
/// item's check sets apart (rule 289).
pub(crate) fn signed_intent(chain: &Chain, intent: &[u8], now: u64, taken: Taken) -> Result<(Intent, [u8; HASH_LEN], SignedBy)> {
    let decoded = decode(ObjectType::Intent, intent)?;
    let body = Intent::from_decoded(&decoded)?;
    let need = if body.needs_presence() { KeyNeed::Presence } else { KeyNeed::Any };
    let key = find_signer(chain, &decoded, Row::of_intent(&body), need, Some(now), taken)?;
    if key.is_web() && body.scopes.iter().any(|entry| !WEB_INTENT_SCOPES.contains(&entry.scope.as_str())) {
        return Err(Code::ScopeNotGranted);
    }
    check_signature(chain, key, &decoded)?;
    let signed = SignedBy { device: key.device, role: key.role };
    if now.saturating_add(SKEW) < body.nbf {
        return Err(Code::NotYetValid);
    }
    Ok((body, decoded.id()?, signed))
}

/// The cancel record a routine or task intent answers to, as a cancel statement names it: a routine's id never matches a task's.
fn work_record(body: &Intent) -> Option<CancelTarget> {
    body.routine.clone().map(CancelTarget::Routine).or_else(|| body.task.clone().map(CancelTarget::Task))
}

/// The scope names a list names, each once.
fn scope_names(scopes: &[ScopeEpoch]) -> Vec<&str> {
    let mut names: Vec<&str> = scopes.iter().map(|entry| entry.scope.as_str()).collect();
    names.dedup();
    names
}

/// Checks a renewal against the intent it renews (rule 70, step 9), giving that intent's body and id.
fn check_renewal(chain: &Chain, body: &Intent, renewer: [u8; 16], parent: Option<&[u8]>, now: u64) -> Result<(Intent, [u8; HASH_LEN])> {
    let parent = parent.ok_or(Code::WrongParent)?;
    // The intent renewed is the verifier's own record, checked when it took it (rule 250): which cannot say that a passkey's device and the
    // renewing key's are one, so that is checked here, for a renewing key of another web entry (rule 71): a full device renews it.
    let (parent_body, parent_id, by) = verify_intent_object(chain, parent, now, Taken::Kept).map_err(|_| Code::WrongParent)?;
    if by.role == Role::Passkey && by.device != renewer && chain.last().devices.iter().any(|device| device.id == renewer && device.web.is_some()) {
        return Err(Code::WrongDevice);
    }
    let highest = |scope: &str| parent_body.scopes.iter().filter(|entry| entry.scope == scope).map(|entry| entry.epoch).max().unwrap_or(0);
    let broken = !parent_body.kind.renewable()
        || body.parent != Some(parent_id)
        || scope_names(&body.scopes) != scope_names(&parent_body.scopes)
        || body.scopes.iter().any(|entry| entry.epoch < highest(&entry.scope))
        || body.exp > parent_body.exp;
    if broken {
        return Err(Code::WrongParent);
    }
    Ok((parent_body, parent_id))
}

/// Checks an intent (rule 70) against the chain, the verifier's clock `now`, the role it plays, for a renewal the intent it renews, the
/// cancel records it keeps, and where it took the intent from (rule 250).
///
/// # Errors
/// Rule 70's codes, in its order.
pub fn verify_intent(
    chain: &Chain,
    intent: &[u8],
    now: u64,
    role: IntentRole<'_>,
    parent: Option<&[u8]>,
    cancelled: &[CancelTarget],
    taken: Taken,
) -> Result<VerifiedIntent> {
    verify_intent_once(chain, intent, now, role, parent, cancelled, taken, &[])
}

/// [`verify_intent`] for the home runtime, which also passes the one-turn intents it has used (rule 277): a one-turn intent among them is
/// `already_used`, at the place a cancel record is checked (rule 70's last step).
///
/// # Errors
/// Rule 70's codes, in its order, then `already_used`.
#[expect(clippy::too_many_arguments, reason = "rule 70's inputs, each named in the spec, and the one-turn intents used (rule 277)")]
pub fn verify_intent_once(
    chain: &Chain,
    intent: &[u8],
    now: u64,
    role: IntentRole<'_>,
    parent: Option<&[u8]>,
    cancelled: &[CancelTarget],
    taken: Taken,
    used: &[[u8; HASH_LEN]],
) -> Result<VerifiedIntent> {
    let (body, id, signed) = verify_intent_object(chain, intent, now, taken)?;
    let (renews, work) = if body.kind == IntentKind::Renewal {
        let (parent_body, parent_id) = check_renewal(chain, &body, signed.device, parent, now)?;
        (Some(parent_id), work_record(&parent_body))
    } else {
        (None, work_record(&body))
    };
    let named = body.kind.names_activation();
    let wrong_audience = match role {
        IntentRole::Activation(activation) => !named || body.aud.as_ref() != Some(activation),
        IntentRole::Background => named,
        IntentRole::Reader => false,
    };
    if wrong_audience {
        return Err(Code::WrongAudience);
    }
    let stoppable = matches!(role, IntentRole::Background | IntentRole::Reader) && !named;
    let records = [Some(CancelTarget::Intent(id)), renews.map(CancelTarget::Intent), work];
    if stoppable && records.iter().flatten().any(|record| cancelled.contains(record)) {
        return Err(Code::Cancelled);
    }
    if body.one_turn && used.contains(&id) {
        return Err(Code::AlreadyUsed);
    }
    Ok(VerifiedIntent { id, signed, renews, body })
}

/// The context of an envelope this spec defines: `{"use": use, name: bytes}` (rules 74, 83 and 84).
pub(crate) fn context(use_: &str, name: &str, id: &[u8]) -> Result<Map> {
    Map::new().with("use", Value::text(use_))?.with(name, Value::bytes(id))
}

/// Whether a scope epoch is older than its scope's rotation epoch (rule 339): its secret, from the ARK a rotation replaced, is no longer
/// taken or released.
fn rotated(chain: &Chain, scope: &ScopeEpoch) -> bool {
    chain.rotation_epoch(&scope.scope).is_some_and(|rotation| scope.epoch < rotation)
}

/// Rules 74, 83 and 86's checks of released keys: the scope-keys object, then a scope epoch `named` doesn't hold, `scope_not_granted`, then a
/// secret whose recipient isn't the last head's entry for its scope epoch, or an epoch that head doesn't list or whose KEM isn't implemented,
/// `key_mismatch`.
pub(crate) fn released_keys(chain: &Chain, plaintext: &[u8], named: &[ScopeEpoch]) -> Result<Vec<ScopeKey>> {
    let keys = decode_scope_keys(plaintext)?;
    if keys.iter().any(|key| !named.contains(&key.scope)) {
        return Err(Code::ScopeNotGranted);
    }
    for key in &keys {
        check_listed_key(chain.epoch_entry(&key.scope.scope, key.scope.epoch).ok_or(Code::KeyMismatch)?, key)?;
    }
    Ok(keys)
}

/// Rule 74's `key_mismatch` for one released key against the entry the last head lists for its scope epoch: an X25519 entry whose public
/// key is the key's recipient.
fn check_listed_key(entry: &EpochEntry, key: &ScopeKey) -> Result<()> {
    if entry.kem != KEM_X25519 {
        return Err(Code::KeyMismatch);
    }
    let recipient = Recipient::derive(KEM_X25519.into(), key.secret.expose())?;
    if *recipient.kid() == key_id(KeyAlg::Kem(KEM_X25519), &entry.pk)? { Ok(()) } else { Err(Code::KeyMismatch) }
}

/// Opens intent keys (rule 74): the intent verified for this activation, then the envelope to the activation with the context naming the
/// intent, then the keys it releases.
///
/// # Errors
/// The codes of rules 70, 41 and 74, in that order.
pub fn open_intent_keys(chain: &Chain, intent: &[u8], now: u64, activation: &Activation, sealed: &[u8]) -> Result<(VerifiedIntent, Vec<ScopeKey>)> {
    open_intent_keys_once(chain, intent, now, activation, sealed, &[])
}

/// [`open_intent_keys`] for the home runtime, with the one-turn intents it has used (rule 277): one among them opens nothing.
///
/// # Errors
/// The codes of rules 70 (with `already_used`), 41 and 74, in that order.
pub fn open_intent_keys_once(
    chain: &Chain,
    intent: &[u8],
    now: u64,
    activation: &Activation,
    sealed: &[u8],
    used: &[[u8; HASH_LEN]],
) -> Result<(VerifiedIntent, Vec<ScopeKey>)> {
    let verified = verify_intent_once(chain, intent, now, IntentRole::Activation(activation.id()), None, &[], Taken::Unproved, used)?;
    let ctx = context("intent-keys", "intent", &verified.id)?;
    let opened = envelope::open_with(activation.recipient(), KEM_X25519.into(), &ctx, Authentication::Optional, sealed)?;
    let keys = released_keys(chain, &opened.plaintext, &verified.body.scopes)?;
    // Rule 74's last step: no secret of an epoch older than its scope's rotation epoch is taken as intent keys (rule 339).
    if keys.iter().any(|key| rotated(chain, &key.scope)) {
        return Err(Code::RotatedEpoch);
    }
    Ok((verified, keys))
}

/// Opens a deposit (rule 83) with the key-release Worker's recipient secret: the intent verified in the background role, with its parent,
/// the Worker's cancel records and the request it came in (rule 250), then the envelope, then the keys.
///
/// # Errors
/// The codes of rules 70, 41 and 83, in that order.
#[expect(clippy::too_many_arguments, reason = "rule 83's inputs, each named in the spec, and where the deposit came from (rule 250)")]
pub fn open_deposit(
    chain: &Chain,
    intent: &[u8],
    parent: Option<&[u8]>,
    cancelled: &[CancelTarget],
    now: u64,
    keyrelease_secret: &[u8],
    deposit: &[u8],
    taken: Taken,
) -> Result<(VerifiedIntent, Vec<ScopeKey>)> {
    let verified = verify_intent(chain, intent, now, IntentRole::Background, parent, cancelled, taken)?;
    if verified.body.kind == IntentKind::Hands {
        return Err(Code::WrongAudience);
    }
    let ctx = context("deposit", "intent", &verified.id)?;
    let opened = envelope::open(keyrelease_secret, KEM_X25519.into(), &ctx, Authentication::Optional, deposit)?;
    let keys = released_keys(chain, &opened.plaintext, &verified.body.scopes)?;
    Ok((verified, keys))
}

/// Redeems a deposit (rule 83), before each release: the intent checked again in the background role against `chain`, the newest the
/// Worker fetched, with its parent and the Worker's cancel records; then the envelope; then the deposit's keys, of which only those whose
/// scope epoch the chain's last head still lists are given. An epoch dropped since the deposit was made is left out, never released again;
/// one still listed with another key is `key_mismatch`.
///
/// # Errors
/// The codes of rules 70, 41 and 83, in that order.
pub fn redeem_deposit(
    chain: &Chain,
    intent: &[u8],
    parent: Option<&[u8]>,
    cancelled: &[CancelTarget],
    now: u64,
    keyrelease_secret: &[u8],
    deposit: &[u8],
) -> Result<(VerifiedIntent, Vec<ScopeKey>)> {
    // The deposit is the Worker's own record, taken from a device's request and checked then (rule 250).
    let verified = verify_intent(chain, intent, now, IntentRole::Background, parent, cancelled, Taken::Kept)?;
    if verified.body.kind == IntentKind::Hands {
        return Err(Code::WrongAudience);
    }
    let ctx = context("deposit", "intent", &verified.id)?;
    let opened = envelope::open(keyrelease_secret, KEM_X25519.into(), &ctx, Authentication::Optional, deposit)?;
    let keys = decode_scope_keys(&opened.plaintext)?;
    if keys.iter().any(|key| !verified.body.scopes.contains(&key.scope)) {
        return Err(Code::ScopeNotGranted);
    }
    let mut listed = Vec::with_capacity(keys.len());
    for key in keys {
        // A key of an epoch older than its scope's rotation epoch is left out too, whatever its secret (rules 83 and 339).
        if let Some(entry) = chain.epoch_entry(&key.scope.scope, key.scope.epoch).filter(|_| !rotated(chain, &key.scope)) {
            check_listed_key(entry, &key)?;
            listed.push(key);
        }
    }
    Ok((verified, listed))
}

/// What a verified receipt is (rule 87).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VerifiedReceipt {
    /// Its id.
    pub id: [u8; HASH_LEN],
    /// Its place in the account's chain of receipts.
    pub seq: u64,
}

/// Checks a receipt (rule 87) with the key-release Worker's signing key the build carries, the account, and the receipt before it.
///
/// # Errors
/// Rule 87's codes, in its order.
pub fn verify_receipt(keyrelease_pk: &[u8], account: &[u8], receipt: &[u8], previous: Option<VerifiedReceipt>) -> Result<VerifiedReceipt> {
    let key = ed25519::PublicKey::parse(keyrelease_pk)?;
    let decoded = decode(ObjectType::Receipt, receipt)?;
    let map = &decoded.map;
    if bytes_of(map, "account")? != account {
        return Err(Code::WrongAccount);
    }
    if bytes_of(map, "by")? != key_id(KeyAlg::Named("ed25519"), keyrelease_pk)? {
        return Err(Code::UnknownKey);
    }
    if !key.verify(&hash::signed_input(&decoded.body)?, decoded.signature()?) {
        return Err(Code::BadSignature);
    }
    let seq = u64_of(map, "seq")?;
    let in_place = match previous {
        None => seq == 1,
        Some(previous) => previous.seq.checked_add(1) == Some(seq) && map.get("prev").and_then(Value::as_bytes) == Some(previous.id.as_slice()),
    };
    if !in_place {
        return Err(Code::ChainBroken);
    }
    Ok(VerifiedReceipt { id: decoded.id()?, seq })
}

/// Opens a release (rule 86): the Worker's key, the receipt and the intent decoded, the receipt checked against the chain, the key, this
/// activation and the intent, its scope epochs against the intent's, then the envelope with the context naming the receipt, then the keys
/// against the receipt's scope epochs.
///
/// # Errors
/// Rule 86's codes, in its order.
pub fn open_release(chain: &Chain, keyrelease_pk: &[u8], receipt: &[u8], intent: &[u8], activation: &Activation, release: &[u8]) -> Result<Vec<ScopeKey>> {
    let key = ed25519::PublicKey::parse(keyrelease_pk)?;
    let decoded = decode(ObjectType::Receipt, receipt)?;
    let intent_decoded = decode(ObjectType::Intent, intent)?;
    let intent_body = Intent::from_decoded(&intent_decoded)?;
    let map = &decoded.map;
    if array_of::<HASH_LEN>(map, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    if bytes_of(map, "by")? != key_id(KeyAlg::Named("ed25519"), keyrelease_pk)? {
        return Err(Code::UnknownKey);
    }
    if !key.verify(&hash::signed_input(&decoded.body)?, decoded.signature()?) {
        return Err(Code::BadSignature);
    }
    if array_of::<HASH_LEN>(map, "aud")? != *activation.id() {
        return Err(Code::WrongAudience);
    }
    if array_of::<HASH_LEN>(map, "intent")? != intent_decoded.id()? {
        return Err(Code::WrongIntent);
    }
    let released = crate::check::scope_list(map.get("scopes")).map_err(|_| Code::Internal)?;
    if released.iter().any(|entry| !intent_body.scopes.contains(entry)) {
        return Err(Code::ScopeNotGranted);
    }
    let ctx = context("release", "receipt", &decoded.id()?)?;
    let opened = envelope::open_with(activation.recipient(), KEM_X25519.into(), &ctx, Authentication::Optional, release)?;
    released_keys(chain, &opened.plaintext, &released)
}

/// What a verified approval tells the command handler (rule 78).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VerifiedApproval {
    /// The approval's id.
    pub id: [u8; HASH_LEN],
    /// The device and presence key that signed it.
    pub signed: SignedBy,
    /// How many times the action may run under it.
    pub count: u64,
}

/// The command an approval is checked for (rule 78): the action's kind and connection, and the run the handler is in.
#[derive(Debug, Clone, Copy)]
pub struct Command<'a> {
    /// The action's kind.
    pub kind: &'a str,
    /// The connected account or site it acts through.
    pub connection: &'a str,
    /// The handler's run.
    pub run: &'a str,
}

/// Whether the device that signed an approval asks the person with its key (rules 155 and 294): a device the chain's last head lists as `soft` or
/// `dev` keeps its keys in software, where the check of the person is the app's and never the key's (rules 244 and 245), so it is `wrong_device`.
///
/// # Errors
/// [`Code::WrongDevice`] for a `soft` or `dev` device, or one the last head doesn't list.
pub fn person_checked(chain: &Chain, signed: &SignedBy) -> Result<()> {
    let listed = chain.last().devices.iter().any(|entry| entry.id == signed.device && !entry.soft && !entry.dev);
    if listed { Ok(()) } else { Err(Code::WrongDevice) }
}

/// Checks an approval (rule 78) against the chain, the action object the handler holds, the command it runs, its clock, how many times it
/// has used the approval, when its storage began (`since`, which a production handler always passes), and where it took the approval from
/// (rule 250). An approval marked `!acting` is refused here: only `crate::host::verify_host_approval` takes one (rule 243).
///
/// # Errors
/// Rule 78's codes, in its order.
#[expect(clippy::too_many_arguments, reason = "rule 78's inputs, each named in the spec, and where the approval came from (rule 250)")]
pub fn verify_approval(
    chain: &Chain,
    approval: &[u8],
    action: &[u8],
    command: Command<'_>,
    now: u64,
    used: u64,
    since: Option<u64>,
    taken: Taken,
) -> Result<VerifiedApproval> {
    approval_checks(chain, approval, action, command, now, used, since, Acting::Refused, taken)
}

/// Whether an approval is checked by rule 78 alone, which refuses one marked `!acting` (its step 4), or by rule 243, which takes the mark
/// and checks it after rule 78's steps against the host the action names and the device the host's proof named.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Acting<'a> {
    /// Rule 78 itself, and the checks built on it: `wrong_action` for a marked approval.
    Refused,
    /// Rule 243: the host's id and its device.
    Host(&'a str, [u8; 16]),
}

/// Rule 78's steps, in its order, then rule 243's when `acting` names a host.
#[expect(clippy::too_many_arguments, reason = "rule 78's inputs, each named in the spec, and the host rule 243 checks against")]
pub(crate) fn approval_checks(
    chain: &Chain,
    approval: &[u8],
    action: &[u8],
    command: Command<'_>,
    now: u64,
    used: u64,
    since: Option<u64>,
    acting: Acting<'_>,
    taken: Taken,
) -> Result<VerifiedApproval> {
    let decoded = decode(ObjectType::Approval, approval)?;
    let action_decoded = decode(ObjectType::Action, action)?;
    let action_map = &action_decoded.map;
    if array_of::<HASH_LEN>(action_map, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    // An approval signed on the device that acts (rule 243, from 1.42) is the Ask's yes, which the host's own screen took: its background key
    // signs it as well as a presence key. Every other approval (rule 78) still needs a presence key.
    let need = if matches!(acting, Acting::Host(..)) { KeyNeed::Any } else { KeyNeed::Presence };
    let (signed, _) = signed_by_device(chain, &decoded, Row::Approval, need, Some(now), taken)?;
    let map = &decoded.map;
    let (nbf, exp) = (u64_of(map, "nbf")?, u64_of(map, "exp")?);
    if now.saturating_add(SKEW) < nbf {
        return Err(Code::NotYetValid);
    }
    if now >= exp {
        return Err(Code::Expired);
    }
    let action_id = hash::object_id(action)?;
    if array_of::<HASH_LEN>(map, "action")? != action_id
        || text_of(action_map, "kind")? != command.kind
        || text_of(action_map, "connection")? != command.connection
        || (acting == Acting::Refused && crate::host::is_acting(map))
    {
        return Err(Code::WrongAction);
    }
    if text_of(action_map, "run")? != command.run {
        return Err(Code::WrongRun);
    }
    let count = u64::try_from(int_of(map, "count")?).map_err(|_| Code::Internal)?;
    if used >= count || since.is_some_and(|since| nbf < since.saturating_add(SKEW)) {
        return Err(Code::ApprovalUsedUp);
    }
    if let Acting::Host(host, device) = acting {
        if !crate::host::is_host_action(action_map) || count != 1 {
            return Err(Code::WrongAction);
        }
        if crate::host::acting_host(map) != Some(host) {
            return Err(Code::WrongHost);
        }
        if signed.device != device {
            return Err(Code::WrongDevice);
        }
    }
    Ok(VerifiedApproval { id: decoded.id()?, signed, count })
}

/// Opens an ARK wrap (rule 90) with the recovery entropy: authenticated, with the context naming the chain's account, then the ARK object,
/// whose identity public key must be the chain's.
///
/// # Errors
/// The codes of rules 41 (authentication required) and 48, then [`Code::KeyMismatch`].
pub fn unwrap_ark(chain: &Chain, entropy: &[u8], wrap: &[u8]) -> Result<Ark> {
    let ctx = Map::new().with("use", Value::text("ark-wrap"))?.with("account", Value::bytes(chain.account()))?.with("method", Value::text("recovery"))?;
    let secret = recovery_secret(entropy)?;
    let opened = envelope::open(secret.expose(), KEM_X25519.into(), &ctx, Authentication::Required, wrap)?;
    let ark = Ark::from_secret(decode_ark(&opened.plaintext)?);
    if ark.identity()?.public()? != *chain.identity() {
        return Err(Code::KeyMismatch);
    }
    Ok(ark)
}

/// Checks an extension's hands proof (rule 202) under its hands intent, as [`verify_companion`] checks a companion proof under a web intent:
/// the intent as rule 70 checks one in the background role, with the verifier's clock and cancel records, then the proof against the chain,
/// the grant, its session key and the activation's key object id, and the admission's challenge, which is not optional: a hands proof is checked
/// only at an admission, and one without a challenge would replay to the same activation for as long as the grant lasts.
///
/// # Errors
/// Rule 202's codes, in its order: rule 70's for the intent, `wrong_audience` for one that isn't a hands intent, rule 48's for the proof,
/// `wrong_account`, `wrong_intent`, `unknown_key`, `bad_signature`, `wrong_audience`, `wrong_challenge`.
pub fn verify_hands(
    chain: &Chain,
    intent: &[u8],
    now: u64,
    cancelled: &[CancelTarget],
    proof: &[u8],
    activation: &[u8],
    challenge: &[u8],
) -> Result<VerifiedIntent> {
    let verified = verify_intent(chain, intent, now, IntentRole::Background, None, cancelled, Taken::Unproved)?;
    let (IntentKind::Hands, Some(browser)) = (verified.body.kind, verified.body.browser) else {
        return Err(Code::WrongAudience);
    };
    check_proof(chain, ObjectType::HandsProof, &verified, &browser, proof, activation, Some(challenge))?;
    Ok(verified)
}

/// How far ahead of the device's clock an extension's signed fill key may end: a day (rule 206).
pub const HOST_KEY_MOST_AHEAD: u64 = 86_400_000;

/// Checks an extension's signed fill key (rule 206) as the device that will seal a login to it: the hands intent it names, as rule 70 checks one
/// in the reader role, with the device's own chain, clock and cancel records; then the signed key against the chain, the grant, its session key,
/// the request's run and the clock. It gives the fill key to seal to and the verified grant.
///
/// # Errors
/// Rule 206's codes, in its order: rule 70's for the intent, `wrong_audience` for one that isn't a hands intent, rule 48's for the signed key,
/// `wrong_account`, `wrong_intent`, `unknown_key`, `bad_signature`, `wrong_run`, `expired`, `invalid_object`.
pub fn verify_host_fill_key(
    chain: &Chain,
    intent: &[u8],
    now: u64,
    cancelled: &[CancelTarget],
    host_key: &[u8],
    run: &str,
) -> Result<(fill::HostKey, VerifiedIntent)> {
    let verified = verify_intent(chain, intent, now, IntentRole::Reader, None, cancelled, Taken::Unproved)?;
    let (IntentKind::Hands, Some(browser)) = (verified.body.kind, verified.body.browser) else {
        return Err(Code::WrongAudience);
    };
    let decoded = decode(ObjectType::HostFillKey, host_key)?;
    let map = &decoded.map;
    if array_of::<HASH_LEN>(map, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    if array_of::<HASH_LEN>(map, "grant")? != verified.id {
        return Err(Code::WrongIntent);
    }
    if bytes_of(map, "by")? != key_id(KeyAlg::Named("es256"), &browser)? {
        return Err(Code::UnknownKey);
    }
    if !es256::verify(&browser, &hash::signed_input(&decoded.body)?, decoded.signature()?) {
        return Err(Code::BadSignature);
    }
    if text_of(map, "run")? != run {
        return Err(Code::WrongRun);
    }
    let exp = u64_of(map, "exp")?;
    if now >= exp {
        return Err(Code::Expired);
    }
    if exp > verified.body.exp || exp > now.saturating_add(HOST_KEY_MOST_AHEAD) {
        return Err(Code::InvalidObject);
    }
    Ok((fill::host_key_parts(&decoded, exp)?, verified))
}

/// A session-key proof's checks, the same for a companion and a hands proof (rules 118 and 202), steps 2 to 8.
fn check_proof(
    chain: &Chain,
    kind: ObjectType,
    verified: &VerifiedIntent,
    browser: &[u8; es256::PUBLIC_LEN],
    proof: &[u8],
    activation: &[u8],
    challenge: Option<&[u8]>,
) -> Result<()> {
    let decoded = decode(kind, proof)?;
    let map = &decoded.map;
    if array_of::<HASH_LEN>(map, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    if array_of::<HASH_LEN>(map, "grant")? != verified.id {
        return Err(Code::WrongIntent);
    }
    if bytes_of(map, "by")? != key_id(KeyAlg::Named("es256"), browser)? {
        return Err(Code::UnknownKey);
    }
    if !es256::verify(browser, &hash::signed_input(&decoded.body)?, decoded.signature()?) {
        return Err(Code::BadSignature);
    }
    if bytes_of(map, "aud")? != activation {
        return Err(Code::WrongAudience);
    }
    if challenge.is_some_and(|challenge| bytes_of(map, "challenge").is_ok_and(|held| held != challenge)) {
        return Err(Code::WrongChallenge);
    }
    Ok(())
}

/// Checks a browser's companion proof (rule 118) under its web intent: the intent as rule 70 checks one in the background role, with the
/// verifier's clock and cancel records, then the proof against the chain, the grant, its session key and the activation's key object id,
/// and, on a connection, the connection's challenge. It gives the verified grant.
///
/// # Errors
/// Rule 118's codes, in its order: rule 70's for the intent, `wrong_audience` for one that isn't a web intent, rule 48's for the proof,
/// `wrong_account`, `wrong_intent`, `unknown_key`, `bad_signature`, `wrong_audience`, `wrong_challenge`.
pub fn verify_companion(
    chain: &Chain,
    intent: &[u8],
    now: u64,
    cancelled: &[CancelTarget],
    proof: &[u8],
    activation: &[u8],
    challenge: Option<&[u8]>,
) -> Result<VerifiedIntent> {
    let verified = verify_intent(chain, intent, now, IntentRole::Background, None, cancelled, Taken::Unproved)?;
    let (IntentKind::Web, Some(browser)) = (verified.body.kind, verified.body.browser) else {
        return Err(Code::WrongAudience);
    };
    check_proof(chain, ObjectType::Companion, &verified, &browser, proof, activation, challenge)?;
    Ok(verified)
}
