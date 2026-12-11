// The one deterministic reading of "the same claim said another way": a repeat never depends on a vector or a model.

export const NEGATOR = /\b(?:not|never|no|without|dislikes?|hates?)\b|n['’]t\b/iu;

/** Relation and role words: "sister" and "brother" are one word apart in meaning space and two different people, so they must match as anchors do. */
const RELATION_WORD =
  /\b(?:sisters?|brothers?|mother|mom|mum|mama|father|dad|papa|sons?|daughters?|wife|husband|spouse|partner|boyfriend|girlfriend|fianc[eé]e?|boss|manager|friend|aunt|uncle|cousin|nieces?|nephews?|grand(?:ma|pa|mother|father|parents?)|step\w+|in-laws?|mother-in-law|father-in-law|roommate|colleague|neighbou?r|ex)\b/giu;

export function kinOf(text: string): Set<string> {
  return new Set((text.match(RELATION_WORD) ?? []).map((word) => word.toLowerCase().replace(/s$/u, "")));
}

export function sameSet(a: Set<string>, b: Set<string>): boolean {
  return a.size === b.size && [...a].every((word) => b.has(word));
}

const KEY_FUNCTION_WORDS = new Set(["a", "an", "the", "to", "of", "for", "in", "at", "on", "is", "are", "was", "i", "me", "my", "mine"]);
// Link and filler words that carry no claim: "PLC means X btw", "PLC stands for X" and "FYI PLC = X" are one claim.
const KEY_FILLER_WORDS = new Set(["mean", "means", "stand", "stands", "use", "uses", "called", "short", "equal", "equals", "refer", "refers", "btw", "fyi"]);
const KEY_FILLER_PHRASES = /\b(?:just so you know|by the way)\b/gu;

/**
 * The words of a claim, in order, with the person's and the Sylo's names, first-person words, function words and link words dropped and plurals stripped. One deterministic
 * key for "the same claim said another way", so a repeat never depends on a vector or a model: "Parallel City is PLC" is a different key from "PLC means Parallel City".
 */
export function claimKey(text: string, names: readonly string[] = []): string {
  const left = new Set(names.flatMap((name) => name.toLowerCase().split(/\s+/u)).filter((word) => word !== ""));
  const words = text
    .normalize("NFC")
    .toLowerCase()
    .replaceAll(/\{[a-z]+\}/gu, " ")
    .replaceAll(KEY_FILLER_PHRASES, " ")
    .replaceAll(/['’]s\b/gu, "")
    .replaceAll("=", " ")
    .match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
  return (words ?? [])
    .filter((word) => !left.has(word) && !KEY_FUNCTION_WORDS.has(word) && !KEY_FILLER_WORDS.has(word))
    .map((word) => (word.length > 3 && /[^su]s$/u.test(word) ? word.slice(0, -1) : word))
    .join(" ");
}

/** Whether two claims are one: equal keys, equal polarity, equal relation words. */
export function sameClaim(a: string, b: string, names: readonly string[] = []): boolean {
  const key = claimKey(a, names);
  return key !== "" && key === claimKey(b, names) && NEGATOR.test(a) === NEGATOR.test(b) && sameSet(kinOf(a), kinOf(b));
}

/** How many claim words the person's words may hold beyond the note's before they say more than it does: "I have a dog and his name is Bo" holds three beyond "Mira's dog is Bo". */
const QUOTE_SPARE_WORDS = 4;

/**
 * Whether the person's own words a note cites (`quote`) say that note's claim whole, so the same words said again are a repeat of it. They do not when other live notes
 * cite the same words (`citedBy` over one: each note holds a part of what was said), or when the words hold a second claim the note does not (over `QUOTE_SPARE_WORDS`
 * claim words that are not the note's): "my passport expires in 5 months and I'm going to Japan in April" is no repeat of a note that says only the trip
 * (staging, 2026-11-26).
 */
export function quoteIsWhole(note: string, quote: string, citedBy: number, names: readonly string[] = []): boolean {
  if (citedBy > 1) {
    return false;
  }
  const words = (text: string): string[] =>
    claimKey(text, names)
      .split(" ")
      .filter((word) => word !== "" && word !== "and");
  const held = new Set(words(note));
  return new Set(words(quote).filter((word) => !held.has(word))).size <= QUOTE_SPARE_WORDS;
}
