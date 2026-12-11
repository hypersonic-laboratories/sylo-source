//! The runtime's output (home spec, rule 40): what workerd writes on its standard output and error is read as it comes, and only the runtime's own log
//! lines are kept, in `logs/runtime-<UTC date>.log` (0600), a family of files of their own by the agent's own log's rules (`logs::Days`).
//!
//! - **Kept:** a line that is one JSON object, as the edge's `logEvent` writes one, whose `event` is a code; of its members only those the field rule
//!   takes (`packages/diagnostics/src/fields.ts`, ported in `keeper::report::scrub`: a snake_case name holding a number, a flag or a code), written after
//!   the agent's time of reading it in milliseconds.
//! - **Dropped whole:** every other line: workerd's own messages, an uncaught error's text, a stack, a line longer than `MAX_LINE`.
//! - **Never waited on:** each stream is read on a thread of its own, which hands a line to the writer only while the queue has room and drops it
//!   otherwise, so a slow disk costs lines and never stalls the runtime on a full pipe.
//! - **Counted** in the agent's own log (`home.runtime.output`), numbers alone: lines kept, dropped, lost to a full queue and not written (the day's
//!   file full or the disk failing), and fields dropped from kept lines; at most every ten minutes, and once more when the runtime's streams end.
//!
//! A developer's build also passes each line on as it came to the agent's own standard error, as the runtime's output reached it before.

use std::io::{ErrorKind, Read, Write as _};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::time::{Duration, Instant};

use serde_json::{Map, Value};

use super::super::keeper::report::scrub;
use super::super::logs::{self, Dated, Days, MS_A_DAY, Sink};

/// The files' name in the home's `logs/`.
const PREFIX: &str = "runtime-";
/// The longest line read: an edge log line holds a name and a few fields, and the record keeps an entry's first 16.
const MAX_LINE: usize = 16 * 1024;
/// How many lines wait for the writer at most, `MAX_LINE` each at worst.
const QUEUE: usize = 256;
/// How often the counts are logged while anything was counted.
const COUNTS_EVERY: Duration = Duration::from_secs(600);
const EVENT: &str = "home.runtime.output";
/// Whether lines are passed on to the agent's standard error: a developer's build, outside the tests.
const ECHO: bool = cfg!(all(debug_assertions, not(test)));

/// Where kept lines go: the day's file, or what a test holds.
pub(super) trait Keep: Send + Sync {
    /// Appends `line` to `today`'s file; whether it was taken.
    fn keep(&self, today: u64, line: &str) -> bool;
}

impl Keep for Days {
    fn keep(&self, today: u64, line: &str) -> bool {
        self.append(today, line, None)
    }
}

/// What one start's output came to, since it was last logged.
#[derive(Default)]
struct Counts {
    kept: AtomicU64,
    dropped: AtomicU64,
    lost: AtomicU64,
    unwritten: AtomicU64,
    fields: AtomicU64,
}

impl Counts {
    fn add(count: &AtomicU64, by: u64) {
        count.fetch_add(by, Ordering::Relaxed);
    }

    /// Logs the counts since the last time, if any is above zero, and starts them again.
    fn log(&self, log: &dyn Sink) {
        let take = |count: &AtomicU64| count.swap(0, Ordering::Relaxed);
        let fields = [
            ("kept", take(&self.kept)),
            ("dropped", take(&self.dropped)),
            ("lost", take(&self.lost)),
            ("unwritten", take(&self.unwritten)),
            ("fields", take(&self.fields)),
        ];
        if fields.iter().any(|(_, count)| *count > 0) {
            log.event(EVENT, &fields);
        }
    }
}

/// Where the runtime's output goes: the kept lines' files, the clock that dates them and the agent's log.
pub struct Output {
    keep: Arc<dyn Keep>,
    clock: Arc<dyn Fn() -> u64 + Send + Sync>,
    log: Arc<dyn Sink>,
}

impl Output {
    /// The runtime's output kept in `logs`, the home's log folder, and counted in `log`.
    pub fn new(logs: &Path, log: Arc<dyn Sink>) -> Self {
        Self::with(Arc::new(Days::new(logs, PREFIX, Dated::Date)), Arc::new(logs::now_ms), log)
    }

    pub(super) fn with(keep: Arc<dyn Keep>, clock: Arc<dyn Fn() -> u64 + Send + Sync>, log: Arc<dyn Sink>) -> Self {
        Self { keep, clock, log }
    }

    /// Reads `streams`, one start's standard output and error, each on a thread of its own until it ends, and writes what is kept on another. False when
    /// a thread couldn't start: a stream nobody reads fills and stalls the runtime, so the caller ends it.
    pub fn read(&self, streams: Vec<Box<dyn Read + Send>>) -> bool {
        let (lines, queue) = mpsc::sync_channel::<Vec<u8>>(QUEUE);
        let counts = Arc::new(Counts::default());
        let (keep, clock, log, written) = (Arc::clone(&self.keep), Arc::clone(&self.clock), Arc::clone(&self.log), Arc::clone(&counts));
        let writer = std::thread::Builder::new()
            .name(String::from("sylo-home-output"))
            .spawn(move || write(&queue, keep.as_ref(), clock.as_ref(), log.as_ref(), &written));
        writer.is_ok()
            && streams.into_iter().all(|stream| {
                let (lines, counts) = (lines.clone(), Arc::clone(&counts));
                std::thread::Builder::new().name(String::from("sylo-home-output-read")).spawn(move || drain(stream, &lines, &counts)).is_ok()
            })
    }
}

/// A started runtime's standard output and error, which it was given as pipes.
pub(super) fn streams_of(child: &mut std::process::Child) -> Vec<Box<dyn Read + Send>> {
    let out = child.stdout.take().map(|out| Box::new(out) as Box<dyn Read + Send>);
    let err = child.stderr.take().map(|err| Box::new(err) as Box<dyn Read + Send>);
    out.into_iter().chain(err).collect()
}

/// Reads `stream` to its end, a line at a time, handing each to the writer if it has room: a line it has none for is lost, never waited for.
fn drain(mut stream: Box<dyn Read + Send>, lines: &SyncSender<Vec<u8>>, counts: &Counts) {
    let mut chunk = vec![0_u8; 8192];
    let (mut line, mut long) = (Vec::new(), false);
    loop {
        let read = match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(_) => break,
        };
        for piece in chunk.get(..read).unwrap_or_default().split_inclusive(|byte| *byte == b'\n') {
            let (piece, ends) = piece.strip_suffix(b"\n").map_or((piece, false), |piece| (piece, true));
            // A line past the longest is dropped whole, its rest as it comes; never held.
            if !long && line.len() + piece.len() > MAX_LINE {
                (long, line) = (true, Vec::new());
            }
            if !long {
                line.extend_from_slice(piece);
            }
            if ends {
                hand(std::mem::take(&mut line), long, lines, counts);
                long = false;
            }
        }
    }
    if long || !line.is_empty() {
        hand(line, long, lines, counts);
    }
}

fn hand(line: Vec<u8>, long: bool, lines: &SyncSender<Vec<u8>>, counts: &Counts) {
    if long {
        Counts::add(&counts.dropped, 1);
    } else if lines.try_send(line).is_err() {
        Counts::add(&counts.lost, 1);
    }
}

/// Keeps what is kept of each line until every stream has ended, logging the counts as it goes and at the end.
fn write(queue: &Receiver<Vec<u8>>, keep: &dyn Keep, clock: &(dyn Fn() -> u64 + Send + Sync), log: &dyn Sink, counts: &Counts) {
    let mut logged = Instant::now();
    loop {
        match queue.recv_timeout(COUNTS_EVERY) {
            Ok(line) => {
                if ECHO {
                    let mut said = std::io::stderr().lock();
                    let _ = said.write_all(&line).and_then(|()| said.write_all(b"\n"));
                }
                match kept(&line) {
                    Some((text, fields)) => {
                        Counts::add(&counts.fields, fields);
                        let at = clock();
                        let taken = keep.keep(at / MS_A_DAY, &format!("{at} {text}\n"));
                        Counts::add(if taken { &counts.kept } else { &counts.unwritten }, 1);
                    }
                    None => Counts::add(&counts.dropped, 1),
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        if logged.elapsed() >= COUNTS_EVERY {
            counts.log(log);
            logged = Instant::now();
        }
    }
    counts.log(log);
}

/// What is kept of `line`, with how many of its fields were dropped: `None` for a line that isn't one of the runtime's own, a JSON object whose
/// `event` is a code. Its members are copied into a new object, so nothing but what the field rule takes is written.
fn kept(line: &[u8]) -> Option<(String, u64)> {
    let line = line.strip_suffix(b"\r").unwrap_or(line);
    let Ok(Value::Object(members)) = serde_json::from_slice::<Value>(line) else { return None };
    if !members.get("event").and_then(Value::as_str).is_some_and(scrub::is_code) {
        return None;
    }
    let given = members.len();
    let kept: Map<String, Value> = members.into_iter().filter(|(name, value)| scrub::is_field_name(name) && scrub::is_field_value(value)).collect();
    let dropped = u64::try_from(given.saturating_sub(kept.len())).unwrap_or(u64::MAX);
    Some((Value::Object(kept).to_string(), dropped))
}

#[cfg(test)]
mod tests {
    use std::io::Read;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::mpsc;
    use std::sync::{Arc, Mutex, PoisonError};
    use std::time::{Duration, Instant};

    use super::{Keep, MAX_LINE, Output, QUEUE, kept};
    use crate::hands::testing::TempDir;
    use crate::home::logs::{MS_A_DAY, Recorded, Sink};

    const CANARY: &str = "canary-5d2c7a91";
    /// 2026-11-06, 13:04:05.006 UTC.
    const AT: u64 = 20_763 * MS_A_DAY + 47_045_006;

    /// Kept lines, held in memory, or held back until a test lets them through.
    #[derive(Default)]
    struct Held {
        lines: Mutex<Vec<(u64, String)>>,
        gate: Mutex<Option<mpsc::Receiver<()>>>,
    }

    impl Keep for Held {
        fn keep(&self, today: u64, line: &str) -> bool {
            if let Some(gate) = self.gate.lock().unwrap_or_else(PoisonError::into_inner).take() {
                let _ = gate.recv();
            }
            self.lines.lock().unwrap_or_else(PoisonError::into_inner).push((today, String::from(line)));
            true
        }
    }

    fn output(keep: Arc<dyn Keep>, log: &Arc<Recorded>) -> Output {
        let sink: Arc<dyn Sink> = Arc::clone(log) as Arc<dyn Sink>;
        Output::with(keep, Arc::new(|| AT), sink)
    }

    /// Waits for the counts the writer logs once every stream has ended.
    fn counted(log: &Recorded) -> String {
        let until = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(line) = log.lines().into_iter().find(|line| line.starts_with("home.runtime.output ")) {
                return line;
            }
            assert!(Instant::now() < until, "no counts: {:?}", log.lines());
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    fn streams(texts: &[&str]) -> Vec<Box<dyn Read + Send>> {
        texts.iter().map(|text| Box::new(std::io::Cursor::new(text.as_bytes().to_vec())) as Box<dyn Read + Send>).collect()
    }

    #[test]
    fn a_line_the_edge_logs_is_kept_whole_and_its_fields_are_held_to_the_field_rule() {
        let line = r#"{"event":"turn.end","ms":1250,"steps":3,"ok":true,"code":"model.timeout","cost_usd":0.0125}"#;
        assert_eq!(
            kept(line.as_bytes()),
            Some((String::from(r#"{"code":"model.timeout","cost_usd":0.0125,"event":"turn.end","ms":1250,"ok":true,"steps":3}"#), 0))
        );
        assert_eq!(kept(format!("{line}\r").as_bytes()).map(|(_, dropped)| dropped), Some(0), "a line Windows ended");
        let mixed = format!(
            r#"{{"event":"command.failed","reason":"failed on {CANARY} now","waitedMs":5,"_x":1,"nested":{{"text":"{CANARY}"}},"list":["{CANARY}"],"none":null,"n":2}}"#
        );
        let (text, dropped) = kept(mixed.as_bytes()).expect("one of the runtime's lines");
        assert_eq!((text.as_str(), dropped), (r#"{"event":"command.failed","n":2}"#, 6));
        assert!(!text.contains(CANARY));
    }

    #[test]
    fn anything_but_one_of_the_runtimes_own_lines_is_dropped_whole() {
        for line in [
            String::new(),
            format!("workerd/server/server.c++:4139: error: {CANARY}"),
            format!("Uncaught Error: {CANARY}"),
            format!("    at Sylo.alarm (worker.js:12:3) {CANARY}"),
            format!(r#"{{"message":"{CANARY}"}}"#),
            format!(r#"{{"event":"{CANARY} happened"}}"#),
            String::from(r#"{"event":7}"#),
            format!(r#"["{CANARY}"]"#),
            format!(r#"{{"event":"turn.end"}} {CANARY}"#),
            format!(r#"{{"event":"turn.end","text":"{CANARY}""#),
        ] {
            assert_eq!(kept(line.as_bytes()), None, "{line}");
        }
        assert_eq!(kept(b"{\"event\":\"turn.end\",\"x\":\"\xff\"}"), None, "not UTF-8");
    }

    #[test]
    fn each_stream_is_read_to_its_end_and_only_the_runtimes_own_lines_are_kept_and_counted() {
        let held = Arc::new(Held::default());
        let log = Arc::new(Recorded::default());
        let out = format!("{{\"event\":\"turn.end\",\"ms\":4,\"text\":\"said {CANARY} here\"}}\nnot a line of its own {CANARY}\n{{\"event\":\"run.end\"}}");
        let err = format!("Uncaught Error: {CANARY}\n  at x (worker.js:1:1)\n{}\n{{\"event\":\"alarm.failed\"}}\n", "x".repeat(MAX_LINE + 1));
        assert!(output(Arc::clone(&held) as Arc<dyn Keep>, &log).read(streams(&[&out, &err])));
        assert_eq!(counted(&log), "home.runtime.output kept=3 dropped=4 lost=0 unwritten=0 fields=1");
        let mut lines: Vec<(u64, String)> = held.lines.lock().unwrap_or_else(PoisonError::into_inner).clone();
        lines.sort();
        let at = |json: &str| (20_763, format!("{AT} {json}\n"));
        assert_eq!(lines, [at(r#"{"event":"alarm.failed"}"#), at(r#"{"event":"run.end"}"#), at(r#"{"event":"turn.end","ms":4}"#)]);
        assert!(log.lines().iter().all(|line| !line.contains(CANARY)));
    }

    /// A line split across reads is joined, and a line past the longest is dropped however it is cut, the next one kept.
    #[test]
    fn a_line_is_whole_however_it_arrives_and_a_long_one_is_dropped_without_the_next() {
        struct Trickle(Vec<u8>, usize);
        impl Read for Trickle {
            fn read(&mut self, into: &mut [u8]) -> std::io::Result<usize> {
                let size = self.1.min(into.len()).min(self.0.len());
                into[..size].copy_from_slice(&self.0[..size]);
                self.0.drain(..size);
                Ok(size)
            }
        }
        let text = format!("{{\"event\":\"turn.end\",\"n\":1}}\n{{\"event\":\"x\",\"pad\":\"{}\"}}\n{{\"event\":\"run.end\"}}\n", "a".repeat(MAX_LINE));
        for size in [1, 7, 8192] {
            let held = Arc::new(Held::default());
            let log = Arc::new(Recorded::default());
            let stream: Box<dyn Read + Send> = Box::new(Trickle(text.clone().into_bytes(), size));
            assert!(output(Arc::clone(&held) as Arc<dyn Keep>, &log).read(vec![stream]));
            assert_eq!(counted(&log), "home.runtime.output kept=2 dropped=1 lost=0 unwritten=0 fields=0", "{size} bytes a read");
            let lines: Vec<String> = held.lines.lock().unwrap_or_else(PoisonError::into_inner).iter().map(|(_, line)| line.clone()).collect();
            assert_eq!(lines, [format!("{AT} {{\"event\":\"turn.end\",\"n\":1}}\n"), format!("{AT} {{\"event\":\"run.end\"}}\n")]);
        }
    }

    /// A writer stuck on its disk never stops the streams being read: what has no room is lost and counted.
    #[test]
    fn a_stuck_writer_costs_lines_and_never_holds_the_stream() {
        let (open, gate) = mpsc::channel();
        let held = Arc::new(Held { lines: Mutex::default(), gate: Mutex::new(Some(gate)) });
        let log = Arc::new(Recorded::default());
        let many = QUEUE * 8;
        let text: String = (0..many).map(|n| format!("{{\"event\":\"turn.end\",\"n\":{n}}}\n")).collect();
        let (done, finished) = mpsc::channel();
        let read = Arc::new(AtomicU64::new(0));
        let counting = Arc::clone(&read);
        struct Counted(std::io::Cursor<Vec<u8>>, Arc<AtomicU64>, Option<mpsc::Sender<()>>);
        impl Read for Counted {
            fn read(&mut self, into: &mut [u8]) -> std::io::Result<usize> {
                let size = self.0.read(into)?;
                self.1.fetch_add(size as u64, Ordering::SeqCst);
                if size == 0
                    && let Some(done) = self.2.take()
                {
                    let _ = done.send(());
                }
                Ok(size)
            }
        }
        let stream: Box<dyn Read + Send> = Box::new(Counted(std::io::Cursor::new(text.clone().into_bytes()), counting, Some(done)));
        assert!(output(Arc::clone(&held) as Arc<dyn Keep>, &log).read(vec![stream]));
        finished.recv_timeout(Duration::from_secs(10)).expect("read to its end while the writer was stuck");
        assert_eq!(read.load(Ordering::SeqCst), text.len() as u64);
        open.send(()).expect("let through");
        let counts = counted(&log);
        let number = |name: &str| -> usize {
            counts.split(' ').find_map(|field| field.strip_prefix(&format!("{name}="))).and_then(|count| count.parse().ok()).expect(name)
        };
        assert!(number("lost") > 0, "{counts}");
        assert_eq!(number("kept") + number("lost"), many, "{counts}");
    }

    #[test]
    fn the_day_is_the_utc_dates_in_a_file_of_its_own_family() {
        let dir = TempDir::new("home-output-files");
        let log = Arc::new(Recorded::default());
        let sink: Arc<dyn Sink> = Arc::clone(&log) as Arc<dyn Sink>;
        let mut out = Output::new(dir.path(), sink);
        out.clock = Arc::new(|| AT);
        assert!(out.read(streams(&["{\"event\":\"turn.end\"}\n"])));
        counted(&log);
        let path = dir.path().join("runtime-2026-11-06.log");
        assert_eq!(std::fs::read_to_string(&path).expect("the day's file"), format!("{AT} {{\"event\":\"turn.end\"}}\n"));
        #[cfg(unix)]
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(&path).expect("there").permissions()) & 0o777, 0o600);
        #[cfg(windows)]
        assert!(crate::home::private::look(&path).expect("there").private, "the person's alone");
    }

    /// The format the edge writes its lines in, which this reads: a change there fails here until it is read here too.
    #[test]
    fn the_edge_still_logs_one_json_object_a_line_named_by_its_event() {
        let edge = include_str!("../../../../../edge/src/log.ts");
        assert!(edge.contains("  console.log(logLine(event, fields));"), "the edge's logEvent changed");
        // The edge now writes any credential-shaped field as "redacted" first (`contentFreeFields`); the line is still `{ event, ...fields }`.
        assert!(edge.contains("  const safe = contentFreeFields(fields);"), "the edge's logLine changed");
        assert!(edge.contains("    return JSON.stringify({ event, ...safe });"), "the edge's logLine changed");
        assert!(edge.contains("  return JSON.stringify({ event, ...rest, event_field: shadowed });"), "the edge's logLine changed");
        assert!(edge.contains("export type LogFields = Readonly<Record<string, string | number | boolean | undefined>> & { readonly event?: never };"));
    }
}
