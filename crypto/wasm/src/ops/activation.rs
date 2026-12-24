//! The person's Durable Object: its activation (crypto objects spec, rules 43 and 102 to 104) and the scope secrets intents and releases
//! give it, which it reads and writes the person's records and blobs with (backend API spec, rules 32 to 34 and 53).

use sylo_crypto_core::backup::RestoreTarget;
use sylo_crypto_core::chain::Chain;
use sylo_crypto_core::envelope::Header;
use sylo_crypto_core::keyring::{Keyring, Source};
use sylo_crypto_core::keys::Activation;
use sylo_crypto_core::make::{self, ActivationRequestFields};
use sylo_crypto_core::object::{self, Intent, ObjectType, ScopeKey};
use sylo_crypto_core::pod;
use sylo_crypto_core::random::Random;
use sylo_crypto_core::recording::Cut;
use sylo_crypto_core::verify;

use super::chain::intent_results;
use super::{Args, Fault, Object, State, Sylo, int, misuse, results, unknown};
use crate::tape::Tape;

fn scopes(keys: &[ScopeKey]) -> Tape {
    Tape::Array(keys.iter().map(|key| results([("scope", Tape::text(&key.scope.scope)), ("epoch", Tape::Int(i64::from(key.scope.epoch)))])).collect())
}

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "activation.create" => {
            let activation = Activation::generate(random)?;
            let (key_object, id) = (Tape::bytes(activation.key_object()), Tape::bytes(activation.id()));
            let handle = state.keep(Object::Sylo(Box::new(Sylo { activation, keyring: Keyring::default() })))?;
            Ok(results([("handle", handle), ("keyObject", key_object), ("id", id)]))
        }
        "activation.sign_request" => {
            let sylo = state.sylo(args.handle("handle")?)?;
            let fields = ActivationRequestFields {
                account: args.array_of("account")?,
                intent: args.array_of("intent")?,
                request: args.array_of("request")?,
                at: args.uint("at")?,
                nonce: args.array_of("nonce")?,
            };
            Ok(results([("request", Tape::Bytes(make::activation_request(&sylo.activation, &fields, random)?))]))
        }
        "activation.scopes" => {
            let held = state.sylo(args.handle("handle")?)?.keyring.scopes();
            Ok(results([(
                "scopes",
                Tape::Array(held.iter().map(|scope| results([("scope", Tape::text(&scope.scope)), ("epoch", Tape::Int(i64::from(scope.epoch)))])).collect()),
            )]))
        }
        "activation.drop_keys" => {
            state.sylo_mut(args.handle("handle")?)?.keyring.clear();
            Ok(results([]))
        }
        "activation.drop_intent" => {
            let intent = *args.array_of::<32>("intent")?;
            state.sylo_mut(args.handle("handle")?)?.keyring.drop_intent(&intent);
            Ok(results([]))
        }
        "activation.drop_routine" => {
            let routine = args.text("routine")?;
            state.sylo_mut(args.handle("handle")?)?.keyring.drop_routine(routine);
            Ok(results([]))
        }
        "activation.drop_task" => {
            let task = args.text("task")?;
            state.sylo_mut(args.handle("handle")?)?.keyring.drop_task(task);
            Ok(results([]))
        }
        _ => with_chain(operation, args, state, random),
    }
}

/// Some of a recording part's segments made a part of their own (crypto objects spec, rule 173): their audio never leaves the core.
fn cut_part(sylo: &Sylo, chain: &Chain, args: Args<'_>, random: &mut dyn Random) -> Result<Tape, Fault> {
    let cut = Cut { part: args.array_of("part")?, head: args.bytes("head")?, data: args.bytes("data")?, first: args.uint("first")?, most: args.uint("most")? };
    let made = sylo.keyring.cut_part(chain, args.text("call")?, &cut, args.uint("now")?, random)?;
    Ok(results([
        ("part", Tape::bytes(&made.part)),
        ("bytes", Tape::Bytes(made.bytes)),
        ("audio", int(made.audio)?),
        ("segments", int(made.segments)?),
        ("used", int(made.used)?),
    ]))
}

/// The operations that need a kept chain as well as the activation.
fn with_chain(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    let (handle, chain) = (args.handle("handle")?, args.handle("chain")?);
    state.with_sylo_and_chain(handle, chain, |sylo, chain| match operation {
        "activation.open_intent_keys" => {
            let used = if args.present("used") { super::chain::one_turn_ids(args)? } else { Vec::new() };
            let (intent, now, sealed) = (args.bytes("intent")?, args.uint("now")?, args.bytes("sealed")?);
            let (intent, keys) = verify::open_intent_keys_once(chain, intent, now, &sylo.activation, sealed, &used)?;
            let released = scopes(&keys);
            sylo.keyring.add(keys, &Source::of(&intent.id, &intent.body, None, None)?)?;
            let mut summary = intent_results(&intent)?;
            if let Tape::Map(members) = &mut summary {
                members.insert(String::from("released"), released);
            }
            Ok(summary)
        }
        "activation.open_release" => {
            let (key, receipt, intent) = (args.bytes("keyreleasePk")?, args.bytes("receipt")?, args.bytes("intent")?);
            let keys = verify::open_release(chain, key, receipt, intent, &sylo.activation, args.bytes("release")?)?;
            let receipt_id = object::decode(ObjectType::Receipt, receipt)?.id()?;
            let decoded = object::decode(ObjectType::Intent, intent)?;
            let intent_id = decoded.id()?;
            // A renewal rests on the intent it renews (rule 70), which the Durable Object verified when it asked (rule 86): its source serves
            // that intent's routine or task and lives only while both signers are listed.
            let source = Source::of(&intent_id, &Intent::from_decoded(&decoded)?, args.optional_bytes("parent")?, Some(receipt_id))?;
            let released = scopes(&keys);
            sylo.keyring.add(keys, &source)?;
            Ok(results([("released", released), ("receipt", Tape::bytes(&receipt_id)), ("intent", Tape::bytes(&intent_id))]))
        }
        "activation.forget" => {
            sylo.keyring.forget(chain, args.uint("now")?);
            Ok(results([]))
        }
        "activation.seal_peer_item" | "activation.open_peer_item" => super::peers::item(operation, args, sylo, chain, random),
        "activation.open" => {
            super::root::own_calls_only(args.text("scope")?)?;
            let opened = sylo.keyring.open(chain, args.text("scope")?, &args.cbor_map("ctx")?, args.bytes("envelope")?, args.uint("now")?)?;
            Ok(results([("plaintext", Tape::bytes(&opened.plaintext)), ("authenticated", Tape::Bool(opened.authenticated))]))
        }
        "activation.seal" => {
            super::root::own_calls_only(args.text("scope")?)?;
            let envelope = sylo.keyring.seal(chain, args.text("scope")?, &args.cbor_map("ctx")?, args.bytes("plaintext")?, args.uint("now")?, random)?;
            Ok(results([("envelope", Tape::Bytes(envelope))]))
        }
        "activation.seal_pod_fill" => {
            // A login filled from its pod copy (crypto objects spec, rule 301): the copy opened with the `logins` secret a live intent gave, and
            // the fill sealed to the request's fill key in one call. It gives the seal alone.
            let stored = pod::Stored { item: args.text("item")?, version: args.uint("version")?, sealed: args.bytes("sealed")? };
            let request = pod::Request {
                key: args.bytes("key")?,
                run: args.text("run")?,
                fill: args.bytes("fill")?,
                origin: args.text("origin")?,
                top: args.text("top")?,
                expires: args.uint("expires")?,
                now: args.uint("now")?,
            };
            let sealed = sylo.keyring.seal_pod_fill(chain, &stored, &request, random)?;
            Ok(results([("sealed", Tape::Bytes(sealed))]))
        }
        "activation.make_pod_login" => {
            // A login made for one sign-up (crypto objects spec, rule 361): the password is drawn and sealed in the core, into the copy and the
            // fill. It gives the two seals, the item and the domains, and no member that can hold the password.
            let request = pod::Request {
                key: args.bytes("key")?,
                run: args.text("run")?,
                fill: args.bytes("fill")?,
                origin: args.text("origin")?,
                top: args.text("top")?,
                expires: args.uint("expires")?,
                now: args.uint("now")?,
            };
            let made = sylo.keyring.make_pod_login(chain, &request, args.optional_text("username")?, random)?;
            Ok(results([
                ("item", Tape::text(&made.item)),
                ("domains", Tape::Array(made.domains.iter().map(|domain| Tape::text(domain)).collect())),
                ("copy", Tape::Bytes(made.copy)),
                ("sealed", Tape::Bytes(made.sealed)),
            ]))
        }
        "activation.seal_waiting" => {
            super::root::own_calls_only(args.text("scope")?)?;
            let envelope = args.bytes("envelope")?;
            if Header::decode(envelope)?.auth {
                return Err(misuse("an authenticated envelope doesn't wait: open it, or rewrap it"));
            }
            let sealed = sylo.keyring.seal_waiting(chain, args.text("scope")?, &args.cbor_map("ctx")?, envelope, args.uint("now")?, random)?;
            Ok(results([("envelope", Tape::Bytes(sealed))]))
        }
        "activation.rewrap_backup" => {
            // The content key goes from the wrap the box sealed to the box's restore key without leaving the core (crypto objects spec, rule 235).
            let kem = i64::try_from(args.uint("toKem")?).map_err(|_| sylo_crypto_core::Code::UnknownKem)?;
            let to = RestoreTarget { kem, public: args.bytes("toPk")? };
            let wrapped = sylo.keyring.rewrap_backup(chain, args.bytes("header")?, args.array_of("backup")?, to, args.uint("now")?, random)?;
            Ok(results([("header", Tape::Bytes(wrapped))]))
        }
        "activation.cut_part" => cut_part(sylo, chain, args, random),
        "activation.rewrap" => {
            super::root::own_calls_only(args.text("scope")?)?;
            let moved = sylo.keyring.rewrap(chain, args.text("scope")?, &args.cbor_map("ctx")?, args.bytes("envelope")?, args.uint("now")?, random)?;
            Ok(results([("envelope", moved.map_or(Tape::Null, Tape::Bytes))]))
        }
        _ => Err(unknown(operation)),
    })
}
