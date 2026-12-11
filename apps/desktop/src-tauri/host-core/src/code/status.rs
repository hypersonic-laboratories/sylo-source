//! What the Computers list and Remote's environments show of the person's own Claude Code on this Mac (spec 1.3, `code_status`): installed,
//! its version, and whether they are signed in, as the program itself says by `claude auth status`. Nothing here reads a token, the Keychain
//! or a file of the program's: it asks the program, runs it with the environment of a run (the person's own sign-in and gateway variables, rule 42), and reads a yes or no and the kind of way in.

use std::path::Path;

use crate::harness::{self, Login};

/// The program on this Mac.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HostStatus {
    pub installed: bool,
    pub version: Option<String>,
    /// `None` when the program didn't say.
    pub signed_in: Option<bool>,
    /// The kind of sign-in, in the program's own word (`claude.ai`, `console`, ...), when signed in.
    pub kind: Option<String>,
}

/// The status of the person's `claude`, found where the installers put it (rule 42). `home` is the person's home folder.
pub fn host_status(home: &Path) -> HostStatus {
    let Some(found) = harness::find_claude(home) else {
        return HostStatus { installed: false, version: None, signed_in: None, kind: None };
    };
    let (signed_in, kind) = match harness::login(&found, home) {
        Login::SignedIn(kind) => (Some(true), Some(kind)),
        Login::SignedOut => (Some(false), None),
        Login::Unknown => (None, None),
    };
    HostStatus { installed: true, version: Some(found.version.clone()), signed_in, kind }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    use super::{HostStatus, host_status};
    use crate::code::rig::{FAKE, Rig};
    use crate::testing::TempDir;

    fn home_with(program: &str) -> TempDir {
        let home = TempDir::new("st");
        home.make_dir(".local/bin");
        home.write(".local/bin/claude", program);
        fs::set_permissions(home.path().join(".local/bin/claude"), fs::Permissions::from_mode(0o755)).expect("executable");
        home
    }

    #[test]
    fn a_program_that_is_signed_in_is_said_so_with_its_version_and_kind_of_sign_in() {
        let rig = Rig::new();
        assert_eq!(
            host_status(rig.home.path()),
            HostStatus { installed: true, version: Some(String::from("9.9.9")), signed_in: Some(true), kind: Some(String::from("claude.ai")) }
        );
    }

    #[test]
    fn nothing_of_the_account_is_kept() {
        // The fake's answer carries an address; the status holds a yes and a kind and nothing else.
        let rig = Rig::new();
        let status = host_status(rig.home.path());
        assert!(!format!("{status:?}").contains("someone@example.com"));
    }

    #[test]
    fn a_program_that_is_signed_out_or_says_nothing_clear_is_told_apart() {
        let out = home_with(&FAKE.replace("\"loggedIn\":true", "\"loggedIn\":false"));
        assert_eq!(host_status(out.path()).signed_in, Some(false));
        assert_eq!(host_status(out.path()).kind, None);
        let unclear = home_with(&FAKE.replace(r#"echo '{"loggedIn":true,"authMethod":"claude.ai","email":"someone@example.com"}'"#, "echo 'not json'"));
        let status = host_status(unclear.path());
        assert!(status.installed);
        assert_eq!((status.signed_in, status.kind), (None, None));
    }

    #[test]
    fn a_mac_without_the_program_says_it_is_not_installed() {
        let home = TempDir::new("st-none");
        assert_eq!(host_status(home.path()), HostStatus { installed: false, version: None, signed_in: None, kind: None });
    }
}
