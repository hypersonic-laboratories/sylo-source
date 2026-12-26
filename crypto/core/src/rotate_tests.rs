//! Rotating the root key beyond its vectors (crypto objects spec, rules 330 to 343): what the rotating device makes (rule 340), signed outside
//! the core by a platform's `biometric` key or inside it by the words, and what a device reads and writes after it.

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use p256::ecdsa::SigningKey;
use p256::ecdsa::signature::hazmat::PrehashSigner as _;

use crate::bip39;
use crate::cbor::{Map, Value};
use crate::chain::{Chain, Verifier};
use crate::check::ScopeEpoch;
use crate::envelope::Authentication;
use crate::error::Code;
use crate::hash::sha256;
use crate::kem::{KEM_X25519, Recipient};
use crate::keyring::current_epoch;
use crate::keys::recovery_signing;
use crate::object::{EpochEntry, ObjectType, Role};
use crate::platform::{PlatformDevice, PlatformKey, Prepared, RotatedDevice};
use crate::random::Random;
use crate::root::{EpochPlan, Root};
use crate::rotate::{self, AT_FORWARD, Authority, HeadKind, KEPT_AHEAD, Plan, Words};
use crate::test_support::{Counter, T0, plans};

/// A device and the keys its platform holds for it.
struct Phone {
    device: PlatformDevice,
    keys: Vec<(Role, SigningKey)>,
}

fn platform_keys(roles: &[Role], random: &mut dyn Random) -> Vec<(Role, SigningKey)> {
    roles
        .iter()
        .map(|role| {
            let mut bytes = [0u8; 32];
            random.fill(&mut bytes).unwrap();
            (*role, SigningKey::from_slice(&bytes).unwrap())
        })
        .collect()
}

fn public(keys: &[(Role, SigningKey)]) -> Vec<PlatformKey> {
    keys.iter().map(|(role, key)| PlatformKey { role: *role, public: key.verifying_key().to_sec1_point(false).as_bytes().try_into().unwrap() }).collect()
}

/// One DER INTEGER of a big-endian number, minimal and positive, as hardware writes a signature's halves.
fn der_integer(value: &[u8]) -> Vec<u8> {
    let start = value.iter().position(|byte| *byte != 0).unwrap_or(value.len().saturating_sub(1));
    let mut digits = value[start..].to_vec();
    if digits[0] & 0x80 != 0 {
        digits.insert(0, 0);
    }
    let mut out = vec![0x02, u8::try_from(digits.len()).unwrap()];
    out.extend(digits);
    out
}

const PHONE: [Role; 3] = [Role::Background, Role::Biometric, Role::Passcode];

impl Phone {
    /// A phone with a new account, and its genesis.
    fn new(random: &mut dyn Random) -> (Self, Vec<Vec<u8>>) {
        let keys = platform_keys(&PHONE, random);
        let device = PlatformDevice::generate(public(&keys), random).unwrap();
        let genesis = device.genesis(T0, &plans(), random).unwrap();
        (Self { device, keys }, vec![genesis])
    }

    /// What the platform's `role` key signs for `prepared`, as DER.
    fn der(&self, role: Role, prepared: &Prepared) -> Vec<u8> {
        let key = &self.keys.iter().find(|(held, _)| *held == role).unwrap().1;
        let signature: p256::ecdsa::Signature = key.sign_prehash(&sha256(&prepared.message)).unwrap();
        let bytes = signature.to_bytes();
        let body = [der_integer(&bytes[..32]), der_integer(&bytes[32..])].concat();
        [vec![0x30, u8::try_from(body.len()).unwrap()], body].concat()
    }

    /// A trust statement by this phone's `biometric` key on the head whose digest is given.
    fn trust(&self, digest: &[u8; 32], at: u64) -> Vec<u8> {
        let prepared = self.device.prepare(ObjectType::Trust, &rotate::statement_members(digest, at).unwrap(), Role::Biometric).unwrap();
        self.device.finish(ObjectType::Trust, Role::Biometric, &prepared.body, &self.der(Role::Biometric, &prepared)).unwrap()
    }

    /// A rotation from this phone, through `begin_rotation`, the platform's signature where its `biometric` key is the authority, and
    /// `finish_rotation`.
    fn rotate(&self, chain: &Chain, plan: &Plan<'_>, random: &mut dyn Random) -> Result<RotatedDevice, Code> {
        let pending = self.device.begin_rotation(chain, plan, random)?;
        let prepared = self.device.prepare_rotation(&pending)?;
        let der = prepared.as_ref().map(|prepared| self.der(Role::Biometric, prepared));
        let signed = prepared.as_ref().zip(der.as_ref()).map(|(prepared, der)| (prepared.body.as_slice(), der.as_slice()));
        self.device.finish_rotation(pending, chain, signed, random)
    }

    /// The phone after a rotation it made: the same keys, the device the rotation left.
    fn after(self, rotated: RotatedDevice) -> Self {
        Self { device: rotated.device, keys: self.keys }
    }
}

fn verified(heads: &[Vec<u8>]) -> Chain {
    Chain::verify(heads, Verifier::Production, None).unwrap()
}

fn plan(now: u64, authority: Authority, words: Words<'_>) -> Plan<'_> {
    Plan { now, authority, words, drop_scopes: &[], drop_epochs: &[], talk: false }
}

fn record() -> Map {
    Map::new()
        .with("use", Value::text("record"))
        .unwrap()
        .with("scope", Value::text("core"))
        .unwrap()
        .with("kind", Value::text("note"))
        .unwrap()
        .with("id", Value::text("n_1"))
        .unwrap()
        .with("version", Value::Int(1))
        .unwrap()
}

/// The head after `heads` that commits the words of `entropy` and names their wrap, under the phone's `biometric` key and the new key's own
/// statement (rules 330 and 334), as a device that updates to this change makes it.
fn commit_words(phone: &Phone, heads: &mut Vec<Vec<u8>>, entropy: &[u8; 32], at: u64, random: &mut dyn Random) -> Vec<u8> {
    let chain = verified(heads);
    let wrap = phone.device.root().wrap_for(chain.account(), entropy, random).unwrap();
    let recovery = recovery_signing(entropy).unwrap().public().unwrap();
    let signers = [phone.device.kid(Role::Biometric).unwrap(), rotate::recovery_kid(&recovery).unwrap()];
    let ext = Map::new()
        .with(rotate::RECOVERY, Value::bytes(&recovery))
        .unwrap()
        .with(rotate::SIGNERS, Value::Array(signers.iter().map(|kid| Value::bytes(kid)).collect()))
        .unwrap();
    let last = chain.last();
    let mut members = chain.next_members(&last.devices, &last.scopes, ext.clone(), at).unwrap().without(&["wrap", "ext"]);
    members.insert("wrap", Value::bytes(&crate::hash::object_id(&wrap).unwrap())).unwrap();
    let digest = rotate::members_digest(&members.clone().with("ext", Value::Map(ext.clone())).unwrap()).unwrap();
    let statements = [phone.trust(&digest, at), rotate::recovery_statement(ObjectType::Trust, entropy, &digest, at, random).unwrap()];
    let ext = ext.with(rotate::TRUST, Value::Array(statements.iter().map(|statement| Value::bytes(statement)).collect())).unwrap();
    heads.push(phone.device.sign_head(&members.with("ext", Value::Map(ext)).unwrap(), random).unwrap());
    wrap
}

#[test]
fn a_phone_rotates_with_its_biometric_key_and_reads_what_was_sealed_before() {
    let random = &mut Counter(9100);
    let (phone, mut heads) = Phone::new(random);
    let chain = verified(&heads);
    assert_eq!(chain.trusted().keys().iter().map(|key| key.kid).collect::<Vec<_>>(), [phone.device.kid(Role::Biometric).unwrap()]);
    let before = phone.device.seal(&chain, "core", &record(), b"before", T0 + 1, random).unwrap();
    let (old_id, old_identity) = (*phone.device.id(), *chain.identity());

    let rotated = phone.rotate(&chain, &plan(T0 + 10, Authority::Biometric, Words::None), random).unwrap();
    assert!(rotated.wrap.is_none() && rotated.words.is_none(), "no words are committed, and the account has no wrap");
    heads.push(rotated.head.clone());
    let chain = verified(&heads);
    let phone = phone.after(rotated);
    assert_ne!(*phone.device.id(), old_id, "the kept entry is written afresh under a new id");
    assert_ne!(*chain.identity(), old_identity);
    assert_eq!(*chain.identity(), phone.device.identity().unwrap().public().unwrap(), "the new ARK gives the chain's current identity");
    assert_eq!((chain.rotations(), chain.kinds().last()), (1, Some(&HeadKind::Rotation)));
    assert_eq!(chain.last().devices.iter().map(|device| device.id).collect::<Vec<_>>(), [*phone.device.id()]);
    assert_eq!(chain.trusted().keys().iter().map(|key| key.kid).collect::<Vec<_>>(), [phone.device.kid(Role::Biometric).unwrap()]);
    let epochs: Vec<(&str, u32)> = chain.rotation_epochs().iter().map(|(scope, epoch)| (scope.as_str(), *epoch)).collect();
    assert_eq!(epochs, [("conversation", 2), ("core", 2), ("files", 2)]);
    assert_eq!(chain.links().len(), 3, "one link from each old epoch kept");

    // The new ARK gives none of the old secrets: what was sealed before the rotation opens through the rotation head's link.
    let opened = phone.device.open(&chain, "core", &record(), &before, Authentication::Required).unwrap();
    assert_eq!(opened.plaintext.as_slice(), b"before");
    // Writers seal to the rotation epoch from its head on.
    assert_eq!(current_epoch(&chain, "core", T0 + 10).unwrap().epoch, 2);
    let after = phone.device.seal(&chain, "core", &record(), b"after", T0 + 11, random).unwrap();
    assert_eq!(phone.device.open(&chain, "core", &record(), &after, Authentication::Required).unwrap().plaintext.as_slice(), b"after");

    // The next head is the new identity's; the phone rotates again from where it stands.
    let again = phone.rotate(&chain, &plan(T0 + 20, Authority::Biometric, Words::None), random).unwrap();
    heads.push(again.head.clone());
    let chain = verified(&heads);
    let phone = phone.after(again);
    assert_eq!(chain.rotations(), 2);
    assert_eq!(phone.device.open(&chain, "core", &record(), &before, Authentication::Required).unwrap().plaintext.as_slice(), b"before");
    assert_eq!(phone.device.open(&chain, "core", &record(), &after, Authentication::Required).unwrap().plaintext.as_slice(), b"after");
}

#[test]
fn a_rotation_under_committed_words_takes_them_or_makes_new_ones() {
    let random = &mut Counter(9200);
    let (phone, mut heads) = Phone::new(random);
    let entropy = [0x5a; 32];
    let old_wrap = commit_words(&phone, &mut heads, &entropy, T0 + 1, random);
    let chain = verified(&heads);
    assert_eq!(chain.trusted().recovery(), Some(&recovery_signing(&entropy).unwrap().public().unwrap()));
    assert_eq!(chain.kinds().last(), Some(&HeadKind::Trusted));

    // Committed words are asked for: none, or other words, rotate nothing.
    assert_eq!(phone.rotate(&chain, &plan(T0 + 2, Authority::Biometric, Words::None), random).err(), Some(Code::StatementMissing));
    let other = Words::Typed { entropy: &[0x11; 32], wrap: None };
    assert_eq!(phone.rotate(&chain, &plan(T0 + 2, Authority::Biometric, other), random).err(), Some(Code::KeyMismatch));

    // With the words typed: the committed key's second statement, and the new ARK's wrap, which the same words open.
    let typed = Words::Typed { entropy: &entropy, wrap: None };
    let rotated = phone.rotate(&chain, &plan(T0 + 2, Authority::Biometric, typed), random).unwrap();
    let wrap = rotated.wrap.clone().unwrap();
    assert!(rotated.words.is_none());
    let mut taken = heads.clone();
    taken.push(rotated.head.clone());
    let after = verified(&taken);
    assert_eq!(after.last().signers.len(), 2);
    assert_eq!(after.trusted().recovery(), chain.trusted().recovery(), "the committed key stays");
    let words = bip39::words(&entropy).unwrap();
    let recovered = Root::recover(&after, &words, &wrap).unwrap();
    assert_eq!(recovered.expose(), rotated.device.root().expose());
    assert_eq!(Root::recover(&after, &words, &old_wrap).err(), Some(Code::KeyMismatch), "the old wrap holds the ARK the rotation replaced");

    // The person can't give the words: new ones, committed in the same head.
    let renewed = phone.rotate(&chain, &plan(T0 + 2, Authority::Biometric, Words::New), random).unwrap();
    let new_words = renewed.words.clone().unwrap();
    heads.push(renewed.head.clone());
    let after = verified(&heads);
    let new_entropy = bip39::entropy(&new_words).unwrap();
    assert_eq!(after.trusted().recovery(), Some(&recovery_signing(new_entropy.expose()).unwrap().public().unwrap()));
    assert_eq!(Root::recover(&after, &new_words, &renewed.wrap.clone().unwrap()).unwrap().expose(), renewed.device.root().expose());
    assert_eq!(Root::recover(&after, &words, &renewed.wrap.unwrap()).err(), Some(Code::WrongRecipient), "the old words open nothing new");
}

#[test]
fn the_words_alone_rotate_from_a_phone_no_head_lists() {
    let random = &mut Counter(9300);
    let (phone, mut heads) = Phone::new(random);
    let entropy = [0x33; 32];
    let wrap = commit_words(&phone, &mut heads, &entropy, T0 + 1, random);
    let chain = verified(&heads);
    let words = bip39::words(&entropy).unwrap();

    // A new phone with the words takes the old ARK from the wrap the backend serves, and rotates as the kept device.
    let keys = platform_keys(&PHONE, random);
    let found = Phone { device: PlatformDevice::recover(&chain, &words, &wrap, public(&keys), random).unwrap(), keys };
    let by_words = plan(T0 + 5, Authority::Words, Words::Typed { entropy: &entropy, wrap: None });
    // Its biometric key is no authority: the chain never trusted it.
    let by_biometric = plan(T0 + 5, Authority::Biometric, Words::Typed { entropy: &entropy, wrap: None });
    assert_eq!(found.rotate(&chain, &by_biometric, random).err(), Some(Code::UnknownKey));
    let pending = found.device.begin_rotation(&chain, &by_words, random).unwrap();
    assert!(found.device.prepare_rotation(&pending).unwrap().is_none(), "the words sign in the core, and no platform key is asked");
    let rotated = found.rotate(&chain, &by_words, random).unwrap();
    heads.push(rotated.head.clone());
    let after = verified(&heads);
    let found = found.after(rotated);
    assert_eq!(after.last().devices.iter().map(|device| device.id).collect::<Vec<_>>(), [*found.device.id()]);
    assert_eq!(after.trusted().keys().iter().map(|key| key.kid).collect::<Vec<_>>(), [found.device.kid(Role::Biometric).unwrap()]);

    // The phone the rotation removed holds an ARK that is no longer the chain's.
    assert_eq!(phone.rotate(&after, &plan(T0 + 6, Authority::Biometric, Words::None), random).err(), Some(Code::KeyMismatch));
}

#[test]
fn words_that_are_not_committed_rotate_nothing_on_their_own() {
    let random = &mut Counter(9400);
    let (phone, heads) = Phone::new(random);
    let chain = verified(&heads);
    let entropy = [0x44; 32];
    // No key is committed, so the words are no authority (rule 343), and a first commitment shows that the words open the account's wrap.
    let typed = Words::Typed { entropy: &entropy, wrap: None };
    assert_eq!(phone.rotate(&chain, &plan(T0 + 1, Authority::Words, typed), random).err(), Some(Code::StatementMissing));
    assert_eq!(phone.rotate(&chain, &plan(T0 + 1, Authority::Biometric, typed), random).err(), Some(Code::StatementMissing));
    assert_eq!(phone.rotate(&chain, &plan(T0 + 1, Authority::Words, Words::New), random).err(), Some(Code::StatementMissing));
    let wrap = phone.device.root().wrap_for(chain.account(), &entropy, random).unwrap();
    let opened = Words::Typed { entropy: &entropy, wrap: Some(&wrap) };
    assert_eq!(phone.rotate(&chain, &plan(T0 + 1, Authority::Words, opened), random).err(), Some(Code::StatementMissing));
    let other = phone.device.root().wrap_for(chain.account(), &[0x45; 32], random).unwrap();
    let unopened = Words::Typed { entropy: &entropy, wrap: Some(&other) };
    assert_eq!(phone.rotate(&chain, &plan(T0 + 1, Authority::Biometric, unopened), random).err(), Some(Code::WrongRecipient));
    // Under the biometric key the same words are committed in the rotation head, with the new ARK's wrap.
    let rotated = phone.rotate(&chain, &plan(T0 + 1, Authority::Biometric, opened), random).unwrap();
    let after = verified(&[heads[0].clone(), rotated.head.clone()]);
    assert_eq!(after.trusted().recovery(), Some(&recovery_signing(&entropy).unwrap().public().unwrap()));
    assert!(Root::recover(&after, &bip39::words(&entropy).unwrap(), &rotated.wrap.unwrap()).is_ok());

    // A device with no biometric key has no trusted signer of its own.
    let keys = platform_keys(&[Role::Background, Role::Passcode], random);
    let laptop = Phone { device: PlatformDevice::generate(public(&keys), random).unwrap(), keys };
    let genesis = laptop.device.genesis(T0, &plans(), random).unwrap();
    let alone = verified(&[genesis]);
    assert!(alone.trusted().is_empty());
    assert_eq!(laptop.rotate(&alone, &plan(T0 + 1, Authority::Biometric, Words::None), random).err(), Some(Code::UnknownKey));
}

#[test]
fn a_rotation_drops_what_the_device_says_and_what_was_never_writable() {
    let random = &mut Counter(9500);
    let keys = platform_keys(&PHONE, random);
    let device = PlatformDevice::generate(public(&keys), random).unwrap();
    let phone = Phone { device, keys };
    // `core` has an epoch a slow clock would call the future, and one a whole week ahead.
    let now = T0 + 1000;
    let mut epochs = plans();
    epochs.push(EpochPlan { scope: String::from("core"), epoch: 2, from: now + KEPT_AHEAD + 5000 });
    epochs.push(EpochPlan { scope: String::from("core"), epoch: 3, from: now + AT_FORWARD + KEPT_AHEAD + 1 });
    epochs.sort_by(|a, b| (a.scope.as_bytes(), a.epoch).cmp(&(b.scope.as_bytes(), b.epoch)));
    let heads = vec![phone.device.genesis(T0, &epochs, random).unwrap()];
    let chain = verified(&heads);

    let dropped = [ScopeEpoch { scope: String::from("conversation"), epoch: 1 }];
    let choice = Plan { now, authority: Authority::Biometric, words: Words::None, drop_scopes: &["files"], drop_epochs: &dropped, talk: false };
    let rotated = phone.rotate(&chain, &choice, random).unwrap();
    let after = verified(&[heads[0].clone(), rotated.head]);
    let listed: Vec<(&str, u32, u64)> = after.last().scopes.iter().map(|entry| (entry.scope.as_str(), entry.epoch, entry.from)).collect();
    // The clock moves forward so that the live epoch stays: `at` is its `from` less two minutes, and the new epoch starts one after it.
    let at = now + 5000;
    assert_eq!(after.last().at, at);
    assert_eq!(listed, [("conversation", 2, at), ("core", 1, T0), ("core", 2, at + KEPT_AHEAD), ("core", 4, at + KEPT_AHEAD + 1)]);
    assert_eq!(after.links().len(), 2);
    assert_eq!(after.rotation_epoch("core"), Some(4));
    assert_eq!(after.rotation_epoch("files"), None);
    assert_eq!(current_epoch(&after, "files", at).err(), Some(Code::NoCurrentEpoch));
    // The rotation epoch is current whatever its own `from` says.
    assert_eq!(current_epoch(&after, "core", now).unwrap().epoch, 4);
}

#[test]
fn a_statement_on_a_head_is_a_biometric_keys_alone() {
    let random = &mut Counter(9600);
    let (phone, heads) = Phone::new(random);
    let chain = verified(&heads);
    let members = rotate::statement_members(&[7; 32], T0).unwrap();
    for kind in [ObjectType::Trust, ObjectType::Rotate] {
        assert!(phone.device.prepare(kind, &members, Role::Biometric).is_ok());
        assert_eq!(phone.device.prepare(kind, &members, Role::Passcode).err(), Some(Code::WrongKeyRole));
        assert_eq!(phone.device.prepare(kind, &members, Role::Background).err(), Some(Code::WrongKeyRole));
    }
    assert_eq!(rotate::recovery_statement(ObjectType::Cancel, &[1; 32], &[7; 32], T0, random).err(), Some(Code::Internal));

    // A rotation finished with another head's statement, or with none, is no head: the chain refuses it before the device keeps anything.
    let pending = phone.device.begin_rotation(&chain, &plan(T0 + 1, Authority::Biometric, Words::None), random).unwrap();
    assert_eq!(phone.device.finish_rotation(pending, &chain, None, random).err(), Some(Code::Internal));
    let pending = phone.device.begin_rotation(&chain, &plan(T0 + 1, Authority::Biometric, Words::None), random).unwrap();
    let prepared = phone.device.prepare(ObjectType::Rotate, &members, Role::Biometric).unwrap();
    let der = phone.der(Role::Biometric, &prepared);
    assert_eq!(phone.device.finish_rotation(pending, &chain, Some((&prepared.body, &der)), random).err(), Some(Code::ChangeMismatch));
}

#[test]
fn a_rotation_is_made_from_the_home_and_names_the_kept_device_as_the_home() {
    let random = &mut Counter(9700);
    let (phone, mut heads) = Phone::new(random);
    let chain = verified(&heads);
    // The Sylo is taken in on this device, with the home statement its presence key signs (rules 265 to 267).
    let id = *phone.device.id();
    let members = crate::home::statement_members(chain.account(), &chain.head().unwrap(), 1, crate::home::Homing::To(id), T0 + 1).unwrap();
    let prepared = phone.device.prepare(ObjectType::HomeStatement, &members, Role::Biometric).unwrap();
    let statement = phone.device.finish(ObjectType::HomeStatement, Role::Biometric, &prepared.body, &phone.der(Role::Biometric, &prepared)).unwrap();
    heads.push(phone.device.root().home_head(&chain, &statement, Some(id), T0 + 1, random).unwrap());
    let chain = verified(&heads);
    assert_eq!(chain.home(), Some(id));

    // Another device of the account signs no rotation while this one is the home: the Sylo would be left on a computer it removed.
    let keys = platform_keys(&PHONE, random);
    let other = Phone { device: PlatformDevice::from_root(phone.device.root().copy().unwrap(), public(&keys), random).unwrap(), keys };
    assert_eq!(other.rotate(&chain, &plan(T0 + 2, Authority::Biometric, Words::None), random).err(), Some(Code::HomeMismatch));

    // The home rotates, and the head names it, under its new id, as the home with no home statement (rules 336 and 337).
    let rotated = phone.rotate(&chain, &plan(T0 + 2, Authority::Biometric, Words::None), random).unwrap();
    heads.push(rotated.head.clone());
    let after = verified(&heads);
    assert_ne!(*rotated.device.id(), id);
    assert_eq!(after.home(), Some(*rotated.device.id()));
    assert!(after.last().homing.is_none());
    assert_eq!(after.home_at(&after.head().unwrap()).map(|home| home.device), Some(*rotated.device.id()));
}

/// A plain head after the chain's last that lists `scopes`, signed by the identity key alone, as whoever holds the ARK can sign one.
fn plain_head(phone: &Phone, chain: &Chain, scopes: &[EpochEntry], at: u64, random: &mut dyn Random) -> Vec<u8> {
    phone.device.root().sign_head(&chain.next_members(&chain.last().devices, scopes, Map::new(), at).unwrap(), random).unwrap()
}

#[test]
fn an_epoch_a_plain_head_planted_under_another_key_is_dropped_and_never_stops_the_rotation() {
    let random = &mut Counter(9800);
    let (phone, mut heads) = Phone::new(random);
    let chain = verified(&heads);
    let now = T0 + 1000;
    // Whoever holds the old ARK adds two epochs of `core`: one of a KEM this version doesn't implement, and one under a key of its own,
    // with a `from` that would move the rotation head's `at` if it were kept.
    let foreign = Recipient::derive(KEM_X25519.into(), &[9; 32]).unwrap().public().to_vec();
    let mut scopes = chain.last().scopes.clone();
    let place = scopes.iter().rposition(|entry| entry.scope == "core").unwrap() + 1;
    scopes.insert(place, EpochEntry { scope: String::from("core"), epoch: 2, kem: 1, pk: vec![1], from: T0 + 5 });
    scopes.insert(place + 1, EpochEntry { scope: String::from("core"), epoch: 3, kem: KEM_X25519, pk: foreign, from: now + KEPT_AHEAD + 50_000 });
    heads.push(plain_head(&phone, &chain, &scopes, T0 + 6, random));
    let chain = verified(&heads);

    let rotated = phone.rotate(&chain, &plan(now, Authority::Biometric, Words::None), random).unwrap();
    heads.push(rotated.head.clone());
    let after = verified(&heads);
    assert_eq!(after.last().at, now, "the planted epoch's from moves nothing");
    let core: Vec<(u32, u16)> = after.last().scopes.iter().filter(|entry| entry.scope == "core").map(|entry| (entry.epoch, entry.kem)).collect();
    assert_eq!(core, [(1, KEM_X25519), (2, 1), (4, KEM_X25519)], "the planted epoch is dropped, and the one of an unknown KEM kept");
    assert_eq!(after.rotation_epoch("core"), Some(4));
    assert!(after.link("core", 2).is_some_and(|link| link.to == 4) && after.link("core", 3).is_none());
    assert_eq!(after.links().len(), 4);
}

#[test]
fn a_refused_rotation_head_leaves_the_chain_as_it_was() {
    let random = &mut Counter(9900);
    let (phone, heads) = Phone::new(random);
    let mut chain = verified(&heads);
    let rotated = phone.rotate(&chain, &plan(T0 + 10, Authority::Biometric, Words::None), random).unwrap();
    // The same head with a byte of `pop` changed, signed again by the old identity: refused at the last check of rule 337.
    let decoded = crate::object::decode(ObjectType::Bundle, &rotated.head).unwrap();
    let ext = decoded.map.get("ext").and_then(Value::as_map).unwrap();
    let rotate = ext.get(rotate::ROTATE_EXTENSION).and_then(Value::as_map).unwrap();
    let mut pop = rotate.get("pop").and_then(Value::as_bytes).unwrap().to_vec();
    pop[0] ^= 1;
    let changed = rotate.without(&["pop"]).with("pop", Value::bytes(&pop)).unwrap();
    let ext = ext.without(&[rotate::ROTATE_EXTENSION]).with(rotate::ROTATE_EXTENSION, Value::Map(changed)).unwrap();
    let tampered = phone.device.root().sign_head(&decoded.map.without(&["ext"]).with("ext", Value::Map(ext)).unwrap(), random).unwrap();

    let state = |chain: &Chain| {
        let kinds = chain.kinds().to_vec();
        let epochs = chain.rotation_epochs().to_vec();
        (chain.bytes(), chain.seq(), chain.head(), *chain.identity(), chain.rotations(), kinds, epochs, chain.trusted().clone(), chain.links().len())
    };
    let before = state(&chain);
    assert_eq!(chain.extend(&tampered), Err(Code::BadSignature));
    assert_eq!(state(&chain), before);
    // The chain still takes the head it was offered in good order, and a head of the old identity after it is refused with its own code.
    assert_eq!(chain.extend(&rotated.head), Ok(()));
    let rotated_state = state(&chain);
    let late = plain_head(&phone, &chain, &chain.last().scopes.clone(), T0 + 20, random);
    assert_eq!(chain.extend(&late), Err(Code::OldIdentity));
    assert_eq!(state(&chain), rotated_state);
}

#[test]
fn a_rotation_refuses_what_it_cannot_sign_before_anyone_is_asked() {
    let random = &mut Counter(10_000);
    let (phone, mut heads) = Phone::new(random);
    let chain = verified(&heads);
    let by_biometric = plan(T0 + 10, Authority::Biometric, Words::None);
    // A web entry is never the device a rotation keeps (rule 336).
    let browser = crate::dev::DevDevice::generate(random).unwrap();
    let web = crate::test_support::web_entry(&browser, T0 + 86_400_000);
    assert_eq!(rotate::begin(phone.device.root(), &chain, &web, &by_biometric, random).err(), Some(Code::InvalidObject));
    // A time past 2^53 - 1 is no time.
    assert_eq!(rotate::statement_members(&[7; 32], 1 << 53).err(), Some(Code::InvalidObject));
    assert_eq!(phone.rotate(&chain, &plan(1 << 53, Authority::Biometric, Words::None), random).err(), Some(Code::InvalidObject));

    // A scope at the last epoch number has no epoch left to add.
    let last_epoch = |random: &mut dyn Random| {
        let keys = platform_keys(&PHONE, random);
        let phone = Phone { device: PlatformDevice::generate(public(&keys), random).unwrap(), keys };
        let mut epochs = plans();
        epochs.push(EpochPlan { scope: String::from("core"), epoch: u32::MAX, from: T0 + 1 });
        epochs.sort_by(|a, b| (a.scope.as_bytes(), a.epoch).cmp(&(b.scope.as_bytes(), b.epoch)));
        let genesis = phone.device.genesis(T0, &epochs, random).unwrap();
        (phone, genesis)
    };
    let (ended, genesis) = last_epoch(random);
    assert_eq!(ended.rotate(&verified(&[genesis]), &by_biometric, random).err(), Some(Code::InvalidObject));

    // A head that would list more than 1024 epoch entries is refused when the rotation begins, not after the platform's key has signed.
    let keys = platform_keys(&PHONE, random);
    let full = Phone { device: PlatformDevice::generate(public(&keys), random).unwrap(), keys };
    let epochs: Vec<EpochPlan> = (1..=1024).map(|epoch| EpochPlan { scope: String::from("core"), epoch, from: T0 + u64::from(epoch) }).collect();
    let genesis = full.device.genesis(T0, &epochs, random).unwrap();
    let crowded = verified(&[genesis]);
    assert_eq!(full.device.begin_rotation(&crowded, &plan(T0 + 2000, Authority::Biometric, Words::None), random).err(), Some(Code::InvalidObject));
    let dropped = [ScopeEpoch { scope: String::from("core"), epoch: 1 }];
    let roomy = Plan { now: T0 + 2000, authority: Authority::Biometric, words: Words::None, drop_scopes: &[], drop_epochs: &dropped, talk: false };
    assert!(full.rotate(&crowded, &roomy, random).is_ok(), "with one old epoch dropped the head lists 1024 entries");

    // A statement handed to a rotation the words alone sign is the caller's mistake: nothing is signed with the old identity.
    let entropy = [0x77; 32];
    commit_words(&phone, &mut heads, &entropy, T0 + 1, random);
    let chain = verified(&heads);
    let by_words = plan(T0 + 10, Authority::Words, Words::Typed { entropy: &entropy, wrap: None });
    let pending = phone.device.begin_rotation(&chain, &by_words, random).unwrap();
    let prepared = phone.device.prepare(ObjectType::Rotate, &rotate::statement_members(pending.digest(), T0 + 10).unwrap(), Role::Biometric).unwrap();
    let der = phone.der(Role::Biometric, &prepared);
    assert_eq!(phone.device.finish_rotation(pending, &chain, Some((&prepared.body, &der)), random).err(), Some(Code::Internal));
}

#[test]
fn a_rotation_on_a_persons_server_carries_its_server_and_the_new_ark_keeps_its_binding() {
    let server = [0x5e; 32];
    let random = &mut Counter(9900);
    let keys = platform_keys(&PHONE, random);
    let mut device = PlatformDevice::generate(public(&keys), random).unwrap();
    device.root_mut().bind(Some(&server)).unwrap();
    let genesis = device.genesis(T0, &plans(), random).unwrap();
    let mut heads = vec![genesis];
    let chain = Chain::verify_for(&heads, Verifier::Production, Some(&server), None).unwrap();
    device.root_mut().bind_account(chain.account()).unwrap();
    device.root_mut().mark();
    let phone = Phone { device, keys };
    let rotated = phone.rotate(&chain, &plan(T0 + 10, Authority::Biometric, Words::None), random).unwrap();
    heads.push(rotated.head.clone());
    let after = Chain::verify_for(&heads, Verifier::Production, Some(&server), None).unwrap();
    assert_eq!((after.rotations(), after.server()), (1, Some(&server)), "the rotation head carries the genesis's server (step 15)");
    let binding = rotated.device.root().binding().copied().unwrap();
    assert_eq!((binding.server, binding.account, binding.proven), (server, Some(*chain.account()), true), "the new ARK is held as the old one was");
    assert_eq!(Chain::verify(&heads, Verifier::Production, None).err(), Some(Code::WrongServer));
}

/// A scope this version has no name for, which a newer build adds to the account's head.
const UNNAMED: &str = "talk-box";

#[test]
fn a_rotation_by_a_build_that_does_not_know_a_scope_keeps_its_old_epoch_readable() {
    let random = &mut Counter(9900);
    let (phone, mut heads) = Phone::new(random);
    let chain = verified(&heads);
    // The updated phone adds one epoch of the scope, as rule 340 makes any scope's epoch.
    let secret = phone.device.root().data_key().unwrap().scope_secret(UNNAMED, 1).unwrap();
    let pk = Recipient::derive(KEM_X25519.into(), secret.expose()).unwrap().public().to_vec();
    let mut scopes = chain.last().scopes.clone();
    scopes.push(EpochEntry { scope: String::from(UNNAMED), epoch: 1, kem: KEM_X25519, pk, from: T0 + 5 });
    scopes.sort_by(|a, b| a.scope.as_bytes().cmp(b.scope.as_bytes()).then(a.epoch.cmp(&b.epoch)));
    heads.push(plain_head(&phone, &chain, &scopes, T0 + 6, random));
    // A head that lists it verifies here, though nothing in this version names the scope.
    let chain = verified(&heads);
    let entry = chain.last().scopes.iter().find(|entry| entry.scope == UNNAMED).unwrap().clone();
    assert_eq!(phone.device.root().kept_secret(&chain, &entry).unwrap().expose(), secret.expose());

    // Two rotations in a row, each by this build.
    let mut phone = phone;
    for (turn, now) in [(1, T0 + 10), (2, T0 + 20)] {
        let chain = verified(&heads);
        let rotated = phone.rotate(&chain, &plan(now, Authority::Biometric, Words::None), random).unwrap();
        heads.push(rotated.head.clone());
        phone = phone.after(rotated);
        let chain = verified(&heads);
        let epochs: Vec<u32> = chain.last().scopes.iter().filter(|entry| entry.scope == UNNAMED).map(|entry| entry.epoch).collect();
        assert_eq!(epochs, (1..=turn + 1).collect::<Vec<u32>>(), "the old epochs are kept, and one new one is made");
        assert_eq!(chain.rotation_epoch(UNNAMED), Some(turn + 1));
        // The new root key opens the first epoch through the links: whatever was sealed under it still opens.
        assert_eq!(phone.device.root().kept_secret(&chain, &entry).unwrap().expose(), secret.expose(), "after rotation {turn}");
    }
}
