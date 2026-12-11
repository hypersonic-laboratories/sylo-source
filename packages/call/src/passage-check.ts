// Whether a take of the person's voice, as the transcription model heard it, is the passage they were shown (client protocol, rule 716): the
// words heard against the passage's, in order, at least `PASSAGE_OVERLAP` of the passage's words found. A take of something else, of silence or
// of another person reading a few of the words isn't one, so no clone is made of a voice that didn't read what its consent names.
//
// Both texts are folded the same way first: lower case, curly quotes made straight and then dropped with the rest of the punctuation, and a
// number heard as digits read as its word, as speech-to-text writes "9" for "nine". The match is the longest common run of words in order, so a
// word heard wrong, dropped or added costs one word and never the rest.

import { VOICE_PASSAGE } from "./passage.ts";

/** The share of the passage's words a take must hold, in order. */
export const PASSAGE_OVERLAP = 0.8;

const NUMBER_WORDS: Readonly<Record<string, string>> = Object.freeze({
  "0": "zero",
  "1": "one",
  "2": "two",
  "3": "three",
  "4": "four",
  "5": "five",
  "6": "six",
  "7": "seven",
  "8": "eight",
  "9": "nine",
  "10": "ten",
  "11": "eleven",
  "12": "twelve",
});

/** The words of `text` as the check compares them. */
export function passageWords(text: string): string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’ʼ']/gu, "")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/u)
    .filter((word) => word !== "")
    .map((word) => NUMBER_WORDS[word] ?? word);
}

/** The share of `passage`'s words that `heard` holds in order, from 0 to 1. */
export function passageOverlap(heard: string, passage: string = VOICE_PASSAGE): number {
  const want = passageWords(passage);
  const got = passageWords(heard);
  if (want.length === 0) {
    return 0;
  }
  // The longest common subsequence, one row at a time: both texts are a minute of speech at most.
  let previous = new Array<number>(got.length + 1).fill(0);
  for (const word of want) {
    const row = new Array<number>(got.length + 1).fill(0);
    for (let index = 1; index <= got.length; index++) {
      row[index] = got[index - 1] === word ? (previous[index - 1] ?? 0) + 1 : Math.max(previous[index] ?? 0, row[index - 1] ?? 0);
    }
    previous = row;
  }
  return (previous[got.length] ?? 0) / want.length;
}

/** Whether `heard` is the passage: at least `PASSAGE_OVERLAP` of its words, in order. */
export function heardPassage(heard: string, passage: string = VOICE_PASSAGE): boolean {
  return passageOverlap(heard, passage) >= PASSAGE_OVERLAP;
}
