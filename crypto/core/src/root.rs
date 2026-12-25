//! What every device of this version holds while it is in use, whoever holds its signing keys: the account's ARK (crypto objects spec, rule
//! 18), and the work done with it alone. The identity key signs heads (rule 55), the data key's scope secrets go into intent keys and deposits
//! (rules 74 and 83) and open and seal records (backend API spec, rule 32), the vault's among them (rules 119 to 123), and the ARK goes into
//! its wrap (rule 89). A dev device holds its signing keys in software beside it ([`crate::dev`]); a platform device leaves them to the
//! phone's hardware ([`crate::platform`]).

use alloc::collections::BTreeSet;
use alloc::string::String;
use alloc::vec::Vec;

use zeroize::Zeroizing;

use crate::bip39;
use crate::cbor::{self, Map, Value};
use crate::chain::Chain;
use crate::check::{self, PEERS_SCOPE, ScopeEpoch, TALK_BOX};
use crate::ed25519::Seed;
use crate::envelope::{self, Authentication, Header, Opened};
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN};
use crate::held::{self, Purpose, Who};
use crate::kem::{KEM_X25519, Recipient};
use crate::keyring::current_epoch;
use crate::keys::{Ark, DataKey, recovery_secret};
use crate::link::{self, EpochLink};
use crate::make::{id_context, seal_keys, sign_object_of};
use crate::object::{self, ActivationKey, EpochEntry, Intent, ObjectType};
use crate::otp::{self, KeyUri, SavedSeed};
use crate::pod;
use crate::random::Random;
use crate::recording;
use crate::secret::Secret;
use crate::server::{ActivationTarget, Binding};
use crate::sign::SigningKey;
use crate::unlock_log::{self, CarriedPin, Event};
use crate::vault_items::SavedLogin;
use crate::{allow, fill, import, vault_items, verify};

/// How far before a take-in head's `at` the epochs it turns are current from (rule 290): a writer whose clock is behind the signer's by up
/// to two minutes already seals to them, as the backend's writable epochs allow (backend API spec, rule 33).
const TURN_LEAD_MS: u64 = 120_000;

/// A vault record a device wrote, to store as the backend's records are stored: its kind, its id, its version and the version's envelope.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SealedRecord {
    /// `login` or `otp`.
    pub kind: &'static str,
    /// The record's new id.
    pub id: String,
    /// Its version: 1 for a new record, a held login's next for one given a password.
    pub version: u64,
    /// The version's envelope.
    pub envelope: Vec<u8>,
}

/// What an entry of held text takes besides its text, as [`held::Limits`] weigh it: the entry's own struct and strings' bookkeeping.
const ENTRY_OVERHEAD: usize = 64;

/// A login the vault holds, opened for an import to compare rows with (rule 194): its account, whether its labels say it holds a password,
/// its record's id and version (what a password the file gives it is written to), and what its record holds, wiped when it drops.
#[derive(Debug)]
struct HeldLogin {
    origin: String,
    username: String,
    has_password: bool,
    record: Option<(String, u64)>,
    login: Option<SavedLogin>,
}

/// Who holds logins for an import and under which chain: the device (its handle, or any token the binding keeps for it) and the account's chain.
/// What is held is bound to both (crypto objects spec, rule 194).
#[derive(Debug, Clone, Copy)]
pub struct Holder<'a> {
    /// The device.
    pub device: u32,
    /// The chain the import is made under.
    pub chain: &'a Chain,
}

/// The logins an import compares rows with, opened a few at a time by [`Root::hold_logins`] into the core's general [`held::Held`]: what each
/// holds is kept here, in the core, wiped when this drops, so a vault of any size reaches an import without its records passing through one
/// call. Bound to the device and account that began it, bounded in size and age, and consumed by the import that names it
/// ([`Root::import_held`]). `Debug` shows how many, never a login.
pub struct HeldLogins {
    held: held::Held<HeldLogin>,
    /// The ids of the records left out, so one of several origins is counted once.
    left_out: BTreeSet<String>,
    /// How many records were left out: ones that did not open, were another account, or held what their entry did not say.
    unreadable: u64,
}

impl HeldLogins {
    /// An empty set for an import by `by` (a device under its account's chain), begun at `now`.
    #[must_use]
    pub fn begin(by: Holder<'_>, now: u64) -> Self {
        Self { held: held::Held::begin(Self::who(by), now), left_out: BTreeSet::new(), unreadable: 0 }
    }

    fn who(by: Holder<'_>) -> Who {
        Who::new(Purpose::Import, Some(by.device), *by.chain.account())
    }

    /// How many entries are held: a login of several origins is several.
    #[must_use]
    pub fn len(&self) -> usize {
        self.held.len()
    }

    /// Whether none is held.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.held.is_empty()
    }

    /// How many records were left out as unreadable.
    #[must_use]
    pub fn unreadable(&self) -> u64 {
        self.unreadable
    }

    /// Whether the set is past its age at `now`.
    #[must_use]
    pub const fn expired(&self, now: u64) -> bool {
        self.held.expired(now)
    }

    /// What the set weighs: the logins held and the records left out.
    #[must_use]
    pub const fn weight(&self) -> usize {
        self.held.weight()
    }
}

impl core::fmt::Debug for HeldLogins {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("HeldLogins").field("held", &self.held.len()).field("unreadable", &self.unreadable).finish_non_exhaustive()
    }
}

/// An epoch a head lists: its scope, number and when it is current from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EpochPlan {
    /// The scope.
    pub scope: String,
    /// The epoch.
    pub epoch: u32,
    /// When it is current from.
    pub from: u64,
}

pub use crate::vault_items::VaultOpener;

/// The account's ARK as a device holds it in use. Dropping it wipes the ARK.
#[derive(Debug)]
pub struct Root {
    ark: Ark,
    // The server of the instance that holds it, its account and rule 369's mark (rule 367); none on an instance with no server.
    binding: Option<Binding>,
    // Whether its record has been sealed since it was marked, or was read already carrying the mark (rule 369). Memory only: until it holds,
    // a marked root seals to no activation and names none, so a record left without the mark can't be what a rolled-back bundle opens. A
    // cell, as sealing the record reads the device and changes nothing else of it.
    resealed: core::cell::Cell<bool>,
}

impl Root {
    /// A fresh ARK, for a device making a new account.
    ///
    /// # Errors
    /// [`Code::Internal`] if `random` fails.
    pub fn generate(random: &mut dyn Random) -> Result<Self> {
        Ok(Self { ark: Ark::generate(random)?, binding: None, resealed: core::cell::Cell::new(false) })
    }

    /// The ARK `ark` holds: one recovered from its wrap, or one a device kept.
    pub fn from_ark(ark: Ark) -> Self {
        Self { ark, binding: None, resealed: core::cell::Cell::new(false) }
    }

    /// The ARK's bytes, for a device that keeps them: a dev device's file, a platform device's sealed storage.
    pub fn expose(&self) -> &[u8] {
        self.ark.expose()
    }

    /// A copy of the ARK, for another device of this account on the same phone (a dev device moving to hardware keys), bound as this one is.
    ///
    /// # Errors
    /// [`Code::Internal`] only if the ARK isn't 32 bytes, which it always is.
    pub fn copy(&self) -> Result<Self> {
        Ok(Self { ark: Ark::from_secret(Secret::copy_from(self.ark.expose())?), binding: self.binding, resealed: core::cell::Cell::new(false) })
    }

    /// A device recovering the account with its recovery words (rule 90): the ARK from the wrap, checked against the chain's identity.
    ///
    /// # Errors
    /// Rule 30's codes for the words; rule 41's for the wrap, authentication required; [`Code::KeyMismatch`] for another account's ARK.
    pub fn recover(chain: &Chain, words: &str, wrap: &[u8]) -> Result<Self> {
        let entropy = bip39::entropy(words)?;
        Ok(Self { ark: verify::unwrap_ark(chain, entropy.expose(), wrap)?, binding: None, resealed: core::cell::Cell::new(false) })
    }

    /// What binds it to its instance's server (rule 367), if anything does.
    pub const fn binding(&self) -> Option<&Binding> {
        self.binding.as_ref()
    }

    /// The server it is bound to (rule 367), if any.
    pub fn server(&self) -> Option<&[u8; HASH_LEN]> {
        self.binding.as_ref().map(|binding| &binding.server)
    }

    /// Binds it to the server of the instance that holds it (rule 367): nothing for an instance with none, and nothing more for one it is
    /// bound to already. Its account and mark stay as they were.
    ///
    /// # Errors
    /// [`Code::WrongServer`] for a root bound to another server, or bound to one when the instance has none.
    pub fn bind(&mut self, server: Option<&[u8; HASH_LEN]>) -> Result<()> {
        match (&self.binding, server) {
            (None, None) => Ok(()),
            (None, Some(server)) => {
                self.binding = Some(Binding { server: *server, account: None, proven: false });
                Ok(())
            }
            (Some(binding), Some(server)) if binding.server == *server => Ok(()),
            (Some(_), _) => Err(Code::WrongServer),
        }
    }

    /// Sets the binding a kept record gave it (rule 367), or that a rotation carries on to the new ARK.
    pub(crate) fn set_binding(&mut self, binding: Option<Binding>) {
        self.binding = binding;
    }

    /// Records the account of a bound root once it is in a chain (rule 367): nothing on an unbound one, whose record keeps no account.
    ///
    /// # Errors
    /// [`Code::WrongAccount`] for a bound root that has another account already.
    pub fn bind_account(&mut self, account: &[u8; HASH_LEN]) -> Result<()> {
        match &mut self.binding {
            None => Ok(()),
            Some(binding) => match binding.account {
                None => {
                    binding.account = Some(*account);
                    Ok(())
                }
                Some(held) if held == *account => Ok(()),
                Some(_) => Err(Code::WrongAccount),
            },
        }
    }

    /// Sets rule 369's mark on a bound root, for good; an unbound root is never marked. A root the core marks now has a record without the
    /// mark until it is sealed again.
    pub fn mark(&mut self) {
        if let Some(binding) = &mut self.binding
            && !binding.proven
        {
            binding.proven = true;
            self.resealed.set(false);
        }
    }

    /// Whether it carries rule 369's mark.
    pub fn marked(&self) -> bool {
        self.binding.is_some_and(|binding| binding.proven)
    }

    /// Records that its record was just sealed (`seal_vault`, a dev device's `export`) or read (rule 369): a mark it carries is kept now.
    pub(crate) fn note_sealed(&self) {
        self.resealed.set(true);
    }

    /// Whether it is marked and its record hasn't been sealed since (rule 369): it then seals to no activation and names none.
    pub fn unsealed_mark(&self) -> bool {
        self.marked() && !self.resealed.get()
    }

    /// The identity key (rule 21).
    ///
    /// # Errors
    /// [`Code::Internal`] only if HKDF fails.
    pub fn identity(&self) -> Result<Seed> {
        self.ark.identity()
    }

    pub(crate) fn data_key(&self) -> Result<DataKey> {
        self.ark.data_key()
    }

    /// The secret of an epoch the chain's last head lists for `scope`, as a device reads with it (rule 292): derived from the ARK, or, for
    /// an epoch older than the scope's rotation epoch, whose secret this ARK doesn't give, opened from the rotation head's link with the
    /// rotation epoch's secret (rule 339). Unchecked against the head's entry: a wrong one opens nothing.
    fn epoch_secret(&self, chain: &Chain, scope: &str, epoch: u32) -> Result<Secret<32>> {
        let data_key = self.data_key()?;
        match chain.rotation_epoch(scope).filter(|rotation| epoch < *rotation) {
            Some(rotation) => {
                let link = chain.link(scope, epoch).filter(|link| link.to == rotation).ok_or(Code::WrongRecipient)?;
                link::open(link, data_key.scope_secret(scope, rotation)?.expose())
            }
            None => data_key.scope_secret(scope, epoch),
        }
    }

    /// An epoch entry (rule 61) for a scope epoch: the recipient its scope secret gives.
    ///
    /// # Errors
    /// [`Code::Internal`] only if a derivation fails.
    pub fn epoch_entry(&self, plan: &EpochPlan) -> Result<Value> {
        let secret = self.data_key()?.scope_secret(&plan.scope, plan.epoch)?;
        let recipient = Recipient::derive(KEM_X25519.into(), secret.expose())?;
        let from = i64::try_from(plan.from).map_err(|_| Code::InvalidObject)?;
        Ok(Value::Map(
            Map::new()
                .with("scope", Value::text(&plan.scope))?
                .with("epoch", Value::Int(i64::from(plan.epoch)))?
                .with("kem", Value::Int(KEM_X25519.into()))?
                .with("pk", Value::bytes(recipient.public()))?
                .with("from", Value::Int(from))?,
        ))
    }

    /// The account's genesis head (rule 55): the identity key, the one device `entry` lists, and the epochs `plans` list, in scope order. A
    /// genesis listing an epoch of `vault` carries the vault's security version in its `ext` (rules 119 and 120).
    ///
    /// # Errors
    /// The codes rule 48 refuses the head with: epochs out of order, an unknown scope's name; [`Code::Internal`] if signing fails.
    pub fn genesis(&self, entry: Value, at: u64, plans: &[EpochPlan], random: &mut dyn Random) -> Result<Vec<u8>> {
        let scopes = plans.iter().map(|plan| self.epoch_entry(plan)).collect::<Result<Vec<_>>>()?;
        let mut members = Map::new()
            .with("seq", Value::Int(0))?
            .with("identity", Value::bytes(&self.identity()?.public()?))?
            .with("at", Value::Int(i64::try_from(at).map_err(|_| Code::InvalidObject)?))?
            .with("devices", Value::Array(Vec::from([entry])))?
            .with("scopes", Value::Array(scopes))?;
        if plans.iter().any(|plan| plan.scope == vault_items::SCOPE) {
            members.insert("ext", Value::Map(Map::new().with("vault", Value::Int(i64::from(vault_items::SECURITY)))?))?;
        }
        self.sign_head(&members, random)
    }

    /// The head that adds the vault to an account made before it (rule 119): the last head's members with the vault's security version in its
    /// `ext` and, unless the last head lists an epoch of `vault` already, one epoch of it more, current from `from`, made at `at` and signed
    /// with the identity key, with no change statement. The epoch is the one after any epoch of `vault` a head of the chain listed. The head is
    /// checked to extend the chain; the device stores it with the backend, and on a refusal for a head another device stored first, takes the
    /// newer chain and looks again.
    ///
    /// # Errors
    /// The chain's vault security codes ([`vault_items::security`]); [`Code::Internal`] for a chain that has the vault already; the codes rule
    /// 65 refuses the head with.
    pub fn vault_head(&self, chain: &Chain, from: u64, at: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
        if vault_items::security(chain)? != 0 {
            return Err(Code::Internal);
        }
        let last = chain.last();
        let mut scopes = last.scopes.clone();
        // A head of an older app may list a vault epoch without the security version: it takes the version alone, and no second epoch.
        if !scopes.iter().any(|entry| entry.scope == vault_items::SCOPE) {
            let epoch = chain.highest_epoch(vault_items::SCOPE).map_or(Some(1), |highest| highest.checked_add(1)).ok_or(Code::Internal)?;
            let secret = self.data_key()?.scope_secret(vault_items::SCOPE, epoch)?;
            let recipient = Recipient::derive(KEM_X25519.into(), secret.expose())?;
            let entry = EpochEntry { scope: String::from(vault_items::SCOPE), epoch, kem: KEM_X25519, pk: recipient.public().to_vec(), from };
            // The head lists its epochs in scope order (rule 44), and no entry of `vault`: the new one goes before the first that sorts after it.
            let at = scopes.iter().position(|listed| listed.scope.as_bytes() > entry.scope.as_bytes()).unwrap_or(scopes.len());
            scopes.insert(at, entry);
        }
        let ext = Map::new().with("vault", Value::Int(i64::from(vault_items::SECURITY)))?;
        let head = self.sign_head(&chain.next_members(&last.devices, &scopes, ext, at)?, random)?;
        chain.clone().extend(&head)?;
        Ok(head)
    }

    /// The head that takes the Sylo in or brings it back (rules 265 and 267), with the home statement a presence key signed: the last head's
    /// devices, `home` named or none, signed with the identity key and checked to extend the chain. A take-in (a home named where the last
    /// head names none) also turns every Sylo scope (rule 290): for each scope but `vault` the last head lists, one epoch past the highest any
    /// head listed, current from `at` less two minutes (or just after the scope's latest `from`, when that is later), linked back to the newest
    /// epoch the last head lists of it (rule 291). Nothing the cloud's object or the key-release Worker held then opens what is sealed after.
    ///
    /// # Errors
    /// Rule 267's codes for a head the chain refuses; [`Code::InvalidObject`] for a head past rule 55's 1024 epochs; [`Code::Internal`] if a
    /// derivation fails.
    pub fn home_head(&self, chain: &Chain, statement: &[u8], home: Option<[u8; 16]>, at: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
        let last = chain.last();
        let mut ext = crate::home::homing_ext(Map::new(), home, statement)?;
        let mut scopes = last.scopes.clone();
        if home.is_some() && last.home.is_none() {
            let (added, links) = self.turned(chain, at)?;
            for entry in added {
                // Each new epoch is its scope's highest, so in scope order (rule 44) it goes right after the scope's last entry.
                let place = scopes.iter().rposition(|listed| listed.scope == entry.scope).map_or(scopes.len(), |last| last.saturating_add(1));
                scopes.insert(place, entry);
            }
            if !links.is_empty() {
                ext.insert(link::LINKS, Value::Array(links.iter().map(EpochLink::to_value).collect::<Result<Vec<_>>>()?))?;
            }
        }
        let head = self.sign_head(&chain.next_members(&last.devices, &scopes, ext, at)?, random)?;
        chain.clone().extend(&head)?;
        Ok(head)
    }

    /// Rule 151's last sentence (rule 251's last): the head after the chain's last, at `at`, that drops each web entry whose `until` is at or
    /// before `at`, or whose id is in `retired`, and turns each scope of [`crate::chain::WEB_SCOPES`] the last head lists to an epoch past the highest any head
    /// listed, current from `at` less two minutes (or just after the scope's latest `from`, when that is later), as rule 257 asks of a head that
    /// drops a web entry. A head of its own: no device-change statement (rule 115 has nothing to check), the identity key's signature (rule 55),
    /// the last head's other members carried on as [`Chain::next_members`] says; the entries it keeps are the last head's byte for byte.
    ///
    /// `None` when no entry lapsed or was retired, and nothing is signed. A head this returns always extends `chain`.
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for an `at` or an epoch past its bound; the codes rule 65 refuses the head with; [`Code::Internal`] if a
    /// derivation fails.
    pub fn lapsed_head(&self, chain: &Chain, retired: &[[u8; 16]], at: u64, random: &mut dyn Random) -> Result<Option<Vec<u8>>> {
        let last = chain.last();
        let lapsed = |device: &object::Device| device.web.as_ref().is_some_and(|web| web.until <= at) || (device.web.is_some() && retired.contains(&device.id));
        if !last.devices.iter().any(lapsed) {
            return Ok(None);
        }
        let kept: Vec<object::Device> = last.devices.iter().filter(|device| !lapsed(device)).cloned().collect();
        let data_key = self.data_key()?;
        let mut scopes = last.scopes.clone();
        for scope in crate::chain::WEB_SCOPES {
            let listed = last.scopes.iter().filter(|entry| entry.scope == scope);
            let (newest, latest, any) = listed.fold((0_u32, 0_u64, false), |(epoch, from, _), entry| (epoch.max(entry.epoch), from.max(entry.from), true));
            if !any {
                continue;
            }
            let epoch = chain.highest_epoch(scope).unwrap_or(newest).checked_add(1).ok_or(Code::InvalidObject)?;
            let from = at.saturating_sub(TURN_LEAD_MS).max(latest.saturating_add(1));
            let recipient = Recipient::derive(KEM_X25519.into(), data_key.scope_secret(scope, epoch)?.expose())?;
            let entry = EpochEntry { scope: String::from(scope), epoch, kem: KEM_X25519, pk: recipient.public().to_vec(), from };
            // Each new epoch is its scope's highest, so in scope order (rule 44) it goes right after the scope's last entry.
            let place = scopes.iter().rposition(|listed| listed.scope == scope).map_or(scopes.len(), |index| index.saturating_add(1));
            scopes.insert(place, entry);
        }
        let head = self.sign_head(&chain.next_members(&kept, &scopes, Map::new(), at)?, random)?;
        chain.clone().extend(&head)?;
        Ok(Some(head))
    }

    /// Rule 290's new epochs for a take-in head after the chain's last, and rule 291's links back to the epochs they turn, in scope order.
    fn turned(&self, chain: &Chain, at: u64) -> Result<(Vec<EpochEntry>, Vec<EpochLink>)> {
        let data_key = self.data_key()?;
        let last = chain.last();
        let mut turned: Vec<&str> =
            last.scopes.iter().map(|entry| entry.scope.as_str()).filter(|scope| *scope != vault_items::SCOPE && check::is_scope_text(scope)).collect();
        turned.dedup();
        let mut added = Vec::with_capacity(turned.len());
        let mut links = Vec::with_capacity(turned.len());
        for scope in turned {
            let listed = last.scopes.iter().filter(|entry| entry.scope == scope);
            let (newest, latest) = listed.fold((0_u32, 0_u64), |(epoch, from), entry| (epoch.max(entry.epoch), from.max(entry.from)));
            let epoch = chain.highest_epoch(scope).unwrap_or(newest).checked_add(1).ok_or(Code::InvalidObject)?;
            let from = at.saturating_sub(TURN_LEAD_MS).max(latest.saturating_add(1));
            let secret = data_key.scope_secret(scope, epoch)?;
            let recipient = Recipient::derive(KEM_X25519.into(), secret.expose())?;
            added.push(EpochEntry { scope: String::from(scope), epoch, kem: KEM_X25519, pk: recipient.public().to_vec(), from });
            links.push(link::make(scope, newest, epoch, data_key.scope_secret(scope, newest)?.expose(), secret.expose())?);
        }
        Ok((added, links))
    }

    /// The vault's security version a device reads and writes under, which must be the one this version knows (rule 120).
    fn vault_ready(chain: &Chain) -> Result<()> {
        // At 0 a device adds the vault first (rule 119): reading or writing one before is the caller's mistake, never a spec's refusal.
        if vault_items::security(chain)? == vault_items::SECURITY { Ok(()) } else { Err(Code::Internal) }
    }

    /// Writes a version of a vault record (rules 121 and 122): the item for `place` of the chain's account at `now`, of the kind's `contents`,
    /// sealed authenticated to the current `vault` epoch with the record's context.
    ///
    /// # Errors
    /// The chain's vault security codes, and [`Code::Internal`] before the vault is added; [`current_epoch`]'s for `vault`; then
    /// [`vault_items::item`]'s and [`vault_items::seal`]'s.
    pub fn seal_vault(&self, chain: &Chain, place: &vault_items::Record<'_>, contents: &Map, now: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
        Self::vault_ready(chain)?;
        let entry = current_epoch(chain, vault_items::SCOPE, now)?;
        let secret = self.data_key()?.scope_secret(vault_items::SCOPE, entry.epoch)?;
        let recipient = Recipient::derive(entry.kem.into(), secret.expose())?;
        let item = vault_items::item(chain.account(), place, now, contents)?;
        vault_items::seal(entry.kem.into(), &entry.pk, recipient.auth_key(), place, &item, random)
    }

    /// Writes a version of a seed's record (rules 174 and 175) from a key URI or typed key the core read, so its secret never leaves the core:
    /// the seed's secret, hash, length, step, issuer and account from `uri`, and the person's choices in `chosen` (its `origins`, and its
    /// `allow`, `title` and `login` where the person gave them; never a member the URI fills).
    ///
    /// # Errors
    /// As [`Root::seal_vault`] for a record of the kind `otp`; [`Code::Internal`] for another kind's place, or `chosen` holding a member the
    /// URI fills.
    pub fn seal_otp(&self, chain: &Chain, place: &vault_items::Record<'_>, uri: &KeyUri, chosen: &Map, now: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
        const FROM_URI: [&str; 6] = ["secret", "algorithm", "digits", "period", "issuer", "username"];
        if place.kind != otp::KIND || FROM_URI.iter().any(|name| chosen.contains(name)) {
            return Err(Code::Internal);
        }
        let mut contents = chosen.clone();
        contents.insert("secret", Value::bytes(&uri.secret))?;
        contents.insert("algorithm", Value::text(uri.hash.name()))?;
        contents.insert("digits", Value::Int(i64::from(uri.digits)))?;
        contents.insert("period", Value::Int(i64::from(uri.period)))?;
        for (name, text) in [("issuer", &uri.issuer), ("username", &uri.username)] {
            if let Some(text) = text {
                contents.insert(name, Value::text(text))?;
            }
        }
        self.seal_vault(chain, place, &contents, now, random)
    }

    /// Imports another password manager's export (rules 190 to 194): the file read as [`import::import_logins`] reads it, then each login
    /// sealed as a `login` record and each seed as an `otp` record naming its login's, each of a new id at version 1, written at `now`, and each
    /// password the file gives a held login that has none sealed as that login's next version, in the same step, so nothing of a login or a key
    /// leaves the core but sealed. Gives the records and the counts. `held` is every login the vault holds, in one call: a device whose vault
    /// is large holds them with [`Root::hold_logins`] a few at a time and imports with [`Root::import_held`].
    ///
    /// # Errors
    /// [`Code::Internal`] before the vault is added; [`import::import_logins`]'s; then [`Root::seal_vault`]'s. A held login's record that does
    /// not open, is not the account (an origin and a username) its entry names, or holds a password its entry says it does not (or the
    /// reverse) is no error: the login is left out and counted `held_unreadable`.
    pub fn import_logins(
        &self,
        chain: &Chain,
        file: &[u8],
        never_fill: &[&str],
        held: &[import::Held<'_>],
        now: u64,
        random: &mut dyn Random,
    ) -> Result<(Vec<SealedRecord>, import::Counts)> {
        Self::vault_ready(chain)?;
        let by = Holder { device: 0, chain };
        let mut stage = HeldLogins::begin(by, now);
        self.hold_logins(by, now, held, &mut stage)?;
        self.import_held(by, stage, file, never_fill, now, random)
    }

    /// Opens logins the vault holds and keeps them in `into` for an import to compare rows with, so a vault of any size reaches the core in
    /// calls of the size one call takes, and each login is opened once whatever the file holds. Each that brought its record is opened here,
    /// so a row is compared with it by value, and is the account the caller says by what is sealed in it (rule 194); its labels' `has_password`
    /// must be what the record holds. One that does not open, is another account than its entry names, or holds what its entry does not say
    /// is left out whole, counted `held_unreadable`, never compared with and never written to: a person's other logins are still imported.
    /// A login of several origins is several entries of one record, counted once, in this call or across calls.
    ///
    /// # Errors
    /// [`held::Held::add`]'s checks (as [`Root::hold_logins`]) of the call's `by` against the set, and its `now`.
    pub fn hold_logins(&self, by: Holder<'_>, now: u64, held: &[import::Held<'_>], into: &mut HeldLogins) -> Result<()> {
        let (chain, who) = (by.chain, HeldLogins::who(by));
        into.held.check(&who, now)?;
        for claim in held {
            let login = match claim.record {
                Some(record) => {
                    let Ok(login) = self.open_held(chain, claim, &record) else {
                        // A record left out takes memory too (its id, and a count), so it counts against the set's limits as an entry does.
                        if !into.left_out.contains(record.id) {
                            into.held.charge(&who, now, record.id.len().saturating_add(ENTRY_OVERHEAD))?;
                            into.left_out.insert(String::from(record.id));
                            into.unreadable = into.unreadable.saturating_add(1);
                        }
                        continue;
                    };
                    Some(login)
                }
                None => None,
            };
            // What an entry takes: its labels' text and its record, which the opened login is about the size of.
            let weight = claim
                .origin
                .len()
                .saturating_add(claim.username.len())
                .saturating_add(claim.record.map_or(0, |record| record.id.len().saturating_add(record.envelope.len())))
                .saturating_add(ENTRY_OVERHEAD);
            let entry = HeldLogin {
                origin: String::from(claim.origin),
                username: String::from(claim.username),
                has_password: claim.has_password,
                record: claim.record.map(|record| (String::from(record.id), record.version)),
                login,
            };
            into.held.add(&who, now, entry, weight)?;
        }
        Ok(())
    }

    /// [`Root::import_logins`] with the vault's logins already held by [`Root::hold_logins`]: the file read, each login and seed sealed, and each
    /// password the file gives a held login with none sealed as that login's next version. The set is **consumed**: it is the import's alone,
    /// dropped, and so wiped, when this returns or refuses, whatever came of it, so no retry compares with it again.
    ///
    /// # Errors
    /// As [`Root::import_logins`]; and, first, the set's own: [`Code::WrongAccount`] or [`Code::WrongContext`] for one `by` did not
    /// begin, [`Code::Expired`] for one past [`held::MAX_AGE_MS`] at `now`.
    pub fn import_held(
        &self,
        by: Holder<'_>,
        held: HeldLogins,
        file: &[u8],
        never_fill: &[&str],
        now: u64,
        random: &mut dyn Random,
    ) -> Result<(Vec<SealedRecord>, import::Counts)> {
        let chain = by.chain;
        let HeldLogins { held: set, unreadable, left_out: _ } = held;
        let entries = set.finish(&HeldLogins::who(by), now)?;
        Self::vault_ready(chain)?;
        let known: Vec<import::Held<'_>> = entries
            .iter()
            .map(|entry| import::Held {
                origin: &entry.origin,
                username: &entry.username,
                has_password: entry.has_password,
                // Only its id and version are read again: the record is what a password the file gives the login is written to.
                record: entry.record.as_ref().map(|(id, version)| vault_items::ServedLogin { id, version: *version, seen: None, envelope: &[] }),
                stored: entry.login.as_ref().map(|login| import::Stored {
                    password: login.password(),
                    note: login.item().get("note").and_then(Value::as_text),
                    title: login.item().get("title").and_then(Value::as_text),
                }),
            })
            .collect();
        let mut imported = import::import_logins(file, never_fill, &known)?;
        imported.counts.held_unreadable = unreadable;
        let mut records = Vec::with_capacity(imported.logins.len().saturating_add(imported.seeds.len()).saturating_add(imported.passwords.len()));
        let mut ids = Vec::with_capacity(imported.logins.len());
        for login in &imported.logins {
            let id = vault_items::new_id(random)?;
            let envelope = self.seal_vault(chain, &vault_items::Record { kind: "login", id: &id, version: 1 }, login, now, random)?;
            records.push(SealedRecord { kind: "login", id: id.clone(), version: 1, envelope });
            ids.push(id);
        }
        for seed in &imported.seeds {
            let login = ids.get(seed.login).ok_or(Code::Internal)?;
            let contents = seed.contents.clone().with("login", Value::text(login))?;
            let id = vault_items::new_id(random)?;
            let envelope = self.seal_vault(chain, &vault_items::Record { kind: otp::KIND, id: &id, version: 1 }, &contents, now, random)?;
            records.push(SealedRecord { kind: otp::KIND, id, version: 1, envelope });
        }
        for given in &imported.passwords {
            let (id, held_version) = known.get(given.held).and_then(|claim| claim.record).map(|record| (record.id, record.version)).ok_or(Code::Internal)?;
            let login = entries.get(given.held).and_then(|entry| entry.login.as_ref()).ok_or(Code::Internal)?;
            if login.password().is_some() {
                return Err(Code::Internal);
            }
            let mut contents = vault_items::contents(login.item()).with("password", Value::text(&given.password))?;
            if let (Some(note), None) = (&given.note, login.item().get("note")) {
                contents.insert("note", Value::text(note))?;
            }
            let version = held_version.checked_add(1).ok_or(Code::Internal)?;
            let envelope = self.seal_vault(chain, &vault_items::Record { kind: "login", id, version }, &contents, now, random)?;
            records.push(SealedRecord { kind: "login", id: String::from(id), version, envelope });
        }
        Ok((records, imported.counts))
    }

    /// A held login's record opened, as the account its entry names with the password its entry says.
    fn open_held(&self, chain: &Chain, claim: &import::Held<'_>, record: &vault_items::ServedLogin<'_>) -> Result<SavedLogin> {
        let login = SavedLogin::of(self.open_vault(chain, &record.place(), record.seen, record.envelope)?)?;
        if !login.is_account(claim.origin, claim.username) {
            return Err(Code::WrongItem);
        }
        if login.password().is_some() != claim.has_password {
            return Err(Code::Internal);
        }
        Ok(login)
    }

    /// Allows a login or seed on one more origin of its registrable domain, or on all of them, at the person's yes (rule 182): the record
    /// opened, checked and written again as its next version at `at`, sealed to the current `vault` epoch, in one step, so its password or
    /// secret never leaves the core. Gives the envelope and its version.
    ///
    /// # Errors
    /// [`Code::Internal`] before the vault is added; [`Code::InvalidObject`] for a kind other than `login` and `otp`; [`Root::open_vault`]'s;
    /// [`allow::widened`]'s; [`current_epoch`]'s for `vault`; then [`vault_items::seal`]'s.
    pub fn allow_origin(
        &self,
        chain: &Chain,
        served: &vault_items::ServedLogin<'_>,
        allowance: &allow::Allowance<'_>,
        random: &mut dyn Random,
    ) -> Result<(Vec<u8>, u64)> {
        Self::vault_ready(chain)?;
        let kind = allowance.kind;
        if !allow::ALLOWED_KINDS.contains(&kind) {
            return Err(Code::InvalidObject);
        }
        let item = self.open_vault(chain, &served.place_as(kind), served.seen, served.envelope)?;
        let at = i64::try_from(allowance.at).map_err(|_| Code::InvalidObject)?;
        let (encoded, version) = allow::widened(&item, allowance.origin, allowance.scope, at)?;
        drop(item);
        let entry = current_epoch(chain, vault_items::SCOPE, allowance.at)?;
        let secret = self.data_key()?.scope_secret(vault_items::SCOPE, entry.epoch)?;
        let recipient = Recipient::derive(entry.kem.into(), secret.expose())?;
        let place = vault_items::Record { kind, id: served.id, version };
        Ok((vault_items::seal(entry.kem.into(), &entry.pk, recipient.auth_key(), &place, &encoded, random)?, version))
    }

    /// Opens a version of a vault record the backend served for `place` (rule 123), with the secret of the `vault` epoch the chain's last head
    /// lists with the header's key id; `seen` is the highest version of the record the device met. Gives the item.
    ///
    /// # Errors
    /// The chain's vault security codes, and [`Code::Internal`] before the vault is added; rule 48's codes for the header;
    /// [`Code::WrongRecipient`] for an epoch the last head doesn't list; then [`vault_items::open`]'s.
    pub fn open_vault(&self, chain: &Chain, place: &vault_items::Record<'_>, seen: Option<u64>, envelope: &[u8]) -> Result<Map> {
        self.vault_opener(chain, envelope)?.open(place, seen, envelope)
    }

    /// The first half of [`Root::open_vault`]: the secret of the `vault` epoch `envelope` names, held to open it later without the ARK or the
    /// chain, as a card's send does once the device's other calls may run again.
    ///
    /// # Errors
    /// As [`Root::open_vault`], up to [`vault_items::open`]'s.
    pub fn vault_opener(&self, chain: &Chain, envelope: &[u8]) -> Result<VaultOpener> {
        vault_items::opener_with(chain, envelope, |scope, epoch| self.epoch_secret(chain, scope, epoch))
    }

    /// [`Root::open_vault`], giving the item's labels alone (rule 142): a login's password and note are wiped here and go no further.
    ///
    /// # Errors
    /// As [`Root::open_vault`].
    pub fn open_vault_labels(&self, chain: &Chain, place: &vault_items::Record<'_>, seen: Option<u64>, envelope: &[u8]) -> Result<Map> {
        vault_items::labels(self.open_vault(chain, place, seen, envelope)?)
    }

    /// [`Root::open_vault_labels`] with a login's allowance kept (rule 195), as a device of version 1.12 lists its vault.
    ///
    /// # Errors
    /// As [`Root::open_vault`].
    pub fn open_login_labels(&self, chain: &Chain, place: &vault_items::Record<'_>, seen: Option<u64>, envelope: &[u8]) -> Result<Map> {
        vault_items::labels_with_allowance(self.open_vault(chain, place, seen, envelope)?)
    }

    /// A saved login sealed for one fill straight from its record (rule 143): the request's fill key, field and `exp` checked first, then the
    /// login opened as [`Root::open_vault`] opens a record of the kind `login`, checked to name the request's origin, made into a fill and
    /// sealed to the key. Gives the seal alone; what it opened is wiped before it returns.
    ///
    /// # Errors
    /// [`Code::Internal`] before the vault is added; [`fill::check_target`]'s codes; [`Root::open_vault`]'s; [`fill::saved_fill`]'s; then
    /// [`fill::seal_saved`]'s.
    pub fn seal_vault_fill(&self, chain: &Chain, served: &vault_items::ServedLogin<'_>, target: &fill::Target<'_>, random: &mut dyn Random) -> Result<Vec<u8>> {
        Self::vault_ready(chain)?;
        let checked = fill::check_target(target)?;
        let login = SavedLogin::of(self.open_vault(chain, &served.place(), served.seen, served.envelope)?)?;
        let encoded = fill::saved_fill(&checked, target, &login)?;
        drop(login);
        fill::seal_saved(&checked, target, &encoded, random)
    }

    /// A saved login sealed for one fill with its allowance (rule 183): [`Root::seal_vault_fill`], but for the origin, which the login's
    /// `origins` or its allowance must take in (rule 181's `exact` or `site`).
    ///
    /// # Errors
    /// As [`Root::seal_vault_fill`], [`fill::allowed_fill`]'s in place of [`fill::saved_fill`]'s.
    pub fn seal_login_fill(&self, chain: &Chain, served: &vault_items::ServedLogin<'_>, target: &fill::Target<'_>, random: &mut dyn Random) -> Result<Vec<u8>> {
        Self::vault_ready(chain)?;
        let checked = fill::check_target(target)?;
        let login = SavedLogin::of(self.open_vault(chain, &served.place(), served.seen, served.envelope)?)?;
        let encoded = fill::allowed_fill(&checked, target, &login)?;
        drop(login);
        fill::seal_saved(&checked, target, &encoded, random)
    }

    /// A saved login's pod copy (rule 300), straight from its record: the record opened as [`Root::open_vault`] opens a record of the kind
    /// `login`, refused unless it says `own` in its `ext.fills`, made into a pod copy with the hosts of the person's own never-fill items `never`
    /// names, and sealed, authenticated, to the current `logins` epoch at the device's clock `at`, so the password never leaves the core. Gives the
    /// seal and the registrable domains the Durable Object files it under.
    ///
    /// # Errors
    /// [`Code::Internal`] before the vault is added; [`Root::open_vault`]'s; [`pod::make`]'s; [`current_epoch`]'s for `logins`; then
    /// [`pod::seal`]'s.
    pub fn seal_pod_login(
        &self,
        chain: &Chain,
        served: &vault_items::ServedLogin<'_>,
        never: &[&str],
        at: u64,
        random: &mut dyn Random,
    ) -> Result<(Vec<u8>, Vec<String>)> {
        Self::vault_ready(chain)?;
        let login = SavedLogin::of(self.open_vault(chain, &served.place(), served.seen, served.envelope)?)?;
        let made = pod::make(&login, never, at)?;
        drop(login);
        let entry = current_epoch(chain, pod::SCOPE, at)?;
        let secret = self.data_key()?.scope_secret(pod::SCOPE, entry.epoch)?;
        let recipient = Recipient::derive(entry.kem.into(), secret.expose())?;
        let sealed = pod::seal(entry.kem.into(), &entry.pk, recipient.auth_key(), served.id, served.version, &made.encoded, random)?;
        Ok((sealed, made.domains))
    }

    /// A pod copy your Sylo made adopted into the Vault (rule 362): the stored copy opened with the `logins` secret of the epoch its header
    /// names, requiring authentication and its record context, checked as [`pod::adopted`] says, and written as the vault record of a
    /// `login` at its item and version 1, `ext.fills` of `own` and `ext.made` of `pod`, sealed to the current `vault` epoch at the device's clock
    /// `now`. Gives the record's envelope alone: the password is wiped before this returns and reaches no caller.
    ///
    /// # Errors
    /// [`Code::Internal`] before the vault is added; [`Code::TooLarge`] for a seal over [`pod::SEAL_LIMIT`]; rule 48's codes for the header;
    /// [`Code::WrongRecipient`]; then rule 41, authentication required; then [`pod::adopted`]'s; then [`Root::seal_vault`]'s.
    pub fn adopt_pod_login(&self, chain: &Chain, stored: &pod::Stored<'_>, now: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
        Self::vault_ready(chain)?;
        if stored.sealed.len() > pod::SEAL_LIMIT {
            return Err(Code::TooLarge);
        }
        let header = Header::decode(stored.sealed)?;
        let secret = self.reader(chain, pod::SCOPE, &header)?;
        let opened = envelope::open(secret.expose(), header.kem.into(), &pod::context(stored.item, stored.version)?, Authentication::Required, stored.sealed)?;
        let contents = pod::adopted(chain.account(), stored, &opened.plaintext)?;
        drop(opened);
        self.seal_vault(chain, &vault_items::Record { kind: "login", id: stored.item, version: 1 }, &contents, now, random)
    }

    /// A seed's code sealed for one fill straight from its record (rule 178): the request's fill key and field checked first, then the seed
    /// opened as [`Root::open_vault`] opens a record of the kind `otp`, checked to take in the request's origin, its code worked out at the
    /// device's own clock `target.now`, made into a fill and sealed to the key. Gives the seal alone; the secret and the code are wiped first.
    ///
    /// # Errors
    /// [`Code::Internal`] before the vault is added; [`fill::check_code_target`]'s codes; [`Root::open_vault`]'s; [`fill::code_fill`]'s;
    /// then [`fill::seal_encoded`]'s.
    pub fn seal_otp_fill(
        &self,
        chain: &Chain,
        served: &vault_items::ServedLogin<'_>,
        target: &fill::CodeTarget<'_>,
        random: &mut dyn Random,
    ) -> Result<Vec<u8>> {
        Self::vault_ready(chain)?;
        let checked = fill::check_code_target(target)?;
        let seed = SavedSeed::of(self.open_vault(chain, &served.place_as(otp::KIND), served.seen, served.envelope)?)?;
        let encoded = fill::code_fill(&checked, target, &seed)?;
        drop(seed);
        fill::seal_encoded(&checked, target.fill, &encoded, random)
    }

    /// A seed's current code for the person's own screen (rule 229): the seed opened as [`Root::open_vault`] opens a record of the kind `otp`,
    /// its code worked out at the device's own clock `now` (rule 176), and given back with when its step ends and the seed's digits and step.
    /// The code is not sealed and goes nowhere but to the caller, who has made the biometric check; the secret is wiped first.
    ///
    /// # Errors
    /// [`Code::Internal`] before the vault is added; [`Root::open_vault`]'s; [`Code::InvalidObject`] for a `now` that isn't a time.
    pub fn show_otp_code(&self, chain: &Chain, served: &vault_items::ServedLogin<'_>, now: u64) -> Result<otp::ShownCode> {
        Self::vault_ready(chain)?;
        let seed = SavedSeed::of(self.open_vault(chain, &served.place_as(otp::KIND), served.seen, served.envelope)?)?;
        let shown = seed.shown(now)?;
        drop(seed);
        Ok(shown)
    }

    /// A head of the members given, signed with the identity key; the core checks it as rule 48 does. Which devices it must list is the
    /// device's to check before it asks. Members whose `scopes` list an epoch of `vault` must carry the vault's security version in `ext`
    /// (rule 141): signed, such a head would end the account's vault on every device, so a caller's mistake there fails here instead.
    ///
    /// # Errors
    /// [`Code::Internal`] for members [`vault_items::signable_head`] refuses; the codes rule 48 refuses the head with.
    pub fn sign_head(&self, members: &Map, random: &mut dyn Random) -> Result<Vec<u8>> {
        if !vault_items::signable_head(members) {
            return Err(Code::Internal);
        }
        // The core writes the server itself, over whatever the members said (rule 367).
        let members = crate::server::with_server(members, self.server())?;
        let identity = self.identity()?;
        sign_object_of(ObjectType::Bundle, &members, SigningKey::Ed25519(&identity), random)
    }

    /// A cancel statement signed with the identity key, which only a pin reset's cancel may be (rule 97).
    ///
    /// # Errors
    /// The codes rule 48 refuses the statement with.
    pub fn sign_cancel_with_identity(&self, members: &Map, random: &mut dyn Random) -> Result<Vec<u8>> {
        let identity = self.identity()?;
        sign_object_of(ObjectType::Cancel, members, SigningKey::Ed25519(&identity), random)
    }

    /// Intent keys (rule 74): the scope secrets an intent names, derived here, sealed to the activation key object `activation` with the
    /// context naming the intent.
    ///
    /// # Errors
    /// Rule 48's codes for the intent or the activation key; then as [`envelope::seal`].
    pub fn seal_intent_keys(&self, activation: &[u8], intent: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
        self.seal_intent_keys_to(ActivationTarget::Bytes(activation), intent, random)
    }

    /// Intent keys (rule 74) to `target`, with rules 367 and 369's checks in their order: on a marked root whose record wasn't sealed since,
    /// `record_unsealed`; on a marked root, an activation's bytes are `unproven_activation`; on a bound root, an intent of another account than the root's, or a root in no chain yet, is `wrong_account`;
    /// with a proven activation, one of another account than the intent's is `wrong_account`, and an intent whose `aud` names another
    /// activation is `wrong_audience`. An unbound root makes none of these checks, as before.
    ///
    /// # Errors
    /// Rule 48's codes for the intent, then for the activation key object; then as above; then as [`crate::envelope::seal`].
    pub fn seal_intent_keys_to(&self, target: ActivationTarget<'_>, intent: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
        let decoded = object::decode(ObjectType::Intent, intent)?;
        let body = Intent::from_decoded(&decoded)?;
        let activation = match target {
            ActivationTarget::Bytes(bytes) => bytes,
            ActivationTarget::Proven(proven) => proven.activation(),
        };
        let key = ActivationKey::from_decoded(&object::decode(ObjectType::ActivationKey, activation)?)?;
        if self.unsealed_mark() {
            return Err(Code::RecordUnsealed);
        }
        if matches!(target, ActivationTarget::Bytes(_)) && self.marked() {
            return Err(Code::UnprovenActivation);
        }
        if let Some(binding) = &self.binding
            && binding.account != Some(body.account)
        {
            return Err(Code::WrongAccount);
        }
        if let ActivationTarget::Proven(proven) = target {
            if *proven.account() != body.account {
                return Err(Code::WrongAccount);
            }
            if body.aud.is_some_and(|aud| aud != *proven.id()) {
                return Err(Code::WrongAudience);
            }
        }
        let data_key = self.data_key()?;
        let secrets = body.scopes.iter().map(|scope| data_key.scope_secret(&scope.scope, scope.epoch)).collect::<Result<Vec<_>>>()?;
        let keys: Vec<(ScopeEpoch, &Secret<32>)> = body.scopes.iter().cloned().zip(secrets.iter()).collect();
        seal_keys(&key.pk, &id_context("intent-keys", "intent", &decoded.id()?)?, &keys, random)
    }

    /// A scope wrap (rule 256) of one epoch of `scope` for the web entry `web` the chain's last head lists: the secret derived here and checked
    /// against that head's epoch entry, sealed to the entry's `recipient`, which comes from the head and never from the caller.
    ///
    /// # Errors
    /// [`Code::WrongDevice`] for a `web` that isn't a web entry of the last head; [`Code::ScopeNotGranted`] for a scope a web device may not hold;
    /// [`Code::KeyMismatch`] for an epoch the last head doesn't list or whose entry isn't this secret's; then as [`envelope::seal`].
    pub fn seal_scope_wrap(&self, chain: &Chain, web: &[u8; 16], scope: &str, epoch: u32, random: &mut dyn Random) -> Result<Vec<u8>> {
        let entry = chain.last().devices.iter().find(|device| device.id == *web).and_then(|device| device.web.as_ref()).ok_or(Code::WrongDevice)?;
        let recipient: [u8; 32] = entry.recipient.as_slice().try_into().map_err(|_| Code::Internal)?;
        if !crate::chain::WEB_SCOPES.contains(&scope) {
            return Err(Code::ScopeNotGranted);
        }
        let secret = self.epoch_secret(chain, scope, epoch).map_err(unreached)?;
        check_secret(chain.epoch_entry(scope, epoch).ok_or(Code::KeyMismatch)?, &secret)?;
        envelope::seal_scope_wrap(&secret, chain.account(), web, &recipient, scope, epoch, random)
    }

    /// The secret of an old epoch a rotation keeps (rule 340), for its link: derived from this ARK, or reached through the link of the
    /// rotation before for an epoch older still, and checked against the last head's entry where its KEM is one this version implements.
    ///
    /// # Errors
    /// [`Code::WrongRecipient`] for an epoch no link reaches; [`Code::KeyMismatch`] for a secret that isn't the entry's.
    pub(crate) fn kept_secret(&self, chain: &Chain, entry: &EpochEntry) -> Result<Secret<32>> {
        let secret = self.epoch_secret(chain, &entry.scope, entry.epoch)?;
        if entry.kem == KEM_X25519 {
            check_secret(entry, &secret)?;
        }
        Ok(secret)
    }

    /// The secret a device reads what is sealed to `entry`'s epoch with (rule 292): derived from this ARK, or reached through a rotation's link,
    /// and the entry's either way. An epoch whose key this ARK's own secret doesn't give is one the device holds no secret of.
    ///
    /// # Errors
    /// [`Code::WrongRecipient`] for such an epoch, or one no link reaches; [`Code::KeyMismatch`] for a link that opens to a secret that isn't
    /// the entry's.
    pub(crate) fn reading_secret(&self, chain: &Chain, entry: &EpochEntry) -> Result<Secret<32>> {
        let secret = self.epoch_secret(chain, &entry.scope, entry.epoch)?;
        let linked = chain.rotation_epoch(&entry.scope).is_some_and(|rotation| entry.epoch < rotation);
        match check_secret(entry, &secret) {
            Err(Code::KeyMismatch) if !linked => Err(Code::WrongRecipient),
            checked => checked.map(|()| secret),
        }
    }

    /// The secret of `scope`'s epoch `epoch`, derived here and checked against the chain's last head's entry: what a phone's notice keys hold
    /// ([`crate::notice_keys`]).
    ///
    /// # Errors
    /// [`Code::KeyMismatch`] for an epoch the last head doesn't list or whose entry isn't this secret's.
    pub(crate) fn checked_scope_secret(&self, chain: &Chain, scope: &str, epoch: u32) -> Result<Secret<32>> {
        let secret = self.epoch_secret(chain, scope, epoch).map_err(unreached)?;
        check_secret(chain.epoch_entry(scope, epoch).ok_or(Code::KeyMismatch)?, &secret)?;
        Ok(secret)
    }

    /// The scope epochs a home's release gives for an intent (key release spec, rule 62's step 8): each the intent names that the chain's last
    /// head still lists, its secret derived here and checked against that head's entry. Empty when every epoch was dropped, which the keeper
    /// answers as `nothing_released`.
    ///
    /// # Errors
    /// Rule 48's codes for the intent; [`Code::ScopeNotGranted`] for one that names `peers`, which no home's release carries (rule 344);
    /// [`Code::KeyMismatch`] for a secret that isn't the chain's entry: the ARK isn't this account's.
    pub fn home_release_scopes(&self, chain: &Chain, intent: &[u8]) -> Result<Vec<ScopeEpoch>> {
        let body = Intent::from_decoded(&object::decode(ObjectType::Intent, intent)?)?;
        // A home's release serves the intents a deposit would, and none of them names `peers` (rule 344): a home runtime holds that
        // secret as a cloud Sylo does, from the keys a device seals to it under a sub-intent.
        if body.scopes.iter().any(|scope| scope.scope == PEERS_SCOPE) {
            return Err(Code::ScopeNotGranted);
        }
        let data_key = self.data_key()?;
        let mut released = Vec::new();
        for scope in &body.scopes {
            if let Some(entry) = chain.epoch_entry(&scope.scope, scope.epoch) {
                check_secret(entry, &data_key.scope_secret(&scope.scope, scope.epoch)?)?;
                released.push(scope.clone());
            }
        }
        Ok(released)
    }

    /// A home's release (crypto objects spec, rule 280; key release spec, rule 63): the scope secrets of `scopes`, derived here and each
    /// checked against the chain's last head, sealed to the activation key object `activation` with the context naming the home receipt.
    ///
    /// # Errors
    /// Rule 48's codes for the activation key; [`Code::ScopeNotGranted`] for no scope epoch, or one of `peers` or `talk-box`;
    /// [`Code::KeyMismatch`] for one the last head doesn't list or whose secret isn't its entry; then as [`envelope::seal`].
    pub fn seal_home_release(
        &self,
        chain: &Chain,
        activation: &[u8],
        receipt: &[u8; HASH_LEN],
        scopes: &[ScopeEpoch],
        random: &mut dyn Random,
    ) -> Result<Vec<u8>> {
        let key = ActivationKey::from_decoded(&object::decode(ObjectType::ActivationKey, activation)?)?;
        // `talk-box` is for the person's full devices alone (rule 371): no intent names it, and no release holds it whatever the caller asks.
        if scopes.is_empty() || scopes.iter().any(|scope| scope.scope == PEERS_SCOPE || scope.scope == TALK_BOX) {
            return Err(Code::ScopeNotGranted);
        }
        let data_key = self.data_key()?;
        let secrets = scopes.iter().map(|scope| data_key.scope_secret(&scope.scope, scope.epoch)).collect::<Result<Vec<_>>>()?;
        for (scope, secret) in scopes.iter().zip(&secrets) {
            check_secret(chain.epoch_entry(&scope.scope, scope.epoch).ok_or(Code::KeyMismatch)?, secret)?;
        }
        let keys: Vec<(ScopeEpoch, &Secret<32>)> = scopes.iter().cloned().zip(secrets.iter()).collect();
        seal_keys(&key.pk, &id_context("release", "receipt", receipt)?, &keys, random)
    }

    /// The `core` secret behind an epoch some head of the chain listed with the header's key id and KEM, a dropped one included: for an
    /// Unlock Log entry only (backend API spec, rules 32 and 67).
    fn log_reader(&self, chain: &Chain, header: &Header) -> Result<Secret<32>> {
        for entry in chain.core_epochs().filter(|entry| entry.kem == header.kem && entry.kem == KEM_X25519) {
            if hash::key_id(hash::KeyAlg::Kem(entry.kem), &entry.pk)? == header.kid {
                // An epoch older than a rotation is reached through the rotation head's link, or not at all (rule 339).
                return self.epoch_secret(chain, "core", entry.epoch);
            }
        }
        Err(Code::WrongRecipient)
    }

    /// The scope secret behind an epoch the chain's last head lists for `scope` with the header's key id and KEM (backend API spec, rule 32).
    fn reader(&self, chain: &Chain, scope: &str, header: &Header) -> Result<Secret<32>> {
        for entry in chain.last().scopes.iter().filter(|entry| entry.scope == scope && entry.kem == header.kem && entry.kem == KEM_X25519) {
            if hash::key_id(hash::KeyAlg::Kem(entry.kem), &entry.pk)? == header.kid {
                return self.epoch_secret(chain, scope, entry.epoch);
            }
        }
        Err(Code::WrongRecipient)
    }

    /// Whether a device reads an envelope of context `ctx` without requiring authentication: only an Unlock Log entry, the one unauthenticated
    /// envelope a device reads (backend API spec, rule 34).
    pub fn reads_unauthenticated(ctx: &Map) -> bool {
        ctx.get("use").and_then(Value::as_text) == Some("unlock-log")
    }

    /// Opens an envelope of `scope` as a device reads one in use: with the secret of the epoch the chain's last head lists with the header's
    /// key id (backend API spec, rule 32), the context the device expects, requiring authentication, or not for an Unlock Log entry.
    ///
    /// # Errors
    /// [`Code::Internal`] for an unauthenticated read of anything but a log entry ([`Root::reads_unauthenticated`]), and for a name with
    /// calls of its own (`own_calls_only`); rule 48's codes;
    /// [`Code::WrongRecipient`]; then the crypto objects spec's rule 41.
    pub fn open(&self, chain: &Chain, scope: &str, ctx: &Map, envelope: &[u8], authentication: Authentication) -> Result<Opened> {
        if (authentication == Authentication::Optional && !Self::reads_unauthenticated(ctx)) || own_calls_only(scope) {
            return Err(Code::Internal);
        }
        let header = Header::decode(envelope)?;
        let secret = match self.reader(chain, scope, &header) {
            // An Unlock Log entry is never re-wrapped, so it opens under a `core` epoch since dropped too (backend API spec, rule 67).
            Err(Code::WrongRecipient) if scope == "core" && Self::reads_unauthenticated(ctx) => self.log_reader(chain, &header)?,
            found => found?,
        };
        envelope::open(secret.expose(), header.kem.into(), ctx, authentication, envelope)
    }

    /// Opens a recording part of the call `call` sealed to `scope` (rule 173), as a device plays a call back: with the secret of the epoch
    /// the chain's last head lists for `scope` with the key id the part's header names.
    ///
    /// # Errors
    /// [`Code::Internal`] for a name with calls of its own (`own_calls_only`); rule 173's steps 1 and 2; [`Code::WrongRecipient`] for a
    /// key id no listed epoch of `scope` has; [`Code::InvalidObject`] for a call that isn't id text; then the rest of rule 173.
    pub fn open_part(&self, chain: &Chain, scope: &str, call: &str, part: &[u8]) -> Result<recording::OpenedPart> {
        if own_calls_only(scope) {
            return Err(Code::Internal);
        }
        let (kem, kid) = recording::recipient_of(part)?;
        for entry in chain.last().scopes.iter().filter(|entry| entry.scope == scope && entry.kem == kem && entry.kem == KEM_X25519) {
            if hash::key_id(hash::KeyAlg::Kem(entry.kem), &entry.pk)? == kid {
                let secret = self.epoch_secret(chain, scope, entry.epoch)?;
                return recording::open_part(secret.expose(), kem.into(), &recording::context(call)?, part);
            }
        }
        Err(Code::WrongRecipient)
    }

    /// New recovery words and the ARK wrap they open (rules 30 and 89): fresh entropy, shown once as 24 words, and the ARK sealed,
    /// authenticated, to the recovery recipient with the context naming the chain's account. The words are a secret: show them, then drop them.
    ///
    /// # Errors
    /// [`Code::Internal`] if `random` fails.
    pub fn recovery(&self, chain: &Chain, random: &mut dyn Random) -> Result<(Zeroizing<String>, Vec<u8>)> {
        let mut entropy = Secret::<32>::zeroed();
        random.fill(entropy.expose_mut())?;
        let words = bip39::words(entropy.expose())?;
        let wrap = self.wrap_for(chain.account(), entropy.expose(), random)?;
        Ok((words, wrap))
    }

    /// The ARK's wrap for the recovery words whose entropy is `entropy` (rule 89): the ARK sealed, authenticated, to the recovery recipient
    /// with the context naming `account`.
    ///
    /// # Errors
    /// [`Code::Internal`] for an entropy that isn't 32 bytes, or if `random` fails.
    pub(crate) fn wrap_for(&self, account: &[u8; HASH_LEN], entropy: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
        let recipient = Recipient::derive(KEM_X25519.into(), recovery_secret(entropy)?.expose())?;
        let ark = Map::new().with("v", Value::Int(1))?.with("type", Value::text("ark"))?.with("ark", Value::bytes(self.ark.expose()))?;
        let plaintext = Zeroizing::new(cbor::encode(&Value::Map(ark))?);
        let ctx = Map::new().with("use", Value::text("ark-wrap"))?.with("account", Value::bytes(account))?.with("method", Value::text("recovery"))?;
        envelope::seal(KEM_X25519.into(), recipient.public(), &ctx, &plaintext, Some(recipient.auth_key()), random)
    }

    /// A deposit (rule 83): the scope secrets a routine, task or renewal intent names, derived here, sealed to the key-release Worker's
    /// recipient `keyrelease_pk` (from the device's build) with the context naming the intent.
    ///
    /// # Errors
    /// Rule 48's codes for the intent; [`Code::ScopeNotGranted`] for an intent that names `peers`, whose secrets no deposit holds (rule
    /// 344); then as [`envelope::seal`].
    pub fn deposit(&self, keyrelease_pk: &[u8], intent: &[u8], random: &mut dyn Random) -> Result<Vec<u8>> {
        let decoded = object::decode(ObjectType::Intent, intent)?;
        let body = Intent::from_decoded(&decoded)?;
        // No intent a deposit is made for decodes with `peers`; a sub-intent does, and names no deposit. Refused here whatever its kind.
        if body.scopes.iter().any(|scope| scope.scope == PEERS_SCOPE) {
            return Err(Code::ScopeNotGranted);
        }
        let data_key = self.data_key()?;
        let secrets = body.scopes.iter().map(|scope| data_key.scope_secret(&scope.scope, scope.epoch)).collect::<Result<Vec<_>>>()?;
        let keys: Vec<(ScopeEpoch, &Secret<32>)> = body.scopes.iter().cloned().zip(secrets.iter()).collect();
        seal_keys(keyrelease_pk, &id_context("deposit", "intent", &decoded.id()?)?, &keys, random)
    }

    /// The `intent` entry a device writes to the Unlock Log for an intent it signed (backend API spec, rules 67 and 75 to 76): sealed,
    /// authenticated, to the current `core` epoch, carrying the device's signed log pin when it has one.
    ///
    /// # Errors
    /// As [`current_epoch`] for `core`; then as [`envelope::seal`].
    pub fn log_entry(&self, chain: &Chain, intent: &[u8], at: u64, now: u64, carried: Option<&CarriedPin>, random: &mut dyn Random) -> Result<Vec<u8>> {
        let body = Zeroizing::new(unlock_log::entry_body(&Event::Intent { intent: intent.to_vec() }, at, carried, random)?);
        self.seal(chain, "core", &unlock_log::log_context(chain.account())?, &body, now, random)
    }

    /// Seals `plaintext` authenticated to the scope's current epoch, as a device writes a record or blob.
    ///
    /// # Errors
    /// [`Code::Internal`] for a name with calls of its own (`own_calls_only`); as [`current_epoch`], then as [`envelope::seal`].
    pub fn seal(&self, chain: &Chain, scope: &str, ctx: &Map, plaintext: &[u8], now: u64, random: &mut dyn Random) -> Result<Vec<u8>> {
        if own_calls_only(scope) {
            return Err(Code::Internal);
        }
        let entry = current_epoch(chain, scope, now)?;
        let secret = self.data_key()?.scope_secret(scope, entry.epoch)?;
        let recipient = Recipient::derive(entry.kem.into(), secret.expose())?;
        envelope::seal(entry.kem.into(), &entry.pk, ctx, plaintext, Some(recipient.auth_key()), random)
    }
}

/// Whether a name's epochs open and seal through their own calls alone, so the general ones refuse it: `logins`, whose copies only
/// `seal_pod_login` makes and only `seal_pod_fill` opens (rules 300 and 301); `peers`, to which nothing is stored sealed and whose
/// recipient's authentication key is never used (rules 344 and 345); and `talk-box`, which holds a talk record's box and nothing else (rule
/// 371), made and opened in [`crate::talk`].
pub(crate) fn own_calls_only(scope: &str) -> bool {
    scope == pod::SCOPE || scope == PEERS_SCOPE || scope == TALK_BOX
}

/// An older epoch no link reaches has no secret this ARK gives: for a caller that checks a secret against its entry, a mismatch. Any
/// other failure stays what it was.
fn unreached(code: Code) -> Code {
    if code == Code::WrongRecipient { Code::KeyMismatch } else { code }
}

/// The key id of an ES256 public key (rule 12).
///
/// # Errors
/// [`Code::Internal`] only if the encoder fails.
pub fn es256_kid(public: &[u8]) -> Result<[u8; HASH_LEN]> {
    hash::key_id(hash::KeyAlg::Named("es256"), public)
}

/// Whether a derived scope secret is the one a head's epoch entry lists: an X25519 entry whose public key is the secret's recipient's.
fn check_secret(entry: &EpochEntry, secret: &Secret<32>) -> Result<()> {
    if entry.kem != KEM_X25519 {
        return Err(Code::KeyMismatch);
    }
    let recipient = Recipient::derive(KEM_X25519.into(), secret.expose())?;
    if *recipient.kid() == hash::key_id(hash::KeyAlg::Kem(entry.kem), &entry.pk)? { Ok(()) } else { Err(Code::KeyMismatch) }
}
