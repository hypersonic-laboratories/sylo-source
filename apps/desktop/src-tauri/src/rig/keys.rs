//! The rig's keys: software keys in files under the rig's own folder, never the Keychain or the Secure Enclave (`keys::macos`). The page makes its
//! platform device on them, and the host signs with them (`Mac::signer` reads them from the `Native` the rig manages).

use std::path::PathBuf;
use std::sync::Arc;

use crate::keys::soft::{Presence, SoftKeys};
use crate::keys::{Keys, Refusal};

/// Says yes to every check of the person, for the rig's throwaway device only: there is no person at a headless rig. Logs that it was asked, with no words.
pub struct RigPresence;

impl Presence for RigPresence {
    fn check(&self, _prompt: &str) -> Result<(), Refusal> {
        crate::hands::log::event("rig.presence", &[]);
        Ok(())
    }
}

/// The rig's keys, kept in files in `dir`.
pub fn keys(dir: PathBuf) -> Keys {
    Keys::new(Box::new(SoftKeys::new(dir, Arc::new(RigPresence), true)))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::keys;

    #[test]
    fn rig_keys_are_files() {
        let dir = sylo_host_core::testing::TempDir::new("rig-keys");
        let rig = keys(dir.path().join("keys"));
        let made = rig.generate("rig-test", "background");
        assert_eq!(made.get("ok"), Some(&json!(true)), "{made}");
        let signed = rig.sign_now("rig-test", b"a message");
        assert_eq!(signed.get("ok"), Some(&json!(true)), "{signed}");
        let files = std::fs::read_dir(dir.path().join("keys")).expect("the keys' folder").count();
        assert!(files > 0, "the keys are in files");
        assert!(rig.system().software_keyed("rig-test"), "the store is software's, not the Secure Enclave's");
    }
}
