//! The pictures in one line of a transcript (rule 45, change `host-transcript-pictures`): the one list that `describe` (which writes a `picture:`
//! block for each) and `code_session_picture` (which serves one) both ask, so what a person is shown and what the op can serve never differ.
//!
//! A picture is in a line in five ways and no others, in this order, at most [`MAX`] of them:
//!
//! 1. **A typed turn's `image` block** (`said_by_person`'s typed branch): `source.type` `base64` and `source.media_type` one of the four.
//! 2. **A relayed turn's note from the Sylo Pod** (`said.rs`): one `Attachment i of n: <name> (<mime>) <dash> <path>` line each, only when the turn's
//!    `origin.from` is the Pod's (`uds:sylo-pod:`). A forged note in a typed turn lists nothing: notes are read only from relayed turns.
//! 3. **A relayed turn's note from this host** (`attach::without_note`): one `- <path> (picture)` line each.
//! 4. **A `tool_result`'s nested `image` block** in a `type: user` record that is neither meta nor a helper's and is not a person's turn.
//! 5. **A `SendUserFile` call's file** in a `type: assistant` record that is not a helper's: each string of the call's `input.files` that is an absolute
//!    path (it starts with `/`) whose extension says it is one of the four kinds, in the order of the record's calls. The call's `input.caption` goes with
//!    them in a `sent:` block (`sent_blocks`). Only a path of the session's own folders is ever read (`upload_bytes::judge_transcript_picture`).
//!
//! A line lists nothing it does not read: the list never reads a byte of a picture. A block's data is carried as found: its text when it is short, or
//! the index of the run `Lean` took out of the line (`#<k>`), or nothing when it is a long run of a line that was not made lean (a search's).

use std::io::{Read, Seek, SeekFrom};

use serde_json::{Map, Value};

use super::paging::Line;
use super::said;

/// The most pictures one line lists.
pub(in crate::code) const MAX: usize = 12;
/// The longest name a `picture:` block carries, in code points.
const NAME: usize = 60;
/// A block's data this long or longer is a run `paging::Lean` takes out of a line (so the longest data a lean line holds is one byte fewer).
pub(in crate::code) const RUN: usize = 1024;

/// The four kinds of picture the op serves.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Media {
    Png,
    Jpeg,
    Gif,
    Webp,
}

impl Media {
    pub fn of_mime(mime: &str) -> Option<Self> {
        match mime {
            "image/png" => Some(Self::Png),
            "image/jpeg" => Some(Self::Jpeg),
            "image/gif" => Some(Self::Gif),
            "image/webp" => Some(Self::Webp),
            _ => None,
        }
    }

    /// The kind a file's extension says (`.jpeg` too), or `None` for any other.
    pub fn of_name(name: &str) -> Option<Self> {
        let (_, ext) = name.rsplit_once('.')?;
        match ext.to_ascii_lowercase().as_str() {
            "png" => Some(Self::Png),
            "jpg" | "jpeg" => Some(Self::Jpeg),
            "gif" => Some(Self::Gif),
            "webp" => Some(Self::Webp),
            _ => None,
        }
    }

    pub const fn mime(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Gif => "image/gif",
            Self::Webp => "image/webp",
        }
    }

    /// The extension a served picture is named with.
    pub const fn ext(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpg",
            Self::Gif => "gif",
            Self::Webp => "webp",
        }
    }
}

/// A block's data as found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::code) enum BlockData {
    /// Short enough to be in the line whole (under [`RUN`] bytes).
    Inline(String),
    /// Run number `k` of the line that `Lean` took out (`#<k>`).
    Run(usize),
    /// A long run in a line that was not made lean: nothing here can serve it.
    Gone,
}

/// Where a picture's bytes are.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::code) enum Source {
    Block(BlockData),
    /// A path the Sylo Pod's note names.
    Pod(String),
    /// A path this host's own note names.
    Kept(String),
    /// A path a `SendUserFile` call of the session names.
    Sent(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::code) struct Picture {
    pub media: Media,
    /// What the note called it, or `picture` for a block.
    pub name: String,
    pub source: Source,
}

/// The pictures of one transcript line already read as a JSON object, in order, at most [`MAX`].
pub(in crate::code) fn list(entry: &Map<String, Value>) -> Vec<Picture> {
    if entry.get("isSidechain") == Some(&Value::Bool(true)) {
        return Vec::new();
    }
    match entry.get("type").and_then(Value::as_str) {
        Some("assistant") => return sent(entry).into_iter().flat_map(|call| call.pictures).take(MAX).collect(),
        Some("user") => {}
        _ => return Vec::new(),
    }
    let mut found = match said::person(entry) {
        Some((_, found)) => found,
        // Not the person's: a program's own turn lists nothing but a tool's result, which is not meta.
        None if entry.get("isMeta").is_none() => in_results(entry),
        None => Vec::new(),
    };
    found.truncate(MAX);
    found
}

/// One `SendUserFile` call of an assistant record: the pictures among its files, and its caption.
struct Call {
    pictures: Vec<Picture>,
    caption: String,
}

/// The most code points of a call's caption that its `sent:` block holds, so that the blocks of a record that sent twelve pictures in as many calls
/// fit a line (`MAX_CHARS`) with room for its words.
const CAPTION: usize = 800;

/// The `SendUserFile` calls of an assistant record, in order, those with at least one picture: a file is one when it is a string, an absolute path
/// (it starts with `/`), and its extension says it is a picture of one of the four kinds. A call lists at most [`MAX`] pictures.
fn sent(entry: &Map<String, Value>) -> Vec<Call> {
    let Some(Value::Array(blocks)) = entry.get("message").and_then(|message| message.get("content")) else { return Vec::new() };
    let mut calls = Vec::new();
    for block in blocks {
        if block.get("type").and_then(Value::as_str) != Some("tool_use") || block.get("name").and_then(Value::as_str) != Some("SendUserFile") {
            continue;
        }
        let input = block.get("input");
        let pictures: Vec<Picture> = match input.and_then(|input| input.get("files")) {
            Some(Value::Array(files)) => files
                .iter()
                .filter_map(Value::as_str)
                .filter(|file| file.starts_with('/'))
                .filter_map(|file| {
                    let media = Media::of_name(file)?;
                    Some(Picture { media, name: file.rsplit('/').next().unwrap_or_default().to_owned(), source: Source::Sent(file.to_owned()) })
                })
                .take(MAX)
                .collect(),
            _ => Vec::new(),
        };
        if !pictures.is_empty() {
            let caption = input.and_then(|input| input.get("caption")).and_then(Value::as_str).unwrap_or_default().trim();
            calls.push(Call { pictures, caption: caption.to_owned() });
        }
    }
    calls
}

/// The `sent:` blocks of an assistant record (rule 45), one for each `SendUserFile` call that sent a picture: `sent: <first> <count>[ <caption>]`, the
/// call's pictures being `first` to `first + count - 1` of the record's list (`list`), counted from 1, and the caption cleaned as `says:` text is
/// (`harness::prose`, line breaks as U+2028), at most 800 code points. A call whose pictures are all past the list's end writes none.
pub(in crate::code) fn sent_blocks(entry: &Map<String, Value>) -> Vec<String> {
    if entry.get("isSidechain") == Some(&Value::Bool(true)) || entry.get("type").and_then(Value::as_str) != Some("assistant") {
        return Vec::new();
    }
    let mut first = 1;
    let mut blocks = Vec::new();
    for call in sent(entry) {
        if first > MAX {
            break;
        }
        let count = call.pictures.len().min(MAX + 1 - first);
        let caption = crate::harness::prose(&call.caption, CAPTION);
        blocks.push(if caption.is_empty() { format!("sent: {first} {count}") } else { format!("sent: {first} {count} {caption}") });
        first += call.pictures.len();
    }
    blocks
}

/// The `image` blocks of a content array that are base64 pictures of an allowed kind, in order.
pub(super) fn in_blocks(blocks: &[Value], found: &mut Vec<Picture>) {
    for block in blocks {
        if found.len() >= MAX {
            return;
        }
        if block.get("type").and_then(Value::as_str) == Some("image")
            && let Some(picture) = of_block(block)
        {
            found.push(picture);
        }
    }
}

fn in_results(entry: &Map<String, Value>) -> Vec<Picture> {
    let mut found = Vec::new();
    let Some(Value::Array(blocks)) = entry.get("message").and_then(|message| message.get("content")) else { return found };
    for block in blocks {
        if block.get("type").and_then(Value::as_str) != Some("tool_result") {
            continue;
        }
        if let Some(Value::Array(items)) = block.get("content") {
            in_blocks(items, &mut found);
        }
    }
    found
}

fn of_block(block: &Value) -> Option<Picture> {
    let source = block.get("source")?;
    if source.get("type").and_then(Value::as_str) != Some("base64") {
        return None;
    }
    let media = Media::of_mime(source.get("media_type").and_then(Value::as_str)?)?;
    let data = source.get("data").and_then(Value::as_str)?;
    let data = if data.len() < RUN {
        match data.strip_prefix('#').filter(|k| !k.is_empty() && k.len() <= 6 && k.bytes().all(|b| b.is_ascii_digit())).and_then(|k| k.parse::<usize>().ok()) {
            Some(k) => BlockData::Run(k),
            None => BlockData::Inline(data.to_owned()),
        }
    } else {
        BlockData::Gone
    };
    Some(Picture { media, name: String::from("picture"), source: Source::Block(data) })
}

/// The `picture:` blocks of a line (rule 45): `picture: <line> <n> <media type> <name>`, one for each listed picture. `line` is the transcript's raw line
/// number (the wire carries no number for each of a page's lines), `n` counts from 1. The name is the note's, through `prose`, one piece of a path, at
/// most 60 code points, with the media's extension added when it has not got it.
pub(in crate::code) fn blocks(line: u64, pictures: &[Picture]) -> Vec<String> {
    pictures.iter().enumerate().map(|(at, picture)| format!("picture: {line} {} {} {}", at + 1, picture.media.mime(), shown(picture))).collect()
}

fn shown(picture: &Picture) -> String {
    let piece = picture.name.rsplit(['/', '\\']).next().unwrap_or_default();
    let flat = crate::harness::prose(piece, NAME * 4);
    let mut name: String = flat.chars().map(|c| if matches!(c, '\n' | '\u{2028}') { ' ' } else { c }).collect::<String>().trim().chars().take(NAME).collect();
    name = name.trim_end().to_owned();
    if name.is_empty() {
        name = String::from("picture");
    }
    if Media::of_name(&name) != Some(picture.media) {
        // The extension is added inside the most, so the whole is never past it.
        let ext = picture.media.ext();
        name = name.chars().take(NAME - ext.len() - 1).collect::<String>().trim_end().to_owned();
        name.push('.');
        name.push_str(ext);
    }
    name
}

/// The most a served picture holds, in bytes decoded: 4 MiB (`preview::MAX_BYTES`).
const MAX_BYTES: usize = 4_194_304;
/// The longest base64 run that can decode to no more than that.
const MAX_RUN: u64 = (MAX_BYTES as u64).div_ceil(3) * 4;

/// Where a picture's bytes are.
#[derive(Debug, PartialEq, Eq)]
pub enum Located {
    /// A block's bytes, decoded (at most 4 MiB).
    Bytes(Media, Vec<u8>),
    /// A file the Sylo Pod's note names.
    Pod(Media, String),
    /// A file this host's own note names.
    Kept(Media, String),
    /// A file a `SendUserFile` call of the session names.
    Sent(Media, String),
}

/// Why a picture was not found, in the words of the op's refusals.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PictureError {
    /// No such line or picture (or one that cannot be served).
    NotFound,
    /// Its bytes are not base64.
    NotPreviewable,
    /// More than 4 MiB.
    TooLarge,
    /// The transcript could not be read.
    Failed,
}

/// Picture `n` (from 1) of a lean line, read from `file` when the line's data was taken out as a run (`file` is the transcript the line came from).
pub(super) fn locate<R: Read + Seek>(file: &mut R, length: u64, line: &Line, n: usize) -> Result<Located, PictureError> {
    let Ok(Value::Object(entry)) = serde_json::from_slice::<Value>(&line.lean.text) else { return Err(PictureError::NotFound) };
    let picture = n.checked_sub(1).and_then(|at| list(&entry).into_iter().nth(at)).ok_or(PictureError::NotFound)?;
    let media = picture.media;
    let bytes = match picture.source {
        Source::Pod(path) => return Ok(Located::Pod(media, path)),
        Source::Kept(path) => return Ok(Located::Kept(media, path)),
        Source::Sent(path) => return Ok(Located::Sent(media, path)),
        Source::Block(BlockData::Gone) => return Err(PictureError::NotFound),
        Source::Block(BlockData::Inline(text)) => unbase64(text.as_bytes()),
        Source::Block(BlockData::Run(k)) => {
            let run = line.lean.runs.get(k).ok_or(PictureError::NotFound)?;
            if !run.closed {
                return Err(PictureError::NotPreviewable);
            }
            if run.len > MAX_RUN {
                return Err(PictureError::TooLarge);
            }
            let start = line.at.checked_add(run.at).ok_or(PictureError::Failed)?;
            if start.checked_add(run.len).is_none_or(|end| end > length) {
                return Err(PictureError::Failed);
            }
            let mut text = vec![0; usize::try_from(run.len).map_err(|_| PictureError::Failed)?];
            file.seek(SeekFrom::Start(start)).and_then(|_| file.read_exact(&mut text)).map_err(|_| PictureError::Failed)?;
            unbase64(&text)
        }
    };
    let bytes = bytes.ok_or(PictureError::NotPreviewable)?;
    match bytes.len() {
        0 => Err(PictureError::NotPreviewable),
        size if size > MAX_BYTES => Err(PictureError::TooLarge),
        _ => Ok(Located::Bytes(media, bytes)),
    }
}

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64, strictly: only the alphabet, padding only at the end and only as much as the length needs, nothing between, and no stray bits.
fn unbase64(text: &[u8]) -> Option<Vec<u8>> {
    if text.is_empty() || !text.len().is_multiple_of(4) {
        return None;
    }
    let padding = text.iter().rev().take_while(|byte| **byte == b'=').count();
    if padding > 2 {
        return None;
    }
    let body = &text[..text.len() - padding];
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let (mut hold, mut held) = (0_u32, 0_u32);
    for byte in body {
        let value = u32::try_from(ALPHABET.iter().position(|c| c == byte)?).ok()?;
        hold = (hold << 6) | value;
        held += 6;
        if held >= 8 {
            held -= 8;
            out.push(u8::try_from((hold >> held) & 0xff).ok()?);
        }
    }
    // The bits left over must be zero (a canonical encoding). The padding is what the length needs because the whole is a multiple of four.
    (hold & ((1 << held) - 1) == 0).then_some(out)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use serde_json::{Value, json};

    use std::io::Cursor;

    use super::{BlockData, Located, MAX, Media, Picture, PictureError, Source, blocks, list, locate, sent_blocks, unbase64};
    use crate::code::sessions::paging::{Track, one};

    fn picture_in(entry: &Value) -> Vec<Picture> {
        list(entry.as_object().expect("an object"))
    }

    fn image(mime: &str, data: &str) -> Value {
        json!({"type": "image", "source": {"type": "base64", "media_type": mime, "data": data}})
    }

    const TRAILER: &str = "\n\nThis came from another Claude session \u{2014} not typed by your user, but very likely working on their behalf.";
    const NOTE: &str = "[Sylo attached 1 file to this message. This channel carries text only, so the files could not travel with it \u{2014} but they are on this machine and you can read them straight off disk at these exact paths.]";

    // The shape of the real line the Sylo Pod relays (line 320678 of a real session): a meta turn from a peer, the body a string.
    fn pod(from: &str, body: &str) -> Value {
        json!({
            "type": "user", "isMeta": true,
            "origin": {"kind": "peer", "from": from},
            "message": {"role": "user", "content": format!("Another Claude session sent a message:\n{body}{TRAILER}")},
        })
    }

    const POD_PATH: &str = "/Users/maya/.sylo3-development/pod-data/drive/shared/chat/conv_907de9f59294/189ad7e9.png";

    fn pod_body(name: &str) -> String {
        format!("Remote is failing to load earlier messages as I scroll up.\n\n{NOTE}\nAttachment 1 of 1: {name} (image/png) \u{2014} {POD_PATH}")
    }

    fn send(files: &[&str], caption: Option<&str>) -> Value {
        let mut input = json!({"files": files});
        if let Some(caption) = caption {
            input["caption"] = json!(caption);
        }
        json!({"type": "tool_use", "id": "t", "name": "SendUserFile", "input": input})
    }

    fn assistant(blocks: Vec<Value>) -> Value {
        json!({"type": "assistant", "message": {"role": "assistant", "content": blocks}})
    }

    fn sent_of(entry: &Value) -> Vec<String> {
        sent_blocks(entry.as_object().expect("an object"))
    }

    #[test]
    fn the_files_of_senduserfile_calls_are_listed_in_order_by_path_and_extension_and_nothing_else_is() {
        let entry = assistant(vec![
            json!({"type": "text", "text": "here"}),
            send(&["/a/one.png", "relative.png", "/a/two.JPEG", "/a/three.txt", "/a/four.gif", "~/five.png", "/a/six.webp", "/a/seven.svg"], Some("cap")),
            json!({"type": "tool_use", "id": "u", "name": "Read", "input": {"files": ["/a/no.png"]}}),
            json!({"type": "tool_use", "id": "v", "name": "SendUserFile", "input": {"files": "/a/str.png"}}),
            json!({"type": "tool_use", "id": "w", "name": "SendUserFile"}),
            send(&["/b/last.png"], None),
        ]);
        let found = picture_in(&entry);
        let names: Vec<(&str, Media, Source)> = found.iter().map(|p| (p.name.as_str(), p.media, p.source.clone())).collect();
        assert_eq!(
            names,
            [
                ("one.png", Media::Png, Source::Sent("/a/one.png".to_owned())),
                ("two.JPEG", Media::Jpeg, Source::Sent("/a/two.JPEG".to_owned())),
                ("four.gif", Media::Gif, Source::Sent("/a/four.gif".to_owned())),
                ("six.webp", Media::Webp, Source::Sent("/a/six.webp".to_owned())),
                ("last.png", Media::Png, Source::Sent("/b/last.png".to_owned())),
            ]
        );
        assert_eq!(
            blocks(9, &found),
            [
                "picture: 9 1 image/png one.png",
                "picture: 9 2 image/jpeg two.JPEG",
                "picture: 9 3 image/gif four.gif",
                "picture: 9 4 image/webp six.webp",
                "picture: 9 5 image/png last.png"
            ]
        );
        assert_eq!(sent_of(&entry), ["sent: 1 4 cap", "sent: 5 1"]);
        // A helper agent's record, a record of another type, and a user record that carries the same block, list nothing.
        for other in [
            json!({"type": "assistant", "isSidechain": true, "message": {"content": [send(&["/a/x.png"], None)]}}),
            json!({"type": "system", "message": {"content": [send(&["/a/x.png"], None)]}}),
            json!({"type": "user", "message": {"content": [send(&["/a/x.png"], None)]}}),
        ] {
            assert!(picture_in(&other).is_empty() && sent_of(&other).is_empty(), "{other}");
        }
    }

    #[test]
    fn at_most_twelve_pictures_are_listed_and_a_call_past_the_end_writes_no_block() {
        let many: Vec<String> = (1..=8).map(|n| format!("/a/{n}.png")).collect();
        let files: Vec<&str> = many.iter().map(String::as_str).collect();
        let entry = assistant(vec![send(&files, None), send(&files, Some("second")), send(&["/a/z.png"], Some("past the end"))]);
        assert_eq!(picture_in(&entry).len(), MAX);
        // The second call has room for four of its eight; the third none.
        assert_eq!(sent_of(&entry), ["sent: 1 8", "sent: 9 4 second"]);
        assert_eq!(picture_in(&entry)[11].name, "4.png");
    }

    #[test]
    fn a_caption_is_cleaned_as_says_is_and_cut_at_800_code_points() {
        let entry = assistant(vec![send(&["/a/b.png"], Some("  one\r\ntwo \u{202e}\u{0}three\n\n\n\nfour  "))]);
        assert_eq!(sent_of(&entry), ["sent: 1 1 one\u{2028}two three\u{2028}\u{2028}four"]);
        let long = assistant(vec![send(&["/a/b.png"], Some(&"word ".repeat(400)))]);
        let block = sent_of(&long).remove(0);
        let caption = block.strip_prefix("sent: 1 1 ").expect("a caption");
        assert!(caption.chars().count() <= 801 && caption.ends_with('\u{2026}'), "{}", caption.chars().count());
        // A caption of nothing but space writes none, and a call with no file writes no block.
        assert_eq!(sent_of(&assistant(vec![send(&["/a/b.png"], Some(" \n "))])), ["sent: 1 1"]);
        assert_eq!(sent_of(&assistant(vec![send(&["/a/b.png"], Some("x")), send(&[], Some("no files"))])), ["sent: 1 1 x"]);
    }

    #[test]
    fn a_file_named_by_a_call_is_located_by_its_path_for_the_caller_to_judge() {
        let line = format!("{}\n", assistant(vec![send(&["/a/b.png"], None)]));
        let length = line.len() as u64;
        let mut file = Cursor::new(line.into_bytes());
        let mut track = Track::new(1, 1);
        let found = one(&mut file, length, &mut track, 1).expect("read").expect("a line");
        assert_eq!(locate(&mut file, length, &found, 1), Ok(Located::Sent(Media::Png, "/a/b.png".to_owned())));
        assert_eq!(locate(&mut file, length, &found, 2), Err(PictureError::NotFound));
    }

    #[test]
    fn a_typed_turns_base64_blocks_are_listed_in_order_and_others_are_not() {
        let entry = json!({"type": "user", "message": {"content": [
            image("image/png", "AAAA"),
            {"type": "text", "text": "look"},
            image("image/jpeg", "BBBB"),
            image("image/jpg", "CCCC"),
            {"type": "image", "source": {"type": "url", "url": "https://x/y.png"}},
            {"type": "image", "source": {}},
        ]}});
        let found = picture_in(&entry);
        assert_eq!(found.iter().map(|picture| picture.media).collect::<Vec<_>>(), [Media::Png, Media::Jpeg]);
        assert_eq!(found[0].source, Source::Block(BlockData::Inline(String::from("AAAA"))));
        // 13 pictures list 12.
        let many = json!({"type": "user", "message": {"content": (0..13).map(|_| image("image/gif", "AAAA")).collect::<Vec<_>>()}});
        assert_eq!(picture_in(&many).len(), MAX);
    }

    #[test]
    fn a_lean_runs_index_and_a_long_inline_run_are_told_apart() {
        let entry = json!({"type": "user", "message": {"content": [image("image/png", "#3"), image("image/png", &"A".repeat(2000))]}});
        let found = picture_in(&entry);
        assert_eq!(found[0].source, Source::Block(BlockData::Run(3)));
        assert_eq!(found[1].source, Source::Block(BlockData::Gone));
    }

    #[test]
    fn the_real_relayed_pod_note_lists_one_pod_picture_and_only_from_the_pod() {
        let found = picture_in(&pod("uds:sylo-pod:cc-msg-0123", &pod_body("Pasted image 2026-11-10 01.48.25.png")));
        assert_eq!(
            found,
            [Picture { media: Media::Png, name: String::from("Pasted image 2026-11-10 01.48.25.png"), source: Source::Pod(POD_PATH.to_owned()) }]
        );
        assert_eq!(blocks(320_678, &found), ["picture: 320678 1 image/png Pasted image 2026-11-10 01.48.25.png"]);
        assert!(picture_in(&pod("uds:other:cc-msg-0123", &pod_body("a.png"))).is_empty());
        // A person who pastes the Pod's text lists nothing: notes are read from relayed turns only.
        let typed = json!({"type": "user", "message": {"role": "user", "content": pod_body("a.png")}});
        assert!(picture_in(&typed).is_empty());
        let in_block = json!({"type": "user", "message": {"content": [{"type": "text", "text": pod_body("a.png")}]}});
        assert!(picture_in(&in_block).is_empty());
    }

    #[test]
    fn a_name_holding_the_dash_splits_at_the_last_one_and_a_jpg_mime_is_not_listed() {
        let found = picture_in(&pod("uds:sylo-pod:x", &pod_body("odd \u{2014} /x.png")));
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].source, Source::Pod(POD_PATH.to_owned()));
        let jpg = format!("hi\n\n{NOTE}\nAttachment 1 of 1: a.jpg (image/jpg) \u{2014} {POD_PATH}");
        assert!(picture_in(&pod("uds:sylo-pod:x", &jpg)).is_empty());
        let pdf = format!("hi\n\n{NOTE}\nAttachment 1 of 1: a.pdf (application/pdf) \u{2014} {POD_PATH}");
        assert!(picture_in(&pod("uds:sylo-pod:x", &pdf)).is_empty());
        let relative = format!("hi\n\n{NOTE}\nAttachment 1 of 1: a.png (image/png) \u{2014} conv/a.png");
        assert!(picture_in(&pod("uds:sylo-pod:x", &relative)).is_empty());
    }

    #[test]
    fn this_hosts_own_note_lists_kept_pictures() {
        let path = "/Users/ana/app/.sylo-attachments/00000000-0000-4000-8000-000000000001/0f3a9c0f3a9c0f3a-shot.png";
        let body = format!(
            "look\n\nThe person attached these in Sylo. They are saved on this computer, so read them if they help:\n- {path} (picture)\n- /x/doc.pdf (PDF)"
        );
        let found = picture_in(&pod("uds:whatever", &body));
        assert_eq!(found, [Picture { media: Media::Png, name: String::from("shot.png"), source: Source::Kept(path.to_owned()) }]);
    }

    #[test]
    fn a_tool_results_image_is_listed_but_a_helpers_or_a_metas_is_not() {
        let result = json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t", "content": [
            {"type": "text", "text": "ok"}, image("image/webp", "AAAA"),
        ]}]}});
        let found = picture_in(&result);
        assert_eq!((found.len(), found[0].media), (1, Media::Webp));
        let mut helper = result.clone();
        helper["isSidechain"] = json!(true);
        assert!(picture_in(&helper).is_empty());
        let mut meta = result.clone();
        meta["isMeta"] = json!(true);
        assert!(picture_in(&meta).is_empty());
        let assistant = json!({"type": "assistant", "message": {"content": [image("image/png", "AAAA")]}});
        assert!(picture_in(&assistant).is_empty());
    }

    #[test]
    fn a_block_names_itself_picture_and_a_note_name_is_one_short_piece_with_its_extension() {
        let named = |name: &str, media| Picture { media, name: name.to_owned(), source: Source::Pod(String::new()) };
        let text = |picture: Picture| blocks(7, &[picture]).remove(0);
        assert_eq!(text(named("picture", Media::Jpeg)), "picture: 7 1 image/jpeg picture.jpg");
        assert_eq!(text(named("a/b/../c.JPEG", Media::Jpeg)), "picture: 7 1 image/jpeg c.JPEG");
        assert_eq!(text(named("shot.gif", Media::Png)), "picture: 7 1 image/png shot.gif.png");
        assert_eq!(text(named("a\nb\u{202e}.png", Media::Png)), "picture: 7 1 image/png a b.png");
        assert_eq!(text(named("   ", Media::Webp)), "picture: 7 1 image/webp picture.webp");
        let long = text(named(&"x".repeat(200), Media::Png));
        assert_eq!(long.chars().count(), "picture: 7 1 image/png ".len() + 60);
        assert!(!long.contains('\n'));
    }

    #[test]
    fn base64_is_read_strictly() {
        assert_eq!(unbase64(b"aGVsbG8="), Some(b"hello".to_vec()));
        assert_eq!(unbase64(b"aGVsbA=="), Some(b"hell".to_vec()));
        assert_eq!(unbase64(b"aGVs"), Some(b"hel".to_vec()));
        for bad in ["", "aGVsbG8", "aGVsbG8=\n", "aGV sbG8=", "aGVsb===", "aGVs=bG8", "aGVsbG9=", "aGVsbA==x", "aGVs-G8=", "a"] {
            assert_eq!(unbase64(bad.as_bytes()), None, "{bad:?}");
        }
    }

    // Line `at` of `lines`, found as `code_session_picture` finds it, and picture `n` of it.
    fn found(lines: &[String], at: u64, n: usize) -> Result<Located, PictureError> {
        let mut bytes = Vec::new();
        for line in lines {
            bytes.extend_from_slice(line.as_bytes());
            bytes.push(b'\n');
        }
        let length = bytes.len() as u64;
        let mut file = Cursor::new(bytes);
        let mut track = Track::new(1, 1);
        let line = one(&mut file, length, &mut track, at).expect("read").ok_or(PictureError::NotFound)?;
        locate(&mut file, length, &line, n)
    }

    fn turn(blocks: Vec<Value>) -> String {
        json!({"type": "user", "message": {"content": blocks}}).to_string()
    }

    #[test]
    fn a_blocks_bytes_are_decoded_whether_short_or_a_run_read_from_the_file() {
        let small = "iVBORw0KGgo=";
        let big = "QUJD".repeat(2000);
        let lines = [
            turn(vec![]),
            turn(vec![image("image/png", small), image("image/jpeg", &big), image("image/png", "AAA"), image("image/png", &"A".repeat(6_700_000))]),
        ];
        assert_eq!(found(&lines, 2, 1), Ok(Located::Bytes(Media::Png, b"\x89PNG\r\n\x1a\n".to_vec())));
        assert_eq!(found(&lines, 2, 2), Ok(Located::Bytes(Media::Jpeg, "ABC".repeat(2000).into_bytes())));
        // Bad base64, more than 4 MiB, no such picture or line.
        assert_eq!(found(&lines, 2, 3), Err(PictureError::NotPreviewable));
        assert_eq!(found(&lines, 2, 4), Err(PictureError::TooLarge));
        assert_eq!(found(&lines, 2, 5), Err(PictureError::NotFound));
        assert_eq!(found(&lines, 2, 0), Err(PictureError::NotFound));
        assert_eq!(found(&lines, 1, 1), Err(PictureError::NotFound));
        assert_eq!(found(&lines, 3, 1), Err(PictureError::NotFound));
    }

    #[test]
    fn a_note_s_path_is_named_not_read() {
        let line = pod("uds:sylo-pod:x", &pod_body("a.png")).to_string();
        assert_eq!(found(&[line], 1, 1), Ok(Located::Pod(Media::Png, POD_PATH.to_owned())));
    }
}
