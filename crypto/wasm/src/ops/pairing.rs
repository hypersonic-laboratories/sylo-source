//! Pairing (crypto objects spec, rules 105 to 118): one side's handshake, its offer or transfer, and what it learns, held in the instance
//! behind a handle; and a browser's companion proof and an extension's hands proof, whose key its `WebCrypto` holds.

use sylo_crypto_core::cbor::Value;
use sylo_crypto_core::chain::Chain;
use sylo_crypto_core::es256::{self, PrivateKey};
use sylo_crypto_core::object::{self, Assertion, BundleHead, Change, Device, ObjectType, entry_hash};
use sylo_crypto_core::pair::{self, CompanionFields, Joined, Joining, JoiningKeys, Kind, Opened, Pairing, Party, Terms};
use sylo_crypto_core::platform::PlatformKey;
use sylo_crypto_core::random::Random;

use super::{Args, Fault, Object, State, from_value, int, misuse, results, to_value, unknown};
use crate::tape::Tape;

fn kind(args: Args<'_>) -> Result<Kind, Fault> {
    Kind::from_name(args.text("kind")?).ok_or_else(|| misuse("kind is device or browser"))
}

fn party(args: Args<'_>) -> Result<Party, Fault> {
    Party::from_name(args.text("initiator")?).ok_or_else(|| misuse("initiator is joiner or approver"))
}

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "pairing.create" => {
            let (pairing, secret) = Pairing::create(state.environment()?, kind(args)?, party(args)?, args.uint("exp")?, random)?;
            let pairing = pairing.of_server(state.server());
            let (id, share) = (pairing.pairing()?, pairing.share()?);
            let handle = state.keep(Object::Pairing(Box::new(pairing)))?;
            Ok(results([("handle", handle), ("pairing", Tape::bytes(&id)), ("secret", Tape::text(&secret)), ("share", Tape::bytes(&share))]))
        }
        "pairing.join" => {
            let terms = Terms {
                env: String::from(state.environment()?),
                kind: kind(args)?,
                initiator: party(args)?,
                exp: args.uint("exp")?,
                pairing: *args.array_of("pairing")?,
            };
            let secret = args.text("secret")?;
            if !pair::is_secret(secret) {
                return Err(misuse("a code's secret is 5 symbols of its alphabet"));
            }
            let pairing = Pairing::join(terms, secret, random)?.of_server(state.server());
            let share = pairing.share()?;
            Ok(results([("handle", state.keep(Object::Pairing(Box::new(pairing)))?), ("share", Tape::bytes(&share))]))
        }
        "pairing.finish" => {
            state.pairing_mut(args.handle("handle")?)?.finish(args.bytes("peer")?, args.uint("now")?)?;
            Ok(results([]))
        }
        "pairing.offer" => offer(args, state, random),
        "pairing.open_offer" => {
            let handle = args.handle("handle")?;
            let chain = args.handle("chain")?;
            let offer = state.with_pairing_and(handle, |pairing, state| pairing.open_offer(state.chain(chain)?, args.bytes("box")?).map_err(Fault::from))?;
            let device = match &offer.device {
                Some(device) => from_value(&device.to_value()?),
                None => Tape::Null,
            };
            let browser = offer.browser.as_ref().map_or(Tape::Null, |browser| Tape::bytes(browser));
            let web = web_asked(offer.web.as_ref())?;
            Ok(results([
                ("label", Tape::text(&offer.label)),
                ("device", device),
                ("browser", browser),
                ("hands", Tape::Bool(offer.hands)),
                ("lasting", Tape::Bool(offer.lasting)),
                ("background", Tape::Bool(offer.background)),
                ("web", web),
            ]))
        }
        "pairing.web_join" => web_join(args, state, random),
        "pairing.web_offer" => web_offer(args, state),
        "pairing.transfer_web" => transfer_web(args, state),
        "pairing.transfer_device" => {
            let (handle, chain, device) = (args.handle("handle")?, args.handle("chain")?, args.handle("device")?);
            let sealed = state.with_pairing_and(handle, |pairing, state| {
                pairing.transfer_device(state.chain(chain)?, args.bytes("head")?, state.any_root(device)?).map_err(Fault::from)
            })?;
            Ok(results([("box", Tape::Bytes(sealed))]))
        }
        "pairing.transfer_browser" => {
            let (handle, chain) = (args.handle("handle")?, args.handle("chain")?);
            let head = args.optional_bytes("head")?;
            let sealed = state
                .with_pairing_and(handle, |pairing, state| pairing.transfer_browser(state.chain(chain)?, args.bytes("grant")?, head).map_err(Fault::from))?;
            Ok(results([("box", Tape::Bytes(sealed))]))
        }
        "pairing.open_transfer" => open_transfer(args, state),
        "companion.prepare" => {
            let fields = CompanionFields {
                account: args.array_of("account")?,
                grant: args.array_of("grant")?,
                browser: args.array_of("browser")?,
                aud: args.array_of("aud")?,
                challenge: args.array_of("challenge")?,
            };
            let (body, message) = pair::companion_body(&fields)?;
            Ok(results([("body", Tape::Bytes(body)), ("message", Tape::Bytes(message))]))
        }
        "companion.finish" => {
            let proof = pair::companion_proof(args.bytes("body")?, args.array_of("browser")?, args.bytes("signature")?)?;
            Ok(results([("proof", Tape::Bytes(proof))]))
        }
        "hands.prepare" => {
            let fields = CompanionFields {
                account: args.array_of("account")?,
                grant: args.array_of("grant")?,
                browser: args.array_of("browser")?,
                aud: args.array_of("aud")?,
                challenge: args.array_of("challenge")?,
            };
            let (body, message) = pair::hands_body(&fields)?;
            Ok(results([("body", Tape::Bytes(body)), ("message", Tape::Bytes(message))]))
        }
        "hands.finish" => {
            let proof = pair::hands_proof(args.bytes("body")?, args.array_of("browser")?, args.bytes("signature")?)?;
            Ok(results([("proof", Tape::Bytes(proof))]))
        }
        _ => Err(unknown(operation)),
    }
}

/// What a web entry's offer asks the person to approve (rule 110): the scopes, whether the passkey may sync, and when the entry ends; null for any other.
fn web_asked(web: Option<&pair::WebOffer>) -> Result<Tape, Fault> {
    let Some(web) = web else {
        return Ok(Tape::Null);
    };
    Ok(results([
        ("scopes", Tape::Array(web.scopes.iter().map(|scope| Tape::text(scope)).collect())),
        ("be", Tape::Bool(web.be)),
        ("bs", Tape::Bool(web.bs)),
        ("until", int(web.until)?),
    ]))
}

/// The joiner's web join, first step (rules 246 and 254).
fn web_join(args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    let join = state.pairing_mut(args.handle("handle")?)?.web_join(
        args.array_of("background")?,
        args.array_of("passkey")?,
        &args.text_list("scopes")?,
        args.uint("until")?,
        random,
    )?;
    Ok(results([("entry", from_value(&join.entry.to_value()?)), ("body", Tape::Bytes(join.body)), ("challenge", Tape::text(&join.challenge))]))
}

/// The joiner's offer for the web entry its join made, second step (rules 108 and 109).
fn web_offer(args: Args<'_>, state: &mut State) -> Result<Tape, Fault> {
    let assertion = Assertion { ad: args.bytes("ad")?.to_vec(), cd: args.bytes("cd")?.to_vec() };
    let (sealed, offer) = state.pairing_mut(args.handle("handle")?)?.web_offer(args.text("label")?, args.bytes("sig")?, &assertion)?;
    let entry = match &offer.device {
        Some(device) => from_value(&device.to_value()?),
        None => Tape::Null,
    };
    Ok(results([("box", Tape::Bytes(sealed)), ("entry", entry)]))
}

/// The approver's transfer for a web entry (rule 111): the scopes' secrets, never the ARK.
fn transfer_web(args: Args<'_>, state: &mut State) -> Result<Tape, Fault> {
    let (handle, chain, device) = (args.handle("handle")?, args.handle("chain")?, args.handle("device")?);
    let sealed = state.with_pairing_and(handle, |pairing, state| {
        pairing.transfer_web(state.chain(chain)?, args.bytes("head")?, state.any_root(device)?).map_err(Fault::from)
    })?;
    Ok(results([("box", Tape::Bytes(sealed))]))
}

fn offer(args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    let joining = match (args.present("keys"), args.present("browser"), args.present("dev")) {
        (true, false, false) => {
            let keys = args
                .maps("keys")?
                .into_iter()
                .map(|key| {
                    let role = super::platform::role_named(key.text("role")?)?;
                    Ok(PlatformKey { role, public: *key.array_of::<{ es256::PUBLIC_LEN }>("pk")? })
                })
                .collect::<Result<Vec<_>, Fault>>()?;
            Joining::Device(JoiningKeys::Platform(keys, super::platform::marker(args)?))
        }
        (false, true, false) if args.present("hands") && args.boolean("hands")? => {
            let session = *args.array_of("browser")?;
            Joining::HandsLasting(session)
        }
        (false, true, false) => Joining::Browser(*args.array_of("browser")?),
        (false, false, true) if args.boolean("dev")? => {
            Joining::Device(JoiningKeys::Dev { background: PrivateKey::generate(random)?, passcode: PrivateKey::generate(random)? })
        }
        _ => return Err(misuse("an offer carries a device's keys, a dev device's `dev: true`, or a browser's session key: exactly one")),
    };
    let label = args.text("label")?;
    let (sealed, offer) = state.pairing_mut(args.handle("handle")?)?.offer(label, joining, random)?;
    let entry = match &offer.device {
        Some(device) => from_value(&device.to_value()?),
        None => Tape::Null,
    };
    Ok(results([("box", Tape::Bytes(sealed)), ("entry", entry)]))
}

fn open_transfer(args: Args<'_>, state: &mut State) -> Result<Tape, Fault> {
    let heads = if args.present("heads") { Some(args.byte_list("heads")?) } else { None };
    let expect = if args.present("expect") { Some(*args.array_of::<32>("expect")?) } else { None };
    let verifier = state.deployment()?.verifier();
    let opened = state.pairing_mut(args.handle("handle")?)?.open_transfer(args.bytes("box")?, verifier, heads.as_deref(), expect.as_ref())?;
    match opened {
        Opened::Device { joined, head } => {
            let (object, family, chain) = match joined {
                Joined::Platform(device, chain) => (Object::Platform(device), "device", chain),
                Joined::Dev(device, chain) => (Object::Device(device), "dev", chain),
            };
            let summary = summary(&chain)?;
            // A device that joined on an instance with a server is bound to the account it joined (rule 367).
            let device = state.keep_in_account(object, chain.account())?;
            let chain = state.keep(Object::Chain(chain))?;
            Ok(results([("device", device), ("family", Tape::text(family)), ("chain", chain), ("summary", summary), ("head", Tape::Bytes(head))]))
        }
        Opened::Web { device, chain, head } => {
            // The scopes the device holds, never their secrets: no operation returns one.
            let held = Tape::Array(
                device.epochs().into_iter().map(|(scope, epoch)| results([("scope", Tape::text(&scope)), ("epoch", Tape::Int(i64::from(epoch)))])).collect(),
            );
            let summary = summary(&chain)?;
            let device = state.keep(Object::WebDevice(device))?;
            let chain = state.keep(Object::Chain(chain))?;
            Ok(results([("web_device", device), ("chain", chain), ("summary", summary), ("head", Tape::Bytes(head)), ("scopes", held)]))
        }
        Opened::Browser { account, grant, id, exp, kind, head, label } => {
            // A hands grant's head, as the pin the extension keeps (rule 66): its `seq` and its id.
            let (seq, head_id) = match &head {
                Some(bytes) => {
                    let decoded = object::decode(ObjectType::Bundle, bytes)?;
                    (Tape::Int(i64::from(BundleHead::from_decoded(&decoded)?.seq)), Tape::bytes(&decoded.id()?))
                }
                None => (Tape::Null, Tape::Null),
            };
            Ok(results([
                ("account", Tape::bytes(&account)),
                ("grant", Tape::Bytes(grant)),
                ("id", Tape::bytes(&id)),
                ("exp", int(exp)?),
                ("kind", Tape::text(kind.name())),
                ("head", head.map_or(Tape::Null, Tape::Bytes)),
                ("label", label.as_deref().map_or(Tape::Null, Tape::text)),
                ("head_seq", seq),
                ("head_id", head_id),
            ]))
        }
    }
}

fn summary(chain: &Chain) -> Result<Tape, Fault> {
    Ok(results([("account", Tape::bytes(chain.account())), ("seq", Tape::Int(i64::from(chain.seq()?))), ("head", Tape::bytes(&chain.head()?))]))
}

/// A device-change statement's members after a kept chain's last head (rule 114): adding an entry given as a value, or removing a device.
pub(super) fn change_members(args: Args<'_>, chain: &Chain) -> Result<Tape, Fault> {
    let change = match (args.present("add"), args.present("remove")) {
        (true, false) => Change::Add(entry_hash(&Device::from_value(&to_value(args.get("add")?)?)?.to_value()?)?),
        (false, true) => Change::Remove(*args.array_of("remove")?),
        _ => return Err(misuse("a statement adds an entry or removes a device: exactly one")),
    };
    Ok(results([("members", from_value(&Value::Map(pair::change_members(chain, change, args.uint("at")?)?)))]))
}
