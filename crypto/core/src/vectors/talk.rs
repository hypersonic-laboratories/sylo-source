//! Talk (crypto objects spec, rules 371 to 376) over the vectors' values: the keys two secrets give, the box of a talk record and the record it
//! is opened from, the talk card, and its check on the account's own chain and as a contact's. From change `web-talk` (rule 389), the talk wrap
//! that hands a web device the talk secret alone, and the keys that secret gives by itself.

use super::peers::{chain_of, pinned_of, u32_of};
use super::{Failure, In, Out, Outcome, Steady, misuse};
use crate::keys::Ark;
use crate::peers::Served;
use crate::root::Root;
use crate::secret::Secret;
use crate::talk::{self, Card, Keys, Number, Public, Reader, ServedRecord};
use crate::web_talk::{self, WrapOf};

/// The operations this file runs.
pub(super) const OPERATIONS: [&str; 8] =
    ["derive_talk_keys", "seal_talk", "open_talk", "make_talk_card", "verify_own_talk_card", "verify_talk_card", "seal_talk_wrap", "open_talk_wrap"];

fn number_of(inputs: In<'_>) -> Result<Number, Failure> {
    Ok(Number { rotations: u32_of(inputs, "rotations")?, n: u32_of(inputs, "n")? })
}

fn keys_of(inputs: In<'_>) -> Result<Keys, Failure> {
    Ok(Keys::new(inputs.array_of("account")?, number_of(inputs)?, Secret::copy_from(inputs.bytes("talk")?)?, Secret::copy_from(inputs.bytes("alert")?)?)?)
}

/// `derive_talk_keys`: the three keys, or, from change `web-talk`, with no `alert`, the two the talk secret alone gives (rule 389).
fn derive_talk_keys(inputs: In<'_>) -> Outcome {
    if inputs.has("alert") {
        return public_out(Out::new(), &keys_of(inputs)?.public()?).done();
    }
    let keys = Keys::talk_only(inputs.array_of("account")?, number_of(inputs)?, Secret::copy_from(inputs.bytes("talk")?)?)?;
    let public = keys.talk_public()?;
    Out::new().bytes("pk", &public.pk).bytes("spk", &public.spk).done()
}

fn seal_talk_wrap(inputs: In<'_>) -> Outcome {
    let (account, device) = (inputs.array_of("account")?, inputs.array_of("device")?);
    let of = WrapOf { talk: inputs.bytes("talk")?, account: &account, device: &device, pk: inputs.bytes("pk")?, number: number_of(inputs)? };
    Out::new().bytes("envelope", &web_talk::seal_with(&of, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?).done()
}

fn open_talk_wrap(inputs: In<'_>) -> Outcome {
    let secret = Secret::copy_from(inputs.bytes("secret")?)?;
    let keys = web_talk::open(&secret, &inputs.array_of("account")?, &inputs.array_of("device")?, number_of(inputs)?, inputs.bytes("envelope")?)?;
    Out::new().bytes("talk", keys.expose().0).done()
}

fn root_of(inputs: In<'_>) -> Result<Root, Failure> {
    Ok(Root::from_ark(Ark::from_secret(Secret::copy_from(inputs.bytes("ark")?)?)))
}

fn number_out(out: Out, number: Number) -> Result<Out, Failure> {
    out.int("rotations", number.rotations.into())?.int("n", number.n.into())
}

fn public_out(out: Out, public: &Public) -> Out {
    out.bytes("pk", &public.pk).bytes("spk", &public.spk).bytes("apk", &public.apk)
}

fn card_out(card: &Card) -> Outcome {
    public_out(number_out(Out::new().bytes("account", &card.account), card.number)?, &card.public).done()
}

fn open_talk(inputs: In<'_>) -> Outcome {
    let chain = chain_of(inputs)?;
    if inputs.text("kind")? != talk::KIND {
        return Err(misuse("a talk record is asked for by its own kind"));
    }
    let seen = if inputs.has("seen") { Some(inputs.uint("seen")?) } else { None };
    let served = ServedRecord { id: inputs.text("id")?, version: inputs.uint("version")?, seen, envelope: inputs.bytes("envelope")? };
    let keys = talk::open(&root_of(inputs)?, &chain, &served)?;
    let (talk, alert) = keys.expose();
    number_out(Out::new(), keys.number())?.bytes("talk", talk).bytes("alert", alert).done()
}

fn verify_talk_card(inputs: In<'_>) -> Outcome {
    let line = inputs.byte_items("line")?;
    let served = Served { first: inputs.optional_bytes("first")?, line: &line, card: None };
    let pin = if inputs.has("pin") { Some(pinned_of(inputs.object("pin")?)?) } else { None };
    let reader = Reader { pin: pin.as_ref(), first_id: inputs.optional_bytes("first_id")?, held: inputs.optional_bytes("held")? };
    card_out(&talk::verify_card(&inputs.array_of("contact")?, &served, &reader, inputs.bytes("card")?)?)
}

pub(super) fn run(operation: &str, inputs: In<'_>) -> Outcome {
    match operation {
        "derive_talk_keys" => derive_talk_keys(inputs),
        "seal_talk" => {
            let (secret, item) = (inputs.bytes("secret")?, inputs.text("item")?);
            let sealed = talk::seal_box_with(secret, item, &keys_of(inputs)?, inputs.bytes("file_key")?, inputs.bytes("ikm_e")?)?;
            Out::new().bytes("box", &sealed).done()
        }
        "open_talk" => open_talk(inputs),
        "make_talk_card" => {
            // Rule 375's inputs, which hold no `head`: the card a build of change `talk` made (rule 391).
            let card = talk::make_card(&root_of(inputs)?, &keys_of(inputs)?, None, inputs.uint("at")?, &mut Steady)?;
            Out::new().bytes("card", &card).done()
        }
        "verify_own_talk_card" => card_out(&talk::verify_own_card(&chain_of(inputs)?, inputs.bytes("card")?)?),
        "verify_talk_card" => verify_talk_card(inputs),
        "seal_talk_wrap" => seal_talk_wrap(inputs),
        "open_talk_wrap" => open_talk_wrap(inputs),
        _ => Err(misuse(alloc::format!("no talk operation `{operation}`"))),
    }
}
