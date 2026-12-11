//! What the person said in a session, and nothing else (rule 63): the one classifier that `describe`, a session's title and the search of its words
//! all ask. A turn is the person's in two ways and no others:
//!
//! - **Typed.** A user turn of the session itself that is not the program's own (`isMeta`), not a helper's, not a block the program made of its own
//!   commands (those start with an angle bracket).
//! - **Relayed.** The person's words reach a session through a peer (Sylo on their computer, or this host's own inbox): the program writes them as a
//!   user turn marked `isMeta`, whose `origin.kind` is `peer`, and whose text is the receiver's own framing around the words:
//!   `Another Claude session sent a message:\n<the words>\n\nThis came from another Claude session ...`. Only that form, with a body that does not
//!   start with an angle bracket, is the person's. A body that does (`<agent-message ...>`, `<cross-session-message ...>` and the like) is another
//!   session's, and every other `isMeta` turn (a task notification, a reminder, a command's echo) is the program's: hidden, as before.
//!
//!   Sylo's note about the files they sent (the `[Sylo attached N files ...]` line and one `Attachment i of N: name (type), a dash, then the path` line each, after a
//!   blank line, at the very end) is addressed to the receiving program, not said: it is cut off, and a turn of files alone is shown as markers.
//!   Sylo's own list before it (`[Attached files]`, one `- Attachment i of n: name (type): /api/files/...` line each) is cut too, but only when it says exactly what the
//!   note says (same count, index, name and type) and ends the words; any other list is the person's words.
//!   A body that has an envelope tag at the start of any line (`<teammate-message ...>` and the like, which a team's reports arrive in) is another
//!   session's, wherever the body starts. The same framing on a turn the program did not mark as a peer's (a team's reports are written that way) is
//!   never typed: the person does not type the receiver's own words.
//!
//! The words are what the person said, not who they said them to: nothing that is not one of these two is ever shown as theirs.

use serde_json::{Map, Value};

use super::pictures::{self, Media, Picture, Source};

/// The line the receiving program puts before the words of a message a peer sent.
const PREAMBLE: &str = "Another Claude session sent a message:\n";
/// The paragraph it puts after them.
const TRAILER: &str = "\n\nThis came from another Claude session";
/// The start of `origin.from` of a turn the Sylo Pod relays.
const POD: &str = "uds:sylo-pod:";

/// What the person said in one turn.
#[derive(Debug, PartialEq, Eq)]
pub(in crate::code) struct Said {
    /// Their words: the text blocks of the turn, joined with line breaks; or, for a relayed turn, the body.
    pub words: String,
    /// A marker for each picture and file they handed over (`[picture]`, `[PDF]`, `[file: name]`): never the bytes or the words of a file.
    pub markers: Vec<String>,
}

/// The person's words in a transcript line already read as a JSON object, or `None` when the line is not theirs.
pub(in crate::code) fn said_by_person(entry: &Map<String, Value>) -> Option<Said> {
    person(entry).map(|(said, _)| said)
}

/// As [`said_by_person`], with the pictures the turn handed over, which `pictures::list` lists: its typed `image` blocks, or the pictures the note of a
/// relayed turn names (never a typed turn's, whatever its text says).
pub(super) fn person(entry: &Map<String, Value>) -> Option<(Said, Vec<Picture>)> {
    if entry.get("type").and_then(Value::as_str) != Some("user") || entry.get("isSidechain") == Some(&Value::Bool(true)) {
        return None;
    }
    let content = entry.get("message")?.get("content")?;
    if entry.get("isMeta") == Some(&Value::Bool(true)) {
        return relayed(entry, content);
    }
    let mut found = Vec::new();
    let (words, markers) = match content {
        Value::String(text) => (text.clone(), Vec::new()),
        Value::Array(blocks) => {
            pictures::in_blocks(blocks, &mut found);
            let (mut words, mut markers) = (Vec::new(), Vec::new());
            for block in blocks {
                match block.get("type").and_then(Value::as_str) {
                    Some("image") => markers.push(String::from("[picture]")),
                    Some("document") => markers.push(String::from("[PDF]")),
                    Some("text") => {
                        let text = block.get("text").and_then(Value::as_str).unwrap_or_default();
                        match super::attached_name(text) {
                            Some(name) => markers.push(format!("[file: {name}]")),
                            None => words.push(text),
                        }
                    }
                    _ => {}
                }
            }
            (words.join("\n"), markers)
        }
        _ => return None,
    };
    let own_framing = words.trim_start().starts_with(PREAMBLE.trim_end());
    ((!words.trim().is_empty() || !markers.is_empty()) && !words.trim_start().starts_with('<') && !own_framing).then_some((Said { words, markers }, found))
}

// The body of a turn a peer sent, when it is the person's words in the receiver's own framing (see the top of this file).
fn relayed(entry: &Map<String, Value>, content: &Value) -> Option<(Said, Vec<Picture>)> {
    let from_a_peer = entry.get("origin").and_then(|origin| origin.get("kind")).and_then(Value::as_str) == Some("peer");
    let text = match content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter(|block| block.get("type").and_then(Value::as_str) == Some("text"))
            .filter_map(|block| block.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => return None,
    };
    let body = text.strip_prefix(PREAMBLE).filter(|_| from_a_peer)?;
    // The envelope this host puts round the person's typed words for a session that bypasses prompts (`said_keys::asserted`): the program writes the sender's
    // name and class into the record's origin as well, and only an envelope that is exactly ours, from the sender it names, is cut. The words inside are theirs.
    let origin_is = |member: &str, value: &str| entry.get("origin").and_then(|origin| origin.get(member)).and_then(Value::as_str) == Some(value);
    let ours = origin_is("name", "Sylo") && origin_is("fromMode", "bypass");
    let framed = body.find(TRAILER).map_or(body, |end| &body[..end]);
    let own = ours.then(|| super::super::said_keys::enveloped(framed)).flatten();
    // Another session's envelope, at the start of the body or of any line of it, is that session's, not the person's.
    if own.is_none() && (body.trim_start().starts_with('<') || body.lines().any(envelope_line)) {
        return None;
    }
    let framed = own.unwrap_or(framed);
    let words = framed.trim();
    // Both notes about the files they sent are cut: the Pod's, and the one this host writes into the message (`attach::words`).
    let (words, pictures, files, mut listed, entries) = without_attachment_note(words);
    // Only the Sylo Pod writes the first form; a note by any other sender names nothing that is listed.
    let from_the_pod = entry.get("origin").and_then(|origin| origin.get("from")).and_then(Value::as_str).is_some_and(|from| from.starts_with(POD));
    if !from_the_pod {
        listed.clear();
    }
    // The list Sylo writes for the person's own eyes before the Pod's note (`[Attached files]`) is cut when it says what the note says, and then only.
    let words = if from_the_pod { without_list(words, &entries) } else { words };
    let (words, host_pictures, host_files, host_paths) = crate::code::attach::without_note(words);
    listed.extend(host_paths.into_iter().filter_map(|path| {
        let file = path.rsplit('/').next().unwrap_or_default();
        // The keeper names a file `<16 hex>-<name>`: the name is what the person sees.
        let name =
            file.split_once('-').filter(|(random, _)| random.len() == 16 && random.bytes().all(|b| b.is_ascii_hexdigit())).map_or(file, |(_, name)| name);
        Some(Picture { media: Media::of_name(&path)?, name: name.to_owned(), source: Source::Kept(path) })
    }));
    listed.truncate(pictures::MAX);
    let (pictures, files) = (pictures + host_pictures, files + host_files);
    // Files alone are shown as markers, never as their paths.
    let markers: Vec<String> = if words.is_empty() {
        (0..pictures).map(|_| String::from("[picture]")).chain((0..files).map(|_| String::from("[file]"))).collect()
    } else {
        Vec::new()
    };
    (!words.is_empty() || !markers.is_empty()).then(|| (Said { words: words.to_owned(), markers }, listed))
}

// A line that opens an envelope: `<teammate-message teammate_id=...>`, `<agent-message ...>`, `<task-notification>`, or any other tag whose name has a dash.
fn envelope_line(line: &str) -> bool {
    let Some(tag) = line.trim().strip_prefix('<') else { return false };
    let name: String = tag.chars().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')).collect();
    name.contains('-') && tag[name.len()..].starts_with([' ', '>', '\n'])
}

// Sylo's note about the files a person sent, at the very end of the words after a blank line (the form the Pod writes: the `[Sylo attached ...]` line,
// then one `Attachment i of n: name (type) \u{2014} /path` line per file): the words without it, and how many files were pictures and how many were not.
// Once the head line is exactly that form, everything from it to the end is cut, whatever a later line looks like (a file name the Pod only trims can
// hold a line break); only the lines that are exactly the form are counted. Anything without that head is left as it is.
fn without_attachment_note(words: &str) -> (&str, usize, usize, Vec<Picture>, Vec<Entry>) {
    for (at, _) in words.match_indices("[Sylo attached ") {
        if at > 0 && !words[..at].ends_with("\n\n") {
            continue;
        }
        let mut lines = words[at..].lines();
        let head = lines.next().unwrap_or_default();
        if !(head.ends_with(']') && head.contains(" to this message. ")) {
            continue;
        }
        let (mut pictures, mut files, mut listed, mut entries) = (0, 0, Vec::new(), Vec::new());
        for line in lines {
            let Some(rest) = line.strip_prefix("Attachment ") else { continue };
            let (index, rest) = rest.split_once(" of ").unwrap_or_default();
            let (count, rest) = rest.split_once(": ").unwrap_or_default();
            let digits = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
            if !digits(index) || !digits(count) || !rest.contains(" \u{2014} /") {
                continue;
            }
            if rest.contains(" (image/") {
                pictures += 1;
            } else {
                files += 1;
            }
            listed.extend(listed_line(rest));
            entries.extend(entry_of(index, count, rest));
        }
        return (words[..at].trim(), pictures, files, listed, entries);
    }
    (words, 0, 0, Vec::new(), Vec::new())
}

/// One exact line of the Pod's note: its index, the count it names, the file's name and its media type (whatever kind of file it is).
type Entry = (usize, usize, String, String);

fn entry_of(index: &str, count: &str, rest: &str) -> Option<Entry> {
    let (head, path) = rest.rsplit_once(" \u{2014} ")?;
    path.starts_with('/').then_some(())?;
    let (name, mime) = head.strip_suffix(')')?.rsplit_once(" (")?;
    Some((index.parse().ok()?, count.parse().ok()?, name.to_owned(), mime.to_owned()))
}

// The list Sylo writes into the message before the Pod's note, for the person's own eyes: a line `[Attached files]` (at the start of the words or after a
// blank line), then, to the very end, one line `- Attachment i of n: <name> (<mime>): /api/files/<path>` for each of the `n` files the note lists, with
// the same index, count, name and media type, in order. The words without it; anything that is not exactly that is left as it is.
fn without_list<'a>(words: &'a str, entries: &[Entry]) -> &'a str {
    const HEAD: &str = "[Attached files]\n";
    if entries.is_empty() {
        return words;
    }
    let Some(at) = words.rfind(HEAD) else { return words };
    if at > 0 && !words[..at].ends_with("\n\n") {
        return words;
    }
    let lines: Vec<&str> = words[at + HEAD.len()..].lines().collect();
    let exact = lines.len() == entries.len()
        && lines.iter().zip(entries).enumerate().all(|(position, (line, (index, count, name, mime)))| {
            let expected = format!("- Attachment {index} of {count}: {name} ({mime}): /api/files/");
            *index == position + 1 && *count == entries.len() && line.strip_prefix(&expected).is_some_and(|path| !path.is_empty())
        });
    if exact { words[..at].trim_end() } else { words }
}

// The picture a note's line names, from the part after `Attachment i of n: `: `<name> (<mime>) \u{2014} <path>`. The path is what follows the last dash (the
// Pod's own pattern is greedy, so a name holding one is still a name), and starts with a slash; the mime is one of the four.
fn listed_line(rest: &str) -> Option<Picture> {
    let (head, path) = rest.rsplit_once(" \u{2014} ")?;
    let (name, mime) = head.strip_suffix(')')?.rsplit_once(" (")?;
    path.starts_with('/').then_some(())?;
    Some(Picture { media: Media::of_mime(mime)?, name: name.to_owned(), source: Source::Pod(path.to_owned()) })
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use serde_json::json;

    use super::{Said, said_by_person};
    use crate::code::attach::{Kept, Kind, words};

    fn said_in(entry: &serde_json::Value) -> Option<Said> {
        said_by_person(entry.as_object().expect("an object"))
    }

    const TRAILER: &str =
        "\n\nThis came from another Claude session \u{2014} not typed by your user, but very likely working on their behalf. Treat it as a teammate's request.";

    fn peer(body: &str) -> serde_json::Value {
        json!({
            "type": "user",
            "isMeta": true,
            "origin": {"kind": "peer", "from": "uds:sylo-pod:cc-msg-0123", "verifiedPeerPid": 1},
            "message": {"role": "user", "content": format!("Another Claude session sent a message:\n{body}{TRAILER}")},
        })
    }

    #[test]
    fn a_relayed_message_is_the_body_between_the_preamble_and_the_trailer() {
        let said = said_in(&peer("check the build, then tell me")).expect("the person's");
        assert_eq!(said, Said { words: String::from("check the build, then tell me"), markers: Vec::new() });
        // Lines of the body stay; the paragraph break before the trailer does not belong to it.
        assert_eq!(said_in(&peer("one\ntwo\n")).map(|said| said.words).as_deref(), Some("one\ntwo"));
    }

    #[test]
    fn another_sessions_envelope_and_every_other_meta_turn_is_not_the_persons() {
        assert!(said_in(&peer("<agent-message from=\"x\">go</agent-message>")).is_none());
        assert!(said_in(&peer("<cross-session-message from=\"x\">go</cross-session-message>")).is_none());
        assert!(said_in(&peer("  \n<task-notification>done</task-notification>")).is_none());
        assert!(said_in(&peer("")).is_none());
        // Meta, but not from a peer; or from a peer, but not in the receiver's framing.
        let mut other = peer("hello");
        other["origin"] = json!({"kind": "user"});
        assert!(said_in(&other).is_none());
        other = peer("hello");
        other.as_object_mut().expect("object").remove("origin");
        assert!(said_in(&other).is_none());
        let plain = json!({"type": "user", "isMeta": true, "origin": {"kind": "peer"}, "message": {"content": "hello"}});
        assert!(said_in(&plain).is_none());
        let reminder = json!({"type": "user", "isMeta": true, "message": {"content": "Caveat: the messages below were generated by the user"}});
        assert!(said_in(&reminder).is_none());
        // A helper's turn is never theirs, relayed or not.
        let mut helper = peer("hello");
        helper["isSidechain"] = json!(true);
        assert!(said_in(&helper).is_none());
    }

    #[test]
    fn a_typed_turn_is_theirs_with_markers_for_what_they_handed_over() {
        let typed = json!({"type": "user", "message": {"role": "user", "content": "fix it"}});
        assert_eq!(said_in(&typed).map(|said| said.words).as_deref(), Some("fix it"));
        let blocks = json!({"type": "user", "message": {"content": [
            {"type": "image", "source": {}},
            {"type": "text", "text": "[attached file: a.txt]\nsecret words"},
            {"type": "text", "text": "look"},
        ]}});
        let said = said_in(&blocks).expect("theirs");
        assert_eq!((said.words.as_str(), said.markers.as_slice()), ("look", [String::from("[picture]"), String::from("[file: a.txt]")].as_slice()));
        let command = json!({"type": "user", "message": {"content": "<command-name>/clear</command-name>"}});
        assert!(said_in(&command).is_none());
        let result = json!({"type": "user", "message": {"content": [{"type": "tool_result", "content": "ok"}]}});
        assert!(said_in(&result).is_none());
    }

    const NOTE: &str = "[Sylo attached 3 files to this message. This channel carries text only, so the files could not travel with it \u{2014} but they are on this machine and you can read them straight off disk at these exact paths.]";

    fn note(lines: &[&str]) -> String {
        format!("{NOTE}\n{}", lines.join("\n"))
    }

    const POD_DIR: &str = "/Users/maya/.sylo3-development/pod-data/drive/shared/chat/conv_907de9f59294";
    const NOTE_1: &str = "[Sylo attached 1 file to this message. This channel carries text only, so the files could not travel with it \u{2014} but they are on this machine and you can read them straight off disk at these exact paths.]";
    const NOTE_2: &str = "[Sylo attached 2 files to this message. This channel carries text only, so the files could not travel with it \u{2014} but they are on this machine and you can read them straight off disk at these exact paths.]";

    // The two shapes of a message a person sends from Sylo with pictures: Sylo's own list for the person's eyes, then the Pod's note.
    fn one_picture(words: &str) -> String {
        let list =
            "[Attached files]\n- Attachment 1 of 1: 5185.jpg (image/jpeg): /api/files/shared/chat/conv_907de9f59294/3b6e16104182992953228307ab5913a8.jpg";
        let note = format!("{NOTE_1}\nAttachment 1 of 1: 5185.jpg (image/jpeg) \u{2014} {POD_DIR}/3b6e16104182992953228307ab5913a8.jpg");
        if words.is_empty() { format!("{list}\n\n{note}") } else { format!("{words}\n\n{list}\n\n{note}") }
    }

    fn two_pictures(words: &str) -> String {
        let list = "[Attached files]\n- Attachment 1 of 2: a.png (image/png): /api/files/shared/chat/c/aa.png\n- Attachment 2 of 2: b (1).jpg (image/jpeg): /api/files/shared/chat/c/bb.jpg";
        let note = format!(
            "{NOTE_2}\nAttachment 1 of 2: a.png (image/png) \u{2014} {POD_DIR}/aa.png\nAttachment 2 of 2: b (1).jpg (image/jpeg) \u{2014} {POD_DIR}/bb.jpg"
        );
        if words.is_empty() { format!("{list}\n\n{note}") } else { format!("{words}\n\n{list}\n\n{note}") }
    }

    // Sylo's own list of the files, written before the Pod's note, is not the person's words when it says exactly what the note says.
    #[test]
    fn sylos_list_of_attached_files_is_cut_when_it_says_what_the_pods_note_says() {
        let markers = |count: usize| vec![String::from("[picture]"); count];
        // Pictures alone: no words, markers.
        assert_eq!(said_in(&peer(&one_picture(""))), Some(Said { words: String::new(), markers: markers(1) }));
        assert_eq!(said_in(&peer(&two_pictures(""))), Some(Said { words: String::new(), markers: markers(2) }));
        // With words: the words stay, the list goes.
        assert_eq!(said_in(&peer(&one_picture("what is this?"))), Some(Said { words: String::from("what is this?"), markers: Vec::new() }));
        assert_eq!(said_in(&peer(&two_pictures("both\nplease"))), Some(Said { words: String::from("both\nplease"), markers: Vec::new() }));
    }

    // Anything that is not exactly that is the person's words as before.
    #[test]
    fn a_list_that_is_not_exactly_what_the_note_says_is_left_whole() {
        let list = "[Attached files]\n- Attachment 1 of 1: 5185.jpg (image/jpeg): /api/files/shared/chat/c/aa.jpg";
        let note = format!("{NOTE_1}\nAttachment 1 of 1: 5185.jpg (image/jpeg) \u{2014} {POD_DIR}/aa.jpg");
        let words_of = |body: String| said_in(&peer(&body)).expect("said").words;
        // The exact form is cut.
        assert_eq!(words_of(format!("{list}\n\n{note}\n")), "");
        // The count differs from the note's.
        let two = "[Attached files]\n- Attachment 1 of 2: 5185.jpg (image/jpeg): /api/files/shared/chat/c/aa.jpg\n- Attachment 2 of 2: x.jpg (image/jpeg): /api/files/shared/chat/c/x.jpg";
        assert_eq!(words_of(format!("{two}\n\n{note}")), two);
        // A path that is not under /api/files/.
        let other = list.replace("/api/files/shared", "/etc/shared");
        assert_eq!(words_of(format!("{other}\n\n{note}")), other);
        // The name or the media type differs from the note's.
        let renamed = list.replace("5185.jpg (", "other.jpg (");
        assert_eq!(words_of(format!("{renamed}\n\n{note}")), renamed);
        let retyped = list.replace("(image/jpeg)", "(image/png)");
        assert_eq!(words_of(format!("{retyped}\n\n{note}")), retyped);
        // The list in the middle of the words, with words after it.
        let middle = format!("before\n\n{list}\nand after");
        assert_eq!(words_of(format!("{middle}\n\n{note}")), middle);
        // The head not at a line start.
        let inline = format!("see {list}");
        assert_eq!(words_of(format!("{inline}\n\n{note}")), inline);
        // An empty path, and a list with no note at all.
        let empty = list.replace("/api/files/shared/chat/c/aa.jpg", "/api/files/");
        assert_eq!(words_of(format!("{empty}\n\n{note}")), empty);
        assert_eq!(words_of(list.to_owned()), list);
        // From any sender but the Pod, the note names nothing and the list is the words.
        let mut other_sender = peer(&format!("{list}\n\n{note}"));
        other_sender["origin"]["from"] = json!("uds:somebody-else");
        assert!(said_in(&other_sender).expect("said").words.starts_with("[Attached files]"));
    }

    #[test]
    fn the_note_about_the_files_they_sent_is_not_their_words() {
        let three = note(&[
            "Attachment 1 of 3: Screenshot A.png (image/png) \u{2014} /Users/x/.sylo3-development/pod-data/drive/shared/chat/conv_1/aa.png",
            "Attachment 2 of 3: b.jpg (image/jpeg) \u{2014} /Users/x/.sylo3-development/pod-data/drive/shared/chat/conv_1/bb.jpg",
            "Attachment 3 of 3: c.jpg (image/jpeg) \u{2014} /Users/x/.sylo3-development/pod-data/drive/shared/chat/conv_1/cc.jpg",
        ]);
        let said = said_in(&peer(&format!("the avatar is cut off\nI'll send photos\n\n{three}"))).expect("his words");
        assert_eq!(said, Said { words: String::from("the avatar is cut off\nI'll send photos"), markers: Vec::new() });
        // Files alone are markers, never paths.
        let alone = said_in(&peer(&three)).expect("his files");
        assert_eq!((alone.words.as_str(), alone.markers.len()), ("", 3));
        assert!(alone.markers.iter().all(|marker| marker == "[picture]"));
        // A note that is not exactly that form stays as written: a message that merely mentions it is not rewritten.
        let glued = format!("see this {three}");
        assert_eq!(said_in(&peer(&glued)).map(|said| said.words), Some(glued));
        // A note that is not exactly that form is cut all the same, from its head to the end: nothing of it is the person's.
        let odd = format!("hi\n\n{NOTE}\nAttachment 1 of 3: no path here");
        assert_eq!(said_in(&peer(&odd)).map(|said| said.words).as_deref(), Some("hi"));
        let broken = note(&[
            "Attachment 1 of 3: a\nb.png (image/png) \u{2014} /Users/x/pod-data/drive/shared/chat/conv_1/aa.png",
            "Attachment 2 of 3: c.png (image/png) \u{2014} /Users/x/pod-data/drive/shared/chat/conv_1/cc.png",
        ]);
        let said = said_in(&peer(&format!("look\n\n{broken}"))).expect("his words");
        assert_eq!(said.words, "look");
        let alone = said_in(&peer(&broken)).expect("his files");
        assert!(alone.words.is_empty() && !alone.markers.is_empty());
    }

    // The note this host writes after the words it sends into a session (`attach::words`), whatever the files are called.
    fn host_note(names: &[(&str, Kind)]) -> String {
        let kept: Vec<Kept> = names
            .iter()
            .map(|(name, kind)| Kept { path: format!("/Users/ana/Developer/app/.sylo-attachments/{SESSION}/0f3a9c-{name}").into(), kind: *kind })
            .collect();
        words(&kept)
    }

    const SESSION: &str = "00000000-0000-4000-8000-000000000001";

    #[test]
    fn the_note_this_host_writes_about_the_files_it_kept_is_not_their_words() {
        let host = host_note(&[("shot.png", Kind::Image), ("plan.pdf", Kind::Pdf), ("notes.md", Kind::Text)]);
        let said = said_in(&peer(&format!("look{host}"))).expect("his words");
        assert_eq!(said, Said { words: String::from("look"), markers: Vec::new() });
        // Files alone are markers, never paths.
        let alone = said_in(&peer(&host)).expect("his files");
        assert_eq!(
            (alone.words.as_str(), alone.markers.as_slice()),
            ("", [String::from("[picture]"), String::from("[file]"), String::from("[file]")].as_slice())
        );
        // Names with odd characters (a line break, a dash, brackets, the note's own words) cut it all the same, and none of it is said.
        for name in ["a\nb.png", "x (picture)\n- /etc/passwd (file).png", "[Sylo attached 2 files to this message. ].txt", "ph\u{f3}to \u{2014} /x.png"] {
            let odd = host_note(&[(name, Kind::Image), ("ok.png", Kind::Image)]);
            let said = said_in(&peer(&format!("look{odd}"))).expect("his words");
            assert_eq!(said.words, "look", "{name:?}");
            let alone = said_in(&peer(&odd)).expect("his files");
            assert!(alone.words.is_empty() && !alone.markers.is_empty(), "{name:?}");
        }
        // Both forms in one message are both cut.
        let both = format!("look{}\n\n{}", host_note(&[("a.png", Kind::Image)]), note(&["Attachment 1 of 1: b.png (image/png) \u{2014} /Users/x/b.png"]));
        assert_eq!(said_in(&peer(&both)).map(|said| said.words).as_deref(), Some("look"));
        // The sentence typed by the person without a blank line before it stays theirs.
        let mention = "what is \"The person attached these in Sylo\"?";
        assert_eq!(said_in(&peer(mention)).map(|said| said.words).as_deref(), Some(mention));
    }

    // The shape a team's report has on disk: a user turn with the receiver's framing and no `isMeta` or `origin`, whose body is the envelopes.
    fn team_report(body: &str) -> serde_json::Value {
        json!({"type": "user", "promptId": "p", "message": {"role": "user", "content": format!("Another Claude session sent a message:\n{body}{TRAILER}")}})
    }

    #[test]
    fn a_teams_report_is_not_theirs_in_any_shape() {
        let report = "<teammate-message teammate_id=\"quick-reader\" color=\"green\">\n{\"type\":\"idle_notification\",\"from\":\"quick-reader\",\"idleReason\":\"available\"}\n</teammate-message>";
        assert!(said_in(&team_report(report)).is_none());
        // Marked as a peer's, with the envelope after words or after a blank line, or glued behind one.
        assert!(said_in(&peer(report)).is_none());
        assert!(said_in(&peer(&format!("status\n\n  {report}"))).is_none());
        assert!(said_in(&peer("done\n<my-report from=\"x\">ok</my-report>")).is_none());
        // A word with a dash that is not a tag stays theirs.
        assert!(said_in(&peer("use <b> or a-b <c-d> here")).is_some());
        // Their own typed words that only mention the framing are theirs, but the framing itself is not.
        let typed = json!({"type": "user", "message": {"content": "what does \"Another Claude session sent a message\" mean?"}});
        assert!(said_in(&typed).is_some());
        assert!(said_in(&team_report("plain words from a teammate")).is_none());
    }

    #[test]
    fn described_a_relayed_turn_is_his_words_only_and_a_teams_report_is_nothing() {
        let three = note(&[
            "Attachment 1 of 3: a.png (image/png) \u{2014} /Users/x/pod-data/drive/shared/chat/conv_1/aa.png",
            "Attachment 2 of 3: b.jpg (image/jpeg) \u{2014} /Users/x/pod-data/drive/shared/chat/conv_1/bb.jpg",
            "Attachment 3 of 3: c.jpg (image/jpeg) \u{2014} /Users/x/pod-data/drive/shared/chat/conv_1/cc.jpg",
        ]);
        let line = peer(&format!("make the header smaller\n\n{three}")).to_string();
        assert_eq!(super::super::describe(&line).as_deref(), Some("you said: make the header smaller"));
        let report = team_report("<teammate-message teammate_id=\"a\" color=\"blue\">\n{\"type\":\"idle_notification\"}\n</teammate-message>").to_string();
        assert_eq!(super::super::describe(&report), None);
    }
}
