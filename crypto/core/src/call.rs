//! Phone calls (crypto objects spec, rules 162 to 169): the `call` action's members and a call's one-use approval; the voice consent a full
//! device signs over one recording of the person reading one passage; and the Transcendence envelope, the person's standing yes, signed with
//! a presence key, to calls their Sylo places within its `call` part's caps, which the person's Sylo checks before each call it places under
//! it. The recording parts a call's audio is sealed in are `crate::recording`'s.

use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::chain::Chain;
use crate::check::{Lines, array_of, int_of, invalid, is_bytes, is_int, is_time, is_vault_text, members, u64_of};
use crate::error::{Code, Result};
use crate::hash::{HASH_LEN, sha256};
use crate::make;
use crate::object::{self, ObjectType};
use crate::random::Random;
use crate::sign::SigningKey;
use crate::verify::{self, Command, KeyNeed, Row, SKEW, SignedBy, Taken, VerifiedApproval};

/// The action kind of a call (rule 162).
pub const KIND: &str = "call";
/// The members a call has besides those every action has (rule 162).
pub const REQUIRED: [&str; 11] = ["to", "name", "topic", "purpose", "for", "line", "voice", "voicemail", "minutes", "hold", "record"];
/// The members a call may have.
pub const OPTIONAL: [&str; 3] = ["share", "callback", "vmText"];
/// The lines a call rings: as the number's lookup names them, or, from version 1.28, `allowed`, a number on the person's own list that no
/// lookup checked (rule 263).
pub const LINES: [&str; 4] = ["fixed", "toll_free", "voip", "allowed"];
/// The voices a call speaks in: the person's Sylo's own twelve, in four families of three whose first voices were the only ones before
/// version 1.26 (rule 162), or the person's (`own`).
pub const VOICES: [&str; 13] = ["aster", "hazel", "linden", "rowan", "robin", "finch", "sage", "cedar", "moss", "wren", "alder", "heron", "own"];
/// The voicemails a call may leave.
pub const VOICEMAILS: [&str; 3] = ["standard", "custom", "none"];
/// The longest a Transcendence envelope lasts, `exp - nbf`: 90 days (rule 166).
pub const ENVELOPE_LIFETIME: u64 = 7_776_000_000;

/// `+1` and ten ASCII digits whose first and fourth are 2 to 9: a North American number in E.164 (rule 162).
fn is_call_number(text: &str) -> bool {
    let Some(digits) = text.strip_prefix("+1") else { return false };
    let bytes = digits.as_bytes();
    bytes.len() == 10
        && bytes.iter().all(u8::is_ascii_digit)
        && bytes.first().is_some_and(|digit| *digit >= b'2')
        && bytes.get(3).is_some_and(|digit| *digit >= b'2')
}

/// `+` and 8 to 15 ASCII digits, the first not 0: a number in E.164 (rule 162's `callback`).
fn is_e164(text: &str) -> bool {
    let Some(digits) = text.strip_prefix('+') else { return false };
    (8..=15).contains(&digits.len()) && digits.bytes().all(|digit| digit.is_ascii_digit()) && !digits.starts_with('0')
}

fn one_of(value: Option<&Value>, names: &[&str]) -> bool {
    value.and_then(Value::as_text).is_some_and(|text| names.contains(&text))
}

/// Rule 162's members of a call, once rule 75's members and the call's own names are known to be there.
pub(crate) fn check_call(body: &Map) -> Result<()> {
    invalid(body.get("to").and_then(Value::as_text).is_some_and(is_call_number))?;
    for (name, high) in [("name", 100), ("topic", 200), ("purpose", 500), ("for", 100)] {
        invalid(is_vault_text(body.get(name), high, Lines::Refused))?;
    }
    invalid(one_of(body.get("line"), &LINES))?;
    if let Some(share) = body.get("share") {
        let share = share.as_array().ok_or(Code::InvalidObject)?;
        invalid((1..=12).contains(&share.len()))?;
        invalid(share.iter().all(|fact| is_vault_text(Some(fact), 200, Lines::Refused)))?;
        let repeated = share.iter().enumerate().any(|(index, fact)| share.get(..index).is_some_and(|before| before.contains(fact)));
        invalid(!repeated)?;
    }
    invalid(body.get("callback").is_none_or(|callback| callback.as_text().is_some_and(is_e164)))?;
    invalid(one_of(body.get("voice"), &VOICES))?;
    invalid(one_of(body.get("voicemail"), &VOICEMAILS))?;
    let custom = body.get("voicemail").and_then(Value::as_text) == Some("custom");
    invalid(body.contains("vmText") == custom)?;
    invalid(body.get("vmText").is_none_or(|text| is_vault_text(Some(text), 300, Lines::Refused)))?;
    invalid(is_int(body.get("minutes"), 1, 15) && is_int(body.get("hold"), 1, 10))?;
    invalid(body.get("record").and_then(Value::as_bool).is_some())
}

/// The call a handler proposed, which an approval is checked for (rule 163): its id, the action's `connection`, and its run.
#[derive(Debug, Clone, Copy)]
pub struct ProposedCall<'a> {
    /// The call's id.
    pub call: &'a str,
    /// The call's run.
    pub run: &'a str,
}

/// Checks the approval of a call the handler proposed (rule 163): rule 78's checks with the kind `call`, the call's id as the connection and
/// the call's run, then that it allows one use.
///
/// # Errors
/// Rule 78's codes, in its order; then [`Code::WrongAction`] for an approval whose `count` isn't 1.
#[expect(clippy::too_many_arguments, reason = "rule 78's inputs, each named in the spec, and where the approval came from (rule 250)")]
pub fn verify_call_approval(
    chain: &Chain,
    approval: &[u8],
    action: &[u8],
    proposed: ProposedCall<'_>,
    now: u64,
    used: u64,
    since: Option<u64>,
    taken: Taken,
) -> Result<VerifiedApproval> {
    let command = Command { kind: KIND, connection: proposed.call, run: proposed.run };
    let verified = verify::verify_approval(chain, approval, action, command, now, used, since, taken)?;
    if verified.count != 1 {
        return Err(Code::WrongAction);
    }
    Ok(verified)
}

/// A voice consent's body (rule 164), once rule 48's steps 1 to 6 passed.
pub(crate) fn check_voice_consent(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "by", "take", "ms", "passage", "at", "nonce"], &["ext"])?;
    invalid(["account", "bundle", "by", "take", "passage"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(is_int(body.get("ms"), 10_000, 60_000))?;
    invalid(is_time(body.get("at")))?;
    invalid(is_bytes(body.get("nonce"), 16))?;
    crate::check::check_ext(body)
}

/// What a verified voice consent tells the person's Sylo (rule 165).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VerifiedConsent {
    /// The consent's id.
    pub id: [u8; HASH_LEN],
    /// The device and presence key that signed it.
    pub signed: SignedBy,
    /// When the person agreed.
    pub at: u64,
    /// How long the recording runs, in milliseconds.
    pub ms: u64,
}

/// Checks a voice consent (rule 165) against the chain, the recording it was sent with, the passage the device showed, and the clock.
///
/// # Errors
/// Rule 165's codes, in its order: rule 48's, [`Code::WrongAccount`], [`Code::UnknownBundleHead`], [`Code::UnknownKey`],
/// [`Code::WrongKeyRole`] for a web entry's background key, [`Code::BadSignature`], [`Code::NotYetValid`], then [`Code::WrongTake`].
pub fn verify_voice_consent(chain: &Chain, consent: &[u8], take: &[u8], passage: &str, now: u64, taken: Taken) -> Result<VerifiedConsent> {
    let decoded = object::decode(ObjectType::VoiceConsent, consent)?;
    // Any key of a full device (rule 32): the device signs with its background key, and a consent an earlier app signed with a presence key still counts.
    let (signed, _) = verify::signed_by_device(chain, &decoded, Row::Consent, KeyNeed::Any, Some(now), taken)?;
    let map = &decoded.map;
    let at = u64_of(map, "at")?;
    if now.saturating_add(SKEW) < at {
        return Err(Code::NotYetValid);
    }
    if array_of::<HASH_LEN>(map, "take")? != sha256(take) || array_of::<HASH_LEN>(map, "passage")? != sha256(passage.as_bytes()) {
        return Err(Code::WrongTake);
    }
    Ok(VerifiedConsent { id: decoded.id()?, signed, at, ms: u64_of(map, "ms")? })
}

/// The Transcendence envelope's `call` part (rule 166): the calls a day it may place, the longest each may last, and whether a call may
/// speak in the person's own voice or give facts beyond their name and the topic.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CallPart {
    /// Calls a day, 1 to 10.
    pub per_day: u64,
    /// The longest a call may last, 1 to 15 minutes.
    pub minutes: u64,
    /// Whether a call may speak in the person's own voice.
    pub own: bool,
    /// Whether a call may give facts beyond the person's name and the topic.
    pub share: bool,
}

impl Default for CallPart {
    /// The defaults a device takes for what the person didn't choose (rule 167): 3 calls a day of 10 minutes, neither own voice nor sharing.
    fn default() -> Self {
        Self { per_day: 3, minutes: 10, own: false, share: false }
    }
}

impl CallPart {
    /// The part as the envelope holds it.
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for a cap too large to encode, which the envelope's decoding would refuse anyway.
    pub fn to_value(self) -> Result<Value> {
        let int = |value: u64| i64::try_from(value).map(Value::Int).map_err(|_| Code::InvalidObject);
        Ok(Value::Map(
            Map::new()
                .with("perDay", int(self.per_day)?)?
                .with("minutes", int(self.minutes)?)?
                .with("own", Value::Bool(self.own))?
                .with("share", Value::Bool(self.share))?,
        ))
    }

    fn of_checked(part: &Map) -> Result<Self> {
        let flag = |name: &str| part.get(name).and_then(Value::as_bool).ok_or(Code::Internal);
        Ok(Self { per_day: u64_of(part, "perDay")?, minutes: u64_of(part, "minutes")?, own: flag("own")?, share: flag("share")? })
    }
}

/// A Transcendence envelope's body (rule 166), once rule 48's steps 1 to 6 passed.
pub(crate) fn check_transcendence(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "by", "nbf", "exp", "nonce", "call"], &["ext"])?;
    invalid(["account", "bundle", "by"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(is_time(body.get("nbf")) && is_time(body.get("exp")))?;
    let (nbf, exp) = (int_of(body, "nbf")?, int_of(body, "exp")?);
    let lifetime = i64::try_from(ENVELOPE_LIFETIME).map_err(|_| Code::Internal)?;
    invalid(nbf < exp && exp.checked_sub(nbf).is_some_and(|span| span <= lifetime))?;
    invalid(is_bytes(body.get("nonce"), 16))?;
    let part = body.get("call").and_then(Value::as_map).ok_or(Code::InvalidObject)?;
    members(part, &["perDay", "minutes", "own", "share"], &[])?;
    invalid(is_int(part.get("perDay"), 1, 10) && is_int(part.get("minutes"), 1, 15))?;
    invalid(part.get("own").and_then(Value::as_bool).is_some() && part.get("share").and_then(Value::as_bool).is_some())?;
    crate::check::check_ext(body)
}

/// What a device signs into a Transcendence envelope (rule 167), besides `v`, `type` and `by`, which signing fills in.
#[derive(Debug, Clone, Copy)]
pub struct EnvelopeTerms<'a> {
    /// The account id.
    pub account: &'a [u8; HASH_LEN],
    /// The newest bundle head the device verified.
    pub bundle: &'a [u8; HASH_LEN],
    /// From when it holds: the device's clock.
    pub nbf: u64,
    /// Until when, at most 90 days after `nbf`.
    pub exp: u64,
    /// 16 random bytes.
    pub nonce: &'a [u8; 16],
    /// The call part the person chose, [`CallPart::default`] for what they didn't.
    pub call: CallPart,
}

/// The envelope's members from its terms, for a device to sign (a platform's key with `PlatformDevice::prepare`, a software key with
/// [`sign_envelope`]).
///
/// # Errors
/// [`Code::InvalidObject`] for a time past 2^53 - 1.
pub fn envelope_members(terms: &EnvelopeTerms<'_>) -> Result<Map> {
    let time = |value: u64| i64::try_from(value).ok().filter(|value| *value <= crate::cbor::MAX_INT).map(Value::Int).ok_or(Code::InvalidObject);
    Map::new()
        .with("account", Value::bytes(terms.account))?
        .with("bundle", Value::bytes(terms.bundle))?
        .with("nbf", time(terms.nbf)?)?
        .with("exp", time(terms.exp)?)?
        .with("nonce", Value::bytes(terms.nonce))?
        .with("call", terms.call.to_value()?)
}

/// A Transcendence envelope signed with a software key (rule 167): a dev device's presence key. A device whose key the platform holds signs
/// the same members there.
///
/// # Errors
/// The codes rule 48 refuses the envelope with (a cap out of range, a lifetime past 90 days: [`Code::InvalidObject`]); [`Code::Internal`] if
/// `random` fails.
pub fn sign_envelope(terms: &EnvelopeTerms<'_>, key: SigningKey<'_>, random: &mut dyn Random) -> Result<Vec<u8>> {
    make::sign_object_of(ObjectType::Transcendence, &envelope_members(terms)?, key, random)
}

/// An envelope of these members signed with ES256's deterministic nonce, as the vectors compare it ([`envelope_members`] makes them from
/// terms). Tests only (rule 17).
///
/// # Errors
/// As [`sign_envelope`].
#[cfg(any(test, feature = "test-inputs"))]
pub fn sign_members_deterministic(members: &Map, key: SigningKey<'_>) -> Result<Vec<u8>> {
    let body = make::signed_body(ObjectType::Transcendence, members, &make::signer_kid(key)?)?;
    // Decoded with a placeholder signature first, so a body rule 48 refuses is refused before anything is signed.
    object::decode(ObjectType::Transcendence, &make::assemble(ObjectType::Transcendence, &body, &[0; 64])?)?;
    let signed = crate::sign::sign_object_deterministic(key, &body)?;
    object::decode(ObjectType::Transcendence, &signed)?;
    Ok(signed)
}

/// What a verified Transcendence envelope tells the person's Sylo (rule 168).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VerifiedEnvelope {
    /// The envelope's id, which the gate records each use under.
    pub id: [u8; HASH_LEN],
    /// The device and presence key that signed it.
    pub signed: SignedBy,
    /// From when it holds.
    pub nbf: u64,
    /// Until when it holds, and not at or after.
    pub exp: u64,
    /// Its call part.
    pub call: CallPart,
}

/// Checks a Transcendence envelope (rule 168) against the chain and the clock, as the person's Sylo does each time it would place an action
/// under it.
///
/// # Errors
/// Rule 168's codes, in its order: rule 48's, [`Code::WrongAccount`], [`Code::UnknownBundleHead`], [`Code::UnknownKey`],
/// [`Code::WrongKeyRole`] for a background key, [`Code::BadSignature`], [`Code::NotYetValid`], then [`Code::Expired`].
pub fn verify_envelope(chain: &Chain, envelope: &[u8], now: u64, taken: Taken) -> Result<VerifiedEnvelope> {
    let decoded = object::decode(ObjectType::Transcendence, envelope)?;
    let (signed, _) = verify::signed_by_device(chain, &decoded, Row::Consent, KeyNeed::Presence, Some(now), taken)?;
    let map = &decoded.map;
    let (nbf, exp) = (u64_of(map, "nbf")?, u64_of(map, "exp")?);
    if now.saturating_add(SKEW) < nbf {
        return Err(Code::NotYetValid);
    }
    if now >= exp {
        return Err(Code::Expired);
    }
    let part = map.get("call").and_then(Value::as_map).ok_or(Code::Internal)?;
    Ok(VerifiedEnvelope { id: decoded.id()?, signed, nbf, exp, call: CallPart::of_checked(part)? })
}

/// Why an envelope doesn't cover a call (rule 169), the first that holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Uncovered {
    /// The call is to a number the person allowed (rule 263), which no envelope covers.
    Line,
    /// The call speaks in the person's own voice, which the part doesn't allow.
    Own,
    /// The call gives facts beyond the person's name and the topic (`share` or `callback`), which the part doesn't allow.
    Share,
    /// The call may last longer than the part's minutes.
    Minutes,
    /// The day's calls under the envelope are used up.
    PerDay,
}

impl Uncovered {
    /// The reason's name, as the operation gives it in `why`.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Line => "line",
            Self::Own => "own",
            Self::Share => "share",
            Self::Minutes => "minutes",
            Self::PerDay => "per_day",
        }
    }
}

/// Whether a verified Transcendence envelope covers a call (rule 169): the envelope checked as [`verify_envelope`] does, then the call's
/// action object, then its caps. `used` is how many calls the gate already placed under this envelope since the start of the person's day.
/// `Ok(None)` means it covers the call; `Ok(Some(why))` that the call needs an approval card.
///
/// # Errors
/// [`verify_envelope`]'s codes; then rule 48's for the action, [`Code::WrongAccount`] for another account's, and [`Code::WrongAction`] for
/// an action that isn't a call.
pub fn covers_call(chain: &Chain, envelope: &[u8], action: &[u8], now: u64, used: u64, taken: Taken) -> Result<(VerifiedEnvelope, Option<Uncovered>)> {
    let verified = verify_envelope(chain, envelope, now, taken)?;
    let action = object::decode(ObjectType::Action, action)?;
    let body = &action.map;
    if array_of::<HASH_LEN>(body, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    if body.get("kind").and_then(Value::as_text) != Some(KIND) {
        return Err(Code::WrongAction);
    }
    let part = verified.call;
    let uncovered = if body.get("line").and_then(Value::as_text) == Some("allowed") {
        Some(Uncovered::Line)
    } else if body.get("voice").and_then(Value::as_text) == Some("own") && !part.own {
        Some(Uncovered::Own)
    } else if (body.contains("share") || body.contains("callback")) && !part.share {
        Some(Uncovered::Share)
    } else if u64_of(body, "minutes")? > part.minutes {
        Some(Uncovered::Minutes)
    } else if used >= part.per_day {
        Some(Uncovered::PerDay)
    } else {
        None
    };
    Ok((verified, uncovered))
}
