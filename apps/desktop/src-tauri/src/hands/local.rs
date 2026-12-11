//! The runtime's door on this Mac, for a host whose Sylo lives here (the device-host spec, rules 89 and 92): the loopback port and the
//! per-boot secret the background process writes to `local.json` in the home's folder, 0600, at each start of the runtime. The host reads the
//! file natively before every attempt, never from a page, a frame or the model, and takes it only as the person's own regular file, never
//! through a link, mode 0600, holding exactly a port and a secret of 32 bytes. The secret is a credential: nothing here prints or logs it.
//! A PC reads the same file under the same rules, a DACL of the person's alone standing for the mode.

use std::fmt;
use std::path::Path;

use serde::Deserialize;

use super::b64u;

/// The most the file holds: a port and a secret in base64url, with room to spare.
#[cfg_attr(not(any(unix, windows)), allow(dead_code))]
const MAX_FILE: u64 = 256;
/// The secret's length, in bytes.
const SECRET_BYTES: usize = 32;
/// The one address the runtime listens on, and its hands' path.
const LOOPBACK: &str = "127.0.0.1";
const PATH: &str = "/host";
/// The header the secret goes in.
pub const HEADER: &str = "Sylo-Local";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    port: u16,
    secret: String,
}

/// Where the runtime listens, and the secret of this start of the background process.
#[derive(Clone, PartialEq, Eq)]
pub struct Door {
    port: u16,
    secret: String,
}

impl Door {
    /// The WebSocket address of the runtime's hands on this Mac.
    pub fn url(&self) -> String {
        format!("ws://{LOOPBACK}:{}{PATH}", self.port)
    }

    /// The secret, in base64url, for the `Sylo-Local` header alone.
    pub fn secret(&self) -> &str {
        &self.secret
    }

    /// The loopback port, which a PC's host checks the runtime alone listens on before it connects.
    #[cfg(windows)]
    pub const fn port(&self) -> u16 {
        self.port
    }

    /// Whether `other` is another start of the background process: its secret differs (rule 92).
    pub fn restarted_since(&self, other: &Self) -> bool {
        self.secret != other.secret
    }

    /// The door the file's text says: a port of 1 or more and a secret of 32 bytes in base64url, and nothing else.
    pub fn parse(text: &str) -> Option<Self> {
        let file: File = serde_json::from_str(text).ok()?;
        let secret = b64u::decode(&file.secret).ok()?;
        (file.port != 0 && secret.len() == SECRET_BYTES).then_some(Self { port: file.port, secret: file.secret })
    }
}

// A door holds a credential: its debug form says only where it is.
impl fmt::Debug for Door {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("Door").field("port", &self.port).finish_non_exhaustive()
    }
}

/// The door the file at `path` gives, when it is the person's own regular file, 0600, not a link, and holds a door; none otherwise, as when the
/// runtime isn't listening and the background process removed it.
#[cfg(unix)]
pub fn read(path: &Path) -> Option<Door> {
    use std::io::Read as _;
    use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _};
    let mut file = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW).open(path).ok()?;
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() || metadata.uid() != own_uid() || metadata.mode() & 0o077 != 0 || metadata.len() > MAX_FILE {
        return None;
    }
    let mut text = String::new();
    file.by_ref().take(MAX_FILE).read_to_string(&mut text).ok()?;
    Door::parse(&text)
}

/// This process's effective user.
#[cfg(unix)]
#[allow(unsafe_code, reason = "the process's own user is a C call")]
fn own_uid() -> u32 {
    // SAFETY: geteuid takes nothing and cannot fail.
    unsafe { libc::geteuid() }
}

/// The door the file at `path` gives on a PC, under the same rules as a Mac's: the person's own regular file, no reparse point, its DACL this user
/// alone where a Mac's mode is 0600, all looked at on the handle it is read through (`private::read_private`).
#[cfg(windows)]
pub fn read(path: &Path) -> Option<Door> {
    use std::io::Read as _;
    let mut file = crate::home::private::read_private(path).ok()?;
    if file.metadata().ok()?.len() > MAX_FILE {
        return None;
    }
    let mut text = String::new();
    file.by_ref().take(MAX_FILE).read_to_string(&mut text).ok()?;
    Door::parse(&text)
}

/// No other system hosts a Sylo: there is no door.
#[cfg(not(any(unix, windows)))]
pub fn read(_path: &Path) -> Option<Door> {
    None
}

#[cfg(test)]
mod tests {
    use super::Door;
    use crate::hands::b64u;

    fn secret(byte: u8) -> String {
        b64u::encode(&[byte; 32])
    }

    #[test]
    fn takes_a_port_and_a_secret_of_32_bytes_and_nothing_else() {
        let door = Door::parse(&format!(r#"{{"port":51234,"secret":"{}"}}"#, secret(7))).expect("a door");
        assert_eq!(door.url(), "ws://127.0.0.1:51234/host");
        assert_eq!(door.secret(), secret(7));
        assert!(!format!("{door:?}").contains(&secret(7)), "the secret is never printed");
        for refused in [
            String::new(),
            format!(r#"{{"port":0,"secret":"{}"}}"#, secret(7)),
            format!(r#"{{"port":70000,"secret":"{}"}}"#, secret(7)),
            format!(r#"{{"port":51234,"secret":"{}"}}"#, b64u::encode(&[7; 31])),
            String::from(r#"{"port":51234,"secret":"not base64url!"}"#),
            format!(r#"{{"port":51234,"secret":"{}","host":"192.0.2.7"}}"#, secret(7)),
            format!(r#"{{"secret":"{}"}}"#, secret(7)),
        ] {
            assert_eq!(Door::parse(&refused), None, "{refused}");
        }
    }

    #[test]
    fn a_new_secret_is_a_new_start() {
        let first = Door::parse(&format!(r#"{{"port":51234,"secret":"{}"}}"#, secret(7))).expect("a door");
        let moved = Door::parse(&format!(r#"{{"port":51999,"secret":"{}"}}"#, secret(7))).expect("a door");
        let again = Door::parse(&format!(r#"{{"port":51234,"secret":"{}"}}"#, secret(8))).expect("a door");
        assert!(!moved.restarted_since(&first), "a port alone is no new start");
        assert!(again.restarted_since(&first));
    }

    #[cfg(unix)]
    #[test]
    fn reads_only_the_persons_own_private_file_never_through_a_link() {
        use super::read;
        use crate::hands::testing::TempDir;
        use std::fs;
        use std::os::unix::fs::PermissionsExt as _;
        let dir = TempDir::new("local-door");
        let path = dir.path().join("local.json");
        assert_eq!(read(&path), None, "no file while the runtime doesn't listen");
        fs::write(&path, format!(r#"{{"port":51234,"secret":"{}"}}"#, secret(7))).expect("written");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).expect("mode");
        assert_eq!(read(&path), None, "a file others may read");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).expect("mode");
        assert_eq!(read(&path).map(|door| door.url()), Some(String::from("ws://127.0.0.1:51234/host")));
        let link = dir.path().join("link.json");
        std::os::unix::fs::symlink(&path, &link).expect("a link");
        assert_eq!(read(&link), None, "never through a link");
    }

    // A PC's file under a Mac's rules: another user's file is refused by `private::read_private`, whose own test reads one as someone else.
    #[cfg(windows)]
    #[test]
    fn a_pc_reads_only_the_persons_own_private_file_never_through_a_link() {
        use std::io::Write as _;
        use std::path::Path;

        use super::read;
        use crate::hands::testing::TempDir;
        use crate::home::private::{new_file, tests::opened_up};

        let write = |path: &Path, text: &str| new_file(path).expect("made").write_all(text.as_bytes()).expect("written");
        let dir = TempDir::new("local-door-pc");
        let path = dir.path().join("local.json");
        assert_eq!(read(&path), None, "no file while the runtime doesn't listen");
        let door = format!(r#"{{"port":51234,"secret":"{}"}}"#, secret(7));
        write(&path, &door);
        assert_eq!(read(&path).map(|door| door.url()), Some(String::from("ws://127.0.0.1:51234/host")));
        assert_eq!(read(&path).map(|door| door.port()), Some(51234));
        let link = dir.path().join("link.json");
        if std::os::windows::fs::symlink_file(&path, &link).is_ok() {
            assert_eq!(read(&link), None, "never through a link");
        }
        opened_up(&path);
        assert_eq!(read(&path), None, "a file others may read");

        let (elsewhere, junction) = (dir.path().join("elsewhere"), dir.path().join("junction.json"));
        std::fs::create_dir(&elsewhere).expect("a folder");
        let made = std::process::Command::new("cmd").arg("/C").arg("mklink").arg("/J").arg(&junction).arg(&elsewhere).output().expect("cmd runs");
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
        assert_eq!(read(&junction), None, "a reparse point, never followed");
        assert_eq!(read(dir.path()), None, "a folder");

        let large = dir.path().join("large.json");
        write(&large, &format!("{door}{}", " ".repeat(300)));
        assert!(Door::parse(&format!("{door}{}", " ".repeat(300))).is_some(), "a door but for its size");
        assert_eq!(read(&large), None, "past the most the file holds");
        for (name, text) in [("short.json", String::from(r#"{"port":51234}"#)), ("more.json", format!(r#"{{"port":51234,"secret":"{}","pid":4}}"#, secret(7)))]
        {
            let path = dir.path().join(name);
            write(&path, &text);
            assert_eq!(read(&path), None, "{text}: exactly a door, as a Mac reads it");
        }
    }
}
