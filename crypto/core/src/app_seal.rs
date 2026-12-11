//! The app seal (crypto objects spec, rule 302): an inner layer a host puts under a folder key, inside the ordinary envelope, so that one app's
//! stored data opens only for that app and only while that folder key exists. A header of canonical CBOR (`v`, `type`, `app`, `kid`, `r`), then
//! the payload framed and encrypted exactly as an envelope's (rules 37 to 39), under a payload key from the folder key, the app, the key id, a
//! fresh `r` and the outer envelope's context.

use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::cbor::{self, Map, Value, Window};
use crate::envelope::{open_payload, seal_payload};
use crate::error::{Code, Result};
use crate::hash::{self, Tag};
use crate::object::{self, payload_framing_valid};
use crate::random::Random;
use crate::secret::Secret;

/// The length of a folder key.
pub const KEY_LEN: usize = 32;
/// The length of a folder key's id.
pub const KID_LEN: usize = 16;
/// The length of the header's `r`.
pub const R_LEN: usize = 32;
/// The most characters of an app id (rule 302).
pub const APP_MAX: usize = 64;
/// The most bytes of a header (rule 302).
pub const HEADER_LIMIT: usize = 256;

/// The app id, as rule 302 takes it: 1 to 64 characters.
fn check_app(app: &str) -> Result<()> {
    if (1..=APP_MAX).contains(&app.chars().count()) { Ok(()) } else { Err(Code::InvalidObject) }
}

/// The arguments both calls check first, in the order of their codes: the outer context as rule 35 writes one, the folder key's length, the key
/// id's length and the app id. Gives the folder key and the context's canonical CBOR.
fn arguments(fk: &[u8], app: &str, kid: &[u8], ctx: &Map) -> Result<(Secret<KEY_LEN>, Vec<u8>)> {
    let ctx = Value::Map(ctx.clone());
    object::check_context(Some(&ctx))?;
    let key = Secret::copy_from(fk).map_err(|_| Code::InvalidKey)?;
    if kid.len() != KID_LEN {
        return Err(Code::InvalidObject);
    }
    check_app(app)?;
    Ok((key, cbor::encode(&ctx)?))
}

/// The payload key: `HKDF(fk, T("sylo/v1/app-seal", app, kid, r, ctx))`, where `ctx` is the canonical CBOR of the outer envelope's context. The
/// app, the key id, `r` and the context all bind the key, so a payload moved to another app, folder key, header or record opens nowhere.
fn payload_key(fk: &Secret<KEY_LEN>, app: &str, kid: &[u8], r: &[u8], ctx: &[u8]) -> Result<Secret<32>> {
    let info = hash::tagged(Tag::AppSeal, &[Value::text(app), Value::bytes(kid), Value::bytes(r), Value::bytes(ctx)])?;
    hash::hkdf(fk.expose(), &info)
}

/// Seals `plaintext` under the folder key `fk` of `app`, whose key id is `kid`, for an envelope with the context `ctx` (rule 302). `r` is 32
/// bytes drawn from `random` here, one draw for each call: no caller passes it, so no payload key is made twice.
///
/// # Errors
/// In this order: [`Code::InvalidObject`] for a `ctx` that breaks rule 35; [`Code::InvalidKey`] for an `fk` that isn't 32 bytes;
/// [`Code::InvalidObject`] for a `kid` that isn't 16 bytes or an `app` that isn't 1 to 64 characters; [`Code::Internal`] if `random` fails;
/// [`Code::TooLarge`] for a header past 256 bytes.
pub fn app_seal(fk: &[u8], app: &str, kid: &[u8], ctx: &Map, plaintext: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
    let mut r = Secret::<R_LEN>::zeroed();
    let arguments = arguments(fk, app, kid, ctx)?;
    random.fill(r.expose_mut())?;
    seal_inner(&arguments.0, app, kid, &arguments.1, plaintext, r.expose())
}

/// [`app_seal`] with `r` given, as the vectors give it. Tests only (rule 17).
///
/// # Errors
/// As [`app_seal`]; [`Code::Internal`] for an `r` that isn't 32 bytes.
#[cfg(any(test, feature = "test-inputs"))]
pub fn app_seal_with(fk: &[u8], app: &str, kid: &[u8], ctx: &Map, plaintext: &[u8], r: &[u8]) -> Result<Vec<u8>> {
    let (key, ctx) = arguments(fk, app, kid, ctx)?;
    let r = Secret::<R_LEN>::copy_from(r)?;
    seal_inner(&key, app, kid, &ctx, plaintext, r.expose())
}

fn seal_inner(fk: &Secret<KEY_LEN>, app: &str, kid: &[u8], ctx: &[u8], plaintext: &[u8], r: &[u8]) -> Result<Vec<u8>> {
    let header = cbor::encode(&Value::Map(header_of(app, kid, r)?))?;
    if header.len() > HEADER_LIMIT {
        return Err(Code::TooLarge);
    }
    let payload = seal_payload(&payload_key(fk, app, kid, r, ctx)?, plaintext)?;
    let mut sealed = header;
    sealed.extend_from_slice(&payload);
    Ok(sealed)
}

fn header_of(app: &str, kid: &[u8], r: &[u8]) -> Result<Map> {
    Map::new()
        .with("v", Value::Int(1))?
        .with("type", Value::text("app-seal"))?
        .with("app", Value::text(app))?
        .with("kid", Value::bytes(kid))?
        .with("r", Value::bytes(r))
}

/// A header's members once rule 302's checks of their form have passed.
struct Header<'a> {
    kid: &'a [u8],
    r: &'a [u8],
    app: &'a str,
}

/// Reads the header at the start of `sealed` as rule 302 says, up to the members: at most 256 bytes read (`too_large`), one canonical map
/// (`malformed`, `non_canonical`), `v` of 1 (`unsupported_version`) and `type` of `app-seal` (`wrong_type`). Gives the map and its length.
fn read(sealed: &[u8]) -> Result<(Map, usize)> {
    let (value, used, canonical) =
        cbor::decode_prefix(sealed, sealed.len().min(HEADER_LIMIT), if sealed.len() > HEADER_LIMIT { Window::Cut } else { Window::Whole })?;
    let mut value = value;
    let Value::Map(inner) = &mut value else {
        return Err(Code::Malformed);
    };
    let map = core::mem::take(inner);
    if !canonical {
        return Err(Code::NonCanonical);
    }
    if map.get("v").and_then(Value::as_int) != Some(1) {
        return Err(Code::UnsupportedVersion);
    }
    if map.get("type").and_then(Value::as_text) != Some("app-seal") {
        return Err(Code::WrongType);
    }
    Ok((map, used))
}

impl<'a> Header<'a> {
    fn of(map: &'a Map) -> Result<Self> {
        let app = map.get("app").and_then(Value::as_text).ok_or(Code::InvalidObject)?;
        let kid = map.get("kid").and_then(Value::as_bytes).filter(|kid| kid.len() == KID_LEN).ok_or(Code::InvalidObject)?;
        let r = map.get("r").and_then(Value::as_bytes).filter(|r| r.len() == R_LEN).ok_or(Code::InvalidObject)?;
        check_app(app)?;
        if map.len() != 5 {
            return Err(Code::InvalidObject);
        }
        Ok(Self { kid, r, app })
    }
}

/// Opens `sealed` as `app`'s data under the folder key `fk` whose key id is `kid`, for an envelope with the context `ctx` (rule 302). Every field
/// of the header is checked before anything is decrypted, and a header that names another app or key id than the arguments is refused without
/// trying them.
///
/// # Errors
/// The arguments as [`app_seal`] checks them; then the header's codes, in the order of rule 302: [`Code::TooLarge`], [`Code::Malformed`],
/// [`Code::NonCanonical`], [`Code::UnsupportedVersion`], [`Code::WrongType`], [`Code::InvalidObject`]; then [`Code::WrongItem`] for another app,
/// [`Code::KeyMismatch`] for another key id, and [`Code::OpenFailed`] for a chunk that doesn't open.
pub fn app_open(fk: &[u8], app: &str, kid: &[u8], ctx: &Map, sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    let (key, ctx) = arguments(fk, app, kid, ctx)?;
    let (map, used) = read(sealed)?;
    let header = Header::of(&map)?;
    let payload = sealed.get(used..).ok_or(Code::Internal)?;
    if !payload_framing_valid(payload.len()) {
        return Err(Code::InvalidObject);
    }
    if header.app != app {
        return Err(Code::WrongItem);
    }
    if header.kid != kid {
        return Err(Code::KeyMismatch);
    }
    open_payload(&payload_key(&key, header.app, header.kid, header.r, &ctx)?, payload)
}
