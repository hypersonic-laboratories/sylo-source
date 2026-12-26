//! The vault (crypto objects spec, rules 119 to 124): the person's logins, and the sites they never fill, as `vault` records only their full
//! devices open. Each version of a record is one authenticated envelope to the current `vault` epoch, under the record's context, holding a
//! vault item that names its account, record, kind and version again; and the account's chain carries the vault's security version, which
//! only goes up. Sealing and opening with the account's keys is [`crate::root::Root`]'s; this module holds what those share with the vectors.

use alloc::string::String;
use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::b64u;
use crate::cbor::{self, MAX_INT, Map, Value};
use crate::chain::Chain;
use crate::envelope::{self, Authentication};
use crate::error::{Code, Result};
use crate::kem::check_kem;
use crate::object::{self, ObjectType};
use crate::random::Random;
use crate::secret::Secret;
use crate::unlock_log::record_context;

/// The highest security version of the vault this version knows (rule 120): items of `schema` 1, and nothing else.
pub const SECURITY: u32 = 1;
/// The scope every vault record is sealed to (rule 25).
pub const SCOPE: &str = "vault";
/// The non-critical `ext` member of a login that says who answers a sign-in with it (rule 122, from version 1.68).
pub const FILLS: &str = "fills";
/// What `fills` may hold: `ask` (the person is asked first) and `own` (the person's Sylo answers on its own, with every device away too).
pub const FILLS_VALUES: [&str; 2] = ["ask", "own"];

/// The members a vault item's place fills in, which no caller's contents may hold.
const PLACED: [&str; 8] = ["v", "type", "schema", "kind", "account", "item", "version", "at"];
/// What a login's labels hold of its members (rule 142): its sign-in `method` and `provider` too, and whether it holds a password (`has_password`), never the password, its note, its allowance or its extensions.
const LOGIN_LABELS: [&str; 9] = ["kind", "item", "version", "at", "origins", "username", "title", "method", "provider"];
/// What a login's labels keep from version 1.12 (rule 195): rule 142's, and its allowance.
const ALLOWED_LOGIN_LABELS: [&str; 10] = ["kind", "item", "version", "at", "origins", "username", "title", "method", "provider", "allow"];

/// Whether a device may sign a head of these members (rule 141): its `scopes` list no epoch of `vault`, or its `ext` holds `vault` as a
/// security version. A head that lists one without it would leave every device's vault at `vault_downgrade` for good once a head carried one.
pub fn signable_head(members: &Map) -> bool {
    let lists_vault = members
        .get("scopes")
        .and_then(Value::as_array)
        .is_some_and(|scopes| scopes.iter().filter_map(Value::as_map).any(|entry| entry.get("scope").and_then(Value::as_text) == Some(SCOPE)));
    let carried = members.get("ext").and_then(Value::as_map).and_then(|ext| ext.get("vault")).and_then(Value::as_int);
    !lists_vault || carried.and_then(|version| u32::try_from(version).ok()).is_some_and(|version| version >= 1)
}

/// The vault's security version of a chain a device checked, as rule 120 reads it: 0 before the vault is added.
///
/// # Errors
/// [`Chain::vault_version`]'s codes, at the first head that broke rule 120; then [`Code::VaultUnsupported`] for a version above
/// [`SECURITY`].
pub fn security(chain: &Chain) -> Result<u32> {
    let version = chain.vault_version()?;
    if version > SECURITY { Err(Code::VaultUnsupported) } else { Ok(version) }
}

/// Where one version of a vault record sits (rule 121): its kind, its id and its version, which its context names and its item names again.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Record<'a> {
    /// The record's kind, the item's: `login`, `never-fill`, `card`, `otp`, `lock` or `talk`.
    pub kind: &'a str,
    /// The record's id: 22 characters of base64url.
    pub id: &'a str,
    /// The version of the record.
    pub version: u64,
}

impl Record<'_> {
    /// The record context of the scope `vault` (the backend API spec's rule 32).
    ///
    /// # Errors
    /// [`Code::Internal`] for a version past 2^63 - 1.
    pub fn context(&self) -> Result<Map> {
        record_context(SCOPE, self.kind, self.id, self.version)
    }

    /// Whether a decoded item names this place: its `kind`, `item` and `version` (rule 123).
    fn holds(&self, item: &Map) -> bool {
        item.get("kind").and_then(Value::as_text) == Some(self.kind)
            && item.get("item").and_then(Value::as_text) == Some(self.id)
            && item.get("version").and_then(Value::as_int).and_then(|version| u64::try_from(version).ok()) == Some(self.version)
    }
}

/// A new vault record's id (rule 121): 16 random bytes in base64url, 22 characters, which a device never reuses.
///
/// # Errors
/// [`Code::Internal`] if `random` fails.
pub fn new_id(random: &mut dyn Random) -> Result<String> {
    let mut bytes = [0u8; 16];
    random.fill(&mut bytes)?;
    Ok(b64u::encode(&bytes))
}

/// Whether `value` is an id [`new_id`] gives.
pub(crate) fn is_id(value: Option<&Value>) -> bool {
    value.and_then(Value::as_text).and_then(b64u::decode_exact::<16>).is_some()
}

/// An opened item's contents: its members but the ones the place fills in, as [`item`] takes them back.
pub fn contents(item: &Map) -> Map {
    item.without(&PLACED)
}

/// The encoding of the item a device writes as `place` of `account` at `at`: its own members, then the kind's `contents`.
///
/// # Errors
/// [`Code::InvalidObject`] for a version or time past 2^53 - 1; [`Code::Internal`] for contents holding a member the place fills in;
/// [`Code::Malformed`] for contents nested past the profile.
pub fn item(account: &[u8; 32], place: &Record<'_>, at: u64, contents: &Map) -> Result<Zeroizing<Vec<u8>>> {
    let int = |value: u64| i64::try_from(value).ok().filter(|value| *value <= MAX_INT).map(Value::Int).ok_or(Code::InvalidObject);
    let mut item = Map::new()
        .with("v", Value::Int(1))?
        .with("type", Value::text(ObjectType::VaultItem.name()))?
        .with("schema", Value::Int(i64::from(SECURITY)))?
        .with("kind", Value::text(place.kind))?
        .with("account", Value::bytes(account))?
        .with("item", Value::text(place.id))?
        .with("version", int(place.version)?)?
        .with("at", int(at)?)?;
    for (name, value) in contents.iter() {
        if PLACED.contains(&name) {
            return Err(Code::Internal);
        }
        item.insert(name, value.clone())?;
    }
    Ok(Zeroizing::new(cbor::encode(&Value::Map(item))?))
}

/// An item's encoding checked for sealing as `place`: rule 48 as a vault item, then the place it names (`wrong_item`).
fn check_placed(place: &Record<'_>, item: &[u8]) -> Result<()> {
    let decoded = object::decode(ObjectType::VaultItem, item)?;
    if place.holds(&decoded.map) { Ok(()) } else { Err(Code::WrongItem) }
}

/// Seals a vault item's encoding as `place` (rules 121 and 123): authenticated, with `auth_key`, the authentication key of the `vault` epoch
/// `pk` is the key of, and the record context. Refuses, in this order: a KEM this version doesn't implement, `unknown_kem`; the item as rule
/// 48 decodes one, then `wrong_item`; a public key that can't be sealed to, `invalid_key`.
///
/// # Errors
/// As above; [`Code::Internal`] if `random` fails.
pub fn seal(kem: i64, pk: &[u8], auth_key: &Secret<32>, place: &Record<'_>, item: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
    check_kem(kem)?;
    check_placed(place, item)?;
    envelope::seal(kem, pk, &place.context()?, item, Some(auth_key), random)
}

/// [`seal`] of an item given as a value, with the file key and HPKE's ephemeral seed given, as the vectors give them. Tests only (rule 17).
///
/// # Errors
/// As [`seal`]; [`Code::Malformed`] for an item nested past the profile.
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_with(kem: i64, pk: &[u8], auth_key: &[u8], place: &Record<'_>, item: &Value, file_key: &[u8], ikm_e: &[u8]) -> Result<Vec<u8>> {
    check_kem(kem)?;
    let encoded = Zeroizing::new(cbor::encode(item)?);
    seal_encoded_with(kem, pk, auth_key, place, &encoded, file_key, ikm_e)
}

/// [`seal`] of an item's encoding with the file key and HPKE's ephemeral seed given, as the vectors give them. Tests only (rule 17).
///
/// # Errors
/// As [`seal`].
#[cfg(any(test, feature = "test-inputs"))]
pub fn seal_encoded_with(kem: i64, pk: &[u8], auth_key: &[u8], place: &Record<'_>, item: &[u8], file_key: &[u8], ikm_e: &[u8]) -> Result<Vec<u8>> {
    check_kem(kem)?;
    check_placed(place, item)?;
    envelope::seal_with(kem, pk, &place.context()?, item, Some(auth_key), file_key, ikm_e)
}

/// Opens a version of a vault record (rule 123) with the secret of the `vault` epoch its header names, as `place` of the account `account`,
/// where `seen` is the highest version of the record the device met, written or saw deleted. Gives the item. Refuses, in this order: the
/// envelope as rule 41 opens one, authentication required; the plaintext as rule 48 decodes a vault item; `wrong_account`; `wrong_item`;
/// `stale_item`.
///
/// # Errors
/// As above.
pub fn open(secret: &[u8], kem: i64, account: &[u8], place: &Record<'_>, seen: Option<u64>, envelope: &[u8]) -> Result<Map> {
    let opened = envelope::open(secret, kem, &place.context()?, Authentication::Required, envelope)?;
    let mut decoded = object::decode(ObjectType::VaultItem, &opened.plaintext)?;
    let item = core::mem::take(&mut decoded.map);
    if item.get("account").and_then(Value::as_bytes) != Some(account) {
        return Err(Code::WrongAccount);
    }
    if !place.holds(&item) {
        return Err(Code::WrongItem);
    }
    if seen.is_some_and(|seen| place.version < seen) {
        return Err(Code::StaleItem);
    }
    Ok(item)
}

/// The secret of one `vault` epoch, its KEM and the account: what opens the versions of a vault record sealed to that epoch
/// ([`opener_with`]). Dropping it wipes the secret.
pub struct VaultOpener {
    secret: Secret<32>,
    kem: i64,
    account: Vec<u8>,
}

impl core::fmt::Debug for VaultOpener {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("VaultOpener(..)")
    }
}

impl VaultOpener {
    /// The version of the record `envelope` holds, opened as [`open`] says.
    ///
    /// # Errors
    /// [`open`]'s.
    pub fn open(&self, place: &Record<'_>, seen: Option<u64>, envelope: &[u8]) -> Result<Map> {
        open(self.secret.expose(), self.kem, &self.account, place, seen, envelope)
    }
}

/// The opener of the `vault` epoch `envelope` names, for a holder of any kind (the ARK's [`crate::root::Root`], a web device's
/// [`crate::web_device::WebDevice`]): the vault's security version checked, then the epoch the chain's last head lists for `vault` with the
/// header's key id and KEM (backend API spec, rule 32), whose secret `secret_of(scope, epoch)` gives. The one place a vault record's epoch
/// is found, so both holders find it the same way.
///
/// # Errors
/// [`Code::Internal`] before the vault is added, and the chain's vault security codes; rule 48's codes for the header;
/// [`Code::WrongRecipient`] for an epoch the last head doesn't list or `secret_of` doesn't hold; then `secret_of`'s own.
pub fn opener_with(chain: &Chain, envelope: &[u8], secret_of: impl FnOnce(&str, u32) -> Result<Secret<32>>) -> Result<VaultOpener> {
    if security(chain)? != SECURITY {
        // At 0 a device adds the vault first (rule 119): reading or writing one before is the caller's mistake, never a spec's refusal.
        return Err(Code::Internal);
    }
    let header = envelope::Header::decode(envelope)?;
    let listed = chain.last().scopes.iter().filter(|entry| entry.scope == SCOPE && entry.kem == header.kem && entry.kem == crate::kem::KEM_X25519);
    for entry in listed {
        if crate::hash::key_id(crate::hash::KeyAlg::Kem(entry.kem), &entry.pk)? == header.kid {
            let secret = secret_of(SCOPE, entry.epoch)?;
            return Ok(VaultOpener { secret, kem: header.kem.into(), account: chain.account().to_vec() });
        }
    }
    Err(Code::WrongRecipient)
}

/// An opened item's labels (rules 142 and 150): a login's `kind`, `item`, `version`, `at` and `origins`, and its `username` and `title` where
/// it has them; a never-fill item whole; a card's as [`crate::card::labels`] gives them. The item goes with the call, a login's password and
/// note and a card's number and address wiped, as every value's text is when dropped.
///
/// # Errors
/// [`Code::Internal`] only for an item of a kind rule 122 doesn't have, which no opened item is.
pub fn labels(item: Map) -> Result<Map> {
    kept_labels(item, &LOGIN_LABELS)
}

/// An opened item's labels with a login's allowance (rule 195): [`labels`], and a login's `allow` where it has one, so a device can tell
/// whether the allowance takes in a request's origin (rule 181).
///
/// # Errors
/// As [`labels`].
pub fn labels_with_allowance(item: Map) -> Result<Map> {
    kept_labels(item, &ALLOWED_LOGIN_LABELS)
}

fn kept_labels(item: Map, login_labels: &[&str]) -> Result<Map> {
    match item.get("kind").and_then(Value::as_text) {
        Some("never-fill") => Ok(item),
        Some(crate::card::KIND) => crate::card::labels(&item),
        Some(crate::otp::KIND) => crate::otp::labels(&item),
        Some(crate::lock::KIND) => crate::lock::labels(&item),
        Some(crate::talk::KIND) => crate::talk::labels(&item),
        Some("login") => {
            let mut labels = Map::new();
            for (name, value) in item.iter().filter(|(name, _)| login_labels.contains(name)) {
                labels.insert(name, value.clone())?;
            }
            // Whether it holds a password, which a screen shows a row for; the password itself never leaves the core (rule 142).
            labels.insert("has_password", Value::Bool(item.get("password").is_some()))?;
            // Who answers a sign-in with it, when it says (rule 122, from version 1.68): a label like its `method`, never a secret.
            if let Some(fills) = item.get("ext").and_then(Value::as_map).and_then(|ext| ext.get(FILLS)) {
                labels.insert(FILLS, fills.clone())?;
            }
            Ok(labels)
        }
        _ => Err(Code::Internal),
    }
}

/// [`open`], giving the item's [`labels`] alone (rule 142).
///
/// # Errors
/// As [`open`].
pub fn open_labels(secret: &[u8], kem: i64, account: &[u8], place: &Record<'_>, seen: Option<u64>, envelope: &[u8]) -> Result<Map> {
    labels(open(secret, kem, account, place, seen, envelope)?)
}

/// [`open`], giving the item's [`labels_with_allowance`] alone (rule 195).
///
/// # Errors
/// As [`open`].
pub fn open_labels_with_allowance(secret: &[u8], kem: i64, account: &[u8], place: &Record<'_>, seen: Option<u64>, envelope: &[u8]) -> Result<Map> {
    labels_with_allowance(open(secret, kem, account, place, seen, envelope)?)
}

/// A version of a login's record the backend served, to seal for a fill (rule 143): its id, the version, the highest version of it the device
/// met, and the envelope.
#[derive(Debug, Clone, Copy)]
pub struct ServedLogin<'a> {
    /// The record's id.
    pub id: &'a str,
    /// The version the backend served.
    pub version: u64,
    /// The highest version of the record the device met, written or seen deleted.
    pub seen: Option<u64>,
    /// The version's envelope.
    pub envelope: &'a [u8],
}

impl ServedLogin<'_> {
    /// Its place: a record of the kind `login`, so a never-fill record's envelope doesn't open as one (`wrong_context`).
    pub fn place(&self) -> Record<'_> {
        self.place_as("login")
    }

    /// Its place as a record of the kind `kind`, so an envelope of another kind's doesn't open as one (`wrong_context`).
    pub fn place_as<'a>(&'a self, kind: &'a str) -> Record<'a> {
        Record { kind, id: self.id, version: self.version }
    }
}

/// A saved login opened in the core for one fill (rule 143): its item, every text of which is wiped when it drops, as every value's is.
/// `Debug` shows its record's id alone.
pub struct SavedLogin(Map);

impl core::fmt::Debug for SavedLogin {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_tuple("SavedLogin").field(&self.0.get("item").and_then(Value::as_text)).finish()
    }
}

impl SavedLogin {
    /// The login an item opened as one is.
    ///
    /// # Errors
    /// [`Code::Internal`] for an item of another kind, which an item opened as a login never is.
    pub fn of(item: Map) -> Result<Self> {
        if item.get("kind").and_then(Value::as_text) == Some("login") { Ok(Self(item)) } else { Err(Code::Internal) }
    }

    /// The record's id.
    pub fn id(&self) -> Option<&str> {
        self.0.get("item").and_then(Value::as_text)
    }

    /// Whether `origin` is one of its origins, byte for byte (rule 124).
    pub fn names(&self, origin: &str) -> bool {
        self.0.get("origins").and_then(Value::as_array).is_some_and(|origins| origins.iter().any(|named| named.as_text() == Some(origin)))
    }

    /// Whether it is the account `username` (empty for none) at `origin`, as what is sealed in it says: `origin` one of its origins, byte for
    /// byte, and its username, empty where it has none, `username`. A caller's claim of which login a record is is held to this.
    pub fn is_account(&self, origin: &str, username: &str) -> bool {
        self.names(origin) && self.username().unwrap_or("") == username
    }

    /// The item, for what it takes in (rule 181).
    pub fn item(&self) -> &Map {
        &self.0
    }

    /// Its username, when it has one.
    pub fn username(&self) -> Option<&str> {
        self.0.get("username").and_then(Value::as_text)
    }

    /// Its password.
    pub fn password(&self) -> Option<&str> {
        self.0.get("password").and_then(Value::as_text)
    }
}
