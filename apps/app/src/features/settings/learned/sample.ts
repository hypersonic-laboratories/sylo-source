/**
 * The sample-data build's "What your Sylo learned": seven short lines, five on how to work with the person and two on their apps and commands,
 * learned over the last three weeks, and the time of the last look back. Times hang off `now` (the clock the app reads, so `?at=9:41` pins them)
 * and never fall after it.
 */
import { DAY, HOUR } from "../../things/time";

import type { KnowHowLine } from "./model";

/** [days ago, kind, words]: ids follow the order they were learned, the oldest first. */
const TABLE: readonly (readonly [number, KnowHowLine["kind"], string])[] = [
  [19, "way", "Keeps messages short and plain, with the answer first."],
  [14, "tool", "Prefers the calendar command over a note when a time is named."],
  [11, "way", "Wants a check-in before anything is sent in their name."],
  [8, "way", "Likes plans as short numbered steps."],
  [5, "tool", "Uses the shopping list command for groceries, not the notes."],
  [2, "way", "Mornings are for quick answers; longer talks come in the evening."],
  [0, "way", "Says “later” when they want a reminder tomorrow morning."],
];

/** The sample lines at `now`, oldest first as the server keeps them. */
export function sampleLines(now: number): KnowHowLine[] {
  return TABLE.map(([ago, kind, text], index) => ({
    id: index + 1,
    kind,
    text,
    at: new Date(Math.min(now - HOUR * (ago === 0 ? 3 : 1) - DAY * ago, now - HOUR)).toISOString(),
  }));
}

/** When the sample looked back last: a few hours ago. */
export const sampleReflected = (now: number): string => new Date(now - 5 * HOUR).toISOString();
