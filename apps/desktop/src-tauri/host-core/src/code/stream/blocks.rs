//! The block: one drawable row of a transcript, as the phone's thread draws it (Remote v2, section 2.1). The shape is Sylo RS's `claudelive.Block`
//! field for field, in camelCase JSON, plus two members only this host writes: `by` (whose words) and `key` (the send key that wrote them).

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A picture or a file larger than this travels as a `ref` the phone asks for (`blob`), not inline.
pub const INLINE_MAX: usize = 512 * 1024;
/// One tool result carries at most this many pictures, each at most [`RESULT_IMAGE_MAX`] as a data URL.
pub const RESULT_IMAGES: usize = 4;
pub const RESULT_IMAGE_MAX: usize = 1_500_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Text,
    Thinking,
    ToolUse,
    ToolResult,
    Queued,
    Notice,
    Image,
    File,
    Envelope,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    pub name: String,
    pub id: String,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub input: Value,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Diff {
    pub file_path: String,
    pub old: String,
    pub new: String,
}

impl Diff {
    /// The wire's form of a diff: one string, the path then the old lines as `-` and the new lines as `+` (the edge takes `diff` as a string).
    pub fn unified(&self) -> String {
        let lines = |mark: char, text: &str| text.lines().map(|line| format!("{mark}{line}\n")).collect::<String>();
        format!("--- {path}\n+++ {path}\n{}{}", lines('-', &self.old), lines('+', &self.new), path = self.file_path)
    }
}

fn diff_as_text<S: serde::Serializer>(diff: &Option<Diff>, serializer: S) -> Result<S::Ok, S::Error> {
    match diff {
        Some(diff) => serializer.serialize_str(&diff.unified()),
        None => serializer.serialize_none(),
    }
}

/// A picture or a file: inline as a data URL, or by `ref` and byte count when it is past [`INLINE_MAX`].
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Media {
    pub media_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, rename = "ref", skip_serializing_if = "Option::is_none")]
    pub reference: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bytes: Option<u64>,
}

/// The media types the edge takes in a block (`dataMediaTypes`): pictures a view draws, PDF and plain text (capability `data_text_files`, which the edge lowers for a device without it).
pub const MEDIA_TYPES: [&str; 7] = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/heic", "application/pdf", "text/plain"];
/// The most characters of an inline data URL the edge takes.
pub const DATA_URL_MAX: usize = 699_200;

/// Whether a data URL is `data:<media_type>;base64,` and strict base64 (the edge's own pattern).
pub fn is_data_url_of(media_type: &str, url: &str) -> bool {
    let Some(body) = url.strip_prefix("data:").and_then(|rest| rest.strip_prefix(media_type)).and_then(|rest| rest.strip_prefix(";base64,")) else {
        return false;
    };
    let digits = body.trim_end_matches('=');
    body.len() - digits.len() <= 2 && digits.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
}

impl Media {
    /// Whether the edge takes this as a picture or file: a listed type, and either a strict data URL of its own type within the limit or a reference with a size.
    pub fn is_sendable(&self) -> bool {
        MEDIA_TYPES.contains(&self.media_type.as_str())
            && match (&self.data_url, &self.reference) {
                (Some(url), None) => url.len() <= DATA_URL_MAX && is_data_url_of(&self.media_type, url),
                (None, Some(_)) => self.bytes.is_some_and(|bytes| bytes >= 1),
                _ => false,
            }
    }

    pub fn inline(media_type: String, data_url: String, title: Option<String>) -> Self {
        Self { media_type, data_url: Some(data_url), title, reference: None, bytes: None }
    }

    /// The size this media weighs inline.
    pub fn weight(&self) -> usize {
        self.data_url.as_ref().map_or(0, String::len)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolResult {
    pub tool_use_id: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_error: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub summary: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub stdout: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub stderr: String,
    #[serde(default, skip_serializing_if = "Option::is_none", serialize_with = "diff_as_text")]
    pub diff: Option<Diff>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<Media>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Block {
    /// The Mac's own note of how a turn ended; the wire block has no such member (the edge refuses a frame that carries one), so it is never sent.
    #[serde(default, skip_serializing)]
    pub run_state: String,
    pub id: String,
    pub order: String,
    pub ts: String,
    pub role: String,
    pub kind: Kind,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub sidechain: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtype: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<Tool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<ToolResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<Media>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<Media>,
    /// Whose words a user block holds (`sessions::said`): the person's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<String>,
    /// The sender's display name, when a user block holds a message another session sent (a `<cross-session-message>` envelope): never the person's words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    /// The send key that wrote this user block (`said_keys`), tagged once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    /// How far the person's own words got, derived from the transcript alone: `delivered` (the transcript holds them) or `read` (the run took them up: an assistant
    /// record follows). Only a user block of the person's own carries one; `sent` is the host's ledger, before the transcript shows anything.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub receipt: Option<String>,
    /// Whether the record came from another session of the program (`origin.kind` is `peer`): the shape a send into a running session takes. Never sent.
    #[serde(skip)]
    pub peer: bool,
    /// A wrapped queued message held as an envelope until a send key names it as one this host wrote; without a key it draws nothing. Never sent.
    #[serde(skip)]
    pub wrapped: bool,
    /// The record's words as written, when `text` is a presentation of them: what a send key's digest is matched against. Never sent.
    #[serde(skip)]
    pub raw: String,
    /// Where the record sits (file key, byte offset, index among its blocks), so a picture can be made a reference later. Never sent.
    #[serde(skip)]
    pub at: Option<(String, u64, usize)>,
}

impl Block {
    pub fn new(id: String, order: String, ts: &str, role: &str, kind: Kind) -> Self {
        Self {
            run_state: String::new(),
            id,
            order,
            ts: ts.to_owned(),
            role: role.to_owned(),
            kind,
            sidechain: false,
            agent_id: None,
            subtype: None,
            text: String::new(),
            tool: None,
            result: None,
            image: None,
            file: None,
            by: None,
            from: None,
            key: None,
            receipt: None,
            peer: false,
            wrapped: false,
            raw: String::new(),
            at: None,
        }
    }

    /// Whether this is a line of the conversation itself: a user's or the assistant's words.
    pub fn is_conversation(&self) -> bool {
        self.kind == Kind::Text && (self.role == "user" || self.role == "assistant")
    }

    /// The bytes of pictures and files this block holds inline.
    pub fn media_weight(&self) -> usize {
        self.image.as_ref().map_or(0, Media::weight)
            + self.file.as_ref().map_or(0, Media::weight)
            + self.result.as_ref().map_or(0, |result| result.images.iter().map(Media::weight).sum())
    }
}

/// Where a session is, as the stream tells it (`StreamState`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamState {
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    pub title: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_block_goes_out_as_the_wire_block_with_no_run_state_and_a_diff_that_is_a_string() {
        let mut text = Block::new("a".into(), "a".into(), "2026-01-01T00:00:00Z", "assistant", Kind::Text);
        text.run_state = String::from("completed");
        let sent = serde_json::to_value(&text).unwrap();
        assert!(sent.get("runState").is_none(), "{sent}");

        let mut result = Block::new("b".into(), "b".into(), "2026-01-01T00:00:00Z", "user", Kind::ToolResult);
        result.result = Some(ToolResult {
            tool_use_id: "toolu_1".into(),
            diff: Some(Diff { file_path: "src/a.rs".into(), old: "one\ntwo".into(), new: "one\n2".into() }),
            ..ToolResult::default()
        });
        let sent = serde_json::to_value(&result).unwrap();
        assert_eq!(sent["result"]["diff"], "--- src/a.rs\n+++ src/a.rs\n-one\n-two\n+one\n+2\n");
    }
}
