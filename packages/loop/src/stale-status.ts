// A turn's reply about where a task's work stands, written before the task's own reply landed and committed after it: "Still working, it's about halfway
// through", "I've kicked off a browser task", "I haven't found any restaurants yet" under the full answer (the 2026-11-10 bench, theme 2). A turn reads the
// chat as it was when it began, and a task that ends while the turn thinks says its reply first; the turn's line then tells the person the opposite of what
// they just read. Such a reply is never written once a task of the chat has said its reply since the turn began and none of the chat's tasks is still going
// (the client protocol, rule 57, change `stale-status-is-no-reply`): the task's reply is the answer. This module only reads words: whether a reply says work
// is under way, not done yet, never started, or will come later. Told by rules on English words, like the reply checks in `promises.ts`: cheap, and when they
// miss, the reply is written as before.
import { claimsStarted, promisesFollowUp } from "./promises.ts";

/** The longest reply that is read for this, in UTF-16 units: a reply held whole before it is written (`PROGRESS_HOLD_CHARS`). A longer one is an answer. */
export const STALE_STATUS_MAX_CHARS = 400;

// Saying the work still goes, or how long it has left: true of a task going, stale once none is.
const GOING = [
  /\bstill (?:working|going|running|on it|at it|searching|looking|checking|counting|digging|reading|busy|in progress|chugging|going through|crunching|pulling|gathering|collecting|loading)\b/,
  /\b(?:halfway|half way|half-way|part way|partway)(?: through| there| done)?\b/,
  /\b(?:almost|nearly|just about) (?:done|there|finished|ready|through|wrapped)\b/,
  /\bany (?:minute|moment|second|time) now\b/,
  /\b(?:should|will|it'll|they'll) (?:be )?(?:with you|land|arrive|come through|come in|come back|be back|be done|be ready|finish|wrap up)\b/,
  /\b(?:in|within|takes?|taking|another|for|give it|need|needs) (?:a |another |just a |only a )?(?:few |couple of |couple |more )?(?:minute|minutes|min|mins|moment|moments|second|seconds|secs|bit)\b(?! ago)/,
  /\b(?:running|going|working|chugging|ticking) (?:away |along )?in the background\b/,
  /\b(?:so far|up to now)\b/,
  /\b(?:running|going|working) (?:now|again)\b/,
  /\b(?:set|got|have|has) (?:a |the |it |that |this )?(?:[\w-]+ ){0,2}(?:running|going)\b/,
];
// A word before a "going" phrase that says it is not going ("nothing is still running", "no longer working").
const NOT_GOING = /\b(?:not|no|nothing|none|no longer|isn't|aren't|wasn't|isnt)\b/;

// Saying it isn't done yet, or never ran: contradicted by the reply that landed.
const NOT_YET = [
  /\b(?:not|isn't|hasn't|haven't|has not|have not|is not|aren't|nothing)\b[^.!?\n]{0,40}\byet\b/,
  /\b(?:haven't|have not|hasn't|has not|didn't|did not|hadn't|had not|never|wasn't|was not)(?: actually| even| really| yet| properly)? (?:start|started|kick|kicked|run|ran|gather|gathered|find|found|search|searched|look|looked|get|got|begin|began|begun|collect|collected|pull|pulled|come back|finish|finished)\b/,
  /\b(?:can't|cannot|can not|couldn't|unable to) (?:run|do|start|search|check|look|get|find|gather|pull)\b[^.!?\n]{0,40}\bhere\b/,
];

/** `text`'s sentences, lowercased, with curly apostrophes made plain and the words of quotes left out (they are someone else's). */
function sentences(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/"[^"]*"|“[^”]*”/g, " ")
    .split(/(?<=[.!?…])\s+|\n+/u)
    .map((each) => each.trim())
    .filter((each) => each !== "");
}

/** Whether a sentence says the work still goes, with no "not" or "nothing" before the words that say so. */
function saysGoing(sentence: string): boolean {
  return GOING.some((pattern) => {
    const match = pattern.exec(sentence);
    return match !== null && !NOT_GOING.test(sentence.slice(0, match.index));
  });
}

/**
 * Whether `text`, a turn's whole reply, tells where background work stands as of before it ended: that it is started, still going, part way, due in a while, will
 * be reported later, not done yet, or never ran. Only a short reply (`STALE_STATUS_MAX_CHARS`) is read; any one sentence that says so is enough.
 */
export function talksOfWorkUnderWay(text: string): boolean {
  if (text.length > STALE_STATUS_MAX_CHARS || text.trim() === "") {
    return false;
  }
  if (claimsStarted(text) || promisesFollowUp(text)) {
    return true;
  }
  return sentences(text).some((sentence) => saysGoing(sentence) || NOT_YET.some((pattern) => pattern.test(sentence)));
}

/** A task that ended, as `staleStatus` reads it: when, and whether it was another chat's. */
export interface EndedSince {
  readonly endedAt: number;
  readonly elsewhere?: boolean;
}

/**
 * Whether a turn's closing `reply` is a stale word on the work: a task of the turn's chat ended (and said its reply) at or after `began`, when the turn started, none
 * of the chat's tasks is going now (`going`), and the reply tells where work stands (`talksOfWorkUnderWay`). Then it is not written.
 */
export function staleStatus(reply: string, began: number, ended: readonly EndedSince[], going: number): boolean {
  return going === 0 && ended.some((task) => task.elsewhere !== true && task.endedAt >= began) && talksOfWorkUnderWay(reply);
}
