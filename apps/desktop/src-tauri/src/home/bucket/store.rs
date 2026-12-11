//! The places file and the keychain entries: the ONE place a bucket's key is read or written.
//!
//! - `drive/buckets.json` in the app's data folder (not the home's, so a package of the home never carries it), `0600`, written whole and under a lock, by the
//!   window (`add`, `leave`) and by the agent (`forget`, once a leaving place is empty);
//! - one keychain entry a place, in the keystore's native space (`keys::native_name`), which no command of the page can read, write or erase. The entry says
//!   which endpoint, bucket and region it was stored for (`fingerprint`), and a file edited to name another endpoint or bucket gets no key (`NotSet`), so
//!   the file alone can never send a key anywhere it was not given for.
//!
//! What reads a key hands back a [`Signer`]: it signs a request and shows nothing (no getter, no serialization, a `Debug` that names no byte), and its
//! bytes are wiped when it is dropped. Nothing else in the app touches a key.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{Value, json};
use zeroize::Zeroizing;

use super::endpoint::{self, Site};
use super::sigv4::{self, Parts, Signed};
use crate::home::private;
use crate::keys::Store;

/// The folder under the app's data folder and the file in it.
pub const FOLDER: &str = "drive";
pub const FILE: &str = "buckets.json";
const LOCK: &str = "buckets.lock";
/// Places in this slice.
pub const MAX_PLACES: usize = 4;
/// The most the places file holds.
const MAX_FILE: u64 = 16 * 1024;
/// One gigabyte and one hundred terabytes, the capacity a person may give a bucket.
pub const MIN_CAPACITY: u64 = 1_000_000_000;
pub const MAX_CAPACITY: u64 = 100_000_000_000_000;
const MAX_NAME: usize = 40;
const MAX_KEY: usize = 128;

/// One place, as the file keeps it. Nothing here is a key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Place {
    pub id: String,
    pub name: String,
    pub endpoint: Site,
    pub bucket: String,
    pub region: String,
    pub path_style: bool,
    /// Bytes the person lets Sylo use there.
    pub capacity: u64,
    /// Being emptied: nothing new goes there, and its files move to another place.
    pub leaving: bool,
    /// Seconds since 1970 when the round trip check last passed.
    pub tested: u64,
}

/// What a person typed or the file says is a bucket's name: 3 to 63 of lowercase letters, digits, dots and hyphens, starting and ending with a letter or digit.
pub fn bucket_ok(bucket: &str) -> bool {
    let edge = |byte: Option<&u8>| byte.is_some_and(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit());
    (3..=63).contains(&bucket.len())
        && edge(bucket.as_bytes().first())
        && edge(bucket.as_bytes().last())
        && bucket.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'.' | b'-'))
        && !bucket.contains("..")
}

/// A region: 1 to 32 of lowercase letters, digits and hyphens.
pub fn region_ok(region: &str) -> bool {
    (1..=32).contains(&region.len()) && region.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

/// A name the person gave the place: 1 to 40 characters, no control character.
pub fn name_ok(name: &str) -> bool {
    !name.trim().is_empty() && name.chars().count() <= MAX_NAME && !name.chars().any(char::is_control)
}

/// A key id or a secret: 1 to 128 printable ASCII characters with no space.
pub fn key_ok(key: &str) -> bool {
    !key.is_empty() && key.len() <= MAX_KEY && key.bytes().all(|byte| byte.is_ascii_graphic())
}

pub const fn capacity_ok(capacity: u64) -> bool {
    capacity >= MIN_CAPACITY && capacity <= MAX_CAPACITY
}

/// A place's id: 22 characters of base64url, the shape of every id the runtime makes.
pub fn id_ok(id: &str) -> bool {
    id.len() == 22 && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// A new place id from the system's generator.
///
/// # Errors
/// The system's when its generator fails.
pub fn new_id() -> io::Result<String> {
    let mut bytes = [0_u8; 16];
    crate::home::keeper::fill_random(&mut bytes)?;
    Ok(crate::hands::b64u::encode(&bytes))
}

/// The keystore name of a place's key, in the native space.
pub fn key_name(id: &str) -> String {
    crate::keys::native_name(&format!("drive-bucket-{id}"))
}

/// The three things a key is bound to, as one text.
fn fingerprint(place: &Place) -> String {
    format!("{}|{}|{}", place.endpoint.canonical(), place.bucket, place.region)
}

/// The key of one place, which signs and shows nothing.
pub struct Signer {
    id: Zeroizing<String>,
    secret: Zeroizing<String>,
    region: String,
}

impl std::fmt::Debug for Signer {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Signer").finish_non_exhaustive()
    }
}

impl Signer {
    /// A signer for the key `id` and `secret`, which must pass `key_ok`.
    pub fn new(id: &str, secret: &str, region: &str) -> Option<Self> {
        (key_ok(id) && key_ok(secret) && region_ok(region)).then(|| Self {
            id: Zeroizing::new(id.to_owned()),
            secret: Zeroizing::new(secret.to_owned()),
            region: region.to_owned(),
        })
    }

    pub fn region(&self) -> &str {
        &self.region
    }

    pub fn sign(&self, method: &str, path: &str, headers: &[(&str, &str)], payload_sha256: &str, now: u64) -> Signed {
        sigv4::sign(&self.id, &self.secret, &Parts { method, path, query: "", headers, payload_sha256, region: &self.region, now })
    }
}

/// A place and the key kept for it.
#[derive(Debug)]
pub struct Opened {
    pub place: Place,
    pub signer: Signer,
}

/// Why a place can't be used for a call.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Missing {
    /// No place of that id in the file.
    NoPlace,
    /// The place has no key that was stored for exactly this endpoint, bucket and region, or the keystore can't say.
    NotSet,
}

/// What `forget` did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Forgot {
    Done,
    NoPlace,
    /// The place is not being removed, so nothing of it is forgotten.
    NotLeaving,
}

/// The places of one app's data folder and the keystore their keys are in.
#[derive(Clone)]
pub struct Buckets {
    folder: PathBuf,
    keys: Option<Arc<dyn Store>>,
}

impl std::fmt::Debug for Buckets {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Buckets").finish_non_exhaustive()
    }
}

impl Buckets {
    /// The places of the app whose data folder is `data`.
    pub fn under(data: &Path) -> Self {
        Self { folder: data.join(FOLDER), keys: None }
    }

    /// The same, with the keystore the keys are kept in.
    #[must_use]
    pub fn with_keys(mut self, keys: Arc<dyn Store>) -> Self {
        self.keys = Some(keys);
        self
    }

    fn file(&self) -> PathBuf {
        self.folder.join(FILE)
    }

    /// The places the file holds, in its order: those that read, up to `MAX_PLACES`. A file that doesn't read, or isn't this person's own, holds none.
    /// `runtime` is the runtime's own port (0 while it does not listen), which no plain address may name.
    pub fn places(&self, runtime: u16) -> Vec<Place> {
        let Some(bytes) = read_file(&self.file()) else { return Vec::new() };
        parse(&bytes, runtime)
    }

    /// The place `id` and its key.
    ///
    /// # Errors
    /// [`Missing`].
    pub fn read(&self, id: &str, runtime: u16) -> Result<Opened, Missing> {
        let place = self.places(runtime).into_iter().find(|place| place.id == id).ok_or(Missing::NoPlace)?;
        let keys = self.keys.as_ref().ok_or(Missing::NotSet)?;
        let bytes = Zeroizing::new(keys.load(&key_name(id)).ok().flatten().ok_or(Missing::NotSet)?);
        let mut blob: Value = serde_json::from_slice(&bytes).map_err(|_| Missing::NotSet)?;
        if blob["for"].as_str() != Some(fingerprint(&place).as_str()) {
            return Err(Missing::NotSet);
        }
        let (Value::String(key_id), Value::String(secret)) = (blob["id"].take(), blob["secret"].take()) else { return Err(Missing::NotSet) };
        let (key_id, secret) = (Zeroizing::new(key_id), Zeroizing::new(secret));
        let signer = Signer::new(&key_id, &secret, &place.region).ok_or(Missing::NotSet)?;
        Ok(Opened { place, signer })
    }

    /// Keeps `place` and its key, the key first and the entry after, so a failure leaves nothing that sends a key anywhere: if the file can't be written the
    /// key is erased again.
    ///
    /// # Errors
    /// The file system's or the keystore's; a fifth place, or an id already there, is `InvalidInput`.
    pub fn write(&self, place: &Place, key_id: &str, secret: &str, runtime: u16) -> io::Result<()> {
        let Some(keys) = &self.keys else { return Err(io::Error::new(io::ErrorKind::Unsupported, "no keystore")) };
        if !(id_ok(&place.id) && key_ok(key_id) && key_ok(secret) && valid(place)) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "a place that does not fit"));
        }
        private::folder(&self.folder)?;
        let _lock = private::wait_for_lock(&self.folder.join(LOCK))?;
        let mut places = self.places(runtime);
        if places.len() >= MAX_PLACES || places.iter().any(|kept| kept.id == place.id) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "too many places"));
        }
        let blob = Zeroizing::new(json!({ "for": fingerprint(place), "id": key_id, "secret": secret }).to_string().into_bytes());
        keys.store(&key_name(&place.id), &blob).map_err(|_| io::Error::other("the keystore"))?;
        places.push(place.clone());
        if let Err(error) = self.put(&places) {
            keys.erase(&key_name(&place.id));
            return Err(error);
        }
        Ok(())
    }

    /// Marks `id` as being removed. `false` when there is no such place.
    ///
    /// # Errors
    /// The file system's.
    pub fn leave(&self, id: &str, runtime: u16) -> io::Result<bool> {
        let _lock = private::wait_for_lock(&self.lock_path()?)?;
        let mut places = self.places(runtime);
        let Some(place) = places.iter_mut().find(|place| place.id == id) else { return Ok(false) };
        if !place.leaving {
            place.leaving = true;
            self.put(&places)?;
        }
        Ok(true)
    }

    /// Forgets the place `id` and its key, only when it is being removed (the runtime says it holds nothing there).
    ///
    /// # Errors
    /// The file system's.
    pub fn forget(&self, id: &str, runtime: u16) -> io::Result<Forgot> {
        let _lock = private::wait_for_lock(&self.lock_path()?)?;
        let mut places = self.places(runtime);
        let Some(at) = places.iter().position(|place| place.id == id) else { return Ok(Forgot::NoPlace) };
        if !places[at].leaving {
            return Ok(Forgot::NotLeaving);
        }
        places.remove(at);
        // The entry first: a key left with no place is a leak of nothing, a place left with no key is as good as gone.
        if let Some(keys) = &self.keys {
            keys.erase(&key_name(id));
        }
        self.put(&places)?;
        Ok(Forgot::Done)
    }

    fn lock_path(&self) -> io::Result<PathBuf> {
        private::folder(&self.folder)?;
        Ok(self.folder.join(LOCK))
    }

    /// The file, whole or not at all.
    fn put(&self, places: &[Place]) -> io::Result<()> {
        let path = self.file();
        let fresh = path.with_extension("new");
        let _ = fs::remove_file(&fresh);
        let listed: Vec<Value> = places
            .iter()
            .map(|place| {
                json!({
                    "id": place.id,
                    "name": place.name,
                    "endpoint": place.endpoint.canonical(),
                    "bucket": place.bucket,
                    "region": place.region,
                    "path_style": place.path_style,
                    "capacity": place.capacity,
                    "role": "store",
                    "leaving": place.leaving,
                    "tested": place.tested,
                })
            })
            .collect();
        private::write_whole(&fresh, &path, json!({ "v": 1, "places": listed }).to_string().as_bytes())
    }
}

fn valid(place: &Place) -> bool {
    id_ok(&place.id) && name_ok(&place.name) && bucket_ok(&place.bucket) && region_ok(&place.region) && capacity_ok(place.capacity)
}

/// The file's bytes when it is a file of this person's own that is short enough: a link, a folder, someone else's file or a long file holds no place.
fn read_file(path: &Path) -> Option<Vec<u8>> {
    use std::io::Read as _;
    let found = private::look(path).ok().filter(|found| found.file && found.own && found.len <= MAX_FILE)?;
    let mut bytes = Vec::with_capacity(usize::try_from(found.len).unwrap_or(0));
    private::read_file(path).ok()?.take(MAX_FILE + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= MAX_FILE).then_some(bytes)
}

fn parse(bytes: &[u8], runtime: u16) -> Vec<Place> {
    let Ok(value) = serde_json::from_slice::<Value>(bytes) else { return Vec::new() };
    if value["v"].as_u64() != Some(1) {
        return Vec::new();
    }
    let mut places: Vec<Place> = Vec::new();
    for entry in value["places"].as_array().map(Vec::as_slice).unwrap_or_default() {
        let Some(place) = parse_place(entry, runtime) else { continue };
        if places.len() < MAX_PLACES && places.iter().all(|kept| kept.id != place.id) {
            places.push(place);
        }
    }
    places
}

fn parse_place(entry: &Value, runtime: u16) -> Option<Place> {
    let place = Place {
        id: entry["id"].as_str()?.to_owned(),
        name: entry["name"].as_str()?.to_owned(),
        endpoint: endpoint::parse(entry["endpoint"].as_str()?, runtime).ok()?,
        bucket: entry["bucket"].as_str()?.to_owned(),
        region: entry["region"].as_str()?.to_owned(),
        path_style: entry["path_style"].as_bool()?,
        capacity: entry["capacity"].as_u64()?,
        leaving: entry["leaving"].as_bool()?,
        tested: entry["tested"].as_u64()?,
    };
    (entry["role"].as_str() == Some("store") && valid(&place)).then_some(place)
}

#[cfg(test)]
mod tests;
