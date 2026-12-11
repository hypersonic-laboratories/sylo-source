//! The core's held records (crypto objects spec, rule 194): bound to what began them, bounded in size and age, consumed by the one operation that
//! names them; and a restore hand-off checked from records held a few at a time, as it is checked from all of them in one call.

use alloc::string::String;
use alloc::vec::Vec;

use crate::ed25519::Seed;
use crate::error::Code;
use crate::held::{Held, MAX_AGE_MS, Purpose, Who};
use crate::restore::{BlobDigest, HandedRecord, Handoff, HeldHandoff, RecordDigest, handoff_input, verify_handoff, verify_held};
use crate::secret::Secret;

const ACCOUNT: [u8; 32] = [7; 32];
const REQUEST: [u8; 16] = [9; 16];

#[test]
fn a_set_holds_no_more_than_its_purposes_limits_and_the_entry_that_passes_them_is_refused() {
    for purpose in [Purpose::Import, Purpose::Handoff] {
        let limits = purpose.limits();
        let who = Who::new(purpose, Some(1), ACCOUNT);
        // By count: the entry past the most is refused, the ones before it kept.
        let mut set = Held::begin(who, 0);
        for index in 0..limits.entries {
            set.add(&who, 0, index, 1).unwrap();
        }
        assert_eq!(set.add(&who, 0, limits.entries, 1).unwrap_err(), Code::TooLarge, "{purpose:?}");
        assert_eq!(set.len(), limits.entries);
        // By weight: an entry that takes it past is refused, and one that no set could hold, however it counts its weight.
        let mut set = Held::begin(who, 0);
        set.add(&who, 0, 0, limits.weight).unwrap();
        assert_eq!(set.add(&who, 0, 1, 1).unwrap_err(), Code::TooLarge, "{purpose:?}");
        assert_eq!(set.add(&who, 0, 1, usize::MAX).unwrap_err(), Code::TooLarge, "{purpose:?}");
        let mut set = Held::begin(who, 0);
        assert_eq!(set.add(&who, 0, 0, limits.weight + 1).unwrap_err(), Code::TooLarge, "{purpose:?}");
        assert!(set.is_empty());
    }
}

#[test]
fn a_set_is_bound_to_its_purpose_device_and_account_and_to_its_age() {
    let who = Who::new(Purpose::Import, Some(1), ACCOUNT);
    let mut set = Held::begin(who, 1_000);
    set.add(&who, 1_000, 1_u8, 1).unwrap();
    assert_eq!(set.check(&Who::new(Purpose::Import, Some(2), ACCOUNT), 1_000), Err(Code::WrongContext));
    assert_eq!(set.check(&Who::new(Purpose::Import, None, ACCOUNT), 1_000), Err(Code::WrongContext));
    assert_eq!(set.check(&Who::new(Purpose::Handoff, Some(1), ACCOUNT), 1_000), Err(Code::WrongContext));
    assert_eq!(set.check(&Who::new(Purpose::Import, Some(1), [8; 32]), 1_000), Err(Code::WrongAccount));
    assert_eq!(set.check(&who, 1_000 + MAX_AGE_MS), Ok(()));
    assert_eq!(set.check(&who, 1_001 + MAX_AGE_MS), Err(Code::Expired));
    assert!(set.expired(1_001 + MAX_AGE_MS) && !set.expired(1_000 + MAX_AGE_MS));
    // A clock that goes back is no age; the limits bound the set.
    assert_eq!(set.check(&who, 0), Ok(()));
    // Ending it gives its entries to the one that names it, and only if it is bound so.
    assert_eq!(set.finish(&Who::new(Purpose::Import, Some(2), ACCOUNT), 1_000).err(), Some(Code::WrongContext));
    let mut set = Held::begin(who, 1_000);
    set.add(&who, 1_000, 5_u8, 1).unwrap();
    assert_eq!(set.finish(&who, 1_000), Ok(alloc::vec![5]));
}

#[test]
fn a_set_debug_shows_how_many_and_never_an_entry() {
    let who = Who::new(Purpose::Import, Some(1), ACCOUNT);
    let mut set = Held::begin(who, 0);
    set.add(&who, 0, String::from("fake-secret-entry"), 1).unwrap();
    let shown = alloc::format!("{set:?}");
    assert!(shown.contains("held: 1") && !shown.contains("fake-secret-entry"), "{shown}");
}

/// A record of a hand-off as a test keeps it: its scope, kind, id, version and envelope.
#[derive(Clone)]
struct Raw {
    scope: &'static str,
    id: String,
    version: u64,
    envelope: Vec<u8>,
}

/// `count` records of several scopes and versions, and a blob for every seventh, as a restore's hand-off carries them.
fn hand_off(count: usize) -> (Vec<Raw>, Vec<BlobDigest>) {
    let scopes = ["core", "chat", "vault"].into_iter().cycle();
    let versions = [1_u64, 2, 3, 4].into_iter().cycle();
    let records = (0..count)
        .zip(scopes.zip(versions))
        .map(|(index, (scope, version))| Raw { scope, id: alloc::format!("id-{index}"), version, envelope: alloc::vec![u8::try_from(index).unwrap_or(0); 40] })
        .collect();
    let blobs = (0..count)
        .step_by(7)
        .map(|index| BlobDigest { id: alloc::format!("blob-{index}"), scope: String::from("core"), digest: [u8::try_from(index).unwrap_or(0); 32] })
        .collect();
    (records, blobs)
}

fn handed(records: &[Raw]) -> Vec<HandedRecord<'_>> {
    records.iter().map(|raw| HandedRecord { scope: raw.scope, kind: "note", id: &raw.id, version: raw.version, envelope: &raw.envelope }).collect()
}

/// The hand-off's signature as the restore key makes it, over the digests of its records.
fn signed(seed: &Seed, records: &[HandedRecord<'_>], blobs: &[BlobDigest]) -> [u8; 64] {
    let digests: Vec<RecordDigest> = records
        .iter()
        .map(|record| RecordDigest {
            scope: String::from(record.scope),
            kind: String::from(record.kind),
            id: String::from(record.id),
            version: record.version,
            digest: crate::hash::sha256(record.envelope),
        })
        .collect();
    seed.sign(&handoff_input("staging", &ACCOUNT, &REQUEST, &digests, blobs).unwrap()).unwrap()
}

fn restore_key() -> Seed {
    Seed::from_secret(Secret::copy_from(&[42; 32]).unwrap())
}

#[test]
fn a_handoff_held_in_chunks_is_checked_as_the_same_handoff_in_one_call_whichever_the_chunks() {
    let (records, blobs) = hand_off(53);
    let handed = handed(&records);
    let seed = restore_key();
    let key = seed.public().unwrap();
    let sig = signed(&seed, &handed, &blobs);
    let whole = Handoff { request: &REQUEST, records: &handed, blobs: &blobs, sig: &sig };
    let one = verify_handoff("staging", &[&key], &ACCOUNT, Some(&REQUEST), &whole).unwrap();
    for size in [1, 2, 5, 17, 53] {
        let mut held = HeldHandoff::begin(&ACCOUNT, 100);
        for (chunk, blob_chunk) in handed.chunks(size).zip(blobs.chunks(size).chain(core::iter::repeat(&[][..]))) {
            held.hold(&ACCOUNT, 100, chunk, blob_chunk).unwrap();
        }
        assert_eq!(held.len(), handed.len() + blobs.len(), "chunks of {size}");
        let got =
            verify_held("staging", &[&key], &ACCOUNT, Some(&REQUEST), &Handoff { request: &REQUEST, records: &[], blobs: &[], sig: &sig }, held, 100).unwrap();
        assert_eq!(got, one, "chunks of {size}");
    }
}

#[test]
fn a_held_handoff_with_a_record_left_out_or_changed_or_another_request_or_key_is_refused_as_a_handoff() {
    let (records, blobs) = hand_off(20);
    let handed = handed(&records);
    let seed = restore_key();
    let key = seed.public().unwrap();
    let sig = signed(&seed, &handed, &blobs);
    let hold = |records: &[HandedRecord<'_>], blobs: &[BlobDigest]| {
        let mut held = HeldHandoff::begin(&ACCOUNT, 0);
        held.hold(&ACCOUNT, 0, records, blobs).unwrap();
        held
    };
    let check = |held: HeldHandoff, pending: Option<&[u8]>, request: &[u8], keys: &[&[u8]]| {
        verify_held("staging", keys, &ACCOUNT, pending, &Handoff { request, records: &[], blobs: &[], sig: &sig }, held, 0)
    };
    assert!(check(hold(&handed, &blobs), Some(&REQUEST), &REQUEST, &[&key]).is_ok());
    // A record dropped by whoever held them: refused, so a held record is never silently lost.
    assert_eq!(check(hold(&handed[1..], &blobs), Some(&REQUEST), &REQUEST, &[&key]).err(), Some(Code::HandoffRefused));
    assert_eq!(check(hold(&handed, &blobs[1..]), Some(&REQUEST), &REQUEST, &[&key]).err(), Some(Code::HandoffRefused));
    // An envelope changed, so the digest the key signed does not match it.
    let mut changed = records.clone();
    changed[3].envelope.push(0);
    assert_eq!(check(hold(&self::handed(&changed), &blobs), Some(&REQUEST), &REQUEST, &[&key]).err(), Some(Code::HandoffRefused));
    // Not the request pending, or no request pending, or a key the build does not hold.
    assert_eq!(check(hold(&handed, &blobs), Some(&[1; 16]), &REQUEST, &[&key]).err(), Some(Code::HandoffRefused));
    assert_eq!(check(hold(&handed, &blobs), None, &REQUEST, &[&key]).err(), Some(Code::HandoffRefused));
    assert_eq!(check(hold(&handed, &blobs), Some(&REQUEST), &REQUEST, &[&[0; 32]]).err(), Some(Code::HandoffRefused));
}

#[test]
fn a_held_handoff_is_the_account_that_began_it_is_bounded_in_age_and_in_size() {
    let (records, blobs) = hand_off(4);
    let handed = handed(&records);
    let seed = restore_key();
    let key = seed.public().unwrap();
    let sig = signed(&seed, &handed, &blobs);
    let other = [8_u8; 32];
    let mut held = HeldHandoff::begin(&ACCOUNT, 0);
    held.hold(&ACCOUNT, 0, &handed, &blobs).unwrap();
    // Another account adds to it, or checks it: refused. Past its age, the same.
    assert_eq!(held.hold(&other, 0, &handed, &blobs).unwrap_err(), Code::WrongAccount);
    assert_eq!(held.hold(&ACCOUNT, MAX_AGE_MS + 1, &handed, &blobs).unwrap_err(), Code::Expired);
    assert!(held.expired(MAX_AGE_MS + 1));
    assert_eq!(
        verify_held("staging", &[&key], &other, Some(&REQUEST), &Handoff { request: &REQUEST, records: &[], blobs: &[], sig: &sig }, held, 0).err(),
        Some(Code::WrongAccount)
    );
    let mut held = HeldHandoff::begin(&ACCOUNT, 0);
    held.hold(&ACCOUNT, 0, &handed, &blobs).unwrap();
    assert_eq!(
        verify_held("staging", &[&key], &ACCOUNT, Some(&REQUEST), &Handoff { request: &REQUEST, records: &[], blobs: &[], sig: &sig }, held, MAX_AGE_MS + 1)
            .err(),
        Some(Code::Expired)
    );
    // A set the size of its limit: one record past it is refused too large.
    let limit = Purpose::Handoff.limits().entries;
    let mut held = HeldHandoff::begin(&ACCOUNT, 0);
    let record = [HandedRecord { scope: "s", kind: "k", id: "i", version: 1, envelope: b"e" }];
    let many: Vec<HandedRecord<'_>> = core::iter::repeat_n(record[0], limit).collect();
    held.hold(&ACCOUNT, 0, &many, &[]).unwrap();
    assert_eq!(held.len(), limit);
    assert_eq!(held.hold(&ACCOUNT, 0, &record, &[]).unwrap_err(), Code::TooLarge);
}

#[test]
fn what_a_set_counts_without_keeping_is_bounded_as_an_entry_is_and_all_sets_are_bounded_together() {
    let who = Who::new(Purpose::Import, Some(1), ACCOUNT);
    let limits = Purpose::Import.limits();
    // Counted and kept entries share the entry limit; the weight of both counts; only the kept ones are given back.
    let mut set = Held::begin(who, 0);
    set.charge(&who, 0, 5).unwrap();
    set.add(&who, 0, 1_u8, 5).unwrap();
    assert_eq!((set.len(), set.weight()), (1, 10));
    for _ in 0..limits.entries - 2 {
        set.charge(&who, 0, 1).unwrap();
    }
    assert_eq!(set.add(&who, 0, 2, 1).unwrap_err(), Code::TooLarge);
    assert_eq!(set.charge(&who, 0, 1).unwrap_err(), Code::TooLarge);
    let mut set = Held::<u8>::begin(who, 0);
    set.charge(&who, 0, limits.weight).unwrap();
    assert_eq!(set.add(&who, 0, 1, 1).unwrap_err(), Code::TooLarge);
    assert_eq!(set.charge(&Who::new(Purpose::Import, Some(2), ACCOUNT), 0, 1).unwrap_err(), Code::WrongContext);
    assert_eq!(set.finish(&who, 0), Ok(Vec::new()));
    // Sets weigh together: the most exactly is held, a byte more is refused, and a sum that overflows is too.
    let most = crate::held::MAX_TOTAL_WEIGHT;
    assert_eq!(crate::held::check_total([most - 1, 1]), Ok(()));
    assert_eq!(crate::held::check_total([most, 1]), Err(Code::TooLarge));
    assert_eq!(crate::held::check_total([usize::MAX, 1]), Err(Code::TooLarge));
    assert_eq!(crate::held::check_total([]), Ok(()));
}
