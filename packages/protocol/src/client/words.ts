// Custom words applied to a transcript, and the prompt that leans a speech engine toward them (client protocol, rules 538 to 545). An engine
// writes "silo" for Sylo whatever it is asked, so the fix is made afterwards, on the text, by the person's own list: one deterministic pass,
// no guessing at words nobody listed. Nothing here keeps a word: each call reads what it is given.
import { type CustomWord, wordKey } from "./voice.ts";

/** One edit the pass made, as UTF-16 indexes into the text it was given. */
export interface WordReplacement {
  readonly start: number;
  readonly end: number;
  readonly before: string;
  readonly after: string;
}

interface Form {
  readonly words: readonly string[];
  readonly canonical: string;
  // The canonical's own spelling only corrects a span that differs from it in case alone, so "Sylo Pod" is not rewritten to a "Sylo-pod" entry.
  readonly caseOnly: boolean;
}

/** The custom words, compiled once and applied to many transcripts. */
export interface WordRules {
  // Forms by their lower-cased first word, longest form first, so a text word that matches nothing costs one lookup.
  readonly byFirstWord: ReadonlyMap<string, readonly Form[]>;
}

interface Token {
  readonly lower: string;
  readonly start: number;
  readonly end: number;
}

// Letters, digits, underscore and apostrophes make a word, so an identifier such as `sylo_messages_ui` is one word and a term cannot reach inside it.
const WORD = /[\p{L}\p{N}_'’]+/gu;
const EDGE_APOSTROPHES = /^['’]+|['’]+$/gu;

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  for (const match of text.matchAll(WORD)) {
    // Edge apostrophes are quotes more often than part of a word: 'silo' in single quotes is still silo.
    const word = match[0].replace(EDGE_APOSTROPHES, "");
    if (word === "") {
      continue;
    }
    const start = match.index + match[0].indexOf(word);
    tokens.push({ lower: word.toLowerCase(), start, end: start + word.length });
  }
  return tokens;
}

/** The most words in a form that is matched: a longer one is ignored, so the pass costs a bounded few steps at each word of a long transcript. */
export const MAX_FORM_WORDS = 8;

/**
 * What a speech-to-text writes for your Sylo's own name. Always applied, after the person's words, so a word of theirs that claims one of these
 * keeps it ("silo", for someone who keeps silos).
 */
export const BUILT_IN_WORDS: readonly CustomWord[] = [{ word: "Sylo", heard: ["silo", "cylo", "sylow", "sila", "silla", "celo", "sailo", "cilo"] }];

/**
 * Compiles the list. A word contributes one form per way it is heard, then its own spelling, which corrects a case-variant of it ("Quoll" to the
 * "quoll" the person typed). The first word to claim a form keeps it, so two entries never disagree about it.
 */
export function compileWords(words: readonly CustomWord[]): WordRules {
  const byFirstWord = new Map<string, Form[]>();
  const claimed = new Set<string>();
  const add = (raw: string, canonical: string, caseOnly: boolean): void => {
    const parts = tokenize(raw).map((token) => token.lower);
    const [first] = parts;
    const key = parts.join(" ");
    if (first === undefined || parts.length > MAX_FORM_WORDS || claimed.has(key)) {
      return;
    }
    claimed.add(key);
    const bucket = byFirstWord.get(first) ?? [];
    bucket.push({ words: parts, canonical, caseOnly });
    byFirstWord.set(first, bucket);
  };
  for (const entry of words) {
    for (const heard of entry.heard ?? []) {
      add(heard, entry.word, false);
    }
    add(entry.word, entry.word, true);
  }
  for (const entry of BUILT_IN_WORDS) {
    for (const heard of entry.heard ?? []) {
      add(heard, entry.word, false);
    }
    add(entry.word, entry.word, true);
  }
  for (const bucket of byFirstWord.values()) {
    // Longest first, so "grok bot" is tried before "grok".
    bucket.sort((left, right) => right.words.length - left.words.length);
  }
  return { byFirstWord };
}

// A form matches at token i when its words follow one another with only white space or a hyphen between them, so "chat gpt" and "chat-gpt" are
// one sighting and "chat, gpt" is not.
function matchesAt(tokens: readonly Token[], index: number, form: Form, text: string): boolean {
  for (const [offset, word] of form.words.entries()) {
    const token = tokens[index + offset];
    if (token === undefined || token.lower !== word) {
      return false;
    }
    const previous = tokens[index + offset - 1];
    if (offset > 0 && previous !== undefined && !/^[\s-]*$/u.test(text.slice(previous.end, token.start))) {
      return false;
    }
  }
  return true;
}

// The canonical spelling, shouted if the text it replaces was: one capital is the ordinary start of a sentence, so two letters all upper case.
function casedAs(canonical: string, matched: string): string {
  let letters = 0;
  let upper = 0;
  for (const char of matched) {
    if (!/\p{L}/u.test(char)) {
      continue;
    }
    letters += 1;
    if (char === char.toUpperCase() && char !== char.toLowerCase()) {
      upper += 1;
    }
  }
  return letters >= 2 && upper === letters ? canonical.toUpperCase() : canonical;
}

/**
 * Rewrites `text` by the rules in one left-to-right pass: at each word the longest form that starts there wins, and the span it covers is never
 * read again, so nothing a rule writes can be rewritten by another. Returns the same string when nothing changed.
 */
export function applyWords(rules: WordRules, text: string): { text: string; replacements: readonly WordReplacement[] } {
  if (rules.byFirstWord.size === 0 || text === "") {
    return { text, replacements: [] };
  }
  const tokens = tokenize(text);
  const replacements: WordReplacement[] = [];
  const pieces: string[] = [];
  let written = 0;
  for (let index = 0; index < tokens.length; ) {
    const first = tokens[index];
    const found = first === undefined ? undefined : firstMatch(rules.byFirstWord.get(first.lower), tokens, index, text);
    if (first === undefined || found === undefined) {
      index += 1;
      continue;
    }
    const last = tokens[index + found.words.length - 1];
    if (last !== undefined) {
      const before = text.slice(first.start, last.end);
      const after = casedAs(found.canonical, before);
      if (after !== before) {
        pieces.push(text.slice(written, first.start), after);
        written = last.end;
        replacements.push({ start: first.start, end: last.end, before, after });
      }
    }
    index += found.words.length;
  }
  if (replacements.length === 0) {
    return { text, replacements };
  }
  pieces.push(text.slice(written));
  return { text: pieces.join(""), replacements };
}

function firstMatch(bucket: readonly Form[] | undefined, tokens: readonly Token[], index: number, text: string): Form | undefined {
  for (const form of bucket ?? []) {
    const last = tokens[index + form.words.length - 1];
    const first = tokens[index];
    if (last === undefined || first === undefined || !matchesAt(tokens, index, form, text)) {
      continue;
    }
    if (form.caseOnly && text.slice(first.start, last.end).toLowerCase() !== form.canonical.toLowerCase()) {
      continue;
    }
    return form;
  }
  return undefined;
}

/** The most terms the prompt names. */
export const MAX_PROMPT_TERMS = 32;
/** The longest prompt, in characters: Whisper reads a few hundred tokens of it and anything longer only crowds the audio. */
export const MAX_PROMPT_CHARACTERS = 500;

/** "Names and terms: A, B, C." from the words as the person wants them written (not the ways they are misheard); '' when there are none. */
export function wordsPrompt(words: readonly CustomWord[]): string {
  const seen = new Set<string>();
  const terms: string[] = [];
  let length = "Names and terms: .".length;
  for (const entry of words) {
    const key = wordKey(entry.word);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const added = entry.word.length + (terms.length === 0 ? 0 : 2);
    if (terms.length >= MAX_PROMPT_TERMS || length + added > MAX_PROMPT_CHARACTERS) {
      break;
    }
    terms.push(entry.word);
    length += added;
  }
  return terms.length === 0 ? "" : `Names and terms: ${terms.join(", ")}.`;
}
