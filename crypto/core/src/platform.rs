//! A device whose signing keys the platform holds (crypto objects spec, rule 31): on phones, in the Secure Enclave, `StrongBox` or the TEE; on
//! a Mac in the Secure Enclave; on Windows in the TPM; and where a platform has no secure hardware for them, in software, which the device's
//! entry says (`soft`, rule 244). The core holds the account's ARK, the device's id and its keys' public halves; it builds the bytes each key
//! signs, the platform signs them, and the core takes the signature back, checks it under the key's entry and finishes the object. What it
//! keeps between launches it seals to the platform's vault key ([`crate::vault`]).

use alloc::string::String;
use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::cbor::{self, Map, Value};
use crate::chain::Chain;
use crate::ed25519::Seed;
use crate::envelope::{Authentication, Opened};
use crate::error::{Code, Result};
use crate::es256::{self, PUBLIC_LEN};
use crate::hash::{self, HASH_LEN};
use crate::keys::Ark;
use crate::line;
use crate::make;
use crate::object::{self, Intent, Marker, ObjectType, Role};
use crate::random::Random;
use crate::root::{EpochPlan, Root, es256_kid};
use crate::rotate;
use crate::secret::Secret;
use crate::server::Binding;
use crate::talk::{self, Waiting};
use crate::unlock_log::{self, CarriedPin, Head};
use crate::vault::{self, Blind};

/// The objects the home keeper signs with the background key while nobody is at the computer, and only those: a view offer is never among
/// them, as the home runtime is the party a sealed view excludes (rule 207).
pub const UNATTENDED_TYPES: [ObjectType; 5] =
    [ObjectType::HostProof, ObjectType::HomeTicket, ObjectType::TunnelProof, ObjectType::HomeReceipt, ObjectType::HomeManifest];

/// What a device's background key alone signs (rule 297): the unattended objects and request proofs, none of which needs the account's keys.
pub const BACKGROUND_ALONE: [ObjectType; 6] =
    [ObjectType::HostProof, ObjectType::HomeTicket, ObjectType::TunnelProof, ObjectType::HomeReceipt, ObjectType::HomeManifest, ObjectType::RequestProof];

/// The `type` of what a platform device keeps in its vault.
const KEPT_TYPE: &str = "platform-device";
/// The kept device's member for the talk keys its rotation made, there until they are stored (rule 383).
const TALK: &str = "talk";
/// The largest kept device: an ARK, an id, three keys, a marker, a pinned install's server, account and mark, and a rotation's talk keys with
/// their card, with room to spare.
const KEPT_LIMIT: usize = 2048;

/// One of a platform device's keys: its role and its public half, uncompressed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlatformKey {
    /// The key's role.
    pub role: Role,
    /// Its public key: 65 bytes, `0x04`, x and y.
    pub public: [u8; PUBLIC_LEN],
}

/// What the platform is to sign for an object: the object's body, and the message its key signs over, `T("sylo/v1/signed", body)` (rule 46),
/// which ES256 hashes once with SHA-256 (rule 15).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Prepared {
    /// The body, which [`PlatformDevice::finish`] takes back with the signature.
    pub body: Vec<u8>,
    /// The bytes the platform's key signs.
    pub message: Vec<u8>,
}

/// A platform device: the account's ARK, its id, and the public halves of the keys the platform holds for it.
#[derive(Debug)]
pub struct PlatformDevice {
    root: Root,
    id: [u8; 16],
    keys: Vec<PlatformKey>,
    marker: Option<Marker>,
    talk: Option<Waiting>,
}

/// What a rotation leaves a platform device with (rule 340).
pub struct RotatedDevice {
    /// This device as the rotation head lists it: its keys, a new `id` and the new ARK.
    pub device: PlatformDevice,
    /// The rotation head, to post with its wrap in one request.
    pub head: Vec<u8>,
    /// The rotation's handoff, on an account that has a line (rule 357): stored with the new ARK and posted with the head.
    pub handoff: Option<Vec<u8>>,
    /// The card of the `peers` rotation epoch (rule 348), on an account that has a line and whose head lists `peers`.
    pub card: Option<Vec<u8>>,
    /// The new ARK's wrap, when the head names one.
    pub wrap: Option<Vec<u8>>,
    /// New words, when the rotation made them: shown once, then dropped.
    pub words: Option<Zeroizing<String>>,
}

impl core::fmt::Debug for RotatedDevice {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        // Never its words.
        f.debug_struct("RotatedDevice").field("device", &self.device).finish_non_exhaustive()
    }
}

/// Checks a device's keys as rules 15 and 59 have them: each a valid ES256 public key, none twice, exactly one `background` key, at most one
/// `biometric` and one `passcode` key, and at least one of those two. Gives them in role order.
pub(crate) fn checked(mut keys: Vec<PlatformKey>) -> Result<Vec<PlatformKey>> {
    if keys.iter().any(|key| !es256::public_valid(&key.public)) {
        return Err(Code::InvalidKey);
    }
    keys.sort_by_key(|key| key.role);
    let count = |role: Role| keys.iter().filter(|key| key.role == role).count();
    let distinct = keys.iter().enumerate().all(|(at, key)| keys.iter().skip(at.saturating_add(1)).all(|other| other.public != key.public));
    let presence = count(Role::Biometric).saturating_add(count(Role::Passcode));
    if count(Role::Background) != 1 || count(Role::Biometric) > 1 || count(Role::Passcode) > 1 || presence == 0 || !distinct {
        return Err(Code::InvalidObject);
    }
    Ok(keys)
}

/// Checks a marker against a device's keys (rule 244): a device marked `soft` has no `biometric` key, since the check of the person there is
/// the app's, not the key's.
pub(crate) fn check_marker(keys: &[PlatformKey], marker: Option<Marker>) -> Result<()> {
    if marker == Some(Marker::Soft) && keys.iter().any(|key| key.role == Role::Biometric) {
        return Err(Code::InvalidObject);
    }
    Ok(())
}

/// Whether an object of `kind` with these members needs a presence key (rule 32): an approval, a device-change statement, a
/// Transcendence envelope, a pre-approval, and a routine or task intent.
fn needs_presence(kind: ObjectType, decoded: &object::Decoded) -> Result<bool> {
    Ok(match kind {
        ObjectType::Approval
        | ObjectType::DeviceChange
        | ObjectType::Transcendence
        | ObjectType::Preapproval
        | ObjectType::WebJoin
        | ObjectType::WebUnlock
        | ObjectType::HomeStatement
        | ObjectType::LockOpen
        | ObjectType::LockPut
        | ObjectType::LockPw
        | ObjectType::Trust
        | ObjectType::Rotate
        | ObjectType::PeerLine
        | ObjectType::HomeMove => true,
        // Turning Remote on loosens, so it needs the person; turning it off tightens, and the background key may sign that (rule 308).
        ObjectType::RemoteGrant => decoded.map.get("on").and_then(Value::as_bool) == Some(true),
        ObjectType::Intent => Intent::from_decoded(decoded)?.needs_presence(),
        ObjectType::Envelope
        | ObjectType::ActivationKey
        | ObjectType::ScopeKeys
        | ObjectType::Ark
        | ObjectType::Action
        | ObjectType::Bundle
        | ObjectType::Connection
        | ObjectType::Receipt
        | ObjectType::RequestProof
        | ObjectType::ActivationRequest
        | ObjectType::Cancel
        | ObjectType::UnlockLogEntry
        | ObjectType::PairBox
        | ObjectType::PairOffer
        | ObjectType::PairTransfer
        | ObjectType::Companion
        | ObjectType::HandsProof
        | ObjectType::VaultItem
        | ObjectType::PodLogin
        | ObjectType::FillKey
        | ObjectType::HostFillKey
        | ObjectType::Fill
        | ObjectType::VoiceConsent
        | ObjectType::ViewOffer
        | ObjectType::ViewReply
        | ObjectType::Allowances
        | ObjectType::PreapprovalRenewal
        | ObjectType::HubHead
        | ObjectType::HostProof
        | ObjectType::WebResume
        | ObjectType::HomeTicket
        | ObjectType::TunnelProof
        | ObjectType::ChannelProof
        | ObjectType::HomeReceipt
        | ObjectType::HomeManifest
        | ObjectType::PeerCard
        | ObjectType::PeerItem
        | ObjectType::ContactPin
        | ObjectType::ServerProof
        | ObjectType::TalkCard
        | ObjectType::ChatKeys
        | ObjectType::ChatMessage
        | ObjectType::ChatRemoval
        | ObjectType::ChatCard
        | ObjectType::ChatAlert
        | ObjectType::ChatMember => false,
    })
}

impl PlatformDevice {
    /// A new device for a new account, with the keys the platform made for it: a fresh ARK and device id.
    ///
    /// # Errors
    /// As [`PlatformDevice::from_root`]; [`Code::Internal`] if `random` fails.
    pub fn generate(keys: Vec<PlatformKey>, random: &mut dyn Random) -> Result<Self> {
        Self::from_root(Root::generate(random)?, keys, random)
    }

    /// A new device of the account `root` holds the ARK of, with the keys the platform made for it and a fresh device id: a device recovered
    /// with the recovery words, or one taking over from a dev device on the same phone.
    ///
    /// # Errors
    /// [`Code::InvalidKey`] for a key that isn't a valid ES256 public key; [`Code::InvalidObject`] for keys rule 59 refuses; [`Code::Internal`]
    /// if `random` fails.
    pub fn from_root(root: Root, keys: Vec<PlatformKey>, random: &mut dyn Random) -> Result<Self> {
        let keys = checked(keys)?;
        let mut id = [0u8; 16];
        random.fill(&mut id)?;
        Ok(Self { root, id, keys, marker: None, talk: None })
    }

    /// A device recovering the account with its recovery words (rule 90): the ARK from the wrap, checked against the chain's identity, with
    /// the keys the platform made for it and a new device id, which a head the device then signs adds to the bundle.
    ///
    /// # Errors
    /// Rule 30's codes for the words; rule 41's for the wrap, authentication required; [`Code::KeyMismatch`] for another account's ARK; then as
    /// [`PlatformDevice::from_root`].
    pub fn recover(chain: &Chain, words: &str, wrap: &[u8], keys: Vec<PlatformKey>, random: &mut dyn Random) -> Result<Self> {
        Self::from_root(Root::recover(chain, words, wrap)?, keys, random)
    }

    /// A device that joined the account by pairing (rule 112): the ARK its transfer carried, and the id and keys it offered, which the
    /// transfer's head lists.
    ///
    /// # Errors
    /// As [`PlatformDevice::from_root`], but for the generator.
    pub fn joined(root: Root, id: [u8; 16], keys: Vec<PlatformKey>) -> Result<Self> {
        Ok(Self { root, id, keys: checked(keys)?, marker: None, talk: None })
    }

    /// The device with the marker its entry carries (rules 57 and 244): `soft` where its platform made its keys in software, `dev` where a
    /// development build did, none in secure hardware.
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for `soft` on a device with a `biometric` key.
    pub fn marked(mut self, marker: Option<Marker>) -> Result<Self> {
        check_marker(&self.keys, marker)?;
        self.marker = marker;
        Ok(self)
    }

    /// The marker its entry carries, if any.
    pub const fn marker(&self) -> Option<Marker> {
        self.marker
    }

    /// The device's id.
    pub fn id(&self) -> &[u8; 16] {
        &self.id
    }

    /// The account's ARK as this device holds it.
    pub fn root(&self) -> &Root {
        &self.root
    }

    /// The account's ARK as this device holds it, to bind to its instance's server and account (rule 367).
    pub fn root_mut(&mut self) -> &mut Root {
        &mut self.root
    }

    /// The device's keys, in role order.
    pub fn keys(&self) -> &[PlatformKey] {
        &self.keys
    }

    /// The public key of `role`.
    ///
    /// # Errors
    /// [`Code::UnknownKey`] for a role this device has no key of.
    pub fn key(&self, role: Role) -> Result<&[u8; PUBLIC_LEN]> {
        self.keys.iter().find(|key| key.role == role).map(|key| &key.public).ok_or(Code::UnknownKey)
    }

    /// The key id of the device's key of `role`.
    ///
    /// # Errors
    /// As [`PlatformDevice::key`].
    pub fn kid(&self, role: Role) -> Result<[u8; HASH_LEN]> {
        es256_kid(self.key(role)?)
    }

    /// The identity key (rule 21).
    ///
    /// # Errors
    /// [`Code::Internal`] only if HKDF fails.
    pub fn identity(&self) -> Result<Seed> {
        self.root.identity()
    }

    /// The device's entry in a head (rule 57): its id and its keys, with no `dev`.
    ///
    /// # Errors
    /// [`Code::Internal`] only on a builder bug.
    pub fn device_entry(&self) -> Result<Value> {
        let keys = self
            .keys
            .iter()
            .map(|key| {
                Ok(Value::Map(Map::new().with("role", Value::text(key.role.name()))?.with("alg", Value::text("es256"))?.with("pk", Value::bytes(&key.public))?))
            })
            .collect::<Result<Vec<_>>>()?;
        let entry = Map::new().with("id", Value::bytes(&self.id))?.with("keys", Value::Array(keys))?;
        Ok(Value::Map(with_marker(entry, self.marker)?))
    }

    /// Whether a head's members list this device: an entry with its id.
    pub fn listed_in(&self, members: &Map) -> bool {
        members.get("devices").and_then(Value::as_array).is_some_and(|devices| {
            devices.iter().filter_map(Value::as_map).any(|device| device.get("id").and_then(Value::as_bytes) == Some(self.id.as_slice()))
        })
    }

    /// An epoch entry (rule 61) for a scope epoch: the recipient its scope secret gives.
    ///
    /// # Errors
    /// [`Code::Internal`] only if a derivation fails.
    pub fn epoch_entry(&self, plan: &EpochPlan) -> Result<Value> {
        self.root.epoch_entry(plan)
    }

    /// The account's genesis head (rule 55): the identity key, this device alone, and the epochs `plans` list, in scope order.
    ///
    /// # Errors
    /// The codes rule 48 refuses the head with; [`Code::Internal`] if signing fails.
    pub fn genesis(&self, at: u64, plans: &[EpochPlan], random: &mut dyn Random) -> Result<Vec<u8>> {
        self.root.genesis(self.device_entry()?, at, plans, random)
    }

    /// A head of any body the caller assembles, signed with the identity key (rule 55), which must list this device.
    ///
    /// # Errors
    /// [`Code::Internal`] for a head that doesn't list this device, or that lists an epoch of `vault` without the vault's security version
    /// (rule 141); the codes rule 48 refuses the head with.
    pub fn sign_head(&self, members: &Map, random: &mut dyn Random) -> Result<Vec<u8>> {
        if !self.listed_in(members) {
            return Err(Code::Internal);
        }
        self.root.sign_head(members, random)
    }

    /// What the platform signs for an object of `kind` with this device's key of `role`: a connection proof, request proof, intent, cancel
    /// statement, approval, host proof or another object a device key signs. `v`, `type` and `by` are filled in, and the object is checked
    /// as rule 48 checks it before the platform is asked.
    ///
    /// # Errors
    /// [`Code::Internal`] for a type no device key signs; [`Code::UnknownKey`] for a role this device has no key of; the codes rule 48 refuses
    /// the object with; [`Code::WrongKeyRole`] for a background key where rule 32 needs a presence key, or a presence key for a host proof,
    /// which only the background key signs (rule 239).
    pub fn prepare(&self, kind: ObjectType, members: &Map, role: Role) -> Result<Prepared> {
        let signed_by_device = [
            ObjectType::Connection,
            ObjectType::RequestProof,
            ObjectType::Intent,
            ObjectType::Cancel,
            ObjectType::Approval,
            ObjectType::DeviceChange,
            ObjectType::VoiceConsent,
            ObjectType::Transcendence,
            ObjectType::ViewOffer,
            ObjectType::Preapproval,
            ObjectType::PreapprovalRenewal,
            ObjectType::RemoteGrant,
            ObjectType::HostProof,
            ObjectType::HomeStatement,
            ObjectType::HomeTicket,
            ObjectType::TunnelProof,
            ObjectType::ChannelProof,
            ObjectType::HomeMove,
            ObjectType::HomeReceipt,
            ObjectType::HomeManifest,
            ObjectType::LockOpen,
            ObjectType::LockPut,
            ObjectType::LockPw,
            ObjectType::Trust,
            ObjectType::Rotate,
            ObjectType::ContactPin,
            ObjectType::PeerLine,
        ];
        if !signed_by_device.contains(&kind) {
            return Err(Code::Internal);
        }
        // Only a `biometric` key is ever a trusted signer among a device's keys (rule 331): a passcode alone signs no statement on a head,
        // and no line statement (rule 32).
        if matches!(kind, ObjectType::Trust | ObjectType::Rotate | ObjectType::PeerLine) && role != Role::Biometric {
            return Err(Code::WrongKeyRole);
        }
        if kind == ObjectType::PeerLine {
            return prepare_line_statement(members, self.key(role)?);
        }
        // A host proves itself each time it connects, without asking: no presence key ever signs one (rule 239); nor a home's tickets,
        // tunnel proofs, receipts and manifests, which the keeper signs while nobody is at the computer (rules 268, 270, 280 and 283).
        if UNATTENDED_TYPES.contains(&kind) && role != Role::Background {
            return Err(Code::WrongKeyRole);
        }
        let (prepared, decoded) = prepare_as(kind, members, &self.kid(role)?)?;
        // An approval marked `!acting` (rule 243, from 1.42) is the one approval the background key signs: the host's own Ask took the yes.
        let acting_approval = kind == ObjectType::Approval && crate::host::is_acting(&decoded.map);
        if needs_presence(kind, &decoded)? && !role.is_presence() && !(acting_approval && role == Role::Background) {
            return Err(Code::WrongKeyRole);
        }
        Ok(prepared)
    }

    /// Finishes an object [`PlatformDevice::prepare`] made, with the platform's DER signature: converted to r and s with a low s (rule 15),
    /// checked under this device's key of `role`, and the signed object decoded as rule 48 says.
    ///
    /// # Errors
    /// [`Code::UnknownKey`] for a role this device has no key of, or a body another key is named in ([`Code::KeyMismatch`] for a line
    /// statement's); the codes rule 48 refuses the body with;
    /// [`Code::BadSignature`] for a signature that isn't DER or doesn't verify under the key.
    pub fn finish(&self, kind: ObjectType, role: Role, body: &[u8], der: &[u8]) -> Result<Vec<u8>> {
        if kind == ObjectType::PeerLine {
            // As `prepare` has it: of a device's keys only its `biometric` key signs a line statement (rule 32).
            if role != Role::Biometric {
                return Err(Code::WrongKeyRole);
            }
            return finish_line_statement(self.key(role)?, body, der);
        }
        finish_as(kind, self.key(role)?, body, der)
    }

    /// Signs a head that changes the trusted set, on an account that has a line, and holds it back until its `set` statement is signed
    /// (rule 357): `line` is the account's whole line as the backend serves it, checked against the chain before anything is signed. The
    /// trusted signer that signed the head's authority, or its device-change statement, then signs [`line::Act::members`]: this device's `biometric` key through [`PlatformDevice::prepare`] and
    /// [`PlatformDevice::finish`], or the recovery signing key through [`line::Act::sign`].
    ///
    /// # Errors
    /// As [`line::verify_own_line`] for `line`, then as [`PlatformDevice::sign_head`], rules 65 and 66 for the head, and [`line::Act`]'s own refusals.
    pub fn sign_head_on_line<L: AsRef<[u8]>>(&self, members: &Map, chain: &Chain, line: &[L], at: u64, random: &mut dyn Random) -> Result<line::Act> {
        // The line is checked first, and once: no head is signed on a tip the chain doesn't bear out.
        let tip = line::tip_of(chain, line)?;
        let head = self.sign_head(members, random)?;
        let mut after = chain.clone();
        after.extend(&head)?;
        line::Act::stating(&after, head, tip, at)
    }

    /// What this device's `biometric` key signs for a statement of the members given, but `v`, `type` and `key` (rule 356): a first
    /// statement's ([`line::first_members`]), or the one a held head waits for ([`line::Act::members`], [`rotate::Held::handoff_members`]).
    ///
    /// # Errors
    /// As [`PlatformDevice::prepare`] for a line statement.
    pub fn prepare_line(&self, members: &Map) -> Result<Prepared> {
        self.prepare(ObjectType::PeerLine, members, Role::Biometric)
    }

    /// Begins a rotation from this device (rule 340): a new ARK, this device's entry under a new `id`, and the rotation head but for its
    /// last signatures. With a `biometric` authority, [`PlatformDevice::prepare_rotation`] gives what that key signs.
    ///
    /// # Errors
    /// As [`rotate::begin`].
    pub fn begin_rotation(&self, chain: &Chain, plan: &rotate::Plan<'_>, random: &mut dyn Random) -> Result<rotate::Pending> {
        rotate::begin(&self.root, chain, &self.device_entry()?, plan, random)
    }

    /// [`PlatformDevice::begin_rotation`] on an account that has a line (rule 357): `line` is the account's whole line as the backend
    /// serves it. The rotation then makes its handoff and its new card with the head.
    ///
    /// # Errors
    /// As [`rotate::begin_on_line`].
    pub fn begin_rotation_on_line<L: AsRef<[u8]>>(
        &self,
        chain: &Chain,
        plan: &rotate::Plan<'_>,
        line: &[L],
        random: &mut dyn Random,
    ) -> Result<rotate::Pending> {
        rotate::begin_on_line(&self.root, chain, &self.device_entry()?, plan, line, random)
    }

    /// The rotate statement this device's `biometric` key signs for a rotation it began, when that key is its authority; `None` for a
    /// rotation the words sign.
    ///
    /// # Errors
    /// As [`PlatformDevice::prepare`].
    pub fn prepare_rotation(&self, pending: &rotate::Pending) -> Result<Option<Prepared>> {
        pending.statement_members()?.map(|members| self.prepare(ObjectType::Rotate, &members, Role::Biometric)).transpose()
    }

    /// Finishes a rotation this device began: `signed` is the rotate statement's body and the platform's DER signature of it, for a
    /// `biometric` authority. It gives the head, signed by the identity the rotation replaces and checked to extend `chain`, the wrap to
    /// post with it, and this device as the head lists it, holding the new ARK. The caller keeps the old device until the backend's
    /// answer shows the head stored and it has pinned it (rule 340).
    ///
    /// # Errors
    /// As [`PlatformDevice::finish`] for the statement, then as [`rotate::Pending::finish`].
    pub fn finish_rotation(&self, pending: rotate::Pending, chain: &Chain, signed: Option<(&[u8], &[u8])>, random: &mut dyn Random) -> Result<RotatedDevice> {
        self.finish_handoff(self.hold_rotation(pending, chain, signed, random)?, None)
    }

    /// Makes the head of a rotation this device began, as [`PlatformDevice::finish_rotation`] does, and holds it back while its handoff
    /// waits for this device's `biometric` key (rule 357): [`PlatformDevice::prepare_handoff`] gives what that key signs next, under the
    /// same presence check where the platform allows two signatures and under a second prompt where it doesn't. A prompt the person
    /// cancels ends the rotation here, with nothing changed.
    ///
    /// # Errors
    /// As [`PlatformDevice::finish`] for the statement, then as [`rotate::Pending::hold`].
    pub fn hold_rotation(&self, pending: rotate::Pending, chain: &Chain, signed: Option<(&[u8], &[u8])>, random: &mut dyn Random) -> Result<rotate::Held> {
        let statement = signed.map(|(body, der)| self.finish(ObjectType::Rotate, Role::Biometric, body, der)).transpose()?;
        pending.hold(&self.root, chain, statement.as_deref(), random)
    }

    /// The handoff this device's `biometric` key signs for a rotation it holds, when the rotation waits for one; `None` otherwise.
    ///
    /// # Errors
    /// As [`PlatformDevice::prepare`] for a line statement.
    pub fn prepare_handoff(&self, held: &rotate::Held) -> Result<Option<Prepared>> {
        held.handoff_members().map(|members| self.prepare_line(members)).transpose()
    }

    /// Finishes a rotation this device holds: `signed` is the handoff's body and the platform's DER signature of it, when the rotation
    /// waited for one. It gives the head with its handoff and card, and this device as the head lists it.
    ///
    /// # Errors
    /// As [`PlatformDevice::finish`] for the handoff, then as [`rotate::Held::finish`].
    pub fn finish_handoff(&self, held: rotate::Held, signed: Option<(&[u8], &[u8])>) -> Result<RotatedDevice> {
        let handoff = signed.map(|(body, der)| self.finish(ObjectType::PeerLine, Role::Biometric, body, der)).transpose()?;
        let rotated = held.finish(handoff.as_deref())?;
        let device = Self { root: rotated.root, id: rotated.id, keys: self.keys.clone(), marker: self.marker, talk: rotated.talk };
        Ok(RotatedDevice { device, head: rotated.head, handoff: rotated.handoff, card: rotated.card, wrap: rotated.wrap, words: rotated.words })
    }

    /// Intent keys (rule 74): the scope secrets an intent names, sealed to the activation key object `activation`.
    ///
    /// # Errors
    /// As [`Root::seal_intent_keys`].
    pub fn seal_intent_keys(&self, activation: &[u8], intent: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
        self.root.seal_intent_keys(activation, intent, random)
    }

    /// Opens an envelope of `scope` as a device reads one in use (backend API spec, rule 32).
    ///
    /// # Errors
    /// As [`Root::open`].
    pub fn open(&self, chain: &Chain, scope: &str, ctx: &Map, envelope: &[u8], authentication: Authentication) -> Result<Opened> {
        self.root.open(chain, scope, ctx, envelope, authentication)
    }

    /// New recovery words and the ARK wrap they open (rules 30 and 89). The words are a secret: show them, then drop them.
    ///
    /// # Errors
    /// [`Code::Internal`] if `random` fails.
    pub fn recovery(&self, chain: &Chain, random: &mut dyn Random) -> Result<(Zeroizing<String>, Vec<u8>)> {
        self.root.recovery(chain, random)
    }

    /// A deposit (rule 83): the scope secrets a routine, task or renewal intent names, sealed to the key-release Worker's recipient.
    ///
    /// # Errors
    /// As [`Root::deposit`].
    pub fn deposit(&self, keyrelease_pk: &[u8], intent: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
        self.root.deposit(keyrelease_pk, intent, random)
    }

    /// The `intent` entry a device writes to the Unlock Log for an intent it signed (backend API spec, rules 67 and 75 to 76), carrying its
    /// log pin when it has one: the pin, and the background key's DER signature over its [`unlock_log::log_pin_input`].
    ///
    /// # Errors
    /// [`Code::BadSignature`] for a signature that isn't DER or isn't this device's background key's over that pin; then as [`Root::log_entry`].
    pub fn log_entry(&self, chain: &Chain, intent: &[u8], at: u64, now: u64, pin: Option<(Head, &[u8])>, random: &mut dyn Random) -> Result<Vec<u8>> {
        let carried = pin
            .map(|(pin, der)| {
                let sig = es256::from_der(der)?;
                if !es256::verify(self.key(Role::Background)?, &unlock_log::log_pin_input(chain.account(), pin.seq, &pin.hash)?, &sig) {
                    return Err(Code::BadSignature);
                }
                Ok(CarriedPin { seq: pin.seq, hash: pin.hash, by: self.kid(Role::Background)?, sig })
            })
            .transpose()?;
        self.root.log_entry(chain, intent, at, now, carried.as_ref(), random)
    }

    /// Seals `plaintext` authenticated to the scope's current epoch, as a device writes a record or blob.
    ///
    /// # Errors
    /// As [`Root::seal`].
    pub fn seal(&self, chain: &Chain, scope: &str, ctx: &Map, plaintext: &[u8], now: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
        self.root.seal(chain, scope, ctx, plaintext, now, random)
    }

    /// What the device keeps between launches (its ARK, id and keys), sealed to the platform's vault key `vault_pk`.
    ///
    /// # Errors
    /// [`Code::InvalidKey`] for a vault key that isn't a valid P-256 public key; [`Code::Internal`] if `random` fails.
    pub fn seal_vault(&self, vault_pk: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
        let sealed = vault::seal(vault_pk, &self.kept()?, random)?;
        // Sealed with the mark it carries, whatever becomes of the store: that needs no prompt, so a store that fails never blocks it.
        self.root.note_sealed();
        Ok(sealed)
    }

    /// The record [`PlatformDevice::seal_vault`] seals and [`PlatformDevice::read_kept`] reads (rule 367). A device with no talk keys waiting
    /// writes exactly the form of before them, which every earlier core reads.
    pub(crate) fn kept(&self) -> Result<Zeroizing<Vec<u8>>> {
        let keys = self
            .keys
            .iter()
            .map(|key| Ok(Value::Map(Map::new().with("role", Value::text(key.role.name()))?.with("pk", Value::bytes(&key.public))?)))
            .collect::<Result<Vec<_>>>()?;
        let map = Map::new()
            .with("v", Value::Int(1))?
            .with("type", Value::text(KEPT_TYPE))?
            .with("ark", Value::bytes(self.root.expose()))?
            .with("id", Value::bytes(&self.id))?
            .with("keys", Value::Array(keys))?;
        let mut map = with_binding(with_marker(map, self.marker)?, self.root.binding())?;
        if let Some(talk) = &self.talk {
            map.insert(TALK, Value::Map(talk.to_map()?))?;
        }
        Ok(Zeroizing::new(cbor::encode(&Value::Map(map))?))
    }

    /// The talk record and card this device's rotation left to be stored (rule 383), once `chain` holds the rotation's head, at the device's
    /// clock `now`; `None` when none wait. The device stores the record, then the card, and says so with [`PlatformDevice::talk_stored`]. Asked
    /// again before that, it gives the same card and the same record's id, so what was stored already is met again and never doubled.
    ///
    /// # Errors
    /// [`Code::KeyMismatch`] while the chain's current identity isn't this device's; [`talk::verify_own_card`]'s for the card; then as
    /// [`talk::make`].
    pub fn rotated_talk(&self, chain: &Chain, now: u64, random: &mut dyn Random) -> Result<Option<talk::Made>> {
        self.talk.as_ref().map(|talk| talk.record(&self.root, chain, now, random)).transpose()
    }

    /// Drops the talk keys a rotation left once their record and card are stored: the record has them now. The device is then sealed again.
    pub fn talk_stored(&mut self) {
        self.talk = None;
    }

    /// This device's notice keys at `now` ([`crate::notice_keys`]), sealed to `notice_pk`, the key the phone's notification extension holds:
    /// only while the chain's last head lists this device, so a device another one removed hands on nothing more.
    ///
    /// # Errors
    /// [`Code::WrongDevice`] when the last head no longer lists this device; then as [`crate::notice_keys`]'s seal.
    pub fn seal_notice_keys(&self, chain: &Chain, notice_pk: &[u8], now: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
        if !chain.last().devices.iter().any(|device| device.id == self.id) {
            return Err(Code::WrongDevice);
        }
        crate::notice_keys::seal(&self.root, chain, notice_pk, now, random)
    }

    /// The device a vault holds, opened with the platform's answer to [`vault::request`]'s point, on an instance with no server.
    ///
    /// # Errors
    /// As [`PlatformDevice::open_vault_for`].
    pub fn open_vault(blind: &Blind, sealed: &[u8], shared: &[u8]) -> Result<Self> {
        Self::open_vault_for(blind, sealed, shared, None)
    }

    /// The device a vault holds, opened with the platform's answer to [`vault::request`]'s point, on an instance whose server is `server`.
    ///
    /// # Errors
    /// As [`vault::open`]; then as [`PlatformDevice::read_kept`].
    pub fn open_vault_for(blind: &Blind, sealed: &[u8], shared: &[u8], server: Option<&[u8; HASH_LEN]>) -> Result<Self> {
        let plaintext = vault::open(blind, sealed, shared)?;
        Self::read_kept(&plaintext, server)
    }

    /// The device a kept record holds (operation `open_kept_device`, rule 367), reopened on an instance whose server is `server`.
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for a record [`PlatformDevice::seal_vault`] didn't write; then [`Code::WrongServer`] for a record of another
    /// server than the instance's, one with a server on an instance with none, or one with none on an instance with one.
    pub fn read_kept(plaintext: &[u8], server: Option<&[u8; HASH_LEN]>) -> Result<Self> {
        let value = cbor::decode(plaintext, KEPT_LIMIT).map_err(|_| Code::InvalidObject)?;
        let map = value.as_map().ok_or(Code::InvalidObject)?;
        let bytes = |name: &str| map.get(name).and_then(Value::as_bytes).ok_or(Code::InvalidObject);
        // A marker, when the device carries one, is a sixth member, `soft` or `dev`, written as its entry writes it.
        let marker = match (map.get("soft"), map.get("dev")) {
            (None, None) => None,
            (Some(Value::Bool(true)), None) => Some(Marker::Soft),
            (None, Some(Value::Bool(true))) => Some(Marker::Dev),
            _ => return Err(Code::InvalidObject),
        };
        let binding = binding_of(map)?;
        let bound = binding.map_or(0, |binding| 1usize.saturating_add(usize::from(binding.account.is_some())).saturating_add(usize::from(binding.proven)));
        let talk = map.get(TALK).map(|talk| Waiting::of_map(talk.as_map().ok_or(Code::InvalidObject)?)).transpose()?;
        let members = (if marker.is_some() { 6usize } else { 5 }).saturating_add(bound).saturating_add(usize::from(talk.is_some()));
        if map.get("v").and_then(Value::as_int) != Some(1) || map.get("type").and_then(Value::as_text) != Some(KEPT_TYPE) || map.len() != members {
            return Err(Code::InvalidObject);
        }
        let keys = map
            .get("keys")
            .and_then(Value::as_array)
            .ok_or(Code::InvalidObject)?
            .iter()
            .map(|entry| {
                let entry = entry.as_map().filter(|entry| entry.len() == 2).ok_or(Code::InvalidObject)?;
                let role = match entry.get("role").and_then(Value::as_text) {
                    Some("background") => Role::Background,
                    Some("biometric") => Role::Biometric,
                    Some("passcode") => Role::Passcode,
                    _ => return Err(Code::InvalidObject),
                };
                let public = entry.get("pk").and_then(Value::as_bytes).and_then(|pk| pk.try_into().ok()).ok_or(Code::InvalidObject)?;
                Ok(PlatformKey { role, public })
            })
            .collect::<Result<Vec<_>>>()?;
        let ark = Ark::from_secret(Secret::copy_from(bytes("ark")?).map_err(|_| Code::InvalidObject)?);
        let mut device =
            Self { root: Root::from_ark(ark), id: bytes("id")?.try_into().map_err(|_| Code::InvalidObject)?, keys: checked(keys)?, marker: None, talk };
        // Symmetric: a pinned install reopens no record of another server or of none, an unpinned one none that names a server (rule 367).
        if binding.map(|binding| binding.server).as_ref() != server {
            return Err(Code::WrongServer);
        }
        device.root.set_binding(binding);
        device.root.note_sealed();
        device.marked(marker)
    }
}

/// What the key whose id is `by` signs for an object of `kind`: its body from `members` and the message over it, and the body decoded as rule
/// 48 says with a placeholder signature, so every member rule is checked and no signature is.
fn prepare_as(kind: ObjectType, members: &Map, by: &[u8; HASH_LEN]) -> Result<(Prepared, object::Decoded)> {
    let body = make::signed_body(kind, members, by)?;
    let decoded = object::decode(kind, &make::assemble(kind, &body, &[0; es256::SIGNATURE_LEN])?)?;
    let message = hash::signed_input(&body)?;
    Ok((Prepared { body, message }, decoded))
}

/// The object of `kind` that `body` and the platform's DER signature by `public` make: the body decoded as rule 48 says, its `by` that key's
/// id, and the signature converted to r and s with a low s (rule 15) and checked under the key.
fn finish_as(kind: ObjectType, public: &[u8; PUBLIC_LEN], body: &[u8], der: &[u8]) -> Result<Vec<u8>> {
    let decoded = object::decode(kind, &make::assemble(kind, body, &[0; es256::SIGNATURE_LEN])?)?;
    // A line statement names no `by`: it shows the key that signs it (rule 356).
    if kind == ObjectType::PeerLine {
        if decoded.map.get("key") != Some(&line::Signer::Es256(*public).to_value()?) {
            return Err(Code::KeyMismatch);
        }
    } else if decoded.map.get("by").and_then(Value::as_bytes) != Some(es256_kid(public)?.as_slice()) {
        return Err(Code::UnknownKey);
    }
    let signature = es256::from_der(der)?;
    if !es256::verify(public, &hash::signed_input(body)?, &signature) {
        return Err(Code::BadSignature);
    }
    make::assemble(kind, body, &signature)
}

/// What a `biometric` key signs for a line statement (rule 356): the statement's body, with `key` that key, and the message over it. A line
/// statement names no `by`, so members that name a `key` must name this one.
///
/// # Errors
/// [`Code::KeyMismatch`] for members that name another key; the codes rule 48 refuses the statement with.
pub fn prepare_line_statement(members: &Map, public: &[u8; PUBLIC_LEN]) -> Result<Prepared> {
    let body = make::line_body(&line::with_key(members, &line::Signer::Es256(*public))?)?;
    object::decode(ObjectType::PeerLine, &make::assemble(ObjectType::PeerLine, &body, &[0; es256::SIGNATURE_LEN])?)?;
    let message = hash::signed_input(&body)?;
    Ok(Prepared { body, message })
}

/// The line statement that `body` and the platform's DER signature by `public` make: its `key` that key, and the signature checked.
///
/// # Errors
/// The codes rule 48 refuses the body with; [`Code::KeyMismatch`] for a body that names another key; [`Code::BadSignature`] for a
/// signature that isn't DER or doesn't verify under the key.
pub fn finish_line_statement(public: &[u8; PUBLIC_LEN], body: &[u8], der: &[u8]) -> Result<Vec<u8>> {
    finish_as(ObjectType::PeerLine, public, body, der)
}

/// A device's background key alone (rule 297): the public half the platform gives for it, from which the core builds the bodies of
/// [`BACKGROUND_ALONE`] and checks the platform's signatures of them. It holds nothing of the account: no ARK, identity key or scope secret.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackgroundKey {
    public: [u8; PUBLIC_LEN],
    kid: [u8; HASH_LEN],
}

impl BackgroundKey {
    /// The background key whose public half is `public`.
    ///
    /// # Errors
    /// [`Code::InvalidKey`] for anything but a valid ES256 public key (rule 15).
    pub fn new(public: &[u8]) -> Result<Self> {
        let public: [u8; PUBLIC_LEN] = public.try_into().map_err(|_| Code::InvalidKey)?;
        if !es256::public_valid(&public) {
            return Err(Code::InvalidKey);
        }
        Ok(Self { kid: es256_kid(&public)?, public })
    }

    /// Its public half.
    pub const fn public(&self) -> &[u8; PUBLIC_LEN] {
        &self.public
    }

    /// Its key id (rule 12), which every body it prepares names as `by`.
    pub const fn kid(&self) -> &[u8; HASH_LEN] {
        &self.kid
    }

    /// What the platform's background key signs for an object of `kind`: `members` with `v`, `type` and `by` set, checked as rule 48 checks
    /// the body before the platform is asked.
    ///
    /// # Errors
    /// [`Code::WrongType`] for a type [`BACKGROUND_ALONE`] doesn't list; the codes rule 48 refuses the body with.
    pub fn prepare(&self, kind: ObjectType, members: &Map) -> Result<Prepared> {
        alone(kind)?;
        prepare_as(kind, members, &self.kid).map(|(prepared, _)| prepared)
    }

    /// Finishes an object [`BackgroundKey::prepare`] made, with the platform's DER signature, as [`PlatformDevice::finish`] does.
    ///
    /// # Errors
    /// [`Code::WrongType`] as [`BackgroundKey::prepare`]; the codes rule 48 refuses the body with; [`Code::UnknownKey`] for a body naming
    /// another key; [`Code::BadSignature`] for a signature that isn't DER or doesn't verify under the key.
    pub fn finish(&self, kind: ObjectType, body: &[u8], der: &[u8]) -> Result<Vec<u8>> {
        alone(kind)?;
        finish_as(kind, &self.public, body, der)
    }
}

fn alone(kind: ObjectType) -> Result<()> {
    if BACKGROUND_ALONE.contains(&kind) { Ok(()) } else { Err(Code::WrongType) }
}

/// `map` with a bound root's members (rule 367): its `server`, its `account` once it has one, and `proven` once it is marked; as it was for
/// an unbound root, so a device of an instance with no server keeps exactly the form of before.
pub(crate) fn with_binding(mut map: Map, binding: Option<&Binding>) -> Result<Map> {
    if let Some(binding) = binding {
        map.insert("server", Value::bytes(&binding.server))?;
        if let Some(account) = &binding.account {
            map.insert("account", Value::bytes(account))?;
        }
        if binding.proven {
            map.insert("proven", Value::Bool(true))?;
        }
    }
    Ok(map)
}

/// A kept record's binding (rule 367): `server` 32 bytes, `account` 32 bytes and `proven` `true` only beside it.
pub(crate) fn binding_of(map: &Map) -> Result<Option<Binding>> {
    let array = |name: &str| -> Result<Option<[u8; HASH_LEN]>> {
        map.get(name).map(|value| value.as_bytes().and_then(|bytes| bytes.try_into().ok()).ok_or(Code::InvalidObject)).transpose()
    };
    let (server, account) = (array("server")?, array("account")?);
    let proven = match map.get("proven") {
        None => false,
        Some(Value::Bool(true)) => true,
        Some(_) => return Err(Code::InvalidObject),
    };
    match server {
        Some(server) => Ok(Some(Binding { server, account, proven })),
        None if account.is_some() || proven => Err(Code::InvalidObject),
        None => Ok(None),
    }
}

/// `map` with the member a marker is written as, `soft` or `dev` set to `true`, or as it was for none.
fn with_marker(mut map: Map, marker: Option<Marker>) -> Result<Map> {
    match marker {
        Some(Marker::Soft) => map.insert("soft", Value::Bool(true))?,
        Some(Marker::Dev) => map.insert("dev", Value::Bool(true))?,
        None => {}
    }
    Ok(map)
}
