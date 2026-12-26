// What a person's own object decides about their chats, in functions that hold nothing (docs/specs/chats/v1.md, rules 6, 7, 17, 25, 29 and 30).
import type { PassKind } from "./own-object.ts";

/** How long the backend's answer about the account is good for (rule 7). */
export const SELF_FRESH_MS = 600_000;
/** The shortest time between two early asks of it (the backend API spec, rule 239). */
export const SELF_EARLY_MS = 10_000;
/** How long a device's word for one account stands against an answer asked for before it, or this soon after it (the people spec, rule 45). */
export const WORD_STANDS_MS = 60_000;
/**
 * From how long after a word about a contact an answer has to be asked for, to know better: one of a removal as above, one of a contact the computer's list lost at
 * once, and one that a link which ended may stand again by any answer that isn't older.
 */
export const CONTACT_WORD_MS = Object.freeze({ removed: WORD_STANDS_MS, missing: 0, again: 1 });
/** How many passes the account's devices may ask for in an hour (rule 6). */
export const PASS_ASKS = 600;
/** The rows past which a chat the person never had gets no pass (rule 29). */
export const MAX_ROWS = 10_000;
/** How many alerts one sender causes in an hour (rule 32). */
export const SENDER_ALERTS = 120;
export const HOUR_MS = 3_600_000;

/** What the own object knows when a device asks for a pass (rules 6 and 7). */
export interface PassFacts {
  /** The device isn't a web device. */
  readonly full: boolean;
  /** The person holds a contact row that names the other account. */
  readonly contact: boolean;
  readonly restricted: boolean;
  readonly terms: boolean;
  /** The person's Sylo lives on their computer (rule 17). */
  readonly home: boolean;
  /** The person's list holds the chat, shown or not. */
  readonly listed: boolean;
}

/** Which pass is due (rule 7), or why there is none (rule 6, steps 4 and 7). */
export function passKind(facts: PassFacts): PassKind | "full_device_required" | "no_contact" {
  if (!facts.full) {
    return "full_device_required";
  }
  if (facts.contact && facts.terms && !facts.restricted && !facts.home) {
    return "send";
  }
  return facts.listed ? "read" : "no_contact";
}

/** A place in a chat: a message's `seq`, and how many the other person had written by then. */
export interface Place {
  readonly seq: number;
  readonly count: number;
}

/** What came while the two weren't linked (rule 25): from after the first place to the second. */
export interface Span {
  readonly from: Place;
  readonly to: Place;
}

/** How many of the other person's messages are after the read mark, those of a span left out (rules 25 and 29). `count` is how many they wrote in all. */
export function unreadOf(count: number, read: number, spans: readonly Span[]): number {
  const skipped = spans.reduce((sum, { from, to }) => sum + Math.max(0, to.count - Math.max(from.count, read)), 0);
  return Math.max(0, count - read - skipped);
}

/** The pause as the own object last had it: whether, by which number the chats were last told of a change, and the newest number (rule 17). */
export interface Pause {
  readonly paused: boolean;
  readonly changed: number;
  readonly head: number;
}

/**
 * The pause at the head `seq`, which says of itself whether it names a home. A chat takes one word for each number, and only a higher one. So the number is the
 * head's own, but where the chain gave way to another (the crypto objects spec, rule 341) and a head that says otherwise has a number that was used before: then
 * it is the next one that wasn't.
 */
export function pauseAt(was: Pause | undefined, paused: boolean, seq: number): Pause {
  if (was === undefined) {
    return { paused, changed: seq, head: seq };
  }
  if (was.paused === paused) {
    return seq > was.head ? { ...was, head: seq } : was;
  }
  const head = Math.max(seq, was.head + 1);
  return { paused, changed: head, head };
}

/** When something that failed `tries` times before is tried again: after `first`, then at growing gaps, an hour at most (rules 8, 15 and 17). */
export function againAt(now: number, tries: number, first = 1000): number {
  return now + Math.min(first * 2 ** Math.min(tries, 20), HOUR_MS);
}
