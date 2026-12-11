// Searching the conversation (client protocol, rules 509 to 517): the form a query and a message's words are compared in, which messages a
// query finds, and the excerpt a hit carries with the query's words marked in it. Your Sylo runs it over the transcript it holds sealed, while it
// holds the keys (apps/edge's search desk); the sample-data build runs it over its sample conversation, so the two find the same messages the
// same way. Nothing here keeps a word: each call reads the words it is given and lets them go.
//
//   const terms = searchTerms("cafe LISB")            // ["cafe", "lisb"]
//   findIn(searchWords(message.text), terms)          // { excerpt: "…the café in Lisbon on…", marks: [[5, 9], [13, 17]] } or undefined

import { compared } from "./keeping.ts";
import { uiMessagePlainText } from "./ui.ts";

/** How many code points of the words an excerpt shows (rule 513), its two ellipses apart. */
export const EXCERPT_REACH = 120;
/** How many code points before the first word found an excerpt starts, where the words allow it (rule 513). */
export const EXCERPT_LEAD = 30;
/** How far an excerpt's edge moves to fall between two words rather than inside one (rule 513). */
export const EXCERPT_SNAP = 12;
/** What stands for words left out at either end of an excerpt. */
export const ELLIPSIS = "…";

const WHITE_SPACE = /\p{White_Space}/u;
const CONTROL = /\p{Cc}/u;
const WORD_GAPS = /\p{White_Space}+/u;
// The combining marks an accented Latin, Greek or Cyrillic letter is written with: taken out, so "Café" is found by "cafe". Other scripts'
// marks stay, since there they make another letter.
const ACCENTS = /[̀-ͯ]/g;
// Each code point's form, once worked out: a message's words repeat a few hundred distinct code points at most, and the form of one is fixed.
const forms = new Map<number, string>();
/** The most code points whose form is kept between calls; past it the table starts again, so a long run of rare characters can't grow it. */
const MAX_FORMS = 4096;

/**
 * One code point in the compare form (rule 510): through `compared` (rule 160: NFKC, apostrophes and hyphens as the plain ones, nothing
 * that is never shown, letters without case), then NFKD, the accents of U+0300 to U+036F taken out, and a final sigma as any other. A code
 * point may come to nothing (an accent, a zero-width space) or to more than one ("ß" is "ss").
 */
export function foldCodePoint(char: string): string {
  const point = char.codePointAt(0) ?? 0;
  // ASCII, the most of most words: letters lower-cased, controls that are no white space taken out, the rest as they are, as `compared` does.
  if (point < 0x80) {
    if (point >= 0x41 && point <= 0x5a) {
      return String.fromCharCode(point + 32);
    }
    const control = (point < 0x20 && !(point >= 0x09 && point <= 0x0d)) || point === 0x7f;
    return control ? "" : char;
  }
  const known = forms.get(point);
  if (known !== undefined) {
    return known;
  }
  const form = compared(char).normalize("NFKD").replace(ACCENTS, "").replaceAll("ς", "σ");
  if (forms.size >= MAX_FORMS) {
    forms.clear();
  }
  forms.set(point, form);
  return form;
}

/** Text in the compare form (rule 510): each of its code points in turn. */
export function searchFold(text: string): string {
  let folded = "";
  for (const char of text) {
    folded += foldCodePoint(char);
  }
  return folded;
}

/** A query's words (rule 510): its compare form split at white space, each word once, in the order first written. None for a query of none. */
export function searchTerms(query: string): string[] {
  return [
    ...new Set(
      searchFold(query)
        .split(WORD_GAPS)
        .filter((word) => word !== ""),
    ),
  ];
}

// A reply's quote (rule 261): lines that each open with `>`, a blank line, then words of its own.
const REPLY = /^((?:> ?[^\n]*\n)+)\n+([\s\S]*\S[\s\S]*)$/;
const MARKDOWN_LINK = /\[([^\]\n]*)\]\([^)\n]*\)/g;
const MARKDOWN_HEADING = /^#{1,6}[ \t]+/gm;
const MARKDOWN_MARKS = /[*`]+/g;

/**
 * The words of a message a search looks in (rule 510): its own words without a reply's quote, every `sylo-ui` block as its plain text (rule
 * 274), and Markdown's emphasis and code marks, its headings' `#` and its links' addresses left out, so an excerpt reads as the message is shown.
 */
export function searchWords(text: string): string {
  const own = text.replace(REPLY, (whole: string, quote: string, body: string) =>
    quote.split("\n").some((line) => line.replace(/^> ?/, "").trim() !== "") ? body : whole,
  );
  return uiMessagePlainText(own).replace(MARKDOWN_LINK, "$1").replace(MARKDOWN_HEADING, "").replace(MARKDOWN_MARKS, "");
}

/** Where a query's words are found in a message: the excerpt that shows them, and each place in it they are, as code points (rule 513). */
export interface Found {
  readonly excerpt: string;
  readonly marks: readonly (readonly [number, number])[];
}

/**
 * The code points a message's words are shown as in an excerpt (rule 513): each run of white space one space, none at either end, and no
 * control character.
 */
function shownCodePoints(words: string): string[] {
  const shown: string[] = [];
  let gap = false;
  for (const char of words) {
    if (WHITE_SPACE.test(char)) {
      gap = shown.length > 0;
      continue;
    }
    if (CONTROL.test(char)) {
      continue;
    }
    if (gap) {
      shown.push(" ");
      gap = false;
    }
    shown.push(char);
  }
  return shown;
}

/**
 * Whether `words` hold every one of `terms` (rule 510), and if so the excerpt around the first found and where each is in it (rule 513).
 * `terms` are a query's, as `searchTerms` gives them; with none, nothing is found.
 */
export function findIn(words: string, terms: readonly string[], options: { readonly marks?: number } = {}): Found | undefined {
  if (terms.length === 0) {
    return undefined;
  }
  const shown = shownCodePoints(words);
  // The words' compare form, and for each of its UTF-16 units the code point of `shown` it came from.
  let folded = "";
  const owner: number[] = [];
  shown.forEach((char, index) => {
    const form = foldCodePoint(char);
    folded += form;
    for (let unit = 0; unit < form.length; unit++) {
      owner.push(index);
    }
  });
  const places: [number, number][] = [];
  for (const term of terms) {
    let at = folded.indexOf(term);
    if (at < 0) {
      return undefined;
    }
    while (at >= 0) {
      const start = owner[at] ?? 0;
      places.push([start, (owner[at + term.length - 1] ?? start) + 1]);
      at = folded.indexOf(term, at + term.length);
    }
  }
  places.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const [from, to] = stretch(shown, places[0] ?? [0, 0]);
  const lead = from > 0 ? 1 : 0;
  const excerpt = `${lead === 1 ? ELLIPSIS : ""}${shown.slice(from, to).join("")}${to < shown.length ? ELLIPSIS : ""}`;
  return { excerpt, marks: marksIn(places, from, to, lead).slice(0, options.marks ?? Number.POSITIVE_INFINITY) };
}

/**
 * The stretch of `shown` an excerpt holds (rule 513): `EXCERPT_REACH` code points from `EXCERPT_LEAD` before the first word found, moved back
 * when that runs past the end. An edge inside a word moves inward to the nearest space within `EXCERPT_SNAP` code points that leaves the first
 * word found whole, when there is one, and a space at either edge is left out.
 */
function stretch(shown: readonly string[], [first, firstEnd]: readonly [number, number]): [number, number] {
  const end = Math.min(shown.length, Math.max(0, first - EXCERPT_LEAD) + EXCERPT_REACH);
  let from = snapStart(shown, Math.max(0, end - EXCERPT_REACH), first);
  let to = snapEnd(shown, end, firstEnd);
  from += shown[from] === " " ? 1 : 0;
  to -= to > from && shown[to - 1] === " " ? 1 : 0;
  return [from, to];
}

/** A start inside a word, moved past the first space of the next `EXCERPT_SNAP` code points that comes before `first`, if there is one. */
function snapStart(shown: readonly string[], from: number, first: number): number {
  if (from === 0 || shown[from - 1] === " ") {
    return from;
  }
  for (let at = from; at < Math.min(first, from + EXCERPT_SNAP); at++) {
    if (shown[at] === " ") {
      return at + 1;
    }
  }
  return from;
}

/** An end inside a word, moved back to the last space of the `EXCERPT_SNAP` code points before it that comes at or after `firstEnd`, if any. */
function snapEnd(shown: readonly string[], to: number, firstEnd: number): number {
  if (to === shown.length || shown[to] === " ") {
    return to;
  }
  for (let at = to - 1; at >= Math.max(firstEnd, to - EXCERPT_SNAP); at--) {
    if (shown[at] === " ") {
      return at;
    }
  }
  return to;
}

/** The places found, cut to the stretch `from`..`to`, as offsets in the excerpt (after its leading ellipsis), in order, those that touch as one. */
function marksIn(places: readonly (readonly [number, number])[], from: number, to: number, lead: number): [number, number][] {
  const marks: [number, number][] = [];
  for (const [start, end] of places) {
    const [a, b] = [Math.max(start, from) - from + lead, Math.min(end, to) - from + lead];
    if (a >= b) {
      continue;
    }
    const last = marks.at(-1);
    if (last !== undefined && a <= last[1]) {
      last[1] = Math.max(last[1], b);
    } else {
      marks.push([a, b]);
    }
  }
  return marks;
}
