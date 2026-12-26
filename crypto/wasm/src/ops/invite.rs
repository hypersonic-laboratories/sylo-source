//! An invite's keys bound to its inviter, the join proofs, the contact key and the contact card's box (people spec 1.6, rules 25 to 29, 54
//! to 56). The secret comes in with the link it is part of; what goes out is the lookup key, which a redeemer sends the backend, its lookup,
//! which the inviter posts, a proof, and the contact key, which each side keeps in its own sealed `contact` record. The MAC key stays here:
//! a proof is made and checked in the core, so no call hands it out.
//!
//! A contact card's box is sealed and opened by a phone alone (rule 51: only a phone makes an invite, joins or completes a link, and a web
//! device changes nothing of a person's contacts), so its calls are native instances' only, out of the module every Worker loads. So
//! are a contact photo's (people spec 1.7, rules 61 and 62). A box's `n` is drawn here for every box, never taken from the caller.

#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
use sylo_crypto_core::Code;
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
use sylo_crypto_core::contact::{self, ContactCard};
use sylo_crypto_core::invite;
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
use sylo_crypto_core::photo::{self, ContactPhoto};
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
use sylo_crypto_core::random::Random;

#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
use super::int;
use super::{Args, Fault, results, unknown};
use crate::tape::Tape;

/// The link's parts every call takes: the secret, the inviter's account id and the invite's id.
type Parts<'a> = (&'a [u8], &'a [u8], &'a [u8]);

fn parts(args: Args<'_>) -> Result<Parts<'_>, Fault> {
    Ok((args.bytes("secret")?, args.bytes("inviter")?, args.bytes("invite")?))
}

#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
/// A card as the caller gives it (rule 55): `from`, `to`, `rev`, `name`, `creature`, `at` and optionally `birthday`. An account id of the
/// wrong size is a card not of rule 55's shape, as the core refuses one.
fn card_of(card: Args<'_>) -> Result<ContactCard, Fault> {
    let account = |name: &str| card.bytes(name).and_then(|bytes| <[u8; 32]>::try_from(bytes).map_err(|_| Fault::from(Code::MalformedCard)));
    Ok(ContactCard {
        from: account("from")?,
        to: account("to")?,
        rev: card.uint("rev")?,
        name: String::from(card.text("name")?),
        creature: String::from(card.text("creature")?),
        birthday: card.optional_text("birthday")?.map(String::from),
        at: card.uint("at")?,
    })
}

#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
fn card_tape(card: &ContactCard) -> Result<Tape, Fault> {
    Ok(results([
        ("from", Tape::bytes(&card.from)),
        ("to", Tape::bytes(&card.to)),
        ("rev", int(card.rev)?),
        ("name", Tape::text(&card.name)),
        ("creature", Tape::text(&card.creature)),
        ("birthday", card.birthday.as_deref().map_or(Tape::Null, Tape::text)),
        ("at", int(card.at)?),
    ]))
}

pub(super) fn dispatch(operation: &str, args: Args<'_>) -> Result<Tape, Fault> {
    match operation {
        "invite.keys" => {
            let (secret, inviter, invite) = parts(args)?;
            let keys = invite::keys(secret, inviter, invite)?;
            Ok(results([("lookupKey", Tape::bytes(keys.lookup_key())), ("lookup", Tape::bytes(keys.lookup()))]))
        }
        "invite.contact_key" => {
            let (secret, inviter, invite) = parts(args)?;
            Ok(results([("key", Tape::bytes(invite::contact_key(secret, inviter, invite)?.expose()))]))
        }
        "invite.join_proof" => {
            let (secret, inviter, invite) = parts(args)?;
            Ok(results([("proof", Tape::bytes(&invite::join_proof(secret, inviter, invite, args.bytes("redeemer")?)?))]))
        }
        "invite.check_join_proof" => {
            let (secret, inviter, invite) = parts(args)?;
            invite::check_join_proof(secret, inviter, invite, args.bytes("redeemer")?, args.bytes("proof")?)?;
            Ok(results([("valid", Tape::Bool(true))]))
        }
        "invite.accept_proof" => {
            let (secret, inviter, invite) = parts(args)?;
            let proof = invite::accept_proof(secret, inviter, invite, args.bytes("redeemer")?, args.bytes("first")?)?;
            Ok(results([("proof", Tape::bytes(&proof))]))
        }
        "invite.check_accept_proof" => {
            let (secret, inviter, invite) = parts(args)?;
            invite::check_accept_proof(secret, inviter, invite, args.bytes("redeemer")?, args.bytes("first")?, args.bytes("proof")?)?;
            Ok(results([("valid", Tape::Bool(true))]))
        }
        _ => Err(unknown(operation)),
    }
}

/// A contact card's calls (rules 55 and 56): native instances only.
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
pub(super) fn card(operation: &str, args: Args<'_>, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "contact_card.seal" => {
            let card = card_of(args.map("card")?)?;
            Ok(results([("box", Tape::bytes(&contact::seal(args.bytes("key")?, args.bytes("invite")?, &card, random)?))]))
        }
        "contact_card.open" => {
            let (from, to, invite) = (args.bytes("from")?, args.bytes("to")?, args.bytes("invite")?);
            let card = contact::open(args.bytes("key")?, args.bytes("box")?, from, to, invite, args.uint("rev")?)?;
            Ok(results([("card", card_tape(&card)?)]))
        }
        _ => Err(unknown(operation)),
    }
}

/// A photo as the caller gives it (rule 61): `from`, `to`, `rev`, `at` and `jpeg`, null for none.
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
fn photo_of(given: Args<'_>) -> Result<ContactPhoto, Fault> {
    let account = |name: &str| given.bytes(name).and_then(|bytes| <[u8; 32]>::try_from(bytes).map_err(|_| Fault::from(Code::MalformedPhoto)));
    Ok(ContactPhoto {
        from: account("from")?,
        to: account("to")?,
        rev: given.uint("rev")?,
        jpeg: given.optional_bytes("jpeg")?.map(<[u8]>::to_vec),
        at: given.uint("at")?,
    })
}

/// A contact photo's calls (rules 61 and 62): native instances only.
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
pub(super) fn photo(operation: &str, args: Args<'_>, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "contact_photo.clean" => Ok(results([("jpeg", Tape::bytes(&photo::clean(args.bytes("picture")?)?))])),
        "contact_photo.seal" => {
            let given = photo_of(args.map("photo")?)?;
            Ok(results([("box", Tape::bytes(&photo::seal(args.bytes("key")?, args.bytes("invite")?, &given, random)?))]))
        }
        "contact_photo.open" => {
            let (from, to, invite) = (args.bytes("from")?, args.bytes("to")?, args.bytes("invite")?);
            let opened = photo::open(args.bytes("key")?, args.bytes("box")?, from, to, invite, args.uint("rev")?)?;
            let photo = results([
                ("from", Tape::bytes(&opened.from)),
                ("to", Tape::bytes(&opened.to)),
                ("rev", int(opened.rev)?),
                ("jpeg", opened.jpeg.as_deref().map_or(Tape::Null, Tape::bytes)),
                ("at", int(opened.at)?),
            ]);
            Ok(results([("photo", photo)]))
        }
        _ => Err(unknown(operation)),
    }
}
