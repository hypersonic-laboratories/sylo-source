//! A file of a run's or a session's folders for a preview on the person's own device (spec 1.34, `code_file_read`, rule 116): which names are
//! key material, which files are text and masked as every result is, and whether a real path lies in the folders the run or session works in.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

use serde_json::Value;

use super::carried::{self, Prepared};

/// The most a file handed out this way may hold: 4 MiB, which is at most 295 parts of 14250 bytes.
pub const MAX_BYTES: u64 = 4_194_304;

// The disks fold case by Unicode's rules, so a name is compared folded: `Notes.MD` is `notes.md` to them.
fn fold(text: &str) -> String {
    text.to_uppercase().to_lowercase()
}

fn extension(name: &str) -> &str {
    name.rsplit_once('.').map_or("", |(_, extension)| extension)
}

/// Whether a file name is key material (rule 116): the names of the keys `ssh-keygen` makes, without `.pub`, and the extensions that hold a
/// private key, a certificate with its key, a keystore or a password vault, compared ignoring case. This only gives the person a plainer word for
/// the files that are certainly keys: it is not what keeps a key in a file with another name off the device, which is [`classify`] (text is masked
/// whatever it is called, and bytes that are not a picture or a PDF are refused).
pub fn key_material(name: &str) -> bool {
    const NAMES: [&str; 4] = ["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"];
    const EXTENSIONS: [&str; 9] = ["pem", "key", "p12", "pfx", "jks", "keystore", "kdbx", "asc", "gpg"];
    let name = fold(name);
    NAMES.contains(&name.as_str()) || EXTENSIONS.contains(&extension(&name))
}

/// What a file's bytes are for a preview (rule 116), decided by the bytes and never by the name alone.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Content {
    /// Text: valid UTF-8 with no control characters except tab, LF, FF, CR and ESC. It is masked whole, whatever the name, because the viewer that
    /// shows it (the code, text or Markdown view, or another app) shows the words in it. Holds the masked bytes.
    Text(Vec<u8>),
    /// A picture, a PDF or an Office file whose bytes open as the format the name says. Holds what is handed out in its place: a picture rewritten
    /// with only the parts that draw it, an Office file copied with its words as written, a PDF as it is. The viewers draw it from its bytes
    /// and the name stays as it was.
    Drawn(Vec<u8>),
    /// Text handed out under a name that says text ([`TEXT_NAME`] added): a PDF with a token, a key or a card number in some place it keeps words, or
    /// that was not understood to the end (its page text, as written), and words whose name is one of a format the device draws (`a.pdf`, `a.png`,
    /// `a.docx`), which would be drawn as that format if they kept the name.
    PageText(Vec<u8>),
    /// Anything else: bytes no viewer draws and no mask can read (a key in DER, an archive, a keystore), and a file of a drawn format that could not be
    /// read (a locked PDF, a stream nobody here reads, a damaged file) or took more work than a file may. Never handed out.
    Refused,
    /// The person's Pause or the call's budget ended the work before the file was known: no answer.
    Stopped,
}

/// What is added to the name of a file whose text is handed out in its place (a PDF's page text, words under a drawn format's name), because the
/// viewer is chosen by the name.
pub const TEXT_NAME: &str = ".txt";

/// What a file is for a preview (rule 116), from its bytes: the formats a viewer draws are handed out when the name says the same format (the viewer
/// is chosen by the name, so a name that says another would show the bytes as words), as a copy with only what draws them ([`carried::prepare`]);
/// everything that reads as text is text and is handed out as written, since the person looks at it on their own device (so are a PDF's page text and an Office
/// file's words; the model never reads a preview); the rest is refused, since the device cannot show it and the host cannot mask it.
pub fn classify(name: &str, bytes: &[u8]) -> Content {
    classify_until(name, bytes, &|| false)
}

/// As [`classify`], and the work of reading a picture, a PDF or an Office file is ended when `stop` says so (the person's Pause, the call's budget).
pub fn classify_until(name: &str, bytes: &[u8], stop: &dyn Fn() -> bool) -> Content {
    let name = fold(name);
    // A video is handed out as written, whole: a player draws it from its bytes and nothing here can read inside one to mask it (a preview is shown as written).
    if video(bytes, extension(&name)) || audio(bytes, extension(&name)) {
        return Content::Drawn(bytes.to_vec());
    }
    if let Some(kind) = carried::kind_of(bytes, extension(&name)) {
        return match carried::prepare(kind, bytes, stop) {
            Prepared::Same(sent) => Content::Drawn(sent),
            Prepared::Text(text) => Content::PageText(text),
            Prepared::Unreadable => Content::Refused,
            Prepared::Stopped => Content::Stopped,
        };
    }
    match std::str::from_utf8(bytes) {
        // The viewer is chosen by the name, so words under a name that a viewer draws (a PDF, a picture, an Office file) would be drawn as that format
        // by whatever engine tolerates the bytes: they are handed out under a name that says text, as a PDF's page text is.
        Ok(words) if text(bytes) => {
            let shown = words.as_bytes().to_vec();
            if drawn(extension(&name)) { Content::PageText(shown) } else { Content::Text(shown) }
        }
        _ => Content::Refused,
    }
}

/// Whether `bytes` are a video container by their first bytes and the name says the same container: an MP4, M4V or MOV (`ftyp` box) or a WebM (EBML header).
fn video(bytes: &[u8], extension: &str) -> bool {
    match extension {
        "mp4" | "m4v" | "mov" => bytes.len() >= 12 && &bytes[4..8] == b"ftyp",
        "webm" => bytes.starts_with(b"\x1a\x45\xdf\xa3"),
        _ => false,
    }
}

/// Whether `bytes` are an audio container by their first bytes and the name says the same one: WAV (RIFF and WAVE), MP3 (an ID3 tag or a frame sync),
/// AAC (an ADTS frame), M4A or M4B (`ftyp` box), Ogg, Opus or OGA (`OggS`) or FLAC (`fLaC`). Handed out whole and as written, like a video.
fn audio(bytes: &[u8], extension: &str) -> bool {
    match extension {
        "wav" => bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WAVE",
        "mp3" => bytes.starts_with(b"ID3") || (bytes.len() >= 2 && bytes[0] == 0xff && bytes[1] & 0xe0 == 0xe0 && bytes[1] & 0x06 != 0),
        "aac" => bytes.len() >= 2 && bytes[0] == 0xff && bytes[1] & 0xf6 == 0xf0,
        "m4a" | "m4b" => bytes.len() >= 12 && &bytes[4..8] == b"ftyp",
        "ogg" | "oga" | "opus" => bytes.starts_with(b"OggS"),
        "flac" => bytes.starts_with(b"fLaC"),
        _ => false,
    }
}

// Whether a name's extension is one of the formats the device draws or reads as a document (`mimeOf` and `isPicture` in the app's `apps/code/files.ts`).
fn drawn(extension: &str) -> bool {
    matches!(
        extension,
        "pdf"
            | "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "docx"
            | "xlsx"
            | "pptx"
            | "mp4"
            | "m4v"
            | "mov"
            | "webm"
            | "wav"
            | "mp3"
            | "aac"
            | "m4a"
            | "m4b"
            | "ogg"
            | "oga"
            | "opus"
            | "flac"
    )
}

// Whether bytes already known to be UTF-8 are text: no NUL and none of the other control characters a text file does not use (tab, line feed, form feed,
// carriage return and escape, which logs hold, are text).
fn text(bytes: &[u8]) -> bool {
    bytes.iter().all(|&byte| byte >= 0x20 || matches!(byte, b'\t' | b'\n' | 0x0c | b'\r' | 0x1b))
}

/// Whether a real path is one of `roots` or inside one, compared ignoring case as rule 98 compares (the roots are real paths too).
pub fn inside(real: &str, roots: &[String]) -> bool {
    let real = fold(real);
    roots.iter().any(|root| {
        let root = fold(root);
        let root = root.trim_end_matches('/');
        !root.is_empty() && (real == root || real.strip_prefix(root).is_some_and(|rest| rest.starts_with('/')))
    })
}

/// How much of the end of a session's transcript (or a run's spool) is looked through for a file it names (rule 116, item 1a): the same reach as the
/// look for a session's added folders. A file named further back than this is not named, which refuses rather than allows.
pub const NAMED_WINDOW: u64 = 16 * 1024 * 1024;

// Whether a character can be part of a path's name: one of these next to a path means the text names a longer or another path, not this one.
fn name_char(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '-' | '.' | '/' | '~' | '+' | '@' | '%' | '$' | '\\')
}

/// Whether `text` names `path` exactly (rule 116, item 1a): the whole path, in the case it is written, with no name character before it or after it, so
/// `/a/b.md` is named by "open /a/b.md." and "(/a/b.md)" and by "`/a/b.md`", and is not named by `/x/a/b.md`, `~/a/b.md`, `./a/b.md`, `/a/b.md2`,
/// `/a/b.md.bak` or `/a/b.md/c`. A full stop ends a sentence only when no name character follows it.
pub fn mentions(text: &str, path: &str) -> bool {
    if path.is_empty() {
        return false;
    }
    text.match_indices(path).any(|(at, _)| {
        let before = text[..at].chars().next_back();
        let rest = &text[at + path.len()..];
        let mut after = rest.chars();
        let next = after.next();
        let ends = match next {
            None => true,
            Some('.') => after.next().is_none_or(|c| !name_char(c)),
            Some(c) => !name_char(c),
        };
        before.is_none_or(|c| !name_char(c)) && ends
    })
}

// Every string a JSON value holds, to the depth a line of a transcript has.
fn names_in_value(value: &Value, path: &str, depth: u32) -> bool {
    match value {
        Value::String(text) => mentions(text, path),
        Value::Array(items) if depth < 64 => items.iter().any(|item| names_in_value(item, path, depth + 1)),
        Value::Object(members) if depth < 64 => members.values().any(|item| names_in_value(item, path, depth + 1)),
        _ => false,
    }
}

/// Whether any line of `window` (a JSON line each, a first line cut by the window's start being no line) names `path` in one of the strings it holds
/// (rule 116, item 1a). Whole lines are parsed, so a name is found as the words hold it, whatever the line's escapes; a line that holds no part of the
/// path's last segment is not parsed at all.
pub fn named_in(window: &[u8], path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or_default();
    // A name with a character a line would escape cannot be looked for by its bytes: every line is parsed then.
    let plain = !name.is_empty() && name.chars().all(|c| c.is_ascii() && !c.is_ascii_control() && c != '"' && c != '\\');
    String::from_utf8_lossy(window)
        .lines()
        .filter(|line| !plain || line.contains(name))
        .any(|line| serde_json::from_str::<Value>(line).is_ok_and(|entry| names_in_value(&entry, path, 0)))
}

/// Whether the file's last [`NAMED_WINDOW`] bytes name `path` (see [`named_in`]). A file that cannot be read names nothing.
pub fn named_in_file(file: &mut File, path: &str) -> bool {
    let Ok(length) = file.metadata().map(|meta| meta.len()) else { return false };
    if file.seek(SeekFrom::Start(length.saturating_sub(NAMED_WINDOW))).is_err() {
        return false;
    }
    let mut window = Vec::new();
    file.take(NAMED_WINDOW).read_to_end(&mut window).is_ok() && named_in(&window, path)
}

#[cfg(test)]
mod tests {
    use super::{Content, MAX_BYTES, NAMED_WINDOW, classify, inside, key_material, mentions, named_in, named_in_file};

    #[test]
    fn key_material_is_a_closed_list_of_names_and_extensions_compared_ignoring_case() {
        for name in [
            "id_rsa",
            "ID_RSA",
            "id_dsa",
            "id_ecdsa",
            "id_ed25519",
            "x.pem",
            "X.PEM",
            "server.key",
            "a.p12",
            "a.pfx",
            "a.jks",
            "a.keystore",
            "vault.kdbx",
            "a.asc",
            "a.gpg",
            "a.b.pem",
        ] {
            assert!(key_material(name), "{name}");
        }
        for name in ["id_rsa.pub", "id_ed25519.pub", "keyboard.md", "key", "pem", "notes.pem.md", "monkey.png", "id_rsa2", "my_id_rsa", "a.keys"] {
            assert!(!key_material(name), "{name}");
        }
    }

    fn masked_text(name: &str, bytes: &[u8]) -> String {
        match classify(name, bytes) {
            Content::Text(masked) => String::from_utf8(masked).expect("masked text is text"),
            other => panic!("{name} is {other:?}, not text"),
        }
    }

    fn pem() -> String {
        crate::testing::fake_pem("after")
    }

    #[test]
    fn what_decodes_as_text_is_shown_as_written_whatever_the_file_is_called() {
        let token = "a".repeat(40);
        let body = format!("token: {token}\nkey = value\n");
        // The names the old allow-list missed, those a viewer shows as words, and names no list holds.
        for name in [
            "app.conf",
            "a.cfg",
            "a.out",
            "a.err",
            "a.text",
            "build.gradle",
            "a.kts",
            "a.mts",
            "a.cts",
            "a.cc",
            "a.dart",
            "a.bash",
            "a.fish",
            "a.jsonl",
            "a.ndjson",
            "a.geojson",
            "a.scss",
            "a.less",
            "a.htm",
            "Info.plist",
            "A.vue",
            "a.svelte",
            "a.mdx",
            "terraform.tfstate",
            "prod.tfvars",
            "app.properties",
            "client.ovpn",
            "a.unheard-of",
            "NOEXT",
            "a.MD",
        ] {
            let out = masked_text(name, body.as_bytes());
            assert_eq!(out, body, "{name}: as written");
        }
        // Words under the name of a format the device draws are as written too, and are handed out under a name that says text (see the next test).
        for name in ["a.PNG", "a.pdf", "a.docx"] {
            let Content::PageText(masked) = classify(name, body.as_bytes()) else { panic!("{name} is handed out as text under a text name") };
            assert_eq!(String::from_utf8_lossy(&masked), body, "{name}: as written");
        }
        for name in ["AuthKey_ABC123DEFG.p8", "putty.ppk", "deploy.ovpn", "id_rsa2", "a.der", "cert"] {
            let out = masked_text(name, pem().as_bytes());
            assert_eq!(out, pem(), "{name}: as written");
        }
        let ppk = format!(
            "PuTTY-User-Key-File-3: ssh-rsa\nEncryption: none\nPrivate-Lines: 2\n{}\n{}\nPrivate-MAC: {}\n",
            "Q".repeat(64),
            "z9".repeat(32),
            "0f".repeat(16)
        );
        let out = masked_text("deploy.ppk", ppk.as_bytes());
        assert_eq!(out, ppk, "as written");
        let tfstate = format!("{{\"outputs\":{{\"password\":{{\"value\":\"{}\"}}}}}}", "Zx9".repeat(14));
        assert_eq!(masked_text("terraform.tfstate", tfstate.as_bytes()), tfstate, "as written");
        assert_eq!(masked_text("Makefile", "caf\u{e9}\n\tgo\r\n".as_bytes()), "caf\u{e9}\n\tgo\r\n", "text keeps its words");
    }

    #[test]
    fn bytes_that_are_not_a_picture_or_a_pdf_are_refused_whatever_the_file_is_called() {
        // A key in DER, a keystore, an archive, an Office file, a binary, text that is not UTF-8, text with a NUL, an empty-looking blob.
        let der = b"\x30\x82\x04\xa4\x02\x01\x00\x02\x82\x01\x01\x00\xbb\x7f";
        let zip = b"PK\x03\x04\x14\x00\x00\x00word/document.xml".to_vec();
        for name in ["AuthKey.p8", "a.der", "a.p12", "a.docx", "a.xlsx", "a.pptx", "a.zip", "a.bin", "a.keychain-db", "x", "a.txt", "a.json", "a.pdf", "a.png"]
        {
            for bytes in [&der[..], &zip[..], b"caf\xe9 token\n", b"ok\x00ok", b"\x1f\x8b\x08\x00bin", b"a\x01b", b"\xff\xfe"] {
                assert_eq!(classify(name, bytes), Content::Refused, "{name}: {bytes:?}");
            }
        }
    }

    // The smallest whole pictures and PDF of each kind: what a viewer draws, with no words in them.
    fn png() -> Vec<u8> {
        let chunk = |name: &[u8], data: &[u8]| [&u32::try_from(data.len()).expect("a size").to_be_bytes()[..], name, data, &[0; 4]].concat();
        [
            &b"\x89PNG\r\n\x1a\n"[..],
            &chunk(b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
            &chunk(b"IDAT", &[0x78, 1, 1, 0, 0, 0xff, 0xff, 0, 0, 0, 0]),
            &chunk(b"IEND", b""),
        ]
        .concat()
    }

    fn jpg() -> Vec<u8> {
        let segment = |code: u8, data: &[u8]| [&[0xff, code][..], &u16::try_from(data.len() + 2).expect("a size").to_be_bytes(), data].concat();
        [
            &[0xff, 0xd8][..],
            &segment(0xe0, b"JFIF\0\x01\x01\0\0\x01\0\x01\0\0"),
            &segment(0xc0, &[8, 0, 1, 0, 1, 1, 1, 0x11, 0]),
            &segment(0xda, &[1, 1, 0, 0, 0x3f, 0]),
            &[0x12, 0x34, 0xff, 0xd9],
        ]
        .concat()
    }

    fn pdf() -> Vec<u8> {
        // A page that draws its words in a font, as a producer writes one: what an engine reads is what the file shows.
        b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 3 0 R >>\nendobj\n3 0 obj\n<< /Type /Pages /Kids [4 0 R] /Count 1 >>\nendobj\n\
4 0 obj\n<< /Type /Page /Parent 3 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 2 0 R >>\nendobj\n\
5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n\
2 0 obj\n<< /Length 36 >>\nstream\nBT /F1 12 Tf 72 700 Td (hello) Tj ET\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n"
            .to_vec()
    }

    #[test]
    fn a_video_goes_out_whole_only_under_a_name_that_says_its_container() {
        let mp4 = [&b"\0\0\0\x18ftypisom\0\0\x02\0"[..], b"mdat-bytes"].concat();
        let webm = [&b"\x1a\x45\xdf\xa3"[..], b"\x9fB\x86\x81\x01"].concat();
        for (name, bytes) in [("a.mp4", &mp4), ("A.MOV", &mp4), ("a.m4v", &mp4), ("a.webm", &webm)] {
            assert_eq!(classify(name, bytes), Content::Drawn(bytes.clone()), "{name}");
        }
        // the container and the name must agree, and words under a video's name are never drawn as one
        assert_eq!(classify("a.webm", &mp4), Content::Refused);
        assert_eq!(classify("a.mp4", &webm), Content::Refused);
        assert_eq!(classify("a.txt", &mp4), Content::Refused);
        assert!(matches!(classify("a.mp4", b"plain words"), Content::PageText(_)));
    }

    #[test]
    fn audio_goes_out_whole_only_under_a_name_that_says_its_container() {
        let wav = [&b"RIFF\x24\x00\x00\x00WAVEfmt "[..], b"\x10\0\0\0\x01\0\x01\0"].concat();
        let mp3 = [&b"ID3\x04\0\0\0\0\0\x0a"[..], b"\xff\xfb\x90\x00"].concat();
        let sync = b"\xff\xfb\x90\x64\0\0".to_vec();
        let aac = b"\xff\xf1\x50\x80\x01\0".to_vec();
        let m4a = [&b"\0\0\0\x18ftypM4A \0\0\0\0"[..], b"mdat-bytes"].concat();
        let ogg = [&b"OggS\0\x02"[..], b"\0\0\0\0\0\0\0\0"].concat();
        let flac = [&b"fLaC\0\0\0\x22"[..], b"\x10\0\x10\0"].concat();
        for (name, bytes) in [
            ("a.wav", &wav),
            ("A.WAV", &wav),
            ("a.mp3", &mp3),
            ("a.mp3", &sync),
            ("a.aac", &aac),
            ("a.m4a", &m4a),
            ("a.ogg", &ogg),
            ("a.opus", &ogg),
            ("a.oga", &ogg),
            ("a.flac", &flac),
        ] {
            assert_eq!(classify(name, bytes), Content::Drawn(bytes.clone()), "{name}");
        }
        // the container and the name must agree, and neither a known name on other bytes nor an unknown name on audio is handed out
        assert_eq!(classify("a.mp3", &wav), Content::Refused);
        assert_eq!(classify("a.wav", &flac), Content::Refused);
        assert_eq!(classify("a.wav", &ogg), Content::Refused);
        assert_eq!(classify("a.txt", &wav), Content::Refused);
        assert_eq!(classify("a.wav", &m4a), Content::Refused);
        assert!(matches!(classify("a.wav", b"plain words"), Content::PageText(_)));
        assert!(matches!(classify("a.flac", b"plain words"), Content::PageText(_)));
    }

    #[test]
    fn a_picture_or_a_pdf_goes_out_as_bytes_only_under_a_name_that_says_what_it_is() {
        let (pdf, png, jpg) = (pdf(), png(), jpg());
        let gif = b"GIF89a\x01\x00\x01\x00\x00\x00\x00\x2c\0\0\0\0\x01\0\x01\0\0\x02\x02\x44\x01\0\x3b";
        let webp = b"RIFF\x16\x00\x00\x00WEBPVP8 \x0a\0\0\0\x30\x01\x00\x9d\x01\x2a\x01\0\x01\0";
        for (name, bytes) in
            [("a.pdf", &pdf[..]), ("A.PDF", &pdf[..]), ("a.png", &png), ("a.jpg", &jpg), ("a.JPEG", &jpg), ("a.gif", &gif[..]), ("a.webp", &webp[..])]
        {
            assert_eq!(classify(name, bytes), Content::Drawn(bytes.to_vec()), "{name}");
        }
        // The viewer is chosen by the name: a PDF that is ASCII, called anything else, is read as the text it is and masked.
        assert!(matches!(classify("notes.txt", &pdf), Content::Text(_)));
        // Words under the name of a drawn format are handed out under a name that says text (`.txt` is added), so no viewer draws them as that format.
        assert!(matches!(classify("a.png", &pdf), Content::PageText(_)), "a PDF named as a picture is not drawn");
        assert_eq!(classify("a.pdf", &png), Content::Refused);
        assert_eq!(classify("a.txt", &png), Content::Refused);
        assert!(matches!(classify("a.pdf", b"not a pdf"), Content::PageText(_)));
        for name in ["a.pdf", "a.PNG", "a.jpg", "a.jpeg", "a.gif", "a.webp", "a.docx", "a.xlsx", "a.pptx"] {
            assert!(matches!(classify(name, b"just words"), Content::PageText(_)), "{name}");
        }
        for name in ["a.txt", "a.md", "a.html", "a.json", "a.csv", "a", "pdf"] {
            assert!(matches!(classify(name, b"just words"), Content::Text(_)), "{name}");
        }
    }

    fn token() -> String {
        format!("ghp_{}", "abcdefghijklmnopqrstuvwxyz0123456789")
    }

    // A PDF with a password in its text, a PNG with a token in a text chunk and a JPEG followed by a key all went out as bytes.
    // Refusing them refused 9 of 145 PDFs and every spreadsheet that had a zip code in it. A picture is sent without what does not draw it,
    // and a PDF that holds a secret is shown as it is (the person's own file).
    #[test]
    fn a_picture_that_carries_words_is_sent_without_them_and_a_pdf_that_carries_a_secret_as_it_is() {
        let token = token();
        let mut pdf = pdf();
        let at = String::from_utf8_lossy(&pdf).find("(hello)").expect("the text");
        pdf.splice(at..at + 7, format!("(password: {token})").bytes());
        // The person's own file, shown to them as written: a PDF the host understood is the PDF itself, with the secret in its words.
        assert_eq!(classify("a.pdf", &pdf), Content::Drawn(pdf.clone()));
        assert!(String::from_utf8_lossy(&pdf).contains(&token));
        let mut png = png();
        let end = png.len() - 12;
        let mut words = b"Comment\0token ".to_vec();
        words.extend(token.bytes());
        let chunk = [&u32::try_from(words.len()).expect("a size").to_be_bytes()[..], b"tEXt", &words, &[0; 4]].concat();
        png.splice(end..end, chunk);
        assert_eq!(classify("a.png", &png), Content::Drawn(self::png()));
        let mut jpg = jpg();
        jpg.extend_from_slice(pem().as_bytes());
        assert_eq!(classify("a.jpg", &jpg), Content::Drawn(self::jpg()));
        // A name that does not vouch for the bytes does not change what they say.
        assert!(matches!(classify("a.txt", &pdf), Content::Text(shown) if shown == pdf));
    }

    #[test]
    fn an_office_file_is_copied_and_is_refused_when_it_is_none() {
        // Not a zip that holds a Word file, whatever its name says; and the same bytes under a name that is not Office's are refused.
        let zip = b"PK\x03\x04\x14\x00\x00\x00word/document.xml".to_vec();
        for name in ["a.docx", "a.xlsx", "a.pptx", "a.zip", "a.png"] {
            assert_eq!(classify(name, &zip), Content::Refused, "{name}");
        }
    }

    #[test]
    fn a_text_shows_as_written_with_its_secrets() {
        let token = "a".repeat(40);
        let text = format!("# Notes\n\ntoken: {token}\nthe code is 123456\nAKIA and 4111 1111 1111 1111\n");
        let out = masked_text("a.md", text.as_bytes());
        assert_eq!(out, text, "as written");
        assert_eq!(masked_text("a.pem.md", pem().as_bytes()), pem());
    }

    #[test]
    fn masking_the_largest_file_takes_no_longer_than_a_part_s_budget() {
        let line = "const answer = 42; // see https://example.com/docs and call 555-0100 soon\n";
        let text = line.repeat(usize::try_from(MAX_BYTES).expect("a size") / line.len());
        let began = std::time::Instant::now();
        let Content::Text(out) = classify("big.ts", text.as_bytes()) else { panic!("text") };
        assert!(out.len() > 4_000_000);
        assert!(began.elapsed() < std::time::Duration::from_secs(120), "{:?}", began.elapsed());
    }

    #[test]
    fn a_real_path_is_inside_a_root_ignoring_case_and_never_beside_it() {
        let roots = vec![String::from("/Users/ana/Proj"), String::from("/Users/ana/Extra/")];
        for path in ["/Users/ana/Proj", "/Users/ana/proj/a.md", "/USERS/ANA/PROJ/src/a.ts", "/Users/ana/Extra/b.png"] {
            assert!(inside(path, &roots), "{path}");
        }
        for path in ["/Users/ana/Project/a.md", "/Users/ana", "/Users/ana/Other/a.md", "/Users/ana/Pro", "/"] {
            assert!(!inside(path, &roots), "{path}");
        }
        assert!(!inside("/Users/ana/a.md", &[String::new(), String::from("/")]), "no root is the whole disk");
    }

    // Rule 116, item 1a: a text names a path only when the whole path is there and no name character touches either end of it.
    #[test]
    fn a_text_names_a_path_only_by_the_whole_of_it_with_no_name_character_beside_it() {
        let path = "/Users/ana/notes/plan.md";
        for text in [
            "/Users/ana/notes/plan.md",
            "open /Users/ana/notes/plan.md.",
            "(/Users/ana/notes/plan.md)",
            "`/Users/ana/notes/plan.md`, then",
            "see:/Users/ana/notes/plan.md;",
            "x=/Users/ana/notes/plan.md\nnext",
            "it is /Users/ana/notes/plan.md and /Users/ana/notes/plan.md.bak",
            "\"/Users/ana/notes/plan.md\"",
        ] {
            assert!(mentions(text, path), "{text}");
        }
        for text in [
            "",
            "/Users/ana/notes/plan.mdx",
            "/Users/ana/notes/plan.md.bak",
            "/Users/ana/notes/plan.md/inner",
            "/Users/ana/notes/plan.md2",
            "/Users/ana/notes/plan.md.2",
            "/x/Users/ana/notes/plan.md",
            "~/Users/ana/notes/plan.md",
            "./Users/ana/notes/plan.md",
            "https://host/Users/ana/notes/plan.md",
            "/users/ana/notes/PLAN.MD",
            "/Users/ana/notes/plan",
            "plan.md",
        ] {
            assert!(!mentions(text, path), "{text}");
        }
        assert!(!mentions("anything", ""), "no path is named by nothing");
    }

    fn line(text: &str) -> String {
        format!("{}\n", serde_json::json!({"type": "user", "message": {"role": "user", "content": text}}))
    }

    #[test]
    fn a_line_of_a_transcript_names_a_path_in_any_string_it_holds_and_in_no_key() {
        let path = "/Users/ana/notes/plan.md";
        let nested = format!(
            "{}\n",
            serde_json::json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "Write", "input": {"file_path": path}}]}})
        );
        assert!(named_in(nested.as_bytes(), path), "a tool's input");
        assert!(named_in(line(&format!("done: {path}")).as_bytes(), path), "a message");
        // A key is no name, a number is none, and a path in a word of its own is another path.
        assert!(!named_in(format!("{}\n", serde_json::json!({path: 1})).as_bytes(), path));
        assert!(!named_in(line("no path here").as_bytes(), path));
        assert!(!named_in(line(&format!("{path}.bak")).as_bytes(), path));
        // A first line cut by the window's start is no line, and the lines after it are.
        assert!(named_in(format!("{{\"cut\": \"{path}\n{}", line(&format!("again {path}"))).as_bytes(), path));
        assert!(!named_in(format!("ana/notes/plan.md\"}}\n{}", line("nothing")).as_bytes(), path));
        // Names that a line escapes are found by the words, not the bytes.
        let odd = "/Users/ana/n\u{e9}\"otes/pl\\an.md";
        assert!(named_in(line(&format!("open {odd}")).as_bytes(), odd));
        assert!(!named_in(line("open /Users/ana/n\u{e9}otes/plan.md").as_bytes(), odd));
    }

    #[test]
    fn only_the_end_of_a_transcript_is_looked_through_and_a_file_that_is_not_there_names_nothing() {
        let dir = crate::testing::TempDir::new("named-window");
        let path = "/Users/ana/notes/old.md";
        let filler = line(&"x".repeat(1 << 20));
        let mut text = line(&format!("first {path}"));
        while (text.len() as u64) < NAMED_WINDOW + (1 << 21) {
            text.push_str(&filler);
        }
        std::fs::write(dir.path().join("long.jsonl"), &text).expect("a transcript");
        let mut file = std::fs::File::open(dir.path().join("long.jsonl")).expect("open");
        assert!(!named_in_file(&mut file, path), "named before the window");
        text.push_str(&line(&format!("last {path}")));
        std::fs::write(dir.path().join("long.jsonl"), &text).expect("a transcript");
        let mut file = std::fs::File::open(dir.path().join("long.jsonl")).expect("open");
        assert!(named_in_file(&mut file, path), "named inside the window");
        std::fs::write(dir.path().join("short.jsonl"), line(&format!("see {path}"))).expect("a transcript");
        assert!(named_in_file(&mut std::fs::File::open(dir.path().join("short.jsonl")).expect("open"), path));
        assert!(!named_in_file(&mut std::fs::File::open(dir.path().join("short.jsonl")).expect("open"), "/Users/ana/notes/new.md"));
        std::fs::write(dir.path().join("empty.jsonl"), "").expect("an empty file");
        assert!(!named_in_file(&mut std::fs::File::open(dir.path().join("empty.jsonl")).expect("open"), path));
    }
}
