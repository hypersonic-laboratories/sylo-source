//! Unicode Normalization Form C (UAX #15), which the people spec asks of a contact card's name (rule 55) and of an item's text (rule 64).
//! The core holds no other normalization tables, so this is the standard's own algorithm over the tables `crypto/vectorgen/unicode_nfc.py` writes: the text's
//! canonical decomposition, put in canonical order, composed again, and compared with the text. Hangul syllables are decomposed and composed
//! by the arithmetic of the standard's section 3.12.

use alloc::string::String;
use alloc::vec::Vec;
use core::cmp::Ordering;

use crate::nfc_tables::{COMBINING_CLASS, COMPOSITION, DECOMPOSITION};

const S_BASE: u32 = 0xAC00;
const L_BASE: u32 = 0x1100;
const V_BASE: u32 = 0x1161;
const T_BASE: u32 = 0x11A7;
const L_COUNT: u32 = 19;
const V_COUNT: u32 = 21;
const T_COUNT: u32 = 28;
const N_COUNT: u32 = 588;
const S_COUNT: u32 = 11_172;

/// Below this every code point is its own NFC: none decomposes to anything that composes otherwise, and none has a combining class.
const FIRST_UNSTABLE: char = '\u{300}';

/// The canonical combining class of `point`; 0 for any the table doesn't list.
fn class(point: u32) -> u8 {
    COMBINING_CLASS
        .binary_search_by(|&(low, high, _)| {
            if high < point {
                Ordering::Less
            } else if low > point {
                Ordering::Greater
            } else {
                Ordering::Equal
            }
        })
        .ok()
        .and_then(|at| COMBINING_CLASS.get(at))
        .map_or(0, |&(_, _, class)| class)
}

/// A Hangul syllable's leading, vowel and (when it has one) trailing jamo.
fn hangul_parts(point: u32) -> Option<(u32, u32, Option<u32>)> {
    let index = point.checked_sub(S_BASE).filter(|index| *index < S_COUNT)?;
    let leading = L_BASE.checked_add(index.checked_div(N_COUNT)?)?;
    let vowel = V_BASE.checked_add(index.checked_rem(N_COUNT)?.checked_div(T_COUNT)?)?;
    let trailing = index.checked_rem(T_COUNT)?;
    Some((leading, vowel, if trailing == 0 { None } else { Some(T_BASE.checked_add(trailing)?) }))
}

/// Appends the full canonical decomposition of `point` to `out`, each point with its combining class.
fn decompose(point: u32, out: &mut Vec<(u32, u8)>) {
    if let Some((leading, vowel, trailing)) = hangul_parts(point) {
        out.extend([(leading, 0), (vowel, 0)]);
        out.extend(trailing.map(|trailing| (trailing, 0)));
        return;
    }
    match DECOMPOSITION.binary_search_by_key(&point, |&(from, _, _)| from).ok().and_then(|at| DECOMPOSITION.get(at)) {
        Some(&(_, first, second)) => {
            decompose(first, out);
            if second != 0 {
                decompose(second, out);
            }
        }
        None => out.push((point, class(point))),
    }
}

/// What `first` and `second` compose to, when they are a primary composite's pair.
fn compose(first: u32, second: u32) -> Option<u32> {
    // A leading jamo and a vowel make an LV syllable; an LV syllable and a trailing jamo make an LVT one.
    if let (Some(leading), Some(vowel)) = (first.checked_sub(L_BASE).filter(|at| *at < L_COUNT), second.checked_sub(V_BASE).filter(|at| *at < V_COUNT)) {
        return S_BASE.checked_add(leading.checked_mul(N_COUNT)?.checked_add(vowel.checked_mul(T_COUNT)?)?);
    }
    if let (Some(syllable), Some(trailing)) =
        (first.checked_sub(S_BASE).filter(|at| *at < S_COUNT), second.checked_sub(T_BASE).filter(|at| (1..T_COUNT).contains(at)))
    {
        return if syllable.checked_rem(T_COUNT)? == 0 { first.checked_add(trailing) } else { None };
    }
    let mapping = |at: &u16| DECOMPOSITION.get(usize::from(*at)).copied().unwrap_or_default();
    let found = COMPOSITION
        .binary_search_by(|at| {
            let (_, a, b) = mapping(at);
            (a, b).cmp(&(first, second))
        })
        .ok()?;
    COMPOSITION.get(found).map(|at| mapping(at).0)
}

/// The NFC of `text`'s code points: decomposed, put in canonical order, and composed (UAX #15, sections 1.3 and 1.4).
fn normalized(text: &str) -> Vec<u32> {
    let mut points = Vec::with_capacity(text.len());
    for c in text.chars() {
        decompose(u32::from(c), &mut points);
    }
    // Canonical order: each run of points with a class above 0 sorted by class, stably, in time that a long run of marks can't square.
    for run in points.split_mut(|&(_, class)| class == 0) {
        run.sort_by_key(|&(_, class)| class);
    }
    let mut out: Vec<u32> = Vec::with_capacity(points.len());
    let mut starter: Option<usize> = None;
    let mut last_class = 0u8;
    for (point, point_class) in points {
        if let Some(at) = starter {
            // Blocked when something between the starter and this point has class 0 or a class not below this one's.
            let adjacent = at.checked_add(1) == Some(out.len());
            if (adjacent || (last_class != 0 && last_class < point_class))
                && let Some(composite) = out.get(at).copied().and_then(|first| compose(first, point))
            {
                if let Some(slot) = out.get_mut(at) {
                    *slot = composite;
                }
                continue;
            }
        }
        if point_class == 0 {
            starter = Some(out.len());
        }
        last_class = point_class;
        out.push(point);
    }
    out
}

/// Whether `text` is in Normalization Form C.
pub fn is_nfc(text: &str) -> bool {
    if text.chars().all(|c| c < FIRST_UNSTABLE) {
        return true;
    }
    normalized(text).into_iter().eq(text.chars().map(u32::from))
}

/// `text` in Normalization Form C.
pub fn to_nfc(text: String) -> String {
    if text.chars().all(|c| c < FIRST_UNSTABLE) {
        return text;
    }
    normalized(&text).into_iter().filter_map(char::from_u32).collect()
}

#[cfg(test)]
mod tests {
    use super::{COMPOSITION, DECOMPOSITION, compose, decompose, is_nfc, to_nfc};
    use alloc::string::String;
    use alloc::vec::Vec;

    #[test]
    fn text_already_composed_is_nfc_and_its_decomposition_is_not() {
        for text in ["Sam", "", "Hamed", "Zoë", "Ångström", "Œuvre", "한국어", "日本語", "Ελληνικά", "Русский", "ğüşöçı", "Việt Nam", "தமிழ்", "நா"]
        {
            assert!(is_nfc(text), "{text}");
        }
        for text in ["Zoe\u{308}", "A\u{30a}ngstro\u{308}m", "\u{1112}\u{1161}\u{11ab}", "Vie\u{323}\u{302}t", "\u{b9f}\u{bc6}\u{bbe}"] {
            assert!(!is_nfc(text), "{text}");
        }
    }

    #[test]
    fn marks_out_of_canonical_order_are_not_nfc_and_marks_that_compose_with_nothing_are() {
        // A dot below (class 220) belongs before a circumflex (230), and an acute on a q has no composite.
        assert!(!is_nfc("a\u{302}\u{323}"));
        assert!(is_nfc("q\u{301}"));
        assert!(is_nfc("q\u{323}\u{301}"));
        assert!(!is_nfc("q\u{301}\u{323}"));
        // A mark with nothing before it stays as it is.
        assert!(is_nfc("\u{301}a"));
    }

    #[test]
    fn code_points_excluded_from_composition_and_singletons_are_not_nfc() {
        // The Ohm sign and the angstrom sign are singletons, U+0958 is excluded from composition, and U+0344 decomposes to two marks.
        for text in ["\u{2126}", "\u{212b}", "\u{958}", "\u{344}", "\u{f900}"] {
            assert!(!is_nfc(text), "{text}");
        }
    }

    #[test]
    fn hangul_decomposes_and_composes_by_arithmetic() {
        let mut out = Vec::new();
        decompose(0xD4DB, &mut out);
        assert_eq!(out, [(0x1111, 0), (0x1171, 0), (0x11B6, 0)]);
        assert!(is_nfc("\u{d4db}"));
        assert!(!is_nfc("\u{1111}\u{1171}\u{11b6}"));
        // An LV syllable and a trailing jamo compose; an LVT syllable and another trailing jamo don't.
        assert!(!is_nfc("\u{ac00}\u{11a8}"));
        assert!(is_nfc("\u{ac01}\u{11a8}"));
    }

    #[test]
    fn every_pair_is_found_where_the_table_has_it() {
        let pairs: Vec<_> = COMPOSITION.iter().map(|&at| DECOMPOSITION[usize::from(at)]).collect();
        assert!(pairs.is_sorted_by_key(|&(_, first, second)| (first, second)));
        assert!(pairs.iter().all(|&(composite, first, second)| compose(first, second) == Some(composite)));
    }

    #[test]
    fn text_is_put_in_nfc() {
        for (given, composed) in [
            ("Zoe\u{308}", "Zo\u{eb}"),
            ("a\u{302}\u{323}", "\u{1ead}"),
            ("\u{1112}\u{1161}\u{11ab}", "\u{d55c}"),
            ("\u{2126}", "\u{3a9}"),
            ("\u{958}", "\u{915}\u{93c}"),
            ("Sam", "Sam"),
        ] {
            assert_eq!(to_nfc(String::from(given)), composed);
            assert!(is_nfc(composed));
        }
        // Marks of one class keep their order.
        assert_eq!(to_nfc(String::from("q\u{301}\u{300}\u{323}")), "q\u{323}\u{301}\u{300}");
    }

    #[test]
    fn a_long_run_of_marks_out_of_order_is_sorted_once() {
        // The longest text an item may hold (people spec, rule 64), whose sender chose every mark: swapping neighbours took a hundred million swaps.
        let marks = "\u{301}\u{323}".repeat(14_990);
        let ordered = ["q", &"\u{323}".repeat(14_990), &"\u{301}".repeat(14_990)].concat();
        assert_eq!(to_nfc(["q", &marks].concat()), ordered);
    }
}
