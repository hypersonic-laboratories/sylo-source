//! The hostile files of a review: a flate stream a file's font, shading or colour table is packed in, which a PDF engine unpacks
//! without a limit, so that a file under the preview cap (4 MiB) made the host allocate gigabytes between two calls of its device, where no budget was
//! looking. The byte reader did not unpack those streams (it read them as shapes, which hold no words) and the engine did.
//!
//! The fifth review found three more of the same kind (a picture codec reached through a font program, a stream inside a compressed object stream, a
//! great many small font programs held at once), each by reading hayro's code, and each by another place that a check of the streams did not look at. They
//! are pinned at the end of this file, as what bounds them: a PDF is read in a worker whose allocator ends it at a hard cap ([`super::isolate`]), and the
//! tests say that each of them ends there, in a second or less, with the host holding no more than the file's own bytes.
//!
//! The first tests use nothing of the readers but [`prepare_here`], and they measure the memory the host held (see [`super::tracked`]) as well as what came out:
//! a bomb is refused, as unreadable, before the engine reads the file, and what the file's own byte count could not make of it is not allocated.

use std::time::{Duration, Instant};

use super::budget::Budget;
use super::inflate::tests::{literals_then_zeros, zeros};
use super::isolate::{Ended, Ran, run};
use super::tracked::peak;
use super::{Kind, Prepared, prepare, prepare_here};

/// The preview's own cap on a file (`preview::MAX_BYTES`): none of these files is larger.
const PREVIEW: usize = 4 << 20;
/// The most the host may hold at once on any of them: a stream's cap (8 MiB) unpacked and the file's own copies, and far below what a bomb asks.
const HELD: usize = 48 << 20;

// An object of the file: a number, what is in its dictionary, and the data of a stream when it has one.
fn object(number: u32, dict: &str, data: Option<&[u8]>) -> Vec<u8> {
    let mut out = format!("{number} 0 obj\n").into_bytes();
    match data {
        Some(data) => {
            out.extend_from_slice(format!("<< {dict} /Length {} >>\nstream\n", data.len()).as_bytes());
            out.extend_from_slice(data);
            out.extend_from_slice(b"\nendstream");
        }
        None => out.extend_from_slice(format!("<< {dict} >>").as_bytes()),
    }
    out.extend_from_slice(b"\nendobj\n");
    out
}

// A file of these objects (numbered from 1 in order), with the table of where they begin and a trailer.
fn file(objects: &[Vec<u8>]) -> Vec<u8> {
    let mut out = b"%PDF-1.7\n".to_vec();
    let mut at = Vec::new();
    for object in objects {
        at.push(out.len());
        out.extend_from_slice(object);
    }
    trailer(out, &at)
}

fn trailer(mut out: Vec<u8>, at: &[usize]) -> Vec<u8> {
    let table = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", at.len() + 1).as_bytes());
    for place in at {
        out.extend_from_slice(format!("{place:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{table}\n%%EOF\n", at.len() + 1).as_bytes());
    out
}

// The page of the review's probe: one glyph of `A` drawn in a TrueType font whose program is object 7, with the dictionary and data given.
fn page_with_font_program(program_dict: &str, program: &[u8]) -> Vec<u8> {
    let content = b"BT /F1 10 Tf 40 700 Td (A) Tj ET";
    file(&[
        object(1, "/Type /Catalog /Pages 2 0 R", None),
        object(2, "/Type /Pages /Kids [3 0 R] /Count 1", None),
        object(3, "/Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R", None),
        object(4, "", Some(content)),
        object(5, "/Type /Font /Subtype /TrueType /BaseFont /X /FirstChar 65 /LastChar 65 /Widths [500] /FontDescriptor 6 0 R", None),
        object(
            6,
            "/Type /FontDescriptor /FontName /X /Flags 32 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 7 0 R",
            None,
        ),
        object(7, program_dict, Some(program)),
    ])
}

fn flate_program(size: usize) -> Vec<u8> {
    page_with_font_program(&format!("/Length1 {size} /Filter /FlateDecode"), &zeros(size))
}

// What the host makes of a file, how much memory it held at its most, and how long it took.
fn made(bytes: &[u8]) -> (Prepared, usize, Duration) {
    let started = Instant::now();
    let (prepared, held) = peak(|| prepare_here(Kind::Pdf, bytes, &|| false));
    (prepared, held, started.elapsed())
}

fn refused(name: &str, bytes: &[u8]) {
    assert!(bytes.len() < PREVIEW, "{name}: {} bytes is over the preview's cap", bytes.len());
    let (prepared, held, took) = made(bytes);
    assert!(prepared == Prepared::Unreadable, "{name}: not refused");
    assert!(held < HELD, "{name}: the host held {} MiB", held >> 20);
    // A ceiling that matters only on failure (a loaded host is several times slower); the outcome asserted around it is the proof.
    assert!(took < Duration::from_secs(30), "{name}: took {took:?}");
}

#[test]
fn a_font_program_that_unpacks_to_half_a_gigabyte_from_under_the_preview_cap_is_refused_unread() {
    // The review's probe: 3.2 MiB of file, 512 MiB of zeros once unpacked, which the engine unpacked in 834 ms and held all of.
    let bomb = flate_program(512 << 20);
    assert!(bomb.len() < PREVIEW && bomb.len() > 3 << 20, "{}", bomb.len());
    refused("a font program of half a gigabyte", &bomb);
}

#[test]
fn a_font_program_of_the_size_fonts_are_is_no_bomb_and_the_host_holds_no_more_than_it_does_for_it() {
    // A control, so that the refusals here are for what the streams unpack to: a program of 1 MiB (which is no font, and which the engine says so of) is
    // read, not refused, and held no more than its size.
    let (prepared, held, _) = made(&flate_program(1 << 20));
    assert!(prepared != Prepared::Unreadable);
    assert!(held < 8 << 20, "{} MiB", held >> 20);
}

#[test]
fn a_bomb_is_refused_however_the_file_names_it_or_where_it_hides_it() {
    let bomb = zeros(256 << 20);
    // What a stream is called is not how a viewer uses it: a picture's dictionary on a font program, a function's keys on a font, the filter spelled out
    // by an abbreviation.
    refused(
        "called a picture",
        &page_with_font_program("/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode", &bomb),
    );
    refused("with a function's keys", &page_with_font_program("/FunctionType 0 /Filter /FlateDecode", &bomb));
    refused("filter spelled Fl", &page_with_font_program("/Filter /Fl", &bomb));
    refused("filter as an array", &page_with_font_program("/Filter [/FlateDecode]", &bomb));
    refused("the first of two filters", &page_with_font_program("/Filter [/FlateDecode /Crypt]", &bomb));
    refused("with a predictor", &page_with_font_program("/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 4 >>", &bomb));
}

#[test]
fn a_stream_whose_filter_the_file_gives_by_reference_or_whose_columns_are_a_great_many_is_refused() {
    let small = zeros(1000);
    // A viewer follows `/Filter 8 0 R`; this reading does not, so it does not know what the stream is packed in.
    let mut by_reference = page_with_font_program("/Filter 8 0 R", &small);
    by_reference.extend_from_slice(b"8 0 obj\n/FlateDecode\nendobj\n");
    refused("a filter by reference", &by_reference);
    refused("an array with a reference in it", &page_with_font_program("/Filter [8 0 R]", &small));
    // A predictor allocates a row of `Columns` pixels before it looks at the data.
    refused("columns in the billions", &page_with_font_program("/Filter /FlateDecode /DecodeParms << /Predictor 15 /Columns 4000000000 >>", &small));
}

#[test]
fn a_stream_the_host_cannot_unpack_is_left_to_a_viewer_only_when_it_could_not_make_a_great_deal_of_it() {
    // A viewer's decoder reads on past damage: a stream that is cut, or has a wrong header, is read by it for what it holds. Its output cannot be more than
    // the filter's own best (DEFLATE 1,032 to the byte, LZW 4,096 to a code), so a short one is no more than a stream may hold, and a long one is refused.
    let damaged = |size: usize| {
        let mut data = zeros(size);
        data[0] = 0;
        data
    };
    let lzw = |size: usize| (0..size).map(|n| u8::try_from(n % 251).expect("a byte")).collect::<Vec<u8>>();
    // Pairs of a run of 128 zeros: the most run length makes.
    let runs = |size: usize| (0..size).map(|n| if n % 2 == 0 { 129 } else { 0 }).collect::<Vec<u8>>();
    for (name, dict, short, long) in [
        ("a wrong header", "/Filter /FlateDecode", damaged(1 << 12), damaged(40 << 20)),
        ("LZW", "/Filter /LZWDecode", lzw(1000), lzw(10_000)),
        ("a run-length stream", "/Filter /RunLengthDecode", runs(1000), runs(200_000)),
    ] {
        let (prepared, held, _) = made(&page_with_font_program(dict, &short));
        assert!(prepared != Prepared::Unreadable, "{name}, short");
        assert!(held < HELD, "{name}");
        refused(&format!("{name}, long"), &page_with_font_program(dict, &long));
    }
}

#[test]
fn a_bomb_inside_the_data_of_another_stream_that_the_file_s_table_points_at_is_refused() {
    // A stream that stands inside the data of another, with the file's table pointing at it (a viewer reads an object where the table says, however the
    // objects before it end), is not skipped with the data of the one it hides in.
    let bomb = zeros(256 << 20);
    let hidden = object(7, "/Length1 1 /Filter /FlateDecode", Some(&bomb));
    let mut out = b"%PDF-1.7\n".to_vec();
    let mut at = Vec::new();
    let content = b"BT /F1 10 Tf 40 700 Td (A) Tj ET";
    let plain = [
        object(1, "/Type /Catalog /Pages 2 0 R", None),
        object(2, "/Type /Pages /Kids [3 0 R] /Count 1", None),
        object(3, "/Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R", None),
        object(4, "", Some(content)),
        object(5, "/Type /Font /Subtype /TrueType /BaseFont /X /FirstChar 65 /LastChar 65 /Widths [500] /FontDescriptor 6 0 R", None),
        object(
            6,
            "/Type /FontDescriptor /FontName /X /Flags 32 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 7 0 R",
            None,
        ),
    ];
    for object in &plain {
        at.push(out.len());
        out.extend_from_slice(object);
    }
    // Object 8 is a stream of plain bytes, a decoy, whose data is object 7 whole.
    let decoy = out.len();
    out.extend_from_slice(format!("8 0 obj\n<< /Length {} >>\nstream\n", hidden.len()).as_bytes());
    at.insert(6, decoy + format!("8 0 obj\n<< /Length {} >>\nstream\n", hidden.len()).len());
    out.extend_from_slice(&hidden);
    out.extend_from_slice(b"\nendstream\nendobj\n");
    let bytes = trailer(out, &at);
    refused("a stream inside the data of another", &bytes);
}

#[test]
fn the_engine_ends_a_file_that_asks_it_for_more_work_than_it_is_given_time_for() {
    // A form that draws four of the next, twelve deep: sixteen million draws of a form that paints nothing but its clip, each of which is the engine's own
    // work. It is stopped by the clock, not by the file's size.
    let mut objects = vec![
        object(1, "/Type /Catalog /Pages 2 0 R", None),
        object(2, "/Type /Pages /Kids [3 0 R] /Count 1", None),
        object(3, "/Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /X 5 0 R >> >> /Contents 4 0 R", None),
        object(4, "", Some(b"/X Do")),
    ];
    let depth = 12;
    for level in 0..depth {
        let next = if level + 1 < depth { "/X 6 0 R".replace('6', &(6 + level).to_string()) } else { String::new() };
        let draws: &[u8] = if level + 1 < depth { b"/X Do /X Do /X Do /X Do" } else { b"0 0 m 1 1 l" };
        objects.push(object(5 + level, &format!("/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Resources << /XObject << {next} >> >>"), Some(draws)));
    }
    let bytes = file(&objects);
    let never = || false;
    let budget = Budget::new(1 << 40, Duration::from_secs(60), &never);
    let started = Instant::now();
    let seen = super::engine::read_for_test(&bytes, &budget, Duration::from_millis(300));
    assert!(seen.is_err(), "the engine read it all");
    // A ceiling that matters only on failure (a loaded host is several times slower); the outcome asserted around it is the proof.
    assert!(started.elapsed() < Duration::from_secs(30), "{:?}", started.elapsed());
}

// ---- The fifth review: what the worker's cap holds whatever the file is called and wherever the engine reads it -----------------------------------------

/// What the worker may hold (`isolate::HEAP`): a file that asks the engine for more is ended there. The tests below say the files they use do ask for more.
const WORKER_CAP: usize = 256 << 20;

// What a worker made of a file, with what the host held for it (the file's own copy and the worker's answer, and nothing the file asked of the worker).
fn in_a_worker(name: &str, bytes: &[u8]) -> Ran {
    assert!(bytes.len() < PREVIEW, "{name}: {} bytes is over the preview's cap", bytes.len());
    let started = Instant::now();
    let (ran, held) = peak(|| run(Kind::Pdf, bytes, &|| false));
    assert!(held < 2 * bytes.len() + (1 << 20), "{name}: the host held {} MiB for a file of {} KiB", held >> 20, bytes.len() >> 10);
    assert!(ran.reply < 1 << 20, "{name}: the worker said {} bytes", ran.reply);
    // A ceiling that matters only on failure (a loaded host is several times slower); the outcome asserted around it is the proof.
    assert!(started.elapsed() < Duration::from_secs(120), "{name}: took {:?}", started.elapsed());
    ran
}

// A file that the worker is ended for: at the cap, and the host reads that as a file that cannot be read.
fn ended_at_the_cap(name: &str, bytes: &[u8]) {
    let ran = in_a_worker(name, bytes);
    assert_eq!(ran.ended, Ended::Capped, "{name}");
    assert_eq!(prepare(Kind::Pdf, bytes, &|| false), Prepared::Unreadable, "{name}");
}

// A control: read, in a worker, with room to spare.
fn read_in_a_worker(name: &str, bytes: &[u8]) {
    let ran = in_a_worker(name, bytes);
    assert!(matches!(ran.ended, Ended::Made(Prepared::Same(_) | Prepared::Text(_))), "{name}: {:?}", ran.ended);
    assert!(ran.peak < WORKER_CAP / 2, "{name}: the worker held {} MiB", ran.peak >> 20);
}

fn be16(value: u16) -> [u8; 2] {
    value.to_be_bytes()
}

// A picture dictionary, with `filter` as what the stream is packed in.
fn picture(filter: &str) -> String {
    format!("/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 1 {filter}")
}

// The page information segment of an embedded JBIG2 stream (7.4.8) that says the page is `width` by `height`, and nothing else.
fn jbig2_page(width: u32, height: u32) -> Vec<u8> {
    let mut page = Vec::new();
    page.extend_from_slice(&width.to_be_bytes());
    page.extend_from_slice(&height.to_be_bytes());
    page.extend_from_slice(&[0; 8]);
    page.extend_from_slice(&[0, 0, 0]);
    // Segment number 0, type 48 (page information), no referred-to segments, page 1, the length of the data.
    let mut segment = vec![0, 0, 0, 0, 48, 0, 1];
    segment.extend_from_slice(&u32::try_from(page.len()).expect("a length").to_be_bytes());
    segment.extend_from_slice(&page);
    segment
}

#[test]
fn a_picture_codec_that_a_font_program_reaches_is_ended_at_the_cap_whatever_size_the_codec_makes_of_its_header() {
    // M2. A stream that calls itself a picture is let through unread (a viewer reads its pixels lazily), and the engine reads it as the font program the
    // file uses it for, with no size given, so the codec sizes its output from the header of the bytes: a JBIG2 page of 65535 by 65535 is 4 GiB of
    // white, written; a CCITT stream with 2,000,000,000 rows is as many bytes as columns times that.
    ended_at_the_cap("JBIG2 as a font program", &page_with_font_program(&picture("/Filter /JBIG2Decode"), &jbig2_page(65535, 65535)));
    ended_at_the_cap(
        "CCITT as a font program",
        &page_with_font_program(&picture("/Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns 1728 /Rows 2000000000 >>"), &[0, 1, 0, 1, 0, 1, 0, 1]),
    );
    // The same codecs on a real, small picture used as a picture are no bomb: a page of 8 by 8.
    read_in_a_worker("a JBIG2 page of 8 by 8 as a font program", &page_with_font_program(&picture("/Filter /JBIG2Decode"), &jbig2_page(8, 8)));
}

// A page that draws one glyph in a TrueType font whose program is object 7, which is not in the file's body but in the object stream 8, which the xref
// stream 9 says (type 2): the program is `unpacked` bytes of nothing, packed in flate, inside an object stream that is itself packed in flate, so
// nothing in the file's own bytes is the word `stream`, and the file is under 2 MiB.
fn program_in_an_object_stream(unpacked: usize) -> Vec<u8> {
    let program = zeros(unpacked);
    let mut inner = format!("<< /Length1 {unpacked} /Filter /FlateDecode /Length {} >>\nstream\n", program.len()).into_bytes();
    inner.extend_from_slice(&program);
    inner.extend_from_slice(b"\nendstream");
    let head = b"7 0 ";
    let mut plain = head.to_vec();
    plain.extend_from_slice(&inner);
    let packed = literals_then_zeros(&plain, 0);
    let mut out = b"%PDF-1.7\n".to_vec();
    let mut at = [0usize; 10];
    let objects = [
        (1, object(1, "/Type /Catalog /Pages 2 0 R", None)),
        (2, object(2, "/Type /Pages /Kids [3 0 R] /Count 1", None)),
        (3, object(3, "/Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R", None)),
        (4, object(4, "", Some(b"BT /F1 10 Tf 40 700 Td (A) Tj ET"))),
        (5, object(5, "/Type /Font /Subtype /TrueType /BaseFont /X /FirstChar 65 /LastChar 65 /Widths [500] /FontDescriptor 6 0 R", None)),
        (
            6,
            object(
                6,
                "/Type /FontDescriptor /FontName /X /Flags 32 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 7 0 R",
                None,
            ),
        ),
        (8, object(8, &format!("/Type /ObjStm /N 1 /First {} /Filter /FlateDecode", head.len()), Some(&packed))),
    ];
    for (number, bytes) in &objects {
        at[*number] = out.len();
        out.extend_from_slice(bytes);
    }
    let table = out.len();
    let mut rows = Vec::new();
    for (number, &place) in at.iter().enumerate() {
        let (kind, place, more) = match number {
            0 => (0u8, 0usize, 255u8),
            7 => (2, 8, 0),
            9 => (1, table, 0),
            _ => (1, place, 0),
        };
        rows.push(kind);
        rows.extend_from_slice(&u32::try_from(place).expect("a place").to_be_bytes());
        rows.push(more);
    }
    out.extend_from_slice(&object(9, "/Type /XRef /Size 10 /W [1 4 1] /Root 1 0 R", Some(&rows)));
    out.extend_from_slice(format!("startxref\n{table}\n%%EOF\n").as_bytes());
    out
}

#[test]
fn a_font_program_inside_a_compressed_object_stream_is_ended_at_the_cap() {
    // M3. The object stream is held to its cap and read for its words, and a stream that stands inside what it unpacks to is read by the engine (it
    // takes any object where the table says) and was never vetted: the review's probe, one wrapper deeper.
    let bomb = program_in_an_object_stream(512 << 20);
    assert!(bomb.len() < 4 << 20, "{}", bomb.len());
    ended_at_the_cap("a font program of half a gigabyte in an object stream", &bomb);
    // The control: the same file with a program of 1 MiB is read, so the refusal above is for what it unpacks to.
    read_in_a_worker("a font program of 1 MiB in an object stream", &program_in_an_object_stream(1 << 20));
}

// A TrueType program with its tables in a few hundred bytes, as its head (it ends in nothing).
fn tiny_truetype() -> Vec<u8> {
    let mut head = Vec::new();
    for part in [&[0u8, 1, 0, 0][..], &[0, 1, 0, 0], &[0; 4], &[0x5F, 0x0F, 0x3C, 0xF5], &[0, 0], &be16(1000), &[0; 16], &[0; 4], &be16(1000), &be16(1000)] {
        head.extend_from_slice(part);
    }
    head.extend_from_slice(&[0, 0, 0, 8, 0, 2, 0, 0, 0, 0]);
    let mut hhea = vec![0, 1, 0, 0];
    for value in [900u16, 0xFF38, 0, 1000, 0, 0, 1000, 1, 0, 0, 0, 0, 0, 0, 0, 1] {
        hhea.extend_from_slice(&be16(value));
    }
    let mut subtable = Vec::new();
    for value in [4u16, 32, 0, 4, 4, 1, 0, 65, 0xFFFF, 0, 65, 0xFFFF, 0xFFBF, 1, 0, 0] {
        subtable.extend_from_slice(&be16(value));
    }
    let mut cmap = [0u8, 0, 0, 1, 0, 3, 0, 1, 0, 0, 0, 12].to_vec();
    cmap.extend_from_slice(&subtable);
    let mut maxp = vec![0, 0, 0x50, 0];
    maxp.extend_from_slice(&be16(1));
    let tables: [(&[u8; 4], Vec<u8>); 7] =
        [(b"cmap", cmap), (b"glyf", vec![0; 4]), (b"head", head), (b"hhea", hhea), (b"hmtx", vec![0x01, 0xF4, 0, 0]), (b"loca", vec![0; 4]), (b"maxp", maxp)];
    let mut out = vec![0, 1, 0, 0];
    out.extend_from_slice(&be16(7));
    out.extend_from_slice(&[0; 6]);
    let at = 12 + 16 * tables.len();
    let mut body = Vec::new();
    for (tag, table) in &tables {
        out.extend_from_slice(*tag);
        out.extend_from_slice(&[0; 4]);
        out.extend_from_slice(&u32::try_from(at + body.len()).expect("a place").to_be_bytes());
        out.extend_from_slice(&u32::try_from(table.len()).expect("a length").to_be_bytes());
        body.extend_from_slice(table);
        while body.len() % 4 != 0 {
            body.push(0);
        }
    }
    out.extend_from_slice(&body);
    out
}

// A page that draws one glyph in each of `count` TrueType fonts, each with a program of its own that is `padding` bytes of nothing after its tables. The
// packing here is the fixed codes' (about 160 to 1, where a compressor makes 1,000 to 1), so a program of 1 MiB is about 6.6 KiB, and 400 of them are a file
// of 2.6 MiB: each is under what a stream's cap divided by flate's best allows (8,128 bytes), so none is looked at.
fn many_font_programs(count: usize, padding: usize) -> Vec<u8> {
    let head = tiny_truetype();
    let program = literals_then_zeros(&head, padding);
    let dict = format!("/Length1 {} /Filter /FlateDecode", head.len() + padding);
    let fonts: Vec<String> = (0..count).map(|index| format!("/F{index} {} 0 R", 5 + 3 * index)).collect();
    let draws: Vec<String> = (0..count).map(|index| format!("/F{index} 10 Tf (A) Tj")).collect();
    let mut objects = vec![
        object(1, "/Type /Catalog /Pages 2 0 R", None),
        object(2, "/Type /Pages /Kids [3 0 R] /Count 1", None),
        object(3, &format!("/Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << {} >> >> /Contents 4 0 R", fonts.join(" ")), None),
        object(4, "", Some(format!("BT {} ET", draws.join(" ")).as_bytes())),
    ];
    for index in 0..count {
        let number = u32::try_from(5 + 3 * index).expect("a number");
        objects.push(object(
            number,
            &format!("/Type /Font /Subtype /TrueType /BaseFont /X{index} /FirstChar 65 /LastChar 65 /Widths [500] /FontDescriptor {} 0 R", number + 1),
            None,
        ));
        objects.push(object(
            number + 1,
            &format!("/Type /FontDescriptor /FontName /X{index} /Flags 32 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 {} 0 R", number + 2),
            None,
        ));
        objects.push(object(number + 2, &dict, Some(&program)));
    }
    file(&objects)
}

#[test]
fn a_great_many_font_programs_that_are_each_small_are_ended_when_the_engine_holds_more_than_the_cap_of_them() {
    // M4. Each program is under 7 KiB packed (so none is unpacked to be looked at) and 1 MiB unpacked, and the engine keeps every font it loaded for the
    // whole read: 400 of them are 400 MiB held, from under 3 MiB of file (a compressor makes the same of 7 MiB programs, which is 2.8 GiB).
    let programs = many_font_programs(400, 1 << 20);
    assert!(programs.len() < 4 << 20, "{}", programs.len());
    ended_at_the_cap("400 font programs of 1 MiB", &programs);
    // The controls: one, and ten, are read (the cap is not a reason to refuse a document that has fonts).
    read_in_a_worker("one font program of 1 MiB", &many_font_programs(1, 1 << 20));
    read_in_a_worker("ten font programs of 1 MiB", &many_font_programs(10, 1 << 20));
}

#[test]
fn the_review_s_fourth_probe_is_refused_in_a_worker_as_it_is_in_the_reading_itself() {
    // The first refusal is still the vetting of the streams, which is cheap and needs no process to end; the worker is what holds when it does not.
    let ran = in_a_worker("the probe of round 4", &flate_program(512 << 20));
    assert_eq!(ran.ended, Ended::Made(Prepared::Unreadable));
}
