// What the person asked to forget stays out of what the model reads (the local bench, 2026-11-23): "save my passport number C83920174", then "take my passport
// number out of what you keep", then "what's my passport number?" got the number back from the chat itself, though nothing kept held it. A value they gave in the
// chat, a number or a code, is blanked in the history every later turn reads once a message of theirs asks to forget or take out the thing it was about.
// Words only: no model reads these, and when they miss, the history stands as it was.
import type { Message } from "@earendil-works/pi-ai";
import { type Committed, theirWords } from "./store.ts";

/** What a blanked value reads as in the history. */
export const TAKEN_OUT = "(taken out at their ask)";

/** A message that asks to forget or take out something of theirs ("forget my PIN", "take my passport number out of what you keep"); never "don't forget". */
const FORGET_ASK = /(?:^|[^\p{L}])(?<!(?:don['’]?t|do\s+not|never|not)\s+)(?:forget|delete|remove|erase|wipe|take\s+(?:[\p{L}'’]+\s+){0,5}?out)(?![\p{L}])/iu;

/** The words of a forget ask that name no thing: the verbs, the small words and where it was kept. */
const NAMES_NOTHING: ReadonlySet<string> = new Set([
  "forget",
  "delete",
  "remove",
  "erase",
  "wipe",
  "take",
  "keep",
  "kept",
  "keeps",
  "what",
  "that",
  "this",
  "those",
  "these",
  "from",
  "about",
  "everything",
  "anything",
  "please",
  "actually",
  "second",
  "thought",
  "also",
  "just",
  "your",
  "have",
  "with",
  "into",
  "them",
  "they",
  "there",
  "note",
  "notes",
  "details",
  "saved",
  "save",
  "know",
  "said",
  "told",
  "again",
  "anymore",
]);

/** A value worth blanking: a run of letters and digits with four digits or more (a passport, a phone, a code), or four digits that are no year. */
function isValue(token: string): boolean {
  const digits = token.replaceAll(/\P{N}/gu, "").length;
  return (token.length >= 5 && digits >= 4) || (/^\p{N}{4}$/u.test(token) && !/^(?:19|20)\d\d$/u.test(token));
}

const valuesIn = (text: string): string[] => (text.match(/[\p{L}\p{N}][\p{L}\p{N}-]*[\p{L}\p{N}]/gu) ?? []).filter(isValue);

const wordsIn = (text: string): string[] => (text.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((word) => !NAMES_NOTHING.has(word));

/** Two words are one when they are equal or one begins the other ("passport" and "passports"). */
const sameWord = (a: string, b: string): boolean => a === b || a.startsWith(b) || b.startsWith(a);

/**
 * The values the person asked to forget, among `messages` (the chat in view, oldest first): each value of an earlier message of theirs that shares a word with a later
 * message of theirs asking to forget or take out (a bare "forget that" means the message just before it), and that they did not give again after that ask.
 */
export function forgottenValues(messages: readonly Committed[]): string[] {
  return forgottenIn([...messages].sort((a, b) => a.seq - b.seq).flatMap((message) => theirWords(message) ?? []));
}

/** `forgottenValues` over the person's own words, oldest first: for a reader that holds their words already (the background sweep). */
export function forgottenIn(theirs: readonly string[]): string[] {
  const out = new Set<string>();
  theirs.forEach((ask, at) => {
    if (!FORGET_ASK.test(ask)) {
      return;
    }
    const named = wordsIn(ask);
    const before = theirs.slice(0, at);
    const about = named.length === 0 ? before.slice(-1) : before.filter((text) => wordsIn(text).some((word) => named.some((name) => sameWord(word, name))));
    const later = theirs.slice(at + 1).join("\n");
    for (const value of about.flatMap(valuesIn)) {
      if (!(later.includes(value) || ask.includes(value))) {
        out.add(value);
      }
    }
  });
  return [...out];
}

/** Whether `text` holds one of `values`, spaces aside: "C83920174", and "07700 900456" written as "07700900456" or as given. */
export function holdsForgotten(text: string | undefined, values: readonly string[]): boolean {
  if (text === undefined || values.length === 0) {
    return false;
  }
  const bare = text.replaceAll(/\s+/gu, "");
  return values.some((value) => text.includes(value) || bare.includes(value));
}

/** `history` with every one of `values` blanked, in every message and every part of one (words, commands replayed, their results); a copy of `history` when there are none. */
export function withoutForgotten(history: readonly Message[], values: readonly string[]): Message[] {
  if (values.length === 0) {
    return [...history];
  }
  let text = JSON.stringify(history);
  for (const value of values) {
    text = text.replaceAll(value, TAKEN_OUT);
  }
  return JSON.parse(text) as Message[];
}
