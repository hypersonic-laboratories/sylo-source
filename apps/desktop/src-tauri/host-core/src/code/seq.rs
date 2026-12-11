//! The number of each `host_code` report in its stream (client protocol rule 882, device-host spec rule 74): 1, 2, 3 and on for a run or a
//! session, gap-free in the order the host makes the reports, and kept across restarts of the app so a server that remembers the highest
//! number it saw never takes a restarted host's first report for a replay.
//!
//! The count of the newest 1000 streams is kept in one file in the host's private folder (mode 0600); a stream beyond that is forgotten, the
//! oldest first, and a forgotten stream that speaks again starts over (the run it belonged to is long over by then).

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use crate::wire::MAX_CODE_SEQ;

/// How many streams are counted.
pub const MAX_STREAMS: usize = 1000;

/// The count of each stream, and where it is kept.
#[derive(Debug, Default)]
pub struct Sequencer {
    path: Option<PathBuf>,
    // Oldest first: the stream that spoke last is last.
    streams: Vec<(String, u64)>,
}

/// The text of a file of the host's own, no more than 256 KiB of it.
fn read_capped(path: &Path) -> Option<String> {
    use std::io::Read;
    let mut text = String::new();
    fs::File::open(path).ok()?.take(256 * 1024).read_to_string(&mut text).ok()?;
    Some(text)
}

impl Sequencer {
    /// A count that is not kept: it starts over with the app.
    pub fn memory() -> Self {
        Self::default()
    }

    /// The count kept in `path`, as the last run of the app left it; one that cannot be read starts empty.
    pub fn open(path: &Path) -> Self {
        let streams = read_capped(path)
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .and_then(|value| {
                value.get("streams")?.as_array().map(|streams| {
                    streams
                        .iter()
                        .filter_map(|entry| {
                            let entry = entry.as_array()?;
                            let (name, count) = (entry.first()?.as_str()?, entry.get(1)?.as_u64()?);
                            (count <= MAX_CODE_SEQ && name.len() <= 100).then(|| (name.to_owned(), count))
                        })
                        .collect::<Vec<_>>()
                })
            })
            .unwrap_or_default();
        let skip = streams.len().saturating_sub(MAX_STREAMS);
        Self { path: Some(path.to_owned()), streams: streams.into_iter().skip(skip).collect() }
    }

    /// The next number of `stream`, or `None` when its count has reached the highest a report carries (its reports then go out unnumbered).
    pub fn next(&mut self, stream: &str) -> Option<u64> {
        let held = self.streams.iter().position(|(name, _)| name == stream).map(|at| self.streams.remove(at).1).unwrap_or(0);
        let next = held.checked_add(1).filter(|next| *next <= MAX_CODE_SEQ);
        self.streams.push((stream.to_owned(), next.unwrap_or(held)));
        if self.streams.len() > MAX_STREAMS {
            self.streams.remove(0);
        }
        self.save();
        next
    }

    /// The highest number given to `stream`, or 0.
    pub fn last(&self, stream: &str) -> u64 {
        self.streams.iter().find(|(name, _)| name == stream).map_or(0, |(_, count)| *count)
    }

    // Best effort: a count that could not be written is the one in memory, and the next report tries again.
    fn save(&self) {
        let Some(path) = &self.path else { return };
        let streams: Vec<Value> = self.streams.iter().map(|(name, count)| json!([name, count])).collect();
        let _ = super::permission::write_private(path, json!({"streams": streams}).to_string().as_bytes());
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::{MAX_STREAMS, Sequencer};
    use crate::testing::TempDir;
    use crate::wire::MAX_CODE_SEQ;

    #[test]
    fn each_stream_counts_from_one_without_a_gap_whatever_the_others_do() {
        let mut count = Sequencer::memory();
        assert_eq!(
            [count.next("run a"), count.next("run a"), count.next("run b"), count.next("run a"), count.next("run b")],
            [Some(1), Some(2), Some(1), Some(3), Some(2)]
        );
        assert_eq!((count.last("run a"), count.last("run b"), count.last("run c")), (3, 2, 0));
    }

    #[test]
    fn the_count_survives_a_restart_and_is_kept_private() {
        let folder = TempDir::new("seq");
        let path = folder.path().join("code-seq.json");
        let mut first = Sequencer::open(&path);
        for _ in 0..5 {
            first.next("run a");
        }
        first.next("session s");
        drop(first);
        let mut second = Sequencer::open(&path);
        assert_eq!((second.next("run a"), second.next("session s"), second.next("run new")), (Some(6), Some(2), Some(1)));
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).expect("kept").permissions().mode() & 0o777, 0o600);
        }
        // A file that is not a count starts the count over rather than failing.
        std::fs::write(&path, "not json").expect("write");
        assert_eq!(Sequencer::open(&path).next("run a"), Some(1));
    }

    #[test]
    fn only_the_newest_streams_are_kept_and_the_highest_number_ends_the_numbering() {
        let mut count = Sequencer::memory();
        for stream in 0..=MAX_STREAMS {
            count.next(&format!("run {stream}"));
        }
        assert_eq!(count.last("run 0"), 0, "the oldest was dropped");
        assert_eq!(count.last(&format!("run {MAX_STREAMS}")), 1);
        // Speaking again keeps a stream among the newest.
        count.next("run 1");
        count.next("run extra");
        assert_eq!(count.last("run 1"), 2);
        assert_eq!(count.last("run 2"), 0);
        count.streams.push((String::from("run top"), MAX_CODE_SEQ));
        assert_eq!(count.next("run top"), None);
        assert_eq!(count.last("run top"), MAX_CODE_SEQ, "it stays at the top: it never wraps to a number the server has seen");
    }
}
