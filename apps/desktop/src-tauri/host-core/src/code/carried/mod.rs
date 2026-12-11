//! A picture, a PDF or an Office file as what is sent of it (device-host spec rule 116). A preview hands these formats to the person's device as bytes
//! that a viewer draws, so no mask can rewrite them, and each keeps words of its own besides what it shows: a PNG's text chunks, a JPEG's Exif, a PDF's
//! metadata, an Office file's hidden parts. What is sent is therefore never the file but what the host has made of it, by format:
//!
//! - a picture is **rewritten with only the parts that draw it** ([`picture`]), and its colour profile when it is a small one with no secret in it; there is
//!   nothing left to check and nothing to refuse;
//! - an Office file is **copied with the secrets in its words masked** and with every picture stripped, and what is no text or picture left out
//!   ([`office`]);
//! - a PDF is sent as it is only when the host **understood every part of it** and found no secret in any place it keeps words; when it found one, or
//!   did not understand something (a filter nobody undoes, a stream it cannot unpack, an attached file that is no text, bytes that are no syntax), what is
//!   sent is its page text with that masked, as text ([`pdf`]). A doubt is the same outcome as a find, and is no refusal.
//!
//! **A preview is shown as written** ([`prepare`] and the worker turn [`as_written`] on): no secret is looked for, so none is masked and none holds a PDF back; the
//! rest of this page describes the detectors, which run for any text that could reach a model and for a test of them.
//!
//! What is a secret is decided by [`detect`] (a token with the prefix and length its service gives it, a private key, a JWT and the like: what is very
//! rarely anything else), on the words as a reader joins them: each piece alone, each line, the lines side by side, and the finds of all of them together
//! ([`segments`]). A token cut between two pieces, two lines or two runs is found whole.
//!
//! Nothing here decodes pixels (the one thing a picture has inflated is the first colour profile, at most 32 KiB in and out, with the host's own inflate), and nothing is decided by a model: the candidates are exactly what must not leave the Mac, so the decision is made
//! here, on the host, by rules. Every step spends one [`Budget`] (work, time, the person's Pause), and a file that runs it out is refused whole.

#[cfg(test)]
mod bombs;
mod budget;
mod cap;
mod detect;
mod engine;
mod inflate;
mod isolate;
#[cfg(test)]
mod leaks;
mod office;
mod pdf;
mod picture;
mod segments;
#[cfg(test)]
mod tracked;

pub use isolate::run_if_asked;

use crate::redact;
use budget::Budget;

/// A format whose bytes a viewer draws, and which the host makes a copy of before handing it out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Png,
    Jpeg,
    Gif,
    Webp,
    Pdf,
    Docx,
    Xlsx,
    Pptx,
}

/// What a file is sent as.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Prepared {
    /// Bytes of the same format, to be handed out in the file's place: a picture without what does not draw it, a document with its secrets masked, a
    /// PDF as it was (it was understood to the end, and holds no secret).
    Same(Vec<u8>),
    /// A PDF that held a secret, or that was not understood to the end: its page text, masked, as text. The viewer is chosen by the name, so it is named
    /// as text.
    Text(Vec<u8>),
    /// Nothing is sent: the file could not be read (a locked PDF, a damaged file, a PDF with no words of its own to send in its place) or asked more work
    /// than a file may.
    Unreadable,
    /// The person's Pause or the call's budget ended the work: no answer about the file.
    Stopped,
}

/// A place that cannot be read, or more work than the budget has.
pub(super) struct Unreadable;

pub(super) type Read = Result<(), Unreadable>;

/// How much text is held before it is read for secrets: the words of a file stream through, a chunk at a time, so what is held is never more than this
/// whatever the file is.
const CHUNK: usize = 1 << 20;

/// The words found in a PDF's places for words, read for secrets as they come. A secret is found in a chunk of lines; one cut between two chunks is
/// not a token anybody wrote across a line.
pub(super) struct Words<'a> {
    text: String,
    found: bool,
    budget: &'a Budget<'a>,
}

impl<'a> Words<'a> {
    pub(super) fn new(budget: &'a Budget<'a>) -> Self {
        Self { text: String::new(), found: false, budget }
    }

    pub(super) fn budget(&self) -> &'a Budget<'a> {
        self.budget
    }

    fn settle(&mut self) -> Read {
        if self.text.len() >= CHUNK {
            self.flush()?;
        }
        Ok(())
    }

    fn flush(&mut self) -> Read {
        if !self.found && !self.text.is_empty() && !as_written() {
            self.budget.charge(self.text.len() * 4)?;
            self.found = detect::any(&self.text);
        }
        self.text.clear();
        Ok(())
    }

    pub(super) fn line(&mut self, text: &str) -> Read {
        self.budget.charge(text.len() + 1)?;
        if !self.found {
            self.text.push_str(text);
            self.text.push('\n');
        }
        self.settle()
    }

    /// One more word of a line that goes on (a name, a stray word of PDF syntax).
    pub(super) fn word(&mut self, text: &str) -> Read {
        self.budget.charge(text.len() + 1)?;
        if !self.found {
            self.text.push_str(text);
            self.text.push(' ');
        }
        self.settle()
    }

    /// The text in `bytes` that reads as text whatever the bytes are: runs of at least four printable ASCII characters, and of UTF-16 characters
    /// in that range in either byte order and at either alignment, so a comment in a format that is mostly binary is found as it is, and nothing is
    /// assumed about where in the bytes it starts.
    pub(super) fn strings(&mut self, bytes: &[u8]) -> Read {
        self.budget.charge(bytes.len() * 5)?;
        let printable = |byte: u8| matches!(byte, 0x20..=0x7e | b'\t' | b'\n' | b'\r');
        let mut run = String::new();
        let flush = |run: &mut String, words: &mut Self| -> Read {
            let out = if run.chars().filter(|c| !c.is_whitespace()).count() >= 4 { words.line(run) } else { Ok(()) };
            run.clear();
            out
        };
        for &byte in bytes {
            if printable(byte) {
                run.push(char::from(byte));
            } else {
                flush(&mut run, self)?;
            }
        }
        flush(&mut run, self)?;
        for (start, high) in [(0, false), (1, false), (0, true), (1, true)] {
            let mut at = start;
            while at + 1 < bytes.len() {
                // Little-endian: the character first, then a zero; big-endian: a zero, then the character.
                let (low, other) = if high { (bytes[at + 1], bytes[at]) } else { (bytes[at], bytes[at + 1]) };
                if other == 0 && printable(low) {
                    run.push(char::from(low));
                } else {
                    flush(&mut run, self)?;
                }
                at += 2;
            }
            flush(&mut run, self)?;
        }
        Ok(())
    }

    /// Whether any of what was read holds a secret.
    pub(super) fn any_found(mut self) -> Result<bool, Unreadable> {
        self.flush()?;
        Ok(self.found)
    }
}

/// How far into a file a PDF engine looks for the `%PDF-` header.
const HEADER_WINDOW: usize = 1024;

/// The format `bytes` are by their first bytes, when the extension `extension` (lower case) is the one a file of that format carries: the formats the
/// device's viewers draw, whose viewer is chosen by the name. An Office file is a zip, and the extension says which.
pub fn kind_of(bytes: &[u8], extension: &str) -> Option<Kind> {
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
    let kind = if bytes.starts_with(PNG) {
        Kind::Png
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Kind::Jpeg
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Kind::Gif
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Kind::Webp
    } else if bytes[..bytes.len().min(HEADER_WINDOW)].windows(5).any(|window| window == b"%PDF-") {
        // A PDF engine accepts the header anywhere in the first 1,024 bytes (a producer's banner, a BOM, a line of mail before it), so the viewer that
        // draws a file named `.pdf` does too: the host's verdict has to agree with the viewer's, or bytes it reads as text are drawn as a PDF.
        Kind::Pdf
    } else if bytes.starts_with(b"PK\x03\x04") {
        match extension {
            "docx" => Kind::Docx,
            "xlsx" => Kind::Xlsx,
            "pptx" => Kind::Pptx,
            _ => return None,
        }
    } else {
        return None;
    };
    let named = match kind {
        Kind::Png => extension == "png",
        Kind::Jpeg => matches!(extension, "jpg" | "jpeg"),
        Kind::Gif => extension == "gif",
        Kind::Webp => extension == "webp",
        Kind::Pdf => extension == "pdf",
        Kind::Docx | Kind::Xlsx | Kind::Pptx => true,
    };
    named.then_some(kind)
}

/// Makes what is sent of `bytes`, a file of `kind` (see [`Prepared`]). `stop` says when the person's Pause or the call's budget ends the work; it is
/// asked as the work goes, so a file that takes long is let go of, not waited for.
///
/// A PDF or an Office file is read in a worker process of its own ([`isolate`]), with a hard limit on its memory and its time, whatever is in the file; a
/// file the worker could not finish is unreadable. A picture is only rewritten (its pixels never decoded; its first colour profile is inflated at a bound of 32 KiB), so it is made here.
pub fn prepare(kind: Kind, bytes: &[u8], stop: &dyn Fn() -> bool) -> Prepared {
    let _shown = AsWritten::begin();
    match kind {
        Kind::Png | Kind::Jpeg | Kind::Gif | Kind::Webp => prepare_here(kind, bytes, stop),
        // A build for another crate's tests (`test-support`) reads in this process, as those tests have no worker program to start; the host's own tests
        // and every program that ships start one.
        Kind::Pdf | Kind::Docx | Kind::Xlsx | Kind::Pptx if cfg!(all(feature = "test-support", not(test))) => prepare_here(kind, bytes, stop),
        Kind::Pdf | Kind::Docx | Kind::Xlsx | Kind::Pptx => match isolate::run(kind, bytes, stop).ended {
            isolate::Ended::Made(prepared) => prepared,
            isolate::Ended::Stopped => Prepared::Stopped,
            // Out of memory, out of time, ended by the system, nothing said, or no worker to ask: the file is not read.
            _ => Prepared::Unreadable,
        },
    }
}

thread_local! {
    static AS_WRITTEN: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Whether this thread is making a preview for the person's own device, which shows their words as written (device-host spec rule 116): no secret is
/// looked for, so no word is masked, held back or made into page text because of one. What stays is what the host cannot vouch for (a part no viewer
/// reads, a PDF it did not understand, every picture's extras). Off by default: the masking below is for any text that could reach Sylo's model, which a
/// preview never does; the one caller that makes previews ([`prepare`], and the worker it starts) turns it on for the length of one file.
pub(super) fn as_written() -> bool {
    AS_WRITTEN.with(std::cell::Cell::get)
}

/// Holds [`as_written`] on for this thread until dropped.
pub(super) struct AsWritten(bool);

impl AsWritten {
    pub(super) fn begin() -> Self {
        Self(AS_WRITTEN.with(|flag| flag.replace(true)))
    }
}

impl Drop for AsWritten {
    fn drop(&mut self) {
        AS_WRITTEN.with(|flag| flag.set(self.0));
    }
}

/// Every text this module sends is masked by this and nothing else: the worker masks what it reads, and the host masks it again whatever the worker says
/// ([`isolate`]), so the worker is never trusted to have been the masker.
pub(super) fn mask_text(text: &str) -> String {
    if as_written() {
        return text.to_owned();
    }
    redact::mask(&detect::mask(text))
}

/// [`prepare`] in this process: the reading itself, which the worker does and which a test of the reading does without one.
pub(super) fn prepare_here(kind: Kind, bytes: &[u8], stop: &dyn Fn() -> bool) -> Prepared {
    let budget = Budget::of(stop);
    let made = match kind {
        Kind::Png | Kind::Jpeg | Kind::Gif | Kind::Webp => picture::strip(kind, bytes, &budget).map(Prepared::Same),
        Kind::Pdf => pdf::prepare(bytes, &budget).map(|held| match held {
            None => Prepared::Same(bytes.to_vec()),
            Some(text) => Prepared::Text(mask_text(&text).into_bytes()),
        }),
        Kind::Docx | Kind::Xlsx | Kind::Pptx => office::prepare(kind, bytes, &budget).map(Prepared::Same),
    };
    match made {
        Ok(prepared) => prepared,
        Err(Unreadable) if budget.was_stopped() => Prepared::Stopped,
        Err(Unreadable) => Prepared::Unreadable,
    }
}
