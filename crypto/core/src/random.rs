//! Randomness: the core has no source of its own (it can't reach the operating system), so the platform bindings hand one in. Every random
//! value the specs make comes from the operating system's generator (crypto objects spec, rule 17).

use core::convert::Infallible;

use hpke::rand_core::{TryCryptoRng, TryRng};

use crate::error::{Code, Result};
use crate::secret::Secret;

/// The operating system's random generator, as a binding reaches it: `crypto.getRandomValues` in WebAssembly, the platform's API natively.
pub trait Random {
    /// Fills `out` with random bytes.
    ///
    /// # Errors
    /// [`Code::Internal`] if the source fails; the operation that asked fails with it, and nothing it made is kept.
    fn fill(&mut self, out: &mut [u8]) -> Result<()>;
}

/// `N` random bytes drawn ahead of a library call that takes an infallible generator (HPKE's ephemeral key, ECDSA's hedging), so a failing
/// source fails before the call rather than inside it. Asking for more than `N` bytes is recorded rather than served, and [`Drawn::finish`]
/// then fails, so the caller discards whatever the library made from the zeros it got instead.
pub(crate) struct Drawn<const N: usize> {
    bytes: Secret<N>,
    used: usize,
    overdrawn: bool,
}

impl<const N: usize> Drawn<N> {
    /// `N` bytes from `random`.
    pub(crate) fn from(random: &mut dyn Random) -> Result<Self> {
        let mut bytes = Secret::zeroed();
        random.fill(bytes.expose_mut())?;
        Ok(Self { bytes, used: 0, overdrawn: false })
    }

    /// The bytes given; how vectors pin HPKE's ephemeral key through `ikm_e`. Tests only (rule 17).
    #[cfg(any(test, feature = "test-inputs"))]
    pub(crate) fn given(bytes: Secret<N>) -> Self {
        Self { bytes, used: 0, overdrawn: false }
    }

    /// Whether the library took exactly what was drawn.
    pub(crate) fn finish(self) -> Result<()> {
        if self.overdrawn || self.used != N { Err(Code::Internal) } else { Ok(()) }
    }
}

impl<const N: usize> TryRng for Drawn<N> {
    type Error = Infallible;

    fn try_next_u32(&mut self) -> core::result::Result<u32, Infallible> {
        let mut out = [0u8; 4];
        self.try_fill_bytes(&mut out)?;
        Ok(u32::from_le_bytes(out))
    }

    fn try_next_u64(&mut self) -> core::result::Result<u64, Infallible> {
        let mut out = [0u8; 8];
        self.try_fill_bytes(&mut out)?;
        Ok(u64::from_le_bytes(out))
    }

    fn try_fill_bytes(&mut self, dst: &mut [u8]) -> core::result::Result<(), Infallible> {
        let end = self.used.checked_add(dst.len());
        if let Some((end, bytes)) = end.and_then(|end| self.bytes.expose().get(self.used..end).map(|bytes| (end, bytes))) {
            dst.copy_from_slice(bytes);
            self.used = end;
        } else {
            dst.fill(0);
            self.overdrawn = true;
        }
        Ok(())
    }
}

impl<const N: usize> TryCryptoRng for Drawn<N> {}

impl<const N: usize> core::fmt::Debug for Drawn<N> {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "Drawn<{N}>(..)")
    }
}

#[cfg(test)]
mod tests {
    use hpke::rand_core::TryRng as _;

    use super::Drawn;
    use crate::error::Code;
    use crate::secret::Secret;

    fn drawn() -> Drawn<8> {
        Drawn::given(Secret::copy_from(&[1, 2, 3, 4, 5, 6, 7, 8]).unwrap())
    }

    #[test]
    fn drawn_bytes_are_served_once_and_finish_holds_the_library_to_exactly_what_was_drawn() {
        let mut exact = drawn();
        let mut out = [0u8; 8];
        exact.try_fill_bytes(&mut out).unwrap();
        assert_eq!(out, [1, 2, 3, 4, 5, 6, 7, 8]);
        assert_eq!(exact.finish(), Ok(()));

        let mut short = drawn();
        short.try_fill_bytes(&mut [0u8; 7]).unwrap();
        assert_eq!(short.finish(), Err(Code::Internal));

        let mut over = drawn();
        over.try_fill_bytes(&mut [0u8; 8]).unwrap();
        let mut more = [9u8; 1];
        over.try_fill_bytes(&mut more).unwrap();
        assert_eq!(more, [0], "an overdraw is served zeros, never bytes served before");
        assert_eq!(over.finish(), Err(Code::Internal));

        let mut too_big = drawn();
        too_big.try_fill_bytes(&mut [0u8; 9]).unwrap();
        assert_eq!(too_big.finish(), Err(Code::Internal));
        assert_eq!(drawn().finish(), Err(Code::Internal));
    }
}
