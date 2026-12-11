// Reading recovery words back as the person types them (crypto objects spec, rule 30; backend API spec, rule 98): lower case, single spaces,
// numbers and commas around them dropped, and a word given by its first four letters or more completed, which the English list makes unique.
// The crypto core checks what this reads, its checksum included; nothing here decides whether words are the account's.
import { ENGLISH_WORDS } from "@sylo/protocol/recovery-words";

/** How many recovery words there are (rule 30). */
export const WORD_COUNT = 24;
/** The letters that make a word unique in the English list. */
const UNIQUE_PREFIX = 4;
const KNOWN = new Set(ENGLISH_WORDS);
// A number before a word, as a list written down or copied carries one: "1.", "12)", "3:" or "4".
const NUMBERING = /^\d+[.):]?/;

/** What's wrong with typed words before the core sees them, in rule 30's order: their count, then the first word not in the list. */
export type WordsProblem =
  | { readonly kind: "count"; readonly count: number }
  /** `index` counts from 1, as the words are numbered. */
  | { readonly kind: "unknown"; readonly index: number; readonly word: string };

/** The person's text as tokens: lower case, split on white space and commas, numbering dropped. */
export function tokensOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[\s,]+/)
    .map((token) => token.replace(NUMBERING, ""))
    .filter((token) => token !== "");
}

/** The word a token stands for: itself when it's in the list, or the one word it begins when it has at least four letters. */
export function completed(token: string): string | undefined {
  if (KNOWN.has(token)) {
    return token;
  }
  if (token.length < UNIQUE_PREFIX) {
    return undefined;
  }
  const matches = ENGLISH_WORDS.filter((word) => word.startsWith(token));
  return matches.length === 1 ? matches[0] : undefined;
}

/** Words of the list that begin with `prefix`, at most `limit`, for the person to pick from while they type. */
export function suggestions(prefix: string, limit = 4): string[] {
  const found: string[] = [];
  if (prefix === "") {
    return found;
  }
  for (const word of ENGLISH_WORDS) {
    if (word.startsWith(prefix)) {
      found.push(word);
      if (found.length === limit) {
        break;
      }
    }
  }
  return found;
}

/** The word being typed: the text's last token, while no space or comma follows it. */
export function partialWord(text: string): string {
  if (/[\s,]$/.test(text)) {
    return "";
  }
  return tokensOf(text).at(-1) ?? "";
}

/** The text with the word being typed replaced by `word`, and a space after it for the next. */
export function withWord(text: string, word: string): string {
  const partial = partialWord(text);
  const kept = partial === "" ? text : text.replace(/[^\s,]*$/, "");
  return `${kept}${word} `;
}

/** Rule 30's reading as far as the list goes: 24 words, each in it or completed from its first letters, joined by single spaces. */
export function readWords(text: string): { readonly ok: true; readonly words: string } | { readonly ok: false; readonly problem: WordsProblem } {
  const tokens = tokensOf(text);
  if (tokens.length !== WORD_COUNT) {
    return { ok: false, problem: { kind: "count", count: tokens.length } };
  }
  const words: string[] = [];
  for (const [index, token] of tokens.entries()) {
    const word = completed(token);
    if (word === undefined) {
      return { ok: false, problem: { kind: "unknown", index: index + 1, word: token } };
    }
    words.push(word);
  }
  return { ok: true, words: words.join(" ") };
}
