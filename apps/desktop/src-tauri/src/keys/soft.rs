//! Keys kept in software (crypto objects spec, rule 244): Linux's, and a development build's on a Mac (one without the entitlement for the
//! system's key store, which then registers as a `dev` device). Each key is a P-256 scalar the crypto core's native crate makes from the
//! system's random numbers (`sylo_crypto_native::soft`), in a file of its own, `<alias>.key`, read by the person's account alone (mode 0600,
//! in a folder of mode 0700 under the app's own local data folder), written whole and renamed into place; a blob is `<name>.blob` beside it.
//! A key's file names its purpose, so a presence key never signs without the check (`Presence`) and a vault key never signs at all.
//!
//! The limit is said plainly: any program running as the person on this computer can read these files, so the keys are no harder to copy than
//! the account's own files, and the check is the app's, not the key's. That is what the device's `soft` marker tells the person's other
//! devices.
//!
//! A store made with [`SoftKeys::sealed`] adds one thing at rest, and no more: each file is sealed under a wrap key the system keeps for the
//! person (on Linux, the login keyring; `linux::secret_service`), so a copy of the folder made after the files were sealed, from a backup or a
//! disk, is not the device without that key (a copy from before the upgrade still holds plain keys; the upgrade removes the temporary files a
//! crashed plain write left behind). A sealed key file is `sylokey2` and the sealed bytes of what `sylokey1` holds; a sealed blob is `sylobl2\0` and its sealed bytes. The seal
//! is bound to the file's kind and name, so a file moved to another name opens as nothing. Once a folder holds a sealed file it is never written
//! plain again, and a file the seal can't open is `Unavailable`, never "no key", so nothing makes new keys over a device that is only locked away.
//! A folder that can't be looked through (a listing or a read fails) may hold a sealed file, so it is `Unavailable` for that call, with nothing
//! written and no wrap key made, and the next call looks again.
//! [`SoftKeys::new`] makes and reads plain files exactly as before.

use std::fs;
use std::io::{self, Read as _};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use sylo_crypto_native::soft::SoftKey;
use zeroize::Zeroizing;

use super::{Biometrics, Checked, Level, Made, Purpose, Refusal, Store, files, is_name};

/// The first bytes of a key's file, so a file this version didn't write never reads as a key.
const MAGIC: &[u8; 8] = b"sylokey1";
/// A key's file: the magic, its purpose's code and its 32-byte scalar.
const KEY_FILE_LEN: usize = 8 + 1 + 32;
/// The first bytes of a sealed key's file, and of a sealed blob's.
const SEALED_KEY: &[u8; 8] = b"sylokey2";
const SEALED_BLOB: &[u8; 8] = b"sylobl2\0";
/// What a seal may add to a file's bytes (a nonce and a tag), with room to spare: the most a sealed file is longer than its plain bytes.
const SEAL_ROOM: usize = 64;

/// Whether a seal can open files now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Readiness {
    /// The wrap key's keeper answers.
    Ready,
    /// There is none on this computer or in this session (no keyring service, no session bus, no library).
    Absent,
    /// There is one, and it is locked or would not answer.
    Locked,
}

/// Whether a folder holds a sealed file, said so that a failure to look is never "no".
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Sealed {
    /// A file in it is sealed.
    Yes,
    /// Every file in it was read, and none is sealed (or it has no files, or no folder).
    No,
    /// Something couldn't be listed or read (no handle, an I/O error, no access): a sealed file may be there.
    Maybe,
}

/// What seals a store's files at rest: a wrap key kept outside the folder.
pub trait Seal: Send + Sync {
    /// Whether the wrap key can be reached now.
    fn ready(&self) -> Readiness;
    /// Makes sure there is a wrap key kept: the one already there is reused, a new one is made only when the keeper says there is none. Never
    /// replaces a wrap key. Called only for a folder that holds no sealed file.
    ///
    /// # Errors
    /// [`Refusal::Unavailable`] when the keeper won't answer or won't take it (an answer it can't give is never "there is none"), or a failure.
    fn provision(&self) -> Result<(), Refusal>;
    /// `plain` sealed under the wrap key, bound to `bound` (the file's kind and name), with a fresh nonce on every call. Never makes a wrap key.
    ///
    /// # Errors
    /// [`Refusal::Unavailable`] when there is no wrap key to be had now.
    fn seal(&self, bound: &[u8], plain: &[u8]) -> Result<Vec<u8>, Refusal>;
    /// What `seal` made of some bytes bound to `bound`, or a refusal when the wrap key is another, gone, or the bytes or `bound` changed.
    ///
    /// # Errors
    /// A refusal; the store takes every one as [`Refusal::Unavailable`].
    fn open(&self, bound: &[u8], sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>, Refusal>;
}

/// The person's check for a presence key whose key can't check them itself: the account password through PAM on Linux, `LAContext` on a
/// development build's Mac.
pub trait Presence: Send + Sync {
    /// Checks the person, showing `prompt`; blocks until they answer.
    ///
    /// # Errors
    /// [`Refusal::Cancelled`] when they cancel, [`Refusal::Unavailable`] when no check can be shown, or a failure.
    fn check(&self, prompt: &str) -> Result<(), Refusal>;
}

struct Inner {
    dir: PathBuf,
    presence: Arc<dyn Presence>,
    fallback: bool,
    /// What seals the files at rest; none for a plain store.
    seal: Option<Arc<dyn Seal>>,
    /// True once this folder holds a sealed file or its wrap key was just made: from then on every write is sealed or refused, never plain.
    wrapped: AtomicBool,
    /// Whether the first use already looked at the folder and the seal (done once a process).
    settled: Mutex<bool>,
}

/// Keys and blobs kept in files in `dir`.
#[derive(Clone)]
pub struct SoftKeys(Arc<Inner>);

impl SoftKeys {
    /// The store in `dir`, made on first use, checking the person with `presence`. `fallback` is true for a development build alone: its
    /// device is marked `dev`, and it may make a presence key with no check when the computer has none.
    pub fn new(dir: PathBuf, presence: Arc<dyn Presence>, fallback: bool) -> Self {
        Self(Arc::new(Inner { dir, presence, fallback, seal: None, wrapped: AtomicBool::new(false), settled: Mutex::new(true) }))
    }

    /// The store in `dir` with its files sealed at rest by `seal`, checking the person with `presence`. Never a development build's fallback.
    /// At the first use after this, a folder of plain files is sealed in place when the seal is ready, and a folder with no files is sealed from
    /// the start; with no seal ready a folder with no sealed file stays plain until a process finds one.
    pub fn sealed(dir: PathBuf, presence: Arc<dyn Presence>, seal: Arc<dyn Seal>) -> Self {
        Self(Arc::new(Inner { dir, presence, fallback: false, seal: Some(seal), wrapped: AtomicBool::new(false), settled: Mutex::new(false) }))
    }

    /// What the first use does, once: finds out whether the folder is already sealed, makes the wrap key for one that isn't when the seal is
    /// ready, and seals the plain files it holds. A failure leaves files as they were (each is written whole), and the next process tries again.
    ///
    /// A folder that can't be looked through is [`Refusal::Unavailable`] for this call and the next call looks again: with a sealed file
    /// possibly in it, nothing may make a wrap key (it would replace the one the files need) or write a plain file beside it.
    fn settle(&self) -> Result<(), Refusal> {
        let Some(seal) = &self.0.seal else {
            return Ok(());
        };
        let mut settled = self.0.settled.lock().unwrap_or_else(PoisonError::into_inner);
        if *settled {
            return Ok(());
        }
        match self.any_sealed() {
            Sealed::Maybe => return Err(Refusal::Unavailable),
            Sealed::Yes => self.0.wrapped.store(true, Ordering::SeqCst),
            Sealed::No => {}
        }
        *settled = true;
        if seal.ready() != Readiness::Ready {
            return Ok(());
        }
        // A wrap key is made only over a folder with no sealed file: with one, the wrap key it needs is the one already kept, and replacing it
        // would strand the files. (The seal keeps an existing wrap key as well: it never replaces one.)
        if !self.0.wrapped.load(Ordering::SeqCst) {
            if seal.provision().is_err() {
                return Ok(());
            }
            self.0.wrapped.store(true, Ordering::SeqCst);
        }
        self.upgrade(seal.as_ref());
        Ok(())
    }

    /// The key and blob files in the folder, by name; none when there is no folder. An error listing it is an error.
    fn names(&self) -> io::Result<Vec<String>> {
        let entries = match fs::read_dir(&self.0.dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error),
        };
        let mut names = Vec::new();
        for entry in entries {
            if let Ok(name) = entry?.file_name().into_string()
                && !name.starts_with('.')
                && (name.ends_with(".key") || name.ends_with(".blob"))
            {
                names.push(name);
            }
        }
        Ok(names)
    }

    fn any_sealed(&self) -> Sealed {
        let Ok(names) = self.names() else {
            return Sealed::Maybe;
        };
        let mut found = Sealed::No;
        for name in names {
            let mut head = [0_u8; 8];
            match fs::File::open(self.0.dir.join(name)).and_then(|mut file| file.read_exact(&mut head)) {
                Ok(()) if &head == SEALED_KEY || &head == SEALED_BLOB => return Sealed::Yes,
                Ok(()) => {}
                // Gone since the listing, or too short to be a sealed file: not one.
                Err(error) if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::UnexpectedEof) => {}
                Err(_) => found = Sealed::Maybe,
            }
        }
        found
    }

    /// Seals each plain file, one at a time through `files::write` (a crash leaves the old file or the new one, and the next process goes on).
    /// Once every file is sealed, the temporary files a crashed plain write left (`.<name>.<pid>.<n>.tmp`) are removed too: they hold plain keys.
    fn upgrade(&self, seal: &dyn Seal) {
        let Ok(names) = self.names() else {
            return;
        };
        for name in names {
            let key = name.ends_with(".key");
            if !name.rsplit_once('.').is_some_and(|(stem, _)| is_name(stem)) {
                continue;
            }
            let Ok(Some(bytes)) = files::read(&self.0.dir, &name, if key { KEY_FILE_LEN } else { super::MAX_BLOB }) else {
                continue;
            };
            let (magic, plain_ok) =
                if key { (SEALED_KEY, bytes.len() == KEY_FILE_LEN && bytes.starts_with(MAGIC)) } else { (SEALED_BLOB, !bytes.starts_with(SEALED_BLOB)) };
            if !plain_ok {
                continue;
            }
            let Ok(sealed) = seal.seal(&Self::bound(magic, &name), &bytes) else {
                return;
            };
            if files::write(&self.0.dir, &name, &[magic.as_slice(), &sealed].concat()).is_err() {
                return;
            }
        }
        self.remove_stale_temps();
    }

    /// Removes the `.<name>.<pid>.<n>.tmp` files in the folder: this process writes none yet (the first use is settling), and a crashed process's
    /// are never read again.
    fn remove_stale_temps(&self) {
        let Ok(entries) = fs::read_dir(&self.0.dir) else {
            return;
        };
        for entry in entries.filter_map(Result::ok) {
            let stale = entry.file_name().to_str().is_some_and(|name| name.starts_with('.') && name.ends_with(".tmp"));
            if stale && entry.file_type().is_ok_and(|kind| kind.is_file()) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }

    /// What a sealed file is bound to: its kind and its name.
    fn bound(magic: &[u8; 8], name: &str) -> Vec<u8> {
        [magic.as_slice(), name.as_bytes()].concat()
    }

    /// The bytes of the file `name`, opened if it is sealed (`magic` says how); `None` when there is no file. A sealed file the seal can't open
    /// is [`Refusal::Unavailable`], never `None`.
    fn read(&self, name: &str, limit: usize, magic: &[u8; 8]) -> Result<Option<Zeroizing<Vec<u8>>>, Refusal> {
        self.settle()?;
        let Some(seal) = &self.0.seal else {
            return files::read(&self.0.dir, name, limit);
        };
        let Some(raw) = files::read(&self.0.dir, name, limit + SEAL_ROOM)? else {
            return Ok(None);
        };
        match raw.strip_prefix(magic.as_slice()) {
            None => Ok(Some(raw)),
            Some(sealed) => seal.open(&Self::bound(magic, name), sealed).map(Some).map_err(|_| Refusal::Unavailable),
        }
    }

    /// `plain` as the file `name` holds it: sealed once the folder is, plain before; [`Refusal::Unavailable`] when it must be sealed and the seal
    /// can't. Nothing is plain in a folder that holds a sealed file.
    fn pack(&self, name: &str, magic: &[u8; 8], plain: &[u8]) -> Result<Zeroizing<Vec<u8>>, Refusal> {
        self.settle()?;
        let Some(seal) = self.0.seal.as_ref().filter(|_| self.0.wrapped.load(Ordering::SeqCst)) else {
            // A plain blob that begins as a sealed one would be read as sealed.
            if self.0.seal.is_some() && plain.starts_with(SEALED_BLOB) {
                return Err(Refusal::Misuse("reserved prefix"));
            }
            return Ok(Zeroizing::new(plain.to_vec()));
        };
        let sealed = seal.seal(&Self::bound(magic, name), plain).map_err(|_| Refusal::Unavailable)?;
        Ok(Zeroizing::new([magic.as_slice(), &sealed].concat()))
    }

    fn file(name: &str, kind: &str) -> Result<String, Refusal> {
        if !is_name(name) {
            return Err(Refusal::Misuse("not a name"));
        }
        Ok(format!("{name}.{kind}"))
    }

    /// The key under `alias` and its purpose, or [`Refusal::NoKey`].
    fn key(&self, alias: &str) -> Result<(Purpose, SoftKey), Refusal> {
        let bytes = self.read(&Self::file(alias, "key")?, KEY_FILE_LEN, SEALED_KEY)?.ok_or(Refusal::NoKey)?;
        let (Some(magic), Some(&code), Some(scalar)) = (bytes.get(..8), bytes.get(8), bytes.get(9..)) else {
            return Err(Refusal::failed("key_file"));
        };
        if bytes.len() != KEY_FILE_LEN || magic != MAGIC {
            return Err(Refusal::failed("key_file"));
        }
        let purpose = Purpose::from_code(code).ok_or_else(|| Refusal::failed("key_file"))?;
        // A key in a file is software, and software is never biometric: only the Secure Enclave binds a key to the person's biometric set. A file
        // that says otherwise (planted, or made by a build that didn't refuse it) is no key, so nothing here ever signs as a biometric key.
        if purpose == Purpose::Biometric {
            return Err(Refusal::failed("key_file"));
        }
        let key = SoftKey::from_scalar(scalar).map_err(|_| Refusal::failed("key_file"))?;
        Ok((purpose, key))
    }

    fn signature(key: &SoftKey, message: &[u8]) -> Result<Vec<u8>, Refusal> {
        key.sign(message).map_err(|_| Refusal::failed("sign"))
    }
}

/// A check of the person for the signatures made under it: asked once, at the first presence key's signature.
struct SoftCheck {
    store: SoftKeys,
    prompt: String,
    passed: bool,
}

impl Checked for SoftCheck {
    fn sign(&mut self, alias: &str, message: &[u8]) -> Result<Vec<u8>, Refusal> {
        let (purpose, key) = self.store.key(alias)?;
        if !purpose.signs() {
            return Err(Refusal::Misuse("a vault key never signs"));
        }
        if purpose.checks_person() && !self.passed {
            self.store.0.presence.check(&self.prompt)?;
            self.passed = true;
        }
        SoftKeys::signature(&key, message)
    }
}

impl Store for SoftKeys {
    fn generate(&self, alias: &str, purpose: Purpose) -> Result<Made, Refusal> {
        if purpose == Purpose::PresenceFallback && !self.0.fallback {
            return Err(Refusal::NoSecureHardware);
        }
        // Software can't be bound to a biometric set, so a key in a file is never one (rule 244): without this the device would list a software key
        // as biometric-class.
        if purpose == Purpose::Biometric {
            return Err(Refusal::Unavailable);
        }
        let name = Self::file(alias, "key")?;
        let key = SoftKey::generate().map_err(|_| Refusal::failed("random"))?;
        let public = key.public().map_err(|_| Refusal::failed("public"))?;
        let mut file = Zeroizing::new(Vec::with_capacity(KEY_FILE_LEN));
        file.extend_from_slice(MAGIC);
        file.push(purpose.code());
        file.extend_from_slice(key.scalar().as_slice());
        files::write(&self.0.dir, &name, &self.pack(&name, SEALED_KEY, &file)?)?;
        Ok(Made { public, level: Level::Software })
    }

    fn public(&self, alias: &str) -> Result<Option<[u8; 65]>, Refusal> {
        match self.key(alias) {
            Ok((_, key)) => key.public().map(Some).map_err(|_| Refusal::failed("public")),
            Err(Refusal::NoKey) => Ok(None),
            Err(refusal) => Err(refusal),
        }
    }

    fn sign_now(&self, alias: &str, message: &[u8]) -> Result<Vec<u8>, Refusal> {
        let (purpose, key) = self.key(alias)?;
        if purpose != Purpose::Background {
            return Err(Refusal::Misuse("only a background key signs with no check"));
        }
        Self::signature(&key, message)
    }

    fn check(&self, prompt: &str) -> Box<dyn Checked> {
        Box::new(SoftCheck { store: self.clone(), prompt: prompt.to_owned(), passed: false })
    }

    fn agree(&self, alias: &str, point: &[u8]) -> Result<Zeroizing<[u8; 32]>, Refusal> {
        let (purpose, key) = self.key(alias)?;
        if purpose != Purpose::Vault {
            return Err(Refusal::Misuse("only a vault key agrees"));
        }
        key.agree(point).map_err(|_| Refusal::Misuse("not a P-256 point"))
    }

    fn remove(&self, alias: &str) {
        if let Ok(name) = Self::file(alias, "key") {
            files::remove(&self.0.dir, &name);
        }
    }

    fn store(&self, name: &str, bytes: &[u8]) -> Result<(), Refusal> {
        let name = Self::file(name, "blob")?;
        files::write(&self.0.dir, &name, &self.pack(&name, SEALED_BLOB, bytes)?)
    }

    fn load(&self, name: &str) -> Result<Option<Vec<u8>>, Refusal> {
        Ok(self.read(&Self::file(name, "blob")?, super::MAX_BLOB, SEALED_BLOB)?.map(|bytes| bytes.to_vec()))
    }

    fn erase(&self, name: &str) {
        if let Ok(name) = Self::file(name, "blob") {
            files::remove(&self.0.dir, &name);
        }
    }

    fn biometrics(&self) -> Biometrics {
        // A software key can't be bound to a biometric set, so a device here has passcode keys alone (rule 244).
        Biometrics::Unavailable
    }

    fn software_fallback(&self) -> bool {
        self.0.fallback
    }

    fn asks_person(&self, alias: &str) -> bool {
        matches!(self.key(alias), Ok((purpose, _)) if purpose.checks_person())
    }

    fn software_keyed(&self, _alias: &str) -> bool {
        true
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use sylo_crypto_native::soft::verifies;
    use zeroize::Zeroizing;

    use super::{Presence, Readiness, Seal, SoftKeys};
    use crate::keys::{Biometrics, Level, Purpose, Refusal, Store as _};

    /// A check that answers as told and counts how often it was asked.
    struct Answering {
        answer: Result<(), Refusal>,
        asked: AtomicUsize,
    }

    impl Presence for Answering {
        fn check(&self, _prompt: &str) -> Result<(), Refusal> {
            self.asked.fetch_add(1, Ordering::SeqCst);
            self.answer.clone()
        }
    }

    struct Dir(std::path::PathBuf);

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn store(name: &str, answer: Result<(), Refusal>, fallback: bool) -> (SoftKeys, Arc<Answering>, Dir) {
        let dir = std::env::temp_dir().join(format!("sylo-soft-keys-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let presence = Arc::new(Answering { answer, asked: AtomicUsize::new(0) });
        (SoftKeys::new(dir.join("keys"), presence.clone(), fallback), presence, Dir(dir))
    }

    #[test]
    fn a_background_key_signs_with_no_check_and_the_core_takes_its_der_back() {
        let (keys, presence, _dir) = store("background", Err(Refusal::Cancelled), false);
        let made = keys.generate("sylo.tag.background", Purpose::Background).unwrap();
        assert_eq!(keys.public("sylo.tag.background").unwrap(), Some(made.public));
        let signature = keys.sign_now("sylo.tag.background", b"hello").unwrap();
        assert!(verifies(&made.public, b"hello", &signature));
        assert_eq!(presence.asked.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_presence_key_signs_only_after_the_check_and_never_without_it() {
        let (keys, presence, _dir) = store("presence", Ok(()), false);
        let made = keys.generate("sylo.tag.passcode", Purpose::Passcode).unwrap();
        assert_eq!(keys.sign_now("sylo.tag.passcode", b"m"), Err(Refusal::Misuse("only a background key signs with no check")));
        assert_eq!(presence.asked.load(Ordering::SeqCst), 0);
        let mut check = keys.check("Confirm it's you");
        let first = check.sign("sylo.tag.passcode", b"one").unwrap();
        let second = check.sign("sylo.tag.passcode", b"two").unwrap();
        assert!(verifies(&made.public, b"one", &first));
        assert!(verifies(&made.public, b"two", &second));
        assert_eq!(presence.asked.load(Ordering::SeqCst), 1, "one check, two signatures");
        assert!(keys.asks_person("sylo.tag.passcode"));
    }

    #[test]
    fn a_cancelled_check_signs_nothing() {
        let (keys, presence, _dir) = store("cancelled", Err(Refusal::Cancelled), false);
        keys.generate("sylo.tag.passcode", Purpose::Passcode).unwrap();
        assert_eq!(keys.check("Confirm").sign("sylo.tag.passcode", b"m"), Err(Refusal::Cancelled));
        assert_eq!(presence.asked.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_vault_key_agrees_and_never_signs() {
        let (keys, _, _dir) = store("vault", Ok(()), false);
        let vault = keys.generate("sylo.tag.vault", Purpose::Vault).unwrap();
        let other = sylo_crypto_native::soft::SoftKey::generate().unwrap();
        let shared = keys.agree("sylo.tag.vault", &other.public().unwrap()).unwrap();
        assert_eq!(*shared, *other.agree(&vault.public).unwrap());
        assert!(matches!(keys.sign_now("sylo.tag.vault", b"m"), Err(Refusal::Misuse(_))));
        assert!(matches!(keys.check("Confirm").sign("sylo.tag.vault", b"m"), Err(Refusal::Misuse(_))));
        keys.generate("sylo.tag.background", Purpose::Background).unwrap();
        assert!(matches!(keys.agree("sylo.tag.background", &other.public().unwrap()), Err(Refusal::Misuse(_))));
    }

    #[test]
    fn a_presence_key_with_no_check_is_a_development_builds_alone() {
        let (keys, presence, _dir) = store("fallback", Err(Refusal::Unavailable), false);
        assert_eq!(keys.generate("sylo.tag.passcode", Purpose::PresenceFallback), Err(Refusal::NoSecureHardware));
        let (dev, dev_presence, _dev_dir) = store("fallback-dev", Err(Refusal::Unavailable), true);
        dev.generate("sylo.tag.passcode", Purpose::PresenceFallback).unwrap();
        assert!(dev.check("Confirm").sign("sylo.tag.passcode", b"m").is_ok());
        assert!(!dev.asks_person("sylo.tag.passcode"));
        assert_eq!((presence.asked.load(Ordering::SeqCst), dev_presence.asked.load(Ordering::SeqCst)), (0, 0));
    }

    #[test]
    fn keys_and_blobs_are_the_persons_alone_and_go_when_removed() {
        let (keys, _, dir) = store("files", Ok(()), false);
        keys.generate("sylo.tag.background", Purpose::Background).unwrap();
        keys.store("sylo.vault.tag", b"sealed").unwrap();
        assert_eq!(keys.load("sylo.vault.tag").unwrap(), Some(b"sealed".to_vec()));
        assert!(dir.0.join("keys/sylo.tag.background.key").is_file() && dir.0.join("keys/sylo.vault.tag.blob").is_file(), "one file each, in the folder");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = |path: std::path::PathBuf| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(dir.0.join("keys")), 0o700);
            assert_eq!(mode(dir.0.join("keys/sylo.tag.background.key")), 0o600);
            assert_eq!(mode(dir.0.join("keys/sylo.vault.tag.blob")), 0o600);
            // A file someone else could read is never used as a key.
            std::fs::set_permissions(dir.0.join("keys/sylo.tag.background.key"), std::fs::Permissions::from_mode(0o644)).unwrap();
            assert_eq!(keys.sign_now("sylo.tag.background", b"m"), Err(Refusal::Failed(String::from("file_mode"))));
            std::fs::set_permissions(dir.0.join("keys/sylo.tag.background.key"), std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        keys.remove("sylo.tag.background");
        keys.erase("sylo.vault.tag");
        assert_eq!(keys.public("sylo.tag.background").unwrap(), None);
        assert_eq!(keys.load("sylo.vault.tag").unwrap(), None);
        assert_eq!(keys.sign_now("sylo.tag.background", b"m"), Err(Refusal::NoKey));
    }

    #[test]
    fn a_name_is_one_file_in_the_folder_and_never_a_path() {
        let (keys, _, _dir) = store("names", Ok(()), false);
        for bad in ["", ".hidden", "../up", "a/b", "a\\b", "sylo tag", "é", &"x".repeat(129)] {
            assert!(matches!(keys.generate(bad, Purpose::Background), Err(Refusal::Misuse(_))), "{bad:?}");
            assert!(matches!(keys.store(bad, b"x"), Err(Refusal::Misuse(_))), "{bad:?}");
        }
    }

    #[test]
    fn a_software_key_is_never_a_biometric_one() {
        let (keys, _, dir) = store("biometric", Ok(()), true);
        assert_eq!(keys.generate("sylo.tag.biometric", Purpose::Biometric), Err(Refusal::Unavailable));
        assert!(!dir.0.join("keys/sylo.tag.biometric.key").exists(), "no file is made for it");
        // A file that names the biometric purpose (code 2) is not a key: planted by hand, it neither signs nor reads as one that asks the person.
        keys.generate("sylo.tag.passcode", Purpose::Passcode).unwrap();
        let path = dir.0.join("keys/sylo.tag.passcode.key");
        let mut bytes = std::fs::read(&path).unwrap();
        bytes[8] = Purpose::Biometric.code();
        std::fs::write(&path, &bytes).unwrap();
        assert_eq!(keys.public("sylo.tag.passcode"), Err(Refusal::Failed(String::from("key_file"))));
        assert_eq!(keys.check("Confirm").sign("sylo.tag.passcode", b"m"), Err(Refusal::Failed(String::from("key_file"))));
        assert!(!keys.asks_person("sylo.tag.passcode"));
    }

    #[test]
    fn a_file_that_isnt_a_key_this_version_wrote_is_no_key() {
        let (keys, _, dir) = store("broken", Ok(()), false);
        keys.generate("sylo.tag.background", Purpose::Background).unwrap();
        let path = dir.0.join("keys/sylo.tag.background.key");
        let mut bytes = std::fs::read(&path).unwrap();
        bytes[0] ^= 1;
        std::fs::write(&path, &bytes).unwrap();
        assert_eq!(keys.sign_now("sylo.tag.background", b"m"), Err(Refusal::Failed(String::from("key_file"))));
        std::fs::write(&path, &bytes[..20]).unwrap();
        assert_eq!(keys.sign_now("sylo.tag.background", b"m"), Err(Refusal::Failed(String::from("key_file"))));
    }

    /// A seal that is not secure and doesn't pretend to be: it hides the bytes under one byte of wrap and checks the binding, enough to tell
    /// whether the store seals, opens and refuses as it should. The wrap key is a byte the test sets, and `None` is a keeper that lost it.
    struct Fake {
        ready: Mutex<Readiness>,
        wrap: Mutex<Option<u8>>,
        next: u8,
        provisioned: AtomicUsize,
    }

    impl Fake {
        fn new(ready: Readiness, wrap: Option<u8>) -> Arc<Self> {
            Arc::new(Self { ready: Mutex::new(ready), wrap: Mutex::new(wrap), next: 0x5a, provisioned: AtomicUsize::new(0) })
        }

        fn state(&self) -> (Readiness, Option<u8>) {
            (*self.ready.lock().unwrap(), *self.wrap.lock().unwrap())
        }

        fn mark(wrap: u8, bound: &[u8]) -> u8 {
            bound.iter().fold(wrap, |sum, byte| sum.wrapping_mul(31).wrapping_add(*byte))
        }
    }

    impl Seal for Fake {
        fn ready(&self) -> Readiness {
            self.state().0
        }

        fn provision(&self) -> Result<(), Refusal> {
            self.provisioned.fetch_add(1, Ordering::SeqCst);
            *self.wrap.lock().unwrap() = Some(self.next);
            Ok(())
        }

        fn seal(&self, bound: &[u8], plain: &[u8]) -> Result<Vec<u8>, Refusal> {
            let (Readiness::Ready, Some(wrap)) = self.state() else {
                return Err(Refusal::Unavailable);
            };
            let mut out = vec![Self::mark(wrap, bound)];
            out.extend(plain.iter().map(|byte| byte ^ wrap));
            Ok(out)
        }

        fn open(&self, bound: &[u8], sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>, Refusal> {
            let (Readiness::Ready, Some(wrap)) = self.state() else {
                return Err(Refusal::Unavailable);
            };
            match sealed.split_first() {
                Some((mark, rest)) if *mark == Self::mark(wrap, bound) => Ok(Zeroizing::new(rest.iter().map(|byte| byte ^ wrap).collect())),
                _ => Err(Refusal::Failed(String::from("open"))),
            }
        }
    }

    fn sealed_in(dir: &Dir, seal: &Arc<Fake>) -> SoftKeys {
        let presence = Arc::new(Answering { answer: Ok(()), asked: AtomicUsize::new(0) });
        SoftKeys::sealed(dir.0.join("keys"), presence, seal.clone())
    }

    fn plain_in(dir: &Dir) -> SoftKeys {
        SoftKeys::new(dir.0.join("keys"), Arc::new(Answering { answer: Ok(()), asked: AtomicUsize::new(0) }), false)
    }

    fn scratch(name: &str) -> Dir {
        let dir = std::env::temp_dir().join(format!("sylo-soft-keys-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        Dir(dir)
    }

    /// The folder's files and their bytes, for comparing before and after.
    fn snapshot(dir: &Dir) -> Vec<(String, Vec<u8>)> {
        let mut all: Vec<(String, Vec<u8>)> = std::fs::read_dir(dir.0.join("keys"))
            .unwrap()
            .map(|entry| entry.unwrap())
            .map(|entry| (entry.file_name().into_string().unwrap(), std::fs::read(entry.path()).unwrap()))
            .collect();
        all.sort();
        all
    }

    fn contains(haystack: &[u8], needle: &[u8]) -> bool {
        haystack.windows(needle.len()).any(|window| window == needle)
    }

    #[test]
    fn sealed_store_writes_no_plain_key() {
        let dir = scratch("sealed-key");
        let seal = Fake::new(Readiness::Ready, None);
        let keys = sealed_in(&dir, &seal);
        let made = keys.generate("sylo.tag.background", Purpose::Background).unwrap();
        keys.store("sylo.vault.tag", b"a blob nobody else may read").unwrap();
        let file = std::fs::read(dir.0.join("keys/sylo.tag.background.key")).unwrap();
        assert!(file.starts_with(b"sylokey2"), "the file says it is sealed");
        assert!(!contains(&file, b"sylokey1"), "the plain format's magic isn't in it");
        // The scalar the plain format would hold: what the seal opens to, past the magic and the purpose's code.
        let plain = seal.open(b"sylokey2sylo.tag.background.key", &file[8..]).unwrap();
        assert_eq!(&plain[..8], b"sylokey1");
        assert!(!contains(&file, &plain[9..]), "the scalar isn't in the file");
        let blob = std::fs::read(dir.0.join("keys/sylo.vault.tag.blob")).unwrap();
        assert!(blob.starts_with(b"sylobl2\0") && !contains(&blob, b"nobody else"));
        assert_eq!(keys.public("sylo.tag.background").unwrap(), Some(made.public));
        assert_eq!(keys.load("sylo.vault.tag").unwrap(), Some(b"a blob nobody else may read".to_vec()));
        assert_eq!(seal.provisioned.load(Ordering::SeqCst), 1, "one wrap key for the folder");
    }

    #[test]
    fn files_unreadable_without_wrap() {
        let dir = scratch("no-wrap");
        let keys = sealed_in(&dir, &Fake::new(Readiness::Ready, None));
        keys.generate("sylo.tag.background", Purpose::Background).unwrap();
        keys.generate("sylo.tag.vault", Purpose::Vault).unwrap();
        keys.store("sylo.vault.tag", b"blob").unwrap();
        for (what, seal) in [
            ("another wrap", Fake::new(Readiness::Ready, Some(0x11))),
            ("a keyring that lost it", Fake::new(Readiness::Ready, None)),
            ("a locked keyring", Fake::new(Readiness::Locked, Some(0x5a))),
            ("no keyring", Fake::new(Readiness::Absent, None)),
        ] {
            let keys = sealed_in(&dir, &seal);
            assert_eq!(keys.public("sylo.tag.background"), Err(Refusal::Unavailable), "{what}: a device that is only locked away is not missing");
            assert_eq!(keys.sign_now("sylo.tag.background", b"m"), Err(Refusal::Unavailable), "{what}");
            assert_eq!(keys.check("Confirm").sign("sylo.tag.background", b"m"), Err(Refusal::Unavailable), "{what}");
            assert_eq!(keys.agree("sylo.tag.vault", &[4; 65]).map(|_| ()), Err(Refusal::Unavailable), "{what}");
            assert_eq!(keys.load("sylo.vault.tag"), Err(Refusal::Unavailable), "{what}");
            assert!(!keys.asks_person("sylo.tag.background"), "{what}");
            assert_eq!(seal.provisioned.load(Ordering::SeqCst), 0, "{what}: nothing makes a wrap key over sealed files");
        }
        // A key that was never there is still no key.
        assert_eq!(sealed_in(&dir, &Fake::new(Readiness::Ready, None)).public("sylo.tag.nothing"), Ok(None));
    }

    #[test]
    fn a_sealed_file_moved_to_another_name_is_not_a_key() {
        let dir = scratch("moved");
        let seal = Fake::new(Readiness::Ready, None);
        let keys = sealed_in(&dir, &seal);
        keys.generate("sylo.tag.background", Purpose::Background).unwrap();
        std::fs::copy(dir.0.join("keys/sylo.tag.background.key"), dir.0.join("keys/sylo.tag.other.key")).unwrap();
        assert_eq!(keys.public("sylo.tag.other"), Err(Refusal::Unavailable));
    }

    #[test]
    fn plain_files_are_sealed_in_place_at_open() {
        let dir = scratch("upgrade");
        let plain = plain_in(&dir);
        let made = plain.generate("sylo.tag.passcode", Purpose::Passcode).unwrap();
        plain.generate("sylo.tag.vault", Purpose::Vault).unwrap();
        plain.store("sylo.vault.tag", b"kept").unwrap();
        assert!(std::fs::read(dir.0.join("keys/sylo.tag.passcode.key")).unwrap().starts_with(b"sylokey1"));
        let seal = Fake::new(Readiness::Ready, None);
        let keys = sealed_in(&dir, &seal);
        assert_eq!(keys.public("sylo.tag.passcode").unwrap(), Some(made.public), "the same key");
        for (name, magic) in [("sylo.tag.passcode.key", &b"sylokey2"[..]), ("sylo.tag.vault.key", b"sylokey2"), ("sylo.vault.tag.blob", b"sylobl2\0")] {
            assert!(std::fs::read(dir.0.join("keys").join(name)).unwrap().starts_with(magic), "{name} is sealed");
        }
        assert_eq!(keys.load("sylo.vault.tag").unwrap(), Some(b"kept".to_vec()));
        assert!(keys.check("Confirm").sign("sylo.tag.passcode", b"m").is_ok(), "it still signs");
        // And with the wrap key gone it is sealed, not plain.
        assert_eq!(sealed_in(&dir, &Fake::new(Readiness::Locked, None)).public("sylo.tag.passcode"), Err(Refusal::Unavailable));
    }

    #[test]
    fn an_upgrade_that_stopped_halfway_goes_on() {
        let dir = scratch("halfway");
        let seal = Fake::new(Readiness::Ready, None);
        let first = sealed_in(&dir, &seal);
        let sealed = first.generate("sylo.tag.background", Purpose::Background).unwrap();
        // A plain file the crash left behind, beside a sealed one.
        let left = plain_in(&dir).generate("sylo.tag.passcode", Purpose::Passcode).unwrap();
        let again = sealed_in(&dir, &seal);
        assert_eq!(again.public("sylo.tag.background").unwrap(), Some(sealed.public));
        assert_eq!(again.public("sylo.tag.passcode").unwrap(), Some(left.public));
        assert!(std::fs::read(dir.0.join("keys/sylo.tag.passcode.key")).unwrap().starts_with(b"sylokey2"));
        assert_eq!(seal.provisioned.load(Ordering::SeqCst), 1, "the wrap key the sealed file needs is kept, not remade");
    }

    #[test]
    fn sealed_store_never_writes_plain_again() {
        let dir = scratch("never-plain");
        let keys = sealed_in(&dir, &Fake::new(Readiness::Ready, None));
        keys.generate("sylo.tag.background", Purpose::Background).unwrap();
        keys.store("sylo.vault.tag", b"blob").unwrap();
        let before = snapshot(&dir);
        for (what, seal) in [
            ("locked", Fake::new(Readiness::Locked, None)),
            ("absent", Fake::new(Readiness::Absent, None)),
            ("ready, but the wrap key is gone", Fake::new(Readiness::Ready, None)),
        ] {
            let keys = sealed_in(&dir, &seal);
            assert_eq!(keys.generate("sylo.tag.passcode", Purpose::Passcode).map(|_| ()), Err(Refusal::Unavailable), "{what}");
            assert_eq!(keys.store("sylo.vault.other", b"new"), Err(Refusal::Unavailable), "{what}");
            assert_eq!(keys.store("sylo.vault.tag", b"changed"), Err(Refusal::Unavailable), "{what}");
            assert_eq!(snapshot(&dir), before, "{what}: no file was made or changed");
            assert_eq!(seal.provisioned.load(Ordering::SeqCst), 0, "{what}");
        }
        // A store built with no seal at all is no way round it: it neither reads a sealed file nor reports one missing.
        assert_ne!(plain_in(&dir).public("sylo.tag.background"), Ok(None));
    }

    /// What a folder that can't be looked through does: nothing is made, nothing is written plain, and every key operation is `Unavailable`
    /// (never "no key") until the folder can be looked through, when the next call looks again.
    #[test]
    fn a_folder_that_cant_be_listed_may_hold_sealed_files() {
        let dir = scratch("no-list");
        std::fs::create_dir_all(&dir.0).unwrap();
        // The keys folder is a file: listing it fails with something other than "not found".
        std::fs::write(dir.0.join("keys"), b"not a folder").unwrap();
        let seal = Fake::new(Readiness::Ready, None);
        let keys = sealed_in(&dir, &seal);
        assert_eq!(keys.generate("sylo.tag.passcode", Purpose::Passcode).map(|_| ()), Err(Refusal::Unavailable));
        assert_eq!(keys.store("sylo.vault.tag", b"blob"), Err(Refusal::Unavailable));
        assert_eq!(keys.public("sylo.tag.passcode"), Err(Refusal::Unavailable), "never no key");
        assert_eq!(keys.load("sylo.vault.tag"), Err(Refusal::Unavailable));
        assert_eq!(seal.provisioned.load(Ordering::SeqCst), 0, "no wrap key is made over a folder that may hold sealed files");
        assert_eq!(std::fs::read(dir.0.join("keys")).unwrap(), b"not a folder", "nothing was written");
        // The folder comes back (a sealed file in it): the next call looks again, finds it and does not make a wrap key.
        std::fs::remove_file(dir.0.join("keys")).unwrap();
        let sealed_before = Fake::new(Readiness::Ready, Some(0x5a));
        let made = sealed_in(&dir, &sealed_before).generate("sylo.tag.background", Purpose::Background).unwrap();
        let again = sealed_in(&dir, &seal);
        assert_eq!(again.public("sylo.tag.background"), Err(Refusal::Unavailable), "sealed, and this keyring has no wrap key for it");
        assert_eq!(seal.provisioned.load(Ordering::SeqCst), 0);
        let working = Fake::new(Readiness::Ready, Some(0x5a));
        assert_eq!(sealed_in(&dir, &working).public("sylo.tag.background").unwrap(), Some(made.public));
    }

    #[test]
    fn a_file_that_cant_be_read_may_be_a_sealed_one() {
        let dir = scratch("no-read");
        // An entry that opens but can't be read (a directory where a key file should be) is an I/O error on a file that may be sealed.
        std::fs::create_dir_all(dir.0.join("keys/sylo.tag.unreadable.key")).unwrap();
        for (what, seal) in [("a keyring ready", Fake::new(Readiness::Ready, None)), ("no keyring", Fake::new(Readiness::Absent, None))] {
            let keys = sealed_in(&dir, &seal);
            assert_eq!(keys.generate("sylo.tag.passcode", Purpose::Passcode).map(|_| ()), Err(Refusal::Unavailable), "{what}");
            assert_eq!(keys.store("sylo.vault.tag", b"blob"), Err(Refusal::Unavailable), "{what}");
            assert_eq!(keys.public("sylo.tag.unreadable"), Err(Refusal::Unavailable), "{what}: never no key");
            assert_eq!(seal.provisioned.load(Ordering::SeqCst), 0, "{what}: no wrap key is made");
            assert!(
                !dir.0.join("keys/sylo.tag.passcode.key").exists() && !dir.0.join("keys/sylo.vault.tag.blob").exists(),
                "{what}: nothing plain was written"
            );
        }
        // The entry goes away: the next call looks again and goes on as usual.
        std::fs::remove_dir(dir.0.join("keys/sylo.tag.unreadable.key")).unwrap();
        let seal = Fake::new(Readiness::Ready, None);
        sealed_in(&dir, &seal).generate("sylo.tag.passcode", Purpose::Passcode).unwrap();
        assert_eq!(seal.provisioned.load(Ordering::SeqCst), 1);
    }

    #[cfg(unix)]
    #[test]
    fn a_sealed_file_with_no_read_access_is_not_a_missing_one() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = scratch("no-access");
        let setup = sealed_in(&dir, &Fake::new(Readiness::Ready, None));
        setup.generate("sylo.tag.background", Purpose::Background).unwrap();
        let path = dir.0.join("keys/sylo.tag.background.key");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
        if std::fs::File::open(&path).is_ok() {
            return; // running as root: the mode doesn't stop the read
        }
        let seal = Fake::new(Readiness::Ready, None);
        let keys = sealed_in(&dir, &seal);
        assert_eq!(keys.generate("sylo.tag.passcode", Purpose::Passcode).map(|_| ()), Err(Refusal::Unavailable));
        assert_eq!(seal.provisioned.load(Ordering::SeqCst), 0);
        assert!(!dir.0.join("keys/sylo.tag.passcode.key").exists());
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    }

    #[test]
    fn sealing_removes_the_temporary_files_a_crash_left() {
        let dir = scratch("temps");
        let plain = plain_in(&dir);
        plain.generate("sylo.tag.passcode", Purpose::Passcode).unwrap();
        let left = dir.0.join("keys/.sylo.tag.passcode.key.4242.7.tmp");
        std::fs::write(&left, b"sylokey1 a plain scalar").unwrap();
        let other = dir.0.join("keys/.notes");
        std::fs::write(&other, b"not ours to remove").unwrap();
        // With no keyring the files stay plain, and so does the leftover.
        sealed_in(&dir, &Fake::new(Readiness::Absent, None)).public("sylo.tag.passcode").unwrap();
        assert!(left.exists());
        sealed_in(&dir, &Fake::new(Readiness::Ready, None)).public("sylo.tag.passcode").unwrap();
        assert!(!left.exists(), "sealed, the plain leftover is gone");
        assert!(other.exists(), "and only temporary files are removed");
    }

    #[test]
    fn with_no_keyring_the_files_stay_plain_until_a_session_has_one() {
        let dir = scratch("absent");
        let keys = sealed_in(&dir, &Fake::new(Readiness::Absent, None));
        let made = keys.generate("sylo.tag.background", Purpose::Background).unwrap();
        keys.store("sylo.vault.tag", b"blob").unwrap();
        assert!(std::fs::read(dir.0.join("keys/sylo.tag.background.key")).unwrap().starts_with(b"sylokey1"), "as today");
        assert_eq!(keys.public("sylo.tag.background").unwrap(), Some(made.public));
        // A locked keyring over plain files does not stop the person either.
        assert_eq!(sealed_in(&dir, &Fake::new(Readiness::Locked, None)).public("sylo.tag.background").unwrap(), Some(made.public));
        let later = sealed_in(&dir, &Fake::new(Readiness::Ready, None));
        assert_eq!(later.public("sylo.tag.background").unwrap(), Some(made.public));
        assert!(std::fs::read(dir.0.join("keys/sylo.tag.background.key")).unwrap().starts_with(b"sylokey2"), "sealed when a session has a keyring");
        assert_eq!(later.load("sylo.vault.tag").unwrap(), Some(b"blob".to_vec()));
    }

    #[test]
    fn a_plain_blob_that_looks_sealed_is_refused_rather_than_misread() {
        let dir = scratch("lookalike");
        let keys = sealed_in(&dir, &Fake::new(Readiness::Absent, None));
        assert_eq!(keys.store("sylo.vault.tag", b"sylobl2\0 then anything"), Err(Refusal::Misuse("reserved prefix")));
        assert_eq!(keys.load("sylo.vault.tag").unwrap(), None);
    }

    #[test]
    fn unsealed_store_is_unchanged() {
        let dir = scratch("unsealed");
        let keys = plain_in(&dir);
        keys.generate("sylo.tag.background", Purpose::Background).unwrap();
        keys.store("sylo.vault.tag", b"sylobl2\0 and so on").unwrap();
        let file = std::fs::read(dir.0.join("keys/sylo.tag.background.key")).unwrap();
        assert_eq!((file.len(), &file[..9]), (41, &b"sylokey1\x01"[..]));
        assert_eq!(std::fs::read(dir.0.join("keys/sylo.vault.tag.blob")).unwrap(), b"sylobl2\0 and so on", "bytes in, the same bytes out");
        assert_eq!(keys.load("sylo.vault.tag").unwrap(), Some(b"sylobl2\0 and so on".to_vec()));
    }

    #[test]
    fn a_sealed_store_is_still_a_soft_one() {
        let dir = scratch("soft");
        let keys = sealed_in(&dir, &Fake::new(Readiness::Ready, None));
        assert_eq!(keys.generate("sylo.tag.passcode", Purpose::Passcode).unwrap().level, Level::Software);
        assert_eq!(keys.generate("sylo.tag.biometric", Purpose::Biometric), Err(Refusal::Unavailable));
        assert_eq!(keys.generate("sylo.tag.fallback", Purpose::PresenceFallback), Err(Refusal::NoSecureHardware));
        assert!(matches!(keys.biometrics(), Biometrics::Unavailable));
        assert!(!keys.software_fallback());
    }
}
