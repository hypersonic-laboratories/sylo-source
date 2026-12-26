//! A device whose signing keys the platform holds (crypto objects spec, rule 31): the core builds what each key signs and finishes the object
//! with the platform's signature, and keeps the device between launches sealed to the platform's vault key.

#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
use sylo_crypto_core::bip39;
use sylo_crypto_core::cbor::Value;
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
use sylo_crypto_core::check::{ScopeEpoch, TALK_BOX};
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
use sylo_crypto_core::keys::recovery_signing;
use sylo_crypto_core::object::{Marker, ObjectType, Role};
use sylo_crypto_core::platform::{PlatformDevice, PlatformKey};
use sylo_crypto_core::random::Random;
use sylo_crypto_core::root::es256_kid;
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
use sylo_crypto_core::rotate::{self, Authority, Plan, Words};
use sylo_crypto_core::unlock_log::Head;
use sylo_crypto_core::vault;

use super::objects::object_type;
use super::{Args, Fault, Object, State, from_value, misuse, results, unknown};
use crate::tape::Tape;

pub(super) fn role_named(name: &str) -> Result<Role, Fault> {
    match name {
        "background" => Ok(Role::Background),
        "biometric" => Ok(Role::Biometric),
        "passcode" => Ok(Role::Passcode),
        _ => Err(misuse("role is background, biometric or passcode")),
    }
}

/// The platform's keys a call names: each a role and a 65-byte public key.
fn keys(args: Args<'_>) -> Result<Vec<PlatformKey>, Fault> {
    args.maps("keys")?
        .into_iter()
        .map(|key| {
            let public = key.bytes("pk")?.try_into().map_err(|_| misuse("a key's pk is 65 bytes: 0x04, x and y"))?;
            Ok(PlatformKey { role: role_named(key.text("role")?)?, public })
        })
        .collect()
}

/// What a device makes for a head it is about to sign, with the recovery words where they sign (crypto objects spec, rules 330 and 332): the
/// head digest from its members, the words' signing key (its public half alone), and that key's trust or rotate statement.
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
pub(super) fn words(operation: &str, args: Args<'_>, server: Option<&[u8; 32]>, random: &mut dyn Random) -> Result<Tape, Fault> {
    if operation == "bundle.members_digest" {
        // The instance's server is written in as the head will carry it, so no statement is made over members without it (rule 367).
        return Ok(results([("digest", Tape::bytes(&sylo_crypto_core::server::members_digest(&args.cbor_map("members")?, server)?))]));
    }
    let entropy = bip39::entropy(args.text("words")?)?;
    if operation == "bundle.recovery_key" {
        let public = recovery_signing(entropy.expose())?.public()?;
        return Ok(results([("pk", Tape::bytes(&public)), ("kid", Tape::bytes(&rotate::recovery_kid(&public)?))]));
    }
    let kind = if args.boolean("rotate")? { ObjectType::Rotate } else { ObjectType::Trust };
    let statement = rotate::recovery_statement(kind, entropy.expose(), args.array_of("digest")?, args.uint("at")?, random)?;
    Ok(results([("statement", Tape::Bytes(statement))]))
}

/// The calls of a rotation a platform device makes (crypto objects spec, rule 340): two, and a third for the handoff's signature when
/// the account has a line and a `biometric` key rotates it (rule 357).
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
fn rotation(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "device.rotate_begin" => rotate_begin(args, state, random),
        "device.rotate_finish" => rotate_finish(args, state, random),
        _ => rotate_handoff(args, state),
    }
}

/// Rule 340's steps 1 to 6 for a platform device: the rotation it begins, kept behind a handle with its new ARK, the head digest, and
/// what its `biometric` key signs when that key is the authority. Native instances only, and `rotate_finish` with it: a rotation is made
/// on the device it keeps, and no Worker or page holds a full device's keys, so the module leaves the two calls out.
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
fn rotate_begin(args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    let device = state.platform(args.handle("handle")?)?;
    let chain = state.chain(args.handle("chain")?)?;
    let authority = match args.text("authority")? {
        "biometric" => Authority::Biometric,
        "words" => Authority::Words,
        _ => return Err(misuse("authority is biometric or words")),
    };
    let typed = args.optional_text("words")?.map(bip39::entropy).transpose()?;
    let words = match (&typed, args.boolean("newWords")?) {
        (Some(entropy), false) => Words::Typed { entropy: entropy.expose(), wrap: args.optional_bytes("wrap")? },
        (None, true) => Words::New,
        (None, false) => Words::None,
        (Some(_), true) => return Err(misuse("a rotation takes the words typed or makes new ones, not both")),
    };
    let drop_scopes = args.text_list("dropScopes")?;
    let drop_epochs = args
        .maps("dropEpochs")?
        .into_iter()
        .map(|entry| {
            let epoch = u32::try_from(entry.uint("epoch")?).map_err(|_| misuse("an epoch is at most 2^32 - 1"))?;
            Ok(ScopeEpoch { scope: String::from(entry.text("scope")?), epoch })
        })
        .collect::<Result<Vec<_>, Fault>>()?;
    // The core refuses these too (crypto objects rule 371); here the caller is told which mistake it made.
    if drop_scopes.contains(&TALK_BOX) || drop_epochs.iter().any(|epoch| epoch.scope == TALK_BOX) {
        return Err(misuse("no rotation drops the epoch name `talk-box` or an epoch of it: the chats of its time need them"));
    }
    let plan = Plan {
        now: args.uint("now")?,
        authority,
        words,
        drop_scopes: &drop_scopes,
        drop_epochs: &drop_epochs,
        talk: args.present("talk") && args.boolean("talk")?,
    };
    // On an account that has a line, `line` is the whole line as the backend serves it, checked against the chain before anything is
    // made: the rotation then makes its handoff and its new card.
    let pending = if args.present("line") {
        device.begin_rotation_on_line(chain, &plan, &args.byte_list("line")?, random)?
    } else {
        device.begin_rotation(chain, &plan, random)?
    };
    let prepared = device.prepare_rotation(&pending)?;
    let digest = Tape::bytes(pending.digest());
    let (body, message) = prepared.map_or((Tape::Null, Tape::Null), |prepared| (Tape::Bytes(prepared.body), Tape::Bytes(prepared.message)));
    Ok(results([("handle", state.keep(Object::Rotation(Box::new(pending)))?), ("digest", digest), ("body", body), ("message", message)]))
}

/// Finishes a rotation a platform device began, with the platform's signature of its rotate statement when the `biometric` key is the
/// authority: the head, its wrap, new words when it made them, and the device as the head lists it, behind a handle of its own. The
/// rotation is used once, whatever the answer: a refused one is begun again, with a new ARK.
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
fn rotate_finish(args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    let pending = state.take_rotation(args.handle("rotation")?)?;
    let device = state.platform(args.handle("handle")?)?;
    let chain = state.chain(args.handle("chain")?)?;
    let signed = match (args.optional_bytes("body")?, args.optional_bytes("signature")?) {
        (Some(body), Some(signature)) => Some((body, signature)),
        (None, None) => None,
        _ => return Err(misuse("a rotate statement's body and its signature come together")),
    };
    let held = device.hold_rotation(*pending, chain, signed, random)?;
    // A handoff that waits for the `biometric` key's second signature: no head is given before it (rule 357). The rotation stays behind
    // a handle, and `device.rotate_handoff` gives it with that signature. A caller that didn't say it will make that call is refused, and
    // the rotation didn't happen.
    if let Some(prepared) = device.prepare_handoff(&held)? {
        if !(args.present("hold") && args.boolean("hold")?) {
            return Err(Fault::Refused(sylo_crypto_core::Code::StatementMissing));
        }
        let handle = state.keep(Object::HeldRotation(Box::new(held)))?;
        return Ok(results([("held", handle), ("body", Tape::Bytes(prepared.body)), ("message", Tape::Bytes(prepared.message))]));
    }
    let rotated = device.finish_handoff(held, None)?;
    rotated_results(rotated, state)
}

/// Finishes a rotation whose handoff waited for the platform's signature: the head, its handoff and the new card together, to post in
/// one request. The held rotation is used once, whatever the answer.
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
fn rotate_handoff(args: Args<'_>, state: &mut State) -> Result<Tape, Fault> {
    let held = state.take_held_rotation(args.handle("held")?)?;
    let device = state.platform(args.handle("handle")?)?;
    let rotated = device.finish_handoff(*held, Some((args.bytes("body")?, args.bytes("signature")?)))?;
    rotated_results(rotated, state)
}

#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
fn rotated_results(rotated: sylo_crypto_core::platform::RotatedDevice, state: &mut State) -> Result<Tape, Fault> {
    let words = rotated.words.as_ref().map_or(Tape::Null, |words| Tape::text(words));
    Ok(results([
        ("held", Tape::Null),
        ("head", Tape::Bytes(rotated.head)),
        ("handoff", rotated.handoff.map_or(Tape::Null, Tape::Bytes)),
        ("card", rotated.card.map_or(Tape::Null, Tape::Bytes)),
        ("wrap", rotated.wrap.map_or(Tape::Null, Tape::Bytes)),
        ("words", words),
        ("device", state.keep(Object::Platform(Box::new(rotated.device)))?),
    ]))
}

/// The marker a call names for a device whose keys its platform made in software (crypto objects spec, rules 57 and 244): `soft`, or `dev`
/// for a development build's; none when the call leaves `marker` out.
pub(super) fn marker(args: Args<'_>) -> Result<Option<Marker>, Fault> {
    match args.optional_text("marker")? {
        None => Ok(None),
        Some("soft") => Ok(Some(Marker::Soft)),
        Some("dev") => Ok(Some(Marker::Dev)),
        Some(_) => Err(misuse("marker is soft or dev")),
    }
}

fn keep(state: &mut State, device: PlatformDevice) -> Result<Tape, Fault> {
    Ok(results([("handle", state.keep(Object::Platform(Box::new(device)))?)]))
}

/// The device-signed objects that carry 16 random bytes of their own, as `nonce`.
/// The signed objects a platform device's key signs through `device.prepare` and `device.finish`.
const DEVICE_SIGNED: [ObjectType; 27] = [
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

const fn carries_nonce(kind: ObjectType) -> bool {
    matches!(
        kind,
        ObjectType::Intent
            | ObjectType::Approval
            | ObjectType::RequestProof
            | ObjectType::VoiceConsent
            | ObjectType::Transcendence
            | ObjectType::ViewOffer
            | ObjectType::Preapproval
            | ObjectType::PreapprovalRenewal
            | ObjectType::HomeMove
    )
}

/// A device's `intent` entry of the Unlock Log, with its log pin and the platform's DER signature of it when the call gives one.
fn log_entry(args: Args<'_>, state: &State, random: &mut dyn Random) -> Result<Tape, Fault> {
    let device = state.platform(args.handle("handle")?)?;
    let chain = state.chain(args.handle("chain")?)?;
    let pin = if args.present("pin") {
        let pin = args.map("pin")?;
        Some((Head { seq: pin.uint("seq")?, hash: *pin.array_of("hash")? }, pin.bytes("signature")?))
    } else {
        None
    };
    let envelope = device.log_entry(chain, args.bytes("intent")?, args.uint("at")?, args.uint("now")?, pin, random)?;
    Ok(results([("envelope", Tape::Bytes(envelope))]))
}

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "device.create" => keep(state, PlatformDevice::generate(keys(args)?, random)?.marked(marker(args)?)?),
        "device.recover" => {
            let chain = state.chain(args.handle("chain")?)?;
            let account = *chain.account();
            let device = PlatformDevice::recover(chain, args.text("words")?, args.bytes("wrap")?, keys(args)?, random)?;
            // A device on an instance with a server is bound to the account it recovered (rule 367).
            Ok(results([("handle", state.keep_in_account(Object::Platform(Box::new(device.marked(marker(args)?)?)), &account)?)]))
        }
        "device.from_dev" => {
            let root = state.device(args.handle("dev")?)?.root().copy()?;
            keep(state, PlatformDevice::from_root(root, keys(args)?, random)?.marked(marker(args)?)?)
        }
        "device.from_platform" => {
            // A Mac's device whose keys were software moves to the Secure Enclave's: the same account's ARK, handed from one platform device to the
            // other inside the core, and a new id for the new keys.
            let root = state.platform(args.handle("device")?)?.root().copy()?;
            keep(state, PlatformDevice::from_root(root, keys(args)?, random)?.marked(marker(args)?)?)
        }
        "device.info" => {
            let device = state.platform(args.handle("handle")?)?;
            let identity = device.identity()?;
            let listed = device
                .keys()
                .iter()
                .map(|key| {
                    Ok(results([("role", Tape::text(key.role.name())), ("pk", Tape::bytes(&key.public)), ("kid", Tape::bytes(&es256_kid(&key.public)?))]))
                })
                .collect::<Result<Vec<_>, Fault>>()?;
            Ok(results([
                ("id", Tape::bytes(device.id())),
                ("identity", Tape::bytes(&identity.public()?)),
                ("identityKid", Tape::bytes(&sylo_crypto_core::make::identity_kid(&identity)?)),
                ("keys", Tape::Array(listed)),
                ("marker", device.marker().map_or(Tape::Null, |marker| Tape::text(marker_name(marker)))),
            ]))
        }
        "device.genesis" => genesis(args, state, random),
        "device.device_entry" => Ok(results([("entry", from_value(&state.platform(args.handle("handle")?)?.device_entry()?))])),
        "device.sign_head" => {
            let device = state.platform(args.handle("handle")?)?;
            let members = args.cbor_map("members")?;
            if !device.listed_in(&members) {
                return Err(misuse("a device signs only a head that lists it: add its `deviceEntry()` to `devices`"));
            }
            super::root::signable(&members)?;
            Ok(results([("head", Tape::Bytes(device.sign_head(&members, random)?))]))
        }
        "device.prepare" => {
            let device = state.platform(args.handle("handle")?)?;
            let kind = object_type(args)?;
            let signed = DEVICE_SIGNED;
            if !signed.contains(&kind) {
                return Err(misuse(
                    "a device's key signs a connection proof, a request proof, an intent, a cancel statement, an approval, a device-change \
                     statement, a voice consent, a Transcendence envelope, a view offer, a pre-approval or its renewal, a host proof, a home's objects, \
                     a contact pin or a line statement",
                ));
            }
            // An intent's `aud` and a lock opening's `activation` name a proven activation, and on a marked device only one (rule 369).
            let mut members = super::server::naming(kind, args.cbor_map("members")?, args, state, device.root())?;
            // Intents, approvals, request proofs, voice consents, envelopes and pre-approvals carry 16 random bytes each; made here, from the platform's generator, when not given.
            if carries_nonce(kind) && !members.contains("nonce") {
                let mut nonce = [0u8; 16];
                random.fill(&mut nonce)?;
                members.insert("nonce", Value::bytes(&nonce))?;
            }
            let prepared = device.prepare(kind, &members, role_named(args.text("role")?)?)?;
            Ok(results([("body", Tape::Bytes(prepared.body)), ("message", Tape::Bytes(prepared.message))]))
        }
        "device.finish" => {
            let device = state.platform(args.handle("handle")?)?;
            let signed = device.finish(object_type(args)?, role_named(args.text("role")?)?, args.bytes("body")?, args.bytes("signature")?)?;
            Ok(results([("signed", Tape::Bytes(signed))]))
        }
        #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
        "device.rotate_begin" | "device.rotate_finish" | "device.rotate_handoff" => rotation(operation, args, state, random),
        "device.log_entry" => log_entry(args, state, random),
        "device.seal_vault" => {
            let device = state.platform(args.handle("handle")?)?;
            Ok(results([("vault", Tape::Bytes(device.seal_vault(args.bytes("vaultPk")?, random)?))]))
        }
        // A phone's notice keys for its notification extension (core `notice_keys`): the conversation's and `core`'s current epochs, and
        // the previous ones for 75 minutes after a turn, sealed to the extension's key, only while the chain lists this device. Native
        // instances only: the iPhone's app seals them, and no Worker or page holds a notification extension's key, so the module leaves it out.
        #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
        "device.seal_notice_keys" => {
            let device = state.platform(args.handle("handle")?)?;
            let chain = state.chain(args.handle("chain")?)?;
            Ok(results([("sealed", Tape::Bytes(device.seal_notice_keys(chain, args.bytes("noticePk")?, args.uint("now")?, random)?))]))
        }
        "device.vault_key" => Ok(results([("vaultPk", Tape::Bytes(vault::vault_key(args.bytes("vault")?)?))])),
        "device.vault_request" => {
            let (blind, point) = vault::request(args.bytes("vault")?, random)?;
            Ok(results([("handle", state.keep(Object::VaultRequest(Box::new(blind)))?), ("point", Tape::bytes(&point))]))
        }
        "device.open_vault" => {
            // The request is used once, whatever the answer: a new open asks the platform about a new point.
            let blind = state.take_vault_request(args.handle("request")?)?;
            keep(state, PlatformDevice::open_vault_for(&blind, args.bytes("vault")?, args.bytes("shared")?, state.server())?)
        }
        _ => Err(unknown(operation)),
    }
}

/// What a device's background key signs with nobody there, made from the key's public half alone (crypto objects spec, rule 297): no handle
/// and no object, so the instance holds nothing of the account while the platform's key signs. A request proof's nonce is the caller's.
/// Native instances only: no Worker or page holds a platform's background key, so the module leaves the calls out.
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
pub(super) fn background(operation: &str, args: Args<'_>) -> Result<Tape, Fault> {
    if !matches!(operation, "background.prepare" | "background.finish") {
        return Err(unknown(operation));
    }
    let key = sylo_crypto_core::platform::BackgroundKey::new(args.bytes("pk")?)?;
    let kind = ObjectType::from_name(args.text("type")?).ok_or(Fault::Refused(sylo_crypto_core::Code::WrongType))?;
    if operation == "background.prepare" {
        let prepared = key.prepare(kind, &args.cbor_map("members")?)?;
        return Ok(results([("body", Tape::Bytes(prepared.body)), ("message", Tape::Bytes(prepared.message))]));
    }
    Ok(results([("signed", Tape::Bytes(key.finish(kind, args.bytes("body")?, args.bytes("signature")?)?))]))
}

/// A marker's name, as its entry's member and the calls write it.
pub(super) const fn marker_name(marker: Marker) -> &'static str {
    match marker {
        Marker::Soft => "soft",
        Marker::Dev => "dev",
    }
}

/// The account a genesis makes: its id (rule 11).
pub(super) fn genesis_account(head: &[u8]) -> Result<[u8; 32], Fault> {
    Ok(sylo_crypto_core::object::decode(ObjectType::Bundle, head)?.id()?)
}

/// A platform device's genesis (rule 55). The account is the genesis's id (rule 11): a device on an instance with a server is bound to it
/// from here (rule 367).
fn genesis(args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    let device = state.platform_mut(args.handle("handle")?)?;
    let plans = args.maps("epochs")?.into_iter().map(super::root::plan).collect::<Result<Vec<_>, Fault>>()?;
    let head = device.genesis(args.uint("at")?, &plans, random)?;
    device.root_mut().bind_account(&genesis_account(&head)?)?;
    Ok(results([("head", Tape::Bytes(head))]))
}
