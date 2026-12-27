//! Decoding every object of the crypto objects spec as rule 48 says, in its order: the size limit, the CBOR profile, a signed object's two
//! members, `v`, `type`, the KEM, the members of the type's table, and critical extensions. What passes comes out typed, for the verifiers.

use alloc::string::String;
use alloc::vec::Vec;

use zeroize::Zeroize;

use crate::cbor::{self, MAX_INT, Map, Value, Window};
use crate::check::{
    Lines, MAX_U32, PEERS_SCOPE, ROUTINE_PREFIX, ScopeEpoch, array_of, bytes_of, check_ext, encoded_len, handles, has_critical_extension, int_of, invalid,
    is_bundle_scope, is_bytes, is_bytes_in, is_host_text, is_id, is_int, is_name, is_origin_text, is_record_id, is_routine_id, is_text, is_time, is_vault_text,
    item_texts, item_texts_up_to, members, optional_array_of, origin_list, scope_list, scope_list_from, scope_order_key, strictly_increasing, text_of, u32_of,
    u64_of,
};
use crate::error::{Code, Result};
use crate::es256;
use crate::hash::{self, HASH_LEN, KeyAlg, Tag, key_id};
use crate::kem::KEM_X25519;
use crate::secret::Secret;

/// The longest an envelope's header may be (rule 33).
pub const HEADER_LIMIT: usize = 4096;
/// The length of an envelope's `wrap`: the file key and payload hash, 64 bytes, and HPKE's 16-byte tag.
pub const WRAP_LEN: usize = 80;
/// The length of a ChaCha20-Poly1305 tag, which every chunk of a payload ends with.
pub const CHUNK_TAG_LEN: usize = 16;
/// A full sealed chunk: 65536 bytes of plaintext and its tag (rule 39).
pub const SEALED_CHUNK: usize = 65_536 + CHUNK_TAG_LEN;
/// The longest a fill may be (rule 49).
pub const FILL_LIMIT: usize = 12_288;
/// A fill's encoding is padded to a multiple of this many bytes (rule 126).
pub const FILL_PAD_TO: usize = 1024;
/// The longest a fill seal may be (rule 49): a header of at most 4096 bytes and a fill and its tag.
pub const FILL_SEAL_LIMIT: usize = 16_400;
/// How much longer than its type's limit a passkey-signed object may be (rule 248), for its `authenticatorData` and `clientDataJSON`.
pub const PASSKEY_EXTRA: usize = 2048;
/// The head of a map of four members, which a passkey-signed object begins with and a plain signed object never does (rules 48 and 248).
const FOUR_MEMBER_MAP: u8 = 0xa4;

/// The object types of rule 48, and the backend API spec's Unlock Log entry body, which it decodes the same way.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ObjectType {
    /// An envelope: its header and payload (rules 33 and 34).
    Envelope,
    /// An activation key object (rule 43).
    ActivationKey,
    /// A scope-keys object (rule 44).
    ScopeKeys,
    /// An ARK object (rule 45).
    Ark,
    /// An action object (rules 75 and 76).
    Action,
    /// A bundle head (rule 55).
    Bundle,
    /// A connection proof (rule 51).
    Connection,
    /// An intent (rule 67).
    Intent,
    /// An approval (rule 77).
    Approval,
    /// A receipt (rule 85).
    Receipt,
    /// A request proof (rule 94).
    RequestProof,
    /// An activation request (rule 103).
    ActivationRequest,
    /// A cancel statement (rule 97).
    Cancel,
    /// An Unlock Log entry's body (the backend API spec's rule 75).
    UnlockLogEntry,
    /// A device-change statement (rule 114).
    DeviceChange,
    /// A pairing box (rule 108).
    PairBox,
    /// A joiner's offer (rule 109).
    PairOffer,
    /// An approver's transfer (rule 111).
    PairTransfer,
    /// A browser's companion proof (rule 117).
    Companion,
    /// An extension's hands proof (rule 201).
    HandsProof,
    /// A vault item (rule 122).
    VaultItem,
    /// A login's pod copy, which your Sylo's Durable Object fills from while every device is away (rule 299).
    PodLogin,
    /// The browser box filler's one-time key (rule 125).
    FillKey,
    /// A fill, which a fill seal holds (rule 126).
    Fill,
    /// An extension's signed fill key (rule 205).
    HostFillKey,
    /// A voice consent (rule 164).
    VoiceConsent,
    /// A Transcendence envelope (rule 166).
    Transcendence,
    /// A full device's offer to watch a task in the person's own browser (the crypto objects spec, rule 207).
    ViewOffer,
    /// The browser extension's answer to a view offer (the crypto objects spec, rule 209).
    ViewReply,
    /// Allowances, which a routine holds (rule 216).
    Allowances,
    /// A connection's pre-approval (rule 220).
    Preapproval,
    /// A renewal of a pre-approval (rule 221).
    PreapprovalRenewal,
    /// The Hub's signed head, which names the index a build or a Sylo reads (the hub spec, rule 4).
    HubHead,
    /// A device host's proof that it runs on a device the bundle lists (rule 238).
    HostProof,
    /// A web device's join proof, which its passkey signs (rule 254).
    WebJoin,
    /// A web device's unlock statement, which its passkey signs and which names the unlock key the key page made for it (rule 295).
    WebUnlock,
    /// A web device's resume proof: the unlock key's signature over one connection's challenge (rule 296).
    WebResume,
    /// A home statement: a presence key's signature on one change of where the Sylo lives (rule 266).
    HomeStatement,
    /// A home ticket: the home device's background key vouching for the home runtime's activation (rule 268).
    HomeTicket,
    /// A tunnel proof, with which the home runtime opens its tunnel to the relay (rule 270).
    TunnelProof,
    /// A channel proof: who opened a home channel, said inside it (rule 273).
    ChannelProof,
    /// A move statement, which starts a move between the cloud and a computer (rule 278).
    HomeMove,
    /// A home receipt: a home's release, signed by the home device's background key (rule 280).
    HomeReceipt,
    /// A package's manifest (rule 283).
    HomeManifest,
    /// A presence-signed opening of the Locked folder for one request (rule 305).
    LockOpen,
    /// A presence-signed move of items into the Locked folder (rule 305).
    LockPut,
    /// A presence-signed set, change or removal of the Locked folder's password at the key-release Worker (rule 305).
    LockPw,
    /// A Remote grant: a full device's yes or no to a person's computers serving Remote (the crypto objects spec, rule 308).
    RemoteGrant,
    /// A trust statement: a trusted signer's signature on one head (rule 332).
    Trust,
    /// A rotate statement: a trust statement made for a rotation head (rule 332).
    Rotate,
    /// A peer card: one `peers` epoch's two public keys, signed by the account's identity key (rule 346).
    PeerCard,
    /// A peer item: one signed object from one account to another, which a peer-item envelope holds (rule 351).
    PeerItem,
    /// A contact pin: what a full device signs once it has checked a contact's line and card (rule 349).
    ContactPin,
    /// A line statement: a trusted signer's word on the account's identity and who may hand it on (rule 356).
    PeerLine,
    /// A server proof (crypto objects spec, rule 363).
    ServerProof,
    /// A talk card: the public keys of a person's chats, signed by the account's identity key (rule 375).
    TalkCard,
    /// A chat's key set: the secret its messages are sealed under, sealed to each of its people (rule 378).
    ChatKeys,
    /// A chat's message, as its sender signed it (rule 379).
    ChatMessage,
    /// A sender's taking back of one of their messages (rule 380).
    ChatRemoval,
    /// An entry of a chat's log: a person's talk card, with the statements of their line that lead to it (rule 381).
    ChatCard,
    /// What a sender signs in an alert for one receiver (rule 382).
    ChatAlert,
    /// An entry of a group's log that says who is in it, who is an admin, and the hashes of its names (rule 384).
    ChatMember,
}

impl ObjectType {
    /// Every type, for callers that take one by name.
    pub const ALL: [Self; 62] = [
        Self::Envelope,
        Self::ActivationKey,
        Self::ScopeKeys,
        Self::Ark,
        Self::Action,
        Self::Bundle,
        Self::Connection,
        Self::Intent,
        Self::Approval,
        Self::Receipt,
        Self::RequestProof,
        Self::ActivationRequest,
        Self::Cancel,
        Self::UnlockLogEntry,
        Self::DeviceChange,
        Self::PairBox,
        Self::PairOffer,
        Self::PairTransfer,
        Self::Companion,
        Self::HandsProof,
        Self::VaultItem,
        Self::PodLogin,
        Self::FillKey,
        Self::Fill,
        Self::HostFillKey,
        Self::VoiceConsent,
        Self::Transcendence,
        Self::ViewOffer,
        Self::ViewReply,
        Self::Allowances,
        Self::Preapproval,
        Self::PreapprovalRenewal,
        Self::HubHead,
        Self::HostProof,
        Self::WebJoin,
        Self::WebUnlock,
        Self::WebResume,
        Self::HomeStatement,
        Self::HomeTicket,
        Self::TunnelProof,
        Self::ChannelProof,
        Self::HomeMove,
        Self::HomeReceipt,
        Self::HomeManifest,
        Self::LockOpen,
        Self::LockPut,
        Self::LockPw,
        Self::RemoteGrant,
        Self::Trust,
        Self::Rotate,
        Self::PeerCard,
        Self::PeerItem,
        Self::ContactPin,
        Self::PeerLine,
        Self::ServerProof,
        Self::TalkCard,
        Self::ChatKeys,
        Self::ChatMessage,
        Self::ChatRemoval,
        Self::ChatCard,
        Self::ChatAlert,
        Self::ChatMember,
    ];

    /// The type's name, which its `type` member holds.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Envelope => "envelope",
            Self::ActivationKey => "activation-key",
            Self::ScopeKeys => "scope-keys",
            Self::Ark => "ark",
            Self::Action => "action",
            Self::Bundle => "bundle",
            Self::Connection => "connection",
            Self::Intent => "intent",
            Self::Approval => "approval",
            Self::Receipt => "receipt",
            Self::RequestProof => "request-proof",
            Self::ActivationRequest => "activation-request",
            Self::Cancel => "cancel",
            Self::UnlockLogEntry => "unlock-log-entry",
            Self::DeviceChange => "device-change",
            Self::PairBox => "pair-box",
            Self::PairOffer => "pair-offer",
            Self::PairTransfer => "pair-transfer",
            Self::Companion => "companion",
            Self::HandsProof => "hands",
            Self::VaultItem => "vault-item",
            Self::PodLogin => "pod-login",
            Self::FillKey => "fill-key",
            Self::Fill => "fill",
            Self::HostFillKey => "host-fill-key",
            Self::VoiceConsent => "voice-consent",
            Self::Transcendence => "transcendence",
            Self::ViewOffer => "view-offer",
            Self::ViewReply => "view-reply",
            Self::Allowances => "allowances",
            Self::Preapproval => "preapproval",
            Self::PreapprovalRenewal => "preapproval-renewal",
            Self::HubHead => "hub-head",
            Self::HostProof => "host-proof",
            Self::WebJoin => "web-join",
            Self::WebUnlock => "web-unlock",
            Self::WebResume => "web-resume",
            Self::HomeStatement => "home",
            Self::HomeTicket => "home-ticket",
            Self::TunnelProof => "tunnel-proof",
            Self::ChannelProof => "channel-proof",
            Self::HomeMove => "home-move",
            Self::HomeReceipt => "home-receipt",
            Self::HomeManifest => "home-manifest",
            Self::LockOpen => "lock-open",
            Self::LockPut => "lock-put",
            Self::LockPw => "lock-pw",
            Self::RemoteGrant => "remote-grant",
            Self::Trust => "trust",
            Self::Rotate => "rotate",
            Self::PeerCard => "peer-card",
            Self::PeerItem => "peer-item",
            Self::ContactPin => "contact-pin",
            Self::PeerLine => "peer-line",
            Self::ServerProof => "server-proof",
            Self::TalkCard => "talk-card",
            Self::ChatKeys => "chat-keys",
            Self::ChatMessage => "chat-message",
            Self::ChatRemoval => "chat-removal",
            Self::ChatCard => "chat-card",
            Self::ChatAlert => "chat-alert",
            Self::ChatMember => "chat-member",
        }
    }

    /// The type named `name`.
    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.name() == name)
    }

    /// The limit on the whole input (rule 49; an envelope's is its header's, rule 33; an Unlock Log entry body's, the backend API spec's 75).
    pub const fn limit(self) -> usize {
        match self {
            Self::Envelope
            | Self::ScopeKeys
            | Self::Intent
            | Self::Receipt
            | Self::PairOffer
            | Self::Transcendence
            | Self::Allowances
            | Self::HomeTicket
            | Self::HomeReceipt
            | Self::PeerCard
            | Self::ServerProof => 4096,
            Self::ActivationKey
            | Self::Connection
            | Self::Approval
            | Self::RequestProof
            | Self::ActivationRequest
            | Self::Cancel
            | Self::DeviceChange
            | Self::Companion
            | Self::HandsProof
            | Self::FillKey
            | Self::HostFillKey
            | Self::VoiceConsent
            | Self::Preapproval
            | Self::PreapprovalRenewal
            | Self::HubHead
            | Self::HostProof
            | Self::WebJoin
            | Self::WebUnlock
            | Self::HomeStatement
            | Self::TunnelProof
            | Self::ChannelProof
            | Self::HomeMove
            | Self::LockOpen
            | Self::LockPut
            | Self::LockPw
            | Self::RemoteGrant
            | Self::Trust
            | Self::Rotate
            | Self::ContactPin
            | Self::PeerLine
            | Self::TalkCard => 2048,
            Self::ViewOffer | Self::ViewReply | Self::WebResume | Self::ChatRemoval => 1024,
            Self::VaultItem | Self::HomeManifest => 65_536,
            Self::ChatKeys => crate::chat::SET_LIMIT,
            Self::ChatMessage => crate::chat::MESSAGE_LIMIT,
            Self::ChatCard | Self::ChatMember => crate::chat_log::ENTRY_LIMIT,
            Self::ChatAlert => crate::alert::ALERT_LEN,
            Self::PodLogin => crate::pod::LIMIT,
            Self::Fill => FILL_LIMIT,
            // So that a sealed item is at most 65536 bytes (rule 351).
            Self::PeerItem => crate::peers::ITEM_LIMIT,
            // A box's larger limit, a transfer's; one opened for the offer step is held to 8192 first (rule 108).
            Self::PairBox => 2_105_344,
            Self::PairTransfer => 2_101_248,
            Self::Ark => 256,
            Self::Action => 262_144,
            Self::Bundle => 2_097_152,
            Self::UnlockLogEntry => 32_768,
        }
    }

    /// Whether the type is a signed object (rule 46).
    pub const fn is_signed(self) -> bool {
        matches!(
            self,
            Self::Bundle
                | Self::Connection
                | Self::Intent
                | Self::Approval
                | Self::Receipt
                | Self::RequestProof
                | Self::ActivationRequest
                | Self::Cancel
                | Self::DeviceChange
                | Self::Companion
                | Self::HandsProof
                | Self::HostFillKey
                | Self::VoiceConsent
                | Self::Transcendence
                | Self::ViewOffer
                | Self::ViewReply
                | Self::Preapproval
                | Self::PreapprovalRenewal
                | Self::HubHead
                | Self::HostProof
                | Self::WebJoin
                | Self::WebUnlock
                | Self::WebResume
                | Self::HomeStatement
                | Self::HomeTicket
                | Self::TunnelProof
                | Self::ChannelProof
                | Self::HomeMove
                | Self::HomeReceipt
                | Self::HomeManifest
                | Self::LockOpen
                | Self::LockPut
                | Self::LockPw
                | Self::RemoteGrant
                | Self::Trust
                | Self::Rotate
                | Self::PeerCard
                | Self::PeerItem
                | Self::ContactPin
                | Self::PeerLine
                | Self::ServerProof
                | Self::TalkCard
        ) || self.is_chat()
    }

    /// Whether the type's body names its signer's key id as `by`. A bundle head, a peer card, a talk card and a peer item don't: the
    /// identity key or a peer signing key signs them, and their verifier knows which (rules 55, 346, 375 and 351). Nor does a line statement,
    /// which shows its signer's public key as `key` (rule 356). Nor does a server proof, signed by the `identity` it carries (rule 363). A
    /// chat's objects name the talk card whose key signs them (rules 378 to 382).
    pub const fn names_signer(self) -> bool {
        self.is_signed()
            && !self.is_chat()
            && !matches!(self, Self::Bundle | Self::PeerCard | Self::PeerItem | Self::PeerLine | Self::ServerProof | Self::TalkCard)
    }

    /// Whether the type is one a person's talk key signs in a chat (rules 378 to 382).
    const fn is_chat(self) -> bool {
        matches!(self, Self::ChatKeys | Self::ChatMessage | Self::ChatRemoval | Self::ChatCard | Self::ChatAlert | Self::ChatMember)
    }

    /// Whether a passkey may sign the type (rule 248): the types of rule 32's `passkey` column, the join proof and the unlock statement.
    pub const fn passkey_signs(self) -> bool {
        matches!(
            self,
            Self::Intent
                | Self::Approval
                | Self::VoiceConsent
                | Self::Transcendence
                | Self::Preapproval
                | Self::PreapprovalRenewal
                | Self::WebJoin
                | Self::WebUnlock
                | Self::LockOpen
                | Self::LockPut
        )
    }

    const fn has_kem(self) -> bool {
        matches!(self, Self::Envelope | Self::ActivationKey | Self::FillKey | Self::HostFillKey)
    }
}

/// An object that passed rule 48: its map (a signed object's body), and for a signed object its body's bytes, its signature and its id; for an
/// envelope, where its payload starts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Decoded {
    /// The object's map: a signed object's body, an envelope's header.
    pub map: Map,
    /// A signed object's body, as signed; the whole input for any other.
    pub body: Vec<u8>,
    /// A signed object's signature.
    pub sig: Option<[u8; 64]>,
    /// A passkey-signed object's assertion (rule 248), over which its `sig` is made.
    pub assertion: Option<Assertion>,
    /// An envelope's header length, where its payload begins.
    pub header_len: usize,
}

/// What a passkey-signed object carries beside its body and signature (rule 248): the `WebAuthn` assertion's `authenticatorData` and
/// `clientDataJSON`, as the browser gave them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Assertion {
    /// `authenticatorData`, 37 to 1024 bytes.
    pub ad: Vec<u8>,
    /// `clientDataJSON`, 1 to 1024 bytes.
    pub cd: Vec<u8>,
}

impl Drop for Decoded {
    fn drop(&mut self) {
        self.body.zeroize();
    }
}

impl Decoded {
    /// The object's id (rule 11): its body's for a signed object, its whole encoding for any other (for an envelope, the caller passes the
    /// envelope's bytes, payload included, to [`hash::object_id`] itself).
    ///
    /// # Errors
    /// [`Code::Internal`] only on a body too long to encode, which no decoded one is.
    pub fn id(&self) -> Result<[u8; HASH_LEN]> {
        hash::object_id(&self.body)
    }

    /// A signed object's signature, as rule 46 makes it over the body.
    ///
    /// # Errors
    /// [`Code::BadSignature`] for a passkey-signed object, whose signature is over its assertion and which only [`crate::passkey`] checks
    /// (rule 249), so every check under an ES256 key refuses one at its signature step; [`Code::Internal`] for an object that isn't signed.
    pub fn signature(&self) -> Result<&[u8; 64]> {
        if self.assertion.is_some() {
            return Err(Code::BadSignature);
        }
        self.sig.as_ref().ok_or(Code::Internal)
    }
}

/// Decodes `data` as an object of type `kind`, refusing with the first code of rule 48 that applies.
///
/// # Errors
/// The codes of rule 48: `too_large`, `malformed`, `non_canonical`, `invalid_object` (a signed object's two members), `unsupported_version`,
/// `wrong_type`, `unknown_kem`, `invalid_object`, `unknown_critical_extension`.
pub fn decode(kind: ObjectType, data: &[u8]) -> Result<Decoded> {
    decode_within(kind, data, kind.limit())
}

/// [`decode`] with another limit than the type's: a group's key set, whose limit is its own (rule 386), decoded by a caller that knows the chat
/// is a group.
pub(crate) fn decode_within(kind: ObjectType, data: &[u8], limit: usize) -> Result<Decoded> {
    if kind == ObjectType::Envelope {
        let (header, header_len) = envelope_header(data, data.len())?;
        let payload_len = data.len().checked_sub(header_len).ok_or(Code::Internal)?;
        check_body(&header, kind, |map| check_envelope(map, payload_len))?;
        return Ok(Decoded { map: header, body: data.to_vec(), sig: None, assertion: None, header_len });
    }
    let passkey_head = kind.passkey_signs() && data.first() == Some(&FOUR_MEMBER_MAP);
    if data.len() > limit.saturating_add(if passkey_head { PASSKEY_EXTRA } else { 0 }) {
        return Err(Code::TooLarge);
    }
    let outer = as_map(cbor::decode_prefix(data, data.len(), Window::Whole).and_then(whole(data.len()))?)?;
    if !kind.is_signed() {
        // A fill's padding is a rule on its encoding's length (rule 126), which the input is, byte for byte, once it decoded canonically.
        let length = data.len();
        check_body(&outer, kind, |map| {
            if kind == ObjectType::Fill {
                check_fill(map, length)
            } else if kind == ObjectType::PodLogin {
                crate::pod::check_pod_login(map, length)
            } else {
                rules(kind)(map)
            }
        })?;
        return Ok(Decoded { map: outer, body: data.to_vec(), sig: None, assertion: None, header_len: 0 });
    }
    let assertion = if kind.passkey_signs() && members(&outer, &["body", "sig", "ad", "cd"], &[]).is_ok() {
        let ad = outer.get("ad").and_then(Value::as_bytes).filter(|ad| (37..=1024).contains(&ad.len())).ok_or(Code::InvalidObject)?;
        let cd = outer.get("cd").and_then(Value::as_bytes).filter(|cd| (1..=1024).contains(&cd.len())).ok_or(Code::InvalidObject)?;
        Some(Assertion { ad: ad.to_vec(), cd: cd.to_vec() })
    } else {
        members(&outer, &["body", "sig"], &[])?;
        None
    };
    let body_bytes = outer.get("body").and_then(Value::as_bytes).ok_or(Code::InvalidObject)?;
    let sig: [u8; 64] = outer.get("sig").and_then(Value::as_bytes).and_then(|sig| sig.try_into().ok()).ok_or(Code::InvalidObject)?;
    // The extra bytes of a passkey-signed object are room for `ad` and `cd` only: its body and signature fit the type's limit as a plain object.
    if let Some(assertion) = &assertion
        && plain_len(data.len(), assertion)? > limit
    {
        return Err(Code::TooLarge);
    }
    let body = as_map(cbor::decode_prefix(body_bytes, body_bytes.len(), Window::Whole).and_then(whole(body_bytes.len()))?)?;
    check_body(&body, kind, rules(kind))?;
    Ok(Decoded { map: body, body: body_bytes.to_vec(), sig: Some(sig), assertion, header_len: 0 })
}

/// The length of a passkey-signed object of `len` bytes as the plain object of its `body` and `sig` (rule 48, step 3): without its `ad` and `cd`
/// members, the map's head being one byte either way.
fn plain_len(len: usize, assertion: &Assertion) -> Result<usize> {
    let member = |name: &str, value: &[u8]| -> Result<usize> {
        let key = cbor::encode(&Value::Text(name.into()))?.len();
        cbor::encode(&Value::Bytes(value.to_vec()))?.len().checked_add(key).ok_or(Code::Internal)
    };
    len.checked_sub(member("ad", &assertion.ad)?).and_then(|rest| rest.checked_sub(member("cd", &assertion.cd).ok()?)).ok_or(Code::Internal)
}

/// Rule 48 on an envelope's header from its first bytes and its whole length, for an envelope too large to pass whole: rule 33 reads a header
/// from the first 4096 bytes and rule 39's framing needs only the payload's length, so the verdict is [`decode`]'s on the whole envelope. It
/// gives the header and its length.
///
/// # Errors
/// As [`decode`] for the whole envelope; [`Code::Internal`] when `prefix` is longer than `length`, or shorter than the envelope's first 4096
/// bytes (all of a shorter one).
pub fn decode_envelope_header(prefix: &[u8], length: usize) -> Result<(Map, usize)> {
    if prefix.len() > length || prefix.len() < length.min(HEADER_LIMIT) {
        return Err(Code::Internal);
    }
    let (header, header_len) = envelope_header(prefix, length)?;
    let payload_len = length.checked_sub(header_len).ok_or(Code::Internal)?;
    check_body(&header, ObjectType::Envelope, |map| check_envelope(map, payload_len))?;
    Ok((header, header_len))
}

/// An envelope's header, read from its first 4096 bytes as rule 33 says, and how long it is: `data` holds at least those bytes of an envelope
/// of `length` bytes, or all of a shorter one.
fn envelope_header(data: &[u8], length: usize) -> Result<(Map, usize)> {
    let (end, window) = if length > HEADER_LIMIT { (HEADER_LIMIT, Window::Cut) } else { (length, Window::Whole) };
    let (value, used, canonical) = cbor::decode_prefix(data, end, window)?;
    Ok((as_map((value, canonical))?, used))
}

/// Refuses bytes after a value that should fill its input (rule 6).
fn whole(len: usize) -> impl Fn((Value, usize, bool)) -> Result<(Value, bool)> {
    move |(value, used, canonical)| if used == len { Ok((value, canonical)) } else { Err(Code::Malformed) }
}

/// A decoded value that must be a map, then canonical (rule 48, step 2).
fn as_map((mut value, canonical): (Value, bool)) -> Result<Map> {
    let Value::Map(map) = &mut value else {
        return Err(Code::Malformed);
    };
    if canonical { Ok(core::mem::take(map)) } else { Err(Code::NonCanonical) }
}

/// Steps 4 to 8 of rule 48 on a decoded map.
fn check_body(map: &Map, kind: ObjectType, rules: impl FnOnce(&Map) -> Result<()>) -> Result<()> {
    if !is_int(map.get("v"), 1, 1) {
        return Err(Code::UnsupportedVersion);
    }
    if map.get("type").and_then(Value::as_text) != Some(kind.name()) {
        return Err(Code::WrongType);
    }
    if kind.has_kem() && is_int(map.get("kem"), 1, 65_535) && !is_int(map.get("kem"), KEM_X25519.into(), KEM_X25519.into()) {
        return Err(Code::UnknownKem);
    }
    rules(map)?;
    let known: &[&str] = if kind == ObjectType::Action {
        &[crate::card::EXTENSION, crate::host::OP_EXTENSION]
    } else if kind == ObjectType::Approval {
        &[crate::host::ACTING_EXTENSION]
    } else if kind == ObjectType::PairOffer {
        &[crate::pair::HANDS_EXTENSION, crate::server::SERVER_EXTENSION]
    } else if kind == ObjectType::Intent {
        &[LASTING_EXTENSION, crate::home::ONE_TURN_EXTENSION, crate::home::ITEM_EXTENSION, LOOK_EXTENSION, CHECK_IN_EXTENSION]
    } else if kind == ObjectType::Bundle {
        &[crate::home::HOME_EXTENSION, crate::rotate::ROTATE_EXTENSION, crate::server::SERVER_EXTENSION]
    } else {
        &[]
    };
    if has_critical_extension(map, known) {
        return Err(Code::UnknownCriticalExtension);
    }
    Ok(())
}

fn rules(kind: ObjectType) -> fn(&Map) -> Result<()> {
    match kind {
        ObjectType::Envelope => |_| Err(Code::Internal),
        ObjectType::ActivationKey => check_activation_key,
        ObjectType::ScopeKeys => check_scope_keys,
        ObjectType::Ark => check_ark,
        ObjectType::Action => check_action,
        ObjectType::Bundle => check_bundle,
        ObjectType::Connection => check_connection,
        ObjectType::Intent => check_intent,
        ObjectType::Approval => check_approval,
        ObjectType::Receipt => check_receipt,
        ObjectType::RequestProof => check_request_proof,
        ObjectType::ActivationRequest => check_activation_request,
        ObjectType::Cancel => check_cancel,
        ObjectType::UnlockLogEntry => check_unlock_log_entry,
        ObjectType::DeviceChange => check_device_change,
        ObjectType::PairBox => check_pair_box,
        ObjectType::PairOffer => check_pair_offer,
        ObjectType::PairTransfer => check_pair_transfer,
        ObjectType::Companion => check_companion,
        ObjectType::HandsProof => check_hands_proof,
        ObjectType::VaultItem => check_vault_item,
        ObjectType::FillKey => check_fill_key,
        ObjectType::HostFillKey => check_host_fill_key,
        ObjectType::VoiceConsent => crate::call::check_voice_consent,
        ObjectType::Transcendence => crate::call::check_transcendence,
        ObjectType::ViewOffer => crate::view::check_view_offer,
        ObjectType::ViewReply => crate::view::check_view_reply,
        ObjectType::Allowances => crate::routine::check_allowances,
        ObjectType::Preapproval => crate::preapproval::check_preapproval,
        ObjectType::PreapprovalRenewal => crate::preapproval::check_renewal,
        ObjectType::HubHead => crate::hub::check_head,
        ObjectType::HostProof => crate::host::check_host_proof,
        ObjectType::RemoteGrant => crate::remote::check_grant,
        ObjectType::Trust | ObjectType::Rotate => crate::rotate::check_statement,
        ObjectType::PeerCard => crate::peers::check_card,
        ObjectType::PeerItem => crate::peers::check_item,
        ObjectType::ContactPin => crate::peers::check_pin,
        ObjectType::PeerLine => crate::line::check_statement,
        ObjectType::ServerProof => crate::server::check_proof,
        ObjectType::TalkCard => crate::talk::check_card,
        ObjectType::ChatKeys => crate::chat::check_set,
        ObjectType::ChatMessage => crate::chat_message::check_message,
        ObjectType::ChatRemoval => crate::chat_message::check_removal,
        ObjectType::ChatCard => crate::chat_log::check_entry,
        ObjectType::ChatAlert => crate::alert::check_statement,
        ObjectType::ChatMember => crate::group::check_member,
        ObjectType::WebJoin => check_web_join,
        ObjectType::WebUnlock => check_web_unlock,
        ObjectType::WebResume => check_web_resume,
        ObjectType::HomeStatement => crate::home::check_statement,
        ObjectType::HomeTicket => crate::home::check_ticket,
        ObjectType::TunnelProof => crate::home::check_tunnel_proof,
        ObjectType::ChannelProof => crate::home::check_channel_proof,
        ObjectType::HomeMove => crate::home::check_move,
        ObjectType::HomeReceipt => crate::home::check_receipt,
        ObjectType::HomeManifest => crate::home::package::check_manifest,
        ObjectType::LockOpen => crate::lock::check_open,
        ObjectType::LockPut => crate::lock::check_put,
        ObjectType::LockPw => crate::lock::check_pw,
        // A fill and a pod copy are checked with their encodings' length, in `decode`.
        ObjectType::Fill | ObjectType::PodLogin => |_| Err(Code::Internal),
    }
}

fn check_kem_member(map: &Map) -> Result<()> {
    invalid(is_int(map.get("kem"), 1, 65_535))
}

/// A context (rule 35): a map of 1 to 16 members whose keys are names and whose values are integers from 0 to 2^53 - 1, text of 1 to 256 code
/// points or bytes of 1 to 1024, at most 1536 bytes encoded, with a `use` that is a name.
///
/// # Errors
/// [`Code::InvalidObject`] for anything else.
pub fn check_context(ctx: Option<&Value>) -> Result<()> {
    let map = ctx.and_then(Value::as_map).ok_or(Code::InvalidObject)?;
    invalid((1..=16).contains(&map.len()))?;
    for (key, value) in map.iter() {
        invalid(crate::check::is_name_text(key))?;
        let value = Some(value);
        invalid(is_int(value, 0, MAX_INT) || is_text(value, 1, 256) || is_bytes_in(value, 1, 1024))?;
    }
    invalid(encoded_len(&Value::Map(map.clone()))? <= 1536)?;
    invalid(is_name(map.get("use")))
}

fn check_envelope(header: &Map, payload_len: usize) -> Result<()> {
    members(header, &["v", "type", "kem", "kid", "enc", "wrap", "ctx"], &["auth", "ext"])?;
    check_kem_member(header)?;
    invalid(is_bytes(header.get("kid"), HASH_LEN))?;
    invalid(is_bytes(header.get("enc"), 32))?;
    invalid(is_bytes(header.get("wrap"), WRAP_LEN))?;
    check_context(header.get("ctx"))?;
    invalid(header.get("auth").is_none_or(|auth| auth.as_bool() == Some(true)))?;
    check_ext(header)?;
    invalid(payload_framing_valid(payload_len))
}

/// Rule 39: cut into pieces of 65552 bytes, a payload's last piece holds at least 16 bytes, and more than 16 when there is more than one. A
/// payload of whole pieces ends in a full last piece, which is valid however many pieces there are.
pub fn payload_framing_valid(payload_len: usize) -> bool {
    if payload_len < CHUNK_TAG_LEN {
        return false;
    }
    let full = payload_len.checked_div(SEALED_CHUNK).unwrap_or(0);
    let rest = payload_len.checked_rem(SEALED_CHUNK).unwrap_or(0);
    match (full, rest) {
        (_, 0) => true,
        (0, last) => last >= CHUNK_TAG_LEN,
        (_, last) => last > CHUNK_TAG_LEN,
    }
}

fn check_activation_key(map: &Map) -> Result<()> {
    members(map, &["v", "type", "kem", "pk", "sign"], &["ext"])?;
    check_kem_member(map)?;
    invalid(is_bytes(map.get("pk"), 32) && is_bytes(map.get("sign"), 32))?;
    check_ext(map)
}

fn check_scope_keys(map: &Map) -> Result<()> {
    members(map, &["v", "type", "keys"], &["ext"])?;
    let keys = map.get("keys").and_then(Value::as_array).ok_or(Code::InvalidObject)?;
    invalid((1..=32).contains(&keys.len()))?;
    let mut order = Vec::with_capacity(keys.len());
    for entry in keys {
        let entry = entry.as_map().ok_or(Code::InvalidObject)?;
        members(entry, &["scope", "epoch", "secret"], &[])?;
        let scope = entry.get("scope").and_then(Value::as_text).filter(|scope| crate::check::is_scope_text(scope)).ok_or(Code::InvalidObject)?;
        invalid(is_int(entry.get("epoch"), 1, MAX_U32) && is_bytes(entry.get("secret"), 32))?;
        order.push(scope_order_key(scope, int_of(entry, "epoch")?));
    }
    invalid(strictly_increasing(&order))?;
    check_ext(map)
}

fn check_ark(map: &Map) -> Result<()> {
    members(map, &["v", "type", "ark"], &["ext"])?;
    invalid(is_bytes(map.get("ark"), 32))?;
    check_ext(map)
}

/// The key roles this version knows (rule 58) for a key of the algorithm `es256`; a key with another role signs nothing it accepts.
pub const KNOWN_ROLES: [&str; 3] = ["background", "biometric", "passcode"];

/// A web device's passkey (rules 246 and 247): its role and algorithm, known only in a web entry.
pub const PASSKEY_ROLE: &str = "passkey";
/// The algorithm of a web device's passkey (rule 247).
pub const WEBAUTHN_ES256: &str = "webauthn-es256";
/// The most web entries a head lists (rule 246).
pub const MAX_WEB_ENTRIES: usize = 4;
/// The members that make a device entry a web entry (rule 246): all three or none.
const WEB_MEMBERS: [&str; 3] = ["web", "until", "recipient"];

/// Checks a device entry (rules 57 to 59, and 246 for a web entry), adding its key ids to `kids`, a web entry's recipient's among them.
/// Answers whether it is a web entry.
fn check_device(device: &Value, kids: &mut Vec<[u8; HASH_LEN]>) -> Result<bool> {
    let device = device.as_map().ok_or(Code::InvalidObject)?;
    members(device, &["id", "keys"], &["dev", "soft", "web", "until", "recipient"])?;
    invalid(is_bytes(device.get("id"), 16))?;
    invalid(device.get("dev").is_none_or(|dev| dev.as_bool() == Some(true)))?;
    // Rule 244: `soft` is only ever `true`, never beside `dev`, and such a device's presence keys are all `passcode` (checked below).
    invalid(device.get("soft").is_none_or(|soft| soft.as_bool() == Some(true)))?;
    let soft = device.contains("soft");
    invalid(!(soft && device.contains("dev")))?;
    // Rule 246: `web`, `until` and `recipient`, all three or none, and then neither `dev` nor `soft`.
    let web_members = WEB_MEMBERS.iter().filter(|name| device.contains(name)).count();
    invalid(web_members == 0 || web_members == WEB_MEMBERS.len())?;
    let web = web_members == WEB_MEMBERS.len();
    if web {
        invalid(!soft && !device.contains("dev"))?;
        invalid(device.get("web").and_then(Value::as_bool) == Some(true))?;
        invalid(is_time(device.get("until")))?;
        let recipient = device.get("recipient").and_then(Value::as_map).ok_or(Code::InvalidObject)?;
        members(recipient, &["kem", "pk"], &[])?;
        invalid(is_int(recipient.get("kem"), KEM_X25519.into(), KEM_X25519.into()) && is_bytes(recipient.get("pk"), 32))?;
        kids.push(key_id(KeyAlg::Kem(KEM_X25519), bytes_of(recipient, "pk")?)?);
    }
    let keys = device.get("keys").and_then(Value::as_array).ok_or(Code::InvalidObject)?;
    invalid((1..=8).contains(&keys.len()))?;
    let mut roles: Vec<&str> = Vec::new();
    let mut pks: Vec<&[u8]> = Vec::new();
    for key in keys {
        let key = key.as_map().ok_or(Code::InvalidObject)?;
        members(key, &["role", "alg", "pk"], &[])?;
        invalid(is_name(key.get("role")) && is_name(key.get("alg")))?;
        invalid(is_bytes_in(key.get("pk"), 1, 2048))?;
        let role = key.get("role").and_then(Value::as_text).ok_or(Code::InvalidObject)?;
        let alg = key.get("alg").and_then(Value::as_text).ok_or(Code::InvalidObject)?;
        let pk = bytes_of(key, "pk")?;
        // A key of role `passkey` or algorithm `webauthn-es256` is known only in a web entry, and only as the two together (rule 246).
        let passkey = role == PASSKEY_ROLE || alg == WEBAUTHN_ES256;
        invalid(!passkey || (web && role == PASSKEY_ROLE && alg == WEBAUTHN_ES256))?;
        if (KNOWN_ROLES.contains(&role) && alg == "es256") || passkey {
            invalid(pk.len() == 65 && pk.first() == Some(&0x04))?;
            roles.push(role);
            pks.push(pk);
        }
        kids.push(key_id(KeyAlg::Named(alg), pk)?);
    }
    let count = |name: &str| roles.iter().filter(|role| **role == name).count();
    if web {
        // Exactly two keys, and no other of any role or algorithm: a `background` and a `passkey`, whose public keys differ (rule 246).
        invalid(keys.len() == 2 && count("background") == 1 && count(PASSKEY_ROLE) == 1)?;
        return invalid(matches!(pks.as_slice(), [first, second] if first != second)).map(|()| true);
    }
    invalid(count("background") == 1)?;
    invalid(count("biometric") <= 1 && count("passcode") <= 1)?;
    invalid(count("biometric").saturating_add(count("passcode")) >= 1)?;
    invalid(!soft || count("biometric") == 0).map(|()| false)
}

fn check_bundle(body: &Map) -> Result<()> {
    let later = !is_int(body.get("seq"), 0, 0);
    let by_place: &[&str] = if later { &["account", "prev"] } else { &["identity"] };
    let mut required = Vec::from(["v", "type", "seq", "at", "devices", "scopes"]);
    required.extend_from_slice(by_place);
    members(body, &required, &["wrap", "ext"])?;
    invalid(is_int(body.get("seq"), 0, MAX_U32))?;
    if later {
        invalid(is_bytes(body.get("account"), 32) && is_bytes(body.get("prev"), 32))?;
    } else {
        invalid(is_bytes(body.get("identity"), 32))?;
    }
    invalid(is_time(body.get("at")))?;
    invalid(body.get("wrap").is_none_or(|wrap| is_bytes(Some(wrap), 32)))?;
    let devices = body.get("devices").and_then(Value::as_array).ok_or(Code::InvalidObject)?;
    invalid((1..=16).contains(&devices.len()))?;
    let mut kids = Vec::new();
    let mut web = 0usize;
    for device in devices {
        if check_device(device, &mut kids)? {
            web = web.saturating_add(1);
        }
    }
    invalid(web <= MAX_WEB_ENTRIES)?;
    let ids: Vec<&[u8]> = devices.iter().filter_map(|device| device.as_map().and_then(|device| device.get("id")).and_then(Value::as_bytes)).collect();
    invalid(strictly_increasing(&ids))?;
    kids.sort_unstable();
    invalid(strictly_increasing(&kids))?;
    let scopes = body.get("scopes").and_then(Value::as_array).ok_or(Code::InvalidObject)?;
    invalid(scopes.len() <= 1024)?;
    let mut order = Vec::with_capacity(scopes.len());
    for entry in scopes {
        let entry = entry.as_map().ok_or(Code::InvalidObject)?;
        members(entry, &["scope", "epoch", "kem", "pk", "from"], &[])?;
        invalid(is_bundle_scope(entry.get("scope")))?;
        invalid(is_int(entry.get("epoch"), 1, MAX_U32))?;
        check_kem_member(entry)?;
        invalid(is_bytes_in(entry.get("pk"), 1, 2048))?;
        invalid(int_of(entry, "kem")? != i64::from(KEM_X25519) || is_bytes(entry.get("pk"), 32))?;
        invalid(is_time(entry.get("from")))?;
        let scope = entry.get("scope").and_then(Value::as_text).ok_or(Code::InvalidObject)?;
        order.push((scope_order_key(scope, int_of(entry, "epoch")?), int_of(entry, "from")?));
    }
    invalid(strictly_increasing(&order.iter().map(|(key, _)| key.clone()).collect::<Vec<_>>()))?;
    // Within one scope, `from` increases strictly with the epoch (rule 61); entries are in scope order, so a scope's entries are adjacent.
    invalid(order.windows(2).all(|pair| matches!(pair, [((a, _), from_a), ((b, _), from_b)] if a != b || from_a < from_b)))?;
    check_ext(body)?;
    crate::link::check_links(body, scopes)?;
    // From version 1.1, `change` holds a device-change statement's bytes, on any head but the genesis (rule 93).
    let change = body.get("ext").and_then(Value::as_map).and_then(|ext| ext.get("change"));
    invalid(change.is_none_or(|change| later && is_bytes_in(Some(change), 1, ObjectType::DeviceChange.limit())))?;
    crate::home::check_head_ext(body, devices)?;
    crate::rotate::check_head_ext(body, devices)?;
    crate::server::check_ext_server(body)
}

fn check_device_change(body: &Map) -> Result<()> {
    let named: Vec<&str> = ["add", "remove"].into_iter().filter(|name| body.contains(name)).collect();
    let [change] = named.as_slice() else {
        return Err(Code::InvalidObject);
    };
    members(body, &["v", "type", "account", "prev", "seq", "by", "at", change], &["ext"])?;
    invalid(["account", "prev", "by"].iter().all(|name| is_bytes(body.get(name), 32)))?;
    invalid(is_int(body.get("seq"), 1, MAX_U32))?;
    invalid(if *change == "add" { is_bytes(body.get("add"), HASH_LEN) } else { is_bytes(body.get("remove"), 16) })?;
    invalid(is_time(body.get("at")))?;
    check_ext(body)
}

fn check_pair_box(map: &Map) -> Result<()> {
    members(map, &["v", "type", "pairing", "step", "sealed"], &["ext"])?;
    invalid(is_bytes(map.get("pairing"), 16))?;
    invalid(matches!(map.get("step").and_then(Value::as_text), Some("offer" | "transfer")))?;
    invalid(map.get("sealed").and_then(Value::as_bytes).is_some())?;
    check_ext(map)
}

/// The kinds of pairing (rule 105), as an offer and a transfer name them.
const PAIR_KINDS: [&str; 2] = ["device", "browser"];

/// A label (rule 109): 1 to 64 code points, no control character (U+0000 to U+001F, U+007F to U+009F) and no line or paragraph separator.
fn is_label(value: Option<&Value>) -> bool {
    let clean = value
        .and_then(Value::as_text)
        .is_some_and(|text| !text.chars().any(|c| matches!(c, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}' | '\u{2028}' | '\u{2029}')));
    clean && is_text(value, 1, 64)
}

/// A session key as an offer or a web intent carries it: 65 bytes from `0x04`, which rule 15 then checks as a key.
fn is_session_key(value: Option<&Value>) -> bool {
    value.and_then(Value::as_bytes).is_some_and(|key| key.len() == es256::PUBLIC_LEN && key.first() == Some(&0x04))
}

fn check_pair_offer(map: &Map) -> Result<()> {
    let kind = map.get("kind").and_then(Value::as_text).filter(|kind| PAIR_KINDS.contains(kind)).ok_or(Code::InvalidObject)?;
    let joining = if kind == "device" { "device" } else { "browser" };
    members(map, &["v", "type", "kind", "label", joining], &["ext", "join"])?;
    invalid(is_label(map.get("label")))?;
    if kind == "device" {
        let mut kids = Vec::new();
        let web = check_device(map.get("device").ok_or(Code::InvalidObject)?, &mut kids)?;
        kids.sort_unstable();
        invalid(strictly_increasing(&kids))?;
        // Rules 110 and 254: a web entry's offer carries `join`, its passkey-signed `web-join` (checked in `open_offer`), and no other offer does.
        invalid(web == map.contains("join"))?;
        invalid(map.get("join").is_none_or(|join| is_bytes_in(Some(join), 1, WEB_JOIN_OFFER_LIMIT)))?;
    } else {
        invalid(is_session_key(map.get("browser")) && !map.contains("join"))?;
    }
    check_ext(map)?;
    // `hands` asks a browser's pairing for a hands grant (rule 109): a boolean `true`, and not for a device.
    let ext = map.get("ext").and_then(Value::as_map);
    let hands = ext.and_then(|ext| ext.get(crate::pair::HANDS_EXTENSION));
    invalid(hands.is_none() || (kind == "browser" && hands.and_then(Value::as_bool) == Some(true)))?;
    // `lasting` says a hands offer's extension accepts a grant that lasts (rule 264): a boolean `true`, only beside `!hands`.
    let lasting = ext.and_then(|ext| ext.get(crate::pair::LASTING_EXTENSION));
    invalid(lasting.is_none() || (hands.is_some() && lasting.and_then(Value::as_bool) == Some(true)))?;
    // `background` says a hands offer's extension accepts a grant the background key signed (rule 112): the same, only beside `!hands`.
    let background = ext.and_then(|ext| ext.get(crate::pair::BACKGROUND_EXTENSION));
    invalid(background.is_none() || (hands.is_some() && background.and_then(Value::as_bool) == Some(true)))?;
    // `!server` names the joiner's server, in an offer of either kind (rule 109).
    crate::server::check_ext_server(map)
}

fn check_pair_transfer(map: &Map) -> Result<()> {
    let kind = map.get("kind").and_then(Value::as_text).filter(|kind| PAIR_KINDS.contains(kind)).ok_or(Code::InvalidObject)?;
    let carried: &[&str] = if kind == "device" { &["head"] } else { &["grant"] };
    let mut required = Vec::from(["v", "type", "kind", "account"]);
    required.extend_from_slice(carried);
    // A browser's transfer carries a `head` too when its grant is a hands intent (rule 111). A device's carries exactly one of `ark` and, for a web
    // entry, `scopes` (rules 111 and 112): which one is right is `open_transfer`'s check against the offer.
    members(map, &required, if kind == "device" { &["ark", "scopes", "ext"] } else { &["head", "ext"] })?;
    invalid(is_bytes(map.get("account"), 32))?;
    if kind == "device" {
        invalid(is_bytes_in(map.get("head"), 1, ObjectType::Bundle.limit()))?;
        invalid(map.contains("ark") != map.contains("scopes"))?;
        invalid(map.get("ark").is_none_or(|ark| is_bytes(Some(ark), 32)))?;
        if let Some(scopes) = map.get("scopes") {
            check_transfer_scopes(scopes)?;
        }
    } else {
        invalid(is_bytes_in(map.get("grant"), 1, ObjectType::Intent.limit()))?;
        invalid(map.get("head").is_none_or(|head| is_bytes_in(Some(head), 1, ObjectType::Bundle.limit())))?;
    }
    check_ext(map)
}

/// A web device's transfer's `scopes` (rule 111): 1 to 256 maps of exactly `scope`, `epoch` and a 32-byte `secret`, in scope order (rule 44) with no
/// pair repeated.
fn check_transfer_scopes(scopes: &Value) -> Result<()> {
    let scopes = scopes.as_array().ok_or(Code::InvalidObject)?;
    invalid((1..=256).contains(&scopes.len()))?;
    let mut order = Vec::with_capacity(scopes.len());
    for entry in scopes {
        let entry = entry.as_map().ok_or(Code::InvalidObject)?;
        members(entry, &["scope", "epoch", "secret"], &[])?;
        invalid(is_bundle_scope(entry.get("scope")) && is_int(entry.get("epoch"), 1, MAX_U32) && is_bytes(entry.get("secret"), 32))?;
        order.push(scope_order_key(entry.get("scope").and_then(Value::as_text).ok_or(Code::InvalidObject)?, int_of(entry, "epoch")?));
    }
    invalid(strictly_increasing(&order))
}

fn check_companion(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "grant", "by", "aud", "challenge"], &["ext"])?;
    invalid(["account", "grant", "by", "aud", "challenge"].iter().all(|name| is_bytes(body.get(name), 32)))?;
    check_ext(body)
}

/// A hands proof (rule 201): a companion proof's members under a type of its own, so neither passes as the other.
fn check_hands_proof(body: &Map) -> Result<()> {
    check_companion(body)
}

/// The kinds of vault item (rule 122), each its record's kind.
pub const VAULT_KINDS: [&str; 6] = ["login", "never-fill", "card", crate::otp::KIND, crate::lock::KIND, crate::talk::KIND];
/// How a login may say it signs in other than with its password (rule 122): a login with no `method` signs in with its password.
pub const SIGN_IN_METHODS: [&str; 3] = ["social", "email", "passkey"];
/// The kinds of fill (rule 126).
pub const FILL_KINDS: [&str; 2] = ["login", "code"];

fn optional_vault_text(map: &Map, name: &str, high: usize, lines: Lines) -> bool {
    map.get(name).is_none_or(|value| is_vault_text(Some(value), high, lines))
}

/// Members a kind adds to those every vault item or fill has: those it requires, then those it may carry.
type KindMembers = (&'static [&'static str], &'static [&'static str]);

fn check_vault_item(map: &Map) -> Result<()> {
    if map.get("kind").and_then(Value::as_text) == Some(crate::card::KIND) {
        crate::card::refuse_code(map)?;
    }
    let kind = map.get("kind").and_then(Value::as_text).filter(|kind| VAULT_KINDS.contains(kind)).ok_or(Code::InvalidObject)?;
    let (extra, optional): KindMembers = match kind {
        "login" => (&["origins"], &["allow", "username", "password", "method", "provider", "title", "note", "ext"]),
        "card" => (&crate::card::REQUIRED, &crate::card::OPTIONAL),
        crate::otp::KIND => (&crate::otp::REQUIRED, &crate::otp::OPTIONAL),
        crate::lock::KIND => (&crate::lock::REQUIRED, &["ext"]),
        crate::talk::KIND => (&crate::talk::REQUIRED, &["ext"]),
        _ => (&["host"], &["ext"]),
    };
    let mut required = Vec::from(["v", "type", "schema", "kind", "account", "item", "version", "at"]);
    required.extend_from_slice(extra);
    members(map, &required, optional)?;
    invalid(is_int(map.get("schema"), 1, 1) && is_bytes(map.get("account"), 32) && is_record_id(map.get("item")))?;
    invalid(is_int(map.get("version"), 1, MAX_INT) && is_time(map.get("at")))?;
    if kind == "login" {
        origin_list(map.get("origins"), 16)?;
        // This version writes no allowance but `site`, and fills only `origins` whatever it says (rule 127).
        invalid(map.get("allow").is_none_or(|allow| allow.as_text() == Some("site")))?;
        invalid(optional_vault_text(map, "username", 1024, Lines::Refused) && optional_vault_text(map, "password", 1024, Lines::Refused))?;
        // Rule 122: a login holds a username, a password or both, and may say how it signs in.
        invalid(map.get("username").is_some() || map.get("password").is_some())?;
        check_sign_in(map)?;
        invalid(optional_vault_text(map, "title", 200, Lines::Refused) && optional_vault_text(map, "note", 10_000, Lines::Allowed))?;
        // Rule 122, from version 1.68: `fills` in a login's `ext`, when present, is `ask` or `own`.
        let fills = map.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(crate::vault_items::FILLS));
        invalid(fills.is_none_or(|fills| fills.as_text().is_some_and(|fills| crate::vault_items::FILLS_VALUES.contains(&fills))))?;
    } else if kind == crate::card::KIND {
        crate::card::check_item(map)?;
    } else if kind == crate::otp::KIND {
        crate::otp::check_item(map)?;
    } else if kind == crate::lock::KIND {
        crate::lock::check_item(map)?;
    } else if kind == crate::talk::KIND {
        crate::talk::check_item(map)?;
    } else {
        invalid(map.get("host").and_then(Value::as_text).is_some_and(is_host_text))?;
    }
    check_ext(map)
}

/// How a login signs in (rule 122): `method` one of those it names, and `provider` (text of 1 to 40 code points) only for `social`.
fn check_sign_in(map: &Map) -> Result<()> {
    let method = map.get("method").map(|method| method.as_text().filter(|method| SIGN_IN_METHODS.contains(method)));
    invalid(method.is_none_or(|method| method.is_some()))?;
    invalid(
        map.get("provider").is_none()
            || (map.get("method").and_then(Value::as_text) == Some("social") && is_vault_text(map.get("provider"), 40, Lines::Refused)),
    )
}

fn check_fill_key(map: &Map) -> Result<()> {
    members(map, &["v", "type", "kem", "pk", "run", "start"], &["ext"])?;
    check_kem_member(map)?;
    invalid(is_bytes(map.get("pk"), 32) && is_id(map.get("run")) && is_record_id(map.get("start")))?;
    check_ext(map)
}

/// An extension's signed fill key (rule 205): a fill key's `kem`, `pk`, `run` and `start`, the account, the hands grant and the session key that
/// signs it, and until when it stands.
fn check_host_fill_key(map: &Map) -> Result<()> {
    members(map, &["v", "type", "account", "grant", "by", "kem", "pk", "run", "start", "exp"], &["ext"])?;
    check_kem_member(map)?;
    invalid(["account", "grant", "by", "pk"].iter().all(|name| is_bytes(map.get(name), 32)))?;
    invalid(is_id(map.get("run")) && is_record_id(map.get("start")) && is_time(map.get("exp")))?;
    check_ext(map)
}

/// A fill (rule 126), whose encoding is `length` bytes long.
fn check_fill(map: &Map, length: usize) -> Result<()> {
    let kind = map.get("kind").and_then(Value::as_text).filter(|kind| FILL_KINDS.contains(kind)).ok_or(Code::InvalidObject)?;
    let (extra, optional): KindMembers = if kind == "login" { (&[], &["username", "password", "item", "ext"]) } else { (&["code"], &["ext"]) };
    let mut required = Vec::from(["v", "type", "key", "fill", "kind", "origins", "top", "exp", "pad"]);
    required.extend_from_slice(extra);
    members(map, &required, optional)?;
    invalid(is_bytes(map.get("key"), HASH_LEN) && is_bytes(map.get("fill"), 16))?;
    origin_list(map.get("origins"), 8)?;
    invalid(map.get("top").and_then(Value::as_text).is_some_and(is_origin_text) && is_time(map.get("exp")))?;
    if kind == "login" {
        invalid(optional_vault_text(map, "username", 1024, Lines::Refused) && optional_vault_text(map, "password", 1024, Lines::Refused))?;
        // A login fill holds the username, the password or both (rule 126): what the login had.
        invalid(map.get("username").is_some() || map.get("password").is_some())?;
        invalid(map.get("item").is_none_or(|item| is_record_id(Some(item))))?;
    } else {
        invalid(is_vault_text(map.get("code"), 64, Lines::Refused))?;
    }
    invalid(map.get("pad").and_then(Value::as_bytes).is_some_and(|pad| pad.iter().all(|byte| *byte == 0)))?;
    check_ext(map)?;
    invalid(length.checked_rem(FILL_PAD_TO) == Some(0))
}

fn check_connection(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "by", "aud", "challenge"], &["ext"])?;
    invalid(["account", "bundle", "by", "aud", "challenge"].iter().all(|name| is_bytes(body.get(name), 32)))?;
    check_ext(body)
}

/// The longest `join` a pair offer carries (rule 110): a passkey-signed `web-join`, whose limit is 2048 as a plain object and 4096 with its assertion
/// (rule 248).
const WEB_JOIN_OFFER_LIMIT: usize = 4096;

fn check_web_join(body: &Map) -> Result<()> {
    members(body, &["v", "type", "pairing", "entry", "by", "scopes"], &["ext"])?;
    invalid(is_bytes(body.get("pairing"), 16) && is_bytes(body.get("entry"), 32) && is_bytes(body.get("by"), 32))?;
    // Rule 254: 1 to 6 scopes, each one a web device may hold (rule 253), in increasing order of their bytes, none repeated.
    let scopes = body.get("scopes").and_then(Value::as_array).ok_or(Code::InvalidObject)?;
    invalid((1..=crate::chain::WEB_SCOPES.len()).contains(&scopes.len()))?;
    let names: Vec<&str> =
        scopes.iter().map(|scope| scope.as_text().filter(|name| crate::chain::WEB_SCOPES.contains(name)).ok_or(Code::InvalidObject)).collect::<Result<_>>()?;
    invalid(strictly_increasing(&names))?;
    check_ext(body)
}

/// Rule 295's members of an unlock statement's body: the account, the web entry's id, the passkey's key id, the unlock key (a session key,
/// which [`crate::web_unlock`] checks as a key when it uses it) and the key page's clock.
fn check_web_unlock(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "device", "by", "key", "at"], &["ext"])?;
    invalid(is_bytes(body.get("account"), 32) && is_bytes(body.get("device"), 16) && is_bytes(body.get("by"), 32))?;
    invalid(is_session_key(body.get("key")) && is_time(body.get("at")))?;
    check_ext(body)
}

/// Rule 296's members of a resume proof's body: the account, the unlock statement's id, the activation's id and the connection's challenge.
/// It names no signer: the statement it points at holds the key.
fn check_web_resume(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "unlock", "aud", "challenge"], &["ext"])?;
    invalid(["account", "unlock", "aud", "challenge"].iter().all(|name| is_bytes(body.get(name), 32)))?;
    check_ext(body)
}

fn check_request_proof(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "by", "request", "at", "nonce"], &["ext"])?;
    invalid(["account", "bundle", "by", "request"].iter().all(|name| is_bytes(body.get(name), 32)))?;
    invalid(is_time(body.get("at")) && is_bytes(body.get("nonce"), 16))?;
    check_ext(body)
}

fn check_activation_request(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "intent", "by", "request", "at", "nonce"], &["ext"])?;
    invalid(["account", "intent", "by", "request"].iter().all(|name| is_bytes(body.get(name), 32)))?;
    invalid(is_time(body.get("at")) && is_bytes(body.get("nonce"), 16))?;
    check_ext(body)
}

const CANCEL_TARGETS: [&str; 5] = ["intent", "routine", "task", "reset", "device"];

fn check_cancel(body: &Map) -> Result<()> {
    let targets: Vec<&str> = CANCEL_TARGETS.into_iter().filter(|name| body.contains(name)).collect();
    let [target] = targets.as_slice() else {
        return Err(Code::InvalidObject);
    };
    members(body, &["v", "type", "account", "bundle", "by", "at", target], &["ext"])?;
    invalid(["account", "bundle", "by"].iter().all(|name| is_bytes(body.get(name), 32)))?;
    if matches!(*target, "routine" | "task") {
        invalid(is_routine_id(body.get(target)))?;
    } else if *target == "device" {
        invalid(is_bytes(body.get(target), 16))?;
    } else {
        invalid(is_bytes(body.get(target), 32))?;
    }
    invalid(is_time(body.get("at")))?;
    check_ext(body)
}

/// What a kind of intent carries beyond the members every intent has (rule 67).
fn intent_members(kind: &str) -> Option<&'static [&'static str]> {
    match kind {
        "session" => Some(&["reads", "aud"]),
        "sub" => Some(&["reads", "aud", "parent"]),
        "routine" => Some(&["reads", "routine", "schedule", "releases"]),
        "task" => Some(&["reads", "task", "releases"]),
        "renewal" => Some(&["parent"]),
        "web" => Some(&["reads", "releases", "browser"]),
        "hands" => Some(&["browser"]),
        _ => None,
    }
}

/// The scopes a web intent may name (rule 68): neither `vault` nor a routine's.
const WEB_SCOPES: [&str; 5] = ["core", "conversation", "connectors", "files", "profile"];

/// The non-critical extension of a web intent that lets the browser's session key sign a view offer under it (rules 116 and 287): a boolean
/// `true`. A reader of an earlier version ignores it, as it does any member of `ext` it doesn't know.
pub const VIEW_EXTENSION: &str = "view";

/// A hands intent's longest lifetime without the critical extension `!lasting`: 7 days (rule 69).
pub const HANDS_LIFETIME: i64 = 604_800_000;

/// The critical extension that lets a hands intent last longer (rules 69 and 264): a boolean `true`, on a hands intent only.
pub const LASTING_EXTENSION: &str = "!lasting";

/// The critical extension that makes a routine intent a look routine (rule 67): a boolean `true`, on a routine intent only. A full device's
/// `background` key may sign it, where every other routine intent needs a presence key (rule 32).
pub const LOOK_EXTENSION: &str = "!look";

/// The earlier name of `!look`, from version 1.37: the same marker with the same limits, which a verifier still accepts (rule 67).
pub const CHECK_IN_EXTENSION: &str = "!check-in";

/// A routine intent's non-critical list of skill hashes (rule 227), which a look routine carries none of.
const SKILLS_MEMBER: &str = "skills";

/// The scopes a look routine's intent may name (rule 68): never `files`, `vault` or a routine's.
const LOOK_SCOPES: [&str; 4] = ["connectors", "conversation", "core", "profile"];

/// A hands intent's longest lifetime with `!lasting`: 3650 days, 10 years in whole days (rules 69 and 264).
pub const HANDS_LASTING_LIFETIME: i64 = 315_360_000_000;

/// The longest lifetime, `exp - nbf`, of each kind (rule 69); a hands intent with `!lasting` may last `HANDS_LASTING_LIFETIME`.
fn lifetime(kind: &str) -> i64 {
    match kind {
        "session" | "sub" => 3_600_000,
        "task" => 2_678_400_000,
        "web" => 2_592_000_000,
        "hands-lasting" => HANDS_LASTING_LIFETIME,
        "session-one-turn" => crate::home::ONE_TURN_LIFETIME,
        "hands" => HANDS_LIFETIME,
        _ => 34_560_000_000,
    }
}

fn check_intent(body: &Map) -> Result<()> {
    let kind = body.get("kind").and_then(Value::as_text).ok_or(Code::InvalidObject)?;
    let extra = intent_members(kind).ok_or(Code::InvalidObject)?;
    let mut required = Vec::from(["v", "type", "kind", "account", "bundle", "by", "scopes", "nbf", "exp", "nonce"]);
    required.extend_from_slice(extra);
    members(body, &required, &["ext"])?;
    invalid(["account", "bundle", "by"].iter().all(|name| is_bytes(body.get(name), 32)))?;
    let scopes = scope_list_from(body.get("scopes"), usize::from(kind != "hands"))?;
    // `!lasting` is a boolean `true` on a hands intent and on nothing else (rule 264).
    let lasting_member = body.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(LASTING_EXTENSION));
    let lasting = lasting_member.and_then(Value::as_bool) == Some(true);
    invalid(lasting_member.is_none() || (kind == "hands" && lasting))?;
    // `!one-turn` is a boolean `true` on a session intent and on nothing else, and lets it last 12 hours (rules 69 and 277).
    let one_turn_member = body.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(crate::home::ONE_TURN_EXTENSION));
    let one_turn = one_turn_member.and_then(Value::as_bool) == Some(true);
    invalid(one_turn_member.is_none() || (kind == "session" && one_turn))?;
    // `!item` binds a one-turn intent to the one mailbox item it came with, on a one-turn intent and nothing else (rule 289).
    if let Some(item) = body.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(crate::home::ITEM_EXTENSION)) {
        invalid(one_turn)?;
        crate::home::check_item_binding(item)?;
    }
    // `view` on a web intent is a boolean `true` or absent (rule 116); on another kind it is no member this version reads.
    let view_member = body.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(VIEW_EXTENSION));
    invalid(kind != "web" || view_member.is_none() || view_member.and_then(Value::as_bool) == Some(true))?;
    // `!look`, or its earlier name `!check-in`, is a boolean `true` on a routine intent and on nothing else, and only in the narrow shape that a
    // background key may sign with nobody present: no files, no allowances and no skills (rule 67). A routine's other rules, its lifetime among them,
    // apply as they do to any routine.
    let ext = body.get("ext").and_then(Value::as_map);
    let mut look = false;
    for name in [LOOK_EXTENSION, CHECK_IN_EXTENSION] {
        if let Some(member) = ext.and_then(|ext| ext.get(name)) {
            invalid(kind == "routine" && member.as_bool() == Some(true))?;
            look = true;
        }
    }
    let names: Vec<&str> = scopes.iter().map(|entry| entry.scope.as_str()).collect();
    invalid(!names.contains(&"vault"))?;
    // Only a sub-intent names `peers` (rules 68 and 344): no other kind does, a renewal included, since no intent it renews names it.
    invalid(kind == "sub" || !names.contains(&PEERS_SCOPE))?;
    if look {
        invalid(names.iter().all(|name| LOOK_SCOPES.contains(name)))?;
        invalid(ext.is_some_and(|ext| !ext.contains(crate::routine::ALLOW) && !ext.contains(SKILLS_MEMBER)))?;
    }
    if kind == "hands" {
        invalid(scopes.is_empty() && is_session_key(body.get("browser")))?;
        let label = body.get("ext").and_then(Value::as_map).and_then(|ext| ext.get("label"));
        invalid(label.is_none() || is_label(label))?;
    }
    if kind == "session" {
        invalid(names.iter().all(|name| matches!(*name, "core" | "conversation")))?;
        invalid(names.iter().all(|name| names.iter().filter(|other| *other == name).count() <= 2))?;
    }
    if kind == "sub" {
        let [only] = names.as_slice() else {
            return Err(Code::InvalidObject);
        };
        invalid(matches!(*only, "connectors" | "files" | "profile" | "workspace" | "logins" | PEERS_SCOPE) || only.starts_with(ROUTINE_PREFIX))?;
    }
    invalid(is_time(body.get("nbf")) && is_time(body.get("exp")))?;
    let (nbf, exp) = (int_of(body, "nbf")?, int_of(body, "exp")?);
    let lived = if kind == "hands" && lasting {
        "hands-lasting"
    } else if one_turn {
        "session-one-turn"
    } else {
        kind
    };
    invalid(exp > nbf && exp.checked_sub(nbf).is_some_and(|span| span <= lifetime(lived)))?;
    invalid(is_bytes(body.get("nonce"), 16))?;
    invalid(body.get("reads").is_none_or(|reads| is_int(Some(reads), 1, 1_000_000)))?;
    invalid(body.get("aud").is_none_or(|aud| is_bytes(Some(aud), 32)))?;
    invalid(body.get("parent").is_none_or(|parent| is_bytes(Some(parent), 32)))?;
    if kind == "routine" {
        invalid(is_routine_id(body.get("routine")))?;
        let routine = text_of(body, "routine")?;
        invalid(names.iter().all(|name| name.strip_prefix(ROUTINE_PREFIX).is_none_or(|id| id == routine)))?;
        let schedule = body.get("schedule").and_then(Value::as_map).ok_or(Code::InvalidObject)?;
        invalid((1..=32).contains(&schedule.len()) && schedule.keys().all(crate::check::is_name_text))?;
        invalid(encoded_len(&Value::Map(schedule.clone()))? <= 1024)?;
    }
    if kind == "task" {
        invalid(is_routine_id(body.get("task")))?;
        invalid(names.iter().all(|name| !name.starts_with(ROUTINE_PREFIX)))?;
    }
    if kind == "web" {
        invalid(names.iter().all(|name| WEB_SCOPES.contains(name)))?;
        invalid(is_session_key(body.get("browser")))?;
    }
    invalid(body.get("releases").is_none_or(|releases| is_int(Some(releases), 1, 100_000)))?;
    check_ext(body)?;
    crate::routine::check_allow(body, kind)
}

fn check_approval(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "by", "action", "count", "nbf", "exp", "nonce"], &["ext"])?;
    invalid(["account", "bundle", "by", "action"].iter().all(|name| is_bytes(body.get(name), 32)))?;
    invalid(is_int(body.get("count"), 1, 100))?;
    invalid(is_time(body.get("nbf")) && is_time(body.get("exp")))?;
    let (nbf, exp) = (int_of(body, "nbf")?, int_of(body, "exp")?);
    invalid(nbf < exp && exp.checked_sub(nbf).is_some_and(|span| span <= 86_400_000))?;
    invalid(is_bytes(body.get("nonce"), 16))?;
    crate::host::check_acting(body)?;
    check_ext(body)
}

/// What a kind of action requires, and may carry, beyond the members every action has (rule 76).
fn action_members(kind: &str) -> Option<(&'static [&'static str], &'static [&'static str])> {
    match kind {
        "send" => Some((&["to", "text"], &["cc", "bcc", "subject", "attachments", "reply"])),
        "event" => Some((&["title", "start", "end"], &["place", "note", "attendees", "notify", "target", "all_day"])),
        "purchase" => Some((&["merchant", "amount", "currency", "payment"], &["items"])),
        "delete" => Some((&["what", "items"], &[])),
        "share" => Some((&["what", "items", "with", "access"], &[])),
        crate::call::KIND => Some((&crate::call::REQUIRED, &crate::call::OPTIONAL)),
        crate::code::KIND => Some((&crate::code::REQUIRED, &crate::code::OPTIONAL)),
        crate::sso::KIND => Some((&crate::sso::REQUIRED, &crate::sso::OPTIONAL)),
        APP_KIND => Some((&["app", "tool", "version", "fields"], &[])),
        _ => None,
    }
}

/// The action kind of a connected app's tool that fits no other kind (rule 213).
pub const APP_KIND: &str = "app";

/// A toolkit version: eight digits of a date, `_` and two digits (`20261018_00`).
fn is_toolkit_version(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() == 11 && bytes.iter().enumerate().all(|(at, byte)| if at == 8 { *byte == b'_' } else { byte.is_ascii_digit() })
}

/// Rule 213's members: the app, its tool, the toolkit version, and the labelled fields the tool is called with, each named once.
fn check_app(body: &Map) -> Result<()> {
    let app = body.get("app").and_then(Value::as_text).filter(|_| is_name(body.get("app"))).ok_or(Code::InvalidObject)?;
    let tool = body.get("tool").and_then(Value::as_text).and_then(|tool| tool.strip_prefix(app)).and_then(|rest| rest.strip_prefix('.'));
    invalid(tool.is_some_and(crate::check::is_name_text))?;
    invalid(body.get("version").and_then(Value::as_text).is_some_and(is_toolkit_version))?;
    let fields = body.get("fields").and_then(Value::as_array).ok_or(Code::InvalidObject)?;
    invalid((1..=16).contains(&fields.len()))?;
    let mut names: Vec<&str> = Vec::new();
    for field in fields {
        let field = field.as_map().ok_or(Code::InvalidObject)?;
        members(field, &["name", "label", "value"], &[])?;
        let name = field.get("name").and_then(Value::as_text).filter(|_| is_name(field.get("name"))).ok_or(Code::InvalidObject)?;
        invalid(!names.contains(&name))?;
        names.push(name);
        invalid(is_vault_text(field.get("label"), 60, Lines::Refused))?;
        let value = field.get("value");
        invalid(is_text(value, 1, 20_000) || is_int(value, -MAX_INT, MAX_INT) || value.and_then(Value::as_bool).is_some())?;
    }
    Ok(())
}

fn optional_text(body: &Map, name: &str, low: usize, high: usize) -> bool {
    body.get(name).is_none_or(|value| is_text(Some(value), low, high))
}

fn check_action(body: &Map) -> Result<()> {
    let kind = body.get("kind").and_then(Value::as_text).ok_or(Code::InvalidObject)?;
    let (extra_required, extra_optional) = action_members(kind).ok_or(Code::InvalidObject)?;
    let mut required = Vec::from(["v", "type", "kind", "account", "run", "idem", "connection"]);
    required.extend_from_slice(extra_required);
    let mut optional = Vec::from(["ext"]);
    optional.extend_from_slice(extra_optional);
    members(body, &required, &optional)?;
    invalid(is_bytes(body.get("account"), 32))?;
    invalid(is_id(body.get("run")) && is_id(body.get("connection")))?;
    invalid(is_bytes(body.get("idem"), 16))?;
    match kind {
        "send" => check_send(body)?,
        "event" => check_event(body)?,
        "purchase" => check_purchase(body)?,
        crate::call::KIND => crate::call::check_call(body)?,
        crate::code::KIND => crate::code::check_code(body)?,
        crate::sso::KIND => crate::sso::check_sso(body)?,
        APP_KIND => check_app(body)?,
        _ => {
            invalid(is_name(body.get("what")))?;
            if kind == "delete" {
                item_texts_up_to(body.get("items"), crate::host::delete_item_limit(body))?;
            } else {
                item_texts(body.get("items"))?;
            }
            if kind == "share" {
                handles(body.get("with"))?;
                invalid(matches!(body.get("access").and_then(Value::as_text), Some("view" | "comment" | "edit")))?;
            }
        }
    }
    crate::card::check_extension(body)?;
    crate::host::check_operation(body)?;
    check_ext(body)
}

fn check_send(body: &Map) -> Result<()> {
    for name in ["to", "cc", "bcc"] {
        if body.contains(name) {
            handles(body.get(name))?;
        }
    }
    invalid(is_text(body.get("text"), 0, 100_000))?;
    invalid(optional_text(body, "subject", 1, 998) && optional_text(body, "reply", 1, 998))?;
    if let Some(attachments) = body.get("attachments") {
        let attachments = attachments.as_array().ok_or(Code::InvalidObject)?;
        invalid((1..=20).contains(&attachments.len()))?;
        for item in attachments {
            let item = item.as_map().ok_or(Code::InvalidObject)?;
            members(item, &["name", "media", "size", "hash"], &[])?;
            invalid(is_text(item.get("name"), 1, 255) && is_text(item.get("media"), 1, 127))?;
            invalid(is_int(item.get("size"), 0, MAX_INT) && is_bytes(item.get("hash"), 32))?;
        }
    }
    Ok(())
}

fn check_event(body: &Map) -> Result<()> {
    invalid(is_text(body.get("title"), 1, 1000))?;
    invalid(is_time(body.get("start")) && is_time(body.get("end")) && int_of(body, "end")? > int_of(body, "start")?)?;
    invalid(optional_text(body, "place", 1, 1000) && optional_text(body, "note", 1, 100_000))?;
    if body.contains("attendees") {
        handles(body.get("attendees"))?;
    }
    invalid(body.get("notify").is_none_or(|notify| notify.as_bool() == Some(true)))?;
    // An all-day event's times are 00:00 UTC of its first day and of the day after its last: `all_day` `true` holds only whole days.
    invalid(body.get("all_day").is_none_or(|all_day| all_day.as_bool().is_some()))?;
    if body.get("all_day").and_then(Value::as_bool) == Some(true) {
        invalid(int_of(body, "start")? % EVENT_DAY == 0 && int_of(body, "end")? % EVENT_DAY == 0)?;
    }
    invalid(optional_text(body, "target", 1, 998))
}

/// A day in milliseconds: an all-day event's times are whole days since the epoch in UTC (rule 76).
const EVENT_DAY: i64 = 86_400_000;

fn check_purchase(body: &Map) -> Result<()> {
    let merchant = body.get("merchant").and_then(Value::as_text);
    invalid(merchant.is_some_and(|text| {
        (1..=253).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'.' | b'-'))
    }))?;
    invalid(is_int(body.get("amount"), 1, MAX_INT))?;
    let currency = body.get("currency").and_then(Value::as_text);
    invalid(currency.is_some_and(|text| text.len() == 3 && text.bytes().all(|byte| byte.is_ascii_uppercase())))?;
    invalid(optional_text(body, "items", 1, 2000))?;
    invalid(matches!(body.get("payment").and_then(Value::as_text), Some("site-card" | "vault-card")))
}

fn check_receipt(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "by", "seq", "intent", "deposit", "aud", "scopes", "due", "at"], &["prev", "ext"])?;
    invalid(["account", "by", "intent", "deposit", "aud"].iter().all(|name| is_bytes(body.get(name), 32)))?;
    invalid(is_int(body.get("seq"), 1, MAX_INT))?;
    invalid(body.contains("prev") != is_int(body.get("seq"), 1, 1))?;
    invalid(body.get("prev").is_none_or(|prev| is_bytes(Some(prev), 32)))?;
    let scopes = scope_list(body.get("scopes"))?;
    invalid(scopes.iter().all(|entry| entry.scope != "vault"))?;
    invalid(is_time(body.get("due")) && is_time(body.get("at")))?;
    check_ext(body)
}

/// The events of the backend API spec's rule 76, with the members each adds.
fn log_event_members(event: &str) -> Option<&'static [&'static str]> {
    match event {
        "intent" => Some(&["intent"]),
        "read" | "write" => Some(&["intent", "items"]),
        "release" => Some(&["receipt"]),
        _ => None,
    }
}

/// An Unlock Log entry's body (backend API spec, rules 75 to 77). An event this version doesn't know isn't refused, and nothing is checked of
/// its members but the common ones (Extension points there): a device shows such an entry as one it can't describe.
fn check_unlock_log_entry(body: &Map) -> Result<()> {
    let event = body.get("event").and_then(Value::as_text);
    invalid(is_name(body.get("event")))?;
    let common = ["v", "type", "id", "at", "event"];
    if let Some(extra) = event.and_then(log_event_members) {
        let mut required = Vec::from(common);
        required.extend_from_slice(extra);
        members(body, &required, &["pin", "ext"])?;
    } else {
        invalid(common.iter().all(|name| body.contains(name)))?;
    }
    invalid(is_bytes(body.get("id"), 16) && is_time(body.get("at")))?;
    if let Some(pin) = body.get("pin") {
        let pin = pin.as_map().ok_or(Code::InvalidObject)?;
        members(pin, &["seq", "hash", "by", "sig"], &[])?;
        invalid(is_int(pin.get("seq"), 1, MAX_INT) && is_bytes(pin.get("hash"), 32) && is_bytes(pin.get("by"), 32) && is_bytes(pin.get("sig"), 64))?;
    }
    match event {
        Some("intent") => invalid(is_bytes_in(body.get("intent"), 1, ObjectType::Intent.limit()))?,
        Some("read" | "write") => {
            invalid(is_bytes(body.get("intent"), 32))?;
            check_log_items(body.get("items"))?;
        }
        Some("release") => invalid(is_bytes_in(body.get("receipt"), 1, ObjectType::Receipt.limit()))?,
        _ => {}
    }
    check_ext(body)
}

/// `items` (backend API spec, rule 77): 1 to 100 maps, each a record (`scope`, `kind`, `id`, `version`) or a blob (`scope`, `blob`).
fn check_log_items(value: Option<&Value>) -> Result<()> {
    let items = value.and_then(Value::as_array).ok_or(Code::InvalidObject)?;
    invalid((1..=100).contains(&items.len()))?;
    for item in items {
        let item = item.as_map().ok_or(Code::InvalidObject)?;
        let scope = item.get("scope").and_then(Value::as_text).is_some_and(crate::check::is_scope_text);
        if item.contains("blob") {
            members(item, &["scope", "blob"], &[])?;
            invalid(scope && is_id(item.get("blob")))?;
        } else {
            members(item, &["scope", "kind", "id", "version"], &[])?;
            invalid(scope && is_name(item.get("kind")) && is_id(item.get("id")) && is_int(item.get("version"), 1, MAX_INT))?;
        }
    }
    Ok(())
}

/// A key's role among those this version knows (rule 31).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Role {
    /// Usable after the device's first unlock without a prompt.
    Background,
    /// Bound to the current biometric set.
    Biometric,
    /// Opens with the device passcode too.
    Passcode,
    /// A web device's passkey (rules 246 and 247): a presence key, known only in a web entry, of the algorithm `webauthn-es256`.
    Passkey,
}

impl Role {
    /// The role's name.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Background => "background",
            Self::Biometric => "biometric",
            Self::Passcode => "passcode",
            Self::Passkey => PASSKEY_ROLE,
        }
    }

    fn from_name(name: &str) -> Option<Self> {
        match name {
            "background" => Some(Self::Background),
            "biometric" => Some(Self::Biometric),
            "passcode" => Some(Self::Passcode),
            _ => None,
        }
    }

    /// Whether this is a presence key, which checks the person at every use (rules 31 and 250).
    pub const fn is_presence(self) -> bool {
        matches!(self, Self::Biometric | Self::Passcode | Self::Passkey)
    }
}

/// A key entry of a device (rule 58).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyEntry {
    /// The key's role, a name.
    pub role: String,
    /// The key's algorithm, a name.
    pub alg: String,
    /// The public key.
    pub pk: Vec<u8>,
}

impl KeyEntry {
    /// The key's role when it is a known key (rule 58: a role this version knows and `es256`, or a web entry's `passkey` and
    /// `webauthn-es256`, which a decoded entry carries nowhere else); `None` for any other key, which signs nothing.
    pub fn known_role(&self) -> Option<Role> {
        match self.alg.as_str() {
            "es256" => Role::from_name(&self.role),
            WEBAUTHN_ES256 if self.role == PASSKEY_ROLE => Some(Role::Passkey),
            _ => None,
        }
    }

    /// The key's id, computed with its own algorithm's name (rule 60).
    ///
    /// # Errors
    /// [`Code::Internal`] only on a key too long to encode, which no decoded one is.
    pub fn kid(&self) -> Result<[u8; HASH_LEN]> {
        key_id(KeyAlg::Named(&self.alg), &self.pk)
    }
}

/// What a device entry says of where its keys live (rules 57 and 244), when it says anything: a device whose keys are in secure hardware
/// carries no marker.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Marker {
    /// `soft`: its platform keeps its keys in software (Linux, a PC without a TPM, a Mac without a Secure Enclave). Every verifier accepts it,
    /// and its presence keys are all `passcode`.
    Soft,
    /// `dev`: a dev device, or a development build's software keys; a production verifier refuses it (rule 63).
    Dev,
}

/// A device entry (rule 57).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Device {
    /// 16 random bytes.
    pub id: [u8; 16],
    /// Whether it is marked `dev`: a dev device, or a development build's software keys.
    pub dev: bool,
    /// Whether it is marked `soft`: keys its platform keeps in software (rule 244).
    pub soft: bool,
    /// Its keys, as listed.
    pub keys: Vec<KeyEntry>,
    /// What a web entry carries (rule 246); `None` for any other device.
    pub web: Option<WebEntry>,
}

/// What makes a device entry a web entry (rule 246): `web`, always `true`, its `until`, and its `recipient`, of KEM `32` in this version.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebEntry {
    /// Until when the device lasts (rule 251), and not at or after.
    pub until: u64,
    /// The recipient's public key, 32 bytes for KEM `32`.
    pub recipient: Vec<u8>,
}

impl Device {
    /// The typed entry of one a decoder checked.
    fn of_checked(device: &Value) -> Result<Self> {
        let device = device.as_map().ok_or(Code::Internal)?;
        let keys = device.get("keys").and_then(Value::as_array).ok_or(Code::Internal)?;
        let keys = keys
            .iter()
            .map(|key| {
                let key = key.as_map().ok_or(Code::Internal)?;
                Ok(KeyEntry { role: text_of(key, "role")?, alg: text_of(key, "alg")?, pk: bytes_of(key, "pk")?.to_vec() })
            })
            .collect::<Result<Vec<_>>>()?;
        let web = match device.get("recipient").and_then(Value::as_map) {
            Some(recipient) => Some(WebEntry { until: u64_of(device, "until")?, recipient: bytes_of(recipient, "pk")?.to_vec() }),
            None => None,
        };
        Ok(Self { id: array_of(device, "id")?, dev: device.contains("dev"), soft: device.contains("soft"), keys, web })
    }

    /// A device entry given as a value, checked as a head's entries are (rules 57 to 60).
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for an entry those rules refuse.
    pub fn from_value(entry: &Value) -> Result<Self> {
        let mut kids = Vec::new();
        check_device(entry, &mut kids)?;
        kids.sort_unstable();
        invalid(strictly_increasing(&kids))?;
        Self::of_checked(entry)
    }

    /// The marker the entry carries, if any.
    pub const fn marker(&self) -> Option<Marker> {
        match (self.dev, self.soft) {
            (true, _) => Some(Marker::Dev),
            (false, true) => Some(Marker::Soft),
            (false, false) => None,
        }
    }

    /// The entry as a head lists it. A decoded entry has exactly these members, so its encoding is the one the head carries, byte for byte.
    ///
    /// # Errors
    /// [`Code::Internal`] only on a builder bug.
    pub fn to_value(&self) -> Result<Value> {
        let keys = self
            .keys
            .iter()
            .map(|key| Ok(Value::Map(Map::new().with("role", Value::text(&key.role))?.with("alg", Value::text(&key.alg))?.with("pk", Value::bytes(&key.pk))?)))
            .collect::<Result<Vec<_>>>()?;
        let mut entry = Map::new().with("id", Value::bytes(&self.id))?.with("keys", Value::Array(keys))?;
        if self.dev {
            entry.insert("dev", Value::Bool(true))?;
        }
        if self.soft {
            entry.insert("soft", Value::Bool(true))?;
        }
        if let Some(web) = &self.web {
            let time = i64::try_from(web.until).map_err(|_| Code::Internal)?;
            let recipient = Map::new().with("kem", Value::Int(i64::from(KEM_X25519)))?.with("pk", Value::bytes(&web.recipient))?;
            entry.insert("web", Value::Bool(true))?;
            entry.insert("until", Value::Int(time))?;
            entry.insert("recipient", Value::Map(recipient))?;
        }
        Ok(Value::Map(entry))
    }
}

/// The hash a device-change statement names for an entry it adds: `H(T("sylo/v1/device-entry", CBOR(entry)))` (rule 114).
///
/// # Errors
/// [`Code::Malformed`] for an entry nested past the profile, which no device entry is.
pub fn entry_hash(entry: &Value) -> Result<[u8; HASH_LEN]> {
    Ok(hash::sha256(&hash::tagged(Tag::DeviceEntry, &[Value::bytes(&cbor::encode(entry)?)])?))
}

/// An epoch entry (rule 61).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EpochEntry {
    /// The scope: a name, optionally followed by `:` and id text.
    pub scope: String,
    /// The epoch.
    pub epoch: u32,
    /// The KEM id.
    pub kem: u16,
    /// The public key.
    pub pk: Vec<u8>,
    /// When it is current from.
    pub from: u64,
}

impl EpochEntry {
    /// The entry as a head lists it (rule 61).
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for a `from` past 2^53 - 1, which no decoded entry has.
    pub fn to_value(&self) -> Result<Value> {
        let from = i64::try_from(self.from).ok().filter(|from| *from <= MAX_INT).ok_or(Code::InvalidObject)?;
        Ok(Value::Map(
            Map::new()
                .with("scope", Value::text(&self.scope))?
                .with("epoch", Value::Int(i64::from(self.epoch)))?
                .with("kem", Value::Int(i64::from(self.kem)))?
                .with("pk", Value::bytes(&self.pk))?
                .with("from", Value::Int(from))?,
        ))
    }
}

/// A bundle head's body (rule 55).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BundleHead {
    /// The head's place in the chain.
    pub seq: u32,
    /// The genesis only: the identity public key.
    pub identity: Option<[u8; 32]>,
    /// Every head but the genesis: the account id.
    pub account: Option<[u8; 32]>,
    /// Every head but the genesis: the id of the head before it.
    pub prev: Option<[u8; 32]>,
    /// When the signing device made it.
    pub at: u64,
    /// The devices, in increasing order of id.
    pub devices: Vec<Device>,
    /// The epoch entries, in scope order.
    pub scopes: Vec<EpochEntry>,
    /// The id of the account's current ARK wrap.
    pub wrap: Option<[u8; 32]>,
    /// From version 1.1, the device-change statement its `ext` carries as `change` (rule 114), unchecked.
    pub change: Option<Vec<u8>>,
    /// From version 1.2, the vault's security version its `ext` carries as `vault` (rule 120), as written: decoding a head doesn't check it,
    /// and only a device reading the vault does.
    pub vault: Option<Value>,
    /// From version 1.30, the id of the device its `ext` names as the home in `!home` (rule 265): checked at decoding to be a device it
    /// lists, neither `soft` nor a web entry.
    pub home: Option<[u8; 16]>,
    /// From version 1.30, the home statement its `ext` carries as `homing` (rule 266), unchecked until the chain checks the head (rule 267).
    pub homing: Option<Vec<u8>>,
    /// From version 1.48, the epoch links its `ext` carries as `links` (rule 291), checked at decoding against its own epochs.
    pub links: Vec<crate::link::EpochLink>,
    /// From change `rotate`, the recovery signing key's public half its `ext` carries as `recovery` (rule 330), unchecked as a key.
    pub recovery: Option<[u8; 32]>,
    /// From change `rotate`, the key ids its `ext` names in `signers` (rule 332): whose statements `trust` holds, in the same order.
    pub signers: Vec<[u8; 32]>,
    /// From change `rotate`, the statements its `ext` carries in `trust` (rule 332), unchecked until the chain checks the head (rule 333).
    pub trust: Vec<Vec<u8>>,
    /// From change `rotate`, what its `ext` carries as `!rotate` (rule 336): the head is then a rotation head.
    pub rotate: Option<crate::rotate::Rotate>,
    /// From change `server`, the server its `ext` names as `!server` (rule 367).
    pub server: Option<[u8; 32]>,
}

impl BundleHead {
    /// The typed body of a decoded bundle head.
    ///
    /// # Errors
    /// [`Code::Internal`] if `decoded` isn't a checked bundle head.
    pub fn from_decoded(decoded: &Decoded) -> Result<Self> {
        let map = &decoded.map;
        let devices = map.get("devices").and_then(Value::as_array).ok_or(Code::Internal)?;
        let devices = devices.iter().map(Device::of_checked).collect::<Result<Vec<_>>>()?;
        let scopes = map.get("scopes").and_then(Value::as_array).ok_or(Code::Internal)?;
        let scopes = scopes
            .iter()
            .map(|entry| {
                let entry = entry.as_map().ok_or(Code::Internal)?;
                Ok(EpochEntry {
                    scope: text_of(entry, "scope")?,
                    epoch: u32_of(entry, "epoch")?,
                    kem: u16::try_from(int_of(entry, "kem")?).map_err(|_| Code::Internal)?,
                    pk: bytes_of(entry, "pk")?.to_vec(),
                    from: u64_of(entry, "from")?,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(Self {
            seq: u32_of(map, "seq")?,
            identity: optional_array_of(map, "identity")?,
            account: optional_array_of(map, "account")?,
            prev: optional_array_of(map, "prev")?,
            at: u64_of(map, "at")?,
            devices,
            scopes,
            wrap: optional_array_of(map, "wrap")?,
            change: map.get("ext").and_then(Value::as_map).and_then(|ext| ext.get("change")).and_then(Value::as_bytes).map(<[u8]>::to_vec),
            vault: map.get("ext").and_then(Value::as_map).and_then(|ext| ext.get("vault")).cloned(),
            home: crate::home::home_device(map),
            homing: map.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(crate::home::HOMING)).and_then(Value::as_bytes).map(<[u8]>::to_vec),
            links: crate::link::links_of(map)?,
            recovery: crate::rotate::recovery_of(map),
            signers: crate::rotate::signers_of(map),
            trust: crate::rotate::trust_of(map),
            rotate: crate::rotate::rotate_of(map),
            server: crate::server::server_of(map),
        })
    }
}

/// The kinds of intent (rule 67).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum IntentKind {
    /// Signed silently while the person uses the app.
    Session,
    /// Widens a session to one more scope.
    Sub,
    /// A routine's.
    Routine,
    /// A task's.
    Task,
    /// Moves a routine or task to newer epochs.
    Renewal,
    /// A browser's grant, naming its session key (rule 116).
    Web,
    /// An extension's grant, naming its session key and no scope (rule 200).
    Hands,
}

impl IntentKind {
    /// The kind's name.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Session => "session",
            Self::Sub => "sub",
            Self::Routine => "routine",
            Self::Task => "task",
            Self::Renewal => "renewal",
            Self::Web => "web",
            Self::Hands => "hands",
        }
    }

    /// The kind named `name`.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "session" => Some(Self::Session),
            "sub" => Some(Self::Sub),
            "routine" => Some(Self::Routine),
            "task" => Some(Self::Task),
            "renewal" => Some(Self::Renewal),
            "web" => Some(Self::Web),
            "hands" => Some(Self::Hands),
            _ => None,
        }
    }

    /// Whether intents of this kind name an activation in `aud` (session and sub-intents).
    pub const fn names_activation(self) -> bool {
        matches!(self, Self::Session | Self::Sub)
    }

    /// Whether a renewal may renew an intent of this kind (rule 70, step 9): routine and task intents.
    pub const fn renewable(self) -> bool {
        matches!(self, Self::Routine | Self::Task)
    }
}

/// An intent's body (rule 67).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Intent {
    /// The kind.
    pub kind: IntentKind,
    /// The account id.
    pub account: [u8; 32],
    /// The newest head the signer had verified.
    pub bundle: [u8; 32],
    /// The key id of the signing key.
    pub by: [u8; 32],
    /// The scope epochs, in scope order.
    pub scopes: Vec<ScopeEpoch>,
    /// Not valid before.
    pub nbf: u64,
    /// Valid until, and not at or after.
    pub exp: u64,
    /// 16 random bytes.
    pub nonce: [u8; 16],
    /// The read budget, but for a renewal.
    pub reads: Option<u32>,
    /// A session or sub-intent's activation.
    pub aud: Option<[u8; 32]>,
    /// A sub-intent's session, or a renewal's renewed intent.
    pub parent: Option<[u8; 32]>,
    /// A routine intent's routine id.
    pub routine: Option<String>,
    /// A task intent's task id.
    pub task: Option<String>,
    /// A routine, task or web intent's release budget.
    pub releases: Option<u32>,
    /// A web or hands intent's browser session key: 65 bytes, uncompressed.
    pub browser: Option<[u8; es256::PUBLIC_LEN]>,
    /// A hands intent's label for the computer, from its `ext` (rule 200).
    pub label: Option<String>,
    /// From version 1.30, whether a session intent carries `!one-turn` (rule 277): it opens its keys for one turn, and only once.
    pub one_turn: bool,
    /// From version 1.47, the mailbox item a one-turn intent carries `!item` for (rule 289): the SHA-256 of its envelope and its client message id.
    pub item: Option<crate::home::ItemBinding>,
    /// From version 1.40, whether a web intent carries `view` (rules 116 and 287): the browser's session key may sign a view offer under it.
    pub view: bool,
    /// From version 1.37, whether a routine intent carries `!look` or its earlier name `!check-in` (rule 67): a look routine, which a background key
    /// may sign.
    pub look: bool,
}

impl Intent {
    /// Whether only a presence key may sign this intent (rule 32): a routine or task intent, but for a look routine. A web or hands intent is the grant
    /// for a browser or a Chrome the person scanned or tapped to connect (rules 116 and 200): a key of a full device signs it, the background key
    /// included.
    pub const fn needs_presence(&self) -> bool {
        matches!(self.kind, IntentKind::Routine | IntentKind::Task) && !self.look
    }

    /// The typed body of a decoded intent.
    ///
    /// # Errors
    /// [`Code::Internal`] if `decoded` isn't a checked intent.
    pub fn from_decoded(decoded: &Decoded) -> Result<Self> {
        let map = &decoded.map;
        let kind = map.get("kind").and_then(Value::as_text).and_then(IntentKind::from_name).ok_or(Code::Internal)?;
        let optional_u32 = |name: &str| if map.contains(name) { u32_of(map, name).map(Some) } else { Ok(None) };
        let optional_text = |name: &str| if map.contains(name) { text_of(map, name).map(Some) } else { Ok(None) };
        Ok(Self {
            kind,
            account: array_of(map, "account")?,
            bundle: array_of(map, "bundle")?,
            by: array_of(map, "by")?,
            scopes: scope_list_from(map.get("scopes"), 0).map_err(|_| Code::Internal)?,
            nbf: u64_of(map, "nbf")?,
            exp: u64_of(map, "exp")?,
            nonce: array_of(map, "nonce")?,
            reads: optional_u32("reads")?,
            aud: optional_array_of(map, "aud")?,
            parent: optional_array_of(map, "parent")?,
            routine: optional_text("routine")?,
            task: optional_text("task")?,
            releases: optional_u32("releases")?,
            browser: optional_array_of(map, "browser")?,
            label: map.get("ext").and_then(Value::as_map).and_then(|ext| ext.get("label")).and_then(Value::as_text).map(String::from),
            one_turn: map.get("ext").and_then(Value::as_map).is_some_and(|ext| ext.contains(crate::home::ONE_TURN_EXTENSION)),
            item: map
                .get("ext")
                .and_then(Value::as_map)
                .and_then(|ext| ext.get(crate::home::ITEM_EXTENSION))
                .map(crate::home::ItemBinding::from_checked)
                .transpose()?,
            view: kind == IntentKind::Web
                && map.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(VIEW_EXTENSION)).and_then(Value::as_bool) == Some(true),
            look: map.get("ext").and_then(Value::as_map).is_some_and(|ext| ext.contains(LOOK_EXTENSION) || ext.contains(CHECK_IN_EXTENSION)),
        })
    }
}

/// What a cancel statement names (rule 97).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum CancelTarget {
    /// The id of a routine, task or renewal intent.
    Intent([u8; 32]),
    /// A routine id: every intent of that routine.
    Routine(String),
    /// A task id: every intent of that task.
    Task(String),
    /// The id of a pin reset.
    Reset([u8; 32]),
    /// From version 1.27: the id of the web device the statement retires, its own (rule 258).
    Device([u8; 16]),
}

impl CancelTarget {
    /// The member that names it in a statement.
    pub const fn member(&self) -> &'static str {
        match self {
            Self::Intent(_) => "intent",
            Self::Routine(_) => "routine",
            Self::Task(_) => "task",
            Self::Reset(_) => "reset",
            Self::Device(_) => "device",
        }
    }

    /// The target as a statement carries it.
    pub fn to_value(&self) -> Value {
        match self {
            Self::Intent(id) | Self::Reset(id) => Value::bytes(id),
            Self::Device(id) => Value::bytes(id),
            Self::Routine(id) | Self::Task(id) => Value::text(id),
        }
    }

    /// The target a statement's member names.
    ///
    /// # Errors
    /// [`Code::Internal`] if `map` isn't a checked cancel statement.
    pub fn from_map(map: &Map) -> Result<Self> {
        if map.contains("intent") {
            return Ok(Self::Intent(array_of(map, "intent")?));
        }
        if map.contains("reset") {
            return Ok(Self::Reset(array_of(map, "reset")?));
        }
        if map.contains("device") {
            return Ok(Self::Device(array_of(map, "device")?));
        }
        if map.contains("routine") {
            return Ok(Self::Routine(text_of(map, "routine")?));
        }
        Ok(Self::Task(text_of(map, "task")?))
    }
}

/// The one change a device-change statement names (rule 114).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Change {
    /// The hash of the device entry added.
    Add([u8; HASH_LEN]),
    /// The id of the device removed.
    Remove([u8; 16]),
}

/// A device-change statement's body (rule 114).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceChange {
    /// The account id.
    pub account: [u8; HASH_LEN],
    /// The id of the head the change follows.
    pub prev: [u8; HASH_LEN],
    /// The `seq` of the head that makes the change.
    pub seq: u32,
    /// The key id of the presence key that signs it.
    pub by: [u8; HASH_LEN],
    /// What it changes.
    pub change: Change,
    /// When it was made, by the signer's clock.
    pub at: u64,
}

impl DeviceChange {
    /// The typed body of a decoded device-change statement.
    ///
    /// # Errors
    /// [`Code::Internal`] if `decoded` isn't a checked device-change statement.
    pub fn from_decoded(decoded: &Decoded) -> Result<Self> {
        let map = &decoded.map;
        let change = if map.contains("add") { Change::Add(array_of(map, "add")?) } else { Change::Remove(array_of(map, "remove")?) };
        Ok(Self {
            account: array_of(map, "account")?,
            prev: array_of(map, "prev")?,
            seq: u32_of(map, "seq")?,
            by: array_of(map, "by")?,
            change,
            at: u64_of(map, "at")?,
        })
    }
}

/// An activation key object (rule 43).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivationKey {
    /// The KEM: 32.
    pub kem: u16,
    /// The KEM public key.
    pub pk: [u8; 32],
    /// The activation's Ed25519 signing public key.
    pub sign: [u8; 32],
}

impl ActivationKey {
    /// The typed object of a decoded activation key.
    ///
    /// # Errors
    /// [`Code::Internal`] if `decoded` isn't a checked activation key.
    pub fn from_decoded(decoded: &Decoded) -> Result<Self> {
        let map = &decoded.map;
        Ok(Self { kem: u16::try_from(int_of(map, "kem")?).map_err(|_| Code::Internal)?, pk: array_of(map, "pk")?, sign: array_of(map, "sign")? })
    }
}

/// One released key of a scope-keys object.
#[derive(Debug)]
pub struct ScopeKey {
    /// Its scope epoch.
    pub scope: ScopeEpoch,
    /// Its scope secret.
    pub secret: Secret<32>,
}

/// The released keys a scope-keys object carries (rule 44), each secret held as a [`Secret`]; decoding wipes the plaintext it read them from.
///
/// # Errors
/// The codes of rule 48 for a scope-keys object.
pub fn decode_scope_keys(plaintext: &[u8]) -> Result<Vec<ScopeKey>> {
    let mut decoded = decode(ObjectType::ScopeKeys, plaintext)?;
    let keys = (|| {
        let entries = decoded.map.get("keys").and_then(Value::as_array).ok_or(Code::Internal)?;
        entries
            .iter()
            .map(|entry| {
                let entry = entry.as_map().ok_or(Code::Internal)?;
                Ok(ScopeKey {
                    scope: ScopeEpoch { scope: text_of(entry, "scope")?, epoch: u32_of(entry, "epoch")? },
                    secret: Secret::copy_from(bytes_of(entry, "secret")?)?,
                })
            })
            .collect::<Result<Vec<_>>>()
    })();
    decoded.map.zeroize();
    keys
}

/// The ARK an ARK object carries (rule 45); decoding wipes the plaintext it read it from.
///
/// # Errors
/// The codes of rule 48 for an ARK object.
pub fn decode_ark(plaintext: &[u8]) -> Result<Secret<32>> {
    let mut decoded = decode(ObjectType::Ark, plaintext)?;
    let ark = bytes_of(&decoded.map, "ark").and_then(Secret::copy_from);
    decoded.map.zeroize();
    ark
}
