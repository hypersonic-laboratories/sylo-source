//! Which Sylo this device works for. The host connects with the person's edge token, which the page in the window hands it; it reads the
//! token's claims itself, before any use, and takes one only for the edge of this build's environment, valid now, and for the account and
//! Sylo slot it was first linked to. That pin is set once, with no question to the person: a Mac signed in to an account links to it, and
//! only to it. What the host holds the claims up against is the account of this Mac's own device, whose keys the system keeps (`AnchoredLink`),
//! so a page or a token can't point the device's hands at another account. The host can't check a token's signature (the edge does, on
//! connecting): the claims are read only to refuse, never to trust.
//!
//! A token is `<kid>.<payload>.<signature>`: the backend key's name, the claims as base64url of a JSON object, and base64url of a 64-byte
//! Ed25519 signature, as `@sylo/protocol/api/session-token` writes and reads it.

use std::fmt;

use serde_json::{Value, json};

use super::b64u;
use super::policy::exact_members;
use super::wire::is_id;

/// The longest token a reader takes.
pub const MAX_TOKEN: usize = 1024;
/// How far ahead of this device's clock a token may say it was issued.
pub const SKEW_MS: u64 = 60_000;
/// The longest lifetime a token may claim: one hour.
pub const MAX_LIFETIME_MS: u64 = 3_600_000;

const MAX_PAYLOAD: usize = 800;
const SIGNATURE_LENGTH: usize = 86;
const MAX_SAFE: u64 = 9_007_199_254_740_991;
const MEMBERS: [&str; 9] = ["sid", "sub", "acct", "slot", "aud", "dev", "env", "iat", "exp"];
/// The Sylo slots a token may name: `main`, the only one in this version.
const SLOTS: [&str; 1] = ["main"];
/// What a linked device keeps between launches.
const KEPT: [&str; 4] = ["acct", "slot", "hostId", "secret"];

/// Why a token isn't taken.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenRefused {
    /// Not a session token: its form, its claims or their types.
    Malformed,
    WrongEnv,
    /// A backend token, which this host never sends anywhere.
    WrongAudience,
    Expired,
    NotYetValid,
    /// Issued before the person's account existed: there is nothing to link to.
    NoAccount,
    /// Another account's, or another Sylo of the same account.
    OtherAccount,
}

impl TokenRefused {
    /// The word the page is told, so it can say why this Mac did not link: a token's claims, never any of its text.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Malformed => "malformed",
            Self::WrongEnv => "wrong_env",
            Self::WrongAudience => "wrong_audience",
            Self::Expired => "expired",
            Self::NotYetValid => "not_yet_valid",
            Self::NoAccount => "no_account",
            Self::OtherAccount => "other_account",
        }
    }
}

/// A token's claims as the host reads them; a token is only ever as good as the edge's check of its signature.
#[derive(Clone, PartialEq, Eq)]
struct Claims {
    acct: Option<String>,
    slot: Option<String>,
    aud: String,
    env: String,
    iat: u64,
    exp: u64,
}

/// The account and Sylo a device's hands work for, set at its first link.
#[derive(Clone, PartialEq, Eq)]
pub struct Pin {
    acct: String,
    slot: String,
}

/// This host's identity to your Sylo (the client protocol, rule 78): an id and a secret it makes when the person links it.
#[derive(Clone, PartialEq, Eq)]
pub struct Identity {
    host_id: String,
    secret: String,
    /// Which computer this is (client protocol rule 825): not part of the identity the link keeps, read again at each start.
    machine: Option<String>,
    /// The device this link was made under, and the only one that proves it: the edge pins a proved link to the device whose proof it took
    /// first. Kept beside the link, not in it (`kept::DEVICE_FILE`). None for a link made before the host recorded it.
    device: Option<[u8; 16]>,
}

impl Identity {
    /// The identity made from 48 random bytes the system gave: 16 for the id, 32 for the secret. `None` for bytes all of one value, which
    /// no working source of randomness gives.
    pub fn from_random(bytes: &[u8; 48]) -> Option<Self> {
        if bytes.iter().all(|byte| *byte == bytes[0]) {
            return None;
        }
        let (id, secret) = bytes.split_at(16);
        Some(Self { host_id: b64u::encode(id), secret: b64u::encode(secret), machine: None, device: None })
    }

    pub fn host_id(&self) -> &str {
        &self.host_id
    }

    pub fn secret(&self) -> &str {
        &self.secret
    }

    /// The same identity saying it runs on the computer `machine` names, or on none.
    #[must_use]
    pub fn with_machine(mut self, machine: Option<String>) -> Self {
        self.machine = machine;
        self
    }

    pub fn machine(&self) -> Option<&str> {
        self.machine.as_deref()
    }

    /// The same identity made under the device `device`, or under none known.
    #[must_use]
    pub const fn with_device(mut self, device: Option<[u8; 16]>) -> Self {
        self.device = device;
        self
    }

    /// The device the link was made under; none for a link that predates the record.
    pub const fn device(&self) -> Option<[u8; 16]> {
        self.device
    }
}

/// An edge token the host checked, held only to open its connection.
#[derive(Clone, PartialEq, Eq)]
pub struct EdgeToken {
    text: String,
    expires_at: u64,
}

impl EdgeToken {
    pub fn text(&self) -> &str {
        &self.text
    }

    pub const fn expires_at(&self) -> u64 {
        self.expires_at
    }

    /// The token for a clock that reads `to` where the one its end was read on reads `from`: it has as long to live on either.
    #[must_use]
    pub const fn on_clock(mut self, from: u64, to: u64) -> Self {
        self.expires_at = to.saturating_add(self.expires_at.saturating_sub(from));
        self
    }

    /// A token the link never checked, for a Mac's or a PC's check against an edge on this machine, which takes a dev token the link would refuse.
    #[cfg(all(test, any(target_os = "macos", target_os = "windows")))]
    pub(crate) fn unchecked(text: &str, expires_at: u64) -> Self {
        Self { text: String::from(text), expires_at }
    }
}

/// A token for a device not linked yet: it links only when it names the account this Mac's own device belongs to (`anchored`).
#[derive(Clone)]
pub struct FirstLink {
    pin: Pin,
    token: EdgeToken,
}

/// A first link whose account is the one this Mac's own device belongs to: the account its keys' chain names, which the host's signer
/// reads from the system's vault and checks against the identity key that vault holds (`sign::Sign::anchor`). Only
/// [`FirstLink::anchored`] makes one, and it holds the very link it was made for, so a link with no such account is not made.
#[derive(Debug)]
pub struct AnchoredLink(FirstLink);

impl FirstLink {
    /// This link, proved to be for `account`, the one this Mac's own device belongs to; none for any other account.
    pub fn anchored(self, account: &[u8; 32]) -> Option<AnchoredLink> {
        let named = b64u::decode(&self.pin.acct).ok()?;
        (named.as_slice() == account.as_slice()).then_some(AnchoredLink(self))
    }
}

/// What a checked token is for.
#[derive(Debug)]
pub enum Checked {
    /// The linked account's: the host may connect with it.
    Token(EdgeToken),
    /// No account is linked yet: the host links only when the token's account is the one this Mac's own device belongs to.
    FirstLink(FirstLink),
}

/// The device is linked already: its pin stays, and changes only by unlinking first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AlreadyLinked;

/// A relink was asked of a device that isn't linked, or whose pin is another account's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NotRelinkable;

/// Whether this device works for a Sylo, and which.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Link {
    #[default]
    Unlinked,
    Linked {
        pin: Pin,
        identity: Identity,
    },
}

impl Link {
    /// Reads `token` for this build's environment `env` at `now`: a linked device takes only its own account's, and a device not linked yet
    /// gets a first link, which is made only for the account its own device belongs to.
    pub fn check(&self, token: &str, env: &str, now: u64) -> Result<Checked, TokenRefused> {
        let (pin, token) = read_token(token, env, now)?;
        match self {
            Self::Linked { pin: linked, .. } if *linked == pin => Ok(Checked::Token(token)),
            Self::Linked { .. } => Err(TokenRefused::OtherAccount),
            Self::Unlinked => Ok(Checked::FirstLink(FirstLink { pin, token })),
        }
    }

    /// Reads `token` as the first link of a relink: the same reading as [`Self::check`], but also for a device that is linked, whose pin the
    /// token must name (another account's is `OtherAccount`). The result still has to be anchored to this Mac's own account to link.
    pub fn check_relink(&self, token: &str, env: &str, now: u64) -> Result<FirstLink, TokenRefused> {
        let (pin, token) = read_token(token, env, now)?;
        match self {
            Self::Linked { pin: linked, .. } if *linked != pin => Err(TokenRefused::OtherAccount),
            _ => Ok(FirstLink { pin, token }),
        }
    }

    /// Links the device to the first link's account, with the identity made for it, once the account is the one this Mac's own device
    /// belongs to. Only a device not linked yet is linked: the pin never moves to another account while it is set.
    pub fn link(&mut self, anchored: AnchoredLink, identity: Identity) -> Result<EdgeToken, AlreadyLinked> {
        let AnchoredLink(first) = anchored;
        match self {
            Self::Linked { .. } => Err(AlreadyLinked),
            Self::Unlinked => {
                *self = Self::Linked { pin: first.pin, identity };
                Ok(first.token)
            }
        }
    }

    /// Replaces the identity of a linked device with `identity`, made for the same account (the pin stays exactly where it is): the host
    /// follows its device through a move. Returns the token to connect with and the identity it replaces.
    pub fn relink(&mut self, anchored: AnchoredLink, identity: Identity) -> Result<(EdgeToken, Identity), NotRelinkable> {
        let AnchoredLink(first) = anchored;
        match self {
            Self::Linked { pin, identity: current } if *pin == first.pin => Ok((first.token, std::mem::replace(current, identity))),
            _ => Err(NotRelinkable),
        }
    }

    /// Records that the link was made under `device`, for a link that has none: the edge took a proof of it by that device. A link that has
    /// one keeps it. Whether it was written down.
    pub fn record_device(&mut self, host_id: &str, device: [u8; 16]) -> bool {
        match self {
            Self::Linked { identity, .. } if identity.host_id == host_id && identity.device.is_none() => {
                identity.device = Some(device);
                true
            }
            _ => false,
        }
    }

    /// The device the linked link was made under, when it records one.
    pub fn device(&self) -> Option<[u8; 16]> {
        self.identity().and_then(Identity::device)
    }

    /// Forgets the pin and the identity: the person unlinked the device, or its Sylo no longer knows it. Only a new first link links it again.
    pub fn forget(&mut self) {
        *self = Self::Unlinked;
    }

    /// The account a linked device works for, as the token named it.
    pub fn account(&self) -> Option<&str> {
        match self {
            Self::Linked { pin, .. } => Some(&pin.acct),
            Self::Unlinked => None,
        }
    }

    pub const fn identity(&self) -> Option<&Identity> {
        match self {
            Self::Linked { identity, .. } => Some(identity),
            Self::Unlinked => None,
        }
    }

    /// What a linked device keeps between launches, for its own file alone: its pin and its identity, whose secret is a credential.
    /// `None` for a device that isn't linked.
    pub fn kept(&self) -> Option<Value> {
        match self {
            Self::Linked { pin, identity } => Some(json!({"acct": pin.acct, "slot": pin.slot, "hostId": identity.host_id, "secret": identity.secret})),
            Self::Unlinked => None,
        }
    }

    /// The link a device kept, read strictly: exactly those four members, each of the form a first link gave it. Anything else is no
    /// link, so the device connects to nothing until the person links it again.
    pub fn from_kept(kept: &Value) -> Option<Self> {
        let members = exact_members(kept, &KEPT)?;
        let bytes_text = |name: &str, length: usize| {
            members.get(name)?.as_str().filter(|text| b64u::decode(text).is_ok_and(|bytes| bytes.len() == length)).map(String::from)
        };
        let slot = members.get("slot")?.as_str().filter(|slot| SLOTS.contains(slot))?;
        let pin = Pin { acct: bytes_text("acct", 32)?, slot: String::from(slot) };
        let identity = Identity { host_id: bytes_text("hostId", 16)?, secret: bytes_text("secret", 32)?, machine: None, device: None };
        Some(Self::Linked { pin, identity })
    }
}

// A token's claims checked for this build's environment at `now`: the pin it names and the token to connect with.
fn read_token(token: &str, env: &str, now: u64) -> Result<(Pin, EdgeToken), TokenRefused> {
    let claims = read_claims(token).ok_or(TokenRefused::Malformed)?;
    if claims.env != env {
        return Err(TokenRefused::WrongEnv);
    }
    if claims.aud != "edge" {
        return Err(TokenRefused::WrongAudience);
    }
    if now >= claims.exp {
        return Err(TokenRefused::Expired);
    }
    if claims.iat > now.saturating_add(SKEW_MS) {
        return Err(TokenRefused::NotYetValid);
    }
    let (Some(acct), Some(slot)) = (claims.acct, claims.slot) else {
        return Err(TokenRefused::NoAccount);
    };
    Ok((Pin { acct, slot }, EdgeToken { text: String::from(token), expires_at: claims.exp }))
}

// The claims of a token of the right form, read strictly: a member missing, unknown, `null` or of the wrong type, or a rule between them
// broken, is no token.
fn read_claims(token: &str) -> Option<Claims> {
    if token.len() > MAX_TOKEN {
        return None;
    }
    let mut parts = token.split('.');
    let (kid, payload, signature) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() || !is_id(kid) || !(1..=MAX_PAYLOAD).contains(&payload.len()) || signature.len() != SIGNATURE_LENGTH {
        return None;
    }
    b64u::decode(signature).ok()?;
    let payload = b64u::decode(payload).ok()?;
    if payload.iter().any(|byte| !(0x20..=0x7e).contains(byte)) {
        return None;
    }
    let value = super::wire::strict_json(std::str::from_utf8(&payload).ok()?)?;
    let members = value.as_object()?;
    if members.keys().any(|name| !MEMBERS.contains(&name.as_str())) {
        return None;
    }
    let text = |name: &str| members.get(name).map(|value| value.as_str().map(String::from));
    let time = |name: &str| members.get(name)?.as_u64().filter(|time| *time <= MAX_SAFE);
    let bytes_text = |name: &str, length: usize| text(name).map(|value| value.filter(|value| b64u::decode(value).is_ok_and(|bytes| bytes.len() == length)));

    bytes_text("sid", 16)??;
    text("sub")?.filter(|sub| is_id(sub))?;
    let acct = bytes_text("acct", 32).map_or(Some(None), |acct| acct.map(Some))?;
    let slot = text("slot").map_or(Some(None), |slot| slot.filter(|slot| SLOTS.contains(&slot.as_str())).map(Some))?;
    let aud = text("aud")?.filter(|aud| aud == "edge" || aud == "backend")?;
    if members.get("dev").is_some_and(|dev| *dev != Value::Bool(true)) {
        return None;
    }
    let env = text("env")?.filter(|env| (1..=16).contains(&env.len()) && env.bytes().all(|byte| byte.is_ascii_lowercase()))?;
    let (iat, exp) = (time("iat")?, time("exp")?);
    let lifetime = exp.checked_sub(iat).filter(|lifetime| (1..=MAX_LIFETIME_MS).contains(lifetime));
    (acct.is_some() == slot.is_some() && lifetime.is_some()).then_some(Claims { acct, slot, aud, env, iat, exp })
}

// A token, a secret and an account are credentials or identify the person: debug prints show none of them.

impl fmt::Debug for Identity {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("Identity").field("host_id", &self.host_id).finish_non_exhaustive()
    }
}

impl fmt::Debug for EdgeToken {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("EdgeToken").field("expires_at", &self.expires_at).finish_non_exhaustive()
    }
}

impl fmt::Debug for Pin {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Pin(..)")
    }
}

impl fmt::Debug for FirstLink {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("FirstLink").field("token", &self.token).finish_non_exhaustive()
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use serde_json::{Value, json};

    use super::{AlreadyLinked, Checked, EdgeToken, Identity, Link, TokenRefused, read_claims};
    use crate::hands::b64u;

    pub const NOW: u64 = 1_791_288_000_000;
    pub const ENV: &str = "staging";

    pub fn account(byte: u8) -> String {
        b64u::encode(&[byte; 32])
    }

    pub fn claims() -> Value {
        json!({
            "sid": b64u::encode(&[7; 16]),
            "sub": "user-1",
            "acct": account(1),
            "slot": "main",
            "aud": "edge",
            "env": ENV,
            "iat": NOW - 60_000,
            "exp": NOW + 600_000,
        })
    }

    pub fn token_of(claims: &Value) -> String {
        token_from_text(&claims.to_string())
    }

    fn token_from_text(payload: &str) -> String {
        format!("key-1.{}.{}", b64u::encode(payload.as_bytes()), b64u::encode(&[0; 64]))
    }

    pub fn with(changes: &[(&str, Value)]) -> String {
        let mut claims = claims();
        for (name, value) in changes {
            if value.is_null() {
                claims.as_object_mut().expect("claims").remove(*name);
            } else {
                claims[*name] = value.clone();
            }
        }
        token_of(&claims)
    }

    pub fn identity(byte: u8) -> Identity {
        let mut bytes = [byte; 48];
        bytes[0] = byte.wrapping_add(1);
        Identity::from_random(&bytes).expect("an identity")
    }

    pub fn linked(acct: u8) -> (Link, EdgeToken) {
        let mut link = Link::Unlinked;
        let Ok(Checked::FirstLink(first)) = link.check(&with(&[("acct", json!(account(acct)))]), ENV, NOW) else { panic!("a first link") };
        let anchored = first.anchored(&[acct; 32]).expect("the account of this Mac's own device");
        let token = link.link(anchored, identity(acct)).expect("linked");
        (link, token)
    }

    #[test]
    fn refuses_wrong_aud_env_expired_or_malformed() {
        let link = Link::Unlinked;
        let check = |token: &str| link.check(token, ENV, NOW).err();
        assert_eq!(check(&token_of(&claims())), None);
        assert_eq!(check(&with(&[("aud", json!("backend"))])), Some(TokenRefused::WrongAudience));
        assert_eq!(check(&with(&[("env", json!("production"))])), Some(TokenRefused::WrongEnv));
        assert_eq!(link.check(&token_of(&claims()), "local", NOW).err(), Some(TokenRefused::WrongEnv));
        assert_eq!(check(&with(&[("iat", json!(NOW - 3_600_000)), ("exp", json!(NOW))])), Some(TokenRefused::Expired));
        assert_eq!(check(&with(&[("iat", json!(NOW - 3_599_999)), ("exp", json!(NOW + 1))])), None, "valid until its last millisecond");
        assert_eq!(check(&with(&[("iat", json!(NOW + 60_001)), ("exp", json!(NOW + 600_000))])), Some(TokenRefused::NotYetValid));
        assert_eq!(check(&with(&[("iat", json!(NOW + 60_000)), ("exp", json!(NOW + 600_000))])), None, "a minute's skew");
        assert_eq!(check(&with(&[("acct", Value::Null), ("slot", Value::Null)])), Some(TokenRefused::NoAccount));

        let malformed = [
            with(&[("aud", json!("keyrelease"))]),
            with(&[("aud", json!("Edge"))]),
            with(&[("env", json!("Staging"))]),
            with(&[("env", json!(""))]),
            with(&[("slot", json!("spare"))]),
            with(&[("slot", Value::Null)]),
            with(&[("acct", Value::Null)]),
            with(&[("acct", json!(b64u::encode(&[1; 31])))]),
            with(&[("acct", json!(format!("{}=", account(1))))]),
            with(&[("sid", json!(b64u::encode(&[7; 15])))]),
            with(&[("sub", json!("user 1"))]),
            with(&[("sub", Value::Null)]),
            with(&[("dev", json!(false))]),
            with(&[("dev", json!("true"))]),
            with(&[("exp", json!(NOW - 60_000))]),
            with(&[("exp", json!(NOW - 60_000 + 3_600_001))]),
            with(&[("exp", json!(1.5))]),
            with(&[("exp", json!("1791288600000"))]),
            with(&[("role", json!("host"))]),
            token_from_text("[]"),
            token_from_text("not json"),
            token_from_text(&claims().to_string().replacen("\"aud\":\"edge\"", "\"aud\":\"edge\",\"aud\":\"edge\"", 1)),
            token_from_text(&claims().to_string().replacen("\"sub\":\"user-1\"", "\"sub\":null", 1)),
            token_from_text(&claims().to_string().replacen("\"sub\":\"user-1\"", "\"sub\":\"usér\"", 1)),
            // Claims are printable ASCII alone: no line break or tab between them, which JSON by itself would allow.
            token_from_text(&claims().to_string().replacen(',', ",\n", 1)),
            token_from_text(&format!("{}\t", claims())),
            token_of(&claims()).replacen("key-1", "key 1", 1),
            token_of(&claims()).replacen("key-1.", "", 1),
            format!("{}.extra", token_of(&claims())),
            format!("{}A", token_of(&claims())),
            format!("{}=", token_of(&claims())),
            format!("key-1.{}", "A".repeat(super::MAX_TOKEN)),
            String::new(),
        ];
        for token in &malformed {
            assert_eq!(check(token), Some(TokenRefused::Malformed), "{token}");
        }
        assert!(read_claims(&with(&[("dev", json!(true))])).is_some());
    }

    #[test]
    fn refuses_other_account_or_slot() {
        let (link, _) = linked(1);
        assert!(matches!(link.check(&token_of(&claims()), ENV, NOW), Ok(Checked::Token(_))));
        assert_eq!(link.check(&with(&[("acct", json!(account(2)))]), ENV, NOW).err(), Some(TokenRefused::OtherAccount));
        // This version has one slot: a token naming any other isn't a token at all.
        assert_eq!(link.check(&with(&[("slot", json!("second"))]), ENV, NOW).err(), Some(TokenRefused::Malformed));
        assert_eq!(link.check(&with(&[("acct", Value::Null), ("slot", Value::Null)]), ENV, NOW).err(), Some(TokenRefused::NoAccount));
        // Claims are refused in the same order linked or not, the account last.
        assert_eq!(link.check(&with(&[("acct", json!(account(2))), ("aud", json!("backend"))]), ENV, NOW).err(), Some(TokenRefused::WrongAudience));
    }

    // A Mac links to the account its own device belongs to, with no question, and to no other: the token's account is held up against the
    // one the host read from the system's vault, never against anything the page says.
    #[test]
    fn a_first_link_is_for_the_account_of_this_macs_own_device_alone() {
        let Ok(Checked::FirstLink(first)) = Link::Unlinked.check(&token_of(&claims()), ENV, NOW) else { panic!("a first link") };
        assert!(first.clone().anchored(&[1; 32]).is_some(), "the same account links");
        assert!(first.clone().anchored(&[2; 32]).is_none(), "another account does not");
        let mut near = [1; 32];
        near[31] = 0;
        assert!(first.clone().anchored(&near).is_none(), "one byte off does not");
        assert!(first.anchored(&[0; 32]).is_none());
    }

    #[test]
    fn pins_on_first_link_only() {
        let mut link = Link::Unlinked;
        let Ok(Checked::FirstLink(first)) = link.check(&token_of(&claims()), ENV, NOW) else { panic!("a first link") };
        let Ok(Checked::FirstLink(second)) = link.check(&with(&[("acct", json!(account(2)))]), ENV, NOW) else { panic!("a first link") };
        let (anchor_one, anchor_two) = (first.anchored(&[1; 32]).expect("anchored"), second.anchored(&[2; 32]).expect("anchored"));
        let token = link.link(anchor_one, identity(1)).expect("linked");
        assert_eq!(token.expires_at(), NOW + 600_000);
        assert_eq!(link.identity(), Some(&identity(1)));
        // A first link for another account, made before the device linked, can't move the pin, even anchored.
        assert_eq!(link.link(anchor_two, identity(2)).err(), Some(AlreadyLinked));
        assert_eq!(link.identity(), Some(&identity(1)));
        assert_eq!(link.check(&with(&[("acct", json!(account(2)))]), ENV, NOW).err(), Some(TokenRefused::OtherAccount));
        // Once forgotten, a token of either account is a first link again, which only the account of this Mac's own device pins.
        link.forget();
        assert_eq!(link, Link::Unlinked);
        assert!(matches!(link.check(&with(&[("acct", json!(account(2)))]), ENV, NOW), Ok(Checked::FirstLink(_))));
        assert_eq!(link.identity(), None);
    }

    #[test]
    fn a_kept_link_reads_back_and_anything_else_is_no_link() {
        let (link, _) = linked(1);
        let kept = link.kept().expect("a linked device keeps its link");
        assert_eq!(kept, json!({"acct": account(1), "slot": "main", "hostId": identity(1).host_id(), "secret": identity(1).secret()}));
        assert_eq!(Link::from_kept(&kept), Some(link.clone()));
        // Read back, it takes its own account's tokens and no other's, as before.
        let read = Link::from_kept(&kept).expect("the link");
        assert!(matches!(read.check(&token_of(&claims()), ENV, NOW), Ok(Checked::Token(_))));
        assert_eq!(read.check(&with(&[("acct", json!(account(2)))]), ENV, NOW).err(), Some(TokenRefused::OtherAccount));
        assert_eq!(Link::Unlinked.kept(), None);

        let change = |name: &str, value: Value| {
            let mut changed = kept.clone();
            changed[name] = value;
            changed
        };
        let mut missing = kept.clone();
        missing.as_object_mut().expect("an object").remove("secret");
        for broken in [
            change("acct", json!(b64u::encode(&[1; 31]))),
            change("acct", json!(format!("{}=", account(1)))),
            change("acct", Value::Null),
            change("slot", json!("spare")),
            change("slot", json!(1)),
            change("hostId", json!("host-1")),
            change("hostId", json!(b64u::encode(&[1; 32]))),
            change("secret", json!(b64u::encode(&[1; 16]))),
            change("secret", json!("")),
            change("secret", json!(["x"])),
            change("env", json!("staging")),
            missing,
            json!([]),
            json!(null),
            json!("linked"),
        ] {
            assert_eq!(Link::from_kept(&broken), None, "{broken}");
        }
    }

    #[test]
    fn a_token_moved_to_another_clock_has_as_long_to_live() {
        let (_, token) = linked(1);
        assert_eq!(token.expires_at(), NOW + 600_000);
        assert_eq!(token.clone().on_clock(NOW, NOW).expires_at(), NOW + 600_000);
        assert_eq!(token.clone().on_clock(NOW, NOW + 3_600_000).expires_at(), NOW + 4_200_000, "a clock an hour ahead");
        assert_eq!(token.clone().on_clock(NOW, 5).expires_at(), 600_005);
        assert_eq!(token.clone().on_clock(NOW + 590_000, 0).expires_at(), 10_000, "ten seconds left");
        assert_eq!(token.clone().on_clock(NOW + 600_001, 7000).expires_at(), 7000, "spent is spent");
        assert_eq!(token.on_clock(0, u64::MAX).expires_at(), u64::MAX);
    }

    #[test]
    fn identities_are_made_from_random_bytes_alone() {
        let identity = identity(9);
        assert_eq!((identity.host_id().len(), identity.secret().len()), (22, 43));
        assert!(crate::hands::wire::is_id(identity.host_id()));
        assert_eq!(b64u::decode(identity.secret()).map(|secret| secret.len()), Ok(32));
        assert_eq!(Identity::from_random(&[0; 48]), None);
        assert_eq!(Identity::from_random(&[0xff; 48]), None);
    }

    #[test]
    fn debug_prints_hold_no_token_secret_or_account() {
        let (link, token) = linked(1);
        let printed = format!("{link:?} {token:?} {:?}", link.check(&token_of(&claims()), ENV, NOW));
        let identity = link.identity().expect("linked");
        for hidden in [token.text(), identity.secret(), account(1).as_str()] {
            assert!(!printed.contains(hidden), "{printed}");
        }
        assert!(printed.contains(identity.host_id()));
    }

    #[test]
    fn a_linked_device_relinks_only_for_its_own_account_and_keeps_its_pin() {
        let (mut link, _) = linked(1);
        let before = link.clone();
        let own = with(&[("acct", json!(account(1)))]);
        let other = with(&[("acct", json!(account(2)))]);
        // Another account's token is no relink of this link, an expired one neither; the link is as it was.
        assert_eq!(link.check_relink(&other, ENV, NOW).err(), Some(TokenRefused::OtherAccount));
        assert_eq!(link.check_relink("a token", ENV, NOW).err(), Some(TokenRefused::Malformed));
        assert_eq!(link.check_relink(&own, "production", NOW).err(), Some(TokenRefused::WrongEnv));
        assert_eq!(link, before);
        // Its own account's is, whether or not the device is linked; either way it still has to be anchored to this Mac's account.
        let first = link.check_relink(&own, ENV, NOW).expect("a relink");
        assert!(first.clone().anchored(&[2; 32]).is_none());
        let anchored = first.anchored(&[1; 32]).expect("this Mac's account");
        let fresh = identity(7).with_device(Some([9; 16]));
        let (token, old) = link.relink(anchored, fresh.clone()).expect("relinked");
        assert_eq!(token.text(), own);
        assert_eq!(old, identity(1));
        assert_eq!(link.identity(), Some(&fresh));
        assert_eq!(link.account(), before.account(), "the pin stays");
        assert_eq!(link.device(), Some([9; 16]));
        // A device that isn't linked has nothing to replace.
        let mut unlinked = Link::Unlinked;
        let anchored = unlinked.check_relink(&own, ENV, NOW).expect("a first link").anchored(&[1; 32]).expect("this Mac's account");
        assert!(unlinked.relink(anchored, identity(8)).is_err());
        assert_eq!(unlinked, Link::Unlinked);
    }

    #[test]
    fn a_device_is_recorded_once_and_only_for_its_own_host() {
        let (mut link, _) = linked(1);
        let host = link.identity().expect("an identity").host_id().to_owned();
        assert_eq!(link.device(), None);
        assert!(!link.record_device("someone else", [4; 16]));
        assert!(link.record_device(&host, [4; 16]));
        assert!(!link.record_device(&host, [5; 16]), "a recorded device is never replaced");
        assert_eq!(link.device(), Some([4; 16]));
        assert!(!Link::Unlinked.record_device(&host, [4; 16]));
    }
}
