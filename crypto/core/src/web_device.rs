//! A web device (crypto objects spec, rules 246 to 259): what a browser's key page holds once a full device approved its join. It holds the recipient
//! secret its web entry lists, and the scope secrets (rule 253) the approver gave it: never the ARK, the identity key or a head's signature. The keys
//! the entry lists (its background key and its passkey) stay in the browser, which signs with them itself.

use alloc::string::String;
use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::cbor::{Map, Value};
use crate::chain::{Chain, WEB_SCOPES};
use crate::error::{Code, Result};
use crate::fill;
use crate::hash::{self, HASH_LEN};
use crate::lock::{self, Lock};
use crate::object::ObjectType;
use crate::otp::{self, SavedSeed};
use crate::random::Random;
use crate::secret::Secret;
use crate::vault_items::{self, SavedLogin, ServedLogin, VaultOpener};
use crate::web_rest::{Purpose, RestKey};
use crate::{envelope, es256, make, pair};

/// A web device: its entry's id, its account, the recipient secret the entry lists, and the scope secrets it holds. Dropping it wipes every secret.
#[derive(Debug)]
pub struct WebDevice {
    id: [u8; 16],
    account: [u8; HASH_LEN],
    recipient: Secret<32>,
    scopes: Vec<(String, u32, Secret<32>)>,
}

impl WebDevice {
    /// A web device that holds no scope secret yet: `id` its entry's, `account` the account's, `recipient` the secret its entry's recipient key derives
    /// from.
    pub const fn new(id: [u8; 16], account: [u8; HASH_LEN], recipient: Secret<32>) -> Self {
        Self { id, account, recipient, scopes: Vec::new() }
    }

    /// The web entry's id.
    pub const fn id(&self) -> &[u8; 16] {
        &self.id
    }

    /// The account's id.
    pub const fn account(&self) -> &[u8; HASH_LEN] {
        &self.account
    }

    /// The recipient secret the entry's `recipient` lists (rule 246): what an envelope sealed to this device opens under.
    pub const fn recipient(&self) -> &Secret<32> {
        &self.recipient
    }

    /// Keeps the secret of a scope's epoch, replacing one it held for the same pair.
    ///
    /// # Errors
    /// [`Code::ScopeNotGranted`] for a scope a web device may not hold (rule 253).
    pub fn insert_scope(&mut self, scope: &str, epoch: u32, secret: Secret<32>) -> Result<()> {
        if !WEB_SCOPES.contains(&scope) {
            return Err(Code::ScopeNotGranted);
        }
        match self.scopes.iter_mut().find(|(held, held_epoch, _)| held == scope && *held_epoch == epoch) {
            Some(held) => held.2 = secret,
            None => self.scopes.push((String::from(scope), epoch, secret)),
        }
        Ok(())
    }

    /// The secret of a scope's epoch, if this device holds it.
    pub fn scope_secret(&self, scope: &str, epoch: u32) -> Option<&Secret<32>> {
        self.scopes.iter().find(|(held, held_epoch, _)| held == scope && *held_epoch == epoch).map(|(_, _, secret)| secret)
    }

    /// Every scope epoch this device holds, in scope order (rule 44).
    pub fn epochs(&self) -> Vec<(String, u32)> {
        let mut epochs: Vec<(String, u32)> = self.scopes.iter().map(|(scope, epoch, _)| (scope.clone(), *epoch)).collect();
        epochs.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()).then(a.1.cmp(&b.1)));
        epochs
    }
}

/// What a web device keeps in its key page's storage, each part sealed (rule 252): the recipient secret, and the secret of every scope epoch it
/// holds, with the scope and epoch they are for.
#[derive(Debug)]
pub struct SealedRest {
    /// The recipient secret, sealed under the `unlock` key.
    pub recipient: Vec<u8>,
    /// Each scope epoch's secret, sealed under the `vault` key for `vault` and the `unlock` key for every other scope.
    pub scopes: Vec<SealedScope>,
}

/// One scope epoch's secret, sealed.
#[derive(Debug)]
pub struct SealedScope {
    /// The scope.
    pub scope: String,
    /// The epoch.
    pub epoch: u32,
    /// The seal: the scope, epoch and secret, under the key of the scope's purpose.
    pub sealed: Vec<u8>,
}

/// The kinds of vault record a web device reads labels of through [`WebDevice::open_login_labels`]: a seed's go through
/// [`WebDevice::open_otp_labels`], and a card is no web device's.
const LABEL_KINDS: [&str; 2] = ["login", "never-fill"];

/// The purpose whose key seals a scope's secret: the `vault` scope's under `vault`, every other scope's under `unlock` (rule 252).
fn purpose_of(scope: &str) -> Purpose {
    if scope == vault_items::SCOPE { Purpose::Vault } else { Purpose::Unlock }
}

/// What is sealed for a scope epoch: its name, its epoch and its secret, so a seal moved to another scope or epoch in storage opens to a
/// refusal. The seal's authentication covers all of it.
fn scope_plaintext(scope: &str, epoch: u32, secret: &Secret<32>) -> Result<Zeroizing<Vec<u8>>> {
    let name = u8::try_from(scope.len()).map_err(|_| Code::Internal)?;
    let mut plaintext = Zeroizing::new(Vec::with_capacity(scope.len().saturating_add(37)));
    plaintext.push(name);
    plaintext.extend_from_slice(scope.as_bytes());
    plaintext.extend_from_slice(&epoch.to_be_bytes());
    plaintext.extend_from_slice(secret.expose());
    Ok(plaintext)
}

/// The secret [`scope_plaintext`] sealed for `scope` and `epoch`.
fn scope_secret_of(plaintext: &[u8], scope: &str, epoch: u32) -> Result<Secret<32>> {
    let (name, rest) = plaintext.split_first().ok_or(Code::Malformed)?;
    let (held, rest) = rest.split_at_checked(usize::from(*name)).ok_or(Code::Malformed)?;
    let (held_epoch, secret) = rest.split_at_checked(4).ok_or(Code::Malformed)?;
    if held != scope.as_bytes() || held_epoch != epoch.to_be_bytes() {
        return Err(Code::WrongItem);
    }
    Secret::copy_from(secret).map_err(|_| Code::Malformed)
}

/// Refuses a pair of keys that aren't the unlock and the vault key of the device `id` (rule 252).
fn check_keys(id: &[u8; 16], unlock: &RestKey, vault: &RestKey) -> Result<()> {
    if unlock.purpose() != Purpose::Unlock || vault.purpose() != Purpose::Vault {
        return Err(Code::InvalidKey);
    }
    if unlock.id() != id || vault.id() != id {
        return Err(Code::WrongDevice);
    }
    Ok(())
}

impl WebDevice {
    /// Everything this device keeps, sealed for its key page's storage (rule 252): the recipient secret under `unlock`, a `vault` scope's secret
    /// under `vault`, every other scope's under `unlock`. Nothing in the result is a secret.
    ///
    /// # Errors
    /// [`Code::InvalidKey`] for an `unlock` that isn't of purpose `unlock` or a `vault` that isn't of purpose `vault`; [`Code::WrongDevice`] for
    /// a key of another device; then [`RestKey::seal`]'s.
    pub fn seal_rest(&self, unlock: &RestKey, vault: &RestKey, random: &mut dyn Random) -> Result<SealedRest> {
        check_keys(&self.id, unlock, vault)?;
        let recipient = unlock.seal_device(self.recipient.expose(), random)?;
        let mut scopes = Vec::with_capacity(self.scopes.len());
        for (scope, epoch, secret) in &self.scopes {
            let key = if purpose_of(scope) == Purpose::Vault { vault } else { unlock };
            scopes.push(SealedScope { scope: scope.clone(), epoch: *epoch, sealed: key.seal_device(&scope_plaintext(scope, *epoch, secret)?, random)? });
        }
        Ok(SealedRest { recipient, scopes })
    }

    /// The device [`WebDevice::seal_rest`] sealed: `id` its entry's, `account` the account's, the recipient and every scope epoch opened with the
    /// key of its purpose, so a `vault` secret sealed under the `unlock` key doesn't open.
    ///
    /// # Errors
    /// As [`WebDevice::seal_rest`] for the keys; [`Code::OpenFailed`] for a seal that doesn't open under its key; [`Code::WrongItem`] for one
    /// sealed for another scope or epoch; [`Code::ScopeNotGranted`] for a scope a web device may not hold.
    pub fn open_rest(id: [u8; 16], account: [u8; HASH_LEN], unlock: &RestKey, vault: &RestKey, recipient: &[u8], scopes: &[SealedScope]) -> Result<Self> {
        check_keys(&id, unlock, vault)?;
        let secret = Secret::copy_from(&unlock.open_device(recipient)?).map_err(|_| Code::Malformed)?;
        let mut device = Self::new(id, account, secret);
        for held in scopes {
            let key = if purpose_of(&held.scope) == Purpose::Vault { vault } else { unlock };
            let secret = scope_secret_of(&key.open_device(&held.sealed)?, &held.scope, held.epoch)?;
            device.insert_scope(&held.scope, held.epoch, secret)?;
        }
        Ok(device)
    }

    /// Opens a scope wrap the backend served for this device (rule 256) and keeps the secret it carries: with the recipient secret, the context
    /// for this device, `scope` and `epoch`, and the secret checked against the epoch entry the chain's last head lists. A wrap the backend
    /// planted fails there (`key_mismatch`).
    ///
    /// # Errors
    /// [`Code::WrongAccount`] for a chain of another account; [`envelope::open_scope_wrap`]'s; then [`WebDevice::insert_scope`]'s.
    pub fn open_scope_wrap(&mut self, chain: &Chain, scope: &str, epoch: u32, wrap: &[u8]) -> Result<()> {
        if chain.account() != &self.account {
            return Err(Code::WrongAccount);
        }
        let secret = envelope::open_scope_wrap(&self.recipient, chain, &self.id, scope, epoch, wrap)?;
        self.insert_scope(scope, epoch, secret)
    }

    /// The opener of the `vault` epoch `envelope` names, with the secret this device holds for it ([`vault_items::opener_with`], which the ARK's
    /// device finds an epoch with too).
    ///
    /// # Errors
    /// [`Code::WrongAccount`] for a chain of another account; [`vault_items::opener_with`]'s; [`Code::WrongRecipient`] for an epoch the head
    /// lists that this device doesn't hold.
    pub fn vault_opener(&self, chain: &Chain, envelope: &[u8]) -> Result<VaultOpener> {
        if chain.account() != &self.account {
            return Err(Code::WrongAccount);
        }
        vault_items::opener_with(chain, envelope, |scope, epoch| {
            let secret = self.scope_secret(scope, epoch).ok_or(Code::WrongRecipient)?;
            Secret::copy_from(secret.expose()).map_err(|_| Code::Internal)
        })
    }

    /// A vault record opened as [`crate::root::Root::open_vault`] opens one, with this device's secret.
    ///
    /// # Errors
    /// [`WebDevice::vault_opener`]'s, then [`vault_items::open`]'s.
    pub fn open_vault(&self, chain: &Chain, place: &vault_items::Record<'_>, seen: Option<u64>, envelope: &[u8]) -> Result<Map> {
        self.vault_opener(chain, envelope)?.open(place, seen, envelope)
    }

    /// A login's or never-fill item's labels with a login's allowance (rule 195), as [`crate::root::Root::open_login_labels`] gives them: the
    /// password and note are wiped here and go no further (rule 142).
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for a kind but `login` and `never-fill`; then [`WebDevice::open_vault`]'s.
    pub fn open_login_labels(&self, chain: &Chain, place: &vault_items::Record<'_>, seen: Option<u64>, envelope: &[u8]) -> Result<Map> {
        if !LABEL_KINDS.contains(&place.kind) {
            return Err(Code::InvalidObject);
        }
        vault_items::labels_with_allowance(self.open_vault(chain, place, seen, envelope)?)
    }

    /// A lock's vault item (rule 303) opened for the key page, which holds `ls` only to seal it again under the `locked` key (rule 306): the one
    /// kind of record this gives whole. Any other kind is refused before the record is opened, so no login password, card or seed reaches the
    /// page through it (rule 142).
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for a kind but `lock`, before anything is opened; then [`WebDevice::open_vault`]'s.
    pub fn open_lock_item(&self, chain: &Chain, place: &vault_items::Record<'_>, seen: Option<u64>, envelope: &[u8]) -> Result<Lock> {
        if place.kind != lock::KIND {
            return Err(Code::InvalidObject);
        }
        let item = self.open_vault(chain, place, seen, envelope)?;
        let bytes = |name: &str| item.get(name).and_then(Value::as_bytes).ok_or(Code::InvalidObject);
        let (id, kid) = (<[u8; lock::ID_LEN]>::try_from(bytes("lock")?), <[u8; lock::ID_LEN]>::try_from(bytes("kid")?));
        let ls = Secret::<{ lock::KEY_LEN }>::copy_from(bytes("ls")?).map_err(|_| Code::InvalidObject)?;
        let lp = lock::public_of(ls.expose())?;
        Ok(Lock { id: id.map_err(|_| Code::InvalidObject)?, kid: kid.map_err(|_| Code::InvalidObject)?, ls, lp })
    }

    /// A seed's labels (rule 179): never its secret.
    ///
    /// # Errors
    /// [`WebDevice::open_vault`]'s for a record of the kind `otp`.
    pub fn open_otp_labels(&self, chain: &Chain, served: &ServedLogin<'_>) -> Result<Map> {
        vault_items::labels(self.open_vault(chain, &served.place_as(otp::KIND), served.seen, served.envelope)?)
    }

    /// A saved login sealed for one fill with its allowance (rules 126, 143 and 183), exactly as [`crate::root::Root::seal_login_fill`] seals
    /// one: the request's fill key, field and `exp` checked first, the login opened here, checked to take in the request's origin, made into a
    /// fill and sealed to the key. Gives the seal alone.
    ///
    /// # Errors
    /// [`fill::check_target`]'s codes; [`WebDevice::open_vault`]'s; [`fill::allowed_fill`]'s; then [`fill::seal_saved`]'s.
    pub fn seal_login_fill(&self, chain: &Chain, served: &ServedLogin<'_>, target: &fill::Target<'_>, random: &mut dyn Random) -> Result<Vec<u8>> {
        let checked = fill::check_target(target)?;
        let login = SavedLogin::of(self.open_vault(chain, &served.place(), served.seen, served.envelope)?)?;
        let encoded = fill::allowed_fill(&checked, target, &login)?;
        drop(login);
        fill::seal_saved(&checked, target, &encoded, random)
    }

    /// A seed's code sealed for one fill (rule 178), exactly as [`crate::root::Root::seal_otp_fill`] seals one, at the device's own clock
    /// `target.now`.
    ///
    /// # Errors
    /// [`fill::check_code_target`]'s codes; [`WebDevice::open_vault`]'s; [`fill::code_fill`]'s; then [`fill::seal_encoded`]'s.
    pub fn seal_otp_fill(&self, chain: &Chain, served: &ServedLogin<'_>, target: &fill::CodeTarget<'_>, random: &mut dyn Random) -> Result<Vec<u8>> {
        let checked = fill::check_code_target(target)?;
        let seed = SavedSeed::of(self.open_vault(chain, &served.place_as(otp::KIND), served.seen, served.envelope)?)?;
        let encoded = fill::code_fill(&checked, target, &seed)?;
        drop(seed);
        fill::seal_encoded(&checked, target.fill, &encoded, random)
    }
}

/// The proofs a web device's key page makes with its `background` key, which only `WebCrypto` holds (rules 47, 51 and 258): the core makes the
/// body and the message to sign, and the statement from the signature, as for a browser's companion proof. No chain and no secret is involved.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProofKind {
    /// A request proof (rule 47).
    Request,
    /// A connection proof (rule 51).
    Connection,
}

impl ProofKind {
    const fn object(self) -> ObjectType {
        match self {
            Self::Request => ObjectType::RequestProof,
            Self::Connection => ObjectType::Connection,
        }
    }

    /// The kind a name says.
    ///
    /// # Errors
    /// [`Code::Malformed`] for any name but `request` and `connection`.
    pub fn parse(name: &str) -> Result<Self> {
        match name {
            "request" => Ok(Self::Request),
            "connection" => Ok(Self::Connection),
            _ => Err(Code::Malformed),
        }
    }
}

/// A request proof's body (rule 47) for the request whose digest is `request`, signed `by` the `background` key's id, and the message that key's
/// `WebCrypto` signs. The nonce is made here from `random`, never given.
///
/// # Errors
/// [`Code::InvalidObject`] for a time rule 48 refuses; [`Code::Internal`] if `random` fails.
pub fn request_proof_body(
    account: &[u8; HASH_LEN],
    bundle: &[u8; HASH_LEN],
    by: &[u8; HASH_LEN],
    request: &[u8; HASH_LEN],
    at: u64,
    random: &mut dyn Random,
) -> Result<(Vec<u8>, Vec<u8>)> {
    let at = i64::try_from(at).ok().filter(|at| *at <= crate::cbor::MAX_INT).ok_or(Code::InvalidObject)?;
    let mut nonce = [0u8; 16];
    random.fill(&mut nonce)?;
    let members = Map::new()
        .with("account", Value::bytes(account))?
        .with("bundle", Value::bytes(bundle))?
        .with("request", Value::bytes(request))?
        .with("at", Value::Int(at))?
        .with("nonce", Value::bytes(&nonce))?;
    proof_body(ObjectType::RequestProof, &members, by)
}

/// A connection proof's body (rule 51) answering the connection `aud` names with `challenge`, signed `by` the `background` key's id, and the
/// message that key's `WebCrypto` signs.
///
/// # Errors
/// [`Code::InvalidObject`] for members rule 48 refuses.
pub fn connection_proof_body(
    account: &[u8; HASH_LEN],
    bundle: &[u8; HASH_LEN],
    by: &[u8; HASH_LEN],
    aud: &[u8; HASH_LEN],
    challenge: &[u8; HASH_LEN],
) -> Result<(Vec<u8>, Vec<u8>)> {
    let members = Map::new()
        .with("account", Value::bytes(account))?
        .with("bundle", Value::bytes(bundle))?
        .with("aud", Value::bytes(aud))?
        .with("challenge", Value::bytes(challenge))?;
    proof_body(ObjectType::Connection, &members, by)
}

fn proof_body(kind: ObjectType, members: &Map, by: &[u8; HASH_LEN]) -> Result<(Vec<u8>, Vec<u8>)> {
    let body = make::signed_body(kind, members, by)?;
    // Decoded with a placeholder signature: every member rule is checked, and no signature is.
    crate::object::decode(kind, &make::assemble(kind, &body, &[0; es256::SIGNATURE_LEN])?)?;
    let message = hash::signed_input(&body)?;
    Ok((body, message))
}

/// The proof from its body and the signature the `background` key's `WebCrypto` made over the message: r and s, 32 bytes each, any s, made low,
/// then checked under `key`, which the body must name. A signature of another key is `bad_signature`.
///
/// # Errors
/// Rule 48's codes for the proof; [`Code::InvalidKey`] for a key that isn't a valid ES256 key; [`Code::UnknownKey`] for a body naming another
/// key; [`Code::BadSignature`] for a signature that isn't 64 bytes, or doesn't verify under the key.
pub fn proof_statement(kind: ProofKind, body: &[u8], key: &[u8; es256::PUBLIC_LEN], signature: &[u8]) -> Result<Vec<u8>> {
    if !es256::public_valid(key) {
        return Err(Code::InvalidKey);
    }
    pair::session_proof(kind.object(), body, key, signature)
}
