//! The key-release Worker (crypto objects spec, rules 81 to 87): deposits checked as they arrive, and released to an activation with a
//! signed receipt in one call that redeems the deposit again against the newest chain, under an intent that still verifies, and keeps
//! nothing. When a deposit may be redeemed is the key release spec's.

use sylo_crypto_core::chain::Chain;
use sylo_crypto_core::check::ScopeEpoch;
use sylo_crypto_core::keyrelease::{KeyRelease, ReceiptFields, Redemption};
use sylo_crypto_core::lock;
use sylo_crypto_core::object::CancelTarget;
use sylo_crypto_core::random::Random;

use super::chain::intent_results;
use super::{Args, Fault, Object, State, misuse, results, unknown};
use crate::tape::Tape;

fn scope_list(scopes: &[ScopeEpoch]) -> Tape {
    Tape::Array(scopes.iter().map(|scope| results([("scope", Tape::text(&scope.scope)), ("epoch", Tape::Int(i64::from(scope.epoch)))])).collect())
}

/// The Worker's cancel records: required, an empty list when it holds none, so a caller that forgot them is misuse rather than "none".
fn cancelled(args: Args<'_>) -> Result<Vec<CancelTarget>, Fault> {
    args.maps("cancelled")?
        .into_iter()
        .map(|record| match record.0.keys().map(String::as_str).collect::<Vec<_>>().as_slice() {
            ["intent"] => Ok(CancelTarget::Intent(*record.array_of("intent")?)),
            ["routine"] => Ok(CancelTarget::Routine(String::from(record.text("routine")?))),
            ["task"] => Ok(CancelTarget::Task(String::from(record.text("task")?))),
            _ => Err(misuse("a cancel record names exactly one of intent, routine and task")),
        })
        .collect()
}

/// A redemption's inputs from a call's arguments: the intent, a renewal's parent, the clock and the deposit, under `chain`.
fn redemption<'a>(args: Args<'a>, chain: &'a Chain, cancelled: &'a [CancelTarget]) -> Result<Redemption<'a>, Fault> {
    Ok(Redemption {
        chain,
        intent: args.bytes("intent")?,
        parent: args.optional_bytes("parent")?,
        cancelled,
        now: args.uint("now")?,
        deposit: args.bytes("deposit")?,
    })
}

/// The Worker's keys kept behind a handle, with the public keys and key ids its key set entry names; a new generation's master secret once.
fn imported(state: &mut State, worker: KeyRelease, master: Option<Tape>) -> Result<Tape, Fault> {
    let keys = worker.generation()?;
    let lock_pk = worker.lock_keys()?.public();
    let mut answer = results([
        ("handle", state.keep(Object::KeyRelease(Box::new(worker)))?),
        ("signPk", Tape::bytes(&keys.sign)),
        ("signKid", Tape::bytes(&keys.sign_kid)),
        ("recipientPk", Tape::bytes(&keys.recipient)),
        ("recipientKid", Tape::bytes(&keys.recipient_kid)),
        ("lockPk", Tape::bytes(&lock_pk)),
    ]);
    if let (Some(master), Tape::Map(members)) = (master, &mut answer) {
        members.insert(String::from("master"), master);
    }
    Ok(answer)
}

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "keyrelease.import" => {
            let worker = KeyRelease::from_master(args.bytes("master")?).map_err(|_| misuse("a master secret is 32 bytes"))?;
            imported(state, worker, None)
        }
        "keyrelease.create" => {
            let (master, worker) = KeyRelease::create(random)?;
            imported(state, worker, Some(Tape::bytes(master.expose())))
        }
        "keyrelease.open_deposit" | "keyrelease.redeem" => {
            let redeem = operation == "keyrelease.redeem";
            state.with_keyrelease_and_chain(args.handle("handle")?, args.handle("chain")?, |worker, chain| {
                let records = cancelled(args)?;
                let redemption = redemption(args, chain, &records)?;
                let (intent, deposit, scopes) =
                    if redeem { worker.redeem(&redemption)? } else { worker.open_deposit(&redemption, super::chain::taken(args)?)? };
                let mut summary = intent_results(&intent)?;
                if let Tape::Map(members) = &mut summary {
                    members.insert(String::from("deposit"), Tape::bytes(&deposit));
                    members.insert(String::from(if redeem { "releasable" } else { "scopes" }), scope_list(&scopes));
                }
                Ok(summary)
            })
        }
        "keyrelease.release" => {
            let records = cancelled(args)?;
            let scopes = args
                .maps("scopes")?
                .into_iter()
                .map(|scope| {
                    Ok(ScopeEpoch {
                        scope: String::from(scope.text("scope")?),
                        epoch: u32::try_from(scope.uint("epoch")?).map_err(|_| misuse("an epoch past 2^32 - 1"))?,
                    })
                })
                .collect::<Result<Vec<_>, Fault>>()?;
            let prev = if args.present("prev") { Some(args.array_of::<32>("prev")?) } else { None };
            let fields = ReceiptFields { seq: args.uint("seq")?, prev, scopes: &scopes, due: args.uint("due")? };
            state.with_keyrelease_and_chain(args.handle("handle")?, args.handle("chain")?, |worker, chain| {
                let (receipt, release) = worker.release(&redemption(args, chain, &records)?, args.bytes("activationKey")?, &fields, random)?;
                Ok(results([("receipt", Tape::Bytes(receipt)), ("release", Tape::Bytes(release))]))
            })
        }
        "keyrelease.lock_pw_peek" => state.with_keyrelease(args.handle("handle")?, |worker| {
            let ask = worker.lock_keys()?.open_request(args.bytes("account")?, args.bytes("lock")?, args.bytes("kid")?, args.bytes("request")?)?;
            Ok(results([("at", super::int(ask.at)?), ("id", Tape::bytes(&sylo_crypto_core::hash::sha256(args.bytes("request")?)))]))
        }),
        "keyrelease.lock_pw_attempt" | "keyrelease.lock_pw_enrol" => {
            state.with_keyrelease(args.handle("handle")?, |worker| lock_pw(operation, worker, args, random))
        }
        _ => Err(unknown(operation)),
    }
}

/// The key-release Worker's half of the Locked folder's password (key release spec, rules 73 to 75): a request opened, `t` computed and sealed to the
/// device's one-time key, and, for an attempt, compared with the verifier kept; `t` never leaves the module.
fn lock_pw(operation: &str, worker: &KeyRelease, args: Args<'_>, random: &mut dyn Random) -> Result<Tape, Fault> {
    let (account, lock, kid) = (args.bytes("account")?, args.bytes("lock")?, args.bytes("kid")?);
    let keys = worker.lock_keys()?;
    let ask = keys.open_request(account, lock, kid, args.bytes("request")?)?;
    let t = keys.answer_for(account, lock, kid, ask.h.expose())?;
    let verifier = lock::password_verifier(t.expose());
    if operation == "keyrelease.lock_pw_enrol" {
        let answer = lock::password_answer_seal(&ask.reply, account, lock, kid, t.expose(), random)?;
        return Ok(results([("verifier", Tape::bytes(&verifier)), ("answer", Tape::Bytes(answer))]));
    }
    // A comparison of hashes in constant time: the verifier is no secret, but nothing here leaks a byte of where a guess went wrong.
    let kept = args.array_of::<32>("verifier")?;
    let matched = kept.iter().zip(verifier.iter()).fold(0u8, |difference, (kept, made)| difference | (kept ^ made)) == 0;
    let answer = if matched { Some(lock::password_answer_seal(&ask.reply, account, lock, kid, t.expose(), random)?) } else { None };
    Ok(results([("matched", Tape::Bool(matched)), ("answer", answer.map_or(Tape::Null, Tape::Bytes))]))
}
