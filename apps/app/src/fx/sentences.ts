/**
 * Sentences of a plain text, one rule for every screen that says "the first sentence": a stop (. ! ? or an ellipsis) followed by a space ends one only
 * before a capital, a digit or an opening quote or bracket, and never after an abbreviation ("7 p.m.", "c. 753 BC", "e.g.", "Dr."), a single initial or inside a
 * number. Merging two sentences is harmless and splitting one is the visible bug, so a doubtful stop merges.
 *
 *   sentencesOf("Booked for 7 p.m. Thursday. Confirmation sent.")   // ["Booked for 7 p.m. Thursday.", "Confirmation sent."]
 */

const ABBREVIATIONS: ReadonlySet<string> = new Set([
  "a.m.",
  "p.m.",
  "e.g.",
  "i.e.",
  "etc.",
  "vs.",
  "c.",
  "ca.",
  "approx.",
  "mr.",
  "mrs.",
  "ms.",
  "dr.",
  "st.",
  "u.s.",
  "u.k.",
  "inc.",
  "ltd.",
  "jr.",
  "sr.",
  "fig.",
  "est.",
]);

/** What may open the next sentence. */
const OPENS = /^[\p{Lu}\p{N}"'“‘([]/u;

/** The stop's word as written (what is between the last space before the stop and the stop), without an opening quote or bracket. */
function wordBefore(text: string, index: number): string {
  let start = index;
  while (start > 0 && !/\s/u.test(text[start - 1] as string)) start--;
  return text.slice(start, index + 1).replace(/^[("'“‘[]+/u, "");
}

/** Whether the stop at `index` of `text` (a ". " or the like) ends a sentence. Reads only around the stop, so a long text costs its length once. */
function endsAt(text: string, index: number): boolean {
  const mark = text[index] as string;
  // the quote or bracket that closes the sentence goes with it; a space must follow, then something that opens a sentence
  let at = index + 1;
  while (at < text.length && /["'”’)\]]/u.test(text[at] as string)) at++;
  if (at >= text.length || !/\s/u.test(text[at] as string)) return false;
  while (at < text.length && /\s/u.test(text[at] as string)) at++;
  const next = text[at];
  if (next === undefined || !OPENS.test(next)) return false;
  if (mark !== ".") return true;
  const word = wordBefore(text, index);
  if (ABBREVIATIONS.has(word.toLowerCase())) return false;
  // a single initial ("J. Smith"), a number's own point ("3. 5") and "No. 5"
  if (/^\p{L}\.$/u.test(word)) return false;
  if (/^\d+\.$/u.test(word) && /\d/u.test(next)) return false;
  if (word === "No." && /\d/u.test(next)) return false;
  return true;
}

/** The sentences of `text` in order, each whole and trimmed; a text with no stop is one sentence, an empty one has none. */
export function sentencesOf(text: string): string[] {
  const flat = text.replace(/\s+/gu, " ").trim();
  const out: string[] = [];
  let from = 0;
  for (let i = 0; i < flat.length; i++) {
    const ch = flat[i];
    // an ideographic stop ends a sentence with no space after it
    if (ch === "。" || ch === "！" || ch === "？") {
      out.push(flat.slice(from, i + 1).trim());
      from = i + 1;
      continue;
    }
    if ((ch === "." || ch === "!" || ch === "?" || ch === "…") && endsAt(flat, i)) {
      // a run of stops ("?!", "...") and a closing quote end it together
      let end = i + 1;
      while (end < flat.length && /[.!?…"'”’)\]]/u.test(flat[end] as string)) end++;
      out.push(flat.slice(from, end).trim());
      from = end;
      i = end - 1;
    }
  }
  const rest = flat.slice(from).trim();
  if (rest !== "") out.push(rest);
  return out;
}
