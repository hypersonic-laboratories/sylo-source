//! A phone's notification extension opening a sealed notice (backend API spec, rule 109) with its notice keys (`sylo_crypto_core::notice_keys`):
//! the extension reads the item from the keychain group it shares with the app alone, asks its Secure Enclave key about the blinded point
//! [`request`] gives, and [`Opener::open`] opens the item with that answer and the notice with the item, in one step, so the notice keys never
//! leave this crate and nothing of them reaches the extension's Swift. No instance, no handle and no tape: the extension runs this alone,
//! for one notice, and the opener is used once.

use sylo_crypto_core::Code;
use sylo_crypto_core::es256::PUBLIC_LEN;
use sylo_crypto_core::notice_keys;
use sylo_crypto_core::vault::Blind;
use zeroize::Zeroizing;

use crate::Os;

/// What opening a notice needs between asking the extension's key and its answer: the item, and the random value its point was blinded
/// with. `Debug` shows nothing of either.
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
    let (blind, point) = notice_keys::request(sealed, &mut Os)?;
    Ok((Opener { blind, sealed: sealed.to_vec() }, point))
}

impl Opener {
    /// The notice `envelope` sent with the id `id`, opened at `now` (ms since the epoch) with the item, which the extension key's answer
    /// `shared` opens: the notice's padded JSON. Used once, whatever comes of it.
    ///
    /// # Errors
    /// As `notice_keys::open` for the item, then as `NoticeKeys::open_notice` for the notice.
    pub fn open(self, shared: &[u8], id: &str, envelope: &[u8], now: u64) -> Result<Zeroizing<Vec<u8>>, Code> {
        let keys = notice_keys::open(&self.blind, &self.sealed, shared)?;
        keys.open_notice(id, envelope, now)
    }
}
