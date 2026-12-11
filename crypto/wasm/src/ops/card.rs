//! The card store (crypto objects spec, rules 148 to 161) as a phone and the person's Sylo use it. A card is a vault item, sealed, opened and
//! listed by labels through the vault's own calls; here are the rest. A device makes the action object of a purchase from the store, holds
//! the code the person typed behind a handle, and sends the card with its core's own HTTPS client (`device.card_pay`), which only the mobile
//! binding brings; the handler checks the approval (`approval.verify_card`, in the chain's calls). No call here gives a card back.

use sylo_crypto_core::card::{self, PaymentRequest};
use sylo_crypto_core::processor::Transport;
#[cfg(feature = "card-pay")]
use sylo_crypto_core::processor::Unsent;
use sylo_crypto_core::random::Random;
#[cfg(feature = "card-pay")]
use zeroize::Zeroizing;

#[cfg(feature = "card-pay")]
use super::Object;
use super::{Args, Fault, State, misuse, results, unknown};
use crate::tape::Tape;

/// The code the person typed for one purchase, held in the instance until the one call that sends it, which drops it whatever it returns.
#[cfg(feature = "card-pay")]
pub(crate) struct CardCode(Zeroizing<String>);

#[cfg(feature = "card-pay")]
impl core::fmt::Debug for CardCode {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("CardCode(..)")
    }
}

/// The longest text taken as a code: rule 158 refuses anything but 3 or 4 digits when the card is sent, in its order.
#[cfg(feature = "card-pay")]
const CODE_LIMIT: usize = 16;

/// A payment request as a call passes it (crypto objects spec, rule 155; the client protocol's `pay_request`).
pub(super) fn payment_request(request: Args<'_>) -> Result<PaymentRequest<'_>, Fault> {
    Ok(PaymentRequest {
        id: request.text("id")?,
        run: request.text("run")?,
        merchant: request.text("merchant")?,
        amount: request.uint("amount")?,
        currency: request.text("currency")?,
        top: request.text("top")?,
        recogniser: request.text("recogniser")?,
        host: request.text("host")?,
        expires: request.uint("expires")?,
        ship: request.optional_text("ship")?,
    })
}

pub(super) fn dispatch(
    operation: &str,
    args: Args<'_>,
    state: &mut State,
    random: &mut dyn Random,
    transport: Option<&mut dyn Transport>,
) -> Result<Tape, Fault> {
    match operation {
        #[cfg(feature = "card-pay")]
        "card.code" => {
            let code = args.text("code")?;
            if code.len() > CODE_LIMIT {
                return Err(misuse("a card's code is 3 or 4 digits"));
            }
            Ok(results([("handle", state.keep(Object::CardCode(Box::new(CardCode(Zeroizing::new(String::from(code))))))?)]))
        }
        "dev.card_action" | "device.card_action" => {
            let chain = state.chain(args.handle("chain")?)?;
            let request = payment_request(args.map("request")?)?;
            let action = card::action(chain.account(), &request, args.text("card")?, args.uint("exp")?, random)?;
            let id = sylo_crypto_core::hash::object_id(&action)?;
            Ok(results([("action", Tape::Bytes(action)), ("id", Tape::bytes(&id))]))
        }
        "dev.card_pay" => Err(misuse("a dev device has no biometric key, so it approves no purchase from the card store: pay from a phone")),
        #[cfg(feature = "card-pay")]
        "device.card_pay" => pay(args, state, transport),
        #[cfg(not(feature = "card-pay"))]
        "card.code" | "device.card_pay" => Err(misuse(transport.map_or(
            "this build holds no card's code and sends no card: only the mobile binding, with its HTTPS client, does",
            |_| "this build of the binding leaves out the card store's send: its HTTPS client goes unused",
        ))),
        _ => Err(unknown(operation)),
    }
}

/// Sends a card for one approved purchase (rule 161) in one call, with `transport` if the caller brings one: the code goes whatever it
/// returns. The mobile binding brings none here, and sends through [`CardPayment`] off the calling thread.
#[cfg(feature = "card-pay")]
fn pay(args: Args<'_>, state: &mut State, transport: Option<&mut dyn Transport>) -> Result<Tape, Fault> {
    let payment = CardPayment::take(args, state)?;
    let transport = transport
        .ok_or_else(|| misuse("this call sends no card: a phone's instance sends one only through its asynchronous card call, off the JavaScript thread"))?;
    payment.send(transport)
}

/// One purchase's send taken out of the instance (rule 161): the code, what the call named, and the secret of the `vault` epoch the card's
/// envelope names, so the send runs without the instance's other objects while its other calls go on. Wiped when dropped, never printed.
#[cfg(feature = "card-pay")]
pub struct CardPayment {
    code: Box<CardCode>,
    action: Vec<u8>,
    approval: Vec<u8>,
    presence: Vec<u8>,
    recogniser: sylo_crypto_core::cbor::Value,
    request: sylo_crypto_core::cbor::Value,
    account: Vec<u8>,
    id: String,
    version: u64,
    seen: Option<u64>,
    envelope: Vec<u8>,
    now: u64,
    // The first half of opening the card, its refusal kept for where rule 161 opens the card, after the request's checks.
    opener: Result<sylo_crypto_core::root::VaultOpener, sylo_crypto_core::Code>,
}

#[cfg(feature = "card-pay")]
impl core::fmt::Debug for CardPayment {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("CardPayment(..)")
    }
}

#[cfg(feature = "card-pay")]
impl CardPayment {
    /// Takes `device.card_pay`'s arguments: the code's handle first, so the code goes whatever happens after.
    pub(super) fn take(args: Args<'_>, state: &mut State) -> Result<Self, Fault> {
        use sylo_crypto_core::cbor::Value;
        use sylo_crypto_core::object::{self, ObjectType, Role};

        use super::to_value;

        let code = state.take_card_code(args.handle("code")?)?;
        let device = state.platform(args.handle("handle")?)?;
        let chain = super::root::vault_chain(args, state)?;
        // The presence key the approval names, of either role, as any presence key approves a payment (rule 154); an approval naming neither
        // is held to the first the device has, and rule 158 refuses it there (`unknown_key`).
        let decoded = object::decode(ObjectType::Approval, args.bytes("approval")?).ok();
        let by = decoded.as_ref().and_then(|signed| signed.map.get("by")).and_then(Value::as_bytes);
        let roles = [Role::Biometric, Role::Passcode];
        let named = roles.into_iter().find(|role| device.kid(*role).is_ok_and(|kid| by == Some(kid.as_slice())));
        let role = named.or_else(|| roles.into_iter().find(|role| device.key(*role).is_ok())).unwrap_or(Role::Biometric);
        let presence = device.key(role)?.to_vec();
        let (recogniser, request) = (to_value(args.get("recogniser")?)?, to_value(args.get("request")?)?);
        let (id, version, seen, envelope) = (args.text("id")?, args.uint("version")?, args.nullable_uint("seen")?, args.bytes("envelope")?);
        Ok(Self {
            code,
            action: args.bytes("action")?.to_vec(),
            approval: args.bytes("approval")?.to_vec(),
            presence,
            recogniser,
            request,
            account: chain.account().to_vec(),
            id: String::from(id),
            version,
            seen,
            envelope: envelope.to_vec(),
            now: args.uint("now")?,
            opener: device.root().vault_opener(chain, envelope),
        })
    }

    /// Runs `card_pay` (rule 161) with `transport`, once: whether the card went, and the answer rewritten or the refusal after it went.
    ///
    /// # Errors
    /// Rules 158 and 159's codes, before anything with the card is sent.
    pub fn send(self, transport: &mut dyn Transport) -> Result<Tape, Fault> {
        use sylo_crypto_core::processor::{self, Paid, Purchase};
        use sylo_crypto_core::vault_items::Record;

        use super::from_value;

        let purchase = Purchase {
            action: &self.action,
            approval: &self.approval,
            presence: &self.presence,
            code: &self.code.0,
            recogniser: &self.recogniser,
            request: &self.request,
            account: &self.account,
            card: &self.id,
            now: self.now,
        };
        let record = Record { kind: card::KIND, id: &self.id, version: self.version };
        let open = || self.opener.as_ref().map_err(|code| *code)?.open(&record, self.seen, &self.envelope);
        Ok(match processor::pay(&purchase, open, transport)? {
            Paid::Answered(answer) => results([("sent", Tape::Bool(true)), ("answer", from_value(&answer.to_value()?))]),
            Paid::Refused(code) => results([("sent", Tape::Bool(true)), ("refused", Tape::text(code.as_str()))]),
            Paid::Unknown => Self::ended(Unsent::MaybeSent),
            Paid::NotSent => Self::ended(Unsent::NotSent),
        })
    }

    /// The outcome of a send that gave no answer: `sent`, whether the card may have gone.
    pub fn ended(unsent: Unsent) -> Tape {
        results([("sent", Tape::Bool(unsent == Unsent::MaybeSent))])
    }
}
