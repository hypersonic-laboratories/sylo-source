/**
 * The person's custom words as a list that is edited and checked here before it is sent: plain TypeScript, so every rule is tested. A word is
 * the spelling they want; "sounds like" are the spellings an engine writes instead, which get put right. The limits and the meaning of "the
 * same word" are the protocol's own (`wordKey`, `wordsProblem`), so a list that passes here is one your Sylo keeps.
 */
import { t } from "@lingui/core/macro";
import { type CustomWord, cleanedWord, MAX_CUSTOM_WORD, MAX_CUSTOM_WORDS, MAX_WORD_HEARD, wordKey, wordsProblem } from "@sylo/protocol/client/voice";

export { MAX_CUSTOM_WORD, MAX_CUSTOM_WORDS, MAX_WORD_HEARD };

/** A word as the form holds it while it is typed: nothing is cleaned until it is checked. */
export type Draft = { readonly word: string; readonly heard: readonly string[] };

export const EMPTY_DRAFT: Draft = { word: "", heard: [] };

export const draftOf = (entry: CustomWord): Draft => ({ word: entry.word, heard: entry.heard ?? [] });

const length = (text: string): number => [...text].length;

/** What the form says when something can't be kept, and which field it is about. */
export type DraftProblem = { readonly field: "word" | "heard"; readonly words: string };

export const wordTwice = (): string => t`That word is already in your list`;
export const wordTooLong = (): string => {
  const max = MAX_CUSTOM_WORD;
  return t`Words can be up to ${max} characters`;
};
export const listFull = (): string => {
  const max = MAX_CUSTOM_WORDS;
  return t`You can keep up to ${max} words. Delete one to add another`;
};
export const heardTooMany = (): string => {
  const max = MAX_WORD_HEARD;
  return t`Up to ${max} spellings for each word`;
};
export const heardTwice = (): string => t`You already added that spelling`;
export const heardIsWord = (): string => t`That’s the word itself`;
export const notKept = (): string => t`Sylo can’t keep that word`;

/** The draft with its spellings cleaned: spaces collapsed, nothing empty, nothing twice, none that is the word itself, at most five. */
export function cleanDraft(draft: Draft): CustomWord {
  const word = cleanedWord(draft.word);
  const seen = new Set([wordKey(word)]);
  const heard: string[] = [];
  for (const each of draft.heard) {
    const text = cleanedWord(each);
    const key = wordKey(text);
    if (text === "" || seen.has(key)) continue;
    seen.add(key);
    heard.push(text);
  }
  return heard.length === 0 ? { word } : { word, heard: heard.slice(0, MAX_WORD_HEARD) };
}

/**
 * Whether `draft` can be added to `list` (or, with `editing`, the entry of that key changed to it), and if not what to say. An empty word is no
 * problem to show yet: there is nothing to save, and nothing to scold.
 */
export function checkDraft(list: readonly CustomWord[], draft: Draft, editing?: string): { entry?: CustomWord; problem?: DraftProblem; empty?: true } {
  const entry = cleanDraft(draft);
  if (entry.word === "") return { empty: true };
  if (length(entry.word) > MAX_CUSTOM_WORD) return { problem: { field: "word", words: wordTooLong() } };
  const others = editing === undefined ? list : list.filter((each) => wordKey(each.word) !== editing);
  if (others.some((each) => wordKey(each.word) === wordKey(entry.word))) return { problem: { field: "word", words: wordTwice() } };
  if (editing === undefined && list.length >= MAX_CUSTOM_WORDS) return { problem: { field: "word", words: listFull() } };
  if ((entry.heard ?? []).some((each) => length(each) > MAX_CUSTOM_WORD)) return { problem: { field: "heard", words: wordTooLong() } };
  const next = editing === undefined ? [...list, entry] : others.concat(entry);
  // control characters and hidden ones are the protocol's to refuse
  if (wordsProblem(next) !== undefined) return { problem: { field: "word", words: notKept() } };
  return { entry };
}

/** Adds a spelling to a draft: what was typed, cleaned. A spelling that can't be added says why. */
export function addHeard(draft: Draft, text: string): { draft: Draft; problem?: DraftProblem } {
  const heard = cleanedWord(text);
  if (heard === "") return { draft };
  if (draft.heard.length >= MAX_WORD_HEARD) return { draft, problem: { field: "heard", words: heardTooMany() } };
  if (length(heard) > MAX_CUSTOM_WORD) return { draft, problem: { field: "heard", words: wordTooLong() } };
  if (wordKey(heard) === wordKey(draft.word)) return { draft, problem: { field: "heard", words: heardIsWord() } };
  if (draft.heard.some((each) => wordKey(each) === wordKey(heard))) return { draft, problem: { field: "heard", words: heardTwice() } };
  return { draft: { ...draft, heard: [...draft.heard, heard] } };
}

export function removeHeard(draft: Draft, index: number): Draft {
  return { ...draft, heard: draft.heard.filter((_, i) => i !== index) };
}

/** The list with `entry` added, or put in place of the one of key `editing`. */
export function withWord(list: readonly CustomWord[], entry: CustomWord, editing?: string): CustomWord[] {
  if (editing === undefined) return [...list, entry];
  const at = list.findIndex((each) => wordKey(each.word) === editing);
  return at < 0 ? [...list, entry] : list.map((each, i) => (i === at ? entry : each));
}

export function withoutWord(list: readonly CustomWord[], key: string): CustomWord[] {
  return list.filter((each) => wordKey(each.word) !== key);
}

/** The order a list is shown in: alphabetical, ignoring case, so a word is found where it is expected. */
export function shownWords(list: readonly CustomWord[]): CustomWord[] {
  return [...list].sort((a, b) => wordKey(a.word).localeCompare(wordKey(b.word)));
}

/** "silo, sigh low": the spellings of an entry as a row says them; empty when it has none. */
export function heardLine(entry: CustomWord): string {
  return (entry.heard ?? []).join(", ");
}

export function sameWords(a: readonly CustomWord[], b: readonly CustomWord[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** How many more can be added; the form shows a count once it gets close. */
export const room = (list: readonly CustomWord[]): number => Math.max(0, MAX_CUSTOM_WORDS - list.length);
export const NEARLY_FULL = 90;
