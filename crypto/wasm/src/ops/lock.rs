//! The Locked folder (crypto objects spec, rules 303 to 307): the lock and its item keys, the locked inner seal, the statements that open it
//! and fill it, a release of item keys to the Durable Object, and the password wrap. The lock's secret, an item key and the password's hash
//! are arguments the host holds, as an app's folder key is; nothing here keeps one.

use sylo_crypto_core::lock::{self, Asking, Named, Release};
use sylo_crypto_core::object::ObjectType;
use sylo_crypto_core::random::Random;
use sylo_crypto_core::verify::Taken;

use super::chain::taken;
use super::server::Activation;
use super::{Args, Fault, State, from_value, int, results, unknown};
use crate::tape::Tape;

/// The lock, and the items a statement names, as arguments.
fn named<'a>(args: Args<'a>, items: &'a [&'a str]) -> Result<Named<'a>, Fault> {
    Ok(Named { lock: args.array_of("lock")?, kid: args.array_of("kid")?, items })
}

fn verified(verified: &lock::Verified) -> Result<Tape, Fault> {
    Ok(results([
        ("id", Tape::bytes(&verified.id)),
        ("device", Tape::bytes(&verified.signed.device)),
        ("role", Tape::text(verified.signed.role.name())),
        ("nbf", int(verified.nbf)?),
        ("exp", int(verified.exp)?),
    ]))
}

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "lock.make" => {
            let made = lock::make(random)?;
            Ok(results([
                ("lock", Tape::bytes(&made.id)),
                ("kid", Tape::bytes(&made.kid)),
                ("ls", Tape::bytes(made.ls.expose())),
                ("lp", Tape::bytes(&made.lp)),
            ]))
        }
        "lock.public" => Ok(results([("lp", Tape::bytes(&lock::public_of(args.bytes("ls")?)?))])),
        "lock.item_key" => Ok(results([("ik", Tape::bytes(lock::item_key(random)?.expose()))])),
        "lock.item_wrap" => {
            let wrap = lock::item_wrap(
                args.bytes("lp")?,
                args.bytes("account")?,
                args.bytes("lock")?,
                args.bytes("kid")?,
                args.text("item")?,
                args.bytes("ik")?,
                random,
            )?;
            Ok(results([("wrap", Tape::Bytes(wrap))]))
        }
        "lock.item_unwrap" => {
            let ik =
                lock::item_unwrap(args.bytes("ls")?, args.bytes("account")?, args.bytes("lock")?, args.bytes("kid")?, args.text("item")?, args.bytes("wrap")?)?;
            Ok(results([("ik", Tape::bytes(ik.expose()))]))
        }
        "lock.seal" => {
            let sealed = lock::seal(
                args.bytes("ik")?,
                args.bytes("lock")?,
                args.text("item")?,
                args.bytes("kid")?,
                &args.cbor_map("ctx")?,
                args.bytes("plaintext")?,
                random,
            )?;
            Ok(results([("sealed", Tape::Bytes(sealed))]))
        }
        "lock.open" => {
            let opened =
                lock::open(args.bytes("ik")?, args.bytes("lock")?, args.text("item")?, args.bytes("kid")?, &args.cbor_map("ctx")?, args.bytes("sealed")?)?;
            Ok(results([("plaintext", Tape::bytes(&opened))]))
        }
        "lock.items_digest" | "lock.open_members" | "lock.put_members" | "lock.web_body" | "lock.web_finish" | "lock.verify_put" | "lock.verify_open"
        | "lock.release_seal" | "lock.open_releases" => statements(operation, args, state, random),
        "lock.password_salt" => Ok(results([("salt", Tape::bytes(&lock::password_salt(random)?))])),
        "lock.password_hash" => Ok(results([("h", Tape::bytes(lock::password_hash(args.text("password")?, args.bytes("salt")?)?.expose()))])),
        "lock.password_wrap" => {
            let wrap = lock::password_wrap(
                args.bytes("ls")?,
                args.bytes("t")?,
                args.bytes("h")?,
                args.bytes("account")?,
                args.bytes("lock")?,
                args.bytes("kid")?,
                random,
            )?;
            Ok(results([("wrap", Tape::Bytes(wrap))]))
        }
        "lock.pw_members" | "lock.verify_pw" => pw_statements(operation, args, state),
        "lock.password_request" => {
            let made = lock::password_request(
                args.bytes("workerPk")?,
                args.bytes("account")?,
                args.bytes("lock")?,
                args.bytes("kid")?,
                args.bytes("h")?,
                args.uint("at")?,
                random,
            )?;
            Ok(results([("sealed", Tape::Bytes(made.sealed.clone())), ("reply", Tape::bytes(made.reply.expose()))]))
        }
        "lock.password_answer_open" => {
            let t = lock::password_answer_open(args.bytes("reply")?, args.bytes("account")?, args.bytes("lock")?, args.bytes("kid")?, args.bytes("answer")?)?;
            Ok(results([("t", Tape::bytes(t.expose()))]))
        }
        "lock.password_unwrap" => {
            let ls = lock::password_unwrap(
                args.bytes("t")?,
                args.bytes("h")?,
                args.bytes("account")?,
                args.bytes("lock")?,
                args.bytes("kid")?,
                args.bytes("wrap")?,
            )?;
            Ok(results([("ls", Tape::bytes(ls.expose()))]))
        }
        _ => Err(unknown(operation)),
    }
}

/// The activation a lock opening asks for: the id of a proven activation, or the caller's, which a marked instance refuses (rule 369).
fn asked(args: Args<'_>, state: &State) -> Result<[u8; 32], Fault> {
    match super::server::activation_of(args, state, args.bytes("account")?)? {
        Activation::Proven(proven) => Ok(*proven.id()),
        Activation::Given => Ok(*args.array_of::<32>("activation")?),
    }
}

/// The statements that open and fill the lock, and the releases of an item key.
fn statements(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "lock.items_digest" => Ok(results([("items", Tape::bytes(&lock::items_digest(&args.text_list("items")?)?))])),
        "lock.open_members" => {
            let items = args.text_list("items")?;
            let activation = asked(args, state)?;
            let asking = Asking { activation: &activation, work: args.text("work")? };
            let members = lock::open_members(
                args.array_of("account")?,
                args.array_of("bundle")?,
                args.array_of("device")?,
                &named(args, &items)?,
                &asking,
                args.uint("nbf")?,
                args.uint("exp")?,
            )?;
            Ok(results([("members", from_value(&sylo_crypto_core::cbor::Value::Map(members)))]))
        }
        "lock.put_members" => {
            let items = args.text_list("items")?;
            let members = lock::put_members(
                args.array_of("account")?,
                args.array_of("bundle")?,
                args.array_of("device")?,
                &named(args, &items)?,
                args.uint("nbf")?,
                args.uint("exp")?,
            )?;
            Ok(results([("members", from_value(&sylo_crypto_core::cbor::Value::Map(members)))]))
        }
        "lock.web_body" => {
            let items = args.text_list("items")?;
            let (account, bundle, device) = (args.array_of("account")?, args.array_of("bundle")?, args.array_of("device")?);
            let (nbf, exp) = (args.uint("nbf")?, args.uint("exp")?);
            let (kind, members) = if args.text("kind")? == "open" {
                let activation = asked(args, state)?;
                let asking = Asking { activation: &activation, work: args.text("work")? };
                (ObjectType::LockOpen, lock::open_members(account, bundle, device, &named(args, &items)?, &asking, nbf, exp)?)
            } else {
                (ObjectType::LockPut, lock::put_members(account, bundle, device, &named(args, &items)?, nbf, exp)?)
            };
            let (body, challenge) = lock::web_body(kind, &members, args.array_of("by")?)?;
            Ok(results([("body", Tape::Bytes(body)), ("challenge", Tape::text(&challenge))]))
        }
        "lock.web_finish" => {
            let kind = if args.text("kind")? == "open" { ObjectType::LockOpen } else { ObjectType::LockPut };
            let statement = lock::web_statement(kind, args.bytes("body")?, args.bytes("sig")?, args.bytes("ad")?, args.bytes("cd")?)?;
            Ok(results([("statement", Tape::Bytes(statement))]))
        }
        "lock.verify_put" => {
            let items = args.text_list("items")?;
            let chain = state.chain(args.handle("chain")?)?;
            verified(&lock::verify_put(chain, args.bytes("statement")?, args.uint("now")?, taken(args)?, &named(args, &items)?)?)
        }
        "lock.verify_open" => {
            let items = args.text_list("items")?;
            let chain = state.chain(args.handle("chain")?)?;
            let asking = Asking { activation: args.array_of("activation")?, work: args.text("work")? };
            verified(&lock::verify_open(chain, args.bytes("statement")?, args.uint("now")?, taken(args)?, &named(args, &items)?, &asking)?)
        }
        "lock.release_seal" => {
            let releasing = lock::Releasing {
                account: args.bytes("account")?,
                lock: args.bytes("lock")?,
                item: args.text("item")?,
                work: args.text("work")?,
                statement: args.bytes("statement")?,
            };
            // A proven activation's key, or the caller's, which a marked instance refuses (crypto objects spec, rule 369).
            let pk = match super::server::activation_of(args, state, releasing.account)? {
                Activation::Proven(proven) => proven.pk().to_vec(),
                Activation::Given => args.bytes("activationPk")?.to_vec(),
            };
            Ok(results([("sealed", Tape::Bytes(lock::release_seal(&pk, &releasing, args.bytes("ik")?, random)?))]))
        }
        "lock.open_releases" => {
            let (handle, chain) = (args.handle("handle")?, args.handle("chain")?);
            let (statement, now, work) = (args.bytes("statement")?, args.uint("now")?, args.text("work")?);
            let (lock_id, kid, taken): (&[u8; 16], &[u8; 16], Taken) = (args.array_of("lock")?, args.array_of("kid")?, taken(args)?);
            let held = args.maps("releases")?;
            let releases =
                held.iter().map(|release| Ok(Release { item: release.text("item")?, sealed: release.bytes("sealed")? })).collect::<Result<Vec<_>, Fault>>()?;
            let keys = state.with_sylo_and_chain(handle, chain, |sylo, chain| {
                Ok(lock::open_releases(chain, statement, now, taken, &lock::Opening { lock: lock_id, kid, work }, &sylo.activation, &releases)?)
            })?;
            let keys = keys.iter().map(|(item, ik)| results([("item", Tape::text(item)), ("ik", Tape::bytes(ik.expose()))])).collect();
            Ok(results([("keys", Tape::Array(keys))]))
        }
        _ => Err(unknown(operation)),
    }
}

/// The password statement (`lock-pw`, rule 305): its members for a device to sign, and its check by the key-release Worker.
fn pw_statements(operation: &str, args: Args<'_>, state: &mut State) -> Result<Tape, Fault> {
    let (lock_id, kid, seq) = (args.array_of("lock")?, args.array_of("kid")?, args.uint("seq")?);
    if operation == "lock.pw_members" {
        let op = match args.text("op")? {
            "set" => lock::PwOp::Set,
            "remove" => lock::PwOp::Remove,
            _ => return Err(super::misuse("an op is set or remove")),
        };
        let enrolling =
            lock::Enrolling { lock: lock_id, kid, op, seq, generation: args.uint("generation")?, request: args.optional_array_of::<32>("request")? };
        let members =
            lock::pw_members(args.array_of("account")?, args.array_of("bundle")?, args.array_of("device")?, &enrolling, args.uint("nbf")?, args.uint("exp")?)?;
        return Ok(results([("members", from_value(&sylo_crypto_core::cbor::Value::Map(members)))]));
    }
    let chain = state.chain(args.handle("chain")?)?;
    // A passkey never signs it (rule 305), so no connection is named: `seq` is the one the verifier expects.
    let enrolled = lock::verify_pw(chain, args.bytes("statement")?, args.uint("now")?, Taken::Unproved, lock_id, kid, seq)?;
    Ok(results([
        ("id", Tape::bytes(&enrolled.verified.id)),
        ("device", Tape::bytes(&enrolled.verified.signed.device)),
        ("role", Tape::text(enrolled.verified.signed.role.name())),
        ("op", Tape::text(if enrolled.op == lock::PwOp::Set { "set" } else { "remove" })),
        ("generation", int(enrolled.generation)?),
        ("request", enrolled.request.map_or(Tape::Null, |hash| Tape::bytes(&hash))),
    ]))
}
