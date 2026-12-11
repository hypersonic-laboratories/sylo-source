//! A package's file list made from pages of files and read in pieces (crypto objects spec, rule 298): the same bytes as made whole, and for
//! any bytes cut anywhere the code the whole reader gives, an importer's check included; and a list of 60,000 files, past what one call to the
//! module carries by default, made, read and checked so.

use alloc::vec;
use alloc::vec::Vec;

use crate::error::Code;
use crate::hash::sha256;
use crate::home::package::{
    self, Expected, FILE_LIST_MAX, FileEntry, FileListReader, FileListWriter, FilesSum, ManifestFields, ManifestSigner, PACKAGE_ID_LEN, PartSum, ReadList,
};
use crate::home_tests::taken_in;
use crate::object::{ObjectType, Role};
use crate::test_support::{Counter, T0};

const DAY: u64 = 86_400_000;
/// The module's default cap on what one call carries (crypto/wasm's `maxCallBytes`).
const CALL_CAP: usize = 2_162_688;

/// `count` different files, each named by the SHA-256 of its index, of sizes across the range.
fn files(count: u32) -> Vec<FileEntry> {
    (0..count)
        .map(|index| FileEntry { hash: sha256(&index.to_be_bytes()), size: u64::from(index).wrapping_mul(7919).wrapping_rem(67_108_864).wrapping_add(1) })
        .collect()
}

/// `bytes` read in pieces of the lengths `cuts` gives in turn (a 0 is an empty piece), and what the pieces gave.
fn in_pieces(bytes: &[u8], cuts: &[usize]) -> (Vec<FileEntry>, ReadList) {
    let mut reader = FileListReader::new();
    let mut given = Vec::new();
    let mut cuts = cuts.iter().cycle();
    let mut at = 0_usize;
    while at < bytes.len() {
        let end = at.saturating_add(*cuts.next().unwrap()).min(bytes.len());
        given.extend(reader.push(&bytes[at..end]));
        at = end;
    }
    (given, reader.finish())
}

const CUTS: [&[usize]; 6] = [&[usize::MAX], &[1], &[3], &[64], &[1, 0, 5, 2, 0, 13], &[47, 1]];

/// Holds `bytes` read in pieces, however cut, to what the whole reader gives: its entries and their count and sizes, or its code.
fn agrees(bytes: &[u8]) {
    let whole = package::read_file_list(bytes);
    for cuts in CUTS {
        let (given, read) = in_pieces(bytes, cuts);
        assert_eq!(read.hash, sha256(bytes));
        match &whole {
            Ok(entries) => {
                assert_eq!(&given, entries, "{bytes:02x?} cut {cuts:?}");
                let size = entries.iter().map(|entry| entry.size).sum();
                assert_eq!(read.read, Ok((u64::try_from(entries.len()).unwrap(), size)), "{bytes:02x?} cut {cuts:?}");
            }
            Err(code) => assert_eq!(read.read, Err(*code), "{bytes:02x?} cut {cuts:?}"),
        }
    }
}

/// A backup's manifest whose `files` binds `sum`, and the chain it checks against.
fn manifest_for(sum: FilesSum, seed: u64) -> (crate::chain::Chain, Vec<u8>) {
    let (device, _, chain) = taken_in(seed);
    let package_id = [6u8; PACKAGE_ID_LEN];
    let (mut sealer, mut part) = package::begin_part(&chain, &package_id, 0, T0 + DAY, &mut Counter(seed.wrapping_add(1))).unwrap();
    part.extend_from_slice(&sealer.finish(b"the rows").unwrap());
    let parts = [PartSum::of(&part)];
    let head = chain.head().unwrap();
    let fields = ManifestFields { bundle: &head, package: &package_id, move_id: None, seq: 1, storage: 1, parts: &parts, at: T0 + DAY, files: Some(sum) };
    let members = package::manifest_members(chain.account(), &fields).unwrap();
    let manifest = device.sign(ObjectType::HomeManifest, &members, Role::Background, &mut Counter(seed.wrapping_add(2))).unwrap();
    (chain, manifest)
}

const BACKUP: Expected<'static> = Expected { purpose: package::BACKUP, move_id: None, signer: ManifestSigner::Home };

#[test]
fn sixty_thousand_files_are_made_in_pages_and_read_in_pieces() {
    let all = files(60_000);
    let mut writer = FileListWriter::new();
    let reversed: Vec<FileEntry> = all.iter().rev().copied().collect();
    for page in reversed.chunks(4096) {
        writer.add(page).unwrap();
    }
    writer.add(&all[..1000]).unwrap();
    let (bytes, sum) = writer.finish().unwrap();
    assert_eq!(package::file_list(&all).unwrap(), (bytes.clone(), sum), "the same bytes as all the files at once");
    assert_eq!(sum.count, 60_000, "a file given twice is listed once");
    assert!(bytes.len() > CALL_CAP, "the list is more than one call carries whole: {} bytes", bytes.len());

    // Read in pieces of 1 MiB, as the module gives a list within half its cap: every entry, and the list's sum.
    let (given, read) = in_pieces(&bytes, &[1 << 20]);
    assert_eq!(given, package::read_file_list(&bytes).unwrap());
    assert_eq!(read, ReadList { hash: sum.hash, read: Ok((sum.count, sum.size)) });

    // An importer checks it so, against the manifest, before any part.
    let (chain, manifest) = manifest_for(sum, 300);
    let mut opening = package::PackageOpening::begin(&chain, &manifest, &BACKUP).unwrap();
    assert_eq!(opening.check_files_read(Some(read)), Ok(()));
    assert!(opening.files().is_none(), "the entries came from the pieces; the opening keeps none");
}

#[test]
fn a_list_in_pieces_is_refused_with_the_code_the_whole_list_is() {
    // Sizes of 65536 bytes or more, so each entry takes 50 bytes after the list's one-byte head.
    let sized: Vec<FileEntry> = files(5).into_iter().map(|file| FileEntry { size: 70_000 + file.size % 1000, ..file }).collect();
    let (list, _) = package::file_list(&sized).unwrap();
    let mut inputs: Vec<Vec<u8>> = vec![list.clone(), package::file_list(&files(5)).unwrap().0];
    // Cut short anywhere, a byte more, a byte changed anywhere to values that make each kind of head.
    inputs.extend((0..list.len()).map(|end| list[..end].to_vec()));
    inputs.extend([[0x00].as_slice(), &[0xa0], &[0x80]].map(|more| [list.as_slice(), more].concat()));
    for at in 0..list.len() {
        for value in [0x00, 0x01, 0x17, 0x18, 0x1f, 0x20, 0x40, 0x5f, 0x7f, 0x80, 0x9f, 0xa1, 0xbf, 0xc0, 0xf4, 0xf6, 0xff] {
            let mut changed = list.clone();
            changed[at] = value;
            inputs.push(changed);
        }
        let mut flipped = list.clone();
        flipped[at] ^= 0x01;
        inputs.push(flipped);
    }
    let entry = |list: &[u8], index: usize| list.iter().skip(index.wrapping_mul(50).wrapping_add(1)).take(50).copied().collect::<Vec<u8>>();
    assert_eq!(list.len(), 1 + 5 * 50);
    let swapped = [&list[..1], &entry(&list, 1), &entry(&list, 0), &list[1 + 2 * 50..]].concat();
    let repeated = [&[0x82][..], &entry(&list, 0), &entry(&list, 0)].concat();
    let long_head = [&[0x98, 0x05][..], &list[1..]].concat();
    let huge_count = [&[0x9b, 0, 0, 1, 0, 0, 0, 0, 0][..], &list[1..]].concat();
    let indefinite = [&[0x9f][..], &list[1..], &[0xff]].concat();
    let deep = [&[0x82][..], &entry(&list, 0), &[0x81; 20], &[0x00]].concat();
    let big_element = [&[0x81, 0x59, 0x4e, 0x20][..], &vec![7u8; 20_000]].concat();
    let shape_then_malformed = [&[0x83][..], &entry(&list, 0), &[0x01], &[0xfc]].concat();
    let shape_then_long = [&[0x83][..], &entry(&list, 0), &[0x01], &[0x18, 0x01]].concat();
    inputs.extend([
        Vec::new(),
        vec![0x80],
        vec![0xa0],
        vec![0x01],
        vec![0xf5],
        vec![0xc0, 0x80],
        vec![0x81, 0xa0],
        swapped,
        repeated,
        long_head,
        huge_count,
        indefinite,
        deep,
        big_element,
        shape_then_malformed,
        shape_then_long,
    ]);
    for input in &inputs {
        agrees(input);
    }
}

#[test]
fn an_importer_refuses_a_list_in_pieces_with_the_code_of_rule_283_step_8() {
    let (list, sum) = package::file_list(&files(4)).unwrap();
    let (chain, manifest) = manifest_for(sum, 310);
    let whole = |given: Option<&[u8]>| package::PackageOpening::begin(&chain, &manifest, &BACKUP).unwrap().check_files(given);
    let pieces = |given: Option<&[u8]>| {
        let read = given.map(|bytes| in_pieces(bytes, &[5]).1);
        package::PackageOpening::begin(&chain, &manifest, &BACKUP).unwrap().check_files_read(read)
    };
    let fewer = package::file_list(&files(3)).unwrap().0;
    let mut inputs = vec![None, Some(list.clone()), Some(fewer), Some(list[..list.len() - 1].to_vec())];
    for at in 0..list.len() {
        let mut changed = list.clone();
        changed[at] ^= 0x40;
        inputs.push(Some(changed));
    }
    for input in &inputs {
        assert_eq!(pieces(input.as_deref()), whole(input.as_deref()), "{input:02x?}");
    }
    assert_eq!(pieces(Some(&list)), Ok(()));
    assert_eq!(pieces(None), Err(Code::Truncated));
    assert_eq!(pieces(Some(&list[..list.len() - 1])), Err(Code::WrongPackage), "the hash is checked before the list is read");
    // A list given to a manifest without `files` is refused, read whole or in pieces.
    let (device, _, plain_chain) = taken_in(320);
    let package_id = [8u8; PACKAGE_ID_LEN];
    let (mut sealer, mut part) = package::begin_part(&plain_chain, &package_id, 0, T0 + DAY, &mut Counter(321)).unwrap();
    part.extend_from_slice(&sealer.finish(b"no blobs").unwrap());
    let parts = [PartSum::of(&part)];
    let head = plain_chain.head().unwrap();
    let fields = ManifestFields { bundle: &head, package: &package_id, move_id: None, seq: 1, storage: 1, parts: &parts, at: T0 + DAY, files: None };
    let members = package::manifest_members(plain_chain.account(), &fields).unwrap();
    let plain = device.sign(ObjectType::HomeManifest, &members, Role::Background, &mut Counter(322)).unwrap();
    let mut opening = package::PackageOpening::begin(&plain_chain, &plain, &BACKUP).unwrap();
    assert_eq!(opening.check_files_read(Some(in_pieces(&list, &[7]).1)), Err(Code::WrongPackage));
    assert_eq!(opening.check_files_read(None), Err(Code::WrongPackage), "a refusal ends the opening");
}

#[test]
fn a_list_past_32_mib_is_too_large_however_it_comes() {
    let length = u32::try_from(FILE_LIST_MAX).unwrap();
    let mut bytes = vec![0x81, 0x5a];
    bytes.extend_from_slice(&length.to_be_bytes());
    bytes.resize(FILE_LIST_MAX + 1, 9);
    assert_eq!(package::read_file_list(&bytes).err(), Some(Code::TooLarge));
    let (given, read) = in_pieces(&bytes, &[1 << 20]);
    assert_eq!(given, []);
    assert_eq!(read, ReadList { hash: sha256(&bytes), read: Err(Code::TooLarge) });
    // An importer whose manifest binds these very bytes checks the hash, then refuses the list.
    let sum = FilesSum { count: 1, size: 1, hash: sha256(&bytes) };
    let (chain, manifest) = manifest_for(sum, 330);
    let mut opening = package::PackageOpening::begin(&chain, &manifest, &BACKUP).unwrap();
    assert_eq!(opening.check_files_read(Some(read)), Err(Code::TooLarge));
}

#[test]
fn a_maker_takes_files_in_pages_as_the_whole_list_does() {
    let all = files(6);
    let mut writer = FileListWriter::new();
    writer.add(&all[3..]).unwrap();
    writer.add(&[]).unwrap();
    writer.add(&all[..4]).unwrap();
    assert_eq!(writer.finish(), package::file_list(&all));
    let mut two_sizes = FileListWriter::new();
    two_sizes.add(&all[..2]).unwrap();
    two_sizes.add(&[FileEntry { size: 9, ..all[0] }]).unwrap();
    assert_eq!(two_sizes.finish().err(), Some(Code::InvalidObject), "one hash, two sizes, across pages");
    assert_eq!(FileListWriter::new().finish().err(), Some(Code::InvalidObject), "no file");
    let mut past = FileListWriter::new();
    let many = files(u32::try_from(package::MAX_FILES).unwrap() + 1);
    let (most, one_more) = many.split_at(package::MAX_FILES);
    past.add(most).unwrap();
    past.add(one_more).unwrap();
    let mut held = past.clone();
    assert_eq!(held.finish().err(), Some(Code::InvalidObject), "524289 different files");
    // Given again past twice the most, the files are sorted and kept once: more than the most is refused then, and ends the maker.
    assert_eq!(past.add(most).err(), Some(Code::InvalidObject));
    assert_eq!(past.add(&all[..1]).err(), Some(Code::InvalidObject), "a refusal ends the maker");
    assert_eq!(past.finish().err(), Some(Code::InvalidObject));
    held = FileListWriter::new();
    held.add(most).unwrap();
    held.add(most).unwrap();
    held.add(&most[..1]).unwrap();
    assert_eq!(held.finish().map(|(_, sum)| sum.count), Ok(524_288), "the most, each given twice and more, is listed");
}
