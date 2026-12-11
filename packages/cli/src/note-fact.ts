// Whether a note's words are one fact. The model keeps a note for the person with `sylo note add`, and a note is one thing true of them: two facts
// kept as one carry one importance, one set of subjects and one place in the person's pages, so the store takes them as two notes. A check of the
// words alone, so it stays deterministic: more than one sentence, or more words than any one fact needs, is more than one fact.

/** The most code points one fact takes; a longer note is several facts, or what was found for an errand, run together. */
export const MAX_FACT_POINTS = 300;

/** A sentence's end, a space, and what begins the next one: a capital, a digit or an opening quote or bracket. */
const BOUNDARY = /([.!?…]+["')\]]*)\s+(?=["'([]?[\p{Lu}\p{N}])/gu;

/** The end of a sentence in a script that writes no space after it. */
const WIDE_END = /[。！？]+(?=[\p{L}\p{N}「『（\u201c])/gu;

/** What a quote holds is the person's own words: the stops inside it end no sentence. */
const QUOTED = /"[^"\n]*"|\u201c[^\u201d\n]*\u201d|「[^」\n]*」|『[^』\n]*』/gu;

/** How far back from a full stop the word before it is read: no abbreviation is longer. */
const WORD_REACH = 12;

/** Words whose full stop does not end a sentence: titles, months, and the short forms an address or a date is written with. */
const ABBREVIATIONS: ReadonlySet<string> = new Set([
  ...["mr", "mrs", "ms", "dr", "prof", "st", "ave", "blvd", "rd", "mt", "jr", "sr", "vs", "no", "inc", "ltd", "co", "corp", "dept", "apt", "ste"],
  ...["approx", "est", "etc", "ext", "rm", "vol", "fig", "tel", "ft", "gen", "lt", "col", "capt", "sgt", "rev", "fr", "hon", "gov", "sen", "rep"],
  ...["jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec"],
]);

/** Whether a full stop after this word ends no sentence: an abbreviation or an initial. */
function endsNoSentence(word: string): boolean {
  return ABBREVIATIONS.has(word) || /^\p{L}$/u.test(word);
}

/** Where each sentence after the first begins in the words, read as `sentencesIn` counts them. A full stop after an abbreviation or an initial ends none, and neither does one inside a quote. */
function sentenceStarts(text: string): number[] {
  // The replacements are one code unit for one, so an index in `words` is an index in `text`.
  const words = text.replace(QUOTED, (quote) => quote.replace(/([.!?…])(\s)/gu, ",$2").replace(/[。！？]/gu, "、"));
  const starts = [...words.matchAll(WIDE_END)].map((found) => found.index + found[0].length);
  for (const found of words.matchAll(BOUNDARY)) {
    const [whole, end] = found;
    if (end === ".") {
      const word =
        words
          .slice(Math.max(0, found.index - WORD_REACH), found.index)
          .match(/[\p{L}\p{N}]+$/u)?.[0]
          ?.toLowerCase() ?? "";
      if (endsNoSentence(word)) {
        continue;
      }
    }
    starts.push(found.index + whole.length);
  }
  return starts.sort((a, b) => a - b);
}

/** How many sentences the words hold. */
export function sentencesIn(text: string): number {
  return 1 + sentenceStarts(text).length;
}

/** The words cut into their sentences, each as the person wrote it; one when they hold one. */
export function sentencesOf(text: string): string[] {
  const starts = sentenceStarts(text);
  return [0, ...starts].map((from, at) => text.slice(from, starts[at] ?? text.length).trim()).filter((each) => each.length > 0);
}

/** Why the words are not one fact, or undefined when they are. The length is read first, so no sentence is counted in a text longer than one fact takes. */
export function notOneFact(text: string): { readonly sentences: number } | { readonly points: number } | undefined {
  const points = [...text].length;
  if (points > MAX_FACT_POINTS) {
    return { points };
  }
  const sentences = sentencesIn(text);
  return sentences > 1 ? { sentences } : undefined;
}
