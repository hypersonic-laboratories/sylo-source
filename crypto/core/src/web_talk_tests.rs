//! A browser's chats beyond their vectors (crypto objects spec, change `web-talk`, rules 389 to 391): the talk wrap a full device seals from its
//! handle to a web entry of its chain, the web device's handle it opens to and what that handle refuses, the talk secret's seal at rest, and the
//! card's `head` with the turn a leaving web device owes.

use alloc::string::String;
use alloc::vec::Vec;

use crate::cbor::{Map, Value};
use crate::chain::Chain;
use crate::chat::{LogPlace, RunPlace};
use crate::check::TALK_BOX;
use crate::dev::DevDevice;
use crate::envelope::Header;
use crate::envelope_tests::{web_accounts, web_recipient};
use crate::error::Code;
use crate::hash::HASH_LEN;
use crate::kem::{KEM_X25519, Recipient};
use crate::make::sign_object_of;
use crate::object::{EpochEntry, ObjectType};
use crate::random::Random;
use crate::sign::SigningKey;
use crate::talk::{self, Number, verify_own_card};
use crate::talk_handle::{NewEntries, Newest, Talk};
use crate::test_support::{Counter, T0, sign_any_head};
use crate::web_device::WebDevice;
use crate::web_rest::{Purpose, RestKey};
use crate::web_talk;

const DAY: u64 = 86_400_000;
/// When the account below has its first `talk-box` epoch, and makes its first talk keys.
const READY: u64 = T0 + 1000;
const PRF: [u8; 32] = [0x42; 32];

/// A full device, two browsers listed as web entries until a day after [`T0`], and the account's chain once it adds epoch 1 of `talk-box` in a plain
/// head.
fn account(random: &mut dyn Random) -> (DevDevice, Vec<DevDevice>, Chain) {
    let (device, browsers, mut chain) = web_accounts(random, &[T0 + DAY, T0 + DAY]);
    let secret = device.root().data_key().unwrap().scope_secret(TALK_BOX, 1).unwrap();
    let pk = Recipient::derive(KEM_X25519.into(), secret.expose()).unwrap().public().to_vec();
    let last = chain.last().clone();
    let mut scopes = last.scopes.clone();
    let added = EpochEntry { scope: String::from(TALK_BOX), epoch: 1, kem: KEM_X25519, pk, from: T0 + 4 };
    let place = scopes.partition_point(|listed| listed.scope.as_bytes() <= added.scope.as_bytes());
    scopes.insert(place, added);
    let ext = Map::new().with("vault", Value::Int(i64::from(crate::vault_items::SECURITY))).unwrap();
    let head = sign_any_head(&device, &chain.next_members(&last.devices, &scopes, ext, T0 + 4).unwrap(), random);
    chain.extend(&head).unwrap();
    (device, browsers, chain)
}

/// The browser `index` of [`account`] as its key page holds it.
fn web_device(chain: &Chain, browsers: &[DevDevice], index: usize) -> WebDevice {
    WebDevice::new(*browsers[index].id(), *chain.account(), web_recipient(index))
}

/// The head after `chain`'s last that drops the web entry of `browser`, as a full device signs it when the browser retired (rules 257 and 258).
fn dropping(device: &DevDevice, chain: &mut Chain, browser: &DevDevice, at: u64, random: &mut dyn Random) {
    let head = device.root().lapsed_head(chain, &[*browser.id()], at, random).unwrap().unwrap();
    chain.extend(&head).unwrap();
}

#[test]
fn a_wrap_hands_a_browser_the_talk_secret_alone() {
    let random = &mut Counter(7100);
    let (device, browsers, chain) = account(random);
    let made = talk::make(device.root(), &chain, 1, READY, random).unwrap();
    let card = verify_own_card(&chain, &made.card).unwrap();
    let full = Talk::new(made.keys);
    let wrap = full.seal_wrap(&Newest { chain: &chain, card: &made.card }, browsers[0].id(), READY, random).unwrap();
    assert!(wrap.len() <= web_talk::WRAP_LIMIT);
    // Unauthenticated, with rule 389's context.
    let header = Header::decode(&wrap).unwrap();
    assert!(!header.auth);
    let ctx = header.ctx;
    assert_eq!(ctx.get("use").and_then(Value::as_text), Some("talk-wrap"));
    assert_eq!(ctx.get("device").and_then(Value::as_bytes), Some(browsers[0].id().as_slice()));
    assert_eq!(ctx.get("n").and_then(Value::as_int), Some(1));

    let browser = web_device(&chain, &browsers, 0);
    let web = browser.open_talk_wrap(Number { rotations: 0, n: 1 }, &wrap).unwrap();
    assert!(web.is_web() && !full.is_web());
    assert_eq!(web.talk_public().unwrap(), card.public.talk());
    assert!(web.fits(&card).unwrap());
    // A web device's handle gives no `apk`: it holds no alert secret.
    assert_eq!(web.public().err(), Some(Code::Internal));

    // It signs under the newest card, compared by `pk` and `spk` alone.
    let newest = Newest { chain: &chain, card: &made.card };
    let chat = crate::chat::direct_chat(chain.account(), &[5; HASH_LEN]).unwrap();
    web.make_removal(&newest, &chat, &[7; 16], READY + 1, random).unwrap();
    // But for what needs the alert secret, or a card entry of its own person's: the caller's misuse.
    assert_eq!(web.seal_alert_keys(&newest, &[9; 32], &[], &[], random).err(), Some(Code::Internal));
    let own = NewEntries {
        chat: &chat,
        newest: LogPlace { n: 0, id: [0; HASH_LEN] },
        brings: None,
        line: &[],
        cut: RunPlace { seq: 0, run: [0; HASH_LEN] },
        other: None,
        at: READY,
    };
    assert_eq!(web.make_entries(&newest, &own, random).err(), Some(Code::Internal));
    // And it wraps nothing on.
    assert_eq!(web.seal_wrap(&newest, browsers[1].id(), READY, random).err(), Some(Code::Internal));
}

#[test]
fn a_wrap_opens_only_for_its_device_account_and_number() {
    let random = &mut Counter(7200);
    let (device, browsers, chain) = account(random);
    let made = talk::make(device.root(), &chain, 1, READY, random).unwrap();
    let wrap = Talk::new(made.keys).seal_wrap(&Newest { chain: &chain, card: &made.card }, browsers[0].id(), READY, random).unwrap();
    let browser = web_device(&chain, &browsers, 0);
    for number in [Number { rotations: 0, n: 2 }, Number { rotations: 1, n: 1 }] {
        assert_eq!(browser.open_talk_wrap(number, &wrap).err(), Some(Code::WrongContext));
    }
    // The other browser holds another recipient secret; with this one's secret under its own id, the context still names the first.
    assert_eq!(web_device(&chain, &browsers, 1).open_talk_wrap(Number { rotations: 0, n: 1 }, &wrap).err(), Some(Code::WrongRecipient));
    let elsewhere = WebDevice::new(*browsers[1].id(), *chain.account(), web_recipient(0));
    assert_eq!(elsewhere.open_talk_wrap(Number { rotations: 0, n: 1 }, &wrap).err(), Some(Code::WrongContext));
    let other_account = WebDevice::new(*browsers[0].id(), [3; HASH_LEN], web_recipient(0));
    assert_eq!(other_account.open_talk_wrap(Number { rotations: 0, n: 1 }, &wrap).err(), Some(Code::WrongContext));
}

#[test]
fn a_wrap_goes_only_to_a_live_web_entry_of_the_chain() {
    let random = &mut Counter(7300);
    let (device, browsers, chain) = account(random);
    let made = talk::make(device.root(), &chain, 1, READY, random).unwrap();
    let full = Talk::new(made.keys);
    let newest = Newest { chain: &chain, card: &made.card };
    // A full device is no web entry, nor is an id the head doesn't list, nor an entry past its `until`.
    assert_eq!(full.seal_wrap(&newest, device.id(), READY, random).err(), Some(Code::WrongDevice));
    assert_eq!(full.seal_wrap(&newest, &[1; 16], READY, random).err(), Some(Code::WrongDevice));
    assert_eq!(full.seal_wrap(&newest, browsers[0].id(), T0 + DAY, random).err(), Some(Code::WrongDevice));
    // Another account's chain, and a card that isn't this account's.
    let (other_device, others, other_chain) = account(random);
    let other_card = talk::make(other_device.root(), &other_chain, 1, READY, random).unwrap().card;
    let elsewhere = Newest { chain: &other_chain, card: &other_card };
    assert_eq!(full.seal_wrap(&elsewhere, others[0].id(), READY, random).err(), Some(Code::WrongAccount));
    assert_eq!(full.seal_wrap(&Newest { chain: &chain, card: &other_card }, browsers[0].id(), READY, random).err(), Some(Code::WrongAccount));
}

#[test]
fn the_talk_secret_at_rest_opens_only_as_itself() {
    let random = &mut Counter(7400);
    let (device, browsers, chain) = account(random);
    let made = talk::make(device.root(), &chain, 1, READY, random).unwrap();
    let card = verify_own_card(&chain, &made.card).unwrap();
    let browser = web_device(&chain, &browsers, 0);
    let number = made.keys.number();
    let wrap = Talk::new(made.keys).seal_wrap(&Newest { chain: &chain, card: &made.card }, browsers[0].id(), READY, random).unwrap();
    let web = browser.open_talk_wrap(number, &wrap).unwrap();
    let id = browsers[0].id();
    let key = RestKey::derive(&PRF, id, Purpose::Talk).unwrap();
    let sealed = browser.seal_talk_rest(&web, &key, random).unwrap();
    // A handle of another account is no secret of this device's to keep.
    let (other_device, others, other_chain) = account(random);
    let other = talk::make(other_device.root(), &other_chain, 1, READY, random).unwrap();
    let theirs = Newest { chain: &other_chain, card: &other.card };
    let their_wrap = Talk::new(other.keys).seal_wrap(&theirs, others[0].id(), READY, random).unwrap();
    let foreign = web_device(&other_chain, &others, 0).open_talk_wrap(Number { rotations: 0, n: 1 }, &their_wrap).unwrap();
    assert_eq!(browser.seal_talk_rest(&foreign, &key, random).err(), Some(Code::WrongAccount));
    let number = Number { rotations: 0, n: 1 };
    let opened = browser.open_talk_rest(&key, number, &sealed).unwrap();
    assert!(opened.is_web());
    assert_eq!(opened.talk_public().unwrap(), card.public.talk());
    // Never as another number's, another purpose's, another device's, or a generic seal of the key page's own.
    assert_eq!(browser.open_talk_rest(&key, Number { rotations: 0, n: 2 }, &sealed).err(), Some(Code::OpenFailed));
    assert_eq!(browser.open_talk_rest(&key, Number { rotations: 1, n: 1 }, &sealed).err(), Some(Code::OpenFailed));
    for purpose in [Purpose::Unlock, Purpose::Vault, Purpose::Locked] {
        let other = RestKey::derive(&PRF, id, purpose).unwrap();
        assert_eq!(browser.open_talk_rest(&other, number, &sealed).err(), Some(Code::InvalidKey));
        assert_eq!(web.seal_rest(&other, id, random).err(), Some(Code::InvalidKey));
    }
    let elsewhere = RestKey::derive(&PRF, browsers[1].id(), Purpose::Talk).unwrap();
    assert_eq!(browser.open_talk_rest(&elsewhere, number, &sealed).err(), Some(Code::WrongDevice));
    assert_eq!(key.open(&sealed).err(), Some(Code::OpenFailed));
    let another_prf = RestKey::derive(&[0x43; 32], id, Purpose::Talk).unwrap();
    assert_eq!(browser.open_talk_rest(&another_prf, number, &sealed).err(), Some(Code::OpenFailed));
    // The talk purpose's PRF salt and seal key are its own.
    assert_ne!(crate::web_rest::prf_salt(Purpose::Talk).unwrap(), crate::web_rest::prf_salt(Purpose::Unlock).unwrap());
    assert_eq!(Purpose::parse("talk").unwrap(), Purpose::Talk);
}

#[test]
fn derive_without_alert_gives_pk_and_spk_alone() {
    let random = &mut Counter(7500);
    let (device, _, chain) = account(random);
    let made = talk::make(device.root(), &chain, 1, READY, random).unwrap();
    let full = made.keys.public().unwrap();
    assert_eq!(made.keys.talk_public().unwrap(), full.talk());
    // Bytes that are no wrap open to nothing.
    assert_eq!(web_talk::open(&web_recipient(0), chain.account(), &[0; 16], made.keys.number(), &[0]).err(), Some(Code::Malformed));
}

#[test]
fn a_card_carries_the_head_its_maker_verified() {
    let random = &mut Counter(7600);
    let (device, _, chain) = account(random);
    let made = talk::make(device.root(), &chain, 1, READY, random).unwrap();
    assert_eq!(verify_own_card(&chain, &made.card).unwrap().head, chain.seq().unwrap());
    // A card of change `talk` has no `head` and counts as 0; one whose `head` is of another form counts as 0 too, and is refused nowhere.
    let old = talk::make_card(device.root(), &made.keys, None, READY, random).unwrap();
    assert_eq!(verify_own_card(&chain, &old).unwrap().head, 0);
    let public = made.keys.public().unwrap();
    let body = |head: Value| {
        let members = Map::new()
            .with("account", Value::bytes(chain.account()))
            .unwrap()
            .with("rotations", Value::Int(0))
            .unwrap()
            .with("n", Value::Int(1))
            .unwrap()
            .with("pk", Value::bytes(&public.pk))
            .unwrap()
            .with("spk", Value::bytes(&public.spk))
            .unwrap()
            .with("apk", Value::bytes(&public.apk))
            .unwrap()
            .with("at", Value::Int(i64::try_from(READY).unwrap()))
            .unwrap()
            .with("ext", Value::Map(Map::new().with("head", head).unwrap()))
            .unwrap();
        sign_object_of(ObjectType::TalkCard, &members, SigningKey::Ed25519(&device.root().identity().unwrap()), &mut Counter(1)).unwrap()
    };
    for odd in [Value::text("1"), Value::Int(1 << 32), Value::Int(-1)] {
        assert_eq!(verify_own_card(&chain, &body(odd)).unwrap().head, 0);
    }
    assert_eq!(verify_own_card(&chain, &body(Value::Int(u32::MAX.into()))).unwrap().head, u32::MAX);
}

#[test]
fn a_browser_that_left_since_the_card_owes_a_turn() {
    let random = &mut Counter(7700);
    let (device, browsers, mut chain) = account(random);
    let first = talk::make(device.root(), &chain, 1, READY, random).unwrap();
    let old = talk::make_card(device.root(), &first.keys, None, READY, random).unwrap();
    // Both browsers are listed: nothing is owed, whatever the card.
    assert!(!talk::turn_owed(&chain, &first.card).unwrap());
    assert!(!talk::turn_owed(&chain, &old).unwrap());

    // One retires, and a head drops it: a card made before that owes a turn, with `head` or without.
    dropping(&device, &mut chain, &browsers[0], READY + 10, random);
    assert!(talk::turn_owed(&chain, &first.card).unwrap());
    assert!(talk::turn_owed(&chain, &old).unwrap());

    // The turn: the next card, made after the drop, owes nothing, though a browser left once.
    let next = talk::make(device.root(), &chain, 2, READY + 20, random).unwrap();
    assert!(!talk::turn_owed(&chain, &next.card).unwrap());
    // Until the other leaves too.
    dropping(&device, &mut chain, &browsers[1], READY + 30, random);
    assert!(talk::turn_owed(&chain, &next.card).unwrap());
    let last = talk::make(device.root(), &chain, 3, READY + 40, random).unwrap();
    assert!(!talk::turn_owed(&chain, &last.card).unwrap());
    // A card that isn't the account's is refused as `verify_own_talk_card` refuses it.
    assert_eq!(talk::turn_owed(&chain, &[0]).err(), Some(Code::Malformed));
}

#[test]
fn a_device_behind_the_newest_card_wraps_nothing() {
    // The security review's case: browser 0 is listed; another device signs the head that drops it and turns the card, whose `head` names that
    // head; a device whose chain stops before it still lists the browser. It opens the new record from the vault, which a drop doesn't turn,
    // and checks the new card against its own chain, which passes. It must not wrap the new secret for the browser that left.
    let random = &mut Counter(7800);
    let (device, browsers, chain) = account(random);
    let stale = chain.clone();
    let mut current = chain;
    dropping(&device, &mut current, &browsers[0], READY + 10, random);
    let turned = talk::make(device.root(), &current, 2, READY + 20, random).unwrap();
    assert_eq!(verify_own_card(&stale, &turned.card).unwrap().head, current.seq().unwrap());
    let keys = Talk::new(turned.keys);
    let behind = Newest { chain: &stale, card: &turned.card };
    assert_eq!(keys.seal_wrap(&behind, browsers[0].id(), READY + 30, random).err(), Some(Code::StaleBundle));
    assert_eq!(keys.seal_wrap(&behind, browsers[1].id(), READY + 30, random).err(), Some(Code::StaleBundle), "nor for a browser still listed");
    // Nor with the card before the turn, which the stale chain does vouch for: the handle is newer than it.
    let first = talk::make(device.root(), &stale, 1, READY, random).unwrap();
    let older = Newest { chain: &stale, card: &first.card };
    assert_eq!(keys.seal_wrap(&older, browsers[0].id(), READY + 30, random).err(), Some(Code::StaleCard));
    // On the chain that dropped it, the browser is no web entry; the one still listed is wrapped for.
    let now = Newest { chain: &current, card: &turned.card };
    assert_eq!(keys.seal_wrap(&now, browsers[0].id(), READY + 30, random).err(), Some(Code::WrongDevice));
    keys.seal_wrap(&now, browsers[1].id(), READY + 30, random).unwrap();
    // An older record is still wrapped under the newest card, as at a pairing.
    Talk::new(first.keys).seal_wrap(&now, browsers[1].id(), READY + 30, random).unwrap();
}
