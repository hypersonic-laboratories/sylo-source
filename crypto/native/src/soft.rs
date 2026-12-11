//! A platform key kept in software, for a computer with no secure hardware for it (crypto objects spec, rule 244): Linux, and a development
//! build of the desktop app with no entitlement for the Mac's key store. The desktop app makes, keeps and uses these where a phone's key module
//! asks the Secure Enclave or `StrongBox`: P-256 keys drawn from the operating system's generator, a background or presence key's DER signature
//! of a message hashed once with SHA-256, and a vault key's ECDH answer, all as the hardware gives them, so the core takes them back the same
//! way. Which file holds a key, and who may read it, is the app's; the scalar is wiped whenever a key is dropped.

use sylo_crypto_core::Code;
use sylo_crypto_core::es256::{PUBLIC_LEN, PrivateKey, SCALAR_LEN, SIGNATURE_LEN};
use zeroize::Zeroizing;

use super::Os;

/// One P-256 key kept in software: its scalar, wiped on drop.
#[derive(Debug)]
pub struct SoftKey(PrivateKey);

impl SoftKey {
    /// A new key from the operating system's generator.
    ///
    /// # Errors
    /// [`Code::Internal`] if the generator fails.
    pub fn generate() -> Result<Self, Code> {
        PrivateKey::generate(&mut Os).map(Self)
    }

    /// The key whose scalar is `bytes`, as [`SoftKey::scalar`] gave it.
    ///
    /// # Errors
    /// [`Code::InvalidKey`] for anything but 32 bytes holding a scalar from 1 to n - 1.
    pub fn from_scalar(bytes: &[u8]) -> Result<Self, Code> {
        PrivateKey::from_bytes(bytes).map(Self)
    }

    /// The scalar, big-endian, for the app to keep in the key's own file.
    pub fn scalar(&self) -> Zeroizing<[u8; SCALAR_LEN]> {
        let mut out = Zeroizing::new([0u8; SCALAR_LEN]);
        out.copy_from_slice(self.0.expose());
        out
    }

    /// The public key, uncompressed: `0x04`, x and y.
    ///
    /// # Errors
    /// [`Code::Internal`] only on a library bug.
    pub fn public(&self) -> Result<[u8; PUBLIC_LEN], Code> {
        self.0.public()
    }

    /// The DER signature (X9.62's `ECDSA-Sig-Value`) of `message` hashed once with SHA-256, with a nonce hedged with the generator's randomness:
    /// what a platform's hardware key gives for the same message.
    ///
    /// # Errors
    /// [`Code::Internal`] if the generator or the library fails.
    pub fn sign(&self, message: &[u8]) -> Result<Vec<u8>, Code> {
        let raw = self.0.sign(message, &mut Os)?;
        Ok(der(&raw))
    }

    /// ECDH with this key as a vault key: the x-coordinate of its scalar times `point`, a valid uncompressed P-256 public key.
    ///
    /// # Errors
    /// [`Code::InvalidKey`] for a point that isn't one.
    pub fn agree(&self, point: &[u8]) -> Result<Zeroizing<[u8; SCALAR_LEN]>, Code> {
        let shared = self.0.agree(point)?;
        let mut out = Zeroizing::new([0u8; SCALAR_LEN]);
        out.copy_from_slice(shared.expose());
        Ok(out)
    }
}

/// The SHA-256 of `message`: what a platform whose key signs a digest (Windows' CNG) is given to sign, as ES256 hashes once (rule 15).
pub fn digest(message: &[u8]) -> [u8; 32] {
    sylo_crypto_core::hash::sha256(message)
}

/// A raw signature, r then s (IEEE P1363, as Windows' CNG gives one), as DER, what the core takes back from a platform.
///
/// # Errors
/// [`Code::BadSignature`] for anything but 64 bytes.
pub fn der_signature(raw: &[u8]) -> Result<Vec<u8>, Code> {
    let raw: &[u8; SIGNATURE_LEN] = raw.try_into().map_err(|_| Code::BadSignature)?;
    Ok(der(raw))
}

/// Whether `signature`, DER, is a valid ES256 signature of `message` under `public` (rule 15), its s made low first as the core makes it:
/// for a platform's own checks of a key it just made, and for tests.
pub fn verifies(public: &[u8], message: &[u8], signature: &[u8]) -> bool {
    sylo_crypto_core::es256::from_der(signature).is_ok_and(|raw| sylo_crypto_core::es256::verify(public, message, &raw))
}

/// r and s as one DER SEQUENCE of two minimal, positive INTEGERs.
fn der(raw: &[u8; SIGNATURE_LEN]) -> Vec<u8> {
    let (r, s) = raw.split_at(SIGNATURE_LEN / 2);
    let (r, s) = (integer(r), integer(s));
    // A P-256 signature's SEQUENCE is at most 70 bytes, so its length always takes the short form.
    let mut out = Vec::with_capacity(r.len().saturating_add(s.len()).saturating_add(2));
    out.push(0x30);
    out.push(u8::try_from(r.len().saturating_add(s.len())).unwrap_or(u8::MAX));
    out.extend_from_slice(&r);
    out.extend_from_slice(&s);
    out
}

fn integer(value: &[u8]) -> Vec<u8> {
    let start = value.iter().position(|byte| *byte != 0).unwrap_or(value.len().saturating_sub(1));
    let digits = value.get(start..).unwrap_or_default();
    let pad = digits.first().is_some_and(|first| first & 0x80 != 0);
    let mut out = Vec::with_capacity(digits.len().saturating_add(3));
    out.push(0x02);
    out.push(u8::try_from(digits.len().saturating_add(usize::from(pad))).unwrap_or(u8::MAX));
    if pad {
        out.push(0);
    }
    out.extend_from_slice(digits);
    out
}

#[cfg(test)]
mod tests {
    use sylo_crypto_core::es256;

    use super::{SoftKey, der, der_signature, digest, verifies};

    #[test]
    fn a_software_keys_signature_is_der_the_core_takes_back_and_verifies() {
        let key = SoftKey::generate().unwrap();
        let public = key.public().unwrap();
        for message in [&b""[..], b"sylo", &[7; 1000]] {
            let signature = key.sign(message).unwrap();
            let raw = es256::from_der(&signature).unwrap();
            assert!(es256::verify(&public, message, &raw));
        }
        assert_ne!(key.sign(b"sylo").unwrap(), key.sign(b"sylo").unwrap(), "a nonce hedged with fresh randomness");
    }

    #[test]
    fn a_kept_scalar_gives_the_same_key_back_and_nothing_else_reads_as_one() {
        let key = SoftKey::generate().unwrap();
        let again = SoftKey::from_scalar(key.scalar().as_slice()).unwrap();
        assert_eq!(again.public().unwrap(), key.public().unwrap());
        assert!(SoftKey::from_scalar(&[0; 32]).is_err());
        assert!(SoftKey::from_scalar(&[0xff; 32]).is_err());
        assert!(SoftKey::from_scalar(&[1; 31]).is_err());
        assert_ne!(SoftKey::generate().unwrap().public().unwrap(), key.public().unwrap());
    }

    #[test]
    fn two_keys_agree_on_one_x_coordinate() {
        let (a, b) = (SoftKey::generate().unwrap(), SoftKey::generate().unwrap());
        assert_eq!(*a.agree(&b.public().unwrap()).unwrap(), *b.agree(&a.public().unwrap()).unwrap());
        assert!(a.agree(&[4; 65]).is_err());
    }

    #[test]
    fn a_raw_signature_of_the_digest_reads_as_der_and_verifies() {
        let key = SoftKey::generate().unwrap();
        let signature = key.sign(b"sylo").unwrap();
        assert!(verifies(&key.public().unwrap(), b"sylo", &signature));
        assert!(!verifies(&key.public().unwrap(), b"other", &signature));
        let raw = es256::from_der(&signature).unwrap();
        assert_eq!(der_signature(&raw).unwrap(), der(&raw));
        assert!(der_signature(&raw[..63]).is_err());
        assert_eq!(digest(b"abc")[..4], [0xba, 0x78, 0x16, 0xbf]);
    }

    #[test]
    fn der_writes_minimal_positive_integers() {
        let mut raw = [0u8; 64];
        raw[31] = 1;
        raw[32] = 0x80;
        assert_eq!(der(&raw)[..5], [0x30, 0x26, 0x02, 0x01, 0x01]);
        assert_eq!(der(&raw)[5..8], [0x02, 0x21, 0x00]);
        assert_eq!(der(&raw).len(), 2 + 3 + 35);
    }
}
