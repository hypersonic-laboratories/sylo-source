//! The model this computer's person chose for Sylo, kept on this computer and nowhere else: which kind of app, where it is (`target::Target`), which model,
//! and how much room for a long chat the test proved. One small file in the app's data folder (`model/choice.json`, private to the person: `home::private`),
//! written only after this computer's own test of exactly that choice (`trial::was_tested`) and read afresh on every call, so a change applies to the next
//! call and nothing is cached. Both the agent of a Sylo that lives here (`home::model`) and the computer's own link read it, on every system.
//!
//! The address, the prefix and the key never leave this computer: the file and the keystore are the only places they are kept, and no frame, record or log
//! line carries them. The key, when the app asks for one, is a blob in this computer's keystore (`keys`), sent as `authorization: Bearer` to that target alone:
//! the blob holds the target it was stored for next to the key, and `key` gives it back only for that same target, so a file that comes to name another
//! address (a partial write, another process of this person) never sends the key there. The blob's name is in the keystore's native space
//! (`keys::NATIVE_PREFIX`), which no command of the page can read, write or erase.
//!
//! The `tested` member of the file marks a file of this format and is no control: any process of this person can write it. What keeps an untested model
//! from being used is `trial::was_tested` when the choice is made and `forward::tested` on every call.
//!
//! A choice an earlier build wrote beside the home's files (`local-model.json`: app and port, always on the loopback) is read once when there is no file of
//! the new kind: it is written out as one (`Files::read`) and the old file removed, so the old format has no life of its own.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{Value, json};
use zeroize::Zeroizing;

use super::App;
use super::target::{Target, is_key};
use crate::home::private;
use crate::keys::Store;

/// The folder in the app's data folder that holds the choice.
pub const FOLDER: &str = "model";
/// The choice's file in that folder.
pub const FILE: &str = "choice.json";
/// The file an earlier build kept the choice in, in the home's folder.
pub const LEGACY_FILE: &str = "local-model.json";
/// What the key is called in the keystore's native space (`keys::native_name`), the one place this name is made.
const KEY_KIND: &str = "model-key";
/// The most a choice file may hold; anything longer is not this file.
const MAX_FILE: usize = 2048;
/// The longest model name kept.
pub const MAX_MODEL: usize = 256;

/// The kind of app, where it is, the model and the room for a long chat (in tokens) the person chose and this computer tested.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Choice {
    pub app: App,
    pub target: Target,
    pub model: String,
    pub context: u64,
    /// Whether the app asks for a key, which the keystore holds.
    pub keyed: bool,
}

/// Where this computer keeps the choice and the key.
#[derive(Clone)]
pub struct Files {
    folder: PathBuf,
    legacy: Option<PathBuf>,
    keys: Option<Arc<dyn Store>>,
}

/// The name the key is kept under in the keystore: in the native space, which the page's commands refuse.
pub fn key_name() -> String {
    crate::keys::native_name(KEY_KIND)
}

/// What the blob in the keystore says: the key and the target it was stored for, as the file keeps that target.
fn key_blob(target: &Target, key: &str) -> Zeroizing<Vec<u8>> {
    Zeroizing::new(json!({ "for": fingerprint(target), "key": key }).to_string().into_bytes())
}

/// A target as one piece of text, for binding a key to it.
fn fingerprint(target: &Target) -> String {
    format!("{}|{}|{}", target.host_text(), target.port(), target.prefix())
}

impl std::fmt::Debug for Files {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Files").finish_non_exhaustive()
    }
}

impl Files {
    /// The choice of the app whose data folder is `data`.
    pub fn under(data: &Path) -> Self {
        Self { folder: data.join(FOLDER), legacy: None, keys: None }
    }

    /// The same, also reading (and removing) the choice an earlier build kept in the home's folder `home`.
    #[must_use]
    pub fn with_legacy(mut self, home: &Path) -> Self {
        self.legacy = Some(home.to_path_buf());
        self
    }

    /// The same, with the keystore the key is kept in.
    #[must_use]
    pub fn with_keys(mut self, keys: Arc<dyn Store>) -> Self {
        self.keys = Some(keys);
        self
    }

    fn file(&self) -> PathBuf {
        self.folder.join(FILE)
    }

    /// The choice, if there is one that can be used: a known kind of app at a target the rule allows (`runtime` is the runtime's own port, 0 while it does not
    /// listen, never a target), a model and a room for chat, in a file of this format. Anything else is as if none were made. An earlier build's file is
    /// taken in here: written as a file of this format, and removed, when there is none of this format yet.
    pub fn read(&self, runtime: u16) -> Option<Choice> {
        if let Some(text) = read_file(&self.file()) {
            return parse(&text, runtime);
        }
        let home = self.legacy.as_ref()?;
        let choice = parse_legacy(&read_file(&home.join(LEGACY_FILE))?, runtime)?;
        // Only where the new file is not there at all: a file of the new kind that can't be read is never written over by a read.
        if matches!(fs::symlink_metadata(self.file()), Err(error) if error.kind() == io::ErrorKind::NotFound) && self.put(&choice).is_ok() {
            let _ = self.remove_legacy();
        }
        Some(choice)
    }

    /// Keeps `choice`, privately, and `key` in the keystore (or removes the one kept, with `None`), for the next call. Only a choice this computer tested is
    /// written: the caller checks (`trial::was_tested`).
    ///
    /// The file is written first and the key after, and the key is stored bound to the target (`key`), so no order of failure sends a key to an address it was
    /// not given for: if the file can't be written nothing else changes, and if the key can't be stored the choice is removed rather than left half made.
    ///
    /// # Errors
    /// The file system's, or the keystore's.
    pub fn write(&self, choice: &Choice, key: Option<&str>) -> io::Result<()> {
        if choice.keyed != key.is_some() || key.is_some_and(|key| !is_key(key)) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "a key that does not fit"));
        }
        if key.is_some() && self.keys.is_none() {
            return Err(io::Error::new(io::ErrorKind::Unsupported, "no keystore"));
        }
        self.put(choice)?;
        match (key, &self.keys) {
            (Some(key), Some(keys)) => {
                if keys.store(&key_name(), &key_blob(&choice.target, key)).is_err() {
                    let _ = fs::remove_file(self.file());
                    return Err(io::Error::other("the keystore"));
                }
            }
            (None, Some(keys)) => keys.erase(&key_name()),
            _ => {}
        }
        self.remove_legacy()
    }

    /// The choice's file, whole or not at all.
    fn put(&self, choice: &Choice) -> io::Result<()> {
        private::folder(&self.folder)?;
        let path = self.file();
        let fresh = path.with_extension("new");
        let _ = fs::remove_file(&fresh);
        let target = json!({ "ip": choice.target.host_text(), "port": choice.target.port(), "prefix": choice.target.prefix() });
        let text = json!({
            "v": 2,
            "app": choice.app.name(),
            "target": target,
            "model": choice.model,
            "context": choice.context,
            "keyed": choice.keyed,
            // Marks a file of this format; no control (see the module's notes).
            "tested": true,
        })
        .to_string();
        private::write_whole(&fresh, &path, text.as_bytes())
    }

    /// Removes the choice and the key; none is a success.
    ///
    /// # Errors
    /// The file system's, other than a file not being there.
    pub fn forget(&self) -> io::Result<()> {
        if let Some(keys) = &self.keys {
            keys.erase(&key_name());
        }
        let removed = match fs::remove_file(self.file()) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        };
        removed.and(self.remove_legacy())
    }

    fn remove_legacy(&self) -> io::Result<()> {
        let Some(home) = &self.legacy else { return Ok(()) };
        match fs::remove_file(home.join(LEGACY_FILE)) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }

    /// The key of a choice that has one, from the keystore, if it was stored for `target` and no other.
    pub fn key(&self, target: &Target) -> Option<Zeroizing<String>> {
        let bytes = Zeroizing::new(self.keys.as_ref()?.load(&key_name()).ok()??);
        let mut blob: Value = serde_json::from_slice(&bytes).ok()?;
        if blob["for"].as_str() != Some(fingerprint(target).as_str()) {
            return None;
        }
        let Value::String(key) = blob["key"].take() else { return None };
        let key = Zeroizing::new(key);
        is_key(&key).then_some(key)
    }
}

/// The file's text, when it is a file of this person's own that is short enough: a link, a folder, someone else's file or a long file is no choice.
fn read_file(path: &Path) -> Option<Vec<u8>> {
    read_file_by(path, private::look)
}

/// `read_file` with the way of looking at the path given, so a test can say the system found a file owned by someone else.
fn read_file_by(path: &Path, look: impl Fn(&Path) -> io::Result<private::Found>) -> Option<Vec<u8>> {
    use std::io::Read as _;
    let found = look(path).ok().filter(|found| found.file && found.own && found.len <= MAX_FILE as u64)?;
    let mut text = Vec::with_capacity(usize::try_from(found.len).unwrap_or(0));
    private::read_file(path).ok()?.take(MAX_FILE as u64 + 1).read_to_end(&mut text).ok()?;
    (text.len() <= MAX_FILE).then_some(text)
}

fn model_and_room(value: &Value) -> Option<(String, u64)> {
    let model = value["model"].as_str().filter(|model| !model.is_empty() && model.len() <= MAX_MODEL && !model.chars().any(char::is_control))?.to_owned();
    let context = value["context"].as_u64().filter(|context| *context > 0)?;
    Some((model, context))
}

fn parse(text: &[u8], runtime: u16) -> Option<Choice> {
    let value: Value = serde_json::from_slice(text).ok()?;
    if value["v"].as_u64() != Some(2) || value["tested"].as_bool() != Some(true) {
        return None;
    }
    let app = App::parse(value["app"].as_str()?)?;
    let listed = &value["target"];
    let target = Target::from_parts(listed["ip"].as_str()?, listed["port"].as_u64()?, listed["prefix"].as_str()?, runtime)?;
    // Ollama's and LM Studio's routes are at the address's root: a prefix means nothing to them, and the file may not give one.
    if app != App::OpenAi && !target.prefix().is_empty() {
        return None;
    }
    let (model, context) = model_and_room(&value)?;
    let keyed = value["keyed"].as_bool()?;
    Some(Choice { app, target, model, context, keyed })
}

/// What an earlier build wrote: `{app, port, model, context}`, for Ollama or LM Studio on the loopback.
fn parse_legacy(text: &[u8], runtime: u16) -> Option<Choice> {
    let value: Value = serde_json::from_slice(text).ok()?;
    let app = App::parse(value["app"].as_str()?).filter(|app| *app != App::OpenAi)?;
    let target = Target::from_parts("localhost", value["port"].as_u64()?, "", runtime)?;
    let (model, context) = model_and_room(&value)?;
    Some(Choice { app, target, model, context, keyed: false })
}

#[cfg(test)]
mod tests;
