//! The sealed view (crypto objects spec, rules 207 to 212, 214, 215 and 287): a one-time key behind a handle on each end, the offer the device signs and the reply the
//! extension's session key signs, and then the two directions' sealing and opening, which hold their keys and counters in the instance.

use sylo_crypto_core::Code;
use sylo_crypto_core::random::Random;
use sylo_crypto_core::view::{Expect, Prepared, View};

use super::{Args, Fault, Object, State, int, misuse, results, unknown};
use crate::tape::Tape;

/// How many accepted offers' ids an instance remembers to refuse a repeat (rule 208): far more than the views one start of the extension sees in
/// an offer's two minutes of life.
const SEEN: usize = 256;

/// A view asked for a step it isn't at is a broken contract, never a verdict on its input: the core says `internal` for it.
fn step<T>(done: Result<T, Code>) -> Result<T, Fault> {
    done.map_err(|code| if code == Code::Internal { misuse("the view is at another step") } else { code.into() })
}

fn prepared(handle: Tape, made: Prepared) -> Tape {
    results([("handle", handle), ("body", Tape::Bytes(made.body)), ("message", Tape::Bytes(made.message))])
}

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "view.begin" => {
            let (view, public, browser) = View::begin(random, args.array_of("browser")?)?;
            let handle = state.keep(Object::View(Box::new(view)))?;
            Ok(results([("handle", handle), ("pk", Tape::bytes(&public)), ("browser", Tape::bytes(&browser))]))
        }
        "view.offered" => {
            step(state.view_mut(args.handle("handle")?)?.offered(args.bytes("offer")?))?;
            Ok(results([]))
        }
        "view.establish" => {
            step(state.view_mut(args.handle("handle")?)?.establish(args.bytes("reply")?))?;
            Ok(results([]))
        }
        "view.accept" => {
            let expect = Expect { view: args.text("view")?, run: args.optional_text("run")? };
            let (view, id, made) = View::accept(
                args.bytes("offer")?,
                args.bytes("head")?,
                args.optional_array_of("account")?,
                expect,
                args.array_of("browser")?,
                args.uint("now")?,
                args.optional_bytes("grant")?,
                random,
            )?;
            let delegation = view.delegation().cloned();
            if state.seen_offer(id) {
                return Err(Code::ReplayedRequest.into());
            }
            state.remember_offer(id, SEEN);
            let handle = state.keep(Object::View(Box::new(view)))?;
            let mut out = prepared(handle, made);
            if let Tape::Map(members) = &mut out {
                members.insert(String::from("offer"), Tape::bytes(&id));
                // A view opened under a web grant says what it rests on (rule 287), which the extension rechecks.
                if let Some(delegation) = delegation {
                    members.insert(String::from("grant"), Tape::bytes(&delegation.grant));
                    members.insert(String::from("signer"), Tape::bytes(&delegation.signer));
                    members.insert(String::from("until"), int(delegation.until)?);
                }
            }
            Ok(out)
        }
        "view.offer_prepare" => {
            let made = step(state.view_mut(args.handle("handle")?)?.offer_prepare(
                args.bytes("grant")?,
                args.array_of("session")?,
                args.array_of("account")?,
                args.text("view")?,
                args.text("run")?,
                args.uint("at")?,
                args.uint("exp")?,
                random,
            ))?;
            Ok(results([("body", Tape::Bytes(made.body)), ("message", Tape::Bytes(made.message))]))
        }
        "view.offer_finish" => {
            let offer = step(state.view_mut(args.handle("handle")?)?.offer_finish(args.bytes("signature")?))?;
            Ok(results([("offer", Tape::Bytes(offer))]))
        }
        "view.finish_reply" => {
            let reply = step(state.view_mut(args.handle("handle")?)?.finish_reply(args.bytes("signature")?))?;
            Ok(results([("reply", Tape::Bytes(reply))]))
        }
        "view.seal" => {
            let message = step(state.view_mut(args.handle("handle")?)?.seal(args.bytes("payload")?))?;
            Ok(results([("message", Tape::Bytes(message))]))
        }
        "view.open" => {
            let payload = step(state.view_mut(args.handle("handle")?)?.open(args.bytes("message")?))?;
            Ok(results([("payload", Tape::Bytes(payload.to_vec()))]))
        }
        "view.state" => {
            let view = state.view(args.handle("handle")?)?;
            Ok(results([("view", Tape::text(view.view())), ("open", Tape::Bool(view.is_open()))]))
        }
        _ => Err(unknown(operation)),
    }
}
