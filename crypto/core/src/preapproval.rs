//! A connection's pre-approval (crypto objects spec, rules 220 to 224): the person's standing yes, signed with a presence key, to the
//! consequential actions their Sylo takes through one connected account in work they started, without an approval card, for a window of at
//! most 7 days; its renewals, which any key of a listed device signs while the person is active, never past 30 days from the pre-approval;
//! and what one covers. Work outside content started is never covered, as rule 218 says of allowances; nor a purchase, a call or a send with
//! attachments. The person's Sylo counts the uses and records each before the action goes out.

use crate::cbor::{MAX_INT, Map, Value};
use crate::chain::Chain;
use crate::check::{array_of, bytes_of, check_ext, int_of, invalid, is_bytes, is_id, is_int, is_time, members, text_of, u64_of};
use crate::error::{Code, Result};
use crate::hash::HASH_LEN;
use crate::object::{self, Decoded, ObjectType};
use crate::routine::Started;
use crate::verify::{self, KeyNeed, Row, SKEW, SignedBy, Taken};

/// The longest window of a pre-approval or a renewal, `exp - nbf`: 7 days (rules 220 and 221).
pub const WINDOW: u64 = 604_800_000;
/// The latest a renewal ends, after the pre-approval's `nbf`: 30 days (rule 221).
pub const CEILING: u64 = 2_592_000_000;
/// The most actions a day a pre-approval may cover (rule 220).
pub const MAX_PER_DAY: i64 = 100;

/// `nbf` and `exp`, each a time, `exp` later than `nbf` by at most [`WINDOW`].
fn check_window(body: &Map) -> Result<()> {
    invalid(is_time(body.get("nbf")) && is_time(body.get("exp")))?;
    let (nbf, exp) = (int_of(body, "nbf")?, int_of(body, "exp")?);
    let window = i64::try_from(WINDOW).map_err(|_| Code::Internal)?;
    invalid(nbf < exp && exp.checked_sub(nbf).is_some_and(|span| span <= window))
}

/// Rule 220's members of a pre-approval's body.
pub(crate) fn check_preapproval(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "by", "connection", "perms", "perDay", "nbf", "exp", "nonce"], &["ext"])?;
    invalid(["account", "bundle", "by"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(is_id(body.get("connection")))?;
    invalid(is_int(body.get("perms"), 0, MAX_INT) && is_int(body.get("perDay"), 1, MAX_PER_DAY))?;
    check_window(body)?;
    invalid(is_bytes(body.get("nonce"), 16))?;
    check_ext(body)
}

/// Rule 221's members of a renewal's body.
pub(crate) fn check_renewal(body: &Map) -> Result<()> {
    members(body, &["v", "type", "account", "bundle", "by", "parent", "nbf", "exp", "nonce"], &["ext"])?;
    invalid(["account", "bundle", "by", "parent"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    check_window(body)?;
    invalid(is_bytes(body.get("nonce"), 16))?;
    check_ext(body)
}

/// What a verified pre-approval tells the person's Sylo (rule 222).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedPreapproval {
    /// The pre-approval's id, never a renewal's: every use is counted under it.
    pub id: [u8; HASH_LEN],
    /// The device and presence key that signed the pre-approval.
    pub signed: SignedBy,
    /// The connected account it covers.
    pub connection: alloc::string::String,
    /// That connection's permissions version when the person signed.
    pub perms: u64,
    /// How many actions it covers in a day.
    pub per_day: u64,
    /// The pre-approval's own `nbf`: when the person signed, from which the 30 days run.
    pub first: u64,
    /// The window in force: the renewal's when one was given, the pre-approval's otherwise.
    pub nbf: u64,
    /// The window's end, at which it covers nothing.
    pub exp: u64,
}

/// A renewal of `parent` checked as rule 222's step 3 says, after the pre-approval's own checks: its window.
fn renewal_window(chain: &Chain, parent: &Decoded, renewal: &[u8], now: u64, taken: Taken) -> Result<(u64, u64)> {
    let decoded = object::decode(ObjectType::PreapprovalRenewal, renewal)?;
    verify::signed_by_device(chain, &decoded, Row::PreapprovalRenewal, KeyNeed::Any, Some(now), taken)?;
    let (map, root) = (&decoded.map, &parent.map);
    let (nbf, exp) = (u64_of(map, "nbf")?, u64_of(map, "exp")?);
    let (first, root_exp) = (u64_of(root, "nbf")?, u64_of(root, "exp")?);
    let span = root_exp.checked_sub(first).ok_or(Code::Internal)?;
    let named = bytes_of(map, "parent")? == parent.id()?.as_slice();
    let ceiling = first.checked_add(CEILING).ok_or(Code::Internal)?;
    if !named || nbf < first || exp.saturating_sub(nbf) > span || exp > ceiling {
        return Err(Code::WrongParent);
    }
    Ok((nbf, exp))
}

/// Checks a pre-approval (rule 222), and the renewal the person's Sylo holds for it if any, against the chain and the clock, as it does each
/// time it would act under it.
///
/// # Errors
/// Rule 222's codes, in its order: rule 48's, [`Code::WrongAccount`], [`Code::UnknownBundleHead`], [`Code::UnknownKey`],
/// [`Code::WrongKeyRole`] for a background key and [`Code::BadSignature`] for the pre-approval; then for a renewal rule 48's, the same codes
/// but [`Code::WrongKeyRole`], and [`Code::WrongParent`]; then [`Code::NotYetValid`] and [`Code::Expired`] for the window in force.
pub fn verify_preapproval(chain: &Chain, preapproval: &[u8], renewal: Option<&[u8]>, now: u64, taken: Taken) -> Result<VerifiedPreapproval> {
    let decoded = object::decode(ObjectType::Preapproval, preapproval)?;
    let (signed, _) = verify::signed_by_device(chain, &decoded, Row::Preapproval, KeyNeed::Presence, Some(now), taken)?;
    let map = &decoded.map;
    let first = u64_of(map, "nbf")?;
    let (nbf, exp) = match renewal {
        Some(renewal) => renewal_window(chain, &decoded, renewal, now, taken)?,
        None => (first, u64_of(map, "exp")?),
    };
    if now.saturating_add(SKEW) < nbf {
        return Err(Code::NotYetValid);
    }
    if now >= exp {
        return Err(Code::Expired);
    }
    Ok(VerifiedPreapproval {
        id: decoded.id()?,
        signed,
        connection: text_of(map, "connection")?,
        perms: u64_of(map, "perms")?,
        per_day: u64_of(map, "perDay")?,
        first,
        nbf,
        exp,
    })
}

/// Why a pre-approval doesn't cover an action (rule 223), the first that holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unapproved {
    /// Outside content started the work: never covered.
    Outside,
    /// The action acts through another connected account.
    Connection,
    /// The connection's permissions changed since the person signed.
    Permissions,
    /// A purchase or a call.
    Kind,
    /// A send with attachments.
    Attachments,
    /// The day's uses are used up.
    PerDay,
}

impl Unapproved {
    /// The reason's name, as the operation gives it in `why`.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Outside => "outside",
            Self::Connection => "connection",
            Self::Permissions => "permissions",
            Self::Kind => "kind",
            Self::Attachments => "attachments",
            Self::PerDay => "per_day",
        }
    }
}

/// The action rule 223 checks, beside the pre-approval: the action object's bytes, the connection's permissions version now, the uses under
/// pre-approvals of that connection since the start of the person's day, and who started the work (`person` or `outside`).
#[derive(Debug, Clone, Copy)]
pub struct Proposed<'a> {
    /// The action object's bytes.
    pub action: &'a [u8],
    /// The connection's permissions version now (the connectors spec, rule 86).
    pub perms: &'a Value,
    /// The uses today.
    pub used: &'a Value,
    /// Who started the work: `person` or `outside`.
    pub started: &'a str,
}

/// Whether a pre-approval covers an action (rule 223): the pre-approval and its renewal checked as [`verify_preapproval`] does, then the
/// action, then the inputs, then the first reason that holds. `Ok((verified, None))` means it covers the action.
///
/// # Errors
/// [`verify_preapproval`]'s codes; rule 48's for the action and [`Code::WrongAccount`] for another account's; [`Code::InvalidObject`] for
/// `perms` or `used` that isn't an integer from 0 to 2^53 - 1, or `started` that is neither `person` nor `outside`.
pub fn covers_preapproved_action(
    chain: &Chain,
    preapproval: &[u8],
    renewal: Option<&[u8]>,
    proposed: Proposed<'_>,
    now: u64,
    taken: Taken,
) -> Result<(VerifiedPreapproval, Option<Unapproved>)> {
    let verified = verify_preapproval(chain, preapproval, renewal, now, taken)?;
    let action = object::decode(ObjectType::Action, proposed.action)?;
    let body = &action.map;
    if array_of::<HASH_LEN>(body, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    let count = |value: &Value| value.as_int().filter(|int| (0..=MAX_INT).contains(int)).and_then(|int| u64::try_from(int).ok()).ok_or(Code::InvalidObject);
    let (perms, used) = (count(proposed.perms)?, count(proposed.used)?);
    let started = Started::from_name(proposed.started).ok_or(Code::InvalidObject)?;
    let kind = body.get("kind").and_then(Value::as_text).unwrap_or_default();
    let why = if started == Started::Outside {
        Some(Unapproved::Outside)
    } else if body.get("connection").and_then(Value::as_text) != Some(verified.connection.as_str()) {
        Some(Unapproved::Connection)
    } else if perms != verified.perms {
        Some(Unapproved::Permissions)
    } else if !crate::routine::KINDS.contains(&kind) {
        Some(Unapproved::Kind)
    } else if kind == "send" && body.contains("attachments") {
        Some(Unapproved::Attachments)
    } else if used >= verified.per_day {
        Some(Unapproved::PerDay)
    } else {
        None
    };
    Ok((verified, why))
}
