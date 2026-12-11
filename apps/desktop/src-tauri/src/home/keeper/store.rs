//! What the keeper keeps between requests (key release spec, rule 66), all of it public or content-free, in one file of the home's folder
//! written whole: when its storage began, the heads of its pinned chain, the cancel records for good, the home receipt chain's head, each
//! root's served count and its kept receipts and releases (sealed to activations the keeper can't open), each until its occurrence's end, and
//! each device's stamp. Never a key, an opened release, a scope secret or an intent beyond its root's id.
//!
//! The file is 0600 in the 0700 home folder, written to a new file and renamed over the old, so a crash leaves the one before or the one
//! after, never half of either. A file that doesn't read is a loss of storage (rule 36): the keeper starts again with a new `since`.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::super::private;
use super::core::ScopeEpoch;

/// The file's name in the home's folder.
pub const FILE: &str = "keeper.json";
/// The most the file may hold: a chain's heads (each at most 2 MiB, a handful in a person's life) and small records.
const MAX_FILE: u64 = 64 * 1024 * 1024;

/// A cancel record (crypto objects spec, rule 98): an intent's id in base64url, or a routine's or task's id.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Cancelled {
    Intent(String),
    Routine(String),
    Task(String),
}

/// A receipt chain's head: its `seq` and id in base64url.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReceiptHead {
    pub seq: u64,
    pub id: String,
}

/// A release kept for a root and an occurrence (a task's or web intent's: an activation), until the occurrence's end.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Served {
    pub root: String,
    pub slot: String,
    pub made: u64,
    pub until: u64,
    pub aud: String,
    pub receipt: String,
    pub release: String,
    pub scopes: Vec<ScopeEpoch>,
    /// The release's Unlock Log entry, its idempotency key and envelope, while it isn't known to be appended: sent again, byte for byte,
    /// before the kept release is served (backend API spec, rule 68).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unlogged: Option<Entry>,
}

/// An Unlock Log entry as `post_unlock_log` takes it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    pub envelope: String,
}

/// Everything the keeper keeps.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Kept {
    pub since: u64,
    /// The pinned chain's heads from its genesis, in base64url.
    pub heads: Vec<String>,
    pub cancels: Vec<Cancelled>,
    pub receipts: Option<ReceiptHead>,
    /// Each root's served occurrences (a task's or web intent's releases made), by the root's id in base64url.
    pub roots: BTreeMap<String, u64>,
    pub served: Vec<Served>,
    /// Each device's newest stamp, by its id in base64url.
    pub stamps: BTreeMap<String, u64>,
    /// Whether a rotation head ever replaced heads of this chain (home spec, rule 42): then a chain that lists this computer no more
    /// wipes its home only once its own window erased the device's keys (rule 67). Never set back.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub replaced: bool,
}

impl Kept {
    /// A new storage, begun at `now` (crypto objects spec, rule 100).
    pub fn begun(now: u64) -> Self {
        Self { since: now, ..Self::default() }
    }

    /// The release kept for `root` and `slot`.
    pub fn served(&self, root: &str, slot: &str) -> Option<&Served> {
        self.served.iter().find(|served| served.root == root && served.slot == slot)
    }

    /// Forgets the releases whose occurrence ended by `now` (rule 33).
    pub fn lapse(&mut self, now: u64) {
        self.served.retain(|served| served.until > now);
    }

    /// The pinned chain took a rotation head (key release spec, rules 80 and 81; crypto objects spec, rule 341): every release kept was
    /// sealed under an epoch older than the rotation's and is served to nobody again, and every stamp is a device's of the chain before it,
    /// which lists none of them now. Written with the head, in the one write. The heads, the cancel records, the receipt chain's head
    /// and each root's count stay: they are the chain's and the log's, and no key.
    pub fn rotated(&mut self) {
        self.served.clear();
        self.stamps.clear();
    }

    /// Keeps a cancel record, once.
    pub fn cancel(&mut self, record: Cancelled) {
        if !self.cancels.contains(&record) {
            self.cancels.push(record);
        }
    }

    /// Keeps `seen` as `device`'s stamp when it is later than the one kept.
    pub fn stamp(&mut self, device: String, seen: u64) {
        let kept = self.stamps.entry(device).or_insert(seen);
        *kept = (*kept).max(seen);
    }
}

/// The keeper's file.
#[derive(Clone, Debug)]
pub struct Store {
    path: PathBuf,
}

impl Store {
    pub fn at(folder: &Path) -> Self {
        Self { path: folder.join(FILE) }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// What the file holds; a new storage begun at `now` when there is none or it doesn't read (a loss of storage, rule 36), written at once
    /// so its `since` stays.
    ///
    /// # Errors
    /// The system's when a new storage can't be written.
    pub fn load(&self, now: u64) -> io::Result<Kept> {
        if let Some(kept) = self.read() {
            return Ok(kept);
        }
        let kept = Kept::begun(now);
        self.write(&kept)?;
        Ok(kept)
    }

    fn read(&self) -> Option<Kept> {
        let found = private::look(&self.path).ok()?;
        if !found.file || !found.own || found.len > MAX_FILE {
            return None;
        }
        serde_json::from_slice(&fs::read(&self.path).ok()?).ok()
    }

    /// Writes `kept` whole: a new 0600 file beside the old, synced, then renamed over it.
    ///
    /// # Errors
    /// The system's.
    pub fn write(&self, kept: &Kept) -> io::Result<()> {
        let text = serde_json::to_vec(kept).map_err(io::Error::other)?;
        let fresh = self.path.with_extension("json.new");
        let _ = fs::remove_file(&fresh);
        private::write_whole(&fresh, &self.path, &text)
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    use super::{Cancelled, Kept, Store};
    use crate::hands::testing::TempDir;

    #[test]
    fn what_the_keeper_keeps_survives_it_and_a_file_that_doesnt_read_is_a_new_start() {
        let dir = TempDir::new("keeper-store");
        let store = Store::at(dir.path());
        let mut kept = store.load(1000).expect("begun");
        assert_eq!(kept.since, 1000);
        assert_eq!(store.load(2000).expect("kept").since, 1000, "the storage's start stays");
        kept.cancel(Cancelled::Routine(String::from("r")));
        kept.cancel(Cancelled::Routine(String::from("r")));
        kept.stamp(String::from("d"), 5);
        kept.stamp(String::from("d"), 3);
        store.write(&kept).expect("written");
        let again = store.load(3000).expect("read");
        assert_eq!(again.cancels.len(), 1);
        assert_eq!(again.stamps["d"], 5, "a stamp moves forward only");
        #[cfg(unix)]
        assert_eq!(fs::metadata(store.path()).expect("there").permissions().mode() & 0o777, 0o600);
        #[cfg(windows)]
        assert!(super::private::look(store.path()).expect("there").private, "the person's alone");
        fs::write(store.path(), b"{not json").expect("broken");
        assert_eq!(store.load(4000).expect("a new start"), Kept::begun(4000));
    }
}
