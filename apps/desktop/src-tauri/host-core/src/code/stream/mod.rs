//! The stream: a session's transcript as blocks, pushed as the file changes (Remote v2, section 2.2; device-host change `host-data-plane`).
//!
//! The Mac parses the transcripts into blocks itself ([`claude`], [`codex`]), keeps byte-offset cursors on disk ([`cursor`]), sends the newest
//! blocks first ([`backfill`]) and then each new block the moment the file changes ([`watch`], [`streams`]), in frames only [`emit`] makes. The
//! module holds no socket: the connection gives it frames and a [`streams::Port`] to answer on.

pub mod backfill;
pub mod blocks;
pub mod claude;
pub mod codex;
pub mod emit;
pub mod index;
pub mod lanes;
pub mod notes;
pub mod registry;
pub mod streams;
pub mod watch;

pub mod cursor;

/// The words of a queued message, without Sylo's note about the files it carried (`attach::without_note`).
pub(crate) fn words_of(content: &str) -> String {
    let (words, ..) = super::attach::without_note(content);
    let words = words.trim();
    if words.is_empty() { content.to_owned() } else { words.to_owned() }
}
