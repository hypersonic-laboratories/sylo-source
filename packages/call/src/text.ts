// Small text helpers the call modules share: making a person's or a business's words safe to put in a fixed line or a prompt, and comparing
// what was said word by word, the way speech-to-text and text-to-speech change punctuation and case but not words.

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters and line separators are exactly what is removed.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu;

/**
 * `text` as one plain line: control characters and line breaks become spaces, runs of space fold to one, and it is cut to `max` characters
 * on a code point boundary. For names, topics and other words a person gave, which go into a fixed line or a prompt and must never start a
 * new line there (a new line in a prompt reads as a new instruction).
 */
export function oneLine(text: string, max: number): string {
  const flat = text.replace(CONTROL, " ").replace(/\s+/gu, " ").trim();
  const points = [...flat];
  return points.length <= max ? flat : points.slice(0, max).join("").trimEnd();
}

/** The words of `text` as spoken: split on space, each kept as written. */
export function wordsOf(text: string): string[] {
  return text.split(/\s+/u).filter((word) => word !== "");
}

/** A word as compared: lower case, letters and digits only, so "Tuesday," and "tuesday" are the same word. */
export function wordKey(word: string): string {
  return word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** The words of `text` as compared, empty ones (punctuation alone) dropped. */
export function wordKeys(text: string): string[] {
  return wordsOf(text)
    .map(wordKey)
    .filter((key) => key !== "");
}

/** Whether two texts say the same words, whatever their case, punctuation and spacing. */
export function sameWords(a: string, b: string): boolean {
  const left = wordKeys(a);
  const right = wordKeys(b);
  return left.length === right.length && left.every((key, index) => key === right[index]);
}
