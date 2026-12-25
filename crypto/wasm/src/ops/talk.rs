//! Talk (crypto objects spec, rules 371 to 376): the check of a talk card on its account's own chain, which the backend makes before it stores
//! one. What only a full device does (making a pair of talk secrets with their record and card, opening a record, checking a contact's card)
//! is a native instance's alone: no Worker or page holds an ARK. No call gives either secret to its caller.

use sylo_crypto_core::talk::{self, Card, Number, Public};

use super::{Args, Fault, State, unknown};
use crate::tape::Tape;

/// A number and its three public keys, with what else a call gives.
fn keys_with(more: Vec<(&'static str, Tape)>, number: Number, public: &Public) -> Tape {
    let keys = [
        ("rotations", Tape::Int(i64::from(number.rotations))),
        ("n", Tape::Int(i64::from(number.n))),
        ("pk", Tape::bytes(&public.pk)),
        ("spk", Tape::bytes(&public.spk)),
        ("apk", Tape::bytes(&public.apk)),
    ];
    Tape::Map(more.into_iter().chain(keys).map(|(name, value)| (String::from(name), value)).collect())
}

fn card_result(card: &Card) -> Tape {
    keys_with(vec![("account", Tape::bytes(&card.account))], card.number, &card.public)
}

/// The check that needs no key.
pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &State) -> Result<Tape, Fault> {
    match operation {
        "talk_card.verify_own" => Ok(card_result(&talk::verify_own_card(state.chain(args.handle("chain")?)?, args.bytes("card")?)?)),
        #[cfg(not(target_arch = "wasm32"))]
        "talk_card.verify" => device::verify(args),
        _ => Err(unknown(operation)),
    }
}

/// What only a full device does (rules 373 to 376): native instances only.
#[cfg(not(target_arch = "wasm32"))]
pub(super) mod device {
    use sylo_crypto_core::peers::Served;
    use sylo_crypto_core::random::Random;
    use sylo_crypto_core::talk::{self, Reader, ServedRecord};

    use super::super::peers::{pinned_of, u32_of};
    use super::super::{Args, Fault, State, unknown};
    use super::{card_result, keys_with};
    use crate::tape::Tape;

    /// `dev.make_talk`, `device.make_talk`, `dev.open_talk` and `device.open_talk`.
    pub(in super::super) fn dispatch(family: &str, action: &str, args: Args<'_>, state: &State, random: &mut dyn Random) -> Result<Tape, Fault> {
        let root = state.root(args.handle("handle")?, family)?;
        let chain = super::super::root::vault_chain(args, state)?;
        match action {
            "make_talk" => {
                let made = talk::make(root, chain, u32_of(args, "n")?, args.uint("now")?, random)?;
                let sent = vec![("id", Tape::text(&made.item)), ("envelope", Tape::Bytes(made.envelope)), ("card", Tape::Bytes(made.card))];
                Ok(keys_with(sent, made.keys.number(), &made.keys.public()?))
            }
            "open_talk" => {
                let (id, version, seen) = (args.text("id")?, args.uint("version")?, args.nullable_uint("seen")?);
                let keys = talk::open(root, chain, &ServedRecord { id, version, seen, envelope: args.bytes("envelope")? })?;
                Ok(keys_with(Vec::new(), keys.number(), &keys.public()?))
            }
            _ => Err(unknown(action)),
        }
    }

    /// `talk_card.verify`: a contact's card (rule 376).
    pub(super) fn verify(args: Args<'_>) -> Result<Tape, Fault> {
        // As in `person.verify`, what the caller doesn't have it gives as null: a forgotten pin would be first sight on the backend's word, and
        // a forgotten held card would let an older one pass.
        let optional = |name: &str| if *args.get(name)? == Tape::Null { Ok(None) } else { args.bytes(name).map(Some) };
        let pin = if *args.get("pin")? == Tape::Null { None } else { Some(pinned_of(args.map("pin")?)?) };
        let line = args.byte_list("line")?;
        let served = Served { first: optional("first")?, line: &line, card: None };
        let reader = Reader { pin: pin.as_ref(), first_id: optional("first_id")?, held: optional("held")? };
        Ok(card_result(&talk::verify_card(args.array_of("contact")?, &served, &reader, args.bytes("card")?)?))
    }
}
