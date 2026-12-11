//! Windows' keys: P-256 keys in the TPM, through CNG's Microsoft Platform Crypto Provider, named `Sylo/<identifier>/<alias>` for this user,
//! made without the flag that would let them be exported, so a key's private half never leaves the TPM. A presence key signs only after
//! Windows Hello (face, fingerprint or PIN) passes in the system's own dialog over the window, with the page's words; the key itself doesn't
//! ask for Hello, so every presence key is a `passcode` key (crypto objects spec, rule 31) and none is made until Hello is set up. Its role
//! stays `passcode` in every entry and approval; with the key in the TPM and Hello set up, the check itself is of the presence class
//! `passkey` (rule 250), which only this computer knows (the store's `user_verified`) and which never stands behind a card or a lease. Blobs are
//! sealed with DPAPI for this user and kept in files in the app's local (not roaming) data folder, so they never reach OneDrive or another
//! PC. A PC without a usable TPM keeps the same keys in the Microsoft Software Key Storage Provider, non-exportable and protected by DPAPI
//! at rest, and its device is marked `soft`.
//!
//! The vault key answers ECDH through `NCryptSecretAgreement` and the raw-secret KDF, whose little-endian x-coordinate is turned to the
//! big-endian one the core expects. Where the TPM's provider refuses the raw secret, the vault key alone is made in the software provider
//! instead (checked when it is made), and the signing keys stay in the TPM.
//!
//! A key's purpose and provider are kept beside it (`<alias>.meta`), so a presence key never signs without Hello and a vault key never signs.
//! Any program running as the person could use these keys too (the TPM ties them to the user, not to this app), but never copy them.
//!
//! Every call below is the `windows` crate's binding of the Win32 or WinRT function of that name (ncrypt.h, dpapi.h, the
//! UserConsentVerifierInterop.h interop), with the arguments their declarations take.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use windows::Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability};
use windows::Win32::Foundation::{HLOCAL, HWND, LocalFree};
use windows::Win32::Security::Cryptography::{
    BCRYPT_ECCPUBLIC_BLOB, BCRYPT_ECDH_PUBLIC_P256_MAGIC, BCRYPT_KDF_RAW_SECRET, CERT_KEY_SPEC, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
    CryptProtectData, CryptUnprotectData, MS_KEY_STORAGE_PROVIDER, MS_PLATFORM_CRYPTO_PROVIDER, NCRYPT_ECDH_P256_ALGORITHM, NCRYPT_ECDSA_P256_ALGORITHM,
    NCRYPT_EXPORT_POLICY_PROPERTY, NCRYPT_FLAGS, NCRYPT_HANDLE, NCRYPT_KEY_HANDLE, NCRYPT_OVERWRITE_KEY_FLAG, NCRYPT_PROV_HANDLE, NCRYPT_SECRET_HANDLE,
    NCRYPT_SILENT_FLAG, NCryptCreatePersistedKey, NCryptDeleteKey, NCryptDeriveKey, NCryptEnumKeys, NCryptExportKey, NCryptFinalizeKey, NCryptFreeBuffer,
    NCryptFreeObject, NCryptImportKey, NCryptIsAlgSupported, NCryptKeyName, NCryptOpenKey, NCryptOpenStorageProvider, NCryptSecretAgreement, NCryptSetProperty,
    NCryptSignHash,
};
use windows::Win32::System::WinRT::{IUserConsentVerifierInterop, RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize};
use windows::core::{HSTRING, PCWSTR};
use windows_future::IAsyncOperation;
use zeroize::Zeroizing;

use super::{Biometrics, Checked, Level, Made, Purpose, Refusal, Store, files, is_name};

// winerror.h's NTE_BAD_KEYSET (no key of that name) and NTE_NO_MORE_ITEMS (an enumeration's end), as the HRESULTs CNG gives.
const NTE_BAD_KEYSET: i32 = 0x8009_0016_u32 as i32;
const NTE_NO_MORE_ITEMS: i32 = 0x8009_002A_u32 as i32;
/// A key's meta file: its magic, its purpose's code and its provider's (1 the TPM's, 2 the software one's).
const META_MAGIC: &[u8; 8] = b"sylomet1";
const META_LEN: usize = 10;

/// Where a key lives.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Provider {
    Platform,
    Software,
}

impl Provider {
    const fn name(self) -> PCWSTR {
        match self {
            Self::Platform => MS_PLATFORM_CRYPTO_PROVIDER,
            Self::Software => MS_KEY_STORAGE_PROVIDER,
        }
    }

    const fn code(self) -> u8 {
        match self {
            Self::Platform => 1,
            Self::Software => 2,
        }
    }

    const fn from_code(code: u8) -> Option<Self> {
        match code {
            1 => Some(Self::Platform),
            2 => Some(Self::Software),
            _ => None,
        }
    }
}

fn failed(step: &str, error: &windows::core::Error) -> Refusal {
    Refusal::failed(format!("{step}:{:#010x}", error.code().0))
}

/// A provider's handle, freed when dropped.
struct ProviderHandle(NCRYPT_PROV_HANDLE);

impl Drop for ProviderHandle {
    fn drop(&mut self) {
        // SAFETY: a handle NCryptOpenStorageProvider gave, freed once.
        let _ = unsafe { NCryptFreeObject(NCRYPT_HANDLE(self.0.0)) };
    }
}

/// A key's handle, freed when dropped unless the key was deleted (which frees it).
struct KeyHandle(NCRYPT_KEY_HANDLE);

impl Drop for KeyHandle {
    fn drop(&mut self) {
        // SAFETY: a handle NCryptCreatePersistedKey, NCryptOpenKey or NCryptImportKey gave, freed once.
        let _ = unsafe { NCryptFreeObject(NCRYPT_HANDLE(self.0.0)) };
    }
}

fn open_provider(provider: Provider) -> Result<ProviderHandle, Refusal> {
    let mut handle = NCRYPT_PROV_HANDLE::default();
    // SAFETY: a place for the handle and the provider's name, a constant wide string.
    unsafe { NCryptOpenStorageProvider(&mut handle, provider.name(), 0) }.map_err(|error| failed("provider", &error))?;
    Ok(ProviderHandle(handle))
}

/// Deletes an open key from its provider. CNG frees the handle with the key, and leaves it open when the delete fails, for the wrapper to
/// free. No flag: the TPM's provider refuses `NCRYPT_SILENT_FLAG` here (`NTE_BAD_FLAGS`, the key kept), and no key here has a UI to show.
fn delete_key(key: KeyHandle) -> Result<(), Refusal> {
    // SAFETY: a live key, deleted once.
    match unsafe { NCryptDeleteKey(key.0, 0) } {
        Ok(()) => {
            std::mem::forget(key);
            Ok(())
        }
        Err(error) => Err(failed("delete", &error)),
    }
}

/// The names of this user's keys in a provider.
fn names(provider: &ProviderHandle) -> Vec<String> {
    let mut names = Vec::new();
    let mut state: *mut c_void = std::ptr::null_mut();
    loop {
        let mut name: *mut NCryptKeyName = std::ptr::null_mut();
        // SAFETY: a live provider, no scope, a place for the next name and the enumeration's state, which CNG keeps between calls.
        let listed = unsafe { NCryptEnumKeys(provider.0, PCWSTR::null(), &mut name, &mut state, NCRYPT_SILENT_FLAG) };
        match listed {
            Ok(()) if !name.is_null() => {
                // SAFETY: the key name CNG gave, read once and freed with NCryptFreeBuffer.
                unsafe {
                    if let Ok(text) = (*name).pszName.to_string() {
                        names.push(text);
                    }
                    let _ = NCryptFreeBuffer(name.cast());
                }
            }
            Err(error) if error.code().0 == NTE_NO_MORE_ITEMS => break,
            _ => break,
        }
    }
    if !state.is_null() {
        // SAFETY: the enumeration's state, freed once.
        let _ = unsafe { NCryptFreeBuffer(state) };
    }
    names
}

/// Whether this PC's TPM can hold keys: its provider opens.
fn tpm() -> bool {
    open_provider(Provider::Platform).is_ok()
}

/// Whether this user's signing keys would be made in the TPM here: its provider opens and takes P-256, which a TPM 1.2 doesn't, and which is
/// the difference between a device a home can be (crypto objects spec, rule 265) and a `soft` one. No flag: the TPM's provider refuses
/// `NCRYPT_SILENT_FLAG` here (`NTE_BAD_FLAGS`), and only asking whether it takes an algorithm has no UI to show.
pub fn hardware_keys() -> bool {
    open_provider(Provider::Platform).is_ok_and(|handle| {
        // SAFETY: a live provider and the algorithm's name, a constant wide string; nothing is made.
        unsafe { NCryptIsAlgSupported(handle.0, NCRYPT_ECDSA_P256_ALGORITHM, 0) }.is_ok()
    })
}

/// The 65-byte uncompressed point of a key's public blob (a BCRYPT_ECCKEY_BLOB of P-256: magic, 32, then X and Y).
fn point_of(blob: &[u8]) -> Result<[u8; 65], Refusal> {
    let (Some(length), Some(coordinates)) = (blob.get(4..8), blob.get(8..)) else {
        return Err(Refusal::failed("public_blob"));
    };
    if length != 32_u32.to_le_bytes() || coordinates.len() != 64 {
        return Err(Refusal::failed("public_blob"));
    }
    let mut point = [0_u8; 65];
    point[0] = 0x04;
    point[1..].copy_from_slice(coordinates);
    Ok(point)
}

/// A P-256 public blob for CNG from a 65-byte uncompressed point, with `magic` saying what it is for.
fn blob_of(point: &[u8], magic: u32) -> Result<Vec<u8>, Refusal> {
    match point.split_first() {
        Some((0x04, coordinates)) if coordinates.len() == 64 => {
            let mut blob = Vec::with_capacity(72);
            blob.extend_from_slice(&magic.to_le_bytes());
            blob.extend_from_slice(&32_u32.to_le_bytes());
            blob.extend_from_slice(coordinates);
            Ok(blob)
        }
        _ => Err(Refusal::Misuse("not a P-256 point")),
    }
}

fn export_public(key: &KeyHandle) -> Result<[u8; 65], Refusal> {
    let mut blob = [0_u8; 72];
    let mut length = 0_u32;
    // SAFETY: a live key, the public blob's type, room for its 72 bytes and a place for the length written.
    unsafe { NCryptExportKey(key.0, None, BCRYPT_ECCPUBLIC_BLOB, None, Some(&mut blob[..]), &mut length, NCRYPT_SILENT_FLAG) }
        .map_err(|error| failed("export_public", &error))?;
    point_of(blob.get(..usize::try_from(length).unwrap_or(0)).unwrap_or_default())
}

/// The digest's raw signature (r then s), as DER.
fn sign_raw(key: &KeyHandle, message: &[u8]) -> Result<Vec<u8>, Refusal> {
    let digest = sylo_crypto_native::soft::digest(message);
    let mut raw = [0_u8; 64];
    let mut length = 0_u32;
    // SAFETY: a live key, no padding (ECDSA takes none), the 32-byte digest, room for the 64-byte signature and a place for its length.
    unsafe { NCryptSignHash(key.0, None, &digest, Some(&mut raw[..]), &mut length, NCRYPT_SILENT_FLAG) }.map_err(|error| failed("sign", &error))?;
    if length != 64 {
        return Err(Refusal::failed("sign_length"));
    }
    sylo_crypto_native::soft::der_signature(&raw).map_err(|_| Refusal::failed("sign_length"))
}

/// ECDH with `key` and `point`: CNG's raw secret, little-endian, turned to the big-endian x-coordinate.
fn agree_raw(provider: &ProviderHandle, key: &KeyHandle, point: &[u8]) -> Result<Zeroizing<[u8; 32]>, Refusal> {
    let blob = blob_of(point, BCRYPT_ECDH_PUBLIC_P256_MAGIC)?;
    let mut peer = NCRYPT_KEY_HANDLE::default();
    // SAFETY: a live provider, the public blob's type and bytes, and a place for the imported key, which isn't kept.
    unsafe { NCryptImportKey(provider.0, None, BCRYPT_ECCPUBLIC_BLOB, None, &mut peer, &blob, NCRYPT_SILENT_FLAG) }
        .map_err(|_| Refusal::Misuse("not a P-256 point"))?;
    let peer = KeyHandle(peer);
    let mut secret = NCRYPT_SECRET_HANDLE::default();
    // SAFETY: two live keys of one provider and a place for the agreed secret's handle.
    unsafe { NCryptSecretAgreement(key.0, peer.0, &mut secret, NCRYPT_SILENT_FLAG) }.map_err(|error| failed("agree", &error))?;
    let mut shared = Zeroizing::new([0_u8; 32]);
    let mut length = 0_u32;
    // SAFETY: a live secret, the raw-secret KDF's name (which takes no parameters), room for 32 bytes and a place for the length.
    let derived = unsafe { NCryptDeriveKey(secret, BCRYPT_KDF_RAW_SECRET, None, Some(&mut shared[..]), &mut length, 0) };
    // SAFETY: the secret's handle, freed once whatever the derivation gave.
    let _ = unsafe { NCryptFreeObject(NCRYPT_HANDLE(secret.0)) };
    derived.map_err(|error| failed("derive", &error))?;
    if length != 32 {
        return Err(Refusal::failed("derive_length"));
    }
    shared.reverse();
    Ok(shared)
}

/// DPAPI for this user, with no prompt.
fn protect(bytes: &[u8], seal: bool) -> Result<Zeroizing<Vec<u8>>, Refusal> {
    let input = CRYPT_INTEGER_BLOB { cbData: u32::try_from(bytes.len()).map_err(|_| Refusal::Misuse("too large"))?, pbData: bytes.as_ptr().cast_mut() };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // SAFETY: the input blob points at `bytes`, which outlive the call and are only read; the output is a blob DPAPI fills with memory from
    // LocalAlloc, freed below.
    let done = unsafe {
        if seal {
            CryptProtectData(&input, PCWSTR::null(), None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        } else {
            CryptUnprotectData(&input, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        }
    };
    done.map_err(|error| failed(if seal { "protect" } else { "unprotect" }, &error))?;
    let length = usize::try_from(output.cbData).unwrap_or(0);
    // SAFETY: DPAPI gave `cbData` bytes at `pbData`, copied out, wiped and freed once.
    let copied = unsafe {
        let copied = Zeroizing::new(std::slice::from_raw_parts(output.pbData, length).to_vec());
        std::ptr::write_bytes(output.pbData, 0, length);
        let _ = LocalFree(Some(HLOCAL(output.pbData.cast::<c_void>())));
        copied
    };
    Ok(copied)
}

/// Windows Hello, as the keys need it: whether it is set up, and the check itself.
pub trait Hello: Send + Sync {
    fn available(&self) -> bool;
    /// Whether this app can show Hello's dialog now: it has a window to put it over. The home's keeper has none.
    fn shows(&self) -> bool;
    /// Checks the person with Hello, showing `prompt`; blocks until they answer.
    ///
    /// # Errors
    /// [`Refusal::Cancelled`], [`Refusal::Unavailable`] or a failure.
    fn verify(&self, prompt: &str) -> Result<(), Refusal>;
}

/// The window's handle, for the Hello dialog's owner.
pub type WindowHandle = Arc<dyn Fn() -> Option<usize> + Send + Sync>;

/// Windows Hello through `UserConsentVerifier`, its dialog owned by the window.
pub struct WindowsHello {
    window: WindowHandle,
}

/// Runs `work` on a thread of its own in the Windows Runtime's multithreaded apartment, and waits for it.
fn in_apartment<T: Send + 'static>(work: impl FnOnce() -> windows::core::Result<T> + Send + 'static) -> Result<T, Refusal> {
    let joined = std::thread::Builder::new()
        .name(String::from("sylo-hello"))
        .spawn(move || {
            // SAFETY: initializes this new thread's apartment once, and uninitializes it once if that succeeded.
            let entered = unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.is_ok();
            let result = work();
            if entered {
                // SAFETY: balances the RoInitialize above, on the same thread.
                unsafe { RoUninitialize() };
            }
            result
        })
        .map_err(|_| Refusal::failed("thread"))?
        .join()
        .map_err(|_| Refusal::failed("thread"))?;
    joined.map_err(|error| failed("hello", &error))
}

impl Hello for WindowsHello {
    fn shows(&self) -> bool {
        (self.window)().is_some()
    }

    fn available(&self) -> bool {
        in_apartment(|| UserConsentVerifier::CheckAvailabilityAsync()?.join())
            .is_ok_and(|availability| availability == UserConsentVerifierAvailability::Available)
    }

    fn verify(&self, prompt: &str) -> Result<(), Refusal> {
        let window = (self.window)().ok_or(Refusal::Unavailable)?;
        let message = HSTRING::from(prompt);
        let result = in_apartment(move || {
            let interop = windows::core::factory::<UserConsentVerifier, IUserConsentVerifierInterop>()?;
            // SAFETY: the window's own handle, live while the app runs, and the message; the operation is waited on below.
            let asked: IAsyncOperation<UserConsentVerificationResult> =
                unsafe { interop.RequestVerificationForWindowAsync(HWND(window as *mut c_void), &message) }?;
            asked.join()
        })?;
        match result {
            UserConsentVerificationResult::Verified => Ok(()),
            UserConsentVerificationResult::Canceled => Err(Refusal::Cancelled),
            UserConsentVerificationResult::DeviceNotPresent
            | UserConsentVerificationResult::NotConfiguredForUser
            | UserConsentVerificationResult::DisabledByPolicy => Err(Refusal::Unavailable),
            other => Err(Refusal::failed(format!("hello:{}", other.0))),
        }
    }
}

struct Inner {
    identifier: String,
    dir: PathBuf,
    tpm: bool,
    hello: Arc<dyn Hello>,
    /// When `hello.available()` was last asked and what it said: asking starts a Windows Runtime thread and the page reads the class on every snapshot.
    available: Mutex<Option<(Instant, bool)>>,
}

/// How long an answer of `Hello::available` stands.
const AVAILABLE_FOR: Duration = Duration::from_secs(30);

/// Whether a check of the person under a key is of the presence class `passkey` (crypto objects rule 250): a `passcode` key kept in the TPM,
/// on a PC where Windows Hello is set up and this app can show its dialog. Nothing else is: not a software key, not a background or vault
/// key, not a keeper with no window.
const fn user_verified_of(purpose: Purpose, provider: Provider, hello_available: bool, shows: bool) -> bool {
    matches!(purpose, Purpose::Passcode) && matches!(provider, Provider::Platform) && hello_available && shows
}

/// This build's keys on this PC.
#[derive(Clone)]
pub struct CngKeys(Arc<Inner>);

impl CngKeys {
    fn key_name(&self, alias: &str) -> HSTRING {
        HSTRING::from(format!("Sylo/{}/{alias}", self.0.identifier))
    }

    /// Whether Hello is set up, from the last answer if it is under [`AVAILABLE_FOR`] old.
    fn hello_available(&self) -> bool {
        let mut last = self.0.available.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((at, answer)) = *last
            && at.elapsed() < AVAILABLE_FOR
        {
            return answer;
        }
        let answer = self.0.hello.available();
        *last = Some((Instant::now(), answer));
        answer
    }

    /// Drops the last answer of `Hello::available`.
    fn forget_available(&self) {
        *self.0.available.lock().unwrap_or_else(PoisonError::into_inner) = None;
    }

    /// Hello's check of the person showing `prompt`. An answer of unavailable drops the cached answer of whether Hello is set up, so the class is
    /// asked afresh and never stays `passkey` after Hello went away.
    fn verify_person(&self, prompt: &str) -> Result<(), Refusal> {
        let checked = self.0.hello.verify(prompt);
        if checked == Err(Refusal::Unavailable) {
            self.forget_available();
        }
        checked
    }

    fn meta(alias: &str) -> String {
        format!("{alias}.meta")
    }

    /// The purpose and provider the key under `alias` was made with.
    fn kept(&self, alias: &str) -> Result<(Purpose, Provider), Refusal> {
        let meta = files::read(&self.0.dir, &Self::meta(alias), META_LEN)?.ok_or(Refusal::NoKey)?;
        match (meta.get(..8), meta.get(8), meta.get(9)) {
            (Some(magic), Some(&purpose), Some(&provider)) if magic == META_MAGIC && meta.len() == META_LEN => {
                Ok((Purpose::from_code(purpose).ok_or_else(|| Refusal::failed("meta"))?, Provider::from_code(provider).ok_or_else(|| Refusal::failed("meta"))?))
            }
            _ => Err(Refusal::failed("meta")),
        }
    }

    fn open(&self, alias: &str) -> Result<(Purpose, ProviderHandle, KeyHandle), Refusal> {
        let (purpose, provider) = self.kept(alias)?;
        let handle = open_provider(provider)?;
        let mut key = NCRYPT_KEY_HANDLE::default();
        // SAFETY: a live provider, a place for the key and its name.
        let opened = unsafe { NCryptOpenKey(handle.0, &mut key, &self.key_name(alias), CERT_KEY_SPEC(0), NCRYPT_SILENT_FLAG) };
        match opened {
            Ok(()) => Ok((purpose, handle, KeyHandle(key))),
            Err(error) if error.code().0 == NTE_BAD_KEYSET => Err(Refusal::NoKey),
            Err(error) => Err(failed("open", &error)),
        }
    }

    /// Makes a persisted key of `purpose` under `alias` in `provider`, replacing any there.
    fn create(&self, alias: &str, purpose: Purpose, provider: Provider) -> Result<(ProviderHandle, KeyHandle), Refusal> {
        let handle = open_provider(provider)?;
        let algorithm = if purpose == Purpose::Vault { NCRYPT_ECDH_P256_ALGORITHM } else { NCRYPT_ECDSA_P256_ALGORITHM };
        let mut key = NCRYPT_KEY_HANDLE::default();
        // SAFETY: a live provider, a place for the key, the algorithm's name and the key's; no legacy key spec, for this user.
        unsafe { NCryptCreatePersistedKey(handle.0, &mut key, algorithm, &self.key_name(alias), CERT_KEY_SPEC(0), NCRYPT_OVERWRITE_KEY_FLAG) }
            .map_err(|error| failed("create", &error))?;
        let key = KeyHandle(key);
        if provider == Provider::Software {
            // No export of any kind: the software provider's keys are exportable only when asked, and this says so in the key itself.
            // SAFETY: a live key not yet finalized, the property's name and its four bytes.
            unsafe { NCryptSetProperty(NCRYPT_HANDLE(key.0.0), NCRYPT_EXPORT_POLICY_PROPERTY, &0_u32.to_le_bytes(), NCRYPT_FLAGS(0)) }
                .map_err(|error| failed("export_policy", &error))?;
        }
        // SAFETY: the key made above, finalized once.
        unsafe { NCryptFinalizeKey(key.0, NCRYPT_SILENT_FLAG) }.map_err(|error| failed("finalize", &error))?;
        Ok((handle, key))
    }

    fn delete(&self, alias: &str) {
        if let Ok((_, _provider, key)) = self.open(alias) {
            let _ = delete_key(key);
        }
        files::remove(&self.0.dir, &Self::meta(alias));
    }
}

/// A check on Windows: Hello once, at the first presence key's signature, then the key.
struct HelloCheck {
    store: CngKeys,
    prompt: String,
    passed: bool,
}

impl Checked for HelloCheck {
    fn sign(&mut self, alias: &str, message: &[u8]) -> Result<Vec<u8>, Refusal> {
        let (purpose, _, key) = self.store.open(alias)?;
        if !purpose.signs() {
            return Err(Refusal::Misuse("a vault key never signs"));
        }
        if purpose.checks_person() && !self.passed {
            self.store.verify_person(&self.prompt)?;
            self.passed = true;
        }
        sign_raw(&key, message)
    }
}

impl Store for CngKeys {
    fn generate(&self, alias: &str, purpose: Purpose) -> Result<Made, Refusal> {
        if !is_name(alias) {
            return Err(Refusal::Misuse("not an alias"));
        }
        match purpose {
            Purpose::PresenceFallback => return Err(Refusal::NoSecureHardware),
            // Hello is the app's check, never the key's, so no key here is bound to biometrics.
            Purpose::Biometric => return Err(Refusal::Unavailable),
            // No presence key until Hello is set up: the page then points the person to Settings.
            Purpose::Passcode if !self.0.hello.available() => return Err(Refusal::Unavailable),
            Purpose::Passcode | Purpose::Background | Purpose::Vault => {}
        }
        // A key made before under this alias goes first, wherever it was, so none is left behind in the other provider.
        self.delete(alias);
        let first = if self.0.tpm { Provider::Platform } else { Provider::Software };
        let mut provider = first;
        let (mut handle, mut key) = self.create(alias, purpose, provider)?;
        let mut public = export_public(&key)?;
        // Whether this TPM gives the raw secret the core needs, tried with an agreement with the key's own public half; if not, the vault
        // key alone goes to the software provider.
        if purpose == Purpose::Vault && provider == Provider::Platform && agree_raw(&handle, &key, &public).is_err() {
            // One the TPM won't delete is left to `remove_all`, which looks in both providers.
            let _ = delete_key(key);
            provider = Provider::Software;
            (handle, key) = self.create(alias, purpose, provider)?;
            public = export_public(&key)?;
        }
        drop((handle, key));
        let mut meta = Vec::with_capacity(META_LEN);
        meta.extend_from_slice(META_MAGIC);
        meta.push(purpose.code());
        meta.push(provider.code());
        files::write(&self.0.dir, &Self::meta(alias), &meta)?;
        // The vault key's level is the store's: the level a device shows is its signing keys'.
        let level = if first == Provider::Platform { Level::Tpm } else { Level::Software };
        Ok(Made { public, level })
    }

    fn public(&self, alias: &str) -> Result<Option<[u8; 65]>, Refusal> {
        match self.open(alias) {
            Ok((_, _, key)) => export_public(&key).map(Some),
            Err(Refusal::NoKey) => Ok(None),
            Err(refusal) => Err(refusal),
        }
    }

    fn sign_now(&self, alias: &str, message: &[u8]) -> Result<Vec<u8>, Refusal> {
        let (purpose, _, key) = self.open(alias)?;
        if purpose != Purpose::Background {
            return Err(Refusal::Misuse("only a background key signs with no check"));
        }
        sign_raw(&key, message)
    }

    fn check(&self, prompt: &str) -> Box<dyn Checked> {
        Box::new(HelloCheck { store: self.clone(), prompt: prompt.to_owned(), passed: false })
    }

    fn agree(&self, alias: &str, point: &[u8]) -> Result<Zeroizing<[u8; 32]>, Refusal> {
        let (purpose, provider, key) = self.open(alias)?;
        if purpose != Purpose::Vault {
            return Err(Refusal::Misuse("only a vault key agrees"));
        }
        agree_raw(&provider, &key, point)
    }

    fn remove(&self, alias: &str) {
        if is_name(alias) {
            self.delete(alias);
        }
    }

    fn store(&self, name: &str, bytes: &[u8]) -> Result<(), Refusal> {
        if !is_name(name) {
            return Err(Refusal::Misuse("not a name"));
        }
        let sealed = protect(bytes, true)?;
        files::write(&self.0.dir, &format!("{name}.blob"), &sealed)
    }

    fn load(&self, name: &str) -> Result<Option<Vec<u8>>, Refusal> {
        if !is_name(name) {
            return Err(Refusal::Misuse("not a name"));
        }
        // A sealed blob is its bytes and DPAPI's few hundred bytes of its own.
        let Some(sealed) = files::read(&self.0.dir, &format!("{name}.blob"), super::MAX_BLOB + 4096)? else {
            return Ok(None);
        };
        Ok(Some(protect(&sealed, false)?.to_vec()))
    }

    fn erase(&self, name: &str) {
        if is_name(name) {
            files::remove(&self.0.dir, &format!("{name}.blob"));
        }
    }

    fn biometrics(&self) -> Biometrics {
        Biometrics::Unavailable
    }

    fn software_fallback(&self) -> bool {
        false
    }

    fn asks_person(&self, alias: &str) -> bool {
        self.kept(alias).is_ok_and(|(purpose, _)| purpose.checks_person())
    }

    fn software_keyed(&self, alias: &str) -> bool {
        // An alias with no key is software for this purpose: nothing hardware-backed is there to ask.
        self.kept(alias).map_or(true, |(_, provider)| provider != Provider::Platform)
    }

    fn user_verified(&self, alias: &str) -> bool {
        // The meta first (a file), so a key that can't be `passkey` never starts a Windows Runtime thread to ask about Hello.
        let Ok((purpose, provider)) = self.kept(alias) else {
            return false;
        };
        let shows = self.0.hello.shows();
        let available = shows && matches!(purpose, Purpose::Passcode) && matches!(provider, Provider::Platform) && self.hello_available();
        user_verified_of(purpose, provider, available, shows)
    }
}

/// This build's keys on this PC: the TPM's where it can hold them, else the software provider's; checked with Hello over `window`.
pub fn open(identifier: &str, dir: PathBuf, window: WindowHandle) -> CngKeys {
    CngKeys(Arc::new(Inner { identifier: identifier.to_owned(), dir, tpm: tpm(), hello: Arc::new(WindowsHello { window }), available: Mutex::new(None) }))
}

/// Deletes every key this build made, in the TPM and in the software provider (`--remove-local-data`); the meta and blob files go with the
/// app's folder. Gives false when a key couldn't be deleted.
pub fn remove_all(identifier: &str) -> bool {
    let prefix = format!("Sylo/{identifier}/");
    let mut all_gone = true;
    for provider in [Provider::Platform, Provider::Software] {
        let Ok(handle) = open_provider(provider) else {
            continue;
        };
        for name in names(&handle).iter().filter(|name| name.starts_with(&prefix)) {
            let mut key = NCRYPT_KEY_HANDLE::default();
            // SAFETY: a live provider, a place for the key and its name.
            let opened = unsafe { NCryptOpenKey(handle.0, &mut key, &HSTRING::from(name.as_str()), CERT_KEY_SPEC(0), NCRYPT_SILENT_FLAG) };
            all_gone &= opened.is_ok() && delete_key(KeyHandle(key)).is_ok();
        }
    }
    all_gone
}

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    use super::{CngKeys, Hello, Inner, META_MAGIC, Provider, WindowsHello, blob_of, point_of, user_verified_of};
    use crate::keys::{Purpose, Refusal, Store as _, files};

    /// A Hello that answers as told, and counts how often it was asked whether it is set up.
    struct FakeHello {
        available: bool,
        shows: bool,
        asked: AtomicUsize,
    }

    impl Hello for FakeHello {
        fn available(&self) -> bool {
            self.asked.fetch_add(1, Ordering::SeqCst);
            self.available
        }

        fn shows(&self) -> bool {
            self.shows
        }

        fn verify(&self, _prompt: &str) -> Result<(), Refusal> {
            if self.available { Ok(()) } else { Err(Refusal::Unavailable) }
        }
    }

    /// Keys over a temp folder with a fake Hello, no CNG call made (`kept` reads the meta file alone).
    fn keys_with(name: &str, available: bool, shows: bool) -> (CngKeys, Arc<FakeHello>, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("sylo-cng-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let hello = Arc::new(FakeHello { available, shows, asked: AtomicUsize::new(0) });
        let keys = CngKeys(Arc::new(Inner {
            identifier: String::from("im.sylo.desktop.unit"),
            dir: dir.clone(),
            tpm: true,
            hello: hello.clone(),
            available: Mutex::new(None),
        }));
        (keys, hello, dir)
    }

    /// A meta file as `generate` writes it.
    fn write_meta(dir: &std::path::Path, alias: &str, purpose: Purpose, provider: Provider) {
        let mut meta = META_MAGIC.to_vec();
        meta.push(purpose.code());
        meta.push(provider.code());
        files::write(dir, &format!("{alias}.meta"), &meta).expect("written");
    }

    #[test]
    fn hello_and_tpm_is_passkey() {
        assert!(user_verified_of(Purpose::Passcode, Provider::Platform, true, true));
    }

    #[test]
    fn no_tpm_is_passcode() {
        assert!(!user_verified_of(Purpose::Passcode, Provider::Software, true, true));
    }

    #[test]
    fn no_hello_is_passcode() {
        assert!(!user_verified_of(Purpose::Passcode, Provider::Platform, false, true));
    }

    #[test]
    fn keeper_without_window_is_passcode() {
        assert!(!user_verified_of(Purpose::Passcode, Provider::Platform, true, false));
        assert!(!WindowsHello { window: Arc::new(|| None) }.shows());
        assert!(WindowsHello { window: Arc::new(|| Some(1)) }.shows());
    }

    #[test]
    fn background_or_vault_key_is_never_user_verified() {
        for purpose in [Purpose::Background, Purpose::Vault, Purpose::Biometric, Purpose::PresenceFallback] {
            for provider in [Provider::Platform, Provider::Software] {
                assert!(!user_verified_of(purpose, provider, true, true), "{purpose:?} {provider:?}");
            }
        }
    }

    #[test]
    fn user_verified_reads_the_kept_meta() {
        let (keys, _, dir) = keys_with("meta", true, true);
        write_meta(&dir, "sylo.t.passcode", Purpose::Passcode, Provider::Platform);
        write_meta(&dir, "sylo.t.soft", Purpose::Passcode, Provider::Software);
        write_meta(&dir, "sylo.t.background", Purpose::Background, Provider::Platform);
        write_meta(&dir, "sylo.t.vault", Purpose::Vault, Provider::Platform);
        files::write(&dir, "sylo.t.bad.meta", b"notsylo!\x03\x01").expect("written");
        assert!(keys.user_verified("sylo.t.passcode"));
        assert!(!keys.user_verified("sylo.t.soft"), "a software-provider key");
        assert!(!keys.user_verified("sylo.t.background") && !keys.user_verified("sylo.t.vault"));
        assert!(!keys.user_verified("sylo.t.missing"), "no meta");
        assert!(!keys.user_verified("sylo.t.bad"), "a bad magic");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn user_verified_follows_hello_and_the_window() {
        let (no_hello, _, dir) = keys_with("no-hello", false, true);
        write_meta(&dir, "sylo.t.passcode", Purpose::Passcode, Provider::Platform);
        assert!(!no_hello.user_verified("sylo.t.passcode"));
        let (keeper, asked, dir2) = keys_with("keeper", true, false);
        write_meta(&dir2, "sylo.t.passcode", Purpose::Passcode, Provider::Platform);
        assert!(!keeper.user_verified("sylo.t.passcode"));
        assert_eq!(asked.asked.load(Ordering::SeqCst), 0, "a keeper with no window never asks Hello");
        let _ = std::fs::remove_dir_all(dir);
        let _ = std::fs::remove_dir_all(dir2);
    }

    #[test]
    fn hello_availability_is_cached() {
        let (keys, hello, dir) = keys_with("cache", true, true);
        write_meta(&dir, "sylo.t.passcode", Purpose::Passcode, Provider::Platform);
        assert!(keys.user_verified("sylo.t.passcode") && keys.user_verified("sylo.t.passcode"));
        assert_eq!(hello.asked.load(Ordering::SeqCst), 1, "two calls within 30 s ask once");
        // An answer of unavailable from a check drops it, so the next call asks again.
        keys.forget_available();
        assert!(keys.user_verified("sylo.t.passcode"));
        assert_eq!(hello.asked.load(Ordering::SeqCst), 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_hello_that_answers_unavailable_clears_the_cached_answer() {
        let (keys, hello, dir) = keys_with("clear", true, true);
        write_meta(&dir, "sylo.t.passcode", Purpose::Passcode, Provider::Platform);
        assert!(keys.user_verified("sylo.t.passcode"));
        assert_eq!(keys.verify_person("Confirm"), Ok(()));
        assert!(keys.0.available.lock().unwrap().is_some(), "a check that passed leaves the answer");
        let (gone, _, dir2) = keys_with("gone", false, true);
        *gone.0.available.lock().unwrap() = Some((std::time::Instant::now(), true));
        assert_eq!(gone.verify_person("Confirm"), Err(Refusal::Unavailable));
        assert!(gone.0.available.lock().unwrap().is_none(), "unavailable drops the answer");
        assert_eq!(hello.asked.load(Ordering::SeqCst), 1);
        let _ = std::fs::remove_dir_all(dir);
        let _ = std::fs::remove_dir_all(dir2);
    }

    /// The names of this user's keys under `identifier`, in either provider.
    pub(crate) fn names_under(identifier: &str) -> Vec<String> {
        let prefix = format!("Sylo/{identifier}/");
        [Provider::Platform, Provider::Software]
            .into_iter()
            .filter_map(|provider| super::open_provider(provider).ok())
            .flat_map(|handle| super::names(&handle))
            .filter(|name| name.starts_with(&prefix))
            .collect()
    }

    #[test]
    fn with_no_window_hello_is_refused_and_never_shown() {
        let hello = WindowsHello { window: std::sync::Arc::new(|| None) };
        assert_eq!(hello.verify("not shown"), Err(Refusal::Unavailable));
    }

    /// Every CNG call the keeper reaches asks for silence, or takes no such flag. `NCryptOpenStorageProvider` and `NCryptDeriveKey` define none, and
    /// `NCryptDeleteKey` refuses it, and no key here has a UI policy or a PIN to show one for.
    #[test]
    fn what_the_keeper_calls_asks_the_system_to_show_nothing() {
        let source = include_str!("cng.rs");
        let code = source.split("#[cfg(test)]").next().expect("the code");
        let silent = ["NCryptOpenKey", "NCryptSignHash", "NCryptExportKey", "NCryptImportKey", "NCryptSecretAgreement"];
        for call in silent {
            let at = code.find(&format!("{call}(")).expect(call);
            let line = code[at..].lines().next().expect("the call's line");
            assert!(line.contains("NCRYPT_SILENT_FLAG"), "{line}");
        }
        for sealed in ["CryptProtectData(", "CryptUnprotectData("] {
            let at = code.find(sealed).expect(sealed);
            assert!(code[at..].lines().next().expect("the call's line").contains("CRYPTPROTECT_UI_FORBIDDEN"), "{sealed}");
        }
        assert!(!code.contains("NCRYPT_UI_POLICY") && !code.contains("NCRYPT_PIN_PROPERTY"), "no key here is made to ask for anything");
    }

    #[test]
    fn a_point_and_cngs_public_blob_hold_the_same_coordinates() {
        let mut point = [7_u8; 65];
        point[0] = 0x04;
        let blob = blob_of(&point, 0x3153_4345).unwrap();
        assert_eq!(&blob[..8], &[0x45, 0x43, 0x53, 0x31, 32, 0, 0, 0]);
        assert_eq!(point_of(&blob).unwrap(), point);
        assert!(blob_of(&point[..64], 1).is_err());
        assert!(point_of(&blob[..71]).is_err());
    }

    /// Whether a key of this user's whose name starts with `prefix` is in either provider.
    fn any_left(prefix: &str) -> bool {
        [Provider::Platform, Provider::Software]
            .into_iter()
            .filter_map(|provider| super::open_provider(provider).ok())
            .any(|handle| super::names(&handle).iter().any(|name| name.starts_with(prefix)))
    }

    /// Removes a test build's keys however its test ends, so a failed run leaves nothing in the person's TPM.
    struct RemovedAtEnd(&'static str);

    impl Drop for RemovedAtEnd {
        fn drop(&mut self) {
            let _ = super::remove_all(self.0);
        }
    }

    // The two below need a real PC and are run by hand, as docs/ops/desktop-release.md's manual checks say: `cargo test --lib
    // keys::cng::tests::on_device -- --ignored --nocapture` from the person's own terminal, with Hello set up.

    /// The TPM's keys sign, the vault key agrees (and says where it went: the TPM, or the software provider where the TPM refuses the raw
    /// secret ECDH needs), and a removed key is gone from its provider, not only from the app's files.
    #[test]
    #[ignore = "needs a PC with a TPM"]
    fn on_device_tpm_keys_sign_agree_and_are_deleted() {
        use crate::keys::Level;
        let dir = std::env::temp_dir().join("sylo-tpm-test");
        let _removed = RemovedAtEnd("im.sylo.desktop.test");
        let store = super::open("im.sylo.desktop.test", dir, std::sync::Arc::new(|| None));
        let background = store.generate("sylo.test.background", Purpose::Background).expect("a TPM key");
        assert_eq!(background.level, Level::Tpm);
        let signature = store.sign_now("sylo.test.background", b"hello").expect("signed");
        assert!(sylo_crypto_native::soft::verifies(&background.public, b"hello", &signature));
        let vault = store.generate("sylo.test.vault", Purpose::Vault).expect("a vault key");
        let other = sylo_crypto_native::soft::SoftKey::generate().expect("a key");
        let shared = store.agree("sylo.test.vault", &other.public().expect("public")).expect("agreed");
        assert_eq!(*shared, *other.agree(&vault.public).expect("agreed"));
        println!("vault key provider: {:?}", store.kept("sylo.test.vault").map(|(_, provider)| provider));
        store.remove("sylo.test.background");
        assert!(!any_left("Sylo/im.sylo.desktop.test/sylo.test.background"), "a removed key is still in its provider");
        assert!(super::remove_all("im.sylo.desktop.test"));
        assert!(!any_left("Sylo/im.sylo.desktop.test/"), "remove_all left a key");
    }

    /// A presence key signs only after Windows Hello passes, in its dialog over the window in front (the terminal the test runs from).
    #[test]
    #[ignore = "needs a PC with a TPM, Windows Hello set up, and a person at it to answer Hello"]
    fn on_device_a_presence_key_signs_after_hello() {
        use crate::keys::Level;
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        let dir = std::env::temp_dir().join("sylo-hello-test");
        let _removed = RemovedAtEnd("im.sylo.desktop.hello-test");
        // SAFETY: takes no argument and only names the window in front.
        let window = std::sync::Arc::new(|| Some(unsafe { GetForegroundWindow() }).filter(|hwnd| !hwnd.is_invalid()).map(|hwnd| hwnd.0 as usize));
        let store = super::open("im.sylo.desktop.hello-test", dir, window);
        let presence = store.generate("sylo.test.passcode", Purpose::Passcode).expect("a presence key: is Windows Hello set up?");
        assert_eq!(presence.level, Level::Tpm);
        assert!(store.asks_person("sylo.test.passcode"));
        assert!(store.sign_now("sylo.test.passcode", b"approve").is_err(), "a presence key signed with no check");
        println!("Windows Hello asks now: answer it with your PIN, face or fingerprint");
        let signature = store.check("Sylo's on-device test: confirm it's you").sign("sylo.test.passcode", b"approve").expect("signed after Hello");
        assert!(sylo_crypto_native::soft::verifies(&presence.public, b"approve", &signature));
        println!("Windows Hello passed and the TPM's presence key signed");
        assert!(super::remove_all("im.sylo.desktop.hello-test"));
        assert!(!any_left("Sylo/im.sylo.desktop.hello-test/"), "remove_all left a key");
    }

    /// A TPM presence key on a PC with Hello set up is of the presence class `passkey`, and a background key beside it is not; with no window to
    /// show Hello over (the home's keeper) neither is.
    #[test]
    #[ignore = "needs a PC with a TPM and Windows Hello set up"]
    fn on_device_hello_tpm_key_is_user_verified() {
        use crate::keys::Level;
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        let dir = std::env::temp_dir().join("sylo-user-verified-test");
        let _removed = RemovedAtEnd("im.sylo.desktop.uv-test");
        // SAFETY: takes no argument and only names the window in front.
        let window = Arc::new(|| Some(unsafe { GetForegroundWindow() }).filter(|hwnd| !hwnd.is_invalid()).map(|hwnd| hwnd.0 as usize));
        let store = super::open("im.sylo.desktop.uv-test", dir.clone(), window);
        let presence = store.generate("sylo.test.passcode", Purpose::Passcode).expect("a presence key: is Windows Hello set up?");
        assert_eq!(presence.level, Level::Tpm, "this test needs a TPM");
        store.generate("sylo.test.background", Purpose::Background).expect("a background key");
        assert!(store.user_verified("sylo.test.passcode"));
        assert!(!store.user_verified("sylo.test.background"));
        let keeper = super::open("im.sylo.desktop.uv-test", dir, Arc::new(|| None));
        assert!(!keeper.user_verified("sylo.test.passcode"), "a keeper with no window");
        assert!(super::remove_all("im.sylo.desktop.uv-test"));
    }
}
