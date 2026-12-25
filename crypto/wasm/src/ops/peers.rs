//! Peers (crypto objects spec, rules 344 to 359): the checks every holder of a chain makes of a card and a line, the check of a contact's
//! line and card against a pin, a contact pin's own check, the item a person's Sylo signs, seals and opens with the `peers` secret a
//! sub-intent released, and the check of a signed item against a card that needs no key. What only a full device makes (a card, a line statement the words or the identity key sign, a head held back for
//! its statement) is a native instance's alone, but for the test build's two line statement calls: no Worker or page holds an ARK or the recovery words.

use sylo_crypto_core::cbor::Value;
use sylo_crypto_core::chain::Chain;
use sylo_crypto_core::contact;
use sylo_crypto_core::item_body;
use sylo_crypto_core::line;
use sylo_crypto_core::peers::{self, Handoffs, Item, Opening, Pinned, SenderCards, Served};
use sylo_crypto_core::random::Random;

use super::{Args, Fault, State, Sylo, from_value, int, misuse, results, unknown};
use crate::tape::Tape;

pub(super) fn u32_of(args: Args<'_>, name: &str) -> Result<u32, Fault> {
    u32::try_from(args.uint(name)?).map_err(|_| misuse(format!("`{name}` is at most 2^32 - 1")))
}

fn number(value: u32) -> Tape {
    Tape::Int(i64::from(value))
}

/// What a pin holds of a contact's line, as `person.verify` takes it and `contact_pin.verify` gives it.
pub(super) fn pinned_of(pin: Args<'_>) -> Result<Pinned, Fault> {
    Ok(Pinned {
        first: *pin.array_of("first")?,
        n: u32_of(pin, "n")?,
        line: *pin.array_of("line")?,
        rotations: u32_of(pin, "rotations")?,
        identity: *pin.array_of("identity")?,
        floor: u32_of(pin, "floor")?,
        epoch: u32_of(pin, "epoch")?,
    })
}

fn pinned_members(pinned: &Pinned) -> [(&'static str, Tape); 6] {
    [
        ("first", Tape::bytes(&pinned.first)),
        ("n", number(pinned.n)),
        ("line", Tape::bytes(&pinned.line)),
        ("rotations", number(pinned.rotations)),
        ("identity", Tape::bytes(&pinned.identity)),
        ("floor", number(pinned.floor)),
    ]
}

fn with(members: [(&'static str, Tape); 6], more: Vec<(&'static str, Tape)>) -> Tape {
    Tape::Map(members.into_iter().chain(more).map(|(name, value)| (String::from(name), value)).collect())
}

/// What a chain says for its line after its last head (rules 356 and 358), and the `seq` of the head that last moved it: a head changes
/// the trusted set or rotates exactly when `seq` is its own, which is when the backend asks for its line statement (rule 357).
pub(super) fn line_state(chain: &Chain) -> Result<Tape, Fault> {
    let point = chain.line_points().last().ok_or_else(|| misuse("a chain with no head"))?;
    let says = &point.stated;
    Ok(results([
        ("seq", number(point.seq)),
        ("rotation", Tape::Bool(point.rotation)),
        ("rotations", number(says.rotations)),
        ("head", Tape::bytes(&says.head)),
        ("identity", Tape::bytes(&says.identity)),
        ("floor", number(says.floor)),
        ("set", Tape::Array(says.set.iter().map(|kid| Tape::bytes(kid)).collect())),
    ]))
}

/// The checks that need no key.
pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &State) -> Result<Tape, Fault> {
    match operation {
        "peer_card.verify" => {
            let card = peers::verify_own_card(state.chain(args.handle("chain")?)?, args.bytes("card")?)?;
            Ok(results([
                ("account", Tape::bytes(&card.account)),
                ("epoch", number(card.epoch)),
                ("kid", Tape::bytes(&card.kid)),
                ("spk", Tape::bytes(&card.spk)),
            ]))
        }
        "peer_line.verify" => {
            // `held` is the whole line already held, from its statement 0, and `statements` what follows it: every caller gives both.
            // `now` is the clock of a caller that stores the line: with it, a first statement signed ahead of it is refused.
            // Always given, a time or null, so no caller that stores a line checks one without its clock by a forgotten argument.
            let now = args.nullable_uint("now")?;
            let own = line::verify_own_line(state.chain(args.handle("chain")?)?, &args.byte_list("held")?, &args.byte_list("statements")?, now)?;
            Ok(results([("n", number(own.n)), ("line", Tape::bytes(&own.line)), ("replaced", Tape::Bool(own.replaced))]))
        }
        "contact_pin.verify" => {
            let verified = peers::verify_contact_pin(state.chain(args.handle("chain")?)?, args.bytes("pin")?, args.optional_bytes("held")?)?;
            Ok(with(
                pinned_members(&verified.pinned),
                vec![
                    ("contact", Tape::bytes(&verified.contact)),
                    ("epoch", number(verified.pinned.epoch)),
                    ("device", Tape::bytes(&verified.device)),
                    ("role", Tape::text(verified.role.name())),
                ],
            ))
        }
        "person.verify" => {
            // `first`, `pin` and `first_id` are always given, as bytes or a map, or null: a caller says whether it was served a statement 0,
            // whether it holds a pin and whether it holds the contact's first id from a link or a join proof (change `verify-person-first`),
            // so that none is first sight on the backend's word by a forgotten argument.
            let first = if *args.get("first")? == Tape::Null { None } else { Some(args.bytes("first")?) };
            let first_id = if *args.get("first_id")? == Tape::Null { None } else { Some(args.bytes("first_id")?) };
            let pin = if *args.get("pin")? == Tape::Null { None } else { Some(pinned_of(args.map("pin")?)?) };
            let line = args.byte_list("line")?;
            let served = Served { first, line: &line, card: args.optional_bytes("card")? };
            // A handoff is followed only when the caller says so: a full device's own check. Anyone else (a person's Sylo, a relay) leaves
            // it out and is told the contact moved, by the core and not by its own reading of the result.
            let handoffs = if args.present("handoffs") && args.boolean("handoffs")? { Handoffs::Followed } else { Handoffs::Left };
            let person = peers::verify_person(args.array_of("contact")?, &served, pin.as_ref(), first_id, handoffs)?;
            let card = person
                .card
                .map_or(Tape::Null, |card| results([("epoch", number(card.epoch)), ("kid", Tape::bytes(&card.kid)), ("spk", Tape::bytes(&card.spk))]));
            Ok(with(pinned_members(&person.pinned), vec![("card", card), ("moved", Tape::Bool(person.moved))]))
        }
        "person.safety_code" => {
            // The people spec's rule 33: shown on a contact's page and the person's own card, compared in person or on a call.
            let (code, text) = contact::safety_code(args.bytes("account")?, args.bytes("identity")?)?;
            Ok(results([("code", Tape::bytes(&code)), ("text", Tape::text(&text))]))
        }
        "peer_item.check" => {
            // Rule 359, with no key and no chain: the card is the caller's, and nothing of its own signature is checked here.
            let item = peers::check_peer_item(args.bytes("item")?, args.bytes("card")?)?;
            Ok(results([
                ("from", Tape::bytes(&item.from)),
                ("to", Tape::bytes(&item.to)),
                ("id", Tape::bytes(&item.id)),
                ("kind", Tape::text(&item.kind)),
                ("at", int(item.at)?),
                ("exp", int(item.exp)?),
                ("epoch", number(item.epoch)),
            ]))
        }
        // The words inside an item (the people spec, rule 64): the Sylo that sends or opens one runs in the module, so these can't leave it.
        "peer_item.text" => Ok(results([("text", Tape::text(&item_body::item_text(args.text("text")?)))])),
        "peer_item.write_body" => Ok(results([("body", Tape::bytes(&item_body::write(args.text("kind")?, args.cbor_map("members")?)?))])),
        "peer_item.read_body" => {
            let members = item_body::read(args.text("kind")?, args.bytes("body")?)?;
            Ok(results([("members", from_value(&Value::Map(members)))]))
        }
        _ => Err(unknown(operation)),
    }
}

/// The item a Sylo signs and seals, or opens and checks, with the `peers` secret its keyring holds under a live sub-intent (rules 352 and
/// 353). Sealing takes the account's own newest card, checked here against the chain and the secret, and the receiver's, which the caller
/// checked against its pin.
pub(super) fn item(operation: &str, args: Args<'_>, sylo: &Sylo, chain: &Chain, random: &mut dyn Random) -> Result<Tape, Fault> {
    if operation == "activation.seal_peer_item" {
        let item = Item {
            from: chain.account(),
            to: args.array_of("to")?,
            id: args.array_of("id")?,
            kind: args.text("kind")?,
            at: args.uint("at")?,
            exp: args.uint("exp")?,
            body: args.bytes("body")?,
        };
        let sealed = sylo.keyring.seal_peer_item(chain, args.bytes("own")?, &item, args.bytes("card")?, args.uint("now")?, random)?;
        return Ok(results([("envelope", Tape::Bytes(sealed.envelope)), ("item", Tape::bytes(&sealed.item))]));
    }
    let earlier = match (args.optional_bytes("earlier")?, args.present("learned")) {
        (Some(card), true) => Some((card, args.uint("learned")?)),
        (None, false) => None,
        _ => return Err(misuse("the earlier card comes with `learned`, when the newer one was first verified, and only with it")),
    };
    let opening = Opening {
        account: chain.account(),
        from: args.array_of("from")?,
        cards: SenderCards { newest: args.bytes("newest")?, earlier },
        floor: u32_of(args, "floor")?,
        stored: args.uint("stored")?,
        now: args.uint("now")?,
    };
    let opened = sylo.keyring.open_peer_item(chain, args.bytes("envelope")?, &opening)?;
    Ok(results([
        ("from", Tape::bytes(&opened.from)),
        ("id", Tape::bytes(&opened.id)),
        ("kind", Tape::text(&opened.kind)),
        ("at", int(opened.at)?),
        ("exp", int(opened.exp)?),
        ("body", Tape::bytes(&opened.body)),
        ("item", Tape::bytes(&opened.item)),
    ]))
}

/// A line statement's making (rule 357): the first statement's members from its chain, and a statement the recovery words sign, or the
/// identity key on a chain with no trusted signer. Native instances, and the module's test build alone besides: there a dev account, whose
/// chain has no trusted signer, signs its first statement for the tools that stand in for a phone (crypto/wasm/README.md). The release module
/// leaves both calls out, as it does the rest of a line's making below.
#[cfg(any(not(target_arch = "wasm32"), feature = "vectors"))]
pub(super) mod statement {
    use sylo_crypto_core::bip39;
    use sylo_crypto_core::keys::recovery_signing;
    use sylo_crypto_core::line;
    use sylo_crypto_core::random::Random;
    use sylo_crypto_core::sign::SigningKey;

    use super::super::{Args, Fault, State, from_value, misuse, results, unknown};
    use crate::tape::Tape;

    /// `line.first_members` and `line.sign`.
    pub(in super::super) fn dispatch(operation: &str, args: Args<'_>, state: &State, random: &mut dyn Random) -> Result<Tape, Fault> {
        match operation {
            "line.first_members" => {
                // `replaces` is statement 0 of the line this one starts over: the new one is timed after it.
                let members = line::first_members(state.chain(args.handle("chain")?)?, args.uint("at")?, args.optional_bytes("replaces")?)?;
                Ok(results([("members", from_value(&sylo_crypto_core::cbor::Value::Map(members)))]))
            }
            "line.sign" => {
                let members = args.cbor_map("members")?;
                let statement = match (args.optional_text("words")?, args.optional_handle("identity")?) {
                    (Some(words), None) => {
                        let seed = recovery_signing(bip39::entropy(words)?.expose())?;
                        line::sign(&members, SigningKey::Ed25519(&seed), random)?
                    }
                    (None, Some(handle)) => line::sign(&members, SigningKey::Ed25519(&state.any_root(handle)?.identity()?), random)?,
                    _ => return Err(misuse("a statement is signed by the recovery words, or by the identity key of a device's handle, never both")),
                };
                Ok(results([("statement", Tape::Bytes(statement))]))
            }
            _ => Err(unknown(operation)),
        }
    }
}

/// What only a full device makes (rules 346 and 357): native instances only.
#[cfg(not(target_arch = "wasm32"))]
pub(super) mod device {
    use sylo_crypto_core::bip39;
    use sylo_crypto_core::kem::KEM_X25519;
    use sylo_crypto_core::keys::recovery_signing;
    use sylo_crypto_core::line::Made;
    use sylo_crypto_core::object::{Device, Role};
    use sylo_crypto_core::pair;
    use sylo_crypto_core::peers;
    use sylo_crypto_core::random::Random;
    use sylo_crypto_core::sign::SigningKey;

    use super::super::{Args, Fault, Object, State, from_value, misuse, results, to_value, unknown};
    use super::u32_of;
    use crate::tape::Tape;

    fn made(made: Made) -> Tape {
        results([("head", Tape::Bytes(made.head)), ("statement", Tape::Bytes(made.statement))])
    }

    /// A device's card of a `peers` epoch (rule 346), from the ARK it holds: `dev.peer_card` and `device.peer_card`.
    pub(in super::super) fn card(family: &str, args: Args<'_>, state: &State, random: &mut dyn Random) -> Result<Tape, Fault> {
        let root = state.root(args.handle("handle")?, family)?;
        let chain = state.chain(args.handle("chain")?)?;
        let card = peers::make_card(root, chain.account(), u32_of(args, "epoch")?, KEM_X25519.into(), args.uint("at")?, random)?;
        Ok(results([("card", Tape::Bytes(card))]))
    }

    /// The head an act holds back (rule 357), signed on a line and given with its statement: `line.act_finish`, `line.act_words`,
    /// `device.sign_head_on_line` and `device.sign_change_head_on_line`. A line's statements themselves are [`super::statement`]'s.
    pub(in super::super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
        match operation {
            "line.act_finish" => {
                let act = state.take_line_act(args.handle("act")?)?;
                Ok(made(act.finish(args.bytes("statement")?)?))
            }
            "line.act_words" => {
                // The act is used once, whatever the words are.
                let act = state.take_line_act(args.handle("act")?)?;
                let seed = recovery_signing(bip39::entropy(args.text("words")?)?.expose())?;
                Ok(made(act.sign(SigningKey::Ed25519(&seed), random)?))
            }
            "device.sign_head_on_line" | "device.sign_change_head_on_line" => {
                // A head that changes the trusted set, on an account that has a line (rule 357): signed here and held back behind a
                // handle until its `set` statement is. `line` is the whole line as the backend serves it, checked against the chain
                // before the head is signed. The second call makes the head a device-change statement asks for (rules 111 and 114), as
                // `device.sign_change_head` does: a pairing a trusted `biometric` key approved changes the trusted set.
                let device = state.platform(args.handle("handle")?)?;
                let chain = state.chain(args.handle("chain")?)?;
                let members = if operation == "device.sign_head_on_line" {
                    args.cbor_map("members")?
                } else {
                    let entry = if args.present("entry") { Some(Device::from_value(&to_value(args.get("entry")?)?)?) } else { None };
                    pair::change_head_members_homing(chain, args.bytes("statement")?, entry.as_ref(), args.optional_bytes("homing")?, args.uint("at")?)?
                };
                if !device.listed_in(&members) {
                    return Err(misuse("a device signs only a head that lists it: add its `deviceEntry()` to `devices`"));
                }
                super::super::root::signable(&members)?;
                let act = device.sign_head_on_line(&members, chain, &args.byte_list("line")?, args.uint("at")?, random)?;
                // What this device's `biometric` key signs, when it is the head's own trusted signer; the words sign through
                // `line.act_words`. Any other refusal of the statement surfaces.
                let own = device.kid(Role::Biometric).is_ok_and(|kid| kid == *act.signer());
                let prepared = if own { Some(device.prepare_line(act.members())?) } else { None };
                let signer = Tape::bytes(act.signer());
                let asked = from_value(&sylo_crypto_core::cbor::Value::Map(act.members().clone()));
                let (body, message) = prepared.map_or((Tape::Null, Tape::Null), |prepared| (Tape::Bytes(prepared.body), Tape::Bytes(prepared.message)));
                let handle = state.keep(Object::LineAct(Box::new(act)))?;
                Ok(results([("act", handle), ("members", asked), ("signer", signer), ("body", body), ("message", message)]))
            }
            _ => Err(unknown(operation)),
        }
    }
}
