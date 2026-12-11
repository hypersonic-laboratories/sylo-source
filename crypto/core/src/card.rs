//! Cards in the vault (crypto objects spec, rules 148 to 155): the card item, which never holds a card's code; its labels, all a device's
//! screens show of it; its blinded reference, which an approval names in place of the card; the purchase from the card store, whose action
//! object the device makes and signs; and the handler's check of that approval before the browser box is told to pay.

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::chain::Chain;
use crate::check::{Lines, array_of, int_of, invalid, is_host_text, is_int, is_name, is_origin_text, is_time, is_vault_text, members, text_of};
use crate::error::{Code, Result};
use crate::es256;
use crate::hash::{self, HASH_LEN, Tag};
use crate::make;
use crate::object::{self, ObjectType};
use crate::random::Random;
use crate::verify::{self, Command, Taken, VerifiedApproval};

/// The kind of a card's vault record and item (rule 148).
pub const KIND: &str = "card";
/// The critical extension a purchase from the card store carries (rule 152).
pub const EXTENSION: &str = "!vault-card";

/// The keys that name a card's code (rule 149), read without a leading `!`, in ASCII lowercase, with `-`, `_`, `.` and spaces taken out.
const CODE_KEYS: [&str; 17] = [
    "code",
    "cvv",
    "cvc",
    "csc",
    "cvn",
    "cvd",
    "ccv",
    "cid",
    "cav",
    "cvv2",
    "cvc2",
    "cav2",
    "securitycode",
    "cardcode",
    "verificationcode",
    "cardverificationcode",
    "cardverificationvalue",
];

/// A card's members besides those every vault item has, required then optional (rule 148).
pub(crate) const REQUIRED: [&str; 4] = ["number", "month", "year", "name"];
pub(crate) const OPTIONAL: [&str; 3] = ["address", "title", "ext"];
/// What a card's labels hold of its members (rule 150), with its brand and last four: never its number or its address.
const LABELS: [&str; 8] = ["kind", "item", "version", "at", "month", "year", "name", "title"];
/// A billing address's parts and their longest, the first three required (rule 148).
const ADDRESS: [(&str, usize); 6] = [("line1", 200), ("city", 100), ("country", 2), ("line2", 200), ("region", 100), ("postal", 20)];

/// Whether `digits`, ASCII digits, end in the Luhn check digit of the others (ISO/IEC 7812-1).
pub fn luhn(digits: &str) -> bool {
    let mut total = 0u32;
    for (index, digit) in digits.bytes().rev().enumerate() {
        let Some(value) = char::from(digit).to_digit(10) else {
            return false;
        };
        let doubled = index.checked_rem(2) == Some(1);
        let value = if doubled { value.saturating_mul(2) } else { value };
        total = total.saturating_add(if value > 9 { value.saturating_sub(9) } else { value });
    }
    total.checked_rem(10) == Some(0)
}

/// A card's number (rule 148): text of 12 to 19 ASCII digits whose last digit is the Luhn check digit of the others.
pub fn is_number_text(text: &str) -> bool {
    (12..=19).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_digit()) && luhn(text)
}

pub(crate) fn is_number(value: Option<&Value>) -> bool {
    value.and_then(Value::as_text).is_some_and(is_number_text)
}

/// Whether `key` names a card's code (rule 149).
pub fn names_code(key: &str) -> bool {
    let key = key.strip_prefix('!').unwrap_or(key);
    let folded: String = key.chars().filter(|c| !matches!(c, '-' | '_' | '.' | ' ')).map(|c| c.to_ascii_lowercase()).collect();
    CODE_KEYS.contains(&folded.as_str())
}

/// Rule 149 on a card item, before any other check of rule 48's step 7: a key of the item, of its `address` or of its `ext` that names a card's
/// code is `card_code`.
pub(crate) fn refuse_code(item: &Map) -> Result<()> {
    let inner = ["address", "ext"].into_iter().filter_map(|name| item.get(name).and_then(Value::as_map)).flat_map(Map::keys);
    if item.keys().chain(inner).any(names_code) { Err(Code::CardCode) } else { Ok(()) }
}

/// A card's own members (rule 148), once its common ones were listed.
pub(crate) fn check_item(item: &Map) -> Result<()> {
    invalid(is_number(item.get("number")) && is_int(item.get("month"), 1, 12) && is_int(item.get("year"), 2000, 2099))?;
    invalid(is_vault_text(item.get("name"), 200, Lines::Refused))?;
    invalid(item.get("title").is_none_or(|title| is_vault_text(Some(title), 200, Lines::Refused)))?;
    let Some(address) = item.get("address") else {
        return Ok(());
    };
    let address = address.as_map().ok_or(Code::InvalidObject)?;
    let [(line1, _), (city, _), (country, _), ..] = ADDRESS;
    let optional: Vec<&str> = ADDRESS.iter().skip(3).map(|(name, _)| *name).collect();
    members(address, &[line1, city, country], &optional)?;
    for (name, high) in ADDRESS {
        invalid(address.get(name).is_none_or(|part| is_vault_text(Some(part), high, Lines::Refused)))?;
    }
    let two_letters = address.get(country).and_then(Value::as_text).is_some_and(|text| text.len() == 2 && text.bytes().all(|byte| byte.is_ascii_uppercase()));
    invalid(two_letters)
}

/// The brand of a number (rule 151), by the one row its first digits match; it labels the card and decides nothing.
pub fn brand(number: &str) -> &'static str {
    const ROWS: [(&str, &[(&str, &str)]); 7] = [
        ("visa", &[("4", "4")]),
        ("mastercard", &[("51", "55"), ("2221", "2720")]),
        ("amex", &[("34", "34"), ("37", "37")]),
        ("discover", &[("6011", "6011"), ("644", "649"), ("65", "65")]),
        ("jcb", &[("3528", "3589")]),
        ("diners", &[("300", "305"), ("36", "36"), ("38", "39")]),
        ("unionpay", &[("62", "62")]),
    ];
    for (brand, ranges) in ROWS {
        for (low, high) in ranges {
            if number.get(..low.len()).is_some_and(|head| *low <= head && head <= *high) {
                return brand;
            }
        }
    }
    "other"
}

/// An opened card's labels (rule 150): its `kind`, `item`, `version`, `at`, `month`, `year` and `name`, its `title` where it has one, its
/// brand and its last four digits: never its number or its address, which the caller wipes with the item when it drops it.
///
/// # Errors
/// [`Code::Internal`] for an item that isn't a card, which no item opened as one is.
pub fn labels(item: &Map) -> Result<Map> {
    let number = item.get("number").and_then(Value::as_text).filter(|_| item.get("kind").and_then(Value::as_text) == Some(KIND)).ok_or(Code::Internal)?;
    let last4 = number.len().checked_sub(4).and_then(|start| number.get(start..)).ok_or(Code::Internal)?;
    let mut labels = Map::new().with("brand", Value::text(brand(number)))?.with("last4", Value::text(last4))?;
    for (name, value) in item.iter().filter(|(name, _)| LABELS.contains(name)) {
        labels.insert(name, value.clone())?;
    }
    Ok(labels)
}

/// The card's reference (rule 153): `H(T("sylo/v1/card-ref", account, item, idem))`, so an approval names the card the person picked without
/// telling the person's Sylo which card it was, or whether two purchases used the same one.
///
/// # Errors
/// [`Code::Internal`] only on a builder bug.
pub fn card_ref(account: &[u8], record: &str, idem: &[u8]) -> Result<[u8; HASH_LEN]> {
    Ok(hash::sha256(&hash::tagged(Tag::CardRef, &[Value::bytes(account), Value::text(record), Value::bytes(idem)])?))
}

/// Rule 152 on an action: `!vault-card` only on a purchase whose `payment` is `vault-card`, a map of exactly `top`, `recogniser`, `host`, `exp`
/// and `ref`, and optionally `ship`, each within its limits.
pub(crate) fn check_extension(action: &Map) -> Result<()> {
    let Some(card) = action.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(EXTENSION)) else {
        return Ok(());
    };
    let on_store_purchase =
        action.get("kind").and_then(Value::as_text) == Some("purchase") && action.get("payment").and_then(Value::as_text) == Some("vault-card");
    invalid(on_store_purchase)?;
    let card = card.as_map().ok_or(Code::InvalidObject)?;
    members(card, &["top", "recogniser", "host", "exp", "ref"], &["ship"])?;
    invalid(card.get("top").and_then(Value::as_text).is_some_and(is_origin_text) && is_name(card.get("recogniser")))?;
    invalid(card.get("host").and_then(Value::as_text).is_some_and(is_host_text) && is_time(card.get("exp")))?;
    invalid(card.get("ref").and_then(Value::as_bytes).is_some_and(|bytes| bytes.len() == HASH_LEN))?;
    invalid(card.get("ship").is_none_or(|ship| is_vault_text(Some(ship), 500, Lines::Allowed)))
}

/// A purchase from the card store, read from a decoded action: its `!vault-card`, when it is one (rule 152).
pub(crate) fn extension(action: &Map) -> Option<&Map> {
    let store = action.get("kind").and_then(Value::as_text) == Some("purchase") && action.get("payment").and_then(Value::as_text) == Some("vault-card");
    action.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(EXTENSION)).and_then(Value::as_map).filter(|_| store)
}

/// A payment request the person's Sylo sent a device (the client protocol's), as the handler opened it and a device approves it: what the
/// purchase's action object must name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PaymentRequest<'a> {
    /// The request's id, the action's `connection`.
    pub id: &'a str,
    /// The run it belongs to.
    pub run: &'a str,
    /// The registrable domain of `top`'s host.
    pub merchant: &'a str,
    /// The amount, in the currency's minor units.
    pub amount: u64,
    /// The currency, three uppercase letters.
    pub currency: &'a str,
    /// The merchant's top-level page.
    pub top: &'a str,
    /// The recogniser of the processor whose frame holds the card field.
    pub recogniser: &'a str,
    /// The exact host the payment request goes to.
    pub host: &'a str,
    /// When the request expires.
    pub expires: u64,
    /// Where it ships, when it does.
    pub ship: Option<&'a str>,
}

/// The handler's check of an approval for a payment request it opened (rule 155): rule 78's checks, in its order, with the kind `purchase`,
/// the request's id as the connection and its run; then a device the last head lists as `soft` or `dev`, `wrong_device`; then a purchase that
/// isn't the request's or isn't one from the card store, or an approval for more than one payment or past the purchase, `wrong_action`. A
/// `biometric`, a `passcode` or a web device's passkey approves it: each asks the person, where a software device's check is the app's.
///
/// # Errors
/// As above.
#[expect(clippy::too_many_arguments, reason = "rule 78's inputs, each named in the spec, and where the approval came from (rule 250)")]
pub fn verify_card_approval(
    chain: &Chain,
    approval: &[u8],
    action: &[u8],
    request: &PaymentRequest<'_>,
    now: u64,
    used: u64,
    since: Option<u64>,
    taken: Taken,
) -> Result<VerifiedApproval> {
    let command = Command { kind: "purchase", connection: request.id, run: request.run };
    let verified = verify::verify_approval(chain, approval, action, command, now, used, since, taken)?;
    verify::person_checked(chain, &verified.signed)?;
    let action = object::decode(ObjectType::Action, action)?;
    let body = &action.map;
    let card = extension(body).ok_or(Code::WrongAction)?;
    let text = |map: &Map, name: &str| map.get(name).and_then(Value::as_text).map(String::from);
    let same = text(body, "merchant").as_deref() == Some(request.merchant)
        && body.get("amount").and_then(Value::as_int).and_then(|amount| u64::try_from(amount).ok()) == Some(request.amount)
        && text(body, "currency").as_deref() == Some(request.currency)
        && text(card, "top").as_deref() == Some(request.top)
        && text(card, "recogniser").as_deref() == Some(request.recogniser)
        && text(card, "host").as_deref() == Some(request.host)
        && text(card, "ship").as_deref() == request.ship;
    let card_exp = u64::try_from(int_of(card, "exp")?).map_err(|_| Code::Internal)?;
    if !same || body.contains("items") || card_exp > request.expires {
        return Err(Code::WrongAction);
    }
    let signed = object::decode(ObjectType::Approval, approval)?;
    if int_of(&signed.map, "count")? != 1 || u64::try_from(int_of(&signed.map, "exp")?).map_err(|_| Code::Internal)? > card_exp {
        return Err(Code::WrongAction);
    }
    Ok(verified)
}

/// The action object a device makes for a purchase from the card store (rule 154), from the payment request the person approves on it, the
/// card they picked (its record's id) and an `exp` no later than the request's expiry: a purchase of the request's merchant, amount and
/// currency, `payment` `vault-card`, the request's id as its `connection` and its run, an `idem` of 16 random bytes, and `!vault-card` naming
/// the top-level page, the recogniser and its host, where it ships, the `exp` and the card's reference.
///
/// # Errors
/// [`Code::InvalidObject`] for an `exp` after the request's expiry or members rule 48 refuses; [`Code::Internal`] if `random` fails.
pub fn action(account: &[u8; HASH_LEN], request: &PaymentRequest<'_>, card: &str, exp: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
    invalid(exp <= request.expires)?;
    let mut idem = [0u8; 16];
    random.fill(&mut idem)?;
    let int = |value: u64| i64::try_from(value).map(Value::Int).map_err(|_| Code::InvalidObject);
    let mut store = Map::new()
        .with("top", Value::text(request.top))?
        .with("recogniser", Value::text(request.recogniser))?
        .with("host", Value::text(request.host))?
        .with("exp", int(exp)?)?
        .with("ref", Value::bytes(&card_ref(account, card, &idem)?))?;
    if let Some(ship) = request.ship {
        store.insert("ship", Value::text(ship))?;
    }
    let members = Map::new()
        .with("kind", Value::text("purchase"))?
        .with("account", Value::bytes(account))?
        .with("run", Value::text(request.run))?
        .with("idem", Value::bytes(&idem))?
        .with("connection", Value::text(request.id))?
        .with("merchant", Value::text(request.merchant))?
        .with("amount", int(request.amount)?)?
        .with("currency", Value::text(request.currency))?
        .with("payment", Value::text("vault-card"))?
        .with("ext", Value::Map(Map::new().with(EXTENSION, Value::Map(store))?))?;
    make::encode_object(ObjectType::Action, &members)
}

/// What a checked approval of a purchase from the card store says, for the device that sends the card (rule 158).
pub(crate) struct Approved {
    /// The action's `idem`, which the card's reference is made with.
    pub(crate) idem: Vec<u8>,
    /// The action's amount and currency.
    pub(crate) amount: i64,
    pub(crate) currency: String,
    /// The extension's recogniser, host and reference.
    pub(crate) recogniser: String,
    pub(crate) host: String,
    pub(crate) card_ref: [u8; HASH_LEN],
}

/// Rule 158's steps 1 to 5: the action and the approval decoded, the account, the approving key, the action the approval names and that it
/// is one payment from the card store, and its time.
pub(crate) fn approved(action: &[u8], approval: &[u8], presence: &[u8], account: &[u8], now: u64) -> Result<Approved> {
    let action_decoded = object::decode(ObjectType::Action, action)?;
    let approval_decoded = object::decode(ObjectType::Approval, approval)?;
    let (body, signed) = (&action_decoded.map, &approval_decoded.map);
    if body.get("account").and_then(Value::as_bytes) != Some(account) || signed.get("account").and_then(Value::as_bytes) != Some(account) {
        return Err(Code::WrongAccount);
    }
    if array_of::<HASH_LEN>(signed, "by")? != hash::key_id(hash::KeyAlg::Named("es256"), presence)? {
        return Err(Code::UnknownKey);
    }
    if !es256::verify(presence, &hash::signed_input(&approval_decoded.body)?, approval_decoded.signature()?) {
        return Err(Code::BadSignature);
    }
    let card = extension(body).filter(|_| array_of::<HASH_LEN>(signed, "action").ok() == hash::object_id(action).ok()).ok_or(Code::WrongAction)?;
    let card_exp = int_of(card, "exp")?;
    let (count, nbf, exp) = (int_of(signed, "count")?, int_of(signed, "nbf")?, int_of(signed, "exp")?);
    if count != 1 || exp > card_exp {
        return Err(Code::WrongAction);
    }
    let now = i64::try_from(now).map_err(|_| Code::Internal)?;
    if now < nbf.saturating_sub(i64::try_from(verify::SKEW).map_err(|_| Code::Internal)?) {
        return Err(Code::NotYetValid);
    }
    if now >= exp {
        return Err(Code::Expired);
    }
    Ok(Approved {
        idem: body.get("idem").and_then(Value::as_bytes).map(<[u8]>::to_vec).ok_or(Code::Internal)?,
        amount: int_of(body, "amount")?,
        currency: text_of(body, "currency")?,
        recogniser: text_of(card, "recogniser")?,
        host: text_of(card, "host")?,
        card_ref: array_of(card, "ref")?,
    })
}

/// Whether text names a card's code as the person typed it for one purchase (rule 158's step 6): 3 or 4 ASCII digits.
pub(crate) fn is_code(code: &str) -> bool {
    (3..=4).contains(&code.len()) && code.bytes().all(|byte| byte.is_ascii_digit())
}
