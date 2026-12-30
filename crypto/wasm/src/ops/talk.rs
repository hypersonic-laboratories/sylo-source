//! Talk (crypto objects spec, rules 371 to 376): the check of a talk card on its account's own chain, which the backend makes before it stores
//! one. What only a full device does (making a pair of talk secrets with their record and card, opening a record, checking a contact's card,
//! wrapping a talk secret for a browser and seeing that the card is owed a turn) is a native instance's alone: no Worker or page holds an ARK.
//! The two secrets stay behind a handle, and no call gives either to its caller. A web device's handle (change `web-talk`) is opened in
//! `web_device`, from a talk wrap or the key page's storage.

use sylo_crypto_core::talk::{self, Card, Number, Public, TalkPublic};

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

/// A checked card: its account, number and keys, and its `head` (rule 391), 0 for a card without one.
fn card_result(card: &Card) -> Tape {
    keys_with(vec![("account", Tape::bytes(&card.account)), ("head", Tape::Int(i64::from(card.head)))], card.number, &card.public)
}

/// A web device's handle with its number and the two public keys the talk secret alone gives (rule 390), with what else a call gives: no
/// `apk`, which it can't derive.
pub(super) fn web_keys_with(more: Vec<(&'static str, Tape)>, number: Number, public: &TalkPublic) -> Tape {
    let keys = [
        ("rotations", Tape::Int(i64::from(number.rotations))),
        ("n", Tape::Int(i64::from(number.n))),
        ("pk", Tape::bytes(&public.pk)),
        ("spk", Tape::bytes(&public.spk)),
    ];
    Tape::Map(more.into_iter().chain(keys).map(|(name, value)| (String::from(name), value)).collect())
}

/// The check that needs no key.
pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &State) -> Result<Tape, Fault> {
    match operation {
        "talk_card.verify_own" => Ok(card_result(&talk::verify_own_card(state.chain(args.handle("chain")?)?, args.bytes("card")?)?)),
        #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
        "talk_card.verify" => device::verify(args),
        // whether the account's talk card is owed a turn, which a full device makes (rule 391)
        #[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
        "talk_card.turn_owed" => Ok(super::results([("owed", Tape::Bool(talk::turn_owed(state.chain(args.handle("chain")?)?, args.bytes("card")?)?))])),
        _ => Err(unknown(operation)),
    }
}

/// What only a full device does (rules 373 to 376): native instances only.
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
pub(super) mod device {
    use sylo_crypto_core::peers::Served;
    use sylo_crypto_core::random::Random;
    use sylo_crypto_core::talk::{self, Keys, Made, Reader, ServedRecord};
    use sylo_crypto_core::talk_handle::{Newest, Talk};

    use super::super::peers::{pinned_of, u32_of};
    use super::super::{Args, Fault, Object, State, results, unknown};
    use super::{card_result, keys_with};
    use crate::tape::Tape;

    /// `dev.make_talk`, `device.make_talk`, `dev.open_talk` and `device.open_talk`.
    pub(in super::super) fn dispatch(family: &str, action: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
        let root = state.root(args.handle("handle")?, family)?;
        let chain = super::super::root::vault_chain(args, state)?;
        match action {
            "make_talk" => {
                let made = talk::make(root, chain, u32_of(args, "n")?, args.uint("now")?, random)?;
                made_result(made, state)
            }
            "open_talk" => {
                let (id, version, seen) = (args.text("id")?, args.uint("version")?, args.nullable_uint("seen")?);
                let keys = talk::open(root, chain, &ServedRecord { id, version, seen, envelope: args.bytes("envelope")? })?;
                held(Vec::new(), keys, state)
            }
            _ => Err(unknown(action)),
        }
    }

    /// `talk.seal_wrap`: a talk wrap of the handle's talk secret for a web entry of the chain's last head (rule 389), to the recipient that head
    /// lists for it, refused while the account's newest card, `newest`, names a head past the chain's (`stale_bundle`).
    pub(in super::super) fn seal_wrap(args: Args<'_>, state: &State, random: &mut dyn Random) -> Result<Tape, Fault> {
        let talk = state.talk(args.handle("handle")?)?;
        let newest = Newest { chain: state.chain(args.handle("chain")?)?, card: args.bytes("newest")? };
        let wrap = talk.seal_wrap(&newest, args.array_of("device")?, args.uint("now")?, random)?;
        Ok(results([("envelope", Tape::Bytes(wrap))]))
    }

    /// `device.rotated_talk`: the record and card of the keys this device's rotation made, or null when none wait (rule 383).
    pub(in super::super) fn rotated(args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
        let chain = super::super::root::vault_chain(args, state)?;
        let made = state.platform(args.handle("handle")?)?.rotated_talk(chain, args.uint("now")?, random)?;
        Ok(results([("talk", made.map_or(Ok(Tape::Null), |made| made_result(made, state))?)]))
    }

    fn made_result(made: Made, state: &mut State) -> Result<Tape, Fault> {
        let sent = vec![("id", Tape::text(&made.item)), ("envelope", Tape::Bytes(made.envelope)), ("card", Tape::Bytes(made.card))];
        held(sent, made.keys, state)
    }

    /// Keeps `keys` behind a handle, and gives it with their number, their public halves and `more`.
    fn held(mut more: Vec<(&'static str, Tape)>, keys: Keys, state: &mut State) -> Result<Tape, Fault> {
        let (number, public) = (keys.number(), keys.public()?);
        more.push(("handle", state.keep(Object::Talk(Box::new(Talk::new(keys))))?));
        Ok(keys_with(more, number, &public))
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
