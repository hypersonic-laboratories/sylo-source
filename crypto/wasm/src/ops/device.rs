//! A dev device (crypto objects spec, rules 31 and 63): the terminal client's and the tests' software keys, which production refuses.

use sylo_crypto_core::cbor::Value;
use sylo_crypto_core::dev::DevDevice;
use sylo_crypto_core::make;
use sylo_crypto_core::object::{ObjectType, Role};
use sylo_crypto_core::random::Random;
use sylo_crypto_core::unlock_log::Head;

use super::objects::object_type;
use super::{Args, Fault, Object, State, from_value, misuse, results, unknown};
use crate::tape::Tape;

fn role(args: Args<'_>) -> Result<Role, Fault> {
    match args.text("role")? {
        "background" => Ok(Role::Background),
        "passcode" => Ok(Role::Passcode),
        "biometric" => Ok(Role::Biometric),
        _ => Err(misuse("role is background, biometric or passcode")),
    }
}

fn key_results(device: &DevDevice, key: Role) -> Result<Tape, Fault> {
    let (public, kid) = make::es256_entry(device.key(key)?)?;
    Ok(results([("pk", Tape::bytes(&public)), ("kid", Tape::bytes(&kid))]))
}

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "dev.create" => Ok(results([("handle", state.keep(Object::Device(Box::new(DevDevice::generate(random)?)))?)])),
        "dev.import" => Ok(results([("handle", state.keep(Object::Device(Box::new(DevDevice::import_for(args.bytes("file")?, state.server())?)))?)])),
        "dev.export" => Ok(results([("file", Tape::bytes(&state.device(args.handle("handle")?)?.export()?))])),
        "dev.info" => {
            let device = state.device(args.handle("handle")?)?;
            let identity = device.identity()?;
            Ok(results([
                ("id", Tape::bytes(device.id())),
                ("identity", Tape::bytes(&identity.public()?)),
                ("identityKid", Tape::bytes(&make::identity_kid(&identity)?)),
                ("background", key_results(device, Role::Background)?),
                ("passcode", key_results(device, Role::Passcode)?),
            ]))
        }
        "dev.genesis" => {
            let device = state.device_mut(args.handle("handle")?)?;
            let plans = args.maps("epochs")?.into_iter().map(super::root::plan).collect::<Result<Vec<_>, Fault>>()?;
            let head = device.genesis(args.uint("at")?, &plans, random)?;
            device.root_mut().bind_account(&super::platform::genesis_account(&head)?)?;
            Ok(results([("head", Tape::Bytes(head))]))
        }
        "dev.device_entry" => Ok(results([("entry", from_value(&state.device(args.handle("handle")?)?.device_entry()?))])),
        "dev.sign_head" => {
            let device = state.device(args.handle("handle")?)?;
            let members = args.cbor_map("members")?;
            if !device.listed_in(&members) {
                return Err(misuse("a dev device signs only a head that lists it, with `dev`: add its `deviceEntry()` to `devices`"));
            }
            super::root::signable(&members)?;
            Ok(results([("head", Tape::Bytes(device.sign_head(&members, random)?))]))
        }
        "dev.sign" => {
            let device = state.device(args.handle("handle")?)?;
            let kind = object_type(args)?;
            // No device key signs a peer card or a peer item (the identity key and a peer signing key do), and of a device's keys only a
            // trusted `biometric` key signs a line statement, which a dev device never holds (crypto objects rules 331, 346, 351 and 356).
            if matches!(kind, ObjectType::PeerLine | ObjectType::PeerCard | ObjectType::PeerItem) {
                return Err(misuse("a dev device's key signs no line statement, peer card or peer item"));
            }
            // An intent's `aud` and a lock opening's `activation` name a proven activation, and on a marked device only one (rule 369).
            let mut members = super::server::naming(kind, args.cbor_map("members")?, args, state, device.root())?;
            // Intents, approvals, request proofs, voice consents, envelopes and pre-approvals carry 16 random bytes each; made here, from the platform's generator, when not given.
            if matches!(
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
            ) && !members.contains("nonce")
            {
                let mut nonce = [0u8; 16];
                random.fill(&mut nonce)?;
                members.insert("nonce", Value::bytes(&nonce))?;
            }
            Ok(results([("signed", Tape::Bytes(device.sign(kind, &members, role(args)?, random)?))]))
        }
        "dev.sign_cancel_identity" => {
            let device = state.device(args.handle("handle")?)?;
            Ok(results([("signed", Tape::Bytes(device.sign_cancel_with_identity(&args.cbor_map("members")?, random)?))]))
        }
        "dev.recover" => {
            let chain = state.chain(args.handle("chain")?)?;
            let account = *chain.account();
            let device = DevDevice::recover(chain, args.text("words")?, args.bytes("wrap")?, random)?;
            Ok(results([("handle", state.keep_in_account(Object::Device(Box::new(device)), &account)?)]))
        }
        "dev.log_entry" => {
            let device = state.device(args.handle("handle")?)?;
            let chain = state.chain(args.handle("chain")?)?;
            let pin = if args.present("pin") {
                let pin = args.map("pin")?;
                Some(Head { seq: pin.uint("seq")?, hash: *pin.array_of("hash")? })
            } else {
                None
            };
            Ok(results([("envelope", Tape::Bytes(device.log_entry(chain, args.bytes("intent")?, args.uint("at")?, args.uint("now")?, pin, random)?))]))
        }
        _ => Err(unknown(operation)),
    }
}
