//! Signing in with another company's account (crypto objects spec, rules 293 and 294): the `sso` action's members, the paired Chrome's check of
//! an approval for it, and the action a device makes. The person's yes to "continue with Google" is the only thing the Chrome trusts before it
//! lets one press happen on that company's page, so a device signs it, for exactly this run, site and provider, and nothing the cloud says
//! stands in for it.

use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::chain::Chain;
use crate::check::{Lines, int_of, invalid, is_name, is_origin_text, is_time, is_vault_text};
use crate::error::{Code, Result};
use crate::hash::HASH_LEN;
use crate::make;
use crate::object::{self, ObjectType};
use crate::random::Random;
use crate::verify::{self, Command, Taken, VerifiedApproval};

/// The action kind of a sign-in with another company's account (rule 293).
pub const KIND: &str = "sso";
/// The members an `sso` action has besides those every action has.
pub const REQUIRED: [&str; 4] = ["origin", "top", "provider", "exp"];
/// The members an `sso` action may have besides them.
pub const OPTIONAL: [&str; 1] = ["user"];
/// The longest an approval of a sign-in lasts from its `nbf`, in milliseconds (rule 294).
pub const APPROVAL_SPAN: i64 = 120_000;

/// Rule 293's members, once rule 75's members and the `sso` action's own names are known to be there.
pub(crate) fn check_sso(body: &Map) -> Result<()> {
    invalid(body.get("origin").and_then(Value::as_text).is_some_and(is_origin_text))?;
    invalid(body.get("top").and_then(Value::as_text).is_some_and(is_origin_text))?;
    invalid(is_name(body.get("provider")))?;
    invalid(is_time(body.get("exp")))?;
    invalid(body.get("user").is_none_or(|user| is_vault_text(Some(user), 1024, Lines::Refused)))
}

/// A sign-in request the person's Sylo sent a device (the client protocol's), as the paired Chrome saw the page itself and a device approves
/// it: what the `sso` action must name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SsoRequest<'a> {
    /// The request's id, the action's `connection`.
    pub id: &'a str,
    /// The run it belongs to.
    pub run: &'a str,
    /// The origin of the frame that holds the button.
    pub origin: &'a str,
    /// The origin of the tab's top-level page.
    pub top: &'a str,
    /// The company's name in the fixed list the Chrome knows (`google`, `apple`, `microsoft`, `discord`).
    pub provider: &'a str,
    /// The account the person's Vault records for this site and provider (its username), when it does.
    pub user: Option<&'a str>,
    /// When the request expires.
    pub expires: u64,
}

/// The paired Chrome's check of an approval for a sign-in request it holds (rule 294): rule 78's checks, in its order, with the kind `sso`, the
/// request's id as the connection and its run; then a device the last head lists as `soft` or `dev`, `wrong_device`; then an action that isn't
/// the request's (its `origin`, `top`, `provider` or `user`, a `user` on one side only included), an `exp` after the request's, an approval
/// for more than one press or for longer than the action or than [`APPROVAL_SPAN`] from its `nbf`, `wrong_action`. A `biometric` or
/// `passcode` key's approval, or a web device's passkey's, approves a sign-in.
///
/// # Errors
/// As above.
#[expect(clippy::too_many_arguments, reason = "rule 78's inputs, each named in the spec, and where the approval came from (rule 250)")]
pub fn verify_sso_approval(
    chain: &Chain,
    approval: &[u8],
    action: &[u8],
    request: &SsoRequest<'_>,
    now: u64,
    used: u64,
    since: Option<u64>,
    taken: Taken,
) -> Result<VerifiedApproval> {
    let command = Command { kind: KIND, connection: request.id, run: request.run };
    let verified = verify::verify_approval(chain, approval, action, command, now, used, since, taken)?;
    verify::person_checked(chain, &verified.signed)?;
    let action = object::decode(ObjectType::Action, action)?;
    let body = &action.map;
    let text = |name: &str| body.get(name).and_then(Value::as_text);
    let same = text("origin") == Some(request.origin)
        && text("top") == Some(request.top)
        && text("provider") == Some(request.provider)
        && text("user") == request.user;
    let action_exp = u64::try_from(int_of(body, "exp")?).map_err(|_| Code::Internal)?;
    if !same || action_exp > request.expires {
        return Err(Code::WrongAction);
    }
    let signed = object::decode(ObjectType::Approval, approval)?;
    let (nbf, exp) = (int_of(&signed.map, "nbf")?, int_of(&signed.map, "exp")?);
    let span_ok = exp.checked_sub(nbf).is_some_and(|span| span <= APPROVAL_SPAN);
    if int_of(&signed.map, "count")? != 1 || u64::try_from(exp).map_err(|_| Code::Internal)? > action_exp || !span_ok {
        return Err(Code::WrongAction);
    }
    Ok(verified)
}

/// The action object a device makes for a sign-in (rule 293), from the request the person approves on it and an `exp` no later than the
/// request's expiry: the request's origin, top page, provider and user, the request's id as its `connection` and its run, and an `idem` of 16
/// random bytes.
///
/// # Errors
/// [`Code::InvalidObject`] for an `exp` after the request's expiry or members rule 48 refuses; [`Code::Internal`] if `random` fails.
pub fn action(account: &[u8; HASH_LEN], request: &SsoRequest<'_>, exp: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
    invalid(exp <= request.expires)?;
    let mut idem = [0u8; 16];
    random.fill(&mut idem)?;
    let exp = i64::try_from(exp).map_err(|_| Code::InvalidObject)?;
    let mut members = Map::new()
        .with("kind", Value::text(KIND))?
        .with("account", Value::bytes(account))?
        .with("run", Value::text(request.run))?
        .with("idem", Value::bytes(&idem))?
        .with("connection", Value::text(request.id))?
        .with("origin", Value::text(request.origin))?
        .with("top", Value::text(request.top))?
        .with("provider", Value::text(request.provider))?
        .with("exp", Value::Int(exp))?;
    if let Some(who) = request.user {
        members.insert("user", Value::text(who))?;
    }
    make::encode_object(ObjectType::Action, &members)
}
