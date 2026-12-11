//! Words held in pieces, read the way a person reads them and masked where they stand. A word processor splits one sentence into runs, a PDF into text
//! pieces and lines, and a secret can be cut between any two of them: `ghp_` in one piece and the rest in the next, the first half at the end of one line
//! and the second at the start of the next. So the pieces are read in every way a reader may join them (each alone, a line at a time, the whole
//! side by side, the lines apart), and what any of those readings finds is cut out of the pieces it stands in. A piece that was not touched is returned
//! as it was.
//!
//! A reading that joins pieces which a reader would show apart can make a token one character too long for the detector (`ghp_` and 36 characters, then
//! more); that is why each piece is read alone as well, and the finds of all the readings are added together. Masking a word too many costs almost
//! nothing, and missing one sends it out.

use super::detect;

/// A part of a piece to cut out: where it is in the piece, what stands in its place, and whether the secret began in this piece (so that the label stands
/// once, in the piece it began in, and the rest of it is just cut).
#[derive(Clone, Copy)]
struct Cut {
    start: usize,
    end: usize,
    label: &'static str,
    begins: bool,
}

pub(super) struct Segments {
    texts: Vec<String>,
    cuts: Vec<Vec<Cut>>,
}

impl Segments {
    pub(super) fn new(texts: Vec<String>) -> Self {
        let cuts = vec![Vec::new(); texts.len()];
        Self { texts, cuts }
    }

    /// Reads each piece alone.
    pub(super) fn each(&mut self) {
        for index in 0..self.texts.len() {
            self.read([(index, "")]);
        }
    }

    /// Reads the pieces `parts` names, in that order, as one text: `(piece, what stands before it)`. What stands before the first one is not part of the
    /// text.
    pub(super) fn read<'a>(&mut self, parts: impl IntoIterator<Item = (usize, &'a str)>) {
        let mut joined = String::new();
        // Where each piece begins in the joined text, and which piece it is.
        let mut spans: Vec<(usize, usize, usize)> = Vec::new();
        for (index, before) in parts {
            if !spans.is_empty() {
                joined.push_str(before);
            }
            let text = &self.texts[index];
            spans.push((joined.len(), joined.len() + text.len(), index));
            joined.push_str(text);
        }
        for hit in detect::find(&joined) {
            let mut first = true;
            for &(from, to, index) in &spans {
                if from >= to || to <= hit.start || from >= hit.end {
                    continue;
                }
                let (start, end) = (hit.start.max(from) - from, hit.end.min(to) - from);
                self.cuts[index].push(Cut { start, end, label: hit.label, begins: first });
                first = false;
            }
        }
    }

    /// Whether any reading found a secret.
    pub(super) fn found(&self) -> bool {
        self.cuts.iter().any(|cuts| !cuts.is_empty())
    }

    /// The pieces with every cut made: the cuts of all the readings added together.
    pub(super) fn masked(self) -> Vec<String> {
        self.texts.into_iter().zip(self.cuts).map(|(text, cuts)| cut(text, cuts)).collect()
    }

    /// Whether a secret was found in the piece `index`.
    pub(super) fn is_cut(&self, index: usize) -> bool {
        !self.cuts[index].is_empty()
    }

    /// The piece `index` with its cuts made.
    pub(super) fn shown(&self, index: usize) -> String {
        cut(self.texts[index].clone(), self.cuts[index].clone())
    }
}

fn cut(text: String, mut cuts: Vec<Cut>) -> String {
    if cuts.is_empty() {
        return text;
    }
    cuts.sort_unstable_by_key(|cut| (cut.start, std::cmp::Reverse(cut.end)));
    // Overlapping cuts are one cut. It carries its label when any of them began in this piece.
    let mut merged: Vec<Cut> = Vec::with_capacity(cuts.len());
    for next in cuts {
        match merged.last_mut() {
            Some(last) if next.start <= last.end => {
                last.end = last.end.max(next.end);
                last.begins |= next.begins;
            }
            _ => merged.push(next),
        }
    }
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    for cut in merged {
        // A cut lies on character boundaries: the finds of the detectors are ASCII, and a piece is cut where the text joined stood.
        let (start, end) = (floor(&text, cut.start), ceil(&text, cut.end));
        if start < at {
            continue;
        }
        out.push_str(&text[at..start]);
        if cut.begins {
            out.push_str(cut.label);
        }
        at = end;
    }
    out.push_str(&text[at..]);
    out
}

fn floor(text: &str, mut at: usize) -> usize {
    at = at.min(text.len());
    while !text.is_char_boundary(at) {
        at -= 1;
    }
    at
}

fn ceil(text: &str, mut at: usize) -> usize {
    at = at.min(text.len());
    while !text.is_char_boundary(at) {
        at += 1;
    }
    at
}

#[cfg(test)]
mod tests {
    use super::Segments;

    const TOKEN: &str = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";

    #[test]
    fn a_secret_cut_between_pieces_is_found_and_cut_out_of_all_of_them() {
        let mut segments = Segments::new(vec!["see ".into(), TOKEN[..10].into(), TOKEN[10..].into(), " ok".into()]);
        segments.each();
        assert!(!segments.found(), "no piece holds one alone");
        segments.read((0..4).map(|index| (index, "")));
        assert!(segments.found());
        assert_eq!(segments.masked(), ["see ", "[secret]", "", " ok"]);
    }

    #[test]
    fn a_secret_that_only_one_reading_finds_is_cut_even_when_the_others_see_a_longer_word() {
        // Glued to a digit it is no token of the length a service makes; alone it is.
        let mut segments = Segments::new(vec![TOKEN.into(), "1234".into()]);
        segments.read([(0, ""), (1, "")]);
        assert!(!segments.found());
        segments.each();
        assert_eq!(segments.masked(), ["[secret]", "1234"]);
    }

    #[test]
    fn pieces_with_nothing_found_come_back_as_they_were() {
        let mut segments = Segments::new(vec!["a".into(), "b".into()]);
        segments.each();
        segments.read([(0, ""), (1, "\n")]);
        assert_eq!((segments.is_cut(0), segments.is_cut(1)), (false, false));
        assert_eq!(segments.masked(), ["a", "b"]);
    }
}
