// From sylo3-rs app/src/features/thread/scrollAnchor.ts @ fe58b765
/**
 * The rules that decide when the thread may move under a reader. Pure (tested); ChatList.tsx (Android/iOS) and
 * ChatList.web.tsx are the two ways of applying them, Messages.tsx draws the "↓ new" pill from them.
 *
 *  - PINNED: within PINNED_WITHIN of the bottom. The thread follows growth (a reply streaming in, a sent bubble, a picture).
 *  - NOT PINNED, even by a little: nothing moves the viewport. The row being read stays at the same place on screen while
 *    text grows below it, earlier rows are read in above it, a picture loads or a group of steps opens or folds.
 *  - A SEND pins; the pill pins; a reader who drags up unpins, even in the middle of our own glide to the bottom.
 */
import { deepEqual } from "../data/deepEqual";
import type { Row } from "../data/rows";

/** Closer to the bottom than this (px / pt) counts as at the bottom. */
export const PINNED_WITHIN = 48;

/** While a finger or wheel is on the list, any move away from the bottom at all is the reader leaving it. */
export const HANDS_ON_WITHIN = 2;

/** Whether a reader `fromBottom` px above the end of the thread is at the bottom (`within`: how close counts). */
export const isPinned = (fromBottom: number, within: number = PINNED_WITHIN): boolean => fromBottom < within;

/**
 * During our own smooth glide to the bottom the scroller's position only ever increases. A step that goes UP can only be the
 * reader (a scrollbar drag, a key, a flick the touch handlers have not announced yet): it ends the glide and un-pins.
 */
export const readerPulledUp = (prevTop: number, top: number): boolean => top < prevTop - 1;

/**
 * Android/iOS list upside down: where the offset (0 = the bottom) should go when the viewport changes height, so the row the
 * reader is looking at does not move on screen. The keyboard opening shortens the viewport from the bottom edge: the content
 * is anchored to that edge, so a reader who is not at the bottom has to be moved up by exactly what was lost (and back down
 * when it closes). A pinned reader stays at 0 and sees the newest message above the keyboard.
 */
export function offsetAfterViewportChange(offset: number, prevHeight: number, nextHeight: number): number {
  if (isPinned(offset) || prevHeight <= 0 || nextHeight <= 0) return offset;
  return Math.max(0, offset + (prevHeight - nextHeight));
}

/** What of the newest row a reader has already seen: enough to tell that something has been added to it or after it. */
export type Tail = { id: string; row: Row } | null;

export const tailOf = (rows: readonly Row[]): Tail => {
  const row = rows[rows.length - 1];
  return row ? { id: row.id, row } : null;
};

/**
 * Whether anything arrived below a reader who is not at the bottom: a new row, or more words in the newest one (a reply
 * streaming in changes only that row's text, never its id).
 */
export function arrivedBelow(seen: Tail, now: Tail): boolean {
  if (!now) return false;
  if (!seen) return true;
  return seen.id !== now.id || !deepEqual(seen.row, now.row);
}

/**
 * Android/iOS, upside down: a row that grows at its far end (a reply streaming in, words added to the newest bubble) pushes
 * its own text away from the bottom edge, which is the one the content is anchored to. `maintainVisibleContentPosition` holds
 * the first visible row's TOP still, and the top of the row being read does not move when it grows at its end, so the reader
 * is carried along by the whole growth. This is how much to move the offset to put them back: the growth of the row they are
 * in (`index === anchorIndex`, the nearest-to-the-bottom row on screen). Rows nearer the bottom than that are the prop's to
 * hold (they move the anchor), rows beyond it are above the reader and move nothing, and a row's first measure is a new row.
 */
export function growthOfReadRow(index: number, anchorIndex: number, prevHeight: number | undefined, height: number): number {
  if (prevHeight === undefined || index < 0 || index !== anchorIndex) return 0;
  const grew = height - prevHeight;
  return Math.abs(grew) >= 0.5 ? grew : 0;
}

/**
 * WHILE THE READER IS NOT AT THE BOTTOM THE LIST THEY ARE IN DOES NOT CHANGE UNDER THEM. A session at work appends rows, grows and re-wraps its newest one, and keeps
 * only a window of the thread, so every arrival also drops the oldest row at the top: each of those is a height change that the list answers with a scroll-offset
 * correction, and the scroll indicator moves several times a second under a page that holds still (measured: the row in view held its place while the scroller's
 * offset fell 1.5k px in 10 s and its height moved up and down on every arrival). So the list is the one as it was when they left it (`frozen`, newest first),
 * with whatever older history the live list holds beyond the oldest of its rows that the live list still has added after it. The "↓ New" pill is drawn
 * from the live rows and says there is more; reaching the bottom or tapping it releases the hold. With no row in common the live list stands.
 */
export function holdNewest<T>(frozen: T[] | null, live: T[], idOf: (x: T) => string): T[] {
  if (!frozen || frozen.length === 0) return live;
  const at = new Map<string, number>();
  live.forEach((x, i) => at.set(idOf(x), i));
  for (let j = frozen.length - 1; j >= 0; j--) {
    const a = at.get(idOf(frozen[j] as T));
    if (a === undefined) continue;
    if (a === live.length - 1) return frozen;
    const had = new Set(frozen.map(idOf));
    const older = live.slice(a + 1).filter((x) => !had.has(idOf(x)));
    return older.length === 0 ? frozen : [...frozen, ...older];
  }
  return live;
}
