// How a search for notes reads a query: its separate words, folded as the client protocol folds a conversation search (rule 510: case, the
// accents of Latin, Greek and Cyrillic letters, width; the marks that make another letter in other scripts stay), without the little words. A
// note is found when each word of the query starts a word of the note's text or of a subject's name, so "sister birthday" finds "My sister's
// birthday is June 3" and "Lind" finds "Dr Lindqvist", while "art" does not find "party". Scripts written without spaces match anywhere. Notes
// that hold more of the words come first, then those that matter more, then those said most recently.
// One module for the stores and for the test double, so the same query finds the same notes everywhere.
import { foldCodePoint } from "@sylo/protocol/client/search";

/** Words that say nothing about which note is meant. Left out of a query unless nothing else is left. */
export const STOPWORDS: ReadonlySet<string> = new Set(
  "a an and are as at be been but by can did do does for from had has have he her his how i if in is it its me my of on or our she so than that the their them then they this to us was we were what when where which who whom why will with you your".split(
    " ",
  ),
);

/** The most code units of a note's words, or of a query, that are folded: a few characters fold to many (U+FDFA to 18), so the line is cut. */
export const MAX_FOLDED = 4000;

const POSSESSIVE = /'s(?![\p{L}\p{N}])/gu;
const SINGLE_LETTER = /^\p{L}$/u;
const NOT_WORD = /[^\p{L}\p{M}\p{N}]+/u;
// Scripts whose words aren't set apart by spaces: a query word in one finds its letters anywhere in a note's.
export const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** What a note with no importance counts as in a search: the same as everywhere else. */
export const DEFAULT_RANK_IMPORTANCE = 0.5;

/** `text` in the protocol's compare form, a possessive `'s` cut off and other apostrophes removed (so "sister's" reads as "sister"), cut to `MAX_FOLDED`. */
export function foldForSearch(text: string): string {
  let folded = "";
  for (const char of text) {
    folded += foldCodePoint(char);
    if (folded.length >= MAX_FOLDED) {
      folded = folded.slice(0, MAX_FOLDED);
      break;
    }
  }
  return folded.replace(POSSESSIVE, "").replaceAll("'", "");
}

export function wordsOf(folded: string): string[] {
  return folded.split(NOT_WORD).filter((word) => word !== "");
}

/**
 * The words of a query, folded, each once: those that mean something. Little words and single letters (a digit is kept) are left out unless nothing else is
 * left; then single letters; then every word. Empty for a query with no letters or digits.
 */
export function searchTerms(query: string): readonly string[] {
  const words = [...new Set(wordsOf(foldForSearch(query)))];
  const meaningful = words.filter((word) => !STOPWORDS.has(word));
  const long = meaningful.filter((word) => !SINGLE_LETTER.test(word));
  if (long.length > 0) {
    return long;
  }
  return meaningful.length > 0 ? meaningful : words;
}

/** What a search reads of a note. */
export interface SearchableNote {
  readonly id: number;
  readonly at: number;
  /** Its words; a store that holds them folded already hands that, and folding it again changes nothing. */
  readonly text: string;
  readonly changed?: number;
  readonly lastSeen?: number;
  /** How much it matters, 0 to 1; a note with none counts as `DEFAULT_RANK_IMPORTANCE`. */
  readonly importance?: number;
  readonly about?: readonly { readonly name: string }[];
}

/** A long word also matches a word that begins with its first `STEM` letters, so "allergies" finds "allergic" and "allergy" and the other way round. */
const STEM = 5;

/** Whether `word` holds `term`: it starts with it, or the two are long words that start the same way for `STEM` letters. */
function holds(word: string, term: string): boolean {
  return word.startsWith(term) || (term.length > STEM && word.length >= STEM && word.startsWith(term.slice(0, STEM)));
}

/** How many of `terms` (already folded) the note holds: each at the start of a word of its text or of a subject's name, or sharing a long word's stem. */
export function termsHeld(note: SearchableNote, terms: readonly string[]): number {
  const folded = foldForSearch([note.text, ...(note.about ?? []).map((subject) => subject.name)].join("\n"));
  const words = wordsOf(folded);
  return terms.reduce((count, term) => {
    const found = UNSPACED.test(term) ? folded.includes(term) : words.some((word) => holds(word, term));
    return found ? count + 1 : count;
  }, 0);
}

/**
 * The notes of `notes` that hold at least one word of `query`, at most `limit`: those holding the most words first, then those that matter
 * most, then those said or changed most recently, then the newest kept.
 */
export function rankedByQuery<N extends SearchableNote>(notes: Iterable<N>, query: string, limit: number): N[] {
  const terms = searchTerms(query);
  if (terms.length === 0 || limit <= 0) {
    return [];
  }
  const scored: { readonly note: N; readonly held: number }[] = [];
  for (const note of notes) {
    const held = termsHeld(note, terms);
    if (held > 0) {
      scored.push({ note, held });
    }
  }
  const recent = (note: SearchableNote): number => note.lastSeen ?? note.changed ?? note.at;
  scored.sort(
    (a, b) =>
      b.held - a.held ||
      (b.note.importance ?? DEFAULT_RANK_IMPORTANCE) - (a.note.importance ?? DEFAULT_RANK_IMPORTANCE) ||
      recent(b.note) - recent(a.note) ||
      b.note.id - a.note.id,
  );
  return scored.slice(0, limit).map((each) => each.note);
}
