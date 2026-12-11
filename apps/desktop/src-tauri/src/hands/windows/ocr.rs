//! Windows' own text recognition (WinRT's `Windows.Media.Ocr`) of a grey picture held in memory (`read`): no file, no folder and no encoder, and
//! nothing it reads goes to a log. The engine reads in the first of the person's languages Windows reads text in, else in the first language it
//! reads at all (`pick`), and a PC with none says so (`Read::NoLanguage`). The system gives a line no place of its own, so each line's is the
//! smallest rectangle holding its words', in the picture's pixels from its top left (`boxed`); where that is in a window is the caller's to work
//! out, through the rectangle the picture covers (`model::on_screen`).

use std::sync::{Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use windows::Globalization::Language;
use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::{OcrEngine, OcrResult};
use windows::Storage::Streams::DataWriter;
use windows_future::{AsyncStatus, IAsyncOperation};

use super::super::commands::Unread;
use super::super::queue::Stop;
use super::apps::com_held;
use super::model::Rect;

/// The longest side of a picture given to recognition, below the engine's own limit: provisional, until the time a 4K window takes and the
/// smallest text read well are measured on real windows.
pub const RECOGNIZED_EDGE: u32 = 4096;
/// How long a recognition may run before it is let go: provisional, as above. A look's 15 s also hold its tree's 1.8 and its picture's 2.
pub const RECOGNIZE_TIME: Duration = Duration::from_secs(6);
/// How often a wait reads its stop and the recognition's state, as a picture's wait does.
const POLL: Duration = Duration::from_millis(25);

/// A line recognition read, and its place in the picture's pixels from the top left.
#[derive(Clone, PartialEq, Eq)]
pub struct Line {
    pub text: String,
    pub place: Rect,
}

// Its place and length alone: no recognized word reaches a message, a log or a failed test's output.
impl std::fmt::Debug for Line {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Line").field("place", &self.place).field("chars", &self.text.chars().count()).finish_non_exhaustive()
    }
}

/// What recognition gave.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Read {
    /// The lines read, in the engine's order; none when the picture holds no text it reads.
    Lines(Vec<Line>),
    /// This PC has no language Windows reads text in.
    NoLanguage,
}

/// Why nothing was read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failed {
    /// The call was stopped, before the recognition or while it was waited on.
    Stopped(Stop),
    /// The picture's longer side is past `longest_side`.
    TooLarge,
    /// The recognition ran past `RECOGNIZE_TIME`.
    TimedOut,
    /// Another recognition is waited on, or one let go still runs.
    Busy,
    /// The system failed a step, or the picture isn't the size it says.
    System,
}

// A look answers its stop as the stop and every other failure as `failed`, as a Mac's does.
impl From<Failed> for Unread {
    fn from(failed: Failed) -> Self {
        match failed {
            Failed::Stopped(stop) => Self::Stopped(stop),
            Failed::TooLarge | Failed::TimedOut | Failed::Busy | Failed::System => Self::Failed,
        }
    }
}

/// The longest side of a picture `read` takes: the engine's own limit, read from the system each time, held to `RECOGNIZED_EDGE`; `None` when
/// the engine can't be reached.
pub fn longest_side() -> Option<u32> {
    if !com_held() {
        return None;
    }
    OcrEngine::MaxImageDimension().ok().map(|most| most.min(RECOGNIZED_EDGE))
}

/// The lines Windows' own recognition reads in a grey picture of `width` x `height` (a byte a pixel, rows from the top, no padding), each with
/// its place in the picture; or that this PC has no language to read in. The caller's thread only waits, reading `stop` every 25 ms: a stop, or
/// `RECOGNIZE_TIME` gone, answers at once and lets the recognition go to run to its end, and while one is waited on or one let go still runs,
/// another is `Busy`.
pub fn read(grey: &[u8], width: u32, height: u32, stop: &dyn Fn() -> Option<Stop>) -> Result<Read, Failed> {
    read_by(&ThisPc, &SLOT, (grey, width, height), RECOGNIZE_TIME, stop)
}

/// The smallest rectangle holding every word's box (the system's, in the picture's pixels from its top left), rounded outward to whole pixels and
/// clipped to a picture of `width` x `height`. `None` for a line with no word, a box that is no number or of a negative size, or none inside.
fn boxed(words: &[windows::Foundation::Rect], (width, height): (u32, u32)) -> Option<Rect> {
    let mut edges: Option<(f64, f64, f64, f64)> = None;
    for word in words {
        let (x, y, across, down) = (f64::from(word.X), f64::from(word.Y), f64::from(word.Width), f64::from(word.Height));
        if ![x, y, across, down].iter().all(|part| part.is_finite()) || across < 0.0 || down < 0.0 {
            return None;
        }
        let (left, top, right, bottom) = edges.unwrap_or((x, y, x + across, y + down));
        edges = Some((left.min(x), top.min(y), right.max(x + across), bottom.max(y + down)));
    }
    let (left, top, right, bottom) = edges?;
    // Clamped to the picture before the casts, so each is a whole number of pixels within it.
    let (most_across, most_down) = (f64::from(width), f64::from(height));
    let rect = Rect::from_edges(
        left.clamp(0.0, most_across).floor() as i32,
        top.clamp(0.0, most_down).floor() as i32,
        right.clamp(0.0, most_across).ceil() as i32,
        bottom.clamp(0.0, most_down).ceil() as i32,
    );
    rect.visible().then_some(rect)
}

/// What the system offers for recognition, apart from the order a recognition takes it in (`read_by`), so the order, the choice of language and
/// every answer are tested with fakes.
trait Recognizing {
    type Language;
    type Engine;
    type Pending: Pending;
    /// Whether COM is held up for the run (`apps::com_held`): windows-rs keeps each WinRT factory it makes for the run, and COM unloads their
    /// code when the process's last apartment ends.
    fn held(&self) -> bool;
    /// The longest side of a picture it takes (`longest_side`).
    fn longest_side(&self) -> Option<u32>;
    /// An engine for the first of the person's languages it reads; `None` when it reads none of them.
    fn of_profile(&self) -> Option<Self::Engine>;
    /// The languages it reads, in its own order; `None` when they couldn't be listed.
    fn languages(&self) -> Option<Vec<Self::Language>>;
    fn of_language(&self, language: &Self::Language) -> Option<Self::Engine>;
    /// The recognition of a grey picture, started; `None` when the system refused the picture or the call.
    fn start(&self, engine: &Self::Engine, grey: &[u8], width: u32, height: u32) -> Option<Self::Pending>;
}

/// A recognition under way.
trait Pending {
    fn state(&self) -> State;
    /// What it read once `Done`, each line placed by `boxed` in a picture of `size`; `None` when the system failed to give it.
    fn lines(&self, size: (u32, u32)) -> Option<Vec<Line>>;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    Running,
    Done,
    /// Failed by the system, its work over.
    Ended,
}

/// The engine recognition reads with: the first of the person's languages the system reads, else the first language it reads at all, else
/// `Ok(None)`; `Err` when its languages couldn't be listed.
fn pick<R: Recognizing>(steps: &R) -> Result<Option<R::Engine>, Failed> {
    if let Some(engine) = steps.of_profile() {
        return Ok(Some(engine));
    }
    let languages = steps.languages().ok_or(Failed::System)?;
    Ok(languages.iter().find_map(|language| steps.of_language(language)))
}

/// The one recognition at a time: none, one being waited on, or one let go that the system may still be running.
enum Slot<P> {
    Free,
    Reading,
    LetGo(P),
}

/// The process's one recognition at a time.
static SLOT: Mutex<Slot<IAsyncOperation<OcrResult>>> = Mutex::new(Slot::Free);

// The slot, held by the recognition being waited on and given back on every way out of it, a panic included: free, or holding the one it let go.
struct Taken<'a, P> {
    slot: &'a Mutex<Slot<P>>,
    let_go: Option<P>,
}

impl<'a, P: Pending> Taken<'a, P> {
    fn take(slot: &'a Mutex<Slot<P>>) -> Result<Self, Failed> {
        let mut held = slot.lock().unwrap_or_else(PoisonError::into_inner);
        let busy = match &*held {
            Slot::Free => false,
            Slot::Reading => true,
            Slot::LetGo(pending) => pending.state() == State::Running,
        };
        if busy {
            return Err(Failed::Busy);
        }
        *held = Slot::Reading;
        Ok(Self { slot, let_go: None })
    }
}

impl<P> Drop for Taken<'_, P> {
    fn drop(&mut self) {
        *self.slot.lock().unwrap_or_else(PoisonError::into_inner) = self.let_go.take().map_or(Slot::Free, Slot::LetGo);
    }
}

// A recognition in its order, each step asked only once the one before let it go on: the stop, COM held, the picture's size against the engine's
// limit, the slot, the engine, then the wait. Nothing is made before the size is known to fit. One stopped or out of time is never cancelled: a
// cancel says it ended at once while the engine works on (measured on Windows 11), so it is let go as it runs and holds the slot until it ends.
fn read_by<R: Recognizing>(
    steps: &R,
    slot: &Mutex<Slot<R::Pending>>,
    (grey, width, height): (&[u8], u32, u32),
    limit: Duration,
    stop: &dyn Fn() -> Option<Stop>,
) -> Result<Read, Failed> {
    if let Some(stop) = stop() {
        return Err(Failed::Stopped(stop));
    }
    if !steps.held() {
        return Err(Failed::System);
    }
    if width.max(height) > steps.longest_side().ok_or(Failed::System)? {
        return Err(Failed::TooLarge);
    }
    if width == 0 || height == 0 || !u64::try_from(grey.len()).is_ok_and(|length| length == u64::from(width) * u64::from(height)) {
        return Err(Failed::System);
    }
    let mut taken = Taken::take(slot)?;
    let Some(engine) = pick(steps)? else {
        return Ok(Read::NoLanguage);
    };
    let pending = steps.start(&engine, grey, width, height).ok_or(Failed::System)?;
    match waited(&pending, (width, height), limit, stop) {
        Ok(lines) => Ok(Read::Lines(lines)),
        Err(failed @ (Failed::Stopped(_) | Failed::TimedOut)) => {
            taken.let_go = Some(pending);
            Err(failed)
        }
        Err(failed) => Err(failed),
    }
}

// The recognition's lines once the system has them. The stop is read first each time, so a stop is the answer even when the lines came with it,
// as a look's stop is; a stop, or `limit` gone, answers at once and leaves it running.
fn waited<P: Pending>(pending: &P, size: (u32, u32), limit: Duration, stop: &dyn Fn() -> Option<Stop>) -> Result<Vec<Line>, Failed> {
    let until = Instant::now() + limit;
    loop {
        if let Some(stop) = stop() {
            return Err(Failed::Stopped(stop));
        }
        match pending.state() {
            State::Done => return pending.lines(size).ok_or(Failed::System),
            State::Ended => return Err(Failed::System),
            State::Running => {}
        }
        if Instant::now() >= until {
            return Err(Failed::TimedOut);
        }
        thread::sleep(POLL.min(until.saturating_duration_since(Instant::now())));
    }
}

/// This PC's own recognition.
struct ThisPc;

impl Recognizing for ThisPc {
    type Language = Language;
    type Engine = OcrEngine;
    type Pending = IAsyncOperation<OcrResult>;

    fn held(&self) -> bool {
        com_held()
    }

    fn longest_side(&self) -> Option<u32> {
        longest_side()
    }

    // The system gives a null engine where it reads none of the person's languages, which windows-rs gives as an error: both are none.
    fn of_profile(&self) -> Option<OcrEngine> {
        OcrEngine::TryCreateFromUserProfileLanguages().ok()
    }

    fn languages(&self) -> Option<Vec<Language>> {
        OcrEngine::AvailableRecognizerLanguages().ok().map(|languages| languages.into_iter().collect())
    }

    fn of_language(&self, language: &Language) -> Option<OcrEngine> {
        OcrEngine::TryCreateFromLanguage(language).ok()
    }

    // The system's own copy of the pixels, made through a buffer with safe calls alone: grey, so no alpha byte is read and a quarter of the memory.
    fn start(&self, engine: &OcrEngine, grey: &[u8], width: u32, height: u32) -> Option<IAsyncOperation<OcrResult>> {
        let writer = DataWriter::new().ok()?;
        writer.WriteBytes(grey).ok()?;
        let buffer = writer.DetachBuffer().ok()?;
        let bitmap = SoftwareBitmap::CreateCopyFromBuffer(&buffer, BitmapPixelFormat::Gray8, i32::try_from(width).ok()?, i32::try_from(height).ok()?).ok()?;
        engine.RecognizeAsync(&bitmap).ok()
    }
}

impl Pending for IAsyncOperation<OcrResult> {
    fn state(&self) -> State {
        match self.Status() {
            Ok(AsyncStatus::Started) => State::Running,
            Ok(AsyncStatus::Completed) => State::Done,
            _ => State::Ended,
        }
    }

    // Each line's own words, never the result's whole text, which has no places.
    fn lines(&self, size: (u32, u32)) -> Option<Vec<Line>> {
        let result = self.GetResults().ok()?;
        let mut lines = Vec::new();
        for line in &result.Lines().ok()? {
            let words = line.Words().ok()?.into_iter().map(|word| word.BoundingRect().ok()).collect::<Option<Vec<_>>>()?;
            if let Some(place) = boxed(&words, size) {
                lines.push(Line { text: line.Text().ok()?.to_string_lossy(), place });
            }
        }
        Some(lines)
    }
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::sync::{Arc, MutexGuard};

    use windows::Foundation::Rect as Bounds;
    use windows::Win32::Foundation::{COLORREF, SIZE};
    use windows::Win32::Graphics::Gdi::{
        ANTIALIASED_QUALITY, BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CLIP_DEFAULT_PRECIS, CreateCompatibleDC, CreateDIBSection, CreateFontW, DEFAULT_CHARSET,
        DIB_RGB_COLORS, DeleteDC, DeleteObject, FW_NORMAL, GdiFlush, GetTextExtentPoint32W, OUT_DEFAULT_PRECIS, PatBlt, SelectObject, SetBkMode, SetTextColor,
        TRANSPARENT, TextOutW, WHITENESS,
    };
    use windows::core::w;

    use super::super::model;
    use super::*;

    const LINE: Line = Line { text: String::new(), place: Rect { x: 4, y: 6, width: 30, height: 10 } };

    fn line(text: &str, place: Rect) -> Line {
        Line { text: String::from(text), place }
    }

    fn word(x: f32, y: f32, width: f32, height: f32) -> Bounds {
        Bounds { X: x, Y: y, Width: width, Height: height }
    }

    #[test]
    fn a_lines_place_is_the_smallest_rectangle_holding_all_its_words() {
        let picture = (200, 100);
        let two = [word(10.0, 20.0, 30.0, 12.0), word(50.0, 18.0, 40.0, 16.0)];
        assert_eq!(boxed(&two, picture), Some(Rect { x: 10, y: 18, width: 80, height: 16 }), "the two words' union, not the first word's");
        assert_eq!(boxed(&two[1..], picture), Some(Rect { x: 50, y: 18, width: 40, height: 16 }));
        let fractions = [word(10.4, 20.6, 5.2, 3.1)];
        assert_eq!(boxed(&fractions, picture), Some(Rect::from_edges(10, 20, 16, 24)), "rounded outward: all of it");
        let over = [word(-5.0, 90.0, 20.0, 30.0)];
        assert_eq!(boxed(&over, picture), Some(Rect::from_edges(0, 90, 15, 100)), "clipped to the picture");
        assert_eq!(boxed(&[], picture), None, "a line with no word");
        for nothing in [
            [word(f32::NAN, 1.0, 2.0, 2.0)],
            [word(1.0, 1.0, f32::INFINITY, 2.0)],
            [word(1.0, 1.0, -2.0, 2.0)],
            [word(1.0, 1.0, 2.0, -2.0)],
            [word(200.0, 10.0, 5.0, 5.0)],
            [word(-9.0, -9.0, 5.0, 5.0)],
            [word(10.0, 100.0, 5.0, 5.0)],
            [word(10.0, 10.0, 0.0, 5.0)],
        ] {
            assert_eq!(boxed(&nothing, picture), None, "{:?}", (nothing[0].X, nothing[0].Y, nothing[0].Width, nothing[0].Height));
        }
        assert_eq!(boxed(&[word(1.0, 1.0, 2.0, 2.0), word(f32::NAN, 1.0, 1.0, 1.0)], picture), None, "one word that is no box spoils its line");
    }

    #[test]
    fn a_line_shows_its_place_and_length_and_never_its_words() {
        let shown = format!("{:?}", line("Ana's code", LINE.place));
        assert_eq!(shown, "Line { place: Rect { x: 4, y: 6, width: 30, height: 10 }, chars: 10, .. }");
        assert!(!shown.contains("Ana"));
    }

    #[test]
    fn a_look_answers_a_stop_as_the_stop_and_every_other_failure_as_failed() {
        assert_eq!(Unread::from(Failed::Stopped(Stop::Paused)), Unread::Stopped(Stop::Paused));
        assert_eq!(Unread::from(Failed::Stopped(Stop::Budget)), Unread::Stopped(Stop::Budget));
        for failed in [Failed::TooLarge, Failed::TimedOut, Failed::Busy, Failed::System] {
            assert_eq!(Unread::from(failed), Unread::Failed, "{failed:?}");
        }
    }

    // A recognition as a test describes it, shared with the slot that may keep it: its state, when its work is done by itself, and what it read.
    // As the system's, it runs until its work ends, whoever stopped waiting on it.
    #[derive(Clone)]
    struct Running(Arc<Mutex<Progress>>);

    struct Progress {
        state: State,
        done_at: Option<Instant>,
        lines: Option<Vec<Line>>,
    }

    impl Running {
        fn new(done_at: Option<Instant>, lines: Option<Vec<Line>>) -> Self {
            Self(Arc::new(Mutex::new(Progress { state: State::Running, done_at, lines })))
        }

        fn progress(&self) -> MutexGuard<'_, Progress> {
            self.0.lock().unwrap_or_else(PoisonError::into_inner)
        }

        // Its work done now, as the engine's ends by itself.
        fn finish(&self) {
            self.progress().done_at = Some(Instant::now());
        }

        // Failed by the system.
        fn end(&self) {
            self.progress().state = State::Ended;
        }
    }

    impl Pending for Running {
        fn state(&self) -> State {
            let mut progress = self.progress();
            if progress.state == State::Running && progress.done_at.is_some_and(|at| Instant::now() >= at) {
                progress.state = State::Done;
            }
            progress.state
        }

        fn lines(&self, size: (u32, u32)) -> Option<Vec<Line>> {
            assert_eq!(size, (4, 2), "placed in the picture it read");
            self.progress().lines.clone()
        }
    }

    // A system as a test describes it: each answer of its steps, and the steps asked of it in order.
    struct Fake {
        held: bool,
        side: Option<u32>,
        profile: bool,
        languages: Option<Vec<&'static str>>,
        makes: Vec<&'static str>,
        starts: Option<Running>,
        asked: RefCell<Vec<String>>,
    }

    impl Fake {
        // Reads at once, in the person's language, a picture of 4 x 2 with one line in it.
        fn plain() -> Self {
            Self {
                held: true,
                side: Some(4),
                profile: true,
                languages: Some(vec!["es-MX"]),
                makes: vec!["es-MX"],
                starts: Some(Running::new(Some(Instant::now()), Some(vec![LINE]))),
                asked: RefCell::default(),
            }
        }

        fn ask(&self, step: impl Into<String>) {
            self.asked.borrow_mut().push(step.into());
        }

        fn asked(&self, step: &str) -> bool {
            self.asked.borrow().iter().any(|asked| asked == step)
        }
    }

    impl Recognizing for Fake {
        type Language = &'static str;
        type Engine = &'static str;
        type Pending = Running;

        fn held(&self) -> bool {
            self.ask("held");
            self.held
        }

        fn longest_side(&self) -> Option<u32> {
            self.ask("side");
            self.side
        }

        fn of_profile(&self) -> Option<&'static str> {
            self.ask("profile");
            self.profile.then_some("profile")
        }

        fn languages(&self) -> Option<Vec<&'static str>> {
            self.ask("languages");
            self.languages.clone()
        }

        fn of_language(&self, language: &&'static str) -> Option<&'static str> {
            self.ask(format!("language {language}"));
            self.makes.contains(language).then_some(*language)
        }

        fn start(&self, engine: &&'static str, grey: &[u8], width: u32, height: u32) -> Option<Running> {
            self.ask(format!("start {engine}"));
            assert_eq!((grey, width, height), (PICTURE.as_slice(), 4, 2), "the picture as it was given");
            self.starts.clone()
        }
    }

    const PICTURE: [u8; 8] = [255, 255, 0, 255, 255, 0, 0, 255];

    fn never() -> Option<Stop> {
        None
    }

    fn read_with(fake: &Fake, slot: &Mutex<Slot<Running>>) -> Result<Read, Failed> {
        read_by(fake, slot, (&PICTURE, 4, 2), RECOGNIZE_TIME, &never)
    }

    fn slot_is_free(slot: &Mutex<Slot<Running>>) -> bool {
        matches!(*slot.lock().unwrap_or_else(PoisonError::into_inner), Slot::Free)
    }

    #[test]
    fn a_recognition_asks_each_step_in_order_and_gives_each_line() {
        let slot = Mutex::new(Slot::Free);
        let fake = Fake::plain();
        assert_eq!(read_with(&fake, &slot), Ok(Read::Lines(vec![LINE])));
        assert_eq!(*fake.asked.borrow(), ["held", "side", "profile", "start profile"]);
        assert!(slot_is_free(&slot), "given back");
        let empty = Fake { starts: Some(Running::new(Some(Instant::now()), Some(Vec::new()))), ..Fake::plain() };
        assert_eq!(read_with(&empty, &slot), Ok(Read::Lines(Vec::new())));
    }

    #[test]
    fn the_engine_reads_in_the_persons_language_else_the_first_the_system_reads_else_none() {
        let profile = Fake::plain();
        assert_eq!(pick(&profile), Ok(Some("profile")));
        assert!(!profile.asked("languages"), "the person's first");
        let first = Fake { profile: false, languages: Some(vec!["xx", "en-US", "es-MX"]), makes: vec!["es-MX", "en-US"], ..Fake::plain() };
        assert_eq!(pick(&first), Ok(Some("en-US")), "the first that makes an engine, in the system's order");
        assert_eq!(*first.asked.borrow(), ["profile", "languages", "language xx", "language en-US"]);
        for languages in [vec![], vec!["xx"]] {
            assert_eq!(pick(&Fake { profile: false, languages: Some(languages.clone()), makes: vec![], ..Fake::plain() }), Ok(None), "{languages:?}");
        }
        assert_eq!(pick(&Fake { profile: false, languages: None, ..Fake::plain() }), Err(Failed::System), "languages that couldn't be listed");
    }

    #[test]
    fn each_check_refuses_before_the_engine_is_made() {
        let slot = Mutex::new(Slot::Free);
        let stopped = Fake::plain();
        assert_eq!(read_by(&stopped, &slot, (&PICTURE, 4, 2), RECOGNIZE_TIME, &|| Some(Stop::Cancelled)), Err(Failed::Stopped(Stop::Cancelled)));
        assert!(stopped.asked.borrow().is_empty(), "nothing asked");
        let cases = [
            (Fake { held: false, ..Fake::plain() }, (4, 2), Failed::System, "held"),
            (Fake { side: None, ..Fake::plain() }, (4, 2), Failed::System, "side"),
            (Fake { side: Some(3), ..Fake::plain() }, (4, 2), Failed::TooLarge, "side"),
            (Fake { side: Some(3), ..Fake::plain() }, (2, 4), Failed::TooLarge, "side"),
            (Fake::plain(), (0, 2), Failed::System, "side"),
            (Fake::plain(), (4, 0), Failed::System, "side"),
            (Fake::plain(), (3, 2), Failed::System, "side"),
            (Fake::plain(), (4, 3), Failed::System, "side"),
        ];
        for (fake, (width, height), failed, last) in cases {
            assert_eq!(read_by(&fake, &slot, (&PICTURE, width, height), RECOGNIZE_TIME, &never), Err(failed), "{width} x {height}");
            assert_eq!(fake.asked.borrow().last().map(String::as_str), Some(last), "{failed:?} {width} x {height}: nothing asked after it");
            assert!(slot_is_free(&slot));
        }
        let at_the_most = Fake { side: Some(4), ..Fake::plain() };
        assert_eq!(read_with(&at_the_most, &slot), Ok(Read::Lines(vec![LINE])), "a side at the most is read");
    }

    #[test]
    fn a_pc_with_no_language_says_so_and_a_failed_step_is_failed() {
        let slot = Mutex::new(Slot::Free);
        let none = Fake { profile: false, languages: Some(Vec::new()), ..Fake::plain() };
        assert_eq!(read_with(&none, &slot), Ok(Read::NoLanguage));
        assert!(!none.asked("start profile"), "nothing started");
        let unlisted = Fake { profile: false, languages: None, ..Fake::plain() };
        assert_eq!(read_with(&unlisted, &slot), Err(Failed::System));
        let refused = Fake { starts: None, ..Fake::plain() };
        assert_eq!(read_with(&refused, &slot), Err(Failed::System));
        let ended = Running::new(None, None);
        ended.end();
        assert_eq!(read_with(&Fake { starts: Some(ended), ..Fake::plain() }, &slot), Err(Failed::System), "failed by the system");
        let unread = Running::new(Some(Instant::now()), None);
        assert_eq!(read_with(&Fake { starts: Some(unread), ..Fake::plain() }, &slot), Err(Failed::System), "done, but no lines given");
        assert!(slot_is_free(&slot), "nothing let go");
    }

    // A stop answers at once, and the recognition it stopped waiting on keeps the slot for as long as its work runs: freed at the stop, the
    // next would start a second engine and a second copy of the picture beside it.
    #[test]
    fn a_stop_while_it_reads_answers_at_once_and_the_one_let_go_holds_the_slot_until_its_work_ends() {
        let slot = Mutex::new(Slot::Free);
        // Done by itself only after 2 s, so a stop not read in the wait gives its lines instead.
        let running = Running::new(Some(Instant::now() + Duration::from_secs(2)), Some(vec![LINE]));
        let fake = Fake { starts: Some(running.clone()), ..Fake::plain() };
        let asked = Cell::new(0);
        let stop = || {
            asked.set(asked.get() + 1);
            (asked.get() > 1).then_some(Stop::Paused)
        };
        let began = Instant::now();
        assert_eq!(read_by(&fake, &slot, (&PICTURE, 4, 2), RECOGNIZE_TIME, &stop), Err(Failed::Stopped(Stop::Paused)));
        assert!(began.elapsed() < Duration::from_millis(100), "at once: {:?}", began.elapsed());
        assert!(fake.asked("start profile"), "started, then stopped in the wait");
        assert_eq!(running.state(), State::Running, "left to run");
        for _ in 0..3 {
            let next = Fake::plain();
            assert_eq!(read_with(&next, &slot), Err(Failed::Busy), "the one let go still runs");
            assert!(!next.asked("profile"), "no engine made while it runs");
            thread::sleep(POLL);
        }
        running.finish();
        assert_eq!(read_with(&Fake::plain(), &slot), Ok(Read::Lines(vec![LINE])), "the next once its work ended");
        assert!(slot_is_free(&slot));
    }

    // Past its limit a recognition is `TimedOut` and let go, and keeps the slot until its work ends by itself, at the time it takes.
    #[test]
    fn a_recognition_past_its_limit_is_let_go_and_holds_the_slot_until_its_work_ends() {
        let slot = Mutex::new(Slot::Free);
        // Done by itself 500 ms in, past a limit of 100 ms.
        let done_at = Instant::now() + Duration::from_millis(500);
        let running = Running::new(Some(done_at), Some(vec![LINE]));
        let fake = Fake { starts: Some(running.clone()), ..Fake::plain() };
        let began = Instant::now();
        assert_eq!(read_by(&fake, &slot, (&PICTURE, 4, 2), Duration::from_millis(100), &never), Err(Failed::TimedOut));
        assert!((Duration::from_millis(100)..Duration::from_millis(400)).contains(&began.elapsed()), "{:?}", began.elapsed());
        assert_eq!(read_with(&Fake::plain(), &slot), Err(Failed::Busy), "its work still runs");
        thread::sleep(done_at.saturating_duration_since(Instant::now()));
        assert_eq!(read_with(&Fake::plain(), &slot), Ok(Read::Lines(vec![LINE])), "the next once its work ended");
        assert_eq!(running.state(), State::Done, "it ran to its end");
    }

    #[test]
    fn one_recognition_at_a_time() {
        let slot = Mutex::new(Slot::Free);
        let taken = Taken::take(&slot).expect("the slot");
        let next = Fake::plain();
        assert_eq!(read_with(&next, &slot), Err(Failed::Busy), "while one is waited on");
        assert!(!next.asked("profile"));
        drop(taken);
        assert!(slot_is_free(&slot), "given back");
        let panicked = std::panic::catch_unwind(|| {
            let _taken = Taken::<Running>::take(&slot).expect("the slot");
            panic!("a recognition that panics");
        });
        assert!(panicked.is_err());
        assert!(slot_is_free(&slot), "given back by one that panicked");
    }

    // Nothing of a recognition touches a disk or a log, and COM is held up before any WinRT factory is made.
    #[test]
    fn a_recognition_is_in_memory_logs_nothing_and_holds_com_up_first() {
        let code = include_str!("ocr.rs").split("#[cfg(test)]").next().expect("the module's code");
        for named in ["std::fs", "fs::", "File", "Path", "path::", "log::", "eprintln!", "println!", "dbg!"] {
            assert!(!code.contains(named), "{named}");
        }
        let item = |start: &str| code.split(start).nth(1).and_then(|rest| rest.split("\n}\n").next()).unwrap_or_else(|| panic!("{start}"));
        let side = item("pub fn longest_side(");
        assert!(side.find("com_held()").is_some_and(|held| side.find("OcrEngine::").is_some_and(|engine| held < engine)), "{side}");
        assert!(item("impl Recognizing for ThisPc {").contains("fn held(&self) -> bool {\n        com_held()\n    }"));
        assert!(item("pub fn read(").contains("read_by(&ThisPc, &SLOT, (grey, width, height), RECOGNIZE_TIME, stop)"));
        let pending = item("impl Pending for IAsyncOperation<OcrResult> {");
        assert!(pending.contains("line.Words()") && !pending.contains("result.Text()"), "each line's words, never the whole text");
        assert!(!code.contains("Cancel("), "never cancelled: a cancel ends its status at once, not its work, and the slot would free early");
    }

    // Whether this PC reads text: one with no language passes each test that needs one with a line saying so, unless SYLO_TEST_OCR is set, which
    // says it has one and every such test must run.
    fn reads_here() -> bool {
        assert!(com_held(), "COM held up before the factory is made");
        let languages = OcrEngine::AvailableRecognizerLanguages().and_then(|languages| languages.Size()).unwrap_or(0);
        if languages > 0 {
            return true;
        }
        assert!(std::env::var_os("SYLO_TEST_OCR").is_none(), "SYLO_TEST_OCR is set, and this PC has no language for text recognition");
        eprintln!("no language for text recognition on this PC: not read");
        false
    }

    /// Held while a test reads through the process's one recognition at a time (`SLOT`).
    static ONE_READ: Mutex<()> = Mutex::new(());

    fn one_read() -> MutexGuard<'static, ()> {
        ONE_READ.lock().unwrap_or_else(PoisonError::into_inner)
    }

    // A white picture of `width` x `height` with each text drawn in black at 24 pixels at its place, as one grey byte a pixel, and the rectangle
    // each text's cell covers.
    #[allow(unsafe_code)]
    fn drawn(width: i32, height: i32, texts: &[(&str, i32, i32)]) -> (Vec<u8>, Vec<Rect>) {
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..BITMAPINFOHEADER::default()
            },
            ..BITMAPINFO::default()
        };
        let mut bits: *mut c_void = std::ptr::null_mut();
        // SAFETY: a header for 32-bit rows from the top, which needs no context, and room for the address of its pixels, valid until it is deleted.
        let bitmap = unsafe { CreateDIBSection(None, &raw const info, DIB_RGB_COLORS, &raw mut bits, None, 0) }.expect("a bitmap");
        // SAFETY: no context asks for one compatible with the screen, deleted below.
        let context = unsafe { CreateCompatibleDC(None) };
        let (weight, face) = (FW_NORMAL.0.cast_signed(), w!("Arial"));
        // SAFETY: the font's numbers and a constant name; deleted below.
        let font =
            unsafe { CreateFontW(-24, 0, 0, 0, weight, 0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, ANTIALIASED_QUALITY, 0, face) };
        let mut places = Vec::new();
        // SAFETY: the context, bitmap and font made above, each selected while drawn with and put back before it is deleted; the bitmap's pixels
        // are read once GDI has finished drawing, `width` x `height` x 4 bytes as its header says.
        let pixels = unsafe {
            let first_bitmap = SelectObject(context, bitmap.into());
            let first_font = SelectObject(context, font.into());
            PatBlt(context, 0, 0, width, height, WHITENESS).as_bool();
            SetBkMode(context, TRANSPARENT);
            SetTextColor(context, COLORREF(0));
            for (text, x, y) in texts {
                let wide: Vec<u16> = text.encode_utf16().collect();
                TextOutW(context, *x, *y, &wide).as_bool();
                let mut size = SIZE::default();
                GetTextExtentPoint32W(context, &wide, &raw mut size).as_bool();
                places.push(Rect { x: *x, y: *y, width: size.cx, height: size.cy });
            }
            GdiFlush().as_bool();
            let pixels = std::slice::from_raw_parts(bits.cast::<u8>(), (width * height * 4).unsigned_abs() as usize).to_vec();
            SelectObject(context, first_font);
            SelectObject(context, first_bitmap);
            DeleteObject(font.into()).as_bool();
            DeleteDC(context).as_bool();
            DeleteObject(bitmap.into()).as_bool();
            pixels
        };
        let size = (width.unsigned_abs(), height.unsigned_abs());
        (model::grey(&pixels, size, size), places)
    }

    fn grown(rect: Rect, by: i32) -> Rect {
        Rect { x: rect.x - by, y: rect.y - by, width: rect.width + 2 * by, height: rect.height + 2 * by }
    }

    fn within(inner: Rect, outer: Rect) -> bool {
        inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height
    }

    // Plain words any engine for a Latin script reads as drawn: Arial draws l and I alike, which only a word it knows, as "Hola", tells apart.
    const TEXTS: [(&str, i32, i32); 2] = [("Hola mundo", 40, 40), ("Casa roja 2048", 60, 130)];

    #[test]
    fn words_drawn_in_a_picture_are_read_back_each_line_where_it_was_drawn() {
        if !reads_here() {
            return;
        }
        let _one = one_read();
        let (grey, drawn_at) = drawn(400, 200, &TEXTS);
        let Ok(Read::Lines(lines)) = read(&grey, 400, 200, &never) else { panic!("lines read") };
        assert_eq!(lines.len(), 2, "{lines:?}");
        for ((text, ..), place) in TEXTS.into_iter().zip(drawn_at) {
            let found = lines.iter().find(|line| line.text == text).unwrap_or_else(|| panic!("{text} read: {lines:?}"));
            assert!(within(found.place, grown(place, 4)), "{text}: read at {:?}, drawn at {place:?}", found.place);
            assert!(found.place.width * 4 > place.width * 3, "{text}: all of its words, {:?} of {place:?}", found.place);
            assert!(found.place.contains(place.middle()), "{text}: {:?} holds the middle of {place:?}", found.place);
        }
    }

    #[test]
    fn an_empty_white_picture_gives_no_line() {
        if !reads_here() {
            return;
        }
        let _one = one_read();
        assert_eq!(read(&vec![255; 320 * 240], 320, 240, &never), Ok(Read::Lines(Vec::new())));
    }

    #[test]
    fn a_picture_one_pixel_past_the_longest_side_is_refused() {
        if !reads_here() {
            return;
        }
        let _one = one_read();
        let side = longest_side().expect("the engine's limit");
        let most = OcrEngine::MaxImageDimension().expect("the engine's own");
        assert_eq!(side, most.min(RECOGNIZED_EDGE));
        assert_eq!(read(&vec![255; side as usize + 1], side + 1, 1, &never), Err(Failed::TooLarge));
        assert_eq!(read(&vec![255; side as usize + 1], 1, side + 1, &never), Err(Failed::TooLarge));
        assert_eq!(read(&vec![255; side as usize], side, 1, &never), Ok(Read::Lines(Vec::new())), "at the most");
    }

    // Sixty lines of words, three to a row 1200 pixels apart and a row every 100: what a full screen of text gives the engine to read.
    fn many_lines() -> Vec<(String, i32, i32)> {
        (0..60).map(|row| (format!("Linea {row} con texto de prueba 1234"), 40 + (row % 3) * 1200, 40 + (row / 3) * 100)).collect()
    }

    // A stop answers within 100 ms, and the recognition it stopped waiting on runs on in the slot: a read 5 ms after it is `Busy`, where one
    // freed at the stop would start a second engine beside it. A full screen of text takes the engine some 50 ms (measured on Windows 11), and a
    // cancel ends its status within microseconds, so the pause tells the two apart.
    #[test]
    fn a_stop_in_the_wait_answers_within_100_ms_and_the_one_let_go_holds_the_slot_until_its_work_ends() {
        if !reads_here() {
            return;
        }
        let _one = one_read();
        let texts = many_lines();
        let (full, _) = drawn(1920, 1080, &texts.iter().map(|(text, x, y)| (text.as_str(), *x, *y)).collect::<Vec<_>>());
        let (grey, _) = drawn(400, 200, &TEXTS);
        let asked = Cell::new(0);
        let stopped_at = Cell::new(None);
        let stop = || {
            asked.set(asked.get() + 1);
            // Not before the recognition starts, then at once in its wait.
            (asked.get() > 1).then(|| {
                stopped_at.set(stopped_at.get().or_else(|| Some(Instant::now())));
                Stop::Cancelled
            })
        };
        assert_eq!(read(&full, 1920, 1080, &stop), Err(Failed::Stopped(Stop::Cancelled)));
        let answered = stopped_at.get().expect("stopped in the wait").elapsed();
        assert!(answered < Duration::from_millis(100), "{answered:?}");
        thread::sleep(Duration::from_millis(5));
        assert_eq!(read(&grey, 400, 200, &never), Err(Failed::Busy), "the one let go still runs");
        let let_go = Instant::now();
        let after = loop {
            match read(&grey, 400, 200, &never) {
                Err(Failed::Busy) if let_go.elapsed() < Duration::from_secs(10) => thread::sleep(POLL),
                after => break after,
            }
        };
        let Ok(Read::Lines(lines)) = after else { panic!("lines read after the one stopped: {after:?}") };
        assert_eq!(lines.len(), 2, "{lines:?}");
    }

    // The process's CPU time so far.
    #[allow(unsafe_code)]
    fn cpu() -> Duration {
        use windows::Win32::Foundation::FILETIME;
        use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
        let (mut created, mut exited, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
        // SAFETY: this process's own pseudo handle and room for the four times the call writes.
        unsafe { GetProcessTimes(GetCurrentProcess(), &raw mut created, &raw mut exited, &raw mut kernel, &raw mut user) }.expect("the times");
        let ticks = |time: FILETIME| (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
        Duration::from_nanos((ticks(kernel) + ticks(user)) * 100)
    }

    // The pixel formats the engine takes, what an engine costs, how long a 1080p and a 4K picture take, and what a cancel does: numbers alone.
    #[test]
    #[ignore = "timings on this PC, run by hand"]
    fn timings_on_this_pc() {
        assert!(reads_here(), "a language to read in");
        let _one = one_read();
        let made = Instant::now();
        let engine = OcrEngine::TryCreateFromUserProfileLanguages().expect("an engine");
        eprintln!("first engine: {:?}", made.elapsed());
        let made = Instant::now();
        for _ in 0..10 {
            drop(OcrEngine::TryCreateFromUserProfileLanguages().expect("an engine"));
        }
        eprintln!("an engine after: {:?}", made.elapsed() / 10);
        eprintln!(
            "most side: {:?}, languages: {}",
            OcrEngine::MaxImageDimension(),
            OcrEngine::AvailableRecognizerLanguages().and_then(|all| all.Size()).unwrap_or(0)
        );
        let (grey, _) = drawn(400, 200, &TEXTS);
        let bgra: Vec<u8> = grey.iter().flat_map(|shade| [*shade, *shade, *shade, 255]).collect();
        let formats = [
            ("Gray8", BitmapPixelFormat::Gray8, grey.clone()),
            ("Bgra8", BitmapPixelFormat::Bgra8, bgra.clone()),
            ("Rgba8", BitmapPixelFormat::Rgba8, bgra),
            ("Gray16", BitmapPixelFormat::Gray16, grey.iter().flat_map(|shade| [*shade, *shade]).collect()),
            ("Nv12", BitmapPixelFormat::Nv12, [grey.as_slice(), &vec![128; grey.len() / 2]].concat()),
            ("Yuy2", BitmapPixelFormat::Yuy2, grey.chunks(2).flat_map(|pair| [pair[0], 128, pair[1], 128]).collect()),
        ];
        for (name, format, pixels) in formats {
            let writer = DataWriter::new().expect("a writer");
            writer.WriteBytes(&pixels).expect("written");
            let bitmap = SoftwareBitmap::CreateCopyFromBuffer(&writer.DetachBuffer().expect("a buffer"), format, 400, 200);
            let lines = bitmap.and_then(|bitmap| engine.RecognizeAsync(&bitmap)).and_then(|pending| pending.join()).and_then(|result| result.Lines()?.Size());
            eprintln!("{name}: {lines:?}");
        }
        let texts = many_lines();
        let texts: Vec<(&str, i32, i32)> = texts.iter().map(|(text, x, y)| (text.as_str(), *x, *y)).collect();
        for (width, height) in [(1920, 1080), (3840, 2160)] {
            let (grey, _) = drawn(width, height, &texts);
            let (width, height) = (width.unsigned_abs(), height.unsigned_abs());
            let (began, spent) = (Instant::now(), cpu());
            let lines = match read(&grey, width, height, &never) {
                Ok(Read::Lines(lines)) => lines.len(),
                other => panic!("{other:?}"),
            };
            let (took, used) = (began.elapsed(), cpu().saturating_sub(spent));
            eprintln!("{width} x {height}: {lines} lines in {took:?}, {used:?} of CPU");
            // CPU spent after the cancel as much as a whole recognition's says the cancel let go of the work, and none that it stopped it.
            for after in [Duration::ZERO, took / 2] {
                let started = ThisPc.start(&engine, &grey, width, height).expect("started");
                thread::sleep(after);
                let (cancelled, spent) = (Instant::now(), cpu());
                started.Cancel().expect("cancelled");
                while started.state() == State::Running {
                    thread::sleep(Duration::from_millis(1));
                }
                let (ended, state) = (cancelled.elapsed(), started.state());
                thread::sleep(took * 2);
                eprintln!("cancelled {after:?} in: {state:?} after {ended:?}; CPU in the {:?} after: {:?}", took * 2, cpu().saturating_sub(spent));
            }
        }
    }
}
