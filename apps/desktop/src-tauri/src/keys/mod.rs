//! This computer's keys for the crypto core (crypto objects spec, rules 31, 244 and 245): what a phone's key module (`modules/sylo-keys`) does,
//! on a desktop. P-256 keys made and kept by the system, by alias, whose private halves never leave it: on a Mac in the Secure Enclave
//! (`macos`), on Windows in the TPM behind a Windows Hello check (`cng`), on Linux in files only the person's account can read, behind its
//! password (`linux`, `soft`); and small blobs kept on this computer only. The page passes aliases, messages, prompts and public points, and
//! gets back public keys, DER signatures and x-coordinates: no answer here ever holds a private key, and nothing exports one.
//!
//! A background key signs without a prompt. A presence key signs only after a fresh check of the person, whose words the page supplies, as on
//! a phone: Touch ID or the Mac's password, Windows Hello, or the Linux account's password. One check may cover an approval's two signatures
//! (a hold), for a few seconds and two signatures at most. A key made with no secure hardware under it is said to be `software`, and the
//! device made with it is marked so in its bundle entry (`soft`, or `dev` for a development build's); the page reads which from
//! [`Keys::software_fallback`] and the level `generate` gives.
//!
//! Signed nowhere through here: a home or a move statement, which only the app's own take-in signs behind its native sheet, a host proof,
//! which only this Mac's own host signs, nor a home ticket, tunnel proof, home receipt or manifest, which only the home keeper signs
//! (`native_kinds`).
//!
//! A presence key's check is of the class `passcode` unless the store says so through its `user_verified` (a TPM key behind Windows Hello): the
//! class `passkey` (rule 250), a word this computer keeps and never puts in a bundle entry or an approval.
//!
//! Every answer is a small JSON map, `{"ok": true, ...}` or `{"ok": false, "code": ...}`, with the phone module's codes, so the page's device
//! code reads both the same. Nothing here logs an alias, a message, a prompt or a key.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};
use zeroize::Zeroizing;

pub mod files;
#[cfg(any(target_os = "macos", test))]
pub mod moving;
pub mod native_kinds;
pub mod soft;

#[cfg(target_os = "windows")]
pub mod cng;
#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(target_os = "macos")]
pub mod macos;

/// The longest alias or blob name: the app's are `sylo.<tag>.<purpose>` and `sylo.vault.<tag>`, under 40 characters.
pub const MAX_NAME: usize = 128;
/// The largest message a key signs: the largest call the page sends the crypto core (`native::MAX_BODY`), which no object it signs exceeds.
pub const MAX_MESSAGE: usize = crate::native::MAX_BODY;
/// The largest blob: a sealed vault is a few hundred bytes.
pub const MAX_BLOB: usize = 65_536;
/// The Locked folder's copy: its lock id, key id and secret (16 + 16 + 32 bytes), with room.
const MAX_LOCK_COPY: usize = 128;
/// The keystore kind of the Locked copy under `native_name`, and the fixed input its check signs (the signature is dropped).
const LOCK_COPY: &str = "lock.copy";
/// The purpose of a hold made for one Locked answer: the only hold `lock_open` accepts.
pub const LOCKED_ANSWER: &str = "locked-answer";
const LOCK_CHECK: &[u8] = b"sylo/v1/lock-check";
/// The longest prompt, in characters: the app's are one short line.
pub const MAX_PROMPT: usize = 240;
/// How many presence signatures one held check covers: an approval's two (its statement or grant, then its request proof).
pub const HELD_SIGNATURES: u8 = 2;
/// How long a held check lets its next signature through once it passed, and how long one never used is kept at most.
pub const HELD_AFTER_CHECK: Duration = Duration::from_secs(10);
pub const HELD_UNUSED: Duration = Duration::from_secs(120);
/// Held checks open at once; the page needs one at a time, so more are refused rather than kept.
pub const MAX_HOLDS: usize = 8;

/// What a key is for, as the page names it when it makes one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Purpose {
    /// A device's background key: signs without a prompt.
    Background,
    /// A presence key bound to the current biometric set: Touch ID on a Mac with a Secure Enclave, nowhere else.
    Biometric,
    /// A presence key that also opens with the computer's own password (Touch ID or the password on a Mac, Windows Hello, the Linux password).
    Passcode,
    /// The vault key the device's sealed storage opens with: ECDH only, never a signature.
    Vault,
    /// A presence key with no check of its own, for a development build alone (`software_fallback`).
    PresenceFallback,
}

impl Purpose {
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "background" => Some(Self::Background),
            "biometric" => Some(Self::Biometric),
            "passcode" => Some(Self::Passcode),
            "vault" => Some(Self::Vault),
            "presence-fallback" => Some(Self::PresenceFallback),
            _ => None,
        }
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Background => "background",
            Self::Biometric => "biometric",
            Self::Passcode => "passcode",
            Self::Vault => "vault",
            Self::PresenceFallback => "presence-fallback",
        }
    }

    /// The one-byte code a kept key's file or record names its purpose by.
    pub const fn code(self) -> u8 {
        match self {
            Self::Background => 1,
            Self::Biometric => 2,
            Self::Passcode => 3,
            Self::Vault => 4,
            Self::PresenceFallback => 5,
        }
    }

    pub const fn from_code(code: u8) -> Option<Self> {
        match code {
            1 => Some(Self::Background),
            2 => Some(Self::Biometric),
            3 => Some(Self::Passcode),
            4 => Some(Self::Vault),
            5 => Some(Self::PresenceFallback),
            _ => None,
        }
    }

    /// Whether it signs only after a check of the person.
    pub const fn checks_person(self) -> bool {
        matches!(self, Self::Biometric | Self::Passcode)
    }

    /// Whether it signs at all: every key but the vault key.
    pub const fn signs(self) -> bool {
        !matches!(self, Self::Vault)
    }
}

/// Where the system made a key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    SecureEnclave,
    Tpm,
    /// No secure hardware under it: Linux, a PC without a TPM, a Mac without a Secure Enclave, or a development build.
    Software,
}

impl Level {
    pub const fn name(self) -> &'static str {
        match self {
            Self::SecureEnclave => "secure-enclave",
            Self::Tpm => "tpm",
            Self::Software => "software",
        }
    }
}

/// Whether the computer can check the person with biometrics now: yes, not set up, or not at all.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Biometrics {
    Available,
    NotEnrolled,
    Unavailable,
}

impl Biometrics {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Available => "available",
            Self::NotEnrolled => "not-enrolled",
            Self::Unavailable => "unavailable",
        }
    }
}

/// A key just made: its public half, uncompressed, and where it lives.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Made {
    pub public: [u8; 65],
    pub level: Level,
}

/// Why a key operation gave nothing. The codes are the phone module's, so the page's device code reads both alike; `Failed` carries a
/// content-free code of the system's (an OS status, a step's name), never a message.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The person cancelled the check.
    Cancelled,
    /// No check the key needs is set up, or none could be shown.
    Unavailable,
    /// The key no longer opens (the biometric set changed).
    Invalidated,
    /// No key under this alias.
    NoKey,
    /// What was asked doesn't fit the key or the rules here: a presence key asked to sign with no check, a vault key asked to sign, a name or
    /// size out of bounds.
    Misuse(&'static str),
    /// This build makes no key of the purpose asked (a presence key with no check outside a development build).
    NoSecureHardware,
    /// Anything else, with a code of the system's.
    Failed(String),
}

impl Refusal {
    /// A failure with the system's code: letters, digits and `_ : -` only, 64 at most, anything else dropped.
    pub fn failed(code: impl AsRef<str>) -> Self {
        let cleaned: String = code.as_ref().chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | ':' | '-')).take(64).collect();
        Self::Failed(cleaned)
    }

    fn answer(&self) -> Value {
        let (code, status) = match self {
            Self::Cancelled => ("ERR_CANCELLED", None),
            Self::Unavailable => ("ERR_UNAVAILABLE", None),
            Self::Invalidated => ("ERR_INVALIDATED", None),
            Self::NoKey => ("ERR_NO_KEY", None),
            Self::Misuse(why) => ("ERR_MISUSE", Some((*why).to_owned())),
            Self::NoSecureHardware => ("ERR_NO_SECURE_HARDWARE", None),
            Self::Failed(status) => ("ERR_KEY_FAILURE", Some(status.clone())),
        };
        let mut answer = json!({"ok": false, "code": code});
        if let Some(status) = status {
            answer["status"] = Value::String(status);
        }
        answer
    }
}

/// One check of the person, shared by up to [`HELD_SIGNATURES`] presence signatures: the first signature under it asks, the next goes
/// through on the check it passed. How the check and the key go together is the system's (an `LAContext` the Secure Enclave's key takes on
/// a Mac; elsewhere the app's own check, then the key).
pub trait Checked: Send {
    /// A presence key's DER signature of `message`, asking the person first if this check hasn't yet.
    ///
    /// # Errors
    /// The check's refusal, or the key's.
    fn sign(&mut self, alias: &str, message: &[u8]) -> Result<Vec<u8>, Refusal>;
}

/// What a system keeps keys in. Each method is called off the main thread; one that shows a prompt blocks until the person answers it.
pub trait Store: Send + Sync {
    /// Makes a key under `alias` for `purpose`, replacing any there.
    ///
    /// # Errors
    /// [`Refusal::NoSecureHardware`] for a presence key with no check outside a development build, or the system's refusal.
    fn generate(&self, alias: &str, purpose: Purpose) -> Result<Made, Refusal>;
    /// The public half of the key under `alias`, or `None` when there is none.
    ///
    /// # Errors
    /// The system's refusal when it can't say.
    fn public(&self, alias: &str) -> Result<Option<[u8; 65]>, Refusal>;
    /// A background key's DER signature of `message`, with no prompt. A key that checks the person refuses.
    ///
    /// # Errors
    /// [`Refusal::Misuse`] for a key that checks the person or a vault key; [`Refusal::NoKey`]; the system's refusal.
    fn sign_now(&self, alias: &str, message: &[u8]) -> Result<Vec<u8>, Refusal>;
    /// A check of the person that shows `prompt`, for the presence signatures made under it.
    fn check(&self, prompt: &str) -> Box<dyn Checked>;
    /// ECDH with the vault key under `alias`: the x-coordinate of its product with `point`.
    ///
    /// # Errors
    /// [`Refusal::Misuse`] for a key that isn't a vault key or a point that isn't one; [`Refusal::NoKey`]; the system's refusal.
    fn agree(&self, alias: &str, point: &[u8]) -> Result<Zeroizing<[u8; 32]>, Refusal>;
    /// Removes the key under `alias`, if there is one.
    fn remove(&self, alias: &str);
    /// Keeps `bytes` under `name` on this computer only: never synced, roamed or in a backup the system makes for another computer.
    ///
    /// # Errors
    /// The system's refusal.
    fn store(&self, name: &str, bytes: &[u8]) -> Result<(), Refusal>;
    /// The blob under `name`, or `None`.
    ///
    /// # Errors
    /// The system's refusal when it can't say.
    fn load(&self, name: &str) -> Result<Option<Vec<u8>>, Refusal>;
    fn erase(&self, name: &str);
    fn biometrics(&self) -> Biometrics;
    /// Whether this build takes software keys where a phone would want secure hardware: a development build's (a Mac build without the
    /// entitlement for the system's key store), whose device is marked `dev`. False everywhere else, Linux included.
    fn software_fallback(&self) -> bool;
    /// Whether the key under `alias` makes the person pass a check before it signs.
    fn asks_person(&self, alias: &str) -> bool;
    /// Whether the key under `alias` has no secure hardware under it (a software key: Linux, a PC without a TPM, a Mac without a Secure Enclave, a development build).
    /// Locked keeps no copy behind such a key (spec 2.3.6.9), whatever check it shows.
    fn software_keyed(&self, alias: &str) -> bool;
    /// Whether the presence key under `alias` is kept in secure hardware and signs only after the system's own user-verification dialog
    /// that this app shows: the presence class `passkey` (crypto objects rule 250), a device-local word that is never in a bundle entry or an
    /// approval. False by default: software keys, Linux, the Mac.
    fn user_verified(&self, _alias: &str) -> bool {
        false
    }
    /// Whether keys or blobs from before this store are still kept, in files beneath it (a Mac build that gained the system's key store while its
    /// device's keys were files, `moving`). False everywhere else.
    fn legacy(&self) -> bool {
        false
    }
}

/// One open hold: its check, the signatures it may still make, and when it ends.
struct Hold {
    /// What the hold was made for, when it was made for one thing only (`LOCKED_ANSWER`).
    purpose: Option<&'static str>,
    check: Option<Box<dyn Checked>>,
    left: u8,
    until: Instant,
}

/// This computer's keys, as the page's commands reach them.
pub struct Keys {
    store: Arc<dyn Store>,
    holds: Mutex<(u64, HashMap<u64, Hold>)>,
}

impl std::fmt::Debug for Keys {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Keys").finish_non_exhaustive()
    }
}

/// Whether `name` may name a key or a blob: 1 to [`MAX_NAME`] letters, digits and `. _ -`, not starting with a dot, so it names one file in
/// one folder and never a path.
pub fn is_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_NAME
        && !name.starts_with('.')
        && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

/// The names this app's own native code keeps its secrets under, which no command of the page may read, write, erase or make a key under: `native_name` builds
/// one, `page_name` (what every `Keys` call checks) refuses one, and the page's commands are the only way in from outside the app. The whole space is
/// reserved by this one prefix, whatever the letters' case (a file system may not tell `Sylo.Native.x` from `sylo.native.x`), so a secret added to it later is
/// out of the page's reach with no change here. Native code reaches the keystore through `Store` directly, which asks nothing of this.
pub const NATIVE_PREFIX: &str = "sylo.native.";

/// The keystore name of a secret only native code uses: `NATIVE_PREFIX` and `kind`, which is a name of letters, digits and `. _ -` itself.
pub fn native_name(kind: &str) -> String {
    format!("{NATIVE_PREFIX}{kind}")
}

/// Whether `name` is in the space of `NATIVE_PREFIX`.
fn is_native(name: &str) -> bool {
    name.len() >= NATIVE_PREFIX.len() && name.is_char_boundary(NATIVE_PREFIX.len()) && name[..NATIVE_PREFIX.len()].eq_ignore_ascii_case(NATIVE_PREFIX)
}

/// Whether the page may use `name` (a key's alias or a blob's name): a name (`is_name`) outside the native space.
pub fn page_name(name: &str) -> bool {
    is_name(name) && !is_native(name)
}

/// Whether `prompt` may be shown in the system's check: 1 to [`MAX_PROMPT`] characters, one line, no control or format character.
pub fn is_prompt(prompt: &str) -> bool {
    let count = prompt.chars().count();
    (1..=MAX_PROMPT).contains(&count)
        && !prompt.chars().any(|c| c.is_control() || matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}

fn ok(members: Value) -> Value {
    let mut answer = Map::new();
    answer.insert(String::from("ok"), Value::Bool(true));
    if let Value::Object(members) = members {
        answer.extend(members);
    }
    Value::Object(answer)
}

/// Why the page's way to the keys signs no object only native code signs (`native_kinds`).
const NATIVE_ONLY: &str = native_kinds::REFUSED;

fn misuse(why: &'static str) -> Value {
    Refusal::Misuse(why).answer()
}

fn answer<T>(result: Result<T, Refusal>, members: impl FnOnce(T) -> Value) -> Value {
    match result {
        Ok(value) => ok(members(value)),
        Err(refusal) => refusal.answer(),
    }
}

impl Keys {
    pub fn new(store: Box<dyn Store>) -> Self {
        Self { store: Arc::from(store), holds: Mutex::new((0, HashMap::new())) }
    }

    /// The system's own store of these keys, for what native code signs itself: this Mac's host's proofs and approvals (`hands::sign`),
    /// never the page's.
    pub fn system(&self) -> Arc<dyn Store> {
        Arc::clone(&self.store)
    }

    fn holds(&self) -> MutexGuard<'_, (u64, HashMap<u64, Hold>)> {
        self.holds.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// `keys_generate`: a new key, its public half and level.
    pub fn generate(&self, alias: &str, purpose: &str) -> Value {
        let Some(purpose) = Purpose::from_name(purpose) else {
            return misuse("purpose is background, biometric, passcode, vault or presence-fallback");
        };
        if !page_name(alias) {
            return misuse("not an alias");
        }
        if purpose == Purpose::PresenceFallback && !self.store.software_fallback() {
            return Refusal::NoSecureHardware.answer();
        }
        answer(self.store.generate(alias, purpose), |made| json!({"publicKey": made.public.to_vec(), "level": made.level.name()}))
    }

    /// `keys_public`: the key's public half, or null.
    pub fn public(&self, alias: &str) -> Value {
        if !page_name(alias) {
            return misuse("not an alias");
        }
        answer(self.store.public(alias), |public| json!({"publicKey": public.map(|public| public.to_vec())}))
    }

    /// `keys_sign_now`: a background key's signature, with no prompt.
    pub fn sign_now(&self, alias: &str, message: &[u8]) -> Value {
        if !page_name(alias) || message.len() > MAX_MESSAGE {
            return misuse("not an alias, or a message past the limit");
        }
        if !native_kinds::page_may_sign(message) {
            return misuse(NATIVE_ONLY);
        }
        answer(self.store.sign_now(alias, message), |signature| json!({"signature": signature}))
    }

    /// `keys_sign`: a presence key's signature after a fresh check that shows `prompt`.
    pub fn sign(&self, alias: &str, message: &[u8], prompt: &str) -> Value {
        if !page_name(alias) || message.len() > MAX_MESSAGE || !is_prompt(prompt) {
            return misuse("not an alias, a message past the limit, or a prompt that isn't one line");
        }
        if !native_kinds::page_may_sign(message) {
            return misuse(NATIVE_ONLY);
        }
        answer(self.store.check(prompt).sign(alias, message), |signature| json!({"signature": signature}))
    }

    /// `keys_hold_begin`: a hold of one check that shows `prompt`, for an approval's two presence signatures. Nothing is asked until its
    /// first signature.
    pub fn hold_begin(&self, prompt: &str, now: Instant) -> Value {
        self.hold_begin_for(prompt, None, now)
    }

    /// `hold_begin` with the hold bound to a purpose (`LOCKED_ANSWER`), which `lock_open` requires of the hold it opens under.
    pub fn hold_begin_for(&self, prompt: &str, purpose: Option<&str>, now: Instant) -> Value {
        if !is_prompt(prompt) {
            return misuse("a prompt is one short line");
        }
        let purpose = match purpose {
            None => None,
            Some(LOCKED_ANSWER) => Some(LOCKED_ANSWER),
            Some(_) => return misuse("not a purpose a hold is made for"),
        };
        let mut holds = self.holds();
        let (next, open) = &mut *holds;
        open.retain(|_, hold| hold.until > now);
        if open.len() >= MAX_HOLDS {
            return misuse("too many checks held at once");
        }
        *next = next.wrapping_add(1);
        let handle = *next;
        open.insert(handle, Hold { purpose, check: Some(self.store.check(prompt)), left: HELD_SIGNATURES, until: now + HELD_UNUSED });
        ok(json!({"handle": handle}))
    }

    /// `keys_hold_sign`: a presence signature under the hold `handle`: the first asks, the second goes through on that check. A hold that
    /// ended (both made, one failed, `keys_hold_end`, or its time up) asks again with a fresh check showing `prompt`, so a hold only ever
    /// spares a prompt and never grants a signature on its own.
    pub fn hold_sign(&self, handle: u64, alias: &str, message: &[u8], prompt: &str, now: impl Fn() -> Instant) -> Value {
        if !page_name(alias) || message.len() > MAX_MESSAGE || !is_prompt(prompt) {
            return misuse("not an alias, a message past the limit, or a prompt that isn't one line");
        }
        if !native_kinds::page_may_sign(message) {
            return misuse(NATIVE_ONLY);
        }
        answer(self.held_signature(handle, alias, message, prompt, None, now), |signature| json!({"signature": signature}))
    }

    /// One presence signature under the hold `handle`, as `hold_sign` makes it; a hold that is gone asks with a fresh check showing `prompt`.
    ///
    /// With `first_for` the hold must have been made for that purpose and its check not yet used by anything: the signature is the Locked copy's own check, so a hold another approval
    /// already spent, or one made for something else, is refused and never carries it.
    fn held_signature(
        &self,
        handle: u64,
        alias: &str,
        message: &[u8],
        prompt: &str,
        first_for: Option<&str>,
        now: impl Fn() -> Instant,
    ) -> Result<Vec<u8>, Refusal> {
        // The check leaves the table while it signs, so another call on the same hold can't use it at the same time.
        let taken = {
            let mut holds = self.holds();
            let open = &mut holds.1;
            if let (Some(purpose), Some(hold)) = (first_for, open.get(&handle))
                && (hold.purpose != Some(purpose) || hold.left != HELD_SIGNATURES || hold.check.is_none())
            {
                return Err(Refusal::Misuse("a hold for another purpose, or one already used"));
            }
            match open.get_mut(&handle) {
                Some(hold) if hold.left > 0 && hold.until > now() => hold.check.take().inspect(|_| hold.left -= 1),
                Some(_) => {
                    open.remove(&handle);
                    None
                }
                None => None,
            }
        };
        let Some(mut check) = taken else {
            return self.store.check(prompt).sign(alias, message);
        };
        let signed = check.sign(alias, message);
        let mut holds = self.holds();
        let open = &mut holds.1;
        match (&signed, open.get_mut(&handle)) {
            (Ok(_), Some(hold)) if hold.left > 0 => {
                hold.check = Some(check);
                hold.until = hold.until.min(now() + HELD_AFTER_CHECK);
            }
            _ => {
                open.remove(&handle);
            }
        }
        signed
    }

    /// Ends every hold, when the page loads again: no check outlives the page that asked for it.
    pub fn end_holds(&self) {
        self.holds().1.clear();
    }

    /// `keys_hold_end`: ends the hold, if it is still open.
    pub fn hold_end(&self, handle: u64) -> Value {
        self.holds().1.remove(&handle);
        ok(json!({}))
    }

    /// `keys_agree`: ECDH with the vault key, its x-coordinate.
    pub fn agree(&self, alias: &str, point: &[u8]) -> Value {
        if !page_name(alias) || point.len() != 65 {
            return misuse("not an alias, or a point that isn't 65 bytes");
        }
        answer(self.store.agree(alias, point), |shared| json!({"shared": shared.to_vec()}))
    }

    pub fn remove(&self, alias: &str) -> Value {
        if !page_name(alias) {
            return misuse("not an alias");
        }
        self.store.remove(alias);
        ok(json!({}))
    }

    pub fn store(&self, name: &str, bytes: &[u8]) -> Value {
        if !page_name(name) || bytes.len() > MAX_BLOB {
            return misuse("not a name, or a blob past the limit");
        }
        answer(self.store.store(name, bytes), |()| json!({}))
    }

    pub fn load(&self, name: &str) -> Value {
        if !page_name(name) {
            return misuse("not a name");
        }
        answer(self.store.load(name), |bytes| json!({"bytes": bytes}))
    }

    pub fn erase(&self, name: &str) -> Value {
        if !page_name(name) {
            return misuse("not a name");
        }
        self.store.erase(name);
        ok(json!({}))
    }

    /// The Locked folder's copy of its secret is the one blob in the native space no page command reaches (`native_name`, which `page_name` refuses): it is read only here, and only after a
    /// fresh check of the person by the presence key under `alias` (Touch ID, the Mac's password, Windows Hello). A key that asks nobody, or that has no secure hardware under it, is refused, so the copy
    /// is never behind a check that isn't one.
    fn lock_check(&self, alias: &str, prompt: &str, hold: Option<(u64, &dyn Fn() -> Instant)>) -> Result<(), Refusal> {
        if !page_name(alias) || !is_prompt(prompt) {
            return Err(Refusal::Misuse("not an alias, or a prompt that isn't one line"));
        }
        if !self.store.asks_person(alias) || self.store.software_keyed(alias) {
            return Err(Refusal::Unavailable);
        }
        // The signature is dropped: what matters is that the key opened, which it does only after the person's check.
        // Under a hold the check is one of its two signatures, so the statement the same answer signs next goes through on it; the hold only spares the second prompt.
        match hold {
            Some((handle, now)) => self.held_signature(handle, alias, LOCK_CHECK, prompt, Some(LOCKED_ANSWER), now).map(drop),
            None => self.store.check(prompt).sign(alias, LOCK_CHECK).map(drop),
        }
    }

    /// `lock_keep`: after a fresh check, keeps `bytes` (the lock's id, key id and secret) in the system's store under the native name.
    pub fn lock_keep(&self, alias: &str, prompt: &str, bytes: &[u8]) -> Value {
        if bytes.is_empty() || bytes.len() > MAX_LOCK_COPY {
            return misuse("a lock's copy is a few dozen bytes");
        }
        let kept = self.lock_check(alias, prompt, None).and_then(|()| self.store.store(&native_name(LOCK_COPY), bytes));
        answer(kept, |()| json!({}))
    }

    /// `lock_open`: after a fresh check, the copy `lock_keep` made, or `ERR_NO_KEY` when there is none.
    /// With a `hold` (`keys_hold_begin`) the check is made under it, so the one answer's statement is signed on the same check.
    pub fn lock_open(&self, alias: &str, prompt: &str, hold: Option<u64>, now: impl Fn() -> Instant) -> Value {
        let opened = self
            .lock_check(alias, prompt, hold.map(|handle| (handle, &now as &dyn Fn() -> Instant)))
            .and_then(|()| self.store.load(&native_name(LOCK_COPY)))
            .and_then(|found| found.ok_or(Refusal::NoKey));
        answer(opened, |bytes| json!({"bytes": bytes}))
    }

    /// `lock_forget`: removes the copy (Locked deleted or made again). It asks nothing: it only removes.
    pub fn lock_forget(&self) -> Value {
        self.store.erase(&native_name(LOCK_COPY));
        ok(json!({}))
    }

    pub fn biometrics(&self) -> Value {
        ok(json!({"biometrics": self.store.biometrics().name()}))
    }

    pub fn software_fallback(&self) -> Value {
        ok(json!({"softwareFallback": self.store.software_fallback()}))
    }

    /// `keys_legacy`: whether keys from before this store are still kept in files beneath it.
    pub fn legacy(&self) -> Value {
        ok(json!({"legacy": self.store.legacy()}))
    }

    pub fn asks_person(&self, alias: &str) -> Value {
        if !page_name(alias) {
            return misuse("not an alias");
        }
        ok(json!({"asksPerson": self.store.asks_person(alias)}))
    }

    /// `keys_user_verified`: whether the presence key under `alias` is of the presence class `passkey` (see the store's `user_verified`).
    pub fn user_verified(&self, alias: &str) -> Value {
        if !page_name(alias) {
            return misuse("not an alias");
        }
        ok(json!({"userVerified": self.store.user_verified(alias)}))
    }
}

/// Shared by the window's commands and its synchronous requests.
pub type Shared = Arc<Keys>;

/// The folder this build keeps its key files in: `keys` in its local data folder (on Windows the local, never the roaming, one).
fn folder(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    use tauri::Manager as _;
    app.path().app_local_data_dir().ok().map(|dir| dir.join("keys"))
}

/// This build's keys on this computer, or `None` when it has no folder to keep any in (no home folder).
pub fn open(app: &tauri::AppHandle) -> Option<Keys> {
    let dir = folder(app)?;
    #[cfg(target_os = "macos")]
    let store = macos::open(&app.config().identifier, dir);
    #[cfg(target_os = "windows")]
    let store: Box<dyn Store> = {
        use tauri::Manager as _;
        let shown = app.clone();
        let window: cng::WindowHandle = Arc::new(move || shown.get_webview_window("main").and_then(|window| window.hwnd().ok()).map(|hwnd| hwnd.0 as usize));
        Box::new(cng::open(&app.config().identifier, dir, window))
    };
    #[cfg(target_os = "linux")]
    let store: Box<dyn Store> = Box::new(linux::open(dir, linux::asker(app.clone())));
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    let store: Box<dyn Store> = Box::new(soft::SoftKeys::new(dir, Arc::new(NoCheck), false));
    Some(Keys::new(store))
}

/// This build's keys for a process with no window and no `AppHandle`, the home's keeper: what signs and opens the device with nobody at the computer,
/// whose folder `dir` is the app's own keys folder.
#[cfg(target_os = "macos")]
pub fn without_window(identifier: &str, dir: std::path::PathBuf) -> Box<dyn Store> {
    macos::open(identifier, dir)
}

/// This build's keys for a process with no window and no `AppHandle`, the home's keeper. A background or vault key asks for nothing, so it answers as
/// it does for the window; with no window to hold Hello's dialog, a presence key's check is refused, never shown.
#[cfg(target_os = "windows")]
pub fn without_window(identifier: &str, dir: std::path::PathBuf) -> Box<dyn Store> {
    Box::new(cng::open(identifier, dir, Arc::new(|| None)))
}

/// A system this app has no check of the person for: every presence key's signature is refused.
#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
struct NoCheck;

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
impl soft::Presence for NoCheck {
    fn check(&self, _prompt: &str) -> Result<(), Refusal> {
        Err(Refusal::Unavailable)
    }
}

/// Removes the keys the system holds for this build (`--remove-local-data`): the Keychain's items on a Mac. Key files are in the app's own
/// folder, which goes with the rest. False when the system refused.
#[cfg(target_os = "macos")]
pub fn remove_all(identifier: &str) -> bool {
    macos::remove_all(identifier)
}

/// Removes the keys the system holds for this build (`--remove-local-data`): the TPM's and the software provider's keys. The meta and blob
/// files are in the app's own folder, which goes with the rest. False when a key couldn't be deleted.
#[cfg(target_os = "windows")]
pub fn remove_all(identifier: &str) -> bool {
    cng::remove_all(identifier)
}

/// Linux keeps its keys in the app's own folder alone, which goes with the rest.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub const fn remove_all(_identifier: &str) -> bool {
    true
}

/// The copy keys the keys' own native dialogs show (Linux's password dialog), listed on every system so en.json holds them everywhere.
#[cfg(test)]
pub(crate) fn copy_keys() -> Vec<(String, Vec<&'static str>)> {
    ["keys.linux.title", "keys.linux.password", "keys.linux.wrong", "keys.linux.cancel", "keys.linux.confirm"]
        .into_iter()
        .map(|key| (String::from(key), Vec::new()))
        .collect()
}

#[cfg(test)]
mod tests;
