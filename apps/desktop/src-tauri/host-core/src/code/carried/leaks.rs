//! The files of the reviews, made by hand, each of which once got a secret out of the Mac in the clear. Each is a file a viewer shows with the
//! secret in it, made as a producer makes it, and each now ends as a copy with the secret gone: a PDF as the masked text of its pages, an Office file as a
//! copy with the words masked. These tests use nothing of the readers but [`prepare`], so that they say what a person gets and can be run against any
//! version of them.

use super::inflate::tests::stored;
use super::{Kind, Prepared, prepare_here};

const TOKEN: &str = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";

// Whether any ten characters of the token stand in `text`: a half of it, however short, is a leak.
fn leaks(text: &[u8]) -> bool {
    let text = String::from_utf8_lossy(text);
    (0..=TOKEN.len() - 10).any(|at| text.contains(&TOKEN[at..at + 10]))
}

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len()).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).expect("hex")).collect()
}

fn made(kind: Kind, bytes: &[u8]) -> Prepared {
    prepare_here(kind, bytes, &|| false)
}

// ---- PDF -------------------------------------------------------------------------------------------------------------------------------------------

fn object(number: u32, dict: &str, body: &[u8]) -> Vec<u8> {
    let mut out = format!("{number} 0 obj\n<< {dict} /Length {} >>\nstream\n", body.len()).into_bytes();
    out.extend_from_slice(body);
    out.extend_from_slice(b"\nendstream\nendobj\n");
    out
}

fn pdf(objects: &[Vec<u8>]) -> Vec<u8> {
    // The page tree, a page that draws object 4 and a font, as a producer writes them: the engine reads a page through them.
    let mut out = b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n\
        2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n\
        3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 8 0 R >> >> /Contents 4 0 R >>\nendobj\n\
        8 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n"
        .to_vec();
    for object in objects {
        out.extend_from_slice(object);
    }
    out.extend_from_slice(b"trailer\n<< /Size 9 /Root 1 0 R >>\nstartxref\n9\n%%EOF\n");
    out
}

// The page's words in a stream a producer has packed: the same objects as the readers of the review met, with the packed bytes made by zlib.
const WRAPPED: &str = "78da730a51d077335430345208495330375230373050084951d048cf28884f4c4a4e494d4bcfc8ccd25408c95208d152d0c8cec9cdcb2f282c2a2e292d2bafa8ac3230343236313533b7b0042b710d010090f51791";
const ADJACENT: &str = "78da730a51d077335430345208495330375230373050084951d048cf28884f4c4a4e494d4bcfc8cccacec9cdd35408c952b0345080c8e7171416159794969557545619181a199b989a995b5882d5b8860000023018a4";
const PACKED: &str = "78da05c1411682201405d0adbca18d0234a969e7d40afedc5301a2261f81b45abdf75e09c7bb84542007ada085001954c55b149e6cc090d1fbd83d9e2f635def87717acf81e39272f9acdbf7f71752d5cda9d5e70b1c2704de0ea01137da0108871d1d";
// A zip (an attached Word file) whose entry is packed.
const ZIPPED: &str = "504b0304140000000800f952655d2346d2c5630000007701000011000000776f72642f646f63756d656e742e786d6cb329b74ac94f2ecd4dcd2bb1b329b74aca4fa904d10520a2084494d81524161797e717a55829a46714c4272625a7a4a6a567646665e7e4e6e5171416159794969557545619181a199b989a995b58dae883f481c822305900262166eba35a38422d0700504b0304140000000800f952655dc71c173c0a00000008000000130000005b436f6e74656e745f54797065735d2e786d6cb309a92c482dd6b70300504b01021403140000000800f952655d2346d2c56300000077010000110000000000000000000000800100000000776f72642f646f63756d656e742e786d6c504b01021403140000000800f952655dc71c173c0a000000080000001300000000000000000000008001920000005b436f6e74656e745f54797065735d2e786d6c504b0506000000000200020080000000cd0000000000";

fn as_text(made: Prepared) -> Vec<u8> {
    match made {
        Prepared::Text(text) => text,
        other => panic!("not handed out as the text of the pages: {other:?}"),
    }
}

#[test]
fn a_token_a_line_was_wrapped_in_is_masked_in_the_text_that_is_sent() {
    let page = object(4, "/Filter /FlateDecode", &unhex(WRAPPED));
    let text = as_text(made(Kind::Pdf, &pdf(&[page])));
    assert!(!leaks(&text), "{}", String::from_utf8_lossy(&text));
    assert!(String::from_utf8_lossy(&text).contains("[secret]"));
}

#[test]
fn a_token_drawn_as_two_pieces_side_by_side_is_masked_in_the_text_that_is_sent() {
    let page = object(4, "/Filter /FlateDecode", &unhex(ADJACENT));
    let text = as_text(made(Kind::Pdf, &pdf(&[page])));
    assert!(!leaks(&text), "{}", String::from_utf8_lossy(&text));
}

#[test]
fn the_same_words_in_one_piece_or_in_clear_are_masked_the_same() {
    for body in [
        stored(format!("BT /F1 12 Tf 72 700 Td (key {TOKEN}) Tj ET").as_bytes()),
        unhex(PACKED),
        stored(format!("BT /F1 12 Tf 72 700 Td [({}) -20 ({})] TJ ET", &TOKEN[..9], &TOKEN[9..]).as_bytes()),
    ] {
        let text = as_text(made(Kind::Pdf, &pdf(&[object(4, "/Filter /FlateDecode", &body)])));
        assert!(!leaks(&text), "{}", String::from_utf8_lossy(&text));
    }
}

#[test]
fn a_form_whose_resources_name_an_image_procedure_set_is_read_as_the_form_it_is() {
    // `/ProcSet [/PDF /Text /ImageB]` is a list of what the form uses, and no picture: the word `Image` in it said so to a reader that looked for the word.
    let form = object(
        7,
        "/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Filter /FlateDecode /Resources << /ProcSet [/PDF /Text /ImageB] >>",
        &stored(format!("BT /F1 9 Tf ({TOKEN}) Tj ET").as_bytes()),
    );
    let text = as_text(made(Kind::Pdf, &pdf(&[form])));
    assert!(!leaks(&text));
}

#[test]
fn a_stream_whose_dictionary_is_long_or_holds_the_word_obj_is_read_through_its_own_filter() {
    // The filter stands after 5,000 bytes of other keys: a reader that looks back a fixed way from the stream never meets it.
    let long = format!("/Pad ({}) /Filter /FlateDecode", "x".repeat(5000));
    let page = object(4, &long, &unhex(PACKED));
    let text = as_text(made(Kind::Pdf, &pdf(&[page])));
    assert!(!leaks(&text), "a long dictionary");
    // `obj` inside the dictionary, after the filter: a name, and no beginning of an object.
    let page = object(4, "/Filter /FlateDecode /Name /Xobj1 /Pad (obj)", &unhex(PACKED));
    let text = as_text(made(Kind::Pdf, &pdf(&[page])));
    assert!(!leaks(&text), "the word obj in a dictionary");
}

#[test]
fn a_file_attached_to_a_pdf_that_is_no_text_is_not_sent_in_the_clear() {
    let attached = unhex(ZIPPED);
    let files = b"5 0 obj\n<< /Type /Filespec /F (notes.docx) /EF << /F 7 0 R >> >>\nendobj\n".to_vec();
    let page = object(4, "/Filter /FlateDecode", &stored(b"BT /F1 12 Tf 72 700 Td (A page of words) Tj ET"));
    for dict in ["/Type /EmbeddedFile /Subtype /application#2Fzip", "/Params << /Size 600 >>"] {
        let bytes = pdf(&[page.clone(), files.clone(), object(7, dict, &attached)]);
        let text = as_text(made(Kind::Pdf, &bytes));
        assert!(String::from_utf8_lossy(&text).contains("A page of words"), "the person still has the words of the page ({dict})");
    }
}

#[test]
fn an_attached_text_file_with_no_secret_in_it_leaves_the_pdf_as_it_is() {
    let files = b"5 0 obj\n<< /Type /Filespec /F (notes.txt) /EF << /F 7 0 R >> >>\nendobj\n".to_vec();
    let page = object(4, "/Filter /FlateDecode", &stored(b"BT /F1 12 Tf 72 700 Td (A page of words) Tj ET"));
    let bytes = pdf(&[page, files, object(7, "/Type /EmbeddedFile", b"Remember the milk.\n")]);
    assert_eq!(made(Kind::Pdf, &bytes), Prepared::Same(bytes));
}

#[test]
fn a_locked_file_is_locked_however_the_key_is_spelled() {
    let mut bytes = pdf(&[object(4, "/Filter /FlateDecode", &stored(b"BT (hello) Tj ET"))]);
    let at = bytes.windows(7).position(|window| window == b"/Size 9").expect("the trailer");
    bytes.splice(at..at, b"/Encr#79pt 8 0 R ".iter().copied());
    assert_eq!(made(Kind::Pdf, &bytes), Prepared::Unreadable);
}

#[test]
fn a_stream_with_a_predictor_or_a_filter_nobody_undoes_is_not_sent_as_the_pdf_it_is_in() {
    let page = object(4, "/Filter /FlateDecode", &stored(b"BT /F1 12 Tf 72 700 Td (A page of words) Tj ET"));
    for dict in ["/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 5 >>", "/Filter /LZWDecode", "/Filter [/ASCIIHexDecode /Crypt]"] {
        let bytes = pdf(&[page.clone(), object(5, dict, b"x")]);
        assert!(matches!(made(Kind::Pdf, &bytes), Prepared::Text(_)), "{dict}");
    }
    // The same page with nothing the reader does not understand goes as it is.
    let bytes = pdf(&[page.clone(), object(5, "/Filter /FlateDecode", &stored(b"0 0 m"))]);
    assert_eq!(made(Kind::Pdf, &bytes), Prepared::Same(bytes));
}

#[test]
fn twenty_thousand_streams_cost_no_more_than_the_file() {
    let mut bytes = b"%PDF-1.7\n".to_vec();
    for number in 1..=20_000 {
        bytes.extend_from_slice(format!("{number} 0 obj\n<< /Length 1 >>\nstream\nx\nendstream\nendobj\n").as_bytes());
    }
    bytes.extend_from_slice(b"trailer\n<< /Root 1 0 R >>\n%%EOF\n");
    assert!(bytes.len() < 4 << 20);
    // Linear work: a budget of a few dozen units a byte is enough, and one that is quadratic could not do it.
    let budget = super::budget::Budget::new(bytes.len() * 60, std::time::Duration::from_secs(60), &|| false);
    let started = std::time::Instant::now();
    // There is no page in it to read, so the answer is that it has no words to send; what is measured is that the work was done within the budget.
    let _ = super::pdf::prepare(&bytes, &budget);
    assert!(!budget.failed(), "linear work");
    assert!(started.elapsed() < std::time::Duration::from_secs(3), "{:?}", started.elapsed());
}

// ---- Office ----------------------------------------------------------------------------------------------------------------------------------------

// A zip of entries given as `(name, method, packed, unpacked size)`.
fn zip_of(entries: &[(&str, u16, &[u8], usize)]) -> Vec<u8> {
    let short = |value: usize| u16::try_from(value).expect("a short").to_le_bytes();
    let long = |value: usize| u32::try_from(value).expect("a long").to_le_bytes();
    let (mut out, mut directory) = (Vec::new(), Vec::new());
    for (name, method, packed, unpacked) in entries {
        let offset = out.len();
        out.extend_from_slice(b"PK\x03\x04\x14\0\0\0");
        out.extend_from_slice(&method.to_le_bytes());
        out.extend_from_slice(&[0; 8]);
        out.extend_from_slice(&long(packed.len()));
        out.extend_from_slice(&long(*unpacked));
        out.extend_from_slice(&short(name.len()));
        out.extend_from_slice(&[0, 0]);
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(packed);
        directory.extend_from_slice(b"PK\x01\x02\x14\0\x14\0\0\0");
        directory.extend_from_slice(&method.to_le_bytes());
        directory.extend_from_slice(&[0; 8]);
        directory.extend_from_slice(&long(packed.len()));
        directory.extend_from_slice(&long(*unpacked));
        directory.extend_from_slice(&short(name.len()));
        directory.extend_from_slice(&[0; 12]);
        directory.extend_from_slice(&long(offset));
        directory.extend_from_slice(name.as_bytes());
    }
    let start = out.len();
    out.extend_from_slice(&directory);
    out.extend_from_slice(b"PK\x05\x06\0\0\0\0");
    out.extend_from_slice(&short(entries.len()));
    out.extend_from_slice(&short(entries.len()));
    out.extend_from_slice(&long(directory.len()));
    out.extend_from_slice(&long(start));
    out.extend_from_slice(&[0, 0]);
    out
}

fn stored_zip(parts: &[(&str, Vec<u8>)]) -> Vec<u8> {
    let entries: Vec<(&str, u16, &[u8], usize)> = parts.iter().map(|(name, data)| (*name, 0, data.as_slice(), data.len())).collect();
    zip_of(&entries)
}

const TYPES: &str =
    "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"xml\" ContentType=\"application/xml\"/></Types>";

fn package(main: &str, document: &str, more: &[(&str, Vec<u8>)]) -> Vec<(String, Vec<u8>)> {
    let mut parts = vec![
        ("[Content_Types].xml".to_owned(), TYPES.as_bytes().to_vec()),
        (
            "_rels/.rels".to_owned(),
            format!("<Relationships><Relationship Id=\"rId1\" Type=\"officeDocument\" Target=\"{main}\"/></Relationships>").into_bytes(),
        ),
        (main.to_owned(), document.as_bytes().to_vec()),
    ];
    parts.extend(more.iter().map(|(name, data)| ((*name).to_owned(), data.clone())));
    parts
}

fn zipped(parts: &[(String, Vec<u8>)]) -> Vec<u8> {
    let borrowed: Vec<(&str, Vec<u8>)> = parts.iter().map(|(name, data)| (name.as_str(), data.clone())).collect();
    stored_zip(&borrowed)
}

fn copy(kind: Kind, parts: &[(String, Vec<u8>)]) -> Vec<u8> {
    match made(kind, &zipped(parts)) {
        Prepared::Same(bytes) => bytes,
        other => panic!("not a copy: {other:?}"),
    }
}

fn contains(bytes: &[u8], needle: &str) -> bool {
    bytes.windows(needle.len()).any(|window| window == needle.as_bytes())
}

#[test]
fn a_token_split_over_runs_by_a_colour_is_masked_in_a_slide() {
    let fill = "<a:rPr lang=\"en-US\"><a:solidFill><a:schemeClr val=\"tx1\"/></a:solidFill></a:rPr>";
    let slide = format!(
        "<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r>{fill}<a:t>{}</a:t></a:r><a:r>{fill}<a:t>{}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>",
        &TOKEN[..17],
        &TOKEN[17..]
    );
    let out = copy(Kind::Pptx, &package("ppt/presentation.xml", "<p:presentation/>", &[("ppt/slides/slide1.xml", slide.into_bytes())]));
    assert!(!leaks(&out) && contains(&out, "[secret]"));
}

#[test]
fn a_token_split_over_runs_by_a_comment_a_content_control_or_a_ligature_setting_is_masked_in_a_document() {
    let (a, b) = (&TOKEN[..15], &TOKEN[15..]);
    let w = "xmlns:w=\"w\" xmlns:w14=\"w14\"";
    for (what, body) in [
        ("a comment range", format!("<w:r><w:t>{a}</w:t></w:r><w:commentRangeStart w:id=\"0\"/><w:r><w:t>{b}</w:t></w:r><w:commentRangeEnd w:id=\"0\"/>")),
        (
            "a content control",
            format!("<w:r><w:t>{a}</w:t></w:r><w:sdt><w:sdtPr><w:alias w:val=\"x\"/></w:sdtPr><w:sdtContent><w:r><w:t>{b}</w:t></w:r></w:sdtContent></w:sdt>"),
        ),
        (
            "a ligature setting",
            format!(
                "<w:r><w:rPr><w14:ligatures w14:val=\"standardContextual\"/></w:rPr><w:t>{a}</w:t></w:r><w:r><w:rPr><w14:ligatures w14:val=\"standardContextual\"/></w:rPr><w:t>{b}</w:t></w:r>"
            ),
        ),
        ("a language mark", format!("<w:r><w:t>{a}</w:t></w:r><w:r><w:rPr><w:lang w:val=\"en-GB\"/></w:rPr><w:t>{b}</w:t></w:r>")),
        ("a revision", format!("<w:r><w:t>{a}</w:t></w:r><w:ins w:id=\"3\" w:author=\"x\"><w:r><w:t>{b}</w:t></w:r></w:ins>")),
        ("a made-up element", format!("<w:r><w:t>{a}</w:t></w:r><w:somethingNew w:val=\"1\"/><w:r><w:t>{b}</w:t></w:r>")),
    ] {
        let document = format!("<w:document {w}><w:body><w:p>{body}</w:p></w:body></w:document>");
        let out = copy(Kind::Docx, &package("word/document.xml", &document, &[]));
        assert!(!leaks(&out), "{what}");
        assert!(contains(&out, "[secret]"), "{what}");
    }
}

#[test]
fn a_token_in_one_run_next_to_words_of_the_next_paragraph_is_masked_alone() {
    // Joined to the word after it a token is longer than a service makes it; read alone it is the token.
    let document = format!("<w:document><w:body><w:p><w:r><w:t>{TOKEN}</w:t></w:r><w:r><w:t>42 more</w:t></w:r></w:p></w:body></w:document>");
    let out = copy(Kind::Docx, &package("word/document.xml", &document, &[]));
    assert!(!leaks(&out));
}

#[test]
fn the_bytes_after_a_part_s_packed_data_inside_its_room_in_the_zip_are_not_carried() {
    // A deflate stream of one stored block, and the token after it, inside the size the zip gives the entry.
    let text = b"<w:document><w:body><w:p><w:r><w:t>hello</w:t></w:r></w:p></w:body></w:document>";
    let mut packed = vec![1];
    packed.extend_from_slice(&u16::try_from(text.len()).expect("a size").to_le_bytes());
    packed.extend_from_slice(&(!u16::try_from(text.len()).expect("a size")).to_le_bytes());
    packed.extend_from_slice(text);
    packed.extend_from_slice(format!("   {TOKEN}").as_bytes());
    let entries: Vec<(&str, u16, &[u8], usize)> =
        vec![("[Content_Types].xml", 0, TYPES.as_bytes(), TYPES.len()), ("word/document.xml", 8, &packed, text.len())];
    let out = match made(Kind::Docx, &zip_of(&entries)) {
        Prepared::Same(bytes) => bytes,
        other => panic!("{other:?}"),
    };
    assert!(!leaks(&out));
    assert!(contains(&out, "hello"));
}

#[test]
fn a_picture_or_a_zip_packed_in_base64_in_a_drawing_is_stripped_or_left_out() {
    let base64 = |bytes: &[u8]| -> String {
        const SET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        bytes
            .chunks(3)
            .map(|chunk| {
                let value = chunk.iter().enumerate().fold(0u32, |sum, (index, &byte)| sum | (u32::from(byte) << (16 - 8 * index)));
                let mut out: String = (0..=chunk.len()).map(|index| char::from(SET[usize::try_from((value >> (18 - 6 * index)) & 63).unwrap_or(0)])).collect();
                out.push_str(&"=".repeat(3 - chunk.len()));
                out
            })
            .collect()
    };
    let hidden = stored_zip(&[("a.txt", format!("{TOKEN} and more words to be sure").into_bytes())]);
    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    for (name, data) in [(&b"IHDR"[..], &[0u8, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0][..]), (b"tEXt", format!("Comment\0{TOKEN}").as_bytes()), (b"IEND", b"")] {
        png.extend_from_slice(&u32::try_from(data.len()).expect("a size").to_be_bytes());
        png.extend_from_slice(name);
        png.extend_from_slice(data);
        png.extend_from_slice(&[0; 4]);
    }
    let (zip64, png64) = (base64(&hidden), base64(&png));
    let document = format!(
        "<w:document><w:body><w:p><w:pict><v:shape o:gfxdata=\"{zip64}\"><v:imagedata src=\"data:image/png;base64,{png64}\"/></v:shape></w:pict></w:p></w:body></w:document>"
    );
    let out = copy(
        Kind::Docx,
        &package(
            "word/document.xml",
            &document,
            &[("word/drawings/d.svg", format!("<svg><image xlink:href=\"data:image/png;base64,{png64}\"/></svg>").into_bytes())],
        ),
    );
    assert!(!contains(&out, &zip64) && !contains(&out, &png64), "the blobs as they were are gone");
    assert!(contains(&out, "data:image/png;base64,"), "the picture is still a picture");
}

#[test]
fn the_ties_to_a_part_that_is_left_out_are_left_out_too() {
    let document = "<w:document><w:body><w:p><w:r><w:t>hello</w:t></w:r></w:p></w:body></w:document>";
    let mut parts =
        package("word/document.xml", document, &[("word/embeddings/oleObject1.bin", b"binary".to_vec()), ("word/_rels/document.xml.rels", Vec::new())]);
    let rels = "<Relationships xmlns=\"r\"><Relationship Id=\"rId1\" Type=\"ole\" Target=\"embeddings/oleObject1.bin\"/><Relationship Id=\"rId2\" Type=\"link\" Target=\"https://example.com/oleObject1.bin\" TargetMode=\"External\"/><Relationship Id=\"rId3\" Type=\"styles\" Target=\"styles.xml\"/></Relationships>";
    parts.last_mut().expect("rels").1 = rels.as_bytes().to_vec();
    parts.push(("word/styles.xml".to_owned(), b"<w:styles/>".to_vec()));
    parts[0].1 = TYPES
        .replace(
            "</Types>",
            "<Override PartName=\"/word/embeddings/oleObject1.bin\" ContentType=\"x\"/><Override PartName=\"/word/styles.xml\" ContentType=\"y\"/></Types>",
        )
        .into_bytes();
    let out = copy(Kind::Docx, &parts);
    assert!(!contains(&out, "embeddings/oleObject1.bin\""), "no tie to the part that is not in the copy");
    assert!(!contains(&out, "PartName=\"/word/embeddings"), "nor its content type");
    assert!(contains(&out, "Target=\"styles.xml\"") && contains(&out, "PartName=\"/word/styles.xml\""), "the ties to the parts that are stay");
    assert!(contains(&out, "TargetMode=\"External\""), "and a link to the web is no part");
}

// ---- Words that a detector cut short, and the colours of a picture ---------------------------------------------------------------------------------

#[test]
fn a_value_cut_at_its_longest_in_the_middle_of_a_token_has_no_tail_left_standing() {
    // A labelled value of more than 512 characters whose token starts after a dot, so that the cut falls inside the token.
    let text = format!("password: {}.{}", "aB3dE5gH7j".repeat(50).get(..495).expect("495"), TOKEN);
    assert_eq!(super::detect::mask(&text), "password: [secret]");
}

// A colour profile as a screen makes it: the header with its size and `acsp`, a table of one tag, and the tag.
fn profile(name: &str) -> Vec<u8> {
    let mut out = vec![0u8; 128];
    out[36..40].copy_from_slice(b"acsp");
    out.extend_from_slice(&1u32.to_be_bytes());
    let from = 128 + 4 + 12;
    out.extend_from_slice(b"desc");
    out.extend_from_slice(&u32::try_from(from).expect("a place").to_be_bytes());
    out.extend_from_slice(&u32::try_from(name.len()).expect("a size").to_be_bytes());
    out.extend_from_slice(name.as_bytes());
    let size = u32::try_from(out.len()).expect("a size").to_be_bytes();
    out[..4].copy_from_slice(&size);
    out
}

fn chunk(name: &[u8], data: &[u8]) -> Vec<u8> {
    let mut out = u32::try_from(data.len()).expect("a size").to_be_bytes().to_vec();
    out.extend_from_slice(name);
    out.extend_from_slice(data);
    out.extend_from_slice(&[0; 4]);
    out
}

fn png_with(profile_chunk: &[u8]) -> Vec<u8> {
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    out.extend(chunk(b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]));
    out.extend_from_slice(profile_chunk);
    out.extend(chunk(b"IDAT", &stored(&[0, 0, 0, 0])));
    out.extend(chunk(b"IEND", b""));
    out
}

fn icc_chunk(profile: &[u8]) -> Vec<u8> {
    chunk(b"iCCP", &[&b"Display P3\0\0"[..], &stored(profile)].concat())
}

fn sent(kind: Kind, bytes: &[u8]) -> Vec<u8> {
    match made(kind, bytes) {
        Prepared::Same(bytes) => bytes,
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_screenshot_keeps_the_colour_profile_it_was_made_in_and_a_profile_that_holds_a_secret_is_dropped() {
    let kept = png_with(&icc_chunk(&profile("Display P3")));
    assert_eq!(sent(Kind::Png, &kept), kept, "the colours stay");
    let secret = png_with(&icc_chunk(&profile(&format!("password: {}{} {TOKEN}", "Xk3Zp9QwLm2Rt7Vb", "4Nc8Yh1Jd6Fg5Sa0"))));
    assert_eq!(sent(Kind::Png, &secret), png_with(&[]), "a profile with a secret in its words is not kept");
    let not_a_profile = png_with(&icc_chunk(b"this is not a profile at all, only words that a person wrote there"));
    assert_eq!(sent(Kind::Png, &not_a_profile), png_with(&[]), "and what is no profile is not kept");
    // A great many of them cost no more than one: only the first is looked at.
    let many: Vec<u8> = (0..1000).flat_map(|_| icc_chunk(&profile("Display P3"))).collect();
    assert_eq!(sent(Kind::Png, &png_with(&many)), kept);
}

#[test]
fn a_phone_photo_keeps_the_colour_profile_it_was_made_in() {
    let segment = |code: u8, data: &[u8]| -> Vec<u8> {
        let mut out = vec![0xff, code];
        out.extend_from_slice(&u16::try_from(data.len() + 2).expect("a size").to_be_bytes());
        out.extend_from_slice(data);
        out
    };
    let build = |profile: &[u8]| -> Vec<u8> {
        let mut out = vec![0xff, 0xd8];
        out.extend(segment(0xe2, &[&b"ICC_PROFILE\0\x01\x01"[..], profile].concat()));
        out.extend(segment(0xdb, &[0; 65]));
        out.extend(segment(0xc0, &[8, 0, 1, 0, 1, 1, 1, 0x11, 0]));
        out.extend(segment(0xda, &[1, 1, 0, 0, 0x3f, 0]));
        out.extend_from_slice(&[0x7f, 0xff, 0xd9]);
        out
    };
    let photo = build(&profile("Display P3"));
    let out = sent(Kind::Jpeg, &photo);
    assert!(contains(&out, "ICC_PROFILE") && contains(&out, "Display P3"));
    let secret = sent(Kind::Jpeg, &build(&profile(&format!("token {TOKEN}"))));
    assert!(!contains(&secret, "ICC_PROFILE") && !leaks(&secret));
}

// ---- What a viewer shows is what the host reads -----------------------------------------------------------------------------------------------
//
// Each file below is one a viewer draws with the token in it, made the way a producer makes one (a page tree, a page, a font, a content stream). What
// is read of it is what an engine draws (`engine`), so each now ends as the page text with the token masked, or as nothing readable, and never as
// the file.

const HELVETICA: &str = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

// A PDF whose one page draws `content` in the font `F1` (object 5), as a producer writes one, under the header `head`.
fn viewer(content: &str, font: &str, head: &str) -> Vec<u8> {
    let mut out = format!(
        "{head}1 0 obj\n<< /Type /Catalog /Pages 3 0 R >>\nendobj\n3 0 obj\n<< /Type /Pages /Kids [4 0 R] /Count 1 >>\nendobj\n\
         4 0 obj\n<< /Type /Page /Parent 3 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 2 0 R >>\nendobj\n\
         5 0 obj\n{font}\nendobj\n"
    )
    .into_bytes();
    out.extend_from_slice(&object(2, "", content.as_bytes()));
    out.extend_from_slice(b"trailer\n<< /Root 1 0 R >>\n%%EOF\n");
    out
}

fn shows(content: &str) -> Vec<u8> {
    viewer(content, HELVETICA, "%PDF-1.7\n")
}

fn halves() -> (&'static str, &'static str) {
    (&TOKEN[..20], &TOKEN[20..])
}

#[test]
fn a_page_in_an_ordinary_font_is_still_sent_as_the_pdf_it_is() {
    let bytes = shows("BT /F1 12 Tf 72 700 Td (Quarterly report) Tj 0 -14 Td [(Revenue grew)-300(by four percent)] TJ ET");
    assert_eq!(made(Kind::Pdf, &bytes), Prepared::Same(bytes));
}

#[test]
fn a_font_that_renames_its_codes_by_glyph_names_is_read_as_the_viewer_reads_it() {
    // `/Differences` maps the codes A to Z and a to n to the glyph names of the token's characters: the viewer draws the token, the bytes say `ABC…`.
    let names = |c: char| match c {
        '_' => "underscore".to_owned(),
        '0'..='9' => ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"][usize::from(c as u8 - b'0')].to_owned(),
        c => c.to_string(),
    };
    let codes: Vec<u8> = (b'A'..=b'Z').chain(b'a'..=b'n').collect();
    let differences: String = codes.iter().zip(TOKEN.chars()).map(|(code, c)| format!("{code} /{} ", names(c))).collect();
    let font = format!("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Type /Encoding /Differences [ {differences}] >> >>");
    let content = format!("BT /F1 10 Tf 40 700 Td ({}) Tj ET", String::from_utf8_lossy(&codes));
    let text = as_text(made(Kind::Pdf, &viewer(&content, &font, "%PDF-1.7\n")));
    assert!(!leaks(&text) && String::from_utf8_lossy(&text).contains("[secret]"), "{}", String::from_utf8_lossy(&text));
}

#[test]
fn glyphs_of_a_font_with_no_unicode_are_not_sent_as_the_file_and_the_other_words_are_kept() {
    // A composite font with `Identity-H` and no `ToUnicode`: the codes are glyph numbers, and what they draw is what no text says.
    let cid = "<< /Type /Font /Subtype /Type0 /BaseFont /ArialMT /Encoding /Identity-H /DescendantFonts [<< /Type /Font /Subtype /CIDFontType2 /BaseFont /ArialMT \
               /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /CIDToGIDMap /Identity >>] >>";
    let glyphs: String = TOKEN.bytes().map(|byte| format!("{:04X}", u16::from(byte) + 3)).collect();
    let alone = viewer(&format!("BT /F1 10 Tf 40 700 Td <{glyphs}> Tj ET"), cid, "%PDF-1.7\n");
    assert_eq!(made(Kind::Pdf, &alone), Prepared::Unreadable, "nothing of it can be read, so nothing is sent");
    // With words of its own beside them, the person gets those, and the file is not sent.
    let mut mixed = viewer(&format!("BT /F1 10 Tf 40 700 Td <{glyphs}> Tj ET BT /F2 10 Tf 40 680 Td (Meeting notes) Tj ET"), cid, "%PDF-1.7\n");
    let text =
        String::from_utf8_lossy(&mixed).replace("/F1 5 0 R", "/F1 5 0 R /F2 6 0 R").replace("trailer", &format!("6 0 obj\n{HELVETICA}\nendobj\ntrailer"));
    mixed = text.into_bytes();
    let sent = as_text(made(Kind::Pdf, &mixed));
    assert!(String::from_utf8_lossy(&sent).contains("Meeting notes") && !leaks(&sent));
}

#[test]
fn a_font_whose_glyphs_are_programs_is_not_sent_as_the_pdf_it_is_in() {
    let font = "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g 6 0 R >> \
                /Encoding << /Type /Encoding /Differences [103 /g] >> /FirstChar 103 /LastChar 103 /Widths [600] >>";
    let mut bytes = viewer("BT /F1 10 Tf 40 700 Td (ggg) Tj ET (more words) Tj", font, "%PDF-1.7\n");
    let at = String::from_utf8_lossy(&bytes).find("trailer").expect("trailer");
    bytes.splice(at..at, object(6, "", b"600 0 0 0 500 700 d1 0 0 500 700 re f"));
    assert!(matches!(made(Kind::Pdf, &bytes), Prepared::Text(_) | Prepared::Unreadable));
}

#[test]
fn a_token_drawn_out_of_order_is_found_where_it_stands_on_the_page() {
    let (a, b) = halves();
    for (what, content) in [
        ("the right half first on one baseline", format!("BT /F1 10 Tf 1 0 0 1 140.05 700 Tm ({b}) Tj 1 0 0 1 40 700 Tm ({a}) Tj ET")),
        ("a kerning gap in the middle of it", format!("BT /F1 10 Tf 40 700 Td [({a}) -250 ({b})] TJ ET")),
        ("a character spacing between the halves", format!("BT /F1 10 Tf 40 700 Td ({a}) Tj 0.1 Tc ({b}) Tj ET")),
        (
            "wrapped over two lines, each in a text object of its own",
            format!("BT /F1 10 Tf 1 0 0 1 40 700 Tm ({a}) Tj ET BT /F1 10 Tf 1 0 0 1 40 688 Tm ({b}) Tj ET"),
        ),
        (
            "wrapped in the left of two columns drawn line by line",
            format!(
                "BT /F1 10 Tf 1 0 0 1 40 700 Tm ({a}) Tj ET BT /F1 10 Tf 1 0 0 1 320 700 Tm (Quarterly revenue rose) Tj ET \
                 BT /F1 10 Tf 1 0 0 1 40 688 Tm ({b}) Tj ET BT /F1 10 Tf 1 0 0 1 320 688 Tm (in every region.) Tj ET"
            ),
        ),
        ("turned a quarter of a turn", format!("BT /F1 10 Tf 0 1 -1 0 300 100 Tm ({a}) Tj 0 -300 Td ({b}) Tj ET")),
    ] {
        let text = as_text(made(Kind::Pdf, &shows(&content)));
        assert!(!leaks(&text), "{what}: {}", String::from_utf8_lossy(&text));
        assert!(String::from_utf8_lossy(&text).contains("[secret]"), "{what}");
    }
}

#[test]
fn a_page_whose_content_stream_carries_the_keys_of_another_kind_of_stream_is_still_the_page() {
    for dict in ["/Length1 10", "/Type /XRef", "/FunctionType 4", "/Subtype /Image"] {
        let mut bytes = shows(&format!("BT /F1 10 Tf 40 700 Td ({TOKEN}) Tj ET")).clone();
        let text = String::from_utf8_lossy(&bytes).replace("2 0 obj\n<< /Length", &format!("2 0 obj\n<< {dict} /Length"));
        bytes = text.into_bytes();
        let sent = as_text(made(Kind::Pdf, &bytes));
        assert!(!leaks(&sent), "{dict}");
    }
}

#[test]
fn a_pdf_with_leading_bytes_is_the_pdf_a_viewer_opens_and_words_under_its_name_are_never_drawn_as_one() {
    use super::kind_of;
    use crate::code::preview::{Content, classify};
    let (a, b) = halves();
    let octal: String = TOKEN.bytes().map(|byte| format!("\\{byte:03o}")).collect();
    for (what, content) in [
        ("octal escapes", format!("BT /F1 10 Tf 40 700 Td ({octal}) Tj ET")),
        ("a split over a TJ array", format!("BT /F1 10 Tf 40 700 Td [({a}) 0 ({b})] TJ ET")),
    ] {
        for head in [" \n%PDF-1.4\n", "\u{feff}%PDF-1.4\n", "From: someone\n\n%PDF-1.4\n"] {
            let bytes = viewer(&content, HELVETICA, head);
            assert_eq!(kind_of(&bytes, "pdf"), Some(Kind::Pdf), "{what}: a header within the first 1,024 bytes is a PDF to a viewer");
            // Shown to the person as written: the PDF as it was, or its page text with the words in it.
            match classify("x.pdf", &bytes) {
                Content::Drawn(sent) => assert_eq!(sent, bytes, "{what}"),
                Content::PageText(sent) => assert!(leaks(&sent) && !String::from_utf8_lossy(&sent).contains("[secret]"), "{what}"),
                other => panic!("{what}: {other:?}"),
            }
        }
    }
    // The header further in than a viewer looks is no PDF.
    let late = viewer("BT /F1 10 Tf 40 700 Td (x) Tj ET", HELVETICA, &format!("{}%PDF-1.4\n", " ".repeat(1100)));
    assert_eq!(kind_of(&late, "pdf"), None);
    // Words under a name of a format the device draws are handed out under a name that says text.
    let words = format!("note: {TOKEN}\n");
    for name in ["x.pdf", "x.PNG", "x.jpg", "x.jpeg", "x.gif", "x.webp", "x.docx", "x.xlsx", "x.pptx"] {
        let Content::PageText(sent) = classify(name, words.as_bytes()) else { panic!("{name}: not handed out under a text name") };
        assert_eq!(sent, words.as_bytes(), "{name}: as written");
    }
    assert!(matches!(classify("x.txt", words.as_bytes()), Content::Text(_)));
}

#[test]
fn an_office_copy_has_no_thumbnail_no_document_type_and_no_formula_that_makes_a_secret() {
    let (a, b) = halves();
    // The picture of the first page that Word and PowerPoint save, and the tie to it.
    let rels = "<Relationships><Relationship Id=\"rId1\" Type=\"officeDocument\" Target=\"word/document.xml\"/><Relationship Id=\"rId2\" Type=\"thumbnail\" Target=\"docProps/thumbnail.jpeg\"/></Relationships>";
    let thumbnail = vec![0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xd9];
    let mut parts = package(
        "word/document.xml",
        "<w:document><w:body><w:p><w:r><w:t>hello</w:t></w:r></w:p></w:body></w:document>",
        &[("docProps/thumbnail.jpeg", thumbnail)],
    );
    parts[1].1 = rels.as_bytes().to_vec();
    let zipped_copy = copy(Kind::Docx, &parts);
    assert!(!contains(&zipped_copy, "thumbnail"), "neither the picture nor the tie to it is in the copy");
    // A document type declaration with an entity that holds the token, and a text that names it.
    let document = format!(
        "<?xml version=\"1.0\"?><!DOCTYPE w:document [<!ENTITY tok \"{TOKEN}\">]><w:document><w:body><w:p><w:r><w:t>&tok;</w:t></w:r></w:p></w:body></w:document>"
    );
    let out = copy(Kind::Docx, &package("word/document.xml", &document, &[]));
    assert!(!leaks(&out) && !contains(&out, "DOCTYPE"), "the declaration is not carried");
    // A formula that builds the token from two strings, whose cached value is masked like any cell.
    let sheet = format!("<worksheet><sheetData><row r=\"1\"><c r=\"A1\" t=\"str\"><f>\"{a}\"&amp;\"{b}\"</f><v>{TOKEN}</v></c></row></sheetData></worksheet>");
    let out = copy(Kind::Xlsx, &package("xl/workbook.xml", "<workbook/>", &[("xl/worksheets/sheet1.xml", sheet.into_bytes())]));
    assert!(!leaks(&out), "the formula and its value");
    let plain = "<worksheet><sheetData><row r=\"1\"><c r=\"A1\"><f>SUM(B1:B3)</f><v>6</v></c></row></sheetData></worksheet>";
    let out = copy(Kind::Xlsx, &package("xl/workbook.xml", "<workbook/>", &[("xl/worksheets/sheet1.xml", plain.as_bytes().to_vec())]));
    assert!(contains(&out, "SUM(B1:B3)"), "a formula with no string in it is carried as it was");
}
