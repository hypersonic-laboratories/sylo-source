//! Peers beyond their vectors (crypto objects spec, rules 344 to 359): the line a device makes with its chain, signed outside the core by a
//! platform's `biometric` key or inside it by the words; a head held back until its statement is signed; a rotation's handoff and card; a pin
//! a device signs; and the item a Sylo signs and seals with the secret a sub-intent released.

use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use p256::ecdsa::SigningKey as P256Key;
use p256::ecdsa::signature::hazmat::PrehashSigner as _;

use crate::cbor::{Map, Value};
use crate::chain::{Chain, Verifier};
use crate::check::{PEERS_SCOPE, ScopeEpoch};
use crate::envelope::{self, Authentication, Header};
use crate::error::Code;
use crate::hash::{self, sha256};
use crate::kem::{KEM_X25519, Recipient};
use crate::keyring::{Keyring, Source};
use crate::keys::{Activation, recovery_signing};
use crate::line::{self, Signer, Statement, Step};
use crate::object::{ObjectType, Role};
use crate::peers::{self, Handoffs, Item, Opening, Pinned, SealedItem, SenderCards, Served};
use crate::platform::{PlatformDevice, PlatformKey, Prepared};
use crate::random::Random;
use crate::root::EpochPlan;
use crate::rotate::{self, Authority, Plan, Words};
use crate::sign::SigningKey;
use crate::test_support::{Counter, T0, plans};
use crate::verify;

const PHONE: [Role; 3] = [Role::Background, Role::Biometric, Role::Passcode];
pub(crate) const ENTROPY: [u8; 32] = [0x5a; 32];

/// A device and the keys its platform holds for it.
pub(crate) struct Phone {
    pub(crate) device: PlatformDevice,
    keys: Vec<(Role, P256Key)>,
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

pub(crate) fn verified(heads: &[Vec<u8>]) -> Chain {
    Chain::verify(heads, Verifier::Production, None).unwrap()
}

impl Phone {
    /// A phone with a new account that lists `peers`, and its genesis.
    fn new(random: &mut dyn Random) -> (Self, Vec<Vec<u8>>) {
        let keys: Vec<(Role, P256Key)> = PHONE
            .iter()
            .map(|role| {
                let mut bytes = [0u8; 32];
                random.fill(&mut bytes).unwrap();
                (*role, P256Key::from_slice(&bytes).unwrap())
            })
            .collect();
        let public = keys
            .iter()
            .map(|(role, key)| PlatformKey { role: *role, public: key.verifying_key().to_sec1_point(false).as_bytes().try_into().unwrap() })
            .collect();
        let device = PlatformDevice::generate(public, random).unwrap();
        let mut epochs = plans();
        epochs.push(EpochPlan { scope: String::from(PEERS_SCOPE), epoch: 1, from: T0 });
        let genesis = device.genesis(T0, &epochs, random).unwrap();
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

    /// An object of `kind` this phone's `role` key signs.
    fn sign(&self, kind: ObjectType, members: &Map, role: Role) -> Result<Vec<u8>, Code> {
        let prepared = self.device.prepare(kind, members, role)?;
        self.device.finish(kind, role, &prepared.body, &self.der(role, &prepared))
    }

    /// A line statement of the members given, by this phone's `biometric` key.
    fn statement(&self, members: &Map) -> Vec<u8> {
        self.sign(ObjectType::PeerLine, members, Role::Biometric).unwrap()
    }

    /// The account's card of the `peers` epoch `epoch`.
    fn card(&self, chain: &Chain, epoch: u32, random: &mut dyn Random) -> Vec<u8> {
        peers::make_card(self.device.root(), chain.account(), epoch, KEM_X25519.into(), T0 + 5, random).unwrap()
    }

    /// The members of the head after `chain` that replaces the committed words of [`ENTROPY`] with other words, under the committed key's
    /// statement and the new key's own (rules 330 and 334): the committed words are its authority.
    fn rewording(chain: &Chain, at: u64, random: &mut dyn Random) -> Map {
        let other = [0x6b; 32];
        let recovery = recovery_signing(&other).unwrap().public().unwrap();
        let committed = recovery_signing(&ENTROPY).unwrap().public().unwrap();
        let signers = [rotate::recovery_kid(&committed).unwrap(), rotate::recovery_kid(&recovery).unwrap()];
        let ext = Map::new()
            .with(rotate::RECOVERY, Value::bytes(&recovery))
            .unwrap()
            .with(rotate::SIGNERS, Value::Array(signers.iter().map(|kid| Value::bytes(kid)).collect()))
            .unwrap();
        let last = chain.last();
        let members = chain.next_members(&last.devices, &last.scopes, ext.clone(), at).unwrap().without(&["ext"]);
        let digest = rotate::members_digest(&members.clone().with("ext", Value::Map(ext.clone())).unwrap()).unwrap();
        let statements = [ENTROPY, other].map(|entropy| Value::bytes(&rotate::recovery_statement(ObjectType::Trust, &entropy, &digest, at, random).unwrap()));
        members.with("ext", Value::Map(ext.with(rotate::TRUST, Value::Array(statements.to_vec())).unwrap())).unwrap()
    }

    /// The members of the head after `chain` that commits the words of [`ENTROPY`] under this phone's `biometric` key and the new key's own
    /// statement (rules 330 and 334), with no wrap: a head that changes the trusted set.
    fn committing(&self, chain: &Chain, at: u64, random: &mut dyn Random) -> Map {
        let recovery = recovery_signing(&ENTROPY).unwrap().public().unwrap();
        let signers = [self.device.kid(Role::Biometric).unwrap(), rotate::recovery_kid(&recovery).unwrap()];
        let ext = Map::new()
            .with(rotate::RECOVERY, Value::bytes(&recovery))
            .unwrap()
            .with(rotate::SIGNERS, Value::Array(signers.iter().map(|kid| Value::bytes(kid)).collect()))
            .unwrap();
        let last = chain.last();
        let members = chain.next_members(&last.devices, &last.scopes, ext.clone(), at).unwrap().without(&["ext"]);
        let digest = rotate::members_digest(&members.clone().with("ext", Value::Map(ext.clone())).unwrap()).unwrap();
        let by_key = self.sign(ObjectType::Trust, &rotate::statement_members(&digest, at).unwrap(), Role::Biometric).unwrap();
        let by_words = rotate::recovery_statement(ObjectType::Trust, &ENTROPY, &digest, at, random).unwrap();
        let ext = ext.with(rotate::TRUST, Value::Array(vec![Value::bytes(&by_key), Value::bytes(&by_words)])).unwrap();
        members.with("ext", Value::Map(ext)).unwrap()
    }
}

/// An account with a line: its phone, its heads, and its line so far.
pub(crate) struct Lined {
    pub(crate) phone: Phone,
    pub(crate) heads: Vec<Vec<u8>>,
    pub(crate) line: Vec<Vec<u8>>,
}

impl Lined {
    /// A new account whose phone published its first statement.
    pub(crate) fn new(random: &mut dyn Random) -> Self {
        let (phone, heads) = Phone::new(random);
        let first = phone.statement(&line::first_members(&verified(&heads), T0 + 1, None).unwrap());
        Self { phone, heads, line: vec![first] }
    }

    pub(crate) fn chain(&self) -> Chain {
        verified(&self.heads)
    }

    fn tip(&self) -> &[u8] {
        self.line.last().unwrap()
    }

    /// Commits recovery words in a head held back until the phone's `biometric` key has signed its `set` statement.
    pub(crate) fn commit_words(&mut self, random: &mut dyn Random) {
        let chain = self.chain();
        let members = self.phone.committing(&chain, T0 + 2, random);
        let act = self.phone.device.sign_head_on_line(&members, &chain, &self.line, T0 + 2, random).unwrap();
        let statement = self.phone.statement(act.members());
        let made = act.finish(&statement).unwrap();
        self.heads.push(made.head);
        self.line.push(made.statement);
    }
}

pub(crate) fn plan(now: u64, authority: Authority, words: Words<'_>) -> Plan<'_> {
    Plan { now, authority, words, drop_scopes: &[], drop_epochs: &[], talk: false }
}

pub(crate) fn pinned_at(first: &[u8], statement: &[u8], epoch: u32) -> Pinned {
    let (first, statement) = (Statement::decode(first).unwrap(), Statement::decode(statement).unwrap());
    let says = &statement.stated;
    Pinned { first: first.id, n: statement.n, line: statement.id, rotations: says.rotations, identity: says.identity, floor: says.floor, epoch }
}

#[test]
fn a_first_statement_states_the_chain_and_a_card_follows_it() {
    let random = &mut Counter(7100);
    let account = Lined::new(random);
    let chain = account.chain();
    let first = Statement::decode(account.tip()).unwrap();
    let own = account.phone.device.kid(Role::Biometric).unwrap();
    assert_eq!((first.n, first.step, first.prev), (0, Step::First, *chain.account()));
    assert_eq!(first.stated.set, [own], "the trusted set of a new account is its phone's biometric key");
    assert_eq!((first.stated.rotations, first.stated.floor, first.stated.identity), (0, 0, *chain.identity()));
    assert_eq!(first.stated.head, line::head_name(chain.account()).unwrap());
    assert_eq!(first.key, Signer::Es256(*account.phone.device.key(Role::Biometric).unwrap()));
    let held: [&[u8]; 0] = [];
    let checked = line::verify_own_line(&chain, &held, &account.line, None).unwrap();
    assert_eq!((checked.n, checked.line, checked.replaced), (0, first.id, false));

    // Only a `biometric` key among a device's keys signs a statement, and only one that names it.
    let members = line::first_members(&chain, T0 + 1, None).unwrap();
    for role in [Role::Background, Role::Passcode] {
        assert_eq!(account.phone.device.prepare(ObjectType::PeerLine, &members, role).err(), Some(Code::WrongKeyRole));
    }
    let other = members.clone().with("key", Signer::Ed25519(*chain.identity()).to_value().unwrap()).unwrap();
    assert_eq!(account.phone.device.prepare_line(&other).err(), Some(Code::KeyMismatch));
    let prepared = account.phone.device.prepare_line(&members).unwrap();
    let der = account.phone.der(Role::Biometric, &prepared);
    assert_eq!(account.phone.device.finish(ObjectType::PeerLine, Role::Passcode, &prepared.body, &der).err(), Some(Code::WrongKeyRole));
    // The identity key signs no first statement on a chain that has a trusted signer.
    let by_identity = line::sign(&members, SigningKey::Ed25519(&account.phone.device.identity().unwrap()), random).unwrap();
    assert_eq!(line::verify_own_line(&chain, &held, &[by_identity], None).err(), Some(Code::UnknownKey));

    // The card of the account's one `peers` epoch: its recipient key is the head's entry, and its `spk` the epoch's peer signing key.
    let card = account.phone.card(&chain, 1, random);
    let checked = peers::verify_own_card(&chain, &card).unwrap();
    let secret = account.phone.device.root().data_key().unwrap().scope_secret(PEERS_SCOPE, 1).unwrap();
    assert_eq!(checked.spk, peers::peer_signing(secret.expose()).unwrap().public().unwrap());
    assert_eq!((checked.account, checked.epoch), (*chain.account(), 1));
    assert_eq!(peers::make_card(account.phone.device.root(), chain.account(), 1, 25_722, T0, random).err(), Some(Code::UnknownKem));
    assert_eq!(peers::verify_own_card(&chain, &account.phone.card(&chain, 2, random)).err(), Some(Code::KeyMismatch));
}

#[test]
fn a_head_that_changes_the_trusted_set_is_held_back_until_its_statement_is_signed() {
    let random = &mut Counter(7200);
    let mut account = Lined::new(random);
    let chain = account.chain();
    let own = account.phone.device.kid(Role::Biometric).unwrap();
    let recovery = rotate::recovery_kid(&recovery_signing(&ENTROPY).unwrap().public().unwrap()).unwrap();

    // A head that changes neither the set nor the identity has no statement to wait for.
    let last = chain.last();
    let plain = chain.next_members(&last.devices, &last.scopes, Map::new(), T0 + 2).unwrap();
    assert_eq!(account.phone.device.sign_head_on_line(&plain, &chain, &account.line, T0 + 2, random).err(), Some(Code::LineMismatch));

    // The act gives the head only with the statement it asked for, by a signer in the tip's set.
    let members = account.phone.committing(&chain, T0 + 2, random);
    let act = account.phone.device.sign_head_on_line(&members, &chain, &account.line, T0 + 2, random).unwrap();
    assert_eq!(*act.signer(), own, "the key that signed the head's authority signs its statement");
    assert!(!format!("{act:?}").contains("head:"), "an act shows nothing of the head it holds back");
    assert_eq!(act.finish(account.tip()).err(), Some(Code::LineMismatch), "another statement than the one asked for");
    // The words this head commits were not in the set before it: they sign no statement for it.
    let act = account.phone.device.sign_head_on_line(&members, &chain, &account.line, T0 + 2, random).unwrap();
    assert_eq!(act.sign(SigningKey::Ed25519(&recovery_signing(&ENTROPY).unwrap()), random).err(), Some(Code::UnknownKey));
    // Nor does a statement with the right members and a signature that isn't the key's.
    let act = account.phone.device.sign_head_on_line(&members, &chain, &account.line, T0 + 2, random).unwrap();
    // A signed object is its `sig` and then its `body` (rule 7's order), so byte 10 is inside the signature.
    let mut forged = account.phone.statement(act.members());
    forged[10] ^= 1;
    assert_eq!(act.finish(&forged).err(), Some(Code::BadSignature));

    account.commit_words(random);
    let chain = account.chain();
    let update = Statement::decode(account.tip()).unwrap();
    let mut set = vec![own, recovery];
    set.sort_unstable();
    assert_eq!((update.n, update.step, &update.stated.set), (1, Step::Set, &set));
    assert_eq!(chain.line_points().len(), 2);
    let (held, new) = account.line.split_at(1);
    assert_eq!(line::verify_own_line(&chain, held, new, None).unwrap().n, 1);
    // A head whose authority is the committed words (new words, here) has its statement signed by them, and by no other trusted signer.
    let reworded = Phone::rewording(&chain, T0 + 3, random);
    let act = account.phone.device.sign_head_on_line(&reworded, &chain, &account.line, T0 + 3, random).unwrap();
    assert_eq!(*act.signer(), recovery);
    let by_key = account.phone.statement(act.members());
    assert_eq!(act.finish(&by_key).err(), Some(Code::UnknownKey), "the biometric key is in the set, and didn't sign this head's authority");
    let act = account.phone.device.sign_head_on_line(&reworded, &chain, &account.line, T0 + 3, random).unwrap();
    let made = act.sign(SigningKey::Ed25519(&recovery_signing(&ENTROPY).unwrap()), random).unwrap();
    let mut heads = account.heads.clone();
    heads.push(made.head);
    let after = verified(&heads);
    assert_eq!(line::verify_own_line(&after, &account.line, &[made.statement], None).unwrap().n, 2);
    // The check against the chain refuses what the act refused (rule 358): the head's own signer is the words, and the biometric key's
    // statement of the same members states no head it didn't sign, new or held.
    assert_eq!(after.line_points().iter().map(|point| point.signer).collect::<Vec<_>>(), [None, Some(own), Some(recovery)]);
    assert_eq!(line::verify_own_line(&after, &account.line, core::slice::from_ref(&by_key), None).err(), Some(Code::UnknownKey));
    let (whole, none): (Vec<Vec<u8>>, [&[u8]; 0]) = ([account.line.clone(), vec![by_key]].concat(), []);
    assert_eq!(line::verify_own_line(&after, &whole, &none, None).err(), Some(Code::UnknownKey));
    // A tip that doesn't state the chain's last head begins no act: the line lags, and the device reads it again.
    let again = account.phone.committing(&chain, T0 + 3, random);
    assert_eq!(account.phone.device.sign_head_on_line(&again, &chain, &account.line[..1], T0 + 3, random).err(), Some(Code::LineMismatch));
}

#[test]
fn a_rotation_on_a_line_gives_no_head_before_its_handoff() {
    let random = &mut Counter(7300);
    let mut account = Lined::new(random);
    account.commit_words(random);
    let chain = account.chain();
    let device = &account.phone.device;
    let typed = Words::Typed { entropy: &ENTROPY, wrap: None };
    let by_key = plan(T0 + 10, Authority::Biometric, typed);

    // A made-up tip is refused: the served line is checked against the chain, signatures included, before anything is signed on it.
    let stranger = crate::ed25519::Seed::from_bytes(&[0x33; 32]).unwrap();
    let forged = crate::make::sign_object_of(
        ObjectType::PeerLine,
        &line::with_key(
            &line::next_members(&chain, &Statement::decode(&account.line[0]).unwrap(), T0 + 2).unwrap(),
            &Signer::Ed25519(stranger.public().unwrap()),
        )
        .unwrap(),
        SigningKey::Ed25519(&stranger),
        random,
    )
    .unwrap();
    let made_up = [account.line[0].clone(), forged];
    assert_eq!(device.begin_rotation_on_line(&chain, &by_key, &made_up, random).err(), Some(Code::UnknownKey));
    let none: [&[u8]; 0] = [];
    assert_eq!(device.begin_rotation_on_line(&chain, &by_key, &none, random).err(), Some(Code::StaleLine));
    // A stale tip is refused before anyone is asked for a signature.
    assert_eq!(device.begin_rotation_on_line(&chain, &by_key, &account.line[..1], random).err(), Some(Code::LineMismatch));

    let begin = |random: &mut Counter| {
        let pending = device.begin_rotation_on_line(&chain, &by_key, &account.line, random).unwrap();
        let prepared = device.prepare_rotation(&pending).unwrap().unwrap();
        let der = account.phone.der(Role::Biometric, &prepared);
        (pending, prepared, der)
    };
    // The one-step finish can't sign the handoff: it refuses, and the rotation didn't happen.
    let (pending, prepared, der) = begin(random);
    assert_eq!(device.finish_rotation(pending, &chain, Some((&prepared.body, &der)), random).err(), Some(Code::StatementMissing));
    // A second prompt the person cancels ends the act with nothing made.
    let (pending, prepared, der) = begin(random);
    let held = device.hold_rotation(pending, &chain, Some((&prepared.body, &der)), random).unwrap();
    assert!(held.handoff_members().is_some());
    assert!(!format!("{held:?}").contains("head"), "a held rotation shows nothing of its head");
    assert_eq!(device.finish_handoff(held, None).err(), Some(Code::StatementMissing));

    // The signer of the rotate statement signs the handoff: the words, though the tip's set holds their key, sign no handoff a biometric
    // key's rotation waits for.
    let (pending, prepared, der) = begin(random);
    let held = device.hold_rotation(pending, &chain, Some((&prepared.body, &der)), random).unwrap();
    let by_words = line::sign(held.handoff_members().unwrap(), SigningKey::Ed25519(&recovery_signing(&ENTROPY).unwrap()), random).unwrap();
    assert_eq!(held.finish(Some(&by_words)).err(), Some(Code::UnknownKey));

    let (pending, prepared, der) = begin(random);
    let held = device.hold_rotation(pending, &chain, Some((&prepared.body, &der)), random).unwrap();
    let handoff = device.prepare_handoff(&held).unwrap().unwrap();
    let signature = account.phone.der(Role::Biometric, &handoff);
    let rotated = device.finish_handoff(held, Some((&handoff.body, &signature))).unwrap();
    let (handoff, card) = (rotated.handoff.clone().unwrap(), rotated.card.clone().unwrap());

    let mut heads = account.heads.clone();
    heads.push(rotated.head.clone());
    let after = verified(&heads);
    let statement = Statement::decode(&handoff).unwrap();
    assert_eq!((statement.n, statement.step, statement.was), (2, Step::Rotate, Some(*chain.identity())));
    assert_eq!(statement.stated.identity, *after.identity());
    assert_eq!(statement.stated.head, line::head_name(&after.head().unwrap()).unwrap());
    assert_eq!((statement.stated.rotations, statement.stated.floor), (1, 2));
    assert_eq!(statement.key, Signer::Es256(*device.key(Role::Biometric).unwrap()), "the signer of the rotate statement signs the handoff");
    assert_eq!(line::verify_own_line(&after, &account.line, core::slice::from_ref(&handoff), None).unwrap().n, 2);
    let own_card = peers::verify_own_card(&after, &card).unwrap();
    assert_eq!(own_card.epoch, 2, "the card is the peers rotation epoch's, signed by the new identity");
    assert_eq!(peers::verify_own_card(&chain, &card).err(), Some(Code::BadSignature), "and by no key of the chain before");

    // A contact pinned before the rotation takes the new identity by walking the handoff, and never without it.
    let pin = pinned_at(&account.line[0], &account.line[1], 1);
    let line = [account.line[1].as_slice(), handoff.as_slice()];
    let served = Served { first: Some(&account.line[0]), line: &line, card: Some(&card) };
    let person = peers::verify_person(after.account(), &served, Some(&pin), None, Handoffs::Followed).unwrap();
    assert_eq!((person.pinned.identity, person.pinned.rotations, person.pinned.n), (*after.identity(), 1, 2));
    // Anyone but a full device leaves the handoff: the walk stops before it, the contact is moved, and no card is taken.
    let left = peers::verify_person(after.account(), &served, Some(&pin), None, Handoffs::Left).unwrap();
    assert!(left.moved && left.card.is_none());
    assert_eq!((left.pinned.identity, left.pinned.rotations, left.pinned.n), (*chain.identity(), 0, 1));
    assert!(!person.moved);
    let hidden = Served { line: &line[..1], ..served };
    assert_eq!(peers::verify_person(after.account(), &hidden, Some(&pin), None, Handoffs::Followed).err(), Some(Code::BadSignature));

    // The words rotate the same account: the recovery key signs the handoff in the core, in the same act.
    let by_words = plan(T0 + 10, Authority::Words, typed);
    let pending = device.begin_rotation_on_line(&chain, &by_words, &account.line, random).unwrap();
    assert!(device.prepare_rotation(&pending).unwrap().is_none());
    let rotated = device.finish_rotation(pending, &chain, None, random).unwrap();
    let handoff = Statement::decode(rotated.handoff.as_ref().unwrap()).unwrap();
    assert_eq!(handoff.key, Signer::Ed25519(recovery_signing(&ENTROPY).unwrap().public().unwrap()));
    let mut heads = account.heads.clone();
    heads.push(rotated.head.clone());
    assert_eq!(line::verify_own_line(&verified(&heads), &account.line, &[rotated.handoff.unwrap()], None).unwrap().n, 2);
    assert!(rotated.card.is_some());

    // An account with no line rotates as it did: no handoff, and no card.
    let plain = device.begin_rotation(&chain, &by_key, random).unwrap();
    let prepared = device.prepare_rotation(&plain).unwrap().unwrap();
    let der = account.phone.der(Role::Biometric, &prepared);
    let rotated = device.finish_rotation(plain, &chain, Some((&prepared.body, &der)), random).unwrap();
    assert!(rotated.handoff.is_none() && rotated.card.is_none());
}

#[test]
fn a_chain_says_the_same_for_its_line_until_its_set_changes_or_it_rotates() {
    let random = &mut Counter(7400);
    let mut account = Lined::new(random);
    let chain = account.chain();
    // A plain head that adds a `peers` epoch moves nothing a line states.
    let last = chain.last();
    let mut scopes = last.scopes.clone();
    let turned = crate::object::EpochEntry {
        epoch: 2,
        from: T0 + 100,
        pk: Recipient::derive(KEM_X25519.into(), account.phone.device.root().data_key().unwrap().scope_secret(PEERS_SCOPE, 2).unwrap().expose())
            .unwrap()
            .public()
            .to_vec(),
        ..scopes.iter().find(|entry| entry.scope == PEERS_SCOPE).unwrap().clone()
    };
    scopes.push(turned);
    let turning = account.phone.device.sign_head(&chain.next_members(&last.devices, &scopes, Map::new(), T0 + 2).unwrap(), random).unwrap();
    account.heads.push(turning);
    let chain = account.chain();
    assert_eq!(chain.line_points().len(), 1);
    let held: [&[u8]; 0] = [];
    assert_eq!(line::verify_own_line(&chain, &held, &account.line, None).unwrap().n, 0);
    assert!(chain.bytes() > 0);
    // Committing words changes the set: one more point, at that head.
    account.commit_words(random);
    let chain = account.chain();
    let points = chain.line_points();
    assert_eq!(points.iter().map(|point| (point.seq, point.rotation)).collect::<Vec<_>>(), [(0, false), (2, false)]);
    assert_eq!(points[1].stated.set.len(), 2);
    assert!(points[1].stated.set.windows(2).all(|pair| pair[0] < pair[1]), "a set is in increasing order of its key ids");
}

/// A sub-intent of the phone's naming `peers` at `epoch`, as an activation takes it, and the keyring its keys give.
fn peers_keys(phone: &Phone, chain: &Chain, epoch: u32, random: &mut dyn Random) -> Keyring {
    let activation = Activation::generate(random).unwrap();
    let mut nonce = [0u8; 16];
    random.fill(&mut nonce).unwrap();
    let members = Map::new()
        .with("kind", Value::text("sub"))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("scopes", Value::Array(vec![ScopeEpoch { scope: String::from(PEERS_SCOPE), epoch }.to_value().unwrap()]))
        .unwrap()
        .with("nbf", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap()
        .with("exp", Value::Int(i64::try_from(T0 + 3_600_000).unwrap()))
        .unwrap()
        .with("nonce", Value::bytes(&nonce))
        .unwrap()
        .with("reads", Value::Int(100))
        .unwrap()
        .with("aud", Value::bytes(activation.id()))
        .unwrap()
        .with("parent", Value::bytes(&[7u8; 32]))
        .unwrap();
    let intent = phone.sign(ObjectType::Intent, &members, Role::Background).unwrap();
    let sealed = phone.device.seal_intent_keys(activation.key_object(), &intent, random).unwrap();
    let (verified, keys) = verify::open_intent_keys(chain, &intent, T0 + 60, &activation, &sealed).unwrap();
    let mut keyring = Keyring::default();
    keyring.add(keys, &Source::of(&verified.id, &verified.body, None, None).unwrap()).unwrap();
    keyring
}

#[test]
#[expect(clippy::too_many_lines, reason = "one item from its sealing to every call that refuses it: each step takes what the one before it made")]
fn a_sylo_signs_and_seals_an_item_only_with_the_secret_of_its_own_newest_card() {
    let random = &mut Counter(7500);
    let (ana, ben) = (Lined::new(random), Lined::new(random));
    let (ana_chain, ben_chain) = (ana.chain(), ben.chain());
    let (ana_card, ben_card) = (ana.phone.card(&ana_chain, 1, random), ben.phone.card(&ben_chain, 1, random));

    // Ben's phone checks Ana at first sight and signs a pin of what the check gives; his Sylo takes the pin against its own chain.
    let served = Served { first: Some(&ana.line[0]), line: &[], card: Some(&ana_card) };
    let person = peers::verify_person(ana_chain.account(), &served, None, None, Handoffs::Followed).unwrap();
    let says = person.pinned;
    let int = |value: u32| Value::Int(i64::from(value));
    let members = Map::new()
        .with("account", Value::bytes(ben_chain.account()))
        .unwrap()
        .with("own", int(ben_chain.rotations()))
        .unwrap()
        .with("contact", Value::bytes(ana_chain.account()))
        .unwrap()
        .with("first", Value::bytes(&says.first))
        .unwrap()
        .with("n", int(says.n))
        .unwrap()
        .with("line", Value::bytes(&says.line))
        .unwrap()
        .with("rotations", int(says.rotations))
        .unwrap()
        .with("identity", Value::bytes(&says.identity))
        .unwrap()
        .with("floor", int(says.floor))
        .unwrap()
        .with("epoch", int(says.epoch))
        .unwrap()
        .with("at", Value::Int(i64::try_from(T0 + 6).unwrap()))
        .unwrap();
    for role in PHONE {
        let pin = ben.phone.sign(ObjectType::ContactPin, &members, role).unwrap();
        let taken = peers::verify_contact_pin(&ben_chain, &pin, None).unwrap();
        assert_eq!((taken.contact, taken.pinned, taken.role), (*ana_chain.account(), says, role));
        assert_eq!(peers::verify_contact_pin(&ana_chain, &pin, None).err(), Some(Code::WrongAccount));
    }

    // Ana's Sylo holds her `peers` secret under a sub-intent her phone signed, and seals an item to Ben's card with it.
    let (ana_keys, ben_keys) = (peers_keys(&ana.phone, &ana_chain, 1, random), peers_keys(&ben.phone, &ben_chain, 1, random));
    let id = [0x1d; 16];
    let item = Item { from: ana_chain.account(), to: ben_chain.account(), id: &id, kind: "note", at: T0 + 100, exp: T0 + 100_000, body: b"see you at eight" };
    let sealed = ana_keys.seal_peer_item(&ana_chain, &ana_card, &item, &ben_card, T0 + 100, random).unwrap();
    let shown = format!("{sealed:?}");
    assert_eq!(shown, "SealedItem { .. }", "a sealed item shows nothing of the words it keeps");
    let SealedItem { envelope, item: signed } = sealed;
    assert!(envelope.len() < 65_536);
    // What the sender keeps is the signed item itself: it checks under her card, and it is what the envelope holds.
    let kept = peers::check_peer_item(&signed, &ana_card).unwrap();
    assert_eq!((kept.from, kept.to, kept.id, kept.at, kept.exp, kept.epoch), (*item.from, *item.to, id, item.at, item.exp, 1));
    let plain = |envelope: &[u8]| {
        let recipient =
            Recipient::derive(KEM_X25519.into(), ben.phone.device.root().data_key().unwrap().scope_secret(PEERS_SCOPE, 1).unwrap().expose()).unwrap();
        let ctx = Header::decode(envelope).unwrap().ctx;
        envelope::open_with(&recipient, KEM_X25519.into(), &ctx, Authentication::Optional, envelope).unwrap().plaintext
    };
    assert_eq!(plain(&envelope).as_slice(), signed.as_slice());
    // The same item sealed again under the same epoch, as after a `stale_key`, is another envelope around the very same signed item.
    let again = ana_keys.seal_peer_item(&ana_chain, &ana_card, &item, &ben_card, T0 + 200, random).unwrap();
    assert_ne!(again.envelope, envelope);
    assert_eq!(again.item, signed);
    let shown = format!("{item:?}");
    assert!(!shown.contains("note") && !shown.contains("body"), "an item to seal shows neither its kind nor its body: {shown}");
    let opening = Opening {
        account: ben_chain.account(),
        from: ana_chain.account(),
        cards: SenderCards { newest: &ana_card, earlier: None },
        floor: 0,
        stored: T0 + 200,
        now: T0 + 300,
    };
    let opened = ben_keys.open_peer_item(&ben_chain, &envelope, &opening).unwrap();
    assert_eq!((opened.from, opened.id, opened.kind.as_str(), opened.body.as_slice()), (*ana_chain.account(), id, "note", b"see you at eight".as_slice()));
    assert_eq!(opened.item.as_slice(), signed.as_slice(), "the receiver keeps the very bytes the sender signed");
    let shown = format!("{opened:?}");
    assert!(!shown.contains("note") && !shown.contains("body"), "an opened item shows neither its kind nor its body: {shown}");
    // The plain secret opens it the same way, and nobody else's does.
    let secret = ben.phone.device.root().data_key().unwrap().scope_secret(PEERS_SCOPE, 1).unwrap();
    assert_eq!(peers::open_item(secret.expose(), KEM_X25519.into(), &envelope, &opening).unwrap().id, id);
    assert_eq!(ana_keys.open_peer_item(&ana_chain, &envelope, &Opening { account: ana_chain.account(), ..opening }).err(), Some(Code::WrongRecipient));
    assert_eq!(ben_keys.open_peer_item(&ana_chain, &envelope, &opening).err(), Some(Code::WrongAccount));

    // An item for one account is never sealed to another's card.
    assert_eq!(ana_keys.seal_peer_item(&ana_chain, &ana_card, &item, &ana_card, T0 + 100, random).err(), Some(Code::WrongAccount));
    // No general call serves `peers`: an item is made and opened by its own two calls alone, and the recipient's authentication key is
    // never used (rules 344 and 345).
    let ctx = Map::new().with("use", Value::text("record")).unwrap();
    assert_eq!(ben_keys.open(&ben_chain, PEERS_SCOPE, &ctx, &envelope, T0 + 300).err(), Some(Code::Internal));
    assert_eq!(ben_keys.seal(&ben_chain, PEERS_SCOPE, &ctx, b"x", T0 + 300, random).err(), Some(Code::Internal));
    assert_eq!(ben_keys.rewrap(&ben_chain, PEERS_SCOPE, &ctx, &envelope, T0 + 300, random).err(), Some(Code::Internal));
    assert_eq!(ben_keys.seal_waiting(&ben_chain, PEERS_SCOPE, &ctx, &envelope, T0 + 300, random).err(), Some(Code::Internal));
    let root = ben.phone.device.root();
    assert_eq!(root.open(&ben_chain, PEERS_SCOPE, &ctx, &envelope, Authentication::Required).err(), Some(Code::Internal));
    assert_eq!(root.seal(&ben_chain, PEERS_SCOPE, &ctx, b"x", T0 + 300, random).err(), Some(Code::Internal));
    assert_eq!(root.open_part(&ben_chain, PEERS_SCOPE, "c_1", &envelope).err(), Some(Code::Internal));
    assert_eq!(root.open_part(&ben_chain, crate::pod::SCOPE, "c_1", &envelope).err(), Some(Code::Internal));
    // Nor does a home's release carry it: a home runtime gets it as a cloud Sylo does, from a device, under a sub-intent.
    let peers_epoch = [ScopeEpoch { scope: String::from(PEERS_SCOPE), epoch: 1 }];
    let runtime = Activation::generate(random).unwrap();
    assert_eq!(root.seal_home_release(&ben_chain, runtime.key_object(), &[4; 32], &peers_epoch, random).err(), Some(Code::ScopeNotGranted));
    // A card that isn't the sender's is told before a key that isn't held (rule 353).
    let foreign = Opening { cards: SenderCards { newest: &ben_card, earlier: None }, ..opening };
    assert_eq!(Keyring::default().open_peer_item(&ben_chain, &envelope, &foreign).err(), Some(Code::WrongAccount));
    assert_eq!(peers::open_item(&[9; 32], KEM_X25519.into(), &envelope, &foreign).err(), Some(Code::WrongAccount));
    // A Sylo signs as its own account alone, under its own card alone, and never without the secret of that card's epoch.
    let as_ben = Item { from: ben_chain.account(), to: ana_chain.account(), ..item };
    assert_eq!(ana_keys.seal_peer_item(&ana_chain, &ana_card, &as_ben, &ben_card, T0 + 100, random).err(), Some(Code::WrongAccount));
    assert_eq!(ana_keys.seal_peer_item(&ana_chain, &ben_card, &item, &ben_card, T0 + 100, random).err(), Some(Code::WrongAccount));
    assert_eq!(Keyring::default().seal_peer_item(&ana_chain, &ana_card, &item, &ben_card, T0 + 100, random).err(), Some(Code::ScopeNotGranted));
    assert_eq!(
        ana_keys.seal_peer_item(&ana_chain, &ana_card, &item, &ben_card, T0 + 3_600_000, random).err(),
        Some(Code::ScopeNotGranted),
        "past its intent's exp"
    );
    // A card whose `spk` isn't the peer signing key of the secret held is refused before anything is signed under it (rule 347).
    let other = Map::new()
        .with("account", Value::bytes(ana_chain.account()))
        .unwrap()
        .with("epoch", Value::Int(1))
        .unwrap()
        .with("kem", Value::Int(KEM_X25519.into()))
        .unwrap()
        .with("pk", Value::bytes(&ana_chain.epoch_entry(PEERS_SCOPE, 1).unwrap().pk))
        .unwrap()
        .with("spk", Value::bytes(&peers::peer_signing(&[9; 32]).unwrap().public().unwrap()))
        .unwrap()
        .with("at", Value::Int(i64::try_from(T0).unwrap()))
        .unwrap();
    let wrong_spk = crate::make::sign_object_of(ObjectType::PeerCard, &other, SigningKey::Ed25519(&ana.phone.device.identity().unwrap()), random).unwrap();
    assert!(peers::verify_own_card(&ana_chain, &wrong_spk).is_ok(), "no verifier can tell that an spk isn't its epoch's");
    assert_eq!(ana_keys.seal_peer_item(&ana_chain, &wrong_spk, &item, &ben_card, T0 + 100, random).err(), Some(Code::KeyMismatch));
    assert_eq!(hash::object_id(&envelope).unwrap().len(), 32);
}

/// A signed item of `members` under the `peers` secret of the phone's epoch 1, as a Sylo signs one before it seals it.
fn signed_item(phone: &Phone, from: &[u8; 32], to: &[u8; 32], body: &[u8], random: &mut dyn Random) -> Vec<u8> {
    let time = |at: u64| Value::Int(i64::try_from(at).unwrap());
    let members = Map::new()
        .with("from", Value::bytes(from))
        .unwrap()
        .with("to", Value::bytes(to))
        .unwrap()
        .with("id", Value::bytes(&[0x1d; 16]))
        .unwrap()
        .with("kind", Value::text("note"))
        .unwrap()
        .with("at", time(T0 + 100))
        .unwrap()
        .with("exp", time(T0 + 100_000))
        .unwrap()
        .with("epoch", Value::Int(1))
        .unwrap()
        .with("body", Value::bytes(body))
        .unwrap();
    let secret = phone.device.root().data_key().unwrap().scope_secret(PEERS_SCOPE, 1).unwrap();
    let key = peers::peer_signing(secret.expose()).unwrap();
    crate::make::sign_object_of(ObjectType::PeerItem, &members, SigningKey::Ed25519(&key), random).unwrap()
}

#[test]
fn a_signed_item_is_checked_against_one_card_with_no_key() {
    let random = &mut Counter(7550);
    let (ana, ben) = (Lined::new(random), Lined::new(random));
    let (ana_chain, ben_chain) = (ana.chain(), ben.chain());
    let (ana_card, ben_card) = (ana.phone.card(&ana_chain, 1, random), ben.phone.card(&ben_chain, 1, random));
    let item = signed_item(&ana.phone, ana_chain.account(), ben_chain.account(), b"see you at eight", random);

    // What the signature covers, but the words; and long after the item's `exp`, since no clock is asked.
    let checked = peers::check_peer_item(&item, &ana_card).unwrap();
    assert_eq!((checked.from, checked.to, checked.id), (*ana_chain.account(), *ben_chain.account(), [0x1d; 16]));
    assert_eq!((checked.kind.as_str(), checked.at, checked.exp, checked.epoch), ("note", T0 + 100, T0 + 100_000, 1));
    let shown = format!("{checked:?}");
    assert!(!shown.contains("note"), "a checked item doesn't show its kind: {shown}");

    // The other account's card, the receiver's own included, is no card of the item's `from`.
    assert_eq!(peers::check_peer_item(&item, &ben_card).err(), Some(Code::WrongAccount));
    // An item signed with another account's key that names this one as `from` fails under this one's card.
    let forged = signed_item(&ben.phone, ana_chain.account(), ben_chain.account(), b"see you at eight", random);
    assert_eq!(peers::check_peer_item(&forged, &ana_card).err(), Some(Code::BadSignature));
    // Other words under the same signature: one letter of the body changed, wherever the item holds it.
    let mut other = item.clone();
    let words = other.windows(5).position(|window| window == b"eight").unwrap();
    other[words] = b'E';
    assert_eq!(peers::check_peer_item(&other, &ana_card).err(), Some(Code::BadSignature));
    // The card is decoded first, then the item.
    assert_eq!(peers::check_peer_item(&ana_card, &[0]).err(), Some(Code::Malformed));
    assert_eq!(peers::check_peer_item(&ana_card, &ana_card).err(), Some(Code::WrongType));
    assert_eq!(peers::check_peer_item(&[0], &ana_card).err(), Some(Code::Malformed));
}

#[test]
fn after_a_rotation_an_item_sealed_before_opens_through_the_link_and_the_old_keys_sign_nothing() {
    let random = &mut Counter(7600);
    let (mut ana, ben) = (Lined::new(random), Lined::new(random));
    ana.commit_words(random);
    let (before, ben_chain) = (ana.chain(), ben.chain());
    let (old_card, ben_card) = (ana.phone.card(&before, 1, random), ben.phone.card(&ben_chain, 1, random));
    let ben_keys = peers_keys(&ben.phone, &ben_chain, 1, random);
    let old_keys = peers_keys(&ana.phone, &before, 1, random);
    let id = [0x2e; 16];
    let to_ana = Item { from: ben_chain.account(), to: before.account(), id: &id, kind: "note", at: T0 + 100, exp: T0 + 900_000, body: b"before" };
    let waiting = ben_keys.seal_peer_item(&ben_chain, &ben_card, &to_ana, &old_card, T0 + 100, random).unwrap().envelope;
    let from_ana = Item { from: before.account(), to: ben_chain.account(), id: &id, kind: "note", at: T0 + 100, exp: T0 + 900_000, body: b"old keys" };
    let SealedItem { envelope: stale, item: original } = old_keys.seal_peer_item(&before, &old_card, &from_ana, &ben_card, T0 + 100, random).unwrap();

    // Ana rotates with the words: the handoff and the new card come with the head.
    let typed = Words::Typed { entropy: &ENTROPY, wrap: None };
    let pending = ana.phone.device.begin_rotation_on_line(&before, &plan(T0 + 200, Authority::Words, typed), &ana.line, random).unwrap();
    let rotated = ana.phone.device.finish_rotation(pending, &before, None, random).unwrap();
    ana.heads.push(rotated.head.clone());
    ana.line.push(rotated.handoff.clone().unwrap());
    let new_card = rotated.card.clone().unwrap();
    let phone = Phone { device: rotated.device, keys: ana.phone.keys };
    let after = verified(&ana.heads);

    // Her Sylo holds only the new epoch's secret, and opens what was sealed to the old one through the rotation's link.
    let new_keys = peers_keys(&phone, &after, 2, random);
    let opening = Opening {
        account: after.account(),
        from: ben_chain.account(),
        cards: SenderCards { newest: &ben_card, earlier: None },
        floor: 0,
        stored: T0 + 150,
        now: T0 + 300,
    };
    assert_eq!(new_keys.open_peer_item(&after, &waiting, &opening).unwrap().body.as_slice(), b"before");
    // It signs under the new card alone: the old card is the replaced identity's, and the old epoch's secret is refused when released.
    assert_eq!(new_keys.seal_peer_item(&after, &old_card, &from_ana, &ben_card, T0 + 300, random).err(), Some(Code::OldIdentity));
    // The same item sealed again is signed anew under the new card's epoch (rule 354): the original can't be made again, and each checks
    // under the card of its own epoch alone.
    let anew = new_keys.seal_peer_item(&after, &new_card, &from_ana, &ben_card, T0 + 300, random).unwrap().item;
    assert_ne!(anew, original);
    assert_eq!(peers::check_peer_item(&anew, &new_card).unwrap().epoch, 2);
    assert_eq!(peers::check_peer_item(&original, &old_card).unwrap().epoch, 1);
    assert_eq!(peers::check_peer_item(&original, &new_card).err(), Some(Code::StaleSenderKey));

    // Ben, once his phone walked the handoff, refuses what the old peer signing key signed: below the floor, whatever the grace would say.
    let line: Vec<&[u8]> = ana.line.iter().skip(1).map(Vec::as_slice).collect();
    let served = Served { first: Some(&ana.line[0]), line: &line, card: Some(&new_card) };
    let person = peers::verify_person(after.account(), &served, Some(&pinned_at(&ana.line[0], &ana.line[1], 1)), None, Handoffs::Followed).unwrap();
    assert_eq!((person.pinned.floor, person.pinned.epoch), (2, 2));
    let reading = |cards: SenderCards<'_>, floor: u32| {
        let opening = Opening { account: ben_chain.account(), from: after.account(), cards, floor, stored: T0 + 150, now: T0 + 300 };
        ben_keys.open_peer_item(&ben_chain, &stale, &opening).map(|item| item.id)
    };
    let moved = SenderCards { newest: &new_card, earlier: Some((&old_card, T0 + 150)) };
    assert_eq!(reading(moved, person.pinned.floor).err(), Some(Code::RotatedEpoch));
    // Before he took the handoff he still takes it: the stated residual.
    assert_eq!(reading(SenderCards { newest: &old_card, earlier: None }, 0).ok(), Some(id));
}

#[test]
fn only_a_sub_intent_names_peers() {
    let random = &mut Counter(7700);
    let (phone, heads) = Phone::new(random);
    let chain = verified(&heads);
    let scoped = |kind: &str, extra: &[(&str, Value)]| {
        let mut members = Map::new()
            .with("kind", Value::text(kind))
            .unwrap()
            .with("account", Value::bytes(chain.account()))
            .unwrap()
            .with("bundle", Value::bytes(&chain.head().unwrap()))
            .unwrap()
            .with("scopes", Value::Array(vec![ScopeEpoch { scope: String::from(PEERS_SCOPE), epoch: 1 }.to_value().unwrap()]))
            .unwrap()
            .with("nbf", Value::Int(i64::try_from(T0).unwrap()))
            .unwrap()
            .with("exp", Value::Int(i64::try_from(T0 + 3_600_000).unwrap()))
            .unwrap()
            .with("nonce", Value::bytes(&[3; 16]))
            .unwrap()
            .with("reads", Value::Int(10))
            .unwrap();
        for (name, value) in extra {
            members.insert(name, value.clone()).unwrap();
        }
        members
    };
    let aud = ("aud", Value::bytes(&[1; 32]));
    let sub = scoped("sub", &[aud.clone(), ("parent", Value::bytes(&[2; 32]))]);
    assert!(phone.sign(ObjectType::Intent, &sub, Role::Background).is_ok());
    let schedule = Value::Map(Map::new().with("rrule", Value::text("FREQ=DAILY")).unwrap());
    let routine = scoped("routine", &[("routine", Value::text("AAECAwQFBgcICQoLDA0ODw")), ("schedule", schedule), ("releases", Value::Int(1))]);
    let task = scoped("task", &[("task", Value::text("AAECAwQFBgcICQoLDA0ODw")), ("releases", Value::Int(1))]);
    for (members, role) in [(scoped("session", &[aud]), Role::Background), (routine, Role::Biometric), (task, Role::Biometric)] {
        assert_eq!(phone.sign(ObjectType::Intent, &members, role).err(), Some(Code::InvalidObject));
    }
    // A sub-intent is the one intent that names it, and no home's release is made under one: a keeper asked for it releases nothing.
    let signed = phone.sign(ObjectType::Intent, &sub, Role::Background).unwrap();
    assert_eq!(phone.device.root().home_release_scopes(&chain, &signed).err(), Some(Code::ScopeNotGranted));
    // Nor is a deposit made for it, whatever its kind (rule 344).
    assert_eq!(phone.device.root().deposit(&[9; 32], &signed, random).err(), Some(Code::ScopeNotGranted));
}

#[test]
fn a_line_is_started_over_by_a_later_first_statement_that_is_not_ahead_of_the_clock_that_stores_it() {
    let random = &mut Counter(7800);
    let (phone, heads) = Phone::new(random);
    let chain = verified(&heads);
    let first = phone.statement(&line::first_members(&chain, T0 + 1, None).unwrap());
    // A device whose clock is behind still times its new statement after the one it replaces.
    let again = phone.statement(&line::first_members(&chain, T0 - 5, Some(&first)).unwrap());
    assert_eq!(Statement::decode(&again).unwrap().at, T0 + 2);
    let held = [first];
    assert!(line::verify_own_line(&chain, &held, &[again], Some(T0)).unwrap().replaced);
    // One signed more than two minutes ahead of the clock that stores it is refused, held line or none: nothing later could replace it.
    let ahead = [phone.statement(&line::first_members(&chain, T0 + 120_002, None).unwrap())];
    let none: [Vec<u8>; 0] = [];
    assert_eq!(line::verify_own_line(&chain, &held, &ahead, Some(T0 + 1)).err(), Some(Code::NotYetValid));
    assert_eq!(line::verify_own_line(&chain, &none, &ahead, Some(T0 + 1)).err(), Some(Code::NotYetValid));
    assert!(line::verify_own_line(&chain, &held, &ahead, Some(T0 + 2)).unwrap().replaced);
    // A statement to replace is a statement 0 of this account, and one at the last time there is leaves no later one to make.
    let last = phone.statement(&line::first_members(&chain, (1 << 53) - 1, None).unwrap());
    assert_eq!(line::first_members(&chain, T0, Some(&last)).err(), Some(Code::InvalidObject));
    // A reader that stores nothing gives no clock.
    assert_eq!(line::verify_own_line(&chain, &none, &ahead, None).unwrap().n, 0);
}

#[test]
fn a_line_is_signed_after_its_first_statement_by_each_heads_own_signer() {
    let random = &mut Counter(7950);
    let mut account = Lined::new(random);
    account.commit_words(random);
    let chain = account.chain();
    let device = &account.phone.device;
    let own = device.kid(Role::Biometric).unwrap();
    let words = recovery_signing(&ENTROPY).unwrap();
    let none: [&[u8]; 0] = [];
    // A line the words begin once they are committed: a statement 0 at that head, by a signer of the set it states.
    let begun = [line::sign(&line::first_members(&chain, T0 + 3, None).unwrap(), SigningKey::Ed25519(&words), random).unwrap()];
    assert_eq!(line::verify_own_line(&chain, &none, &begun, None).unwrap().n, 0);
    // The phone's key rotates on it, and signs the handoff. The words sign the same members: they are in the set before the rotation.
    let by_key = plan(T0 + 10, Authority::Biometric, Words::Typed { entropy: &ENTROPY, wrap: None });
    let pending = device.begin_rotation_on_line(&chain, &by_key, &begun, random).unwrap();
    let prepared = device.prepare_rotation(&pending).unwrap().unwrap();
    let der = account.phone.der(Role::Biometric, &prepared);
    let held = device.hold_rotation(pending, &chain, Some((&prepared.body, &der)), random).unwrap();
    let by_words = line::sign(held.handoff_members().unwrap(), SigningKey::Ed25519(&words), random).unwrap();
    let handoff = device.prepare_handoff(&held).unwrap().unwrap();
    let signature = account.phone.der(Role::Biometric, &handoff);
    let rotated = device.finish_handoff(held, Some((&handoff.body, &signature))).unwrap();
    let mut heads = account.heads.clone();
    heads.push(rotated.head.clone());
    let after = verified(&heads);
    assert_eq!(after.line_points().iter().map(|point| point.signer).collect::<Vec<_>>(), [None, Some(own), Some(own)]);

    // The true line is taken, though another signer than the rotation's signed its statement 0.
    let genuine = [begun[0].clone(), rotated.handoff.clone().unwrap()];
    assert_eq!(line::verify_own_line(&after, &genuine, &none, None).unwrap().n, 1);
    assert_eq!(line::verify_own_line(&after, &genuine[..1], &genuine[1..], None).unwrap().n, 1);
    // The words' handoff follows the statement before it as rule 356 asks, which is all a contact can check; on the account's own chain
    // it is refused, held or new: the rotation head's signer is the phone's key.
    let made_up = [begun[0].clone(), by_words];
    Statement::decode(&made_up[1]).unwrap().check_next(&Statement::decode(&made_up[0]).unwrap()).unwrap();
    assert_eq!(line::verify_own_line(&after, &made_up, &none, None).err(), Some(Code::UnknownKey));
    assert_eq!(line::verify_own_line(&after, &made_up[..1], &made_up[1..], None).err(), Some(Code::UnknownKey));
    // So no device signs on such a tip (rule 357).
    assert_eq!(line::tip_of(&after, &made_up).err(), Some(Code::UnknownKey));
    assert_eq!(line::tip_of(&after, &genuine).unwrap().n, 1);
}

#[test]
fn a_first_id_from_a_link_or_a_proof_binds_the_line_at_first_sight_and_against_a_pin() {
    let random = &mut Counter(7900);
    let (ana, other) = (Lined::new(random), Lined::new(random));
    let ana_chain = ana.chain();
    let card = ana.phone.card(&ana_chain, 1, random);
    let first_id = Statement::decode(&ana.line[0]).unwrap().id;
    let served = Served { first: Some(&ana.line[0]), line: &[], card: Some(&card) };
    let check = |served: &Served<'_>, pin: Option<&Pinned>, first_id: Option<&[u8]>| {
        peers::verify_person(ana_chain.account(), served, pin, first_id, Handoffs::Followed).map(|person| person.pinned.first)
    };
    // The right first id is taken, as is none (a test pair's reader), and the check gives that id as `first`.
    assert_eq!(check(&served, None, Some(&first_id)), Ok(first_id));
    assert_eq!(check(&served, None, None), Ok(first_id));
    // Another is `contact_mismatch`, before the statement is checked further: even a line of another account's own first statement.
    let mut changed = first_id;
    changed[0] ^= 0x01;
    assert_eq!(check(&served, None, Some(&changed)), Err(Code::ContactMismatch));
    // A first id of the wrong size is `invalid_object` before anything else, a line too long included.
    let long: Vec<&[u8]> = vec![ana.line[0].as_slice(); 257];
    let too_long = Served { first: Some(&ana.line[0]), line: &long, card: None };
    assert_eq!(check(&too_long, None, Some(&first_id[..31])), Err(Code::InvalidObject));
    assert_eq!(check(&too_long, None, Some(&first_id)), Err(Code::TooLarge));
    // With a pin: the pin's own first id is taken; another is `contact_mismatch`, and a short one `invalid_object`.
    let pin = pinned_at(&ana.line[0], &ana.line[0], 1);
    assert_eq!(check(&served, Some(&pin), Some(&first_id)), Ok(first_id));
    assert_eq!(check(&served, Some(&pin), Some(&changed)), Err(Code::ContactMismatch));
    assert_eq!(check(&too_long, Some(&pin), Some(&first_id[..31])), Err(Code::InvalidObject));
    // A line that checks on its own but isn't the one the reader was told of: `contact_mismatch`, where without the first id it passed.
    let other_chain = other.chain();
    let elsewhere = Served { first: Some(&other.line[0]), line: &[], card: None };
    let first_sight = |first_id: Option<&[u8]>| peers::verify_person(other_chain.account(), &elsewhere, None, first_id, Handoffs::Followed).err();
    assert_eq!(first_sight(None), None);
    assert_eq!(first_sight(Some(&first_id)), Some(Code::ContactMismatch));
}
