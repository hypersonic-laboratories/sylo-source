//! The key-release Worker's crypto (crypto objects spec, rules 81 to 87): its keys from a master secret (key release spec, rule 2), checking
//! deposits as they arrive, redeeming them under intents that still verify against the newest chain, and releasing the epochs that chain
//! still lists to the activation the person's Durable Object presents, with a signed receipt. When a deposit may be redeemed is the key
//! release spec's; this holds only what each object says.

use alloc::vec::Vec;

use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;

use crate::cbor::{Map, Value};
use crate::chain::Chain;
use crate::check::ScopeEpoch;
use crate::ed25519::{self, Seed};
use crate::error::{Code, Result};
use crate::hash::{self, HASH_LEN, KeyAlg, Tag};
use crate::kem::{self, KEM_X25519, Recipient};
use crate::lock::{self as lock_core, PASSWORD_REQUEST_LEN};
use crate::make::{id_context, seal_keys, sign_object_of};
use crate::object::{self, ActivationKey, CancelTarget, ObjectType, ScopeKey};
use crate::random::Random;
use crate::secret::Secret;
use crate::sign::SigningKey;
use crate::verify::{self, Taken, VerifiedIntent};

/// What a deposit is checked under (rule 83): the chain the Worker fetched for this request (the newest the backend holds, at a
/// redemption), the intent and a renewal's parent, the Worker's cancel records, its clock, and the deposit.
#[derive(Debug, Clone, Copy)]
pub struct Redemption<'a> {
    /// The chain.
    pub chain: &'a Chain,
    /// The routine, task or renewal intent the deposit was made under.
    pub intent: &'a [u8],
    /// For a renewal, the intent it renews.
    pub parent: Option<&'a [u8]>,
    /// The Worker's cancel records.
    pub cancelled: &'a [CancelTarget],
    /// The Worker's clock.
    pub now: u64,
    /// The deposit.
    pub deposit: &'a [u8],
}

/// The key-release Worker's keys (rule 82): a signing key for receipts and a recipient for deposits. It holds no deposit's keys between
/// calls: each release redeems the deposit again, in the same call, and keeps nothing.
#[derive(Debug)]
pub struct KeyRelease {
    signing: Seed,
    recipient_secret: Secret<32>,
    recipient: Recipient,
    /// The keys of the Locked folder's password (key release spec, rule 73): only a generation made from its master secret has them.
    lock: Option<LockKeys>,
}

/// What a password request asks for once opened: `h`, and the one-time public key the answer is sealed to.
#[derive(Debug)]
pub struct PasswordAsk {
    /// The Argon2id hash the device made from the password.
    pub h: Secret<32>,
    /// The device's one-time public key.
    pub reply: [u8; 32],
    /// The time the device made the request at, in milliseconds: a request is fresh for a few minutes, so one captured from a right try can't be sent again.
    pub at: u64,
}

/// The Worker's keys for the Locked folder's password (key release spec, rules 73 and 74): a recipient the devices seal requests to, and a key the
/// answers are made with. Both come from the master secret and go nowhere else.
#[derive(Debug)]
pub struct LockKeys {
    recipient: Recipient,
    pw_key: Secret<32>,
}

impl LockKeys {
    fn from_master(master: &[u8]) -> Result<Self> {
        let recipient = hash::hkdf(master, &hash::tagged(Tag::KeyReleaseLock, &[])?)?;
        let pw_key = hash::hkdf(master, &hash::tagged(Tag::KeyReleaseLockPw, &[])?)?;
        Ok(Self { recipient: Recipient::derive(KEM_X25519.into(), recipient.expose())?, pw_key })
    }

    /// The public key requests are sealed to, which builds carry beside the release key (rule 73).
    pub fn public(&self) -> [u8; 32] {
        *self.recipient.public()
    }

    /// Opens a request (rule 74): `h` and the one-time key, from a request sealed for this account's lock and key id.
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for ids of the wrong form or a request that isn't [`PASSWORD_REQUEST_LEN`] bytes; [`Code::OpenFailed`] for one sealed for
    /// another account, lock or key id or to another key, or changed.
    pub fn open_request(&self, account: &[u8], lock: &[u8], kid: &[u8], request: &[u8]) -> Result<PasswordAsk> {
        let info = lock_core::request_info(account, lock, kid)?;
        if request.len() != PASSWORD_REQUEST_LEN {
            return Err(Code::InvalidObject);
        }
        let (enc, sealed) = request.split_at_checked(32).ok_or(Code::Internal)?;
        let opened = kem::open(&self.recipient, enc, &info, sealed, None)?;
        let (h, rest) = opened.split_at_checked(32).ok_or(Code::OpenFailed)?;
        let (reply, at) = rest.split_at_checked(32).ok_or(Code::OpenFailed)?;
        Ok(PasswordAsk {
            h: Secret::copy_from(h).map_err(|_| Code::OpenFailed)?,
            reply: reply.try_into().map_err(|_| Code::OpenFailed)?,
            at: u64::from_be_bytes(at.try_into().map_err(|_| Code::OpenFailed)?),
        })
    }

    /// `t = HMAC-SHA-256(pw_key, T("sylo/v1/lock-pw", account, lock, kid, h))` (rule 74): what only this Worker can compute for a password's `h`.
    ///
    /// # Errors
    /// [`Code::InvalidObject`] for ids of the wrong form; [`Code::InvalidKey`] for an `h` that isn't 32 bytes.
    pub fn answer_for(&self, account: &[u8], lock: &[u8], kid: &[u8], h: &[u8]) -> Result<Secret<32>> {
        if h.len() != 32 {
            return Err(Code::InvalidKey);
        }
        lock_core::request_info(account, lock, kid)?;
        let message = hash::tagged(Tag::LockPw, &[Value::bytes(account), Value::bytes(lock), Value::bytes(kid), Value::bytes(h)])?;
        let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(self.pw_key.expose()).map_err(|_| Code::Internal)?;
        mac.update(&message);
        Secret::copy_from(&mac.finalize().into_bytes())
    }
}

/// What a receipt says beyond what the deposit fixes (rule 85).
#[derive(Debug, Clone)]
pub struct ReceiptFields<'a> {
    /// The receipt's place in the account's chain of receipts, from 1.
    pub seq: u64,
    /// The id of the receipt before it; `None` exactly when `seq` is 1.
    pub prev: Option<&'a [u8; HASH_LEN]>,
    /// The scope epochs released: some or all of the deposit's, never `vault`.
    pub scopes: &'a [ScopeEpoch],
    /// The occurrence it releases for.
    pub due: u64,
}

/// The length of a generation's master secret (key release spec, rule 2).
pub const MASTER_LEN: usize = 32;

/// The public keys of one generation, as the key set builds carry lists them (key release spec, rule 4), with their key ids.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublicKeys {
    /// The signing key's public key, which receipts are checked with.
    pub sign: [u8; ed25519::KEY_LEN],
    /// `kid("ed25519", sign)`: what a receipt's `by` names.
    pub sign_kid: [u8; HASH_LEN],
    /// The recipient's public key, with KEM 32, which deposits are sealed to.
    pub recipient: [u8; 32],
    /// `kid(32, recipient)`: what a deposit's header names.
    pub recipient_kid: [u8; HASH_LEN],
}

impl KeyRelease {
    /// One generation's keys from its master secret `m` (key release spec, rule 2): the Ed25519 key whose private key is
    /// `HKDF(m, T("sylo/v1/keyrelease-sign"))`, and the recipient whose secret is `HKDF(m, T("sylo/v1/keyrelease-recipient"))`, KEM 32.
    /// The master secret reaches nothing else, and nothing here keeps it.
    ///
    /// # Errors
    /// [`Code::Internal`] if `master` isn't 32 bytes.
    pub fn from_master(master: &[u8]) -> Result<Self> {
        if master.len() != MASTER_LEN {
            return Err(Code::Internal);
        }
        let signing = hash::hkdf(master, &hash::tagged(Tag::KeyReleaseSign, &[])?)?;
        let recipient = hash::hkdf(master, &hash::tagged(Tag::KeyReleaseRecipient, &[])?)?;
        let mut worker = Self::from_secrets(signing.expose(), recipient.expose())?;
        worker.lock = Some(LockKeys::from_master(master)?);
        Ok(worker)
    }

    /// A new generation: a master secret from the platform's generator, and its keys. The secret goes once to the Worker's secret store.
    ///
    /// # Errors
    /// [`Code::Internal`] if the generator fails.
    pub fn create(random: &mut dyn Random) -> Result<(Secret<MASTER_LEN>, Self)> {
        let mut master = Secret::<MASTER_LEN>::zeroed();
        random.fill(master.expose_mut())?;
        let worker = Self::from_master(master.expose())?;
        Ok((master, worker))
    }

    /// The Worker's keys from their secrets: an Ed25519 seed and a recipient secret, as [`KeyRelease::from_master`] derives them.
    ///
    /// # Errors
    /// [`Code::Internal`] if either isn't 32 bytes.
    pub fn from_secrets(signing: &[u8], recipient: &[u8]) -> Result<Self> {
        let recipient_secret = Secret::copy_from(recipient)?;
        let derived = Recipient::derive(KEM_X25519.into(), recipient_secret.expose())?;
        Ok(Self { signing: Seed::from_bytes(signing)?, recipient_secret, recipient: derived, lock: None })
    }

    /// The Worker's password keys (rule 73): none for a generation that was not made from a master secret.
    ///
    /// # Errors
    /// [`Code::Internal`] for such a generation.
    pub fn lock_keys(&self) -> Result<&LockKeys> {
        self.lock.as_ref().ok_or(Code::Internal)
    }

    /// The public keys the builds of devices and the Durable Object carry: the signing key and the recipient's.
    ///
    /// # Errors
    /// [`Code::Internal`] only if the library fails.
    pub fn public_keys(&self) -> Result<([u8; ed25519::KEY_LEN], [u8; 32])> {
        Ok((self.signing.public()?, *self.recipient.public()))
    }

    /// The public keys with their key ids (key release spec, operation `derive_keyrelease`).
    ///
    /// # Errors
    /// [`Code::Internal`] only if the library fails.
    pub fn generation(&self) -> Result<PublicKeys> {
        let sign = self.signing.public()?;
        Ok(PublicKeys {
            sign,
            sign_kid: hash::key_id(KeyAlg::Named("ed25519"), &sign)?,
            recipient: *self.recipient.public(),
            recipient_kid: *self.recipient.kid(),
        })
    }

    /// Checks a deposit as it arrives (rule 83): the intent verified in the background role, with its parent, the Worker's cancel records and
    /// the device whose request proof the deposit came with (rule 250), then the envelope, then every key against the chain's last head.
    /// Gives the intent, the deposit's id and its scope epochs; holds nothing.
    ///
    /// # Errors
    /// The codes of rules 70, 41 and 83, in that order.
    pub fn open_deposit(&self, redemption: &Redemption<'_>, taken: Taken) -> Result<(VerifiedIntent, [u8; HASH_LEN], Vec<ScopeEpoch>)> {
        let Redemption { chain, intent, parent, cancelled, now, deposit } = *redemption;
        let (verified, keys) = verify::open_deposit(chain, intent, parent, cancelled, now, self.recipient_secret.expose(), deposit, taken)?;
        Ok((verified, hash::object_id(deposit)?, keys.iter().map(|key| key.scope.clone()).collect()))
    }

    fn redeemed(&self, redemption: &Redemption<'_>) -> Result<(VerifiedIntent, Vec<ScopeKey>)> {
        let Redemption { chain, intent, parent, cancelled, now, deposit } = *redemption;
        verify::redeem_deposit(chain, intent, parent, cancelled, now, self.recipient_secret.expose(), deposit)
    }

    /// Redeems a deposit (rule 83) as [`verify::redeem_deposit`] does: the scope epochs a release under the same redemption may carry, the
    /// ones the chain's last head still lists. Holds nothing; [`KeyRelease::release`] redeems again itself.
    ///
    /// # Errors
    /// As [`verify::redeem_deposit`].
    pub fn redeem(&self, redemption: &Redemption<'_>) -> Result<(VerifiedIntent, [u8; HASH_LEN], Vec<ScopeEpoch>)> {
        let (verified, keys) = self.redeemed(redemption)?;
        Ok((verified, hash::object_id(redemption.deposit)?, keys.iter().map(|key| key.scope.clone()).collect()))
    }

    /// Redeems a deposit and releases, in one step (rules 83 to 85), to the activation whose key object is `activation`: the redemption's
    /// checks against its chain first, then the receipt naming the requested scope epochs, signed, and the release, sealed to the activation
    /// with the context naming the receipt. Keeps nothing, so no earlier redemption, failed or not, has any say in what is released: only
    /// the epochs this redemption gives can be, and the receipt's account is the chain's, which is the intent's.
    ///
    /// # Errors
    /// As [`verify::redeem_deposit`]; [`Code::WrongAccount`] for an intent of another account than the chain's; [`Code::ScopeNotGranted`]
    /// for no scope epoch at all, or one the redemption doesn't give; rule 48's codes for the activation key and the receipt.
    pub fn release(&self, redemption: &Redemption<'_>, activation: &[u8], fields: &ReceiptFields<'_>, random: &mut dyn Random) -> Result<(Vec<u8>, Vec<u8>)> {
        let (verified, keys) = self.redeemed(redemption)?;
        let account = redemption.chain.account();
        // Defence in depth: rule 70's step 2 in the redemption already refused an intent of another account than the chain's, so this never
        // fires; it keeps the receipt's account bound to the intent's should that check ever move.
        if *account != verified.body.account {
            return Err(Code::WrongAccount);
        }
        // With no epoch left to release, nothing is released (rule 83): no receipt names none.
        if fields.scopes.is_empty() {
            return Err(Code::ScopeNotGranted);
        }
        let key = ActivationKey::from_decoded(&object::decode(ObjectType::ActivationKey, activation)?)?;
        let keys: Vec<(ScopeEpoch, &Secret<32>)> = fields
            .scopes
            .iter()
            .map(|scope| keys.iter().find(|key| key.scope == *scope).map(|key| (key.scope.clone(), &key.secret)).ok_or(Code::ScopeNotGranted))
            .collect::<Result<_>>()?;
        let deposit = hash::object_id(redemption.deposit)?;
        let int = |value: u64| i64::try_from(value).map(Value::Int).map_err(|_| Code::InvalidObject);
        let scopes = fields.scopes.iter().map(ScopeEpoch::to_value).collect::<Result<Vec<_>>>()?;
        let mut members = Map::new()
            .with("account", Value::bytes(account))?
            .with("seq", int(fields.seq)?)?
            .with("intent", Value::bytes(&verified.id))?
            .with("deposit", Value::bytes(&deposit))?
            .with("aud", Value::bytes(&hash::object_id(activation)?))?
            .with("scopes", Value::Array(scopes))?
            .with("due", int(fields.due)?)?
            // Rule 85's `at`: when the redemption at this request checked the intent, the one clock the release has.
            .with("at", int(redemption.now)?)?;
        if let Some(prev) = fields.prev {
            members.insert("prev", Value::bytes(prev))?;
        }
        let receipt = sign_object_of(ObjectType::Receipt, &members, SigningKey::Ed25519(&self.signing), random)?;
        let receipt_id = object::decode(ObjectType::Receipt, &receipt)?.id()?;
        let release = seal_keys(&key.pk, &id_context("release", "receipt", &receipt_id)?, &keys, random)?;
        Ok((receipt, release))
    }
}
