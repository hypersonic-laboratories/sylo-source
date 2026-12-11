//! The person's settings on the device (rules 17 and 32): `policy.json`, at a path the caller passes in, read strictly and failing closed,
//! written atomically, and changed only as rule 32 allows: tightening at once, loosening only with the person's own confirmation. No op and
//! no frame reaches this module.
//!
//! Whether Remote is on is not a setting the file holds. It is `policy::remote_effective` of the newest verified Remote grant (`remote-grant.json`
//! beside the settings) and the person's own Off on this computer (`remote-off`, a file with no content): the one place `Policy::remote` is set.

use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{Value, json};

use super::b64u;
use super::policy::{self, Change, ChangeRefused, Policy, RemoteGrant};

/// The file's format version; any other is read as settings the host can't read. Version 1 also held a list of chosen apps, which no longer
/// exist: it still loads, with the list dropped. Versions 1 and 2 held the Asks that were the defaults then (a folder's change and delete asked
/// unless the person turned them off); they load with each Ask made Allow, a Deny staying, and the next write is version 3. From 3 a folder
/// the person sets to Ask stays Ask. An earlier build's `remote` member and a folder's `codingSessions` still load and mean nothing now: what turns
/// Remote on is a verified grant (`Policy::remote` is set from it, never read from the file), and the next write drops both.
pub const VERSION: u64 = 3;
const SECOND_VERSION: u64 = 2;
const FIRST_VERSION: u64 = 1;
// Far beyond any person's settings: a larger file is not one the host wrote.
const MAX_FILE: u64 = 1024 * 1024;
const MEMBERS: [&str; 3] = ["version", "paused", "folders"];
/// The members of a file with Remote on: `remote` is written only then, and is `true` when there.
const REMOTE_MEMBERS: [&str; 4] = ["version", "paused", "folders", "remote"];
const FIRST_MEMBERS: [&str; 4] = ["version", "paused", "apps", "folders"];

/// How the settings were found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Loaded {
    /// No file yet: nothing is chosen, so everything is Deny.
    Fresh,
    /// Read and valid.
    Read,
    /// A file the host can't read, or settings that break the model: replaced by Deny everywhere, and the host tells the person
    /// (`settings.reset`).
    Reset,
}

/// The settings a file holds, or `None` when it isn't exactly a valid file of this version: an unknown member, a wrong type, another version,
/// or settings that break the model.
pub fn parse(bytes: &[u8]) -> Option<Policy> {
    let value: Value = serde_json::from_slice(bytes).ok()?;
    let version = value.as_object()?.get("version")?.as_u64()?;
    let members = match version {
        VERSION => policy::exact_members(&value, if value.get("remote").is_some() { &REMOTE_MEMBERS } else { &MEMBERS })?,
        SECOND_VERSION => policy::exact_members(&value, &MEMBERS)?,
        FIRST_VERSION => {
            let members = policy::exact_members(&value, &FIRST_MEMBERS)?;
            members.get("apps")?.as_array()?;
            members
        }
        _ => return None,
    };
    let mut settings = Policy::from_members(members).filter(Policy::is_valid)?;
    // Remote is the grant's and the person's Off, never the file's (`Store::open` sets it).
    settings.remote = false;
    if version < VERSION {
        settings.folders = settings.folders.into_iter().map(policy::FolderSetting::unasked).collect();
    }
    Some(settings)
}

/// Reads the settings at `path`, failing closed: anything but a valid file is nothing chosen.
pub fn read(path: &Path) -> (Policy, Loaded) {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return (Policy::nothing_chosen(), Loaded::Fresh),
        Err(_) => return (Policy::nothing_chosen(), Loaded::Reset),
    };
    let mut bytes = Vec::new();
    let read = file.take(MAX_FILE + 1).read_to_end(&mut bytes);
    match read.ok().filter(|_| bytes.len() as u64 <= MAX_FILE).and_then(|_| parse(&bytes)) {
        Some(policy) => (policy, Loaded::Read),
        None => (Policy::nothing_chosen(), Loaded::Reset),
    }
}

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

/// Writes valid settings atomically, a new file (mode 0600) beside `path` flushed and renamed over it, so a crash leaves the old settings or
/// the new. Private, so `Store::change` is the only way to the disk.
fn write(path: &Path, settings: &Policy) -> io::Result<()> {
    if !settings.is_valid() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "settings that break the model"));
    }
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a file's path"));
    };
    let mut value = settings.to_json();
    value["version"] = json!(VERSION);
    if let Some(members) = value.as_object_mut() {
        members.remove("remote");
    }
    let bytes = serde_json::to_vec_pretty(&value).map_err(io::Error::other)?;
    let temp = dir.join(format!(".{}.{}.{}.tmp", name.to_string_lossy(), std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed)));
    let written = (|| {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&temp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        fs::rename(&temp, path)?;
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

/// The person's own yes to a loosening change, in the host's native confirmation or the system's own picker (rule 32). Only that code makes
/// one; nothing a page, your Sylo or the model sends does.
#[derive(Debug)]
pub struct Confirmed(());

impl Confirmed {
    /// Only `hands::macos`'s confirmation and picker, and `hands::windows`'s confirmation, call this outside tests, which `no_op_touches_policy`
    /// checks: off a Mac and a PC nothing can.
    #[cfg(any(target_os = "macos", target_os = "windows", test))]
    pub(crate) fn by_the_person() -> Self {
        Self(())
    }
}

/// Why a change to the settings didn't happen, or didn't reach the disk.
#[derive(Debug)]
pub enum NotChanged {
    Refused(ChangeRefused),
    /// The file couldn't be written. A tightening applies all the same; a loosening doesn't.
    NotSaved(io::Error),
}

/// The file beside the settings that holds the newest verified grant and what it says.
const GRANT_FILE: &str = "remote-grant.json";
/// The file beside the settings whose presence is the person's own Off for Remote on this computer.
const OFF_FILE: &str = "remote-off";
const GRANT_MEMBERS: [&str; 3] = ["on", "seq", "grant"];

/// The newest Remote grant that verified: what it says, and the object itself, as the person's device made it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Held {
    says: RemoteGrant,
    bytes: Vec<u8>,
}

/// The settings in memory and on disk, with how Remote stands: the newest verified grant and the person's own Off.
#[derive(Debug)]
pub struct Store {
    path: PathBuf,
    settings: Policy,
    grant: Option<Held>,
    local_off: bool,
}

/// The grant a file holds, or none: anything but exactly `{on, seq, grant}` is no grant, so Remote stays off.
fn read_grant(path: &Path) -> Option<Held> {
    let file = fs::File::open(path).ok()?;
    let mut bytes = Vec::new();
    file.take(MAX_FILE + 1).read_to_end(&mut bytes).ok().filter(|_| bytes.len() as u64 <= MAX_FILE)?;
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    let members = policy::exact_members(&value, &GRANT_MEMBERS)?;
    let says = RemoteGrant { on: members.get("on")?.as_bool()?, seq: members.get("seq")?.as_u64().filter(|seq| *seq >= 1)? };
    Some(Held { says, bytes: b64u::decode(members.get("grant")?.as_str()?).ok()? })
}

fn sibling(path: &Path, name: &str) -> PathBuf {
    path.with_file_name(name)
}

/// Writes `bytes` over `path` atomically, as `write` does the settings.
fn write_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a file's path"));
    };
    let temp = dir.join(format!(".{}.{}.{}.tmp", name.to_string_lossy(), std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed)));
    let written = (|| {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temp, path)?;
        #[cfg(unix)]
        fs::File::open(dir)?.sync_all()?;
        Ok(())
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written
}

/// Makes the person's Off present or absent on disk.
fn write_off(path: &Path, off: bool) -> io::Result<()> {
    if off {
        write_file(path, b"")
    } else {
        match fs::remove_file(path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }
}

impl Store {
    /// Opens the settings at `path`, saying how they were found. Remote stands as the grant kept beside them and the person's Off say.
    pub fn open(path: PathBuf) -> (Self, Loaded) {
        let (settings, loaded) = read(&path);
        let grant = read_grant(&sibling(&path, GRANT_FILE));
        let local_off = sibling(&path, OFF_FILE).exists();
        let mut store = Self { path, settings, grant, local_off };
        store.settings.remote = store.remote();
        (store, loaded)
    }

    /// The one place `Policy::remote` is made.
    fn remote(&self) -> bool {
        policy::remote_effective(self.grant.as_ref().map(|held| &held.says), self.local_off)
    }

    pub const fn settings(&self) -> &Policy {
        &self.settings
    }

    /// Whether the person turned Remote off on this computer: the only Off the app shows as "you turned Remote off here".
    pub const fn local_off(&self) -> bool {
        self.local_off
    }

    /// The `seq` of the newest verified grant kept, or 0 when there is none: a grant is taken only above it.
    pub fn grant_seq(&self) -> u64 {
        self.grant.as_ref().map_or(0, |held| held.says.seq)
    }

    /// Keeps `says` as the newest verified grant, `bytes` being the object. A `seq` no higher than the one kept changes nothing (`Ok(false)`), so
    /// an older grant can't undo a newer one. A grant that turns Remote off applies at once even when the file can't be written; one that
    /// turns it on only once it is on disk.
    ///
    /// # Errors
    /// The file couldn't be written.
    pub fn take_grant(&mut self, says: RemoteGrant, bytes: &[u8]) -> io::Result<bool> {
        if says.seq <= self.grant_seq() {
            return Ok(false);
        }
        let held = Held { says, bytes: bytes.to_vec() };
        let file = serde_json::to_vec(&json!({"on": says.on, "seq": says.seq, "grant": b64u::encode(bytes)})).map_err(io::Error::other)?;
        let path = sibling(&self.path, GRANT_FILE);
        let turns_on = policy::remote_effective(Some(&says), self.local_off) && !self.settings.remote;
        if turns_on {
            write_file(&path, &file)?;
            self.grant = Some(held);
        } else {
            self.grant = Some(held);
            write_file(&path, &file)?;
        }
        self.settings.remote = self.remote();
        Ok(true)
    }

    /// Whether the grant kept says on, whatever the person's own Off on this computer says.
    pub fn grant_on(&self) -> bool {
        self.grant.as_ref().is_some_and(|held| held.says.on)
    }

    /// Ends the grant kept, whose head a rotation of the account's root key has overtaken on the chain this host verified (device-host rule
    /// 122, change `host-remote-grant-ends-at-rotation`): it is kept as off, with its `seq` and its object, so Remote is off at once, also
    /// when the file can't be written, and no grant of that `seq` or below turns it on again. Whether anything changed. Only a grant of a
    /// higher `seq`, signed after the rotation, turns Remote on.
    ///
    /// # Errors
    /// The file couldn't be written: Remote is off for as long as the app runs, and the next check ends the grant again.
    pub fn end_grant(&mut self) -> io::Result<bool> {
        let Some(held) = self.grant.as_mut().filter(|held| held.says.on) else { return Ok(false) };
        held.says.on = false;
        let file = serde_json::to_vec(&json!({"on": false, "seq": held.says.seq, "grant": b64u::encode(&held.bytes)})).map_err(io::Error::other)?;
        self.settings.remote = self.remote();
        write_file(&sibling(&self.path, GRANT_FILE), &file)?;
        Ok(true)
    }

    /// The object of the grant kept, as the person's device made it.
    pub fn grant_bytes(&self) -> Option<&[u8]> {
        self.grant.as_ref().map(|held| held.bytes.as_slice())
    }

    /// Makes `changes` together. Tightening applies at once, even when the file can't be written; loosening needs `confirmed`, and applies
    /// only once it is on disk. Turning Remote off writes the person's Off for this computer; turning it on takes the Off away, which is a
    /// loosening even where no grant makes Remote go on by it.
    pub fn change(&mut self, changes: &[Change], confirmed: Option<Confirmed>) -> Result<(), NotChanged> {
        let asked = policy::apply(&self.settings, changes).map_err(NotChanged::Refused)?;
        let off = changes.iter().rev().find_map(|change| if let Change::SetRemote(on) = change { Some(!on) } else { None }).unwrap_or(self.local_off);
        let loosens = policy::loosens(&self.settings, &asked) || (self.local_off && !off);
        let mut next = asked;
        next.remote = policy::remote_effective(self.grant.as_ref().map(|held| &held.says), off);
        let off_path = sibling(&self.path, OFF_FILE);
        if loosens {
            if confirmed.is_none() {
                return Err(NotChanged::Refused(ChangeRefused::NeedsConfirmation));
            }
            write(&self.path, &next).map_err(NotChanged::NotSaved)?;
            write_off(&off_path, off).map_err(NotChanged::NotSaved)?;
            self.settings = next;
            self.local_off = off;
            return Ok(());
        }
        self.settings = next;
        self.local_off = off;
        write_off(&off_path, off).map_err(NotChanged::NotSaved)?;
        write(&self.path, &self.settings).map_err(NotChanged::NotSaved)
    }

    /// Keeps `root` as the Sylo folder when none is kept yet, with no confirmation of its own: the one loosening that has none (rule 32).
    /// It is made at the link, and at the start of a host that was linked before the link made it, and it adds nothing but that folder
    /// (see Allow, change Allow, delete Ask), once; a Sylo folder kept already is left as it is.
    pub(super) fn keep_sylo_folder_for_linked(&mut self, root: &str) -> Result<(), NotChanged> {
        if self.settings.folders.iter().any(|folder| folder.sylo) {
            return Ok(());
        }
        let next = policy::apply(&self.settings, &[Change::ChooseFolder { root: String::from(root), sylo: true }]).map_err(NotChanged::Refused)?;
        write(&self.path, &next).map_err(NotChanged::NotSaved)?;
        self.settings = next;
        Ok(())
    }
}

/// The copy keys this module shows.
#[cfg(test)]
pub(crate) fn copy_keys() -> Vec<(String, Vec<&'static str>)> {
    vec![(String::from("settings.reset"), Vec::new())]
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::json;

    use super::{Confirmed, Loaded, NotChanged, Store, parse, read, write};
    use crate::hands::policy::{Change, ChangeRefused, FolderSetting, Policy, RemoteGrant, Verdict};
    use crate::hands::testing::TempDir;

    fn chosen() -> Policy {
        Policy { remote: false, paused: false, folders: vec![FolderSetting::sylo_folder("/Users/ana/Sylo")] }
    }

    fn file_of(policy: &Policy) -> serde_json::Value {
        let mut value = policy.to_json();
        value["version"] = json!(3);
        value
    }

    #[test]
    fn unknown_policy_file_fails_closed() {
        let dir = TempDir::new("store-fails-closed");
        let path = dir.path().join("policy.json");
        assert_eq!(read(&path), (Policy::nothing_chosen(), Loaded::Fresh));
        let good = file_of(&chosen());
        fs::write(&path, good.to_string()).expect("a file");
        assert_eq!(read(&path), (chosen(), Loaded::Read));

        let mut broken = Vec::new();
        for (pointer, value) in [
            ("/version", json!(4)),
            ("/version", json!(0)),
            ("/version", json!("3")),
            ("/version", json!(1.5)),
            ("/paused", json!(null)),
            ("/folders/0/root", json!("~/Sylo")),
            ("/folders/0/root", json!("/Users/ana/Sylo/")),
            ("/folders/0/delete", json!("never")),
            ("/folders/0/sylo", json!("yes")),
        ] {
            let mut file = good.clone();
            *file.pointer_mut(pointer).expect("a member") = value;
            broken.push(file.to_string());
        }
        let mut unknown = good.clone();
        unknown["autoAllow"] = json!(true);
        broken.push(unknown.to_string());
        // The list of chosen apps is a version 1 member: in a later file it is unknown.
        let mut apps = good.clone();
        apps["apps"] = json!([]);
        broken.push(apps.to_string());
        let mut no_version = good.clone();
        no_version.as_object_mut().expect("an object").remove("version");
        broken.push(no_version.to_string());
        let mut two_sylo = good.clone();
        two_sylo["folders"] = json!([good["folders"][0], {"root": "/Users/ana/Other", "sylo": true, "see": "allow", "change": "allow", "delete": "ask"}]);
        broken.push(two_sylo.to_string());
        broken.extend([
            String::new(),
            String::from("not json"),
            String::from("[]"),
            String::from("null"),
            format!("{good} trailing"),
            good.to_string()[..20].to_owned(),
        ]);
        broken.push(format!("{}{}", good, " ".repeat(1024 * 1024)));
        for text in broken {
            fs::write(&path, &text).expect("a file");
            assert_eq!(read(&path), (Policy::nothing_chosen(), Loaded::Reset), "{}", text.chars().take(200).collect::<String>());
        }
        // A folder where the file should be can't be read either.
        fs::remove_file(&path).expect("no file");
        fs::create_dir(&path).expect("a folder in its place");
        assert_eq!(read(&path).1, Loaded::Reset);
    }

    #[test]
    fn a_file_from_before_apps_went_loads_without_a_reset_and_is_written_without_them() {
        let dir = TempDir::new("store-first-version");
        let path = dir.path().join("policy.json");
        let mut old = chosen().to_json();
        old["version"] = json!(1);
        old["apps"] = json!([
            {"app": "com.apple.Notes", "see": "allow", "change": "ask", "send": "ask", "delete": "ask"},
            {"app": "com.apple.mail", "see": "allow", "change": "allow", "send": "ask", "delete": "deny"}
        ]);
        fs::write(&path, old.to_string()).expect("a file");
        assert_eq!(read(&path), (chosen(), Loaded::Read), "the apps are dropped and nothing is reset");
        // The member must still be a list, as it always was.
        old["apps"] = json!("all");
        fs::write(&path, old.to_string()).expect("a file");
        assert_eq!(read(&path).1, Loaded::Reset);

        fs::write(&path, file_of(&chosen()).to_string()).expect("a file");
        let (mut store, loaded) = Store::open(path.clone());
        assert_eq!(loaded, Loaded::Read);
        store.change(&[Change::Pause], None).expect("pausing needs no confirmation");
        let written: serde_json::Value = serde_json::from_slice(&fs::read(&path).expect("the file")).expect("json");
        assert_eq!(written["version"], json!(3));
        assert!(written.get("apps").is_none(), "{written}");
    }

    #[test]
    fn an_older_file_s_asks_load_as_allow_and_a_deny_stays() {
        let dir = TempDir::new("store-asks-dropped");
        let path = dir.path().join("policy.json");
        let old = |version: u64| {
            let mut file = json!({"version": version, "paused": false, "folders": [
                {"root": "/Users/ana/Sylo", "sylo": true, "see": "allow", "change": "allow", "delete": "ask"},
                {"root": "/Users/ana/Documents", "sylo": false, "see": "allow", "change": "ask", "delete": "ask"},
                {"root": "/Users/ana/Documents/Archive", "sylo": false, "see": "allow", "change": "deny", "delete": "deny"}
            ]});
            if version == 1 {
                file["apps"] = json!([]);
            }
            file
        };
        let loaded = Policy {
            remote: false,
            paused: false,
            folders: vec![
                FolderSetting::sylo_folder("/Users/ana/Sylo"),
                FolderSetting::added("/Users/ana/Documents"),
                FolderSetting { change: Verdict::Deny, delete: Verdict::Deny, ..FolderSetting::added("/Users/ana/Documents/Archive") },
            ],
        };
        for version in [1, 2] {
            fs::write(&path, old(version).to_string()).expect("a file");
            assert_eq!(read(&path), (loaded.clone(), Loaded::Read), "version {version}");
        }
        // From version 3 an Ask is the person's own and stays.
        let mut kept = old(3);
        kept["folders"][1]["delete"] = json!("ask");
        fs::write(&path, kept.to_string()).expect("a file");
        let (policy, _) = read(&path);
        assert_eq!((policy.folders[1].change, policy.folders[1].delete), (Verdict::Ask, Verdict::Ask));
        assert_eq!((policy.folders[0].change, policy.folders[0].delete), (Verdict::Allow, Verdict::Ask));
    }

    #[test]
    fn a_remote_member_or_a_folder_with_coding_sessions_on_from_an_earlier_build_turns_nothing_on_and_the_next_write_drops_it() {
        let dir = TempDir::new("store-ignores-remote");
        let path = dir.path().join("policy.json");
        let mut old = file_of(&chosen());
        old["folders"][0]["codingSessions"] = json!(true);
        old["remote"] = json!(true);
        fs::write(&path, old.to_string()).expect("a file");
        let (mut store, loaded) = Store::open(path.clone());
        assert_eq!(loaded, Loaded::Read);
        assert!(!store.settings().remote && !read(&path).0.remote, "a file never turns Remote on");
        store.change(&[Change::Pause], None).expect("pausing needs no confirmation");
        let written: serde_json::Value = serde_json::from_slice(&fs::read(&path).expect("the file")).expect("json");
        assert!(written.get("remote").is_none(), "{written}");
        assert!(written["folders"][0].get("codingSessions").is_none(), "{written}");
        // A `false` or a word was never what the host wrote: still no file it can read.
        for odd in [json!(false), json!("true"), json!(null)] {
            let mut file = file_of(&chosen());
            file["remote"] = odd;
            fs::write(&path, file.to_string()).expect("a file");
            assert_eq!(read(&path), (Policy::nothing_chosen(), Loaded::Reset), "{file}");
        }
    }

    fn says(on: bool, seq: u64) -> RemoteGrant {
        RemoteGrant { on, seq }
    }

    #[test]
    fn remote_is_on_only_through_a_grant_that_says_on_and_the_newest_one_wins() {
        let dir = TempDir::new("store-grant");
        let path = dir.path().join("policy.json");
        write(&path, &chosen()).expect("written");
        let (mut store, _) = Store::open(path.clone());
        assert!(!store.settings().remote && store.grant_seq() == 0, "no grant, no Remote");
        assert!(store.take_grant(says(true, 3), b"three").expect("kept"));
        assert!(store.settings().remote && store.grant_seq() == 3);
        // An older or equal grant changes nothing, however it says.
        assert!(!store.take_grant(says(false, 3), b"same").expect("ignored"));
        assert!(!store.take_grant(says(false, 2), b"older").expect("ignored"));
        assert!(store.settings().remote && store.grant_bytes() == Some(b"three".as_slice()));
        // A newer grant that says off turns it off at once, and on turns it back.
        assert!(store.take_grant(says(false, 4), b"four").expect("kept"));
        assert!(!store.settings().remote);
        assert!(store.take_grant(says(true, 5), b"five").expect("kept"));
        assert!(store.settings().remote);
        // It survives a restart, and the settings file never holds it.
        let (again, _) = Store::open(path.clone());
        assert!(again.settings().remote && again.grant_seq() == 5 && again.grant_bytes() == Some(b"five".as_slice()));
        let written: serde_json::Value = serde_json::from_slice(&fs::read(&path).expect("the file")).expect("json");
        assert!(written.get("remote").is_none(), "{written}");
        assert!(!read(&path).0.remote);
    }

    #[test]
    fn a_grant_a_rotation_overtook_is_kept_as_off_with_its_seq_so_nothing_older_turns_remote_on_again() {
        let dir = TempDir::new("store-grant-ended");
        let path = dir.path().join("policy.json");
        let (mut store, _) = Store::open(path.clone());
        assert!(!store.end_grant().expect("nothing kept"), "no grant, nothing to end");
        assert!(store.take_grant(says(true, 4), b"four").expect("kept"));
        assert!(store.settings().remote);
        assert!(store.end_grant().expect("ended"));
        assert!(!store.settings().remote && store.grant_seq() == 4 && store.grant_bytes() == Some(b"four".as_slice()));
        assert!(!store.end_grant().expect("ended already"), "ended once");
        // Neither the same grant nor an older one turns it back on, here or after a restart; a newer one does.
        assert!(!store.take_grant(says(true, 4), b"four").expect("ignored"));
        assert!(!store.take_grant(says(true, 3), b"three").expect("ignored"));
        let (mut again, _) = Store::open(path);
        assert!(!again.settings().remote && again.grant_seq() == 4);
        assert!(!again.take_grant(says(true, 4), b"four").expect("ignored"));
        assert!(again.take_grant(says(true, 5), b"five").expect("kept"));
        assert!(again.settings().remote);
    }

    #[test]
    fn a_grant_file_that_is_not_exactly_a_grant_is_none() {
        let dir = TempDir::new("store-grant-file");
        let path = dir.path().join("policy.json");
        write(&path, &chosen()).expect("written");
        let grant = dir.path().join("remote-grant.json");
        for text in [
            r#"{"on":true,"seq":0,"grant":"AAAA"}"#,
            r#"{"on":"yes","seq":1,"grant":"AAAA"}"#,
            r#"{"on":true,"seq":1}"#,
            r#"{"on":true,"seq":1,"grant":"AAAA","more":1}"#,
            r#"{"on":true,"seq":1,"grant":"not base64!"}"#,
            "not json",
        ] {
            fs::write(&grant, text).expect("a file");
            let (store, _) = Store::open(path.clone());
            assert!(!store.settings().remote && store.grant_seq() == 0, "{text}");
        }
        fs::write(&grant, r#"{"on":true,"seq":1,"grant":"AAAA"}"#).expect("a file");
        assert!(Store::open(path).0.settings().remote);
    }

    #[test]
    fn the_persons_own_off_wins_over_the_grant_and_on_again_needs_their_confirmation() {
        let dir = TempDir::new("store-remote");
        let path = dir.path().join("policy.json");
        write(&path, &chosen()).expect("written");
        let (mut store, _) = Store::open(path.clone());
        store.take_grant(says(true, 1), b"one").expect("kept");
        assert!(store.settings().remote && !store.local_off());
        store.change(&[Change::SetRemote(false)], None).expect("off needs no confirmation");
        assert!(!store.settings().remote && store.local_off());
        assert!(dir.path().join("remote-off").exists());
        // A restart keeps it off; a newer grant that says on does not undo the person's Off.
        let (mut store, _) = Store::open(path.clone());
        assert!(!store.settings().remote && store.local_off());
        store.take_grant(says(true, 2), b"two").expect("kept");
        assert!(!store.settings().remote, "the pod can't turn on what the person turned off here");
        // On again is a loosening: it waits for the person's yes, beside a change that tightens too.
        assert!(matches!(store.change(&[Change::SetRemote(true)], None), Err(NotChanged::Refused(ChangeRefused::NeedsConfirmation))));
        assert!(matches!(store.change(&[Change::Pause, Change::SetRemote(true)], None), Err(NotChanged::Refused(ChangeRefused::NeedsConfirmation))));
        assert!(!store.settings().remote && store.local_off() && dir.path().join("remote-off").exists(), "nothing moved");
        store.change(&[Change::SetRemote(true)], Some(Confirmed::by_the_person())).expect("the person confirmed");
        assert!(store.settings().remote && !store.local_off());
        assert!(!dir.path().join("remote-off").exists());
        let written: serde_json::Value = serde_json::from_slice(&fs::read(&path).expect("the file")).expect("json");
        assert!(written.get("remote").is_none(), "{written}");
    }

    #[test]
    fn the_persons_yes_to_remote_turns_nothing_on_while_no_grant_says_so() {
        let dir = TempDir::new("store-remote-no-grant");
        let path = dir.path().join("policy.json");
        write(&path, &chosen()).expect("written");
        let (mut store, _) = Store::open(path);
        store.change(&[Change::SetRemote(true)], Some(Confirmed::by_the_person())).expect("the person confirmed");
        assert!(!store.settings().remote, "only a verified grant makes Remote on");
    }

    #[test]
    fn written_atomically_and_read_back() {
        let dir = TempDir::new("store-writes");
        let path = dir.path().join("policy.json");
        write(&path, &chosen()).expect("written");
        assert_eq!(read(&path), (chosen(), Loaded::Read));
        let paused = Policy { paused: true, ..chosen() };
        write(&path, &paused).expect("written over");
        assert_eq!(parse(&fs::read(&path).expect("the file")), Some(paused));
        let names: Vec<String> =
            fs::read_dir(dir.path()).expect("the folder").map(|entry| entry.expect("an entry").file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["policy.json"], "no temporary file left");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).expect("the file").permissions().mode() & 0o777, 0o600);
        }
        let invalid =
            Policy { folders: vec![FolderSetting::sylo_folder("/Users/ana/Sylo"), FolderSetting::sylo_folder("/Users/ana/Other")], ..Policy::default() };
        assert!(write(&path, &invalid).is_err());
        assert_eq!(read(&path).1, Loaded::Read, "a refused write leaves the file as it was");
    }

    #[test]
    fn tightening_applies_at_once_and_loosening_needs_the_person() {
        let dir = TempDir::new("store-changes");
        let path = dir.path().join("policy.json");
        write(&path, &chosen()).expect("written");
        let (mut store, loaded) = Store::open(path.clone());
        assert_eq!(loaded, Loaded::Read);

        let choose = Change::ChooseFolder { root: String::from("/Users/ana/Notes"), sylo: false };
        assert!(matches!(store.change(&[Change::Pause, Change::Resume], None), Ok(())), "pausing and resuming at once changes nothing");
        assert!(matches!(store.change(std::slice::from_ref(&choose), None), Err(NotChanged::Refused(ChangeRefused::NeedsConfirmation))));
        assert_eq!(store.settings(), &chosen());
        assert_eq!(read(&path).0, chosen());

        store.change(&[Change::Pause], None).expect("pausing needs no confirmation");
        assert!(store.settings().paused && read(&path).0.paused);
        assert!(matches!(store.change(&[Change::Resume], None), Err(NotChanged::Refused(ChangeRefused::NeedsConfirmation))));
        store.change(&[Change::Resume, choose], Some(Confirmed::by_the_person())).expect("the person confirmed");
        assert_eq!(read(&path).0.folders.len(), 2);
        let (reopened, _) = Store::open(path.clone());
        assert_eq!(reopened.settings(), store.settings());

        // A file that can't be written: tightening still applies, loosening doesn't.
        let (mut stuck, _) = Store::open(dir.path().join("missing").join("policy.json"));
        assert!(matches!(stuck.change(&[Change::Pause], None), Err(NotChanged::NotSaved(_))));
        assert!(stuck.settings().paused);
        assert!(matches!(stuck.change(&[Change::Resume], Some(Confirmed::by_the_person())), Err(NotChanged::NotSaved(_))));
        assert!(stuck.settings().paused);
    }
}
