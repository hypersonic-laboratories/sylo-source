// What a person's own object decides about their chats, in functions that hold nothing (docs/specs/chats/v1.md, rules 6, 7, 17, 25, 29 and 30, and for a group rules
// 29, 40, 43, 50 and 52).
import type { ChatAlerts } from "@sylo/protocol/chat";
import type { GroupStanding, PassKind } from "./own-object.ts";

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
/**
 * How long a place kept for a group's `join` stands with no `member` told (rule 52): a few minutes, which covers a chat's object that restarted before it could
 * say, and a release that crossed a retried join. A `make`'s place stands as long as its pass.
 */
export const PLACE_MS = 300_000;
/** How many open invites a person's list keeps: past it the oldest one counts as ended here, so nobody can grow another's list without end (rule 29). */
export const OPEN_INVITES = 100;
/** How long the row of a group the person is out of stays in their list after their last word there (rule 29). */
export const OUT_KEPT_MS = 2_592_000_000;
/** How long a page of the account's own line, read for a line note, is given again to the groups that ask after the same statement (rule 44). */
export const NOTE_KEPT_MS = 60_000;

/**
 * What the own object knows when a device asks for a pass (rule 7). Whoever asks passed rule 6's steps 3 and 4 already: a full device, or from 1.7 a web device the
 * newest head lists, before its `until` and not retired. So the vectors' input `full`, which from 1.7 stands for either, is always true here and decides nothing.
 */
export interface PassFacts {
  /** The person holds a contact row that names the other account. */
  readonly contact: boolean;
  readonly restricted: boolean;
  readonly terms: boolean;
  /** The person's list holds the chat, shown or not. Where their Sylo lives counts for nothing: from 1.6 a relay gives a pass that sends as the cloud does (rule 7). */
  readonly listed: boolean;
}

/** Which pass is due (rule 7), or why there is none (rule 6, step 7). */
export function passKind(facts: PassFacts): PassKind | "no_contact" {
  if (facts.contact && facts.terms && !facts.restricted) {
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
 * The pause at the head `seq`. From 1.6 no own object sets one (rule 17): `paused` is always false, and this lifts one set before. A chat takes a notice for each
 * number, and only a higher one. So the number is the head's own, but where the chain gave way to another (the crypto objects spec, rule 341) and the head has a
 * number that was used before: then it is the next one that wasn't.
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

/** How far along one invite a standing is: an invite, then a member, then out of it, one way or another. */
const ALONG: Readonly<Record<GroupStanding, number>> = Object.freeze({ invited: 0, member: 1, left: 2, removed: 2, declined: 2, ended: 2 });

/** A group's row as its standing goes: where the person stands, and the log number of their newest invite, when they were invited. */
export interface Standing {
  readonly standing: GroupStanding;
  readonly invite: number | undefined;
}

/**
 * Whether a word of where the person stands in a group is newer than what the row has (rules 29, 40 and 43). The chat's object tells each word until it is answered,
 * so one may come twice, or late, after a newer one too. Each word carries the log number of the person's newest invite, none for a maker who was never invited:
 * the log numbers invites in order, as no signer's clock does. One of an earlier invite than the row's is old, and one of a later invite new. Along one invite a
 * person goes from invited to member to out, and never back.
 */
export function standingIsNewer(row: Standing | undefined, told: { readonly standing: GroupStanding; readonly invite?: number | undefined }): boolean {
  if (row === undefined) {
    return true;
  }
  const [was, now] = [row.invite ?? 0, told.invite ?? 0];
  return now === was ? ALONG[told.standing] >= ALONG[row.standing] : now > was;
}

/** Whether a person stands out of a group: they left, were taken out, declined, or their invite ended. */
export function outOf(standing: GroupStanding): boolean {
  return ALONG[standing] === 2;
}

/** Whether a bell in a group asks for an alert by the person's own setting (rule 50): all of them, those that mention them, or none. */
export function groupAlerts(alerts: ChatAlerts, mentioned: boolean): boolean {
  return alerts === "all" || (alerts === "mentions" && mentioned);
}

/**
 * How many of a group's messages are after the read mark (rules 29 and 30): the newest a bell told of, less the mark. The own object hears no count of everyone's
 * messages in a group, so the person's own message moves the mark up to it, and none of theirs is then after it.
 */
export function groupUnread(heard: number, read: number): number {
  return Math.max(0, heard - read);
}
