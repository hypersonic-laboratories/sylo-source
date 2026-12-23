//! A person's photo and its box as two linked people's devices use them (people spec 1.7, rules 61 and 62): a picture is made clean or
//! refused, never repaired; a photo sealed under the pair's contact key opens for its reader with what it was given and nothing else does.

use alloc::vec;
use alloc::vec::Vec;

use crate::cbor::{self, Map, Value};
use crate::contact::{self, ContactCard, NO_READER};
use crate::error::Code;
use crate::hash::Tag;
use crate::photo::{self, BOX_LIMIT, ContactPhoto, JPEG_LIMIT, PICTURE_LIMIT};

const KEY: [u8; 32] = [0x4c; 32];
const INVITE: [u8; 16] = [0x1d; 16];
const N: [u8; 32] = [0x6e; 32];
const SAM: [u8; 32] = [0x5a; 32];
const HAMED: [u8; 32] = [0x4a; 32];

/// A real encoder's picture of 8 by 8 grey pixels, with a JFIF segment.
const GREY: &[&str] = &[
    "ffd8ffe000104a46494600010100000100010000ffdb004300140e0f120f0d14121012171514181e32211e1c1c1e3d2c2e243249404c4b4740464550",
    "5a736250556d5645466488656d777b8182814e608d978c7d96737e817cffc0000b080008000801011100ffc400140001000000000000000000000000",
    "00000003ffc4001810000203000000000000000000000000000004052231ffda0008010100003f0014e2b2a7ffd9",
];

fn grey() -> Vec<u8> {
    GREY.concat().as_bytes().chunks(2).map(|pair| u8::from_str_radix(core::str::from_utf8(pair).unwrap(), 16).unwrap()).collect()
}

fn segment(code: u8, payload: &[u8]) -> Vec<u8> {
    let length = u16::try_from(payload.len().checked_add(2).unwrap()).unwrap().to_be_bytes();
    [&[0xff, code], length.as_slice(), payload].concat()
}

fn quantization(id: u8, entry: u8) -> Vec<u8> {
    segment(0xdb, &[&[id][..], &[entry; 64]].concat())
}

/// A table of one symbol with a code of two bits.
fn huffman(named: u8) -> Vec<u8> {
    let mut payload = vec![0u8; 18];
    payload[0] = named;
    payload[2] = 1;
    segment(0xc4, &payload)
}

fn frame(sides: [u16; 2], components: &[[u8; 3]]) -> Vec<u8> {
    let count = u8::try_from(components.len()).unwrap();
    segment(0xc0, &[&[8][..], &sides[0].to_be_bytes(), &sides[1].to_be_bytes(), &[count], &components.concat()].concat())
}

fn scan(components: &[[u8; 2]], data: &[u8]) -> Vec<u8> {
    let count = u8::try_from(components.len()).unwrap();
    [segment(0xda, &[&[count][..], &components.concat(), &[0, 63, 0]].concat()), data.to_vec()].concat()
}

const DATA: [u8; 4] = [0x12, 0xff, 0x00, 0x34];
const SOI: [u8; 2] = [0xff, 0xd8];
const EOI: [u8; 2] = [0xff, 0xd9];

/// The parts of a clean picture made by hand, in order, so a test can change, drop or move one.
fn parts() -> Vec<Vec<u8>> {
    vec![SOI.to_vec(), quantization(0, 16), huffman(0x00), huffman(0x10), frame([8, 8], &[[1, 0x11, 0]]), scan(&[[1, 0]], &DATA), EOI.to_vec()]
}

fn with(at: usize, part: Vec<u8>) -> Vec<u8> {
    let mut parts = parts();
    parts[at] = part;
    parts.concat()
}

fn before(at: usize, part: Vec<u8>) -> Vec<u8> {
    let mut parts = parts();
    parts.insert(at, part);
    parts.concat()
}

fn refused(picture: &[u8], why: &str) {
    assert_eq!(photo::clean(picture), Err(Code::MalformedPhoto), "{why}");
}

#[test]
fn a_clean_picture_is_given_back_byte_for_byte() {
    let whole = parts().concat();
    assert_eq!(photo::clean(&whole), Ok(whole.clone()));
    let three = [
        SOI.to_vec(),
        quantization(3, 1),
        huffman(0x01),
        huffman(0x11),
        frame([512, 1], &[[1, 0x42, 3], [2, 0x11, 3], [3, 0x11, 3]]),
        scan(&[[1, 0x11], [2, 0x11], [3, 0x11]], &DATA),
        EOI.to_vec(),
    ]
    .concat();
    assert_eq!(photo::clean(&three), Ok(three.clone()));
}

#[test]
fn a_real_encoders_picture_loses_its_application_segment_and_nothing_else() {
    let picture = grey();
    let clean = photo::clean(&picture).expect("a baseline picture");
    let dropped = 4 + usize::from(u16::from_be_bytes([picture[4], picture[5]])) - 2;
    assert_eq!(&picture[2..4], &[0xff, 0xe0]);
    assert_eq!(clean, [&picture[..2], &picture[2 + dropped..]].concat());
    assert_eq!(photo::clean(&clean), Ok(clean.clone()));
}

#[test]
fn what_could_carry_words_a_place_or_a_second_picture_is_dropped() {
    let whole = parts().concat();
    for code in 0xe0..=0xef {
        assert_eq!(photo::clean(&before(1, segment(code, b"JFXX\0 words"))), Ok(whole.clone()), "APP{}", code - 0xe0);
    }
    assert_eq!(photo::clean(&before(5, segment(0xfe, b"a comment"))), Ok(whole.clone()));
    assert_eq!(photo::clean(&[whole.as_slice(), b"after the end"].concat()), Ok(whole.clone()));
    assert_eq!(photo::clean(&before(3, vec![0xff; 5])), Ok(whole.clone()), "fill bytes");
    assert_eq!(photo::clean(&before(6, vec![0xff])), Ok(whole), "a fill byte before the end");
}

#[test]
fn a_restart_marker_is_taken_in_turn_and_only_with_an_interval() {
    let interval = |value: u16| segment(0xdd, &value.to_be_bytes());
    let turns: Vec<u8> = (0..10u8).flat_map(|turn| [0x55, 0xff, 0xd0 | (turn % 8)]).chain([0x55]).collect();
    let restarted = |value: u16, data: &[u8]| {
        let mut parts = parts();
        parts[5] = scan(&[[1, 0]], data);
        parts.insert(1, interval(value));
        parts.concat()
    };
    assert_eq!(photo::clean(&restarted(1, &turns)), Ok(restarted(1, &turns)));
    refused(&restarted(0, &turns), "an interval of 0 has no restarts");
    refused(&restarted(1, &[0x55, 0xff, 0xd1, 0x55]), "D1 out of turn");
    refused(&with(5, scan(&[[1, 0]], &[0x55, 0xff, 0xd0, 0x55])), "no interval at all");
    refused(&restarted(1, &[0x55, 0xff, 0xff, 0xd0, 0x55]), "a fill byte before a restart marker");
    let first = |segment: Vec<u8>| [&SOI[..], &segment, &restarted(1, &turns)[2..]].concat();
    assert!(photo::clean(&first(interval(0))).is_ok(), "the last interval counts, and it is 1");
    let mut undone = parts();
    undone[5] = scan(&[[1, 0]], &turns);
    undone.insert(1, [interval(1), interval(0)].concat());
    refused(&undone.concat(), "the last interval counts, and it is 0");
    refused(&first(segment(0xdd, &[0, 1, 0])), "an interval of three bytes");
}

#[test]
fn a_picture_not_of_the_one_form_is_refused() {
    let whole = parts().concat();
    refused(&[], "nothing");
    refused(b"\x89PNG\r\n\x1a\n", "a PNG");
    refused(&[&[0][..], &whole].concat(), "a byte before SOI");
    for end in 0..whole.len() {
        refused(&whole[..end], "cut short");
    }
    let mut unscanned = parts();
    unscanned.remove(5);
    refused(&unscanned.concat(), "no scan");
    refused(&with(5, scan(&[[1, 0]], &[])), "a scan with no data");
    refused(&with(5, scan(&[[1, 0]], &[0x55, 0xff, 0xff, 0x00, 0x55])), "fill bytes with no marker after them");
    refused(&before(5, frame([8, 8], &[[1, 0x11, 0]])), "two frames");
    refused(&before(6, scan(&[[1, 0]], &DATA)), "two scans");
    refused(&before(6, segment(0xe1, b"after the scan")), "an application segment after the scan");
    for code in [0x01, 0x02, 0xc1, 0xc2, 0xc3, 0xc5, 0xc8, 0xc9, 0xcc, 0xd0, 0xd8, 0xdc, 0xde, 0xdf, 0xf0, 0xf7, 0xfd] {
        refused(&before(4, segment(code, &[0, 1])), "a marker the form has not");
        let mut renamed = parts();
        renamed[4][1] = code;
        refused(&renamed.concat(), "another kind of frame");
    }
    let padded = |size: usize| [whole.as_slice(), &vec![0; size.checked_sub(whole.len()).unwrap()]].concat();
    assert_eq!(photo::clean(&padded(PICTURE_LIMIT)), Ok(whole.clone()), "the most bytes read");
    refused(&padded(PICTURE_LIMIT + 1), "over the size read");
}

#[test]
fn a_frame_outside_its_bounds_is_refused() {
    for sides in [[0, 8], [8, 0], [513, 8], [8, 513], [65535, 65535]] {
        refused(&with(4, frame(sides, &[[1, 0x11, 0]])), "a side");
    }
    for component in [[1, 0x01, 0], [1, 0x10, 0], [1, 0x51, 0], [1, 0x15, 0], [1, 0x11, 4], [1, 0x11, 1]] {
        refused(&with(4, frame([8, 8], &[component])), "a component");
    }
    let one = [1, 0x11, 0];
    refused(&with(4, frame([8, 8], &[one, [2, 0x11, 0]])), "two components");
    // each with a scan that names what its frame does, so nothing but the frame is wrong
    let named = |ids: &[u8]| {
        let mut parts = parts();
        parts[4] = frame([8, 8], &ids.iter().map(|id| [*id, 0x11, 0]).collect::<Vec<_>>());
        parts[5] = scan(&ids.iter().map(|id| [*id, 0]).collect::<Vec<_>>(), &DATA);
        parts.concat()
    };
    assert!(photo::clean(&named(&[1, 2, 3])).is_ok(), "three components");
    refused(&named(&[1, 2]), "two components, both scanned");
    refused(&named(&[1, 2, 3, 4]), "four components");
    refused(&named(&[1, 2, 2]), "one id twice");
    assert!(photo::clean(&with(4, frame([8, 8], &[[1, 0x44, 0]]))).is_ok(), "one component alone may have any factors");
    let three = |first: u8| {
        let mut parts = parts();
        parts[4] = frame([8, 8], &[[1, first, 0], [2, 0x11, 0], [3, 0x12, 0]]);
        parts[5] = scan(&[[1, 0], [2, 0], [3, 0]], &DATA);
        photo::clean(&parts.concat()).is_ok()
    };
    assert!(three(0x22) && !three(0x42), "seven blocks to a unit, and eleven");
    let mut deep = parts();
    deep[4][4] = 12;
    refused(&deep.concat(), "12 bits a sample");
    refused(&with(4, segment(0xc0, &[8, 0, 8, 0, 8, 1, 1, 0x11, 0, 0])), "a byte too many");
}

#[test]
fn a_table_outside_its_bounds_is_refused() {
    refused(&with(1, quantization(0, 0)), "an entry of 0");
    refused(&with(1, quantization(4, 1)), "an id of 4");
    refused(&with(1, quantization(0x10, 1)), "16-bit entries");
    refused(&with(1, segment(0xdb, &[])), "no table");
    refused(&with(1, segment(0xdb, &[&[0][..], &[1; 65]].concat())), "a byte too many");
    refused(&with(1, quantization(1, 1)), "a table the frame names, never given");
    refused(&with(3, huffman(0x11)), "a table the scan names, never given");
    for named in [0x02, 0x20] {
        refused(&before(2, huffman(named)), "a class or an id, beside the tables the scan names");
    }
    let two = segment(0xdb, &[&[0][..], &[1; 64], &[1], &[2; 64]].concat());
    assert!(photo::clean(&with(1, two)).is_ok(), "two tables in one segment");
    let table = |counts: [u8; 16], symbols: usize| segment(0xc4, &[&[0][..], &counts, &vec![7; symbols]].concat());
    let counts = |given: &[u8]| core::array::from_fn(|at| given.get(at).copied().unwrap_or(0));
    refused(&with(2, table(counts(&[]), 0)), "no symbols");
    refused(&with(2, table(counts(&[3]), 3)), "over-full at one bit");
    refused(&with(2, table(counts(&[1, 3]), 4)), "over-full at two bits");
    refused(&with(2, table(counts(&[0, 0, 0, 0, 0, 0, 0, 0, 200, 200]), 400)), "more than 256 symbols");
    refused(&with(2, table(counts(&[1]), 2)), "a symbol too many");
    assert!(photo::clean(&with(2, table(counts(&[2]), 2))).is_ok(), "a full code is not over-full");
}

#[test]
fn a_scan_header_not_of_the_whole_frame_is_refused() {
    for header in [
        &[1, 2, 0, 0, 63, 0][..],
        &[1, 1, 0x20, 0, 63, 0],
        &[1, 1, 0x02, 0, 63, 0],
        &[1, 1, 0, 1, 63, 0],
        &[1, 1, 0, 0, 62, 0],
        &[1, 1, 0, 0, 63, 1],
        &[2, 1, 0, 1, 0, 0, 63, 0],
        &[1, 1, 0, 0, 63, 0, 0],
        &[0, 0, 63, 0],
        &[],
    ] {
        refused(&with(5, [segment(0xda, header), DATA.to_vec()].concat()), "a scan header");
    }
}

/// A clean picture of exactly `size` bytes: its scan carries the rest.
fn picture_of(size: usize) -> Vec<u8> {
    let fixed = parts().concat().len().checked_sub(DATA.len()).unwrap();
    with(5, scan(&[[1, 0]], &vec![0x55; size.checked_sub(fixed).unwrap()]))
}

fn photo_of(jpeg: Option<Vec<u8>>) -> ContactPhoto {
    ContactPhoto { from: SAM, to: HAMED, rev: 3, jpeg, at: 1_800_000_000_000 }
}

fn sealed(photo: &ContactPhoto) -> Vec<u8> {
    photo::seal_with(&KEY, &INVITE, &N, photo).expect("a photo of rule 61 seals")
}

#[test]
fn a_photo_sealed_opens_for_its_reader_as_it_was_written() {
    for jpeg in [None, Some(parts().concat()), Some(picture_of(JPEG_LIMIT))] {
        let photo = photo_of(jpeg);
        let sealed = sealed(&photo);
        assert!(sealed.len() <= BOX_LIMIT);
        assert_eq!(photo::open(&KEY, &sealed, &SAM, &HAMED, &INVITE, 3), Ok(photo));
    }
}

#[test]
fn a_photo_not_of_its_shape_is_never_sealed() {
    let refused = |photo: ContactPhoto, why: &str| assert_eq!(photo::seal_with(&KEY, &INVITE, &N, &photo), Err(Code::MalformedPhoto), "{why}");
    refused(photo_of(Some(picture_of(JPEG_LIMIT + 1))), "over 16384 bytes");
    refused(photo_of(Some(grey())), "a picture not made clean");
    refused(photo_of(Some(Vec::new())), "no bytes");
    refused(ContactPhoto { rev: 0, ..photo_of(None) }, "rev 0");
    refused(ContactPhoto { rev: contact::MAX_REV + 1, ..photo_of(None) }, "rev past 2^32 - 1");
    refused(ContactPhoto { to: NO_READER, ..photo_of(None) }, "no reader");
    refused(ContactPhoto { at: u64::MAX, ..photo_of(None) }, "a time past the integers");
    for (key, invite, n) in [(31, 16, 32), (32, 15, 32), (32, 16, 31)] {
        assert_eq!(photo::seal_with(&KEY[..key], &INVITE[..invite], &N[..n], &photo_of(None)), Err(Code::MalformedPhoto));
    }
}

#[test]
fn a_photo_box_opens_with_nothing_but_what_it_was_sealed_with() {
    let good = sealed(&photo_of(Some(parts().concat())));
    let other = [0x11; 32];
    let bad = Err(Code::BadContactPhoto);
    assert_eq!(photo::open(&other, &good, &SAM, &HAMED, &INVITE, 3), bad);
    assert_eq!(photo::open(&KEY, &good, &other, &HAMED, &INVITE, 3), bad);
    assert_eq!(photo::open(&KEY, &good, &SAM, &other, &INVITE, 3), bad);
    assert_eq!(photo::open(&KEY, &good, &SAM, &HAMED, &[0x22; 16], 3), bad);
    assert_eq!(photo::open(&KEY, &good, &SAM, &HAMED, &INVITE, 4), bad);
    let mut changed = good.clone();
    changed[100] ^= 1;
    assert_eq!(photo::open(&KEY, &changed, &SAM, &HAMED, &INVITE, 3), bad);
    let malformed = Err(Code::MalformedPhoto);
    assert_eq!(photo::open(&KEY, &good, &SAM, &HAMED, &INVITE, 0), malformed);
    assert_eq!(photo::open(&KEY[..31], &good, &SAM, &HAMED, &INVITE, 3), malformed);
    assert_eq!(photo::open(&KEY, &good[..good.len() - 1], &SAM, &HAMED, &INVITE, 3), malformed);
    assert_eq!(photo::open(&KEY, &vec![0; BOX_LIMIT + 1], &SAM, &HAMED, &INVITE, 3), malformed);
}

#[test]
fn a_card_and_a_photo_never_open_as_each_other() {
    let card = ContactCard { from: SAM, to: HAMED, rev: 3, name: "Sam".into(), creature: "fox".into(), birthday: None, at: 1 };
    let card_box = contact::seal_with(&KEY, &INVITE, &N, &card).unwrap();
    assert_eq!(photo::open(&KEY, &card_box, &SAM, &HAMED, &INVITE, 3), Err(Code::BadContactPhoto));
    assert_eq!(contact::open(&KEY, &sealed(&photo_of(None)), &SAM, &HAMED, &INVITE, 3), Err(Code::BadContactCard));
    assert_eq!(Tag::ContactPhoto.as_str(), "sylo/v1/contact-photo");
    assert_eq!(Tag::ContactPhotoAd.as_str(), "sylo/v1/contact-photo-ad");
}

#[test]
fn a_photo_reads_back_only_from_exactly_its_members() {
    let encoded = photo_of(Some(parts().concat())).encode().unwrap();
    let whole = cbor::decode(&encoded, BOX_LIMIT).unwrap();
    let map = whole.as_map().unwrap();
    let changed = |name: &str, value: Value| {
        let kept = map.keys().filter(|key| *key != name);
        let mut edited = kept.fold(Map::new(), |edited, key| edited.with(key, map.get(key).unwrap().clone()).unwrap());
        edited.insert(name, value).unwrap();
        ContactPhoto::decode(&cbor::encode(&Value::Map(edited)).unwrap())
    };
    assert_eq!(changed("words", Value::Int(1)), Err(Code::MalformedPhoto), "a member more");
    assert_eq!(changed("v", Value::Int(2)), Err(Code::MalformedPhoto));
    assert_eq!(changed("jpeg", Value::bytes(&grey())), Err(Code::MalformedPhoto), "a picture not made clean");
    assert_eq!(changed("jpeg", Value::Int(1)), Err(Code::MalformedPhoto));
    assert_eq!(changed("to", Value::bytes(&NO_READER)), Err(Code::MalformedPhoto));
}

#[test]
fn debug_never_shows_the_picture() {
    let shown = |jpeg: Option<Vec<u8>>| alloc::format!("{:?}", photo_of(jpeg));
    assert_eq!(shown(Some(parts().concat())), shown(None).replace("has_jpeg: false", "has_jpeg: true"), "nothing of it but that there is one");
    assert!(shown(None).contains("has_jpeg: false"));
}
