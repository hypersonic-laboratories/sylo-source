/**
 * The space above a row of the chat, and between the parts of one reply. Two values, the same on every width (phone, tablet, web, desktop), decided by one question:
 * does this row continue the run of the one above it (`continuesRun` in ./stamps, the same test that decides which bubble keeps its tail corner)?
 *  - RUN, 4: yes. Same speaker, words to words, nothing between them. ChatGPT on desktop keeps 5 px between its bubbles at a 28 px line (0.19 of a line), one on a phone
 *    4.1 dp at a 22 dp line (0.19), iMessage 2 to 4 pt. Ours: 4 at a 22 line.
 *  - BREAK, 16: anything else. A sender change, a card on either side, a quote, a "not delivered" line, a reply led by its Worked ledger or with no words, a time over the
 *    row. ChatGPT keeps 23 to 25 px at a sender change (0.84 of a line), another 17 to 18 px at a 24 px line (0.75), iMessage clones 16: 0.75 to 0.84 of our 22 line, on the 4 pt grid 16.
 * Inside one reply the parts follow the same two values by their edges (`gapBetween`): words to words 4, any card edge 16.
 *
 * It is set here and nowhere else: the screen puts it on each row's wrapper and a reply puts it between its own parts, so no card, file or other embedded item carries an
 * outer margin of its own (row-rhythm.guard.test.ts fails if one does). The window's width never changes it.
 *
 * One thing sits over a row beside the gap, and is part of the row: a time stamp (./stamps, drawn in the screen's row wrapper with its own STAMP_ABOVE room). A time is shown
 * as a stamp, never as a third gap size; the row under it starts a new run, so its gap is the break.
 */
import type { Edge } from "./edges";
import { continuesRun } from "./stamps";
import type { ChatItem } from "./store";

export { type Edge, edgesOf } from "./edges";

/** Inside a run (RUN) and at a run break (BREAK), on every width. */
export const ROW_GAP = { run: 4, break: 16 } as const;

/** The space for a row that continues the run above it (or not): the one place the two values are chosen between. */
export function gapOfRun(continues: boolean): number {
  return continues ? ROW_GAP.run : ROW_GAP.break;
}

/** The gap between an `above` edge and a `below` edge inside one reply: words to words is a run, any card edge a break. */
export function gapBetween(above: Edge, below: Edge): number {
  return gapOfRun(above === "words" && below === "words");
}

/** The space above `item`, under `prev` (undefined for the first row). */
export function rowGap(prev: ChatItem | undefined, item: ChatItem): number {
  return prev ? gapOfRun(continuesRun(prev, item)) : 0;
}
