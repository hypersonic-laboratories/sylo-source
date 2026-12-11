//! Secret bytes of a fixed length: the storage under every key type.

use alloc::boxed::Box;
use core::fmt;

use zeroize::{Zeroize, ZeroizeOnDrop};

use crate::error::{Code, Result};

/// `N` secret bytes on the heap, allocated once at their final size, so moving a secret copies the pointer and never the bytes.
/// Wiped when dropped. Deliberately not `Clone`, `Copy`, `PartialEq`, `Default`, `Hash`, `Display`, `Deref` or `AsRef`; `Debug` shows only the length.
pub struct Secret<const N: usize>(Box<[u8; N]>);

impl<const N: usize> Secret<N> {
    /// `N` zero bytes, to be filled in place through [`Secret::expose_mut`], so the secret itself never sits on the stack.
    pub fn zeroed() -> Self {
        Self(Box::new([0; N]))
    }

    /// The secret bytes. Every read of a secret goes through here or [`Secret::expose_mut`], so a review can find them all. A slice, not
    /// `&[u8; N]`: an array is `Copy`, so `*secret.expose()` would copy the secret onto the stack, where nothing wipes it.
    pub fn expose(&self) -> &[u8] {
        self.0.as_slice()
    }

    /// The secret bytes, to fill or change in place. A slice for the same reason as [`Secret::expose`].
    pub fn expose_mut(&mut self) -> &mut [u8] {
        self.0.as_mut_slice()
    }

    /// A secret holding a copy of `bytes`, which must be `N` long. The caller still owns, and wipes, the bytes it copied from.
    ///
    /// # Errors
    /// [`Code::Internal`] if `bytes` isn't `N` bytes long.
    pub fn copy_from(bytes: &[u8]) -> Result<Self> {
        let mut secret = Self::zeroed();
        if bytes.len() != N {
            return Err(Code::Internal);
        }
        secret.expose_mut().copy_from_slice(bytes);
        Ok(secret)
    }
}

impl<const N: usize> Zeroize for Secret<N> {
    fn zeroize(&mut self) {
        self.0.zeroize();
    }
}

impl<const N: usize> Drop for Secret<N> {
    fn drop(&mut self) {
        self.zeroize();
    }
}

impl<const N: usize> ZeroizeOnDrop for Secret<N> {}

impl<const N: usize> fmt::Debug for Secret<N> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Secret<{N}>(..)")
    }
}

#[cfg(test)]
mod tests {
    use alloc::boxed::Box;
    use alloc::format;

    use zeroize::Zeroize;

    use super::Secret;

    #[test]
    fn debug_shows_only_the_length() {
        let mut secret = Secret::<4>::zeroed();
        secret.expose_mut().fill(0xa5);
        assert_eq!(format!("{secret:?}"), "Secret<4>(..)");
    }

    #[test]
    fn zeroize_wipes_every_byte() {
        let mut secret = Secret::<32>::zeroed();
        secret.expose_mut().fill(0xa5);
        secret.zeroize();
        assert_eq!(secret.expose(), [0; 32].as_slice());
    }

    #[test]
    fn moving_a_secret_leaves_its_bytes_where_they_are() {
        let secret = Secret::<32>::zeroed();
        let before = secret.expose().as_ptr();
        let moved = Box::new(secret);
        assert!(core::ptr::eq(moved.expose().as_ptr(), before));
    }

    // Compiles only while `Secret` implements none of these traits: each one it gained would add a second impl of `Probe` that applies,
    // and the call at the end could no longer infer which one it means. `Deref` and `AsRef` would let a read skip `expose`.
    #[test]
    fn cannot_be_copied_compared_hashed_displayed_or_read_around_expose() {
        trait Probe<Marker> {
            fn probe() {}
        }
        impl<T> Probe<()> for T {}
        impl<T: Clone> Probe<u8> for T {}
        impl<T: Copy> Probe<u16> for T {}
        impl<T: PartialEq> Probe<u32> for T {}
        impl<T: Default> Probe<u64> for T {}
        impl<T: core::hash::Hash> Probe<u128> for T {}
        impl<T: core::fmt::Display> Probe<i8> for T {}
        impl<T: core::ops::Deref> Probe<i16> for T {}
        impl<T: AsRef<[u8]>> Probe<i32> for T {}
        impl<T: AsRef<[u8; 32]>> Probe<i64> for T {}
        <Secret<32> as Probe<_>>::probe();
    }
}
