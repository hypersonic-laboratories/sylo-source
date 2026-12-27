//! SHA-256 and HKDF-SHA-256 with no salt and 32 bytes out (crypto objects spec, rule 13), and the tagged inputs, ids and key ids built from
//! them (rules 10 to 12).

use alloc::vec::Vec;

use hkdf::Hkdf;
use sha2::{Digest, Sha256};

use crate::cbor::{self, Value};
use crate::error::{Code, Result};
use crate::secret::Secret;

/// The length of a hash, an id, a key id and every HKDF output here.
pub const HASH_LEN: usize = 32;

/// H(x): SHA-256 of `data`.
pub fn sha256(data: &[u8]) -> [u8; HASH_LEN] {
    Sha256::digest(data).into()
}

/// HKDF(ikm, info): HKDF-SHA-256 with no salt, giving 32 bytes, written straight into a [`Secret`] so the output never sits on the stack.
///
/// # Errors
/// [`Code::Internal`] if HKDF refuses a 32-byte output, which it never does.
pub fn hkdf(ikm: &[u8], info: &[u8]) -> Result<Secret<HASH_LEN>> {
    let mut out = Secret::zeroed();
    Hkdf::<Sha256>::new(None, ikm).expand(info, out.expose_mut()).map_err(|_| Code::Internal)?;
    Ok(out)
}

/// The tags of the crypto objects spec's rule 10 table and of the backend API, key release and people specs' own, each with one use.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tag {
    /// Ids (rule 11).
    Id,
    /// Key ids (rule 12).
    KeyId,
    /// What a signature signs (rule 46).
    Signed,
    /// The identity key from the ARK (rule 21).
    IdentityKey,
    /// The data key from the ARK (rule 22).
    DataKey,
    /// A scope secret from the data key (rule 27).
    ScopeSecret,
    /// A recipient's authentication key (rule 28).
    AuthKey,
    /// The recovery recipient secret from the recovery entropy (rule 28).
    RecoveryKey,
    /// HPKE `info` when a file key is wrapped (rule 36).
    FileKey,
    /// HKDF `info` of the payload key (rule 37).
    Payload,
    /// The idempotency key of each use of an approval (rule 79).
    Use,
    /// A request digest (rule 96).
    Request,
    /// An activation's signing key from its recipient secret (rule 102).
    ActivationSign,
    /// The hash of a device entry a device-change statement adds (rule 114).
    DeviceEntry,
    /// The pairing handshake's channel identifier (rule 106).
    Pair,
    /// The pairing key, from the handshake's output (rule 107).
    PairKey,
    /// A pairing box's key (rule 107).
    PairBox,
    /// An Unlock Log entry's hash (backend API spec, rule 66).
    UnlockLog,
    /// What a log pin's signature covers (backend API spec, rule 75).
    UnlockLogPin,
    /// What the restore key signs (backend API spec, rule 41).
    RestoreHandoff,
    /// The key-release Worker's signing key from a master secret (key release spec, rule 2).
    KeyReleaseSign,
    /// The key-release Worker's recipient secret from a master secret (key release spec, rule 2).
    KeyReleaseRecipient,
    /// A device's own sealed storage, which never leaves the device (`crate::vault`); no spec defines it, as no other party reads it.
    DeviceVault,
    /// A phone's notice keys sealed for its notification extension (`crate::notice_keys`), which never leave the phone; no spec defines it, as
    /// no other party reads it.
    NoticeKeys,
    /// The key a phone's notification code opens alerts with, sealed to it (rule 382).
    AlertKeys,
    /// A card's reference, which a purchase from the card store names in place of the card (rule 153).
    CardRef,
    /// HPKE `info` when a recording part's key is wrapped (rule 170).
    PartKey,
    /// A sealed segment's associated data (rule 171).
    Segment,
    /// HPKE `info` when a backup's content key is wrapped (rule 231).
    BackupKey,
    /// A backup's sealed segment's associated data (rule 232).
    BackupSegment,
    /// The salt a web device's passkey PRF is evaluated over (rule 252).
    WebPrf,
    /// HKDF `info` of the key a web device's secrets are sealed under at rest (rule 252).
    WebAtRest,
    /// An activation's channel key from its recipient secret (rule 268).
    HomeChannelKey,
    /// A home channel's prologue (rule 272).
    HomeChannel,
    /// HKDF `info` of an epoch link's pad (rule 291).
    EpochLink,
    /// HKDF `info` of an app seal's payload key (rule 302).
    AppSeal,
    /// An item key's wrap to a lock's public key (rule 304).
    LockItem,
    /// HKDF `info` of a locked item's seal key (rule 304).
    FolderSeal,
    /// The items a lock statement covers (rule 305).
    LockItems,
    /// An item key's release to one Durable Object (rule 306).
    LockRelease,
    /// HKDF `info` of a password wrap's key (rule 307).
    LockPwWrap,
    /// HKDF `info` of the key-release Worker's lock key (key release spec, rule 73).
    KeyReleaseLock,
    /// HKDF `info` of the key the Worker's answer for a password is made with (key release spec, rule 73).
    KeyReleaseLockPw,
    /// The message the Worker's answer for a password is made over (key release spec, rule 74).
    LockPw,
    /// HPKE `info` of a password request sealed to the Worker's lock key (rule 307).
    LockPwRequest,
    /// HPKE `info` of the Worker's answer sealed to a request's one-time key (rule 307).
    LockPwAnswer,
    /// HKDF `info` of an invite's lookup key (people spec, rule 25).
    InviteLookup,
    /// The hash of an invite's lookup key, its lookup (people spec, rule 25).
    InviteLookupHash,
    /// HKDF `info` of an invite's MAC key (people spec, rule 26).
    InviteMac,
    /// What a redeemer's join proof was made over until the people spec's 1.6 (rule 28); kept for its vectors alone.
    InviteJoin,
    /// What a redeemer's join proof is made over from the people spec's 1.6, binding its first id (rule 28).
    InviteAccept,
    /// HKDF `info` of an invite's contact key (people spec, rule 54).
    ContactKey,
    /// HKDF `info` of a contact card box's key, from its `n` (people spec, rule 56).
    ContactCard,
    /// The associated data of a contact card box: its writer, reader, invite and `rev` (people spec, rule 56).
    ContactCardAd,
    /// HKDF `info` of a contact photo box's key, from its `n` (people spec, rule 62).
    ContactPhoto,
    /// The associated data of a contact photo box: its writer, reader, invite and `rev` (people spec, rule 62).
    ContactPhotoAd,
    /// An account's safety code (people spec, rule 33).
    SafetyCode,
    /// The recovery signing key from the recovery entropy (rule 330).
    RecoverySign,
    /// The hash a trust or rotate statement names: a head's body without its statements and without `pop` (rule 332).
    HeadDigest,
    /// What a rotation head's `pop` signs (rule 336).
    RotatePop,
    /// A `peers` epoch's peer signing key from its scope secret (rule 345).
    PeerSign,
    /// How a line statement names a head without giving its id (rule 356).
    PeerLineHead,
    /// The talk recipient's secret from the talk secret (rule 372).
    TalkSeal,
    /// The talk signing key's seed from the talk secret (rule 372).
    TalkSign,
    /// The alert recipient's secret from the alert secret (rule 372).
    TalkAlert,
    /// A direct chat's name from its two account ids (rule 377).
    DirectChat,
    /// A chat's running hash after one more message (rule 377).
    ChatRun,
    /// What a key set says of the chat secret in its boxes (rule 378).
    ChatKeyCheck,
    /// What a `make` or `rename` says of a group's name (rule 387).
    GroupName,
    /// What a `make`, `join` or `name` says of the name its signer gives themselves (rule 387).
    MemberName,
    /// An invite's join key (rule 387).
    GroupJoin,
}

impl Tag {
    /// The tag's text.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Id => "sylo/v1/id",
            Self::KeyId => "sylo/v1/key-id",
            Self::Signed => "sylo/v1/signed",
            Self::IdentityKey => "sylo/v1/identity-key",
            Self::DataKey => "sylo/v1/data-key",
            Self::ScopeSecret => "sylo/v1/scope-secret",
            Self::AuthKey => "sylo/v1/auth-key",
            Self::RecoveryKey => "sylo/v1/recovery-key",
            Self::FileKey => "sylo/v1/file-key",
            Self::Payload => "sylo/v1/payload",
            Self::Use => "sylo/v1/use",
            Self::Request => "sylo/v1/request",
            Self::ActivationSign => "sylo/v1/activation-sign",
            Self::DeviceEntry => "sylo/v1/device-entry",
            Self::Pair => "sylo/v1/pair",
            Self::PairKey => "sylo/v1/pair-key",
            Self::PairBox => "sylo/v1/pair-box",
            Self::UnlockLog => "sylo/v1/unlock-log",
            Self::UnlockLogPin => "sylo/v1/unlock-log-pin",
            Self::RestoreHandoff => "sylo/v1/restore-handoff",
            Self::KeyReleaseSign => "sylo/v1/keyrelease-sign",
            Self::KeyReleaseRecipient => "sylo/v1/keyrelease-recipient",
            Self::DeviceVault => "sylo/v1/device-vault",
            Self::NoticeKeys => "sylo/v1/notice-keys",
            Self::AlertKeys => "sylo/v1/alert-keys",
            Self::CardRef => "sylo/v1/card-ref",
            Self::PartKey => "sylo/v1/part-key",
            Self::Segment => "sylo/v1/segment",
            Self::BackupKey => "sylo/v1/backup-key",
            Self::BackupSegment => "sylo/v1/backup-segment",
            Self::WebPrf => "sylo/v1/web-prf",
            Self::WebAtRest => "sylo/v1/web-at-rest",
            Self::HomeChannelKey => "sylo/v1/home-channel-key",
            Self::HomeChannel => "sylo/v1/home-channel",
            Self::EpochLink => "sylo/v1/epoch-link",
            Self::AppSeal => "sylo/v1/app-seal",
            Self::LockItem => "sylo/v1/lock-item",
            Self::FolderSeal => "sylo/v1/folder-seal",
            Self::LockItems => "sylo/v1/lock-items",
            Self::LockRelease => "sylo/v1/lock-release",
            Self::LockPwWrap => "sylo/v1/lock-pw-wrap",
            Self::KeyReleaseLock => "sylo/v1/keyrelease-lock",
            Self::KeyReleaseLockPw => "sylo/v1/keyrelease-lock-pw",
            Self::LockPw => "sylo/v1/lock-pw",
            Self::LockPwRequest => "sylo/v1/lock-pw-request",
            Self::LockPwAnswer => "sylo/v1/lock-pw-answer",
            Self::InviteLookup => "sylo/v1/invite-lookup",
            Self::InviteLookupHash => "sylo/v1/invite-lookup-hash",
            Self::InviteMac => "sylo/v1/invite-mac",
            Self::InviteJoin => "sylo/v1/invite-join",
            Self::InviteAccept => "sylo/v1/invite-accept",
            Self::ContactKey => "sylo/v1/contact-key",
            Self::ContactCard => "sylo/v1/contact-card",
            Self::ContactCardAd => "sylo/v1/contact-card-ad",
            Self::ContactPhoto => "sylo/v1/contact-photo",
            Self::ContactPhotoAd => "sylo/v1/contact-photo-ad",
            Self::SafetyCode => "sylo/v1/safety-code",
            Self::RecoverySign => "sylo/v1/recovery-sign",
            Self::HeadDigest => "sylo/v1/head-digest",
            Self::RotatePop => "sylo/v1/rotate-pop",
            Self::PeerSign => "sylo/v1/peer-sign",
            Self::PeerLineHead => "sylo/v1/peer-line-head",
            Self::TalkSeal => "sylo/v1/talk-seal",
            Self::TalkSign => "sylo/v1/talk-sign",
            Self::TalkAlert => "sylo/v1/talk-alert",
            Self::DirectChat => "sylo/v1/direct-chat",
            Self::ChatRun => "sylo/v1/chat-run",
            Self::ChatKeyCheck => "sylo/v1/chat-key-check",
            Self::GroupName => "sylo/v1/group-name",
            Self::MemberName => "sylo/v1/member-name",
            Self::GroupJoin => "sylo/v1/group-join",
        }
    }
}

/// T(tag, items...): the canonical CBOR of the array of the tag and its items (rule 10).
///
/// # Errors
/// [`Code::Malformed`] if an item isn't a value of the profile, as [`cbor::encode`] says.
pub fn tagged(tag: Tag, items: &[Value]) -> Result<Vec<u8>> {
    let mut array = Vec::with_capacity(items.len().saturating_add(1));
    array.push(Value::text(tag.as_str()));
    array.extend_from_slice(items);
    cbor::encode(&Value::Array(array))
}

/// The id of an object: `H(T("sylo/v1/id", bytes))` (rule 11). For a signed object, `bytes` is its body.
///
/// # Errors
/// [`Code::Internal`] if `bytes` is too long to encode, which no input within a limit is.
pub fn object_id(bytes: &[u8]) -> Result<[u8; HASH_LEN]> {
    Ok(sha256(&tagged(Tag::Id, &[Value::bytes(bytes)])?))
}

/// How a key id names its key's algorithm: a KEM by its integer id, a signature algorithm by its name (rule 12).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyAlg<'a> {
    /// A KEM id from 1 to 65535.
    Kem(u16),
    /// A signature algorithm's name, such as `ed25519` or `es256`, or any name a bundle's key entry carries.
    Named(&'a str),
}

/// The key id of a public key: `H(T("sylo/v1/key-id", alg, pk))` (rule 12).
///
/// # Errors
/// As [`object_id`].
pub fn key_id(alg: KeyAlg<'_>, pk: &[u8]) -> Result<[u8; HASH_LEN]> {
    let alg = match alg {
        KeyAlg::Kem(kem) => Value::Int(i64::from(kem)),
        KeyAlg::Named(name) => Value::text(name),
    };
    Ok(sha256(&tagged(Tag::KeyId, &[alg, Value::bytes(pk)])?))
}

/// The idempotency key of use `n` of an approval whose action's `idem` is `idem`: `H(T("sylo/v1/use", idem, n))` (rule 79).
///
/// # Errors
/// [`Code::Internal`] for an `idem` that isn't 16 bytes, or an `n` outside 1 to 100, the largest `count` an approval allows (rule 77).
pub fn use_key(idem: &[u8], n: u64) -> Result<[u8; HASH_LEN]> {
    let n = i64::try_from(n).ok().filter(|n| (1..=100).contains(n)).ok_or(Code::Internal)?;
    if idem.len() != 16 {
        return Err(Code::Internal);
    }
    Ok(sha256(&tagged(Tag::Use, &[Value::bytes(idem), Value::Int(n)])?))
}

/// What a signature signs: `T("sylo/v1/signed", body)` (rule 46).
///
/// # Errors
/// As [`object_id`].
pub fn signed_input(body: &[u8]) -> Result<Vec<u8>> {
    tagged(Tag::Signed, &[Value::bytes(body)])
}
