//! A Word, Excel or PowerPoint file (`docx`, `xlsx`, `pptx`) as what a person reads in it. It is a zip of XML parts and pictures, and what is sent is a
//! copy of it: every part is read, the words in the XML (the text of its nodes and the values of its attributes) are masked in place where a secret
//! stands, every picture is rewritten with only what draws it, and a part that is neither (a macro, an OLE object, a font, a metafile) is left out. A
//! real token in a cell reads `[secret]` there, and a file with no secret in it is the same file in substance. Nothing is refused for what it says.
//! The zip itself is written anew, so what the original kept between its entries, in its comments and after its end is not in the copy.

use super::budget::Budget;
use super::segments::Segments;
use super::{Kind, Unreadable, detect, picture};

/// The most entries, the most one part may unpack to and the most all of them together.
const MAX_ENTRIES: usize = 4_000;
const PART_CAP: usize = 16 << 20;
const TOTAL_CAP: usize = 64 << 20;

fn u16_at(bytes: &[u8], at: usize) -> Option<usize> {
    Some(usize::from(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?)))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<usize> {
    usize::try_from(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?)).ok()
}

struct Entry {
    name: String,
    method: usize,
    packed: usize,
    unpacked: usize,
    local: usize,
    crc: u32,
}

// The zip's central directory, where it starts, and the end-of-directory record's own position.
fn directory(bytes: &[u8]) -> Option<(Vec<Entry>, usize, usize)> {
    let floor = bytes.len().saturating_sub(22 + 65_535);
    let end = (floor..=bytes.len().checked_sub(22)?).rev().find(|&at| bytes[at..].starts_with(b"PK\x05\x06"))?;
    let (count, size, offset) = (u16_at(bytes, end + 10)?, u32_at(bytes, end + 12)?, u32_at(bytes, end + 16)?);
    if count > MAX_ENTRIES || count == 0xffff || offset.checked_add(size)? > end {
        return None;
    }
    let mut entries = Vec::new();
    let mut at = offset;
    for _ in 0..count {
        if bytes.get(at..at + 4)? != b"PK\x01\x02" {
            return None;
        }
        let (flags, method) = (u16_at(bytes, at + 8)?, u16_at(bytes, at + 10)?);
        let (packed, unpacked) = (u32_at(bytes, at + 20)?, u32_at(bytes, at + 24)?);
        let (name, extra, comment) = (u16_at(bytes, at + 28)?, u16_at(bytes, at + 30)?, u16_at(bytes, at + 32)?);
        // Locked entries, and sizes that need Zip64, are not read.
        if flags & 1 != 0 || packed == 0xffff_ffff || unpacked == 0xffff_ffff {
            return None;
        }
        let local = u32_at(bytes, at + 42)?;
        let crc = u32::from_le_bytes(bytes.get(at + 16..at + 20)?.try_into().ok()?);
        entries.push(Entry { name: String::from_utf8_lossy(bytes.get(at + 46..at + 46 + name)?).into_owned(), method, packed, unpacked, local, crc });
        at += 46 + name + extra + comment;
    }
    // The directory ends where the record says it does.
    (at == offset + size).then_some((entries, offset, end))
}

/// The elements that end a stretch of text: what a viewer shows as a break, so that what stands either side of one is two words. Every other element lies
/// inside a stretch, whatever it is: a word processor splits one sentence into runs by anything it likes (a colour, a language, a comment range, a content
/// control, a ligature, a revision mark, a spelling mark), `pass` and `word` in two runs are `password`, and no list of those can be complete. What is
/// not known to break is joined; and, since joining what a viewer shows apart can make a token the wrong length for a detector, every piece is read
/// alone as well (see [`Segments`]).
const BREAKS: [&str; 14] = ["p", "tbl", "tr", "tc", "br", "cr", "tab", "txBody", "si", "is", "c", "row", "sheetData", "body"];

// One piece of an XML part that holds words: a run of text between tags, or an attribute's value, as the bytes it stands in and what it says.
struct Piece {
    /// Where it stands in the part.
    at: std::ops::Range<usize>,
    /// What it says, its entities read.
    text: String,
    /// The stretch of text it belongs to: the text nodes between two breaks share one; every attribute value and comment has its own.
    stretch: usize,
    /// Held as it is written (a comment, a CDATA section), not as an entity-escaped text.
    raw: bool,
    /// An attribute that holds a packed blob of its own (`o:gfxdata`), not words.
    blob: bool,
    /// A text node, as against an attribute's value or a comment: only these are read for a picture packed in a link (`data:`) in a part of a drawing.
    node: bool,
    /// The text of a formula (`<f>`): a spreadsheet computes it again when it opens, so the strings written in it, joined, are what it may show.
    formula: bool,
}

fn unescape(text: &str) -> String {
    if !text.contains('&') {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let decoded = rest.find(';').filter(|&end| end <= 10).and_then(|end| {
            let name = &rest[1..end];
            let value = match name {
                "lt" => '<',
                "gt" => '>',
                "amp" => '&',
                "quot" => '"',
                "apos" => '\'',
                _ => {
                    let digits = name.strip_prefix('#')?;
                    let code = match digits.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                        None => digits.parse().ok()?,
                    };
                    char::from_u32(code)?
                }
            };
            Some((value, end + 1))
        });
        match decoded {
            Some((value, used)) => {
                out.push(value);
                rest = &rest[used..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            other => out.push(other),
        }
    }
    out
}

// Whether the tag that `tail` starts is an empty element (`<f/>`), read to its `>` past quoted values.
fn tag_is_empty(tail: &str) -> bool {
    let mut quote = None;
    let mut last = ' ';
    for c in tail.chars() {
        match (quote, c) {
            (None, '"' | '\'') => quote = Some(c),
            (Some(q), c) if c == q => quote = None,
            (None, '>') => return last == '/',
            _ => {}
        }
        last = c;
    }
    false
}

// The strings a formula writes, joined: `"ghp_"&"abc"` and `CONCATENATE("ghp_","abc")` both say `ghp_abc`, which is what a spreadsheet shows when it
// computes the formula again, whatever its cached value says.
fn formula_strings(formula: &str) -> String {
    let mut out = String::new();
    let mut chars = formula.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '"' {
            continue;
        }
        while let Some(c) = chars.next() {
            match c {
                '"' if chars.peek() == Some(&'"') => {
                    chars.next();
                    out.push('"');
                }
                '"' => break,
                c => out.push(c),
            }
        }
    }
    out
}

// An XML part without its document type declaration, and `None` when it has none. A DTD's entities are text that a parser puts in wherever
// `&name;` stands, and the reader here never sees them in the declaration; no Office file has one, and a viewer that would read it is not one to trust.
fn without_doctype(source: &str) -> Option<String> {
    let start = source.find("<!DOCTYPE")?;
    let (mut depth, mut quote) = (0_usize, None);
    for (at, c) in source[start..].char_indices() {
        match (quote, c) {
            (None, '"' | '\'') => quote = Some(c),
            (Some(q), c) if c == q => quote = None,
            (None, '[') => depth += 1,
            (None, ']') => depth = depth.saturating_sub(1),
            (None, '>') if depth == 0 => {
                let mut out = String::with_capacity(source.len());
                out.push_str(&source[..start]);
                out.push_str(&source[start + at + 1..]);
                return Some(out);
            }
            _ => {}
        }
    }
    // A declaration that never ends is cut off where it begins.
    Some(source[..start].to_owned())
}

// The words of an XML part as pieces: the text nodes between two breaks are one stretch however a word processor split them (`pass` and `word` in two
// runs are `password`); an element that breaks (see `BREAKS`) ends it. What stands inside a tag, an attribute's value, is a stretch of its own and ends
// nothing, and a comment is too: it stands between two words as well as anywhere.
fn pieces_of(source: &str) -> Vec<Piece> {
    let mut pieces: Vec<Piece> = Vec::new();
    let mut ids = 0;
    let mut text_stretch = 0;
    let mut in_formula = false;
    let fresh = |ids: &mut usize| {
        *ids += 1;
        *ids
    };
    let mut at = 0;
    while at < source.len() {
        let Some(open) = source[at..].find('<').map(|found| at + found) else {
            pieces.push(Piece {
                at: at..source.len(),
                text: unescape(&source[at..]),
                stretch: text_stretch,
                raw: false,
                blob: false,
                node: true,
                formula: in_formula,
            });
            break;
        };
        if open > at {
            pieces.push(Piece {
                at: at..open,
                text: unescape(&source[at..open]),
                stretch: text_stretch,
                raw: false,
                blob: false,
                node: true,
                formula: in_formula,
            });
        }
        let tail = &source[open..];
        let local =
            tail.trim_start_matches("</").trim_start_matches('<').split(|c: char| c.is_whitespace() || matches!(c, '>' | '/')).next().unwrap_or_default();
        if BREAKS.contains(&local.rsplit(':').next().unwrap_or_default()) {
            text_stretch = fresh(&mut ids);
        }
        if local.rsplit(':').next() == Some("f") {
            in_formula = !tail.starts_with("</") && !tag_is_empty(tail);
        }
        // A comment holds text of its own, a stretch of its own, and the text round it is one text. A CDATA section is text, in the stretch it stands in.
        let mut section = false;
        for (start, end, comment) in [("<!--", "-->", true), ("<![CDATA[", "]]>", false)] {
            if let Some(inner) = tail.strip_prefix(start) {
                let len = inner.find(end).unwrap_or(inner.len());
                let from = open + start.len();
                let stretch = if comment { fresh(&mut ids) } else { text_stretch };
                pieces.push(Piece { at: from..from + len, text: inner[..len].to_owned(), stretch, raw: true, blob: false, node: false, formula: false });
                at = (from + len + end.len()).min(source.len());
                section = true;
                break;
            }
        }
        if section {
            continue;
        }
        // A tag runs to its `>`, past quoted values that may hold one.
        let (mut quote, mut end) = (None, tail.len());
        for (position, c) in tail.char_indices() {
            match (quote, c) {
                (None, '"' | '\'') => quote = Some(c),
                (Some(q), c) if c == q => quote = None,
                (None, '>') => {
                    end = position;
                    break;
                }
                _ => {}
            }
        }
        let tag = &tail[..end];
        let mut cursor = 0;
        while let Some(equals) = tag[cursor..].find('=').map(|found| cursor + found) {
            let value = tag[equals + 1..].trim_start();
            let skipped = tag[equals + 1..].len() - value.len();
            let Some(quote) = value.chars().next().filter(|c| matches!(c, '"' | '\'')) else {
                cursor = equals + 1;
                continue;
            };
            let inner = &value[1..];
            let close = inner.find(quote).unwrap_or(inner.len());
            let from = open + equals + 1 + skipped + 1;
            let name = tag[..equals].trim_end().rsplit(|c: char| c.is_whitespace()).next().unwrap_or_default();
            let blob = name.rsplit(':').next().is_some_and(|local| local.eq_ignore_ascii_case("gfxdata"));
            pieces.push(Piece {
                at: from..from + close,
                text: unescape(&inner[..close]),
                stretch: fresh(&mut ids),
                raw: false,
                blob,
                node: false,
                formula: false,
            });
            cursor = equals + 1 + skipped + 1 + close + 1;
            if cursor >= tag.len() {
                break;
            }
        }
        at = (open + end + 1).min(source.len());
    }
    pieces
}

const BASE64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// The bytes of base64 text (white space is no part of it), or `None` when it is not base64.
fn unbase64(text: &str) -> Option<Vec<u8>> {
    let (mut out, mut hold, mut held) = (Vec::with_capacity(text.len() / 4 * 3), 0u32, 0u32);
    for byte in text.bytes().filter(|byte| !byte.is_ascii_whitespace()) {
        if byte == b'=' {
            break;
        }
        let value = BASE64.iter().position(|&c| c == byte)?;
        hold = (hold << 6) | u32::try_from(value).ok()?;
        held += 6;
        if held >= 8 {
            held -= 8;
            out.push(u8::try_from((hold >> held) & 0xff).ok()?);
        }
    }
    Some(out)
}

fn base64(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let value = chunk.iter().enumerate().fold(0u32, |sum, (index, &byte)| sum | (u32::from(byte) << (16 - 8 * index)));
        for index in 0..=chunk.len() {
            out.push(char::from(BASE64[usize::try_from((value >> (18 - 6 * index)) & 63).unwrap_or(0)]));
        }
        out.extend(std::iter::repeat_n('=', 3 - chunk.len()));
    }
    out
}

// What a packed picture is, by its first bytes.
fn picture_kind(bytes: &[u8]) -> Option<Kind> {
    super::kind_of(
        bytes,
        match bytes {
            [0x89, b'P', ..] => "png",
            [0xff, 0xd8, ..] => "jpg",
            [b'G', b'I', b'F', ..] => "gif",
            _ => "webp",
        },
    )
    .filter(|kind| matches!(kind, Kind::Png | Kind::Jpeg | Kind::Gif | Kind::Webp))
}

// A packed blob as what may stay of it: a picture, stripped (a PNG fallback of a drawing), or nothing. Nothing else is read out of base64 here: a zipped
// shape, a metafile or a stream of bytes of a kind nobody here reads is not carried, and its place is left empty.
fn tidy_blob(packed: &str, budget: &Budget<'_>) -> Result<String, Unreadable> {
    budget.charge(packed.len() * 2)?;
    let Some(bytes) = unbase64(packed) else { return Ok(String::new()) };
    let Some(kind) = picture_kind(&bytes) else { return Ok(String::new()) };
    match picture::strip(kind, &bytes, budget) {
        Ok(stripped) => Ok(base64(&stripped)),
        Err(Unreadable) if budget.failed() => Err(Unreadable),
        Err(Unreadable) => Ok(String::new()),
    }
}

// A link that carries a picture in itself (`data:image/png;base64,...`), with the picture stripped or taken out. `None` when it carries none.
fn tidy_links(text: &str, budget: &Budget<'_>) -> Result<Option<String>, Unreadable> {
    let lower = text.to_ascii_lowercase();
    if !lower.contains("data:") {
        return Ok(None);
    }
    let (mut out, mut at, mut changed) = (String::with_capacity(text.len()), 0, false);
    while let Some(found) = lower[at..].find("base64,").map(|found| at + found + 7) {
        // The link is `data:`, a kind and `;base64,` before it.
        let head = &lower[at..found - 7];
        if !head.rsplit(|c: char| c.is_whitespace() || matches!(c, '(' | '"' | '\'')).next().is_some_and(|word| word.starts_with("data:")) {
            out.push_str(&text[at..found]);
            at = found;
            continue;
        }
        let run =
            text[found..].find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '=') || c.is_ascii_whitespace())).unwrap_or(text.len() - found);
        out.push_str(&text[at..found]);
        out.push_str(&tidy_blob(&text[found..found + run], budget)?);
        at = found + run;
        changed = true;
    }
    out.push_str(&text[at..]);
    Ok(changed.then_some(out))
}

// An XML part with the secrets in its words masked, and every packed picture in it stripped (any other packed blob is emptied). `None` when nothing had to
// change, so that the part is kept as it was. A secret is looked for in every way the words may be joined, and a stretch of text is every text node
// between two elements that break (see `BREAKS`).
fn mask_xml(data: &[u8], links: bool, budget: &Budget<'_>) -> Result<Option<Vec<u8>>, Unreadable> {
    let original = std::str::from_utf8(data).map_err(|_| Unreadable)?;
    budget.charge(original.len() * 8)?;
    // Without a document type declaration, so that no entity it defines is put into the words where a viewer would read it.
    let stripped = without_doctype(original);
    let source = stripped.as_deref().unwrap_or(original);
    let pieces = pieces_of(source);
    let mut texts: Vec<String> = Vec::with_capacity(pieces.len());
    let mut tidied = vec![false; pieces.len()];
    for (index, piece) in pieces.iter().enumerate() {
        let text = if piece.formula {
            formula_strings(&piece.text)
        } else if piece.blob {
            tidied[index] = true;
            tidy_blob(&piece.text, budget)?
        } else if let Some(tidy) = if !piece.raw && (links || !piece.node) { tidy_links(&piece.text, budget)? } else { None } {
            tidied[index] = true;
            tidy
        } else {
            piece.text.clone()
        };
        texts.push(text);
    }
    let mut segments = Segments::new(texts);
    // Each piece alone, then each stretch, then every stretch in turn with a line end between: a secret may stand in one piece, be split over the runs of a
    // stretch, or be written in one cell with its label in the one before. The stretches are read again without the white space that only lays the
    // markup out.
    segments.each();
    let mut order: Vec<usize> = (0..pieces.len()).collect();
    order.sort_by_key(|&index| (pieces[index].stretch, index));
    let blank = |index: usize| !pieces[index].raw && !pieces[index].text.is_empty() && pieces[index].text.chars().all(char::is_whitespace);
    for group in order.chunk_by(|a, b| pieces[*a].stretch == pieces[*b].stretch) {
        segments.read(group.iter().map(|&index| (index, "")));
    }
    for skip_layout in [false, true] {
        let mut last = None;
        let mut parts: Vec<(usize, &str)> = Vec::with_capacity(order.len());
        for &index in &order {
            if skip_layout && blank(index) {
                continue;
            }
            let apart = if last.is_some_and(|stretch| stretch != pieces[index].stretch) { "\n" } else { "" };
            last = Some(pieces[index].stretch);
            parts.push((index, apart));
        }
        segments.read(parts);
    }
    if !segments.found() && !tidied.iter().any(|&changed| changed) {
        return Ok(stripped.map(String::into_bytes));
    }
    let mut out = String::with_capacity(source.len());
    let mut copied = 0;
    for (index, piece) in pieces.iter().enumerate() {
        if !tidied[index] && !segments.is_cut(index) {
            continue;
        }
        let text = segments.shown(index);
        out.push_str(&source[copied..piece.at.start]);
        // A formula whose strings hold a secret is a formula that makes it, and is made a constant: the cell's cached value is masked like any other.
        out.push_str(&if piece.formula {
            "0".to_owned()
        } else if piece.raw {
            text
        } else {
            escape(&text)
        });
        copied = piece.at.end;
    }
    out.push_str(&source[copied..]);
    Ok(Some(out.into_bytes()))
}

fn crc32(data: &[u8]) -> u32 {
    let mut table = [0u32; 256];
    for (index, slot) in table.iter_mut().enumerate() {
        let mut value = u32::try_from(index).unwrap_or(0);
        for _ in 0..8 {
            value = if value & 1 == 1 { 0xedb8_8320 ^ (value >> 1) } else { value >> 1 };
        }
        *slot = value;
    }
    !data.iter().fold(!0u32, |crc, &byte| table[usize::from((crc as u8) ^ byte)] ^ (crc >> 8))
}

/// A part of the copy: its name and its data as stored, either as the source stored it or written plain.
struct Kept {
    name: String,
    method: u16,
    crc: u32,
    unpacked: usize,
    data: Vec<u8>,
}

fn short(value: usize) -> [u8; 2] {
    u16::try_from(value).unwrap_or(0).to_le_bytes()
}

fn long(value: usize) -> [u8; 4] {
    u32::try_from(value).unwrap_or(0).to_le_bytes()
}

// The copy as a zip: no extra fields, no comments, no times, nothing but the names, the data and what says how to read them.
fn written(parts: &[Kept]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut directory = Vec::new();
    for part in parts {
        let flags = if part.name.is_ascii() { 0u16 } else { 0x0800 };
        let offset = out.len();
        for (target, local) in [(&mut out, true), (&mut directory, false)] {
            target.extend_from_slice(if local { b"PK\x03\x04" } else { b"PK\x01\x02" });
            if !local {
                target.extend_from_slice(&[20, 0]);
            }
            target.extend_from_slice(&[20, 0]);
            target.extend_from_slice(&flags.to_le_bytes());
            target.extend_from_slice(&part.method.to_le_bytes());
            // 1 January 1980, midnight.
            target.extend_from_slice(&[0, 0, 0x21, 0]);
            target.extend_from_slice(&part.crc.to_le_bytes());
            target.extend_from_slice(&long(part.data.len()));
            target.extend_from_slice(&long(part.unpacked));
            target.extend_from_slice(&short(part.name.len()));
            target.extend_from_slice(&[0, 0]);
            if !local {
                target.extend_from_slice(&[0; 10]);
                target.extend_from_slice(&long(offset));
            }
            target.extend_from_slice(part.name.as_bytes());
            if local {
                target.extend_from_slice(&part.data);
            }
        }
    }
    let start = out.len();
    out.extend_from_slice(&directory);
    out.extend_from_slice(b"PK\x05\x06\0\0\0\0");
    out.extend_from_slice(&short(parts.len()));
    out.extend_from_slice(&short(parts.len()));
    out.extend_from_slice(&long(directory.len()));
    out.extend_from_slice(&long(start));
    out.extend_from_slice(&[0, 0]);
    out
}

// The part a relationship's `Target` names, as the name it has in the zip: relative to the folder of the part the relationships are of (`word/_rels/document.xml.rels`
// are of `word/document.xml`), or from the root of the package when it begins with a slash; lower case, since names are compared so here.
fn target_of(rels: &str, target: &str) -> String {
    let source_dir = match rels.rsplit_once("_rels/") {
        Some((dir, _)) => dir.to_owned(),
        None => String::new(),
    };
    let joined = match target.strip_prefix('/') {
        Some(absolute) => absolute.to_owned(),
        None => format!("{source_dir}{target}"),
    };
    let mut parts: Vec<&str> = Vec::new();
    for part in joined.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/").to_lowercase()
}

// The value of an attribute in the text of one tag.
fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let mut from = 0;
    while let Some(found) = tag[from..].find(name).map(|found| from + found) {
        from = found + name.len();
        let before_ok = tag[..found].ends_with(|c: char| c.is_whitespace());
        let rest = tag[from..].trim_start();
        let Some(rest) = rest.strip_prefix('=') else { continue };
        let rest = rest.trim_start();
        let Some(quote) = rest.chars().next().filter(|c| matches!(c, '"' | '\'')) else { continue };
        if !before_ok {
            continue;
        }
        let inner = &rest[1..];
        return inner.find(quote).map(|end| &inner[..end]);
    }
    None
}

// `xml` without the elements named `element` whose tag `leaves` says to leave out. What the original wrote round them is kept.
fn without(xml: &str, element: &str, leaves: &dyn Fn(&str) -> bool) -> String {
    let open = format!("<{element}");
    let (mut out, mut at) = (String::with_capacity(xml.len()), 0);
    while let Some(found) = xml[at..].find(&open).map(|found| at + found) {
        let after = xml[found + open.len()..].chars().next();
        // `<Relationship ` and not `<Relationships>`.
        if !after.is_some_and(|c| c.is_whitespace() || c == '/' || c == '>') {
            out.push_str(&xml[at..found + open.len()]);
            at = found + open.len();
            continue;
        }
        // The tag runs to its `>`, past quoted values that may hold one.
        let (mut quote, mut end) = (None, xml.len());
        for (position, c) in xml[found..].char_indices() {
            match (quote, c) {
                (None, '"' | '\'') => quote = Some(c),
                (Some(q), c) if c == q => quote = None,
                (None, '>') => {
                    end = found + position + 1;
                    break;
                }
                _ => {}
            }
        }
        let tag = &xml[found..end];
        out.push_str(&xml[at..found]);
        if tag.ends_with("/>") && leaves(tag) {
            // Dropped whole.
        } else if !tag.ends_with("/>") && leaves(tag) {
            // An element with a body: left out with it, to its end.
            let close = format!("</{element}>");
            end = xml[end..].find(&close).map_or(xml.len(), |close_at| end + close_at + close.len());
        } else {
            out.push_str(tag);
        }
        at = end;
    }
    out.push_str(&xml[at..]);
    out
}

/// The copy of an Office file `bytes` of `kind` that is sent: its words masked, its pictures stripped, and only what a viewer reads. Unreadable when
/// it is no zip of that kind, or the check's budget runs out.
pub(super) fn prepare(kind: Kind, bytes: &[u8], budget: &Budget<'_>) -> Result<Vec<u8>, Unreadable> {
    budget.charge(bytes.len())?;
    let (entries, _, _) = directory(bytes).ok_or(Unreadable)?;
    let needle = match kind {
        Kind::Docx => "word/document.xml",
        Kind::Xlsx => "xl/workbook.xml",
        _ => "ppt/presentation.xml",
    };
    if !entries.iter().any(|entry| entry.name == needle) || !entries.iter().any(|entry| entry.name == "[Content_Types].xml") {
        return Err(Unreadable);
    }
    // First every part but the two kinds that say how the others are tied together, which need to know which of the others are in the copy.
    let mut slots: Vec<Option<Kept>> = Vec::with_capacity(entries.len());
    let mut total = 0;
    let mut left_out: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut ties: Vec<(usize, &Entry, Vec<u8>, Vec<u8>)> = Vec::new();
    for entry in &entries {
        if bytes.get(entry.local..entry.local + 4) != Some(b"PK\x03\x04") {
            return Err(Unreadable);
        }
        let start = entry.local + 30 + u16_at(bytes, entry.local + 26).ok_or(Unreadable)? + u16_at(bytes, entry.local + 28).ok_or(Unreadable)?;
        let packed = bytes.get(start..start + entry.packed).ok_or(Unreadable)?;
        if entry.name.ends_with('/') {
            continue;
        }
        total += entry.unpacked;
        if entry.unpacked > PART_CAP || total > TOTAL_CAP {
            return Err(Unreadable);
        }
        let lowered = entry.name.to_lowercase();
        let extension = lowered.rsplit('.').next().unwrap_or_default();
        // A part is read only when a viewer would read it; every other (a macro, an OLE object, an ActiveX control, a font, a metafile, a TIFF)
        // is a program or a format whose words this host cannot vouch for, and the copy does without it. So does a part named like a secret.
        let reads = matches!(extension, "xml" | "rels" | "vml" | "svg" | "txt" | "json" | "csv" | "png" | "jpg" | "jpeg" | "gif" | "webp");
        let leaves = |left_out: &mut std::collections::HashSet<String>| {
            left_out.insert(lowered.trim_start_matches('/').to_owned());
        };
        // A picture of the first page or slide (`docProps/thumbnail.*`) shows the words that were masked, as pixels: it is left out, and the tie to it with it.
        if !reads || lowered.trim_start_matches('/').starts_with("docprops/thumbnail.") || detect::any(&entry.name) {
            leaves(&mut left_out);
            continue;
        }
        // The data as the zip stores it, and how much of what follows it is its own: a deflate stream ends where it ends, and what the zip holds after
        // that, inside the room it gives the entry, is not part of it and is not carried.
        let (data, used) = match entry.method {
            0 => (packed.to_vec(), packed.len()),
            8 => super::inflate::raw(packed, PART_CAP, budget).ok_or(Unreadable)?,
            _ => return Err(Unreadable),
        };
        if data.len() != entry.unpacked || (entry.method == 0 && used != entry.packed) {
            return Err(Unreadable);
        }
        if entry.name == "[Content_Types].xml" || extension == "rels" {
            ties.push((slots.len(), entry, data, packed[..used].to_vec()));
            slots.push(None);
            continue;
        }
        let changed: Option<Vec<u8>> = match extension {
            "xml" | "vml" | "svg" => mask_xml(&data, extension != "xml", budget)?,
            "txt" | "json" | "csv" => {
                let text = std::str::from_utf8(&data).map_err(|_| Unreadable)?;
                budget.charge(text.len() * 2)?;
                let hits = detect::find(text);
                (!hits.is_empty()).then(|| detect::mask_hits(text, &hits).into_bytes())
            }
            _ => {
                let kind = match extension {
                    "png" => Kind::Png,
                    "gif" => Kind::Gif,
                    "webp" => Kind::Webp,
                    _ => Kind::Jpeg,
                };
                match picture::strip(kind, &data, budget) {
                    Ok(stripped) => (stripped != data).then_some(stripped),
                    // A picture that is damaged is left out; a budget that ran out ends the whole copy.
                    Err(Unreadable) if budget.failed() => return Err(Unreadable),
                    Err(Unreadable) => {
                        leaves(&mut left_out);
                        continue;
                    }
                }
            }
        };
        slots.push(Some(match changed {
            Some(data) => Kept { name: entry.name.clone(), method: 0, crc: crc32(&data), unpacked: data.len(), data },
            // What was not changed is carried over as it was stored, and only its own bytes.
            None => Kept {
                name: entry.name.clone(),
                method: u16::try_from(entry.method).map_err(|_| Unreadable)?,
                crc: entry.crc,
                unpacked: entry.unpacked,
                data: packed[..used].to_vec(),
            },
        }));
    }
    // Then what ties them together, without the ties to the parts that are not in the copy (a relationship to a part left out, and the content type of
    // one), so that Word and Excel open the copy as it is and do not offer to repair it.
    for (slot, entry, data, packed) in ties {
        let tied = mask_xml(&data, false, budget)?.unwrap_or_else(|| data.clone());
        let text = String::from_utf8(tied).map_err(|_| Unreadable)?;
        let text = if entry.name == "[Content_Types].xml" {
            without(&text, "Override", &|tag| {
                attribute(tag, "PartName").is_some_and(|part| left_out.contains(part.trim_start_matches('/').to_lowercase().as_str()))
            })
        } else {
            without(&text, "Relationship", &|tag| {
                let external = attribute(tag, "TargetMode").is_some_and(|mode| mode.eq_ignore_ascii_case("External"));
                !external && attribute(tag, "Target").is_some_and(|target| left_out.contains(&target_of(&entry.name.to_lowercase(), target)))
            })
        };
        let made = text.into_bytes();
        slots[slot] = Some(if made == data {
            // Nothing in it changed: it is carried over as it was stored.
            Kept {
                name: entry.name.clone(),
                method: u16::try_from(entry.method).map_err(|_| Unreadable)?,
                crc: entry.crc,
                unpacked: entry.unpacked,
                data: packed,
            }
        } else {
            Kept { name: entry.name.clone(), method: 0, crc: crc32(&made), unpacked: made.len(), data: made }
        });
    }
    let kept: Vec<Kept> = slots.into_iter().flatten().collect();
    // The part that says what the file is must have survived.
    if !kept.iter().any(|part| part.name == needle) {
        return Err(Unreadable);
    }
    Ok(written(&kept))
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::super::{Kind, inflate};
    use super::{Budget, directory, prepare, u16_at};

    // Made up at run time, as a scanner would take them for the real ones.
    fn token() -> String {
        format!("ghp_{}", "abcdefghijklmnopqrstuvwxyz0123456789")
    }

    fn key() -> String {
        ["-----BEGIN PRIV", "ATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw\n-----END PRIV", "ATE KEY-----\n"].concat()
    }

    fn free() -> Budget<'static> {
        Budget::new(1 << 40, Duration::from_secs(600), &|| false)
    }

    // A zip of the parts given, stored without compression (the reader handles both methods; the compressed one is under `inflate`'s tests).
    fn zip(parts: &[(&str, &[u8])], tail: &[u8]) -> Vec<u8> {
        let short = |value: usize| u16::try_from(value).expect("a short").to_le_bytes();
        let long = |value: usize| u32::try_from(value).expect("a long").to_le_bytes();
        let mut out = Vec::new();
        let mut directory = Vec::new();
        for (name, data) in parts {
            let offset = out.len();
            out.extend_from_slice(b"PK\x03\x04");
            out.extend_from_slice(&[20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            out.extend_from_slice(&long(data.len()));
            out.extend_from_slice(&long(data.len()));
            out.extend_from_slice(&short(name.len()));
            out.extend_from_slice(&[0, 0]);
            out.extend_from_slice(name.as_bytes());
            out.extend_from_slice(data);
            directory.extend_from_slice(b"PK\x01\x02");
            directory.extend_from_slice(&[20, 0, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            directory.extend_from_slice(&long(data.len()));
            directory.extend_from_slice(&long(data.len()));
            directory.extend_from_slice(&short(name.len()));
            directory.extend_from_slice(&[0; 12]);
            directory.extend_from_slice(&long(offset));
            directory.extend_from_slice(name.as_bytes());
        }
        let start = out.len();
        out.extend_from_slice(&directory);
        out.extend_from_slice(b"PK\x05\x06\0\0\0\0");
        out.extend_from_slice(&short(parts.len()));
        out.extend_from_slice(&short(parts.len()));
        out.extend_from_slice(&long(directory.len()));
        out.extend_from_slice(&long(start));
        out.extend_from_slice(&[0, 0]);
        out.extend_from_slice(tail);
        out
    }

    const TYPES: &[u8] = b"<?xml version=\"1.0\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"xml\" ContentType=\"application/xml\"/></Types>";

    fn document(body: &str) -> Vec<(&'static str, Vec<u8>)> {
        vec![
            ("[Content_Types].xml", TYPES.to_vec()),
            ("_rels/.rels", b"<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>".to_vec()),
            ("word/document.xml", format!("<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p w:rsidR=\"00A47B2C\"><w:r><w:t>{body}</w:t></w:r></w:p></w:body></w:document>").into_bytes()),
        ]
    }

    fn built(parts: &[(&'static str, Vec<u8>)], tail: &[u8]) -> Vec<u8> {
        let borrowed: Vec<(&str, &[u8])> = parts.iter().map(|(name, data)| (*name, data.as_slice())).collect();
        zip(&borrowed, tail)
    }

    // The parts of the copy, by name, as a reader would unpack them.
    fn parts_of(kind: Kind, bytes: &[u8]) -> Option<Vec<(String, Vec<u8>)>> {
        let copy = prepare(kind, bytes, &free()).ok()?;
        let (entries, _, _) = directory(&copy).expect("the copy is a zip");
        let mut out = Vec::new();
        for entry in entries {
            let start = entry.local + 30 + u16_at(&copy, entry.local + 26)? + u16_at(&copy, entry.local + 28)?;
            let packed = &copy[start..start + entry.packed];
            let data = if entry.method == 0 { packed.to_vec() } else { inflate::raw(packed, 1 << 26, &free())?.0 };
            assert_eq!(data.len(), entry.unpacked, "{}", entry.name);
            out.push((entry.name, data));
        }
        Some(out)
    }

    fn part<'a>(parts: &'a [(String, Vec<u8>)], name: &str) -> &'a str {
        std::str::from_utf8(&parts.iter().find(|(part, _)| part == name).unwrap_or_else(|| panic!("{name} is in the copy")).1).expect("text")
    }

    fn has(parts: &[(String, Vec<u8>)], name: &str) -> bool {
        parts.iter().any(|(part, _)| part == name)
    }

    fn docx(body: &str) -> Vec<(&'static str, Vec<u8>)> {
        document(body)
    }

    #[test]
    fn a_word_file_of_ordinary_words_is_copied_unchanged_in_substance() {
        let source = built(&docx("Dear Ana, the meeting moves to Tuesday &amp; Friday."), b"");
        let parts = parts_of(Kind::Docx, &source).expect("a copy");
        assert_eq!(parts.len(), 3);
        assert!(part(&parts, "word/document.xml").contains("<w:t>Dear Ana, the meeting moves to Tuesday &amp; Friday.</w:t>"));
        assert_eq!(part(&parts, "[Content_Types].xml").as_bytes(), TYPES);
    }

    #[test]
    fn the_secrets_in_a_documents_words_are_masked_in_place_wherever_they_stand() {
        let secret = token();
        let mut parts = docx(&format!("Hello &amp; welcome. password: {secret} is the one"));
        parts.push((
            "docProps/core.xml",
            format!("<cp:coreProperties><dc:description>{secret}</dc:description><dc:title>Plan</dc:title></cp:coreProperties>").into_bytes(),
        ));
        parts.push((
            "word/comments.xml",
            format!("<w:comments><w:comment w:author=\"{secret}\" w:id=\"0\"><w:p><w:r><w:t>fine</w:t></w:r></w:p></w:comment></w:comments>").into_bytes(),
        ));
        parts.push(("customXml/item1.xml", format!("<!-- {secret} --><root><![CDATA[{}]]></root>", key()).into_bytes()));
        parts.push(("notes.txt", format!("note {secret}\nand more").into_bytes()));
        let copy = parts_of(Kind::Docx, &built(&parts, b"")).expect("a copy");
        assert_eq!(
            part(&copy, "word/document.xml"),
            "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p w:rsidR=\"00A47B2C\"><w:r><w:t>Hello &amp; welcome. password: [secret] is the one</w:t></w:r></w:p></w:body></w:document>"
        );
        assert_eq!(
            part(&copy, "docProps/core.xml"),
            "<cp:coreProperties><dc:description>[secret]</dc:description><dc:title>Plan</dc:title></cp:coreProperties>"
        );
        assert!(part(&copy, "word/comments.xml").contains("w:author=\"[secret]\" w:id=\"0\"") && part(&copy, "word/comments.xml").contains("<w:t>fine</w:t>"));
        assert_eq!(part(&copy, "customXml/item1.xml"), "<!-- [secret] --><root><![CDATA[[secret]\n]]></root>");
        assert_eq!(part(&copy, "notes.txt"), "note [secret]\nand more");
        for (name, data) in &copy {
            let text = String::from_utf8_lossy(data);
            assert!(!text.contains(&secret) && !text.contains("PRIVATE"), "{name}");
        }
    }

    #[test]
    fn the_words_of_a_document_shown_to_the_person_are_as_written() {
        let secret = token();
        let _shown = super::super::AsWritten::begin();
        let mut parts = docx(&format!("password: {secret} is the one"));
        parts.push(("notes.txt", format!("note {secret}\nand more").into_bytes()));
        let copy = parts_of(Kind::Docx, &built(&parts, b"")).expect("a copy");
        assert!(part(&copy, "word/document.xml").contains(&format!("<w:t>password: {secret} is the one</w:t>")));
        assert_eq!(part(&copy, "notes.txt"), format!("note {secret}\nand more"));
        assert!(!part(&copy, "word/document.xml").contains("[secret]"));
    }

    #[test]
    fn a_token_a_word_processor_split_into_runs_is_found_and_masked_where_it_stands() {
        let secret = token();
        let run = format!("{}</w:t></w:r><w:proofErr w:type=\"spellStart\"/><w:r><w:rPr><w:b/></w:rPr><w:t>{}", &secret[..20], &secret[20..]);
        let copy = parts_of(Kind::Docx, &built(&docx(&run), b"")).expect("a copy");
        let xml = part(&copy, "word/document.xml");
        assert!(xml.contains("<w:t>[secret]</w:t></w:r><w:proofErr w:type=\"spellStart\"/><w:r><w:rPr><w:b/></w:rPr><w:t></w:t>"), "{xml}");
        assert!(!xml.contains(&secret[..20]) && !xml.contains(&secret[20..]));
    }

    #[test]
    fn a_spreadsheet_with_a_label_in_one_cell_and_the_key_in_the_next_has_the_key_masked_and_every_other_cell_as_it_was() {
        let value = "Xk3Zp9QwLm2Rt7Vb4Nc8Yh1Jd6Fg5Sa0";
        let strings = format!(
            "<sst><si><t>API key</t></si><si><t>{value}</t></si><si><t>Zip code 94110</t></si><si><t>https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg/edit</t></si><si><t>3b6a6f2c0d9e4d3a9f6a1b2c3d4e5f60</t></si><si><t>the-quick-brown-fox-jumps-over-the-lazy-dog</t></si></sst>"
        );
        let sheet = "<worksheet><sheetData><row><c><v>4111</v></c><c><v>1111111111111111</v></c><c><v>1234567890.1234567</v></c></row></sheetData></worksheet>";
        let mut parts = document("x");
        parts[1].1 = b"<Relationships><Relationship Id=\"rId1\" Type=\"officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>".to_vec();
        parts[2] = ("xl/workbook.xml", b"<workbook/>".to_vec());
        parts.push(("xl/sharedStrings.xml", strings.clone().into_bytes()));
        parts.push(("xl/worksheets/sheet1.xml", sheet.as_bytes().to_vec()));
        let copy = parts_of(Kind::Xlsx, &built(&parts, b"")).expect("a copy");
        assert_eq!(part(&copy, "xl/sharedStrings.xml"), strings.replace(value, "[secret]"));
        assert_eq!(part(&copy, "xl/worksheets/sheet1.xml"), sheet);
    }

    #[test]
    fn what_a_zip_keeps_outside_its_entries_and_a_part_that_is_no_text_or_picture_is_not_in_the_copy() {
        let secret = token();
        let mut parts = docx("hello");
        for name in
            ["word/vbaProject.bin", "word/embeddings/oleObject1.bin", "word/fonts/font1.odttf", "word/media/image1.emf", "word/media/image2.tif", "word/x"]
        {
            parts.push((name, secret.clone().into_bytes()));
        }
        let source = built(&parts, format!("\n{secret}\n{}", key()).as_bytes());
        let copy = parts_of(Kind::Docx, &source).expect("a copy, not a refusal");
        assert_eq!(copy.iter().map(|(name, _)| name.as_str()).collect::<Vec<_>>(), ["[Content_Types].xml", "_rels/.rels", "word/document.xml"]);
        let bytes = prepare(Kind::Docx, &source, &free()).ok().expect("a copy");
        assert!(!String::from_utf8_lossy(&bytes).contains("ghp_") && !String::from_utf8_lossy(&bytes).contains("PRIVATE"));
    }

    fn png(extra: &[u8]) -> Vec<u8> {
        let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
        for (name, data) in [(&b"IHDR"[..], &[0u8, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0][..]), (b"tEXt", extra), (b"IEND", b"")] {
            out.extend_from_slice(&u32::try_from(data.len()).expect("a size").to_be_bytes());
            out.extend_from_slice(name);
            out.extend_from_slice(data);
            out.extend_from_slice(&[0; 4]);
        }
        out
    }

    #[test]
    fn the_pictures_in_an_office_file_are_stripped_and_a_damaged_one_is_left_out() {
        let secret = token();
        let mut parts = docx("hello");
        parts.push(("word/media/image1.png", png(format!("Comment\0{secret}").as_bytes())));
        parts.push(("word/media/image2.png", b"\x89PNG\r\n\x1a\nnot a picture".to_vec()));
        let copy = parts_of(Kind::Docx, &built(&parts, b"")).expect("a copy");
        // The picture without its text chunk.
        let mut plain = b"\x89PNG\r\n\x1a\n".to_vec();
        for (name, data) in [(&b"IHDR"[..], &[0u8, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0][..]), (b"IEND", b"")] {
            plain.extend_from_slice(&u32::try_from(data.len()).expect("a size").to_be_bytes());
            plain.extend_from_slice(name);
            plain.extend_from_slice(data);
            plain.extend_from_slice(&[0; 4]);
        }
        assert_eq!(copy.iter().find(|(name, _)| name == "word/media/image1.png").map(|(_, data)| data.clone()), Some(plain));
        assert!(!has(&copy, "word/media/image2.png"));
    }

    #[test]
    fn a_file_that_is_no_zip_or_no_file_of_that_kind_is_not_copied() {
        assert!(prepare(Kind::Docx, b"PK\x03\x04not really", &free()).is_err());
        assert!(prepare(Kind::Docx, &built(&[("a.txt", b"hello".to_vec())], b""), &free()).is_err());
        // A Word file under the name of a sheet.
        assert!(prepare(Kind::Xlsx, &built(&docx("hello"), b""), &free()).is_err());
    }

    const COMPRESSED_CLEAN: &str = "504b0304140000000800a426655d02c4a7ecd80000004b010000130000005b436f6e74656e745f54797065735d2e786d6c7d90cd4e03310c845f25ca15ed66e18010da6c0ffc1c814379002bf16ea3264e94b8a57d7bbc14f5c081a3fdcd8c471e37a714d5116b0b99acbeed07ad905cf68116ab3fb7afdd83568d813cc44c68f5199bde4ce3f65cb029f152b37ac75c1e8d696e87095a9f0b929039d7042c635d4c01b78705cddd30dc1b978991b8e335434fe333ce7088ac5e4eb2bef410bb564f17dd7aca6a282506072cd8acd44ce3bbd4aec1a3fa80ca6f904465be72f5c6677748e2ecff8f3992ffd3b5cbf31c1c5efd6b5aa9d9616bf28f14fb2b4910e8e6b787f979c6f40d504b0304140000000800a426655d617b2f4389000000f20000000b0000005f72656c732f2e72656c738dcf3b0e02211006e0ab100eb0b35a5818a0b2d9d6780102c3232e8f0c18f5f65258acc6c272e69f7c7f469c71d53d96dc42ac8d3dd29a9be4a1f77a04682660d26d2a15f3485ca1a4fb18c943d5e6aa3dc27e9e0f405b832bb135d96225a7c5ee38bb3c2bfe6317e7a2c15331b784b9ffa8f8ba18b2268f5df27b210bf6bd9e06cb4109f87851bd00504b0304140000000800a426655dcfa92b8b920000008201000011000000776f72642f646f63756d656e742e786d6cddd0c10e82300c06e05769381b463c785890c4c447f00526ab4042d7a52b4cde5e8607dfc1cbd7346d0ffddb6c3df70b615078d31c92cdd76a548dd698d48f482ed51c31ecb3170b39dd5b194c66f151b8c794a630d06cce4d7331e4a650756db64ff65ba9b12005edeee8046ec19d40470442d4fd1288574ca00c8f0593775b0dffb2d79af275510ee3e13719f34bbdfb00504b01021403140000000800a426655d02c4a7ecd80000004b0100001300000000000000000000008001000000005b436f6e74656e745f54797065735d2e786d6c504b01021403140000000800a426655d617b2f4389000000f20000000b00000000000000000000008001090100005f72656c732f2e72656c73504b01021403140000000800a426655dcfa92b8b92000000820100001100000000000000000000008001bb010000776f72642f646f63756d656e742e786d6c504b05060000000003000300b90000007c0200000000";
    const COMPRESSED_TOKEN: &str = "504b0304140000000800a426655d02c4a7ecd80000004b010000130000005b436f6e74656e745f54797065735d2e786d6c7d90cd4e03310c845f25ca15ed66e18010da6c0ffc1c814379002bf16ea3264e94b8a57d7bbc14f5c081a3fdcd8c471e37a714d5116b0b99acbeed07ad905cf68116ab3fb7afdd83568d813cc44c68f5199bde4ce3f65cb029f152b37ac75c1e8d696e87095a9f0b929039d7042c635d4c01b78705cddd30dc1b978991b8e335434fe333ce7088ac5e4eb2bef410bb564f17dd7aca6a282506072cd8acd44ce3bbd4aec1a3fa80ca6f904465be72f5c6677748e2ecff8f3992ffd3b5cbf31c1c5efd6b5aa9d9616bf28f14fb2b4910e8e6b787f979c6f40d504b0304140000000800a426655d617b2f4389000000f20000000b0000005f72656c732f2e72656c738dcf3b0e02211006e0ab100eb0b35a5818a0b2d9d6780102c3232e8f0c18f5f65258acc6c272e69f7c7f469c71d53d96dc42ac8d3dd29a9be4a1f77a04682660d26d2a15f3485ca1a4fb18c943d5e6aa3dc27e9e0f405b832bb135d96225a7c5ee38bb3c2bfe6317e7a2c15331b784b9ffa8f8ba18b2268f5df27b210bf6bd9e06cb4109f87851bd00504b0304140000000800a426655df01c0435b4000000b501000011000000776f72642f646f63756d656e742e786d6cdd91514e03310c44af62f500642950205af62a28cd6637a1716cec94b49c9e4df9e00efcbc91658f461a8fcdcee4cf184a850be6a2b6bded62ad6c8d511f033abd230e65db2d24e8ea36ca6a1ac9cc423ea8a6b26236fb61381874a9eca6b1d923cdd7aedc211d7562a7da6d16d6c8efeee8e7b0ac317d9c3216e24fd17afe6a97ebf770bf7f787c3a3cbfbcc292720e02dda55009d09d02d498143c21cb160e2de4fc6fee46d38bea941bf9c6df32cddfa3a61f504b01021403140000000800a426655d02c4a7ecd80000004b0100001300000000000000000000008001000000005b436f6e74656e745f54797065735d2e786d6c504b01021403140000000800a426655d617b2f4389000000f20000000b00000000000000000000008001090100005f72656c732f2e72656c73504b01021403140000000800a426655df01c0435b4000000b50100001100000000000000000000008001bb010000776f72642f646f63756d656e742e786d6c504b05060000000003000300b90000009e0200000000";

    #[test]
    fn a_compressed_word_file_is_unpacked_copied_and_masked() {
        let unhex = |text: &str| -> Vec<u8> { (0..text.len()).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).expect("hex")).collect() };
        let clean = parts_of(Kind::Docx, &unhex(COMPRESSED_CLEAN)).expect("a copy");
        assert_eq!(clean.len(), 3);
        // The parts nobody changed are carried over as they were stored: the same compressed bytes.
        let copy = prepare(Kind::Docx, &unhex(COMPRESSED_CLEAN), &free()).ok().expect("a copy");
        assert!(copy.len() <= unhex(COMPRESSED_CLEAN).len(), "the parts stay compressed");
        let marked = parts_of(Kind::Docx, &unhex(COMPRESSED_TOKEN)).expect("a copy");
        assert!(part(&marked, "word/document.xml").contains("[secret]") && !part(&marked, "word/document.xml").contains("ghp_"));
        let mut cut = unhex(COMPRESSED_CLEAN);
        cut.truncate(cut.len() - 30);
        assert!(prepare(Kind::Docx, &cut, &free()).is_err());
    }

    // The cost of a file is bounded by the budget, however much a part unpacks to.
    #[test]
    fn a_budget_that_runs_out_ends_the_copy() {
        let big = built(&[("[Content_Types].xml", TYPES.to_vec()), ("word/document.xml", vec![b'a'; 3 << 20])], b"");
        assert!(prepare(Kind::Docx, &big, &Budget::new(1 << 20, Duration::from_secs(60), &|| false)).is_err());
        let stop = || true;
        let stopped = Budget::new(1 << 40, Duration::from_secs(60), &stop);
        assert!(prepare(Kind::Docx, &big, &stopped).is_err() && stopped.was_stopped());
    }
}
