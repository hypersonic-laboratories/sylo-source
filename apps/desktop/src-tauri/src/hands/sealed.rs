//! The link's secret kept apart from the link's file where the system's place for it is a seal and not a store (`kept::Secrets` over a `Seal`):
//! sealed by the system for this person, in one small file beside the link, `link-secret`, which names the host it is for. The file is this
//! person's alone, written whole and read strictly, failing closed: one that isn't exactly the record this build wrote for that host, isn't
//! private, or doesn't open under the seal gives no secret, and the link that says its secret is here is then no link.
//!
//! One fixed file and not one a host: a host id tells capitals from small letters and a file's name may not, and a relink keeps the new host's
//! secret before it forgets the old one's, which one file makes safe (`forget` leaves a record that names another host).

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use zeroize::Zeroizing;

use super::b64u;
use super::kept::Secrets;
use super::policy::exact_members;
use crate::home::private;

/// The sealed secret's file, in the host's own folder beside the link.
pub const SECRET_FILE: &str = "link-secret";
/// The file a new link-secret record is written to before it is renamed over the old.
#[cfg(test)]
const FRESH_FILE: &str = "link-secret.new";
// A record is a few hundred bytes: a larger file is not one the host wrote.
const MAX_FILE: u64 = 4096;
/// What the seal is told this secret is for, so that nothing sealed for another use opens as one.
const USE: &[u8] = b"sylo.hands.link-secret.v1";

/// The system's seal for this person: what it seals only it opens again, for the same person and under the same `entropy`.
pub trait Seal: Send + Sync {
    /// What a link's file says in place of a secret sealed this way (`kept::Secrets::word`).
    fn word(&self) -> &'static str;
    fn seal(&self, plain: &[u8], entropy: &[u8]) -> Option<Vec<u8>>;
    /// The bytes that were sealed; `None` for anything this seal didn't make for this person under `entropy`, one changed bit included.
    fn open(&self, sealed: &[u8], entropy: &[u8]) -> Option<Zeroizing<Vec<u8>>>;
}

/// A link's secret under `seal`, in the folder `dir`, for the build whose identifier is `identifier`.
pub struct Sealed<S: Seal> {
    seal: S,
    dir: PathBuf,
    identifier: String,
    /// The file the record is in, and what the seal is told it is for: the link's secret and the session's differ in both, so one never opens as the other.
    file: &'static str,
    purpose: &'static [u8],
}

impl<S: Seal> Sealed<S> {
    pub fn new(seal: S, dir: &Path, identifier: &str) -> Self {
        Self::for_use(seal, dir, identifier, SECRET_FILE, USE)
    }

    /// The same for another secret of the host: the session's, in `file`, sealed for `purpose`.
    pub fn for_use(seal: S, dir: &Path, identifier: &str, file: &'static str, purpose: &'static [u8]) -> Self {
        Self { seal, dir: dir.to_path_buf(), identifier: String::from(identifier), file, purpose }
    }

    fn path(&self) -> PathBuf {
        self.dir.join(self.file)
    }

    fn fresh(&self) -> PathBuf {
        self.dir.join(format!("{}.new", self.file))
    }

    // What binds a sealed secret to its use: this purpose, this build and this host, each with its length before it so no two triples give the
    // same bytes. It is no secret; it makes a blob sealed for another host, by another channel's build or for another purpose fail to open here.
    fn entropy(&self, host: &str) -> Vec<u8> {
        let mut bytes = Vec::new();
        for part in [self.purpose, self.identifier.as_bytes(), host.as_bytes()] {
            bytes.extend_from_slice(&(part.len() as u64).to_be_bytes());
            bytes.extend_from_slice(part);
        }
        bytes
    }

    fn write(&self, host: &str, secret: &str) -> Option<()> {
        let sealed = self.seal.seal(secret.as_bytes(), &self.entropy(host))?;
        let record = serde_json::to_vec(&json!({"hostId": host, "sealed": b64u::encode(&sealed)})).ok()?;
        if record.len() as u64 > MAX_FILE {
            return None;
        }
        let fresh = self.fresh();
        // One a crash left would stop the write, which takes over no file already there.
        let _ = fs::remove_file(&fresh);
        let written = private::write_whole(&fresh, &self.path(), &record);
        if written.is_err() {
            let _ = fs::remove_file(&fresh);
        }
        written.ok()
    }
}

/// The file at `path` to read, only as this person's own private file, checked on the handle it is then read through.
#[cfg(windows)]
fn private_file(path: &Path) -> io::Result<File> {
    private::read_private(path)
}

/// The file at `path` to read, only as this person's own private file, checked on the descriptor it is then read through.
#[cfg(unix)]
fn private_file(path: &Path) -> io::Result<File> {
    use std::os::unix::fs::MetadataExt;
    let file = private::read_file(path)?;
    let found = file.metadata()?;
    if !found.is_file() || found.uid() != private::own_uid() || found.mode() & 0o077 != 0 {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "not a private file of this person's own"));
    }
    Ok(file)
}

/// The file at `path` to read, as [`private_file`] says, for the host's other private files.
pub(super) fn private_read(path: &Path) -> io::Result<File> {
    private_file(path)
}

/// The record at `path`, read strictly: the host it names and the sealed bytes. `None` for a file that isn't private or isn't exactly a record.
fn record(path: &Path) -> Option<(String, Vec<u8>)> {
    let mut bytes = Vec::new();
    private_file(path).ok()?.take(MAX_FILE + 1).read_to_end(&mut bytes).ok().filter(|_| bytes.len() as u64 <= MAX_FILE)?;
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    let members = exact_members(&value, &["hostId", "sealed"])?;
    Some((String::from(members.get("hostId")?.as_str()?), b64u::decode(members.get("sealed")?.as_str()?).ok()?))
}

impl<S: Seal> Secrets for Sealed<S> {
    fn word(&self) -> &'static str {
        self.seal.word()
    }

    // True only once the record on disk opens to the same secret: a seal that can't be opened again is found now, while the caller still holds
    // the secret and keeps it in the link's file, and never at the next start, when the link would be lost.
    fn keep(&self, host: &str, secret: &str) -> bool {
        let kept = self.write(host, secret).is_some() && self.read(host).is_some_and(|back| back == secret);
        if !kept && record(&self.path()).is_some_and(|(named, _)| named == host) {
            let _ = fs::remove_file(self.path());
        }
        kept
    }

    fn read(&self, host: &str) -> Option<String> {
        let (named, sealed) = record(&self.path())?;
        if named != host {
            return None;
        }
        let plain = self.seal.open(&sealed, &self.entropy(host))?;
        std::str::from_utf8(&plain).ok().map(String::from)
    }

    // A record that names another host is that host's: a relink keeps the new host's secret before it forgets the old one's.
    fn forget(&self, host: &str) {
        let path = self.path();
        if record(&path).is_some_and(|(named, _)| named != host) {
            return;
        }
        let _ = fs::remove_file(self.fresh());
        if fs::remove_file(&path).is_err_and(|error| error.kind() != io::ErrorKind::NotFound) {
            // A file that can't be removed is emptied instead, where that can be done: an empty file is no record.
            let _ = OpenOptions::new().write(true).truncate(true).open(&path).and_then(|file| file.sync_all());
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::fs;
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, Ordering};

    use serde_json::json;
    use zeroize::Zeroizing;

    use super::{FRESH_FILE, SECRET_FILE, Seal, Sealed};
    use crate::hands::b64u;
    use crate::hands::kept::{DEVICE_FILE, Found, LINK_FILE, Secrets, read, read_with, write, write_with};
    use crate::hands::link::Link;
    use crate::hands::link::tests::ENV;
    use crate::hands::testing::TempDir;
    use crate::home::private;

    const IDENTIFIER: &str = "im.example.app";

    /// A seal for the tests of every system: a keyed tag over the plain bytes and the entropy, and the plain bytes masked, so a blob holds
    /// nothing of them as they were and opens only whole and under the same entropy.
    #[derive(Default)]
    struct Fake {
        /// Seals nothing, as a system whose seal refuses.
        refuses: AtomicBool,
        /// Opens nothing, as a seal made with a key that is gone since.
        opens_nothing: AtomicBool,
    }

    fn tag(plain: &[u8], entropy: &[u8]) -> [u8; 8] {
        let mut hash: u64 = 0x6b65_7965_6474_6167;
        for byte in (entropy.len() as u64).to_be_bytes().iter().chain(entropy).chain(plain) {
            hash = (hash ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3);
        }
        hash.to_be_bytes()
    }

    fn masked(bytes: &[u8]) -> Vec<u8> {
        bytes.iter().zip((0_u8..=255).cycle()).map(|(byte, at)| byte ^ 0xa5 ^ at).collect()
    }

    impl Seal for Fake {
        fn word(&self) -> &'static str {
            "fake"
        }

        fn seal(&self, plain: &[u8], entropy: &[u8]) -> Option<Vec<u8>> {
            (!self.refuses.load(Ordering::Relaxed)).then(|| [tag(plain, entropy).as_slice(), &masked(plain)].concat())
        }

        fn open(&self, sealed: &[u8], entropy: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
            let (said, rest) = sealed.split_at_checked(8)?;
            let plain = Zeroizing::new(masked(rest));
            (!self.opens_nothing.load(Ordering::Relaxed) && said == tag(&plain, entropy)).then_some(plain)
        }
    }

    fn sealed_in(dir: &TempDir) -> Sealed<Fake> {
        Sealed::new(Fake::default(), dir.path(), IDENTIFIER)
    }

    /// A link whose secret is in no other member of it: the fixture's own secret is the same text as its account.
    pub(crate) fn linked(byte: u8) -> (Link, ()) {
        let mut kept = crate::hands::link::tests::linked(byte).0.kept().expect("a link");
        kept["secret"] = json!(b64u::encode(&[byte ^ 0xc3; 32]));
        let link = Link::from_kept(&kept).expect("a link");
        assert_eq!(kept.to_string().matches(link.identity().expect("an identity").secret()).count(), 1);
        (link, ())
    }

    fn host_and_secret(link: &Link) -> (String, String) {
        let identity = link.identity().expect("an identity");
        (String::from(identity.host_id()), String::from(identity.secret()))
    }

    fn link_file(dir: &TempDir) -> serde_json::Value {
        serde_json::from_slice(&fs::read(dir.path().join(LINK_FILE)).expect("the link's file")).expect("JSON")
    }

    /// Whether any file in `dir` holds `text`.
    pub(crate) fn somewhere_in(dir: &Path, text: &str) -> bool {
        fs::read_dir(dir).expect("the folder").any(|entry| {
            let bytes = fs::read(entry.expect("an entry").path()).expect("a file");
            bytes.windows(text.len()).any(|window| window == text.as_bytes())
        })
    }

    /// The link's file and the record, with when each was last written.
    fn state(dir: &TempDir) -> Vec<(Vec<u8>, std::time::SystemTime)> {
        [LINK_FILE, SECRET_FILE]
            .iter()
            .map(|name| dir.path().join(name))
            .map(|path| (fs::read(&path).expect("the file"), fs::metadata(&path).and_then(|found| found.modified()).expect("its time")))
            .collect()
    }

    #[test]
    fn a_link_that_held_its_secret_moves_it_under_the_seal_and_a_second_start_writes_nothing() {
        let dir = TempDir::new("sealed-moved");
        let path = dir.path().join(LINK_FILE);
        let (link, _) = linked(1);
        let (host, secret) = host_and_secret(&link);
        write(&path, ENV, &link).expect("kept with its secret, as the build before kept it");
        assert!(somewhere_in(dir.path(), &secret));
        let secrets = sealed_in(&dir);
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (link.clone(), Found::Linked));
        let file = link_file(&dir);
        assert_eq!((&file["version"], &file["link"]["secretIn"]), (&json!(2), &json!("fake")));
        assert!(file["link"].get("secret").is_none());
        assert!(!somewhere_in(dir.path(), &secret), "the secret is in no file of the folder as it was");
        let mut names: Vec<_> = fs::read_dir(dir.path()).expect("the folder").map(|entry| entry.expect("an entry").file_name()).collect();
        names.sort();
        assert_eq!(names, [SECRET_FILE, LINK_FILE], "and nothing is left beside the two");
        let found = private::look(&dir.path().join(SECRET_FILE)).expect("the record");
        assert!(found.file && found.own && found.private, "{found:?}");
        let record: serde_json::Value = serde_json::from_slice(&fs::read(dir.path().join(SECRET_FILE)).expect("the record")).expect("JSON");
        let mut members: Vec<&String> = record.as_object().expect("an object").keys().collect();
        members.sort();
        assert_eq!(members, ["hostId", "sealed"]);
        assert_eq!(record["hostId"], json!(host));
        // A second start finds the secret where the file says and writes neither file again.
        let before = state(&dir);
        std::thread::sleep(std::time::Duration::from_millis(50));
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (link.clone(), Found::Linked));
        assert_eq!(state(&dir), before);
        // A build with no seal can't read it, and nothing falls back to a secret in the file.
        assert_eq!(read(&path, ENV), (Link::Unlinked, Found::Unreadable));
    }

    #[test]
    fn a_blob_sealed_as_the_links_secret_never_opens_as_a_session_nor_the_reverse() {
        const SESSION_FILE: &str = "session-secret";
        const SESSION_USE: &[u8] = b"sylo.hands.session.v1";
        let dir = TempDir::new("sealed-purpose");
        let link = Sealed::new(Fake::default(), dir.path(), IDENTIFIER);
        let session = Sealed::for_use(Fake::default(), dir.path(), IDENTIFIER, SESSION_FILE, SESSION_USE);
        assert!(link.keep("host", "the link's secret"));
        assert!(session.keep("host", "the session's secret"));
        assert_eq!((link.read("host").as_deref(), session.read("host").as_deref()), (Some("the link's secret"), Some("the session's secret")));
        // each record put in the other's place, byte for byte: the purpose is in the seal's entropy, so neither opens
        let (a, b) = (fs::read(dir.path().join(SECRET_FILE)).expect("a"), fs::read(dir.path().join(SESSION_FILE)).expect("b"));
        fs::write(dir.path().join(SESSION_FILE), &a).expect("swapped");
        fs::write(dir.path().join(SECRET_FILE), &b).expect("swapped");
        assert_eq!((link.read("host"), session.read("host")), (None, None));
        // another host's, or another build's, does not open either
        assert!(session.keep("host", "again"));
        assert_eq!(session.read("other"), None);
        assert_eq!(Sealed::for_use(Fake::default(), dir.path(), "im.example.other", SESSION_FILE, SESSION_USE).read("host"), None);
        // forgetting the session leaves the link's secret
        assert!(link.keep("host", "the link's secret"));
        session.forget("host");
        assert!(!dir.path().join(SESSION_FILE).exists());
        assert_eq!(link.read("host").as_deref(), Some("the link's secret"));
    }

    #[test]
    fn a_record_left_half_written_doesnt_stop_the_next_one() {
        let dir = TempDir::new("sealed-leftover");
        let path = dir.path().join(LINK_FILE);
        let (link, _) = linked(1);
        fs::write(dir.path().join(FRESH_FILE), b"half a rec").expect("a crash's leftover");
        let secrets = sealed_in(&dir);
        write_with(&path, ENV, &link, Some(&secrets)).expect("kept");
        assert_eq!(link_file(&dir)["version"], json!(2));
        assert!(!dir.path().join(FRESH_FILE).exists());
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (link, Found::Linked));
    }

    // Stopped after the secret was sealed and before the link's file was written again: the file still holds the secret, the record is there.
    #[test]
    fn a_move_stopped_between_the_seal_and_the_links_file_finishes_at_the_next_start() {
        let dir = TempDir::new("sealed-stopped");
        let path = dir.path().join(LINK_FILE);
        let (link, _) = linked(1);
        let (host, secret) = host_and_secret(&link);
        write(&path, ENV, &link).expect("kept with its secret");
        let secrets = sealed_in(&dir);
        assert!(secrets.keep(&host, &secret));
        assert_eq!(link_file(&dir)["version"], json!(1));
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (link.clone(), Found::Linked));
        assert_eq!(link_file(&dir)["version"], json!(2));
        assert!(!somewhere_in(dir.path(), &secret));
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (link, Found::Linked));
    }

    #[test]
    fn a_seal_that_refuses_or_cant_be_opened_again_leaves_the_secret_in_the_file_and_the_link_standing() {
        for opens_again in [false, true] {
            let dir = TempDir::new("sealed-refused");
            let path = dir.path().join(LINK_FILE);
            let (link, _) = linked(1);
            let (host, secret) = host_and_secret(&link);
            let secrets = sealed_in(&dir);
            secrets.seal.refuses.store(!opens_again, Ordering::Relaxed);
            secrets.seal.opens_nothing.store(opens_again, Ordering::Relaxed);
            assert!(!secrets.keep(&host, &secret), "{opens_again}");
            write_with(&path, ENV, &link, Some(&secrets)).expect("kept all the same");
            assert_eq!(link_file(&dir)["version"], json!(1), "{opens_again}");
            assert_eq!(link_file(&dir)["link"], link.kept().expect("a link"));
            assert!(!dir.path().join(SECRET_FILE).exists() && !dir.path().join(FRESH_FILE).exists(), "no record that opens to nothing is left");
            assert_eq!(read_with(&path, ENV, Some(&secrets)), (link.clone(), Found::Linked), "{opens_again}");
            assert_eq!(link_file(&dir)["version"], json!(1), "tried again at the start, and refused again");
            // Once the seal works, the next start moves the secret.
            secrets.seal.refuses.store(false, Ordering::Relaxed);
            secrets.seal.opens_nothing.store(false, Ordering::Relaxed);
            assert_eq!(read_with(&path, ENV, Some(&secrets)), (link, Found::Linked));
            assert_eq!(link_file(&dir)["version"], json!(2));
            assert!(!somewhere_in(dir.path(), &secret));
        }
    }

    /// Writes `bytes` as the record in `dir`, this person's own private file as the host writes it.
    fn record_of(dir: &TempDir, bytes: &[u8]) {
        let _ = fs::remove_file(dir.path().join(FRESH_FILE));
        private::write_whole(&dir.path().join(FRESH_FILE), &dir.path().join(SECRET_FILE), bytes).expect("written");
    }

    #[test]
    fn a_record_that_isnt_exactly_this_hosts_own_fails_closed() {
        let dir = TempDir::new("sealed-fails-closed");
        let path = dir.path().join(LINK_FILE);
        let (link, _) = linked(1);
        let (other, _) = linked(2);
        let (host, secret) = host_and_secret(&link);
        let (other_host, other_secret) = host_and_secret(&other);
        let secrets = sealed_in(&dir);
        write_with(&path, ENV, &link, Some(&secrets)).expect("kept");
        let whole = fs::read(dir.path().join(SECRET_FILE)).expect("the record");
        let good: serde_json::Value = serde_json::from_slice(&whole).expect("JSON");
        let blob = b64u::decode(good["sealed"].as_str().expect("the blob")).expect("base64url");
        let with_blob = |host: &str, blob: &[u8]| json!({"hostId": host, "sealed": b64u::encode(blob)}).to_string().into_bytes();
        let mut changed = blob.clone();
        changed[blob.len() - 1] ^= 1;
        let mut third = good.clone();
        third["extra"] = json!(1);
        let mut no_blob = good.clone();
        no_blob.as_object_mut().expect("the record").remove("sealed");
        let mut padded = whole.clone();
        padded.resize(4097, b' ');
        let for_another_host = secrets.seal.seal(secret.as_bytes(), &secrets.entropy(&other_host)).expect("sealed");
        let by_another_build = Sealed::new(Fake::default(), dir.path(), "im.example.other");
        let for_another_build = by_another_build.seal.seal(secret.as_bytes(), &by_another_build.entropy(&host)).expect("sealed");
        let for_no_use = secrets.seal.seal(secret.as_bytes(), &[]).expect("sealed");
        let not_text = secrets.seal.seal(&[0xff, 0xfe, 0xfd], &secrets.entropy(&host)).expect("sealed");
        let cases: Vec<(&str, Vec<u8>)> = vec![
            ("one bit changed", with_blob(&host, &changed)),
            ("cut short", with_blob(&host, &blob[..blob.len() - 1])),
            ("an empty blob", with_blob(&host, &[])),
            ("a third member", third.to_string().into_bytes()),
            ("no blob", no_blob.to_string().into_bytes()),
            ("another host's name on this host's blob", with_blob(&other_host, &blob)),
            ("sealed for another host", with_blob(&host, &for_another_host)),
            ("sealed by another build", with_blob(&host, &for_another_build)),
            ("sealed for no use", with_blob(&host, &for_no_use)),
            ("bytes that are no text", with_blob(&host, &not_text)),
            ("a blob that is not base64url", format!(r#"{{"hostId":"{host}","sealed":"a+b/"}}"#).into_bytes()),
            ("a blob that is no string", json!({"hostId": host, "sealed": [1, 2]}).to_string().into_bytes()),
            ("half a record", whole[..whole.len() / 2].to_vec()),
            ("trailing bytes", [whole.as_slice(), b" x"].concat()),
            ("4097 bytes", padded),
            ("empty", Vec::new()),
            ("no JSON", b"not json".to_vec()),
        ];
        for (what, bytes) in &cases {
            record_of(&dir, bytes);
            assert_eq!(secrets.read(&host), None, "{what}");
            assert_eq!(read_with(&path, ENV, Some(&secrets)), (Link::Unlinked, Found::Unreadable), "{what}");
        }
        // The file as it was, padded to the limit, is still the record: each case above fails for what it says and not by chance.
        let mut at_the_limit = whole.clone();
        at_the_limit.resize(4096, b' ');
        for bytes in [&whole, &at_the_limit] {
            record_of(&dir, bytes);
            assert_eq!(read_with(&path, ENV, Some(&secrets)), (link.clone(), Found::Linked));
        }
        // Another host's whole record, in a folder whose link names this host.
        assert!(secrets.keep(&other_host, &other_secret));
        assert_eq!(secrets.read(&host), None);
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (Link::Unlinked, Found::Unreadable), "another host's record");
        // A record anyone else may read or write is not read, though it opens.
        record_of(&dir, &whole);
        private::tests::opened_up(&dir.path().join(SECRET_FILE));
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (Link::Unlinked, Found::Unreadable), "a record that is not private");
        // A seal whose key is gone, a folder in the record's place, and no record at all.
        record_of(&dir, &whole);
        secrets.seal.opens_nothing.store(true, Ordering::Relaxed);
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (Link::Unlinked, Found::Unreadable), "a seal that no longer opens");
        secrets.seal.opens_nothing.store(false, Ordering::Relaxed);
        fs::remove_file(dir.path().join(SECRET_FILE)).expect("removed");
        fs::create_dir(dir.path().join(SECRET_FILE)).expect("a folder in its place");
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (Link::Unlinked, Found::Unreadable), "a folder");
        fs::remove_dir(dir.path().join(SECRET_FILE)).expect("removed");
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (Link::Unlinked, Found::Unreadable), "missing");
        // Nothing above wrote the link's file again, and none of it put a secret in a file.
        assert_eq!(link_file(&dir)["version"], json!(2));
        assert!(!somewhere_in(dir.path(), &secret));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_the_records_place_is_not_read_through() {
        let dir = TempDir::new("sealed-link");
        let path = dir.path().join(LINK_FILE);
        let (link, _) = linked(1);
        let secrets = sealed_in(&dir);
        write_with(&path, ENV, &link, Some(&secrets)).expect("kept");
        let elsewhere = dir.path().join("elsewhere");
        fs::rename(dir.path().join(SECRET_FILE), &elsewhere).expect("moved");
        std::os::unix::fs::symlink(&elsewhere, dir.path().join(SECRET_FILE)).expect("a link");
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (Link::Unlinked, Found::Unreadable));
    }

    #[test]
    fn unlinking_removes_the_record_with_the_link() {
        let dir = TempDir::new("sealed-unlinked");
        let path = dir.path().join(LINK_FILE);
        let (link, _) = linked(1);
        let Link::Linked { pin, identity } = link else { panic!("linked") };
        let made = Link::Linked { pin, identity: identity.with_device(Some([3_u8; 16])) };
        let secrets = sealed_in(&dir);
        write_with(&path, ENV, &made, Some(&secrets)).expect("kept");
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (made, Found::Linked));
        assert!(dir.path().join(SECRET_FILE).exists() && dir.path().join(DEVICE_FILE).exists());
        fs::write(dir.path().join(FRESH_FILE), b"half a rec").expect("a crash's leftover");
        write_with(&path, ENV, &Link::Unlinked, Some(&secrets)).expect("forgotten");
        assert_eq!(fs::read_dir(dir.path()).expect("the folder").count(), 0, "nothing of the link is left");
        write_with(&path, ENV, &Link::Unlinked, Some(&secrets)).expect("nothing to forget");
        // A record that is nobody's (not one this build wrote) goes too.
        fs::write(dir.path().join(SECRET_FILE), b"not a record").expect("a file");
        secrets.forget("any");
        assert!(!dir.path().join(SECRET_FILE).exists());
    }

    // A relink keeps the new link, then forgets the old host; when the new link can't be kept it keeps the old one again, then forgets the new host.
    #[test]
    fn forgetting_another_host_leaves_the_record_so_a_relink_and_its_undoing_both_end_with_the_right_secret() {
        let dir = TempDir::new("sealed-relink");
        let path = dir.path().join(LINK_FILE);
        let (old, _) = linked(1);
        let (new, _) = linked(2);
        let (old_host, _) = host_and_secret(&old);
        let (new_host, _) = host_and_secret(&new);
        assert_ne!(old_host, new_host);
        let secrets = sealed_in(&dir);
        write_with(&path, ENV, &old, Some(&secrets)).expect("kept");
        write_with(&path, ENV, &new, Some(&secrets)).expect("the new link kept");
        secrets.forget(&old_host);
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (new.clone(), Found::Linked), "the new host's record stands");
        write_with(&path, ENV, &old, Some(&secrets)).expect("the old link kept again");
        secrets.forget(&new_host);
        assert_eq!(read_with(&path, ENV, Some(&secrets)), (old, Found::Linked), "the old host's record stands");
        secrets.forget(&old_host);
        assert!(!dir.path().join(SECRET_FILE).exists(), "its own host's forgetting removes it");
    }

    #[test]
    fn the_entropy_tells_every_use_build_and_host_apart() {
        let dir = TempDir::new("sealed-entropy");
        let one = Sealed::new(Fake::default(), dir.path(), "ab");
        let other = Sealed::new(Fake::default(), dir.path(), "a");
        assert_ne!(one.entropy("c"), other.entropy("bc"), "lengths go before the parts");
        assert_ne!(one.entropy("c"), one.entropy("C"));
        assert_eq!(one.entropy("c"), Sealed::new(Fake::default(), Path::new("elsewhere"), "ab").entropy("c"), "and nothing else is in it");
        assert!(one.entropy("c").windows(super::USE.len()).any(|window| window == super::USE));
    }
}
