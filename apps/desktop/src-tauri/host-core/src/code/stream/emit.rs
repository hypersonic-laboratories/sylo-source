//! The one place blocks leave the Mac. Every frame of blocks (a backfill, a delta, a page) is made here, so every path runs the same three steps:
//!
//! 1. **Nothing is masked**: what the person's coding program wrote is shown to the person on their own device as written (a hash, a URL, a key in
//!    their own transcript). What your Sylo reads of a session goes through `code_session_read`, which masks.
//! 2. **Tag**: `by` (whose words, from `sessions::said`) and `key` (the send key that wrote them, from `said_keys`, once per key).
//! 3. **Fit**: a picture past 512 KiB is a reference; a frame past 900 KiB is split, never cut, and a block that alone would not fit gives up its
//!    pictures to references until it does.

use std::collections::HashSet;
use std::sync::Arc;

use serde_json::{Map, Value, json};

use super::blocks::{Block, INLINE_MAX, Kind, Media, StreamState};
use crate::code::said_keys;

/// A frame of blocks is at most this many bytes of JSON: under the 960 KiB a data frame may be, with room for its members.
pub const FRAME_MAX: usize = 900 * 1024;

/// Finds the send key of words the host wrote (`said_keys::SaidKeys`).
pub trait KeyOf: Send + Sync {
    fn key_of_words(&self, wrote: &str) -> Option<String>;
    /// Whether the words under `key` were the person's own, typed on their device. Unknown is no: an implementation that does not say never has the person's name put on words.
    fn person_wrote(&self, _key: &str) -> bool {
        false
    }
}

/// A host's keys, asked with the clock.
pub struct HostKeys(pub Arc<said_keys::SaidKeys>);

impl KeyOf for HostKeys {
    fn key_of_words(&self, wrote: &str) -> Option<String> {
        self.0.key_of_words(wrote, crate::code::now_ms())
    }

    fn person_wrote(&self, key: &str) -> bool {
        self.0.person_wrote(key, crate::code::now_ms())
    }
}

/// `receipt` of the person's own words, from the transcript alone (remote-like-cli §2.2): a user block of the person's (`by` person, or one a send key named) is `delivered`
/// because the transcript holds it, and `read` once Claude Code has taken it in: an idle session's user record, or the attachment that hands a queued message to the run
/// (`Kind::Text`). A `Kind::Queued` block (the enqueue, a busy session holding it) stays `delivered`. No later answer is needed. The device keeps the higher of what it holds.
fn receipts(blocks: &mut [Block]) {
    for block in blocks.iter_mut() {
        let own = block.role == "user"
            && matches!(block.kind, Kind::Text | Kind::Queued)
            && (block.by.as_deref() == Some("person") || block.key.is_some())
            && block.by.as_deref() != Some("sylo");
        if own && !block.sidechain {
            block.receipt = Some(String::from(if block.kind == Kind::Text { "read" } else { "delivered" }));
        }
    }
}

/// The one constructor of blocks from a transcript record, for every path that draws one (the live stream, a backfill, a page): the record's blocks, and `by` (the
/// person's words) put on them from the record they came from, so a block has the same tags however it reaches the device. `codex` is a Codex rollout's record.
pub fn blocks_of_record(record: &Map<String, Value>, agent: Option<&str>, codex: bool) -> Vec<Block> {
    let mut blocks = if codex { super::codex::blocks_from_object_pub(record, agent) } else { super::claude::blocks_from_object(record, agent) };
    tag_by(record, &mut blocks);
    blocks
}

/// [`blocks_of_record`] for one line of a transcript: none for a line that is not a JSON object.
pub fn blocks_of_line(line: &[u8], agent: Option<&str>, codex: bool) -> Vec<Block> {
    let Ok(Value::Object(record)) = serde_json::from_slice::<Value>(line) else { return Vec::new() };
    blocks_of_record(&record, agent, codex)
}

/// `by`: the person's words, from the record the block came from.
fn tag_by(record: &Map<String, Value>, blocks: &mut [Block]) {
    if !blocks.iter().any(|b| b.role == "user" && matches!(b.kind, Kind::Text | Kind::Queued)) {
        return;
    }
    if crate::code::sessions::said::said_by_person(record).is_none() {
        return;
    }
    for block in blocks.iter_mut().filter(|b| b.role == "user" && b.kind == Kind::Text && b.by.is_none() && b.from.is_none()) {
        block.by = Some(String::from("person"));
    }
}

fn refer(media: &mut Media, key: &(String, u64, usize), slot: &str) {
    if let Some(url) = media.data_url.take() {
        media.bytes = Some(url.len() as u64);
        media.reference = Some(format!("{}.{}.{}.{slot}", key.0, key.1, key.2));
    }
}

/// Gives up inline pictures, the largest first, until the block's JSON fits `limit`.
fn shrink(block: &mut Block, limit: usize) {
    while serde_json::to_string(block).map_or(0, |text| text.len()) > limit {
        let Some(key) = block.at.clone() else { return };
        let mut largest: Option<(usize, &str, usize)> = None;
        let mut consider = |weight: usize, slot: &'static str, n: usize| {
            if weight > 0 && largest.is_none_or(|(w, ..)| weight > w) {
                largest = Some((weight, slot, n));
            }
        };
        consider(block.image.as_ref().map_or(0, Media::weight), "image", 0);
        consider(block.file.as_ref().map_or(0, Media::weight), "file", 0);
        if let Some(result) = &block.result {
            for (n, media) in result.images.iter().enumerate() {
                consider(media.weight(), "r", n);
            }
        }
        let Some((_, slot, n)) = largest else { return };
        match slot {
            "image" => block.image.as_mut().map(|m| refer(m, &key, "image")),
            "file" => block.file.as_mut().map(|m| refer(m, &key, "file")),
            _ => block.result.as_mut().and_then(|r| r.images.get_mut(n)).map(|m| refer(m, &key, &format!("r{n}"))),
        };
    }
}

fn not_one_line(c: char) -> bool {
    c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// A block holds only what the edge takes: a picture or file of a listed type with a strict data URL (or a reference), a file with a one-line title. What
/// is not one becomes a notice (a picture or file of the block) or is left out (a picture of a tool result), so one odd attachment never makes the edge
/// refuse a whole frame and stall the stream.
fn sanitize(block: &mut Block) {
    if block.image.as_ref().is_some_and(|m| !m.is_sendable()) {
        block.image = None;
        block.kind = Kind::Notice;
        block.text = String::from("This session attached a picture Sylo cannot show here.");
    }
    if block.kind == Kind::Image && block.image.is_none() {
        block.kind = Kind::Notice;
        block.text = String::from("This session attached a picture Sylo cannot show here.");
    }
    if let Some(image) = &mut block.image {
        image.title = None;
    }
    if let Some(file) = &mut block.file {
        let title: String = file.title.as_deref().unwrap_or_default().chars().filter(|c| !not_one_line(*c)).take(200).collect();
        file.title = Some(if title.is_empty() { String::from("file") } else { title });
    }
    if let Some(file) = block.file.as_ref().filter(|m| m.media_type == "text/plain" && !m.is_sendable()) {
        // A text file with nothing to open (gone, or too big to name) is a notice with its name, never its words
        block.text = format!("{}, a text file", file.title.as_deref().unwrap_or("file"));
        block.file = None;
        block.kind = Kind::Notice;
    }
    if block.file.as_ref().is_some_and(|m| !m.is_sendable()) || (block.kind == Kind::File && block.file.is_none()) {
        block.file = None;
        block.kind = Kind::Notice;
        block.text = String::from("This session attached a file Sylo cannot show here.");
    }
    if let Some(result) = &mut block.result {
        result.images.retain(Media::is_sendable);
        result.images.iter_mut().for_each(|m| m.title = None);
    }
}

/// The marker a cut text ends with, so a reader knows content is missing and how much.
fn cut_str(text: &mut String, max: usize) {
    if text.len() <= max {
        return;
    }
    let mut at = max;
    while !text.is_char_boundary(at) {
        at -= 1;
    }
    let left = text.len() - at;
    text.truncate(at);
    text.push_str(&format!("\n[cut: {left} bytes not shown]"));
}

fn cut_value(value: &mut Value, max: usize) {
    match value {
        Value::String(text) => cut_str(text, max),
        Value::Array(items) => items.iter_mut().for_each(|v| cut_value(v, max)),
        Value::Object(members) => members.values_mut().for_each(|v| cut_value(v, max)),
        _ => {}
    }
}

/// Cuts a block's texts  until the block's JSON fits `limit`.
fn cut(block: &mut Block, limit: usize) {
    let size = |block: &Block| serde_json::to_string(block).map_or(0, |text| text.len());
    let mut bound = 256 * 1024;
    while size(block) > limit && bound >= 512 {
        cut_str(&mut block.text, bound);
        if let Some(tool) = &mut block.tool {
            cut_value(&mut tool.input, bound);
        }
        if let Some(result) = &mut block.result {
            cut_str(&mut result.summary, bound);
            cut_str(&mut result.stdout, bound);
            cut_str(&mut result.stderr, bound);
            if let Some(diff) = &mut result.diff {
                cut_str(&mut diff.old, bound);
                cut_str(&mut diff.new, bound);
            }
        }
        bound /= 2;
    }
    if size(block) > limit {
        let mut notice = Block::new(block.id.clone(), block.order.clone(), &block.ts.clone(), &block.role.clone(), Kind::Notice);
        notice.text = String::from("This part of the session is too large to show.");
        notice.at = block.at.take();
        *block = notice;
    }
}

/// Makes the frames of blocks for one channel. One per stream, so a key is tagged once on that stream.
pub struct Emitter {
    keys: Option<Arc<dyn KeyOf>>,
    tagged: HashSet<String>,
    /// Queued messages sent as `delivered` whose attachment has not come yet: the batch that carries it sends them again as `read`.
    delivered: Vec<Block>,
}

/// The most delivered blocks kept to be sent again as read; the oldest go first.
const DELIVERED_KEPT: usize = 32;

impl Emitter {
    pub fn new(keys: Option<Arc<dyn KeyOf>>) -> Self {
        Self { keys, tagged: HashSet::new(), delivered: Vec::new() }
    }

    /// Masks, tags and fits `blocks` in place.
    pub fn prepare_blocks(&mut self, blocks: &mut [Block]) {
        for block in blocks.iter_mut() {
            // A send into a running session comes back as a peer message: the words, wrapped. Only a body a send key names is one of ours to unwrap, and it is drawn as
            // the person's only when the host was told they were (`person`): your Sylo's own words, keyed so their delivery settles, are drawn as your Sylo's.
            if block.peer
                && block.kind == Kind::Envelope
                && block.role == "user"
                && block.key.is_none()
                && let Some(keys) = &self.keys
                && let Some(body) = said_keys::peer_body(&block.text).filter(|body| !body.is_empty())
                && let Some(key) = keys.key_of_words(&said_keys::text_digest(body)).filter(|key| self.tagged.insert(key.clone()))
            {
                let body = body.to_owned();
                block.text.clone_from(&body);
                block.raw = body;
                block.kind = Kind::Text;
                block.by = Some(String::from(if keys.person_wrote(&key) { "person" } else { "sylo" }));
                block.key = Some(key);
            }
            if block.key.is_none()
                && block.role == "user"
                && matches!(block.kind, Kind::Text | Kind::Queued)
                && let Some(keys) = &self.keys
            {
                // The program joins queued messages into one record and ends each part but the last with a newline, so the words are also looked up without it
                let digests = [
                    said_keys::text_digest(&block.raw),
                    said_keys::text_digest(&block.text),
                    said_keys::text_digest(block.raw.trim_end_matches('\n')),
                    said_keys::text_digest(block.text.trim_end_matches('\n')),
                ];
                let found = digests.iter().filter(|_| !block.raw.is_empty() || !block.text.is_empty()).find_map(|digest| keys.key_of_words(digest));
                if let Some(key) = found.filter(|key| self.tagged.insert(key.clone())) {
                    // A Remote-wrapped send is lifted to a peer row by the parser; the send key proves whose words it is, so it draws as the person's (or your Sylo's).
                    block.from = None;
                    block.by = Some(String::from(if keys.person_wrote(&key) { "person" } else { "sylo" }));
                    block.key = Some(key);
                }
            }
            // A picture past the inline limit is a reference, wherever it was parsed.
            if let Some(at) = block.at.clone() {
                // A picture note's chip was sized from its file (./notes.rs): it is a reference the device asks for.
                if let Some(chip) = block.image.as_mut().filter(|m| m.data_url.is_none() && m.reference.is_none() && m.bytes.is_some()) {
                    chip.reference = Some(format!("{}.{}.{}.image", at.0, at.1, at.2));
                }
                // A text file's note chip too: the host serves the kept file (`notes::read_kept`)
                if let Some(chip) = block.file.as_mut().filter(|m| m.data_url.is_none() && m.reference.is_none() && m.bytes.is_some_and(|b| b >= 1)) {
                    chip.reference = Some(format!("{}.{}.{}.file", at.0, at.1, at.2));
                }
                for (media, slot) in [(block.image.as_mut(), String::from("image")), (block.file.as_mut(), String::from("file"))] {
                    if let Some(media) = media.filter(|m| m.weight() > INLINE_MAX) {
                        refer(media, &at, &slot);
                    }
                }
                if let Some(result) = &mut block.result {
                    for (n, media) in result.images.iter_mut().enumerate().filter(|(_, m)| m.weight() > INLINE_MAX) {
                        refer(media, &at, &format!("r{n}"));
                    }
                }
            }
            sanitize(block);
            shrink(block, FRAME_MAX - 4096);
            cut(block, FRAME_MAX - 4096);
        }
        receipts(blocks);
    }

    /// A wrapped queued prompt (`Block::wrapped`) is one this host wrote if its words match a send key; then it becomes the person's (or your Sylo's) row and its chips.
    /// Anything else stays dropped, as it was before wrapping was understood.
    fn lift_wrapped(&mut self, blocks: &mut Vec<Block>) {
        if !blocks.iter().any(|b| b.wrapped) {
            return;
        }
        let mut out = Vec::with_capacity(blocks.len());
        for block in blocks.drain(..) {
            if !block.wrapped {
                out.push(block);
                continue;
            }
            let body = block.raw.clone();
            let digests = [said_keys::text_digest(&body), said_keys::text_digest(body.trim_end_matches('\n'))];
            let found = self.keys.as_ref().filter(|_| !body.is_empty()).and_then(|keys| digests.iter().find_map(|digest| keys.key_of_words(digest)));
            let Some(key) = found.filter(|key| self.tagged.insert(key.clone())) else { continue };
            let person = self.keys.as_ref().is_some_and(|keys| keys.person_wrote(&key));
            let mut produced = super::claude::wrapped_attachment(&block, &body);
            if let Some(main) = produced.first_mut().filter(|b| b.role == "user" && b.kind == Kind::Text) {
                main.from = None;
                main.by = Some(String::from(if person { "person" } else { "sylo" }));
                main.key = Some(key);
                main.wrapped = false;
            }
            out.extend(produced);
        }
        *blocks = out;
    }

    /// `prepare_blocks`, and when the batch holds the attachment that hands a queued message to the run, the queued block an earlier batch sent as `delivered` leads it
    /// again under the same `id` as `read` (the device merges by id and keeps the higher receipt, so a receipt only rises). The two carry the same words; the enqueue and the
    /// attachment have different ids and the send key is tagged on the first only, so the words pair them, one attachment to one queued block in the order they were held.
    pub fn prepare(&mut self, blocks: &mut Vec<Block>) {
        self.lift_wrapped(blocks);
        self.prepare_blocks(blocks);
        let mut again: Vec<Block> = Vec::new();
        let mut kept: Vec<Block> = Vec::new();
        // each attachment hands over one queued message: it pairs with the oldest held block of its words and no other, so two identical queued messages rise one at a time
        let mut takes: Vec<&Block> = blocks.iter().filter(|b| b.kind == Kind::Text && b.receipt.as_deref() == Some("read") && b.role == "user").collect();
        for mut block in std::mem::take(&mut self.delivered) {
            let Some(at) = takes.iter().position(|b| b.text == block.text) else {
                kept.push(block);
                continue;
            };
            takes.remove(at);
            if !blocks.iter().any(|b| b.id == block.id) {
                block.receipt = Some(String::from("read"));
                again.push(block);
            }
        }
        self.delivered = kept;
        blocks.splice(0..0, again);
        for block in blocks.iter().filter(|b| b.receipt.as_deref() == Some("delivered") && b.kind == Kind::Queued) {
            self.delivered.retain(|held| held.id != block.id);
            self.delivered.push(block.clone());
        }
        if self.delivered.len() > DELIVERED_KEPT {
            self.delivered.drain(..self.delivered.len() - DELIVERED_KEPT);
        }
    }

    /// The `data_blocks` frames of `blocks` (already prepared) for channel `chan`: `seq_before` is the stream's count before the first block, and
    /// each frame carries the count at its own end. `more` is set on every frame but the last of the batch.
    pub fn frames(chan: u32, epoch: u64, seq_before: u64, reset: bool, state: Option<&StreamState>, blocks: &[Block], more_after: bool) -> Vec<String> {
        let mut encoded: Vec<String> = blocks.iter().filter_map(|b| serde_json::to_string(b).ok()).collect();
        let mut frames = Vec::new();
        let (mut batch, mut size, mut seq) = (Vec::<String>::new(), 0usize, seq_before);
        let mut first = true;
        let mut flush = |batch: &mut Vec<String>, seq: u64, last: bool, first: &mut bool| {
            let head = format!(
                r#"{{"v":1,"type":"data_blocks","chan":{chan},"epoch":{epoch},"seq":{seq}{}{}{}{},"blocks":["#,
                if reset && *first { r#","reset":true"# } else { "" },
                state.filter(|_| last).map_or(String::new(), |s| format!(r#","state":{}"#, serde_json::to_string(s).unwrap_or_default())),
                if last && !more_after { "" } else { r#","more":true"# },
                "",
            );
            frames.push(format!("{head}{}]}}", batch.join(",")));
            batch.clear();
            *first = false;
        };
        let count = encoded.len();
        for (i, text) in encoded.drain(..).enumerate() {
            if !batch.is_empty() && size + text.len() + 1 > FRAME_MAX - 2048 {
                flush(&mut batch, seq, false, &mut first);
                size = 0;
            }
            size += text.len() + 1;
            batch.push(text);
            seq += 1;
            if i + 1 == count {
                flush(&mut batch, seq, true, &mut first);
            }
        }
        if count == 0 {
            flush(&mut batch, seq, true, &mut first);
        }
        frames
    }

    /// A frame that tells a stream's state alone.
    pub fn state_frame(chan: u32, epoch: u64, seq: u64, state: &StreamState) -> String {
        json!({"v":1,"type":"data_blocks","chan":chan,"epoch":epoch,"seq":seq,"state":state,"blocks":[]}).to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::code::stream::blocks::{Diff, ToolResult};

    fn text_block(id: &str, text: &str) -> Block {
        let mut block = Block::new(id.to_owned(), id.to_owned(), "2026-01-01T00:00:00Z", "assistant", Kind::Text);
        block.text = text.to_owned();
        block
    }

    #[test]
    fn a_picture_notes_chip_is_a_reference_when_its_file_is_sized_and_a_notice_when_not() {
        let at = ("m".to_owned(), 40u64, 2usize);
        let chip = |bytes: Option<u64>| {
            let mut block = Block::new("c".to_owned(), "c".to_owned(), "2026-01-01T00:00:00Z", "user", Kind::Image);
            block.at = Some(at.clone());
            block.image = Some(Media { media_type: "image/png".into(), bytes, ..Media::default() });
            block
        };
        let mut blocks = vec![chip(Some(2048)), chip(None)];
        Emitter::new(None).prepare(&mut blocks);
        let image = blocks[0].image.as_ref().expect("a sized chip stays a picture");
        assert_eq!((image.reference.as_deref(), image.bytes), (Some("m.40.2.image"), Some(2048)));
        assert_eq!(blocks[0].kind, Kind::Image);
        assert!(blocks[1].image.is_none());
        assert_eq!((blocks[1].kind, blocks[1].text.as_str()), (Kind::Notice, "This session attached a picture Sylo cannot show here."));
    }

    const TOKEN: &str = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";

    #[test]
    fn a_hash_a_url_and_a_token_in_a_message_a_tool_input_and_a_result_show_as_written() {
        let hash = "08982B760E4F1C40D86D0FF168C34F103EA01E1C";
        let url = "https://example.com/a/b?c=d";
        let said = format!("{hash} {url} and {TOKEN} in /Users/maya/Developer/x");
        let mut blocks = vec![text_block("a", &said)];
        let mut tool = text_block("b", "");
        tool.kind = Kind::ToolUse;
        tool.tool = Some(super::super::blocks::Tool { name: "Bash".into(), id: "toolu_1".into(), input: json!({"command": format!("curl -H 'x: {TOKEN}'")}) });
        blocks.push(tool);
        Emitter::new(None).prepare(&mut blocks);
        assert_eq!(blocks[0].text, said);
        assert_eq!(blocks[1].tool.as_ref().map(|tool| tool.input.clone()), Some(json!({"command": format!("curl -H 'x: {TOKEN}'")})));
        let all = Emitter::frames(1, 5, 0, false, None, &blocks, false).join("");
        assert!(all.contains(TOKEN) && all.contains(hash) && all.contains(url) && !all.contains("[secret]"), "{all}");
    }

    // The person's words are read the moment Claude Code takes them in (an idle session's user record), with no answer needed; an enqueue is only delivered.
    #[test]
    fn the_persons_words_are_read_when_the_session_takes_them_and_an_enqueue_is_delivered() {
        let person = |id: &str, kind: Kind| {
            let mut b = text_block(id, "words");
            b.role = "user".into();
            b.kind = kind;
            b.by = Some("person".into());
            b
        };
        let mut other = text_block("o", "from elsewhere");
        other.role = "user".into();
        other.from = Some("Another".into());
        let mut blocks = vec![person("a", Kind::Text), other, person("q", Kind::Queued)];
        Emitter::new(None).prepare(&mut blocks);
        let seen: Vec<Option<&str>> = blocks.iter().map(|b| b.receipt.as_deref()).collect();
        assert_eq!(seen, [Some("read"), None, Some("delivered")]);
        assert!(serde_json::to_string(&blocks[2]).expect("json").contains("\"receipt\":\"delivered\""));
        assert!(!serde_json::to_string(&blocks[1]).expect("json").contains("receipt"));
    }

    // A receipt only rises: a queued message sent as delivered comes again as read, under the same id, in the batch that holds its attachment, and only once.
    #[test]
    fn a_queued_message_rises_to_read_when_its_attachment_lands() {
        let own = |id: &str, kind: Kind| {
            let mut b = text_block(id, "words");
            b.role = "user".into();
            b.kind = kind;
            b.by = Some("person".into());
            b
        };
        let mut emitter = Emitter::new(None);
        let mut first = vec![own("w#q", Kind::Queued)];
        emitter.prepare(&mut first);
        assert_eq!(first[0].receipt.as_deref(), Some("delivered"));
        let mut second = vec![own("x#0", Kind::Text)];
        emitter.prepare(&mut second);
        let seen: Vec<(&str, Option<&str>)> = second.iter().map(|b| (b.id.as_str(), b.receipt.as_deref())).collect();
        assert_eq!(seen, [("w#q", Some("read")), ("x#0", Some("read"))]);
        let mut third = vec![own("y#0", Kind::Text)];
        emitter.prepare(&mut third);
        assert_eq!(third.len(), 1, "read is sent once and never repeated");
    }

    // Two queued messages with the same words: one attachment raises one of them, the next attachment the other.
    #[test]
    fn two_identical_queued_messages_rise_one_attachment_at_a_time() {
        let own = |id: &str, kind: Kind| {
            let mut b = text_block(id, "ok");
            b.role = "user".into();
            b.kind = kind;
            b.by = Some("person".into());
            b
        };
        let mut emitter = Emitter::new(None);
        let mut first = vec![own("a#q", Kind::Queued), own("b#q", Kind::Queued)];
        emitter.prepare(&mut first);
        let mut second = vec![own("x#0", Kind::Text)];
        emitter.prepare(&mut second);
        let seen: Vec<&str> = second.iter().filter(|b| b.receipt.as_deref() == Some("read") && b.kind == Kind::Queued).map(|b| b.id.as_str()).collect();
        assert_eq!(seen, ["a#q"], "one attachment raises one queued message");
        let mut third = vec![own("y#0", Kind::Text)];
        emitter.prepare(&mut third);
        let seen: Vec<&str> = third.iter().filter(|b| b.kind == Kind::Queued).map(|b| b.id.as_str()).collect();
        assert_eq!(seen, ["b#q"], "the next raises the other");
    }

    /// The record a session reached by its messaging socket logs for a send with a picture: the host's envelope round the words and the note of files, the program's
    /// framing round that. Its words and picture both draw, and the key the send was written under finds it.
    #[test]
    fn a_peer_socket_send_with_a_picture_keeps_its_words_and_finds_its_key() {
        const RECORD: &str = include_str!("fixtures/peer-attached.jsonl");
        let words = "Map card gets cut off like this\n\nThe person attached these in Sylo. They are saved on this computer, so read them if they help:\n- /Users/maya/Developer/sylo-cloud/.sylo-attachments/79a74b07-b212-4e68-9d26-8c995b086b8f/855944ed09a7cc35-Screenshot_20261120_133925_Sylo_Dev.webp (picture)";
        struct Held(String);
        impl KeyOf for Held {
            fn key_of_words(&self, wrote: &str) -> Option<String> {
                (wrote == self.0).then(|| String::from("key-peer-0001"))
            }
            fn person_wrote(&self, _key: &str) -> bool {
                true
            }
        }
        let mut blocks = blocks_of_line(RECORD.trim().as_bytes(), None, false);
        let mut emitter = Emitter::new(Some(Arc::new(Held(said_keys::text_digest(words)))));
        emitter.prepare(&mut blocks);
        let text: Vec<&Block> = blocks.iter().filter(|b| b.kind == Kind::Text).collect();
        assert_eq!(text.len(), 1, "{blocks:?}");
        assert_eq!(text[0].text, "Map card gets cut off like this");
        assert_eq!((text[0].key.as_deref(), text[0].by.as_deref(), text[0].from.as_deref()), (Some("key-peer-0001"), Some("person"), None));
        // (the file is not on this machine here, so its chip is the notice `sanitize` makes of a gone one)
        assert_eq!(blocks.iter().filter(|b| b.id.contains(".p0")).count(), 1, "the picture draws beside the words: {blocks:?}");
    }

    /// A send typed into a session the host started itself (stream-json input) is logged as the plain words and the note of files, with no envelope round them: both the
    /// string and the array form of its content keep the words, draw the picture and find the key.
    #[test]
    fn a_typed_send_with_a_picture_keeps_its_words_and_finds_its_key() {
        let words = "Map card gets cut off like this\n\nThe person attached these in Sylo. They are saved on this computer, so read them if they help:\n- /Users/maya/Developer/sylo-cloud/.sylo-attachments/79a74b07-b212-4e68-9d26-8c995b086b8f/855944ed09a7cc35-Screenshot_20261120_133925_Sylo_Dev.webp (picture)";
        struct Held(String);
        impl KeyOf for Held {
            fn key_of_words(&self, wrote: &str) -> Option<String> {
                (wrote == self.0).then(|| String::from("key-typed-0001"))
            }
            fn person_wrote(&self, _key: &str) -> bool {
                true
            }
        }
        let content = [serde_json::json!(words), serde_json::json!([{ "type": "text", "text": words }])];
        for content in content {
            let record =
                serde_json::json!({"type": "user", "uuid": "u9", "timestamp": "2026-11-20T21:40:00.000Z", "message": {"role": "user", "content": content}});
            let mut blocks = blocks_of_line(record.to_string().as_bytes(), None, false);
            let mut emitter = Emitter::new(Some(Arc::new(Held(said_keys::text_digest(words)))));
            emitter.prepare(&mut blocks);
            let text: Vec<&Block> = blocks.iter().filter(|b| b.kind == Kind::Text).collect();
            assert_eq!(text.len(), 1, "{blocks:?}");
            assert_eq!(text[0].text, "Map card gets cut off like this");
            assert_eq!((text[0].key.as_deref(), text[0].by.as_deref()), (Some("key-typed-0001"), Some("person")));
            assert_eq!(blocks.iter().filter(|b| b.id.contains(".p0")).count(), 1, "the picture draws beside the words: {blocks:?}");
        }
    }

    /// A picture message the program took into a running turn is logged only as a queued attachment: the key the send was written under finds it by the words as written.
    #[test]
    fn a_picture_message_taken_mid_turn_finds_its_key_and_keeps_its_chip() {
        let words = "look at this\n\nThe person attached these in Sylo. They are saved on this computer, so read them if they help:\n- /work/.sylo-attachments/0a1b2c3d-0000-4000-8000-000000000001/0123456789abcdef-photo.webp (picture)";
        struct Held(String);
        impl KeyOf for Held {
            fn key_of_words(&self, wrote: &str) -> Option<String> {
                (wrote == self.0).then(|| String::from("key-mid-0001"))
            }
            fn person_wrote(&self, _key: &str) -> bool {
                true
            }
        }
        let record = serde_json::json!({"type": "attachment", "uuid": "a2", "timestamp": "2026-11-24T10:21:35.543Z",
            "attachment": {"type": "queued_command", "commandMode": "prompt", "prompt": [{"type": "text", "text": words}]}});
        let mut blocks = blocks_of_line(record.to_string().as_bytes(), None, false);
        Emitter::new(Some(Arc::new(Held(said_keys::text_digest(words))))).prepare(&mut blocks);
        let text: Vec<&Block> = blocks.iter().filter(|b| b.kind == Kind::Text).collect();
        assert_eq!((text.len(), text[0].key.as_deref(), text[0].text.as_str()), (1, Some("key-mid-0001"), "look at this"), "{blocks:?}");
        assert_eq!(blocks.iter().filter(|b| b.id.contains(".p0")).count(), 1, "the picture draws beside the words: {blocks:?}");
    }

    #[test]
    fn a_key_is_tagged_once_even_when_the_words_appear_twice() {
        struct One;
        impl KeyOf for One {
            fn key_of_words(&self, wrote: &str) -> Option<String> {
                (wrote == said_keys::text_digest("do the thing")).then(|| String::from("key-0001-abcd"))
            }
        }
        let mut emitter = Emitter::new(Some(Arc::new(One)));
        let mut queued = text_block("q", "do the thing");
        queued.role = "user".into();
        queued.kind = Kind::Queued;
        let mut landed = text_block("l", "do the thing");
        landed.role = "user".into();
        let mut blocks = vec![queued, landed];
        emitter.prepare(&mut blocks);
        assert_eq!(blocks.iter().filter(|b| b.key.as_deref() == Some("key-0001-abcd")).count(), 1);
        let mut later = vec![{
            let mut b = text_block("l2", "do the thing");
            b.role = "user".into();
            b
        }];
        emitter.prepare(&mut later);
        assert_eq!(later[0].key, None, "once for the stream");
    }

    #[test]
    fn a_picture_up_to_512_kib_is_inline_and_above_it_a_reference_and_no_frame_passes_900_kib() {
        let at = (String::from("m"), 1234, 0);
        let mut small = text_block("s", "");
        small.kind = Kind::Image;
        small.image = Some(Media::inline("image/png".into(), format!("data:image/png;base64,{}", "d".repeat(INLINE_MAX - 22)), None));
        small.at = Some(at.clone());
        let mut big = text_block("b", "");
        big.kind = Kind::Image;
        big.image = Some(Media::inline("image/png".into(), format!("data:image/png;base64,{}", "d".repeat(INLINE_MAX - 21)), None));
        big.at = Some(at.clone());
        let mut blocks = vec![small, big];
        for i in 0..6 {
            let mut more = text_block(&format!("t{i}"), &"word ".repeat(60_000));
            more.at = Some(at.clone());
            blocks.push(more);
        }
        Emitter::new(None).prepare(&mut blocks);
        assert!(blocks[0].image.as_ref().unwrap().data_url.is_some(), "512 KiB exactly stays inline");
        let big = blocks[1].image.as_ref().unwrap();
        assert!(big.data_url.is_none() && big.reference.as_deref() == Some("m.1234.0.image") && big.bytes == Some(INLINE_MAX as u64 + 1));
        let frames = Emitter::frames(7, 5, 10, false, None, &blocks, false);
        assert!(frames.len() >= 2, "split, not cut");
        assert!(frames.iter().all(|f| f.len() <= FRAME_MAX), "{:?}", frames.iter().map(String::len).collect::<Vec<_>>());
        let last: Value = serde_json::from_str(frames.last().unwrap()).unwrap();
        assert_eq!(last["seq"], 10 + 8, "the last frame carries the count at its end");
        assert!(last.get("more").is_none());
        let first: Value = serde_json::from_str(&frames[0]).unwrap();
        assert_eq!(first["more"], true);
    }

    fn picture(media_type: &str, url: &str) -> Media {
        Media::inline(media_type.to_owned(), url.to_owned(), None)
    }

    fn block_with(kind: Kind) -> Block {
        Block::new("b1".into(), "b1".into(), "2026-01-01T00:00:00Z", "user", kind)
    }

    #[test]
    fn a_picture_or_file_of_a_type_the_edge_does_not_take_becomes_a_notice_in_every_place() {
        let bad = picture("image/svg+xml", "data:image/svg+xml;base64,AAAA");
        let wrong_url = picture("image/png", "data:image/jpeg;base64,AAAA");
        let not_base64 = picture("image/png", "data:image/png;base64,AA AA!");
        let none = Media { media_type: String::from("image/png"), ..Media::default() };
        let mut e = Emitter::new(None);
        for media in [bad.clone(), wrong_url, not_base64, none] {
            let mut image = block_with(Kind::Image);
            image.image = Some(media);
            let mut blocks = [image];
            e.prepare_blocks(&mut blocks);
            assert_eq!((blocks[0].kind, blocks[0].image.is_none()), (Kind::Notice, true));
        }
        let mut text_file = block_with(Kind::File);
        text_file.file = Some(Media::inline("text/plain".into(), "data:text/plain;base64,aGk=".into(), Some("notes.txt".into())));
        let mut untyped = block_with(Kind::File);
        untyped.file = Some(Media::inline("application/octet-stream".into(), "data:application/octet-stream;base64,aGk=".into(), Some("x".into())));
        let mut results = block_with(Kind::ToolResult);
        results.result = Some(ToolResult { images: vec![picture("image/png", "data:image/png;base64,AAAA"), bad], ..ToolResult::default() });
        let mut blocks = [text_file, untyped, results];
        e.prepare_blocks(&mut blocks);
        assert_eq!((blocks[0].kind, blocks[0].file.is_some()), (Kind::File, true), "a plain text file is a listed type");
        assert_eq!((blocks[1].kind, blocks[1].file.is_none()), (Kind::Notice, true));
        assert_eq!(blocks[2].result.as_ref().unwrap().images.len(), 1, "only the listed picture stays");
    }

    #[test]
    fn a_listed_picture_stays_and_a_file_title_is_one_line() {
        let mut image = block_with(Kind::Image);
        image.image = Some(picture("image/png", "data:image/png;base64,iVBORw0KGgo="));
        let mut file = block_with(Kind::File);
        file.file = Some(Media::inline("application/pdf".into(), "data:application/pdf;base64,JVBERg==".into(), Some(String::new())));
        let mut lined = block_with(Kind::File);
        lined.file = Some(Media::inline("application/pdf".into(), "data:application/pdf;base64,JVBERg==".into(), Some("a\nb\u{202e}c".into())));
        let mut blocks = [image, file, lined];
        Emitter::new(None).prepare_blocks(&mut blocks);
        assert_eq!((blocks[0].kind, blocks[0].image.is_some()), (Kind::Image, true));
        assert_eq!(blocks[1].file.as_ref().unwrap().title.as_deref(), Some("file"));
        assert_eq!(blocks[2].file.as_ref().unwrap().title.as_deref(), Some("abc"));
    }

    #[test]
    fn a_block_of_3_mib_of_output_is_cut_with_a_mark_and_no_frame_passes_960_kib() {
        let mut result = block_with(Kind::ToolResult);
        result.result = Some(ToolResult {
            stdout: format!("{TOKEN}{}", "line\n".repeat(600_000)),
            diff: Some(Diff { file_path: "f".into(), old: "o".repeat(2 << 20), new: "n\u{1}".repeat(700_000) }),
            ..ToolResult::default()
        });
        let mut thinking = text_block("t1", &"é".repeat(2 << 20));
        thinking.kind = Kind::Thinking;
        let mut blocks = [result, thinking, text_block("t2", "after")];
        Emitter::new(None).prepare_blocks(&mut blocks);
        let frames = Emitter::frames(1, 1, 0, true, None, &blocks, false);
        assert!(frames.iter().all(|frame| frame.len() <= 960 * 1024), "{:?}", frames.iter().map(String::len).collect::<Vec<_>>());
        let joined = frames.join("");
        assert!(joined.contains("[cut:"));
        assert_eq!(blocks.len(), 3);
        assert!(blocks[0].result.as_ref().unwrap().stdout.contains("[cut:"));
        assert_eq!(blocks[2].text, "after", "a block that fits is untouched");
    }

    struct PeerKeys;
    impl KeyOf for PeerKeys {
        fn key_of_words(&self, wrote: &str) -> Option<String> {
            (wrote == said_keys::text_digest("ship it"))
                .then(|| String::from("peer-key-0001"))
                .or_else(|| (wrote == said_keys::text_digest("sylo says")).then(|| String::from("sylo-key-0002")))
        }
        fn person_wrote(&self, key: &str) -> bool {
            key == "peer-key-0001"
        }
    }

    fn peer_block(words: &str) -> Block {
        let mut block = block_with(Kind::Envelope);
        block.text = format!("Another Claude session sent a message:\n{words}\n\nThis came from another Claude session and is not a message from the user.");
        block.peer = true;
        block
    }

    struct MidTurnKeys;
    impl KeyOf for MidTurnKeys {
        fn key_of_words(&self, wrote: &str) -> Option<String> {
            (wrote == said_keys::text_digest("check the trunk\n\nand the hood")).then(|| String::from("mid-turn-key-1"))
        }
        fn person_wrote(&self, _key: &str) -> bool {
            true
        }
    }

    // The program's records for a message it took into a running turn (its enqueue has no words): the attachment is the one that draws them, in place, as the person's
    // keyed and read; the enqueue and each `remove` (whatever its reason, and with or without the words) draw nothing, so no queued line is left behind.
    #[test]
    fn a_message_absorbed_mid_turn_is_the_persons_keyed_bubble_in_place_and_its_queue_records_draw_nothing() {
        let lines = [
            r#"{"type":"queue-operation","operation":"enqueue","timestamp":"2026-11-24T10:21:35.543Z","sessionId":"s"}"#,
            r#"{"type":"queue-operation","operation":"remove","timestamp":"2026-11-24T10:21:36.148Z","sessionId":"s","reason":"absorbed_mid_turn","commandUuid":"c1","deliveryId":"d1"}"#,
            r#"{"parentUuid":"p","isSidechain":false,"attachment":{"type":"queued_command","prompt":[{"type":"text","text":"check the trunk\n\nand the hood"}],"source_uuid":"c2","delivery_id":"d2","commandMode":"prompt","rowSource":"local","timestamp":"2026-11-24T10:21:35.543Z"},"type":"attachment","uuid":"u1","timestamp":"2026-11-24T10:21:35.543Z","sessionId":"s"}"#,
            r#"{"type":"queue-operation","operation":"remove","timestamp":"2026-11-24T10:21:45.565Z","sessionId":"s","content":"check the trunk\n\nand the hood","reason":"absorbed_mid_turn","commandUuid":"c2","deliveryId":"d2"}"#,
            r#"{"type":"queue-operation","operation":"remove","timestamp":"2026-11-24T10:21:46.000Z","sessionId":"s","content":"<task-notification>\n<task-id>x</task-id>\n</task-notification>","reason":"delivered_to_agent"}"#,
        ];
        let mut blocks: Vec<Block> = lines.iter().flat_map(|line| blocks_of_line(line.as_bytes(), None, false)).collect();
        Emitter::new(Some(Arc::new(MidTurnKeys))).prepare(&mut blocks);
        assert_eq!(blocks.len(), 1, "{blocks:?}");
        let block = &blocks[0];
        assert_eq!((block.role.as_str(), block.kind, block.text.as_str()), ("user", Kind::Text, "check the trunk\n\nand the hood"));
        assert_eq!((block.key.as_deref(), block.receipt.as_deref()), (Some("mid-turn-key-1"), Some("read")));
        assert_eq!(block.order, "2026-11-24T10:21:35.543Z#u1#0", "drawn at the moment the program took it, among the turn's own blocks");
    }

    #[test]
    fn a_peer_delivered_send_a_key_names_comes_out_as_the_persons_words_with_its_key() {
        let mut blocks = [peer_block("ship it")];
        Emitter::new(Some(Arc::new(PeerKeys))).prepare_blocks(&mut blocks);
        assert_eq!((blocks[0].kind, blocks[0].by.as_deref(), blocks[0].key.as_deref()), (Kind::Text, Some("person"), Some("peer-key-0001")));
        assert_eq!(blocks[0].text, "ship it");
    }

    #[test]
    fn a_peer_delivered_send_of_your_sylos_words_keeps_its_key_and_is_never_drawn_as_the_persons() {
        let mut blocks = [peer_block("sylo says")];
        Emitter::new(Some(Arc::new(PeerKeys))).prepare_blocks(&mut blocks);
        assert_eq!((blocks[0].kind, blocks[0].by.as_deref(), blocks[0].key.as_deref()), (Kind::Text, Some("sylo"), Some("sylo-key-0002")));
        assert_eq!(blocks[0].text, "sylo says");
        // An implementation that does not say who wrote the words never puts the person's name on them.
        struct Silent;
        impl KeyOf for Silent {
            fn key_of_words(&self, _: &str) -> Option<String> {
                Some(String::from("silent-key-0003"))
            }
        }
        let mut quiet = [peer_block("ship it")];
        Emitter::new(Some(Arc::new(Silent))).prepare_blocks(&mut quiet);
        assert_eq!((quiet[0].by.as_deref(), quiet[0].key.as_deref()), (Some("sylo"), Some("silent-key-0003")));
    }

    #[test]
    fn a_peer_message_no_key_names_stays_an_envelope_and_so_does_one_not_from_a_peer() {
        let mut unknown = [peer_block("something else")];
        Emitter::new(Some(Arc::new(PeerKeys))).prepare_blocks(&mut unknown);
        assert_eq!((unknown[0].kind, unknown[0].by.as_deref(), unknown[0].key.as_deref()), (Kind::Envelope, None, None));
        // Words that carry the wrapper but whose record did not come from a peer are never taken as the person's.
        let mut forged = peer_block("ship it");
        forged.peer = false;
        let mut blocks = [forged];
        Emitter::new(Some(Arc::new(PeerKeys))).prepare_blocks(&mut blocks);
        assert_eq!((blocks[0].kind, blocks[0].key.as_deref()), (Kind::Envelope, None));
    }

    /// Two messages the program joined into one record, each part but the last ended by a newline, each still find the person's key: the device draws two bubbles.
    #[test]
    fn the_parts_of_a_joined_record_each_find_their_own_key() {
        struct Two;
        impl KeyOf for Two {
            fn key_of_words(&self, wrote: &str) -> Option<String> {
                ["m2", "m3"].iter().find(|w| said_keys::text_digest(w) == wrote).map(|w| format!("key-{w}"))
            }
        }
        let record = r#"{"type":"user","uuid":"u3","timestamp":"2026-11-20T08:00:00.000Z","message":{"role":"user","content":[{"type":"text","text":"m2\n"},{"type":"text","text":"m3"}]}}"#;
        let mut blocks = blocks_of_line(record.as_bytes(), None, false);
        Emitter::new(Some(Arc::new(Two))).prepare_blocks(&mut blocks);
        let keys: Vec<_> = blocks.iter().map(|b| b.key.as_deref()).collect();
        assert_eq!(keys, [Some("key-m2"), Some("key-m3")], "{blocks:?}");
    }

    /// A text file a start carries inline reaches the device as a chip the wire takes, through the real `prepare`: never "cannot show here", never its body.
    #[test]
    fn an_inline_text_file_is_a_sendable_chip() {
        let record = r#"{"type":"user","uuid":"u2","timestamp":"2026-11-20T08:00:00.000Z","message":{"role":"user","content":[{"type":"text","text":"read it"},{"type":"text","text":"[attached file: note.txt]\nsecret body"}]}}"#;
        let mut blocks = blocks_of_line(record.as_bytes(), None, false);
        Emitter::new(None).prepare(&mut blocks);
        let chip = blocks.iter().find(|b| b.kind == Kind::File).expect("a file chip");
        let file = chip.file.as_ref().expect("its media");
        assert_eq!((file.media_type.as_str(), file.title.as_deref()), ("text/plain", Some("note.txt")));
        assert!(file.is_sendable(), "a listed type with a strict data URL");
        let all = serde_json::to_string(&blocks).unwrap();
        assert!(!all.contains("cannot show here") && !all.contains("secret body"), "no notice, and the body only inside the chip's base64");
        // a text file nothing can open is a notice naming it, never the generic one
        let mut gone = block_with(Kind::File);
        gone.file = Some(Media { media_type: "text/plain".into(), title: Some("old.txt".into()), ..Media::default() });
        let mut one = [gone];
        Emitter::new(None).prepare_blocks(&mut one);
        assert_eq!((one[0].kind, one[0].text.as_str()), (Kind::Notice, "old.txt, a text file"));
    }

    const TYPED: &str =
        r#"{"type":"user","uuid":"u1","timestamp":"2026-11-20T08:00:00.000Z","message":{"role":"user","content":[{"type":"text","text":"first words"}]}}"#;

    /// Every path that draws a record (live, backfill, a page) makes its blocks through `blocks_of_record`, so the person's words carry `by` however they reach the device (the
    /// first user record of a new session reached the device through backfill, which did not tag it, and so drew no receipt).
    #[test]
    fn a_typed_record_is_tagged_by_the_person_on_every_path() {
        let live = blocks_of_line(TYPED.as_bytes(), None, false);
        assert_eq!(live[0].by.as_deref(), Some("person"));
        let line = super::super::backfill::Line { offset: 0, bytes: TYPED.as_bytes().to_vec() };
        let backfilled = super::super::backfill::parse_line(&line, None, false);
        assert_eq!(backfilled[0].by.as_deref(), Some("person"), "backfill and pages tag as the live path does");
        let mut prepared = backfilled;
        Emitter::new(None).prepare(&mut prepared);
        assert_eq!(prepared[0].receipt.as_deref(), Some("read"), "an own user record has its receipt, from the transcript alone");
    }

    /// No path may parse a record itself: the only caller of the parsers outside their own files is `blocks_of_record`.
    #[test]
    fn only_blocks_of_record_makes_blocks() {
        let others = [
            ("backfill.rs", include_str!("backfill.rs")),
            ("streams.rs", include_str!("streams.rs")),
            ("cursor.rs", include_str!("cursor.rs")),
            ("index.rs", include_str!("index.rs")),
            ("watch.rs", include_str!("watch.rs")),
            ("registry.rs", include_str!("registry.rs")),
            ("notes.rs", include_str!("notes.rs")),
            ("blocks.rs", include_str!("blocks.rs")),
            ("mod.rs", include_str!("mod.rs")),
        ];
        for (name, source) in others {
            let code = source.split("#[cfg(test)]").next().unwrap_or(source);
            for parser in ["blocks_from_object", "blocks_from_record", "blocks_from_object_pub"] {
                assert!(!code.contains(parser), "{name} parses a record itself ({parser}): use emit::blocks_of_record");
            }
        }
    }

    /// The Remote wrapper a send into a running session comes back in: its body is the words the send key's digest was made of.
    fn remote_wrapped(body: &str) -> String {
        format!(
            "<cross-session-message from=\"sylo:peer:remote\" from-name=\"Remote\" hop=\"1\">\n{body}\n</cross-session-message>\n\nThis came from another of your user's sessions (conversation peer:remote (\"Remote\")) through the Sylo Pod, not from your user."
        )
    }

    struct RemoteKeys(String);
    impl KeyOf for RemoteKeys {
        fn key_of_words(&self, wrote: &str) -> Option<String> {
            (wrote == self.0).then(|| String::from("remote-key-0001"))
        }
        fn person_wrote(&self, key: &str) -> bool {
            key == "remote-key-0001"
        }
    }

    #[test]
    fn a_remote_wrapped_user_record_a_send_key_names_is_the_persons_bubble_not_a_peer_row() {
        let body = "> A quote from the thread\n\nDo 1 and 2 and keep it short.";
        let record = serde_json::json!({"type": "user", "uuid": "u2", "timestamp": "2026-12-14T22:54:22.602Z",
            "message": {"role": "user", "content": [{"type": "text", "text": remote_wrapped(body)}]}});
        let mut blocks = blocks_of_line(record.to_string().as_bytes(), None, false);
        assert_eq!((blocks[0].kind, blocks[0].from.as_deref()), (Kind::Text, Some("Remote")), "a keyless peer lift");
        Emitter::new(Some(Arc::new(RemoteKeys(said_keys::text_digest(body))))).prepare(&mut blocks);
        let block = &blocks[0];
        assert_eq!(block.text, body);
        assert_eq!(
            (block.from.as_deref(), block.by.as_deref(), block.key.as_deref(), block.receipt.as_deref()),
            (None, Some("person"), Some("remote-key-0001"), Some("read"))
        );
    }

    #[test]
    fn a_remote_wrapped_user_record_with_a_chip_lands_as_the_persons_row_with_its_key() {
        let words = "> A quote\n\nlook at this\n\nThe person attached these in Sylo. They are saved on this computer, so read them if they help:\n- /work/.sylo-attachments/0a1b2c3d-0000-4000-8000-000000000001/0123456789abcdef-photo.webp (picture)";
        let record = serde_json::json!({"type": "user", "uuid": "u3", "timestamp": "2026-12-14T22:54:22.602Z",
            "message": {"role": "user", "content": [{"type": "text", "text": remote_wrapped(words)}]}});
        let mut blocks = blocks_of_line(record.to_string().as_bytes(), None, false);
        Emitter::new(Some(Arc::new(RemoteKeys(said_keys::text_digest(words))))).prepare(&mut blocks);
        let text: Vec<&Block> = blocks.iter().filter(|b| b.kind == Kind::Text).collect();
        assert_eq!(text.len(), 1, "{blocks:?}");
        assert_eq!(text[0].text, "> A quote\n\nlook at this");
        assert_eq!(
            (text[0].from.as_deref(), text[0].by.as_deref(), text[0].key.as_deref(), text[0].receipt.as_deref()),
            (None, Some("person"), Some("remote-key-0001"), Some("read"))
        );
        assert_eq!(blocks.iter().filter(|b| b.id.contains(".p0")).count(), 1, "the picture draws beside the words: {blocks:?}");
    }

    #[test]
    fn a_remote_wrapped_queued_prompt_a_send_key_names_lands_as_the_persons_row_with_its_chip() {
        let words = "> A quote from the thread\n\nDo 1 and 2\n\nThe person attached these in Sylo. They are saved on this computer, so read them if they help:\n- /work/.sylo-attachments/0a1b2c3d-0000-4000-8000-000000000001/0123456789abcdef-photo.webp (picture)";
        let record = serde_json::json!({"type": "attachment", "uuid": "a3", "timestamp": "2026-12-14T22:01:25.669Z",
            "attachment": {"type": "queued_command", "commandMode": "prompt", "prompt": [{"type": "text", "text": remote_wrapped(words)}]}});
        let mut blocks = blocks_of_line(record.to_string().as_bytes(), None, false);
        Emitter::new(Some(Arc::new(RemoteKeys(said_keys::text_digest(words))))).prepare(&mut blocks);
        let text: Vec<&Block> = blocks.iter().filter(|b| b.kind == Kind::Text).collect();
        assert_eq!(text.len(), 1, "{blocks:?}");
        assert_eq!(text[0].text, "> A quote from the thread\n\nDo 1 and 2");
        assert_eq!(
            (text[0].from.as_deref(), text[0].by.as_deref(), text[0].key.as_deref(), text[0].receipt.as_deref()),
            (None, Some("person"), Some("remote-key-0001"), Some("read"))
        );
        assert_eq!(blocks.iter().filter(|b| b.id.contains(".p0")).count(), 1, "the picture draws beside the words: {blocks:?}");
    }

    #[test]
    fn a_remote_wrapped_queued_prompt_no_send_key_names_is_dropped_and_not_a_peer_row() {
        let body = "Status from another session: nothing of ours.";
        let record = serde_json::json!({"type": "attachment", "uuid": "a4", "timestamp": "2026-12-14T22:02:25.669Z",
            "attachment": {"type": "queued_command", "commandMode": "prompt", "prompt": [{"type": "text", "text": remote_wrapped(body)}]}});
        let mut blocks = blocks_of_line(record.to_string().as_bytes(), None, false);
        Emitter::new(Some(Arc::new(RemoteKeys(said_keys::text_digest("something else"))))).prepare(&mut blocks);
        assert!(blocks.is_empty(), "{blocks:?}");
    }

    const CORPUS: &str = include_str!("../../../tests/fixtures/stream/claude-corpus.jsonl");
    const FRAMES: &str = include_str!("../../../tests/fixtures/stream/claude-corpus.frames.json");

    /// The frames the Mac sends for the whole corpus, one block per frame so each stands alone in the fixture; `packages/protocol` runs every one through the
    /// edge's receive path. Regenerate by emptying the fixture and running this test: it prints the frames.
    #[test]
    fn the_corpus_goes_out_as_the_frames_the_edge_takes() {
        let mut emitter = Emitter::new(None);
        let mut frames = Vec::new();
        for (n, line) in CORPUS.lines().enumerate() {
            let mut blocks = super::super::claude::blocks_from_record(line.as_bytes(), None);
            emitter.prepare(&mut blocks);
            for block in &blocks {
                let one = std::slice::from_ref(block);
                let seq = (frames.len() + 1) as u64;
                frames.extend(
                    Emitter::frames(7, 3, seq - 1, n == 0 && frames.is_empty(), None, one, false).iter().map(|f| serde_json::from_str::<Value>(f).unwrap()),
                );
            }
        }
        let actual = Value::Array(frames);
        if FRAMES.trim().is_empty() {
            println!("ACTUAL:{actual}");
            panic!("no frames fixture yet");
        }
        assert_eq!(actual, serde_json::from_str::<Value>(FRAMES).expect("frames parse"), "ACTUAL:{actual}");
    }
}
