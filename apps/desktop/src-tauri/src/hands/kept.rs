//! Where a linked device keeps its link between launches: `link.json` in the host's own folder, beside the settings and never in them. It
//! holds the account pin and the host's identity, whose secret is a credential, so it is the person's alone (mode 0600, in a folder of
//! mode 0700 that no op reads: it is under the home folder's Library), written atomically, and never logged. Read strictly and failing
//! closed: a file that isn't exactly a link this version wrote, for the environment this build connects to, is no link, and the device
//! connects to nothing until the person links it again.
//!
//! Where the system has a place for the secret apart from the file (`Secrets`: the Keychain, on a Mac build signed by a team, whose builds
//! all read what the last one kept), the secret goes there and the file (version 2) says so instead of holding it, in that place's own word; a
//! version 1 file found on such a build moves its secret there and is written again without it. A version 2 file whose secret isn't where it
//! says, or that names a place this build doesn't keep secrets in, is no link. A place that can't keep the secret leaves it in the file.

use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};

use serde_json::{Value, json};

use super::b64u;
use super::link::Link;
use super::log;
use super::policy::exact_members;

/// The link's file, in the host's own folder.
pub const LINK_FILE: &str = "link.json";
/// The file's format version: 1 holds the secret, 2 says it is kept apart. Any other is read as no link.
pub const VERSION: u64 = 1;
pub const VERSION_APART: u64 = 2;
/// The device a link was made under, kept in a file of its own beside the link's: the previous build reads `link.json` strictly (exactly
/// the members it wrote), so a member added there would make a build rolled back to it find no link. This file is read only by this
/// build, names the host it is for, and a link whose host it doesn't name has no device recorded (an earlier link's file left behind, or
/// one a rolled-back build made since).
pub const DEVICE_FILE: &str = "link-device";
/// What the page last named for this link to sign as: the tag its keys were made under and the head it verified, in a file of its own beside the
/// link's, so a host started with no page names its signer from it. Nothing secret is in it (a key tag and a signed public bundle head); it is the
/// person's alone (0600), read strictly, only by this build, and it names the host it is for.
pub const NAMED_FILE: &str = "link-named";
// A bundle head is at most 64 KiB, and base64url makes it a third larger.
const MAX_NAMED: u64 = 98_304;
/// What a version 2 file's link says in place of its secret, for a place that doesn't say its own word.
const APART: &str = "keychain";
/// How the name of a temporary file `replace_file` writes ends.
const TEMP_END: &str = ".tmp";

/// Where a linked device keeps its secret apart from its file, by its host id.
pub trait Secrets: Send + Sync {
    /// What a version 2 file says in place of its secret when it is kept here: a file that says another place's word is no link for this one.
    fn word(&self) -> &'static str {
        APART
    }
    /// Keeps `secret` for `host`, replacing any; false when it couldn't.
    fn keep(&self, host: &str, secret: &str) -> bool;
    fn read(&self, host: &str) -> Option<String>;
    fn forget(&self, host: &str);
}
// A link is a few hundred bytes: a larger file is not one the host wrote.
const MAX_FILE: u64 = 4096;

/// How the link was found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Found {
    /// No file: the device was never linked, or was unlinked.
    Nothing,
    Linked,
    /// A file the host can't read as a link, or a link made in another environment: the device isn't linked.
    Unreadable,
}

/// Reads the link at `path` for a build that connects to `env`, failing closed: anything but a valid file of that environment is no link.
pub fn read(path: &Path, env: &str) -> (Link, Found) {
    read_with(path, env, None)
}

/// As [`read`], with the secret kept apart in `secrets` where there is a place for it. A link whose file still held its secret moves it.
pub fn read_with(path: &Path, env: &str, secrets: Option<&dyn Secrets>) -> (Link, Found) {
    sweep(path);
    let (link, found, apart) = read_file(path, env, secrets);
    if let (Some(secrets), Found::Linked, false) = (secrets, found, apart) {
        // Best effort: a file that can't be written again keeps working as it was.
        let _ = write_with(path, env, &link, Some(secrets));
    }
    (link, found)
}

fn read_file(path: &Path, env: &str, secrets: Option<&dyn Secrets>) -> (Link, Found, bool) {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return (Link::Unlinked, Found::Nothing, false),
        Err(_) => return (Link::Unlinked, Found::Unreadable, false),
    };
    let mut bytes = Vec::new();
    let read = file.take(MAX_FILE + 1).read_to_end(&mut bytes);
    match read.ok().filter(|_| bytes.len() as u64 <= MAX_FILE).and_then(|_| parse(&bytes, env, secrets)) {
        Some((link, apart)) => (with_device(link, path), Found::Linked, apart),
        None => (Link::Unlinked, Found::Unreadable, false),
    }
}

/// The link a file holds, and whether its secret was kept apart.
fn parse(bytes: &[u8], env: &str, secrets: Option<&dyn Secrets>) -> Option<(Link, bool)> {
    let value: Value = serde_json::from_slice(bytes).ok()?;
    let members = exact_members(&value, &["version", "env", "link"])?;
    if members.get("env")?.as_str()? != env {
        return None;
    }
    let kept = members.get("link")?;
    match members.get("version")?.as_u64()? {
        VERSION => Link::from_kept(kept).map(|link| (link, false)),
        VERSION_APART => {
            let (secrets, mut kept) = (secrets?, kept.as_object()?.clone());
            if kept.remove("secretIn")?.as_str()? != secrets.word() || kept.contains_key("secret") {
                return None;
            }
            let secret = secrets.read(kept.get("hostId")?.as_str()?)?;
            kept.insert(String::from("secret"), Value::String(secret));
            Link::from_kept(&Value::Object(kept)).map(|link| (link, true))
        }
        _ => None,
    }
}

/// The link with the device its side file records for it, when that file names this link's host.
fn with_device(link: Link, path: &Path) -> Link {
    let Link::Linked { pin, identity } = link else {
        return link;
    };
    let device = read_device(&device_path(path), identity.host_id());
    Link::Linked { pin, identity: identity.with_device(device) }
}

/// Writes down that the page named the device under `tag` with `head` (base64url) for the host `host`, in the folder `dir`.
pub fn write_named(dir: &Path, host: &str, tag: &str, head: &str) -> io::Result<()> {
    let record = serde_json::to_vec(&json!({"hostId": host, "tag": tag, "head": head}))?;
    if record.len() as u64 > MAX_NAMED {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "too large"));
    }
    let (fresh, path) = (dir.join(format!("{NAMED_FILE}.new")), dir.join(NAMED_FILE));
    let _ = fs::remove_file(&fresh);
    let written = crate::home::private::write_whole(&fresh, &path, &record);
    if written.is_err() {
        let _ = fs::remove_file(&fresh);
    }
    written
}

/// The tag and head the file in `dir` records for the host `host`: none for a file that is missing, isn't private, isn't exactly that record, or is
/// another host's.
pub fn read_named(dir: &Path, host: &str) -> Option<(String, String)> {
    let mut bytes = Vec::new();
    super::sealed::private_read(&dir.join(NAMED_FILE)).ok()?.take(MAX_NAMED + 1).read_to_end(&mut bytes).ok().filter(|_| bytes.len() as u64 <= MAX_NAMED)?;
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    let members = exact_members(&value, &["hostId", "tag", "head"])?;
    (members.get("hostId")?.as_str()? == host).then_some(())?;
    Some((String::from(members.get("tag")?.as_str()?), String::from(members.get("head")?.as_str()?)))
}

/// Forgets what was named.
pub fn forget_named(dir: &Path) {
    let _ = fs::remove_file(dir.join(NAMED_FILE));
    let _ = fs::remove_file(dir.join(format!("{NAMED_FILE}.new")));
}

fn device_path(path: &Path) -> std::path::PathBuf {
    path.with_file_name(DEVICE_FILE)
}

/// The device the side file at `path` records for the host `host`: none for a file that is missing, isn't exactly that record, or is
/// another host's.
fn read_device(path: &Path, host: &str) -> Option<[u8; 16]> {
    let bytes = fs::read(path).ok().filter(|bytes| bytes.len() as u64 <= MAX_FILE)?;
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    let members = exact_members(&value, &["hostId", "device"])?;
    if members.get("hostId")?.as_str()? != host {
        return None;
    }
    <[u8; 16]>::try_from(b64u::decode(members.get("device")?.as_str()?).ok()?).ok()
}

/// The host id a link's file names, read loosely, so its secret can be forgotten with it.
fn host_of(path: &Path) -> Option<String> {
    let bytes = fs::read(path).ok().filter(|bytes| bytes.len() as u64 <= MAX_FILE)?;
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    value.get("link")?.get("hostId")?.as_str().map(str::to_owned)
}

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);
/// Held while a temporary file is written and renamed, and while the files left behind are removed, so neither happens during the other.
static TEMPORARIES: Mutex<()> = Mutex::new(());

/// How the name of every temporary file written for the file `name` starts.
fn temp_start(name: &str) -> String {
    format!(".{name}.")
}

/// Removes the temporary files a write that never finished left beside the link at `path`, the link's own and its device record's. Nothing else
/// removes one after a crash or a power cut, and one written for a link that held its secret holds that secret. A write under way in this
/// process is waited for (`TEMPORARIES`): removing its file from under it would fail the write. No other process writes this folder's link.
fn sweep(path: &Path) {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return;
    };
    let _held = TEMPORARIES.lock().unwrap_or_else(PoisonError::into_inner);
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let starts = [temp_start(&name.to_string_lossy()), temp_start(DEVICE_FILE)];
    for entry in entries.flatten() {
        let found = entry.file_name();
        let found = found.to_string_lossy();
        if found.ends_with(TEMP_END) && starts.iter().any(|start| found.starts_with(start.as_str())) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Keeps `link`, made in the environment `env`, at `path`: a linked device's file is written whole, a new file (mode 0600) flushed and
/// renamed over the old, so a crash leaves the link it had or the new one; a device that isn't linked keeps no file.
pub fn write(path: &Path, env: &str, link: &Link) -> io::Result<()> {
    write_with(path, env, link, None)
}

/// As [`write`], with the secret kept apart in `secrets` where there is a place for it: the file then holds no secret. Unlinking forgets the
/// secret kept for the file's host too.
pub fn write_with(path: &Path, env: &str, link: &Link, secrets: Option<&dyn Secrets>) -> io::Result<()> {
    let Some(mut kept) = link.kept() else {
        if let (Some(secrets), Some(host)) = (secrets, host_of(path)) {
            secrets.forget(&host);
        }
        sweep(path);
        let _ = fs::remove_file(device_path(path));
        return match fs::remove_file(path) {
            // A file that can't be removed is emptied instead, where that can be done: an empty file is no link, so the secret is gone
            // and the next start finds the device unlinked, as the person left it.
            Err(error) if error.kind() != io::ErrorKind::NotFound => OpenOptions::new().write(true).truncate(true).open(path)?.sync_all(),
            _ => Ok(()),
        };
    };
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a file's path"));
    };
    let mut version = VERSION;
    if let Some(secrets) = secrets {
        let (host, secret) = (kept.get("hostId").and_then(Value::as_str), kept.get("secret").and_then(Value::as_str));
        if let (Some(host), Some(secret)) = (host, secret)
            && secrets.keep(host, secret)
            && let Some(members) = kept.as_object_mut()
        {
            members.remove("secret");
            members.insert(String::from("secretIn"), Value::String(String::from(secrets.word())));
            version = VERSION_APART;
        } else {
            // The link is kept all the same, its secret in the file: a device that works is never left unlinked, and the next start tries again.
            log::event("hands.link_secret_plain", &[]);
        }
    }
    let bytes = serde_json::to_vec(&json!({"version": version, "env": env, "link": kept})).map_err(io::Error::other)?;
    replace_file(dir, name, &bytes)?;
    // After the link itself, so a crash between the two leaves a link with no device recorded (it is recorded again at its first settled
    // hello) and never a device recorded for a link that isn't kept. A device that can't be written leaves the link as it was.
    if let Link::Linked { identity, .. } = link
        && let Some(device) = identity.device()
    {
        let record = json!({"hostId": identity.host_id(), "device": b64u::encode(&device)});
        if let Ok(record) = serde_json::to_vec(&record)
            && replace_file(dir, std::ffi::OsStr::new(DEVICE_FILE), &record).is_err()
        {
            let _ = fs::remove_file(device_path(path));
        }
    } else {
        let _ = fs::remove_file(device_path(path));
    }
    Ok(())
}

/// Writes `bytes` as the file `name` in `dir`: a new file (mode 0600) flushed and renamed over the old, so a crash leaves the file it had
/// or the new one, and its folder flushed with it.
fn replace_file(dir: &Path, name: &std::ffi::OsStr, bytes: &[u8]) -> io::Result<()> {
    let start = temp_start(&name.to_string_lossy());
    let _held = TEMPORARIES.lock().unwrap_or_else(PoisonError::into_inner);
    let temp = dir.join(format!("{start}{}.{}{TEMP_END}", std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed)));
    let written = (|| {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temp, dir.join(name))?;
        // The rename itself reaches the disk only with its folder.
        #[cfg(unix)]
        fs::File::open(dir)?.sync_all()?;
        Ok(())
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::json;

    use super::{DEVICE_FILE, Found, LINK_FILE, NAMED_FILE, Secrets, forget_named, read, read_named, read_with, write, write_named, write_with};
    use crate::hands::link::Link;
    use crate::hands::link::tests::{ENV, linked};
    use crate::hands::testing::TempDir;

    #[test]
    fn a_link_is_kept_whole_and_private_and_read_back() {
        let dir = TempDir::new("kept");
        let path = dir.path().join(LINK_FILE);
        assert_eq!(read(&path, ENV), (Link::Unlinked, Found::Nothing));
        let (link, _) = linked(1);
        write(&path, ENV, &link).expect("kept");
        assert_eq!(read(&path, ENV), (link.clone(), Found::Linked));
        let (other, _) = linked(2);
        write(&path, ENV, &other).expect("kept over the old one");
        assert_eq!(read(&path, ENV), (other, Found::Linked));
        let names: Vec<String> =
            fs::read_dir(dir.path()).expect("the folder").map(|entry| entry.expect("an entry").file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, [LINK_FILE], "no temporary file left");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).expect("the file").permissions().mode() & 0o777, 0o600);
        }
        // Unlinked, the device keeps no file, and forgetting twice is no failure.
        write(&path, ENV, &Link::Unlinked).expect("forgotten");
        assert!(!path.exists());
        write(&path, ENV, &Link::Unlinked).expect("nothing to forget");
        assert_eq!(read(&path, ENV), (Link::Unlinked, Found::Nothing));
        assert!(write(&dir.path().join("missing").join(LINK_FILE), ENV, &link).is_err(), "a folder that isn't there keeps nothing");
    }

    // Unlinking must not leave a link for the next start to find, also in a folder that lets no file be removed.
    #[cfg(unix)]
    #[test]
    fn a_link_that_cant_be_removed_is_emptied() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new("kept-emptied");
        let path = dir.path().join(LINK_FILE);
        let (link, _) = linked(1);
        write(&path, ENV, &link).expect("kept");
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o500)).expect("a folder nothing can be removed from");
        let forgotten = write(&path, ENV, &Link::Unlinked);
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700)).expect("the folder as it was");
        forgotten.expect("forgotten");
        // Whoever may remove it all the same (root) leaves no file; anyone else leaves an empty one.
        assert!(fs::read(&path).ok().is_none_or(|bytes| bytes.is_empty()), "nothing of the link is left");
        assert_ne!(read(&path, ENV).1, Found::Linked);
        assert_eq!(read(&path, ENV).0, Link::Unlinked);
    }

    #[test]
    fn a_file_that_isnt_a_link_fails_closed() {
        let dir = TempDir::new("kept-fails-closed");
        let path = dir.path().join(LINK_FILE);
        let (link, _) = linked(1);
        let good = json!({"version": 1, "env": ENV, "link": link.kept()});
        fs::write(&path, good.to_string()).expect("a file");
        assert_eq!(read(&path, ENV).1, Found::Linked);
        // A link made by a build for another environment is no link for this one: its account is another Sylo's.
        assert_eq!(read(&path, "local"), (Link::Unlinked, Found::Unreadable));
        let mut other_version = good.clone();
        other_version["version"] = json!(2);
        let mut unknown = good.clone();
        unknown["edge"] = json!("wss://example.com/connect");
        let mut no_env = good.clone();
        no_env.as_object_mut().expect("the file").remove("env");
        let mut other_env = good.clone();
        other_env["env"] = json!(["staging"]);
        let mut no_secret = good.clone();
        no_secret["link"].as_object_mut().expect("the link").remove("secret");
        let mut other_slot = good.clone();
        other_slot["link"]["slot"] = json!("spare");
        for text in [
            other_version.to_string(),
            unknown.to_string(),
            no_env.to_string(),
            other_env.to_string(),
            no_secret.to_string(),
            other_slot.to_string(),
            json!({"version": 1, "env": ENV}).to_string(),
            json!({"version": 1, "env": ENV, "link": null}).to_string(),
            String::new(),
            String::from("not json"),
            String::from("[]"),
            format!("{good} trailing"),
            good.to_string()[..40].to_owned(),
            format!("{}{}", good, " ".repeat(4096)),
        ] {
            fs::write(&path, &text).expect("a file");
            assert_eq!(read(&path, ENV), (Link::Unlinked, Found::Unreadable), "{}", text.chars().take(60).collect::<String>());
        }
        fs::remove_file(&path).expect("no file");
        fs::create_dir(&path).expect("a folder in its place");
        assert_eq!(read(&path, ENV).1, Found::Unreadable);
        // A link that can't be put in its place is kept nowhere: the file written for it, which held the secret, is gone.
        assert!(write(&path, ENV, &link).is_err());
        let left: Vec<_> = fs::read_dir(dir.path()).expect("the folder").map(|entry| entry.expect("an entry").file_name()).collect();
        assert_eq!(left, [LINK_FILE]);
    }

    /// A place for secrets kept apart, as the Keychain is to a build signed by a team.
    #[derive(Default)]
    struct Kept(std::sync::Mutex<std::collections::HashMap<String, String>>);

    impl Secrets for Kept {
        fn keep(&self, host: &str, secret: &str) -> bool {
            self.0.lock().unwrap().insert(host.to_owned(), secret.to_owned());
            true
        }

        fn read(&self, host: &str) -> Option<String> {
            self.0.lock().unwrap().get(host).cloned()
        }

        fn forget(&self, host: &str) {
            self.0.lock().unwrap().remove(host);
        }
    }

    #[test]
    fn a_secret_kept_apart_leaves_the_file_and_comes_back_with_it() {
        let dir = TempDir::new("kept-apart");
        let path = dir.path().join(LINK_FILE);
        let secrets = Kept::default();
        let (link, _) = linked(1);
        let secret = link.identity().expect("an identity").secret().to_owned();
        write_with(&path, ENV, &link, Some(&secrets)).expect("kept");
        let file: serde_json::Value = serde_json::from_slice(&fs::read(&path).expect("the file")).expect("JSON");
        assert_eq!(file["version"], json!(2));
        assert_eq!(file["link"]["secretIn"], json!("keychain"));
        assert!(file["link"].get("secret").is_none(), "the file holds no secret");
        assert_eq!(secrets.read(link.identity().expect("an identity").host_id()), Some(secret));
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (link.clone(), Found::Linked));
        // Without its secret where the file says, it is no link, and a build with no place for secrets can't read it either.
        assert_eq!(read(&path, ENV), (Link::Unlinked, Found::Unreadable));
        assert_eq!(read_with(&path, ENV, Some(&Kept::default())), (Link::Unlinked, Found::Unreadable));
        // Unlinking forgets the secret with the file.
        write_with(&path, ENV, &Link::Unlinked, Some(&secrets)).expect("forgotten");
        assert!(!path.exists());
        assert!(secrets.0.lock().unwrap().is_empty());
    }

    #[test]
    fn a_file_that_held_its_secret_moves_it_apart_when_read() {
        let dir = TempDir::new("kept-moved");
        let path = dir.path().join(LINK_FILE);
        let (link, _) = linked(2);
        write(&path, ENV, &link).expect("kept with its secret");
        let secrets = Kept::default();
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (link.clone(), Found::Linked));
        let file: serde_json::Value = serde_json::from_slice(&fs::read(&path).expect("the file")).expect("JSON");
        assert!(file["link"].get("secret").is_none() && file["version"] == json!(2), "written again without it");
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (link, Found::Linked));
    }

    /// The same place for secrets under a word of its own, as another system's place says its own.
    struct Worded<'a>(&'a Kept, &'static str);

    impl Secrets for Worded<'_> {
        fn word(&self) -> &'static str {
            self.1
        }

        fn keep(&self, host: &str, secret: &str) -> bool {
            self.0.keep(host, secret)
        }

        fn read(&self, host: &str) -> Option<String> {
            self.0.read(host)
        }

        fn forget(&self, host: &str) {
            self.0.forget(host);
        }
    }

    // Both places hold the secret here, so the word alone decides: a file is a link only for the kind of place it says keeps its secret.
    #[test]
    fn a_file_says_the_word_of_the_place_that_keeps_its_secret_and_is_no_link_for_another() {
        let dir = TempDir::new("kept-word");
        let path = dir.path().join(LINK_FILE);
        let kept = Kept::default();
        let sealed = Worded(&kept, "dpapi");
        let (link, _) = linked(1);
        write_with(&path, ENV, &link, Some(&sealed)).expect("kept");
        let file: serde_json::Value = serde_json::from_slice(&fs::read(&path).expect("the file")).expect("JSON");
        assert_eq!((&file["version"], &file["link"]["secretIn"]), (&json!(2), &json!("dpapi")));
        assert!(file["link"].get("secret").is_none(), "the file holds no secret");
        assert_eq!(read_with(&path, ENV, Some(&sealed)), (link.clone(), Found::Linked));
        assert_eq!(read_with(&path, ENV, Some(&kept)), (Link::Unlinked, Found::Unreadable), "a file that says dpapi, read where the word is keychain");
        write_with(&path, ENV, &link, Some(&kept)).expect("kept");
        assert_eq!(read_with(&path, ENV, Some(&kept)), (link, Found::Linked));
        assert_eq!(read_with(&path, ENV, Some(&sealed)), (Link::Unlinked, Found::Unreadable), "a file that says keychain, read where the word is dpapi");
    }

    /// A place that keeps nothing, as a system whose store refuses.
    struct Refusing;

    impl Secrets for Refusing {
        fn keep(&self, _: &str, _: &str) -> bool {
            false
        }

        fn read(&self, _: &str) -> Option<String> {
            None
        }

        fn forget(&self, _: &str) {}
    }

    #[test]
    fn a_secret_its_place_cant_keep_stays_in_the_file_and_the_link_stands() {
        let dir = TempDir::new("kept-refused");
        let path = dir.path().join(LINK_FILE);
        let (link, _) = linked(1);
        write_with(&path, ENV, &link, Some(&Refusing)).expect("kept");
        let written = fs::read(&path).expect("the file");
        let file: serde_json::Value = serde_json::from_slice(&written).expect("JSON");
        assert_eq!(file["version"], json!(1));
        assert_eq!(file["link"], link.kept().expect("a link"));
        // Every start reads the link and tries the place again; one that keeps moves the secret then.
        assert_eq!(read_with(&path, ENV, Some(&Refusing)), (link.clone(), Found::Linked));
        assert_eq!(fs::read(&path).expect("the file"), written);
        let kept = Kept::default();
        assert_eq!(read_with(&path, ENV, Some(&kept)), (link, Found::Linked));
        let file: serde_json::Value = serde_json::from_slice(&fs::read(&path).expect("the file")).expect("JSON");
        assert!(file["version"] == json!(2) && file["link"].get("secret").is_none());
    }

    // The log's one line for it holds nothing: no host, no word of the place, no count.
    #[test]
    fn a_secret_left_in_the_file_is_logged_with_no_content() {
        let code = include_str!("kept.rs").split("#[cfg(test)]").next().expect("the code");
        assert_eq!(code.matches("log::event(").count(), 1);
        assert!(code.contains(r#"log::event("hands.link_secret_plain", &[]);"#));
    }

    fn names_in(dir: &std::path::Path) -> Vec<String> {
        let mut names: Vec<String> =
            fs::read_dir(dir).expect("the folder").map(|entry| entry.expect("an entry").file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    // A write a crash or a power cut stopped leaves its temporary file, which for a link that held its secret holds the secret.
    #[test]
    fn temporary_files_an_unfinished_write_left_are_removed_at_a_read_and_at_an_unlink_and_nothing_else_is() {
        let dir = TempDir::new("kept-sweep");
        let path = dir.path().join(LINK_FILE);
        let (link, _) = linked(1);
        let whole = json!({"version": 1, "env": ENV, "link": link.kept()}).to_string();
        let left = [".link.json.1.0.tmp", ".link.json.4294967295.18446744073709551615.tmp", ".link-device.1.0.tmp"];
        let others =
            [".link.jsonx.1.0.tmp", ".link.json.1.0.tmpx", "link.json.1.0.tmp", ".link-devices.1.0.tmp", "other.tmp", "link-secret", "link-secret.new"];
        let leave = |names: &[&str]| names.iter().for_each(|name| fs::write(dir.path().join(name), &whole).expect("a file"));
        // With no link at all, and no place for secrets.
        leave(&left);
        leave(&others);
        assert_eq!(read(&path, ENV), (Link::Unlinked, Found::Nothing));
        let mut kept: Vec<String> = others.iter().map(|name| String::from(*name)).collect();
        kept.sort();
        assert_eq!(names_in(dir.path()), kept);
        // With a link and the record of its device, which both stay, as does the place's own file.
        let Link::Linked { pin, identity } = link else { panic!("linked") };
        let made = Link::Linked { pin, identity: identity.with_device(Some([7_u8; 16])) };
        write(&path, ENV, &made).expect("kept");
        leave(&left);
        let secrets = Kept::default();
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (made.clone(), Found::Linked));
        kept.extend([String::from(DEVICE_FILE), String::from(LINK_FILE)]);
        kept.sort();
        assert_eq!(names_in(dir.path()), kept);
        // A file that isn't a link is still no link, and what was left beside it goes all the same.
        fs::write(&path, "not json").expect("a file");
        leave(&left);
        assert_eq!(read(&path, ENV), (Link::Unlinked, Found::Unreadable));
        assert_eq!(names_in(dir.path()), kept);
        // Unlinking leaves nothing of the link behind either.
        write(&path, ENV, &made).expect("kept");
        leave(&left);
        write(&path, ENV, &Link::Unlinked).expect("forgotten");
        kept.retain(|name| name != DEVICE_FILE && name != LINK_FILE);
        assert_eq!(names_in(dir.path()), kept);
    }

    // A reader that looks while a write is under way must not take the write's own temporary file from under it: the link, or the record of
    // its device, would then not be kept.
    #[test]
    fn a_read_during_a_write_removes_nothing_the_write_still_needs() {
        use std::sync::atomic::{AtomicBool, Ordering};

        /// Ends the reader when the writes end, also when one of them failed: the reader would otherwise never stop.
        struct Ended<'a>(&'a AtomicBool);

        impl Drop for Ended<'_> {
            fn drop(&mut self) {
                self.0.store(true, Ordering::Relaxed);
            }
        }

        let dir = TempDir::new("kept-sweep-during");
        let path = dir.path().join(LINK_FILE);
        let (link, _) = linked(1);
        let Link::Linked { pin, identity } = link else { panic!("linked") };
        let made = Link::Linked { pin, identity: identity.with_device(Some([7_u8; 16])) };
        write(&path, ENV, &made).expect("kept");
        let ended = AtomicBool::new(false);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                while !ended.load(Ordering::Relaxed) {
                    let _ = read(&path, ENV);
                }
            });
            let _ended = Ended(&ended);
            for round in 0..300 {
                write(&path, ENV, &made).unwrap_or_else(|error| panic!("round {round}: {error}"));
                assert!(dir.path().join(DEVICE_FILE).exists(), "round {round}: the record of its device was written");
            }
        });
        assert_eq!(read(&path, ENV), (made, Found::Linked));
        assert_eq!(names_in(dir.path()), [DEVICE_FILE, LINK_FILE]);
    }

    #[test]
    fn the_device_a_link_was_made_under_is_kept_beside_it_and_the_link_file_stays_what_the_previous_build_reads() {
        let dir = TempDir::new("kept-device");
        let path = dir.path().join(LINK_FILE);
        let (link, _) = linked(1);
        let Link::Linked { pin, identity } = link else { panic!("linked") };
        let device = [7_u8; 16];
        let made = Link::Linked { pin: pin.clone(), identity: identity.clone().with_device(Some(device)) };
        write(&path, ENV, &made).expect("kept");
        let (back, found) = read(&path, ENV);
        assert_eq!((back.device(), found), (Some(device), Found::Linked));
        assert_eq!(back, made);
        // The file the previous build reads has exactly the members it always had: it fails closed on any other, and a build rolled back to
        // it must still find its link.
        let file: serde_json::Value = serde_json::from_slice(&fs::read(&path).expect("the file")).expect("JSON");
        let mut top: Vec<&String> = file.as_object().expect("an object").keys().collect();
        top.sort();
        assert_eq!(top, ["env", "link", "version"]);
        let mut members: Vec<&String> = file["link"].as_object().expect("the link").keys().collect();
        members.sort();
        assert_eq!(members, ["acct", "hostId", "secret", "slot"]);
        assert_eq!(Link::from_kept(&file["link"]).as_ref().and_then(Link::identity).map(|identity| identity.host_id()), Some(identity.host_id()));
        // The side file is private, and names the host it is for.
        assert!(dir.path().join(DEVICE_FILE).exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(dir.path().join(DEVICE_FILE)).expect("the file").permissions().mode() & 0o777, 0o600);
        }
        // A link that records no device reads as legacy, whatever file is beside it.
        let legacy = Link::Linked { pin: pin.clone(), identity: identity.clone() };
        write(&path, ENV, &legacy).expect("kept");
        assert_eq!(read(&path, ENV).0.device(), None);
        assert!(!dir.path().join(DEVICE_FILE).exists(), "no stale record is left for a link without one");
        // A record another host's link left (a rolled-back build wrote the link since) is no record for this one.
        let (other, _) = linked(2);
        let Link::Linked { identity: other_identity, .. } = other else { panic!("linked") };
        write(&path, ENV, &Link::Linked { pin: pin.clone(), identity: other_identity.with_device(Some(device)) }).expect("kept");
        write_link_only(&path, &legacy);
        assert_eq!(read(&path, ENV).0.device(), None, "the record names another host");
        // Unlinking takes the record with the link.
        write(&path, ENV, &made).expect("kept");
        write(&path, ENV, &Link::Unlinked).expect("forgotten");
        assert!(!dir.path().join(DEVICE_FILE).exists());
        // A record that is not exactly one is none.
        write(&path, ENV, &made).expect("kept");
        for text in ["", "not json", "[]", r#"{"hostId":"x"}"#] {
            fs::write(dir.path().join(DEVICE_FILE), text).expect("a file");
            assert_eq!(read(&path, ENV).0.device(), None, "{text}");
        }
        let record = json!({"hostId": identity.host_id(), "device": crate::hands::b64u::encode(&[1_u8; 15])});
        fs::write(dir.path().join(DEVICE_FILE), record.to_string()).expect("a file");
        assert_eq!(read(&path, ENV).0.device(), None, "a device of the wrong length");
        let record = json!({"hostId": identity.host_id(), "device": crate::hands::b64u::encode(&device), "extra": 1});
        fs::write(dir.path().join(DEVICE_FILE), record.to_string()).expect("a file");
        assert_eq!(read(&path, ENV).0.device(), None, "an unknown member");
    }

    // Only the link's own file, as a build that does not know the record writes it.
    fn write_link_only(path: &std::path::Path, link: &Link) {
        let record = fs::read(path.with_file_name(DEVICE_FILE)).ok();
        write(path, ENV, link).expect("kept");
        if let Some(record) = record {
            fs::write(path.with_file_name(DEVICE_FILE), record).expect("the old record");
        }
    }

    #[test]
    fn a_device_kept_with_a_secret_apart_is_read_back_and_forgotten_with_the_link() {
        let dir = TempDir::new("kept-device-apart");
        let path = dir.path().join(LINK_FILE);
        let secrets = Kept::default();
        let (link, _) = linked(1);
        let Link::Linked { pin, identity } = link else { panic!("linked") };
        let made = Link::Linked { pin, identity: identity.with_device(Some([3_u8; 16])) };
        write_with(&path, ENV, &made, Some(&secrets)).expect("kept");
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (made.clone(), Found::Linked));
        write_with(&path, ENV, &Link::Unlinked, Some(&secrets)).expect("forgotten");
        assert!(!dir.path().join(DEVICE_FILE).exists() && secrets.0.lock().unwrap().is_empty());
    }

    #[test]
    fn what_the_page_named_is_read_back_only_for_its_host_and_only_as_exactly_that_record() {
        let dir = TempDir::new("kept-named");
        assert_eq!(read_named(dir.path(), "host"), None);
        write_named(dir.path(), "host", "tag-1", "aGVhZA").expect("written");
        assert_eq!(read_named(dir.path(), "host"), Some((String::from("tag-1"), String::from("aGVhZA"))));
        assert_eq!(read_named(dir.path(), "other"), None, "another host's link has none named");
        let path = dir.path().join(NAMED_FILE);
        let found = crate::home::private::look(&path).expect("the file");
        assert!(found.file && found.own && found.private, "{found:?}");
        fs::write(&path, br#"{"hostId":"host","tag":"t","head":"h","more":1}"#).expect("rewritten");
        assert_eq!(read_named(dir.path(), "host"), None, "a member more is no record");
        write_named(dir.path(), "host", "tag-2", "aGVhZA").expect("written");
        forget_named(dir.path());
        assert_eq!(read_named(dir.path(), "host"), None);
    }
}
