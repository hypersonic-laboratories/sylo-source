// What a sentence is in an article, and which citations it carries. One rule for the summary, the forget cascade and any later check.
//
// A sentence ends at `.`, `!`, `?`, `…`, a danda (`।`, `॥`) or an Arabic or Urdu mark (`؟`, `۔`), optionally followed by one closing quote or
// bracket, then by any footnotes written straight after it (`...in 2024.[^n12][^n13]`), then by white space or the end of the text. An
// ideographic or full-width mark (`。`, `！`, `？`) ends one with or without white space after, since those scripts put none. The footnotes
// belong to the sentence they follow, since that is where Markdown puts them. A full stop that ends a common abbreviation ("e.g.", "Inc.",
// "Dr.") or a lone initial is not a boundary unless the text ends there or a footnote follows it, since a footnote closes a claim.
//
// Getting a boundary wrong is safe for the forget cascade either way: a sentence split in two leans on the half that is cited, and two run
// together are cut together.

const NOTES = String.raw`((?:\[\^[^[\]\s]+\])*)`;
const SENTENCE_END = new RegExp(String.raw`(?:([.!?…।॥؟۔]["'”’»)]?)${NOTES}(\s+|$))|(?:([。！？｡][」』”’）)]?)${NOTES}(\s*))`, "g");
const ABBREVIATION = /(\b(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|st|inc|ltd|co|jr|sr|no)\.|\b[A-Z]\.)$/i;
// A reference never holds a bracket: `[^Inc.[^n2]` is a stray opener and then the citation `n2`, and the class stopping at the next `[`
// is also what keeps every reading of an article linear (a class that could run over it made each opener scan to the end of the text).
const CITATION = /\[\^([^[\]\s]+)\]/g;

export interface Span {
  readonly start: number;
  readonly end: number;
}

/** Where each sentence of a run of prose starts and ends (its trailing footnotes inside it, the white space after it outside). */
export function sentenceSpans(text: string): Span[] {
  const spans: Span[] = [];
  let start = 0;
  for (const match of text.matchAll(SENTENCE_END)) {
    const [, latin, latinNotes = "", latinSpace, wide = "", , wideSpace = ""] = match;
    const punctuationEnd = match.index + (latin ?? wide).length;
    const end = match.index + match[0].length - (latinSpace ?? wideSpace).length;
    if (latin !== undefined && latinNotes === "" && end < text.length && ABBREVIATION.test(text.slice(start, punctuationEnd).trim())) {
      continue;
    }
    pushTrimmed(spans, text, start, end);
    start = match.index + match[0].length;
  }
  pushTrimmed(spans, text, start, text.length);
  return spans;
}

function pushTrimmed(spans: Span[], text: string, from: number, to: number): void {
  let start = from;
  let end = to;
  while (start < end && /\s/.test(text.charAt(start))) {
    start++;
  }
  while (end > start && /\s/.test(text.charAt(end - 1))) {
    end--;
  }
  if (end > start) {
    spans.push({ start, end });
  }
}

/** A run of prose as its sentences, each with its own trailing footnotes. */
export function splitSentences(text: string): string[] {
  return sentenceSpans(text).map((span) => text.slice(span.start, span.end));
}

/** Every `[^ref]` in a text, in order, repeats kept. */
export function citationsIn(text: string): string[] {
  return [...text.matchAll(CITATION)].map((match) => match[1] ?? "");
}

/** The text with its footnotes taken out and its white space made single spaces. */
export function withoutCitations(text: string): string {
  return text.replace(CITATION, " ").replace(/\s+/g, " ").trim();
}

/** A sentence as a preview shows it: no footnotes, a wikilink as its label (or its address when it has none), single spaces. */
export function plainSentence(sentence: string): string {
  return sentence
    .replace(/\[\^[^[\]]*\]/g, "")
    .replace(/\[\[[^[\]|]+\|([^[\]]+)\]\]/g, "$1")
    .replace(/\[\[([^[\]]+)\]\]/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}
