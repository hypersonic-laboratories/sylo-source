//! The key bundle's chain of heads (crypto objects spec, rules 55 to 66): checked from its genesis, head by head, then against the verifier's
//! pin. A verified chain answers what the verifiers of proofs, intents and approvals ask of it.

use alloc::collections::BTreeMap;
use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{MAX_INT, Map, Value};
use crate::ed25519;
use crate::error::{Code, Result};
use crate::es256;
use crate::hash::{self, HASH_LEN, KeyAlg, key_id};
use crate::line::{self, Point, Stated};
use crate::link::EpochLink;
use crate::object::{self, BundleHead, Change, Device, DeviceChange, EpochEntry, KeyEntry, ObjectType, Role, entry_hash};
use crate::passkey::Environment;
use crate::rotate::{self, HeadKind, TrustedSet};

/// Whether a verifier is a production one, which refuses a chain listing a dev device (rule 63); tests, previews and staging take them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verifier {
    /// A production verifier.
    Production,
    /// A verifier in tests, previews or staging.
    Development,
}

/// Where a verifier runs: the backend API spec's environments. Only production refuses dev devices (rule 63).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Deployment {
    /// `production`.
    Production,
    /// `staging`, `preview` or `local`.
    Other,
}

impl Deployment {
    /// The deployment an environment's name stands for.
    ///
    /// # Errors
    /// [`Code::Internal`] for a name that isn't one of `local`, `preview`, `staging` and `production`: a misconfigured deployment refuses
    /// rather than guesses.
    pub fn from_name(name: &str) -> Result<Self> {
        match name {
            "production" => Ok(Self::Production),
            "staging" | "preview" | "local" => Ok(Self::Other),
            _ => Err(Code::Internal),
        }
    }

    /// The verifier this deployment checks chains as.
    pub fn verifier(self) -> Verifier {
        match self {
            Self::Production => Verifier::Production,
            Self::Other => Verifier::Development,
        }
    }
}

/// A verifier's pin (rule 66): the account, and once it has verified a head, that head's `seq` and id.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Pin {
    /// The account id.
    pub account: [u8; HASH_LEN],
    /// The newest head verified, as its `seq` and id; `None` for a fresh Durable Object or per-person object, which knows its account alone.
    pub head: Option<(u32, [u8; HASH_LEN])>,
}

/// A known key of a head (rule 58): a role this version knows, `es256`, and a valid public key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KnownKey {
    /// Its key id.
    pub kid: [u8; HASH_LEN],
    /// Its role.
    pub role: Role,
    /// Its public key: 65 bytes, uncompressed.
    pub pk: Vec<u8>,
    /// The id of the device it belongs to.
    pub device: [u8; 16],
    /// For a key of a web entry (rule 246), the entry's `until`: from then on the key is no known key (rule 251). `None` for any other.
    pub until: Option<u64>,
}

impl KnownKey {
    /// Whether it is a key of a web entry, which signs only what rule 32's last two columns allow (rule 250).
    pub const fn is_web(&self) -> bool {
        self.until.is_some()
    }

    /// Whether a verifier whose clock reads `now` takes it as a known key (rule 251): a key of a web entry only before its `until`, and
    /// never for a verifier that gives no clock, nor when the `until` lies more than [`WEB_LIFETIME`] and [`WEB_SLACK`] ahead of the
    /// verifier's clock: a full device whose clock ran ahead signed it, and no verifier is bound to that clock.
    pub fn known_at(&self, now: Option<u64>) -> bool {
        self.until.is_none_or(|until| now.is_some_and(|now| now < until && until <= now.saturating_add(WEB_LIFETIME + WEB_SLACK)))
    }

    /// As [`KnownKey::known_at`] for a retire alone (rule 251): a key of a web entry stays known past its `until`.
    pub fn known_for_retire(&self, now: Option<u64>) -> bool {
        self.until.is_none_or(|until| now.is_some_and(|now| until <= now.saturating_add(WEB_LIFETIME + WEB_SLACK)))
    }
}

/// The scopes a web device may hold (rule 253): a head dropping a web entry adds an epoch of each of them it lists (rule 257).
pub const WEB_SCOPES: [&str; 6] = ["connectors", "conversation", "core", "files", "profile", "vault"];
/// The longest a web entry lasts after the head that set its `until` (rule 251): 30 days.
pub const WEB_LIFETIME: u64 = 2_592_000_000;
/// How far past [`WEB_LIFETIME`] a verifier lets a web entry's `until` lie ahead of its own clock (rule 251): a day, for the clock of the
/// full device that signed the head, which only has to be right to the day.
pub const WEB_SLACK: u64 = 86_400_000;

/// What rule 65's step 7 counts: the distinct scopes, by name, and the distinct known keys, by key id, that the heads listed from the
/// genesis on, or from the chain's newest rotation head on (rule 338).
#[derive(Debug, Clone, Default)]
struct Counted {
    scopes: Vec<String>,
    keys: Vec<[u8; HASH_LEN]>,
}

impl Counted {
    /// The count with one more head's scopes and known keys, each counted once.
    fn with(&self, head: &BundleHead, keys: &[KnownKey]) -> Self {
        // A scope's entries are adjacent (checked at decode), so the name before tells a repeat within the head.
        let mut previous: Option<&str> = None;
        let mut new_scopes = Vec::new();
        for entry in &head.scopes {
            let scope = entry.scope.as_str();
            if previous != Some(scope) && !self.scopes.iter().any(|counted| counted == scope) {
                new_scopes.push(scope);
            }
            previous = Some(scope);
        }
        let new_keys = keys.iter().map(|key| key.kid).filter(|kid| !self.keys.contains(kid));
        // Sized exactly, so a chain at the bounds holds no spare room a holder that weighs it wouldn't count ([`Chain::bytes`]).
        let mut scopes = Vec::with_capacity(self.scopes.len().saturating_add(new_scopes.len()));
        scopes.extend(self.scopes.iter().cloned().chain(new_scopes.into_iter().map(String::from)));
        let mut counted = Vec::with_capacity(self.keys.len().saturating_add(keys.len()));
        counted.extend(self.keys.iter().copied().chain(new_keys));
        counted.shrink_to_fit();
        Self { scopes, keys: counted }
    }

    /// Rule 65's bound on a chain's state: the distinct scopes and known keys counted may number at most [`MAX_SCOPES`] and
    /// [`MAX_KNOWN_KEYS`]; a head past either is `chain_too_large`. Checked after steps 1 to 6 for each head.
    fn check(&self) -> Result<()> {
        if self.scopes.len() > MAX_SCOPES || self.keys.len() > MAX_KNOWN_KEYS { Err(Code::ChainTooLarge) } else { Ok(()) }
    }
}

/// The known keys a head's devices list.
///
/// # Errors
/// [`Code::Internal`] only if the encoder fails on a key id.
pub fn known_keys(devices: &[Device]) -> Result<Vec<KnownKey>> {
    let mut keys = Vec::new();
    for device in devices {
        for key in &device.keys {
            if let Some(role) = key.known_role() {
                let until = device.web.as_ref().map(|web| web.until);
                keys.push(KnownKey { kid: key.kid()?, role, pk: key.pk.clone(), device: device.id, until });
            }
        }
    }
    Ok(keys)
}

/// What became of a known key (backend API spec, rule 73), as [`Chain::key_history`] gives it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyHistory {
    /// The device it belongs to, in the latest head listing it.
    pub device: [u8; 16],
    /// Whether the last head lists it as a known key.
    pub current: bool,
    /// Whether the last head lists its device: when it doesn't list the key either, the device was removed; when it lists only the device,
    /// the key was replaced.
    pub device_listed: bool,
    /// The first head after its last listing that doesn't list it; `None` while the last head lists it.
    pub unlisted: Option<Unlisted>,
}

/// A head that stopped listing a key: its `seq` and when its signing device made it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unlisted {
    /// The head's `seq`.
    pub seq: u32,
    /// The head's `at`.
    pub at: u64,
}

/// The most distinct scopes the heads of one chain may list over its life (rule 65): what a holder keeps of each stays bounded.
pub const MAX_SCOPES: usize = 256;
/// The most distinct known keys the heads of one chain may list over its life (rule 65).
pub const MAX_KNOWN_KEYS: usize = 256;

/// A chain of bundle heads that passed rule 65, from its genesis.
#[derive(Debug, Clone)]
pub struct Chain {
    verifier: Verifier,
    account: [u8; HASH_LEN],
    // The chain's current identity (rule 338): the genesis's, until a rotation head replaces it.
    identity: [u8; ed25519::KEY_LEN],
    identity_key: ed25519::PublicKey,
    // The identities rotations replaced, oldest first: a head one of them signed is `old_identity`.
    replaced: Vec<[u8; ed25519::KEY_LEN]>,
    // The trusted set after the last head (rule 331), derived head by head.
    trusted: TrustedSet,
    // What each head is, by its place: whether it carries an authority, or rotates (rules 333 and 341).
    kinds: Vec<HeadKind>,
    // Each scope's rotation epoch (rule 339): the new epoch the newest rotation head lists for it, in that head's order.
    rotation_epochs: Vec<(String, u32)>,
    // What step 7 counts since the newest rotation head (rule 338).
    counted: Counted,
    ids: Vec<[u8; HASH_LEN]>,
    last: BundleHead,
    last_keys: Vec<KnownKey>,
    // The highest epoch any head has listed for each scope, so a dropped or older epoch never comes back (rule 65, step 5).
    highest: BTreeMap<String, u32>,
    // Every known key any head has listed, with the device whose key it is in the latest head listing it, for log pins (backend API, rule 75).
    ever: BTreeMap<[u8; HASH_LEN], KnownKey>,
    // For each of those no longer in the last head, the first head after its last listing (`seq`, `at`): when a fork's signer went (rule 73).
    // A list, not a map: at most the known keys' bound, and a map of this shape would add its own tree code to the module.
    unlisted: Vec<([u8; HASH_LEN], Unlisted)>,
    // Every `core` epoch entry any head has listed, oldest epoch first: Unlock Log entries are never re-wrapped, so they open under dropped
    // ones too (backend API, rule 67). One entry per epoch, and no more epochs than heads.
    core_epochs: Vec<EpochEntry>,
    // Whether any head has listed a dev device, which a production verifier refuses (rule 63).
    dev: bool,
    // Every device id any head has listed, which an approver refuses for a new device (rule 110).
    devices: Vec<[u8; 16]>,
    // The vault's security version the heads carry so far, or the refusal of the first head that broke rule 120: a device's reading, which
    // never refuses the chain itself (rule 93).
    vault: Result<u32>,
    // Every device id some head listed and a later head dropped: a web entry never comes back under one (rule 251).
    dropped: Vec<[u8; 16]>,
    // The environment whose key page a passkey signature is checked against (rule 249); `None` takes none.
    environment: Option<Environment<'static>>,
    // The server the genesis names (rule 367), which every later head carries too (rule 65, step 15).
    server: Option<[u8; HASH_LEN]>,
    // For each head, by its place, the device it names as the home and that device's known keys as that head lists them (rule 265): what a
    // home's receipts and manifests are checked against, by the head their `bundle` names (rules 281 and 283).
    homes: Vec<Option<HomeAt>>,
    // Every epoch link any head carried (rule 291), the first for each scope and older epoch: what a reader follows from a newer epoch's
    // secret back to an older one's (rule 292). One per epoch at most, so no more than the epochs the heads listed.
    links: Vec<EpochLink>,
    // What the chain says for its line (rule 358) after the genesis and after each later head that changes the trusted set or rotates,
    // oldest first: the count of rotations, the newest rotation head's name, the identity, the `peers` floor and the trusted set's key ids.
    line: Vec<Point>,
}

/// The home a head names (rule 265): the device's id and its known keys as that head lists them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HomeAt {
    /// The home device's id.
    pub device: [u8; 16],
    /// Its known keys, as the head lists them.
    pub keys: Vec<KnownKey>,
}

/// The home a head names, if any, with the keys that head lists for that device.
fn home_at(head: &BundleHead, keys: &[KnownKey]) -> Option<HomeAt> {
    head.home.map(|device| HomeAt { device, keys: keys.iter().filter(|key| key.device == device).cloned().collect() })
}

/// Rule 65's step 9 (rule 251) for `head` after `before` (`None` for the genesis), with `dropped`, the ids of devices some earlier head
/// listed and a later one dropped.
fn check_until(before: Option<&BundleHead>, head: &BundleHead, dropped: &[[u8; 16]]) -> Result<()> {
    for device in &head.devices {
        let earlier = before.and_then(|before| before.devices.iter().find(|earlier| earlier.id == device.id));
        // An id a head dropped never comes back as a full device either (rule 251): pairing refuses it already (rule 110).
        if device.web.is_none() && dropped.contains(&device.id) {
            return Err(Code::WrongUntil);
        }
        let Some(web) = &device.web else {
            // A web entry never becomes a full device under its id: the keys that sat in a browser profile would gain a full device's rows.
            if earlier.is_some_and(|earlier| earlier.web.is_some()) {
                return Err(Code::WrongUntil);
            }
            continue;
        };
        // A new entry, or a renewal that moves its `until`: after the head's `at`, and no more than 30 days after it.
        let same_until = earlier.and_then(|earlier| earlier.web.as_ref()).is_some_and(|earlier| earlier.until == web.until);
        if !same_until && (web.until <= head.at || web.until > head.at.saturating_add(WEB_LIFETIME)) {
            return Err(Code::WrongUntil);
        }
        // Kept or renewed: the same entry in everything but `until`, and only before the `until` it had.
        if let Some(earlier) = earlier {
            let unchanged = earlier.web.as_ref().is_some_and(|kept| {
                head.at < kept.until
                    && earlier.keys == device.keys
                    && kept.recipient == web.recipient
                    && earlier.dev == device.dev
                    && earlier.soft == device.soft
            });
            if !unchanged {
                return Err(Code::WrongUntil);
            }
        }
        if dropped.contains(&device.id) {
            return Err(Code::WrongUntil);
        }
    }
    Ok(())
}

/// Rule 65's step 10 (rule 257): a head that no longer lists a web entry the head before it listed adds, for each scope a web device may
/// hold of which the head before lists an epoch, an epoch the head before doesn't list.
fn check_rotation(before: &BundleHead, head: &BundleHead) -> Result<()> {
    let left = before.devices.iter().any(|earlier| earlier.web.is_some() && !head.devices.iter().any(|device| device.id == earlier.id && device.web.is_some()));
    if !left {
        return Ok(());
    }
    for scope in WEB_SCOPES {
        let listed_before = before.scopes.iter().any(|entry| entry.scope == scope);
        let added =
            head.scopes.iter().any(|entry| entry.scope == scope && !before.scopes.iter().any(|earlier| earlier.scope == scope && earlier.epoch == entry.epoch));
        if listed_before && !added {
            return Err(Code::RotationMissing);
        }
    }
    Ok(())
}

/// Rule 120 for one more head: its `vault` an integer from 1 to 2^32 - 1, never absent or lower once a head carried one. The first refusal
/// stands for the rest of the chain.
fn vault_after(before: Result<u32>, head: &BundleHead) -> Result<u32> {
    let version = before?;
    match &head.vault {
        Some(value) => {
            let carried = value.as_int().and_then(|int| u32::try_from(int).ok()).filter(|carried| *carried >= 1).ok_or(Code::InvalidObject)?;
            if carried < version { Err(Code::VaultDowngrade) } else { Ok(carried) }
        }
        None if version > 0 => Err(Code::VaultDowngrade),
        None => Ok(0),
    }
}

impl Chain {
    /// Checks `heads` from the genesis, head by head, refusing with the first code of rule 65 that applies (a chain with no head is
    /// `chain_broken`), then against `pin` as rule 66 says.
    ///
    /// # Errors
    /// The codes of rules 48, 65 and 66, in their order.
    pub fn verify<H: AsRef<[u8]>>(heads: &[H], verifier: Verifier, pin: Option<&Pin>) -> Result<Self> {
        Self::verify_for(heads, verifier, None, pin)
    }

    /// [`Chain::verify`] as a verifier whose server is `server` checks a chain (rule 367): one of another server, or of one where it has none,
    /// or of none where it has one, is `wrong_server`, after rule 65 and before the pin. [`Chain::verify`] is a verifier with no server.
    ///
    /// # Errors
    /// The codes of rules 48 and 65, then [`Code::WrongServer`], then rule 66's.
    pub fn verify_for<H: AsRef<[u8]>>(heads: &[H], verifier: Verifier, server: Option<&[u8; HASH_LEN]>, pin: Option<&Pin>) -> Result<Self> {
        let (genesis, rest) = heads.split_first().ok_or(Code::ChainBroken)?;
        let mut chain = Self::genesis(genesis.as_ref(), verifier)?;
        for head in rest {
            chain.extend(head.as_ref())?;
        }
        chain.check_server(server)?;
        if let Some(pin) = pin {
            chain.check_pin(pin)?;
        }
        Ok(chain)
    }

    fn genesis(head: &[u8], verifier: Verifier) -> Result<Self> {
        let decoded = object::decode(ObjectType::Bundle, head)?;
        let body = BundleHead::from_decoded(&decoded)?;
        if body.seq != 0 {
            return Err(Code::ChainBroken);
        }
        let identity = body.identity.ok_or(Code::Internal)?;
        let identity_key = ed25519::PublicKey::parse(&identity)?;
        let keys = known_keys(&body.devices)?;
        if !keys.iter().all(|key| es256::public_valid(&key.pk)) {
            return Err(Code::InvalidKey);
        }
        if let Some(recovery) = &body.recovery {
            ed25519::PublicKey::parse(recovery)?;
        }
        if !identity_key.verify(&hash::signed_input(&decoded.body)?, decoded.signature()?) {
            return Err(Code::BadSignature);
        }
        check_dev(&body, verifier)?;
        let id = decoded.id()?;
        let counted = Counted::default().with(&body, &keys);
        counted.check()?;
        check_until(None, &body, &[])?;
        // Steps 12 and 13: before the genesis the trusted set is empty, so it carries only the statement of the key it commits.
        let found = rotate::check_statements(&TrustedSet::default(), &body, &rotate::head_digest(&decoded.map)?)?;
        rotate::check_acts(&TrustedSet::default(), None, &body, &found, &BTreeMap::new())?;
        let trusted = TrustedSet::genesis(&body)?;
        let vault = vault_after(Ok(0), &body);
        let homes = Vec::from([home_at(&body, &keys)]);
        let server = body.server;
        let stated = Stated { rotations: 0, head: line::head_name(&id)?, identity, floor: 0, set: line::trusted_kids(&trusted)? };
        let mut chain = Self {
            verifier,
            account: id,
            identity,
            identity_key,
            replaced: Vec::new(),
            trusted,
            kinds: Vec::from([HeadKind::Plain]),
            rotation_epochs: Vec::new(),
            counted,
            ids: Vec::from([id]),
            last: body,
            last_keys: Vec::new(),
            highest: BTreeMap::new(),
            ever: BTreeMap::new(),
            unlisted: Vec::new(),
            core_epochs: Vec::new(),
            dev: false,
            devices: Vec::new(),
            vault,
            dropped: Vec::new(),
            environment: None,
            server,
            homes,
            links: Vec::new(),
            line: Vec::from([Point { seq: 0, rotation: false, signer: None, stated }]),
        };
        chain.adopt(keys);
        Ok(chain)
    }

    /// Checks one more head after the chain's last, as rule 65 checks each head, and appends it. On a refusal the chain is unchanged.
    ///
    /// # Errors
    /// The codes of rules 48 and 65, in their order.
    pub fn extend(&mut self, head: &[u8]) -> Result<()> {
        let decoded = object::decode(ObjectType::Bundle, head)?;
        let body = BundleHead::from_decoded(&decoded)?;
        let place = u32::try_from(self.ids.len()).map_err(|_| Code::ChainBroken)?;
        if body.seq != place || body.account != Some(self.account) || body.prev.as_ref() != self.ids.last() {
            return Err(Code::ChainBroken);
        }
        let keys = known_keys(&body.devices)?;
        if !keys.iter().all(|key| es256::public_valid(&key.pk)) {
            return Err(Code::InvalidKey);
        }
        if let Some(recovery) = &body.recovery {
            ed25519::PublicKey::parse(recovery)?;
        }
        let rotated = body.rotate.as_ref().map(|rotate| ed25519::PublicKey::parse(&rotate.identity)).transpose()?;
        let (message, signature) = (hash::signed_input(&decoded.body)?, decoded.signature()?);
        if !self.identity_key.verify(&message, signature) {
            // A head of an identity a rotation replaced is told apart from any other bad signature (rule 338).
            let old = self.replaced.iter().any(|identity| ed25519::verify(identity, &message, signature));
            return Err(if old { Code::OldIdentity } else { Code::BadSignature });
        }
        for entry in &body.scopes {
            // An entry the head before lists must be identical; a new one must be newer than any epoch listed before, so none comes back.
            let changed = match self.last.scopes.iter().find(|before| before.scope == entry.scope && before.epoch == entry.epoch) {
                Some(before) => before != entry,
                None => self.highest.get(&entry.scope).is_some_and(|highest| entry.epoch <= *highest),
            };
            if changed {
                return Err(Code::EpochKeyChanged);
            }
        }
        check_dev(&body, self.verifier)?;
        // The counts start again at a rotation head, that head included (rule 338).
        let counted = if rotated.is_some() { Counted::default().with(&body, &keys) } else { self.counted.with(&body, &keys) };
        counted.check()?;
        // Steps 8 to 11 are not run on a rotation head (rule 337).
        let mut changed_by = None;
        if rotated.is_none() {
            if let Some(statement) = &body.change {
                changed_by = Some(self.check_change(&body, statement)?);
            }
            check_until(Some(&self.last), &body, &self.dropped)?;
            check_rotation(&self.last, &body)?;
            crate::home::check_change(self.account(), &self.last, &self.last_keys, &body)?;
        }
        // Steps 12 to 14: the head's statements, its protected acts and a plain head's caps, then a rotation head.
        let digest = rotate::head_digest(&decoded.map)?;
        let found = rotate::check_statements(&self.trusted, &body, &digest)?;
        rotate::check_acts(&self.trusted, Some(&self.last), &body, &found, &self.highest)?;
        if rotated.is_some() {
            let place = rotate::Place {
                before: &self.last,
                identity: &self.identity,
                replaced: &self.replaced,
                listed: &self.devices,
                committed: self.trusted.recovery(),
            };
            rotate::check_rotation_head(place, &body, &digest, &found)?;
        }
        // Step 15, on every head, rotation heads included: an account doesn't move between servers (rule 367).
        self.check_not_moved(&body)?;
        // Nothing is written before the last thing that can refuse: a refused head leaves the chain as it was.
        let id = decoded.id()?;
        // A device-change statement a trusted `biometric` key signed moves the set too, though it is no authority (rule 331).
        let moves = found.authority || changed_by.is_some_and(|by| self.trusted.keys().iter().any(|key| key.kid == by));
        // The head's own trusted signer (rule 357): the one that signed its authority, which comes first in `signers`, or, on a head with
        // none, its device-change statement, when a trusted `biometric` key signed that. It was trusted before the head.
        let signer = if found.authority { body.signers.first().copied() } else { changed_by.filter(|_| moves) };
        let mut trusted = self.trusted.clone();
        trusted.after(&self.last, &body, if moves { rotate::Devices::Move } else { rotate::Devices::Leave })?;
        // What the line says from this head on (rule 358), when it changes the trusted set or rotates.
        let set = line::trusted_kids(&trusted)?;
        let named = if rotated.is_some() { Some(line::head_name(&id)?) } else { None };
        self.trusted = trusted;
        self.counted = counted;
        self.kinds.push(match (&body.rotate, found.authority) {
            (Some(_), _) => HeadKind::Rotation,
            (None, true) => HeadKind::Trusted,
            (None, false) => HeadKind::Plain,
        });
        if let (Some(rotate), Some(key)) = (&body.rotate, rotated) {
            self.replaced.push(self.identity);
            self.identity = rotate.identity;
            self.identity_key = key;
            // A new epoch is its scope's last entry (rule 44), which rule 337 checked to be the one the head before doesn't list.
            self.rotation_epochs =
                body.scopes.chunk_by(|a, b| a.scope == b.scope).filter_map(|scope| scope.last().map(|entry| (entry.scope.clone(), entry.epoch))).collect();
            // A rotation head's link takes the place of any link an earlier head carried for the same scope and older epoch (rule 339).
            self.links.retain(|kept| !body.links.iter().any(|link| link.scope == kept.scope && link.epoch == kept.epoch));
        }
        for earlier in &self.last.devices {
            if !body.devices.iter().any(|device| device.id == earlier.id) && !self.dropped.contains(&earlier.id) {
                self.dropped.push(earlier.id);
            }
        }
        if let Some(head) = named {
            let floor = self.rotation_epoch(crate::check::PEERS_SCOPE).unwrap_or(0);
            let stated = Stated { rotations: self.rotations(), head, identity: self.identity, floor, set };
            self.line.push(Point { seq: place, rotation: true, signer, stated });
        } else if let Some(stated) = self.line.last().filter(|point| point.stated.set != set).map(|point| Stated { set, ..point.stated.clone() }) {
            self.line.push(Point { seq: place, rotation: false, signer, stated });
        }
        self.ids.push(id);
        self.homes.push(home_at(&body, &keys));
        for link in &body.links {
            if self.link(&link.scope, link.epoch).is_none() {
                self.links.push(link.clone());
            }
        }
        self.vault = vault_after(self.vault, &body);
        self.last = body;
        self.adopt(keys);
        Ok(())
    }

    /// Rule 65's step 8: the device-change statement a head carries, checked as rule 115 says against the chain's last head, the one the
    /// change follows. A head without one is taken on the identity key's signature alone (rule 115). Gives the key id that signed it.
    fn check_change(&self, head: &BundleHead, statement: &[u8]) -> Result<[u8; HASH_LEN]> {
        let decoded = object::decode(ObjectType::DeviceChange, statement)?;
        let change = DeviceChange::from_decoded(&decoded)?;
        if change.account != self.account {
            return Err(Code::WrongAccount);
        }
        if head.prev != Some(change.prev) || head.seq != change.seq {
            return Err(Code::ChangeMismatch);
        }
        // A known key of the head before, of a device this head still lists: neither the device removed nor the one added signs.
        let key =
            self.last_keys.iter().find(|key| key.kid == change.by && head.devices.iter().any(|device| device.id == key.device)).ok_or(Code::UnknownKey)?;
        // Neither key of a web entry signs a device-change statement (rules 32 and 250).
        if !key.role.is_presence() || key.is_web() {
            return Err(Code::WrongKeyRole);
        }
        if !es256::verify(&key.pk, &hash::signed_input(&decoded.body)?, decoded.signature()?) {
            return Err(Code::BadSignature);
        }
        let before = &self.last.devices;
        let kept = |device: &Device| before.iter().any(|earlier| earlier == device);
        let matches = match change.change {
            Change::Add(hash) => {
                let added: Vec<&Device> = head.devices.iter().filter(|device| !kept(device)).collect();
                let all_kept = before.iter().all(|earlier| head.devices.contains(earlier));
                match added.as_slice() {
                    [entry] => all_kept && head.devices.len() == before.len().saturating_add(1) && entry_hash(&entry.to_value()?)? == hash,
                    _ => false,
                }
            }
            Change::Remove(id) => {
                let listed = before.iter().any(|device| device.id == id);
                let rest_kept = before.iter().filter(|device| device.id != id).all(|earlier| head.devices.contains(earlier));
                listed && rest_kept && head.devices.len().saturating_add(1) == before.len() && head.devices.iter().all(kept)
            }
        };
        if !matches {
            return Err(Code::ChangeMismatch);
        }
        Ok(change.by)
    }

    /// What the chain holds, in bytes, as the core counts it: its fixed part, every head id, the last head's devices and epoch entries, and
    /// what it keeps of every scope and known key any head listed, for a holder that weighs what it keeps. It counts no spare capacity, tree
    /// node or allocator overhead, so it is about half of the memory the chain takes, or more.
    pub fn bytes(&self) -> usize {
        const ENTRY: usize = 48;
        let total = |parts: &[usize]| parts.iter().fold(0usize, |sum, part| sum.saturating_add(*part));
        let all = |sizes: &mut dyn Iterator<Item = usize>| sizes.fold(0usize, usize::saturating_add);
        let key_entry = |key: &KeyEntry| total(&[size_of::<KeyEntry>(), key.role.len(), key.alg.len(), key.pk.len()]);
        let device = |device: &Device| total(&[size_of::<Device>(), all(&mut device.keys.iter().map(key_entry))]);
        let epoch = |entry: &EpochEntry| total(&[size_of::<EpochEntry>(), entry.scope.len(), entry.pk.len()]);
        let known = |key: &KnownKey| total(&[size_of::<KnownKey>(), key.pk.len()]);
        total(&[
            size_of::<Self>(),
            self.ids.len().saturating_mul(HASH_LEN),
            all(&mut self.last.devices.iter().map(device)),
            all(&mut self.last.scopes.iter().map(epoch)),
            all(&mut self.last_keys.iter().map(known)),
            all(&mut self.highest.keys().map(|scope| total(&[ENTRY, size_of::<String>(), scope.len(), size_of::<u32>()]))),
            all(&mut self.ever.values().map(|key| total(&[ENTRY, HASH_LEN, known(key)]))),
            self.unlisted.len().saturating_mul(size_of::<([u8; HASH_LEN], Unlisted)>()),
            self.devices.len().saturating_mul(16),
            self.dropped.len().saturating_mul(16),
            all(&mut self.core_epochs.iter().map(epoch)),
            all(&mut self.homes.iter().flatten().map(|home| total(&[size_of::<HomeAt>(), all(&mut home.keys.iter().map(known))]))),
            self.homes.len().saturating_mul(size_of::<Option<HomeAt>>()),
            all(&mut self.links.iter().map(|link| total(&[size_of::<EpochLink>(), link.scope.len()]))),
            all(&mut self.counted.scopes.iter().map(|scope| total(&[size_of::<String>(), scope.len()]))),
            self.counted.keys.len().saturating_mul(HASH_LEN),
            self.kinds.len().saturating_mul(size_of::<HeadKind>()),
            self.replaced.len().saturating_mul(ed25519::KEY_LEN),
            all(&mut self.rotation_epochs.iter().map(|(scope, _)| total(&[size_of::<(String, u32)>(), scope.len()]))),
            self.trusted.bytes(),
            all(&mut self.line.iter().map(|point| total(&[size_of::<Point>(), point.stated.set.len().saturating_mul(HASH_LEN)]))),
        ])
    }

    /// Takes the last head's known keys and epochs into the chain's state.
    fn adopt(&mut self, keys: Vec<KnownKey>) {
        self.dev |= self.last.devices.iter().any(|device| device.dev);
        for device in &self.last.devices {
            if !self.devices.contains(&device.id) {
                self.devices.push(device.id);
            }
        }
        for entry in &self.last.scopes {
            let highest = self.highest.entry(entry.scope.clone()).or_insert(0);
            *highest = (*highest).max(entry.epoch);
        }
        // A head lists an epoch it keeps exactly as the head before it did (rule 65, step 5), so the first listing stands for every later one.
        for entry in self.last.scopes.iter().filter(|entry| entry.scope == "core") {
            if !self.core_epochs.iter().any(|kept| kept.epoch == entry.epoch) {
                self.core_epochs.push(entry.clone());
            }
        }
        let dropped = Unlisted { seq: self.last.seq, at: self.last.at };
        for gone in self.last_keys.iter().filter(|before| !keys.iter().any(|key| key.kid == before.kid)) {
            self.unlisted.retain(|(kid, _)| *kid != gone.kid);
            self.unlisted.push((gone.kid, dropped));
        }
        self.unlisted.retain(|(kid, _)| !keys.iter().any(|key| key.kid == *kid));
        for key in &keys {
            self.ever.insert(key.kid, key.clone());
        }
        self.last_keys = keys;
    }

    /// Checks the chain against a pin (rule 66): another account's chain, `wrong_account`; one that ends before the pinned `seq`,
    /// `stale_bundle`; one whose head at the pinned `seq` isn't the pinned head, `bundle_fork`.
    ///
    /// # Errors
    /// As above.
    pub fn check_pin(&self, pin: &Pin) -> Result<()> {
        if pin.account != self.account {
            return Err(Code::WrongAccount);
        }
        if let Some((seq, head)) = pin.head {
            let index = usize::try_from(seq).map_err(|_| Code::StaleBundle)?;
            match self.ids.get(index) {
                None => return Err(Code::StaleBundle),
                Some(id) if *id != head => return Err(Code::BundleFork),
                Some(_) => {}
            }
        }
        Ok(())
    }

    /// The account id: the genesis head's id (rule 56).
    pub fn account(&self) -> &[u8; HASH_LEN] {
        &self.account
    }

    /// The chain's current identity (rule 338): the identity public key the genesis names, or the newest rotation head's.
    pub fn identity(&self) -> &[u8; ed25519::KEY_LEN] {
        &self.identity
    }

    /// The identities the chain's rotations replaced (rule 338), oldest first: what a head or a peer card of one of them is told by.
    pub fn replaced_identities(&self) -> &[[u8; ed25519::KEY_LEN]] {
        &self.replaced
    }

    /// The chain's trusted set after its last head (rule 331): what a verifier keeps with its pin.
    pub const fn trusted(&self) -> &TrustedSet {
        &self.trusted
    }

    /// How many rotation heads the chain holds (rule 342): what an object's rotation record counts.
    pub fn rotations(&self) -> u32 {
        u32::try_from(self.replaced.len()).unwrap_or(u32::MAX)
    }

    /// What each head is, by its place: plain, trusted or a rotation head (rules 333 and 341).
    pub fn kinds(&self) -> &[HeadKind] {
        &self.kinds
    }

    /// What the chain says for its line (rules 356 and 358): after the genesis, and after each later head that changes the trusted set or
    /// rotates, oldest first. The last is what it says after its last head.
    pub fn line_points(&self) -> &[Point] {
        &self.line
    }

    /// Each scope's rotation epoch (rule 339), in the order the newest rotation head lists the scopes; empty on a chain with no rotation.
    pub fn rotation_epochs(&self) -> &[(String, u32)] {
        &self.rotation_epochs
    }

    /// The rotation epoch of `scope` (rule 339): the new epoch the newest rotation head lists for it; `None` for a scope that head doesn't
    /// list, and on a chain with no rotation.
    pub fn rotation_epoch(&self, scope: &str) -> Option<u32> {
        self.rotation_epochs.iter().find(|(listed, _)| listed == scope).map(|(_, epoch)| *epoch)
    }

    /// The last head's `seq`.
    ///
    /// # Errors
    /// [`Code::Internal`] never, as a chain always holds its genesis.
    pub fn seq(&self) -> Result<u32> {
        u32::try_from(self.ids.len().checked_sub(1).ok_or(Code::Internal)?).map_err(|_| Code::Internal)
    }

    /// The last head's id.
    ///
    /// # Errors
    /// As [`Chain::seq`].
    pub fn head(&self) -> Result<[u8; HASH_LEN]> {
        self.ids.last().copied().ok_or(Code::Internal)
    }

    /// The pin a verifier holds once it has verified this chain: its account and last head.
    ///
    /// # Errors
    /// As [`Chain::seq`].
    pub fn pin(&self) -> Result<Pin> {
        Ok(Pin { account: self.account, head: Some((self.seq()?, self.head()?)) })
    }

    /// The ids of every head, from the genesis.
    pub fn ids(&self) -> &[[u8; HASH_LEN]] {
        &self.ids
    }

    /// Whether `id` is the id of a head in the chain.
    pub fn holds(&self, id: &[u8]) -> bool {
        self.ids.iter().any(|held| held.as_slice() == id)
    }

    /// The last head.
    pub fn last(&self) -> &BundleHead {
        &self.last
    }

    /// The known key of a device in the last head whose key id is `kid` that a verifier whose clock reads `now` takes (rule 251): a web
    /// entry's only before its `until`, and never without a clock.
    pub fn signer(&self, kid: &[u8], now: Option<u64>) -> Option<&KnownKey> {
        self.last_keys.iter().find(|key| key.kid.as_slice() == kid).filter(|key| key.known_at(now))
    }

    /// As [`Chain::signer`] for a retire alone (rules 251 and 258): a key of a web entry stays a known key past its `until`, since a retire
    /// only narrows what the person's devices allow. It is still no known key without a clock, nor when the `until` lies further ahead of the
    /// verifier's clock than a head may set it.
    pub fn signer_for_retire(&self, kid: &[u8], now: Option<u64>) -> Option<&KnownKey> {
        self.last_keys.iter().find(|key| key.kid.as_slice() == kid).filter(|key| key.known_for_retire(now))
    }

    /// Sets the environment whose key page a passkey signature is checked against (rule 249): a deployment's own, never a request's.
    pub fn set_environment(&mut self, environment: Option<Environment<'static>>) {
        self.environment = environment;
    }

    /// The environment a passkey signature is checked against, if one was set.
    pub const fn environment(&self) -> Option<&Environment<'static>> {
        self.environment.as_ref()
    }

    /// The last head's known keys.
    pub fn known_keys(&self) -> &[KnownKey] {
        &self.last_keys
    }

    /// Whether any head of the chain has listed a device of this id.
    pub fn ever_listed_device(&self, id: &[u8; 16]) -> bool {
        self.devices.contains(id)
    }

    /// Every known key any head has listed, each as the latest head listing it lists it.
    pub fn ever_known_keys(&self) -> Vec<KnownKey> {
        self.ever.values().cloned().collect()
    }

    /// A known key any head has listed, as the latest head listing it lists it.
    pub fn ever_known_key(&self, kid: &[u8]) -> Option<&KnownKey> {
        <&[u8; HASH_LEN]>::try_from(kid).ok().and_then(|kid| self.ever.get(kid))
    }

    /// Every `core` epoch entry some head of the chain listed, the last head's and those since dropped, oldest epoch first: where a device
    /// looks for the epoch an Unlock Log entry was sealed to (backend API spec, rule 67), and for nothing else.
    pub fn core_epochs(&self) -> impl Iterator<Item = &EpochEntry> {
        self.core_epochs.iter()
    }

    /// What became of a known key some head listed (backend API spec, rule 73): the device it belongs to, whether the last head still lists
    /// that key and that device, and the first head after its last listing that no longer lists it; `None` for a key no head listed.
    pub fn key_history(&self, kid: &[u8]) -> Option<KeyHistory> {
        let key = self.ever_known_key(kid)?;
        let unlisted = self.unlisted.iter().find(|(kid, _)| *kid == key.kid).map(|(_, unlisted)| *unlisted);
        Some(KeyHistory {
            device: key.device,
            current: unlisted.is_none(),
            device_listed: self.last.devices.iter().any(|device| device.id == key.device),
            unlisted,
        })
    }

    /// The last head's epoch entry for a scope epoch.
    pub fn epoch_entry(&self, scope: &str, epoch: u32) -> Option<&EpochEntry> {
        self.last.scopes.iter().find(|entry| entry.scope == scope && entry.epoch == epoch)
    }

    /// Every epoch link the chain's heads carried (rule 291), the first for each scope and older epoch, or a rotation head's in its place
    /// (rule 339).
    pub fn links(&self) -> &[EpochLink] {
        &self.links
    }

    /// The epoch link some head carried from a newer epoch of `scope` back to `epoch` (rule 291), the first one, if any.
    pub fn link(&self, scope: &str, epoch: u32) -> Option<&EpochLink> {
        self.links.iter().find(|link| link.scope == scope && link.epoch == epoch)
    }

    /// The highest epoch any head of the chain listed for `scope`, which a new epoch of it must pass (rule 65, step 5).
    pub fn highest_epoch(&self, scope: &str) -> Option<u32> {
        self.highest.get(scope).copied()
    }

    /// The vault's security version as the heads carry it, read head by head from the genesis (rule 120): 0 when none carries one.
    ///
    /// # Errors
    /// At the first head that breaks rule 120: [`Code::InvalidObject`] for a `vault` that isn't a security version; [`Code::VaultDowngrade`]
    /// for one left out or lowered after a head that carried one. Whether this version knows the version is [`crate::vault_items::security`]'s.
    pub fn vault_version(&self) -> Result<u32> {
        self.vault
    }

    /// The members of the head after the last, for the identity key to sign: `seq` one more, `prev` the last head's id, `at`, the `devices`
    /// and `scopes` given, the last head's `wrap`, and `ext`, to which the last head's vault security version is carried on (rule 120), and
    /// its home, unless `ext` changes it (rule 267), and its server (rule 367).
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for an `at` past 2^53 - 1; [`Code::Internal`] for a chain at the last `seq`.
    pub fn next_members(&self, devices: &[Device], scopes: &[EpochEntry], mut ext: Map, at: u64) -> Result<Map> {
        let seq = self.seq()?.checked_add(1).ok_or(Code::Internal)?;
        let at = i64::try_from(at).ok().filter(|at| *at <= MAX_INT).ok_or(Code::InvalidObject)?;
        if let Some(vault) = self.last.vault.as_ref().filter(|_| !ext.contains("vault")) {
            ext.insert("vault", vault.clone())?;
        }
        // Every head carries the genesis's server (rule 367).
        if let Some(server) = self.server.filter(|_| !ext.contains(crate::server::SERVER_EXTENSION)) {
            ext.insert(crate::server::SERVER_EXTENSION, Value::bytes(&server))?;
        }
        // The home stays where it is unless this head changes it (rule 267), which an `ext` with `!home` or `homing` says.
        if let Some(home) = self.last.home.filter(|_| !ext.contains(crate::home::HOME_EXTENSION) && !ext.contains(crate::home::HOMING)) {
            ext.insert(crate::home::HOME_EXTENSION, Value::Map(Map::new().with("device", Value::bytes(&home))?))?;
        }
        let mut members = Map::new()
            .with("seq", Value::Int(i64::from(seq)))?
            .with("account", Value::bytes(&self.account))?
            .with("prev", Value::bytes(&self.head()?))?
            .with("at", Value::Int(at))?
            .with("devices", Value::Array(devices.iter().map(Device::to_value).collect::<Result<Vec<_>>>()?))?
            .with("scopes", Value::Array(scopes.iter().map(EpochEntry::to_value).collect::<Result<Vec<_>>>()?))?;
        if let Some(wrap) = &self.last.wrap {
            members.insert("wrap", Value::bytes(wrap))?;
        }
        if !ext.is_empty() {
            members.insert("ext", Value::Map(ext))?;
        }
        Ok(members)
    }

    /// Rule 65's step 15: a head carries the genesis's `!server`, or none when the genesis carries none.
    fn check_not_moved(&self, head: &BundleHead) -> Result<()> {
        if head.server == self.server { Ok(()) } else { Err(Code::ServerMoved) }
    }

    /// The server the chain names (rule 367): its genesis's `!server`, or `None`.
    pub const fn server(&self) -> Option<&[u8; HASH_LEN]> {
        self.server.as_ref()
    }

    /// Refuses the chain for a verifier whose server is `server` when it names another, or one where `server` is none, or none where it is
    /// one (rule 367).
    ///
    /// # Errors
    /// [`Code::WrongServer`] as above.
    pub fn check_server(&self, server: Option<&[u8; HASH_LEN]>) -> Result<()> {
        if self.server.as_ref() == server { Ok(()) } else { Err(Code::WrongServer) }
    }

    /// The account's home (rule 265): the device the last head names as the home, or `None` for a Sylo in the cloud (operation `home_of`).
    pub fn home(&self) -> Option<[u8; 16]> {
        self.last.home
    }

    /// The home the head whose id is `id` names, with its keys as that head lists them; `None` for a head the chain doesn't hold, or one
    /// that names no home.
    pub fn home_at(&self, id: &[u8]) -> Option<&HomeAt> {
        let place = self.ids.iter().position(|held| held.as_slice() == id)?;
        self.homes.get(place).and_then(Option::as_ref)
    }

    /// Whether the chain was checked as a production verifier checks one.
    pub fn verifier(&self) -> Verifier {
        self.verifier
    }

    /// Refuses the chain for a deployment that is `production` when any of its heads listed a dev device (rule 63): the one call the backend
    /// and the person's Durable Object make with their deployment's name, whatever verifier opened the chain.
    ///
    /// # Errors
    /// [`Code::DevDevice`] as above.
    pub fn check_deployment(&self, deployment: Deployment) -> Result<()> {
        if deployment == Deployment::Production && self.dev { Err(Code::DevDevice) } else { Ok(()) }
    }

    /// The key id of the current identity key, which may sign a cancel of a pin reset on a chain with no trusted signer (rules 97 and 342).
    ///
    /// # Errors
    /// [`Code::Internal`] only if the encoder fails.
    pub fn identity_kid(&self) -> Result<[u8; HASH_LEN]> {
        key_id(KeyAlg::Named("ed25519"), &self.identity)
    }
}

/// Rule 65, step 6: a production verifier refuses a head listing a dev device.
fn check_dev(head: &BundleHead, verifier: Verifier) -> Result<()> {
    if verifier == Verifier::Production && head.devices.iter().any(|device| device.dev) {
        return Err(Code::DevDevice);
    }
    Ok(())
}
