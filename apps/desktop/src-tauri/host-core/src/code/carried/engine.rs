//! A PDF's pages as a PDF engine reads them: every glyph a page draws, in the order it is drawn, with where it is and the Unicode its font gives it.
//!
//! The byte reader of [`super::pdf`] reads a file as bytes, and a viewer reads it as an engine does (page tree, resources, fonts and their encodings,
//! the text matrix, forms, annotation appearances), so the two disagree wherever a file is built for the difference. This is the engine's reading, taken
//! from `hayro-interpret`, a pure-Rust interpreter that calls a device for each run of glyphs. What is understood is decided on it:
//!
//! - a glyph with no Unicode (a font with no `ToUnicode` that is a CID font, or whose names the Adobe Glyph List does not know), a Type3 glyph (its
//!   shape is a program, its name a label), and a character that stands for no letter (private use, the replacement character, a control character)
//!   are **not understood**: a viewer draws something the host cannot read;
//! - a font that could not be loaded, an annotation whose appearance could not be drawn, a page tree the engine could not follow, a panic of the
//!   engine and a budget that ran out are not understood either.
//!
//! A reader may read what is drawn in more than one order, so [`Seen::readings`] gives the order it was drawn in, the order a line reads in (by baseline,
//! then along the baseline, in the direction the text runs), and the order a column reads in, each with a kerning gap as a space and as nothing, and
//! the lines apart and glued. The glyphs are the pieces, so a secret found in any of them is cut out of the page text wherever those glyphs stand.

use std::panic::{AssertUnwindSafe, catch_unwind, resume_unwind};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use hayro_interpret::font::{Glyph, GlyphRun};
use hayro_interpret::hayro_cmap::BfString;
use hayro_interpret::hayro_syntax::Pdf;
use hayro_interpret::{
    BlendMode, ClipPath, Context, Device, DrawMode, DrawProps, Image, ImageDrawProps, InterpreterCache, InterpreterSettings, SoftMask, interpret_page,
};
use icu_normalizer::ComposingNormalizerBorrowed;
use kurbo::{Affine, BezPath, Point, Rect};

use super::Unreadable;
use super::budget::Budget;
use super::segments::Segments;

/// The most pages a file may have, and the most glyphs one may draw: a file that has more asks more than a file may.
const MAX_PAGES: usize = 5_000;
const MAX_GLYPHS: usize = 600_000;
/// What a callback of the engine is charged: a path or a clip costs little, and a look at the clock is made at each of them.
const CALL: usize = 64;
/// How many calls pass between two looks at the clock and the person's Pause. Each call is the engine's own work on a page, a form or a glyph (a form
/// that is drawn many times is unpacked and run every time), so the engine is never more than one call from a look.
const LOOK: usize = 1;
/// The longest the engine may take on one file, whatever the file's own budget has left: the page's content, its forms, patterns and glyph procedures
/// are programs that a file writes, and a file that runs them for this long is not worth the rest of the check.
// A test build's is a ceiling a loaded host does not reach before the memory cap the tests name (see `budget::TIME`).
const ENGINE_TIME: Duration = if cfg!(test) { Duration::from_secs(100) } else { Duration::from_secs(5) };
/// The height of a glyph's em at which text is too small or too large to be a reading at all, and the largest coordinate that is one.
const MAX_COORD: f64 = 1.0e7;

/// A panic that the device raises to end the interpretation when the budget has run out; the engine's own panics are told apart from it.
struct Ended;

/// Where a glyph is, in the frame of the direction its text runs in.
#[derive(Clone, Copy)]
struct Place {
    /// The direction the text runs in, in steps of three degrees.
    way: i16,
    /// Along the baseline and across it, in that frame (across grows upward in it).
    along: f64,
    across: f64,
    /// The em, and how far the glyph advances, both in page units.
    size: f64,
    advance: f64,
}

/// What the engine drew on a page, glyph by glyph in the order it was drawn.
pub(super) struct Seen {
    texts: Vec<String>,
    places: Vec<Place>,
    /// Where each page's glyphs end in `texts`.
    pages: Vec<usize>,
    /// Whether every glyph and every part of the interpretation was understood.
    pub understood: bool,
    /// How many glyphs the pages draw.
    pub glyphs: usize,
}

struct Gather<'a> {
    budget: &'a Budget<'a>,
    /// When the engine's own time on this file is up.
    until: Instant,
    texts: Vec<String>,
    places: Vec<Place>,
    understood: bool,
    calls: usize,
    full: bool,
}

impl Gather<'_> {
    // What each call of the engine costs. A form that the page draws always calls the device (it pushes its clip), as does a glyph run, a path, a
    // picture and a group, so a file that makes the engine do more and more work, whatever it nests, is stopped here, with the clock and the person's
    // Pause looked at as often as work is done.
    fn spend(&mut self, units: usize) {
        self.calls += 1;
        if self.budget.charge(units).is_err() || (self.calls.is_multiple_of(LOOK) && (self.budget.look().is_err() || Instant::now() >= self.until)) {
            resume_unwind(Box::new(Ended));
        }
    }
}

// The private-use characters that Word and other producers write bullets and check marks as, through the Symbol and Wingdings fonts (`U+F0xx`, the
// font's own code plus `F000`). They are the whole of the private use that is let through: a font maps its private use to any shape it likes, and a
// token has more than twenty different characters, so six shapes cannot draw one.
const BULLETS: [char; 6] = ['\u{f0b7}', '\u{f0a7}', '\u{f0d8}', '\u{f0fc}', '\u{f076}', '\u{f06e}'];

// What a glyph's text is when it stands for something a person reads: not empty, and no character of private use (a bullet apart), no replacement
// character and no control character.
fn readable(text: &str) -> bool {
    let letter = |c: char| {
        !c.is_control() && c != '\u{fffd}' && (BULLETS.contains(&c) || !matches!(u32::from(c), 0xe000..=0xf8ff | 0xf0000..=0xffffd | 0x100000..=0x10fffd))
    };
    !text.is_empty() && text.chars().all(|c| c == ' ' || c == '\t' || letter(c))
}

fn nfkc(text: &str) -> String {
    ComposingNormalizerBorrowed::new_nfkc().normalize(text).into_owned()
}

impl Device<'_> for Gather<'_> {
    fn draw_path(&mut self, _: &BezPath, _: DrawProps<'_>, _: &DrawMode) {
        self.spend(CALL);
    }

    fn push_clip_path(&mut self, _: &ClipPath) {
        self.spend(CALL);
    }

    fn push_transparency_group(&mut self, _: f32, _: Option<SoftMask<'_>>, _: BlendMode) {
        self.spend(CALL);
    }

    fn draw_glyph_run(&mut self, run: &GlyphRun<'_, '_>, props: DrawProps<'_>, _: &DrawMode) {
        self.spend(CALL + run.glyphs().len() * 8);
        for glyph in run.glyphs() {
            if self.texts.len() >= MAX_GLYPHS {
                self.full = true;
                self.understood = false;
                return;
            }
            let (unicode, advance) = match &**glyph {
                Glyph::Outline(outline) => (outline.as_unicode(), outline.advance_width()),
                Glyph::Type3(shape) => {
                    // A shape that a program draws is no letter: the name or map that goes with it says what it is meant to be, and nothing checks it.
                    self.understood = false;
                    (shape.as_unicode(), None)
                }
            };
            let text = match unicode {
                Some(BfString::Char(c)) => c.to_string(),
                Some(BfString::String(text)) => text,
                None => String::new(),
            };
            if !readable(&text) {
                self.understood = false;
            }
            let moved = props.transform * glyph.transform();
            let origin = moved * Point::ZERO;
            let em = moved * Point::new(0.0, 1000.0);
            let across_em = (em.x - origin.x, em.y - origin.y);
            let size = across_em.0.hypot(across_em.1);
            let toward = {
                // The way the text runs: the glyph's x axis (the engine does not say that a font runs down the page, so a vertical font is read by its
                // columns, below, as any text that runs down the page is).
                let end = moved * Point::new(1000.0, 0.0);
                (end.x - origin.x, end.y - origin.y)
            };
            let angle = toward.1.atan2(toward.0).to_degrees();
            let (x, y) = (origin.x, origin.y);
            if !(x.is_finite() && y.is_finite() && angle.is_finite() && size.is_finite()) || x.abs() > MAX_COORD || y.abs() > MAX_COORD {
                self.understood = false;
            }
            let way = if angle.is_finite() { (angle / 3.0).round() as i16 % 120 } else { 0 };
            let radians = f64::from(way) * 3.0_f64.to_radians();
            let (sin, cos) = radians.sin_cos();
            let (x, y) = if x.is_finite() && y.is_finite() { (x.clamp(-MAX_COORD, MAX_COORD), y.clamp(-MAX_COORD, MAX_COORD)) } else { (0.0, 0.0) };
            let size = if size.is_finite() { size.abs().min(MAX_COORD) } else { 0.0 };
            // The em is in page units per 1000 glyph units, since the glyph's transform scales by 1/1000: the em is what 1000 units come to.
            let advance = f64::from(advance.unwrap_or(0.0)) / 1000.0 * size;
            self.places.push(Place { way, along: x * cos + y * sin, across: -x * sin + y * cos, size, advance });
            // A glyph that stands for nothing a person reads is shown as the replacement character, so the page text says where it was.
            self.texts.push(if readable(&text) { nfkc(&text) } else { "\u{fffd}".to_owned() });
        }
    }

    fn pop_clip(&mut self) {
        self.spend(1);
    }

    fn pop_transparency_group(&mut self) {
        self.spend(1);
    }

    fn draw_image(&mut self, _: Image<'_, '_>, _: ImageDrawProps<'_>) {
        self.spend(CALL);
    }
}

/// Reads `bytes` as an engine does. `Ok(None)` is a file the engine could not open (it is not understood); an `Err` is a budget that ran out or a file
/// that asks more than a file may.
pub(super) fn read(bytes: &[u8], budget: &Budget<'_>) -> Result<Option<Seen>, Unreadable> {
    read_within(bytes, budget, ENGINE_TIME)
}

/// [`read`], with the engine given `time` for the file.
#[cfg(test)]
pub(super) fn read_for_test(bytes: &[u8], budget: &Budget<'_>, time: Duration) -> Result<Option<Seen>, Unreadable> {
    read_within(bytes, budget, time)
}

fn read_within(bytes: &[u8], budget: &Budget<'_>, time: Duration) -> Result<Option<Seen>, Unreadable> {
    let doubt = Arc::new(AtomicBool::new(false));
    let settings = {
        let doubt = Arc::clone(&doubt);
        InterpreterSettings { warning_sink: Arc::new(move |_| doubt.store(true, Ordering::Relaxed)), ..InterpreterSettings::default() }
    };
    let mut gather = Gather { budget, until: Instant::now() + time, texts: Vec::new(), places: Vec::new(), understood: true, calls: 0, full: false };
    let mut pages: Vec<usize> = Vec::new();
    let outcome = catch_unwind(AssertUnwindSafe(|| -> Result<bool, Unreadable> {
        let Ok(pdf) = Pdf::new(bytes.to_vec()) else { return Ok(false) };
        let all = pdf.pages();
        if all.len() > MAX_PAGES {
            return Err(Unreadable);
        }
        let cache = InterpreterCache::new();
        for page in all.iter() {
            // A page's content costs what it is long, however many pages share it, and the clock is looked at between pages.
            budget.charge(page.page_stream().map_or(0, <[u8]>::len) + 1024)?;
            budget.look()?;
            if Instant::now() >= gather.until {
                return Err(Unreadable);
            }
            let (width, height) = page.render_dimensions();
            let bounds = Rect::new(0.0, 0.0, f64::from(width.max(1.0)), f64::from(height.max(1.0)));
            let mut context = Context::new(Affine::IDENTITY, bounds, &cache, pdf.xref(), settings.clone());
            interpret_page(page, &mut context, &mut gather);
            pages.push(gather.texts.len());
            if gather.full {
                return Ok(false);
            }
        }
        Ok(true)
    }));
    budget.check()?;
    let opened = match outcome {
        Ok(Ok(opened)) => opened,
        Ok(Err(Unreadable)) => return Err(Unreadable),
        Err(payload) if payload.is::<Ended>() => return Err(Unreadable),
        // The engine failed on this file: whatever it had drawn so far is read, and the file is not understood.
        Err(_) => false,
    };
    if !opened && gather.texts.is_empty() && pages.is_empty() {
        return Ok(None);
    }
    // A file the engine finds no page in is a file it did not follow, however many streams the byte reader sees in it.
    let understood = opened && gather.understood && !pages.is_empty() && !doubt.load(Ordering::Relaxed);
    let glyphs = gather.texts.len();
    Ok(Some(Seen { texts: gather.texts, places: gather.places, pages, understood, glyphs }))
}

// The gap before a glyph that follows another on a line: a space between words, or nothing.
fn spaced(before: Place, after: Place) -> bool {
    let end = before.along + before.advance;
    after.along - end > 0.15 * after.size.max(before.size)
}

/// Whether `after` goes on the line that `before` is on.
fn same_line(before: Place, after: Place) -> bool {
    before.way == after.way
        && (after.across - before.across).abs() <= 0.5 * after.size.max(before.size).max(f64::MIN_POSITIVE)
        && after.along >= before.along - 0.5 * before.size
}

impl Seen {
    /// The text of glyph `index`, and where the page text puts a line break or a space before it when it follows `previous`.
    fn before(&self, previous: Option<usize>, index: usize) -> &'static str {
        match previous {
            None => "",
            Some(last) if same_line(self.places[last], self.places[index]) => {
                if spaced(self.places[last], self.places[index]) {
                    " "
                } else {
                    ""
                }
            }
            Some(_) => "\n",
        }
    }

    /// The glyph pieces and what stands before each, in the order it was drawn.
    pub(super) fn pieces(&self) -> Vec<String> {
        self.texts.clone()
    }

    fn page(&self, page: usize) -> std::ops::Range<usize> {
        let from = if page == 0 { 0 } else { self.pages[page - 1] };
        from..self.pages[page]
    }

    /// The glyphs of a page that a line read: in the frame of the way each runs, the glyphs on one baseline, along it, and the lines from the top
    /// down. Each line is a list of glyph indices.
    fn lines(&self, range: std::ops::Range<usize>) -> Vec<Vec<usize>> {
        let mut order: Vec<usize> = range.collect();
        let key = |index: usize| {
            let place = self.places[index];
            (place.way, place.across)
        };
        order.sort_by(|&a, &b| {
            let (ka, kb) = (key(a), key(b));
            ka.0.cmp(&kb.0).then(kb.1.partial_cmp(&ka.1).unwrap_or(std::cmp::Ordering::Equal)).then(a.cmp(&b))
        });
        let mut lines: Vec<Vec<usize>> = Vec::new();
        for index in order {
            let place = self.places[index];
            let joins = lines.last().and_then(|line| line.last()).is_some_and(|&last| {
                let before = self.places[last];
                before.way == place.way && (before.across - place.across).abs() <= 0.25 * place.size.max(before.size)
            });
            if joins {
                lines.last_mut().expect("a line").push(index);
            } else {
                lines.push(vec![index]);
            }
        }
        for line in &mut lines {
            line.sort_by(|&a, &b| self.places[a].along.partial_cmp(&self.places[b].along).unwrap_or(std::cmp::Ordering::Equal).then(a.cmp(&b)));
        }
        lines
    }

    /// The glyphs of a page as columns read: a line is cut where a gap is wider than two ems, the cuts that start at about the same place along
    /// the baseline are a column, and a column is read from the top down. A column is a list of its cuts, each a list of glyphs.
    fn columns(&self, lines: &[Vec<usize>]) -> Vec<Vec<Vec<usize>>> {
        // (way, start, top, glyphs)
        let mut cuts: Vec<(i16, f64, f64, Vec<usize>)> = Vec::new();
        for line in lines {
            let mut part: Vec<usize> = Vec::new();
            for &index in line {
                let cut = part.last().is_some_and(|&last| {
                    let (before, after) = (self.places[last], self.places[index]);
                    after.along - (before.along + before.advance) > 2.0 * after.size.max(before.size)
                });
                if cut {
                    let first = self.places[part[0]];
                    cuts.push((first.way, first.along, first.across, std::mem::take(&mut part)));
                }
                part.push(index);
            }
            if let Some(&head) = part.first() {
                let first = self.places[head];
                cuts.push((first.way, first.along, first.across, part));
            }
        }
        cuts.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal)));
        // A column is a run of cuts whose starts are within an em of the one before.
        let mut columns: Vec<Vec<(f64, Vec<usize>)>> = Vec::new();
        let mut last: Option<(i16, f64)> = None;
        for (way, start, top, glyphs) in cuts {
            let size = self.places[glyphs[0]].size.max(f64::MIN_POSITIVE);
            let joins = last.is_some_and(|(before_way, before)| before_way == way && (start - before).abs() <= size);
            if joins {
                columns.last_mut().expect("a column").push((top, glyphs));
            } else {
                columns.push(vec![(top, glyphs)]);
            }
            last = Some((way, start));
        }
        columns
            .into_iter()
            .map(|mut column| {
                column.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
                column.into_iter().map(|(_, glyphs)| glyphs).collect()
            })
            .collect()
    }

    /// The glyphs in the order they were drawn, cut into lines where one does not go on the line the one before is on.
    fn runs(&self, range: std::ops::Range<usize>) -> Vec<Vec<usize>> {
        let mut lines: Vec<Vec<usize>> = Vec::new();
        for index in range {
            match lines.last_mut() {
                Some(line) if line.last().is_some_and(|&last| same_line(self.places[last], self.places[index])) => line.push(index),
                _ => lines.push(vec![index]),
            }
        }
        lines
    }

    // The glyphs of `units` (lines, or the cuts of a column) as one text. `gaps`: a kerning gap is a space, else nothing. `joined`: the units run into one
    // another, else a line break stands between them. What a reader makes of a gap and a line end is not known, so all four are read.
    fn sequence(&self, units: &[&[usize]], gaps: bool, joined: bool) -> Vec<(usize, &'static str)> {
        let mut out = Vec::with_capacity(units.iter().map(|unit| unit.len()).sum());
        let mut last: Option<usize> = None;
        for unit in units {
            for (at, &index) in unit.iter().enumerate() {
                let before = match last {
                    None => "",
                    Some(_) if at == 0 => {
                        if joined {
                            ""
                        } else {
                            "\n"
                        }
                    }
                    Some(previous) if gaps && spaced(self.places[previous], self.places[index]) => " ",
                    Some(_) => "",
                };
                out.push((index, before));
                last = Some(index);
            }
        }
        out
    }

    // A group of units (a page's lines, or one column's cuts) read as a person might join them: the whole, each unit alone and runs of two and of three
    // units, each in the four ways of `sequence`. A run of units is read apart from what comes after it, so a token that ends a run is a token and not
    // the start of a longer word.
    fn group(&self, segments: &mut Segments, budget: &Budget<'_>, units: &[Vec<usize>]) -> Result<(), Unreadable> {
        let all: Vec<&[usize]> = units.iter().map(Vec::as_slice).collect();
        let count = all.len();
        let mut widths = vec![count];
        widths.extend((1..=3).filter(|&width| width < count));
        for width in widths.into_iter().filter(|&width| width > 0) {
            for start in 0..=count - width {
                let window = &all[start..start + width];
                for (gaps, joined) in [(true, false), (true, true), (false, true), (false, false)] {
                    budget.charge(window.iter().map(|unit| unit.len()).sum::<usize>() * 4 + 1)?;
                    segments.read(self.sequence(window, gaps, joined));
                }
            }
        }
        Ok(())
    }

    /// Reads the glyphs in every order a reader may, into `segments` (whose pieces are the glyphs, in the order they were drawn): as they were drawn,
    /// as lines read (by baseline, then along it, in the way the text runs) and as columns read, each as `group` reads it. A secret found in any of
    /// them is cut out of the page text wherever those glyphs stand.
    pub(super) fn readings(&self, segments: &mut Segments, budget: &Budget<'_>) -> Result<(), Unreadable> {
        // The whole file as it was drawn, a page after another.
        self.group(segments, budget, &self.runs(0..self.texts.len()))?;
        for page in 0..self.pages.len() {
            let range = self.page(page);
            if range.is_empty() {
                continue;
            }
            let drawn = self.runs(range.clone());
            let lines = self.lines(range);
            // What is read the way it was drawn is read once.
            let mut families: Vec<Vec<Vec<usize>>> = self.columns(&lines);
            families.push(lines);
            for family in families {
                if family != drawn {
                    self.group(segments, budget, &family)?;
                }
            }
        }
        Ok(())
    }

    /// The page text, one page after another: lines as they were drawn, a space where a gap is, and `shown`, the glyph pieces with their cuts made.
    /// A glyph cut out of the text leaves no space or line break behind it, and a line is never left blank or begun with a space.
    pub(super) fn text(&self, shown: &[String]) -> String {
        let mut out = String::new();
        for page in 0..self.pages.len() {
            let mut previous: Option<usize> = None;
            let mut pending = "";
            for index in self.page(page) {
                match self.before(previous, index) {
                    "\n" => pending = "\n",
                    " " if pending.is_empty() => pending = " ",
                    _ => {}
                }
                previous = Some(index);
                if shown[index].is_empty() {
                    continue;
                }
                let at_start = out.is_empty() || out.ends_with('\n');
                if !at_start {
                    out.push_str(pending);
                }
                pending = "";
                out.push_str(&shown[index]);
            }
            if !out.is_empty() && !out.ends_with('\n') {
                out.push('\n');
            }
        }
        out
    }
}
