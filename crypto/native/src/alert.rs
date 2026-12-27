//! A phone's notification extension opening a chat's alert (crypto objects spec, rule 382) with what the app sealed to its key
//! (`sylo_crypto_core::alert_keys`), as `notice` opens a sealed notice: the extension asks its Secure Enclave key about the blinded point
//! [`request`] gives, and [`Opener::open`] opens the item with that answer and the alert with the item, in one step. So the alert secret never
//! leaves this crate and nothing of it reaches the extension's Swift. The opener is used once.

use sylo_crypto_core::alert_keys::{self, Shown};
use sylo_crypto_core::es256::PUBLIC_LEN;
use sylo_crypto_core::json::{self, Json};
use sylo_crypto_core::vault::Blind;
use sylo_crypto_core::{Code, b64u};
use zeroize::Zeroizing;

use crate::Os;

/// What opening an alert needs between asking the extension's key and its answer: the item, and the random value its point was blinded with.
/// `Debug` shows nothing of either.
pub struct Opener {
    blind: Blind,
    sealed: Vec<u8>,
}

impl core::fmt::Debug for Opener {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Opener").finish_non_exhaustive()
    }
}

/// The point to ask the extension's key about for the sealed item `sealed`, freshly blinded with the operating system's randomness, and the
/// [`Opener`] that takes the key's answer.
///
/// # Errors
/// [`Code::InvalidObject`] for bytes that aren't a sealed item; [`Code::Internal`] if the generator fails.
pub fn request(sealed: &[u8]) -> Result<(Opener, [u8; PUBLIC_LEN]), Code> {
    let (blind, point) = alert_keys::request(sealed, &mut Os)?;
    Ok((Opener { blind, sealed: sealed.to_vec() }, point))
}

/// What a phone draws and keeps of an alert, as JSON: `name`, `words`, `from` and `id` in base64url, `chat` and `at`, exactly these for a direct
/// chat's alert, as the extension's Swift has always read them. A group's (crypto objects spec, rule 388) also has `own`, whether `name` is one
/// the member gave themselves, which the phone marks as their own word, and `group`, the group's name; its `name` is null for a member whose own
/// name the phone hasn't got. An extension from before groups refuses those, and shows the fixed words.
fn written(shown: &Shown) -> Result<Zeroizing<Vec<u8>>, Code> {
    let said = &shown.said;
    let text = |text: &str| Json::Text(text.into());
    let mut members = vec![("name", shown.name.as_deref().map_or(Json::Null, text))];
    if let Some(group) = &shown.group {
        members.extend([("own", Json::Bool(shown.own)), ("group", text(group))]);
    }
    members.extend([
        ("words", text(&said.words)),
        ("from", Json::Text(b64u::encode(&said.from))),
        ("chat", text(&said.chat)),
        ("id", Json::Text(b64u::encode(&said.id))),
        ("at", Json::Int(i64::try_from(said.at).map_err(|_| Code::Internal)?)),
    ]);
    Ok(Zeroizing::new(json::write(&Json::Object(members.into_iter().map(|(name, value)| (name.into(), value)).collect()))))
}

impl Opener {
    /// The alert `alert`, opened at `now` (ms since the epoch) with the item, which the extension key's answer `shared` opens: what it says
    /// and its sender's name, as JSON. Used once, whatever comes of it.
    ///
    /// # Errors
    /// As `alert_keys::open` for the item, then as `alert::open` for the alert.
    pub fn open(self, shared: &[u8], alert: &[u8], now: u64) -> Result<Zeroizing<Vec<u8>>, Code> {
        written(&alert_keys::open(&self.blind, &self.sealed, shared)?.open_alert(alert, now)?)
    }
}
