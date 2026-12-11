// Each turn of a call is answered once. The line's assistant retries a turn when our answer is slow or cut (a deploy restarts your Sylo's
// object mid-turn), and sends the same turn to the fallback path when ours fails outright. A retried turn must get the words already said
// or being said, never a second model call: a second call would cost twice and could say something different from what the callee heard.
//
// A turn is known by what prompted it: the last message in the history that isn't your Sylo's (the callee's words, or one of our triggers)
// and how many such messages came before it. That is the same in every retry of a turn and different in the next one, even when the callee
// says the same words twice ("Hello?" ... "Hello?"). The key carries no words: it is a position and a hash, so it can be kept and logged.

import type { LineToolCall } from "./completions.ts";
import { wordKeys } from "./text.ts";
import type { HistoryMessage } from "./transcript.ts";

/** FNV-1a over UTF-16 code units, 32 bits, as eight hex digits. Not a secret or a MAC: only a short, stable name for the words. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * The key of the turn a history asks for: `<n>-<hash>`, where n counts the messages that aren't your Sylo's (the callee's, the system's and
 * ours) up to and including the last one, and the hash is of that message's words as compared (case and punctuation aside). Undefined for
 * a history with no such message.
 */
export function turnKey(history: readonly HistoryMessage[]): string | undefined {
  let count = 0;
  let last: HistoryMessage | undefined;
  for (const message of history) {
    if (message.role !== "assistant" && message.role !== "tool") {
      count += 1;
      last = message;
    }
  }
  if (last === undefined) {
    return undefined;
  }
  return `${count}-${fnv1a(`${last.role}:${wordKeys(last.text).join(" ")}`)}`;
}

/** A turn's answer as it was given: the words and the line's tools called. */
export interface TurnAnswer {
  readonly text: string;
  readonly toolCalls: readonly LineToolCall[];
}

/** The answers kept for retries: the last few turns. A retry comes within seconds, so a handful is plenty. */
export const TURNS_KEPT = 8;

export interface TurnLedger {
  readonly answers: readonly { readonly key: string; readonly answer: TurnAnswer }[];
}

export const EMPTY_LEDGER: TurnLedger = Object.freeze({ answers: Object.freeze([]) });

/** The answer already given to the turn `key`, if any. */
export function answered(ledger: TurnLedger, key: string): TurnAnswer | undefined {
  return ledger.answers.find((entry) => entry.key === key)?.answer;
}

/** The ledger with `answer` kept for `key` (replacing an earlier one for the same key), the oldest dropped past `TURNS_KEPT`. */
export function rememberAnswer(ledger: TurnLedger, key: string, answer: TurnAnswer): TurnLedger {
  const others = ledger.answers.filter((entry) => entry.key !== key);
  return { answers: [...others, { key, answer }].slice(-TURNS_KEPT) };
}
