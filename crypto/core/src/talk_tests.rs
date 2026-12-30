//! Talk beyond its vectors (crypto objects spec, rules 371 to 376): the plain head that adds the name `talk-box`, what keeps that name out of
//! everything else, the keys a device makes in one act, the record that keeps them across a rotation, and the card two accounts check.

use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::cbor::{self, Map, Value};
use crate::chain::Chain;
use crate::check::{ScopeEpoch, TALK_BOX, is_scope_text};
use crate::ed25519::Seed;
use crate::envelope::{self, Authentication};
use crate::error::Code;
use crate::hash::{self, HASH_LEN, Tag};
use crate::kem::{KEM_X25519, Recipient};
use crate::keyring::Keyring;
use crate::keys::Activation;
use crate::object::{self, EpochEntry, ObjectType};
use crate::peers::{Handoffs, Pinned, Served, verify_person};
use crate::peers_tests::{ENTROPY, Lined, pinned_at, plan, verified};
use crate::platform::PlatformDevice;
use crate::random::Random;
use crate::root::Root;
use crate::rotate::{Authority, HeadKind, Plan, Words};
use crate::secret::Secret;
use crate::talk::{self, Keys, Number, Reader, ServedRecord};
use crate::test_support::{Counter, T0};
use crate::vault_items;

/// When the tests' accounts have their vault and their first `talk-box` epoch.
pub(crate) const READY: u64 = T0 + 1000;

/// The entry of `epoch` of `talk-box` whose key `root` gives, current from `from`.
fn entry(root: &Root, epoch: u32, from: u64) -> EpochEntry {
    let secret = root.data_key().unwrap().scope_secret(TALK_BOX, epoch).unwrap();
    let recipient = Recipient::derive(KEM_X25519.into(), secret.expose()).unwrap();
    EpochEntry { scope: String::from(TALK_BOX), epoch, kem: KEM_X25519, pk: recipient.public().to_vec(), from }
}

/// The plain head after the account's last that lists `added` too: rule 371's first epoch when `added` is the account's own epoch 1.
fn listing(account: &Lined, added: EpochEntry, at: u64, random: &mut dyn Random) -> Vec<u8> {
    let chain = account.chain();
    let last = chain.last();
    let mut scopes = last.scopes.clone();
    let place = scopes.partition_point(|listed| listed.scope.as_bytes() <= added.scope.as_bytes());
    scopes.insert(place, added);
    account.phone.device.sign_head(&chain.next_members(&last.devices, &scopes, Map::new(), at).unwrap(), random).unwrap()
}

/// An account with a line, committed words, a vault and its first `talk-box` epoch.
pub(crate) fn talker(random: &mut dyn Random) -> Lined {
    let mut account = Lined::new(random);
    account.commit_words(random);
    let vault = account.phone.device.root().vault_head(&account.chain(), T0 + 3, T0 + 3, random).unwrap();
    account.heads.push(vault);
    let first = listing(&account, entry(account.phone.device.root(), 1, T0 + 4), T0 + 4, random);
    account.heads.push(first);
    account
}

/// The account rotated by its words, the handoff on its line and the phone holding the new ARK.
pub(crate) fn rotate(account: &mut Lined, now: u64, random: &mut dyn Random) {
    rotate_by(account, &plan(now, Authority::Words, Words::Typed { entropy: &ENTROPY, wrap: None }), random);
}

/// [`rotate`], where the account has a talk card.
fn rotate_talk(account: &mut Lined, now: u64, random: &mut dyn Random) {
    rotate_by(account, &Plan { talk: true, ..plan(now, Authority::Words, Words::Typed { entropy: &ENTROPY, wrap: None }) }, random);
}

fn rotate_by(account: &mut Lined, by_words: &Plan<'_>, random: &mut dyn Random) {
    let chain = account.chain();
    let pending = account.phone.device.begin_rotation_on_line(&chain, by_words, &account.line, random).unwrap();
    let rotated = account.phone.device.finish_rotation(pending, &chain, None, random).unwrap();
    account.heads.push(rotated.head);
    account.line.push(rotated.handoff.unwrap());
    account.phone.device = rotated.device;
}

fn served(made: &talk::Made) -> ServedRecord<'_> {
    ServedRecord { id: &made.item, version: 1, seen: None, envelope: &made.envelope }
}

fn place(made: &talk::Made) -> vault_items::Record<'_> {
    vault_items::Record { kind: talk::KIND, id: &made.item, version: 1 }
}

fn keys(account: u8, rotations: u32, n: u32) -> Keys {
    Keys::new([account; HASH_LEN], Number { rotations, n }, Secret::copy_from(&[0x71; 32]).unwrap(), Secret::copy_from(&[0x72; 32]).unwrap()).unwrap()
}

#[test]
fn a_plain_head_adds_the_name_and_changes_nothing_a_line_states() {
    let random = &mut Counter(8100);
    let account = talker(random);
    let chain = account.chain();
    assert_eq!(chain.kinds().last(), Some(&HeadKind::Plain));
    assert!(chain.last().change.is_none(), "no device-change statement");
    let points = verified(&account.heads[..account.heads.len() - 1]);
    assert_eq!(chain.line_points().len(), points.line_points().len(), "no line statement is owed");
    assert_eq!(chain.trusted().keys().len(), points.trusted().keys().len());
    // The entry's key is what the device's own secrets give, which is how it tells the name is there already.
    let listed = chain.epoch_entry(TALK_BOX, 1).unwrap();
    assert_eq!(*listed, entry(account.phone.device.root(), 1, T0 + 4));
    assert!(!is_scope_text(TALK_BOX), "an epoch name, and no scope");
}

#[test]
fn no_general_call_opens_seals_or_releases_the_name() {
    let random = &mut Counter(8200);
    let account = talker(random);
    let (chain, root) = (account.chain(), account.phone.device.root());
    let ctx = Map::new().with("use", Value::text("record")).unwrap();
    assert_eq!(root.seal(&chain, TALK_BOX, &ctx, b"x", READY, random).err(), Some(Code::Internal));
    let recipient = Recipient::derive(KEM_X25519.into(), root.data_key().unwrap().scope_secret(TALK_BOX, 1).unwrap().expose()).unwrap();
    let sealed = envelope::seal(KEM_X25519.into(), recipient.public(), &ctx, b"x", Some(recipient.auth_key()), random).unwrap();
    assert_eq!(root.open(&chain, TALK_BOX, &ctx, &sealed, Authentication::Required).err(), Some(Code::Internal));
    assert_eq!(root.open_part(&chain, TALK_BOX, "call_1", &sealed).err(), Some(Code::Internal));
    let keyring = Keyring::default();
    assert_eq!(keyring.open(&chain, TALK_BOX, &ctx, &sealed, READY).err(), Some(Code::Internal));
    assert_eq!(keyring.seal(&chain, TALK_BOX, &ctx, b"x", READY, random).err(), Some(Code::Internal));
    assert_eq!(keyring.rewrap(&chain, TALK_BOX, &ctx, &sealed, READY, random).err(), Some(Code::Internal));
    // A home's release takes its scopes from the caller, so the core refuses the name itself.
    let activation = Activation::from_secret(Secret::copy_from(&[0x31; 32]).unwrap()).unwrap();
    let named = [ScopeEpoch { scope: String::from(TALK_BOX), epoch: 1 }];
    assert_eq!(root.seal_home_release(&chain, activation.key_object(), &[9; HASH_LEN], &named, random).err(), Some(Code::ScopeNotGranted));
}

#[test]
fn three_keys_derive_from_two_secrets_under_the_account_and_the_number() {
    let public = keys(1, 0, 1).public().unwrap();
    let info = |tag| hash::tagged(tag, &[Value::bytes(&[1; HASH_LEN]), Value::Int(0), Value::Int(1)]).unwrap();
    let derived = |secret: u8, tag| hash::hkdf(&[secret; 32], &info(tag)).unwrap();
    assert_eq!(public.pk, *Recipient::derive(KEM_X25519.into(), derived(0x71, Tag::TalkSeal).expose()).unwrap().public());
    assert_eq!(public.spk, Seed::from_secret(derived(0x71, Tag::TalkSign)).public().unwrap());
    assert_eq!(public.apk, *Recipient::derive(KEM_X25519.into(), derived(0x72, Tag::TalkAlert).expose()).unwrap().public(), "from the alert secret");
    let mut all: Vec<[u8; 32]> = [public, keys(1, 0, 2).public().unwrap(), keys(1, 1, 1).public().unwrap(), keys(2, 0, 1).public().unwrap()]
        .iter()
        .flat_map(|p| [p.pk, p.spk, p.apk])
        .collect();
    all.sort_unstable();
    all.dedup();
    assert_eq!(all.len(), 12, "one pair of secrets gives other keys under every other account and number");
    let zero = Keys::new([1; HASH_LEN], Number { rotations: 0, n: 0 }, Secret::zeroed(), Secret::zeroed());
    assert_eq!(zero.err(), Some(Code::InvalidObject));
    assert!(!format!("{:?}", keys(1, 0, 1)).contains("113"), "neither secret is shown");
    assert!(Number { rotations: 1, n: 1 } > Number { rotations: 0, n: u32::MAX }, "`rotations` counts before `n`");
}

#[test]
fn a_device_makes_the_record_and_its_card_in_one_act_and_opens_the_record_again() {
    let random = &mut Counter(8300);
    let account = talker(random);
    let (chain, root) = (account.chain(), account.phone.device.root());
    let made = talk::make(root, &chain, 1, READY, random).unwrap();
    let card = talk::verify_own_card(&chain, &made.card).unwrap();
    assert_eq!((card.account, card.number, card.public), (*chain.account(), Number { rotations: 0, n: 1 }, made.keys.public().unwrap()));
    let opened = talk::open(root, &chain, &served(&made)).unwrap();
    assert_eq!((opened.number(), opened.public().unwrap()), (card.number, card.public));

    // Every making draws secrets and an id of its own.
    let again = talk::make(root, &chain, 1, READY, random).unwrap();
    assert_ne!(again.item, made.item);
    assert_ne!(again.keys.public().unwrap(), card.public);

    // Rule 123's refusals come first, the box's after.
    let stale = ServedRecord { seen: Some(2), ..served(&made) };
    assert_eq!(talk::open(root, &chain, &stale).err(), Some(Code::StaleItem));
    let moved = ServedRecord { id: &again.item, ..served(&made) };
    assert_eq!(talk::open(root, &chain, &moved).err(), Some(Code::WrongContext));
    assert_eq!(talk::make(root, &chain, 0, READY, random).err(), Some(Code::InvalidObject));
}

#[test]
fn a_vault_secret_alone_opens_the_record_and_not_the_box() {
    let random = &mut Counter(8400);
    let account = talker(random);
    let (chain, root) = (account.chain(), account.phone.device.root());
    let made = talk::make(root, &chain, 1, READY, random).unwrap();
    // What a web device holds: the secret of the `vault` epoch.
    let vault = root.data_key().unwrap().scope_secret("vault", 1).unwrap();
    let item = vault_items::open(vault.expose(), KEM_X25519.into(), chain.account(), &place(&made), None, &made.envelope).unwrap();
    let labels = vault_items::open_labels(vault.expose(), KEM_X25519.into(), chain.account(), &place(&made), None, &made.envelope).unwrap();
    assert_eq!(labels.keys().collect::<Vec<_>>(), ["n", "at", "item", "kind", "version", "rotations"]);
    let sealed = item.get("box").and_then(Value::as_bytes).unwrap();
    assert!(sealed.len() <= talk::BOX_LIMIT);
    let ctx = envelope::Header::decode(sealed).unwrap().ctx;
    assert_eq!(ctx.get("use").and_then(Value::as_text), Some(TALK_BOX));
    let opened = envelope::open(vault.expose(), KEM_X25519.into(), &ctx, Authentication::Required, sealed);
    assert_eq!(opened.err(), Some(Code::WrongRecipient));
}

/// The talk record `item` at `number` holding `sealed` as its box, as anyone holding the `vault` secret can write one.
fn planted(root: &Root, chain: &Chain, item: &str, number: Number, sealed: &[u8], random: &mut dyn Random) -> Result<Vec<u8>, Code> {
    let numbered = Map::new().with("rotations", Value::Int(number.rotations.into()))?.with("n", Value::Int(number.n.into()))?;
    let contents = numbered.with("box", Value::bytes(sealed))?;
    root.seal_vault(chain, &vault_items::Record { kind: talk::KIND, id: item, version: 1 }, &contents, READY, random)
}

#[test]
fn a_box_opens_only_in_its_own_record_authenticated_and_holding_two_secrets() {
    let random = &mut Counter(8500);
    let account = talker(random);
    let (chain, root) = (account.chain(), account.phone.device.root());
    let (item, other) = (vault_items::new_id(random).unwrap(), vault_items::new_id(random).unwrap());
    let number = Number { rotations: 0, n: 1 };
    let of = |account: [u8; HASH_LEN], number| Keys::new(account, number, Secret::copy_from(&[1; 32]).unwrap(), Secret::copy_from(&[2; 32]).unwrap()).unwrap();
    let secret = root.data_key().unwrap().scope_secret(TALK_BOX, 1).unwrap();
    let boxed = |item: &str, keys: &Keys| talk::seal_box_with(secret.expose(), item, keys, &[3; 32], &[4; 32]).unwrap();
    let mut open = |sealed: &[u8]| {
        let envelope = planted(root, &chain, &item, number, sealed, random).unwrap();
        talk::open(root, &chain, &ServedRecord { id: &item, version: 1, seen: None, envelope: &envelope }).map(|keys| keys.number())
    };
    let own = of(*chain.account(), number);
    assert_eq!(open(&boxed(&item, &own)), Ok(number));
    assert_eq!(open(&boxed(&other, &own)), Err(Code::WrongContext), "another record's box");
    assert_eq!(open(&boxed(&item, &of([8; HASH_LEN], number))), Err(Code::WrongContext), "another account's");
    assert_eq!(open(&boxed(&item, &of(*chain.account(), Number { rotations: 0, n: 2 }))), Err(Code::WrongContext), "another number's");
    assert_eq!(open(&boxed(&item, &of(*chain.account(), Number { rotations: 1, n: 1 }))), Err(Code::WrongContext));

    // Anyone can seal to the epoch's public key, which the head lists; only a full device authenticates.
    let recipient = Recipient::derive(KEM_X25519.into(), secret.expose()).unwrap();
    let ctx = envelope::Header::decode(&boxed(&item, &own)).unwrap().ctx;
    let sealed_as = |payload: &Map, auth: bool, seed: u64| {
        let payload = cbor::encode(&Value::Map(payload.clone())).unwrap();
        envelope::seal(KEM_X25519.into(), recipient.public(), &ctx, &payload, auth.then(|| recipient.auth_key()), &mut Counter(seed)).unwrap()
    };
    let payload = Map::new()
        .with("v", Value::Int(1))
        .unwrap()
        .with("type", Value::text("talk-keys"))
        .unwrap()
        .with("talk", Value::bytes(&[1; 32]))
        .unwrap()
        .with("alert", Value::bytes(&[2; 32]))
        .unwrap();
    assert_eq!(open(&sealed_as(&payload, true, 1)), Ok(number));
    assert_eq!(open(&sealed_as(&payload, false, 2)), Err(Code::NotAuthenticated));
    let other_type = payload.without(&["type"]).with("type", Value::text("scope-keys")).unwrap();
    let short = payload.without(&["alert"]).with("alert", Value::bytes(&[2; 31])).unwrap();
    for wrong in [payload.without(&["alert"]), payload.clone().with("ext", Value::Map(Map::new())).unwrap(), other_type, short] {
        assert_eq!(open(&sealed_as(&wrong, true, 3)), Err(Code::InvalidObject));
    }
}

#[test]
fn a_talk_item_holds_a_number_and_a_box_of_at_most_1024_bytes() {
    let random = &mut Counter(8600);
    let account = talker(random);
    let (chain, root) = (account.chain(), account.phone.device.root());
    let item = vault_items::new_id(random).unwrap();
    let mut write = |n: u32, len: usize| planted(root, &chain, &item, Number { rotations: 0, n }, &vec![7; len], random).map(|_| ());
    assert_eq!(write(1, 1), Ok(()));
    assert_eq!(write(u32::MAX, talk::BOX_LIMIT), Ok(()));
    assert_eq!(write(1, 0), Err(Code::InvalidObject));
    assert_eq!(write(1, talk::BOX_LIMIT + 1), Err(Code::InvalidObject));
    assert_eq!(write(0, 1), Err(Code::InvalidObject));
}

#[test]
fn keys_are_made_only_for_the_accounts_own_epoch_under_its_own_identity() {
    let random = &mut Counter(8700);
    let mut account = talker(random);
    let stranger = Root::generate(random).unwrap();
    assert_eq!(talk::make(&stranger, &account.chain(), 1, READY, random).err(), Some(Code::KeyMismatch));
    // Someone who could sign a head once lists a later epoch whose secret is theirs: a box sealed to it would be theirs to open.
    let foreign = listing(&account, entry(&stranger, 2, T0 + 5), T0 + 5, random);
    account.heads.push(foreign);
    assert_eq!(talk::make(account.phone.device.root(), &account.chain(), 1, READY, random).err(), Some(Code::KeyMismatch));
    // Nor does a record open whose box is theirs: this ARK holds no secret of that epoch (rule 292).
    let (chain, number) = (account.chain(), Number { rotations: 0, n: 1 });
    let (item, own) = (vault_items::new_id(random).unwrap(), Keys::new(*account.chain().account(), number, Secret::zeroed(), Secret::zeroed()).unwrap());
    let theirs = stranger.data_key().unwrap().scope_secret(TALK_BOX, 2).unwrap();
    let sealed = talk::seal_box_with(theirs.expose(), &item, &own, &[3; 32], &[4; 32]).unwrap();
    let envelope = planted(account.phone.device.root(), &chain, &item, number, &sealed, random).unwrap();
    let served = ServedRecord { id: &item, version: 1, seen: None, envelope: &envelope };
    assert_eq!(talk::open(account.phone.device.root(), &chain, &served).err(), Some(Code::WrongRecipient));
    // A rotation drops that entry and gives the name an epoch of the new ARK's.
    rotate(&mut account, READY, random);
    let chain = account.chain();
    assert!(chain.epoch_entry(TALK_BOX, 1).is_some() && chain.epoch_entry(TALK_BOX, 2).is_none());
    assert_eq!(chain.rotation_epoch(TALK_BOX), Some(3));
    assert!(talk::make(account.phone.device.root(), &chain, 1, READY + 1, random).is_ok());

    let mut without = Lined::new(random);
    let vault = without.phone.device.root().vault_head(&without.chain(), T0 + 3, T0 + 3, random).unwrap();
    without.heads.push(vault);
    assert_eq!(talk::make(without.phone.device.root(), &without.chain(), 1, READY, random).err(), Some(Code::NoCurrentEpoch), "the name comes first");
}

#[test]
fn a_rotation_turns_and_links_the_name_and_a_record_from_before_it_still_opens() {
    let random = &mut Counter(8800);
    let mut account = talker(random);
    let before = talk::make(account.phone.device.root(), &account.chain(), 3, READY, random).unwrap();
    let old = account.phone.device.root().expose().to_vec();
    rotate(&mut account, READY + 1, random);
    let (chain, root) = (account.chain(), account.phone.device.root());
    assert_eq!(chain.link(TALK_BOX, 1).map(|link| link.to), Some(2));
    let opened = talk::open(root, &chain, &served(&before)).unwrap();
    assert_eq!((opened.number(), opened.public().unwrap()), (Number { rotations: 0, n: 3 }, before.keys.public().unwrap()));
    // Its card is the replaced identity's, and vouches for nothing new.
    assert_eq!(talk::verify_own_card(&chain, &before.card).err(), Some(Code::OldIdentity));

    // The next keys count from 1 again, under the new count of rotations, in a box of the rotation epoch.
    let after = talk::make(root, &chain, 1, READY + 2, random).unwrap();
    assert_eq!(after.keys.number(), Number { rotations: 1, n: 1 });
    assert!(talk::verify_own_card(&chain, &after.card).is_ok());
    // Whoever kept the replaced ARK opens neither the record nor its box.
    let replaced = Root::from_ark(crate::keys::Ark::from_secret(Secret::copy_from(&old).unwrap()));
    assert_eq!(talk::open(&replaced, &chain, &served(&after)).err(), Some(Code::WrongRecipient));
    // The new identity's signature on a card of the old count is no card of now.
    let backdated = talk::make_card(root, &opened, None, READY + 2, random).unwrap();
    assert_eq!(talk::verify_own_card(&chain, &backdated).err(), Some(Code::StaleCard));

    rotate(&mut account, READY + 3, random);
    let (chain, root) = (account.chain(), account.phone.device.root());
    for (record, number) in [(&before, Number { rotations: 0, n: 3 }), (&after, Number { rotations: 1, n: 1 })] {
        assert_eq!(talk::open(root, &chain, &served(record)).unwrap().number(), number, "through one link and through two");
    }
}

#[test]
fn a_rotation_keeps_the_next_keys_with_the_new_ark_until_their_record_and_card_are_stored() {
    let random = &mut Counter(8850);
    let mut account = talker(random);
    let before = account.chain();
    assert!(account.phone.device.rotated_talk(&before, READY, random).unwrap().is_none(), "nothing waits on a device that rotated nothing");
    let removed = PlatformDevice::read_kept(&account.phone.device.kept().unwrap(), None).unwrap();
    rotate_talk(&mut account, READY, random);
    let (chain, device) = (account.chain(), &account.phone.device);
    // Nothing of them is sent before the head is stored, and the card is one the new head's chain takes.
    assert_eq!(device.rotated_talk(&before, READY + 1, random).err(), Some(Code::KeyMismatch));
    let made = device.rotated_talk(&chain, READY + 1, random).unwrap().unwrap();
    let card = talk::verify_own_card(&chain, &made.card).unwrap();
    assert_eq!((card.number, card.public), (Number { rotations: 1, n: 1 }, made.keys.public().unwrap()));
    assert_eq!(talk::open(device.root(), &chain, &served(&made)).unwrap().public().unwrap(), card.public);

    assert_eq!(talk::open(removed.root(), &chain, &served(&made)).err(), Some(Code::WrongRecipient), "the replaced ARK opens nothing made after it");

    // The device stops here and starts again from what it kept: the same card, and the same record.
    let mut again = PlatformDevice::read_kept(&device.kept().unwrap(), None).unwrap();
    let retried = again.rotated_talk(&chain, READY + 2, random).unwrap().unwrap();
    assert_eq!((&retried.card, &retried.item), (&made.card, &made.item));
    assert_eq!(talk::open(device.root(), &chain, &served(&retried)).unwrap().public().unwrap(), card.public);

    // Once they are stored it keeps what a device always kept, in the form an earlier core reads.
    again.talk_stored();
    assert!(again.rotated_talk(&chain, READY + 3, random).unwrap().is_none());
    let kept = again.kept().unwrap();
    let kept = cbor::decode(&kept, kept.len()).unwrap();
    let names: Vec<&str> = kept.as_map().unwrap().iter().map(|(name, _)| name).collect();
    assert_eq!(names, ["v", "id", "ark", "keys", "type"]);

    // The next rotation has keys of its own, and the count goes on.
    rotate_talk(&mut account, READY + 4, random);
    let made = account.phone.device.rotated_talk(&account.chain(), READY + 5, random).unwrap().unwrap();
    assert_eq!(made.keys.number(), Number { rotations: 2, n: 1 });
}

#[test]
fn a_rotated_accounts_keys_wait_for_its_first_epoch_of_the_name() {
    let random = &mut Counter(8860);
    let mut account = Lined::new(random);
    account.commit_words(random);
    let vault = account.phone.device.root().vault_head(&account.chain(), T0 + 3, T0 + 3, random).unwrap();
    account.heads.push(vault);
    rotate_talk(&mut account, READY, random);
    let refused = account.phone.device.rotated_talk(&account.chain(), READY + 1, random).err();
    assert_eq!(refused, Some(Code::NoCurrentEpoch), "the rotation went through, and the name comes next");
    let first = listing(&account, entry(account.phone.device.root(), 1, READY + 2), READY + 2, random);
    account.heads.push(first);
    assert!(account.phone.device.rotated_talk(&account.chain(), READY + 3, random).unwrap().is_some());
}

#[test]
fn a_kept_device_with_talk_keys_of_another_form_is_no_kept_device() {
    let random = &mut Counter(8870);
    let mut account = talker(random);
    rotate_talk(&mut account, READY, random);
    let kept = account.phone.device.kept().unwrap();
    let kept = cbor::decode(&kept, kept.len()).unwrap();
    let kept = kept.as_map().unwrap();
    let waiting = kept.get("talk").and_then(Value::as_map).unwrap();
    let read = |talk: Value| {
        let bytes = cbor::encode(&Value::Map(kept.without(&["talk"]).with("talk", talk).unwrap())).unwrap();
        PlatformDevice::read_kept(&bytes, None).map(|_| ())
    };
    assert_eq!(read(Value::Map(waiting.clone())), Ok(()));
    let with = |name: &str, value: Value| Value::Map(waiting.without(&[name]).with(name, value).unwrap());
    for wrong in [
        Value::Bool(true),
        Value::Map(waiting.without(&["card"])),
        with("more", Value::Int(1)),
        with("talk", Value::bytes(&[7; 32])),
        with("alert", Value::bytes(&[7; 32])),
        with("alert", Value::bytes(&[7; 31])),
        with("card", Value::bytes(b"no card")),
        with("card", Value::text("no card")),
        with("item", Value::text("short")),
    ] {
        assert_eq!(read(wrong), Err(Code::InvalidObject));
    }
}

#[test]
fn no_rotation_drops_the_name_or_an_epoch_of_it_on_a_callers_word() {
    let random = &mut Counter(8900);
    let account = talker(random);
    let chain = account.chain();
    let by_words = plan(READY, Authority::Words, Words::Typed { entropy: &ENTROPY, wrap: None });
    let epochs = [ScopeEpoch { scope: String::from(TALK_BOX), epoch: 1 }];
    let whole = Plan { drop_scopes: &["files", TALK_BOX], ..by_words };
    assert_eq!(account.phone.device.begin_rotation(&chain, &whole, random).err(), Some(Code::Internal));
    assert_eq!(account.phone.device.begin_rotation(&chain, &Plan { drop_epochs: &epochs, ..by_words }, random).err(), Some(Code::Internal));
    assert!(account.phone.device.begin_rotation(&chain, &Plan { drop_scopes: &["files"], ..by_words }, random).is_ok());
}

/// A contact's line as the backend serves it to a reader without a pin.
fn lined(account: &Lined) -> Vec<&[u8]> {
    account.line.iter().map(Vec::as_slice).collect()
}

const AT_FIRST_SIGHT: Reader<'static> = Reader { pin: None, first_id: None, held: None };

#[test]
fn a_contacts_card_is_checked_under_the_identity_its_line_ends_at() {
    let random = &mut Counter(9000);
    let mut contact = talker(random);
    let id = *contact.chain().account();
    let first = talk::make(contact.phone.device.root(), &contact.chain(), 1, READY, random).unwrap();
    let line = lined(&contact);
    let page = Served { first: Some(&contact.line[0]), line: &line, card: None };
    let card = talk::verify_card(&id, &page, &AT_FIRST_SIGHT, &first.card).unwrap();
    assert_eq!((card.account, card.number, card.public), (id, Number { rotations: 0, n: 1 }, first.keys.public().unwrap()));
    // The line is checked first, with everything the reader knows of it.
    let elsewhere = Reader { first_id: Some(&[5; HASH_LEN]), ..AT_FIRST_SIGHT };
    assert_eq!(talk::verify_card(&id, &page, &elsewhere, &first.card).err(), Some(Code::ContactMismatch));
    let stranger = talker(random);
    let foreign = talk::make(stranger.phone.device.root(), &stranger.chain(), 1, READY, random).unwrap();
    assert_eq!(talk::verify_card(&id, &page, &AT_FIRST_SIGHT, &foreign.card).err(), Some(Code::WrongAccount));
    // A stranger's key under the contact's id.
    let members = object::decode(ObjectType::TalkCard, &first.card).unwrap().map.clone();
    let forged =
        crate::make::sign_object_of(ObjectType::TalkCard, &members, crate::sign::SigningKey::Ed25519(&stranger.phone.device.identity().unwrap()), random)
            .unwrap();
    assert_eq!(talk::verify_card(&id, &page, &AT_FIRST_SIGHT, &forged).err(), Some(Code::BadSignature));

    let pin: Pinned = pinned_at(&contact.line[0], &contact.line[1], 1);
    let old = talk::make(contact.phone.device.root(), &contact.chain(), 9, READY, random).unwrap();
    rotate(&mut contact, READY + 1, random);
    let new = talk::make(contact.phone.device.root(), &contact.chain(), 1, READY + 2, random).unwrap();
    let line = lined(&contact);
    let page = Served { first: Some(&contact.line[0]), line: &line, card: None };
    let pinned = Reader { pin: Some(&pin), ..AT_FIRST_SIGHT };
    assert_eq!(talk::verify_card(&id, &page, &pinned, &new.card).unwrap().number, Number { rotations: 1, n: 1 });
    assert_eq!(talk::verify_card(&id, &page, &pinned, &old.card).err(), Some(Code::OldIdentity));
    // A backend that hides the handoff gets no new card taken, and one that shows it gets no old one.
    let hidden = Served { line: &line[..2], ..page };
    assert_eq!(talk::verify_card(&id, &hidden, &pinned, &new.card).err(), Some(Code::BadSignature));
    // The pin moved on to the new identity: the old one is no longer told apart, and the card is refused all the same.
    let moved = verify_person(&id, &page, Some(&pin), None, Handoffs::Followed).unwrap().pinned;
    assert_eq!(talk::verify_card(&id, &page, &Reader { pin: Some(&moved), ..AT_FIRST_SIGHT }, &old.card).err(), Some(Code::BadSignature));
    let backdated = talk::make_card(contact.phone.device.root(), &first.keys, None, READY + 2, random).unwrap();
    assert_eq!(talk::verify_card(&id, &page, &pinned, &backdated).err(), Some(Code::StaleCard), "signed now, of a count that has passed");
}

#[test]
fn nobody_goes_back_from_a_card_to_an_older_one() {
    let random = &mut Counter(9100);
    let mut contact = talker(random);
    let id = *contact.chain().account();
    let mut make = |contact: &Lined, n: u32| talk::make(contact.phone.device.root(), &contact.chain(), n, READY + 9, random).unwrap();
    let (one, two, high, twin) = (make(&contact, 1), make(&contact, 2), make(&contact, 900), make(&contact, 2));
    let check = |contact: &Lined, held: &[u8], card: &[u8]| {
        let line = lined(contact);
        let page = Served { first: Some(&contact.line[0]), line: &line, card: None };
        talk::verify_card(&id, &page, &Reader { held: Some(held), ..AT_FIRST_SIGHT }, card).map(|card| card.number.n)
    };
    assert_eq!(check(&contact, &one.card, &two.card), Ok(2));
    assert_eq!(check(&contact, &two.card, &two.card), Ok(2), "the same card again");
    assert_eq!(check(&contact, &two.card, &one.card), Err(Code::StaleCard));
    assert_eq!(check(&contact, &two.card, &twin.card), Err(Code::CardConflict), "one number, two cards");
    // The held card is what stops an older one, so one that has gone bad is told and never passed over, once the served card has passed.
    let stranger = talker(&mut Counter(9150));
    let foreign = make(&stranger, 1);
    for broken in [foreign.card.as_slice(), b"no card", b""] {
        assert_eq!(check(&contact, broken, &two.card), Err(Code::HeldBroken));
        assert_eq!(check(&contact, broken, &foreign.card), Err(Code::WrongAccount), "the served card is checked first");
    }

    // After a lock-out the count of rotations goes first: the high number the replaced identity signed holds nothing back.
    rotate(&mut contact, READY + 10, &mut Counter(9160));
    let after = talk::make(contact.phone.device.root(), &contact.chain(), 1, READY + 11, &mut Counter(9170)).unwrap();
    assert_eq!(check(&contact, &high.card, &after.card), Ok(1));
}
