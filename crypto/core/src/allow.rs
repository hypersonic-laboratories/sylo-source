//! What a login or a seed takes in, and allowing it one more origin (crypto objects spec, rules 181 and 182): its `origins` byte for byte,
//! then every origin of the same port on the login site of one of them, whatever its `allow` says (from version 1.68). A login site is the
//! registrable domain (rule 180), or, under a host the core lists as shared by unrelated customers (`psl/shared_hosts.txt`), the host itself
//! with one leading `www.` dropped (change `login-site-shared-hosts`). A sibling the item doesn't take in, another port of its login site, is
//! where a device may ask the person for one; so is another page of its login site, which a device asks about once and then writes in, so the
//! next fill there is `exact` (change `allow-origin-site-once`). How near a match is (`near`) is what the pod seals by (rule 301).

use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::cbor::{self, Map, Value};
use crate::check::{invalid, is_origin_text, origin_list};
use crate::error::{Code, Result};
use crate::object::{self, ObjectType};
use crate::suffix::{registrable_domain, shared_hosts};

/// What an item takes in of an origin (rule 181), the first that holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Match {
    /// The origin is one of its `origins`.
    Exact,
    /// An origin of the same port on the login site of one of its `origins` (from version 1.68, whatever its `allow` says).
    Site,
    /// It shares the login site of one of its `origins` on another port than every one of theirs, and nothing allows it there.
    Sibling,
    /// Neither.
    None,
}

impl Match {
    /// Its name in the spec.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Exact => "exact",
            Self::Site => "site",
            Self::Sibling => "sibling",
            Self::None => "none",
        }
    }

    /// Whether a device may fill the item there (rule 184): `exact` or `site`.
    pub const fn fills(self) -> bool {
        matches!(self, Self::Exact | Self::Site)
    }
}

/// How near an item that takes in an origin is to it (rule 301, step 5; change `allow-origin-site-once`), nearest first: one of its `origins`
/// (`Exact`), a `site` with one of them of the origin's port and the same host once one leading `www.` label is dropped from each (`Www`), or any
/// other `site` (`Site`). It only reads what [`takes_in`] says, never more: a `sibling` or `none` has none.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Near {
    /// One of its `origins`, byte for byte.
    Exact,
    /// The same host on the same port, apart from one leading `www.` label on either side.
    Www,
    /// Another page of its login site, on the same port.
    Site,
}

/// A host with one leading `www.` label dropped: `www2.` and `wwwexample.` are hosts of their own.
fn without_www(host: &str) -> &str {
    host.strip_prefix("www.").unwrap_or(host)
}

/// How near `origins` (already checked) are to `origin` (rule 301, step 5): none where [`takes_in`] says `sibling` or `none`.
pub(crate) fn near(origins: &[&str], origin: &str) -> Option<Near> {
    match takes_in(origins, origin) {
        Match::Exact => Some(Near::Exact),
        Match::Site => {
            let (host, port) = host_and_port(origin)?;
            let twin = origins
                .iter()
                .filter_map(|named| host_and_port(named))
                .any(|(named, named_port)| named_port == port && without_www(named) == without_www(host));
            Some(if twin { Near::Www } else { Near::Site })
        }
        Match::Sibling | Match::None => None,
    }
}

/// An origin's host and its port, if it names one (rule 124).
pub(crate) fn host_and_port(origin: &str) -> Option<(&str, Option<&str>)> {
    let rest = origin.strip_prefix("https://")?;
    Some(rest.split_once(':').map_or((rest, None), |(host, port)| (host, Some(port))))
}

/// The login site of a host (rule 181): the host with one leading `www.` label dropped when it is, or ends with `.` and, one of the shared hosts the
/// core lists (`psl/shared_hosts.txt`), else its registrable domain (rule 180). So each customer's host under a shared host is a site of its own, and the
/// shared host's own apex is one too.
///
/// # Errors
/// As [`registrable_domain`]: a host with no registrable domain has no login site either.
pub(crate) fn login_site(host: &str) -> Result<&str> {
    let domain = registrable_domain(host)?;
    let under = |shared: &str| host == shared || host.strip_suffix(shared).is_some_and(|rest| rest.ends_with('.'));
    if shared_hosts().any(under) {
        return Ok(host.strip_prefix("www.").unwrap_or(host));
    }
    Ok(domain)
}

/// Rule 181 for an item's `origins` already checked and an origin, which takes in nothing when it isn't one. The item's `allow` is no input:
/// from version 1.68 it changes nothing, and is read and no longer written.
pub fn takes_in(origins: &[&str], origin: &str) -> Match {
    if origins.contains(&origin) {
        return Match::Exact;
    }
    let Some((host, port)) = host_and_port(origin).filter(|_| is_origin_text(origin)) else {
        return Match::None;
    };
    // A host with no registrable domain takes in only itself.
    let Ok(site) = login_site(host) else {
        return Match::None;
    };
    let same: Vec<Option<&str>> = origins
        .iter()
        .filter_map(|named| host_and_port(named))
        .filter(|(named, _)| login_site(named).is_ok_and(|theirs| theirs == site))
        .map(|(_, named_port)| named_port)
        .collect();
    if same.contains(&port) {
        Match::Site
    } else if same.is_empty() {
        Match::None
    } else {
        Match::Sibling
    }
}

/// An item's `origins` as rule 181 reads them, from a map a device opened.
fn reach(item: &Map) -> Result<Vec<&str>> {
    let origins = item.get("origins").and_then(Value::as_array).ok_or(Code::Internal)?;
    origins.iter().map(|origin| origin.as_text().ok_or(Code::Internal)).collect()
}

/// What an opened login's or seed's item takes in of `origin` (rule 181).
///
/// # Errors
/// [`Code::Internal`] for an item without its origins, which no opened login or seed is.
pub fn item_takes_in(item: &Map, origin: &str) -> Result<Match> {
    Ok(takes_in(&reach(item)?, origin))
}

/// Rule 181 on members as given (operation `login_match`). `allow` is still checked, as an item that holds one is, and no longer decides.
///
/// # Errors
/// [`Code::InvalidObject`] for `origins` that aren't 1 to 16 origins in order, an `allow` other than `site` or an `origin` that isn't one.
pub fn login_match(origins: &[&str], allow: Option<&str>, origin: &str) -> Result<Match> {
    origin_list(Some(&Value::Array(origins.iter().map(|origin| Value::text(origin)).collect())), 16)?;
    invalid(allow.is_none_or(|allow| allow == "site") && is_origin_text(origin))?;
    Ok(takes_in(origins, origin))
}

/// The kinds of item a person may allow on another origin (rule 182).
pub const ALLOWED_KINDS: [&str; 2] = ["login", crate::otp::KIND];

/// How far an allowance reaches (rule 182).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    /// That origin alone, added to `origins`.
    Origin,
    /// Every origin of its registrable domain. From version 1.68 every origin of the same port is taken in already, so this widens nothing:
    /// it answers `already_allowed` for one, and is refused for an origin of another port. Only `Origin` writes another page of the site in.
    Site,
}

impl Scope {
    /// The scope of its name, `origin` or `site`.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "origin" => Some(Self::Origin),
            "site" => Some(Self::Site),
            _ => None,
        }
    }
}

/// The person's yes to a login or seed on more of its registrable domain (rule 182): the record's kind, the origin, how far, and the
/// device's clock, the next version's `at`.
#[derive(Debug, Clone, Copy)]
pub struct Allowance<'a> {
    /// `login` or `otp`.
    pub kind: &'a str,
    /// The origin the person said yes to.
    pub origin: &'a str,
    /// That origin alone, or every origin of its registrable domain.
    pub scope: Scope,
    /// The device's clock.
    pub at: u64,
}

/// Rule 182's steps 3 to 5 on an opened item: `origin` one of its own (`already_allowed`), of another login site (`wrong_origin`), or another
/// page of its login site with the scope `site`, which widens nothing (`already_allowed`); a `site` scope for an origin of another port than the
/// item's, which widens nothing either (`invalid_object`); then the item's next version, `origin` added to `origins` in order, at `at`, decoded as
/// rule 48 decodes a vault item. So with the scope `origin` a sibling, or another page of the site the item takes in already (change
/// `allow-origin-site-once`), is written in byte for byte, and the next fill there is `exact`. Gives its encoding, wiped when dropped, and its version.
///
/// # Errors
/// As above; rule 48's codes, so a seventeenth origin or an `at` that isn't a time is `invalid_object`.
pub fn widened(item: &Map, origin: &str, scope: Scope, at: i64) -> Result<(Zeroizing<Vec<u8>>, u64)> {
    let mut origins = reach(item)?;
    // The matches that may be written in with the scope `origin`: a sibling, and another page of the site. Nothing else is ever widened.
    match (item_takes_in(item, origin)?, scope) {
        (Match::Exact, _) | (Match::Site, Scope::Site) => return Err(Code::AlreadyAllowed),
        (Match::None, _) => return Err(Code::WrongOrigin),
        (Match::Sibling, Scope::Site) => return Err(Code::InvalidObject),
        (Match::Site | Match::Sibling, Scope::Origin) => {}
    }
    let version = item.get("version").and_then(Value::as_int).and_then(|version| version.checked_add(1)).ok_or(Code::Internal)?;
    let mut next = item.without(&["version", "at", "origins"]);
    next.insert("version", Value::Int(version))?;
    next.insert("at", Value::Int(at))?;
    origins.push(origin);
    origins.sort_unstable_by(|a, b| a.as_bytes().cmp(b.as_bytes()));
    next.insert("origins", Value::Array(origins.into_iter().map(Value::text).collect()))?;
    let encoded = Zeroizing::new(cbor::encode(&Value::Map(next))?);
    object::decode(ObjectType::VaultItem, &encoded)?;
    Ok((encoded, u64::try_from(version).map_err(|_| Code::Internal)?))
}
