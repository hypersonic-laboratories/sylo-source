//! The box's backups beyond their vectors (crypto objects spec, rules 231 to 236): a backup sealed by one sealer, its key wrapped again by the
//! person's Sylo only under a live `workspace` sub-intent, and the box's opening of it as it streams in pieces of any size; a backup cut short,
//! out of order or of another backup refused, a header wrapped for another restore or another backup refused, and the segments at their size.

use alloc::vec;
use alloc::vec::Vec;

use crate::backup::{self, BACKUP_ID_LEN, BackupOpener, BackupSealer, Mark, RestoreKey, RestoreTarget, SEGMENT_LIMIT, SEGMENT_MAX};
use crate::cbor::{self, Map, Value};
use crate::chain::{Chain, Verifier};
use crate::dev::{DevDevice, EpochPlan};
use crate::error::Code;
use crate::kem::{KEM_X25519, KEM_XWING};
use crate::keyring::{Keyring, Source, current_epoch};
use crate::keys::{Activation, Ark};
use crate::object::{ObjectType, Role};
use crate::random::Random;
use crate::secret::Secret;
use crate::test_support::{Counter, T0};
use crate::verify;

const HOUR: u64 = 3_600_000;
const NOW: u64 = T0 + 1;

fn int(value: u64) -> Value {
    Value::Int(i64::try_from(value).unwrap())
}

/// A dev account whose genesis lists `core` and `workspace`, and `files` for a key of another scope.
fn account(random: &mut dyn Random) -> (DevDevice, Chain) {
    let device = DevDevice::generate(random).unwrap();
    let plans: Vec<EpochPlan> = ["core", "files", "workspace"].iter().map(|scope| EpochPlan { scope: (*scope).into(), epoch: 1, from: T0 }).collect();
    let genesis = device.genesis(T0, &plans, random).unwrap();
    (device, Chain::verify(&[&genesis], Verifier::Development, None).unwrap())
}

/// The person's Sylo's keyring after a device's sub-intent naming `scope`, lasting `span`.
fn keyring(device: &DevDevice, chain: &Chain, scope: &str, span: u64, random: &mut dyn Random) -> Keyring {
    let activation = Activation::generate(random).unwrap();
    let pairs = Value::Array(vec![Value::Map(Map::new().with("scope", Value::text(scope)).unwrap().with("epoch", int(1)).unwrap())]);
    let members = Map::new()
        .with("kind", Value::text("sub"))
        .unwrap()
        .with("account", Value::bytes(chain.account()))
        .unwrap()
        .with("bundle", Value::bytes(&chain.head().unwrap()))
        .unwrap()
        .with("scopes", pairs)
        .unwrap()
        .with("nbf", int(T0))
        .unwrap()
        .with("exp", int(T0.checked_add(span).unwrap()))
        .unwrap()
        .with("nonce", Value::bytes(&[4; 16]))
        .unwrap()
        .with("reads", int(10))
        .unwrap()
        .with("aud", Value::bytes(activation.id()))
        .unwrap()
        .with("parent", Value::bytes(&[0; 32]))
        .unwrap();
    let intent = device.sign(ObjectType::Intent, &members, Role::Background, random).unwrap();
    let sealed = device.seal_intent_keys(activation.key_object(), &intent, random).unwrap();
    let (verified, keys) = verify::open_intent_keys(chain, &intent, NOW, &activation, &sealed).unwrap();
    let mut keyring = Keyring::default();
    keyring.add(keys, &Source::of(&verified.id, &verified.body, None, None).unwrap()).unwrap();
    keyring
}

/// A backup sealed to the chain's current `scope` epoch: its header, a segment of each stretch and the last, and its id.
fn sealed(chain: &Chain, scope: &str, stretches: &[&[u8]], last: &[u8], random: &mut dyn Random) -> (Vec<u8>, Vec<Vec<u8>>, [u8; BACKUP_ID_LEN]) {
    let epoch = current_epoch(chain, scope, NOW).unwrap();
    let (mut sealer, header) = BackupSealer::begin(epoch.kem.into(), &epoch.pk, random).unwrap();
    let mut segments: Vec<Vec<u8>> = stretches.iter().map(|stretch| sealer.seal(stretch).unwrap()).collect();
    segments.push(sealer.finish(last).unwrap());
    (header, segments, *sealer.backup())
}

fn joined(header: &[u8], segments: &[Vec<u8>], order: &[usize]) -> Vec<u8> {
    [header.to_vec(), order.iter().flat_map(|&n| segments[n].clone()).collect()].concat()
}

/// Streams `bytes` into a fresh opener of `wrapped` in pieces of `piece` bytes, as the box reads a backup from its store.
fn stream(key: &RestoreKey, wrapped: &[u8], bytes: &[u8], piece: usize) -> Result<(Vec<u8>, u64), Code> {
    let mut opener = key.open(wrapped, &backup::context()?)?;
    let mut data = Vec::new();
    for chunk in bytes.chunks(piece) {
        data.extend(opener.push(chunk)?);
    }
    let (_, segments) = opener.finish()?;
    Ok((data, segments))
}

fn target(key: &RestoreKey) -> RestoreTarget<'_> {
    RestoreTarget { kem: RestoreKey::KEM.into(), public: key.public() }
}

#[test]
fn a_backup_sealed_with_no_secret_opens_in_the_box_after_your_sylo_wraps_its_key_again() {
    let random = &mut Counter(23_100);
    let (device, chain) = account(random);
    let (first, second, third) = (vec![1; 70_000], vec![2; 3], vec![3; 65_536]);
    let stretches: [&[u8]; 3] = [&first, &second, &third];
    let (header, segments, id) = sealed(&chain, "workspace", &stretches, &[4; 9], random);
    let whole = joined(&header, &segments, &[0, 1, 2, 3]);
    let archive = [stretches.concat(), vec![4; 9]].concat();

    let sylo = keyring(&device, &chain, "workspace", HOUR, random);
    let restore = RestoreKey::generate(random).unwrap();
    let wrapped = sylo.rewrap_backup(&chain, &header, &id, target(&restore), NOW, random).unwrap();
    let (wrapped_map, own) = (cbor::decode(&wrapped, 4096).unwrap(), cbor::decode(&header, 4096).unwrap());
    let rest = |value: &Value| value.as_map().unwrap().without(&["kem", "kid", "enc", "wrap"]);
    assert_eq!(rest(&wrapped_map), rest(&own), "every member but the recipient's is as the box sealed it");
    assert_eq!(wrapped_map.as_map().unwrap().get("kid").and_then(Value::as_bytes), Some(restore.kid().as_slice()));

    for piece in [1, 7, 4096, 70_001, whole.len()] {
        assert_eq!(stream(&restore, &wrapped, &whole, piece), Ok((archive.clone(), 4)), "in pieces of {piece}");
    }
    // A holder of the scope's secret opens the backup's own header too, as a device could.
    let ark = Ark::from_secret(Secret::copy_from(device.root().expose()).unwrap());
    let secret = ark.data_key().unwrap().scope_secret("workspace", 1).unwrap();
    let opened = backup::open_backup(secret.expose(), KEM_X25519.into(), &backup::context().unwrap(), None, &whole).unwrap();
    assert_eq!((opened.backup, opened.data, opened.segments), (id, archive, 4));
}

#[test]
fn your_sylo_wraps_a_key_again_only_for_the_backup_it_means_under_a_live_workspace_intent() {
    let random = &mut Counter(23_200);
    let (device, chain) = account(random);
    let (header, _, id) = sealed(&chain, "workspace", &[b"a"], b"", random);
    let restore = RestoreKey::generate(random).unwrap();
    let sylo = keyring(&device, &chain, "workspace", HOUR, random);
    assert_eq!(sylo.rewrap_backup(&chain, &header, &[9; 16], target(&restore), NOW, random).err(), Some(Code::WrongBackup), "another backup's id");
    assert_eq!(sylo.rewrap_backup(&chain, &header, &id, target(&restore), T0 + HOUR, random).err(), Some(Code::WrongRecipient), "the intent ended");
    let zeros = RestoreTarget { kem: KEM_X25519.into(), public: &[0; 32] };
    assert_eq!(sylo.rewrap_backup(&chain, &header, &id, zeros, NOW, random).err(), Some(Code::InvalidKey));
    let xwing = RestoreTarget { kem: KEM_XWING.into(), public: restore.public() };
    assert_eq!(sylo.rewrap_backup(&chain, &header, &id, xwing, NOW, random).err(), Some(Code::UnknownKem));
    assert_eq!(sylo.rewrap_backup(&chain, &header[..header.len().checked_sub(1).unwrap()], &id, target(&restore), NOW, random).err(), Some(Code::Malformed));

    // Without a sub-intent naming workspace, or with one naming another scope, there is nothing to open the wrap with.
    assert_eq!(Keyring::default().rewrap_backup(&chain, &header, &id, target(&restore), NOW, random).err(), Some(Code::WrongRecipient));
    let files = keyring(&device, &chain, "files", HOUR, random);
    assert_eq!(files.rewrap_backup(&chain, &header, &id, target(&restore), NOW, random).err(), Some(Code::WrongRecipient));
    // A backup sealed to another scope's key: the workspace secret doesn't open it.
    let (to_files, _, files_id) = sealed(&chain, "files", &[b"a"], b"", random);
    assert_eq!(sylo.rewrap_backup(&chain, &to_files, &files_id, target(&restore), NOW, random).err(), Some(Code::WrongRecipient));
    assert_eq!(files.rewrap_backup(&chain, &to_files, &files_id, target(&restore), NOW, random).err(), Some(Code::WrongRecipient));
}

#[test]
fn the_box_refuses_a_backup_cut_short_out_of_order_or_not_the_one_wrapped_for_it() {
    let random = &mut Counter(23_300);
    let (device, chain) = account(random);
    let (header, segments, id) = sealed(&chain, "workspace", &[b"first", b"second"], b"third", random);
    let sylo = keyring(&device, &chain, "workspace", HOUR, random);
    let restore = RestoreKey::generate(random).unwrap();
    let wrapped = sylo.rewrap_backup(&chain, &header, &id, target(&restore), NOW, random).unwrap();
    let open = |bytes: &[u8]| stream(&restore, &wrapped, bytes, 3).map(|(data, _)| data);
    assert_eq!(open(&joined(&header, &segments, &[0, 1, 2])), Ok(b"firstsecondthird".to_vec()));

    assert_eq!(open(&joined(&header, &segments, &[0, 1])), Err(Code::Truncated), "the last segment lost");
    assert_eq!(open(&header), Err(Code::Truncated), "nothing after the header");
    let whole = joined(&header, &segments, &[0, 1, 2]);
    assert_eq!(open(&whole[..whole.len().checked_sub(1).unwrap()]), Err(Code::Truncated), "cut within the last segment");
    assert_eq!(open(&header[..10]), Err(Code::Malformed), "cut within the header");
    assert_eq!(open(&joined(&header, &segments, &[1, 0, 2])), Err(Code::OutOfOrder));
    assert_eq!(open(&joined(&header, &segments, &[0, 0, 1, 2])), Err(Code::OutOfOrder));
    assert_eq!(open(&joined(&header, &segments, &[0, 2])), Err(Code::OutOfOrder));
    assert_eq!(open(&[whole.clone(), segments[2].clone()].concat()), Err(Code::Malformed), "a segment after the last");

    // Another backup's header, or its segments, in place of this one's.
    let (other_header, other_segments, other_id) = sealed(&chain, "workspace", &[b"first", b"second"], b"third", random);
    assert_ne!(other_id, id);
    assert_eq!(open(&joined(&other_header, &other_segments, &[0, 1, 2])), Err(Code::WrongBackup));
    let mixed = [joined(&header, &segments, &[0]), other_segments[1].clone(), segments[2].clone()].concat();
    assert_eq!(open(&mixed), Err(Code::WrongBackup));

    // A header wrapped for another restore key, as one replayed to a later restore would be, or for another backup.
    let later = RestoreKey::generate(random).unwrap();
    assert_eq!(later.open(&wrapped, &backup::context().unwrap()).err(), Some(Code::WrongRecipient));
    let for_other = sylo.rewrap_backup(&chain, &other_header, &other_id, target(&restore), NOW, random).unwrap();
    assert_eq!(stream(&restore, &for_other, &whole, 64).err(), Some(Code::WrongBackup));
    // Opened as another scope's backup, the header's context isn't the one expected.
    let files = Map::new().with("use", Value::text("backup")).unwrap().with("scope", Value::text("files")).unwrap();
    assert_eq!(restore.open(&wrapped, &files).err(), Some(Code::WrongContext));
}

#[test]
fn an_opener_that_refused_keeps_refusing_and_gives_nothing_more() {
    let random = &mut Counter(23_400);
    let (device, chain) = account(random);
    let (header, segments, id) = sealed(&chain, "workspace", &[b"one", b"two"], b"", random);
    let restore = RestoreKey::generate(random).unwrap();
    let wrapped = keyring(&device, &chain, "workspace", HOUR, random).rewrap_backup(&chain, &header, &id, target(&restore), NOW, random).unwrap();
    let mut opener: BackupOpener = restore.open(&wrapped, &backup::context().unwrap()).unwrap();
    assert_eq!(opener.push(&joined(&header, &segments, &[0])), Ok(b"one".to_vec()));
    assert_eq!(opener.push(&segments[0]), Err(Code::OutOfOrder));
    assert_eq!(opener.push(&segments[1]), Err(Code::OutOfOrder), "the same refusal, whatever comes next");
    assert_eq!(opener.finish().err(), Some(Code::OutOfOrder));
    assert_eq!(opener.segments(), 1);
    assert!(!opener.ended());
}

#[test]
fn a_sealer_holds_its_segments_to_their_sizes_and_seals_nothing_after_the_last() {
    let random = &mut Counter(23_500);
    let (device, chain) = account(random);
    let epoch = current_epoch(&chain, "workspace", NOW).unwrap();
    let (mut sealer, header) = BackupSealer::begin(epoch.kem.into(), &epoch.pk, random).unwrap();
    assert_eq!(sealer.seal(&[]).err(), Some(Code::InvalidObject), "only the last segment may be empty");
    assert_eq!(sealer.seal(&vec![0; SEGMENT_MAX + 1]).err(), Some(Code::InvalidObject));
    assert_eq!(sealer.sealed(), 0, "a refused segment takes no index");
    let longest = sealer.seal(&vec![7; SEGMENT_MAX]).unwrap();
    assert!(longest.len() <= SEGMENT_LIMIT);
    assert_eq!(sealer.finish(&vec![0; SEGMENT_MAX + 1]).err(), Some(Code::InvalidObject));
    let last = sealer.finish(&[]).unwrap();
    assert_eq!(sealer.seal(b"x").err(), Some(Code::Internal), "the content key is gone");
    assert_eq!(sealer.finish(b"").err(), Some(Code::Internal));
    let id = *sealer.backup();

    let restore = RestoreKey::generate(random).unwrap();
    let wrapped = keyring(&device, &chain, "workspace", HOUR, random).rewrap_backup(&chain, &header, &id, target(&restore), NOW, random).unwrap();
    let whole = [header.clone(), longest.clone(), last].concat();
    assert_eq!(stream(&restore, &wrapped, &whole, 100_000).map(|(data, segments)| (data.len(), segments)), Ok((SEGMENT_MAX, 2)));

    // A segment longer than any sealer writes is refused once more bytes follow its limit than it may take.
    let mut long = [header.clone(), longest].concat();
    let oversized = cbor::encode(&Value::Map(
        Map::new()
            .with("backup", Value::bytes(&id))
            .unwrap()
            .with("i", int(1))
            .unwrap()
            .with("box", Value::Bytes(vec![0; SEGMENT_LIMIT]))
            .unwrap()
            .with("last", Value::Bool(true))
            .unwrap(),
    ))
    .unwrap();
    long.extend(oversized);
    assert_eq!(stream(&restore, &wrapped, &long, 300_000).err(), Some(Code::TooLarge));
    assert_eq!(backup::seal_segment_with(&[1; 32], &id, 0, Mark::Inner, b"").err(), Some(Code::InvalidObject));
    assert!(backup::seal_segment_with(&[1; 32], &id, 0, Mark::Last, b"").is_ok());
}
