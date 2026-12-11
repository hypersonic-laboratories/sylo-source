//! A PDF, read for the secrets it may hold: the text its pages show, the strings of its dictionaries (title, author, annotations, form values,
//! scripts), its metadata and embedded files, the pictures drawn from JPEGs, and whatever stands outside its objects. The pages' text is read as a
//! viewer would read it, through each font's `ToUnicode` map as well as byte for byte. A PDF that is locked, or holds a stream in a filter nobody here
//! reads, is unreadable. A PDF with a secret in any of those is not sent as it is: what is sent is its page text, masked.
//!
//! Everything here spends the check's [`Budget`], and what is held while reading is bounded in bytes before it is built: a file is small and what it
//! asks to be made of it need not be (one `bfrange` can name 65,536 codes, a stream can lex to millions of tokens), so no collection grows past a
//! limit stated here, and a file that reaches one is unreadable.

use std::collections::{HashMap, HashSet};

use super::budget::Budget;
use super::engine;
use super::segments::Segments;
use super::{Read, Unreadable, Words, inflate, picture};

/// The most one stream may unpack to, the most all of them together, and the most streams a file may have.
const STREAM_CAP: usize = 8 << 20;
const TOTAL_CAP: usize = 48 << 20;
const MAX_STREAMS: usize = 20_000;
/// The most a picture's pixels may unpack to when a file's pictures are vetted (they are never read for words, so nothing of them is kept), and the
/// most a stream's `Columns` may be: a predictor allocates a row of them.
const PICTURE_CAP: usize = 64 << 20;
const MAX_COLUMNS: i64 = 1 << 20;
/// The most `ToUnicode` maps one file may have; the most entries all of them together; the longest text one code may stand for, in UTF-16 units (a real
/// map gives one to four characters, ligatures and sequences included); and the most characters of text all the maps' codes stand for.
const MAX_MAPS: usize = 256;
const MAX_ENTRIES: usize = 200_000;
const MAX_TARGET: usize = 16;
const MAX_TARGET_TEXT: usize = 1 << 20;
/// The most tokens one stretch of a map may hold before it is read, and the most strings and the most lines of page text all the streams may hold.
const MAX_MAP_TOKENS: usize = 600_000;
const MAX_PIECES: usize = 1_500_000;
const MAX_LINES: usize = 500_000;
/// The most references objects may hold, and the most one rendering of the page text may be, in bytes.
const MAX_REFS: usize = 1_000_000;
const MAX_TEXT: usize = 16 << 20;
/// The most bytes that are no white space that may stand after a file's last `%%EOF`.
const TAIL: usize = 32;
/// How much page text is held before it is read, and how much of the end of it is read again with the next chunk.
const JOINED: usize = 1 << 20;
const OVERLAP: usize = 2048;
/// The share (in hundreds) of a stream's bytes that are no text above which it is not read as PDF syntax: text has a few accented letters, packed data
/// has about six in ten.
const ODD: usize = 35;
/// What reading one token costs the budget.
const TOKEN: usize = 16;

fn find(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    hay.get(from..)?.windows(needle.len()).position(|window| window == needle).map(|found| found + from)
}

fn rfind(hay: &[u8], needle: &[u8], before: usize) -> Option<usize> {
    hay.get(..before)?.windows(needle.len()).rposition(|window| window == needle)
}

const fn is_space(byte: u8) -> bool {
    matches!(byte, 0 | 9 | 10 | 12 | 13 | 32)
}

const fn is_delimiter(byte: u8) -> bool {
    matches!(byte, b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%')
}

// A name as the reader sees it: `#xx` stands for the byte xx, so `/Encr#79pt` is `/Encrypt`.
fn unhash(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(raw.len());
    let mut at = 0;
    while at < raw.len() {
        let pair = (raw[at] == b'#')
            .then(|| raw.get(at + 1..at + 3))
            .flatten()
            .and_then(|pair| std::str::from_utf8(pair).ok())
            .and_then(|pair| u8::from_str_radix(pair, 16).ok());
        match pair {
            Some(byte) => {
                out.push(byte);
                at += 3;
            }
            None => {
                out.push(raw[at]);
                at += 1;
            }
        }
    }
    out
}

enum Token {
    Str(Vec<u8>),
    Num(f64),
    Name(Vec<u8>),
    Op(Vec<u8>),
    Comment(Vec<u8>),
    Open,
    Close,
    DictOpen,
    DictClose,
    Other,
}

struct Lexer<'a> {
    data: &'a [u8],
    at: usize,
    budget: &'a Budget<'a>,
}

impl<'a> Lexer<'a> {
    const fn new(data: &'a [u8], budget: &'a Budget<'a>) -> Self {
        Self { data, at: 0, budget }
    }

    fn regular(&mut self) -> &[u8] {
        let start = self.at;
        while self.at < self.data.len() && !is_space(self.data[self.at]) && !is_delimiter(self.data[self.at]) {
            self.at += 1;
        }
        &self.data[start..self.at]
    }

    fn literal(&mut self) -> Vec<u8> {
        let mut out = Vec::new();
        let mut depth = 1;
        self.at += 1;
        while let Some(&byte) = self.data.get(self.at) {
            self.at += 1;
            match byte {
                b'\\' => {
                    let Some(&next) = self.data.get(self.at) else { break };
                    self.at += 1;
                    match next {
                        b'n' => out.push(b'\n'),
                        b'r' => out.push(b'\r'),
                        b't' => out.push(b'\t'),
                        b'b' => out.push(8),
                        b'f' => out.push(12),
                        b'0'..=b'7' => {
                            let mut value = u32::from(next - b'0');
                            for _ in 0..2 {
                                match self.data.get(self.at) {
                                    Some(&digit @ b'0'..=b'7') => {
                                        value = value * 8 + u32::from(digit - b'0');
                                        self.at += 1;
                                    }
                                    _ => break,
                                }
                            }
                            out.push(u8::try_from(value & 0xff).unwrap_or(0));
                        }
                        b'\r' => {
                            if self.data.get(self.at) == Some(&b'\n') {
                                self.at += 1;
                            }
                        }
                        b'\n' => {}
                        other => out.push(other),
                    }
                }
                b'(' => {
                    depth += 1;
                    out.push(byte);
                }
                b')' => {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                    out.push(byte);
                }
                other => out.push(other),
            }
        }
        out
    }

    fn hex(&mut self) -> Vec<u8> {
        let mut digits = Vec::new();
        self.at += 1;
        while let Some(&byte) = self.data.get(self.at) {
            self.at += 1;
            if byte == b'>' {
                break;
            }
            if let Some(value) = char::from(byte).to_digit(16) {
                digits.push(u8::try_from(value).unwrap_or(0));
            }
        }
        if digits.len() % 2 == 1 {
            digits.push(0);
        }
        digits.chunks(2).map(|pair| pair[0] * 16 + pair[1]).collect()
    }
}

impl Iterator for Lexer<'_> {
    type Item = Token;

    // A token costs the budget; when it is spent the tokens end, and whoever reads them asks the budget whether they ended because the data did.
    fn next(&mut self) -> Option<Token> {
        while self.data.get(self.at).is_some_and(|&byte| is_space(byte)) {
            self.at += 1;
        }
        let byte = *self.data.get(self.at)?;
        let start = self.at;
        let token = match byte {
            b'%' => {
                let start = self.at + 1;
                while self.at < self.data.len() && !matches!(self.data[self.at], b'\r' | b'\n') {
                    self.at += 1;
                }
                Token::Comment(self.data[start..self.at].to_vec())
            }
            b'(' => Token::Str(self.literal()),
            b'<' if self.data.get(self.at + 1) == Some(&b'<') => {
                self.at += 2;
                Token::DictOpen
            }
            b'<' => Token::Str(self.hex()),
            b'>' if self.data.get(self.at + 1) == Some(&b'>') => {
                self.at += 2;
                Token::DictClose
            }
            b'>' => {
                self.at += 1;
                Token::Other
            }
            b'[' => {
                self.at += 1;
                Token::Open
            }
            b']' => {
                self.at += 1;
                Token::Close
            }
            b'{' | b'}' | b')' => {
                self.at += 1;
                Token::Other
            }
            b'/' => {
                self.at += 1;
                Token::Name(unhash(self.regular()))
            }
            _ => {
                let word = self.regular().to_vec();
                let numeric = word.iter().all(|&byte| byte.is_ascii_digit() || matches!(byte, b'+' | b'-' | b'.'));
                let number = if numeric { std::str::from_utf8(&word).ok().and_then(|text| text.parse::<f64>().ok()) } else { None };
                match number {
                    Some(number) => Token::Num(number),
                    None => Token::Op(word),
                }
            }
        };
        self.budget.charge(TOKEN + (self.at - start)).ok()?;
        Some(token)
    }
}

enum Piece {
    Str(Vec<u8>),
    Gap,
}

/// A line of text: the strings drawn between two moves of the text position.
struct Line {
    pieces: Vec<Piece>,
    /// The name the page's resources give the font set before it (`/F1 12 Tf`).
    font: Option<Vec<u8>>,
    /// Whether it was drawn on a page (in a content stream), as against a string somewhere else in the file: a title, an id, a form's value.
    on_page: bool,
}

/// The lines of page text read so far, and how many strings they hold: both are limited, since a small stream can lex to millions of them.
#[derive(Default)]
struct Pages {
    lines: Vec<Line>,
    pieces: usize,
    /// Set while a content stream is read: the lines it makes are the page's.
    content: bool,
    /// Set when the file names `Encrypt` anywhere, however the name is written: its strings and streams are scrambled.
    locked: bool,
}

// The words PDF's own syntax is made of, outside and inside a page's content: a stray word that is none of these is something somebody wrote.
const KEYWORDS: &[&str] = &[
    "obj",
    "endobj",
    "R",
    "true",
    "false",
    "null",
    "xref",
    "trailer",
    "startxref",
    "f",
    "n",
    "stream",
    "endstream",
    "BT",
    "ET",
    "b",
    "B",
    "b*",
    "B*",
    "BDC",
    "BI",
    "BMC",
    "BX",
    "c",
    "cm",
    "CS",
    "cs",
    "d",
    "d0",
    "d1",
    "Do",
    "DP",
    "EI",
    "EMC",
    "EX",
    "F",
    "f*",
    "G",
    "g",
    "gs",
    "h",
    "i",
    "ID",
    "j",
    "J",
    "K",
    "k",
    "l",
    "m",
    "M",
    "MP",
    "q",
    "Q",
    "re",
    "RG",
    "rg",
    "ri",
    "s",
    "S",
    "SC",
    "sc",
    "SCN",
    "scn",
    "sh",
    "T*",
    "Tc",
    "Td",
    "TD",
    "Tf",
    "Tj",
    "TJ",
    "TL",
    "Tm",
    "Tr",
    "Ts",
    "Tw",
    "Tz",
    "v",
    "w",
    "W",
    "W*",
    "y",
];

// What a stream or a stretch of a file says in PDF's own syntax, split the way a reader would: the strings of each line of text (a line ends at a
// move of the text position, a change of font, or the next key of a dictionary) go to `pages`, and, when `words` is given, the names, the comments and
// the words that are none of PDF's keywords go to it as they come, so none of them is held. The answer is whether it was all understood as PDF syntax:
// bytes that are no syntax at all (a file of some other format, packed data) make it `false`, and so does a picture inside the page that never ends. The
// picture itself (`BI ... ID data EI`) is pixels, and is passed over.
fn syntax(data: &[u8], budget: &Budget<'_>, pages: &mut Pages, mut words: Option<&mut Words<'_>>) -> Result<bool, Unreadable> {
    let mut line: Vec<Piece> = Vec::new();
    let mut in_array = false;
    let (mut font, mut last_name): (Option<Vec<u8>>, Option<Vec<u8>>) = (None, None);
    let (mut understood, mut passed, mut odd_passed) = (true, 0usize, 0usize);
    let flush = |line: &mut Vec<Piece>, font: &Option<Vec<u8>>, pages: &mut Pages| -> Read {
        let on_page = pages.content;
        if !line.is_empty() {
            pages.pieces += line.len();
            if pages.lines.len() >= MAX_LINES || pages.pieces > MAX_PIECES {
                return Err(Unreadable);
            }
            pages.lines.push(Line { pieces: std::mem::take(line), font: font.clone(), on_page });
        }
        Ok(())
    };
    let mut lexer = Lexer::new(data, budget);
    while let Some(token) = lexer.next() {
        match token {
            Token::Str(bytes) => {
                line.push(Piece::Str(bytes));
                if line.len() + pages.pieces > MAX_PIECES {
                    return Err(Unreadable);
                }
            }
            // Text is spaced out by a kerning number in an array: a big one is a space.
            Token::Num(number) if in_array && number < -200.0 => line.push(Piece::Gap),
            Token::Open => in_array = true,
            Token::Close => in_array = false,
            Token::Name(name) => {
                if !in_array {
                    flush(&mut line, &font, pages)?;
                }
                // A locked file's strings and streams are scrambled, whatever the key is written like.
                if name == b"Encrypt" {
                    pages.locked = true;
                }
                if let Some(words) = words.as_deref_mut() {
                    words.word(&text(&name))?;
                }
                last_name = Some(name);
            }
            Token::Op(op) => {
                if op == b"Tf" {
                    flush(&mut line, &font, pages)?;
                    font = last_name.clone();
                } else if op == b"ID" && pages.content {
                    // The data of a picture drawn in the page: pixels, up to its `EI`.
                    let end = inline_image_end(data, lexer.at);
                    if end.is_none() {
                        understood = false;
                    }
                    let end = end.unwrap_or(data.len());
                    budget.charge(end.saturating_sub(lexer.at) * 2)?;
                    if let Some(skipped) = data.get(lexer.at..end) {
                        passed += skipped.len();
                        odd_passed += skipped.iter().filter(|&&byte| is_odd(byte)).count();
                    }
                    lexer.at = end.max(lexer.at);
                } else if matches!(op.as_slice(), b"Td" | b"TD" | b"T*" | b"Tm" | b"ET" | b"BT" | b"'" | b"\"") {
                    flush(&mut line, &font, pages)?;
                } else if !KEYWORDS.iter().any(|word| word.as_bytes() == op.as_slice())
                    && let Some(words) = words.as_deref_mut()
                {
                    words.word(&text(&op))?;
                }
            }
            Token::Comment(comment) => {
                if let Some(words) = words.as_deref_mut() {
                    words.line(&text(&comment))?;
                }
            }
            Token::Num(_) | Token::DictOpen | Token::DictClose | Token::Other => {}
        }
    }
    budget.check()?;
    flush(&mut line, &font, pages)?;
    // Syntax is text: a stream that is mostly bytes no text has is something else, which nothing here reads.
    let size = data.len().saturating_sub(passed);
    if size >= 64 {
        budget.charge(data.len())?;
        let odd = data.iter().filter(|&&byte| is_odd(byte)).count().saturating_sub(odd_passed);
        if odd * 100 > size * ODD {
            understood = false;
        }
    }
    Ok(understood)
}

// A byte that text has little of: a control character (but for white space), a delete, or a byte above ASCII.
const fn is_odd(byte: u8) -> bool {
    matches!(byte, 0..=8 | 14..=31 | 127..=255)
}

// Where a picture drawn in a page's content ends: past the `EI` that stands alone after its data.
fn inline_image_end(data: &[u8], from: usize) -> Option<usize> {
    let mut at = from + usize::from(data.get(from).is_some_and(|&byte| is_space(byte)));
    while let Some(found) = find(data, b"EI", at) {
        let alone_before = found == 0 || is_space(data[found - 1]);
        let alone_after = data.get(found + 2).is_none_or(|&byte| is_space(byte) || is_delimiter(byte));
        if alone_before && alone_after {
            return Some(found + 2);
        }
        at = found + 1;
    }
    None
}

fn utf16(bytes: &[u8], big: bool) -> String {
    let units = bytes.as_chunks::<2>().0.iter().map(|&pair| if big { u16::from_be_bytes(pair) } else { u16::from_le_bytes(pair) });
    char::decode_utf16(units).map(|unit| unit.unwrap_or('\u{fffd}')).collect()
}

// A string as PDF text: UTF-16 behind a byte order mark, else one character a byte (control characters are spaces).
fn text(bytes: &[u8]) -> String {
    match bytes {
        [0xfe, 0xff, rest @ ..] => utf16(rest, true),
        [0xff, 0xfe, rest @ ..] => utf16(rest, false),
        _ => bytes
            .iter()
            .map(|&byte| if byte < 0x20 && !matches!(byte, b'\n' | b'\t') || (0x7f..0xa0).contains(&byte) { ' ' } else { char::from(byte) })
            .collect(),
    }
}

// A font's `ToUnicode` map: the width of its codes in bytes and what each code is. A range (`<0000> <FFFF> <0041>`) is kept as the range it is and not as
// a string for each of its codes: a font's map names tens of thousands of codes in a few bytes, and what a file asks to be made of it is worked out when a
// code is looked up, not before.
struct Map {
    width: usize,
    to: HashMap<u32, String>,
    spans: Vec<Span>,
}

// The codes from `low` to `high` (inclusive) stand for `head` and a last character that steps from `last`.
struct Span {
    low: u32,
    high: u32,
    head: String,
    last: u32,
}

impl Map {
    fn new() -> Self {
        Self { width: 1, to: HashMap::new(), spans: Vec::new() }
    }

    // What a code stands for, if the map says.
    fn get(&self, code: u32) -> Option<std::borrow::Cow<'_, str>> {
        if let Some(letters) = self.to.get(&code) {
            return Some(std::borrow::Cow::Borrowed(letters));
        }
        let at = self.spans.partition_point(|span| span.low <= code).checked_sub(1)?;
        let span = &self.spans[at];
        (code <= span.high).then(|| format!("{}{}", span.head, char::from_u32(span.last + (code - span.low)).unwrap_or('\u{fffd}')).into())
    }
}

fn code_of(bytes: &[u8]) -> u32 {
    bytes.iter().take(4).fold(0, |code, &byte| (code << 8) | u32::from(byte))
}

/// What the maps of one file have made so far: entries, and the characters of text those entries stand for. Both are counted before anything is built.
#[derive(Default)]
struct Made {
    entries: usize,
    text: usize,
}

impl Made {
    // Takes `count` entries of `units` UTF-16 units each into account; false when that is more than a file's maps may hold, or one code stands for more
    // text than a font's does.
    fn take(&mut self, count: usize, units: usize) -> Read {
        self.entries += count;
        self.text = self.text.saturating_add(count.saturating_mul(units.max(1)));
        if units > MAX_TARGET || self.entries > MAX_ENTRIES || self.text > MAX_TARGET_TEXT { Err(Unreadable) } else { Ok(()) }
    }
}

fn map_of(data: &[u8], budget: &Budget<'_>, made: &mut Made) -> Result<Map, Unreadable> {
    let mut map = Map::new();
    let mut open: Option<(Vec<u8>, Vec<Token>)> = None;
    for token in Lexer::new(data, budget) {
        if let Some((end, items)) = open.as_mut() {
            if matches!(&token, Token::Op(word) if word == end) {
                let (end, items) = open.take().ok_or(Unreadable)?;
                section(&end, &items, &mut map, made)?;
            } else if items.len() >= MAX_MAP_TOKENS {
                return Err(Unreadable);
            } else {
                items.push(token);
            }
            continue;
        }
        if let Token::Op(word) = &token {
            let end: &[u8] = match word.as_slice() {
                b"begincodespacerange" => b"endcodespacerange",
                b"beginbfchar" => b"endbfchar",
                b"beginbfrange" => b"endbfrange",
                _ => continue,
            };
            open = Some((end.to_vec(), Vec::new()));
        }
    }
    budget.check()?;
    map.spans.sort_by_key(|span| span.low);
    Ok(map)
}

// One stretch of a map: the codes of its code space, its single codes or its ranges. What a stretch asks for is added up and checked before it is made.
fn section(end: &[u8], items: &[Token], map: &mut Map, made: &mut Made) -> Read {
    let strings = |from: usize| match items.get(from) {
        Some(Token::Str(bytes)) => Some(bytes.as_slice()),
        _ => None,
    };
    match end {
        b"endcodespacerange" => {
            if let Some(low) = strings(0) {
                map.width = map.width.max(low.len().min(2));
            }
        }
        b"endbfchar" => {
            let mut index = 0;
            while let (Some(source), Some(target)) = (strings(index), strings(index + 1)) {
                made.take(1, target.len() / 2)?;
                map.to.insert(code_of(source), utf16(target, true));
                index += 2;
            }
        }
        _ => {
            let mut index = 0;
            while let (Some(low), Some(high)) = (strings(index), strings(index + 1)) {
                let (low, high) = (code_of(low), code_of(high));
                index += 2;
                match items.get(index) {
                    Some(Token::Str(target)) => {
                        index += 1;
                        // A range names at most 65,536 codes (a code space of two bytes), each standing for the base's text with its last character
                        // stepped; it is kept as it is written and worked out for the codes a page uses.
                        made.take(1, target.len() / 2)?;
                        let base = utf16(target, true);
                        let last = base.chars().last().map_or(0, u32::from);
                        let head: String = base.chars().take(base.chars().count().saturating_sub(1)).collect();
                        map.spans.push(Span { low, high: high.max(low).min(low.saturating_add(65_535)), head, last });
                    }
                    Some(Token::Open) => {
                        index += 1;
                        let mut step = 0u32;
                        while let Some(Token::Str(target)) = items.get(index) {
                            made.take(1, target.len() / 2)?;
                            map.to.insert(low + step, utf16(target, true));
                            step += 1;
                            index += 1;
                        }
                        index += 1;
                    }
                    _ => break,
                }
            }
        }
    }
    Ok(())
}

/// Which `ToUnicode` maps read which fonts, found by name: a page's resources name a font (`/F1 12 0 R`), the font's dictionary names its map.
#[derive(Default)]
struct Fonts {
    /// What each object refers to by key (`/ToUnicode 9 0 R`, `/F1 12 0 R`), and whether it is a font.
    objects: HashMap<u32, Object>,
    /// The objects that each key (`/F1`) refers to, in the order they were read: what `maps_of` looks up, so that finding the fonts of one name does
    /// not read every object of the file.
    named: HashMap<Vec<u8>, Vec<u32>>,
    /// The index in `maps` of the `ToUnicode` stream with each object number.
    stream_maps: HashMap<u32, usize>,
    /// The objects that a file specification names as the file it holds (`/EF << /F 12 0 R >>`): attachments, whatever their dictionaries say.
    attached: HashSet<u32>,
    /// The objects that are named as data of a form no text has: a font's glyph map, a colour table, a profile (`/CIDToGIDMap 9 0 R`, `[/Indexed /DeviceRGB 255 9 0 R]`).
    shaped: HashSet<u32>,
    profiles: HashSet<u32>,
    refs: usize,
}

#[derive(Default)]
struct Object {
    refs: Vec<(Vec<u8>, u32)>,
    font: bool,
}

impl Fonts {
    // The objects in a stretch of PDF syntax: those that begin `12 0 obj`, or, in a stream of objects, those whose numbers and offsets head it. The answer
    // is the object that the stretch does not end: its number and where it begins, which is the dictionary of the stream that follows.
    fn note(&mut self, data: &[u8], packed: Option<(usize, usize)>, budget: &Budget<'_>) -> Result<Option<(u32, usize)>, Unreadable> {
        let mut open_object = None;
        let mut slices: Vec<(Option<u32>, &[u8])> = Vec::new();
        if let Some((count, first)) = packed {
            let head: Vec<f64> = Lexer::new(&data[..first.min(data.len())], budget)
                .take(count.saturating_mul(2).min(2 * MAX_STREAMS * 8))
                .filter_map(|token| if let Token::Num(n) = token { Some(n) } else { None })
                .collect();
            let pairs: Vec<(u32, usize)> =
                head.chunks(2).take(count).filter(|pair| pair.len() == 2).map(|pair| (pair[0] as u32, first + pair[1] as usize)).collect();
            for (index, &(number, from)) in pairs.iter().enumerate() {
                let to = pairs.get(index + 1).map_or(data.len(), |next| next.1);
                if from <= to && to <= data.len() {
                    slices.push((Some(number), &data[from..to]));
                }
            }
        } else {
            let mut numbers: Vec<f64> = Vec::new();
            let mut current: Option<(u32, usize)> = None;
            let mut lexer = Lexer::new(data, budget);
            while let Some(token) = lexer.next() {
                match token {
                    Token::Num(n) => {
                        numbers.push(n);
                        if numbers.len() > 2 {
                            numbers.remove(0);
                        }
                    }
                    Token::Op(op) if op == b"obj" && numbers.len() == 2 => {
                        current = Some((numbers[0] as u32, lexer.at));
                    }
                    Token::Op(op) if op == b"endobj" => {
                        if let Some((number, from)) = current.take() {
                            slices.push((Some(number), &data[from..lexer.at.min(data.len())]));
                        }
                    }
                    _ => numbers.clear(),
                }
            }
            if let Some((number, from)) = current {
                slices.push((Some(number), &data[from.min(data.len())..]));
                open_object = Some((number, from.min(data.len())));
            }
        }
        budget.check()?;
        for (number, slice) in slices {
            let Some(number) = number else { continue };
            let object = self.objects.entry(number).or_default();
            let mut recent: Vec<Token> = Vec::new();
            let mut in_files = false;
            // How many more tokens a colour table may stand after `/Indexed`.
            let mut indexed = 0usize;
            for token in Lexer::new(slice, budget) {
                indexed = indexed.saturating_sub(1);
                if let Token::Name(name) = &token {
                    if name == b"BaseFont" {
                        object.font = true;
                    }
                    in_files |= name == b"EF";
                    if name == b"Indexed" || name == b"I" {
                        indexed = 14;
                    }
                }
                recent.push(token);
                if recent.len() > 4 {
                    recent.remove(0);
                }
                if indexed > 0
                    && let [.., Token::Num(target), Token::Num(_), Token::Op(r)] = recent.as_slice()
                    && r == b"R"
                {
                    self.shaped.insert(*target as u32);
                }
                if let [Token::Name(key), Token::Num(target), Token::Num(_), Token::Op(r)] = recent.as_slice()
                    && r == b"R"
                {
                    self.refs += 1;
                    if self.refs > MAX_REFS {
                        return Err(Unreadable);
                    }
                    if in_files && matches!(key.as_slice(), b"F" | b"UF" | b"DOS" | b"Mac" | b"Unix") {
                        self.attached.insert(*target as u32);
                    }
                    if matches!(key.as_slice(), b"CIDToGIDMap" | b"JBIG2Globals" | b"Lookup") {
                        self.shaped.insert(*target as u32);
                    }
                    if key == b"ICCBased" {
                        self.profiles.insert(*target as u32);
                    }
                    let owners = self.named.entry(key.clone()).or_default();
                    if owners.last() != Some(&number) {
                        owners.push(number);
                    }
                    object.refs.push((key.clone(), *target as u32));
                }
            }
            budget.check()?;
        }
        Ok(open_object)
    }

    // The maps that read a font the page calls `name`, and whether every font of that name has one. None: no font of that name is known.
    fn maps_of(&self, name: &[u8]) -> Option<(Vec<usize>, bool)> {
        let (mut found, mut maps, mut whole) = (false, Vec::new(), true);
        for owner in self.named.get(name)?.iter().filter_map(|number| self.objects.get(number)) {
            for (key, target) in &owner.refs {
                if key != name {
                    continue;
                }
                let Some(font) = self.objects.get(target).filter(|font| font.font) else { continue };
                found = true;
                let map = font.refs.iter().find(|(key, _)| key == b"ToUnicode").and_then(|(_, stream)| self.stream_maps.get(stream));
                match map {
                    Some(&map) => maps.push(map),
                    None => whole = false,
                }
            }
        }
        found.then_some((maps, whole))
    }
}

// A stretch of page text joined without a separator, passed on to the words a chunk at a time: a secret that a line break or a change of font cut in two
// is whole in it. A chunk is sent with the end of the one before it, so that one cut between two chunks is whole in one of them.
#[derive(Default)]
struct Joined {
    text: String,
}

impl Joined {
    fn push(&mut self, text: &str, words: &mut Words<'_>) -> Read {
        self.text.push_str(text);
        if self.text.len() >= JOINED {
            self.send(words)?;
            let mut keep = self.text.len() - OVERLAP;
            while !self.text.is_char_boundary(keep) {
                keep += 1;
            }
            self.text.drain(..keep);
        }
        Ok(())
    }

    fn send(&self, words: &mut Words<'_>) -> Read {
        words.line(&self.text)
    }
}

// What the lines say, as the words a secret may be in: byte for byte unless the font they are set in has a map for every code, and through every map that
// reads them. A line whose font is not known is read through each map that has an entry for every code in it, since a font's map says nothing of another
// font's codes. Each reading is passed on as it is made, and in every way a reader may join it: each piece alone (a text drawn in two moves is two pieces
// to a viewer and one string to a producer), each line, and the lines side by side with nothing between them (a token a line was wrapped in is whole in
// it); and the page text as it is shown, the same way.
fn readings(pages: &Pages, maps: &[Map], fonts: &Fonts, shown: &[Vec<String>], words: &mut Words<'_>) -> Read {
    let budget = words.budget();
    let mut seen: HashMap<&[u8], Option<(Vec<usize>, bool)>> = HashMap::new();
    let mut joined: HashMap<Option<usize>, Joined> = HashMap::new();
    let mut emit = |words: &mut Words<'_>, key: Option<usize>, pieces: Vec<String>| -> Read {
        if pieces.len() > 1 {
            for piece in &pieces {
                words.line(piece)?;
            }
        }
        let line = pieces.concat();
        words.line(&line)?;
        joined.entry(key).or_default().push(&line, words)
    };
    for line in &pages.lines {
        let known = line.font.as_deref().and_then(|name| seen.entry(name).or_insert_with(|| fonts.maps_of(name)).clone());
        if !matches!(&known, Some((_, true)))
            && let Some(pieces) = render(line, None, true, budget)?
        {
            emit(words, None, pieces)?;
        }
        match &known {
            Some((own, _)) => {
                for &index in own {
                    if let Some(pieces) = render(line, Some(&maps[index]), false, budget)? {
                        emit(words, Some(index), pieces)?;
                    }
                }
            }
            None => {
                for (index, map) in maps.iter().enumerate() {
                    if let Some(pieces) = render(line, Some(map), true, budget)? {
                        emit(words, Some(index), pieces)?;
                    }
                }
            }
        }
    }
    let mut page = Joined::default();
    for pieces in shown {
        for piece in pieces {
            words.line(piece)?;
        }
        page.push(&pieces.concat(), words)?;
    }
    for reading in joined.into_values().chain(std::iter::once(page)) {
        reading.send(words)?;
    }
    Ok(())
}

// The page text as a person reads it, one reading of each line: through the font's map when it has one, else byte for byte; a line in a font that is not
// known is read through the first map that has an entry for every code in it. A line is its pieces, and a line with only white space is left out.
fn page_text(pages: &Pages, maps: &[Map], fonts: &Fonts, budget: &Budget<'_>) -> Result<Vec<Vec<String>>, Unreadable> {
    let mut seen: HashMap<&[u8], Option<(Vec<usize>, bool)>> = HashMap::new();
    let mut out: Vec<Vec<String>> = Vec::new();
    let mut size = 0;
    for line in pages.lines.iter().filter(|line| line.on_page) {
        let known = line.font.as_deref().and_then(|name| seen.entry(name).or_insert_with(|| fonts.maps_of(name)).clone());
        let pieces = match &known {
            Some((own, _)) => match own.first() {
                Some(&index) => render(line, Some(&maps[index]), false, budget)?,
                None => render(line, None, true, budget)?,
            },
            None => {
                let mut through = None;
                for map in maps {
                    through = render(line, Some(map), true, budget)?;
                    if through.is_some() {
                        break;
                    }
                }
                match through {
                    Some(pieces) => Some(pieces),
                    None => render(line, None, true, budget)?,
                }
            }
        };
        if let Some(pieces) = pieces.filter(|pieces| pieces.iter().any(|piece| !piece.trim().is_empty())) {
            size += pieces.iter().map(|piece| piece.len() + 1).sum::<usize>();
            if size > MAX_TEXT {
                return Err(Unreadable);
            }
            out.push(pieces);
        }
    }
    Ok(out)
}

// The page text with its secrets masked, the lines one to a line. A secret is looked for in every way the pieces may be joined (see `Segments`), and cut out
// of every piece it stands in; the finds of detectors that read the text as a whole are made afterwards.
fn masked(shown: Vec<Vec<String>>) -> String {
    let lines: Vec<usize> = shown.iter().map(Vec::len).collect();
    let mut segments = Segments::new(shown.into_iter().flatten().collect());
    let (mut index, mut starts) = (0, Vec::with_capacity(lines.len()));
    for &count in &lines {
        starts.push(index);
        index += count;
    }
    segments.each();
    for (&start, &count) in starts.iter().zip(&lines) {
        segments.read((start..start + count).map(|piece| (piece, "")));
    }
    for apart in ["", "\n"] {
        let order =
            starts.iter().zip(&lines).flat_map(|(&start, &count)| (start..start + count).map(move |piece| (piece, if piece == start { apart } else { "" })));
        segments.read(order);
    }
    let mut pieces = segments.masked().into_iter();
    let mut out = String::new();
    for &count in &lines {
        let line: String = pieces.by_ref().take(count).collect();
        // A line that was only the end of a secret that stood on the line before is not a line.
        if !line.is_empty() {
            out.push_str(&line);
            out.push('\n');
        }
    }
    out
}

// A line as its pieces: byte for byte, or through a map. A map that has no entry for a code is a map that does not decode it; `whole` asks for every code to
// have one. What is made is charged as it is made and may not pass `MAX_TEXT`, so a code that stands for a long text, many times, is stopped on the way.
fn render(line: &Line, map: Option<&Map>, whole: bool, budget: &Budget<'_>) -> Result<Option<Vec<String>>, Unreadable> {
    let mut out: Vec<String> = Vec::with_capacity(line.pieces.len());
    let mut size = 0;
    budget.charge(1 + line.pieces.len())?;
    for piece in &line.pieces {
        let made = match (piece, map) {
            (Piece::Gap, _) => " ".to_owned(),
            (Piece::Str(bytes), None) => {
                budget.charge(bytes.len())?;
                text(bytes)
            }
            (Piece::Str(bytes), Some(map)) => {
                let mut made = String::new();
                for code in bytes.chunks(map.width) {
                    match map.get(code_of(code)) {
                        Some(letters) => {
                            budget.charge(letters.len() + 1)?;
                            made.push_str(&letters);
                        }
                        None if whole => return Ok(None),
                        None => {}
                    }
                    if made.len() > MAX_TEXT {
                        return Err(Unreadable);
                    }
                }
                made
            }
        };
        size += made.len();
        if size > MAX_TEXT {
            return Err(Unreadable);
        }
        out.push(made);
    }
    Ok(Some(out))
}

/// A value in a dictionary, as far as anything here reads one: names, whole numbers, references, arrays and dictionaries. A string, a real number and the
/// words `true`, `false` and `null` are `Other`: they are read as words elsewhere, and no decision rests on them.
#[derive(Debug, PartialEq)]
enum Value {
    Name(Vec<u8>),
    Int(i64),
    Ref(u32),
    Array(Vec<Value>),
    Dict(Dict),
    Other,
}

/// A dictionary, read with the lexer: its keys are names as the file spells them (`/Encr#79pt` is `/Encrypt`), its values are what they say, and nothing
/// is found by looking for a word somewhere inside it.
#[derive(Debug, Default, PartialEq)]
struct Dict(Vec<(Vec<u8>, Value)>);

/// How deep dictionaries may nest, and the most bytes of one that is read: a stream's own dictionary is a few hundred.
const NESTING: usize = 16;
const MAX_DICT: usize = 256 << 10;

impl Dict {
    fn get(&self, key: &[u8]) -> Option<&Value> {
        self.0.iter().find(|(name, _)| name == key).map(|(_, value)| value)
    }

    fn name(&self, key: &[u8]) -> Option<&[u8]> {
        match self.get(key)? {
            Value::Name(name) => Some(name),
            _ => None,
        }
    }

    fn int(&self, key: &[u8]) -> Option<usize> {
        match self.get(key)? {
            Value::Int(number) => usize::try_from(*number).ok(),
            _ => None,
        }
    }

    fn has(&self, key: &[u8]) -> bool {
        self.get(key).is_some()
    }

    /// The dictionary at `data`: the first `<< ... >>` of it, and nothing else but white space round it. `None`: it is no dictionary, is too large, nests too
    /// deep, or does not close.
    fn parse(data: &[u8], budget: &Budget<'_>) -> Option<Self> {
        if data.len() > MAX_DICT {
            return None;
        }
        let tokens: Vec<Token> = Lexer::new(data, budget).filter(|token| !matches!(token, Token::Comment(_))).collect();
        budget.check().ok()?;
        let mut at = 0;
        let value = value(&tokens, &mut at, 0)?;
        (at == tokens.len()).then_some(())?;
        match value {
            Value::Dict(dict) => Some(dict),
            _ => None,
        }
    }

    /// The filters named by `/Filter`, first applied first. `None`: one that nobody here undoes.
    fn filters(&self) -> Option<Vec<Filter>> {
        let named = |value: &Value| match value {
            Value::Name(name) => Filter::of(name),
            _ => None,
        };
        match self.get(b"Filter") {
            None => Some(Vec::new()),
            Some(Value::Array(items)) => items.iter().map(named).collect(),
            Some(value) => Some(vec![named(value)?]),
        }
    }

    /// Whether the data was packed with a predictor (`/DecodeParms << /Predictor 12 >>`), which the data a filter undoes still carries.
    fn predicted(&self) -> bool {
        fn has(value: &Value) -> bool {
            match value {
                Value::Dict(dict) => dict.int(b"Predictor").is_some_and(|predictor| predictor > 1) || dict.0.iter().any(|(_, value)| has(value)),
                Value::Array(items) => items.iter().any(has),
                _ => false,
            }
        }
        [b"DecodeParms".as_slice(), b"DP"].iter().filter_map(|key| self.get(key)).any(has)
    }

    /// Whether every parameter dictionary asks only for rows a predictor may allocate: `Columns` is a number no larger than [`MAX_COLUMNS`] (a reader
    /// allocates a row of that many pixels before it looks at the data).
    fn rows_fit(&self) -> bool {
        fn fits(value: &Value) -> bool {
            match value {
                Value::Dict(dict) => dict
                    .0
                    .iter()
                    .all(|(key, value)| if key == b"Columns" { matches!(value, Value::Int(n) if (0..=MAX_COLUMNS).contains(n)) } else { fits(value) }),
                Value::Array(items) => items.iter().all(fits),
                _ => true,
            }
        }
        [b"DecodeParms".as_slice(), b"DP"].iter().filter_map(|key| self.get(key)).all(fits)
    }

    /// The stages a PDF engine undoes a stream's data through, as the engine reads the dictionary: `/Filter` (and its `/F` spelling) as a name or an array
    /// of names, a name it does not know skipped. `None`: a filter given by reference (`/Filter 9 0 R`), which a viewer follows and this reading does
    /// not, so what the stream is packed in is not known.
    fn stages(&self) -> Option<Vec<Stage>> {
        let mut stages = Vec::new();
        for key in [b"F".as_slice(), b"Filter"] {
            match self.get(key) {
                Some(Value::Ref(_)) => return None,
                Some(Value::Name(name)) => stages.extend(Stage::of(name)),
                Some(Value::Array(items)) => {
                    for item in items {
                        match item {
                            Value::Name(name) => stages.extend(Stage::of(name)),
                            Value::Ref(_) | Value::Array(_) | Value::Dict(_) => return None,
                            Value::Int(_) | Value::Other => {}
                        }
                    }
                }
                _ => {}
            }
        }
        Some(stages)
    }
}

/// What one filter can make of its input at most (a DEFLATE stream makes 1,032 bytes of a byte, the longest match of the shortest codes; LZW up to 4,096 a
/// code; run length 64 a byte; base 85 four for a `z`), and the filters that make a picture, whose size is in their own headers and not in their length.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Stage {
    Flate,
    Lzw,
    RunLength,
    Ascii85,
    Hex,
    Plain,
    Picture,
}

impl Stage {
    fn of(name: &[u8]) -> Option<Self> {
        Some(match name {
            b"FlateDecode" | b"Fl" => Self::Flate,
            b"LZWDecode" | b"LZW" => Self::Lzw,
            b"RunLengthDecode" | b"RL" => Self::RunLength,
            b"ASCII85Decode" | b"A85" => Self::Ascii85,
            b"ASCIIHexDecode" | b"AHx" => Self::Hex,
            b"Crypt" => Self::Plain,
            b"DCTDecode" | b"DCT" | b"JPXDecode" | b"CCITTFaxDecode" | b"CCF" | b"JBIG2Decode" => Self::Picture,
            _ => return None,
        })
    }

    const fn most(self) -> usize {
        match self {
            Self::Flate => 1032,
            Self::Lzw => 4096,
            Self::RunLength => 64,
            Self::Ascii85 => 4,
            Self::Hex | Self::Plain | Self::Picture => 1,
        }
    }

    const fn filter(self) -> Option<Filter> {
        match self {
            Self::Flate => Some(Filter::Flate),
            Self::RunLength => Some(Filter::RunLength),
            Self::Ascii85 => Some(Filter::Ascii85),
            Self::Hex => Some(Filter::Hex),
            Self::Lzw | Self::Plain | Self::Picture => None,
        }
    }
}

// One value of a dictionary or array from `tokens` at `at`.
fn value(tokens: &[Token], at: &mut usize, depth: usize) -> Option<Value> {
    if depth > NESTING {
        return None;
    }
    let token = tokens.get(*at)?;
    *at += 1;
    Some(match token {
        Token::Name(name) => Value::Name(name.clone()),
        Token::Num(number) => {
            // `12 0 R`
            if let (Some(Token::Num(_)), Some(Token::Op(r))) = (tokens.get(*at), tokens.get(*at + 1))
                && r == b"R"
                && number.fract() == 0.0
                && *number >= 0.0
            {
                *at += 2;
                Value::Ref(*number as u32)
            } else if number.fract() == 0.0 && number.abs() < 1e15 {
                Value::Int(*number as i64)
            } else {
                Value::Other
            }
        }
        Token::Open => {
            let mut items = Vec::new();
            while !matches!(tokens.get(*at)?, Token::Close) {
                items.push(value(tokens, at, depth + 1)?);
            }
            *at += 1;
            Value::Array(items)
        }
        Token::DictOpen => {
            let mut entries = Vec::new();
            while !matches!(tokens.get(*at)?, Token::DictClose) {
                let Token::Name(key) = tokens.get(*at)? else { return None };
                *at += 1;
                entries.push((key.clone(), value(tokens, at, depth + 1)?));
            }
            *at += 1;
            Value::Dict(Dict(entries))
        }
        Token::Str(_) | Token::Op(_) | Token::Other => Value::Other,
        Token::Close | Token::DictClose | Token::Comment(_) => return None,
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Filter {
    Flate,
    Hex,
    Ascii85,
    RunLength,
    Jpeg,
    /// JPEG 2000: a picture that keeps boxes of XML and text besides its pixels, which are read as the bytes they are.
    Jpx,
    /// Pixels or glyph shapes in a form nobody here reads words out of.
    Pixels,
}

impl Filter {
    // The filter a name stands for; `None` is one that is not undone here (LZW and the rest).
    fn of(name: &[u8]) -> Option<Self> {
        Some(match name {
            b"FlateDecode" | b"Fl" => Self::Flate,
            b"ASCIIHexDecode" | b"AHx" => Self::Hex,
            b"ASCII85Decode" | b"A85" => Self::Ascii85,
            b"RunLengthDecode" | b"RL" => Self::RunLength,
            b"DCTDecode" | b"DCT" => Self::Jpeg,
            b"JPXDecode" => Self::Jpx,
            b"CCITTFaxDecode" | b"CCF" | b"JBIG2Decode" => Self::Pixels,
            _ => return None,
        })
    }
}

fn ascii_hex(data: &[u8], budget: &Budget<'_>) -> Option<Vec<u8>> {
    budget.charge(data.len()).ok()?;
    Some(hex_of(data))
}

fn hex_of(data: &[u8]) -> Vec<u8> {
    let digits: Vec<u8> =
        data.iter().take_while(|&&byte| byte != b'>').filter_map(|&byte| char::from(byte).to_digit(16).and_then(|value| u8::try_from(value).ok())).collect();
    digits.chunks(2).map(|pair| pair[0] * 16 + pair.get(1).copied().unwrap_or(0)).collect()
}

fn ascii85(data: &[u8], cap: usize, budget: &Budget<'_>) -> Option<Vec<u8>> {
    budget.charge(data.len() * 2).ok()?;
    let (mut out, mut group, mut count) = (Vec::new(), [0u32; 5], 0);
    let flush = |group: &mut [u32; 5], count: usize, out: &mut Vec<u8>| {
        if count < 2 {
            return;
        }
        let mut value: u32 = 0;
        for (index, digit) in group.iter().enumerate() {
            value = value.wrapping_mul(85).wrapping_add(if index < count { *digit } else { 84 });
        }
        out.extend_from_slice(&value.to_be_bytes()[..count - 1]);
        *group = [0; 5];
    };
    let mut bytes = data.iter().copied().filter(|&byte| !is_space(byte)).peekable();
    if bytes.peek() == Some(&b'<') {
        bytes.next();
        if bytes.peek() == Some(&b'~') {
            bytes.next();
        }
    }
    for byte in bytes.by_ref() {
        match byte {
            b'~' => break,
            b'z' if count == 0 => {
                out.extend_from_slice(&[0; 4]);
                if out.len() > cap {
                    return None;
                }
            }
            b'!'..=b'u' => {
                group[count] = u32::from(byte - b'!');
                count += 1;
                if count == 5 {
                    flush(&mut group, 5, &mut out);
                    count = 0;
                }
            }
            _ => return None,
        }
    }
    flush(&mut group, count, &mut out);
    Some(out)
}

fn run_length(data: &[u8], cap: usize, budget: &Budget<'_>) -> Option<Vec<u8>> {
    budget.charge(data.len()).ok()?;
    let (mut out, mut at) = (Vec::new(), 0);
    while let Some(&length) = data.get(at) {
        at += 1;
        match length {
            128 => break,
            0..=127 => {
                out.extend_from_slice(data.get(at..at + usize::from(length) + 1)?);
                at += usize::from(length) + 1;
            }
            _ => {
                out.extend(std::iter::repeat_n(*data.get(at)?, 257 - usize::from(length)));
                at += 1;
            }
        }
        if out.len() > cap {
            return None;
        }
    }
    budget.charge(out.len()).ok()?;
    Some(out)
}

// A stream's bytes through its filters, up to the one that makes a picture (which is handed back with the bytes before it).
fn decode(body: &[u8], chain: &[Filter], cap: usize, budget: &Budget<'_>) -> Option<(Vec<u8>, Option<Filter>)> {
    let mut data = body.to_vec();
    for &filter in chain {
        data = match filter {
            Filter::Flate => inflate::zlib(&data, cap, budget)?,
            Filter::Hex => ascii_hex(&data, budget)?,
            Filter::Ascii85 => ascii85(&data, cap, budget)?,
            Filter::RunLength => run_length(&data, cap, budget)?,
            Filter::Jpeg | Filter::Jpx | Filter::Pixels => return Some((data, Some(filter))),
        };
    }
    Some((data, None))
}

/// What a stream is for, which says how it is read: what a viewer shows of it is in the page's content; what it does not show but a file can carry is read
/// as the words it is. A stream is classified by the values of its own `/Type`, `/Subtype` and `/Filter`, and by what the file's specifications say of it,
/// and never by a word somewhere in its dictionary.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Role {
    /// Content, forms, patterns, maps: PDF syntax, whose strings are the page's text.
    Content,
    /// Dictionaries packed in a stream: all of PDF's syntax.
    Objects,
    /// Metadata: text, read as bytes.
    Metadata,
    /// A file inside the file: plain text is read; anything else is not understood.
    Embedded,
    /// A picture: its pixels are not words, but a JPEG or a JPEG 2000 carries what any does.
    Picture,
    /// A font program, or the offsets of the file's objects: shapes and numbers.
    Shapes,
    /// A colour profile: read as bytes, for the words it keeps.
    Profile,
}

fn role_of(dict: &Dict, number: Option<u32>, fonts: &Fonts) -> Role {
    let (kind, subkind) = (dict.name(b"Type"), dict.name(b"Subtype"));
    let named = |set: &HashSet<u32>| number.is_some_and(|number| set.contains(&number));
    if kind == Some(b"ObjStm") {
        Role::Objects
    } else if kind == Some(b"XRef") {
        Role::Shapes
    } else if kind == Some(b"EmbeddedFile") || named(&fonts.attached) {
        Role::Embedded
    } else if kind == Some(b"Metadata") || subkind == Some(b"XML") {
        Role::Metadata
    } else if subkind == Some(b"Image") {
        Role::Picture
    } else if named(&fonts.profiles) || (kind.is_none() && subkind.is_none() && dict.has(b"N") && dict.has(b"Alternate")) {
        Role::Profile
    } else if named(&fonts.shaped)
        || dict.has(b"Length1")
        || dict.has(b"Length2")
        || dict.has(b"Length3")
        || matches!(subkind, Some(b"Type1C" | b"CIDFontType0C" | b"OpenType"))
        || dict.has(b"FunctionType")
        || dict.has(b"ShadingType")
    {
        Role::Shapes
    } else {
        Role::Content
    }
}

/// Whether bytes are plain text: UTF-8 with no NUL and next to no control characters.
fn plain_text(data: &[u8]) -> bool {
    std::str::from_utf8(data).is_ok() && data.iter().filter(|&&byte| matches!(byte, 0..=8 | 14..=26 | 28..=31)).count() * 100 <= data.len()
}

/// A stream the first pass found: its number, its dictionary (when it could be read) and where its data stands.
struct Found {
    number: Option<u32>,
    dict: Option<Dict>,
    body: std::ops::Range<usize>,
}

/// A stream's data and the last filter that was undone.
type Unpacked = (Vec<u8>, Option<Filter>);

/// What reading a file has made so far, and whether anything in it was not understood. The original bytes of a file are handed out only when everything
/// was: any doubt hands out the page text instead.
struct Reader<'a> {
    bytes: &'a [u8],
    budget: &'a Budget<'a>,
    words: Words<'a>,
    pages: Pages,
    maps: Vec<Map>,
    fonts: Fonts,
    made: Made,
    total: usize,
    doubt: bool,
}

impl Reader<'_> {
    // Outside a page's content: every string, name and comment, and every word that is no keyword of PDF, in the order they stand. The answer is where the
    // object begins that the stretch does not end.
    fn loose(&mut self, from: usize, to: usize) -> Result<Option<(u32, usize)>, Unreadable> {
        let raw = &self.bytes[from.min(to)..to];
        let open = self.fonts.note(raw, None, self.budget)?;
        if !syntax(raw, self.budget, &mut self.pages, Some(&mut self.words))? {
            self.doubt = true;
        }
        Ok(open.map(|(number, at)| (number, from + at)))
    }

    // Every stream, whatever it is for and whether it is read, kept or skipped, is vetted before anything is done with it: a viewer decodes a stream by
    // how the file uses it (a font, a shading's function, a colour table, a form), not by what the file calls it, and what it makes of the data is not
    // counted by anything that reads a font or draws a shape. So no stream is left to the engine that this has not shown to unpack to no more than a stream
    // may hold: a stream whose filters cannot make more than the cap out of its length is passed as it is, and any other is unpacked here, to the cap, with the
    // check's budget charged for what it makes, and a stream that will not unpack that far is refused with the whole file, since a viewer's decoder (which
    // reads on past damage) would be left to make of it what it can. The answer is what was unpacked, for the caller to use or drop.
    fn vet(&self, body: &[u8], dict: &Dict, role: Role) -> Result<Option<Unpacked>, Unreadable> {
        let (Some(stages), true) = (dict.stages(), dict.rows_fit()) else { return Err(Unreadable) };
        if stages.contains(&Stage::Picture) {
            // A picture's own codecs run when something draws it, which the engine's device never asks; one that is no picture is not let through.
            return if role == Role::Picture { Ok(None) } else { Err(Unreadable) };
        }
        let cap = if role == Role::Picture { PICTURE_CAP } else { STREAM_CAP };
        let most = stages.iter().fold(body.len(), |most, stage| most.saturating_mul(stage.most()));
        if most <= cap {
            return Ok(None);
        }
        let chain: Option<Vec<Filter>> = stages.iter().filter(|stage| **stage != Stage::Plain).map(|stage| stage.filter()).collect();
        let Some(chain) = chain else { return Err(Unreadable) };
        // Pixels that are only measured are not kept: a photograph of any size is a stream of a few megabytes held at no point.
        if role == Role::Picture && chain == [Filter::Flate] {
            return match inflate::zlib_size(body, cap, self.budget) {
                Some(_) => Ok(None),
                None => {
                    self.budget.check()?;
                    Err(Unreadable)
                }
            };
        }
        match decode(body, &chain, if role == Role::Picture { STREAM_CAP } else { cap }, self.budget) {
            Some(done) => Ok(Some(done)),
            None => {
                self.budget.check()?;
                Err(Unreadable)
            }
        }
    }

    // A stream's data through its filters (`exact` is what [`Self::vet`] already unpacked). `None` is a stream that cannot be read (a filter nobody undoes,
    // a predictor, damaged data, more than a stream may hold): not understood. A budget that ran out is an error, as everywhere.
    fn unpack(&mut self, body: &[u8], dict: &Dict, exact: Option<Unpacked>) -> Result<Option<Unpacked>, Unreadable> {
        let (Some(chain), false) = (dict.filters(), dict.predicted()) else { return Ok(None) };
        let Some((data, last)) = exact.or_else(|| decode(body, &chain, STREAM_CAP, self.budget)) else {
            self.budget.check()?;
            return Ok(None);
        };
        self.total += data.len();
        if self.total > TOTAL_CAP {
            return Err(Unreadable);
        }
        Ok(Some((data, last)))
    }

    fn stream(&mut self, found: &Found) -> Read {
        let Some(dict) = &found.dict else {
            // Without its dictionary nothing is known of what it is, or how it is packed.
            self.doubt = true;
            return Ok(());
        };
        let body = &self.bytes[found.body.clone()];
        let role = role_of(dict, found.number, &self.fonts);
        let exact = self.vet(body, dict, role)?;
        match role {
            Role::Shapes => return Ok(()),
            // A picture is pixels: only a JPEG or a JPEG 2000 in it is read, as what any carries.
            Role::Picture => {
                let Some(chain) = dict.filters() else { return Ok(()) };
                if !matches!(chain.last(), Some(Filter::Jpeg | Filter::Jpx)) {
                    return Ok(());
                }
                let Some((data, last)) = self.unpack(body, dict, exact)? else {
                    self.doubt = true;
                    return Ok(());
                };
                let read = if last == Some(Filter::Jpeg) { picture::jpeg_words(&data, &mut self.words) } else { self.words.strings(&data) };
                if read.is_err() {
                    self.budget.check()?;
                    self.doubt = true;
                }
                return Ok(());
            }
            _ => {}
        }
        let Some((data, last)) = self.unpack(body, dict, exact)? else {
            self.doubt = true;
            return Ok(());
        };
        // Packed in a form that makes a picture, though it is no picture: not understood.
        if last.is_some() {
            self.doubt = true;
            return Ok(());
        }
        match role {
            Role::Metadata => self.words.strings(&data)?,
            Role::Profile => self.words.strings(&data)?,
            Role::Embedded => {
                self.words.strings(&data)?;
                self.doubt |= !plain_text(&data);
            }
            Role::Objects => {
                self.fonts.note(&data, Some((dict.int(b"N").unwrap_or(0), dict.int(b"First").unwrap_or(0))), self.budget)?;
                if !syntax(&data, self.budget, &mut self.pages, Some(&mut self.words))? {
                    self.doubt = true;
                }
            }
            Role::Content if find(&data, b"begincmap", 0).is_some() => {
                if self.maps.len() >= MAX_MAPS {
                    self.doubt = true;
                    return Ok(());
                }
                match map_of(&data, self.budget, &mut self.made) {
                    Ok(map) => {
                        if let Some(number) = found.number {
                            self.fonts.stream_maps.insert(number, self.maps.len());
                        }
                        self.maps.push(map);
                    }
                    Err(Unreadable) => {
                        // A map that asks for more than any font's does is a font nobody reads; a budget that ran out ends the file.
                        self.budget.check()?;
                        self.doubt = true;
                    }
                }
            }
            Role::Content => {
                self.pages.content = true;
                let read = syntax(&data, self.budget, &mut self.pages, Some(&mut self.words));
                self.pages.content = false;
                // Bytes that are no syntax are no page: data that some other part of the file uses (a certificate, a table), which no viewer shows and
                // which is read for the words it keeps, as every stream outside the page's content is.
                if !read? {
                    self.words.strings(&data)?;
                }
            }
            Role::Picture | Role::Shapes => {}
        }
        Ok(())
    }
}

// Where a stream's data ends: as long as `/Length` says when that is a whole number that an `endstream` follows (the data may hold that word, and a viewer
// reads the length), else at the first `endstream` after it, as a viewer does when a length is wrong.
fn body_end(bytes: &[u8], start: usize, dict: Option<&Dict>, budget: &Budget<'_>) -> Result<usize, Unreadable> {
    let marked = find(bytes, b"endstream", start).unwrap_or(bytes.len());
    budget.charge(marked - start)?;
    let Some(length) = dict.and_then(|dict| dict.int(b"Length")) else { return Ok(marked) };
    let end = start.saturating_add(length);
    let after = bytes.get(end..).unwrap_or_default();
    let skipped = after.iter().take(2).take_while(|&&byte| matches!(byte, b'\r' | b'\n')).count();
    Ok(if after[skipped.min(after.len())..].starts_with(b"endstream") { end } else { marked })
}

/// Reads a PDF. `None`: everything in it was understood, it holds no secret in any place it keeps words, and it is sent as it is. `Some(text)`: it holds
/// one, or something in it was not understood (a filter nobody undoes, a stream whose dictionary cannot be read, an attached file that is no text, bytes
/// that are no syntax, a font map no font has), and `text` is its page text, to be masked and sent in its place. Unreadable: it is locked, there is
/// nothing of it to send, or it asks for more than a file may.
pub(super) fn prepare(bytes: &[u8], budget: &Budget<'_>) -> Result<Option<String>, Unreadable> {
    budget.charge(bytes.len())?;
    // A locked file's strings and streams are scrambled: nothing in them can be read, so nothing can be vouched for.
    if find(bytes, b"/Encrypt", 0).is_some() {
        return Err(Unreadable);
    }
    let mut reader = Reader {
        bytes,
        budget,
        words: Words::new(budget),
        pages: Pages::default(),
        maps: Vec::new(),
        fonts: Fonts::default(),
        made: Made::default(),
        total: 0,
        doubt: false,
    };
    // First, the file as it lies: the words between the streams, and each stream's dictionary, read as the lexer reads them.
    let mut streams: Vec<Found> = Vec::new();
    let (mut raw_from, mut search, mut inside) = (0, 0, 0);
    while let Some(found) = find(bytes, b"stream", search) {
        budget.charge(found - search.min(found) + 1)?;
        search = found + 6;
        // The keyword `stream` ends a stream's dictionary and is followed by a line ending; `endstream` and a word in a string are neither.
        if found > 0 && bytes[found - 1] == b'd' {
            continue;
        }
        // A stream that stands inside the data of another (a viewer finds an object wherever the file's table or a damaged file points, not only after
        // the one before) is a stream all the same. It is found by the same words, and by the dictionary that stands before them.
        let nested = found < raw_from;
        let dictionary = bytes[..found].trim_ascii_end().ends_with(b">>");
        if nested && !dictionary {
            continue;
        }
        let start = match (bytes.get(found + 6), bytes.get(found + 7)) {
            (Some(b'\r'), Some(b'\n')) => found + 8,
            (Some(b'\r' | b'\n'), _) => found + 7,
            _ => continue,
        };
        if streams.len() >= MAX_STREAMS {
            return Err(Unreadable);
        }
        // The stream's dictionary is the object that the words before it do not end, found by the lexer from the end of the stream before: the work of
        // finding it is the file's length for all of them together, however long a dictionary is and whatever words stand in it.
        let open = reader.loose(if nested { inside } else { raw_from }, found)?;
        let dict = match open {
            Some((_, at)) => Dict::parse(&bytes[at..found], budget),
            None => None,
        };
        // What a dictionary says of the data it heads is what a viewer unpacks it by: a stream that follows one this cannot read is not one to leave to it.
        if dictionary && dict.is_none() {
            budget.check()?;
            return Err(Unreadable);
        }
        let end = body_end(bytes, start, dict.as_ref(), budget)?.max(start);
        streams.push(Found { number: open.map(|(number, _)| number), dict, body: start..end });
        if end > raw_from {
            (raw_from, inside) = (end, start);
        }
        // The data is looked through for streams too, the way a viewer's repair of a damaged file looks through the whole of it.
        search = start;
    }
    reader.loose(raw_from, bytes.len())?;
    // Anything after the last end-of-file marker is no part of a PDF; bytes there are read, and are not understood.
    if let Some(eof) = rfind(bytes, b"%%EOF", bytes.len()) {
        let tail = &bytes[eof + 5..];
        reader.words.strings(tail)?;
        reader.doubt |= tail.iter().filter(|&&byte| !is_space(byte)).count() > TAIL;
    }
    if reader.pages.locked {
        return Err(Unreadable);
    }
    // Then what the streams hold. The packed objects first: they say which objects are attached files, among other things the rest depend on.
    for packed in [true, false] {
        for found in &streams {
            if found.dict.as_ref().is_some_and(|dict| dict.name(b"Type") == Some(b"ObjStm")) == packed {
                reader.stream(found)?;
            }
        }
    }
    if reader.pages.locked {
        return Err(Unreadable);
    }
    let Reader { words, pages, maps, fonts, doubt, .. } = reader;
    let mut words = words;
    let chosen = page_text(&pages, &maps, &fonts, budget)?;
    readings(&pages, &maps, &fonts, &chosen, &mut words)?;
    // The page as an engine reads it: what is understood is decided on that, and the byte reader above is a second reading of everything else.
    let seen = engine::read(bytes, budget)?;
    let mut doubt = doubt;
    let mut segments = None;
    if let Some(seen) = &seen {
        doubt |= !seen.understood;
        let mut found = Segments::new(seen.pieces());
        seen.readings(&mut found, budget)?;
        segments = Some((seen, found));
    } else {
        // The engine could not open a file the byte reader read: it is not understood.
        doubt = true;
    }
    let engine_found = segments.as_ref().is_some_and(|(_, found)| found.found());
    if !words.any_found()? && !doubt && !engine_found {
        return Ok(None);
    }
    // A file that is to be sent as its words, and has none, has nothing to send.
    let text = match segments {
        Some((seen, found)) if seen.glyphs > 0 => seen.text(&found.masked()),
        _ => masked(chosen),
    };
    if text.chars().all(|c| c.is_whitespace() || c == '\u{fffd}') {
        return Err(Unreadable);
    }
    Ok(Some(text))
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::super::budget::Budget;
    use super::super::inflate::tests::{stored, zeros};
    use super::super::{Kind, Prepared, prepare as prepared};
    use super::prepare;

    const TOKEN: &str = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const PEM: &str = concat!("-----BEGIN PRIV", "ATE KEY-----\n", "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7", "\n-----END PRIV", "ATE KEY-----\n");

    fn gate(bytes: &[u8]) -> Result<Option<String>, ()> {
        let never = || false;
        prepare(bytes, &Budget::of(&never)).map_err(|_| ())
    }

    // A PDF of the objects given (each already written out, with its `n 0 obj` and `endobj`), a trailer and a tail.
    fn pdf(objects: &[Vec<u8>], tail: &[u8]) -> Vec<u8> {
        let mut out = b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n".to_vec();
        for object in objects {
            out.extend_from_slice(object);
        }
        out.extend_from_slice(b"xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 2 /Root 1 0 R /ID [<4F3AC1B2D4E5F60718293A4B5C6D7E8F> <4F3AC1B2D4E5F60718293A4B5C6D7E8F>] >>\nstartxref\n9\n%%EOF\n");
        out.extend_from_slice(tail);
        out
    }

    fn stream(number: u32, dict: &str, body: &[u8]) -> Vec<u8> {
        let mut out = format!("{number} 0 obj\n<< {dict} /Length {} >>\nstream\n", body.len()).into_bytes();
        out.extend_from_slice(body);
        out.extend_from_slice(b"\nendstream\nendobj\n");
        out
    }

    fn page(content: &str) -> Vec<Vec<u8>> {
        page_in("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", content)
    }

    // A page that draws `content` in the font `F1`, which is the font dictionary given (object 99), as a producer writes a page.
    fn page_in(font: &str, content: &str) -> Vec<Vec<u8>> {
        vec![
            b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n".to_vec(),
            b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n".to_vec(),
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 99 0 R >> >> /Contents 4 0 R >>\nendobj\n".to_vec(),
            stream(4, "/Filter /FlateDecode", &stored(format!("BT /F1 12 Tf 72 700 Td {content} ET").as_bytes())),
            format!("99 0 obj\n{font}\nendobj\n").into_bytes(),
        ]
    }

    // A composite font whose codes are two bytes, as the byte reader reads them: with the map in object 5 when `mapped`, else with none.
    fn two_bytes(mapped: bool) -> String {
        let map = if mapped { " /ToUnicode 5 0 R" } else { "" };
        format!(
            "<< /Type /Font /Subtype /Type0 /BaseFont /Mapped /Encoding /Identity-H /DescendantFonts [<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Mapped \
             /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /CIDToGIDMap /Identity /DW 1000 >>]{map} >>"
        )
    }

    #[test]
    fn a_pdf_of_ordinary_words_is_sent_as_it_is_with_its_ids_and_its_info() {
        let mut objects = page("(Quarterly report) Tj 0 -14 Td [(Revenue grew)-300(by four percent)] TJ");
        objects.push(b"5 0 obj\n<< /Title (Quarterly report) /Producer (Microsoft\xae Word) /CreationDate (D:20261105) >>\nendobj\n".to_vec());
        objects.push(stream(6, "/Type /Metadata /Subtype /XML", b"<x:xmpmeta><rdf:li>uuid:3b6a6f2c-0d9e-4d3a-9f6a-1b2c3d4e5f60</rdf:li></x:xmpmeta>"));
        let bytes = pdf(&objects, b"");
        assert_eq!(gate(&bytes), Ok(None));
        let never = || false;
        assert_eq!(prepared(Kind::Pdf, &bytes, &never), Prepared::Same(bytes));
    }

    #[test]
    fn the_words_ordinary_documents_hold_do_not_hold_a_pdf_back() {
        // What the first measure refused: a zip code, a document link, a commit, a snake_case name, a customer id, a phone photo's name.
        let words = "(Zip code 94110) Tj (https://docs.google.com/document/d/1aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789abcdefg/edit) Tj \
            (commit 3f786850e387550fdab836ed7e6dc881de23001b) Tj (calculate_total_revenue_for_the_quarter) Tj (IMG_20240131_123456_HDR_portrait_mode_edit.jpg) Tj \
            (customer 0123456789abcdef0123456789abcdef) Tj (Invoice 2024-0001, total 1,234.56 USD) Tj";
        assert_eq!(gate(&pdf(&page(words), b"")), Ok(None));
    }

    #[test]
    fn the_words_of_a_pdf_are_found_wherever_it_keeps_them() {
        let with = |objects: Vec<Vec<u8>>, tail: &[u8]| pdf(&objects, tail);
        let mut cases: Vec<(&str, Vec<u8>)> = Vec::new();
        cases.push(("a page", with(page(&format!("(password: {TOKEN}) Tj")), b"")));
        cases.push(("a token split by kerning", with(page(&format!("[({})-10({})] TJ", &TOKEN[..12], &TOKEN[12..])), b"")));
        cases.push(("a token in hex", with(page(&format!("<{}> Tj", TOKEN.bytes().map(|byte| format!("{byte:02x}")).collect::<String>())), b"")));
        cases.push(("a token in escapes", with(page(&format!("({}\\{:03o}{}) Tj", &TOKEN[..10], TOKEN.as_bytes()[10], &TOKEN[11..])), b"")));
        let mut info = page("(hello) Tj");
        info.push(format!("5 0 obj\n<< /Title ({TOKEN}) >>\nendobj\n").into_bytes());
        cases.push(("the title", with(info, b"")));
        let mut utf = page("(hello) Tj");
        let units: Vec<u8> = std::iter::once(0xfeff_u16).chain(TOKEN.encode_utf16()).flat_map(u16::to_be_bytes).collect();
        utf.push([&b"5 0 obj\n<< /Title ("[..], &units, b") >>\nendobj\n"].concat());
        cases.push(("a title in UTF-16", with(utf, b"")));
        let mut annotation = page("(hello) Tj");
        annotation.push(format!("5 0 obj\n<< /Type /Annot /Contents ({TOKEN}) /V <{}> >>\nendobj\n", "41".repeat(40)).into_bytes());
        cases.push(("an annotation", with(annotation, b"")));
        let mut metadata = page("(hello) Tj");
        metadata.push(stream(5, "/Type /Metadata /Subtype /XML /Filter /FlateDecode", &stored(format!("<x:xmpmeta note=\"{TOKEN}\"/>").as_bytes())));
        cases.push(("metadata", with(metadata, b"")));
        let mut embedded = page("(hello) Tj");
        embedded.push(stream(5, "/Type /EmbeddedFile", PEM.as_bytes()));
        cases.push(("an embedded file", with(embedded, b"")));
        let mut packed = page("(hello) Tj");
        packed.push(stream(5, "/Type /ObjStm /N 1 /First 4", format!("5 0 << /Secret ({TOKEN}) >>").as_bytes()));
        cases.push(("an object stream", with(packed, b"")));
        cases.push(("after the end of the file", with(page("(hello) Tj"), PEM.as_bytes())));
        let mut stray = page("(hello) Tj");
        stray.push(PEM.as_bytes().to_vec());
        cases.push(("between the objects", with(stray, b"")));
        let mut comment = page("(hello) Tj");
        comment.push(format!("%{TOKEN}\n").into_bytes());
        cases.push(("a comment", with(comment, b"")));
        let mut name = page("(hello) Tj");
        name.push(format!("5 0 obj\n<< /Hidden /{TOKEN} >>\nendobj\n").into_bytes());
        cases.push(("a name", with(name, b"")));
        // A picture inside the PDF, as a JPEG with a comment.
        let jpeg = [&[0xff_u8, 0xd8][..], &[0xff, 0xfe, 0, 42], TOKEN.as_bytes(), &[0xff, 0xd9]].concat();
        let mut image = page("(hello) Tj");
        image.push(stream(5, "/Subtype /Image /Filter /DCTDecode", &jpeg));
        cases.push(("a picture's comment", with(image, b"")));
        for (what, bad) in cases {
            let held = gate(&bad);
            assert!(matches!(held, Ok(Some(_))), "{what}");
            // The masker (a text that could reach the model) still holds every one of them back, and the preview shows the person their own file as it is.
            let never = || false;
            // As it is when the host understood it to the end; its page text, as written, when it did not (words after the end of the file).
            match prepared(Kind::Pdf, &bad, &never) {
                Prepared::Same(sent) => assert_eq!(sent, bad, "{what}"),
                Prepared::Text(sent) => assert!(!String::from_utf8_lossy(&sent).contains("[secret]"), "{what}"),
                other => panic!("{what}: {other:?}"),
            }
        }
    }

    #[test]
    fn a_pdf_with_a_secret_the_host_did_not_understand_is_sent_as_its_page_text_as_written() {
        let objects = page(&format!("(Dear Sam,) Tj 0 -14 Td (the token is {TOKEN} for now) Tj"));
        let never = || false;
        let Prepared::Text(sent) = prepared(Kind::Pdf, &pdf(&objects, &[b'x'; 64]), &never) else { panic!("not sent as text") };
        assert_eq!(String::from_utf8(sent).expect("text"), format!("Dear Sam,\nthe token is {TOKEN} for now\n"));
    }

    #[test]
    fn a_pdf_with_a_secret_on_its_page_is_sent_as_it_is_and_the_masker_still_cuts_the_secret_out_of_its_words() {
        let objects = page(&format!("(Dear Sam,) Tj 0 -14 Td (the token is {TOKEN} for now) Tj"));
        let never = || false;
        let bytes = pdf(&objects, b"");
        assert_eq!(prepared(Kind::Pdf, &bytes, &never), Prepared::Same(bytes.clone()));
        assert_eq!(gate(&bytes).expect("read"), Some("Dear Sam,\nthe token is [secret] for now\n".to_owned()));
    }

    #[test]
    fn text_in_a_font_s_own_codes_is_read_through_its_to_unicode_map() {
        // The page shows glyph numbers 1 to 40; the map says what letters they are.
        let token = TOKEN.as_bytes();
        let shown: String = (1..=token.len()).map(|code| format!("{code:04x}")).collect();
        let pairs: String = token.iter().enumerate().map(|(index, &letter)| format!("<{:04x}> <{:04x}>\n", index + 1, letter)).collect();
        let map = format!(
            "/CIDInit /ProcSet findresource begin\nbegincmap\n1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n{} beginbfchar\n{pairs}endbfchar\nendcmap",
            token.len()
        );
        let mut objects = page_in(&two_bytes(true), &format!("<{shown}> Tj"));
        objects.push(stream(5, "/Filter /FlateDecode", &stored(map.as_bytes())));
        assert!(matches!(gate(&pdf(&objects, b"")), Ok(Some(_))));
        // The same page with a map that says other letters is clean.
        let other = map.replace("<0067>", "<0020>").replace("<0068>", "<0020>");
        let mut objects = page_in(&two_bytes(true), &format!("<{shown}> Tj"));
        objects.push(stream(5, "/Filter /FlateDecode", &stored(other.as_bytes())));
        assert_eq!(gate(&pdf(&objects, b"")), Ok(None));
    }

    #[test]
    fn a_whole_code_space_range_is_kept_as_a_range_however_many_fonts_have_one() {
        // Identity maps (`<0000> <FFFF> <0000>`) are what many real fonts carry: each names 65,536 codes. A dozen of them, and the page's text through one.
        let range = "begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfrange <0000> <FFFF> <0000> endbfrange endcmap";
        let shown: String = TOKEN.bytes().map(|byte| format!("{byte:04x}")).collect();
        let mut objects = page_in(&two_bytes(true), &format!("<{shown}> Tj"));
        objects.push(stream(5, "", range.as_bytes()));
        for number in 10..22 {
            objects.push(stream(number, "", range.as_bytes()));
        }
        assert!(matches!(gate(&pdf(&objects, b"")), Ok(Some(_))));
        let mut plain = page_in(&two_bytes(true), "<0041004200430044> Tj");
        plain.push(stream(5, "", range.as_bytes()));
        for number in 10..22 {
            plain.push(stream(number, "", range.as_bytes()));
        }
        assert_eq!(gate(&pdf(&plain, b"")), Ok(None));
    }

    #[test]
    fn a_font_s_map_reads_the_lines_set_in_that_font_and_no_other() {
        let token = TOKEN.as_bytes();
        let shown: String = (1..=token.len()).map(|code| format!("{code:04x}")).collect();
        let pairs: String = token.iter().enumerate().map(|(index, &letter)| format!("<{:04x}> <{:04x}>\n", index + 1, letter)).collect();
        let map = format!("begincmap\n1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n{} beginbfchar\n{pairs}endbfchar\nendcmap", token.len());
        let build = |font: &str| {
            let mut objects = vec![
                b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n".to_vec(),
                b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n".to_vec(),
                b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R /F2 8 0 R >> >> /Contents 4 0 R >>\nendobj\n"
                    .to_vec(),
                format!("7 0 obj\n{}\nendobj\n", two_bytes(true)).into_bytes(),
                format!("8 0 obj\n{}\nendobj\n", two_bytes(false)).into_bytes(),
                stream(4, "/Filter /FlateDecode", &stored(format!("BT /{font} 12 Tf <{shown}> Tj ET").as_bytes())),
            ];
            objects.push(stream(5, "/Filter /FlateDecode", &stored(map.as_bytes())));
            pdf(&objects, b"")
        };
        assert!(matches!(gate(&build("F1")), Ok(Some(_))), "in the font that has the map");
        // In a font that has none, the same codes are glyph numbers that nothing says the letters of: the engine has no Unicode for them, so the file is
        // not understood, and with no word of its own to send in its place it is not readable.
        assert_eq!(gate(&build("F2")), Err(()), "in a font that has none, the same codes are no letters");
    }

    #[test]
    fn a_pdf_that_cannot_be_read_is_unreadable() {
        let locked = pdf(&page("(hello) Tj"), b"").iter().copied().chain(*b"\n/Encrypt 7 0 R").collect::<Vec<u8>>();
        assert_eq!(gate(&locked), Err(()));
        // A stream in a filter nobody here undoes, or damaged, is not understood: the person gets the words of the pages, and the file is not sent as it is.
        let mut lzw = page("(hello) Tj");
        lzw.push(stream(5, "/Filter /LZWDecode", b"\x80\x0b\x60\x50"));
        assert_eq!(gate(&pdf(&lzw, b"")), Ok(Some("hello\n".to_owned())));
        let mut broken = page("(hello) Tj");
        broken.push(stream(5, "/Filter /FlateDecode", b"this is not zlib"));
        assert_eq!(gate(&pdf(&broken, b"")), Ok(Some("hello\n".to_owned())));
        // With no words to send there is nothing to send.
        assert_eq!(gate(&pdf(&[stream(5, "/Filter /LZWDecode", b"\x80\x0b\x60\x50")], b"")), Err(()));
        let mut chained = page("(hello) Tj");
        chained.push(stream(
            5,
            "/Filter [/ASCIIHexDecode /FlateDecode]",
            format!("{}>", stored(format!("({TOKEN}) Tj").as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect::<String>()).as_bytes(),
        ));
        assert!(matches!(gate(&pdf(&chained, b"")), Ok(Some(_))), "filters in a chain are all undone");
        let mut a85 = page("(hello) Tj");
        a85.push(stream(5, "/Filter /ASCII85Decode", b"<~87cURD]i,\"Ebo80~>"));
        assert_eq!(gate(&pdf(&a85, b"")), Ok(None), "Hello World");
        let mut runs = page("(hello) Tj");
        let literal = format!("({TOKEN}) Tj");
        let encoded = [&[u8::try_from(literal.len() - 1).expect("a length")][..], literal.as_bytes(), &[128]].concat();
        runs.push(stream(5, "/Filter /RunLengthDecode", &encoded));
        assert!(matches!(gate(&pdf(&runs, b"")), Ok(Some(_))), "run lengths are undone");
    }

    // The hostile files of a review, made as its generator made them. Each was a way to make the host use a great deal of memory or time
    // from a few bytes; each is now refused or read at a cost that does not grow with what the file claims.

    fn tounicode_bomb(chars: usize, packed: bool) -> Vec<u8> {
        let target: String = "A".repeat(chars).encode_utf16().flat_map(u16::to_be_bytes).map(|byte| format!("{byte:02X}")).collect();
        let cmap = format!("begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfrange <0000> <FFFF> <{target}> endbfrange endcmap");
        let (filter, body) = if packed { (" /Filter /FlateDecode", stored(cmap.as_bytes())) } else { ("", cmap.into_bytes()) };
        [&b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n"[..], &stream(9, filter, &body), b"trailer\n<< /Root 1 0 R >>\n%%EOF\n"].concat()
    }

    #[test]
    fn a_map_that_makes_a_great_text_from_a_small_file_is_refused_before_it_is_made() {
        for (chars, packed) in [(2_500, false), (10_000, false), (10_000, true), (1_000_000, true)] {
            let started = Instant::now();
            assert_eq!(gate(&tounicode_bomb(chars, packed)), Err(()), "{chars} characters, packed {packed}");
            // A ceiling that matters only on failure (a loaded host is several times slower); the outcome asserted around it is the proof.
            assert!(started.elapsed() < Duration::from_secs(20), "{chars} characters took {:?}", started.elapsed());
        }
        // A map's own targets are one to four characters; a run of them is no trouble.
        let fine = "begincmap 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfrange <00> <FF> <0041> endbfrange endcmap";
        let mut objects = page("<4142> Tj");
        objects.push(stream(5, "", fine.as_bytes()));
        assert_eq!(gate(&pdf(&objects, b"")), Ok(None));
    }

    #[test]
    fn a_page_whose_codes_each_stand_for_a_long_text_is_refused_as_it_grows() {
        // Four bytes of page, a map that says each is sixteen characters: a few hundred of them is fine; a million times over is stopped on the way.
        let cmap = format!("begincmap 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <01> <{}> endbfchar endcmap", "0041".repeat(16));
        let mut objects = vec![
            b"1 0 obj\n<< /Type /Catalog >>\nendobj\n".to_vec(),
            stream(4, "/Filter /FlateDecode", &stored(format!("BT <{}> Tj ET", "01".repeat(2_000_000)).as_bytes())),
        ];
        objects.push(stream(5, "", cmap.as_bytes()));
        let started = Instant::now();
        assert_eq!(gate(&pdf(&objects, b"")), Err(()));
        // A ceiling that matters only on failure (a loaded host is several times slower); the outcome asserted around it is the proof.
        assert!(started.elapsed() < Duration::from_secs(30), "{:?}", started.elapsed());
    }

    #[test]
    fn a_great_many_streams_in_a_file_with_no_object_before_them_cost_no_more_than_the_file() {
        // 3.5 MB with no `obj` and then 2,000 streams took 30 s when each looked back to the start of the file. They have no dictionary, so they are not
        // understood, and a file with no words in it has nothing to send in the place of the file.
        let mut bytes = b"%PDF-1.7\n".to_vec();
        bytes.extend(std::iter::repeat_n(b'a', 3_500_000));
        bytes.push(b'\n');
        for _ in 0..2_000 {
            bytes.extend_from_slice(b"stream\nx\nendstream\n");
        }
        bytes.extend_from_slice(b"%%EOF\n");
        let started = Instant::now();
        let held = gate(&bytes);
        // A ceiling that matters only on failure (a loaded host is several times slower); the outcome asserted around it is the proof.
        assert!(started.elapsed() < Duration::from_secs(30), "{:?}", started.elapsed());
        assert_eq!(held, Err(()), "and is read to its end");
    }

    #[test]
    fn a_stream_that_inflates_to_more_than_the_file_may_hold_is_unreadable_and_cheap() {
        // A few KiB that unpack to 8 MiB, forty times over: more than the whole check may inflate.
        let packed = zeros(8 << 20);
        let mut objects = page("(hello) Tj");
        for number in 10..50 {
            objects.push(stream(number, "/Filter /FlateDecode", &packed));
        }
        let started = Instant::now();
        assert_eq!(gate(&pdf(&objects, b"")), Err(()));
        // A ceiling that matters only on failure (a loaded host is several times slower); the outcome asserted around it is the proof.
        assert!(started.elapsed() < Duration::from_secs(60), "{:?}", started.elapsed());
    }

    #[test]
    fn a_small_budget_makes_a_pdf_unreadable_and_a_stop_makes_it_stopped() {
        let bytes = pdf(&page("(hello) Tj"), b"");
        let never = || false;
        let small = Budget::new(10, Duration::from_secs(60), &never);
        assert!(prepare(&bytes, &small).is_err());
        assert!(small.failed() && !small.was_stopped());
        // The stop is looked at every so often as the work goes: a long enough file meets it.
        let padded = [&bytes[..], &vec![b' '; 2 << 20][..]].concat();
        let stop = || true;
        assert_eq!(prepared(Kind::Pdf, &padded, &stop), Prepared::Stopped);
        assert_eq!(prepared(Kind::Pdf, &locked_pdf(), &never), Prepared::Unreadable);
    }

    fn locked_pdf() -> Vec<u8> {
        pdf(&page("(hello) Tj"), b"").iter().copied().chain(*b"\n/Encrypt 7 0 R").collect()
    }
}
