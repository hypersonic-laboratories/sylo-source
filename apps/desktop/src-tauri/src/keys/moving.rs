//! A Mac that gains the system's key store while its device's keys are still files: reads try the Keychain first and fall to the files only
//! where the Keychain has no such key; every key and blob made from now on goes to the Keychain, and the files are only ever read or removed.
//!
//! This is the one boundary of the move off file keys (the sign-in program's F1): the files keep resolving, so the device kept under their
//! aliases opens and the app can move it to Secure Enclave keys inside the crypto core, with no approval and no Touch ID; and nothing here can
//! make a software key that reads as a hardware one, because the files' store makes no biometric key (`soft`) and a write never reaches it.

use std::sync::Arc;

use zeroize::Zeroizing;

use super::soft::SoftKeys;
use super::{Biometrics, Checked, Made, Purpose, Refusal, Store, files};

/// `primary` (the system's store) with `legacy` (the key files from before it) beneath it.
pub struct Moving<P: Store> {
    primary: Arc<P>,
    legacy: SoftKeys,
    dir: std::path::PathBuf,
}

impl<P: Store> Moving<P> {
    /// The store over `primary` and the key files in `dir`, which `legacy` reads and removes in.
    pub fn new(primary: P, legacy: SoftKeys, dir: std::path::PathBuf) -> Self {
        Self { primary: Arc::new(primary), legacy, dir }
    }

    /// Whether `dir` holds any key or blob file for it to fall back to.
    pub fn wanted(dir: &std::path::Path) -> bool {
        files::any(dir)
    }

    /// `first`'s answer, or `second`'s where `first` has no such key: a key the system's store lacks may still be a file.
    fn either<T>(first: Result<T, Refusal>, second: impl FnOnce() -> Result<T, Refusal>) -> Result<T, Refusal> {
        match first {
            Err(Refusal::NoKey) => second(),
            other => other,
        }
    }
}

/// A check over both stores: the system's, then the files' for an alias the system has no key under.
struct MovingCheck {
    primary: Box<dyn Checked>,
    legacy: Box<dyn Checked>,
}

impl Checked for MovingCheck {
    fn sign(&mut self, alias: &str, message: &[u8]) -> Result<Vec<u8>, Refusal> {
        match self.primary.sign(alias, message) {
            Err(Refusal::NoKey) => self.legacy.sign(alias, message),
            other => other,
        }
    }
}

impl<P: Store + 'static> Store for Moving<P> {
    fn generate(&self, alias: &str, purpose: Purpose) -> Result<Made, Refusal> {
        self.primary.generate(alias, purpose)
    }

    fn public(&self, alias: &str) -> Result<Option<[u8; 65]>, Refusal> {
        match self.primary.public(alias)? {
            Some(public) => Ok(Some(public)),
            None => self.legacy.public(alias),
        }
    }

    fn sign_now(&self, alias: &str, message: &[u8]) -> Result<Vec<u8>, Refusal> {
        Self::either(self.primary.sign_now(alias, message), || self.legacy.sign_now(alias, message))
    }

    fn check(&self, prompt: &str) -> Box<dyn Checked> {
        Box::new(MovingCheck { primary: self.primary.check(prompt), legacy: self.legacy.check(prompt) })
    }

    fn agree(&self, alias: &str, point: &[u8]) -> Result<Zeroizing<[u8; 32]>, Refusal> {
        Self::either(self.primary.agree(alias, point), || self.legacy.agree(alias, point))
    }

    fn remove(&self, alias: &str) {
        self.primary.remove(alias);
        self.legacy.remove(alias);
    }

    fn store(&self, name: &str, bytes: &[u8]) -> Result<(), Refusal> {
        self.primary.store(name, bytes)
    }

    fn load(&self, name: &str) -> Result<Option<Vec<u8>>, Refusal> {
        match self.primary.load(name)? {
            Some(bytes) => Ok(Some(bytes)),
            None => self.legacy.load(name),
        }
    }

    fn erase(&self, name: &str) {
        self.primary.erase(name);
        self.legacy.erase(name);
    }

    fn biometrics(&self) -> Biometrics {
        self.primary.biometrics()
    }

    fn software_fallback(&self) -> bool {
        self.primary.software_fallback()
    }

    fn asks_person(&self, alias: &str) -> bool {
        self.primary.asks_person(alias) || self.legacy.asks_person(alias)
    }

    fn software_keyed(&self, alias: &str) -> bool {
        // The store that holds the key says; where both would, the weaker.
        match (self.primary.asks_person(alias), self.legacy.asks_person(alias)) {
            (true, true) => self.primary.software_keyed(alias) || self.legacy.software_keyed(alias),
            (false, true) => self.legacy.software_keyed(alias),
            _ => self.primary.software_keyed(alias),
        }
    }

    fn user_verified(&self, alias: &str) -> bool {
        match (self.primary.asks_person(alias), self.legacy.asks_person(alias)) {
            (false, true) => self.legacy.user_verified(alias),
            _ => self.primary.user_verified(alias),
        }
    }

    fn legacy(&self) -> bool {
        files::any(&self.dir)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::Mutex;

    use sylo_crypto_native::soft::verifies;
    use zeroize::Zeroizing;

    use super::Moving;
    use crate::keys::soft::{Presence, SoftKeys};
    use crate::keys::{Biometrics, Checked, Level, Made, Purpose, Refusal, Store};

    /// The system's store, with keys of its own and the calls it was asked to make recorded. It answers `NoKey` for any alias it lacks.
    #[derive(Default)]
    struct Fake {
        keys: Mutex<Vec<String>>,
        blobs: Mutex<Vec<(String, Vec<u8>)>>,
        made: Mutex<Vec<(String, Purpose)>>,
    }

    struct FakeCheck;

    impl Checked for FakeCheck {
        fn sign(&mut self, _alias: &str, _message: &[u8]) -> Result<Vec<u8>, Refusal> {
            Err(Refusal::NoKey)
        }
    }

    impl Store for Fake {
        fn generate(&self, alias: &str, purpose: Purpose) -> Result<Made, Refusal> {
            self.made.lock().unwrap().push((alias.to_owned(), purpose));
            self.keys.lock().unwrap().push(alias.to_owned());
            Ok(Made { public: [4; 65], level: Level::SecureEnclave })
        }
        fn public(&self, alias: &str) -> Result<Option<[u8; 65]>, Refusal> {
            Ok(self.keys.lock().unwrap().iter().any(|each| each == alias).then_some([4; 65]))
        }
        fn sign_now(&self, _alias: &str, _message: &[u8]) -> Result<Vec<u8>, Refusal> {
            Err(Refusal::NoKey)
        }
        fn check(&self, _prompt: &str) -> Box<dyn Checked> {
            Box::new(FakeCheck)
        }
        fn agree(&self, _alias: &str, _point: &[u8]) -> Result<Zeroizing<[u8; 32]>, Refusal> {
            Err(Refusal::NoKey)
        }
        fn remove(&self, alias: &str) {
            self.keys.lock().unwrap().retain(|each| each != alias);
        }
        fn store(&self, name: &str, bytes: &[u8]) -> Result<(), Refusal> {
            self.blobs.lock().unwrap().push((name.to_owned(), bytes.to_vec()));
            Ok(())
        }
        fn load(&self, name: &str) -> Result<Option<Vec<u8>>, Refusal> {
            Ok(self.blobs.lock().unwrap().iter().find(|(each, _)| each == name).map(|(_, bytes)| bytes.clone()))
        }
        fn erase(&self, name: &str) {
            self.blobs.lock().unwrap().retain(|(each, _)| each != name);
        }
        fn biometrics(&self) -> Biometrics {
            Biometrics::Available
        }
        fn software_fallback(&self) -> bool {
            false
        }
        fn asks_person(&self, _alias: &str) -> bool {
            false
        }
        fn software_keyed(&self, _alias: &str) -> bool {
            false
        }
    }

    struct Ask;

    impl Presence for Ask {
        fn check(&self, _prompt: &str) -> Result<(), Refusal> {
            Ok(())
        }
    }

    struct Dir(std::path::PathBuf);

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Key files for a development build's device (a background, a passcode and a vault key, and its vault blob), under a fake system store.
    fn moving(name: &str) -> (Moving<Fake>, SoftKeys, Dir) {
        let root = std::env::temp_dir().join(format!("sylo-moving-keys-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let dir = root.join("keys");
        let files = SoftKeys::new(dir.clone(), Arc::new(Ask), true);
        files.generate("sylo.old.background", Purpose::Background).unwrap();
        files.generate("sylo.old.passcode", Purpose::Passcode).unwrap();
        files.generate("sylo.old.vault", Purpose::Vault).unwrap();
        files.store("sylo.vault.old", b"sealed").unwrap();
        (Moving::new(Fake::default(), files.clone(), dir), files, Dir(root))
    }

    fn listing(dir: &std::path::Path) -> Vec<(String, Vec<u8>)> {
        let mut found: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| {
                let entry = entry.unwrap();
                (entry.file_name().to_string_lossy().into_owned(), std::fs::read(entry.path()).unwrap())
            })
            .collect();
        found.sort();
        found
    }

    #[test]
    fn keys_the_system_lacks_resolve_from_the_files() {
        let (keys, files, _dir) = moving("reads");
        let public = files.public("sylo.old.background").unwrap().unwrap();
        assert_eq!(keys.public("sylo.old.background").unwrap(), Some(public));
        let signature = keys.sign_now("sylo.old.background", b"hello").unwrap();
        assert!(verifies(&public, b"hello", &signature));
        let passcode = files.public("sylo.old.passcode").unwrap().unwrap();
        let signed = keys.check("Confirm").sign("sylo.old.passcode", b"one").unwrap();
        assert!(verifies(&passcode, b"one", &signed));
        let other = sylo_crypto_native::soft::SoftKey::generate().unwrap();
        let shared = keys.agree("sylo.old.vault", &other.public().unwrap()).unwrap();
        assert_eq!(*shared, *other.agree(&files.public("sylo.old.vault").unwrap().unwrap()).unwrap());
        assert_eq!(keys.load("sylo.vault.old").unwrap(), Some(b"sealed".to_vec()));
        assert!(keys.asks_person("sylo.old.passcode") && !keys.asks_person("sylo.old.background"));
        assert_eq!(keys.public("sylo.nobody.background").unwrap(), None);
        assert_eq!(keys.sign_now("sylo.nobody.background", b"m"), Err(Refusal::NoKey));
    }

    #[test]
    fn the_systems_key_wins_over_a_file_of_the_same_alias() {
        let (keys, files, _dir) = moving("first");
        keys.generate("sylo.old.background", Purpose::Background).unwrap();
        assert_eq!(keys.public("sylo.old.background").unwrap(), Some([4; 65]));
        assert_ne!(files.public("sylo.old.background").unwrap(), Some([4; 65]));
        keys.store("sylo.vault.old", b"new").unwrap();
        assert_eq!(keys.load("sylo.vault.old").unwrap(), Some(b"new".to_vec()));
    }

    #[test]
    fn nothing_new_is_written_to_the_files_and_the_system_answers_for_biometrics() {
        let (keys, _files, dir) = moving("writes");
        let before = listing(&dir.0.join("keys"));
        keys.generate("sylo.new.biometric", Purpose::Biometric).unwrap();
        keys.generate("sylo.new.vault", Purpose::Vault).unwrap();
        keys.store("sylo.vault.new", b"sealed").unwrap();
        assert_eq!(listing(&dir.0.join("keys")), before, "the files are byte for byte what they were");
        assert_eq!(keys.primary.made.lock().unwrap().len(), 2, "both keys went to the system's store");
        assert_eq!(keys.biometrics(), Biometrics::Available, "the system's answer, not the files' unavailable");
        assert!(!keys.software_fallback());
    }

    #[test]
    fn the_old_aliases_go_when_removed_and_the_fallback_ends_with_them() {
        let (keys, _files, dir) = moving("removal");
        assert!(keys.legacy());
        for role in ["background", "passcode", "vault"] {
            keys.remove(&format!("sylo.old.{role}"));
        }
        assert!(keys.legacy(), "the vault's blob is still there");
        keys.erase("sylo.vault.old");
        assert!(!keys.legacy());
        assert_eq!(keys.public("sylo.old.background").unwrap(), None);
        assert!(!Moving::<Fake>::wanted(&dir.0.join("keys")));
    }

    #[test]
    fn the_files_are_wanted_only_while_a_key_or_blob_is_in_them() {
        let root = std::env::temp_dir().join(format!("sylo-moving-keys-wanted-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let _guard = Dir(root.clone());
        assert!(!Moving::<Fake>::wanted(&root.join("keys")), "no folder");
        std::fs::create_dir_all(root.join("keys")).unwrap();
        std::fs::write(root.join("keys/.tmp"), b"x").unwrap();
        assert!(!Moving::<Fake>::wanted(&root.join("keys")), "an empty folder, or a temp file alone");
        std::fs::write(root.join("keys/sylo.a.background.key"), b"x").unwrap();
        assert!(Moving::<Fake>::wanted(&root.join("keys")));
    }
}
