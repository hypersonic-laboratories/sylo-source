//! Peers (crypto objects spec, rules 344 to 359) over the vectors' values: the peer signing key, the card, the line's statements and their
//! checks, the contact pin, the check of a contact, and the peer item.

use alloc::format;

use super::{Failure, In, Members, Out, Outcome, Steady, Tree, misuse, pin, to_map};
use crate::chain::{Chain, Verifier};
use crate::ed25519::Seed;
use crate::es256;
use crate::keys::Ark;
use crate::line::{self, Signer};
use crate::make;
use crate::object::{self, ObjectType};
use crate::peers::{self, Handoffs, Item, Opening, Pinned, SenderCards, Served};
use crate::platform;
use crate::root::Root;
use crate::secret::Secret;
use crate::sign::{SigningKey, sign_object_deterministic};

/// The operations this file runs.
pub(super) const OPERATIONS: [&str; 10] = [
    "derive_peer_signing",
    "make_peer_card",
    "verify_own_card",
    "make_line_statement",
    "verify_own_line",
    "verify_contact_pin",
    "verify_person",
    "seal_peer_item",
    "open_peer_item",
    "check_peer_item",
];

pub(super) fn u32_of(inputs: In<'_>, name: &str) -> Result<u32, Failure> {
    u32::try_from(inputs.uint(name)?).map_err(|_| misuse(format!("`{name}` is at most 2^32 - 1")))
}

/// The chain in `heads`, checked first as `verify_bundle` checks it, with the pin if one is given.
pub(super) fn chain_of(inputs: In<'_>) -> Result<Chain, Failure> {
    let verifier = if inputs.boolean("production")? { Verifier::Production } else { Verifier::Development };
    Ok(Chain::verify(&inputs.byte_items("heads")?, verifier, pin(inputs)?.as_ref())?)
}

/// A pin's values, as `verify_person` takes them and `verify_contact_pin` gives them.
pub(super) fn pinned_of(pin: In<'_>) -> Result<Pinned, Failure> {
    Ok(Pinned {
        first: pin.array_of("first")?,
        n: u32_of(pin, "n")?,
        line: pin.array_of("line")?,
        rotations: u32_of(pin, "rotations")?,
        identity: pin.array_of("identity")?,
        floor: u32_of(pin, "floor")?,
        epoch: u32_of(pin, "epoch")?,
    })
}

fn pinned_out(out: Out, pinned: &Pinned) -> Result<Out, Failure> {
    out.bytes("first", &pinned.first)
        .int("n", pinned.n.into())?
        .bytes("line", &pinned.line)
        .int("rotations", pinned.rotations.into())?
        .bytes("identity", &pinned.identity)
        .int("floor", pinned.floor.into())
}

/// Rule 357's statement from its members, signed by the secret given (ES256 with its deterministic nonce, so cases can compare bytes), or
/// finished with a platform key's DER signature (rule 31).
fn make_line_statement(inputs: In<'_>) -> Outcome {
    let given: Members =
        inputs.0.iter().filter(|(name, _)| !matches!(name.as_str(), "secret" | "signature")).map(|(name, tree)| (name.clone(), tree.clone())).collect();
    let members = to_map(&given).ok_or_else(|| misuse("a null in the members"))?;
    let key = inputs.object("key")?;
    let statement = match (key.text("alg")?, inputs.optional_bytes("secret")?, inputs.optional_bytes("signature")?) {
        ("ed25519", Some(secret), None) => {
            let seed = Seed::from_bytes(secret)?;
            let body = make::line_body(&line::with_key(&members, &Signer::of(SigningKey::Ed25519(&seed))?)?)?;
            sign_object_deterministic(SigningKey::Ed25519(&seed), &body)?
        }
        ("es256", Some(secret), None) => {
            let private = es256::PrivateKey::from_bytes(secret)?;
            let body = make::line_body(&line::with_key(&members, &Signer::of(SigningKey::Es256(&private))?)?)?;
            sign_object_deterministic(SigningKey::Es256(&private), &body)?
        }
        ("es256", None, Some(signature)) => {
            let public: [u8; es256::PUBLIC_LEN] = key.array_of("pk")?;
            let prepared = platform::prepare_line_statement(&members, &public)?;
            platform::finish_line_statement(&public, &prepared.body, signature)?
        }
        _ => return Err(misuse("a statement is signed by a secret of its key's algorithm, or carries an ES256 key's signature")),
    };
    let decoded = object::decode(ObjectType::PeerLine, &statement)?;
    Out::new().bytes("statement", &statement).bytes("id", &decoded.id()?).done()
}

fn verify_person(inputs: In<'_>) -> Outcome {
    let line = inputs.byte_items("line")?;
    let served = Served { first: inputs.optional_bytes("first")?, line: &line, card: inputs.optional_bytes("card")? };
    let pin = if inputs.has("pin") { Some(pinned_of(inputs.object("pin")?)?) } else { None };
    // The spec's operation is a full device's, which follows handoffs; `handoffs` false is anyone else's check.
    let handoffs = if inputs.has("handoffs") && !inputs.boolean("handoffs")? { Handoffs::Left } else { Handoffs::Followed };
    let person = peers::verify_person(&inputs.array_of("contact")?, &served, pin.as_ref(), inputs.optional_bytes("first_id")?, handoffs)?;
    let out = pinned_out(Out::new(), &person.pinned)?.tree("moved", Tree::Bool(person.moved));
    match person.card {
        Some(card) => out.int("epoch", card.epoch.into())?.bytes("kid", &card.kid).bytes("spk", &card.spk).done(),
        None => out.done(),
    }
}

fn item_of<'a>(inputs: In<'a>, from: &'a [u8; 32], to: &'a [u8; 32], id: &'a [u8; 16]) -> Result<Item<'a>, Failure> {
    Ok(Item { from, to, id, kind: inputs.text("kind")?, at: inputs.uint("at")?, exp: inputs.uint("exp")?, body: inputs.bytes("body")? })
}

fn open_peer_item(inputs: In<'_>) -> Outcome {
    let cards = inputs.object("cards")?;
    let earlier = match (cards.optional_bytes("earlier")?, cards.has("learned")) {
        (Some(card), true) => Some((card, cards.uint("learned")?)),
        (None, false) => None,
        _ => return Err(misuse("the earlier card comes with `learned`, and only with it")),
    };
    let (account, from) = (inputs.array_of("account")?, inputs.array_of("from")?);
    let opening = Opening {
        account: &account,
        from: &from,
        cards: SenderCards { newest: cards.bytes("newest")?, earlier },
        floor: u32_of(inputs, "floor")?,
        stored: inputs.uint("stored")?,
        now: inputs.uint("now")?,
    };
    let item = peers::open_item(inputs.bytes("secret")?, inputs.int("kem")?, inputs.bytes("envelope")?, &opening)?;
    Out::new()
        .bytes("from", &item.from)
        .bytes("id", &item.id)
        .text("kind", &item.kind)
        .int("at", item.at)?
        .int("exp", item.exp)?
        .bytes("body", &item.body)
        .bytes("item", &item.item)
        .done()
}

pub(super) fn run(operation: &str, inputs: In<'_>) -> Outcome {
    match operation {
        "derive_peer_signing" => {
            let public = peers::peer_signing(inputs.bytes("secret")?)?.public()?;
            Out::new().bytes("pk", &public).bytes("kid", &peers::peer_signing_kid(&public)?).done()
        }
        "make_peer_card" => {
            let root = Root::from_ark(Ark::from_secret(Secret::copy_from(inputs.bytes("ark")?)?));
            let card = peers::make_card(&root, &inputs.array_of("account")?, u32_of(inputs, "epoch")?, inputs.int("kem")?, inputs.uint("at")?, &mut Steady)?;
            Out::new().bytes("card", &card).done()
        }
        "verify_own_card" => {
            let card = peers::verify_own_card(&chain_of(inputs)?, inputs.bytes("card")?)?;
            Out::new().bytes("account", &card.account).int("epoch", card.epoch.into())?.bytes("kid", &card.kid).bytes("spk", &card.spk).done()
        }
        "make_line_statement" => make_line_statement(inputs),
        "verify_own_line" => {
            let now = if inputs.has("now") { Some(inputs.uint("now")?) } else { None };
            let own = line::verify_own_line(&chain_of(inputs)?, &inputs.byte_items("held")?, &inputs.byte_items("statements")?, now)?;
            Out::new().int("n", own.n.into())?.bytes("line", &own.line).tree("replaced", Tree::Bool(own.replaced)).done()
        }
        "verify_contact_pin" => {
            let verified = peers::verify_contact_pin(&chain_of(inputs)?, inputs.bytes("pin")?, inputs.optional_bytes("held")?)?;
            let out = pinned_out(Out::new().bytes("contact", &verified.contact), &verified.pinned)?;
            out.int("epoch", verified.pinned.epoch.into())?.bytes("device", &verified.device).text("role", verified.role.name()).done()
        }
        "verify_person" => verify_person(inputs),
        "seal_peer_item" => {
            let (from, to, id) = (inputs.array_of("from")?, inputs.array_of("to")?, inputs.array_of("id")?);
            let item = item_of(inputs, &from, &to, &id)?;
            let (secret, card) = (inputs.bytes("secret")?, inputs.bytes("card")?);
            let sealed = peers::seal_item_with(secret, u32_of(inputs, "epoch")?, &item, card, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?, &mut Steady)?;
            Out::new().bytes("envelope", &sealed.envelope).bytes("item", &sealed.item).done()
        }
        "open_peer_item" => open_peer_item(inputs),
        "check_peer_item" => {
            let item = peers::check_peer_item(inputs.bytes("item")?, inputs.bytes("card")?)?;
            Out::new()
                .bytes("from", &item.from)
                .bytes("to", &item.to)
                .bytes("id", &item.id)
                .text("kind", &item.kind)
                .int("at", item.at)?
                .int("exp", item.exp)?
                .int("epoch", item.epoch.into())?
                .done()
        }
        _ => Err(misuse(format!("no peers operation `{operation}`"))),
    }
}
