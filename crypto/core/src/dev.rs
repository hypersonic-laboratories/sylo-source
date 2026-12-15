//! A dev device (crypto objects spec, rules 31 and 63): the terminal client's or a test's software keys, kept in a file, listed with `dev` in
//! the bundle, which every production verifier refuses. It holds the account's ARK, as every device of this version does while in use.

use alloc::string::String;
use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::cbor::{self, Map, Value};
use crate::chain::Chain;
use crate::ed25519::Seed;
use crate::envelope::{Authentication, Opened};
use crate::error::{Code, Result};
use crate::es256;
use crate::hash::HASH_LEN;
use crate::keys::Ark;
use crate::make::{self, sign_object_of};
use crate::object::{ObjectType, Role};
use crate::random::Random;
pub use crate::root::EpochPlan;
use crate::root::Root;
use crate::secret::Secret;
use crate::sign::SigningKey;
use crate::unlock_log::{self, CarriedPin, Head};

/// The `type` of a dev device's file.
const FILE_TYPE: &str = "sylo-dev-device";

/// A dev device: the account's ARK, its own id, and a background and a passcode key in software.
#[derive(Debug)]
pub struct DevDevice {
    root: Root,
    id: [u8; 16],
    background: es256::PrivateKey,
    passcode: es256::PrivateKey,
}

impl DevDevice {
    /// A new dev device for a new account: a fresh ARK, device id and keys.
    ///
    /// # Errors
    /// [`Code::Internal`] if `random` fails.
    pub fn generate(random: &mut dyn Random) -> Result<Self> {
        let root = Root::generate(random)?;
        let mut id = [0u8; 16];
        random.fill(&mut id)?;
        Ok(Self { root, id, background: es256::PrivateKey::generate(random)?, passcode: es256::PrivateKey::generate(random)? })
    }

    /// The device's file: its ARK, id and keys, in the clear. A dev device's keys are worth what its file's protection is; production
    /// refuses the device anyway.
    ///
    /// # Errors
    /// [`Code::Internal`] only on a builder bug.
    pub fn export(&self) -> Result<Zeroizing<Vec<u8>>> {
        let map = Map::new()
            .with("v", Value::Int(1))?
            .with("type", Value::text(FILE_TYPE))?
            .with("ark", Value::bytes(self.root.expose()))?
            .with("id", Value::bytes(&self.id))?
            .with("background", Value::bytes(self.background.expose()))?
            .with("passcode", Value::bytes(self.passcode.expose()))?;
        let map = crate::platform::with_binding(map, self.root.binding())?;
        let file = Zeroizing::new(cbor::encode(&Value::Map(map))?);
        self.root.note_sealed();
        Ok(file)
    }

    /// The device a file holds, on an instance with no server.
    ///
    /// # Errors
    /// As [`DevDevice::import_for`].
    pub fn import(file: &[u8]) -> Result<Self> {
        Self::import_for(file, None)
    }

    /// The device a file holds, on an instance whose server is `server`: as a platform device's kept record, a file of another server, or
    /// of one where the instance has none, or of none where it has one, is refused (rule 367).
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for a file that isn't one [`DevDevice::export`] wrote; then [`Code::WrongServer`] as above.
    pub fn import_for(file: &[u8], server: Option<&[u8; HASH_LEN]>) -> Result<Self> {
        let value = cbor::decode(file, 1024).map_err(|_| Code::InvalidObject)?;
        let map = value.as_map().ok_or(Code::InvalidObject)?;
        let bytes = |name: &str| map.get(name).and_then(Value::as_bytes).ok_or(Code::InvalidObject);
        let binding = crate::platform::binding_of(map)?;
        let bound = binding.map_or(0, |binding| 1usize.saturating_add(usize::from(binding.account.is_some())).saturating_add(usize::from(binding.proven)));
        if map.get("v").and_then(Value::as_int) != Some(1)
            || map.get("type").and_then(Value::as_text) != Some(FILE_TYPE)
            || map.len() != 6usize.saturating_add(bound)
        {
            return Err(Code::InvalidObject);
        }
        let mut device = Self {
            root: Root::from_ark(Ark::from_secret(Secret::copy_from(bytes("ark")?).map_err(|_| Code::InvalidObject)?)),
            id: bytes("id")?.try_into().map_err(|_| Code::InvalidObject)?,
            background: es256::PrivateKey::from_bytes(bytes("background")?).map_err(|_| Code::InvalidObject)?,
            passcode: es256::PrivateKey::from_bytes(bytes("passcode")?).map_err(|_| Code::InvalidObject)?,
        };
        if binding.map(|binding| binding.server).as_ref() != server {
            return Err(Code::WrongServer);
        }
        device.root.set_binding(binding);
        device.root.note_sealed();
        Ok(device)
    }

    /// A dev device that joined the account by pairing (rule 112): the ARK its transfer carried, and the id and keys it offered.
    pub fn joined(root: Root, id: [u8; 16], background: es256::PrivateKey, passcode: es256::PrivateKey) -> Self {
        Self { root, id, background, passcode }
    }

    /// The device's id.
    pub fn id(&self) -> &[u8; 16] {
        &self.id
    }

    /// The account's ARK as this device holds it, for a device of the same account taking it over on the same phone.
    pub fn root(&self) -> &Root {
        &self.root
    }

    /// The account's ARK as this device holds it, to bind to its instance's server and account (rule 367).
    pub fn root_mut(&mut self) -> &mut Root {
        &mut self.root
    }

    /// The key of `role`: a dev device has a background key and a passcode key.
    ///
    /// # Errors
    /// [`Code::UnknownKey`] for a biometric key, which a dev device doesn't have.
    pub fn key(&self, role: Role) -> Result<&es256::PrivateKey> {
        match role {
            Role::Background => Ok(&self.background),
            Role::Passcode => Ok(&self.passcode),
            Role::Biometric | Role::Passkey => Err(Code::UnknownKey),
        }
    }

    /// The identity key (rule 21).
    ///
    /// # Errors
    /// [`Code::Internal`] only if HKDF fails.
    pub fn identity(&self) -> Result<Seed> {
        self.root.identity()
    }

    /// The device's entry in a head (rule 57): its id, `dev`, and its two keys.
    ///
    /// # Errors
    /// [`Code::Internal`] only if the library fails.
    pub fn device_entry(&self) -> Result<Value> {
        let key = |role: &str, private: &es256::PrivateKey| -> Result<Value> {
            Ok(Value::Map(Map::new().with("role", Value::text(role))?.with("alg", Value::text("es256"))?.with("pk", Value::bytes(&private.public()?))?))
        };
        let keys = Value::Array(Vec::from([key("background", &self.background)?, key("passcode", &self.passcode)?]));
        Ok(Value::Map(Map::new().with("id", Value::bytes(&self.id))?.with("keys", keys)?.with("dev", Value::Bool(true))?))
    }

    /// An epoch entry (rule 61) for a scope epoch: the recipient its scope secret gives.
    ///
    /// # Errors
    /// [`Code::Internal`] only if a derivation fails.
    pub fn epoch_entry(&self, plan: &EpochPlan) -> Result<Value> {
        self.root.epoch_entry(plan)
    }

    /// The account's genesis head (rule 55): the identity key, this device alone, and the epochs `plans` list, in scope order.
    ///
    /// # Errors
    /// The codes rule 48 refuses the head with: epochs out of order, an unknown scope's name; [`Code::Internal`] if signing fails.
    pub fn genesis(&self, at: u64, plans: &[EpochPlan], random: &mut dyn Random) -> Result<Vec<u8>> {
        self.root.genesis(self.device_entry()?, at, plans, random)
    }

    /// Whether a head's members list this device with `dev`, as every head it signs must (rule 63).
    pub fn listed_in(&self, members: &Map) -> bool {
        members.get("devices").and_then(Value::as_array).is_some_and(|devices| {
            devices.iter().filter_map(Value::as_map).any(|device| {
                device.get("id").and_then(Value::as_bytes) == Some(self.id.as_slice()) && device.get("dev").and_then(Value::as_bool) == Some(true)
            })
        })
    }

    /// Whether a device reads an envelope of context `ctx` without requiring authentication: only an Unlock Log entry, the one unauthenticated
    /// envelope a device reads (backend API spec, rule 34).
    pub fn reads_unauthenticated(ctx: &Map) -> bool {
        Root::reads_unauthenticated(ctx)
    }

    /// A head of any body the caller assembles, signed with the identity key (rule 55); the core checks it as rule 48 does, and a verifier's
    /// chain checks the rest. The head must list this device's own entry with `dev` ([`DevDevice::listed_in`]), so every chain a dev device
    /// signs stays one that production refuses (rule 63): the mark isn't left to whoever assembles the body.
    ///
    /// # Errors
    /// [`Code::Internal`] for a head that doesn't list this device with `dev`, or that lists an epoch of `vault` without the vault's security
    /// version (rule 141); the codes rule 48 refuses the head with.
    pub fn sign_head(&self, members: &Map, random: &mut dyn Random) -> Result<Vec<u8>> {
        if !self.listed_in(members) {
            return Err(Code::Internal);
        }
        self.root.sign_head(members, random)
    }

    /// An object of `kind` the device signs with its key of `role`: a connection proof, request proof, intent, cancel statement or approval.
    /// `v`, `type` and `by` are filled in.
    ///
    /// # Errors
    /// [`Code::UnknownKey`] for a biometric role; the codes rule 48 refuses the object with.
    pub fn sign(&self, kind: ObjectType, members: &Map, role: Role, random: &mut dyn Random) -> Result<Vec<u8>> {
        sign_object_of(kind, members, SigningKey::Es256(self.key(role)?), random)
    }

    /// A cancel statement signed with the identity key, which only a pin reset's cancel may be (rule 97).
    ///
    /// # Errors
    /// The codes rule 48 refuses the statement with.
    pub fn sign_cancel_with_identity(&self, members: &Map, random: &mut dyn Random) -> Result<Vec<u8>> {
        self.root.sign_cancel_with_identity(members, random)
    }

    /// The key id of the device's key of `role`.
    ///
    /// # Errors
    /// As [`DevDevice::key`].
    pub fn kid(&self, role: Role) -> Result<[u8; HASH_LEN]> {
        Ok(make::es256_entry(self.key(role)?)?.1)
    }

    /// Intent keys (rule 74): the scope secrets an intent names, derived here, sealed to the activation key object `activation` with the
    /// context naming the intent.
    ///
    /// # Errors
    /// Rule 48's codes for the intent or the activation key; then as [`crate::envelope::seal`].
    pub fn seal_intent_keys(&self, activation: &[u8], intent: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
        self.root.seal_intent_keys(activation, intent, random)
    }

    /// Opens an envelope of `scope` as a device reads one in use: with the secret of the epoch the chain's last head lists with the header's
    /// key id (backend API spec, rule 32), the context the device expects, requiring authentication, or not for an Unlock Log entry, the one
    /// unauthenticated envelope a device reads (backend API spec, rule 34).
    ///
    /// # Errors
    /// [`Code::Internal`] for an unauthenticated read of anything but a log entry ([`DevDevice::reads_unauthenticated`]); rule 48's codes;
    /// [`Code::WrongRecipient`]; then the crypto objects spec's rule 41.
    pub fn open(&self, chain: &Chain, scope: &str, ctx: &Map, envelope: &[u8], authentication: Authentication) -> Result<Opened> {
        self.root.open(chain, scope, ctx, envelope, authentication)
    }

    /// New recovery words and the ARK wrap they open (rules 30 and 89): fresh entropy, shown once as 24 words, and the ARK sealed,
    /// authenticated, to the recovery recipient with the context naming the chain's account. The words are a secret: show them, then drop them.
    ///
    /// # Errors
    /// [`Code::Internal`] if `random` fails.
    pub fn recovery(&self, chain: &Chain, random: &mut dyn Random) -> Result<(Zeroizing<String>, Vec<u8>)> {
        self.root.recovery(chain, random)
    }

    /// A device recovering the account with its recovery words (rule 90): the ARK from the wrap, checked against the chain's identity, and a
    /// new device id and keys, which a head the device then signs adds to the bundle.
    ///
    /// # Errors
    /// Rule 30's codes for the words; rule 41's for the wrap, authentication required; [`Code::KeyMismatch`] for another account's ARK.
    pub fn recover(chain: &Chain, words: &str, wrap: &[u8], random: &mut dyn Random) -> Result<Self> {
        let root = Root::recover(chain, words, wrap)?;
        let mut id = [0u8; 16];
        random.fill(&mut id)?;
        Ok(Self { root, id, background: es256::PrivateKey::generate(random)?, passcode: es256::PrivateKey::generate(random)? })
    }

    /// A deposit (rule 83): the scope secrets a routine, task or renewal intent names, derived here, sealed to the key-release Worker's
    /// recipient `keyrelease_pk` (from the device's build) with the context naming the intent.
    ///
    /// # Errors
    /// Rule 48's codes for the intent; then as [`crate::envelope::seal`].
    pub fn deposit(&self, keyrelease_pk: &[u8], intent: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
        self.root.deposit(keyrelease_pk, intent, random)
    }

    /// The `intent` entry a device writes to the Unlock Log for an intent it signed (backend API spec, rules 67 and 75 to 76): sealed,
    /// authenticated, to the current `core` epoch, carrying the device's log pin, signed with its background key, when it has one.
    ///
    /// # Errors
    /// As [`crate::keyring::current_epoch`] for `core`; then as [`crate::envelope::seal`].
    pub fn log_entry(&self, chain: &Chain, intent: &[u8], at: u64, now: u64, pin: Option<Head>, random: &mut dyn Random) -> Result<Vec<u8>> {
        let carried = pin
            .map(|pin| {
                let message = unlock_log::log_pin_input(chain.account(), pin.seq, &pin.hash)?;
                Ok::<_, Code>(CarriedPin { seq: pin.seq, hash: pin.hash, by: self.kid(Role::Background)?, sig: self.background.sign(&message, random)? })
            })
            .transpose()?;
        self.root.log_entry(chain, intent, at, now, carried.as_ref(), random)
    }

    /// Seals `plaintext` authenticated to the scope's current epoch, as a device writes a record or blob.
    ///
    /// # Errors
    /// As [`crate::keyring::current_epoch`], then as [`crate::envelope::seal`].
    pub fn seal(&self, chain: &Chain, scope: &str, ctx: &Map, plaintext: &[u8], now: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
        self.root.seal(chain, scope, ctx, plaintext, now, random)
    }
}
