/**
 * The pure part of the note under a change of the feed's brief that the person did not type: your Sylo changed it in a turn of the chat (or
 * another device did), and the app says so, with Undo, in words it draws itself from the brief it holds. The note is the person's safeguard for a
 * change made on their behalf, so no words of the model stand between the brief and their eyes.
 */

/** The most of the brief the note shows; the rest is on the Feed screen's instructions sheet. */
export const NOTICE_CLIP = 90;

import { t } from "@lingui/core/macro";

/** The words that tell the brief changed, with the brief clipped to a line or two. */
export function noticeWords(brief: string): string {
  const flat = brief.replace(/\s+/gu, " ").trim();
  const all = [...flat];
  const covers = all.length <= NOTICE_CLIP ? flat : `${all.slice(0, NOTICE_CLIP).join("").trimEnd()}…`;
  return t`Your feed now covers: ${covers}`;
}

/** Brief texts compared as the edge keeps them: spaces folded, ends trimmed. */
function same(a: string, b: string): boolean {
  return a.replace(/\s+/gu, " ").trim() === b.replace(/\s+/gu, " ").trim();
}

/** The brief as the app last held it and the one the person sent from this device, if any, as the note decides on a new brief. */
export interface BriefWatch {
  readonly seen: string | undefined;
  readonly own: string | undefined;
}

/** What the note says, and the words Undo puts back. */
export interface BriefChange {
  readonly words: string;
  readonly before: string;
}

/**
 * What a brief that has just arrived calls for. Nothing for the first brief the app hears (there is nothing it replaced), for the same words,
 * and for words the person sent from this device (they typed them); otherwise the change, with the brief it replaced.
 */
export function briefChange(watch: BriefWatch, now: string | undefined): BriefChange | null {
  if (now === undefined || watch.seen === undefined || same(watch.seen, now)) {
    return null;
  }
  return watch.own !== undefined && same(watch.own, now) ? null : { words: noticeWords(now), before: watch.seen };
}

/**
 * The note after a brief that has just arrived, given the note still showing. While a change is showing its Undo goes back to the brief from before
 * the first of them, not to the middle one: two changes in a row (a steered turn that sets the brief twice) are undone together, and the person's
 * own brief is what comes back. A change that lands where the note began says nothing (nothing to undo), and the person's own words, typed here
 * while a note shows, take it away (its Undo would undo them).
 */
export function noticeAfter(shown: BriefChange | null, watch: BriefWatch, now: string | undefined): BriefChange | null {
  if (now === undefined || watch.seen === undefined || same(watch.seen, now)) {
    return shown;
  }
  const told = briefChange(watch, now);
  if (told === null) {
    return null;
  }
  if (shown === null) {
    return told;
  }
  return same(shown.before, now) ? null : { ...told, before: shown.before };
}

let sentHere: string | undefined;

/** The brief the person sent from this device (the instructions sheet, or the note's own Undo): its arrival back is not a change made for them. */
export function briefSentHere(text: string): void {
  sentHere = text;
}

/** The brief last sent from this device. */
export function lastBriefSentHere(): string | undefined {
  return sentHere;
}

/** How far the note sits above the screen's bottom: above the tab bar and the composer, and when the keyboard is up, above the keyboard, which hides anything under it. */
export function noticeBottom(inset: number, keyboard: number): number {
  const above = 96;
  return (keyboard > 0 ? keyboard : Math.max(inset, 16)) + above;
}
